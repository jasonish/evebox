# Change Log

## 0.33.0 - 2027-01-02

### Added
- Auto-archive alerts by Ethernet address to follow a device when its
  IP address changes. Choose either Ethernet address in the event
  view's auto-archive menu. The filter matches alerts with the same
  signature ID to or from that address, optionally on one sensor.
  https://github.com/jasonish/evebox/issues/389
- Admin → SQLite shows the database size, reusable space, journal mode
  and schema version. An on-demand check compares the full-text search
  index with the stored events and shows recovery steps if they differ.
  On large databases the check can delay event writes.
- Packet capture downloads now support pcapng with capture and event
  details readable in Wireshark, including the sensor and Community ID
  when available. For captures filtered to an event's flow, EveBox
  adds a comment to the triggering packet if it can identify it.
  To strip the embedded details before sharing, run
  `editcap -F pcap in.pcapng out.pcap`.

  Classic pcap remains the default. Choose pcapng from the event's
  PCAP menu or the custom download page, or set it as the browser
  default under Settings → PCAP Download Format. The Payload and Packet
  cards follow this setting. Existing agents need no upgrade.
  Both `/api/pcap` and `/api/eve2pcap` accept `format=pcapng`.
- File preview tabs support the Left and Right arrow keys, Home and End.

### Changed
- The web interface now uses SolidJS 2.
- Building from source now requires Rust 1.94 or later, up from 1.88,
  following the upgrade to SQLx 0.9.

### Security
- Updated the bundled SQLite to 3.54.1 to address CVE-2026-119375.
  Opening a crafted database and its write-ahead log with mismatched
  page sizes could expose process memory in query results.
  https://github.com/jasonish/evebox/issues/387
- Updated Axios, Vite and parse5 to address security advisories. The
  web interface uses Vite for builds and parse5 for linting.

### Fixed
- Direct EVE ingestion into Elasticsearch or OpenSearch could stall
  after a partially successful bulk write or a lost response. EveBox
  now retries only unconfirmed events, keeping their original IDs,
  and recognizes events stored by an earlier attempt. Bulk requests
  time out after two minutes.
  https://github.com/jasonish/evebox/issues/388
- Custom event service links once again expand fields such as
  `{{src_ip}}` and `{{alert.signature_id}}` in URLs. Since 0.17.0 only
  `{{raw}}` was expanded. Values are now URL-encoded. The `event-types`
  and `target` options, ignored since the same release, work again.
  https://github.com/jasonish/evebox/issues/392
- The alert list and the Overview dashboard's event histogram now
  ignore stale responses from earlier requests.
- Keyboard navigation keeps the cursor on a row when a refresh returns
  fewer alerts.
- Stepping between events now updates the formatted JSON and selects
  another tab if the previous one is unavailable.
- Refresh on the Stats page now moves a relative time range forward to
  the present. Pinned time ranges stay fixed.
- Deleting an auto-archive filter now preserves the search on the
  Filters page.
- Index Management now shows an error and a Retry button when it
  cannot fetch the index list.
- SQLite searches could fail if a field name contained an apostrophe.
- EveBox could miss changes to a rule file updated more than once in
  the same second.

## 0.32.0 - 2026-11-17

### Added
- New Live view showing events as they arrive, without aggregation.
  Events can be limited by sensor, event type and an EveBox query string
  such as `src_ip:10.1.1.1` or `@sid:2016149`, with the filtering done
  on the server so the view keeps the most recent matching events even
  on a busy sensor. The stream can be paused and resumed, and rows
  expanded to show the full event. Gaps are marked in the view when
  events were dropped by the server, discarded while paused, or possibly
  missed over a reconnect. Events read from EVE files and sockets are
  now included in the live stream alongside events submitted by agents.
  The `/api/firehose/sse` and `/api/firehose` endpoints accept
  `event_type`, `sensor` and `q` parameters, and the SSE stream reports
  dropped events as a `gap` event rather than queueing without bound.
- New Top view under the "..." menu, showing a live summary of the event
  stream: sensor statistics, event types, alert severities and categories,
  top hosts, DNS and TLS server names, and newly seen addresses, names and
  signatures. DHCP cards show clients, their address assignments and
  exchange progress, and servers seen replying. Counts cover a rolling
  time window or the period since opening or resetting the view, and can
  be limited by sensor. The view can be paused and resumed. It is marked
  as under construction and subject to change.
- The Live and Top views also work when another tool, such as Filebeat or
  Logstash, writes events directly to Elasticsearch or OpenSearch. When
  no events are ingested through EveBox itself, EveBox polls the
  datastore every second while anyone is watching, rechecking the last
  5 minutes for events that arrive late, and shows each new event once.
  This is best effort, and the views say so: events that arrive later
  than that, or faster than a poll can read on a very busy system, can be
  missed. Nothing is polled while nobody is watching, all viewers share
  the same polling, and while EveBox is ingesting events itself, from its
  EVE inputs or from agents, it shows those and doesn't poll. The SSE
  stream now starts with a `status` event saying where its events come
  from and whether polling is working.
- The Overview dashboard has a search input accepting the same query
  syntax as the Alerts and Events pages, and an "Exclude archived"
  checkbox to leave archived alerts out of the alert count and top
  alerts. The Alerts dashboard has the same checkbox. Both settings are
  kept in the URL alongside the sensor selection.
  https://github.com/jasonish/evebox/issues/385

### Changed
- When events cannot be sent to the EveBox server or Elasticsearch, for
  example when an agent cannot connect to the server, the retry interval
  now backs off from 1 second up to at most 1 minute instead of retrying
  and logging an error every second. This applies to the agent and to
  EVE inputs read by the server.

### Fixed
- The inbox, escalated and alerts views failed with "'null' is not an IP
  string literal" on Elasticsearch and OpenSearch indices that map
  `src_ip` and `dest_ip` as IP fields, such as with ClearNDR. Introduced
  in 0.31.0.

## 0.31.0 - 2026-10-12

### Added
- The event view shows a Flow card listing the other events Suricata
  logged for the same flow, such as app-layer records, file info and the
  flow record, with a summary of the flow's duration and traffic. Repeated
  alerts are grouped by signature with their count, and runs of identical
  events are collapsed. Also available as `GET /api/event/{id}/flow`.
