// SPDX-FileCopyrightText: (C) 2024 Jason Ish <jason@codemonkey.net>
// SPDX-License-Identifier: MIT

use crate::prelude::*;

use axum::Form;
use axum::response::IntoResponse;
use axum::{Extension, Json, extract::Path};

use crate::server::{ServerContext, main::SessionExtractor};
use crate::sqlite::configdb::{AgentKey, EventFilter, FilterEntry, FilterRow};

/// Add auto-archive filters, but to be extended.
///
/// For now just use the FilterEntry from configdb as the form
/// type. But that may need to change as we extend this.
///
/// Unknown form keys are refused, so a misspelled or unsupported
/// condition can't silently leave a broader, SID-only rule, and `mac` is
/// validated as the form is decoded.
pub(super) async fn add_filter(
    _session: SessionExtractor,
    Extension(context): Extension<Arc<ServerContext>>,
    Form(mut entry): Form<FilterEntry>,
) -> Result<impl IntoResponse, AppError> {
    let comment = entry.comment.take();
    let filter = EventFilter::from(&entry);
    let mut tx = context.configdb.pool.begin().await?;

    if let Ok(filters) = context.auto_archive.read()
        && filters.contains(&filter)
    {
        info!("Archive filters already contain {:?}", &filter);
        return Ok(Json(json!({})));
    }

    let sql = "INSERT INTO filters (user_id, filter, comment) VALUES (?, ?, ?)";
    sqlx::query(sql)
        .bind(0)
        .bind(sqlx::types::Json(&filter))
        .bind(&comment)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;

    let mut ingest = context.auto_archive.write().unwrap();
    ingest.add(&filter);

    info!(
        "New auto-archive filter added {:?} with comment: {:?}",
        &filter, &comment
    );

    Ok(Json(json!({})))
}

pub(super) async fn get_filters(
    _session: SessionExtractor,
    Extension(context): Extension<Arc<ServerContext>>,
) -> Result<impl IntoResponse, AppError> {
    let rows = context.configdb.get_filters().await?;
    Ok(Json(rows))
}

pub(super) async fn delete_filter(
    _session: SessionExtractor,
    Extension(context): Extension<Arc<ServerContext>>,
    Path(id): Path<u32>,
) -> Result<impl IntoResponse, AppError> {
    // Remove from database.
    let mut tx = context.configdb.pool.begin().await?;
    let row: Option<FilterRow> =
        sqlx::query_as::<_, FilterRow>("SELECT * FROM filters WHERE id = ?")
            .bind(id)
            .fetch_optional(&mut *tx)
            .await?;
    if row.is_some()
        && sqlx::query("DELETE FROM filters WHERE id = ?")
            .bind(id)
            .execute(&mut *tx)
            .await
            .is_ok()
    {
        tx.commit().await?;
    }

    // Remove from current ingest processing.
    if let Some(row) = row {
        let mut ingest = context.auto_archive.write().unwrap();
        ingest.remove(&row.filter.0);
    }

    Ok(Json(json!({})))
}

/// One row in the `GET /api/agents/keys` listing: everything but the
/// key value itself, which stays reveal-on-demand.
#[derive(Debug, Serialize)]
pub(crate) struct AgentKeyInfo {
    pub id: i64,
    pub name: String,
    #[serde(serialize_with = "crate::datetime::serialize_rfc3339")]
    pub created_at: time::OffsetDateTime,
    #[serde(serialize_with = "crate::datetime::serialize_optional_rfc3339")]
    pub last_seen: Option<time::OffsetDateTime>,
}

impl From<AgentKey> for AgentKeyInfo {
    fn from(row: AgentKey) -> Self {
        Self {
            id: row.id,
            name: row.name,
            created_at: row.created_at,
            last_seen: row.last_seen,
        }
    }
}

fn no_agent_key(id: i64) -> axum::response::Response {
    (
        StatusCode::NOT_FOUND,
        Json(json!({"error": format!("no agent key with id {id}")})),
    )
        .into_response()
}

/// `GET /api/agents/keys`: list agent keys without their key values.
pub(super) async fn get_agent_keys(
    _session: SessionExtractor,
    Extension(context): Extension<Arc<ServerContext>>,
) -> Result<impl IntoResponse, AppError> {
    let rows: Vec<AgentKeyInfo> = context
        .configdb
        .list_agent_keys()
        .await?
        .into_iter()
        .map(AgentKeyInfo::from)
        .collect();
    Ok(Json(rows))
}

