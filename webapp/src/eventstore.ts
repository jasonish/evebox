// SPDX-FileCopyrightText: (C) 2023 Jason Ish <jason@codemonkey.net>
// SPDX-License-Identifier: MIT

import { createStore } from "solid-js/store";
import { Tag } from "./event";
import { EventWrapper } from "./types";

interface EventStore {
  events: EventWrapper[];
  selected: Record<string, true | undefined>;
  active: EventWrapper | null;
  viewOffset: number;
  viewPath: string | null;
  cursor: number;
}

function initialState(): EventStore {
  return {
    events: [],
    selected: Object.create(null),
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
  setEventStore({ events, selected: Object.create(null), active: null });
}

// Reorder or remove existing rows without clearing their selection.
export function updateEventList(events: EventWrapper[]) {
  const selected: EventStore["selected"] = Object.create(null);
  for (const event of events) {
    if (eventStore.selected[event._id]) {
      selected[event._id] = true;
    }
  }
  setEventStore({ events, selected });
}

export function setActiveEvent(
  active: EventWrapper,
  viewPath: string,
  viewOffset: number,
  cursor: number,
) {
  setEventStore({ active, viewPath, viewOffset, cursor });
}

export function setSelected(events: EventWrapper[], selected: boolean) {
  const next = Object.assign(Object.create(null), eventStore.selected);
  for (const event of events) {
    if (selected) {
      next[event._id] = true;
    } else {
      delete next[event._id];
    }
  }
  setEventStore({ selected: next });
}

export function toggleEventSelected(event: EventWrapper) {
  setSelected([event], eventStore.selected[event._id] !== true);
}

export function markEventsArchived(events: EventWrapper[]) {
  const indexes = events
    .map((event) => eventStore.events.indexOf(event))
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
    const index = eventStore.events.indexOf(event);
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
