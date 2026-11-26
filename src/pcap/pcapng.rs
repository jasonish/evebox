// SPDX-FileCopyrightText: (C) 2026 Jason Ish <jason@codemonkey.net>
// SPDX-License-Identifier: MIT

//! pcapng writer and classic-pcap to pcapng transcoder.
//!
//! The extraction engine and agents only ever produce classic pcap.
//! The server converts that stream to pcapng as it relays it, adding
//! the metadata (section comments, interface details and a comment on
//! one packet) carried in [`Metadata`]. The output is little-endian
//! with one section, one interface and microsecond timestamps.
//!
//! Pure: no I/O and no libpcap, so it builds on every platform.

use thiserror::Error;

use crate::util::pcap::{FILE_HEADER_LEN, PCAP_RECORD_HEADER_SIZE};

/// Classic pcap magic for little-endian, microsecond timestamps: the
/// only form `PcapWriter` emits.
const CLASSIC_MAGIC: u32 = 0xa1b2_c3d4;

/// A classic record claiming more packet data than this is treated as
/// a corrupt stream rather than buffered.
const MAX_RECORD_DATA: u32 = 16 * 1024 * 1024;

/// The largest value a pcapng option can carry: its length is a u16.
pub(crate) const MAX_OPTION_LEN: usize = 65_535;

const BLOCK_SECTION_HEADER: u32 = 0x0a0d_0d0a;
const BLOCK_INTERFACE_DESCRIPTION: u32 = 1;
const BLOCK_ENHANCED_PACKET: u32 = 6;
const BYTE_ORDER_MAGIC: u32 = 0x1a2b_3c4d;

const OPT_END: u16 = 0;
const OPT_COMMENT: u16 = 1;
const SHB_USERAPPL: u16 = 4;
const IF_NAME: u16 = 2;
const IF_DESCRIPTION: u16 = 3;
const IF_TSRESOL: u16 = 9;
const IF_FILTER: u16 = 11;

const LINKTYPE_ETHERNET: u16 = 1;

/// What a pcapng download says about itself.
#[derive(Debug, Clone, Default)]
pub(crate) struct Metadata {
    /// `shb_userappl`: the application that wrote the file.
    pub(crate) userappl: String,
    /// `opt_comment` options on the section header, in order.
    pub(crate) section_comments: Vec<String>,
    pub(crate) if_name: Option<String>,
    pub(crate) if_description: Option<String>,
    /// The capture filter as a libpcap expression.
    pub(crate) if_filter: Option<String>,
    /// Comments for the one packet that raised the event.
    pub(crate) annotation: Option<Annotation>,
}

/// How far from the event's timestamp a packet recognised by its bytes
/// may be. Two captures of one packet on the same host are stamped
/// microseconds apart, so this is kept short: the same bytes sent
/// again, a retransmission say, are a different packet.
const PACKET_MATCH_WINDOW_USEC: i64 = 5_000;

/// Comments for the one packet that raised the event.
///
/// With the event's own copy of the packet, that is the first record
/// holding exactly those bytes within a few milliseconds of the event.
/// The timestamp alone will not do there: the sensor logging the event
/// and the capture spooling the packet can stamp it microseconds apart.
/// Without the bytes, it is the first record with exactly the event's
/// timestamp.
///
/// The first match is final. Records are converted as they stream by,
/// so a later record cannot be preferred over one already written.
#[derive(Debug, Clone)]
pub(crate) struct Annotation {
    pub(crate) ts_sec: u32,
    pub(crate) ts_usec: u32,
    /// The packet as the event recorded it, when it did.
    pub(crate) packet: Option<Vec<u8>>,
    pub(crate) comments: Vec<String>,
}

impl Annotation {
    fn matches(&self, ts_sec: u32, ts_usec: u32, data: &[u8]) -> bool {
        match &self.packet {
            Some(packet) => {
                let micros = |sec: u32, usec: u32| i64::from(sec) * 1_000_000 + i64::from(usec);
                let apart = micros(ts_sec, ts_usec) - micros(self.ts_sec, self.ts_usec);
                packet.as_slice() == data && apart.abs() <= PACKET_MATCH_WINDOW_USEC
            }
            None => self.ts_sec == ts_sec && self.ts_usec == ts_usec,
        }
    }
}

