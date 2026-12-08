// SPDX-FileCopyrightText: (C) 2026 Jason Ish <jason@codemonkey.net>
// SPDX-License-Identifier: MIT

import {
  createEffect,
  createSignal,
  createUniqueId,
  For,
  onCleanup,
  onSettled,
  Show,
} from "solid-js";
import { useSearchParams } from "@solidjs/router";
import "./ui/bootstrap";
import { API, getEventById } from "./api";
import { serverConfig } from "./config";
import { pcapFormatPreference } from "./preferences";
import { EventSource } from "./types";
import { addError, addNotification } from "./Notifications";
import { Top } from "./Top";
import {
  datetime_local_to_rfc3339,
  is_valid_datetime_local,
  to_datetime_local_input,
} from "./datetime";

// The duration presets offered by the small dropdown next to a
// duration text field.
const DURATION_PRESETS = ["1m", "5m", "15m", "1h"];

// The max-size presets offered next to the max-size field.
// "unlimited" lifts the output cap entirely.
const MAX_SIZE_PRESETS = ["50mb", "200mb", "1gb", "unlimited"];

// Format a byte count the way the max-size field expects it back
// ("50mb", "2gb", or a bare byte count), using the same decimal units
// as the server's size parser.
function formatMaxSize(bytes: number): string {
  if (bytes > 0 && bytes % 1_000_000_000 === 0) {
    return `${bytes / 1_000_000_000}gb`;
  }
  if (bytes > 0 && bytes % 1_000_000 === 0) {
    return `${bytes / 1_000_000}mb`;
  }
  return String(bytes);
}

// The server's default pcap max size, pre-filled into the field so the
// user sees the effective cap. Empty when the server did not report one
// (pcap compiled out); an empty field falls back to the server default.
function defaultMaxSize(): string {
  const bytes = serverConfig()?.pcap?.max_size_bytes;
  return bytes != null ? formatMaxSize(bytes) : "";
}

// The event's sensor identity, mirroring the server's normalization:
// plain EVE carries `host` as a string, while ECS carries it as an
// object where `agent.name` is the sensor identity and `host.name`
// only a fallback.
function pcapSensorIdentity(
  event: EventSource | undefined,
): string | undefined {
  if (typeof event?.host === "string") {
    return event.host;
  }
  const agentName = (event as any)?.agent?.name;
  if (typeof agentName === "string") {
    return agentName;
  }
  const hostName = event?.host?.name;
  if (typeof hostName === "string") {
    return hostName;
  }
  return undefined;
}

// Whether automatic routing has a currently available packet-capture
// source, and if not, why. Best effort — the server is authoritative.
// With an operator routing table the table is fully in control: the
// first matching rule, else the default source, else no source.
// Without one (or while it is still unloaded), match the backend's
// implicit routing order: sensor identity, importing agent identifier,
// then the older importing-agent hostname stamp. Only truly anonymous
// events and standalone requests may use the single-source fallback.
export function automaticPcapSource(
  event: EventSource | undefined,
  sources: API.PcapSource[] | undefined,
  routing: API.PcapRouting | undefined,
): { ok: boolean; reason?: string } {
  if (sources === undefined) {
    return {
      ok: false,
      reason: "Capture source availability could not be confirmed.",
    };
  }
  if (sources.length === 0) {
    return { ok: false, reason: "No capture source is connected." };
  }

  // Present mirrors the server's is_empty(): any rule, or a non-null
  // default.
  if (routing && (routing.rules.length > 0 || routing.default != null)) {
    const sensor = pcapSensorIdentity(event);
    const rule =
      sensor !== undefined
        ? routing.rules.find((r) => r.sensor === sensor)
        : undefined;
    const target = rule?.source ?? routing.default;
    if (target == null) {
      // A standalone request has no event to match rules against; the
      // only thing that could route it is a default source.
      if (sensor !== undefined) {
        return {
          ok: false,
          reason: `No routing rule matches sensor "${sensor}".`,
        };
      }
      return {
        ok: false,
        reason:
          event !== undefined
            ? "No routing rule matches this event."
            : "The routing table has no default source.",
      };
    }
    if (sources.some((s) => s.name === target)) {
      return { ok: true };
    }
    return {
      ok: false,
      reason: `Capture source "${target}" is not connected.`,
    };
  }

  const sensor = pcapSensorIdentity(event);
  if (
    sensor !== undefined &&
    sources.some((source) => source.kind === "agent" && source.name === sensor)
  ) {
    return { ok: true };
  }

  const rawAgentId = event?.evebox?.agent?.id;
  const agentId = typeof rawAgentId === "string" ? rawAgentId.trim() : "";
  if (agentId) {
    if (
      sources.some(
        (source) => source.kind === "agent" && source.name === agentId,
      )
    ) {
      return { ok: true };
    }
    return {
      ok: false,
      reason: "This event's agent is not providing packet capture.",
    };
  }

  const rawAgentHostname = event?.evebox?.agent?.hostname;
  const agentHostname =
    typeof rawAgentHostname === "string" ? rawAgentHostname.trim() : "";
  if (agentHostname) {
    const matches = sources.filter(
      (source) => source.kind === "agent" && source.hostname === agentHostname,
    );
    if (matches.length === 1) {
      return { ok: true };
    }
    return {
      ok: false,
      reason:
        matches.length === 0
          ? "This event's agent is not providing packet capture."
          : "Multiple capture sources match this event's agent.",
    };
  }

  if (event !== undefined) {
    if (sources.some((source) => source.kind === "server")) {
      return { ok: true };
    }
    if (sensor !== undefined) {
      return {
        ok: false,
        reason: `No capture source is available for sensor "${sensor}".`,
      };
    }
  }

  if (sources.length === 1) {
    return { ok: true };
  }
  return {
    ok: false,
    reason: "Multiple capture sources are available.",
  };
}