- New TLS dashboard with summary cards for TLS volume, legacy TLS/SSL use
  and distinct server names, clients and servers, plus TLS activity over
  time, negotiated versions, servers still using SSLv2 to TLS 1.1, the most
  and least requested server names, certificate issuers and subjects, JA4
  and JA3S fingerprints, and TLS on ports other than 443.
- New HTTP dashboard with summary cards for request volume, error
  responses and distinct hosts, clients and servers, plus HTTP activity
  over time, the most and least requested hosts, URLs, content types, the
  most and least common user agents, methods and status codes, hosts
  serving executables, HTTP on ports other than 80, referrers and top
  servers. Methods, status codes and referrers need extended HTTP logging.
- New SSH dashboard with summary cards for session volume, SSH-1 use and
  distinct clients, servers and client software, plus SSH activity over
  time, the most and least common client and server software, HASSH
  fingerprints, top clients and servers, SSH on ports other than 22 and
  server protocol versions.
- The Alerts dashboard adds MITRE ATT&CK tactic and technique, attack
  target and rule severity tables from rule metadata, as provided by
  rulesets such as ET Open. They are hidden when no alerts carry it.
- Agents without an agent key are listed in their own Unregistered Agents
  card on the Agents administration page, with their hostname, address,
  version and platform. Agents must run 0.31.0 or later to appear.

### Changed
- Agents now keep a persistent control connection to the server even when
  packet capture and file retrieval are not enabled, so they show on the
  Agents administration page and in `GET /api/agents`, with hostname,
  version, connection time and last-seen. Presence is independent of EVE
  event activity. Agents with a key show as online or offline; agents
  without a key are listed as unregistered while connected.
- Agents report their platform (`os/arch`, for example `windows/x86_64`)
  when connecting. It is shown on the Agents administration page and
  returned as `platform` by `GET /api/agents`. Older agents omit it.
- The server no longer refuses agents without an agent key on the control
  connection. They are accepted as unregistered agents for presence only:
  they get no packet capture or file retrieval and are never a routing
  source. `GET /api/agents` lists them with `unregistered: true` and their
  `remote_addr`. `agents.allow-unauthenticated` still trusts keyless agents
  fully.
- The Agents administration page shows the address each connected agent
  connected from, and `GET /api/agents` returns `remote_addr` for every
  agent. The admin pages are wider to fit it. Behind a reverse proxy with
  `http.reverse-proxy: true`, agent addresses, agent connection logs and the
  packet capture and file download audit logs use the proxy's `X-Real-Ip`
  header, or else the last `X-Forwarded-For` entry, when it holds a valid IP
  address.
- The agents table no longer has a row for the server's own packet capture
  spool and file store, or a Type column, as the server is not an agent.
  `(server)` is still offered as a source in Source Routing.

### Removed
- The agent `server.username` and `server.password` options. Event
  submission was never session-authenticated, so the credentials were sent
  but never checked. Agent keys (`server.key`) are the agent credential.
  Agents log a warning if the old options are still set.

### Fixed
- SQLite: searches on rule metadata, such as
  `alert.metadata.attack_target:Client_Endpoint`, matched nothing, as its
  values are arrays. They now match any element.
- Elasticsearch/OpenSearch: searching a field for a value with spaces,
  capitals or punctuation, such as `tls.version:"TLS 1.2"`, found nothing
  for most fields, and aggregations on them returned no rows. EveBox now
  reads the index field types to pick each string field's keyword
  sub-field, instead of a fixed list, and picks up new fields as event
  types start arriving. Values are matched exactly, as on SQLite; single
  lowercase words that matched before still do.
- Elasticsearch/OpenSearch: searches that fail on some shards are now logged
  as a warning for the inbox, dashboards and counts too, not just the events
  view. Such searches return partial or no results, for example free-text
  searches that exceed OpenSearch's limit of 1024 clauses on wide indices.

## 0.30.0 - 2026-10-04

### Added
- Windows builds support local packet extraction when Npcap is installed,
  including server and agent PCAP spools, `evebox pcap extract`, and packet
  downloads from oneshot inputs. Npcap is detected at runtime and is not
  required for other EveBox features.
- Files extracted by Suricata's file-store (v2) output can be downloaded
  from the event view for fileinfo events and alerts with file
  information. Set `filestore.directory` (or `--filestore-directory`) on the
  server for a local file store, or on an agent to serve its files
  remotely. Agents can serve files without packet capture, including on
  Windows.
- Extracted files can be previewed in the event view as hex, text or
  strings, with file type detection and warnings when the file name, HTTP
  content type or Suricata's file magic disagree with the content, before
  downloading. Nothing is rendered by the browser and no third-party
  lookups are made.

### Changed
- The PCAP routing table in agent administration is now "Source Routing"
  and also selects the source for extracted file downloads.
- Elasticsearch/OpenSearch and agent connections now reuse HTTP clients and
  connection pools, reducing connection overhead and repeated certificate
  store warnings.

### Fixed
- Plain HTTP connections to Elasticsearch/OpenSearch and EveBox servers no
  longer load the system certificate store, avoiding startup failures and
  warnings when CA certificates are missing or unreadable. HTTPS certificate
  validation is unchanged.
  https://github.com/jasonish/evebox/issues/379

## 0.29.0 - 2026-09-20

### Added
- Rule references are now shown as links in the alert details of the
  event view for known reference types such as `url` and `cve`. Suricata 8
  `alert.references` entries are used when present.
  https://github.com/jasonish/evebox/issues/296
- `evebox sqlite dump` now includes the archived and escalated state as
  `evebox.archived`/`evebox.escalated` tags, and the EveBox history under
  `evebox.history`, so that state is restored when the dump is loaded back
  into SQLite or Elasticsearch. `evebox sqlite load` now restores the
  escalated state.
  https://github.com/jasonish/evebox/issues/316
- Event details panels for DNS, TLS, SSH, MQTT, QUIC and mDNS events.

### Changed
- Agent identity now comes from the agent key: the key's name is stamped on
  submitted events (`evebox.agent.id`) and used on the packet capture control
  channel. The agent `agent-id` option and `--agent-id` flag are now ignored.

### Removed
- The experimental JA4 report.
- The JA4db integration, as the service is no longer available.

