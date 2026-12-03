// SPDX-FileCopyrightText: (C) 2023 Jason Ish <jason@codemonkey.net>
// SPDX-License-Identifier: MIT

import { createStore } from "solid-js/store";
import { Tag } from "./event";
import { EventWrapper } from "./types";

// One representative event ID can occur in more than one alert group
// across indexes. The row key is unique within the loaded list.
export type AlertRow = EventWrapper & { rowKey: number };

interface EventStore {
  events: AlertRow[];
  selected: Record<number, true | undefined>;
  active: AlertRow | null;
  viewOffset: number;
  viewPath: string | null;
  cursor: number;
}

function initialState(): EventStore {
  return {
    events: [],
    selected: {},
    active: null,
    viewOffset: 0,
    viewPath: null,
    cursor: 0,
  };
}

const [eventStore, setEventStore] = createStore(initialState());
export { eventStore };

export function resetEventStore() {
  setEventStore(initialState());
}

// Replace the fetched rows (or invalidate the list), leaving the return position alone.
export function loadEvents(events: EventWrapper[]) {
  setEventStore({
    events: events.map((event, rowKey) => ({ ...event, rowKey })),
    selected: {},
    active: null,
  });
}

// Reorder or remove existing rows without clearing their selection.
export function updateEventList(events: AlertRow[]) {
  const selected: EventStore["selected"] = {};
  for (const { rowKey } of events) {
    if (eventStore.selected[rowKey]) {
      selected[rowKey] = true;
    }
  }
  setEventStore({ events, selected });
}

export function setActiveEvent(
  active: AlertRow,
  viewPath: string,
  viewOffset: number,
  cursor: number,
) {
  setEventStore({ active, viewPath, viewOffset, cursor });
}

export function setSelected(events: AlertRow[], selected: boolean) {
  const next = { ...eventStore.selected };
  for (const { rowKey } of events) {
    if (selected) {
      next[rowKey] = true;
    } else {
      delete next[rowKey];
    }
  }
  setEventStore({ selected: next });
}

export function toggleEventSelected(event: AlertRow) {
  setSelected([event], eventStore.selected[event.rowKey] !== true);
}

export function markEventsArchived(events: EventWrapper[]) {
  const indexes = events
    .map((event) => eventStore.events.findIndex((row) => row === event))
    .filter((index) => index >= 0);
  const active = eventStore.active;
  const archiveDetachedActive =
    active !== null &&
    events.includes(active) &&
    !eventStore.events.includes(active);
  const archive = (tags?: string[]) =>
    tags?.includes(Tag.Archived) ? tags : [...(tags ?? []), Tag.Archived];

  setEventStore("events", indexes, "_source", "tags", archive);
  if (archiveDetachedActive) {
    setEventStore("active", "_source", "tags", archive);
  }
}

export function setEventEscalations(
  updates: {
    event: EventWrapper;
    count: number;
    markEscalated?: boolean;
  }[],
) {
  const counts = new Map<number, number>();
  const tagIndexes: number[] = [];
  let detachedActiveCount: number | undefined;
  for (const { event, count, markEscalated } of updates) {
    if (!event._metadata) {
      continue;
    }
    const index = eventStore.events.findIndex((row) => row === event);
    if (index >= 0) {
      counts.set(index, count);
      if (markEscalated) {
        tagIndexes.push(index);
      }
    } else if (event === eventStore.active) {
      detachedActiveCount = count;
    }
  }
  setEventStore("events", tagIndexes, "_source", "tags", (tags) => [
    ...(tags ?? []),
    Tag.Escalated,
  ]);
  setEventStore(
    "events",
    [...counts.keys()],
    "_metadata",
    "escalated_count",
    (count, [, , index]) => counts.get(index) ?? count,
  );
  if (detachedActiveCount !== undefined) {
    setEventStore(
      "active",
      "_metadata",
      "escalated_count",
      detachedActiveCount,
    );
  }
}