#[derive(Debug, Error, PartialEq, Eq)]
pub(crate) enum TranscodeError {
    #[error("not a little-endian microsecond pcap stream (magic {0:#010x})")]
    BadMagic(u32),
    #[error("pcap link type {0} cannot be represented in pcapng")]
    BadLinkType(u32),
    #[error("pcap record claims {0} bytes of packet data")]
    RecordTooLarge(u32),
    #[error("pcap stream ended inside a record ({0} bytes left over)")]
    Truncated(usize),
}

/// Converts a classic pcap stream, fed in arbitrary pieces, to pcapng.
pub(crate) struct Transcoder {
    metadata: Metadata,
    /// Whether the classic file header has been consumed and the
    /// section and interface blocks written.
    started: bool,
    /// Input not yet converted: less than one file header or record.
    pending: Vec<u8>,
}

impl Transcoder {
    pub(crate) fn new(metadata: Metadata) -> Self {
        Self {
            metadata,
            started: false,
            pending: Vec::new(),
        }
    }

    /// Feed classic pcap bytes, split anywhere; append pcapng to `out`.
    ///
    /// Nothing is written until the whole classic file header has been
    /// seen, so no input means no output. After an error the transcoder
    /// must not be used again.
    pub(crate) fn push(&mut self, input: &[u8], out: &mut Vec<u8>) -> Result<(), TranscodeError> {
        if self.pending.is_empty() {
            // The common case: convert straight out of the caller's
            // buffer and keep only the unconverted tail.
            let used = self.convert(input, out)?;
            self.pending.extend_from_slice(&input[used..]);
        } else {
            let mut pending = std::mem::take(&mut self.pending);
            pending.extend_from_slice(input);
            let used = self.convert(&pending, out)?;
            pending.drain(..used);
            self.pending = pending;
        }
        Ok(())
    }

    /// End of a complete stream; an error if a partial record is buffered.
    pub(crate) fn finish(&mut self) -> Result<(), TranscodeError> {
        if self.pending.is_empty() {
            Ok(())
        } else {
            Err(TranscodeError::Truncated(self.pending.len()))
        }
    }

    /// Convert every complete unit at the front of `data`, returning
    /// the number of bytes consumed.
    fn convert(&mut self, data: &[u8], out: &mut Vec<u8>) -> Result<usize, TranscodeError> {
        let mut pos = 0;
        if !self.started {
            if data.len() < FILE_HEADER_LEN {
                return Ok(0);
            }
            let magic = read_u32(data, 0);
            if magic != CLASSIC_MAGIC {
                return Err(TranscodeError::BadMagic(magic));
            }
            let network = read_u32(data, 20);
            let linktype =
                u16::try_from(network).map_err(|_| TranscodeError::BadLinkType(network))?;
            write_preamble(out, &self.metadata, linktype);
            self.started = true;
            pos = FILE_HEADER_LEN;
        }
        loop {
            let rest = &data[pos..];
            if rest.len() < PCAP_RECORD_HEADER_SIZE {
                break;
            }
            let ts_sec = read_u32(rest, 0);
            let ts_usec = read_u32(rest, 4);
            let incl_len = read_u32(rest, 8);
            let orig_len = read_u32(rest, 12);
            if incl_len > MAX_RECORD_DATA {
                return Err(TranscodeError::RecordTooLarge(incl_len));
            }
            let total = PCAP_RECORD_HEADER_SIZE + incl_len as usize;
            if rest.len() < total {
                break;
            }
            let packet = &rest[PCAP_RECORD_HEADER_SIZE..total];
            let comments = self.take_comments(ts_sec, ts_usec, packet);
            write_packet(out, ts_sec, ts_usec, orig_len, packet, &comments);
            pos += total;
        }
        Ok(pos)
    }

    /// The annotation's comments if this is the packet they belong to.
    /// They are handed out once: only the first match is annotated.
    fn take_comments(&mut self, ts_sec: u32, ts_usec: u32, packet: &[u8]) -> Vec<String> {
        match &self.metadata.annotation {
            Some(annotation) if annotation.matches(ts_sec, ts_usec, packet) => self
                .metadata
                .annotation
                .take()
                .map(|annotation| annotation.comments)
                .unwrap_or_default(),
            _ => Vec::new(),
        }
    }
}

/// Section header plus one Ethernet interface block, no packets.
///
/// The interface block is required: tcpdump rejects a pcapng file
/// that has none.
pub(crate) fn empty_capture(metadata: &Metadata) -> Vec<u8> {
    let mut out = Vec::new();
    write_preamble(&mut out, metadata, LINKTYPE_ETHERNET);
    out
}