### Fixed
- Boolean values in event details rendered as empty cells.
- The DNS column in the event view did not understand the Suricata 8 DNS
  record format.

## 0.28.0 - 2026-08-14

### Added
- EVE inputs now support timestamped Suricata spools named
  `eve.json.<timestamp>` or `eve.json.<thread>.<timestamp>`, with one processor
  per logical thread stream. Processed spool files can optionally be deleted
  with `input.delete-spool-files`.
- EveBox server and agent inputs can create Unix stream or datagram sockets
  for Suricata EVE output, avoiding an intermediate EVE log file. Configure
  `input.sockets` with a path and a `unix_stream` or `unix_dgram` type.
- Oneshot PCAP mode can now use a locally installed Suricata instead of a
  container. Rules are downloaded with `suricata-update` when available, or
  directly from the supported rule feeds when it is absent, with downloads
  cached in EveBox's cache directory. The local backend is the default on
  Windows and is selected on Linux with `--suricata-backend local` or
  `--suricata`, and is also used on Linux as a fallback when no usable
  container runtime is found. Configuration, rules, and logs are generated
  in a temporary workspace, leaving the installed Suricata configuration
  untouched. The generated configuration enables all protocol loggers,
  including those disabled by default in Suricata, with extended logging
  and file hashing enabled. On Windows, rules using the `file.magic` or
  `filemagic` keywords are removed when assembling the ruleset, as the
  Windows Suricata builds do not support them. Windows supports analysis and
  event import, but not packet extraction from the input PCAP.
- Oneshot mode can now read EVE events from stdin by using `-` as the
  input, for example: `curl https://example.com/eve.json | evebox oneshot -`.
  Events are imported as they arrive rather than waiting for end of input.
  https://github.com/jasonish/evebox/issues/374
- New DNS dashboard with summary cards for query volume, NXDOMAIN and
  SERVFAIL rates, and distinct clients and servers seen, plus DNS
  activity over time, the most and least requested names, top clients
  and servers, and top NXDOMAIN names and clients.
- The Alerts dashboard adds summary cards for alert volume, counts by
  severity, and distinct signatures seen, plus alert categories and
  alerting protocols tables.
- The Overview dashboard adds summary cards for event volume, alert
  count and share, and the distinct event types and sensors seen.
- New Anomalies dashboard for Suricata protocol parser and decoder
  anomalies, with summary cards, anomaly activity over time, and
  breakdowns by anomaly event, affected application protocol, type,
  layer, and top sources and destinations.

### Changed
- Auto-archive filters can now match exact DNS query names and TLS SNI values.
  Filters are applied after event enrichment and to matching alerts indexed
  outside EveBox, and alert history identifies the cause of automatic
  archival. Existing filters are migrated automatically to the new flexible
  condition format.
- The admin pages now share a common layout with sidebar navigation
  between the admin sections (General, Elasticsearch/OpenSearch index
  management, Agents, and Filters), replacing the previous ad-hoc links,
  and each page has a consistent header describing the section.
- Oneshot PCAP processing no longer aborts when individual rules fail to
  load. Suricata now logs and skips such rules, and processing continues
  with the rules that did load.
- In oneshot mode, `CTRL-C` while events are still being imported now stops
  the import, keeping the events read so far for review. A further `CTRL-C`
  exits.
- The oneshot database is now created in the EveBox cache directory instead
  of the current directory, and stale database files left behind by a
  previous run are removed on startup. Previously, on Windows, the database
  could not be removed on exit and a later run would also show the previous
  run's events.

### Removed
- JA4db integration has been removed because the upstream service is no longer
  available. The update command, admin control, API endpoints, event enrichment,
  and local JA4db table are removed.
- The experimental JA4 report has been removed while its design is reconsidered.
  JA4 values now use the normal event search links.

### Fixed
- Empty bookmark files left by input startup checks are now ignored instead of
  being reported as invalid bookmarks.
- SQLite full-text searches no longer match text found only in alert history.

## 0.27.0 - 2026-07-19

### Added
- Automatic database retention can now be disabled for the server with
  `--disable-retention`, allowing older imported events to remain available for
  inspection.
- The server's default browser time range can now be configured with
  `--default-time-range`, `EVEBOX_DEFAULT_TIME_RANGE`, or the
  `defaults.time-range` configuration key.
- `evebox oneshot --pcap` can process one or more local PCAP files with
  containerized Suricata before loading the generated EVE events. On Linux
  it uses local Podman or Docker with ET/Open, PAW Patrules, and The Hunters
  Ledger rules.
- Oneshot mode shows compact event-type count cards above the event list for
  quickly reviewing and filtering imported events.
- Event and custom packet captures can now be downloaded from a Suricata
  pcap-log spool directory on the EveBox server.
- New `evebox pcap extract` command extracts packets from capture spools by
  time range and libpcap filter expression. A port from dumpy.
- New `evebox pcap purge` command removes old capture files by retained file
  count or total size, with dry-run and periodic operation support. A port from
  dumpy.
- EveBox agents can serve packet captures from remote Suricata pcap-log
  spool directories, even when the EveBox server runs on Windows. Requests
  routed to an unresponsive agent fail quickly.
- Per-agent keys can authenticate persistent agent connections and be managed
  through the CLI or Agents administration page.
- New Agents administration page lists connected agents and manages agent
  keys and packet capture routing.
- Packet capture routing rules map sensors to local or remote capture sources,
  with support for an optional default source.
- The event PCAP menu can download from a specific capture source, bypassing
  automatic source selection.

### Changed
- Event descriptions now show more useful protocol-specific details for FTP,
  RDP, SNMP, TFTP, SMTP, MQTT, IKE, and LLMNR events.
- With its default wait behavior, oneshot mode now exits with an error when
  the input can't be imported, for example an unreadable file or malformed
  EVE JSON, instead of opening the event viewer with partial or no data.
  `--no-wait` retains its asynchronous behavior and logs later import failures.
- Oneshot mode now opens the Events view instead of the Inbox by default.
- Building from source now requires libpcap development headers on
  non-Windows platforms for the packet capture features. Linux release
  binaries remain fully static and bundle a static libpcap.

### Fixed
- The Inbox sensor selector now stays synchronized with the sensor in the URL
  when opening direct links or using browser back navigation.
