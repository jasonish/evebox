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

// Where each row was last found in the list. A position is checked
// against the list before it is used, so a list that has since been
// sorted, shortened or replaced costs one pass over it, not a wrong row.
let knownRowIndexes = new WeakMap<EventWrapper, number>();

// Find the list positions of the given rows. One row at a known
// position is found without visiting the rest of the list.
function indexEventRows(wanted: Iterable<EventWrapper>) {
  const rows = eventStore.events;
  const indexes = new Map<EventWrapper, number>();
  let scanned = false;
  for (const event of wanted) {
    let index = knownRowIndexes.get(event);
    if ((index === undefined || rows[index] !== event) && !scanned) {
      scanned = true;
      knownRowIndexes = new WeakMap();
      for (let i = rows.length - 1; i >= 0; i--) {
        // Backwards, to end on the first position of a repeated row.
        knownRowIndexes.set(rows[i], i);
      }
      index = knownRowIndexes.get(event);
    }
    if (index !== undefined && rows[index] === event) {
      indexes.set(event, index);
    }
  }
  return indexes;
}

export function markEventsArchived(events: EventWrapper[]) {
  const active = eventStore.active;
  const indexes = indexEventRows(events);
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
  const indexes = indexEventRows(updates.map(({ event }) => event));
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
      if (source.tags) {
        source.tags.push(Tag.Escalated);
      } else {
        source.tags = [Tag.Escalated];
      }
    }
    for (const [index, count] of counts) {
      s.events[index]._metadata!.escalated_count = count;
    }
    if (detachedActiveCount !== undefined) {
      s.active!._metadata!.escalated_count = detachedActiveCount;
    }
  });
}