fn read_u32(data: &[u8], offset: usize) -> u32 {
    let mut bytes = [0u8; 4];
    bytes.copy_from_slice(&data[offset..offset + 4]);
    u32::from_le_bytes(bytes)
}

/// Bytes needed to pad `len` to a 32-bit boundary.
fn padding(len: usize) -> usize {
    (4 - len % 4) % 4
}

/// Append one option. A value too long for the 16-bit option length is
/// left out rather than written corrupt; callers bound their values.
fn write_option(body: &mut Vec<u8>, code: u16, value: &[u8]) {
    let Ok(len) = u16::try_from(value.len()) else {
        return;
    };
    body.extend_from_slice(&code.to_le_bytes());
    body.extend_from_slice(&len.to_le_bytes());
    body.extend_from_slice(value);
    body.resize(body.len() + padding(value.len()), 0);
}

/// Terminate an option list. A block with no options carries no
/// terminator either.
fn end_options(body: &mut Vec<u8>, options_start: usize) {
    if body.len() > options_start {
        write_option(body, OPT_END, &[]);
    }
}

/// Append a block: type, total length, body, total length again. The
/// body must already be padded to a 32-bit boundary.
fn write_block(out: &mut Vec<u8>, block_type: u32, body: &[u8]) {
    debug_assert_eq!(body.len() % 4, 0);
    let total = (body.len() + 12) as u32;
    out.reserve(body.len() + 12);
    out.extend_from_slice(&block_type.to_le_bytes());
    out.extend_from_slice(&total.to_le_bytes());
    out.extend_from_slice(body);
    out.extend_from_slice(&total.to_le_bytes());
}

/// The section header block followed by the one interface block.
fn write_preamble(out: &mut Vec<u8>, metadata: &Metadata, linktype: u16) {
    let mut body = Vec::new();
    body.extend_from_slice(&BYTE_ORDER_MAGIC.to_le_bytes());
    body.extend_from_slice(&1u16.to_le_bytes()); // Major version.
    body.extend_from_slice(&0u16.to_le_bytes()); // Minor version.
    body.extend_from_slice(&u64::MAX.to_le_bytes()); // Section length: unknown.
    let options_start = body.len();
    if !metadata.userappl.is_empty() {
        write_option(&mut body, SHB_USERAPPL, metadata.userappl.as_bytes());
    }
    for comment in &metadata.section_comments {
        write_option(&mut body, OPT_COMMENT, comment.as_bytes());
    }
    end_options(&mut body, options_start);
    write_block(out, BLOCK_SECTION_HEADER, &body);

    let mut body = Vec::new();
    body.extend_from_slice(&linktype.to_le_bytes());
    body.extend_from_slice(&0u16.to_le_bytes()); // Reserved.
    body.extend_from_slice(&0u32.to_le_bytes()); // Snap length: no limit.
    let options_start = body.len();
    if let Some(name) = &metadata.if_name {
        write_option(&mut body, IF_NAME, name.as_bytes());
    }
    if let Some(description) = &metadata.if_description {
        write_option(&mut body, IF_DESCRIPTION, description.as_bytes());
    }
    // Microseconds, matching the classic records. Written explicitly
    // even though it is the pcapng default.
    write_option(&mut body, IF_TSRESOL, &[6]);
    if let Some(filter) = &metadata.if_filter {
        // The first byte says how to read the rest: 0 is a libpcap
        // filter string.
        let mut value = Vec::with_capacity(filter.len() + 1);
        value.push(0);
        value.extend_from_slice(filter.as_bytes());
        write_option(&mut body, IF_FILTER, &value);
    }
    end_options(&mut body, options_start);
    write_block(out, BLOCK_INTERFACE_DESCRIPTION, &body);
}

/// One enhanced packet block on interface 0.
fn write_packet(
    out: &mut Vec<u8>,
    ts_sec: u32,
    ts_usec: u32,
    orig_len: u32,
    data: &[u8],
    comments: &[String],
) {
    let timestamp = u64::from(ts_sec) * 1_000_000 + u64::from(ts_usec);
    let mut body = Vec::with_capacity(20 + data.len() + 3);
    body.extend_from_slice(&0u32.to_le_bytes()); // Interface.
    body.extend_from_slice(&((timestamp >> 32) as u32).to_le_bytes());
    body.extend_from_slice(&(timestamp as u32).to_le_bytes());
    body.extend_from_slice(&(data.len() as u32).to_le_bytes());
    body.extend_from_slice(&orig_len.to_le_bytes());
    body.extend_from_slice(data);
    body.resize(body.len() + padding(data.len()), 0);
    let options_start = body.len();
    for comment in comments {
        write_option(&mut body, OPT_COMMENT, comment.as_bytes());
    }
    end_options(&mut body, options_start);
    write_block(out, BLOCK_ENHANCED_PACKET, &body);
}

