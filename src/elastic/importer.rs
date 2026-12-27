// SPDX-FileCopyrightText: (C) 2020 Jason Ish <jason@codemonkey.net>
// SPDX-License-Identifier: MIT

use super::client::{BulkCreateResult, BulkResponse};
use crate::eve::Eve;
use anyhow::ensure;
use std::collections::HashMap;
use std::time::Duration;
use tracing::trace;

// A peer can accept a write and leave the connection open without replying.
const BULK_TIMEOUT: Duration = Duration::from_secs(120);

#[derive(Clone, Debug)]
struct PendingCreate {
    id: String,
    // Both NDJSON lines, including the final newline, are fixed at submission.
    ndjson: Vec<u8>,
}

#[derive(Clone, Debug)]
pub(crate) struct ElasticEventSink {
    index: String,
    queue: Vec<PendingCreate>,
    // Successful creates removed from this batch before a retry.
    acknowledged: usize,
    client: crate::elastic::Client,
    no_index_suffix: bool,
    opensearch: bool,
}

impl ElasticEventSink {
    pub fn new(
        client: crate::elastic::Client,
        index: &str,
        no_index_suffix: bool,
        opensearch: bool,
    ) -> Self {
        Self {
            index: index.to_string(),
            queue: Vec::new(),
            acknowledged: 0,
            client,
            no_index_suffix,
            opensearch,
        }
    }

    pub fn pending(&self) -> usize {
        self.queue.len()
    }

    pub async fn submit(&mut self, mut event: serde_json::Value) -> anyhow::Result<bool> {
        let ts = event.datetime().unwrap();
        let st: std::time::SystemTime = ts.to_systemtime();

        let index = select_index(
            &self.index,
            self.no_index_suffix,
            self.opensearch,
            event["event_type"].as_str(),
            &ts.yyyymmdd("."),
        );
        let event_id = ulid::Ulid::from_datetime(st).to_string();
        let at_timestamp = ts.to_elastic();
        event["@timestamp"] = at_timestamp.into();

        let header = serde_json::json!({
            "create": {
                "_index": index,
                "_id": event_id,
            }
        });

        let mut ndjson = serde_json::to_vec(&header)?;
        ndjson.push(b'\n');
        serde_json::to_writer(&mut ndjson, &event)?;
        ndjson.push(b'\n');
        self.queue.push(PendingCreate {
            id: event_id,
            ndjson,
        });

        Ok(false)
    }

    async fn send_bulk(&self) -> anyhow::Result<BulkResponse> {
        let mut body = Vec::with_capacity(self.queue.iter().map(|op| op.ndjson.len()).sum());
        for op in &self.queue {
            body.extend_from_slice(&op.ndjson);
        }
        trace!(
            "Sending Elasticsearch bulk request: bytes={}, events={}",
            body.len(),
            self.pending(),
        );
        let request = self.client.post("_bulk")?.timeout(BULK_TIMEOUT).body(body);
        let response = request.send().await?;
        let status = response.status();
        if !status.is_success() {
            bail!(
                "Elasticsearch bulk request failed ({status}): {}",
                response.text().await?
            );
        }
        let bulk: BulkResponse = serde_json::from_slice(&response.bytes().await?)?;
        if let Some(error) = &bulk.error {
            bail!("Elasticsearch bulk error: {error}");
        }
        Ok(bulk)
    }

