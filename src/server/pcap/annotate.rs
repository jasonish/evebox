// SPDX-FileCopyrightText: (C) 2026 Jason Ish <jason@codemonkey.net>
// SPDX-License-Identifier: MIT

//! Builds the metadata a pcapng download carries from the request it
//! answers: the event, the effective filter, the time window and the
//! capture source. A capture made from one event alone, see
//! [`build_for_event`], carries the event and where its packet came
//! from.

use base64::prelude::*;
use serde_json::Value;

use crate::datetime::DateTime;
use crate::pcap::pcapng::{Annotation, MAX_OPTION_LEN, Metadata};
use crate::pcap::{self, PcapFilter};
use crate::server::routing::sensor_identity;
use crate::util::community_id::{Ports, community_id};
use crate::util::pcap::{EventPacket, EventPacketOrigin};

/// Prefix of the comment holding the event as JSON. This and the packet
/// fields, see [`packet_comments`], are the machine-readable contract;
/// the section summary is for people.
const EVENT_COMMENT_PREFIX: &str = "evebox.event=";

/// Top-level fields left out of the embedded event. The packet and
/// payload fields are large and repeat what the packets hold; `evebox`
/// and `tags` are added by EveBox, and `evebox.history` can hold user
/// names and comments.
const STRIPPED_FIELDS: &[&str] = &["packet", "payload", "payload_printable", "evebox", "tags"];

/// First line of the packet's field comment. Wireshark shows a
/// multi-line comment as its first line with the rest folded beneath
/// it, so without a label the first field would look like the parent
/// of the others. It has no `key: value` shape, so a parser skips it.
const FIELDS_LABEL: &str = "Event details";

/// Said in the file summary and on the packet when the packet was built
/// from an event's payload: its headers are EveBox's, not the wire's.
/// Worded without a `key: value` shape, so a parser of the packet's
/// comments skips it.
const PAYLOAD_PACKET_NOTE: &str =
    "Packet built by EveBox from the event's payload; its headers were not captured";

/// Longest summary value, in bytes.
const MAX_SUMMARY_VALUE: usize = 1024;

/// Wireshark's Community ID dissector uses seed 0 by default, so a
/// value computed with it can be pasted into a Wireshark filter.
const COMMUNITY_ID_SEED: u16 = 0;

/// What a download was asked for, once the request has been resolved.
pub(crate) struct Request<'a> {
    /// The datastore id of the event, for an event request.
    pub(crate) event_id: Option<&'a str>,
    /// The event's `_source`.
    pub(crate) event: Option<&'a Value>,
    /// The effective packet filter; `None` is all packets.
    pub(crate) filter: Option<&'a PcapFilter>,
    /// The effective filter as the audit log describes it.
    pub(crate) filter_description: &'a str,
    /// The time window as `start..end`.
    pub(crate) window: &'a str,
    /// The resolved capture source name.
    pub(crate) source: &'a str,
    /// When the request was made.
    pub(crate) extracted: &'a DateTime,
}

pub(crate) fn build(request: &Request) -> Metadata {
    let event_comment = request.event.and_then(event_comment);

    let mut section_comments = vec![summary(request, event_comment.is_some())];
    section_comments.extend(event_comment);

    let sensor = request.event.and_then(sensor_identity).map(sanitize);
    let source = sanitize(request.source);
    let if_description = match sensor {
        Some(sensor) => format!("sensor {sensor}, source {source}"),
        None => format!("source {source}"),
    };

    Metadata {
        userappl: format!("EveBox {}", crate::version::version()),
        section_comments,
        if_name: request
            .event
            .and_then(|event| event["in_iface"].as_str())
            .map(sanitize),
        if_description: Some(if_description),
        if_filter: filter_expression(request.filter),
        annotation: annotation(request),
    }
}

/// A capture made from one event alone: its logged packet, or its
/// payload inside headers built by EveBox.
pub(crate) struct EventCapture<'a> {
    /// The datastore id of the event, when the client sent it.
    pub(crate) event_id: Option<&'a str>,
    pub(crate) event: &'a Value,
    /// The one packet in the capture.
    pub(crate) packet: &'a EventPacket,
    /// When the request was made.
    pub(crate) extracted: &'a DateTime,
}