/// A small pcapng reader for tests, here and in the API.
#[cfg(test)]
pub(crate) mod testutil {
    use super::*;

    /// A parsed pcapng block: its type and body (without the type and
    /// the two total-length fields).
    pub(crate) struct Block {
        pub(crate) block_type: u32,
        pub(crate) body: Vec<u8>,
    }

    /// Split pcapng output into blocks, checking the framing rules:
    /// 32-bit alignment and matching leading and trailing lengths.
    pub(crate) fn blocks(data: &[u8]) -> Vec<Block> {
        let mut blocks = Vec::new();
        let mut pos = 0;
        while pos < data.len() {
            let block_type = read_u32(data, pos);
            let total = read_u32(data, pos + 4) as usize;
            assert_eq!(total % 4, 0, "block length is not 32-bit aligned");
            assert!(total >= 12 && pos + total <= data.len());
            assert_eq!(read_u32(data, pos + total - 4) as usize, total);
            blocks.push(Block {
                block_type,
                body: data[pos + 8..pos + total - 4].to_vec(),
            });
            pos += total;
        }
        blocks
    }

    /// Parse an option list into `(code, value)` pairs, without the
    /// end-of-options marker.
    pub(crate) fn options(data: &[u8]) -> Vec<(u16, Vec<u8>)> {
        let mut options = Vec::new();
        let mut pos = 0;
        let mut ended = data.is_empty();
        while pos < data.len() {
            let code = u16::from_le_bytes([data[pos], data[pos + 1]]);
            let len = u16::from_le_bytes([data[pos + 2], data[pos + 3]]) as usize;
            pos += 4;
            if code == OPT_END {
                assert_eq!(len, 0);
                assert_eq!(pos, data.len(), "data after end of options");
                ended = true;
                break;
            }
            options.push((code, data[pos..pos + len].to_vec()));
            pos += len + padding(len);
        }
        assert!(ended, "option list is not terminated");
        options
    }

    /// A parsed enhanced packet block.
    pub(crate) struct Packet {
        /// Microseconds since the epoch.
        pub(crate) timestamp: u64,
        pub(crate) orig_len: u32,
        pub(crate) data: Vec<u8>,
        pub(crate) comments: Vec<String>,
    }

    pub(crate) fn packet(block: &Block) -> Packet {
        assert_eq!(block.block_type, BLOCK_ENHANCED_PACKET);
        let body = &block.body;
        assert_eq!(read_u32(body, 0), 0, "interface id");
        let timestamp = (u64::from(read_u32(body, 4)) << 32) | u64::from(read_u32(body, 8));
        let caplen = read_u32(body, 12) as usize;
        let orig_len = read_u32(body, 16);
        let data = body[20..20 + caplen].to_vec();
        let comments = options(&body[20 + caplen + padding(caplen)..])
            .into_iter()
            .map(|(code, value)| {
                assert_eq!(code, OPT_COMMENT);
                String::from_utf8(value).unwrap()
            })
            .collect();
        Packet {
            timestamp,
            orig_len,
            data,
            comments,
        }
    }

    pub(crate) fn packets(output: &[u8]) -> Vec<Packet> {
        blocks(output)
            .iter()
            .filter(|block| block.block_type == BLOCK_ENHANCED_PACKET)
            .map(packet)
            .collect()
    }

    // The helpers below serve the API tests, which need libpcap
    // fixtures and so do not build on Windows.

    /// The `opt_comment` options of the section header.
    #[cfg(not(windows))]
    pub(crate) fn section_comments(output: &[u8]) -> Vec<String> {
        let blocks = blocks(output);
        assert_eq!(blocks[0].block_type, BLOCK_SECTION_HEADER);
        options(&blocks[0].body[16..])
            .into_iter()
            .filter(|(code, _)| *code == OPT_COMMENT)
            .map(|(_, value)| String::from_utf8(value).unwrap())
            .collect()
    }