    /// Validate a bulk response, returning the results in queue order.
    ///
    /// OpenSearch does not keep the request order for events dropped or
    /// rejected by an ingest pipeline, so results are matched by ID. A
    /// pipeline can also rewrite IDs. Those results are matched by position,
    /// which is kept for the events that make it through the pipeline.
    fn validate_bulk<'a>(
        &self,
        bulk: &'a BulkResponse,
    ) -> anyhow::Result<Vec<&'a BulkCreateResult>> {
        ensure!(
            bulk.items.len() == self.pending(),
            "Expected {} bulk results, received {}",
            self.pending(),
            bulk.items.len()
        );
        let positions: HashMap<&str, usize> = self
            .queue
            .iter()
            .enumerate()
            .map(|(i, op)| (op.id.as_str(), i))
            .collect();
        let mut matched: Vec<Option<&BulkCreateResult>> = vec![None; self.pending()];
        for (i, item) in bulk.items.iter().enumerate() {
            let result: &BulkCreateResult = &item.create;
            let position = positions.get(result.id.as_str()).copied().unwrap_or(i);
            let op = &self.queue[position];
            // A repeated or misplaced result must not acknowledge a different
            // event.
            ensure!(
                matched[position].replace(result).is_none(),
                "More than one bulk result for {}",
                op.id
            );
            if result.is_failure() {
                // Only our own ID can prove a prior create.
                ensure!(
                    result.status != 409 || result.id == op.id,
                    "Unexpected bulk conflict ID for {}",
                    op.id
                );
            } else {
                ensure!(
                    result.is_created(&op.id) || result.is_noop(),
                    "Unexpected bulk create result for {} (status {})",
                    op.id,
                    result.status
                );
            }
        }
        ensure!(
            bulk.errors == Some(bulk.items.iter().any(|item| item.create.error.is_some())),
            "Inconsistent Elasticsearch bulk errors flag"
        );
        // As many results as events, with none matched twice, leaves no gaps.
        Ok(matched.into_iter().flatten().collect())
    }

    pub async fn commit(&mut self) -> anyhow::Result<usize> {
        let n = self.pending();
        if n == 0 {
            return Ok(0);
        }
        let bulk = self.send_bulk().await?;
        let mut results = self.validate_bulk(&bulk)?.into_iter();

        // A matching version conflict accounts for a create whose response
        // was lost, including a retry by Elasticsearch or a proxy.
        // Never replay confirmed successes, even with unchanged IDs. A
        // rollover could direct a retry to a different backing index.
        let mut first_failure = None;
        self.queue.retain(|_| {
            let result = results.next().expect("validated bulk item count");
            if let Some(error) = &result.error
                && !result.is_version_conflict()
            {
                first_failure.get_or_insert((result, error));
                true
            } else {
                false
            }
        });
        self.acknowledged += n - self.pending();
        if let Some((failure, error)) = first_failure {
            bail!(
                "Elasticsearch create {} failed ({}): {}: {}",
                failure.id,
                failure.status,
                error.kind,
                error.reason.as_deref().unwrap_or("no reason given")
            );
        }
        Ok(std::mem::take(&mut self.acknowledged))
    }
}

/// Select the destination index for an event.
///
/// On OpenSearch, stats events are routed to their own `{base}-stats-{date}`
/// index so the large number of `stats.*` counter fields stay out of the main
/// event index mapping. Both `{base}-*` (search) and `{base}*` (retention) still
/// match the stats index, so queries and index retention pick it up without any
/// further change.
///
/// The split is OpenSearch-only; on Elasticsearch everything stays in the single
/// daily index. It is also skipped in date-less mode (`no_index_suffix`), where
/// the search pattern is the exact index name and a separate stats index would
/// be unsearchable.
fn select_index(
    base: &str,
    no_index_suffix: bool,
    opensearch: bool,
    event_type: Option<&str>,
    date: &str,
) -> String {
    if no_index_suffix {
        base.to_string()
    } else if opensearch && event_type == Some("stats") {
        format!("{base}-stats-{date}")
    } else {
        format!("{base}-{date}")
    }
}

#[cfg(test)]
mod tests {
    use super::{ElasticEventSink, select_index};
    use axum::http::StatusCode;
    use axum::response::{IntoResponse, Response};
    use serde_json::{Value, json};
    use std::time::Duration;
    use tokio::sync::{mpsc, oneshot};
    use tokio::time::timeout;

    #[test]
    fn opensearch_routes_stats_to_their_own_index() {
        assert_eq!(
            select_index("logstash", false, true, Some("stats"), "2026.06.28"),
            "logstash-stats-2026.06.28"
        );
    }

