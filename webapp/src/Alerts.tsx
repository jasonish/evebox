// SPDX-FileCopyrightText: (C) 2023 Jason Ish <jason@codemonkey.net>
// SPDX-License-Identifier: MIT

import { useLocation, useNavigate, useSearchParams } from "@solidjs/router";
import { _SET_TIME_RANGE, SET_TIME_RANGE, TIME_RANGE, Top } from "./Top";
import {
  batch,
  createEffect,
  createMemo,
  createSignal,
  For,
  Match,
  onCleanup,
  onMount,
  Show,
  Switch,
  untrack,
} from "solid-js";
import * as API from "./api";
import { QUEUE_SIZE } from "./api";
import { parse_timerange, parse_timestamp } from "./datetime";
import { EventWrapper } from "./types";
import {
  BiArchive,
  BiCaretDownFill,
  BiCaretRightFill,
  BiCaretUpFill,
  BiDashCircle,
  BiPlusCircle,
  BiStar,
  BiStarFill,
  BiStarHalf,
} from "./icons";
import { tinykeys } from "tinykeys";
import { scrollToClass } from "./scroll";
import { Transition } from "solid-transition-group";
import { getViewSize } from "./settings";
import { eventIsArchived, Tag } from "./event";
import { IdleTimer } from "./idletimer";
import {
  type AlertRow,
  eventStore,
  loadEvents,
  markEventsArchived,
  resetEventStore,
  setActiveEvent,
  setEventEscalations,
  setSelected,
  toggleEventSelected,
  updateEventList,
} from "./eventstore";
import { Logger } from "./util";
import { SensorSelect } from "./common/SensorSelect";
import { RefreshButton } from "./common/RefreshButton";
import * as bootstrap from "bootstrap";
import "./ui/bootstrap";
import {
  AddressCell,
  FilterStrip,
  AutoArchiveMenuElements,
  TimestampCell,
} from "./components";
import { PREFS } from "./preferences";
import { addError, addNotification } from "./Notifications";

const DEFAULT_SORTBY = "timestamp";
const DEFAULT_SORTORDER = "desc";

enum View {
  Inbox,
  Escalated,
  Alerts,
}

// Get the number of rows to display.
function getRowCount(): number {
  let rows = getViewSize();

  switch (rows) {
    case "fit":
      const windowHeight =
        window.innerHeight -
        60 - // Nav bar
        60 - // Refresh bar
        60; // Pager
      return Math.floor(windowHeight / 60);
    default:
      return +rows || 100;
  }
}

export function AlertState(props: any) {
  console.log("***** AlertState *****");
  const location = useLocation();

  onMount(() => {
    const viewPath = getAlertViewPath(location.pathname);
    const isRestoringEvent =
      viewPath !== undefined &&
      eventStore.viewPath === viewPath &&
      eventStore.active !== null &&
      location.pathname === `${viewPath}/${eventStore.active._id}`;

    if (!isRestoringEvent) {
      resetEventStore();
    }
  });

  return <>{props.children}</>;
}

function getAlertViewPath(pathname: string): string | undefined {
  const view = pathname.split("/")[1];
  if (["inbox", "escalated", "alerts"].includes(view)) {
    return `/${view}`;
  }
  return undefined;
}