    /// The options of the interface description block.
    #[cfg(not(windows))]
    pub(crate) fn interface_options(output: &[u8]) -> Vec<(u16, Vec<u8>)> {
        let blocks = blocks(output);
        assert_eq!(blocks[1].block_type, BLOCK_INTERFACE_DESCRIPTION);
        options(&blocks[1].body[8..])
    }

    /// The `(microseconds, orig_len, data)` of each record in a classic
    /// little-endian pcap stream, for comparing with converted output.
    #[cfg(not(windows))]
    pub(crate) fn classic_packets(input: &[u8]) -> Vec<(u64, u32, Vec<u8>)> {
        assert_eq!(read_u32(input, 0), CLASSIC_MAGIC);
        let mut packets = Vec::new();
        let mut pos = FILE_HEADER_LEN;
        while pos < input.len() {
            let timestamp =
                u64::from(read_u32(input, pos)) * 1_000_000 + u64::from(read_u32(input, pos + 4));
            let incl_len = read_u32(input, pos + 8) as usize;
            let orig_len = read_u32(input, pos + 12);
            pos += PCAP_RECORD_HEADER_SIZE;
            packets.push((timestamp, orig_len, input[pos..pos + incl_len].to_vec()));
            pos += incl_len;
        }
        packets
    }
}

#[cfg(test)]
mod test {
    use super::testutil::*;
    use super::*;
    use crate::util::pcap::{create_header, create_record_raw};

    /// A classic stream of the given `(sec, usec, data)` records.
    fn classic(linktype: u32, records: &[(u32, u32, Vec<u8>)]) -> Vec<u8> {
        let mut out = create_header(linktype);
        for (sec, usec, data) in records {
            out.extend_from_slice(&create_record_raw(*sec, *usec, data.len() as u32 + 7, data));
        }
        out
    }

    fn transcode(metadata: Metadata, input: &[u8]) -> Vec<u8> {
        let mut transcoder = Transcoder::new(metadata);
        let mut out = Vec::new();
        transcoder.push(input, &mut out).unwrap();
        transcoder.finish().unwrap();
        out
    }

    fn metadata() -> Metadata {
        Metadata {
            userappl: "EveBox test".to_string(),
            section_comments: vec!["first".to_string(), "second comment".to_string()],
            if_name: Some("eth0".to_string()),
            if_description: Some("sensor s1, source local".to_string()),
            if_filter: Some("udp and port 53".to_string()),
            annotation: None,
        }
    }

    #[test]
    fn test_block_layout_and_padding() {
        // Lengths 0 to 5 cover every padding amount and the wrap back
        // to none.
        let records: Vec<(u32, u32, Vec<u8>)> = (0..=5u32)
            .map(|len| {
                (
                    1_700_000_000 + len,
                    len * 10,
                    vec![0xa0 + len as u8; len as usize],
                )
            })
            .collect();
        let output = transcode(metadata(), &classic(1, &records));
        let blocks = blocks(&output);
        assert_eq!(blocks.len(), 2 + records.len());

        // Section header: byte-order magic, version 1.0, unknown length.
        let shb = &blocks[0];
        assert_eq!(shb.block_type, BLOCK_SECTION_HEADER);
        assert_eq!(read_u32(&shb.body, 0), BYTE_ORDER_MAGIC);
        assert_eq!(&shb.body[4..8], &[1, 0, 0, 0]);
        assert_eq!(&shb.body[8..16], &[0xff; 8]);
        assert_eq!(
            options(&shb.body[16..]),
            vec![
                (SHB_USERAPPL, b"EveBox test".to_vec()),
                (OPT_COMMENT, b"first".to_vec()),
                (OPT_COMMENT, b"second comment".to_vec()),
            ]
        );

        // Interface: link type from the classic header, no snap length.
        let idb = &blocks[1];
        assert_eq!(idb.block_type, BLOCK_INTERFACE_DESCRIPTION);
        assert_eq!(&idb.body[0..2], &1u16.to_le_bytes());
        assert_eq!(&idb.body[2..4], &[0, 0]);
        assert_eq!(read_u32(&idb.body, 4), 0);
        assert_eq!(
            options(&idb.body[8..]),
            vec![
                (IF_NAME, b"eth0".to_vec()),
                (IF_DESCRIPTION, b"sensor s1, source local".to_vec()),
                (IF_TSRESOL, vec![6]),
                (IF_FILTER, b"\0udp and port 53".to_vec()),
            ]
        );

        for (block, (sec, usec, data)) in blocks[2..].iter().zip(&records) {
            // 20 fixed bytes, the data, and its padding: no options.
            assert_eq!(block.body.len(), 20 + data.len() + padding(data.len()));
            let packet = packet(block);
            assert_eq!(
                packet.timestamp,
                u64::from(*sec) * 1_000_000 + u64::from(*usec)
            );
            assert_eq!(packet.orig_len, data.len() as u32 + 7);
            assert_eq!(&packet.data, data);
            assert!(packet.comments.is_empty());
        }
    }