- Stats events without capture counters can now be opened in the event view.
- Oneshot mode now resets the browser's time range to show all imported events
  when the page is first loaded.
- The oneshot `--limit` option was silently ignored; it now limits the number
  of events imported as documented.
- Oneshot mode no longer silently stops the import at a blank line, and no
  longer drops the final event of an EVE file without a trailing newline. A
  truncated final line is skipped with a warning.
- eve2pcap: the seconds field of pcap record headers was written from the
  wrong timestamp value, giving packets in downloaded pcap files bogus
  capture times.
- eve2pcap: downloads were served with a misspelled Content-Type of
  `application/vnc.tcpdump.pcap`; it is now the correct
  `application/vnd.tcpdump.pcap`.

## 0.26.0 - 2026-07-03

### Added
- Alerts can now be filtered by state from the search box with `is:archived`
  and `is:escalated`, negatable as `-is:archived` and `-is:escalated`. This
  works with the SQLite, Elasticsearch, and OpenSearch datastores.
- New `evebox test elastic` command (aliased `evebox test opensearch`) that
  loads a sample of EVE events into a throwaway index and exercises the queries
  and mutations EveBox runs in normal operation, to check supported
  Elasticsearch/OpenSearch backend behavior.
  - The throwaway index uses a unique per-run prefix, so its queries,
    mutations, and cleanup can only ever touch indices it created.
  - `--existing` runs read-only against an existing backend (no imports,
    mutations, or deletions), making it safe against a production cluster.
  - A backend test harness for SQLite and containerized
    Elasticsearch/OpenSearch versions lives in `testing/backends/`.
  - A companion `evebox test sqlite` command runs equivalent behavioral checks
    against a throwaway SQLite database.
- New `evebox check-update` command and a "Check for updates" button in the web
  UI's About dialog that report whether a newer EveBox release is available.
  - The check is always user initiated; EveBox never contacts the update server
    on its own.
  - The web UI fetches a small release manifest
    (`https://evebox.org/files/release/latest.json`) directly, without going
    through the EveBox server.
- The Help dialog now includes a "Search Queries" tab with examples for common
  search terms, shorthand fields, time filters, alert-state filters, and
  negation.

### Changed
- On OpenSearch, stats events are now indexed into a separate
  `{index}-stats-YYYY.MM.DD` index instead of the main daily event index.
  - This keeps the large number of `stats.*` counter fields out of the main
    event index mapping. Only newly created indices are affected; stats already
    stored in existing `{index}-YYYY.MM.DD` indices stay where they are and are
    aged out normally by retention.
  - Stats queries continue to search the full `{index}-*` pattern, so stats in
    both the new and the legacy indices remain visible, and index retention
    covers the new stats indices automatically.
  - This applies to OpenSearch only; Elasticsearch keeps everything in the
    single daily index. The split is also skipped in date-less index mode.
- The admin index management page now groups indices by date (with per-date doc
  and store-size subtotals and human-readable sizes), and labels the datastore
  as OpenSearch or Elasticsearch based on the actual backend.
  - Deletion now operates on whole days: a single "Delete Day" button removes
    all of a day's indices (events and stats) together, replacing the
    per-index delete buttons. Indices without a date in their name keep
    individual delete buttons.
- Unsupported Elasticsearch and OpenSearch versions now abort startup instead of
  only logging a warning and continuing.
  - EveBox requires Elasticsearch 7.10 or newer, or OpenSearch 2.6.0 or newer.
- Elasticsearch versions older than 8.19.0 now log/display a warning that
  EveBox may not work correctly.

### Fixed
- The `@ip` and `@mac` search filters now work in the SQLite alert search, not
  just the event search. Previously they silently matched nothing on the alerts
  view.
- SQLite alert searches now support `@from` and `@after` time filters,
  matching the existing `@to` and `@before` support.
- The event JSON view now renders valid JSON, with quoted field names and no
  trailing commas.
- Stopped using deprecated OpenSearch `inline` script fields for tag/history
  updates.

### Technical Updates
- Updated Rust dependencies.
- Updated Suricata rule parsing to use the published
  `suricatax-rule-parser` scanner API.
- Dropped the unused `hickory-dns` feature from `reqwest`.

## 0.25.0 - 2026-05-25

### Changed
- Improved refresh button loading state handling.

### Fixed
- Preserved alert list state when returning from an alert detail page with
  browser history.
  - Avoids showing an empty inbox after navigating away from an alert detail and
    back.

## 0.24.0 - 2026-03-12

### Added
- Added a sensor selector to the events page
- Added support for importing xz-compressed EVE JSON files with the SQLite CLI importer

### Changed
- Made `--config-directory` a global CLI argument
- Refined events page filter controls
  - Adjusted the filter row layout
  - Matched the event type selector styling with other controls
- Unified dashboard refresh control layout and button styling

### Performance
- Optimized printable payload tokenization in the SQLite importer
  - Extract ASCII alphanumeric words from printable payload fields
  - Avoid regex overhead in the ingest pipeline
  - Skip base64 and HTTP response body data via field-aware pathing

### Fixed
- Lowered the log level for lines not ending with a newline from `info` to `trace`
- Removed stray debug logging from SQLite retention tasks

