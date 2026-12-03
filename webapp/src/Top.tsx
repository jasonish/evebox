// SPDX-FileCopyrightText: (C) 2023 Jason Ish <jason@codemonkey.net>
// SPDX-License-Identifier: MIT

import { useNavigate, useSearchParams } from "@solidjs/router";
import {
  createEffect,
  createSignal,
  For,
  onCleanup,
  onMount,
  Show,
} from "solid-js";
import { Collapse } from "bootstrap";

import { tinykeys } from "tinykeys";
import { BiGear, BiThreeDots } from "./icons";
import { HelpModal } from "./Help";
import { QUEUE_SIZE, SERVER_REVISION } from "./api";
import * as api from "./api";
import { GIT_REV } from "./gitrev";
import { serverConfig } from "./config";
import { IS_AUTHENTICATED } from "./global";
import { hashHref, NavLink } from "./ui/Link";
import "./ui/bootstrap";

export const [showHelp, setShowHelp] = createSignal(false);
export const openHelp = () => setShowHelp(true);
export const closeHelp = () => setShowHelp(false);

const DEFAULT_TIME_RANGE = "24h";

const TIME_RANGE_OPTIONS = [
  ["1m", "Last Minute"],
  ["1h", "Last 1 Hour"],
  ["3h", "Last 3 Hours"],
  ["12h", "Last 12 Hours"],
  ["24h", "Last 24 Hours"],
  ["1d", "Last Day"],
  ["3d", "Last 3 Days"],
  ["7d", "Last Week"],
  ["", "All"],
];

function isValidTimeRange(range: string): boolean {
  for (const tr of TIME_RANGE_OPTIONS) {
    if (tr[0] === range) {
      return true;
    }
  }
  return false;
}

function getServerTimeRange(): string | undefined {
  const serverTimeRange = serverConfig()?.defaults?.time_range;
  if (serverTimeRange === "all") {
    return "";
  }
  if (serverTimeRange && isValidTimeRange(serverTimeRange)) {
    return serverTimeRange;
  }
  return undefined;
}

let firstTimeRangeInitialization = true;

function getInitialTimeRange(): string {
  const serverTimeRange = getServerTimeRange();

  if (firstTimeRangeInitialization) {
    firstTimeRangeInitialization = false;
    if (serverConfig()?.mode === "oneshot") {
      const timeRange = serverTimeRange ?? DEFAULT_TIME_RANGE;
      console.log(`Resetting oneshot time range to ${timeRange || "all"}`);
      localStorage.setItem("TIME_RANGE", timeRange);
      return timeRange;
    }
  }

  const localTimeRange = localStorage.getItem("TIME_RANGE");
  console.log(`Time-range from localStorage:`);
  console.log(localTimeRange);

  if (localTimeRange === "") {
    console.log('localTimeRange is an empty string, returning ""');
    return "";
  }

  if (localTimeRange && isValidTimeRange(localTimeRange)) {
    console.log(`Using local storage time range of ${localTimeRange}`);
    return localTimeRange;
  }

  if (serverTimeRange !== undefined) {
    console.log(
      `Using server side default time range of ${serverTimeRange || "all"}`,
    );
    return serverTimeRange;
  }

  console.log(`Using default time range of ${DEFAULT_TIME_RANGE}`);
  return DEFAULT_TIME_RANGE;
}

/* START: Init TIME_RANGE */
export const [TIME_RANGE, _SET_TIME_RANGE] =
  createSignal<string>(DEFAULT_TIME_RANGE);

export function SET_TIME_RANGE(range: string) {
  console.log(`Setting localStorage TIME_RANGE to ${range}`);
  _SET_TIME_RANGE(range);
  localStorage.setItem("TIME_RANGE", range);
}

