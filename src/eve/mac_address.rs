// SPDX-FileCopyrightText: (C) 2026 Jason Ish <jason@codemonkey.net>
// SPDX-License-Identifier: MIT

//! An Ethernet (MAC) address as Suricata logs it in `ether.src_mac` and
//! `ether.dest_mac`.

use std::fmt;
use std::str::FromStr;

/// A validated Ethernet address: six colon separated hex octets, held in
/// canonical lowercase form.
///
/// Parsing and deserializing validate once, so holders can use the
/// canonical value directly. It serializes as the plain string. Events
/// are still compared with it case-insensitively, as external producers
/// may log other cases.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub(crate) struct MacAddress(String);

#[derive(thiserror::Error, Debug, PartialEq, Eq)]
#[error(
    "invalid Ethernet address {0:?}, expected six colon separated hex octets like 00:1a:2b:3c:4d:5e"
)]
pub(crate) struct InvalidMacAddress(String);

impl MacAddress {
    /// The canonical lowercase form.
    pub(crate) fn as_str(&self) -> &str {
        &self.0
    }
}

impl FromStr for MacAddress {
    type Err = InvalidMacAddress;

    fn from_str(value: &str) -> Result<Self, Self::Err> {
        let trimmed = value.trim();
        let octets: Vec<&str> = trimmed.split(':').collect();
        let valid = octets.len() == 6
            && octets
                .iter()
                .all(|octet| octet.len() == 2 && octet.chars().all(|c| c.is_ascii_hexdigit()));
        if valid {
            Ok(Self(trimmed.to_ascii_lowercase()))
        } else {
            Err(InvalidMacAddress(value.to_string()))
        }
    }
}

impl fmt::Display for MacAddress {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl serde::Serialize for MacAddress {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.0)
    }
}

impl<'de> serde::Deserialize<'de> for MacAddress {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let value = String::deserialize(deserializer)?;
        value.parse().map_err(serde::de::Error::custom)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_to_canonical_lowercase() {
        let mac: MacAddress = "00:1A:2b:3C:4d:5E".parse().unwrap();
        assert_eq!(mac.as_str(), "00:1a:2b:3c:4d:5e");
        let mac: MacAddress = " 02:00:00:00:00:01 ".parse().unwrap();
        assert_eq!(mac.as_str(), "02:00:00:00:00:01");
        // Any syntactically valid address, including group addresses.
        for valid in [
            "00:00:00:00:00:00",
            "FF:FF:FF:FF:FF:FF",
            "01:00:5e:00:00:fb",
        ] {
            let mac: MacAddress = valid.parse().unwrap();
            assert_eq!(mac.as_str(), valid.to_ascii_lowercase());
        }
    }

    #[test]
    fn rejects_invalid_syntax() {
        for invalid in [
            "",
            "00:1a:2b:3c:4d",
            "00:1a:2b:3c:4d:5e:6f",
            "00-1a-2b-3c-4d-5e",
            "001a.2b3c.4d5e",
            "00:1a:2b:3c:4d:5g",
            "0:1a:2b:3c:4d:5e",
            "+0:1a:2b:3c:4d:5e",
            "00:1a:2b:3c:4d:5é",
            "00::1a:2b:3c:4d:5e",
        ] {
            assert_eq!(
                invalid.parse::<MacAddress>(),
                Err(InvalidMacAddress(invalid.to_string())),
                "{invalid:?}"
            );
        }
    }

    #[test]
    fn serde_validates_once_and_round_trips_the_canonical_string() {
        let mac: MacAddress =
            serde_json::from_value(serde_json::json!("02:00:5E:10:00:01")).unwrap();
        assert_eq!(serde_json::to_value(&mac).unwrap(), "02:00:5e:10:00:01");

        let err = serde_json::from_value::<MacAddress>(serde_json::json!("nope")).unwrap_err();
        assert!(
            err.to_string().contains("invalid Ethernet address"),
            "{err}"
        );
        assert!(serde_json::from_value::<MacAddress>(serde_json::json!(1)).is_err());
    }
}
