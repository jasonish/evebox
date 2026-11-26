// SPDX-FileCopyrightText: (C) 2026 Jason Ish <jason@codemonkey.net>
// SPDX-License-Identifier: MIT

//! Community ID flow hashing, version 1.
//!
//! See <https://github.com/corelight/community-id-spec>. A Community ID
//! names a flow the same way whichever direction a packet travels, so
//! tools that compute it agree on which flow an event or packet
//! belongs to, provided they use the same seed.

use std::net::IpAddr;

use base64::prelude::*;
use sha1::{Digest, Sha1};

const IPPROTO_ICMP: u8 = 1;
const IPPROTO_TCP: u8 = 6;
const IPPROTO_UDP: u8 = 17;
const IPPROTO_ICMPV6: u8 = 58;
const IPPROTO_SCTP: u8 = 132;

/// What stands in the port fields of the hash input.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Ports {
    /// Source and destination port: TCP, UDP and SCTP.
    Transport(u16, u16),
    /// ICMP or ICMPv6 message type and code.
    Icmp(u8, u8),
}

/// The Community ID of a flow, or `None` when the protocol is not one
/// this covers (TCP, UDP, SCTP, ICMP, ICMPv6), the ports do not suit
/// the protocol, or the addresses are of different families.
pub(crate) fn community_id(
    seed: u16,
    src: IpAddr,
    dst: IpAddr,
    proto: u8,
    ports: Ports,
) -> Option<String> {
    // `one_way` flows have no reverse direction to agree with, so they
    // are hashed as seen instead of in a canonical order.
    let (src_port, dst_port, one_way) = match (proto, ports) {
        (IPPROTO_TCP | IPPROTO_UDP | IPPROTO_SCTP, Ports::Transport(src, dst)) => (src, dst, false),
        (IPPROTO_ICMP, Ports::Icmp(icmp_type, code)) => icmp_ports(icmp_type, code, icmp4_reply),
        (IPPROTO_ICMPV6, Ports::Icmp(icmp_type, code)) => icmp_ports(icmp_type, code, icmp6_reply),
        _ => return None,
    };
    let (src, dst) = match (src, dst) {
        (IpAddr::V4(src), IpAddr::V4(dst)) => (src.octets().to_vec(), dst.octets().to_vec()),
        (IpAddr::V6(src), IpAddr::V6(dst)) => (src.octets().to_vec(), dst.octets().to_vec()),
        _ => return None,
    };

    // The smaller endpoint goes first, comparing address then port.
    let ordered = one_way || (&src, src_port) <= (&dst, dst_port);
    let (first, second) = if ordered {
        ((&src, src_port), (&dst, dst_port))
    } else {
        ((&dst, dst_port), (&src, src_port))
    };

    let mut hasher = Sha1::new();
    hasher.update(seed.to_be_bytes());
    hasher.update(first.0);
    hasher.update(second.0);
    hasher.update([proto, 0]);
    hasher.update(first.1.to_be_bytes());
    hasher.update(second.1.to_be_bytes());
    Some(format!("1:{}", BASE64_STANDARD.encode(hasher.finalize())))
}

/// Map an ICMP type and code onto the port fields. A message type with
/// a counterpart (echo and echo reply, say) uses the two types, so both
/// directions hash alike; any other is one-way and uses type and code.
fn icmp_ports(icmp_type: u8, code: u8, counterpart: fn(u8) -> Option<u8>) -> (u16, u16, bool) {
    match counterpart(icmp_type) {
        Some(other) => (u16::from(icmp_type), u16::from(other), false),
        None => (u16::from(icmp_type), u16::from(code), true),
    }
}

/// The ICMP message type that answers, or is answered by, this one.
fn icmp4_reply(icmp_type: u8) -> Option<u8> {
    Some(match icmp_type {
        8 => 0,   // Echo.
        0 => 8,   // Echo reply.
        13 => 14, // Timestamp.
        14 => 13, // Timestamp reply.
        15 => 16, // Information request.
        16 => 15, // Information reply.
        10 => 9,  // Router solicitation.
        9 => 10,  // Router advertisement.
        17 => 18, // Address mask request.
        18 => 17, // Address mask reply.
        _ => return None,
    })
}

/// The ICMPv6 message type that answers, or is answered by, this one.
fn icmp6_reply(icmp_type: u8) -> Option<u8> {
    Some(match icmp_type {
        128 => 129, // Echo request.
        129 => 128, // Echo reply.
        130 => 131, // Multicast listener query.
        131 => 130, // Multicast listener report.
        133 => 134, // Router solicitation.
        134 => 133, // Router advertisement.
        135 => 136, // Neighbor solicitation.
        136 => 135, // Neighbor advertisement.
        139 => 140, // Node information query.
        140 => 139, // Node information response.
        144 => 145, // Home agent address discovery request.
        145 => 144, // Home agent address discovery reply.
        _ => return None,
    })
}

#[cfg(test)]
mod test {
    use super::*;

    fn id(seed: u16, src: &str, dst: &str, proto: u8, ports: Ports) -> Option<String> {
        community_id(
            seed,
            src.parse().unwrap(),
            dst.parse().unwrap(),
            proto,
            ports,
        )
    }

    /// Check a flow against the value Wireshark 4.7.4 computes for it
    /// at seed 0, in both directions.
    fn check(src: &str, dst: &str, proto: u8, ports: Ports, reverse: Ports, expected: &str) {
        assert_eq!(id(0, src, dst, proto, ports).as_deref(), Some(expected));
        assert_eq!(id(0, dst, src, proto, reverse).as_deref(), Some(expected));
    }