export function Top(props: {
  brand?: string;
  disableRange?: boolean;
  excludeTimeRanges?: string[];
}) {
  console.log("Top");
  console.log(`Top: disableRange=${props.disableRange}`);
  const navigate = useNavigate();
  const [_searchParams, setSearchParams] = useSearchParams();
  const brand = props.brand || "EveBox";

  // Filter time range options based on excludeTimeRanges prop
  const timeRangeOptions = props.excludeTimeRanges
    ? TIME_RANGE_OPTIONS.filter(
        (opt) => !props.excludeTimeRanges!.includes(opt[0] as string),
      )
    : TIME_RANGE_OPTIONS;

  let collapseElement!: HTMLDivElement;
  onCleanup(() => {
    const instance = Collapse.getInstance(collapseElement);
    if (!instance) return;
    if (collapseElement.classList.contains("collapsing")) {
      // Bootstrap still needs the instance in its queued transition callback.
      collapseElement.addEventListener(
        "transitionend",
        () => instance.dispose(),
        {
          once: true,
        },
      );
    } else {
      instance.dispose();
    }
  });

  _SET_TIME_RANGE(getInitialTimeRange());

  onMount(() => {
    tinykeys(window, {
      "Shift+?": (e: any) => {
        if (["INPUT", "TEXTAREA", "SELECT"].includes(e.target.tagName)) {
          return;
        }
        openHelp();
      },
      "g i": (e: any) => {
        if (["INPUT", "TEXTAREA", "SELECT"].includes(e.target.tagName)) {
          return;
        }
        navigate("/inbox");
      },
      "g a": (e: any) => {
        if (["INPUT", "TEXTAREA", "SELECT"].includes(e.target.tagName)) {
          return;
        }
        navigate("/alerts");
      },
      "g s": (e: any) => {
        if (["INPUT", "TEXTAREA", "SELECT"].includes(e.target.tagName)) {
          return;
        }
        navigate("/escalated");
      },
      "g e": (e: any) => {
        if (["INPUT", "TEXTAREA", "SELECT"].includes(e.target.tagName)) {
          return;
        }
        navigate("/events");
      },
      "g l": (e: any) => {
        if (["INPUT", "TEXTAREA", "SELECT"].includes(e.target.tagName)) {
          return;
        }
        navigate("/live");
      },
      "Control+\\": (e: any) => {
        if (["INPUT", "TEXTAREA", "SELECT"].includes(e.target.tagName)) {
          return;
        }
        setSearchParams({ q: undefined });
      },
      "\\": (event: any) => {
        if (["INPUT", "TEXTAREA", "SELECT"].includes(event.target.tagName)) {
          return;
        }
        const e = document.getElementById("time-range-dropdown");
        if (e) {
          e.focus();
          e.click();
        }
      },
    });
  });

  createEffect(() => {
    if (!props.disableRange) {
      for (let opt of timeRangeOptions) {
        if (opt[0] === TIME_RANGE()) {
          document.getElementById("time-range-dropdown")!.innerHTML = opt[1]!;
        }
      }
    }
  });

  async function logout() {
    await api.logout();
    navigate("/");
  }

  return (
    <>
      <HelpModal />
      <nav class="navbar navbar-expand-lg bg-body-tertiary">
        <div class="container-fluid">
          <a class="navbar-brand" href={hashHref("/")}>
            {brand}
          </a>
          <button
            type="button"
            class="navbar-toggler collapsed"
            data-bs-toggle="collapse"
            data-bs-target="#responsive-navbar-nav"
            aria-controls="responsive-navbar-nav"
            aria-expanded="false"
            aria-label="Toggle navigation"
          >
            <span class="navbar-toggler-icon" />
          </button>
          <div
            class="collapse navbar-collapse"
            id="responsive-navbar-nav"
            ref={collapseElement}
          >
            <div class="navbar-nav me-auto">
              <div class="nav-item">
                <NavLink href="/inbox" class="nav-link">
                  Inbox
                </NavLink>
              </div>
              <div class="nav-item">
                <NavLink href="/escalated" class="nav-link">
                  Escalated
                </NavLink>
              </div>
              <div class="nav-item">
                <NavLink href="/alerts" class="nav-link">
                  Alerts
                </NavLink>
              </div>
              <div class="nav-item">
                <NavLink href="/stats" class="nav-link">
                  Stats
                </NavLink>
              </div>
              <div class="nav-item">
                <NavLink href="/events" class="nav-link">
                  Events
                </NavLink>
              </div>
              <div class="nav-item dropdown">
                <button
                  type="button"
                  class="nav-link dropdown-toggle"
                  data-bs-toggle="dropdown"
                  aria-expanded="false"
                >
                  Dashboards
                </button>
                <div class="dropdown-menu">
                  <NavLink href="/dashboards/overview" class="dropdown-item">
                    Overview
                  </NavLink>
                  <NavLink href="/dashboards/alerts" class="dropdown-item">
                    Alerts
                  </NavLink>
                  <NavLink href="/dashboards/dhcp" class="dropdown-item">
                    DHCP
                  </NavLink>
                  <NavLink href="/dashboards/dns" class="dropdown-item">
                    DNS
                  </NavLink>
                  <NavLink href="/dashboards/http" class="dropdown-item">
                    HTTP
                  </NavLink>
                  <NavLink href="/dashboards/ssh" class="dropdown-item">
                    SSH
                  </NavLink>
                  <NavLink href="/dashboards/tls" class="dropdown-item">
                    TLS
                  </NavLink>
                  <NavLink href="/dashboards/anomalies" class="dropdown-item">
                    Anomalies
                  </NavLink>
                </div>
              </div>
              {/* Unlabelled menu for views that don't warrant their own top-level item. */}
              <div class="nav-item dropdown app-nav-more">
                <button
                  type="button"
                  class="nav-link dropdown-toggle"
                  data-bs-toggle="dropdown"
                  aria-expanded="false"
                >
                  <BiThreeDots />
                </button>
                <div class="dropdown-menu">
                  <Show when={serverConfig()?.mode !== "oneshot"}>
                    <NavLink href="/live" class="dropdown-item">
                      Live
                    </NavLink>
                    <NavLink href="/top" class="dropdown-item">
                      Top
                    </NavLink>
                  </Show>
                </div>
              </div>
            </div>
            <div class="navbar-nav">
              <Show
                when={SERVER_REVISION() != null && SERVER_REVISION() != GIT_REV}
              >
                <div class="nav-item">
                  <button
                    type="button"
                    class="btn btn-danger me-2"
                    onClick={() => window.location.reload()}
                  >
                    Reload Required
                  </button>
                </div>
              </Show>
              <Show when={!props.disableRange}>
                <div class="nav-item">
                  {/* A dropdown can be opened with a keyboard shortcut. */}
                  <div class="dropdown">
                    <button
                      type="button"
                      class="btn btn-outline-secondary dropdown-toggle"
                      id="time-range-dropdown"
                      style={{ width: "9em" }}
                      data-bs-toggle="dropdown"
                      aria-expanded="false"
                    />
                    <div class="dropdown-menu">
                      <For each={timeRangeOptions}>
                        {(o) => (
                          <button
                            type="button"
                            class="dropdown-item"
                            onClick={(e) => {
                              SET_TIME_RANGE(o[0] as string);
                              e.currentTarget.blur();
                            }}
                          >
                            {o[1]}
                          </button>
                        )}
                      </For>
                    </div>
                  </div>
                </div>
              </Show>
              <button
                type="button"
                class="nav-link text-start"
                onClick={openHelp}
              >
                Help
              </button>
              <div class="nav-item dropdown">
                <button
                  type="button"
                  class="nav-link dropdown-toggle"
                  data-bs-toggle="dropdown"
                  aria-expanded="false"
                >
                  <BiGear />
                </button>
                <div class="dropdown-menu dropdown-menu-end">
                  <Show when={serverConfig()?.pcap != null}>
                    <NavLink href="/pcap" class="dropdown-item">
                      PCAP
                    </NavLink>
                    <hr class="dropdown-divider" />
                  </Show>
                  <NavLink href="/settings" class="dropdown-item">
                    Settings
                  </NavLink>
                  <NavLink href="/admin" class="dropdown-item">
                    Admin
                  </NavLink>
                  <Show when={IS_AUTHENTICATED()}>
                    <button
                      type="button"
                      class="dropdown-item"
                      onClick={logout}
                    >
                      Logout
                    </button>
                  </Show>
                </div>
              </div>
              <div class="nav-item">
                <button
                  type="button"
                  class="btn btn-secondary btn-sm"
                  style="margin-top: 5px !important; font-family: monospace;"
                >
                  {QUEUE_SIZE()}
                </button>
              </div>
            </div>
          </div>
        </div>
      </nav>
    </>
  );
}