    #[test]
    fn elasticsearch_keeps_stats_in_the_main_index() {
        // The split is OpenSearch-only.
        assert_eq!(
            select_index("logstash", false, false, Some("stats"), "2026.06.28"),
            "logstash-2026.06.28"
        );
    }

    #[test]
    fn non_stats_events_go_to_the_main_index() {
        assert_eq!(
            select_index("logstash", false, true, Some("alert"), "2026.06.28"),
            "logstash-2026.06.28"
        );
        assert_eq!(
            select_index("logstash", false, true, None, "2026.06.28"),
            "logstash-2026.06.28"
        );
    }

    #[test]
    fn date_less_mode_keeps_a_single_index() {
        assert_eq!(
            select_index("logstash", true, true, Some("stats"), "2026.06.28"),
            "logstash"
        );
        assert_eq!(
            select_index("logstash", true, true, Some("alert"), "2026.06.28"),
            "logstash"
        );
    }

    // Guard the wiring between submit() and select_index(): a future change to
    // the field submit() reads (e.g. the wrong key) would otherwise route stats
    // back into the main index without any test noticing. submit() does no
    // network IO, so this needs no live datastore.
    #[tokio::test]
    async fn submit_writes_the_event_type_specific_index_into_the_bulk_header() {
        let client = crate::elastic::ClientBuilder::new("http://localhost:9200").build();
        let mut sink = ElasticEventSink::new(client, "logstash", false, true);

        sink.submit(serde_json::json!({
            "timestamp": "2026-06-28T12:00:00.000000+0000",
            "event_type": "stats",
        }))
        .await
        .unwrap();
        sink.submit(serde_json::json!({
            "timestamp": "2026-06-28T12:00:00.000000+0000",
            "event_type": "alert",
        }))
        .await
        .unwrap();

        let stats_header = header(&sink.queue[0].ndjson);
        assert_eq!(
            stats_header["create"]["_index"],
            "logstash-stats-2026.06.28"
        );
        let alert_header = header(&sink.queue[1].ndjson);
        assert_eq!(alert_header["create"]["_index"], "logstash-2026.06.28");
    }

    fn header(body: &[u8]) -> Value {
        serde_json::from_slice(body.split(|&b| b == b'\n').next().unwrap()).unwrap()
    }

    fn event() -> Value {
        json!({"timestamp": "2026-06-28T12:00:00.000000+0000", "event_type": "flow"})
    }

    fn item(id: &str, status: u16) -> Value {
        let mut create = json!({"_id": id, "status": status});
        if status == 409 {
            create["error"] = json!({"type": "version_conflict_engine_exception", "reason": "document already exists"});
        } else if status == 429 {
            create["error"] =
                json!({"type": "es_rejected_execution_exception", "reason": "queue full"});
        }
        json!({"create": create})
    }

    fn created(id: &str) -> Value {
        json!({"create": {"_id": id, "status": 201, "result": "created"}})
    }

    // Let the test inspect the wire request and choose exactly when to reply.
    struct MockBulk(mpsc::Receiver<(String, oneshot::Sender<Response>)>);

    impl MockBulk {
        async fn start() -> (Self, ElasticEventSink) {
            crate::init_tls_provider();
            let (tx, rx) = mpsc::channel(1);
            let app = axum::Router::new().route(
                "/_bulk",
                axum::routing::post(move |body: String| {
                    let tx = tx.clone();
                    async move {
                        let (reply, response) = oneshot::channel();
                        tx.send((body, reply)).await.unwrap();
                        response.await.unwrap()
                    }
                }),
            );
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let url = format!("http://{}", listener.local_addr().unwrap());
            tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
            let client = crate::elastic::ClientBuilder::new(&url).build();
            (
                Self(rx),
                ElasticEventSink::new(client, "logstash", false, false),
            )
        }

        async fn commit(
            &mut self,
            sink: &mut ElasticEventSink,
            reply: impl IntoResponse,
        ) -> (anyhow::Result<usize>, String) {
            let respond = async {
                let (body, tx) = self.0.recv().await.unwrap();
                tx.send(reply.into_response()).unwrap();
                body
            };
            timeout(Duration::from_secs(5), async {
                tokio::join!(sink.commit(), respond)
            })
            .await
            .unwrap()
        }
    }

