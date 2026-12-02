// SPDX-FileCopyrightText: (C) 2020 Jason Ish <jason@codemonkey.net>
// SPDX-License-Identifier: MIT

use crate::prelude::*;

use crate::server::autoarchive::AutoArchive;
use crate::sqlite::configdb::EventFilter;
use crate::{
    elastic::ElasticResponse,
    eventrepo::{AggAlert, AggAlertMetadata, AlertQueryOptions, AlertsResult},
    queryparser::{self, QueryValue},
};

use super::{ElasticEventRepo, MINIMUM_SHOULD_MATCH};

const AUTO_ARCHIVE_AGGREGATION: &str = "auto_archive_filters";

/// Groups alerts without a source or destination address. It must be an
/// IP address for indices mapping the addresses as IP fields, so one from
/// the discard-only prefix (RFC 6666) that shouldn't be seen on the wire.
const MISSING_ADDR: &str = "100::";

fn record_unique_filter(filters: &mut Vec<EventFilter>, filter: &EventFilter) -> bool {
    if filters.contains(filter) {
        false
    } else {
        filters.push(filter.clone());
        true
    }
}

impl ElasticEventRepo {
    fn add_auto_archive_aggregation(&self, query: &mut serde_json::Value, filters: &[EventFilter]) {
        if filters.is_empty() {
            return;
        }

        let filters = filters
            .iter()
            .enumerate()
            .map(|(index, filter)| (index.to_string(), self.build_auto_archive_query(filter)))
            .collect::<serde_json::Map<_, _>>();

        query["aggs"][AUTO_ARCHIVE_AGGREGATION] = json!({
            "filters": {
                "filters": filters,
            }
        });
    }