export function Alerts() {
  const logger = new Logger("Alerts", true);
  const location = useLocation();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams<{
    q: string;
    offset: string;
    sortBy?: string;
    sortOrder?: "asc" | "desc";
    sensor?: undefined | string;
    f?: string[];
  }>();
  const [cursor, setCursor] = createSignal(0);
  const [isLoading, setIsLoading] = createSignal(false);
  const idleTimer = new IdleTimer(60000);
  const [visibleEvents, setVisibleEvents] = createSignal<AlertRow[]>([]);
  const [timedOut, setTimedOut] = createSignal(false);

  // For display of the filters. Reactiveness comes from the searchParams.
  const [filters, setFilters] = createSignal<string[]>(searchParams.f || []);

  let toggleSelectAllRef: HTMLInputElement | undefined;
  let bindings: any = null;
  let view: View | undefined = undefined;

  // If this is the escalated view we'll move to the "All" time range. The time
  // range upon entering the escalated view is stored here and will be returned
  // to when we leave the escalated view.
  let savedTimeRange: undefined | string = undefined;

  switch (location.pathname) {
    case "/inbox":
      view = View.Inbox;
      break;
    case "/escalated":
      view = View.Escalated;
      break;
    case "/alerts":
      view = View.Alerts;
      break;
    default:
      console.log(
        `Location path ${location.pathname} not supported here, redirecting to /inbox`,
      );
      navigate("/inbox");
      break;
  }

  onMount(() => {
    const logger = new Logger("Alerts.onMount");
    logger.log("Start");

    if (view == View.Escalated) {
      untrack(() => {
        savedTimeRange = TIME_RANGE();
        _SET_TIME_RANGE("");
      });
    }

    bindings = tinykeys(window, {
      j: () => {
        setCursor((c) => (c < visibleEvents().length - 1 ? c + 1 : c));
        scrollToClass("event-row", cursor());
      },
      k: () => {
        setCursor((c) => (c > 0 ? c - 1 : 0));
        scrollToClass("event-row", cursor());
      },
      "Shift+h": () => {
        setCursor(0);
        scrollToClass("event-row", cursor());
      },
      "Shift+g": () => {
        if (visibleEvents().length > 0) {
          setCursor(visibleEvents().length - 1);
          scrollToClass("event-row", cursor());
        }
      },
      ".": () => {
        let element = document.querySelectorAll<HTMLElement>(
          "[data-app-action-toggle]",
        )[cursor()];
        if (element) {
          element.click();
          element.focus();
        }
      },
      e: () => {
        if (visibleEvents().length > 0) {
          if (!archiveSelected()) {
            console.log("No selected rows to archive, will archive at cursor.");
            archiveByRelIndex(cursor());
          }
        }
      },
      s: () => {
        if (visibleEvents().length > 0) {
          if (!escalateSelected()) {
            escalate(cursor());
          }
        }
      },
      "Shift+s": () => {
        escalateArchive(cursor());
      },
      x: () => {
        toggleSelected(cursor());
      },
      r: () => {
        refresh();
      },
      f8: () => {
        archiveByRelIndex(cursor());
      },
      f9: () => {
        escalateArchive(cursor());
      },
      o: () => {
        openEventAtCursor();
      },
      "/": (e) => {
        const input = document.getElementById("filter-input");
        if (input) {
          input.focus();
        }
        e.preventDefault();
      },
      "Shift+* a": () => {
        console.log("Toggle select all");
        selectAll();
      },
      "Shift+* n": () => {
        unselectAll();
      },
      "Shift+* 1": () => {
        const event = visibleEvents()[cursor()];
        if (event) {
          selectBySignatureId(event._source.alert?.signature_id!);
        }
      },
    });

    const storedEvents = eventStore.events;
    let remainingCount = storedEvents.length;
    if (remainingCount > 0 && view === View.Inbox) {
      // An event may have been archived in the detail view before Back.
      const remaining = storedEvents.filter((event) => !eventIsArchived(event));
      const savedCursor = eventStore.cursor;
      if (remaining.length !== remainingCount) {
        updateEventList(remaining);
      }
      remainingCount = remaining.length;
      setCursor(Math.min(savedCursor, remainingCount - 1));
    }

    if (remainingCount === 0) {
      if (QUEUE_SIZE() === 0) {
        refresh();
      }
    }

    logger.log("End");
  });

  onCleanup(() => {
    if (bindings) {
      bindings();
    }
    idleTimer.stop();
    untrack(() => {
      if (savedTimeRange) {
        console.log("Restoring time range of " + savedTimeRange);
        SET_TIME_RANGE(savedTimeRange);
      }
    });
  });

  function getOffset(): number {
    return +(searchParams.offset || 0);
  }

  function setOffset(offset: number) {
    batch(() => {
      setSearchParams({ offset: offset === 0 ? undefined : offset });
      setCursor(0);
    });
  }

  // Update the visible events as the offset is changed.
  createEffect(() => {
    const logger = new Logger("Alerts.createEffect: visible events", true);
    batch(() => {
      setVisibleEvents(
        eventStore.events.slice(getOffset(), getOffset() + getRowCount()),
      );
      if (visibleEvents().length === 0 && getOffset() > 0) {
        logger.log("No more visible events, moving to previous page");
        setOffset(getOffset() - getRowCount());
      }
    });
  });

  createEffect(() => {
    if (idleTimer.timeout()) {
      logger.log("Idle timeout, refreshing");
      refresh();
    }
  });

  // Manage the state of the select all checkbox.
  createEffect(() => {
    let checked = false;
    let indeterminate = false;
    const selected = getSelectedEvents();
    if (selected.length === 0) {
      checked = false;
      indeterminate = false;
    } else if (selected.length === visibleEvents().length) {
      checked = true;
      indeterminate = false;
    } else {
      checked = true;
      indeterminate = true;
    }
    if (toggleSelectAllRef) {
      toggleSelectAllRef.checked = checked;
      toggleSelectAllRef.indeterminate = indeterminate;
    }
  });

  function toggleSelected(i: number) {
    const event = visibleEvents()[i];
    if (event) {
      toggleEventSelected(event);
    }
  }

  // Effect to subscribe to all actions that should trigger a refresh.
  createEffect((prev) => {
    let _options = {
      // sortBy: searchParams.sortBy,
      // sortOrder: searchParams.sortOrder,
      q: searchParams.q,
      timeRange: TIME_RANGE(),
      sensor: searchParams.sensor,
      filters: searchParams.f,
    };
    if (prev === undefined) {
      logger.log("Initial check of sortBy and sortOrder, not refreshing");
    } else {
      logger.log("Calling onRefresh as sortBy or sortOrder have changed");
      refresh();
    }
    return true;
  });

  createEffect((prev) => {
    let sortBy = searchParams.sortBy || DEFAULT_SORTBY;
    let sortOrder = searchParams.sortOrder || DEFAULT_SORTORDER;
    if (prev) {
      console.log("updating sort order");
      untrack(() => {
        const events = eventStore.events.slice();
        sortAlerts(events, sortBy, sortOrder);
        updateEventList(events);
      });
    } else {
      console.log("**** IGNORING sort");
    }
    return true;
  });

  function refresh() {
    // Run untracked. Other effects will watch for the required changes and
    // call as needed.  This is to avoid being called on first load unless
    // needed.
    untrack(() => {
      const logger = new Logger("Alerts.refreshEvents", true);
      let qFilters = getFilters();
      let q: undefined | string = qFilters.join(" ");

      if (searchParams.q) {
        q += ` ${searchParams.q}`;
      }

      if (q.length == 0) {
        q = undefined;
      }

      let params: any = {
        query_string: q,
        time_range: parse_timerange(TIME_RANGE()) || undefined,
        timeout: PREFS().query_timeout,
      };

      if (searchParams.sensor) {
        params.sensor = searchParams.sensor;
      }

      switch (view) {
        case View.Inbox:
          params.tags = [`-${Tag.Archived}`];
          break;
        case View.Escalated:
          params.tags = [`${Tag.Escalated}`];
          break;
        default:
          break;
      }

      setIsLoading(true);

      API.alerts(params)
        .then((response) => {
          setTimedOut(response.timed_out);
          const events: EventWrapper[] = response.events;
          sortAlerts(events, getSortBy(), getSortOrder());
          if (eventStore.events.length > 0 || events.length > 0) {
            loadEvents(events);
            logger.log(`Fetch ${events.length} events`);
          }
        })
        .finally(() => {
          setIsLoading(false);
        });
    });
  }

  function sortAlerts(
    alerts: EventWrapper[],
    sortBy: string,
    order: string,
  ): void {
    console.log(`sortAlerts: sortBy=${sortBy}, order=${order}`);

    function compare(a: any, b: any): number {
      if (a < b) {
        return -1;
      } else if (a > b) {
        return 1;
      }
      return 0;
    }

    switch (sortBy) {
      case "signature":
        alerts.sort((a: any, b: any) => {
          return compare(
            a._source.alert.signature.toUpperCase(),
            b._source.alert.signature.toUpperCase(),
          );
        });
        break;
      case "count":
        alerts.sort((a: any, b: any) => {
          return a._metadata.count - b._metadata.count;
        });
        break;
      case "source":
        alerts.sort((a: any, b: any) => {
          return compare(a._source.src_ip, b._source.src_ip);
        });
        break;
      case "dest":
        alerts.sort((a: any, b: any) => {
          return compare(a._source.dest_ip, b._source.dest_ip);
        });
        break;
      case "timestamp":
        alerts.sort((a: any, b: any) => {
          const da = parse_timestamp(a._metadata.max_timestamp);
          const db = parse_timestamp(b._metadata.max_timestamp);
          return compare(da, db);
        });
        break;
    }

    if (order === "desc") {
      console.log(`sortAlerts: reversing as order is descending`);
      alerts.reverse();
    }
  }

  const applyFilter = (filter: string) => {
    console.log("applyFilter: " + filter);
    setSearchParams({ q: filter });
  };

  const clearFilter = () => {
    setSearchParams({ q: undefined });
  };

  function getSelectedEvents(): AlertRow[] {
    return visibleEvents()
      .filter((event) => eventStore.selected[event.rowKey] === true)
      .reverse();
  }

  function archiveSelected(): boolean {
    const events = getSelectedEvents();
    if (events.length === 0) {
      return false;
    }
    archiveEvents(events);
    return true;
  }

  // Archive an event by its relative index (visible index).
  function archiveByRelIndex(i: number) {
    const event = visibleEvents()[i];
    if (event) {
      archiveEvents([event]);
    }
  }

  function archiveEvents(events: EventWrapper[]) {
    for (const event of events) {
      API.archiveAggregateAlert(event);
    }
    if (view === View.Inbox) {
      removeEventsFromView(events);
    } else {
      batch(() => markEventsArchived(events));
    }
  }

  function removeEventsFromView(events: EventWrapper[]) {
    const remaining = eventStore.events.slice();
    const offset = getOffset();
    const end = offset + getRowCount();
    let nextCursor = cursor();
    let removed = false;
    for (const event of events) {
      const absIndex = remaining.findIndex((row) => row === event);
      if (absIndex < 0) {
        continue;
      }
      const relIndex = remaining
        .slice(offset, end)
        .findIndex((row) => row === event);
      remaining.splice(absIndex, 1);
      removed = true;
      if (relIndex >= 0) {
        if (nextCursor > 0 && nextCursor > relIndex) {
          nextCursor--;
        }
        if (nextCursor >= remaining.slice(offset, end).length) {
          nextCursor = Math.max(0, nextCursor - 1);
        }
      }
    }
    if (removed) {
      batch(() => {
        setCursor(nextCursor);
        updateEventList(remaining);
      });
    }
  }

  function toggleEscalations(events: EventWrapper[]) {
    const updates = events.map((event) => {
      const { count, escalated_count } = event._metadata!;
      const markEscalated = count !== escalated_count;
      return { event, count: markEscalated ? count : 0, markEscalated };
    });
    const requests = updates.map(({ event, markEscalated }) =>
      markEscalated
        ? API.escalateAggregateAlert(event)
        : API.unescalateAggregateAlert(event),
    );
    // Optimistically update the state of every affected row together.
    batch(() => setEventEscalations(updates));
    return requests;
  }

  function escalate(i: number): Promise<any> {
    const event = visibleEvents()[i];
    return toggleEscalations([event])[0];
  }

  function escalateSelected(): boolean {
    const events = getSelectedEvents();
    if (events.length === 0) {
      return false;
    }
    toggleEscalations(events);
    return true;
  }

  function toggleSelectAll() {
    if (getSelectedEvents().length > 0) {
      unselectAll();
    } else {
      selectAll();
    }
  }

  function isAllSelected(): boolean {
    return (
      visibleEvents().length > 0 &&
      getSelectedEvents().length === visibleEvents().length
    );
  }

  function selectAll() {
    setSelected(visibleEvents(), true);
  }

  function unselectAll() {
    setSelected(visibleEvents(), false);
  }

  function navigateToEvent(event: AlertRow, index: number) {
    const path = location.pathname;
    const id = event._id;
    const offset = getOffset();
    // Run in batch so no effects are triggered as we navigate away at the end.
    batch(() => {
      console.log(`Navigating to event ${id}`);
      setActiveEvent(event, path, offset, index);
      navigate(`${path}/${id}`, { state: { referer: path } });
    });
  }

  function openEventAtCursor() {
    const index = cursor();
    navigateToEvent(visibleEvents()[index], index);
  }

  function blurInputs() {
    const elementIds = ["filter-input"];
    for (const elementId of elementIds) {
      const element = document.getElementById(elementId);
      if (element) {
        element.blur();
      }
    }
  }

  function selectBySignatureId(signatureId: number) {
    const matching = visibleEvents().filter(
      (event) => event._source.alert?.signature_id === signatureId,
    );
    setSelected(matching, true);
  }

  function filterForSignatureId(signatureId: number) {
    addFilter("@sid", "+", signatureId);
  }

  function filterOutSignatureId(signatureId: number) {
    addFilter("@sid", "-", signatureId);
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

  // Getter for searchParams.filters to convert to an array if there
  // is only one "filters" parameter.
  const getFilters = createMemo(() => {
    let filters = searchParams.f || [];

    if (!Array.isArray(filters)) {
      return [filters];
    } else {
      return filters;
    }
  });

  // Effect to update the filter strip based on the filters in the query string.
  createEffect(() => {
    setFilters(getFilters());
  });

  // Effect to update the query parameters when the filters signal updates.
  createEffect(() => {
    setSearchParams({
      f: filters().length == 0 ? undefined : filters(),
    });
  });

  function updateSort(key: string) {
    console.log("Sorting by " + key);
    let order = getSortOrder();
    if (key === getSortBy()) {
      if (order === "asc") {
        order = "desc";
      } else {
        order = "asc";
      }
    }
    setSearchParams({ sortBy: key, sortOrder: order });
  }

  function getSortOrder() {
    return searchParams.sortOrder || DEFAULT_SORTORDER;
  }

  function getSortBy() {
    return searchParams.sortBy || DEFAULT_SORTBY;
  }

  function escalateArchive(index: number) {
    escalate(index).then(() => archiveByRelIndex(index));
  }

  const autoArchiveWithParams = (
    selectedEvent: EventWrapper,
    params: API.API.AddAutoArchiveRequest,
  ) => {
    // Filters that can match only part of a group: wait for the filter
    // to be added, then archive just the matching alerts of the selected
    // group (bounded by its IPs and time range, which are not saved in
    // the filter), and only drop the row if the whole group went.
    if (params.dns_rrname || params.tls_sni || params.mac) {
      API.API.addAutoArchive(params)
        .then((response) => {
          if (!response.ok) {
            throw new Error(
              `Failed to add auto-archive filter: ${response.status}`,
            );
          }
          if (!selectedEvent._metadata) {
            return API.archiveEvent(selectedEvent).then(() => ({
              data: { updated: 1 },
            }));
          }
          return API.archiveAggregateAlert(selectedEvent, params);
        })
        .then((response) => {
          const count = selectedEvent._metadata?.count || 0;
          const updated = response?.data?.updated || 0;
          const unfiltered =
            !searchParams.q &&
            !searchParams.sensor &&
            getFilters().length === 0;
          const completeAggregate =
            !timedOut() &&
            updated > 0 &&
            (count === 1 || (unfiltered && updated === count));
          if (view === View.Inbox && completeAggregate) {
            removeEventsFromView([selectedEvent]);
          } else {
            refresh();
          }
          addNotification(
            "Auto-archive filter successfully added and matching events archived.",
          );
        })
        .catch((err) => addError(`${err}`));
      return;
    }

    API.API.addAutoArchive(params);

    const matchingEvents = eventStore.events.filter((e: EventWrapper) => {
      if (params.sensor && e._source?.host !== params.sensor) {
        return false;
      }
      if (params.src_ip && params.dest_ip) {
        if (!(e._source?.src_ip == params.src_ip && e._source?.dest_ip)) {
          return false;
        }
      }
      return params.signature_id == e._source?.alert?.signature_id;
    });
    archiveEvents(matchingEvents);
    addNotification(
      `Auto-archive filter successfully added and ${matchingEvents.length} events archived.`,
    );
  };

  return (
    <>
      <Top />
      <div class="container-fluid mt-2 mb-2">
        {/* Debug. */}
        <Show when={localStorage.getItem("DEBUG") !== null}>
          <div class="row mt-2 mb-2">
            <div class="col">
              {JSON.stringify(
                {
                  "eventStore.events.length": eventStore.events.length,
                  "visibleEvents().length": visibleEvents().length,
                  "eventStore.active._id": eventStore.active?._id || null,
                  "cursor()": cursor(),
                  "eventStore.viewOffset": eventStore.viewOffset,
                  "eventStore.viewPath": eventStore.viewPath,
                  "eventStore.cursor": eventStore.cursor,
                },
                null,
                1,
              )}
            </div>
          </div>
        </Show>
        {/* For mobile detection. */}
        <div style={"height: 0; width: 0"}>
          <span class={"d-none d-sm-block"}></span>
          <span id="small-only" class={"d-block d-sm-none"}></span>
        </div>
        <div class="row">
          <div class="col d-flex flex-wrap align-items-center gap-2">
            <RefreshButton loading={isLoading()} refresh={refresh} />
            <Show when={visibleEvents().length > 0 && !isAllSelected()}>
              <button class={"btn btn-secondary"} onClick={selectAll}>
                Select All
              </button>
            </Show>
            <Show when={isAllSelected()}>
              <button class={"btn btn-secondary"} onClick={unselectAll}>
                Unselect All
              </button>
            </Show>
            <Show when={getSelectedEvents().length > 0}>
              <button class={"btn btn-secondary"} onClick={archiveSelected}>
                Archive
              </button>
            </Show>
            <Show when={getSelectedEvents().length > 0}>
              <button class={"btn btn-secondary"} onClick={escalateSelected}>
                Escalate
              </button>
            </Show>
            <div class="d-inline-flex">
              <SensorSelect
                selected={searchParams.sensor}
                onchange={(sensor) => {
                  setSearchParams({ sensor: sensor });
                }}
              />
            </div>
          </div>
          <div class="col">
            <form
              class="input-group"
              onSubmit={(e) => {
                e.preventDefault();
                blurInputs();
                applyFilter(e.currentTarget.filter.value);
              }}
            >
              <input
                id="filter-input"
                type="text"
                class="form-control"
                name="filter"
                placeholder="Search..."
                value={searchParams.q || ""}
                onKeyDown={(e) => {
                  if (
                    e.code === "Escape" ||
                    e.key === "Escape" ||
                    e.keyCode === 27
                  ) {
                    blurInputs();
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
                onClick={clearFilter}
              >
                Clear
              </button>
            </form>
          </div>
        </div>

        {/* Filter strip. */}
        <Show when={filters().length > 0}>
          <FilterStrip filters={filters} setFilters={setFilters} />
        </Show>

        <div
          class="mt-2"
          classList={{
            invisible: isLoading() && eventStore.events.length === 0,
          }}
        >
          <PagerRow
            events={eventStore.events}
            offset={getOffset()}
            setOffset={setOffset}
            timedOut={timedOut()}
          />
        </div>
        <Transition name={"fade"}>
          {visibleEvents().length > 0 && (
            <div>
              <table
                class={"table table-hover mt-2 app-event-table"}
                style={"margin-bottom: 0;"}
              >
                <thead>
                  <tr>
                    <th class={"app-w-1"}></th>
                    <th class={"app-w-1"}>
                      <input
                        ref={toggleSelectAllRef}
                        type={"checkbox"}
                        class="form-check-input"
                        onChange={(e) => {
                          e.preventDefault();
                          toggleSelectAll();
                        }}
                      />
                    </th>
                    <th class={"app-w-1"}></th>
                    <SortHeader
                      title={"#"}
                      key={"count"}
                      sortBy={getSortBy()}
                      sortOrder={getSortOrder()}
                      class={"app-col-count"}
                      onclick={updateSort}
                    />
                    <SortHeader
                      title={"Timestamp"}
                      key={"timestamp"}
                      sortBy={getSortBy()}
                      sortOrder={getSortOrder()}
                      class={"app-col-timestamp"}
                      onclick={updateSort}
                    />
                    <th class="app-col-address" style={"cursor: pointer"}>
                      <span onClick={() => updateSort("source")}>
                        Src{" "}
                        <Show when={getSortBy() === "source"}>
                          <SortCaret order={getSortOrder()}></SortCaret>
                        </Show>
                      </span>
                      /{" "}
                      <span onClick={() => updateSort("dest")}>
                        Dst
                        <Show when={getSortBy() === "dest"}>
                          <SortCaret order={getSortOrder()}></SortCaret>
                        </Show>
                      </span>
                    </th>
                    <SortHeader
                      title={"Signature"}
                      key={"signature"}
                      sortBy={getSortBy()}
                      sortOrder={getSortOrder()}
                      onclick={updateSort}
                    />
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  <For each={visibleEvents()}>
                    {(event, i) => {
                      let severity = event._source.alert?.severity || 3;
                      let alert = event._source.alert!;
                      return (
                        <>
                          <tr
                            classList={{
                              "evebox-row-info table-info": severity > 2,
                              "evebox-row-warning table-warning":
                                severity === 2,
                              "table-danger": severity === 1,
                              "event-row": true,
                            }}
                            onClick={() => {
                              const index = i();
                              setCursor(index);
                              navigateToEvent(event, index);
                            }}
                          >
                            <td>
                              <Show when={cursor() === i()}>
                                <BiCaretRightFill />
                              </Show>
                            </td>
                            <td onClick={(e) => e.stopPropagation()}>
                              <input
                                type={"checkbox"}
                                checked={
                                  eventStore.selected[event.rowKey] === true
                                }
                                class={"form-check-input"}
                                style={"margin-top: 7px;"}
                                onChange={() => toggleSelected(i())}
                              />
                            </td>
                            <td
                              onClick={(e) => {
                                e.stopPropagation();
                                escalate(i());
                              }}
                            >
                              <Switch fallback={<BiStar />}>
                                <Match
                                  when={
                                    event._metadata!.count > 0 &&
                                    event._metadata!.count ===
                                      event._metadata!.escalated_count
                                  }
                                >
                                  <BiStarFill />
                                </Match>
                                <Match
                                  when={
                                    event._metadata!.escalated_count > 0 &&
                                    event._metadata!.count >
                                      event._metadata!.escalated_count
                                  }
                                >
                                  <BiStarHalf />
                                </Match>
                              </Switch>
                            </td>
                            <td>
                              <div
                                class={"app-col-count"}
                                style={"margin-top: 3px;"}
                              >
                                {event._metadata!.count}
                              </div>
                            </td>
                            <td class={"app-col-timestamp"}>
                              <TimestampCell
                                timestamp={event._source.timestamp}
                                addFilter={addFilter}
                              />
                            </td>
                            <td class={"app-col-address col-1"}>
                              <AddressCell
                                source={event._source}
                                fn={addFilter}
                              />
                            </td>
                            <td>
                              <AlertDescription event={event} />

                              <span
                                class="app-show-on-hover ms-1"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  addFilter("@sid", "+", alert.signature_id);
                                }}
                                title="Filter for this SID"
                              >
                                <BiPlusCircle />
                              </span>
                              <span
                                class="app-show-on-hover ms-1"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  addFilter("@sid", "-", alert.signature_id);
                                }}
                                title="Filter out this SID"
                              >
                                <BiDashCircle />
                              </span>
                            </td>
                            <td
                              onClick={(e) => {
                                e.stopPropagation();
                              }}
                            >
                              <div
                                class="btn-group btn-group float-end"
                                role="group"
                                style={"margin-top: 5px !important"}
                              >
                                <Show when={!eventIsArchived(event)}>
                                  <button
                                    class="btn btn-secondary"
                                    onClick={() => {
                                      archiveByRelIndex(i());
                                    }}
                                  >
                                    Archive
                                  </button>
                                </Show>

                                <Show when={!eventIsArchived(event)}>
                                  <button
                                    class="btn btn-secondary"
                                    onClick={() => escalateArchive(i())}
                                  >
                                    <BiArchive />
                                    <BiStar
                                      style={
                                        "position: absolute; top: 5px; left: 18px;"
                                      }
                                    />
                                  </button>
                                </Show>

                                <button
                                  type="button"
                                  class="btn btn-secondary dropdown-toggle"
                                  data-app-action-toggle
                                  data-bs-toggle="dropdown"
                                  aria-expanded="false"
                                ></button>

                                <ul class="dropdown-menu">
                                  <li>
                                    <a
                                      href="#"
                                      class="dropdown-item"
                                      onClick={(e) => {
                                        e.preventDefault();
                                        e.stopPropagation();
                                        escalateArchive(i());
                                      }}
                                    >
                                      Escalate and Archive
                                    </a>
                                  </li>

                                  <li>
                                    <a
                                      href="#"
                                      class="dropdown-item"
                                      onClick={(e) => {
                                        e.preventDefault();
                                        e.stopPropagation();
                                        selectBySignatureId(alert.signature_id);
                                      }}
                                    >
                                      Select all with SID {alert.signature_id}
                                    </a>
                                  </li>

                                  <li>
                                    <a
                                      class="dropdown-item"
                                      href="#"
                                      onClick={(e) => {
                                        e.preventDefault();
                                        e.stopPropagation();
                                        filterForSignatureId(
                                          alert.signature_id,
                                        );
                                      }}
                                    >
                                      Filter for SID {alert.signature_id}
                                    </a>
                                  </li>
                                  <li>
                                    <a
                                      class="dropdown-item"
                                      href="#"
                                      onClick={(e) => {
                                        e.preventDefault();
                                        e.stopPropagation();
                                        filterOutSignatureId(
                                          alert.signature_id,
                                        );
                                      }}
                                    >
                                      Filter out SID {alert.signature_id}
                                    </a>
                                  </li>
                                  <li>
                                    <a
                                      class="dropdown-item"
                                      href="#"
                                      onClick={(e) => {
                                        e.preventDefault();
                                        e.stopPropagation();
                                        addFilter(
                                          "@from",
                                          "",
                                          event._source.timestamp,
                                        );
                                      }}
                                    >
                                      Filter for from {event._source.timestamp}
                                    </a>
                                  </li>
                                  <li>
                                    <a
                                      class="dropdown-item"
                                      href="#"
                                      onClick={(e) => {
                                        e.preventDefault();
                                        e.stopPropagation();
                                        addFilter(
                                          "@to",
                                          "",
                                          event._source.timestamp,
                                        );
                                      }}
                                    >
                                      Filter for to {event._source.timestamp}
                                    </a>
                                  </li>
                                  <Show when={event._source.host}>
                                    <li>
                                      <a
                                        class="dropdown-item"
                                        href="#"
                                        onClick={(e) => {
                                          e.preventDefault();
                                          e.stopPropagation();
                                          addFilter(
                                            "host",
                                            "",
                                            event._source.host,
                                          );
                                        }}
                                      >
                                        Filter for sensor {event._source.host}
                                      </a>
                                    </li>
                                    <li>
                                      <a
                                        class="dropdown-item"
                                        href="#"
                                        onClick={(e) => {
                                          e.preventDefault();
                                          e.stopPropagation();
                                          addFilter(
                                            "host",
                                            "-",
                                            event._source.host,
                                          );
                                        }}
                                      >
                                        Filter out host {event._source.host}
                                      </a>
                                    </li>

                                    <AutoArchiveMenuElements
                                      event={event}
                                      callback={(params, snapshot) =>
                                        autoArchiveWithParams(snapshot, params)
                                      }
                                    />
                                  </Show>
                                </ul>
                              </div>
                            </td>
                          </tr>
                        </>
                      );
                    }}
                  </For>
                </tbody>
              </table>
            </div>
          )}
        </Transition>
        <Show when={visibleEvents().length > 0}>
          <div
            class="mt-2"
            classList={{
              invisible: isLoading() && eventStore.events.length === 0,
            }}
          >
            <PagerRow
              events={eventStore.events}
              offset={getOffset()}
              setOffset={setOffset}
            />
          </div>
        </Show>
      </div>
    </>
  );
}

