// SPDX-FileCopyrightText: (C) 2025 Jason Ish <jason@codemonkey.net>
// SPDX-License-Identifier: MIT

//! The idea here is an ingest "pipeline" for events. Its not really a
//! pipeline, but the idea is the same. Take in event event, and
//! return a modified, enriched, enhanced event.

use crate::sqlite::configdb::{ETHER_MAC_FIELD, ETHER_MAC_FIELDS, EventFilter, FilterOperator};

#[derive(Default, Debug)]
pub(crate) struct AutoArchive {
    filters: Vec<EventFilter>,
}

impl AutoArchive {
    pub(crate) fn add(&mut self, filter: &EventFilter) {
        if !filter.conditions.is_empty() && !self.filters.contains(filter) {
            self.filters.push(filter.clone());
        }
    }

    pub(crate) fn is_match(&self, event: &serde_json::Value) -> bool {
        self.matching_filter(event).is_some()
    }

    pub(crate) fn matching_filter(&self, event: &serde_json::Value) -> Option<&EventFilter> {
        self.filters.iter().find(|filter| {
            filter
                .conditions
                .iter()
                .all(|condition| condition_matches(event, condition))
        })
    }

    /// Whether the event matches a filter that covers its whole inbox
    /// group, so a group represented by it can be hidden before the
    /// background archive completes.
    ///
    /// Ethernet address filters are skipped: the inbox group key doesn't
    /// include the addresses, so other alerts of the group may not match
    /// and the group must stay visible.
    pub(crate) fn is_group_match(&self, event: &serde_json::Value) -> bool {
        self.filters.iter().any(|filter| {
            !filter.has_ether_mac_condition()
                && filter
                    .conditions
                    .iter()
                    .all(|condition| condition_matches(event, condition))
        })
    }

    pub(crate) fn filters(&self) -> &[EventFilter] {
        &self.filters
    }

    pub(crate) fn contains(&self, filter: &EventFilter) -> bool {
        self.filters.contains(filter)
    }

    pub(crate) fn remove(&mut self, filter: &EventFilter) {
        self.filters.retain(|candidate| candidate != filter);
    }
}

fn condition_matches(
    event: &serde_json::Value,
    condition: &crate::sqlite::configdb::FilterCondition,
) -> bool {
    match condition.op {
        FilterOperator::Eq if condition.field == ETHER_MAC_FIELD => {
            let Some(expected) = condition.value.as_str() else {
                return false;
            };
            ETHER_MAC_FIELDS.iter().any(|field| {
                value_matches(
                    event,
                    &field.split('.').collect::<Vec<_>>(),
                    &|value: &serde_json::Value| {
                        value
                            .as_str()
                            .is_some_and(|mac| mac.eq_ignore_ascii_case(expected))
                    },
                )
            })
        }
        FilterOperator::Eq => value_matches(
            event,
            &condition.field.split('.').collect::<Vec<_>>(),
            &|value: &serde_json::Value| value == &condition.value,
        ),
    }
}

