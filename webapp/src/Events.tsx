// SPDX-FileCopyrightText: (C) 2023 Jason Ish <jason@codemonkey.net>
// SPDX-License-Identifier: MIT

import { Top } from "./Top";
import * as API from "./api";
import {
  createEffect,
  createMemo,
  createSignal,
  For,
  Match,
  on,
  onCleanup,
  onMount,
  Show,
  Switch,
} from "solid-js";
import { EventWrapper } from "./types";
import { useNavigate, useSearchParams } from "@solidjs/router";
import { formatEventDescription } from "./formatters";
import { BiCaretRightFill, BiDashCircle, BiPlusCircle } from "./icons";
import { tinykeys } from "tinykeys";
import { scrollToClass } from "./scroll";
import { eventIsArchived, eventSetArchived } from "./event";
import { AlertDescription } from "./Alerts";
import { EventsQueryParams } from "./api";
import { AddressCell, FilterStrip, TimestampCell } from "./components";
import { SensorSelect } from "./common/SensorSelect";
import { RefreshButton } from "./common/RefreshButton";
import { serverConfig } from "./config";

// The list of event types that will be shown in dropdowns.
export const EVENT_TYPES: { name: string; eventType: string }[] = [
  { name: "All", eventType: "" },
  { name: "Alert", eventType: "alert" },
  { name: "ARP", eventType: "arp" },
  { name: "Anomaly", eventType: "anomaly" },
  { name: "DCERPC", eventType: "dcerpc" },
  { name: "DHCP", eventType: "dhcp" },
  { name: "DNP3", eventType: "dnp3" },
  { name: "DNS", eventType: "dns" },
  { name: "Drop", eventType: "drop" },
  { name: "FileInfo", eventType: "fileinfo" },
  { name: "Flow", eventType: "flow" },
  { name: "Frame", eventType: "frame" },
  { name: "FTP", eventType: "ftp" },
  { name: "FTP Data", eventType: "ftp_data" },
  { name: "HTTP", eventType: "http" },
  { name: "IKE", eventType: "ike" },
  { name: "KRB5", eventType: "krb5" },
  { name: "LLMNR", eventType: "llmnr" },
  { name: "mDNS", eventType: "mdns" },
  { name: "Modbus", eventType: "modbus" },
  { name: "MQTT", eventType: "mqtt" },
  { name: "NetFlow", eventType: "netflow" },
  { name: "NFS", eventType: "nfs" },
  { name: "PostgreSQL", eventType: "pgsql" },
  { name: "QUIC", eventType: "quic" },
  { name: "RDP", eventType: "rdp" },
  { name: "RFB", eventType: "rfb" },
  { name: "SIP", eventType: "sip" },
  { name: "SMB", eventType: "smb" },
  { name: "SMTP", eventType: "smtp" },
  { name: "SNMP", eventType: "snmp" },
  { name: "SSH", eventType: "ssh" },
  { name: "Stats", eventType: "stats" },
  { name: "TFTP", eventType: "tftp" },
  { name: "TLS", eventType: "tls" },
];

export function eventNameFromType(type: string): string | undefined {
  for (const et of EVENT_TYPES) {
    if (et.eventType === type) {
      return et.name;
    }
  }
  return undefined;
}

function EventTypeSelector(props: {
  selected: string | undefined;
  onchange: (value: string | undefined) => void;
}) {
  function setEventType(event: Event & { currentTarget: HTMLSelectElement }) {
    const eventType = event.currentTarget.value;
    if (eventType === "") {
      props.onchange(undefined);
    } else {
      props.onchange(eventType);
    }
    event.currentTarget.blur();
  }

  return (
    <div class="input-group">
      <label class="input-group-text">Event Type</label>
      <select class="form-select" onChange={setEventType}>
        <For each={EVENT_TYPES}>
          {(eventType) => (
            <option
              value={eventType.eventType}
              selected={eventType.eventType === (props.selected || "")}
            >
              {eventType.name}
            </option>
          )}
        </For>
      </select>
    </div>
  );
}