    fn matching_auto_archive_filters<'a>(
        aggregations: &serde_json::Value,
        filters: &'a [EventFilter],
    ) -> Vec<&'a EventFilter> {
        filters
            .iter()
            .enumerate()
            .filter_map(|(index, filter)| {
                let count = aggregations[AUTO_ARCHIVE_AGGREGATION]["buckets"]
                    [&index.to_string()]["doc_count"]
                    .as_u64()
                    .unwrap_or_default();
                (count > 0).then_some(filter)
            })
            .collect()
    }

    pub fn build_inbox_query(&self, options: AlertQueryOptions) -> serde_json::Value {
        let mut filters = Vec::new();
        let mut should = Vec::new();
        let mut must_not = Vec::new();

        // Set to true if the min timestamp is set in the query string
        let mut has_min_timestamp = false;

        if let Some(q) = &options.query_string {
            // TODO: Need client tz_offset here.
            match queryparser::parse(q, None) {
                Ok(elements) => {
                    self.apply_query_string(&elements, &mut filters, &mut should, &mut must_not);
                    has_min_timestamp = elements
                        .iter()
                        .any(|e| matches!(&e.value, QueryValue::From(_)));
                }
                Err(err) => {
                    error!(
                        "Failed to parse query string: error={}, query-string={}",
                        q, err
                    );
                }
            }
        }

        filters.push(json!({"exists": {"field": self.map_field("event_type")}}));
        filters.push(json!({"term": {self.map_field("event_type"): "alert"}}));

        if let Some(sensor) = &options.sensor {
            if sensor == "(no-name)" {
                // Filter for documents without a host field
                filters.push(
                    json!({"bool": {"must_not": {"exists": {"field": self.map_field("host")}}}}),
                );
            } else {
                filters.push(json!({"term": {self.map_field("host"): sensor}}));
            }
        }

        if !has_min_timestamp && let Some(ts) = options.timestamp_gte {
            filters.push(json!({"range": {"@timestamp": {"gte": ts.to_elastic()}}}));
        }

        for tag in options.tags {
            if let Some(tag) = tag.strip_prefix('-') {
                let j = json!({"term": {"tags": tag}});
                must_not.push(j);
            } else {
                let j = json!({"term": {"tags": tag}});
                filters.push(j);
            }
        }

        // Reducing the source size from ECS is not done yet.
        let source = if self.ecs {
            json!([])
        } else {
            json!([
                "alert.action",
                "alert.severity",
                "alert.signature",
                "alert.signature_id",
                "app_proto",
                "dest_ip",
                "src_ip",
                "tags",
                "timestamp",
                // The following are included for "badges" of extra
                // info in the alert list.
                "dns.query",
                "dns.queries",
                "http.hostname",
                "quic.sni",
                "tls.sni",
                "host",
                // For the Ethernet address auto-archive menu.
                "ether.src_mac",
                "ether.dest_mac",
            ])
        };

        let mut query = json!({
            "query": {
                "bool": {
                    "filter": filters,
                    "must_not": must_not,
                }
            },
            "sort": [{"@timestamp": {"order": "desc"}}],
            "aggs": {
                "signatures": {
                    "terms": {"field": self.map_field("alert.signature_id"), "size": 2000},
                    "aggs": {
                        "sources": {
                            "terms": {
                                "field": self.map_field("src_ip"),
                                "size": 1000,
                                "missing": MISSING_ADDR,
                            },
                            "aggs": {
                                "destinations": {
                                    "terms": {
                                        "field": self.map_field("dest_ip"),
                                        "size": 500,
                                        "missing": MISSING_ADDR,
                                    },
                                    "aggs": {
                                        "escalated": {
                                            "filter": {
                                                "term": {
                                                    "tags": "evebox.escalated",
                                                }
                                            }
                                        },
                                        "newest": {
                                            "top_hits": {
                                                "size": 1,
                                                "sort": [
                                                    {
                                                        self.map_field("timestamp"): {"order": "desc"}
                                                    }
                                                ],
                                                "_source": source,
                                            }
                                        },
                                        "oldest": {
                                            "top_hits": {
                                                "size": 1,
                                                "sort": [
                                                    {
                                                        self.map_field("timestamp"): {"order": "asc"}
                                                    }
                                                ],
                                                // We only need the
                                                // timestamp from the
                                                // oldest event.
                                                "_source": [
                                                    "timestamp",

                                                    // ECS doesn't have timestamp.
                                                    "@timestamp",
                                                ]
                                            }
                                        }
                                    },
                                },
                            },
                        },
                    },
                }
            }
        });

        if !should.is_empty() {
            query["query"]["bool"]["should"] = should.into();
            query["query"]["bool"][MINIMUM_SHOULD_MATCH] = 1.into();
        }

        query
    }

    pub async fn alerts(
        &self,
        options: AlertQueryOptions,
        auto_archive: Arc<RwLock<AutoArchive>>,
    ) -> Result<AlertsResult> {
        if let Some(q) = &options.query_string
            && let Ok(elements) = queryparser::parse(q, None)
        {
            self.ensure_fields(&elements, &[]).await;
        }
        let auto_archive_filters = auto_archive.read().unwrap().filters().to_vec();
        if auto_archive_filters
            .iter()
            .any(|filter| filter.has_ether_mac_condition())
        {
            self.ensure_ether_mac_fields().await;
        }
        let mut query = self.build_inbox_query(options);
        self.add_auto_archive_aggregation(&mut query, &auto_archive_filters);
        query["timeout"] = "3s".into();
        let start = std::time::Instant::now();
        let body = self.search(&query).await?.text().await?;
        let response: ElasticResponse = serde_json::from_str(&body)?;
        if let Some(error) = &response.error {
            bail!("elasticsearch: {}", error.first_reason());
        }
        crate::elastic::warn_shard_failures("alert", &response.shards);

        debug!(
            "Elasticsearch alert query took {:?}, es-time: {}, response-size: {}, timed-out: {}",
            start.elapsed(),
            response.took,
            body.len(),
            response.timed_out,
        );

        // Lowest timestamp found.
        let mut from = None;

        // Largest timestamp found.
        let mut to = None;

        let mut alerts: Vec<AggAlert> = vec![];
        let mut queued_filters = Vec::new();
        if let Some(aggregrations) = response.aggregations {
            for filter in Self::matching_auto_archive_filters(&aggregrations, &auto_archive_filters)
            {
                if let Some(tx) = &self.auto_archive_tx
                    && auto_archive.read().unwrap().contains(filter)
                    && record_unique_filter(&mut queued_filters, filter)
                {
                    let _ = tx.send(filter.clone());
                }
            }

            if let serde_json::Value::Array(buckets) = &aggregrations["signatures"]["buckets"] {
                for bucket in buckets {
                    if let serde_json::Value::Array(buckets) = &bucket["sources"]["buckets"] {
                        for bucket in buckets {
                            if let serde_json::Value::Array(buckets) =
                                &bucket["destinations"]["buckets"]
                            {
                                for bucket in buckets {
                                    let mut newest = bucket["newest"]["hits"]["hits"][0].clone();
                                    let oldest = bucket["oldest"]["hits"]["hits"][0].clone();

                                    if self.ecs {
                                        self.transform_ecs(&mut newest);
                                    }

                                    let escalated = &bucket["escalated"]["doc_count"]
                                        .as_u64()
                                        .ok_or_else(|| anyhow!("Missing escalated doc_count"))?;

                                    let min_timestamp = if oldest["_source"]["timestamp"]
                                        .is_string()
                                    {
                                        &oldest["_source"]["timestamp"]
                                    } else {
                                        &oldest["_source"]["@timestamp"]
                                    }
                                    .as_str()
                                    .ok_or_else(|| {
                                        anyhow!("No timestamp field on _source or not a string")
                                    })?;

                                    let min_timestamp =
                                        crate::datetime::parse(min_timestamp, None)?;

                                    let max_timestamp = if newest["_source"]["timestamp"]
                                        .is_string()
                                    {
                                        &newest["_source"]["timestamp"]
                                    } else {
                                        &newest["_source"]["@timestamp"]
                                    }
                                    .as_str()
                                    .ok_or_else(|| {
                                        anyhow!("No timestamp field on _source or not a string")
                                    })?;

                                    let max_timestamp =
                                        crate::datetime::parse(max_timestamp, None)?;

                                    let count = bucket["doc_count"]
                                        .as_u64()
                                        .ok_or_else(|| anyhow!("doc_count field missing"))?;

                                    let id = newest["_id"]
                                        .as_str()
                                        .ok_or_else(|| anyhow!("_id field missing"))?
                                        .to_string();
                                    let source = newest["_source"].take();

                                    // TODO: Do something with whats
                                    // left in newest. Perhaps an
                                    // "_elastic" field in the
                                    // response.

                                    if let Some(ts) = &from {
                                        if min_timestamp < *ts {
                                            from = Some(min_timestamp.clone());
                                        }
                                    } else {
                                        from = Some(min_timestamp.clone());
                                    }

                                    if let Some(ts) = &to {
                                        if max_timestamp > *ts {
                                            to = Some(max_timestamp.clone());
                                        }
                                    } else {
                                        to = Some(max_timestamp.clone());
                                    }

                                    // Queueing is based on the datastore aggregation above. This
                                    // representative check only avoids returning an alert that is
                                    // about to be archived while the background update runs.
                                    // Filters that can match part of a group, such as Ethernet
                                    // address filters, don't hide it.
                                    let is_archived = source["tags"]
                                        .as_array()
                                        .map(|a| a.iter().any(|t| t == "evebox.archived"))
                                        .unwrap_or(false);
                                    if !is_archived
                                        && auto_archive.read().unwrap().is_group_match(&source)
                                    {
                                        continue;
                                    }

                                    let alert = AggAlert {
                                        id,
                                        source,
                                        metadata: AggAlertMetadata {
                                            count,
                                            escalated_count: *escalated,
                                            min_timestamp,
                                            max_timestamp,
                                        },
                                    };
                                    alerts.push(alert);
                                }
                            }
                        }
                    }
                }
            }
        } else {
            warn!("Elasticsearch response has no aggregations");
        }

        let response = AlertsResult {
            ecs: self.ecs,
            events: alerts,
            took: response.took,
            timed_out: response.timed_out,
            min_timestamp: from,
            max_timestamp: to,
        };

        Ok(response)
    }
}