// What choosing pcapng means for the file, and how to undo it. Shown
// with the Format field on the custom download page.
export function PcapngHelp() {
  return (
    <>
      A pcapng file embeds the event, sensor name and filter. Run{" "}
      <code>editcap -F pcap in.pcapng out.pcap</code> to remove them before
      sharing a file.
    </>
  );
}

// Map a structured pcap error to a user-facing message. Shared by the
// event view download button and the standalone page.
export function pcapErrorMessage(err: any): string {
  switch (err.code) {
    case "no-match":
      return "No packets matched this event's flow in the capture.";
    case "no-candidate-files":
      return "No capture files cover this time window (rotated out).";
    case "busy":
      return "Packet capture is busy; try again shortly.";
    case "timeout":
      return "Packet capture did not produce output in time.";
    case "bad-filter":
      return `Invalid capture filter: ${err.message}`;
    case "not-configured":
    case "no-source":
      return "No capture source is available for this request.";
    case "ambiguous-source":
      return "Multiple capture sources could serve this request; select a source and try again.";
    case "source-busy":
      return "The capture source is busy; try again shortly.";
    case "agent-unresponsive":
      return "The capture agent is not responding; try again shortly.";
    default:
      return err.message ?? "PCAP request failed.";
  }
}

// A tiny download controller for the standalone page. It pre-flights
// the request (validate), surfacing request errors, then hands the byte
// transfer to the browser to stream straight to disk. Starting a new
// download aborts any pre-flight still in flight; unmounting cancels
// only that pre-flight. The browser owns the native transfer after it
// starts.
function usePcapDownload(): {
  pending: () => boolean;
  download: (params: API.PcapRequestParams) => Promise<void>;
  cancel: () => void;
} {
  const [pending, setPending] = createSignal(false);
  let abort: AbortController | undefined;

  const download = async (params: API.PcapRequestParams) => {
    // A new request supersedes any pre-flight still in flight.
    abort?.abort();
    const controller = new AbortController();
    abort = controller;
    setPending(true);
    try {
      // Pre-flight so a bad request surfaces as a toast; then hand the
      // transfer to the browser, which streams it straight to disk.
      await API.validatePcap(params, controller.signal);
      // The streamed download has no in-page progress, and an empty
      // result is saved as a valid empty pcap rather than an error, so
      // set expectations before handing off to the browser.
      addNotification("Capture starting; your download will begin shortly");
      API.startPcapDownload(params, (error) => {
        addError(pcapErrorMessage(error));
      });
    } catch (err: any) {
      if (err?.name === "AbortError") {
        // User cancelled (or navigated away); not an error.
      } else if (err instanceof API.PcapError) {
        addError(pcapErrorMessage(err));
      } else {
        addError(`PCAP request failed: ${err}`);
      }
    } finally {
      // A superseded request must not clear the newer request's state.
      if (abort === controller) {
        abort = undefined;
        setPending(false);
      }
    }
  };

  const cancel = () => {
    abort?.abort();
    abort = undefined;
    setPending(false);
  };

  onCleanup(cancel);

  return { pending, download, cancel };
}