#[derive(Debug, Deserialize)]
pub(crate) struct AddAgentKeyRequest {
    pub name: String,
}

/// `POST /api/agents/keys`: create an agent key. The response is the
/// full row including the key value for first-time provisioning; the key
/// stays re-showable later through the reveal endpoint.
pub(super) async fn add_agent_key(
    _session: SessionExtractor,
    Extension(context): Extension<Arc<ServerContext>>,
    Json(request): Json<AddAgentKeyRequest>,
) -> Result<impl IntoResponse, AppError> {
    let added = context.configdb.add_agent_key(&request.name).await?;
    info!("Agent key {:?} added from the admin API", added.name);
    Ok(Json(added))
}

/// `GET /api/agents/keys/{id}`: the full row including the key value.
/// This is the reveal-on-demand endpoint; the listing never carries keys.
pub(super) async fn get_agent_key(
    _session: SessionExtractor,
    Extension(context): Extension<Arc<ServerContext>>,
    Path(id): Path<i64>,
) -> Result<impl IntoResponse, AppError> {
    match context.configdb.get_agent_key_by_id(id).await? {
        Some(row) => Ok(Json(row).into_response()),
        None => Ok(no_agent_key(id)),
    }
}

/// `DELETE /api/agents/keys/{id}`: remove an agent key and disconnect any
/// agent currently authenticated with it. The agent's reconnect attempt will
/// then fail because the key no longer exists.
pub(super) async fn delete_agent_key(
    _session: SessionExtractor,
    Extension(context): Extension<Arc<ServerContext>>,
    Path(id): Path<i64>,
) -> Result<impl IntoResponse, AppError> {
    match context.configdb.get_agent_key_by_id(id).await? {
        Some(row) => {
            context.configdb.remove_agent_key_by_id(id).await?;
            let disconnected = context.agents.revoke_key(id);
            info!(
                "Agent key {:?} removed from the admin API (connected agent bumped: {disconnected})",
                row.name
            );
            Ok(Json(json!({})).into_response())
        }
        None => Ok(no_agent_key(id)),
    }
}

pub(super) async fn kv_get_config(
    _session: SessionExtractor,
    Extension(context): Extension<Arc<ServerContext>>,
) -> Result<impl IntoResponse, AppError> {
    let rows = context.configdb.kv_get_config().await?;
    Ok(Json(rows))
}

