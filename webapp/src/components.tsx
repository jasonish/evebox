// SPDX-FileCopyrightText: (C) 2023 Jason Ish <jason@codemonkey.net>
// SPDX-License-Identifier: MIT

import { For, Show, createMemo } from "solid-js";
import { parse_timestamp } from "./datetime";
import { EventSource } from "./types";
import { formatAddress } from "./formatters";
import { BiDashCircle, BiFilter, BiPlusCircle } from "./icons";
import { PREFS } from "./preferences";
import { API } from "./api";
import { serverConfig } from "./config";
import "./ui/bootstrap";

export { CountValueDataTable } from "./components/CountValueDataTable";

// Whether two filter lists, as held in the URL's f parameters, match.
export function sameFilters(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((filter, i) => filter === b[i]);
}

export function FilterStrip(props: { filters: any; setFilters: any }) {
  const removeFilter = (filter: any) => {
    props.setFilters((filters: any[]) =>
      filters.filter((f: any) => f !== filter),
    );
  };

  const invertFilter = (filter: string) => {
    props.setFilters((filters: any[]) => {
      const i = filters.indexOf(filter);
      if (filters[i].startsWith("-")) {
        filters[i] = filters[i].slice(1);
      } else {
        filters[i] = `-${filters[i]}`;
      }
      return [...filters];
    });
  };

  const buttonClass = (filter: string) => {
    if (filter.startsWith("-")) {
      return "btn-outline-secondary app-filter-button-out";
    } else {
      return "btn-outline-secondary app-filter-button-for";
    }
  };

  const isExclude = (filter: string) => {
    return filter.startsWith("-");
  };

  const isInclude = (filter: string) => {
    if (!filter.startsWith("@") && !filter.startsWith("-")) {
      return true;
    }
    return false;
  };

  const toggleToFrom = (filter: string) => {
    props.setFilters((filters: string[]) => {
      const i = filters.indexOf(filter);
      if (filters[i].startsWith("@to")) {
        filters[i] = filters[i].replace("@to", "@from");
      } else {
        filters[i] = filters[i].replace("@from", "@to");
      }
      return [...filters];
    });
  };

  return (
    <>
      <div class="row">
        <div class="col">
          <button
            class="btn btn-sm btn-secondary mt-2 me-1"
            onClick={() => props.setFilters([])}
          >
            Clear
          </button>
          <For each={props.filters()}>
            {(filter) => {
              return (
                <>
                  <div class="btn-group btn-group-sm mt-2 me-1" role="group">
                    <button
                      type="button"
                      class={"btn " + buttonClass(filter)}
                      data-bs-toggle="dropdown"
                    >
                      {filter}
                    </button>

                    <ul class="dropdown-menu">
                      <Show when={isExclude(filter)}>
                        <li>
                          <a
                            class="dropdown-item"
                            onClick={() => invertFilter(filter)}
                          >
                            Include results
                          </a>
                        </li>
                      </Show>

                      <Show when={isInclude(filter)}>
                        <li>
                          <a
                            class="dropdown-item"
                            onClick={() => invertFilter(filter)}
                          >
                            Exclude results
                          </a>
                        </li>
                      </Show>

                      <Show when={filter.startsWith("@to")}>
                        <li>
                          <a
                            class="dropdown-item"
                            onClick={() => toggleToFrom(filter)}
                          >
                            Change to @from
                          </a>
                        </li>
                      </Show>

                      <Show when={filter.startsWith("@from")}>
                        <li>
                          <a
                            class="dropdown-item"
                            onClick={() => toggleToFrom(filter)}
                          >
                            Change to @to
                          </a>
                        </li>
                      </Show>
                    </ul>

                    <button
                      type="button"
                      class={"btn " + buttonClass(filter)}
                      onClick={() => {
                        removeFilter(filter);
                      }}
                    >
                      X
                    </button>
                  </div>
                </>
              );
            }}
          </For>
        </div>
      </div>
    </>
  );
}