### Technical Updates
- Removed `rusqlite` from the SQLite importer (wasn't tested, maintained)
- Updated Rust and webapp dependencies
- Added a clippy disallow for `time` RFC2822 formatting
- Removed dead code and cleaned up internal warnings

## 0.23.0 - 2025-12-27

- Release to update dependencies.

## 0.22.0 - 2025-11-15

### Features
- Enhanced stats dashboard with time range support
  - Added date navigation for browsing historical time windows
  - Display selected time range in UI
  - Multi-sensor support with per-sensor line graphs
  - Time range metadata included in API responses
  - Rate limiting for time range selection to prevent database overload
- Improved stats chart visualization
  - Added synchronized crosshair across all charts for easier data comparison
  - Fixed chart alignment by setting consistent Y-axis width
  - Added flow active, flow total, flow spare charts
  - Added TCP reassembly memory chart

### Performance
- Use Hickory DNS resolver for HTTP requests in server and agent
  - Avoids system resolver for better performance when making many DNS requests
  - Adds internal DNS caching to reduce repeated lookups
  - Particularly beneficial for agents sending batches of events
- SQLite query optimizations
  - Optimized sensor queries by mapping NULLs in Rust instead of SQL
  - Removed redundant date parameter from sensors query

### Changed
- Improved color palette consistency in webapp
  - Use consistent app color palette in overview pie chart instead of ChartJS defaults
  - Made first 20 colors in palette more visually distinct for better chart readability
- Simplified stats API by removing redundant time_range parameter

### Technical Updates
- Upgraded to Rust edition 2024
- Updated Rust MSRV to 1.85.0
- Updated various dependencies including Vite
- Fixed cargo audit warnings

## 0.21.0 - 2025-07-27

### Changed
- API routes simplified by removing version prefix (/api/1/* to /api/*)
  - Legacy /api/1/submit endpoint retained for backward compatibility with older agents
- Agent systemd service now uses /var/lib/evebox as default data directory
  - Prevents bookmark files from being created in root directory
  - Data directory can be overridden via environment variable
- Container build process updated to properly handle devel branch tagging

### Performance
- Server processor read efficiency optimized by replacing sleep(0) with yield_now()
  - Improves CPU utilization and reduces unnecessary spinning

### Fixed
- Fixed Debian package installation by ensuring /var/lib/evebox directory is created
  - Resolves issues when evebox services use EVEBOX_DATA_DIRECTORY=/var/lib/evebox
  - Fixes [#346](https://github.com/jasonish/evebox/issues/346)

### Technical Updates
- Updated to Axum web framework latest version
- Updated Rust MSRV to 1.82.0
- Updated dependencies:
  - nom parser updated to version 8
  - maxminddb updated
  - Various other Cargo dependencies updated

## 0.20.5 - 2025-06-04

### Added
- Added mDNS cards to address dashboard
- Added mDNS to event type dropdown

## 0.20.4 - 2025-05-08

### Added
- Added top source and destination IP cards to Overview dashboard
- Added eve2pcap CLI program

### Fixed
- Fixed sensor limit in Elasticsearch increased from 10 to 1000
  [#335](https://github.com/jasonish/evebox/issues/335)
- Fixed aggregation values by casting all to string
- Fixed DHCP dashboard by truncating sensor name if needed

### Changed
- Updated interface with prefix badges in alerts view
- Switched dashboard components to use pure Bootstrap
- Run webapp dev server on port 3636
- Updated dependencies (cargo, npm)
- Various build fixups and code formatting improvements

## 0.20.3 - 2025-03-27

- Fix issue with "." in comment form:
  https://github.com/jasonish/evebox/issues/330
- Fix persistence of a 0 query timeout in local storage.
- Fix issue disabling query timeout by setting it to 0.
- Add admin page to delete Elasticsearch indices.
- Date based retention for Elasticsearch.
- Add SQLite size and age based retention to webapp.

## 0.20.2 - 2025-01-31

- Remove JA4db user agent from event description. It can often be
  wrong.
- Non-alert events were getting an "alert" object due to
  "as_array_mut()" when checking for the existence of an
  "evebox-action" in the metadata. I don't think this was causing any
  issues, but annoying.

## 0.20.1 - 2025-01-30

- Fix broken authentication on non-https connections. Introduced with
  0.20.0. https://github.com/jasonish/evebox/issues/326.

## 0.20.0 - 2025-01-28

- Feature to fit screen height instead of number of rows. Only
  available for alerts.
- [fix] Pagination fixes.
- Kibana inspired filters. This is still a work in progress.
- [fix] Handle "null" or "empty" IP addresses.
- [fix] [sqlite] Fix negated queries.
- [webapp] Attempt to resolve IP addresses to hostnames using DNS
  records. This is still a work in progress.
- [fix] [opensearch] Fixes for OpenSearch as features only available in
  Elasticsearch were being used. This increases compatibility with
  OpenSearch as its used by ClearNDR (formerly SELKS).
- [eve2pcap] Use SID as filename when available.
- [webapp] Allow user to choose local time or UTC time:
  https://github.com/jasonish/evebox/issues/161
- Auto-archive events by filter:
  https://github.com/jasonish/evebox/issues/52
- [sqlite] Use server side events to stream back data such as
  aggregations, so updates in the UI can start right away.
- [elastic] Support custom certificate authority: https://github.com/jasonish/evebox/issues/222
- Auto archive events by date. Allows users to set a number of days,
  events older will be automatically archived.

## 0.19.0 - 2024-12-13

- [server] Don't forget session on server restart. Persists session
  tokens in the config db.
- Reduced data between client and server for inbox/alert views.
- Move to sqlx for database.
- Move to chrono for time.
- Re-add commenting, this for SQLite as well:
  https://github.com/jasonish/evebox/issues/271
- Send less data for alert views:
  https://github.com/jasonish/evebox/issues/261
- [alerts] Display `sni` and/or `rrname` in alerts view. Useful for
  alerts using `sni` or `rrname` as an IOC.
- [webapp] Re-add logout button. Disappeared in the move to SolidJS:
  https://github.com/jasonish/evebox/issues/315
- Start on a JA4 report, a bit crude but working.
- Support JA4db with an update tool and an API endpoint to update it.
- Support Suricata 8 DNS v3 records.

## 0.18.1 - 2024-05-08

- [sqlite] Add CLI commands to "optimize" and "analyze" the sqlite
  database. This can help use better indexes.
- [webapp] Add sensor filter inbox and alerts pages. Still might
  require some work.
- [webapp] Fix weird infinite loop in login when authentication is
  disable/enabled.
- [elastic] New utility command to set the field limit
- Many misc fixups

## 0.18.0 - 2024-02-14

### Upgrade Notes (**Breaking Changes**)

- The EveBox server will now enable HTTPS and authentication by
  default. This is done by generating a self-signed TLS certificate by
  default, and creating a user of the name "admin" with a randomly
  generated password that will be output in the server log.
  - To disable authentication on the server, one of the following can be done:
    - Add the command line option `--no-auth`
    - Set the environment variable: `EVEBOX_AUTHENTICATION_REQUIRED=false`
    - Set the configuration file field `authentication.required: false`
  - To disable HTTPS on the server, one of the following can be done:
    - Add the command line option `--no-tls`
    - Set the environment variable: `EVEBOX_HTTP_TLS_ENABLED=false`
    - Set the configuration file field `http.tls.enabled: false`
  - While the agent configuration file already supported
    `disable-certificate-check` in the configuration file, this has
    also been added to the `agent` command line with
    `--disable-certificate-check` (or `-k`).

### Changes

- [agent] Add hostname of machine the alert was read from. This
  includes the server when instructed to input events. The hostname of
  the machine generating the alert is added to the "evebox" field.
- [server] A data-directory isn't always required now, but can still
  be specified. If no data-directory is provided and the server can
  write to `/var/lib/evebox`, that directory will be used. Otherwise
  `$HOME/.config/evebox` will be used. This was done to facilitate the
  TLS and authentication by default, while still attempting to provide
  a *just works* experience.
- [server] Multiple input files can be specified on the command line.
- [webapp] Update to Bootstrap 5.3.2; use Bootstrap's own dark mode
  with minor color changes.

### Fixes

- Search negations. For example a query like `dns -"et info"` would
  match all requests that contain "dns" (case insensitive), but
  exclude all those contain the subscript "et info":
  https://github.com/jasonish/evebox/issues/275
- [webapp] Selecting the PCAP for payload was returning the packet,
  and vice-versa. Now fixed.

## 0.17.2 - 2023-05-27

- [elastic] Fixing negation queries using '-':
  https://github.com/jasonish/evebox/issues/266
- [server] Don't error out if authentication enabled but no users
  exist, instead just log an error:
  https://github.com/jasonish/evebox/issues/267
- [webapp] Use relative login URL:
  https://github.com/jasonish/evebox/issues/268
- [packaging] Fix quotes in systemd unit files:
  https://github.com/jasonish/evebox/issues/270

## 0.17.1 - 2023-03-27

- [elastic] Fix timestamp used in archive queries:
	https://github.com/jasonish/evebox/issues/263

## 0.17.0 - 2023-03-23 - SQLite

- Move to SolidJS for frontend development.
- New special query string keywords:
  - @ip: match src_ip or dest_ip, and other fields known to be IP addresses
  - @earliest:TIMESTAMP
  - @latest:TIMESTAMP
- Feature parity between SQLite and Elasticsearch. This means that
  some reports were removed, but should come back for both SQLite and
  Elasticsearch: https://github.com/jasonish/evebox/issues/95
- [sqlite] Enable event retention by default to a value of 7 days. If
  an SQLite database becomes too large, it can be hard to trim back
  down to a usable size without significant downtime.
- Start on a new overview report.
- Fix issue where alert report graph didn't refresh over time change:
  https://github.com/jasonish/evebox/issues/247
- Don't allow the agent to send a payload larger than the server can
  receive: https://github.com/jasonish/evebox/issues/248
- [webapp] Fix broken filter on SIDs search:
  https://github.com/jasonish/evebox/issues/251
- [packaging] Add default configuration file:
  https://github.com/jasonish/evebox/pull/221
- [webapp] Alert graph failing to refresh on time range change:
  https://github.com/jasonish/evebox/issues/247
- [agent] Add Elasticsearch as the submission endpoint for events.
- [elastic-import] Deprecated, use the agent instead.
- [sqlite] Database file size based event retention:
  https://github.com/jasonish/evebox/issues/256
- [server] Fix PCAP downloads when authentication fails:
  https://github.com/jasonish/evebox/issues/262

## 0.16.0 - 2022-11-12

- [server] Fix authentication:
  https://github.com/jasonish/evebox/issues/227,
  https://github.com/jasonish/evebox/issues/230
- [server] Auto archive: https://github.com/jasonish/evebox/issues/52
- [webapp] Update to Bootstrap 5
- [webapp] Update to Angular 14
- [sqlite] Typo when opening sqlite database:
  https://github.com/jasonish/evebox/issues/226
- Many cleanups from 0.15.0

## 0.15.0 - 2022-02-27

- [sqlite] Remove full text search engine. It provided little benefit on search
  and was very expensive to add events to.
- Add a stats view.
- [webapp] Update to Angular 13.
- [server] Move from Warp to Axum.
- [webapp] Remove Brace editor for pretty printing of JSON and replace with
  a JSON pretty printer module.
- [elastic] Fixes to Elastic field name mappings that should address issues
  with ECS. Most things seem to work.

## 0.14.0 - 2021-06-16

- Relicense under MIT, oops.
- Server: Wait for Elasticsearch to be ready:
  https://github.com/jasonish/evebox/issues/170
- Fix add users command to take parameters from command line as
  documented: https://github.com/jasonish/evebox/issues/173
- Rule parser: Fix stripping of quotes:
  https://github.com/jasonish/evebox/issues/177

## 0.13.1 - 2021-04-09

- Fix http request logging, and logging the remote IP address when behind a
  reverse proxy: https://github.com/jasonish/evebox/issues/163
- Fix client side authentication issue:
  https://github.com/jasonish/evebox/issues/160
- Fix initialization of SQLite events database:
  https://github.com/jasonish/evebox/issues/166

## 0.13.0 - 2021-03-18

### Fixes
- Flow report fixes.
- Netflow report fixes.
- Capitalization of app_proto's in web.
- When converting a packet to pcap, use the linktype from the packet info if
  available. If not available use ethernet. Fixes the case where the packet is
  from nfqueue, where its DLT_RAW.
- Unfocus time range selector after a new range is selected allowing keyboard
  shortcuts to work again without having to click somewhere in the page.
- Fix issue where the input section in the configuration file was
  being used even if enabled was set to false. This only happened when
  using a configuration file with an input section:
  https://github.com/jasonish/evebox/issues/159

### Changes
- Server: Allow wildcard in input filename to allow the usage of threaded eve
  output. For example: /var/log/suricata/eve.*.json.
- Agent: Allow multiple input paths to be specified.
- New keyboard shortcut, '\\' to open time range selector.

### Features
- New DHCP report that attempts to give you a picture of the devices that have 
  been assigned an IP(v4) address over the requested period of time.

## 0.12.0 - 2020-09-25

### Changes
- Server rewritten in Rust. Ideally this should not be noticed.
- Stop tagging events with "archived" and "escalated", and only use
  "evebox.archived" and "evebox.escalated". This should not be noticed
  as EveBox has been using both tags for a very long.
- The Docker image is now based on Alpine Linux. Scratch could be
  used, but it would break compatibility with previous images.
- Agent: The baheaviour of using the log filename suffixed with ".bookmark
  has been removed. The agent will prefer to use the configured bookmark
  directory (aka data-directory) instead, or if not set, the current
  directory where EveBox is being run from. However, if these deprecated
  bookmark filenames exist (like after an upgrade), they will continue
  to be used.
- The command "esimport" has been renamed to "elastic-import".

### Fixes
- Fix the index_pattern when adding a template to Elasticsearch with a
  non logstash index.
- Fix disabling of certificate checks for connecting to an Elasticsearch
  server with a self-signed certificate.
  https://github.com/jasonish/evebox/issues/144

### Breaking Changes
- License: AGPL
- LetsEncrypt support has been removed.

### Known Issues
- When using a self-signed certificate, the hostname being connected
  to must match the hostname in the certificate.

## 0.11.0 - 2020-03-26

### Enhancements
- Handle Filebeat overriding the "host" field with its own object by
  normalizing the sensor name before rendering. If Filebeat is used,
  the Suricata provided sensor name is lost, so use the Filebeat
  provided host.name
  instead. https://github.com/jasonish/evebox/issues/100
- Allow `esimport` to read from multiple eve files. If bookmarking is
  used, `--bookmark-dir` must be used instead of
  `--bookmark-filename`. https://github.com/jasonish/evebox/issues/98
- Support Elastic
  Search 7. https://github.com/jasonish/evebox/issues/112
- Reduce the amount of per minute logs by moving some message to debug
  (verbose) mode. https://github.com/jasonish/evebox/issues/116

### Fixes
- Show event services on first click through to event, rather than having
  to refresh to see them.
  Issue: https://github.com/jasonish/evebox/issues/109
- Fix sensor name display when event is clicked on in inbox or alert
  view. https://github.com/jasonish/evebox/issues/104

### Breaking Changes
- `esimport` now uses a default index of `logstash` instead of
  `evebox` to match common usage.
- The `evebox` application now requires a command name. It will not
  fallback to the server command anymore.
- The EveBox server will now bind to localhost by default instead of
  being open. Use the `--host` command line option to accept connections
  more openly. https://github.com/jasonish/evebox/issues/110
- GitHub authentication has been removed. Looks like its been broken for
  a little while now.

### Known Issues
- Filebeat: The basic views work with Filebeat indices but searching
  does not. This is due to Filebeat indexing fields as keywords which
  complicates "free text" searching. This will probably not be fixed,
  but instead focus will be on supporting Elastic Search ECS (or more
  simply the Suricata plugin for filebeat) -
  https://github.com/jasonish/evebox/issues/97

### Deprecations
- LetsEncrypt support: This is better done by a reverse proxy where
  LetsEncrypt support is more of a design goal.
- Plain Filebeat indices will likely be deprecated due to issues with
  searching.

[Full Changelog](https://github.com/jasonish/evebox/compare/0.10.2..0.11.0)

## 0.10.2 - 2019-01-30

### Fixed
- If EveBox is installing the Elastic Search template, re-configure
  after installation to figure out the keyword suffix instead of
  requiring EveBox to be
  restarted. https://github.com/jasonish/evebox/issues/85
- Update the Brace Javascript dependency. Fixes issue loading event
  view. https://github.com/jasonish/evebox/issues/91
- In agg reports use default min_doc_count of 1 instead of 0. Prevents
  values from showing in the report that have 0 hits, when the number
  of results in less than the number of results requested. Affects:
  Elastic Search. https://github.com/jasonish/evebox/issues/99
- Remove top rrdata from DNS report as its not really valid with DNS
  v2 alerts. Best to remove it until an alternate metric can be used
  to report on DNS responses. Closes
  https://github.com/jasonish/evebox/issues/72.
- Fixed pager button on "Events"
  view. https://github.com/jasonish/evebox/issues/92
- Fix issue with drop down event type selector on events view page
  where choosing an event type was taking users back to the index.
- Fix pcap downloads when authentication is on. This requires setting
  a cookie as this isn't an XHR/REST style request.
  https://github.com/jasonish/evebox/issues/90
- Fix doc on adding a
  user. https://github.com/jasonish/evebox/issues/89

[Full Changelog](https://github.com/jasonish/evebox/compare/0.10.1..0.10.2)

## 0.10.1 - 2018-12-20
- Fix issue when behind a path on a reverse
  proxy. https://github.com/jasonish/evebox/issues/84

[Full Changelog](https://github.com/jasonish/evebox/compare/0.10.0..0.10.1)

## 0.10.0 - 2018-12-19
- Update to Angular 7.
- Migrate to Go 1.11 module support. This requires Go 1.11, but no
  longer requires building in the GOPATH.
- Event rendering fixes.
- Allow Elastic Search index prefix and template name to be
  different. https://github.com/jasonish/evebox/issues/83

[Full Changelog](https://github.com/jasonish/evebox/compare/0.9.1...0.10.0)

## 0.9.1 - 2018-05-29
- Better Elastic Search version support, including Elastic Search 6.
- Fix rule highlight (including making reference URLs links).
- Various event view cleanups.
- [Agent] The agent will now add the rule to the alert object, the same location
  as Suricata.
- [Elastic Search] If no keyword found, use "raw" for those remaining Elastic
  Search 2 templates out there.

[Full Changelog](https://github.com/jasonish/evebox/compare/0.9.0...0.9.1)

## 0.9.0 - 2018-02-07

**Fixed**
- The inbox will not remember the sort after after archiving or
  escalating event. Indicators of sort order were added, and the sort
  order is now retained after refresh or page
  reload. https://github.com/jasonish/evebox/issues/61
- [Elastic Search] Per IP report when the src_ip and dest_ip fields
  have been mapped to the IP datatype
  (https://github.com/jasonish/evebox/issues/56)
- When parsing rules, if parse error was encountered the remaining
  rules would not be parsed. Instead log and continue parsing.
- Various fixes to oneshot where it would stop reading the input file.
- Fix eve reader getting stuck on malformed records
  (https://github.com/jasonish/evebox/issues/69)
- Various fixes to the SSH report.

**Changes**
- Upgrade the Bootstrap CSS framework to version 4.
- Include Logstash 6 template for use with Elastic Search 6.
- Convert the SSH histogram graph to bars instead of lines, in
  consideration of doing this for all histogram graphs.

**Removed**
- Support for Elastic Search versions less than 5.

[Full Changelog](https://github.com/jasonish/evebox/compare/0.8.1...0.9.0)

## 0.8.1 - 2017-12-10

**Added**
- Commenting support for PostgreSQL.
  - With "has:comment" query string support.
  - And "comment:SOME_STRING" for search comments.
- In oneshot mode, continue reading the last file to pickup new events
  (https://github.com/jasonish/evebox/issues/54).
- Add "Newer" and "Oldest" buttons to the "Events" view.

**Fixed**
- Fix an issue with updating the "active" row after archiving events.
- Strip trailing slashes in the Elastic Search URL
  (https://github.com/jasonish/evebox/issues/55).

**Changes**
- In requests to the backend, rename maxTs, minTs, eventType to
  max_ts, min_ts and event_type.

[Full Changelog](https://github.com/jasonish/evebox/compare/0.8.0...0.8.1)

## 0.8.0 - 2017-06-30

**Added**
- The agent, and the server when reading logs can now add the rule to
  the event by providing the location of the rule files in the
  configuration.
- Add option to esimport to add rule to event.
- If an event has a "rule" object it will now be displayed in the
  event details.
- Initial support for PostgreSQL. Like SQLite this does not yet
  support reporting.
- Event history recording. A timestamp and username will be recorded
  when an alert is archived, escalated or de-escalated.
- Support for commenting on events (Elastic Search only)
  (https://github.com/jasonish/evebox/issues/36).
- Specific support for displaying the HTTP response body if available
  in Eve entries. Requires Suricata 4.0.0-rc1 or newer
  (https://github.com/jasonish/evebox/issues/40)
  
**Fixed**
- Fix an issue where alerts may not be archived if their @timestamp
  and timestamp fields were out of sync -
  https://github.com/jasonish/evebox/issues/48.
- A usability issue where the alert view would be reset to 100 items
  after arching event, if previously set to "all" -
  https://github.com/jasonish/evebox/issues/49.
- Elastic Search mapping errors on flow and netflow reports -
  https://github.com/jasonish/evebox/issues/39

[Full Changelog](https://github.com/jasonish/evebox/compare/0.7.0...0.8.0)

## 0.7.0 - 2017-04-22

**Added**
- Optional authentication. Authentication can now be enabled with
  simple usernames and passwords. GitHub can also be used for
  authentication using Oauth2, however, the user must first be created
  in EveBox.
- New command, _evebox config users_, to create users.
- Create and use a "configdb". This is a database separate from event
  databases for storing data such as users. Will contain more
  configuration data in the future.
- TLS support. The server can be provided with a certificate and key
  to enable TLS. The "gencert" subcommand has been added to help
  generate self signed certificates. Or, if the server is publicly
  accessible, Letsencrypt can be used.

**Breaking Changes**
- RPM and Debian package installs started with systemd now run as the
  user _evebox_. This really only matters if using an SQLite database,
  and the database file will need to have its permissions updated so
  the _evebox_ user will have read and write access to it.
- All binary builds are now linked with SQLite as SQLite is used for
  the configuration database. This really only matters when trying to
  cross compile EveBox, which may or may not work going forward.

[Full Changelog](https://github.com/jasonish/evebox/compare/0.6.1...0.7.0)

## 0.6.1 - 2017-04-02
[Full Changelog](https://github.com/jasonish/evebox/compare/0.5.0...0.6.1)
- Upgrade to Angular 4 and Angular CLI 1.0 and use its AOT compilation
  feature reducing the Javascript size even further. Combined with
  response compression, initial data loaded by the browser is about
  7-8x less.
- Compress HTTP responses speeding up initial load times.
- New "oneshot" mode - a mode where EveBox directly reads in an
  eve.log file into an SQLite database for one time viewing, then
  cleans up after itself.
- The EveBox server can now process an eve file without an agent
  (basically an embedded agent), storing the events in Elastic Search
  or SQLite
- When using Elastic Search 5.2+, use the update_by_query API to
  archive and escalate events. This should speed up archiving.
- Fix Elastic Search keyword handling when Filebeat is used to send
  eve logs directly to Elastic Search.
- Reports:
  - In addition to the event views, there are now some report views.
- EveBox Agent:
  - The EveBox agent is a replacement for Filebeat and/or Logstash. It
    can read Suricata eve log files sending them to the EveBox server
    which will then store them to the configured data store (Elastic
    Search or SQLite).
- SQLite Support:
  - SQLite can now be used as a backend. This is suitable for smaller
	installations where event load is light.
  - Reports are currently not supported with SQLite.
- If the agent is being used to submit events and the datastore is
  Elastic Search, create a template if one doesn't already index for
  the configured index. For Elastic Search 2.x and Logstash 2 template
  is used, for Elastic Search 5.x and Logstash 5 template is used.
- A start on some documentation:
  http://evebox.readthedocs.io/en/latest/index.html

## 0.5.0 - 2016-06-17
[Full Changelog](https://github.com/jasonish/evebox/compare/0.4.0...0.5.0)
- EveBox is now runs as a server instead of just some static files
  that use the browser to connect directly to Elastic Search. This
  will allow:
  - Simple setup and dealing with CORS.
  - A platform to provide new features and other database options
    moving forward.

## 0.4.0 - 2015-12-10
[Full Changelog](https://github.com/jasonish/evebox/compare/0.3.0...0.4.0)
- Lots of UI updates.

## 0.3.0 - 2014-07-30
[Full Changelog](https://github.com/jasonish/evebox/compare/0.2.0...0.3.0)
- Depends on Elastic Search 1.3.0+.
- Use Groovy for Elastic Search scripting.  Works with the default
  configuration now (no need to enable dynamic scripting).
- Use the new top hits aggregation in ES 1.3 to limit the number of
  trips to the ES to build an aggregate view.
- Display packet and payload data now available in Suricata eve logs
  (Only in Suricata git builds as of now).

## 0.2.0 - 2014-05-20
[Full Changelog](https://github.com/jasonish/evebox/compare/0.1.0...0.2.0)
- Aggregate events.
- First step at view non-alert events.

## 0.1.0 - 2014-05-22
- Initial release.
