// SPDX-FileCopyrightText: (C) 2020 Jason Ish <jason@codemonkey.net>
// SPDX-License-Identifier: MIT

use crate::datetime::DateTime;
use crate::error::AppError;
use crate::eventrepo::{AlertGroupArchive, AlertGroupSpec, EventQueryParams, EventRepo};
use crate::prelude::*;
use crate::queryparser;
use crate::queryparser::{QueryElement, QueryValue};
use crate::server::ServerContext;
use crate::server::api::genericquery::GenericQuery;
use crate::server::main::SessionExtractor;
use axum::Json;
use axum::extract::{Extension, Form, Path, State};
use axum::http::StatusCode;
use axum::response::IntoResponse;
use axum::response::Response;
use axum::routing::delete;
use axum::routing::{get, post};
use serde::Deserialize;
use serde_json::json;
use stats::earliest_timestamp;
use std::collections::HashMap;
use std::sync::Arc;

use self::genericquery::TimeRange;
use self::util::parse_duration;

pub(crate) mod admin;
pub(crate) mod agent;
pub(crate) mod agg;
pub(crate) mod alerts;
pub(crate) mod count;
pub(crate) mod elastic;
pub(crate) mod eve2pcap;
pub(crate) mod filestore;
pub(crate) mod firehose;
pub(crate) mod flow;
pub(crate) mod genericquery;
pub(crate) mod login;
pub(crate) mod pcap;
pub(crate) mod prelude;
pub(crate) mod sqlite;
pub(crate) mod stats;
pub(crate) mod submit;
pub(crate) mod util;

pub(crate) fn router() -> axum::Router<Arc<ServerContext>> {
    let router = axum::Router::new()
        .route("/api/login", post(login::post).get(login::options))
        .route("/api/logout", post(login::logout))
        .route("/api/config", get(config))
        .route("/api/version", get(get_version))
        .route("/api/user", get(get_user))
        .route("/api/agent/ws", get(agent::websocket))
        .route("/api/agents", get(agent::get_agents))
        .route(
            "/api/agents/keys",
            get(admin::get_agent_keys).post(admin::add_agent_key),
        )
        .route(
            "/api/agents/keys/{id}",
            get(admin::get_agent_key).delete(admin::delete_agent_key),
        )
        .route("/api/alerts", get(alerts::alerts))
        .route("/api/events", get(events))
        .route("/api/event/{id}", get(get_event_by_id))
        .route("/api/alert-group/star", post(alert_group_star))
        .route("/api/alert-group/unstar", post(alert_group_unstar))
        .route("/api/alert-group/archive", post(alert_group_archive))
        .route("/api/event/{id}/archive", post(archive_event_by_id))
        .route("/api/event/{id}/flow", get(flow::flow_events))
        .route("/api/event/{id}/escalate", post(escalate_event_by_id))
        .route("/api/event/{id}/comment", post(comment_by_event_id))
        .route("/api/event/{id}/de-escalate", post(deescalate_event_by_id))
        .route("/api/report/histogram/time", get(histogram_time))
        .route("/api/dhcp/ack", get(dhcp_ack))
        .route("/api/dhcp/request", get(dhcp_request))
        .route("/api/eve2pcap", post(eve2pcap::handler))
        .route("/api/filestore", get(filestore::get_file))
        .route("/api/filestore/validate", get(filestore::validate_file))
        .route("/api/filestore/preview", get(filestore::preview_file))
        .route("/api/filestore/sources", get(filestore::get_sources))
        .route("/api/submit", post(submit::handler))
        // Keep this around for older agents.
        .route("/api/1/submit", post(submit::handler))
        .route("/api/sensors", get(stats::get_sensor_names))
        .route("/api/agg", get(agg::agg))
        .route("/api/event_types", get(agg::event_types))
        .route("/api/sqlite/info", get(sqlite::info))
        .route("/api/sqlite/fts/check", get(sqlite::fts_check))
        .route("/api/sqlite/fts/enable", post(sqlite::fts_enable))
        .route("/api/sqlite/fts/disable", post(sqlite::fts_disable))
        .route("/api/find-dns", get(find_dns))
        .route("/api/events/count", get(count::count))
        .route("/api/events/earliest-timestamp", get(earliest_timestamp))
        .route("/api/sse/agg", get(agg::agg_sse))
        .route("/api/admin/filters", get(admin::get_filters))
        .route("/api/admin/filter/add", post(admin::add_filter))
        .route("/api/admin/filter/{id}", delete(admin::delete_filter))
        .route("/api/admin/kv/config", get(admin::kv_get_config))
        .route("/api/admin/kv/config/{key}", post(admin::kv_set_config))
        .route("/api/firehose/sse", get(firehose::sse))
        .route("/api/firehose", get(firehose::stream))
        .route("/api/metrics", get(metrics))
        .route("/api/admin/elastic/indices", get(elastic::indices))
        .route("/api/admin/elastic/index/{name}", delete(elastic::delete))
        .route("/api/stats/agg", get(stats::agg))
        .route("/api/stats/agg/diff", get(stats::agg_differential))
        .route("/api/stats/agg/by-sensor", get(stats::agg_by_sensor))
        .route(
            "/api/stats/agg/diff/by-sensor",
            get(stats::agg_differential_by_sensor),
        );
    router
        .route(
            crate::agent::protocol::AGENT_PCAP_UPLOAD_ROUTE,
            post(agent::upload_pcap).layer(agent::upload_body_limit()),
        )
        .route(
            crate::agent::protocol::AGENT_FILE_UPLOAD_ROUTE,
            post(agent::upload_file).layer(agent::upload_body_limit()),
        )
        .route("/api/pcap", post(pcap::post_pcap).get(pcap::get_pcap))
        .route("/api/pcap/validate", get(pcap::validate_pcap))
        .route("/api/pcap/sources", get(pcap::get_sources))
        .route(
            "/api/pcap/routing",
            get(pcap::get_routing).post(pcap::post_routing),
        )
}