    #[test]
    fn test_link_type_follows_classic_header() {
        let output = transcode(Metadata::default(), &classic(101, &[(1, 2, vec![1, 2, 3])]));
        let blocks = blocks(&output);
        assert_eq!(&blocks[1].body[0..2], &101u16.to_le_bytes());
        // With no metadata the section header has no options at all,
        // and the interface block only its timestamp resolution.
        assert_eq!(blocks[0].body.len(), 16);
        assert_eq!(options(&blocks[1].body[8..]), vec![(IF_TSRESOL, vec![6])]);
    }

    #[test]
    fn test_one_byte_at_a_time_matches_one_call() {
        let records: Vec<(u32, u32, Vec<u8>)> = (0..40u32)
            .map(|i| (1_700_000_000, i, vec![i as u8; (i * 7 % 23) as usize]))
            .collect();
        let input = classic(1, &records);
        let mut annotated = metadata();
        annotated.annotation = Some(Annotation {
            ts_sec: 1_700_000_000,
            ts_usec: 17,
            packet: None,
            comments: vec!["note".to_string()],
        });
        let expected = transcode(annotated.clone(), &input);

        let mut transcoder = Transcoder::new(annotated.clone());
        let mut out = Vec::new();
        for byte in &input {
            transcoder
                .push(std::slice::from_ref(byte), &mut out)
                .unwrap();
        }
        transcoder.finish().unwrap();
        assert_eq!(out, expected);

        // Uneven pieces, some spanning several records.
        let mut transcoder = Transcoder::new(annotated);
        let mut out = Vec::new();
        let mut rest = input.as_slice();
        let mut size = 1;
        while !rest.is_empty() {
            let take = size.min(rest.len());
            transcoder.push(&rest[..take], &mut out).unwrap();
            rest = &rest[take..];
            size = size * 3 % 101 + 1;
        }
        transcoder.finish().unwrap();
        assert_eq!(out, expected);
    }

    #[test]
    fn test_annotation_lands_on_first_matching_packet_only() {
        let records = vec![
            (100, 1, vec![1]),
            (100, 2, vec![2]),
            (100, 2, vec![3]),
            (101, 2, vec![4]),
        ];
        let mut annotated = metadata();
        annotated.annotation = Some(Annotation {
            ts_sec: 100,
            ts_usec: 2,
            packet: None,
            comments: vec![
                "summary\nevent-id: 1".to_string(),
                "evebox.event={}".to_string(),
            ],
        });
        let packets = packets(&transcode(annotated, &classic(1, &records)));
        assert_eq!(packets.len(), 4);
        assert_eq!(
            packets[1].comments,
            vec!["summary\nevent-id: 1", "evebox.event={}"]
        );
        // The data is untouched and the options start after its padding.
        assert_eq!(packets[1].data, vec![2]);
        for index in [0, 2, 3] {
            assert!(packets[index].comments.is_empty(), "packet {index}");
        }
    }

    #[test]
    fn test_no_annotation_when_no_timestamp_matches() {
        let records = vec![(100, 1, vec![1]), (100, 3, vec![2])];
        let mut annotated = metadata();
        annotated.annotation = Some(Annotation {
            ts_sec: 100,
            ts_usec: 2,
            packet: None,
            comments: vec!["note".to_string()],
        });
        let packets = packets(&transcode(annotated, &classic(1, &records)));
        assert_eq!(packets.len(), 2);
        assert!(packets.iter().all(|packet| packet.comments.is_empty()));
    }

    #[test]
    fn test_packet_bytes_find_the_packet_when_timestamps_differ() {
        // The spooled packet is stamped 8 microseconds after the event,
        // and another packet has the event's exact timestamp.
        let records = vec![
            (100, 147_947, vec![1, 1]),
            (100, 147_955, vec![7, 7, 7]),
            (100, 147_955, vec![7, 7, 7]),
            (100, 188_092, vec![9]),
        ];
        let mut annotated = metadata();
        annotated.annotation = Some(Annotation {
            ts_sec: 100,
            ts_usec: 147_947,
            packet: Some(vec![7, 7, 7]),
            comments: vec!["note".to_string()],
        });
        let packets = packets(&transcode(annotated, &classic(1, &records)));
        assert_eq!(packets[1].comments, vec!["note"]);
        for index in [0, 2, 3] {
            assert!(packets[index].comments.is_empty(), "packet {index}");
        }
    }

