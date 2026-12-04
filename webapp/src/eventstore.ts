// SPDX-FileCopyrightText: (C) 2023 Jason Ish <jason@codemonkey.net>
// SPDX-License-Identifier: MIT

import { createStore } from "solid-js";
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
  setEventStore(() => initialState());
}

// Replace the fetched rows (or invalidate the list), leaving the return position alone.
export function loadEvents(events: EventWrapper[]) {
  setEventStore((s) => {
    s.events = events.map((event, rowKey) => ({ ...event, rowKey }));
    s.selected = {};
    s.active = null;
  });
}

// Reorder the draft in place, or remove rows and prune their selection.
export function updateEventList(
  update: AlertRow[] | ((events: AlertRow[]) => void),
) {
  if (typeof update === "function") {
    setEventStore((s) => {
      update(s.events);
    });
    return;
  }

  const selected: EventStore["selected"] = {};
  for (const { rowKey } of update) {
    if (eventStore.selected[rowKey]) {
      selected[rowKey] = true;
    }
  }
  setEventStore((s) => {
    s.events = update;
    s.selected = selected;
  });
}

export function setActiveEvent(
  active: AlertRow,
  viewPath: string,
  viewOffset: number,
  cursor: number,
) {
  setEventStore((s) => {
    s.active = active;
    s.viewPath = viewPath;
    s.viewOffset = viewOffset;
    s.cursor = cursor;
  });
}

export function setSelected(events: AlertRow[], selected: boolean) {
  setEventStore((s) => {
    for (const { rowKey } of events) {
      if (selected) {
        s.selected[rowKey] = true;
      } else {
        delete s.selected[rowKey];
      }
    }
  });
}

export function toggleEventSelected(event: AlertRow) {
  setSelected([event], eventStore.selected[event.rowKey] !== true);
}

function indexEventRows() {
  const indexes = new Map<EventWrapper, number>();
  eventStore.events.forEach((row, index) => {
    // Match findIndex if a row appears more than once.
    if (!indexes.has(row)) {
      indexes.set(row, index);
    }
  });
  return indexes;
}

export function markEventsArchived(events: EventWrapper[]) {
  const active = eventStore.active;
  const indexes = indexEventRows();
  const additions: { index: number | undefined; isActive: boolean }[] = [];
  for (const event of new Set(events)) {
    const tags = event._source.tags;
    if (!tags?.includes(Tag.Archived)) {
      additions.push({
        index: indexes.get(event),
        isActive: event === active,
      });
    }
  }

  // An open detail view can be reading the same reactive tags array.
  // Append within the store instead of replacing that array.
  setEventStore((s) => {
    for (const { index, isActive } of additions) {
      const row =
        index !== undefined ? s.events[index] : isActive ? s.active : null;
      if (row?._source.tags) {
        row._source.tags.push(Tag.Archived);
      } else if (row) {
        row._source.tags = [Tag.Archived];
      }
    }
  });
}

export function setEventEscalations(
  updates: {
    event: EventWrapper;
    count: number;
    markEscalated?: boolean;
  }[],
) {
  const indexes = indexEventRows();
  const counts = new Map<number, number>();
  const tagIndexes: number[] = [];
  let detachedActiveCount: number | undefined;
  for (const { event, count, markEscalated } of updates) {
    if (!event._metadata) {
      continue;
    }
    const index = indexes.get(event);
    if (index !== undefined) {
      counts.set(index, count);
      if (markEscalated) {
        tagIndexes.push(index);
      }
    } else if (event === eventStore.active) {
      detachedActiveCount = count;
    }
  }
  setEventStore((s) => {
    for (const index of tagIndexes) {
      const source = s.events[index]._source;
      source.tags = [...(source.tags ?? []), Tag.Escalated];
    }
    for (const [index, count] of counts) {
      s.events[index]._metadata!.escalated_count = count;
    }
    if (detachedActiveCount !== undefined) {
      s.active!._metadata!.escalated_count = detachedActiveCount;
    }
  });
}