pub(crate) async fn config(
    context: Extension<Arc<ServerContext>>,
    _session: SessionExtractor,
) -> impl IntoResponse {
    let datastore = match &context.datastore {
        EventRepo::Elastic(_) => "elasticsearch",
        EventRepo::SQLite(_) => "sqlite",
    };
    // The concrete Elasticsearch distribution ("elasticsearch" or "opensearch")
    // so the UI can label things accurately. Null for non-Elastic datastores.
    let distribution = match &context.datastore {
        EventRepo::Elastic(elastic) => Some(if elastic.is_opensearch() {
            "opensearch"
        } else {
            "elasticsearch"
        }),
        EventRepo::SQLite(_) => None,
    };
    // Non-null only when packet capture is actually available: a local source
    // is configured or a pcap-capable agent is connected, and the feature is
    // compiled in (not Windows). The value carries the defaults the
    // download UI pre-fills without a second request, and the webapp
    // keys the PCAP controls off its presence.
    let pcap = if context.pcap.has_source() || context.agents.has_pcap() {
        let settings = &context.pcap.settings;
        json!({
            "max_size_bytes": settings.max_bytes,
        })
    } else {
        serde_json::Value::Null
    };
    // Non-null when extracted files can be retrieved: a local file store
    // is configured or a filestore-capable agent is connected.
    let filestore = if context.filestore.has_local()
        || context
            .agents
            .has_capability(crate::agent::protocol::CAPABILITY_FILESTORE)
    {
        json!({})
    } else {
        serde_json::Value::Null
    };
    // What feeds the live view: whether this server reads EVE inputs
    // itself, and how many events have passed through it from inputs and
    // agents since start. Lets the webapp explain an empty live stream
    // when events reach the datastore some other way.
    let live = json!({
        "inputs": context.input_enabled,
        "agents": context.agents.connected(),
        "ingested": context.metrics.events_ingested(),
    });
    let config = json!({
        "ElasticSearchIndex": context.config.elastic_index,
        "event-services": context.event_services,
        "mode": &context.mode,
        "defaults": &context.defaults,
        "datastore": datastore,
        "distribution": distribution,
        // ECS indices key the sensor on agent.name rather than host.
        "ecs": matches!(&context.datastore, EventRepo::Elastic(elastic) if elastic.is_ecs()),
        "pcap": pcap,
        "filestore": filestore,
        "live": live,
    });
    Json(config)
}