    #[test]
    fn test_packet_bytes_only_match_near_the_event() {
        // The same bytes sent again later, a retransmission say, are
        // not the packet the event is about.
        let window = PACKET_MATCH_WINDOW_USEC as u32;
        let event = 500_000;
        let records = vec![
            (99, event, vec![7, 7, 7]),
            (100, event - window - 1, vec![7, 7, 7]),
            (100, event + window + 1, vec![7, 7, 7]),
            (100, event + window, vec![7, 7, 7]),
            (100, event - window, vec![7, 7, 7]),
            (101, event, vec![7, 7, 7]),
        ];
        let mut annotated = metadata();
        annotated.annotation = Some(Annotation {
            ts_sec: 100,
            ts_usec: event,
            packet: Some(vec![7, 7, 7]),
            comments: vec!["note".to_string()],
        });
        let near = packets(&transcode(annotated.clone(), &classic(1, &records)));
        for (index, packet) in near.iter().enumerate() {
            let expected: &[&str] = if index == 3 { &["note"] } else { &[] };
            assert_eq!(packet.comments, expected, "packet {index}");
        }

        // Other bytes at the event's exact timestamp do not match.
        let records = vec![(100, event, vec![7, 7]), (100, event, vec![7, 7, 7, 7])];
        let other = packets(&transcode(annotated, &classic(1, &records)));
        assert!(other.iter().all(|packet| packet.comments.is_empty()));
    }

    /// Records are written as they arrive, so of two identical packets
    /// inside the window the first is annotated, even when the second
    /// has the event's exact timestamp.
    #[test]
    fn test_first_of_identical_packets_in_the_window_is_annotated() {
        let records = vec![(100, 499_000, vec![7, 7, 7]), (100, 500_000, vec![7, 7, 7])];
        let mut annotated = metadata();
        annotated.annotation = Some(Annotation {
            ts_sec: 100,
            ts_usec: 500_000,
            packet: Some(vec![7, 7, 7]),
            comments: vec!["note".to_string()],
        });
        let packets = packets(&transcode(annotated, &classic(1, &records)));
        assert_eq!(packets[0].comments, vec!["note"]);
        assert!(packets[1].comments.is_empty());
    }

    #[test]
    fn test_no_input_gives_no_output() {
        let mut transcoder = Transcoder::new(metadata());
        let mut out = Vec::new();
        transcoder.push(&[], &mut out).unwrap();
        transcoder.finish().unwrap();
        assert!(out.is_empty());

        // Nothing is written until the whole classic header is in.
        let header = create_header(1);
        let mut transcoder = Transcoder::new(metadata());
        transcoder.push(&header[..23], &mut out).unwrap();
        assert!(out.is_empty());
        transcoder.push(&header[23..], &mut out).unwrap();
        assert_eq!(out, empty_capture(&metadata()));
        transcoder.finish().unwrap();
    }

    #[test]
    fn test_finish_with_partial_input_is_an_error() {
        let input = classic(1, &[(1, 2, vec![0; 10])]);

        // Inside the record data.
        let mut transcoder = Transcoder::new(metadata());
        let mut out = Vec::new();
        transcoder
            .push(&input[..input.len() - 1], &mut out)
            .unwrap();
        assert_eq!(transcoder.finish(), Err(TranscodeError::Truncated(25)));

        // Inside the record header.
        let mut transcoder = Transcoder::new(metadata());
        transcoder
            .push(&input[..FILE_HEADER_LEN + 5], &mut out)
            .unwrap();
        assert_eq!(transcoder.finish(), Err(TranscodeError::Truncated(5)));

        // Inside the file header.
        let mut transcoder = Transcoder::new(metadata());
        transcoder.push(&input[..10], &mut out).unwrap();
        assert_eq!(transcoder.finish(), Err(TranscodeError::Truncated(10)));
    }