// Build an editable BPF approximation of an event's flow, client-side,
// from the event's _source fields. This is only a starting point the
// user can edit or clear.
// BPF primitives for the protocol names Suricata reports. Protocols
// without a BPF keyword (GRE, ESP, ...) are left out of the filter; the
// host clauses still narrow the match.
const BPF_PROTO_KEYWORDS: { [proto: string]: string } = {
  tcp: "tcp",
  udp: "udp",
  sctp: "sctp",
  icmp: "icmp",
  "ipv6-icmp": "icmp6",
  icmpv6: "icmp6",
};

// Protocols whose events carry real ports. Suricata reuses the port
// fields for the ICMP type and code, which a BPF "port" clause would
// reject.
const PORT_PROTOCOLS = ["tcp", "udp", "sctp"];

function buildFlowFilter(source: EventSource): string {
  const parts: string[] = [];
  const proto = source.proto?.toLowerCase();
  if (proto && BPF_PROTO_KEYWORDS[proto]) {
    parts.push(BPF_PROTO_KEYWORDS[proto]);
  }
  if (source.src_ip) {
    parts.push(`host ${source.src_ip}`);
  }
  if (source.dest_ip) {
    parts.push(`host ${source.dest_ip}`);
  }
  if (proto && PORT_PROTOCOLS.includes(proto)) {
    if (source.src_port !== undefined && source.src_port !== null) {
      parts.push(`port ${source.src_port}`);
    }
    if (source.dest_port !== undefined && source.dest_port !== null) {
      parts.push(`port ${source.dest_port}`);
    }
  }
  return parts.join(" and ");
}

// A labelled text field with a small "Preset" dropdown that fills in
// one of a few common values. Shared by the duration and max-size
// fields.
function PresetTextField(props: {
  label: string;
  value: string;
  setValue: (v: string) => void;
  presets: string[];
  placeholder: string;
  help?: string;
}) {
  const controlId = createUniqueId();
  return (
    <div class="mb-3">
      <label class="form-label" for={controlId}>
        {props.label}
      </label>
      <div class="d-flex gap-2">
        <input
          id={controlId}
          class="form-control"
          type="text"
          value={props.value}
          onInput={(e) => props.setValue(e.currentTarget.value)}
          placeholder={props.placeholder}
        />
        <div class="dropdown">
          <button
            type="button"
            class="btn btn-outline-secondary dropdown-toggle"
            data-bs-toggle="dropdown"
            aria-expanded="false"
            aria-label={`${props.label} presets`}
          >
            Preset
          </button>
          <div class="dropdown-menu dropdown-menu-end">
            <For each={props.presets}>
              {(p) => (
                <button
                  type="button"
                  class="dropdown-item"
                  onClick={() => props.setValue(p)}
                >
                  {p}
                </button>
              )}
            </For>
          </div>
        </div>
      </div>
      <Show when={props.help}>
        <small class="form-text">{props.help}</small>
      </Show>
    </div>
  );
}

// A duration text field ("1m", "5m", ...) with a preset dropdown.
function DurationField(props: {
  label: string;
  value: string;
  setValue: (v: string) => void;
}) {
  return (
    <PresetTextField
      label={props.label}
      value={props.value}
      setValue={props.setValue}
      presets={DURATION_PRESETS}
      placeholder={"1m"}
      help={"Use whole seconds or s/m/h/d/w units, e.g. 30s, 5m, 1h30m."}
    />
  );
}

// A max-size text field ("200mb", "1gb", "unlimited", ...) with a
// preset dropdown. An empty value leaves the server's configured
// default in place.
function MaxSizeField(props: { value: string; setValue: (v: string) => void }) {
  return (
    <PresetTextField
      label={"Max size"}
      value={props.value}
      setValue={props.setValue}
      presets={MAX_SIZE_PRESETS}
      placeholder={"server default"}
    />
  );
}

// The primary action button: it starts validation when idle and cancels
// while that pre-flight is pending. The browser owns the native transfer.
function PcapDownloadButton(props: {
  pending: boolean;
  disabled?: boolean;
  onDownload: () => void;
  onCancel: () => void;
}) {
  return (
    <button
      type="button"
      class="btn btn-primary"
      disabled={!props.pending && props.disabled}
      onClick={() => (props.pending ? props.onCancel() : props.onDownload())}
    >
      <Show when={props.pending} fallback={"Download"}>
        <span
          class="spinner-border spinner-border-sm"
          role="status"
          aria-hidden="true"
        />{" "}
        Cancel…
      </Show>
    </button>
  );
}