    #[tokio::test]
    async fn file_processor_checkpoints_only_after_the_whole_batch_is_delivered() {
        use crate::bookmark::Bookmark;
        use crate::eve::{EveReader, Processor};
        use crate::importer::EventSink;
        use std::io::Write;

        let (mut server, sink) = MockBulk::start().await;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("eve.json");
        let bookmark = dir.path().join("eve.bookmark");
        let mut file = std::fs::File::create(&path).unwrap();
        writeln!(file, "{}\n{}", event(), event()).unwrap();
        let mut processor = Processor::new(EveReader::new(path), EventSink::Elastic(sink));
        processor.bookmark_filename = Some(bookmark.clone());

        let check = async {
            let (original, tx) = server.0.recv().await.unwrap();
            let ids: Vec<_> = original
                .lines()
                .step_by(2)
                .map(|line| {
                    header(line.as_bytes())["create"]["_id"]
                        .as_str()
                        .unwrap()
                        .to_owned()
                })
                .collect();
            assert_eq!(ids.len(), 2);
            writeln!(file, "{}", event()).unwrap();
            let partial = json!({
                "errors": true, "items": [item(&ids[0], 429), item(&ids[1], 201)]
            });
            tx.send(axum::Json(partial).into_response()).unwrap();

            let (retry, tx) = server.0.recv().await.unwrap();
            assert_eq!(
                retry,
                original.split_inclusive('\n').take(2).collect::<String>()
            );
            assert!(!bookmark.exists());
            let recovered = json!({"errors": false, "items": [item(&ids[0], 201)]});
            tx.send(axum::Json(recovered).into_response()).unwrap();

            let (next, tx) = server.0.recv().await.unwrap();
            assert_eq!(Bookmark::from_file(&bookmark).unwrap().offset, 2);
            assert_eq!(next.lines().count(), 2);
            let next_header = header(next.as_bytes());
            let id = next_header["create"]["_id"].as_str().unwrap();
            tx.send(axum::Json(json!({"errors": false, "items": [item(id, 201)]})).into_response())
                .unwrap();
        };
        tokio::select! {
            _ = processor.run() => panic!("processor stopped unexpectedly"),
            result = timeout(Duration::from_secs(10), check) => result.unwrap(),
        }
    }

    #[tokio::test]
    async fn partial_success_retries_only_unaccounted_events_with_their_original_ids() {
        let (mut server, mut sink) = MockBulk::start().await;
        for _ in 0..3 {
            sink.submit(event()).await.unwrap();
        }
        let a = sink.queue[0].clone();
        let b = sink.queue[1].clone();
        let c = sink.queue[2].clone();
        // Even a successful create with the original ID can be duplicated
        // if the write alias rolls over between attempts.
        let partial = axum::Json(json!({
            "errors": true, "items": [created(&a.id), item(&b.id, 429), item(&c.id, 429)]
        }));
        let (result, body) = server.commit(&mut sink, partial).await;
        assert!(result.is_err());
        assert_eq!(body.lines().count(), 6);
        assert!(body.ends_with('\n'));
        assert_eq!(sink.pending(), 2);

        let outstanding = [b.ndjson.as_slice(), &c.ndjson].concat();
        let mixed = axum::Json(json!({
            "errors": true, "items": [item(&b.id, 409), item(&c.id, 429)]
        }));
        let (result, body) = server.commit(&mut sink, mixed).await;
        assert_eq!(body.as_bytes(), outstanding);
        let err = result.unwrap_err().to_string();
        assert!(
            err.contains("es_rejected_execution_exception: queue full"),
            "{err}"
        );
        assert_eq!(sink.pending(), 1);

        let busy = axum::Json(json!({"errors": true, "items": [item(&c.id, 429)]}));
        let (result, body) = server.commit(&mut sink, busy).await;
        assert!(result.is_err());
        assert_eq!(body.as_bytes(), c.ndjson);
        assert_eq!(sink.pending(), 1);

        let recovered = axum::Json(json!({"errors": false, "items": [created(&c.id)]}));
        let (result, body) = server.commit(&mut sink, recovered).await;
        assert_eq!(body.as_bytes(), c.ndjson);
        assert_eq!(result.unwrap(), 3);
        assert_eq!(sink.pending(), 0);
        assert_eq!(sink.commit().await.unwrap(), 0);
    }