/// Metadata for a capture made from one event alone. Its one packet is
/// the event's, so it is always the annotated one. Nothing was read
/// from a capture source: there is no window and no filter, and a
/// packet built from a payload was never on an interface.
pub(crate) fn build_for_event(capture: &EventCapture) -> Metadata {
    let event = capture.event;
    let event_comment = event_comment(event);
    let (source, built_note) = match capture.packet.origin {
        EventPacketOrigin::Packet => ("event packet", None),
        EventPacketOrigin::Payload => ("event payload", Some(PAYLOAD_PACKET_NOTE)),
    };

    let mut lines = summary_head(capture.event_id, Some(event), event_comment.is_some());
    push_line(&mut lines, "source", source);
    if let Some(note) = built_note {
        push_line(&mut lines, "note", note);
    }
    push_line(&mut lines, "extracted", &capture.extracted.to_rfc3339_utc());
    let mut section_comments = vec![lines.join("\n")];
    section_comments.extend(event_comment);

    let if_description = match sensor_identity(event).map(sanitize) {
        Some(sensor) => format!("sensor {sensor}, source {source}"),
        None => format!("source {source}"),
    };
    let logged = capture.packet.origin == EventPacketOrigin::Packet;

    let mut comments = packet_comments(event, capture.event_id);
    comments.extend(built_note.map(str::to_string));
    let (ts_sec, ts_usec) = capture.packet.record_timestamp();

    Metadata {
        userappl: format!("EveBox {}", crate::version::version()),
        section_comments,
        if_name: event["in_iface"].as_str().filter(|_| logged).map(sanitize),
        if_description: Some(if_description),
        if_filter: None,
        annotation: Some(Annotation {
            ts_sec,
            ts_usec,
            packet: Some(capture.packet.data.clone()),
            comments,
        }),
    }
}

/// The request summary on the section header: one `key: value` per
/// line, lines left out when unknown. Not a stable format.
fn summary(request: &Request, event_embedded: bool) -> String {
    let mut lines = summary_head(request.event_id, request.event, event_embedded);
    push_line(&mut lines, "window", request.window);
    push_line(&mut lines, "filter", request.filter_description);
    push_line(&mut lines, "source", request.source);
    push_line(&mut lines, "extracted", &request.extracted.to_rfc3339_utc());
    lines.join("\n")
}

fn push_line(lines: &mut Vec<String>, key: &str, value: &str) {
    lines.push(format!("{key}: {}", sanitize(value)));
}

/// The title of the summary and its lines about the event.
fn summary_head(
    event_id: Option<&str>,
    event: Option<&Value>,
    event_embedded: bool,
) -> Vec<String> {
    let mut lines = vec!["EveBox packet capture".to_string()];
    let mut line = |key: &str, value: &str| push_line(&mut lines, key, value);

    if let Some(event_id) = event_id {
        line("event-id", event_id);
    }
    if let Some(event) = event {
        if let Some(event_type) = event["event_type"].as_str() {
            line("event-type", event_type);
        }
        if let Some(signature) = signature(&event["alert"]) {
            line("signature", &signature);
        }
        if let Some(sensor) = sensor_identity(event) {
            line("sensor", sensor);
        }
        if let Some(flow_id) = scalar(&event["flow_id"]) {
            line("flow-id", &flow_id);
        }
        let computed = event_community_id(event);
        if let Some(computed) = &computed {
            line("community-id", computed);
            // A sensor value that differs means the sensor hashes with
            // another seed; Wireshark will not reproduce that one.
            if let Some(logged) = event["community_id"].as_str()
                && logged != computed
            {
                line("sensor-community-id", logged);
            }
        }
        if let Some(timestamp) = event["timestamp"].as_str() {
            line("timestamp", timestamp);
        }
        if !event_embedded {
            line("event", "omitted (too large)");
        }
    }
    lines
}

/// The `evebox.event=` comment: the event as compact JSON without the
/// stripped fields, or `None` when it does not fit a pcapng option.
fn event_comment(event: &Value) -> Option<String> {
    let mut event = event.clone();
    if let Some(fields) = event.as_object_mut() {
        for field in STRIPPED_FIELDS {
            fields.remove(*field);
        }
    }
    let comment = format!("{EVENT_COMMENT_PREFIX}{event}");
    (comment.len() <= MAX_OPTION_LEN).then_some(comment)
}