pub(super) async fn kv_set_config(
    _session: SessionExtractor,
    Extension(context): Extension<Arc<ServerContext>>,
    Path(key): Path<String>,
    Json(value): Json<serde_json::Value>,
) -> Result<impl IntoResponse, AppError> {
    // The pcap routing table shares this kv namespace but has its own
    // endpoint that validates the table, applies it to the live
    // service, and serializes saves; a raw write here would bypass all
    // three and silently diverge the stored and live tables.
    if key == "config.pcap.routing" {
        return Err(AppError::BadRequest(
            "use /api/pcap/routing to modify the pcap routing table".to_string(),
        ));
    }
    context.configdb.kv_set_config(&key, &value).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use serde_json::Value;
    use tokio::sync::Mutex;

    use crate::eventrepo::EventRepo;
    use crate::server::ServerConfig;
    use crate::server::main::build_axum_service;
    use crate::server::metrics::Metrics;
    use crate::sqlite::connection::{ConnectionBuilder, init_event_db};
    use crate::sqlite::eventrepo::SqliteEventRepo;

    use super::*;

    async fn serve_test_server() -> (
        std::net::SocketAddr,
        tokio::task::JoinHandle<()>,
        tempfile::TempDir,
        Arc<ServerContext>,
    ) {
        serve_test_server_with_config(ServerConfig::default()).await
    }

    async fn serve_test_server_with_config(
        config: ServerConfig,
    ) -> (
        std::net::SocketAddr,
        tokio::task::JoinHandle<()>,
        tempfile::TempDir,
        Arc<ServerContext>,
    ) {
        // The reqwest test client requires a process-wide TLS provider.
        let _ = rustls::crypto::ring::default_provider().install_default();
        let dir = tempfile::tempdir().unwrap();
        let builder = ConnectionBuilder::filename(Some(&dir.path().join("events.sqlite")));
        let mut writer = builder.open_connection(true).await.unwrap();
        init_event_db(&mut writer).await.unwrap();
        let pool = builder.open_pool(false).await.unwrap();
        let datastore = EventRepo::SQLite(SqliteEventRepo::new(
            Arc::new(Mutex::new(writer)),
            pool,
            Arc::new(Metrics::default()),
        ));
        let configdb = crate::sqlite::configdb::open(Some(&dir.path().join("config.sqlite")))
            .await
            .unwrap();
        let context = Arc::new(ServerContext::new(
            config,
            Arc::new(configdb),
            datastore,
            Arc::new(Metrics::default()),
        ));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let service = build_axum_service(context.clone());
        let server = tokio::spawn(async move {
            axum::serve(listener, service).await.unwrap();
        });
        (address, server, dir, context)
    }

    #[tokio::test]
    async fn agent_key_endpoints_manage_the_key_lifecycle() {
        let (address, server, _dir, context) = serve_test_server().await;
        let client = reqwest::Client::new();
        let collection = format!("http://{address}/api/agents/keys");

        let rows: Vec<Value> = client
            .get(&collection)
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert!(rows.is_empty());

        let response = client
            .post(&collection)
            .json(&json!({"name": "sensor-a"}))
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), 200);
        let created: Value = response.json().await.unwrap();
        assert_eq!(created["name"], "sensor-a");
        let key = created["key"].as_str().unwrap().to_string();
        assert!(key.starts_with(crate::sqlite::configdb::AGENT_KEY_PREFIX));
        let id = created["id"].as_i64().unwrap();

        // Model a live connection authenticated with the key so deletion can
        // prove it bumps the agent as well as removing the database row.
        let (outbound, _outbound_rx) =
            tokio::sync::mpsc::channel(crate::server::agents::OUTBOUND_CAPACITY);
        let live = context
            .agents
            .register(
                "sensor-a".to_string(),
                crate::agent::protocol::AgentHandshake {
                    hostname: "sensor-a.example.test".to_string(),
                    version: "0.27.0-dev".to_string(),
                    capabilities: vec![crate::agent::protocol::CAPABILITY_PCAP.to_string()],
                    platform: None,
                },
                Some(crate::server::agents::AgentKeyIdentity {
                    id,
                    name: "sensor-a".to_string(),
                }),
                "127.0.0.1:12345".parse().unwrap(),
                outbound,
            )
            .unwrap();

        // Names that cannot be keyed: already in use, empty, reserved.
        for name in [
            "sensor-a".to_string(),
            "  ".to_string(),
            crate::server::agents::LOCAL_PCAP_SOURCE_NAME.to_string(),
            "x".repeat(crate::server::agents::MAX_AGENT_NAME_BYTES + 1),
        ] {
            let response = client
                .post(&collection)
                .json(&json!({"name": &name}))
                .send()
                .await
                .unwrap();
            assert_eq!(response.status(), 400, "expected 400 for name {name:?}");
        }

        // The listing carries the metadata but never key values.
        let rows: Vec<Value> = client
            .get(&collection)
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["id"], id);
        assert_eq!(rows[0]["name"], "sensor-a");
        assert!(rows[0]["created_at"].is_string());
        assert!(rows[0]["last_seen"].is_null());
        assert!(rows[0].get("key").is_none());

        // Reveal re-shows the stored key.
        let item = format!("{collection}/{id}");
        let revealed: Value = client
            .get(&item)
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(revealed["key"], key.as_str());

        // Delete, then every trace of the key is gone.
        assert_eq!(client.delete(&item).send().await.unwrap().status(), 200);
        assert!(
            tokio::time::timeout(std::time::Duration::from_secs(1), live.cancelled())
                .await
                .is_ok()
        );
        assert_eq!(client.get(&item).send().await.unwrap().status(), 404);
        assert_eq!(client.delete(&item).send().await.unwrap().status(), 404);
        let rows: Vec<Value> = client
            .get(&collection)
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert!(rows.is_empty());

        server.abort();
    }

    const MAC_SID: u64 = 2013504;
    const DEVICE: &str = "02:00:5e:10:00:01";
    const OTHER_DEVICE: &str = "02:00:5e:10:00:02";
    const GATEWAY: &str = "02:00:5e:10:00:fe";
    const LEASE_IP: &str = "10.0.0.5";
    const SERVER_IP: &str = "192.0.2.1";

    fn post_form(
        client: &reqwest::Client,
        url: &str,
        params: &[(&str, &str)],
    ) -> reqwest::RequestBuilder {
        let encode = |value: &str| {
            value
                .bytes()
                .map(|b| {
                    if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) {
                        (b as char).to_string()
                    } else {
                        format!("%{b:02X}")
                    }
                })
                .collect::<String>()
        };
        let body = params
            .iter()
            .map(|(k, v)| format!("{}={}", encode(k), encode(v)))
            .collect::<Vec<_>>()
            .join("&");
        client
            .post(url)
            .header("Content-Type", "application/x-www-form-urlencoded")
            .body(body)
    }

    fn sqlite_repo(context: &ServerContext) -> &SqliteEventRepo {
        match &context.datastore {
            EventRepo::SQLite(repo) => repo,
            EventRepo::Elastic(_) => unreachable!(),
        }
    }

    async fn archived_by_case(repo: &SqliteEventRepo, case: &str) -> bool {
        let archived: i64 = sqlx::query_scalar(
            "SELECT archived FROM events WHERE json_extract(source, '$.test_case') = ?",
        )
        .bind(case)
        .fetch_one(repo.get_pool())
        .await
        .unwrap();
        archived != 0
    }

    /// The inbox group for the shared lease, from either SQLite inbox
    /// implementation, if visible.
    async fn lease_group(
        repo: &SqliteEventRepo,
        timeout: Option<u64>,
    ) -> Option<crate::eventrepo::AggAlert> {
        repo.alerts(crate::eventrepo::AlertQueryOptions {
            tags: vec!["-evebox.archived".to_string()],
            timeout,
            ..Default::default()
        })
        .await
        .unwrap()
        .events
        .into_iter()
        .find(|alert| {
            alert.source["alert"]["signature_id"].as_u64() == Some(MAC_SID)
                && alert.source["src_ip"] == LEASE_IP
                && alert.source["dest_ip"] == SERVER_IP
        })
    }

    /// Issue 389: auto-archive a device by Ethernet address when its IP
    /// changes. Two devices share the SID, IP and time window, as with
    /// DHCP lease reuse; only the selected device's alerts are archived,
    /// a sensor-scoped request leaves the other sensor alone, and the
    /// partially archived group stays in both SQLite inbox paths.
    #[tokio::test]
    async fn mac_auto_archive_filter_and_scoped_group_archive() {
        let (address, server, _dir, context) = serve_test_server().await;
        let client = reqwest::Client::new();
        let add_url = format!("http://{address}/api/admin/filter/add");
        let archive_url = format!("http://{address}/api/alert-group/archive");
        let repo = sqlite_repo(&context);

        let now = crate::datetime::DateTime::now();
        let at = |secs: u64| (now.clone() - std::time::Duration::from_secs(secs)).to_eve();
        let alert = |case: &str,
                     secs: u64,
                     sid: u64,
                     host: &str,
                     src_ip: &str,
                     dest_ip: &str,
                     ether: Value| {
            let mut event = json!({
                "timestamp": at(secs),
                "event_type": "alert",
                "host": host,
                "src_ip": src_ip,
                "dest_ip": dest_ip,
                "app_proto": "http",
                "alert": {
                    "signature_id": sid,
                    "signature": "Issue 389 MAC auto-archive test",
                    "severity": 2,
                    "action": "allowed",
                },
                "ether": ether,
                "test_case": case,
            });
            if event["ether"].is_null() {
                event.as_object_mut().unwrap().remove("ether");
            }
            event
        };
        let ether = |src: &str, dest: &str| json!({"src_mac": src, "dest_mac": dest});
        let events = [
            // The selected device on the leased IP, on the selected sensor.
            alert(
                "device-east",
                6,
                MAC_SID,
                "fw-east",
                LEASE_IP,
                SERVER_IP,
                ether(&DEVICE.to_uppercase(), GATEWAY),
            ),
            // The same device seen by another sensor.
            alert(
                "device-west",
                5,
                MAC_SID,
                "fw-west",
                LEASE_IP,
                SERVER_IP,
                ether(DEVICE, GATEWAY),
            ),
            // No Ethernet fields.
            alert(
                "no-ether",
                4,
                MAC_SID,
                "fw-east",
                LEASE_IP,
                SERVER_IP,
                Value::Null,
            ),
            // Wrong SID.
            alert(
                "wrong-sid",
                3,
                1,
                "fw-east",
                LEASE_IP,
                SERVER_IP,
                ether(DEVICE, GATEWAY),
            ),
            // The address in an unrelated field only.
            {
                let mut event = alert(
                    "unrelated-field",
                    2,
                    MAC_SID,
                    "fw-east",
                    LEASE_IP,
                    SERVER_IP,
                    ether(OTHER_DEVICE, GATEWAY),
                );
                event["dhcp"] = json!({"client_mac": DEVICE});
                event
            },
            // Another device now holding the lease: the newest of the
            // group, and not matching.
            alert(
                "other-device",
                1,
                MAC_SID,
                "fw-east",
                LEASE_IP,
                SERVER_IP,
                ether(OTHER_DEVICE, GATEWAY),
            ),
            // The selected device as the destination at a new IP: a
            // different inbox group.
            alert(
                "device-flipped",
                1,
                MAC_SID,
                "fw-east",
                SERVER_IP,
                "10.0.0.77",
                ether(GATEWAY, DEVICE),
            ),
        ];
        let mut sink = repo.get_importer();
        for event in events.iter().cloned() {
            sink.submit(event).await.unwrap();
        }
        sink.commit().await.unwrap();

        // Both inbox implementations carry the Ethernet fields of the
        // group's newest alert.
        for timeout in [Some(3), None] {
            let group = lease_group(repo, timeout).await.unwrap();
            assert_eq!(group.metadata.count, 5, "timeout={timeout:?}");
            assert_eq!(group.source["ether"]["src_mac"], OTHER_DEVICE);
            assert_eq!(group.source["ether"]["dest_mac"], GATEWAY);
        }

        // Invalid input is refused without storing anything.
        for params in [
            vec![("signature_id", "2013504"), ("mac", "not-a-mac")],
            vec![("signature_id", "2013504"), ("mac", "")],
            vec![("signature_id", "2013504"), ("mac", "02:00:5e:10:00")],
            vec![("signature_id", "2013504"), ("mac", "02-00-5e-10-00-01")],
            vec![("mac", DEVICE)],
            vec![("signature_id", "x"), ("mac", DEVICE)],
            // Unknown keys would otherwise silently leave a SID-only rule.
            vec![("signature_id", "2013504"), ("src_mac", DEVICE)],
            vec![("signature_id", "2013504"), ("ether.src_mac", DEVICE)],
        ] {
            let response = post_form(&client, &add_url, &params).send().await.unwrap();
            assert!(
                response.status().is_client_error(),
                "expected a client error for {params:?}, got {}",
                response.status()
            );
        }
        assert!(context.configdb.get_filters().await.unwrap().is_empty());
        assert!(context.auto_archive.read().unwrap().filters().is_empty());

        // The client is told what was wrong with the address.
        let body = post_form(
            &client,
            &add_url,
            &[("signature_id", "2013504"), ("mac", "not-a-mac")],
        )
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
        assert!(body.contains("invalid Ethernet address"), "{body}");

        // Existing callers keep working.
        let response = post_form(
            &client,
            &add_url,
            &[
                ("signature_id", "1"),
                ("src_ip", "10.9.9.9"),
                ("dest_ip", "10.9.9.10"),
                ("comment", "legacy"),
            ],
        )
        .send()
        .await
        .unwrap();
        assert_eq!(response.status(), 200);

        // The sensor-scoped MAC filter; no IP or time bounds are stored.
        let response = post_form(
            &client,
            &add_url,
            &[
                ("signature_id", "2013504"),
                ("mac", DEVICE.to_uppercase().as_str()),
                ("sensor", "fw-east"),
                ("comment", "msg: test"),
            ],
        )
        .send()
        .await
        .unwrap();
        assert_eq!(response.status(), 200);
        let rows = context.configdb.get_filters().await.unwrap();
        assert_eq!(rows.len(), 2);
        let mac_row = rows
            .iter()
            .find(|row| row.filter.has_ether_mac_condition())
            .unwrap();
        assert_eq!(
            serde_json::to_value(&mac_row.filter.0).unwrap(),
            json!({
                "action": "archive",
                "conditions": [
                    {"field": "host", "op": "eq", "value": "fw-east"},
                    {"field": "ether.mac", "op": "eq", "value": DEVICE},
                    {"field": "alert.signature_id", "op": "eq", "value": MAC_SID},
                ],
            })
        );

        // The live ingest filter applies the same predicate.
        {
            let auto_archive = context.auto_archive.read().unwrap();
            for (case, expected) in [
                ("device-east", true),
                ("device-west", false),
                ("no-ether", false),
                ("wrong-sid", false),
                ("unrelated-field", false),
                ("other-device", false),
                ("device-flipped", true),
            ] {
                let event = events.iter().find(|e| e["test_case"] == case).unwrap();
                assert_eq!(auto_archive.is_match(event), expected, "{case}");
            }
        }

        // The immediate, constrained archive of the selected group.
        let min_timestamp = (now.clone() - std::time::Duration::from_secs(10)).to_rfc3339_utc();
        let max_timestamp = now.to_rfc3339_utc();
        let group_spec = |mac: &str, sensor: Option<&str>| {
            json!({
                "signature_id": MAC_SID,
                "src_ip": LEASE_IP,
                "dest_ip": SERVER_IP,
                "sensor": sensor,
                "mac": mac,
                "min_timestamp": min_timestamp,
                "max_timestamp": max_timestamp,
            })
        };

        for bad in ["nope", "02:00:5e:10:00:01:02", ""] {
            let response = client
                .post(&archive_url)
                .json(&group_spec(bad, None))
                .send()
                .await
                .unwrap();
            assert!(response.status().is_client_error(), "{bad:?}");
            let body = response.text().await.unwrap();
            assert!(body.contains("invalid Ethernet address"), "{bad:?}: {body}");
        }

        let response: Value = client
            .post(&archive_url)
            .json(&group_spec(&DEVICE.to_uppercase(), Some("fw-east")))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(response["updated"], 1);
        for (case, expected) in [
            ("device-east", true),
            ("device-west", false),
            ("no-ether", false),
            ("wrong-sid", false),
            ("unrelated-field", false),
            ("other-device", false),
            ("device-flipped", false),
        ] {
            assert_eq!(archived_by_case(repo, case).await, expected, "{case}");
        }

        // The mixed group, whose newest alert doesn't match, stays in
        // both inbox implementations with the remaining alerts.
        for timeout in [Some(3), None] {
            let group = lease_group(repo, timeout).await.unwrap();
            assert_eq!(group.metadata.count, 4, "timeout={timeout:?}");
        }

        // Without a sensor the other sensor's alert is archived too, and
        // other devices still remain.
        let response: Value = client
            .post(&archive_url)
            .json(&group_spec(DEVICE, None))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(response["updated"], 1);
        assert!(archived_by_case(repo, "device-west").await);
        assert!(!archived_by_case(repo, "other-device").await);
        for timeout in [Some(3), None] {
            let group = lease_group(repo, timeout).await.unwrap();
            assert_eq!(group.metadata.count, 3, "timeout={timeout:?}");
        }

        // A group archive without a MAC is unchanged: the whole group.
        let mut whole = group_spec(DEVICE, None);
        whole.as_object_mut().unwrap().remove("mac");
        let response: Value = client
            .post(&archive_url)
            .json(&whole)
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(response["updated"], 3);
        for timeout in [Some(3), None] {
            assert!(lease_group(repo, timeout).await.is_none());
        }

        // A MAC is archive-only: escalation ignores the key, as before,
        // and stars the whole group.
        let response = client
            .post(format!("http://{address}/api/alert-group/star"))
            .json(&group_spec(DEVICE, None))
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), 200);
        let escalated: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM events WHERE escalated = 1 \
             AND json_extract(source, '$.alert.signature_id') = ? \
             AND json_extract(source, '$.src_ip') = ?",
        )
        .bind(MAC_SID as i64)
        .bind(LEASE_IP)
        .fetch_one(repo.get_pool())
        .await
        .unwrap();
        assert_eq!(escalated, 5);

        server.abort();
    }

    /// The key endpoints carry live credentials, so pin their auth
    /// posture: with authentication required, every method rejects a
    /// session-less request. Losing a SessionExtractor parameter from a
    /// handler would otherwise still compile and pass the lifecycle test.
    #[tokio::test]
    async fn agent_key_endpoints_require_authentication() {
        let config = ServerConfig {
            authentication_required: true,
            ..ServerConfig::default()
        };
        let (address, server, _dir, _context) = serve_test_server_with_config(config).await;
        let client = reqwest::Client::new();
        let collection = format!("http://{address}/api/agents/keys");
        let item = format!("{collection}/1");

        assert_eq!(client.get(&collection).send().await.unwrap().status(), 401);
        assert_eq!(
            client
                .post(&collection)
                .json(&json!({"name": "sensor-a"}))
                .send()
                .await
                .unwrap()
                .status(),
            401
        );
        assert_eq!(client.get(&item).send().await.unwrap().status(), 401);
        assert_eq!(client.delete(&item).send().await.unwrap().status(), 401);

        server.abort();
    }

    /// The pcap routing endpoints: a save validates, trims, persists,
    /// and applies the table live — the GET reads the running service,
    /// not the database — and the kv row survives for the next server
    /// start.
    #[tokio::test]
    async fn pcap_routing_endpoints_roundtrip() {
        let (address, server, dir, _context) = serve_test_server().await;
        let client = reqwest::Client::new();
        let url = format!("http://{address}/api/pcap/routing");

        // Absent table: empty rules, no default.
        let table: Value = client.get(&url).send().await.unwrap().json().await.unwrap();
        assert_eq!(table, json!({"rules": [], "default": null}));

        let response = client
            .post(&url)
            .json(&json!({
                "rules": [{"sensor": " sensor-1 ", "source": " fw-east "}],
                "default": " (server) ",
            }))
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), 200);
        let table: Value = client.get(&url).send().await.unwrap().json().await.unwrap();
        assert_eq!(
            table,
            json!({
                "rules": [{"sensor": "sensor-1", "source": "fw-east"}],
                "default": "(server)",
            })
        );

        // The table reached the configdb, not just the live service.
        let configdb = crate::sqlite::configdb::open(Some(&dir.path().join("config.sqlite")))
            .await
            .unwrap();
        let persisted: crate::server::pcap::PcapRouting = configdb
            .kv_get_config_as_t("config.pcap.routing")
            .await
            .unwrap()
            .unwrap();
        assert_eq!(persisted.default.as_deref(), Some("(server)"));
        assert_eq!(persisted.rules.len(), 1);

        // Invalid tables are refused and change nothing: empty names,
        // and tables over the rule-count or name-length caps.
        let many: Vec<Value> = (0..257)
            .map(|i| json!({"sensor": format!("s-{i}"), "source": "x"}))
            .collect();
        for bad in [
            json!({"rules": [{"sensor": "", "source": "fw-east"}], "default": null}),
            json!({"rules": [{"sensor": "sensor-1", "source": " "}], "default": null}),
            json!({"rules": [], "default": "  "}),
            json!({"rules": many, "default": null}),
            json!({"rules": [{"sensor": "x".repeat(crate::server::agents::MAX_AGENT_NAME_BYTES + 1), "source": "fw-east"}], "default": null}),
            json!({"rules": [], "default": "x".repeat(crate::server::agents::MAX_AGENT_NAME_BYTES + 1)}),
        ] {
            let response = client.post(&url).json(&bad).send().await.unwrap();
            assert_eq!(response.status(), 400, "expected 400 for {bad}");
        }
        let table: Value = client.get(&url).send().await.unwrap().json().await.unwrap();
        assert_eq!(table["rules"][0]["sensor"], "sensor-1");

        server.abort();
    }

    /// A raw kv write to the routing key would bypass validation, the
    /// live apply, and the save lock, so the generic config endpoint
    /// refuses it while other keys keep working.
    #[tokio::test]
    async fn kv_config_endpoint_refuses_the_pcap_routing_key() {
        let (address, server, _dir, _context) = serve_test_server().await;
        let client = reqwest::Client::new();
        let response = client
            .post(format!(
                "http://{address}/api/admin/kv/config/config.pcap.routing"
            ))
            .json(&json!({"rules": "x"}))
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), 400);
        let response = client
            .post(format!(
                "http://{address}/api/admin/kv/config/config.retention"
            ))
            .json(&json!({"days": 7}))
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), 200);
        server.abort();
    }

    /// The routing table controls which source serves packet captures,
    /// so pin its auth posture like the key endpoints above.
    #[tokio::test]
    async fn pcap_routing_endpoints_require_authentication() {
        let config = ServerConfig {
            authentication_required: true,
            ..ServerConfig::default()
        };
        let (address, server, _dir, _context) = serve_test_server_with_config(config).await;
        let client = reqwest::Client::new();
        let url = format!("http://{address}/api/pcap/routing");

        assert_eq!(client.get(&url).send().await.unwrap().status(), 401);
        assert_eq!(
            client
                .post(&url)
                .json(&json!({"rules": [], "default": "fw-east"}))
                .send()
                .await
                .unwrap()
                .status(),
            401
        );

        server.abort();
    }
}