export function FormattedTimestamp(props: {
  timestamp: string;
  withMillis?: boolean;
}) {
  const timestamp = createMemo(() => {
    return parse_timestamp(props.timestamp);
  });

  const formatted = createMemo(() => {
    let formatString = "YYYY-MM-DD HH:mm:ss";
    if (props.withMillis === true) {
      formatString += ".SSS";
    }

    if (PREFS().timestamp_format === "utc") {
      return timestamp().utc().format(formatString) + "Z";
    } else {
      return timestamp().format(formatString);
    }
  });

  return <>{formatted()}</>;
}

export function TimestampCell(props: {
  timestamp: string;
  addFilter?: (what: string, op: string, value: string) => void;
}) {
  const timestamp = createMemo(() => {
    return parse_timestamp(props.timestamp);
  });

  const formatted = createMemo(() => {
    return <FormattedTimestamp timestamp={props.timestamp} />;
  });

  return (
    <div title={props.timestamp}>
      {formatted()}
      <br />
      <span class={"small"}>{timestamp().fromNow()}</span>{" "}
      <Show when={props.addFilter}>
        <span class="dropdown" onClick={(e) => e.stopPropagation()}>
          <span data-bs-toggle="dropdown">
            <BiFilter />
          </span>
          <ul class="dropdown-menu">
            <li>
              <a
                class="dropdown-item"
                onClick={() => {
                  props.addFilter!("@from", "", props.timestamp);
                }}
              >
                Filter for from {formatted()}
              </a>
            </li>
            <li>
              <a
                class="dropdown-item"
                onClick={() => {
                  props.addFilter!("@to", "", props.timestamp);
                }}
              >
                Filter for to {formatted()}
              </a>
            </li>
          </ul>
        </span>
      </Show>
    </div>
  );
}

export function AddressCell(props: {
  source: EventSource;
  fn?: (what: string, op: string, value: string | number) => void;
}) {
  try {
    return (
      <>
        <Show when={props.source.src_ip && props.source.src_ip.length > 0}>
          S: {formatAddress(props.source.src_ip)}
          <Show when={props.fn}>
            <span
              class="app-show-on-hover ms-1"
              onClick={(e) => {
                e.stopPropagation();
                props.fn!("src_ip", "+", props.source.src_ip);
              }}
              title="Filter for this src_ip"
            >
              <BiPlusCircle />
            </span>
            <span
              class="app-show-on-hover ms-1"
              onClick={(e) => {
                e.stopPropagation();
                props.fn!("src_ip", "-", props.source.src_ip);
              }}
              title="Filter out this src_ip"
            >
              <BiDashCircle />
            </span>
          </Show>
          <br />
        </Show>
        <Show when={props.source.dest_ip && props.source.dest_ip.length > 0}>
          D: {formatAddress(props.source.dest_ip)}
          <Show when={props.fn}>
            <span
              class="app-show-on-hover ms-1"
              onClick={(e) => {
                e.stopPropagation();
                props.fn!("dest_ip", "+", props.source.dest_ip);
              }}
              title="Filter for this dest_ip"
            >
              <BiPlusCircle />
            </span>
            <span
              class="app-show-on-hover ms-1"
              onClick={(e) => {
                e.stopPropagation();
                props.fn!("dest_ip", "-", props.source.dest_ip);
              }}
              title="Filter out this dest_ip"
            >
              <BiDashCircle />
            </span>
          </Show>
        </Show>
      </>
    );
  } catch (e) {
    return <>`Failed to format address: ${e}`</>;
  }
}

/// The distinct Ethernet addresses of an event's ether.src_mac and
/// ether.dest_mac, lowercased, that are six colon separated hex octets,
/// as the server validates them.
export function usableEtherMacs(source: any): string[] {
  const macs: string[] = [];
  for (const value of [source?.ether?.src_mac, source?.ether?.dest_mac]) {
    if (typeof value !== "string") {
      continue;
    }
    const mac = value.trim().toLowerCase();
    if (/^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/.test(mac) && !macs.includes(mac)) {
      macs.push(mac);
    }
  }
  return macs;
}

/// The sensor name as indexed, which sensor-scoped filters and archives
/// match: `host` for EVE, and `agent.name` for ECS, where `host` is an
/// object or a different name from `event.original`.
function indexedSensor(source: any): string | undefined {
  const sensor = serverConfig()?.ecs ? source?.agent?.name : source?.host;
  return typeof sensor === "string" && sensor.length > 0 ? sensor : undefined;
}