pub(crate) async fn get_user(SessionExtractor(session): SessionExtractor) -> impl IntoResponse {
    let user = json!({
        "anonymous": session.session_id.is_none(),
        "username": session.username,
    });
    Json(user)
}

pub(crate) async fn get_version() -> impl IntoResponse {
    let version = serde_json::json!({
        "version": crate::version::version(),
        "revision": crate::version::build_rev(),
    });
    axum::Json(version)
}

#[derive(Deserialize, Debug, Default)]
pub(crate) struct DhcpAckQuery {
    pub time_range: Option<TimeRange>,
    pub sensor: Option<String>,
}

pub(crate) async fn dhcp_ack(
    _session: SessionExtractor,
    State(context): State<Arc<ServerContext>>,
    Form(query): Form<DhcpAckQuery>,
) -> Result<impl IntoResponse, AppError> {
    let earliest = query
        .time_range
        .map(|x| x.parse_time_range_as_min_timestamp())
        .transpose()?;

    let response = context.datastore.dhcp_ack(earliest, query.sensor).await?;

    #[rustfmt::skip]
    let response = json!({
	"events": response,
    });

    Ok(Json(response))
}

pub(crate) async fn dhcp_request(
    _session: SessionExtractor,
    State(context): State<Arc<ServerContext>>,
    Form(query): Form<DhcpAckQuery>,
) -> Result<impl IntoResponse, AppError> {
    let earliest = query
        .time_range
        .map(|x| x.parse_time_range_as_min_timestamp())
        .transpose()?;

    let response = context
        .datastore
        .dhcp_request(earliest, query.sensor)
        .await?;

    #[rustfmt::skip]
    let response = json!({
	"events": response,
    });

    Ok(Json(response))
}

pub(crate) async fn alert_group_star(
    Extension(context): Extension<Arc<ServerContext>>,
    SessionExtractor(session): SessionExtractor,
    Json(request): Json<AlertGroupSpec>,
) -> impl IntoResponse {
    info!("Escalated alert group: {:?}", request);
    context
        .datastore
        .escalate_by_alert_group(request, session)
        .await
        .unwrap();
    StatusCode::OK
}

pub(crate) async fn alert_group_unstar(
    Extension(context): Extension<Arc<ServerContext>>,
    SessionExtractor(session): SessionExtractor,
    Json(request): Json<AlertGroupSpec>,
) -> impl IntoResponse {
    info!("De-escalating alert group: {:?}", request);
    context
        .datastore
        .deescalate_by_alert_group(request, session)
        .await
        .unwrap();
    StatusCode::OK
}

pub(crate) async fn alert_group_archive(
    Extension(context): Extension<Arc<ServerContext>>,
    SessionExtractor(_session): SessionExtractor,
    Json(request): Json<AlertGroupArchive>,
) -> impl IntoResponse {
    match context.datastore.archive_by_alert_group(request).await {
        Ok(n) => {
            context.metrics.incr_autoarchived_by_user(n);
            Json(json!({ "updated": n })).into_response()
        }
        Err(err) => {
            error!("Failed to archive by alert group: {:?}", err);
            StatusCode::INTERNAL_SERVER_ERROR.into_response()
        }
    }
}