    #[test]
    fn test_bad_magic_is_an_error() {
        // Big-endian, nanosecond, pcapng and junk are all rejected.
        for magic in [
            0xa1b2_c3d4u32.to_be_bytes(),
            0xa1b2_3c4du32.to_le_bytes(),
            0x0a0d_0d0au32.to_le_bytes(),
            *b"pcap",
        ] {
            let mut input = create_header(1);
            input[0..4].copy_from_slice(&magic);
            let mut out = Vec::new();
            let result = Transcoder::new(metadata()).push(&input, &mut out);
            assert!(
                matches!(result, Err(TranscodeError::BadMagic(_))),
                "magic {magic:?}"
            );
            assert!(out.is_empty());
        }
    }

    #[test]
    fn test_oversized_record_is_an_error() {
        let mut input = create_header(1);
        input.extend_from_slice(&1u32.to_le_bytes());
        input.extend_from_slice(&2u32.to_le_bytes());
        input.extend_from_slice(&(MAX_RECORD_DATA + 1).to_le_bytes());
        input.extend_from_slice(&(MAX_RECORD_DATA + 1).to_le_bytes());
        let mut out = Vec::new();
        assert_eq!(
            Transcoder::new(metadata()).push(&input, &mut out),
            Err(TranscodeError::RecordTooLarge(MAX_RECORD_DATA + 1))
        );
    }

    #[test]
    fn test_unrepresentable_link_type_is_an_error() {
        let input = create_header(0x1_0000);
        let mut out = Vec::new();
        assert_eq!(
            Transcoder::new(metadata()).push(&input, &mut out),
            Err(TranscodeError::BadLinkType(0x1_0000))
        );
    }

    #[test]
    fn test_empty_capture_is_section_and_ethernet_interface() {
        let output = empty_capture(&metadata());
        let blocks = blocks(&output);
        assert_eq!(blocks.len(), 2);
        assert_eq!(blocks[0].block_type, BLOCK_SECTION_HEADER);
        assert_eq!(blocks[1].block_type, BLOCK_INTERFACE_DESCRIPTION);
        assert_eq!(&blocks[1].body[0..2], &LINKTYPE_ETHERNET.to_le_bytes());
        assert_eq!(options(&blocks[0].body[16..]).len(), 3);
    }

    #[test]
    fn test_oversized_option_is_left_out() {
        let mut oversized = metadata();
        oversized.section_comments =
            vec!["x".repeat(MAX_OPTION_LEN), "y".repeat(MAX_OPTION_LEN + 1)];
        let output = empty_capture(&oversized);
        let blocks = blocks(&output);
        let options = options(&blocks[0].body[16..]);
        assert_eq!(options.len(), 2);
        assert_eq!(options[1].1.len(), MAX_OPTION_LEN);
    }

    /// The output read back through libpcap has the same packets as
    /// the classic input.
    #[cfg(not(windows))]
    #[test]
    fn test_libpcap_reads_back_the_same_packets() {
        use crate::pcap::backend as pcap;

        let records: Vec<(u32, u32, Vec<u8>)> = (0..25u32)
            .map(|i| {
                (
                    1_700_000_000 + i,
                    i * 1_000 + 7,
                    vec![i as u8; 14 + (i * 13 % 50) as usize],
                )
            })
            .collect();
        let mut annotated = metadata();
        annotated.annotation = Some(Annotation {
            ts_sec: 1_700_000_003,
            ts_usec: 3_007,
            packet: None,
            comments: vec!["note".to_string(), "evebox.event={}".to_string()],
        });
        let output = transcode(annotated, &classic(1, &records));

        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("out.pcapng");
        std::fs::write(&path, &output).unwrap();
        let mut capture = pcap::Capture::from_file(&path).unwrap();
        assert_eq!(capture.get_datalink(), pcap::Linktype::ETHERNET);
        let mut read = Vec::new();
        while let Ok(packet) = capture.next_packet() {
            read.push((
                packet.header.ts.tv_sec as u32,
                packet.header.ts.tv_usec as u32,
                packet.header.len,
                packet.data.to_vec(),
            ));
        }
        assert_eq!(read.len(), records.len());
        for ((sec, usec, len, data), (want_sec, want_usec, want_data)) in read.iter().zip(&records)
        {
            assert_eq!((sec, usec), (want_sec, want_usec));
            assert_eq!(*len, want_data.len() as u32 + 7);
            assert_eq!(data, want_data);
        }

        // An empty capture opens too.
        let path = dir.path().join("empty.pcapng");
        std::fs::write(&path, empty_capture(&metadata())).unwrap();
        let mut capture = pcap::Capture::from_file(&path).unwrap();
        assert!(capture.next_packet().is_err());
    }
}