#[cfg(test)]
mod tests {
    use crate::elastic::fieldcaps::FieldKind;
    use crate::elastic::{Client, ElasticEventRepo};
    use crate::eventrepo::{AlertGroupArchive, AlertGroupSpec, AlertQueryOptions};
    use crate::sqlite::configdb::{EventFilter, FilterAction, FilterCondition, FilterOperator};
    use serde_json::json;

    use super::{AUTO_ARCHIVE_AGGREGATION, MISSING_ADDR, record_unique_filter};

    fn test_repo() -> ElasticEventRepo {
        ElasticEventRepo::new(
            "test".to_string(),
            "test-*".to_string(),
            Client::new("http://localhost:9200"),
            false,
            false,
        )
    }

    fn array_contains(value: &serde_json::Value, needle: &serde_json::Value) -> bool {
        value
            .as_array()
            .map(|a| a.contains(needle))
            .unwrap_or(false)
    }

    fn inbox_query(query_string: &str) -> serde_json::Value {
        test_repo().build_inbox_query(AlertQueryOptions {
            query_string: Some(query_string.to_string()),
            ..Default::default()
        })
    }

    fn event_filter(value: i64) -> EventFilter {
        EventFilter {
            action: FilterAction::Archive,
            conditions: vec![FilterCondition {
                field: "alert.signature_id".to_string(),
                op: FilterOperator::Eq,
                value: value.into(),
            }],
        }
    }