pub(crate) async fn histogram_time(
    _session: SessionExtractor,
    Extension(context): Extension<Arc<ServerContext>>,
    Form(query): Form<GenericQuery>,
) -> Result<impl IntoResponse, AppError> {
    let interval = query
        .interval
        .as_ref()
        .map(|v| parse_duration(v).map(|v| v.as_secs()))
        .transpose()
        .map_err(|err| AppError::BadRequest(format!("interval: {err}")))?;

    let default_tz_offset = query.tz_offset.as_deref();

    let mut query_string = query
        .query_string
        .clone()
        .map(|q| queryparser::parse(&q, default_tz_offset))
        .transpose()?
        .unwrap_or_default();

    if let Some(event_type) = &query.event_type {
        query_string.push(QueryElement {
            negated: false,
            value: QueryValue::KeyValue("event_type".to_string(), event_type.to_string()),
        })
    }

    if let Some(time_range) = &query.time_range
        && !time_range.is_empty()
    {
        let min_timestamp = parse_duration(time_range)
            .and_then(|d| {
                Ok(crate::datetime::DateTime::now()
                    .checked_sub_std(d)?
                    .datetime)
            })
            .map_err(|err| AppError::BadRequest(format!("time_range: {err}")))?;
        query_string.push(QueryElement {
            negated: false,
            value: QueryValue::From(min_timestamp.into()),
        });
    }

    let results = context
        .datastore
        .histogram_time(interval, &query_string)
        .await
        .map_err(|err| {
            error!("Histogram/time error: params={:?}, error={:?}", &query, err);
            AppError::InternalServerError
        })?;

    Ok(Json(json!({ "data": results })))
}

pub(crate) async fn get_event_by_id(
    Extension(context): Extension<Arc<ServerContext>>,
    Path(event_id): axum::extract::Path<String>,
    _session: SessionExtractor,
) -> impl IntoResponse {
    match context.datastore.get_event_by_id(event_id.clone()).await {
        Err(err) => (StatusCode::INTERNAL_SERVER_ERROR, err.to_string()).into_response(),
        Ok(None) => (StatusCode::NOT_FOUND, "not found").into_response(),
        Ok(Some(event)) => Json(event).into_response(),
    }
}

pub(crate) async fn archive_event_by_id(
    Extension(context): Extension<Arc<ServerContext>>,
    Path(event_id): axum::extract::Path<String>,
    _session: SessionExtractor,
) -> impl IntoResponse {
    match context.datastore.archive_event_by_id(&event_id).await {
        Ok(()) => {
            // Assume success as far as metrics are concerned.
            context.metrics.incr_autoarchived_by_user(1);
            StatusCode::OK
        }
        Err(err) => {
            error!(
                "Failed to archive event by ID: id={}, err={:?}",
                event_id, err
            );
            StatusCode::INTERNAL_SERVER_ERROR
        }
    }
}

pub(crate) async fn escalate_event_by_id(
    Extension(context): Extension<Arc<ServerContext>>,
    Path(event_id): axum::extract::Path<String>,
    _session: SessionExtractor,
) -> impl IntoResponse {
    match context.datastore.escalate_event_by_id(&event_id).await {
        Ok(()) => StatusCode::OK,
        Err(err) => {
            error!(
                "Failed to escalate event by ID: id={}, err={:?}",
                event_id, err
            );
            StatusCode::INTERNAL_SERVER_ERROR
        }
    }
}

pub(crate) async fn deescalate_event_by_id(
    Extension(context): Extension<Arc<ServerContext>>,
    Path(event_id): axum::extract::Path<String>,
    _session: SessionExtractor,
) -> impl IntoResponse {
    match context.datastore.deescalate_event_by_id(&event_id).await {
        Ok(()) => StatusCode::OK,
        Err(err) => {
            error!(
                "Failed to de-escalate event by ID: id={}, err={:?}",
                event_id, err
            );
            StatusCode::INTERNAL_SERVER_ERROR
        }
    }
}