/// The comments for the packet that raised the event.
///
/// Only a request filtered to the event's own flow is annotated: every
/// packet in the stream then belongs to that flow, so a packet with the
/// event's timestamp is the one that raised it. With a user filter or
/// an all-packets window another flow can share the timestamp, and
/// annotating the wrong packet is worse than annotating none.
///
/// An event that carries its packet is matched on those bytes instead
/// of the timestamp alone, see [`Annotation`].
fn annotation(request: &Request) -> Option<Annotation> {
    let event = request.event?;
    if !matches!(request.filter, Some(PcapFilter::Flow(_))) {
        return None;
    }
    let timestamp = crate::datetime::parse(event["timestamp"].as_str()?, None).ok()?;
    let ts_sec = u32::try_from(timestamp.datetime.unix_timestamp()).ok()?;
    let ts_usec = timestamp.datetime.microsecond();

    Some(Annotation {
        ts_sec,
        ts_usec,
        packet: event_packet(event),
        comments: packet_comments(event, request.event_id),
    })
}

/// The packet as Suricata logged it with the event, when it did.
fn event_packet(event: &Value) -> Option<Vec<u8>> {
    let packet = BASE64_STANDARD.decode(event["packet"].as_str()?).ok()?;
    (!packet.is_empty()).then_some(packet)
}

/// What the event is, as two comments for its packet: a headline, then
/// the event's fields under a label line, one `key: value` per line,
/// lines left out when unknown.
///
/// The headline stands alone, so it works as a packet list column.
/// Wireshark shows the second comment as one collapsed entry and treats
/// each of its lines as a comment of its own, so a field can still be
/// matched exactly, as in
/// `frame.comment == "alert.signature_id: 2024897"`. A key is the
/// field's path in the EVE event, the same name EveBox and Suricata
/// users already search by. The keys and the `key: value` shape are a
/// stable format that scripts and Wireshark plugins may parse: add
/// keys, do not rename them. The headline is for people.
///
/// The event itself is not repeated here; it is in the section header.
fn packet_comments(event: &Value, event_id: Option<&str>) -> Vec<String> {
    let event_type = event["event_type"].as_str();
    let alert = &event["alert"];
    let text = |value: &Value| value.as_str().map(str::to_string);
    let fields = [
        ("alert.action", text(&alert["action"])),
        ("alert.severity", scalar(&alert["severity"])),
        ("alert.category", text(&alert["category"])),
        ("alert.gid", scalar(&alert["gid"])),
        ("alert.signature_id", scalar(&alert["signature_id"])),
        ("alert.rev", scalar(&alert["rev"])),
        ("alert.signature", text(&alert["signature"])),
        // What the application layer saw. The packet Suricata reports
        // an alert on is often not the one holding the matched value,
        // so these say what the event was about.
        ("app_proto", text(&event["app_proto"])),
        ("tls.sni", text(&event["tls"]["sni"])),
        ("http.hostname", text(&event["http"]["hostname"])),
        ("http.url", text(&event["http"]["url"])),
        // The first query name, under one key whichever DNS format
        // the event uses.
        ("dns.rrname", dns_rrname(&event["dns"]).map(str::to_string)),
        ("event_type", event_type.map(str::to_string)),
        // The datastore id; the one key that is not an EVE field.
        ("event_id", event_id.map(str::to_string)),
    ];
    let lines: Vec<String> = fields
        .into_iter()
        .filter_map(|(key, value)| Some(format!("{key}: {}", sanitize(&value?))))
        .collect();

    let mut comments = vec![packet_headline(event_type, alert)];
    if !lines.is_empty() {
        comments.push(format!("{FIELDS_LABEL}\n{}", lines.join("\n")));
    }
    comments
}

/// `Suricata alert: <signature> [gid:sid:rev]`, or `Suricata event:
/// <type>` for an event that is not an alert. The signature comes
/// first so the line still reads when a column cuts it short.
fn packet_headline(event_type: Option<&str>, alert: &Value) -> String {
    if event_type != Some("alert") {
        return format!(
            "Suricata event: {}",
            sanitize(event_type.unwrap_or("unknown"))
        );
    }
    let details: Vec<String> = [
        alert["signature"].as_str().map(sanitize),
        signature_ids(alert).map(|ids| sanitize(&ids)),
    ]
    .into_iter()
    .flatten()
    .collect();
    if details.is_empty() {
        "Suricata alert".to_string()
    } else {
        format!("Suricata alert: {}", details.join(" "))
    }
}