export function Events() {
  const navigate = useNavigate();
  const [isLoading, setIsLoading] = createSignal(false);
  const [events, setEvents] = createSignal<EventWrapper[]>([], {
    equals: (prev, next) => {
      return false;
    },
  });
  const [eventTypeCounts, setEventTypeCounts] = createSignal<
    API.AggResponseRow[]
  >([]);
  const [searchParams, setSearchParams] = useSearchParams<{
    q?: string;
    order?: "asc";
    event_type?: string;
    sensor?: string;
    from?: string;
    to?: string;
    f?: string | string[];
  }>();
  const [cursor, setCursor] = createSignal(0);
  const [filters, setFilters] = createSignal<string[]>([]);
  let keybindings: any = null;

  onMount(() => {
    console.log("Events.onMount");
    keybindings = tinykeys(window, {
      j: () => {
        const current = cursor();
        const next = current < events().length - 1 ? current + 1 : current;
        setCursor(next);
        scrollToClass("event-row", next);
      },
      k: () => {
        const next = Math.max(0, cursor() - 1);
        setCursor(next);
        scrollToClass("event-row", next);
      },
      o: () => {
        const event = events()[cursor()];
        if (event) {
          openEventById(event._id);
        }
      },
      "/": (e) => {
        document.getElementById("searchInput")!.focus();
        e.preventDefault();
      },
      r: () => {
        setEvents([]);
        refreshEvents();
      },
      e: () => {
        archive(cursor());
      },
      f8: () => {
        archive(cursor());
      },
    });
  });

  onCleanup(() => {
    if (keybindings) {
      keybindings();
    }
  });

  // The router gives us a string instead of an array when there is only
  // one f parameter.
  const urlFilters = createMemo(() => {
    const value = searchParams.f;
    return Array.isArray(value) ? value : value ? [value] : [];
  });

  // Keep the editable filters (also written by FilterStrip) in sync with
  // the URL, including on back/forward navigation.
  createEffect(
    on(urlFilters, (value) => {
      setFilters(value);
    }),
  );

  createEffect(
    on(
      [
        () => searchParams.q,
        () => searchParams.event_type,
        () => searchParams.sensor,
        filters,
        () => searchParams.order,
        () => searchParams.from,
        () => searchParams.to,
      ],
      () => {
        loadEvents();
      },
    ),
  );

  createEffect(
    on(
      () =>
        serverConfig()?.mode === "oneshot"
          ? [searchParams.sensor, searchParams.q, filters()]
          : undefined,
      (inputs) => {
        if (inputs) {
          loadEventTypeCounts();
        }
      },
    ),
  );

  function openEventById(id: string) {
    navigate(`/event/${id}`, {
      state: {
        referer: location.pathname,
      },
    });
  }

  function refreshEvents() {
    loadEvents();
    if (serverConfig()?.mode === "oneshot") {
      loadEventTypeCounts();
    }
  }

  function loadEventTypeCounts() {
    const sensorFilter = searchParams.sensor
      ? `host:${searchParams.sensor}`
      : undefined;
    const query = [searchParams.q, sensorFilter, ...filters()]
      .filter((part) => part && part.length > 0)
      .join(" ");

    API.fetchAgg({
      field: "event_type",
      time_range: "all",
      size: 100,
      q: query || undefined,
    })
      .then((response) => setEventTypeCounts(response.rows))
      .catch((error) => {
        console.error("Failed to load event type counts", error);
        setEventTypeCounts([]);
      });
  }

  function loadEvents() {
    let params: EventsQueryParams = {
      query_string: searchParams.q || "",
    };

    if (searchParams.event_type) {
      params.event_type = searchParams.event_type;
    }

    if (searchParams.sensor) {
      params.sensor = searchParams.sensor;
    }

    const filterQuery: string = filters()?.join(" ");
    if (filterQuery && filterQuery.length > 0) {
      params.query_string += " " + filterQuery;
    }

    if (searchParams.order) {
      params.order = searchParams.order;
    }

    if (searchParams.from) {
      params.from = searchParams.from;
    }

    if (searchParams.to) {
      params.to = searchParams.to;
    }

    setIsLoading(true);

    API.getEvents(params)
      .then((response) => {
        if (response.events) {
          console.log(`Received ${response.events.length} events`);
          const events: EventWrapper[] = response.events;
          if (searchParams.order === "asc") {
            events.reverse();
          }

          setEvents(events);
        } else {
          console.log(`ERROR: Response contained no data`);
          console.log(response);
          setEvents([]);
        }
      })
      .finally(() => {
        setIsLoading(false);

        if (events().length > 0 && cursor() > events().length - 1) {
          setCursor(events().length - 1);
        } else if (events().length === 0) {
          setCursor(0);
        }
      });
  }

  function gotoOldest() {
    setSearchParams({
      order: "asc",
      from: undefined,
      to: undefined,
    });
  }

  function gotoNewer() {
    // Removing "-" and ":" are for URL tidiness, but don't matter.
    const timestamp = events()[0]
      ._source["@timestamp"].replace(/(\d{4})-(\d{2})-(\d{2})/, "$1$2$3")
      .replaceAll(":", "");
    setSearchParams({
      order: "asc",
      from: timestamp,
      to: undefined,
    });
  }

  function gotoOlder() {
    // Removing "-" and ":" are for URL tidiness, but don't matter.
    const timestamp = events()
      [events().length - 1]._source["@timestamp"].replace(
        /(\d{4})-(\d{2})-(\d{2})/,
        "$1$2$3",
      )
      .replaceAll(":", "");
    setSearchParams({
      order: undefined,
      from: undefined,
      to: timestamp,
    });
  }

  function gotoNewest() {
    setSearchParams({
      order: undefined,
      to: undefined,
      from: undefined,
    });
  }

  function archive(i: number) {
    let event = events()[i];
    if (event._source.event_type !== "alert") {
      return;
    }
    eventSetArchived(event);
    API.archiveEvent(event).then(() => {});
    setEvents((events) => {
      events[i] = { ...event };
      return events;
    });
  }

  function addFilter(what: string, op: string, value: any) {
    if (op == "+") {
      op = "";
    }
    let entry: string = "";
    if (typeof value === "number") {
      entry = `${op}${what}:${value}`;
    } else if (value.includes(" ")) {
      entry = `${op}${what}:"${value}"`;
    } else {
      entry = `${op}${what}:${value}`;
    }

    let newFilters = filters();

    // If if entry already exists.
    if (newFilters.indexOf(entry) > -1) {
      return;
    }

    newFilters.push(entry);
    setSearchParams({
      f: newFilters,
    });
  }

  // Effect to update the query parameters when the filters signal updates.
  createEffect(
    on(filters, (value) => {
      setSearchParams({ f: value.length === 0 ? undefined : value });
    }),
  );

  return (
    <>
      <Top disableRange />
      <div class="container-fluid">
        <Show
          when={
            serverConfig()?.mode === "oneshot" && eventTypeCounts().length > 0
          }
        >
          <EventTypeSummary
            rows={eventTypeCounts()}
            selected={searchParams.event_type}
            select={(eventType) => {
              setSearchParams({ event_type: eventType });
            }}
          />
        </Show>

        <div class="row">
          <div class="col-auto mt-2 d-flex flex-wrap align-items-center gap-2">
            <RefreshButton loading={isLoading()} refresh={refreshEvents} />
            <div class="d-inline-flex">
              <SensorSelect
                selected={searchParams.sensor}
                onchange={(sensor) => {
                  setSearchParams({ sensor });
                }}
              />
            </div>
            <div class="d-inline-flex">
              <EventTypeSelector
                selected={searchParams.event_type}
                onchange={(eventType) => {
                  setSearchParams({ event_type: eventType });
                }}
              />
            </div>
          </div>

          <div class="col mt-2">
            <form
              class="input-group"
              onSubmit={(e) => {
                e.preventDefault();
                setSearchParams({ q: e.currentTarget.searchInput.value });
                const inputs = e.currentTarget.getElementsByTagName("input");
                for (let input of inputs) {
                  input.blur();
                }
              }}
            >
              <input
                id="searchInput"
                type="text"
                class="form-control"
                name="searchInput"
                placeholder="Search..."
                value={searchParams.q || ""}
                onKeyDown={(e) => {
                  if (
                    e.code === "Escape" ||
                    e.key === "Escape" ||
                    e.keyCode === 27
                  ) {
                    e.currentTarget.blur();
                  }
                  e.stopPropagation();
                }}
              />
              <button class="btn btn-secondary" type="submit">
                Apply
              </button>
              <button
                class="btn btn-secondary"
                type="button"
                onClick={() => {
                  setSearchParams({ q: undefined });
                }}
              >
                Clear
              </button>
            </form>
          </div>
        </div>

        <Show when={filters().length != 0}>
          <FilterStrip filters={filters} setFilters={setFilters} />
        </Show>

        <div class="row">
          <div class={"col-md-6 col-sm-12 mt-2 me-auto"}></div>
          <div class={"col-md-6 col-sm-12 mt-2"}>
            <div class={"float-end"}>
              <button
                type="button"
                class="btn btn-secondary ms-2"
                onClick={gotoNewest}
                disabled={isLoading()}
              >
                Newest
              </button>
              <button
                type="button"
                class="btn btn-secondary ms-2"
                onClick={gotoNewer}
                disabled={isLoading()}
              >
                Newer
              </button>
              <button
                type="button"
                class="btn btn-secondary ms-2"
                onClick={gotoOlder}
                disabled={isLoading()}
              >
                Older
              </button>
              <button
                type="button"
                class="btn btn-secondary ms-2"
                onClick={gotoOldest}
                disabled={isLoading()}
              >
                Oldest
              </button>
            </div>
          </div>
        </div>

        <div class="row">
          <div class="col mt-2">
            <Show when={events().length > 0}>
              <div class="app-fade-in">
                <table class={"table table-sm table-hover app-event-table"}>
                  <thead>
                    <tr>
                      <th class={"app-w-1"}></th>
                      <th class={"app-col-timestamp"}>Timestamp</th>
                      <th class={"app-col-event-type"}>Type</th>
                      <th class={"app-col-address"}>Src/Dst</th>
                      <th>Description</th>
                    </tr>
                  </thead>
                  <tbody>
                    <For each={events()}>
                      {(event, i) => {
                        let severity = event._source.alert?.severity;
                        return (
                          <>
                            <tr
                              onClick={() => openEventById(event._id)}
                              classList={{
                                "table-info": severity! > 2,
                                "table-warning": severity === 2,
                                "table-danger": severity === 1,
                                "table-success": severity === undefined,
                              }}
                            >
                              <td
                                class={"app-w-1"}
                                style={"min-width: 1.5em !important;"}
                              >
                                <Show when={cursor() === i()}>
                                  <BiCaretRightFill />
                                </Show>
                              </td>
                              <td class={"app-col-timestamp"}>
                                <TimestampCell
                                  timestamp={event._source.timestamp}
                                  addFilter={addFilter}
                                />
                              </td>
                              <td class={"app-col-event-type"}>
                                {event._source.event_type?.toUpperCase() ||
                                  "???"}
                                <span
                                  class="app-show-on-hover ms-1"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    addFilter(
                                      "event_type",
                                      "+",
                                      event._source.event_type,
                                    );
                                  }}
                                  title={`Filter for event_type: ${event._source.event_type}`}
                                >
                                  <BiPlusCircle />
                                </span>
                                <span
                                  class="app-show-on-hover ms-1"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    addFilter(
                                      "event_type",
                                      "-",
                                      event._source.event_type,
                                    );
                                  }}
                                  title={`Filter out event_type: ${event._source.event_type}`}
                                >
                                  <BiDashCircle />
                                </span>
                              </td>
                              <td
                                class={"app-col-address"}
                                style={"width: 0%;"}
                              >
                                <Switch fallback={<>{event._source.host}</>}>
                                  <Match when={event._source.src_ip}>
                                    <AddressCell
                                      source={event._source}
                                      fn={addFilter}
                                    />
                                  </Match>
                                  <Match
                                    when={
                                      event._source.arp &&
                                      event._source.arp.src_ip
                                    }
                                  >
                                    <AddressCell
                                      source={event._source.arp}
                                      fn={addFilter}
                                    />
                                  </Match>
                                </Switch>
                              </td>
                              <td class={"app-break-anywhere col-auto"}>
                                <Switch
                                  fallback={
                                    <>
                                      {formatEventDescription(event)}
                                      <AppProtoBadge
                                        event={event}
                                        class={"ms-2"}
                                      />
                                    </>
                                  }
                                >
                                  <Match
                                    when={event._source.event_type === "alert"}
                                  >
                                    <AlertDescription event={event} />
                                  </Match>
                                </Switch>

                                <Show when={showArchiveButton(event)}>
                                  <button
                                    type="button"
                                    class="btn btn-secondary float-end"
                                    style={{ "margin-top": "4px" }}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      archive(i());
                                    }}
                                  >
                                    Archive
                                  </button>
                                </Show>
                              </td>
                            </tr>
                          </>
                        );
                      }}
                    </For>
                  </tbody>
                </table>
              </div>
            </Show>
          </div>
        </div>
      </div>
    </>
  );
}