// The free-form PCAP filter form fields (filter, optional "use this
// flow", start time, duration). The page owns the signals and may
// provide an event as a convenient starting point.
function PcapFilterFields(props: {
  filter: string;
  setFilter: (v: string) => void;
  start: string;
  setStart: (v: string) => void;
  duration: string;
  setDuration: (v: string) => void;
  maxSize: string;
  setMaxSize: (v: string) => void;
  format: API.PcapFormat;
  setFormat: (v: API.PcapFormat) => void;
  // When present, offers a "Use this flow" button that fills the
  // filter with an editable BPF approximation of the event's flow.
  event?: EventSource;
}) {
  const filterId = createUniqueId();
  const startId = createUniqueId();
  const formatId = createUniqueId();
  return (
    <>
      <div class="mb-3">
        <label class="form-label" for={filterId}>
          PCAP filter
        </label>
        <textarea
          id={filterId}
          class="form-control font-monospace"
          rows={2}
          value={props.filter}
          onInput={(e) => props.setFilter(e.currentTarget.value)}
          placeholder={"PCAP filter… (empty matches all packets)"}
        />
        <Show when={props.event}>
          <button
            type="button"
            class="btn btn-link btn-sm p-0 mt-1 text-decoration-none"
            onClick={() => props.setFilter(buildFlowFilter(props.event!))}
          >
            ↳ Use this event's flow
          </button>
        </Show>
      </div>
      <div class="mb-3">
        <label class="form-label" for={startId}>
          Start time
        </label>
        <input
          id={startId}
          class="form-control"
          type="datetime-local"
          step={1}
          value={props.start}
          onInput={(e) => props.setStart(e.currentTarget.value)}
        />
      </div>
      <DurationField
        label={"Duration"}
        value={props.duration}
        setValue={props.setDuration}
      />
      <MaxSizeField value={props.maxSize} setValue={props.setMaxSize} />
      <div class="mb-3">
        <label class="form-label" for={formatId}>
          Format
        </label>
        <select
          id={formatId}
          class="form-select"
          value={props.format}
          onChange={(e) =>
            props.setFormat(
              e.currentTarget.value === "pcapng" ? "pcapng" : "pcap",
            )
          }
        >
          <option value={"pcap"}>pcap</option>
          <option value={"pcapng"}>pcapng (with event details)</option>
        </select>
        <small class="form-text">
          <PcapngHelp />
        </small>
      </div>
    </>
  );
}