/// Auto-archive menu entries for the event, rebuilt when the event
/// changes, as the event detail view is reused across events. The
/// callback gets the event the chosen entry was built from.
export function AutoArchiveMenuElements(props: {
  event: any;
  callback: (params: API.AddAutoArchiveRequest, event: any) => void;
}) {
  const entries = createMemo(() =>
    autoArchiveMenuEntries(props.event, props.callback),
  );
  return <>{entries()}</>;
}

function autoArchiveMenuEntries(
  event: any,
  callback: (params: API.AddAutoArchiveRequest, event: any) => void,
) {
  const source = event?._source;
  const signature_id = source?.alert?.signature_id!;
  const src_ip = source?.src_ip!;
  const dest_ip = source?.dest_ip!;
  const sensor = source?.host!;
  const macSensor = indexedSensor(source);
  const comment = `msg: ${source?.alert?.signature}`;

  const autoArchive = (e: any, params: API.AddAutoArchiveRequest) => {
    e.preventDefault();
    params.comment = comment;
    callback(params, event);
  };

  let entries = [];

  entries.push(
    <>
      <li>
        <a
          class="dropdown-item"
          href=""
          onClick={(e) => autoArchive(e, { signature_id })}
        >
          Auto-archive SID {signature_id}
        </a>
      </li>
    </>,
  );

  entries.push(
    <>
      <li>
        <a
          class="dropdown-item"
          href=""
          onClick={(e) => autoArchive(e, { signature_id, src_ip, dest_ip })}
        >
          Auto-archive SID {signature_id} when from {src_ip} to {dest_ip}
        </a>
      </li>
    </>,
  );

  if (sensor && sensor.length > 0) {
    entries.push(
      <>
        <li>
          <a
            class="dropdown-item"
            href=""
            onClick={(e) =>
              autoArchive(e, { signature_id, src_ip, dest_ip, sensor })
            }
          >
            Auto-archive SID {signature_id} when from {src_ip} to {dest_ip} and
            from sensor {sensor}
          </a>
        </li>
      </>,
    );

    entries.push(
      <>
        <li>
          <a
            class="dropdown-item"
            href=""
            onClick={(e) => autoArchive(e, { signature_id, sensor })}
          >
            Auto-archive SID {signature_id} from sensor {sensor}
          </a>
        </li>
      </>,
    );
  }

  const rrnames = Array.from(
    new Set<string>(
      (source?.dns?.queries || [])
        .map((query: any) => query?.rrname)
        .filter(
          (rrname: any) => typeof rrname === "string" && rrname.length > 0,
        ),
    ),
  );
  for (const rrname of rrnames) {
    entries.push(
      <>
        <li>
          <a
            class="dropdown-item"
            href=""
            onClick={(e) =>
              autoArchive(e, { signature_id, dns_rrname: rrname })
            }
          >
            Auto-archive SID {signature_id} with DNS query {rrname}
          </a>
        </li>
      </>,
    );
  }

  // One entry per distinct usable Ethernet address, matched later at
  // either endpoint so the rule follows the device when its IP changes.
  for (const mac of usableEtherMacs(source)) {
    entries.push(
      <>
        <li>
          <a
            class="dropdown-item"
            href=""
            onClick={(e) => autoArchive(e, { signature_id, mac })}
          >
            Auto-archive SID {signature_id} for Ethernet address {mac}
          </a>
        </li>
      </>,
    );
    if (macSensor) {
      entries.push(
        <>
          <li>
            <a
              class="dropdown-item"
              href=""
              onClick={(e) =>
                autoArchive(e, { signature_id, mac, sensor: macSensor })
              }
            >
              Auto-archive SID {signature_id} for Ethernet address {mac} from
              sensor {macSensor}
            </a>
          </li>
        </>,
      );
    }
  }

  const tls_sni = source?.tls?.sni;
  if (tls_sni && tls_sni.length > 0) {
    entries.push(
      <>
        <li>
          <a
            class="dropdown-item"
            href=""
            onClick={(e) => autoArchive(e, { signature_id, tls_sni })}
          >
            Auto-archive SID {signature_id} with TLS SNI {tls_sni}
          </a>
        </li>
      </>,
    );
  }

  return entries;
}