/// The first DNS query name, wherever the event's DNS format keeps it.
fn dns_rrname(dns: &Value) -> Option<&str> {
    [
        &dns["rrname"],
        &dns["queries"][0]["rrname"],
        &dns["query"][0]["rrname"],
    ]
    .into_iter()
    .find_map(Value::as_str)
}

/// `[gid:sid:rev] signature` for an alert.
fn signature(alert: &Value) -> Option<String> {
    let parts: Vec<String> = [
        signature_ids(alert),
        alert["signature"].as_str().map(str::to_string),
    ]
    .into_iter()
    .flatten()
    .collect();
    (!parts.is_empty()).then(|| parts.join(" "))
}

/// `[gid:sid:rev]` for an alert, with `?` for a missing id.
fn signature_ids(alert: &Value) -> Option<String> {
    let ids = [&alert["gid"], &alert["signature_id"], &alert["rev"]].map(scalar);
    ids.iter().any(Option::is_some).then(|| {
        let ids = ids.map(|id| id.unwrap_or_else(|| "?".to_string()));
        format!("[{}]", ids.join(":"))
    })
}

/// A string or number field as text.
fn scalar(value: &Value) -> Option<String> {
    match value {
        Value::String(value) => Some(value.clone()),
        Value::Number(value) => Some(value.to_string()),
        _ => None,
    }
}

/// The event's Community ID, computed here from its addresses, ports
/// and protocol rather than read from the event: sensors may hash with
/// another seed, or not log one at all.
fn event_community_id(event: &Value) -> Option<String> {
    let selector = pcap::selector_from_event(event).ok()?;
    let ports = match (selector.a.1, selector.b.1) {
        (Some(src), Some(dst)) => Ports::Transport(src, dst),
        (None, None) => Ports::Icmp(
            u8::try_from(event["icmp_type"].as_u64()?).ok()?,
            u8::try_from(event["icmp_code"].as_u64()?).ok()?,
        ),
        _ => return None,
    };
    community_id(
        COMMUNITY_ID_SEED,
        selector.a.0,
        selector.b.0,
        selector.proto,
        ports,
    )
}

/// The effective filter as a libpcap expression for `if_filter`: the
/// user's expression, or the base rendering of the derived flow. Left
/// out for all-packets requests and when it does not fit an option.
fn filter_expression(filter: Option<&PcapFilter>) -> Option<String> {
    let expression = match filter? {
        PcapFilter::Expression(expression) => expression.clone(),
        PcapFilter::Flow(selector) => selector.to_bpf(),
    };
    // The option value is the expression behind a one-byte type code.
    (expression.len() < MAX_OPTION_LEN).then_some(expression)
}

/// A summary value made safe to show: control characters become
/// spaces, so a value cannot forge another line, and the length is
/// bounded. The Unicode line and paragraph separators go too. Wireshark
/// only breaks a comment at a line feed, but a script may split lines
/// the Unicode way, as Python's `splitlines` does.
fn sanitize(value: &str) -> String {
    let mut out = String::with_capacity(value.len().min(MAX_SUMMARY_VALUE));
    for c in value.chars() {
        let breaks_line = c.is_control() || matches!(c, '\u{2028}' | '\u{2029}');
        let c = if breaks_line { ' ' } else { c };
        if out.len() + c.len_utf8() > MAX_SUMMARY_VALUE {
            break;
        }
        out.push(c);
    }
    out
}

#[cfg(test)]
mod test {
    use super::*;
    use serde_json::json;

    fn alert_event() -> Value {
        json!({
            "timestamp": "2026-11-21T10:00:00.000200+0000",
            "event_type": "alert",
            "host": "sensor-1",
            "in_iface": "eth0",
            "flow_id": 1234567890123456u64,
            "proto": "TCP",
            "src_ip": "10.0.0.1",
            "src_port": 40000,
            "dest_ip": "93.184.216.34",
            "dest_port": 80,
            "alert": {
                "action": "allowed",
                "gid": 1,
                "signature_id": 2024897,
                "rev": 3,
                "signature": "ET MALWARE Example",
                "category": "A Network Trojan was detected",
                "severity": 1,
            },
        })
    }