function EventTypeSummary(props: {
  rows: API.AggResponseRow[];
  selected: string | undefined;
  select: (eventType: string | undefined) => void;
}) {
  const rows = createMemo(() => {
    const order = new Map(
      EVENT_TYPES.map((eventType, index) => [eventType.eventType, index]),
    );
    return [...props.rows].sort((a, b) => {
      const aOrder = order.get(String(a.key)) ?? EVENT_TYPES.length;
      const bOrder = order.get(String(b.key)) ?? EVENT_TYPES.length;
      return aOrder - bOrder || String(a.key).localeCompare(String(b.key));
    });
  });
  const total = createMemo(() =>
    props.rows.reduce((sum, row) => sum + row.count, 0),
  );
  const [columnCount, setColumnCount] = createSignal(1);
  let summaryElement: HTMLDivElement | undefined;

  function updateColumnCount() {
    if (!summaryElement) {
      return;
    }

    const itemCount = rows().length + 1;
    const rootFontSize = Number.parseFloat(
      getComputedStyle(document.documentElement).fontSize,
    );
    const gap = Number.parseFloat(getComputedStyle(summaryElement).columnGap);
    const minimumCardWidth = 8 * rootFontSize;
    const maximumColumns = Math.max(
      1,
      Math.floor((summaryElement.clientWidth + gap) / (minimumCardWidth + gap)),
    );
    const rowCount = Math.ceil(itemCount / maximumColumns);

    setColumnCount(Math.ceil(itemCount / rowCount));
  }

  createEffect(
    on(rows, () => {
      updateColumnCount();
    }),
  );

  onMount(() => {
    const observer = new ResizeObserver(updateColumnCount);
    if (summaryElement) {
      observer.observe(summaryElement);
      updateColumnCount();
    }
    onCleanup(() => observer.disconnect());
  });

  function label(eventType: string): string {
    if (eventType === "fileinfo") {
      return "File Info";
    }
    return eventNameFromType(eventType) || eventType;
  }

  return (
    <div
      ref={summaryElement}
      class="app-event-summary gap-2 mt-2"
      style={{
        "grid-template-columns": `repeat(${columnCount()}, minmax(0, 1fr))`,
      }}
      aria-label="Event summary"
    >
      <button
        type="button"
        class="btn app-event-summary-card d-flex flex-column align-items-center justify-content-center px-3 py-2"
        classList={{ active: !props.selected }}
        aria-pressed={!props.selected ? "true" : "false"}
        onClick={() => props.select(undefined)}
      >
        <span class="fs-5 fw-semibold lh-sm">{total().toLocaleString()}</span>
        <span class="app-event-summary-label mt-1 text-body-secondary fw-medium lh-sm text-uppercase">
          All Events
        </span>
      </button>
      <For each={rows()}>
        {(row) => (
          <button
            type="button"
            class="btn app-event-summary-card d-flex flex-column align-items-center justify-content-center px-3 py-2"
            classList={{ active: props.selected === row.key }}
            aria-pressed={props.selected === row.key ? "true" : "false"}
            onClick={() => props.select(String(row.key))}
          >
            <span class="fs-5 fw-semibold lh-sm">
              {row.count.toLocaleString()}
            </span>
            <span class="app-event-summary-label mt-1 text-body-secondary fw-medium lh-sm text-uppercase">
              {label(String(row.key))}
            </span>
          </button>
        )}
      </For>
    </div>
  );
}

function showArchiveButton(event: EventWrapper) {
  return event._source.event_type === "alert" && !eventIsArchived(event);
}

export function AppProtoBadge(props: {
  event: EventWrapper;

  class?: string;
}) {
  if (
    !props.event._source.app_proto ||
    props.event._source.app_proto === "failed"
  ) {
    return <></>;
  }
  return (
    <span class={`badge bg-secondary ${props.class}`}>
      {props.event._source.app_proto}
    </span>
  );
}