pub(crate) async fn comment_by_event_id(
    Extension(context): Extension<Arc<ServerContext>>,
    Path(event_id): axum::extract::Path<String>,
    SessionExtractor(session): SessionExtractor,
    Json(body): Json<EventCommentRequestBody>,
) -> impl IntoResponse {
    match context
        .datastore
        .comment_event_by_id(&event_id, body.comment.to_string(), session)
        .await
    {
        Ok(()) => StatusCode::OK,
        Err(err) => {
            error!(
                "Failed to add comment by event ID: id={}, err={:?}",
                event_id, err
            );
            StatusCode::INTERNAL_SERVER_ERROR
        }
    }
}

/// Find a DNS record.
async fn find_dns(
    _session: SessionExtractor,
    Extension(context): Extension<Arc<ServerContext>>,
    Form(form): Form<HashMap<String, String>>,
) -> Result<impl IntoResponse, AppError> {
    let src_ip = form
        .get("src_ip")
        .ok_or_else(|| AppError::BadRequest("src_ip required".into()))?
        .to_string();

    let dest_ip = form
        .get("dest_ip")
        .ok_or_else(|| AppError::BadRequest("dest_ip required".into()))?
        .to_string();

    let host = form.get("host").cloned();

    let before = form
        .get("before")
        .map(|ts| {
            crate::datetime::parse(ts, None).map_err(|_| anyhow::anyhow!("failed to parse before"))
        })
        .transpose()?;

    let response = context
        .datastore
        .dns_reverse_lookup(before, host, src_ip, dest_ip)
        .await?;
    Ok(Json(response))
}

pub(crate) async fn metrics(
    _session: SessionExtractor,
    Extension(context): Extension<Arc<ServerContext>>,
) -> impl IntoResponse {
    Json(crate::server::metrics::MetricsSnapshot {
        metrics: context.metrics.clone(),
        agents_connected: context.agents.connected(),
        live_feed: context.live_feed.metrics(),
    })
}

pub(crate) async fn events(
    _session: SessionExtractor,
    Extension(context): Extension<Arc<ServerContext>>,
    Form(query): Form<GenericQuery>,
) -> Result<impl IntoResponse, AppError> {
    let mut params = EventQueryParams {
        size: query.size,
        sort_by: query.sort_by,
        event_type: query.event_type,
        order: query.order,
        sensor: query.sensor,
        ..Default::default()
    };

    if let Some(ts) = &query.from {
        params.from = Some(
            crate::datetime::parse(ts, None)
                .map_err(|_| AppError::BadRequest("min_timestamp badly formatted".to_string()))?,
        );
    }

    if let Some(ts) = &query.to {
        params.to = Some(
            crate::datetime::parse(ts, None)
                .map_err(|_| AppError::BadRequest("max_timestamp badly formatted".to_string()))?,
        );
    }

    let default_tz_offset = query.tz_offset.as_deref();

    let query_string = query
        .query_string
        .map(|qs| queryparser::parse(&qs, default_tz_offset))
        .transpose()?
        .unwrap_or_default();
    params.query_string = query_string;

    let results = context.datastore.events(params).await?;
    Ok(Json(results).into_response())
}

#[derive(Deserialize)]
pub(crate) struct EventCommentRequestBody {
    pub comment: String,
}

fn parse_then_from_duration(
    now: &crate::datetime::DateTime,
    duration: &str,
) -> Option<crate::datetime::DateTime> {
    // First parse to a somewhat standard duration.
    let duration = match crate::duration::parse(duration) {
        Ok(duration) => duration,
        Err(err) => {
            error!("Failed to parse duration: {}: {}", duration, err);
            return None;
        }
    };
    now.checked_sub_std(duration).ok()
}

impl IntoResponse for AppError {
    fn into_response(self) -> Response {
        let err = self.to_string();
        warn!("API error: {:?}", self);
        match self {
            AppError::BadRequest(msg) => {
                let body = Json(serde_json::json!({
                    "error": msg,
                }));
                (StatusCode::BAD_REQUEST, body).into_response()
            }
            _ => {
                let body = Json(serde_json::json!({
                    "error": err,
                }));
                (StatusCode::INTERNAL_SERVER_ERROR, body).into_response()
            }
        }
    }
}