// Standalone custom-download page. With an event_id query parameter it
// loads that event and pre-fills the editable start time and BPF. With
// no event context it starts as a generic time-and-filter form.
export function PcapDownload() {
  const [searchParams] = useSearchParams<{ event_id?: string }>();
  const dl = usePcapDownload();
  const [eventContext, setEventContext] = createSignal<EventSource>();
  const [eventContextLoading, setEventContextLoading] = createSignal(false);
  const [eventContextFailed, setEventContextFailed] = createSignal(false);
  const [filter, setFilter] = createSignal("");
  const [start, setStart] = createSignal(to_datetime_local_input());
  const [duration, setDuration] = createSignal("1m");
  const [maxSizeOverride, setMaxSize] = createSignal<string>();
  // Follow the server default until the user edits the field, including
  // clearing it to fall back to the server's cap at download time.
  const maxSize = () => maxSizeOverride() ?? defaultMaxSize();
  // Preselected from the browser's preference; changing it here is for
  // this download only and does not change the preference.
  const [format, setFormat] =
    createSignal<API.PcapFormat>(pcapFormatPreference);
  const [sources, setSources] = createSignal<API.PcapSource[]>([]);
  const [sourcesLoaded, setSourcesLoaded] = createSignal(false);
  const [sourcesFailed, setSourcesFailed] = createSignal(false);
  const [routing, setRouting] = createSignal<API.PcapRouting>();
  const [source, setSource] = createSignal("");
  const sourceId = createUniqueId();
  let requestedEventId: string | undefined;

  const eventId = () => searchParams.event_id?.trim() || undefined;

  // Available sources are point-in-time (agents connect and go away);
  // fetch on entry and let "Automatic" stay correct regardless.
  onSettled(() => {
    const controller = new AbortController();
    API.getPcapSources(controller.signal)
      .then((available) => {
        setSources(available);
        setSourcesLoaded(true);
      })
      .catch((err: any) => {
        if (err?.name !== "AbortError") {
          setSourcesFailed(true);
        }
      });
    // A failed routing fetch leaves the implicit mirror in place; the
    // server is authoritative either way.
    API.getPcapRouting(controller.signal)
      .then(setRouting)
      .catch(() => {});
    return () => controller.abort();
  });

  createEffect(eventId, (id) => {
    requestedEventId = id;
    setEventContext(undefined);
    setEventContextFailed(false);

    if (!id) {
      setEventContextLoading(false);
      setFilter("");
      setStart(to_datetime_local_input());
      return;
    }

    setEventContextLoading(true);
    getEventById(id)
      .then((event) => {
        if (requestedEventId !== id) return;
        setEventContext(event._source);
        setFilter(buildFlowFilter(event._source));
        setStart(
          to_datetime_local_input(
            event._source.flow?.start || event._source.timestamp,
          ),
        );
      })
      .catch((err: any) => {
        if (requestedEventId !== id) return;
        console.error(`Failed to load event context for PCAP download: ${err}`);
        setEventContextFailed(true);
      })
      .finally(() => {
        if (requestedEventId === id) {
          setEventContextLoading(false);
        }
      });
  });

  const automaticSource = () =>
    automaticPcapSource(
      eventContext(),
      sourcesLoaded() ? sources() : undefined,
      routing(),
    );
  const automaticSourceAvailable = () => automaticSource().ok;

  const download = () => {
    if (!automaticSourceAvailable() && source() === "") {
      addError("Select a capture source.");
      return;
    }
    if (!is_valid_datetime_local(start())) {
      addError("Enter a valid start time.");
      return;
    }
    const params: API.PcapRequestParams = {
      start: datetime_local_to_rfc3339(start()),
      duration: duration() || "1m",
      format: format(),
    };
    const contextEventId = eventId();
    if (eventContext() && contextEventId) {
      params.eventId = contextEventId;
    }
    if (filter().trim() !== "") {
      params.filter = filter();
    }
    if (maxSize().trim() !== "") {
      params.maxSize = maxSize();
    }
    if (source() !== "") {
      params.source = source();
    }
    dl.download(params);
  };

  return (
    <>
      <Top />
      <div class="container mt-4">
        <div class="row justify-content-center">
          <div class="col-sm-12 col-md-10 col-lg-8 col-xl-6">
            <div class={"card"}>
              <div class={"card-header"}>Download PCAP</div>
              <div class={"card-body"}>
                <Show
                  when={serverConfig()?.pcap != null}
                  fallback={
                    <div class={"alert alert-secondary mb-0"}>
                      Packet capture is not configured.
                    </div>
                  }
                >
                  <Show when={eventContextLoading()}>
                    <div class={"alert alert-secondary"}>
                      Loading event context…
                    </div>
                  </Show>
                  <Show when={eventContextFailed()}>
                    <div class={"alert alert-warning"}>
                      Could not load event {eventId()}; using a generic custom
                      download instead.
                    </div>
                  </Show>
                  <Show when={eventContext()}>
                    <div class={"alert alert-secondary"}>
                      Start time and filter were pre-filled from event{" "}
                      {eventId()}.
                    </div>
                  </Show>
                  <Show when={sourcesFailed()}>
                    <div class={"alert alert-warning"}>
                      Could not load the available capture sources.
                    </div>
                  </Show>
                  <Show when={sourcesLoaded() && sources().length === 0}>
                    <div class={"alert alert-warning"}>
                      No capture sources are currently available.
                    </div>
                  </Show>
                  <Show when={sources().length > 0}>
                    <div class="mb-3">
                      <label class="form-label" for={sourceId}>
                        Capture source
                      </label>
                      <select
                        id={sourceId}
                        class="form-select"
                        value={source()}
                        onChange={(e) => setSource(e.currentTarget.value)}
                      >
                        <option
                          value={""}
                          disabled={!automaticSourceAvailable()}
                        >
                          {automaticSourceAvailable()
                            ? "Automatic (from event or sole source)"
                            : "Select a capture source"}
                        </option>
                        <For each={sources()}>
                          {(s) => (
                            <option value={s.name}>
                              {s.name}
                              {s.kind === "agent" ? " — agent" : ""}
                            </option>
                          )}
                        </For>
                      </select>
                      <Show when={!automaticSourceAvailable()}>
                        <small class="form-text text-muted">
                          {automaticSource().reason} Select a source for a
                          custom capture.
                        </small>
                      </Show>
                    </div>
                  </Show>
                  <PcapFilterFields
                    filter={filter()}
                    setFilter={setFilter}
                    start={start()}
                    setStart={setStart}
                    duration={duration()}
                    setDuration={setDuration}
                    maxSize={maxSize()}
                    setMaxSize={setMaxSize}
                    format={format()}
                    setFormat={setFormat}
                    event={eventContext()}
                  />
                  <PcapDownloadButton
                    pending={dl.pending()}
                    disabled={
                      eventContextLoading() ||
                      !is_valid_datetime_local(start()) ||
                      (!automaticSourceAvailable() && source() === "")
                    }
                    onDownload={download}
                    onCancel={dl.cancel}
                  />
                </Show>
              </div>
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