    #[tokio::test]
    async fn repeated_or_misplaced_results_never_acknowledge_another_event() {
        let (mut server, mut sink) = MockBulk::start().await;
        sink.submit(event()).await.unwrap();
        sink.submit(event()).await.unwrap();
        let a = created(&sink.queue[0].id);
        let b = created(&sink.queue[1].id);
        // In the last one the rewritten ID is in the place of the event that
        // already has a result, so what it belongs to is unknown.
        for items in [json!([a, a]), json!([b, b]), json!([b, created("hash")])] {
            let reply = axum::Json(json!({"errors": false, "items": items}));
            assert!(server.commit(&mut sink, reply).await.0.is_err());
            assert_eq!(sink.pending(), 2);
        }
        let reply = axum::Json(json!({"errors": false, "items": [a, b]}));
        assert_eq!(server.commit(&mut sink, reply).await.0.unwrap(), 2);
    }

    #[tokio::test]
    async fn reordered_pipeline_results_are_matched_by_id() {
        // OpenSearch 2.19 and 3.9 reorder the results of events dropped or
        // rejected by a pipeline, such as when a batch has multiple indices.
        let (mut server, mut sink) = MockBulk::start().await;
        for _ in 0..5 {
            sink.submit(event()).await.unwrap();
        }
        let ops = sink.queue.clone();
        let noop = |id: &str| json!({"create": {"_id": id, "status": 200, "result": "noop"}});
        let reply = axum::Json(json!({"errors": true, "items": [
            noop(&ops[4].id),
            created("rewritten"),
            item(&ops[3].id, 429),
            noop(&ops[0].id),
            noop(&ops[2].id),
        ]}));
        let (result, _) = server.commit(&mut sink, reply).await;
        assert!(result.is_err());
        // Only the rejected event is retried, not the one in its place.
        assert_eq!(sink.pending(), 1);
        assert_eq!(sink.queue[0].id, ops[3].id);

        let reply = axum::Json(json!({"errors": false, "items": [created(&ops[3].id)]}));
        let (result, body) = server.commit(&mut sink, reply).await;
        assert_eq!(body.as_bytes(), ops[3].ndjson);
        assert_eq!(result.unwrap(), 5);

        // Drops only, which are not errors.
        sink.submit(event()).await.unwrap();
        sink.submit(event()).await.unwrap();
        let items = [noop(&sink.queue[1].id), noop(&sink.queue[0].id)];
        let reply = axum::Json(json!({"errors": false, "items": items}));
        assert_eq!(server.commit(&mut sink, reply).await.0.unwrap(), 2);
        assert_eq!(sink.pending(), 0);
    }

    #[tokio::test]
    async fn failure_without_a_reason_does_not_hide_other_results() {
        let (mut server, mut sink) = MockBulk::start().await;
        sink.submit(event()).await.unwrap();
        sink.submit(event()).await.unwrap();
        let mut failed = item(&sink.queue[1].id, 429);
        failed["create"]["error"]["reason"] = Value::Null;
        let items = [created(&sink.queue[0].id), failed];
        let reply = axum::Json(json!({"errors": true, "items": items}));
        let err = server.commit(&mut sink, reply).await.0.unwrap_err();
        assert!(err.to_string().contains("no reason given"), "{err}");
        assert_eq!(sink.pending(), 1);
    }

    #[tokio::test]
    async fn pipeline_created_document_can_have_a_rewritten_id() {
        let (mut server, mut sink) = MockBulk::start().await;
        sink.submit(event()).await.unwrap();
        let reply = axum::Json(json!({"errors": false, "items": [created("fingerprint")]}));
        assert_eq!(server.commit(&mut sink, reply).await.0.unwrap(), 1);
        assert_eq!(sink.pending(), 0);
    }

