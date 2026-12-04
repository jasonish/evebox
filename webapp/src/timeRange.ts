// SPDX-FileCopyrightText: (C) 2023 Jason Ish <jason@codemonkey.net>
// SPDX-License-Identifier: MIT

import { createSignal } from "solid-js";
import type { ConfigResponse } from "./api";

const DEFAULT_TIME_RANGE = "24h";

export const TIME_RANGE_OPTIONS: [string, string][] = [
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
  return TIME_RANGE_OPTIONS.some(([value]) => value === range);
}

function getStoredTimeRange(): string | undefined {
  const range = localStorage.getItem("TIME_RANGE");
  return range !== null && isValidTimeRange(range) ? range : undefined;
}

const storedTimeRange = getStoredTimeRange();
export const [TIME_RANGE, _SET_TIME_RANGE] = createSignal<string>(
  storedTimeRange ?? DEFAULT_TIME_RANGE,
);

let initializedFromConfig = false;

// The server settings arrive asynchronously. Apply them before showing the
// first page, but never reset the user's range on navigation or config refresh.
export function initializeTimeRange(config: ConfigResponse) {
  if (initializedFromConfig) return;
  initializedFromConfig = true;

  const configured = config.defaults?.time_range;
  const range = configured === "all" ? "" : configured;
  const defaultRange =
    range !== undefined && isValidTimeRange(range) ? range : undefined;

  if (config.mode === "oneshot") {
    SET_TIME_RANGE(defaultRange ?? DEFAULT_TIME_RANGE);
  } else if (storedTimeRange === undefined && defaultRange !== undefined) {
    _SET_TIME_RANGE(defaultRange);
  }
}

export function SET_TIME_RANGE(range: string) {
  console.log(`Setting localStorage TIME_RANGE to ${range}`);
  _SET_TIME_RANGE(range);
  localStorage.setItem("TIME_RANGE", range);
}

export function normalizeEmptyTimeRange(): void {
  _SET_TIME_RANGE((range) => {
    if (range !== "") return range;
    const normalized = "7d";
    localStorage.setItem("TIME_RANGE", normalized);
    return normalized;
  });
}
