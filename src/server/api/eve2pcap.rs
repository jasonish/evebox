// SPDX-FileCopyrightText: (C) 2020 Jason Ish <jason@codemonkey.net>
// SPDX-License-Identifier: MIT

use crate::datetime::DateTime;
use crate::pcap::pcapng::Transcoder;
use crate::server::ServerContext;
use crate::server::api::pcap::PcapFormat;
use crate::server::api::util::present;
use crate::server::main::SessionExtractor;
use crate::server::pcap::annotate;
use crate::util::pcap::{EventPacket, EventPacketOrigin};

use std::sync::Arc;

use axum::extract::{Extension, Form};
use axum::response::IntoResponse;
use serde::Deserialize;

use axum::http::HeaderMap;
use axum::http::header::{CONTENT_DISPOSITION, CONTENT_TYPE};

use crate::error::AppError;

#[derive(Deserialize, Debug)]
pub(crate) struct PcapForm {
    pub what: String,
    pub event: String,
    /// The capture file format: `pcap` (the default) or `pcapng`, which
    /// embeds the event's details.
    #[serde(default)]
    pub format: Option<String>,
    /// The event's id in the datastore. The event arrives as JSON, which
    /// does not hold it; a pcapng file names it when given.
    #[serde(default)]
    pub event_id: Option<String>,
}

pub(crate) async fn handler(
    Extension(_context): Extension<Arc<ServerContext>>,
    _session: SessionExtractor,
    Form(form): Form<PcapForm>,
) -> Result<impl IntoResponse, AppError> {
    let download = build(&form, &DateTime::now())?;

    let mut hmap = HeaderMap::new();
    hmap.insert(CONTENT_TYPE, download.format.content_type());
    let cs_hdr_value = format!("attachment; filename={}", download.filename);
    hmap.insert(CONTENT_DISPOSITION, cs_hdr_value.parse().unwrap());

    Ok((hmap, download.body))
}

/// A capture file made from one event.
struct Download {
    format: PcapFormat,
    filename: String,
    body: Vec<u8>,
}

/// Make the capture the form asks for. `now` is the time of the
/// request, recorded in a pcapng file.
fn build(form: &PcapForm, now: &DateTime) -> Result<Download, AppError> {
    let format = PcapFormat::parse(present(&form.format)).map_err(AppError::BadRequest)?;

    let event: serde_json::Value = serde_json::from_str(&form.event)
        .map_err(|err| AppError::BadRequest(format!("failed to decode event: {err}")))?;

    let origin = EventPacketOrigin::parse(&form.what)?;
    let packet = EventPacket::from_event(origin, &event)?;
    let classic = packet.to_pcap();

    let body = match format {
        PcapFormat::Pcap => classic,
        PcapFormat::Pcapng => {
            let metadata = annotate::build_for_event(&annotate::EventCapture {
                event_id: present(&form.event_id),
                event: &event,
                packet: &packet,
                extracted: now,
            });
            let mut transcoder = Transcoder::new(metadata);
            let mut out = Vec::new();
            // The classic file was made here, so this only fails on a
            // link type from the event that pcapng cannot hold.
            transcoder
                .push(&classic, &mut out)
                .and_then(|()| transcoder.finish())
                .map_err(|err| AppError::BadRequest(format!("cannot save as pcapng: {err}")))?;
            out
        }
    };

    Ok(Download {
        format,
        filename: format!("{}.{}", generate_filename(&event), format.as_str()),
        body,
    })
}

/// Generate a filename for the PCAP file based on the event
fn generate_filename(event: &serde_json::Value) -> String {
    if let Some(sid) = &event["alert"]["signature_id"].as_u64() {
        sid.to_string()
    } else {
        "event".to_string()
    }
}

#[cfg(test)]
mod test {
    use super::*;
    use crate::pcap::pcapng::testutil as ng;
    use base64::prelude::*;
    use serde_json::json;

    /// An Ethernet frame, as an alert logs its packet.
    fn frame() -> Vec<u8> {
        (0u8..60).collect()
    }