    #[test]
    fn records_each_filter_once() {
        let mut filters = Vec::new();
        let first = event_filter(1);
        let second = event_filter(2);

        assert!(record_unique_filter(&mut filters, &first));
        assert!(!record_unique_filter(&mut filters, &first));
        assert!(record_unique_filter(&mut filters, &second));
        assert_eq!(filters, vec![first, second]);
    }

    #[test]
    fn auto_archive_filters_are_queried_independently_of_top_hits() {
        let repo = test_repo();
        let filter = EventFilter {
            action: FilterAction::Archive,
            conditions: vec![
                FilterCondition {
                    field: "alert.signature_id".to_string(),
                    op: FilterOperator::Eq,
                    value: 42.into(),
                },
                FilterCondition {
                    field: "custom.label".to_string(),
                    op: FilterOperator::Eq,
                    value: "archive-me".into(),
                },
            ],
        };
        let mut query = repo.build_inbox_query(AlertQueryOptions::default());

        repo.add_auto_archive_aggregation(&mut query, std::slice::from_ref(&filter));

        let filter_query = &query["aggs"][AUTO_ARCHIVE_AGGREGATION]["filters"]["filters"]["0"];
        assert!(array_contains(
            &filter_query["bool"]["filter"],
            &json!({"term": {"alert.signature_id": 42}})
        ));
        assert!(array_contains(
            &filter_query["bool"]["filter"],
            &json!({"term": {"custom.label": "archive-me"}})
        ));
    }

    #[test]
    fn matching_auto_archive_filters_come_from_filter_bucket_counts() {
        let first = event_filter(1);
        let second = event_filter(2);
        let filters = vec![first.clone(), second];
        let aggregations = json!({
            "signatures": {
                "buckets": [{
                    "newest": {
                        "hits": {
                            "hits": [{"_source": {"alert": {"signature_id": 999}}}]
                        }
                    }
                }]
            },
            "auto_archive_filters": {
                "buckets": {
                    "0": {"doc_count": 1},
                    "1": {"doc_count": 0},
                }
            }
        });

        let matching = ElasticEventRepo::matching_auto_archive_filters(&aggregations, &filters);

        assert_eq!(matching, vec![&first]);
    }