export function AlertDescription(props: { event: EventWrapper }) {
  const source = props.event._source;
  const alert = source.alert!;

  let badges = [];

  if (source.host && source.host.length > 0) {
    badges.push(["primary", `sensor:${source.host}`]);
  }

  if (source.app_proto && source.app_proto != "failed") {
    badges.push(["secondary", `app_proto:${source.app_proto}`]);
  }

  if (source.dns?.query) {
    badges.push([
      "secondary",
      `rrname:${props.event?._source?.dns?.query?.[0]?.rrname}`,
    ]);
  }

  if (source.dns?.queries?.[0]?.rrname) {
    badges.push([
      "secondary",
      `rrname:${props.event?._source?.dns?.queries?.[0]?.rrname}`,
    ]);
  }

  if (source.tls?.sni) {
    badges.push(["secondary", `sni:${props.event?._source?.tls?.sni}`]);
  }

  if (source.quic?.sni) {
    badges.push(["secondary", `sni:${props.event?._source?.quic?.sni}`]);
  }

  if (source.http?.hostname) {
    badges.push([
      "secondary",
      `hostname:${props.event?._source?.http?.hostname}`,
    ]);
  }

  return (
    <>
      <Show when={alert.action && alert.action !== "allowed"}>
        <span class="badge bg-warning me-1">{alert.action.toUpperCase()}</span>
      </Show>
      {alert.signature}{" "}
      <For each={badges}>
        {(b) => {
          return <span class={"me-2 badge text-bg-" + b[0]}>{b[1]}</span>;
        }}
      </For>
      <Show
        when={
          source.tags &&
          (source.tags.indexOf("evebox.auto-archived") > -1 ||
            source.tags.indexOf("evebox.auto_archived") > -1)
        }
      >
        <span class="badge text-bg-secondary me-2">auto-archived</span>
      </Show>
    </>
  );
}