    fn event() -> serde_json::Value {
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
                "severity": 1,
            },
            "packet": BASE64_STANDARD.encode(frame()),
            "packet_info": { "linktype": 1 },
            "payload": BASE64_STANDARD.encode(b"GET / HTTP/1.1\r\n\r\n"),
            "evebox": { "history": [{ "username": "analyst" }] },
        })
    }

    fn form(what: &str, format: Option<&str>) -> PcapForm {
        PcapForm {
            what: what.to_string(),
            event: event().to_string(),
            format: format.map(str::to_string),
            event_id: Some("event-1".to_string()),
        }
    }

    fn now() -> DateTime {
        crate::datetime::parse("2026-11-21T10:05:00Z", None).unwrap()
    }

    fn download(what: &str, format: Option<&str>) -> Download {
        build(&form(what, format), &now()).unwrap()
    }

    /// Without a format, and with `pcap`, the download is the classic
    /// file it always was.
    #[test]
    fn classic_is_the_default_and_unchanged() {
        for what in ["packet", "payload"] {
            let origin = EventPacketOrigin::parse(what).unwrap();
            let expected = EventPacket::from_event(origin, &event()).unwrap().to_pcap();
            for format in [None, Some("pcap"), Some("")] {
                let download = download(what, format);
                assert_eq!(download.format, PcapFormat::Pcap);
                assert_eq!(download.filename, "2024897.pcap");
                assert_eq!(download.body, expected);
            }
        }
    }

    #[test]
    fn pcapng_packet_download_annotates_its_one_packet() {
        let download = download("packet", Some("pcapng"));
        assert_eq!(download.format, PcapFormat::Pcapng);
        assert_eq!(download.filename, "2024897.pcapng");

        let packets = ng::packets(&download.body);
        assert_eq!(packets.len(), 1);
        assert_eq!(packets[0].data, frame());
        assert_eq!(packets[0].timestamp, 1_795_255_200_000_200);
        assert_eq!(
            packets[0].comments[0],
            "Suricata alert: ET MALWARE Example [1:2024897:3]"
        );
        assert_eq!(packets[0].comments.len(), 2);
        let fields: Vec<&str> = packets[0].comments[1].lines().collect();
        assert_eq!(fields[0], "Event details");
        assert!(fields.contains(&"alert.signature_id: 2024897"));
        assert!(fields.contains(&"event_id: event-1"));

        // The file says where its packet came from; nothing was read
        // from a capture source, so there is no window or filter.
        let comments = ng::section_comments(&download.body);
        let summary: Vec<&str> = comments[0].lines().collect();
        assert_eq!(
            summary,
            vec![
                "EveBox packet capture",
                "event-id: event-1",
                "event-type: alert",
                "signature: [1:2024897:3] ET MALWARE Example",
                "sensor: sensor-1",
                "flow-id: 1234567890123456",
                "community-id: 1:knHg8rotno0xvF8isXGPECK1OS8=",
                "timestamp: 2026-11-21T10:00:00.000200+0000",
                "source: event packet",
                "extracted: 2026-11-21T10:05:00.000000Z",
            ]
        );

        // The event is embedded as in a flow download: without the
        // packet, the payload and what EveBox added.
        let embedded: serde_json::Value =
            serde_json::from_str(comments[1].strip_prefix("evebox.event=").unwrap()).unwrap();
        for stripped in ["packet", "payload", "evebox"] {
            assert!(embedded.get(stripped).is_none(), "{stripped}");
        }
        assert_eq!(embedded["alert"]["signature_id"], 2024897);

        // The logged packet was captured on the event's interface.
        let options = ng::interface_options(&download.body);
        assert!(options.contains(&(2, b"eth0".to_vec())));
        assert!(options.contains(&(3, b"sensor sensor-1, source event packet".to_vec())));
    }

    /// A packet built around a payload says so, in the file and on the
    /// packet, and claims no interface.
    #[test]
    fn pcapng_payload_download_says_the_packet_was_built() {
        let download = download("payload", Some("pcapng"));
        let note = "Packet built by EveBox from the event's payload; \
                    its headers were not captured";

        let packets = ng::packets(&download.body);
        assert_eq!(packets.len(), 1);
        assert!(packets[0].data.ends_with(b"GET / HTTP/1.1\r\n\r\n"));
        assert_eq!(
            packets[0].comments[0],
            "Suricata alert: ET MALWARE Example [1:2024897:3]"
        );
        assert!(packets[0].comments[1].starts_with("Event details\n"));
        assert_eq!(packets[0].comments[2..], [note.to_string()]);
        // A reader of `name: value` lines skips the note.
        assert!(!note.contains(": "));

        let comments = ng::section_comments(&download.body);
        let summary: Vec<&str> = comments[0].lines().collect();
        assert!(summary.contains(&"source: event payload"));
        assert!(summary.contains(&format!("note: {note}").as_str()));

        let options = ng::interface_options(&download.body);
        assert!(!options.iter().any(|(code, _)| *code == 2));
        assert!(options.contains(&(3, b"sensor sensor-1, source event payload".to_vec())));
    }

    /// The event id is optional: older pages do not send it.
    #[test]
    fn pcapng_without_an_event_id() {
        let mut form = form("packet", Some("pcapng"));
        form.event_id = None;
        let download = build(&form, &now()).unwrap();
        let packets = ng::packets(&download.body);
        assert!(!packets[0].comments[1].contains("event_id"));
        let comments = ng::section_comments(&download.body);
        assert!(!comments[0].contains("event-id"));
    }

    #[test]
    fn bad_requests_are_rejected() {
        let rejected = |form: PcapForm| build(&form, &now()).is_err();
        assert!(matches!(
            build(&form("packet", Some("pcapx")), &now()),
            Err(AppError::BadRequest(_))
        ));
        assert!(rejected(form("flow", Some("pcapng"))));

        // An event without the part asked for.
        let mut event = event();
        event.as_object_mut().unwrap().remove("packet");
        let mut without_packet = form("packet", Some("pcapng"));
        without_packet.event = event.to_string();
        assert!(rejected(without_packet));

        // A link type pcapng cannot hold.
        let mut event = self::event();
        event["packet_info"]["linktype"] = json!(70_000);
        let mut bad_linktype = form("packet", Some("pcapng"));
        bad_linktype.event = event.to_string();
        assert!(matches!(
            build(&bad_linktype, &now()),
            Err(AppError::BadRequest(_))
        ));
    }
}