fn value_matches(
    value: &serde_json::Value,
    path: &[&str],
    is_expected: &dyn Fn(&serde_json::Value) -> bool,
) -> bool {
    match value {
        serde_json::Value::Array(values) => values
            .iter()
            .any(|value| value_matches(value, path, is_expected)),
        _ if path.is_empty() => is_expected(value),
        serde_json::Value::Object(values) => values
            .get(path[0])
            .is_some_and(|value| value_matches(value, &path[1..], is_expected)),
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sqlite::configdb::{FilterAction, FilterCondition, FilterEntry, FilterOperator};

    #[test]
    fn existing_filter_shapes_still_match() {
        let event = json!({
            "host": "fw-east",
            "src_ip": "10.1.1.1",
            "dest_ip": "10.2.2.2",
            "alert": {"signature_id": 42},
        });
        for (sensor, src_ip, dest_ip) in [
            (None, None, None),
            (None, Some("10.1.1.1"), Some("10.2.2.2")),
            (Some("fw-east"), None, None),
            (Some("fw-east"), Some("10.1.1.1"), Some("10.2.2.2")),
        ] {
            let entry = FilterEntry {
                sensor: sensor.map(str::to_string),
                src_ip: src_ip.map(str::to_string),
                dest_ip: dest_ip.map(str::to_string),
                dns_rrname: None,
                tls_sni: None,
                mac: None,
                signature_id: 42,
                comment: None,
            };
            let mut auto_archive = AutoArchive::default();
            auto_archive.add(&EventFilter::from(&entry));
            assert!(auto_archive.is_match(&event));
        }
    }

    fn mac_filter(mac: &str, sensor: Option<&str>) -> EventFilter {
        EventFilter::from(&FilterEntry {
            sensor: sensor.map(str::to_string),
            src_ip: None,
            dest_ip: None,
            dns_rrname: None,
            tls_sni: None,
            mac: Some(mac.parse().unwrap()),
            signature_id: 2013504,
            comment: None,
        })
    }

    fn mac_alert(
        sid: u64,
        host: &str,
        src_ip: &str,
        src_mac: &str,
        dest_mac: &str,
    ) -> serde_json::Value {
        json!({
            "event_type": "alert",
            "host": host,
            "src_ip": src_ip,
            "dest_ip": "192.0.2.1",
            "ether": {"src_mac": src_mac, "dest_mac": dest_mac},
            "alert": {"signature_id": sid},
        })
    }

    const DEVICE: &str = "02:00:5e:10:00:01";
    const OTHER_DEVICE: &str = "02:00:5e:10:00:02";
    const GATEWAY: &str = "02:00:5e:10:00:fe";

    /// DHCP lease reuse: two devices alert on the same SID from the same
    /// IP. Only the selected device matches, from either endpoint, at any
    /// IP, and in any case.
    #[test]
    fn mac_filter_matches_device_not_lease() {
        let mut auto_archive = AutoArchive::default();
        auto_archive.add(&mac_filter(DEVICE, None));

        assert!(auto_archive.is_match(&mac_alert(2013504, "fw-east", "10.0.0.5", DEVICE, GATEWAY)));
        // Same SID, IP and sensor, different device holding the lease.
        assert!(!auto_archive.is_match(&mac_alert(
            2013504,
            "fw-east",
            "10.0.0.5",
            OTHER_DEVICE,
            GATEWAY
        )));
        // Endpoint flipped and a new IP.
        assert!(auto_archive.is_match(&mac_alert(
            2013504,
            "fw-east",
            "10.0.0.77",
            GATEWAY,
            DEVICE
        )));
        // Case differences in the event.
        assert!(auto_archive.is_match(&mac_alert(
            2013504,
            "fw-east",
            "10.0.0.5",
            &DEVICE.to_uppercase(),
            GATEWAY
        )));
        // Wrong SID.
        assert!(!auto_archive.is_match(&mac_alert(1, "fw-east", "10.0.0.5", DEVICE, GATEWAY)));
        // No Ethernet fields at all.
        assert!(!auto_archive.is_match(&json!({
            "event_type": "alert",
            "src_ip": "10.0.0.5",
            "alert": {"signature_id": 2013504},
        })));
        // The address in an unrelated field doesn't count.
        assert!(!auto_archive.is_match(&json!({
            "event_type": "alert",
            "alert": {"signature_id": 2013504},
            "dhcp": {"client_mac": DEVICE},
            "ether": {"src_mac": OTHER_DEVICE, "dest_mac": GATEWAY},
        })));
        // A substring or prefix is not equality.
        assert!(!auto_archive.is_match(&mac_alert(
            2013504,
            "fw-east",
            "10.0.0.5",
            &format!("{DEVICE}0"),
            GATEWAY
        )));
        // MAC filters never hide a whole inbox group.
        assert!(
            !auto_archive
                .is_group_match(&mac_alert(2013504, "fw-east", "10.0.0.5", DEVICE, GATEWAY))
        );
    }

    #[test]
    fn mac_filter_condition_value_case_is_ignored() {
        let filter = EventFilter {
            action: FilterAction::Archive,
            conditions: vec![FilterCondition {
                field: ETHER_MAC_FIELD.to_string(),
                op: FilterOperator::Eq,
                value: DEVICE.to_uppercase().into(),
            }],
        };
        let mut auto_archive = AutoArchive::default();
        auto_archive.add(&filter);
        assert!(auto_archive.is_match(&mac_alert(1, "fw-east", "10.0.0.5", GATEWAY, DEVICE)));
    }

    #[test]
    fn sensor_scoped_mac_filter_leaves_other_sensor() {
        let mut auto_archive = AutoArchive::default();
        auto_archive.add(&mac_filter(DEVICE, Some("fw-east")));
        assert!(auto_archive.is_match(&mac_alert(2013504, "fw-east", "10.0.0.5", DEVICE, GATEWAY)));
        assert!(
            !auto_archive.is_match(&mac_alert(2013504, "fw-west", "10.0.0.5", DEVICE, GATEWAY))
        );
    }

    #[test]
    fn non_mac_filters_still_hide_groups() {
        let mut auto_archive = AutoArchive::default();
        auto_archive.add(&EventFilter::from(&FilterEntry {
            sensor: None,
            src_ip: None,
            dest_ip: None,
            dns_rrname: None,
            tls_sni: None,
            mac: None,
            signature_id: 7,
            comment: None,
        }));
        assert!(auto_archive.is_group_match(&json!({"alert": {"signature_id": 7}})));
    }

    #[test]
    fn flexible_fields_and_arrays_match() {
        let src_ip_filter = EventFilter {
            action: FilterAction::Archive,
            conditions: vec![FilterCondition {
                field: "src_ip".to_string(),
                op: FilterOperator::Eq,
                value: "10.1.1.1".into(),
            }],
        };
        let mut auto_archive = AutoArchive::default();
        auto_archive.add(&src_ip_filter);
        assert!(auto_archive.is_match(&json!({"src_ip": "10.1.1.1"})));

        let dns_filter = EventFilter {
            action: FilterAction::Archive,
            conditions: vec![
                FilterCondition {
                    field: "alert.signature_id".to_string(),
                    op: FilterOperator::Eq,
                    value: 42.into(),
                },
                FilterCondition {
                    field: "dns.queries.rrname".to_string(),
                    op: FilterOperator::Eq,
                    value: "example.com".into(),
                },
            ],
        };
        let mut auto_archive = AutoArchive::default();
        auto_archive.add(&dns_filter);
        let event = json!({
            "alert": {"signature_id": 42},
            "dns": {
                "queries": [
                    {"rrname": "other.example"},
                    {"rrname": "example.com"},
                ],
            },
        });
        assert!(auto_archive.is_match(&event));

        let tls_filter = EventFilter {
            action: FilterAction::Archive,
            conditions: vec![FilterCondition {
                field: "tls.sni".to_string(),
                op: FilterOperator::Eq,
                value: "www.example.com".into(),
            }],
        };
        let mut auto_archive = AutoArchive::default();
        auto_archive.add(&tls_filter);
        assert!(auto_archive.is_match(&json!({
            "tls": {"sni": "www.example.com"},
        })));
        assert!(!auto_archive.is_match(&json!({
            "tls": {"sni": "other.example.com"},
        })));
    }
}