    #[test]
    fn alert_group_filter_includes_exact_dns_and_tls_fields() {
        let repo = test_repo();
        let mut must_not = Vec::new();
        let filters = repo.build_alert_group_filter(
            &AlertGroupSpec {
                signature_id: 42,
                src_ip: Some("192.0.2.1".to_string()),
                dest_ip: Some("198.51.100.1".to_string()),
                sensor: None,
                dns_rrname: Some("discord.com".to_string()),
                tls_sni: Some("gateway.discord.com".to_string()),
                min_timestamp: "2026-08-11T00:00:00Z".to_string(),
                max_timestamp: "2026-08-11T01:00:00Z".to_string(),
            },
            &mut must_not,
        );

        assert!(filters.contains(&json!({
            "term": {"dns.queries.rrname.keyword": "discord.com"}
        })));
        assert!(filters.contains(&json!({
            "term": {"tls.sni.keyword": "gateway.discord.com"}
        })));
    }

    fn expected_mac_should(mac: &str) -> serde_json::Value {
        json!({"bool": {"should": [
            {"term": {"ether.src_mac.keyword": {"value": mac, "case_insensitive": true}}},
            {"term": {"ether.dest_mac.keyword": {"value": mac, "case_insensitive": true}}},
        ], "minimum_should_match": 1}})
    }

    #[test]
    fn mac_auto_archive_filter_matches_either_endpoint() {
        let repo = test_repo();
        let filter = EventFilter::from(&crate::sqlite::configdb::FilterEntry {
            sensor: Some("fw-east".to_string()),
            src_ip: None,
            dest_ip: None,
            dns_rrname: None,
            tls_sni: None,
            mac: Some("02:00:5E:10:00:01".parse().unwrap()),
            signature_id: 42,
            comment: None,
        });
        let mut query = repo.build_inbox_query(AlertQueryOptions::default());
        repo.add_auto_archive_aggregation(&mut query, std::slice::from_ref(&filter));

        let filter_query = &query["aggs"][AUTO_ARCHIVE_AGGREGATION]["filters"]["filters"]["0"];
        let filters = filter_query["bool"]["filter"].as_array().unwrap();
        assert!(filters.contains(&expected_mac_should("02:00:5e:10:00:01")));
        assert!(filters.contains(&json!({"term": {"alert.signature_id": 42}})));
        assert!(filters.contains(&json!({"term": {"host.keyword": "fw-east"}})));
        // The pseudo-field is never queried as a real field.
        assert!(!filter_query.to_string().contains("\"ether.mac"));
    }

    #[test]
    fn mac_alert_group_archive_reuses_the_mac_predicate_and_sensor() {
        let repo = test_repo();
        // As the archive endpoint decodes it; a MAC is archive-only.
        let request: AlertGroupArchive = serde_json::from_value(json!({
            "signature_id": 42,
            "src_ip": "10.0.0.5",
            "dest_ip": "192.0.2.1",
            "sensor": "fw-east",
            "mac": "02:00:5E:10:00:01",
            "min_timestamp": "2026-08-11T00:00:00Z",
            "max_timestamp": "2026-08-11T01:00:00Z",
        }))
        .unwrap();
        let query = repo.build_alert_group_archive_query(&request);
        let filters = query["bool"]["filter"].as_array().unwrap();
        assert!(filters.contains(&expected_mac_should("02:00:5e:10:00:01")));
        assert!(filters.contains(&json!({"term": {"host.keyword": "fw-east"}})));
        assert!(filters.contains(&json!({"term": {"src_ip.keyword": "10.0.0.5"}})));

        // Without a MAC, the whole group as before.
        let query = repo.build_alert_group_archive_query(&request.group.clone().into());
        assert!(!query.to_string().contains("mac"));
        assert!(
            query["bool"]["must_not"]
                .as_array()
                .unwrap()
                .contains(&json!({"term": {"tags": "evebox.archived"}}))
        );

        // An invalid address is refused as the request is decoded.
        let err = serde_json::from_value::<AlertGroupArchive>(json!({
            "signature_id": 42,
            "mac": "nope",
            "min_timestamp": "2026-08-11T00:00:00Z",
            "max_timestamp": "2026-08-11T01:00:00Z",
        }))
        .unwrap_err();
        assert!(
            err.to_string().contains("invalid Ethernet address"),
            "{err}"
        );
    }