function PagerRow(props: {
  events: EventWrapper[];
  offset: number;
  setOffset: any;
  timedOut?: boolean;
}) {
  const [first, setFirst] = createSignal(props.offset + 1);
  const [last, setLast] = createSignal(props.offset + getRowCount());

  createEffect(() => {
    setFirst(props.offset + 1);
    if (props.offset + 1 + getRowCount() < props.events.length) {
      setLast(props.offset + getRowCount());
    } else {
      setLast(props.events.length);
    }
  });

  function gotoOlder() {
    const next = props.offset + getRowCount();
    if (next < props.events.length) {
      props.setOffset(next);
    }
  }

  function gotoOldest() {
    const pages = Math.floor(props.events.length / getRowCount());
    props.setOffset(pages * getRowCount());
  }

  const NoEvents = () => (
    <div class={"row mt-2"}>
      <div class={"col"}>No events found.</div>
    </div>
  );

  createEffect(() => {
    const tooltipTriggerList = document.querySelectorAll(
      '[data-bs-toggle="tooltip"]',
    );
    const tooltipList = [...tooltipTriggerList].map(
      (tooltipTriggerEl) => new bootstrap.Tooltip(tooltipTriggerEl),
    );
  });

  return (
    <>
      <Show when={props.events.length > 0} fallback={<NoEvents />}>
        <div class="row">
          <div class={"col-md-6 col-sm-12 mt-2"}>
            Alerts {first()}-{last()} of {props.events.length}
            <Show when={props.timedOut}>
              {" "}
              <span
                class="badge text-bg-warning align-middle"
                data-bs-toggle="tooltip"
                data-bs-title="Query timed out, not all events will be shown. Maybe select smaller time frame or try refreshing."
                data-bs-placement="bottom"
              >
                Timed Out
              </span>
            </Show>
          </div>
          <div class={"col-md-6 col-sm-12"}>
            <div class="btn-group float-end" role="group">
              <button
                type="button"
                class="btn btn-secondary"
                onClick={() => props.setOffset(0)}
                disabled={props.offset === 0}
              >
                Newest
              </button>
              <button
                type="button"
                class="btn btn-secondary"
                disabled={first() === 1}
                onClick={() => props.setOffset(props.offset - getRowCount())}
              >
                Newer
              </button>
              <button
                type="button"
                class="btn btn-secondary"
                disabled={props.offset + getRowCount() > props.events.length}
                onClick={gotoOlder}
              >
                Older
              </button>
              <button
                type="button"
                class="btn btn-secondary"
                disabled={last() == props.events.length}
                onClick={gotoOldest}
              >
                Oldest
              </button>
            </div>
          </div>
        </div>
      </Show>
    </>
  );
}

function SortCaret(props: { order: "desc" | "asc" }) {
  return (
    <>
      <Show when={props.order === "desc"}>
        <BiCaretDownFill />
      </Show>
      <Show when={props.order === "asc"}>
        <BiCaretUpFill />
      </Show>
    </>
  );
}

function SortHeader(props: {
  title: string;
  key: string;
  sortBy: string;
  sortOrder: "asc" | "desc";
  class?: string;
  onclick: (key: string) => void;
}) {
  return (
    <>
      <th
        class={props.class}
        onClick={() => props.onclick(props.key)}
        style={"cursor: pointer;"}
      >
        {props.title}
        <Show when={props.sortBy === props.key}>
          <SortCaret order={props.sortOrder} />
        </Show>
      </th>
    </>
  );
}