    #[tokio::test]
    async fn partial_retries_omit_rewritten_successes_and_count_them_once() {
        let (mut server, mut sink) = MockBulk::start().await;
        for _ in 0..4 {
            sink.submit(event()).await.unwrap();
        }
        let a = sink.queue[0].clone();
        let b = sink.queue[1].clone();
        let c = sink.queue[2].clone();
        let d = sink.queue[3].clone();
        let reply = |items: Vec<Value>| axum::Json(json!({"errors": true, "items": items}));

        // A rejection can also come after pipeline processing. Retry it
        // using the original ID, not the one returned by the pipeline.
        let partial = reply(vec![
            item("hash-a", 429),
            created("hash-b"),
            item(&c.id, 429),
            json!({"create": {"_id": "hash-d", "status": 200, "result": "noop"}}),
        ]);
        let (result, body) = server.commit(&mut sink, partial).await;
        assert!(result.is_err());
        assert_eq!(
            body.as_bytes(),
            [a.ndjson.as_slice(), &b.ndjson, &c.ndjson, &d.ndjson].concat()
        );
        assert_eq!(sink.pending(), 2);

        let outstanding = [a.ndjson.as_slice(), &c.ndjson].concat();
        for bad in [
            reply(vec![created("hash-a"), item("wrong-id", 409)]),
            reply(vec![created("hash-a"), item(&c.id, 200)]),
            axum::Json(json!({"errors": false, "items": [created("hash-a"), item(&c.id, 429)]})),
        ] {
            let (result, body) = server.commit(&mut sink, bad).await;
            assert!(result.is_err());
            assert_eq!(body.as_bytes(), outstanding);
            assert_eq!(sink.pending(), 2);
        }

        let partial = reply(vec![created("hash-a"), item(&c.id, 429)]);
        let (result, body) = server.commit(&mut sink, partial).await;
        assert!(result.is_err());
        assert_eq!(body.as_bytes(), outstanding);
        assert_eq!(sink.pending(), 1);

        let (result, body) = server
            .commit(&mut sink, reply(vec![item(&c.id, 409)]))
            .await;
        assert_eq!(body.as_bytes(), c.ndjson);
        assert_eq!(result.unwrap(), 4);
        assert_eq!(sink.pending(), 0);

        sink.submit(event()).await.unwrap();
        let reply = axum::Json(json!({"errors": false, "items": [created("hash-e")]}));
        assert_eq!(server.commit(&mut sink, reply).await.0.unwrap(), 1);
    }

    #[tokio::test]
    async fn lost_response_followed_by_conflicts_completes_the_batch() {
        let (mut server, mut sink) = MockBulk::start().await;
        sink.submit(event()).await.unwrap();
        sink.submit(event()).await.unwrap();
        let conflicts: Vec<_> = sink.queue.iter().map(|op| item(&op.id, 409)).collect();
        let lost = axum::body::Body::from_stream(futures::stream::once(async {
            Err::<bytes::Bytes, _>(std::io::Error::from(std::io::ErrorKind::ConnectionReset))
        }));
        let (result, original) = server.commit(&mut sink, lost).await;
        assert!(result.is_err());
        assert_eq!(sink.pending(), 2);
        let reply = axum::Json(json!({"errors": true, "items": conflicts}));
        let (result, body) = server.commit(&mut sink, reply).await;
        assert_eq!(body, original);
        assert_eq!(result.unwrap(), 2);
        assert_eq!(sink.pending(), 0);
    }

    #[tokio::test]
    async fn conflict_requires_matching_id_and_version_conflict_type() {
        let (mut server, mut sink) = MockBulk::start().await;
        sink.submit(event()).await.unwrap();
        let id = sink.queue[0].id.clone();
        let mut other_conflict = item(&id, 409);
        other_conflict["create"]["error"]["type"] = json!("other_conflict");
        for bad in [
            item("another-id", 409),
            other_conflict,
            json!({"create": {"_id": id, "status": 409}}),
        ] {
            let reply = axum::Json(json!({"errors": true, "items": [bad]}));
            assert!(server.commit(&mut sink, reply).await.0.is_err());
            assert_eq!(sink.pending(), 1);
        }
        let reply = axum::Json(json!({"errors": true, "items": [item(&id, 409)]}));
        let (result, _) = server.commit(&mut sink, reply).await;
        assert_eq!(result.unwrap(), 1);
        assert_eq!(sink.pending(), 0);
    }