    #[test]
    fn mac_filter_for_ecs_covers_suricata_and_ecs_fields() {
        let repo = ElasticEventRepo::new(
            "test".to_string(),
            "test-*".to_string(),
            Client::new("http://localhost:9200"),
            true,
            false,
        );
        let term = |field: &str, value: &str| json!({"term": {field: {"value": value, "case_insensitive": true}}});
        let colon = "02:00:5e:10:00:01";
        let hyphen = "02-00-5e-10-00-01";

        // Field types not loaded: the raw names, as mapped by the
        // Filebeat template.
        let filter = repo.ether_mac_filter(colon);
        assert_eq!(
            filter,
            json!({"bool": {"should": [
                term("suricata.eve.ether.src_mac", colon),
                term("suricata.eve.ether.dest_mac", colon),
                term("source.mac", colon),
                term("source.mac", hyphen),
                term("destination.mac", colon),
                term("destination.mac", hyphen),
            ], "minimum_should_match": 1}})
        );

        // Dynamically mapped as text: the keyword sub-fields, for the raw
        // ECS names as well as the Suricata ones.
        let text = |keyword: &str| FieldKind::Text {
            keyword: Some(keyword.to_string()),
        };
        repo.field_caps.set(std::collections::HashMap::from([
            (
                "suricata.eve.ether.src_mac".to_string(),
                text("suricata.eve.ether.src_mac.keyword"),
            ),
            ("source.mac".to_string(), text("source.mac.keyword")),
            ("destination.mac".to_string(), FieldKind::Plain),
        ]));
        let should = repo.ether_mac_filter(colon)["bool"]["should"].clone();
        let should = should.as_array().unwrap();
        assert!(should.contains(&term("suricata.eve.ether.src_mac.keyword", colon)));
        assert!(should.contains(&term("source.mac.keyword", colon)));
        assert!(should.contains(&term("source.mac.keyword", hyphen)));
        assert!(should.contains(&term("destination.mac", colon)));
        assert!(!should.contains(&term("source.mac", colon)));
    }

    #[test]
    fn mac_filter_for_eve_is_unchanged_by_ecs_names() {
        let filter = test_repo().ether_mac_filter("02:00:5e:10:00:01");
        assert_eq!(filter, expected_mac_should("02:00:5e:10:00:01"));
    }

    #[test]
    fn inbox_projection_includes_ether_fields() {
        let query = test_repo().build_inbox_query(AlertQueryOptions::default());
        let source = &query["aggs"]["signatures"]["aggs"]["sources"]["aggs"]["destinations"]["aggs"]
            ["newest"]["top_hits"]["_source"];
        assert!(array_contains(source, &json!("ether.src_mac")));
        assert!(array_contains(source, &json!("ether.dest_mac")));
    }

    #[test]
    fn missing_addr_is_an_ip() {
        assert!(MISSING_ADDR.parse::<std::net::IpAddr>().is_ok());
    }

    #[test]
    fn is_archived_filters_on_tag() {
        let query = inbox_query("is:archived");
        assert!(array_contains(
            &query["query"]["bool"]["filter"],
            &json!({"term": {"tags": "evebox.archived"}})
        ));
    }

    #[test]
    fn not_archived_uses_must_not() {
        let query = inbox_query("-is:archived");
        assert!(array_contains(
            &query["query"]["bool"]["must_not"],
            &json!({"term": {"tags": "evebox.archived"}})
        ));
    }

    #[test]
    fn is_escalated_filters_on_tag() {
        let query = inbox_query("is:escalated");
        assert!(array_contains(
            &query["query"]["bool"]["filter"],
            &json!({"term": {"tags": "evebox.escalated"}})
        ));
    }

    #[test]
    fn not_escalated_uses_must_not() {
        let query = inbox_query("-is:escalated");
        assert!(array_contains(
            &query["query"]["bool"]["must_not"],
            &json!({"term": {"tags": "evebox.escalated"}})
        ));
    }
}