    fn transport(src: u16, dst: u16) -> (Ports, Ports) {
        (Ports::Transport(src, dst), Ports::Transport(dst, src))
    }

    #[test]
    fn test_tcp() {
        let (ports, reverse) = transport(40000, 80);
        check(
            "10.0.0.1",
            "93.184.216.34",
            6,
            ports,
            reverse,
            "1:knHg8rotno0xvF8isXGPECK1OS8=",
        );
        let (ports, reverse) = transport(34855, 80);
        check(
            "128.232.110.120",
            "66.35.250.204",
            6,
            ports,
            reverse,
            "1:LQU9qZlK+B5F3KDmev6m5PMibrg=",
        );
        let (ports, reverse) = transport(40000, 443);
        check(
            "2001:db8::1",
            "2001:db8::2",
            6,
            ports,
            reverse,
            "1:RYG3Msb11GthNt1OYXJouPzmrvA=",
        );
    }

    #[test]
    fn test_udp() {
        let (ports, reverse) = transport(54585, 53);
        check(
            "192.168.1.52",
            "8.8.8.8",
            17,
            ports,
            reverse,
            "1:d/FP5EW3wiY1vCndhwleRRKHowQ=",
        );
        let (ports, reverse) = transport(53, 4000);
        check(
            "2001:db8::2",
            "2001:db8::1",
            17,
            ports,
            reverse,
            "1:sH+XK6f7DLezGVDX3EcKVxKLTfI=",
        );
        // Equal addresses are ordered by port.
        let (ports, reverse) = transport(5000, 4000);
        check(
            "10.0.0.1",
            "10.0.0.1",
            17,
            ports,
            reverse,
            "1:23tA2ab9c5+62ZEGOyIOdl3m7pA=",
        );
    }

    #[test]
    fn test_sctp() {
        let (ports, reverse) = transport(7, 80);
        check(
            "192.168.170.8",
            "192.168.170.56",
            132,
            ports,
            reverse,
            "1:jQgCxbku+pNGw8WPbEc/TS/uTpQ=",
        );
        let (ports, reverse) = transport(5000, 80);
        check(
            "2001:db8::1",
            "2001:db8::2",
            132,
            ports,
            reverse,
            "1:z9CLPXtF6dPlGHFY5cYp3XKGuxI=",
        );
    }

    #[test]
    fn test_icmp() {
        // Echo and its reply are one flow.
        check(
            "192.168.0.89",
            "192.168.0.1",
            1,
            Ports::Icmp(8, 0),
            Ports::Icmp(0, 0),
            "1:X0snYXpgwiv9TZtqg64sgzUn6Dk=",
        );
        // Destination unreachable has no counterpart: each direction is
        // its own one-way flow.
        assert_eq!(
            id(0, "192.168.0.89", "192.168.0.1", 1, Ports::Icmp(3, 3)).as_deref(),
            Some("1:dPRpNwuTNOTQEtM23HPAdlCnrwc=")
        );
        assert_eq!(
            id(0, "192.168.0.1", "192.168.0.89", 1, Ports::Icmp(3, 3)).as_deref(),
            Some("1:ZouhgnVac3AK62b9tKlLG4N+dVQ=")
        );
    }

    #[test]
    fn test_icmpv6() {
        check(
            "fe80::200:86ff:fe05:80da",
            "fe80::260:97ff:fe07:69ea",
            58,
            Ports::Icmp(128, 0),
            Ports::Icmp(129, 0),
            "1:QrVnZEjGihSsEkRF1XxqheQ1Za8=",
        );
        // Neighbor solicitation and advertisement.
        check(
            "fe80::200:86ff:fe05:80da",
            "fe80::260:97ff:fe07:69ea",
            58,
            Ports::Icmp(135, 0),
            Ports::Icmp(136, 0),
            "1:dGHyGvjMfljg6Bppwm3bg0LO8TY=",
        );
        // A one-way type: MLDv2 listener report.
        assert_eq!(
            id(
                0,
                "fe80::200:86ff:fe05:80da",
                "ff02::16",
                58,
                Ports::Icmp(143, 0)
            )
            .as_deref(),
            Some("1:UonC0RDuvhmPVyKDKrgp3hLGLNc=")
        );
    }

    #[test]
    fn test_seed_changes_the_value() {
        let ports = Ports::Transport(40000, 80);
        let seeded = id(1, "10.0.0.1", "93.184.216.34", 6, ports).unwrap();
        assert_ne!(seeded, "1:knHg8rotno0xvF8isXGPECK1OS8=");
        assert!(seeded.starts_with("1:"));
        // The reverse direction still agrees under the same seed.
        assert_eq!(
            id(
                1,
                "93.184.216.34",
                "10.0.0.1",
                6,
                Ports::Transport(80, 40000)
            )
            .unwrap(),
            seeded
        );
    }

    #[test]
    fn test_uncovered_inputs() {
        // A protocol without a port mapping.
        assert_eq!(
            id(0, "10.0.0.1", "10.0.0.2", 47, Ports::Transport(0, 0)),
            None
        );
        // Ports that do not suit the protocol.
        assert_eq!(id(0, "10.0.0.1", "10.0.0.2", 6, Ports::Icmp(8, 0)), None);
        assert_eq!(
            id(0, "10.0.0.1", "10.0.0.2", 1, Ports::Transport(1, 2)),
            None
        );
        // Mixed address families.
        assert_eq!(
            id(0, "10.0.0.1", "2001:db8::1", 6, Ports::Transport(1, 2)),
            None
        );
    }
}