    #[tokio::test]
    async fn conflict_on_the_first_response_completes_the_batch() {
        // Elasticsearch or a proxy can retry a write on its own, so the only
        // response EveBox sees may already report the document as existing.
        let (mut server, mut sink) = MockBulk::start().await;
        sink.submit(event()).await.unwrap();
        let conflict = item(&sink.queue[0].id, 409);
        let reply = axum::Json(json!({"errors": true, "items": [conflict]}));
        assert_eq!(server.commit(&mut sink, reply).await.0.unwrap(), 1);
        assert_eq!(sink.pending(), 0);
    }

    #[tokio::test]
    async fn request_rejection_keeps_the_batch_for_retry() {
        let (mut server, mut sink) = MockBulk::start().await;
        sink.submit(event()).await.unwrap();
        let id = sink.queue[0].id.clone();
        for rejected in [
            StatusCode::UNAUTHORIZED.into_response(),
            axum::Json(json!({"error": {"reason": "rejected"}})).into_response(),
        ] {
            assert!(server.commit(&mut sink, rejected).await.0.is_err());
            assert_eq!(sink.pending(), 1);
        }
        let reply = axum::Json(json!({"errors": false, "items": [item(&id, 201)]}));
        assert_eq!(server.commit(&mut sink, reply).await.0.unwrap(), 1);
        assert_eq!(sink.pending(), 0);
    }

    #[tokio::test]
    async fn error_statuses_can_hide_a_successful_write() {
        let (mut server, mut sink) = MockBulk::start().await;
        for status in [
            StatusCode::INTERNAL_SERVER_ERROR,
            StatusCode::BAD_GATEWAY,
            StatusCode::SERVICE_UNAVAILABLE,
            StatusCode::GATEWAY_TIMEOUT,
        ] {
            sink.submit(event()).await.unwrap();
            let conflict = item(&sink.queue[0].id, 409);
            assert!(server.commit(&mut sink, status).await.0.is_err());
            assert_eq!(sink.pending(), 1);
            let reply = axum::Json(json!({"errors": true, "items": [conflict]}));
            assert_eq!(server.commit(&mut sink, reply).await.0.unwrap(), 1);
        }
    }

    #[tokio::test]
    async fn failure_before_transmission_keeps_the_batch_for_retry() {
        let (mut server, mut sink) = MockBulk::start().await;
        sink.submit(event()).await.unwrap();
        let id = sink.queue[0].id.clone();

        // Reserve a local port without listening so the connection is refused.
        let socket = tokio::net::TcpSocket::new_v4().unwrap();
        socket.bind("127.0.0.1:0".parse().unwrap()).unwrap();
        let url = format!("http://{}", socket.local_addr().unwrap());
        let original = sink.client.clone();
        for endpoint in ["http://[", &url] {
            sink.client = crate::elastic::ClientBuilder::new(endpoint).build();
            let err = sink
                .commit()
                .await
                .unwrap_err()
                .downcast::<reqwest::Error>()
                .unwrap();
            assert!(err.is_builder() || err.is_connect(), "{err}");
            assert_eq!(sink.pending(), 1);
        }
        sink.client = original;
        let reply = axum::Json(json!({"errors": false, "items": [item(&id, 201)]}));
        assert_eq!(server.commit(&mut sink, reply).await.0.unwrap(), 1);
        assert_eq!(sink.pending(), 0);
    }