    fn flow_filter(event: &Value) -> PcapFilter {
        PcapFilter::Flow(pcap::selector_from_event(event).unwrap())
    }

    fn extracted() -> DateTime {
        crate::datetime::parse("2026-11-21T10:05:00Z", None).unwrap()
    }

    /// Metadata for an event request filtered to the event's flow.
    fn build_for(event: &Value) -> Metadata {
        build_with(Some(event), Some(&flow_filter(event)))
    }

    fn build_with(event: Option<&Value>, filter: Option<&PcapFilter>) -> Metadata {
        build(&Request {
            event_id: event.map(|_| "event-1"),
            event,
            filter,
            filter_description: "the filter",
            window: "start..end",
            source: "local",
            extracted: &extracted(),
        })
    }

    /// The fields of the packet's second comment, below its label.
    fn packet_fields(annotation: &Annotation) -> Vec<&str> {
        let mut lines = annotation.comments[1].lines();
        assert_eq!(lines.next(), Some("Event details"));
        lines.collect()
    }

    fn summary_lines(metadata: &Metadata) -> Vec<&str> {
        metadata.section_comments[0].lines().collect()
    }

    fn summary_value<'a>(metadata: &'a Metadata, key: &str) -> Option<&'a str> {
        summary_lines(metadata)
            .into_iter()
            .find_map(|line| line.strip_prefix(&format!("{key}: ")))
    }

    #[test]
    fn test_event_request() {
        let event = alert_event();
        let metadata = build_for(&event);

        assert_eq!(
            metadata.userappl,
            format!("EveBox {}", crate::version::version())
        );
        assert_eq!(
            summary_lines(&metadata),
            vec![
                "EveBox packet capture",
                "event-id: event-1",
                "event-type: alert",
                "signature: [1:2024897:3] ET MALWARE Example",
                "sensor: sensor-1",
                "flow-id: 1234567890123456",
                "community-id: 1:knHg8rotno0xvF8isXGPECK1OS8=",
                "timestamp: 2026-11-21T10:00:00.000200+0000",
                "window: start..end",
                "filter: the filter",
                "source: local",
                "extracted: 2026-11-21T10:05:00.000000Z",
            ]
        );

        // The event travels as compact JSON that parses back to itself.
        assert_eq!(metadata.section_comments.len(), 2);
        let embedded = metadata.section_comments[1]
            .strip_prefix("evebox.event=")
            .unwrap();
        assert!(!embedded.contains('\n'));
        assert_eq!(serde_json::from_str::<Value>(embedded).unwrap(), event);

        assert_eq!(metadata.if_name.as_deref(), Some("eth0"));
        assert_eq!(
            metadata.if_description.as_deref(),
            Some("sensor sensor-1, source local")
        );
        assert_eq!(
            metadata.if_filter,
            Some(pcap::selector_from_event(&event).unwrap().to_bpf())
        );

        let annotation = metadata.annotation.unwrap();
        assert_eq!(annotation.ts_sec, 1_795_255_200);
        assert_eq!(annotation.ts_usec, 200);
        assert_eq!(
            annotation.comments,
            vec![
                "Suricata alert: ET MALWARE Example [1:2024897:3]".to_string(),
                [
                    "Event details",
                    "alert.action: allowed",
                    "alert.severity: 1",
                    "alert.category: A Network Trojan was detected",
                    "alert.gid: 1",
                    "alert.signature_id: 2024897",
                    "alert.rev: 3",
                    "alert.signature: ET MALWARE Example",
                    "event_type: alert",
                    "event_id: event-1",
                ]
                .join("\n"),
            ]
        );
    }

    #[test]
    fn test_community_id_ignores_the_event_value() {
        // Without a logged value, and with one that agrees, only the
        // computed line is written.
        let mut event = alert_event();
        let computed = "1:knHg8rotno0xvF8isXGPECK1OS8=";
        let metadata = build_for(&event);
        assert_eq!(summary_value(&metadata, "community-id"), Some(computed));
        assert_eq!(summary_value(&metadata, "sensor-community-id"), None);

        event["community_id"] = json!(computed);
        let metadata = build_for(&event);
        assert_eq!(summary_value(&metadata, "community-id"), Some(computed));
        assert_eq!(summary_value(&metadata, "sensor-community-id"), None);

        // A sensor hashing with another seed logs a different value: it
        // is reported beside the computed one and stays in the event.
        let seeded = "1:7tWygBzlF5e7+73Od4C84sOHfXw=";
        event["community_id"] = json!(seeded);
        let metadata = build_for(&event);
        assert_eq!(summary_value(&metadata, "community-id"), Some(computed));
        assert_eq!(
            summary_value(&metadata, "sensor-community-id"),
            Some(seeded)
        );
        assert!(metadata.section_comments[1].contains(seeded));
    }

    #[test]
    fn test_community_id_for_icmp() {
        let mut event = json!({
            "timestamp": "2026-11-21T10:00:00.000200+0000",
            "event_type": "alert",
            "proto": "ICMP",
            "src_ip": "192.168.0.89",
            "dest_ip": "192.168.0.1",
            "icmp_type": 8,
            "icmp_code": 0,
        });
        let metadata = build_for(&event);
        assert_eq!(
            summary_value(&metadata, "community-id"),
            Some("1:X0snYXpgwiv9TZtqg64sgzUn6Dk=")
        );

        // No ICMP type and code, or a protocol that is not covered:
        // no line at all.
        event.as_object_mut().unwrap().remove("icmp_code");
        assert_eq!(summary_value(&build_for(&event), "community-id"), None);
        event["proto"] = json!("GRE");
        assert_eq!(summary_value(&build_for(&event), "community-id"), None);
    }

    #[test]
    fn test_stripped_fields() {
        let mut event = alert_event();
        event["packet"] = json!("AAAA");
        event["payload"] = json!("BBBB");
        event["payload_printable"] = json!("....");
        event["tags"] = json!(["evebox.archived"]);
        event["evebox"] = json!({"history": [{"username": "analyst", "comment": "private"}]});
        event["http"] = json!({"hostname": "example.com"});
        let metadata = build_for(&event);

        let embedded: Value = serde_json::from_str(
            metadata.section_comments[1]
                .strip_prefix("evebox.event=")
                .unwrap(),
        )
        .unwrap();
        // Everything but the stripped fields is the event unmodified.
        assert_eq!(embedded, {
            let mut expected = alert_event();
            expected["http"] = json!({"hostname": "example.com"});
            expected
        });
        for comment in &metadata.section_comments {
            assert!(!comment.contains("analyst"));
            assert!(!comment.contains("private"));
        }
    }

    #[test]
    fn test_oversized_event_is_omitted_with_a_note() {
        let mut event = alert_event();
        event["http"] = json!({"url": "x".repeat(MAX_OPTION_LEN)});
        let metadata = build_for(&event);

        assert_eq!(metadata.section_comments.len(), 1);
        assert_eq!(
            summary_value(&metadata, "event"),
            Some("omitted (too large)")
        );
        // The packet is still found and described.
        let annotation = metadata.annotation.unwrap();
        assert_eq!(annotation.comments.len(), 2);
        assert!(annotation.comments[0].starts_with("Suricata alert: "));
        assert!(packet_fields(&annotation).contains(&"alert.signature_id: 2024897"));
    }

    #[test]
    fn test_largest_event_that_fits_is_embedded() {
        let mut event = json!({"timestamp": "2026-11-21T10:00:00.000200+0000", "pad": ""});
        let overhead = format!("evebox.event={event}").len();
        event["pad"] = json!("x".repeat(MAX_OPTION_LEN - overhead));
        let metadata = build_with(Some(&event), None);
        assert_eq!(metadata.section_comments[1].len(), MAX_OPTION_LEN);

        event["pad"] = json!("x".repeat(MAX_OPTION_LEN - overhead + 1));
        let metadata = build_with(Some(&event), None);
        assert_eq!(metadata.section_comments.len(), 1);
    }

    #[test]
    fn test_summary_values_are_sanitized() {
        let mut event = alert_event();
        event["alert"]["signature"] = json!("line one\nsource: forged\r\tend\u{7f}");
        event["host"] = json!("s".repeat(5000));
        event["in_iface"] = json!("eth0\nif");
        let metadata = build_for(&event);

        // Control characters cannot start a new summary line.
        assert_eq!(
            summary_value(&metadata, "signature"),
            Some("[1:2024897:3] line one source: forged  end ")
        );
        assert_eq!(
            summary_lines(&metadata)
                .iter()
                .filter(|line| line.starts_with("source: "))
                .count(),
            1
        );
        assert_eq!(summary_value(&metadata, "sensor").unwrap().len(), 1024);
        assert_eq!(metadata.if_name.as_deref(), Some("eth0 if"));
        let description = metadata.if_description.unwrap();
        assert_eq!(description.len(), "sensor , source local".len() + 1024);

        // The same holds on the packet: the headline is one line, and
        // a value cannot add a line to the fields.
        let annotation = metadata.annotation.unwrap();
        assert_eq!(annotation.comments[0].lines().count(), 1);
        let fields = packet_fields(&annotation);
        assert!(fields.contains(&"alert.signature: line one source: forged  end "));
        assert!(!fields.iter().any(|line| line.starts_with("source: ")));
        assert_eq!(
            fields.len(),
            packet_fields(&build_for(&alert_event()).annotation.unwrap()).len()
        );
    }

    /// A value from the network, a URL say, can hold line breaks that
    /// are not control characters. They must not start a line either.
    #[test]
    fn test_sanitize_removes_unicode_line_breaks() {
        assert_eq!(
            sanitize("/a\u{2028}alert.signature_id: 1\u{2029}b\u{85}c"),
            "/a alert.signature_id: 1 b c"
        );

        let mut event = alert_event();
        event["http"] = json!({ "url": "/a\u{2028}alert.signature_id: 1" });
        let annotation = build_for(&event).annotation.unwrap();
        let fields = packet_fields(&annotation);
        assert!(fields.contains(&"http.url: /a alert.signature_id: 1"));
        // Split the way a Unicode-aware reader would.
        let forged = annotation.comments[1]
            .split(['\n', '\u{2028}', '\u{2029}'])
            .filter(|line| line.starts_with("alert.signature_id: "))
            .count();
        assert_eq!(forged, 1);
    }

    #[test]
    fn test_sanitize_truncates_on_a_character_boundary() {
        // 'é' is two bytes: 1024 bytes cannot end with half of one.
        let value = format!("a{}", "é".repeat(600));
        let sanitized = sanitize(&value);
        assert_eq!(sanitized.len(), 1023);
        assert!(value.starts_with(&sanitized));
    }

    #[test]
    fn test_non_alert_packet_summary() {
        let mut event = alert_event();
        event["event_type"] = json!("http");
        event.as_object_mut().unwrap().remove("alert");
        let metadata = build_for(&event);
        assert_eq!(summary_value(&metadata, "signature"), None);
        assert_eq!(
            metadata.annotation.unwrap().comments,
            [
                "Suricata event: http",
                "Event details\nevent_type: http\nevent_id: event-1"
            ]
        );
    }

    /// The packet Suricata reports an alert on is often a bare ACK, so
    /// the fields say what the application layer saw.
    #[test]
    fn test_packet_fields_carry_application_layer_context() {
        let mut event = alert_event();
        event["app_proto"] = json!("tls");
        event["tls"] = json!({"sni": "example.com", "version": "TLS 1.3"});
        let fields = build_for(&event).annotation.unwrap().comments[1].clone();
        let fields: Vec<&str> = fields.lines().collect();
        assert_eq!(
            fields[fields.len() - 4..],
            [
                "app_proto: tls",
                "tls.sni: example.com",
                "event_type: alert",
                "event_id: event-1"
            ]
        );

        let mut event = alert_event();
        event["app_proto"] = json!("http");
        event["http"] = json!({"hostname": "example.com", "url": "/a?b=c"});
        let annotation = build_for(&event).annotation.unwrap();
        let fields = packet_fields(&annotation);
        assert!(fields.contains(&"http.hostname: example.com"));
        assert!(fields.contains(&"http.url: /a?b=c"));

        // The query name, in each place a DNS event format keeps it.
        for dns in [
            json!({"rrname": "example.com"}),
            json!({"queries": [{"rrname": "example.com"}, {"rrname": "other"}]}),
            json!({"query": [{"rrname": "example.com"}]}),
        ] {
            let mut event = alert_event();
            event["dns"] = dns;
            let annotation = build_for(&event).annotation.unwrap();
            assert!(
                packet_fields(&annotation).contains(&"dns.rrname: example.com"),
                "{}",
                event["dns"]
            );
        }
    }

    #[test]
    fn test_partial_alert_details() {
        let mut event = alert_event();
        event["alert"] = json!({"signature_id": 2000001});
        let metadata = build_for(&event);
        assert_eq!(summary_value(&metadata, "signature"), Some("[?:2000001:?]"));
        // Unknown fields are left out; the headline marks the ids it
        // does not have.
        assert_eq!(
            metadata.annotation.unwrap().comments,
            [
                "Suricata alert: [?:2000001:?]",
                "Event details\nalert.signature_id: 2000001\nevent_type: alert\nevent_id: event-1"
            ]
        );

        event["alert"] = json!({"signature": "Only a name"});
        assert_eq!(
            build_for(&event).annotation.unwrap().comments,
            [
                "Suricata alert: Only a name",
                "Event details\nalert.signature: Only a name\nevent_type: alert\nevent_id: event-1"
            ]
        );

        event["alert"] = json!({});
        assert_eq!(
            build_for(&event).annotation.unwrap().comments[0],
            "Suricata alert"
        );

        // An event with no type has a headline and its id.
        let object = event.as_object_mut().unwrap();
        object.remove("alert");
        object.remove("event_type");
        assert_eq!(
            build_for(&event).annotation.unwrap().comments,
            [
                "Suricata event: unknown",
                "Event details\nevent_id: event-1"
            ]
        );
    }

    #[test]
    fn test_annotation_carries_the_event_packet() {
        let mut event = alert_event();
        assert_eq!(build_for(&event).annotation.unwrap().packet, None);

        event["packet"] = json!("AQIDBA==");
        let metadata = build_for(&event);
        assert_eq!(metadata.annotation.unwrap().packet, Some(vec![1, 2, 3, 4]));
        // The bytes find the packet; they are still not embedded.
        assert!(!metadata.section_comments[1].contains("AQIDBA"));

        // A packet that is empty or not base64 leaves the timestamp.
        for packet in [json!(""), json!("not base64!"), json!(7)] {
            event["packet"] = packet;
            assert_eq!(build_for(&event).annotation.unwrap().packet, None);
        }
    }

    #[test]
    fn test_no_annotation_without_the_event_flow_filter() {
        let event = alert_event();

        // A user expression: the event and filter are still recorded.
        let expression = PcapFilter::Expression("tcp port 80".to_string());
        let metadata = build_with(Some(&event), Some(&expression));
        assert!(metadata.annotation.is_none());
        assert_eq!(metadata.section_comments.len(), 2);
        assert_eq!(metadata.if_filter.as_deref(), Some("tcp port 80"));

        // All packets in a window around the event.
        let metadata = build_with(Some(&event), None);
        assert!(metadata.annotation.is_none());
        assert_eq!(metadata.section_comments.len(), 2);
        assert_eq!(metadata.if_filter, None);
    }

    #[test]
    fn test_standalone_request() {
        let expression = PcapFilter::Expression("udp".to_string());
        let metadata = build_with(None, Some(&expression));
        assert!(metadata.annotation.is_none());
        assert_eq!(
            summary_lines(&metadata),
            vec![
                "EveBox packet capture",
                "window: start..end",
                "filter: the filter",
                "source: local",
                "extracted: 2026-11-21T10:05:00.000000Z",
            ]
        );
        assert_eq!(metadata.section_comments.len(), 1);
        assert_eq!(metadata.if_name, None);
        assert_eq!(metadata.if_description.as_deref(), Some("source local"));
    }

    #[test]
    fn test_no_annotation_without_a_usable_timestamp() {
        let mut event = alert_event();
        let filter = flow_filter(&event);
        for timestamp in [
            json!(null),
            json!("not a time"),
            json!("1969-12-31T23:59:59Z"),
        ] {
            event["timestamp"] = timestamp;
            let metadata = build_with(Some(&event), Some(&filter));
            assert!(metadata.annotation.is_none(), "{}", event["timestamp"]);
            // The event is still in the section header.
            assert_eq!(metadata.section_comments.len(), 2);
        }
    }

    #[test]
    fn test_oversized_filter_is_omitted() {
        let fits = PcapFilter::Expression("x".repeat(MAX_OPTION_LEN - 1));
        assert!(build_with(None, Some(&fits)).if_filter.is_some());
        let oversized = PcapFilter::Expression("x".repeat(MAX_OPTION_LEN));
        assert!(build_with(None, Some(&oversized)).if_filter.is_none());
    }
}
