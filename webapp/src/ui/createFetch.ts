// SPDX-FileCopyrightText: (C) 2026 Jason Ish <jason@codemonkey.net>
// SPDX-License-Identifier: MIT

import { Accessor, createSignal, getOwner, onCleanup, untrack } from "solid-js";

export interface Fetch<T> {
  // The last value fetched or set with mutate(). It is kept while a
  // refetch is running and when a fetch fails, and reading it never
  // throws or suspends.
  data: Accessor<T | undefined>;
  // A fetch is running, the first one included.
  loading: Accessor<boolean>;
  // What the last fetch threw, or undefined. Cleared by the next fetch
  // that succeeds and by mutate().
  error: Accessor<unknown>;
  // Run the fetcher again. The promise resolves when that fetch has
  // settled and never rejects.
  refetch: () => Promise<void>;
  // Replace the data without fetching.
  mutate: (value: T | undefined) => void;
}

// Fetch a value now and again on each refetch(), as plain signals: no
// resource and no Suspense.
//
// The fetcher is given the current data as `info.value`. When fetches
// overlap, only the one started last is applied. Signals the fetcher
// reads are not tracked.
export function createFetch<T>(
  fetcher: (info: { value: T | undefined }) => Promise<T> | T,
): Fetch<T> {
  const [data, setData] = createSignal<T>();
  // True from the start, as the first fetch begins below.
  const [loading, setLoading] = createSignal(true);
  const [error, setError] = createSignal<unknown>();
  // Mirrors `data` for the fetcher, so that nothing here reads a signal
  // it has just written.
  let value: T | undefined;
  let lastRequest = 0;

  const run = async () => {
    const request = ++lastRequest;
    try {
      const fetched = await untrack(() => fetcher({ value }));
      if (request === lastRequest) {
        value = fetched;
        setData(() => fetched);
        setError(undefined);
      }
    } catch (e) {
      if (request === lastRequest) {
        setError(() => e);
      }
    } finally {
      if (request === lastRequest) {
        setLoading(false);
      }
    }
  };

  const refetch = () => {
    setLoading(true);
    return run();
  };

  const mutate = (next: T | undefined) => {
    value = next;
    setData(() => next);
    setError(undefined);
  };

  if (getOwner()) {
    // Drop the result of a fetch still running when the owner goes.
    onCleanup(() => {
      lastRequest++;
    });
  }

  run();

  return { data, loading, error, refetch, mutate };
}