    #[tokio::test]
    async fn rewritten_id_requires_an_explicit_create_noop_or_failure_store_redirect() {
        let client = crate::elastic::ClientBuilder::new("http://localhost:9200").build();
        let mut sink = ElasticEventSink::new(client, "logstash", true, false);
        sink.submit(event()).await.unwrap();
        let validate = |item: Value| {
            let bulk = serde_json::from_value(json!({
                "errors": item["create"]["error"].is_object(),
                "items": [item],
            }))
            .unwrap();
            sink.validate_bulk(&bulk).map(|_| ())
        };

        let mut create = item("generated-id", 201);
        assert!(validate(create.clone()).is_err());
        let mut ambiguous = created("generated-id");
        ambiguous["create"]["result"] = json!("noop");
        assert!(validate(ambiguous).is_err());
        create["create"]["failure_store"] = json!("not_enabled");
        assert!(validate(create.clone()).is_err());
        create["create"]["failure_store"] = json!("used");
        validate(create.clone()).unwrap();

        let mut conflict = item("another-id", 409);
        conflict["create"]["failure_store"] = json!("used");
        assert!(validate(conflict).is_err());
        let mut noop = item("another-id", 200);
        noop["create"]["failure_store"] = json!("used");
        assert!(validate(noop.clone()).is_err());
        noop["create"]["result"] = json!("noop");
        validate(noop).unwrap();
        create["create"]["error"] = json!({"type": "exception", "reason": "failed"});
        assert!(validate(create).is_err());
    }

    #[tokio::test]
    async fn only_an_error_free_200_noop_counts_as_a_pipeline_drop() {
        let (mut server, mut sink) = MockBulk::start().await;
        sink.submit(event()).await.unwrap();
        let id = sink.queue[0].id.clone();
        let noop = |status| json!({"create": {"_id": id, "status": status, "result": "noop"}});
        let mut with_error = noop(200);
        with_error["create"]["error"] = json!({"type": "exception", "reason": "failed"});
        for bad in [item(&id, 200), noop(202), with_error] {
            let errors = bad["create"]["error"].is_object();
            let reply = axum::Json(json!({"errors": errors, "items": [bad]}));
            assert!(server.commit(&mut sink, reply).await.0.is_err());
            assert_eq!(sink.pending(), 1);
        }
        let reply = axum::Json(json!({"errors": false, "items": [noop(200)]}));
        assert_eq!(server.commit(&mut sink, reply).await.0.unwrap(), 1);
        assert_eq!(sink.pending(), 0);
    }

    #[tokio::test]
    async fn invalid_bulk_responses_never_clear_the_queue() {
        let (mut server, mut sink) = MockBulk::start().await;
        sink.submit(event()).await.unwrap();
        let id = sink.queue[0].id.clone();
        let ok = item(&id, 201);
        let success = json!({"errors": false, "items": [ok]});
        let failed = (StatusCode::BAD_GATEWAY, axum::Json(success.clone()));
        assert!(server.commit(&mut sink, failed).await.0.is_err());
        for bad in [
            json!({}),
            json!({"items": [ok]}),
            json!([false, [ok], null]),
            json!({"errors": false, "items": [[ok["create"]]]}),
            json!({"errors": false, "items": [{"create": [id, 201, null, null, null]}]}),
            json!({"errors": true, "items": [{"create": {
                "_id": id, "status": 409, "error": ["version_conflict_engine_exception", "conflict"]
            }}]}),
            json!({"errors": false, "items": []}),
            json!({"errors": false, "items": [ok, ok]}),
            json!({"errors": false, "items": [{"index": ok["create"]}]}),
            json!({"errors": false, "items": [item("another-id", 201)]}),
            json!({"errors": false, "items": [{"create": {"_id": id}}]}),
            json!({"errors": false, "items": [item(&id, 429)]}),
            json!({"errors": true, "items": [ok]}),
            json!({"errors": false, "items": [ok], "error": {"reason": "failed"}}),
        ] {
            let (result, _) = server.commit(&mut sink, axum::Json(bad.clone())).await;
            assert!(result.is_err(), "accepted {bad}");
            assert_eq!(sink.pending(), 1);
        }
        assert_eq!(
            server
                .commit(&mut sink, axum::Json(success))
                .await
                .0
                .unwrap(),
            1
        );
    }
}
