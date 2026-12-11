// SPDX-FileCopyrightText: (C) 2025 Jason Ish <jason@codemonkey.net>
// SPDX-License-Identifier: MIT

import { For, Show, createEffect, createMemo, createSignal } from "solid-js";
import { API } from "../../api";
import { createFetch } from "../../ui/createFetch";
import { AdminPageHeader } from "./AdminLayout";

export function AdminFilters() {
  const filters = createFetch(API.fetchFilters);
  // The search is applied to whatever was fetched last, so it survives
  // the refetch that follows a delete.
  const [search, setSearch] = createSignal("");
  const visibleFilters = createMemo<any[]>(() => {
    const rows: any[] = filters.data() ?? [];
    const text = search();
    return text
      ? rows.filter((row) => JSON.stringify(row).includes(text))
      : rows;
  });
  createEffect(filters.error, (error) => {
    if (error) console.error("Failed to load auto-archive filters:", error);
  });
  const [showRaw, setShowRaw] = createSignal(false);

  const deleteFilter = (id: number) => {
    API.deleteFilter(id).then(() => {
      filters.refetch();
    });
  };

  return (
    <>
      <AdminPageHeader
        title="Auto-Archive Filters"
        subtitle="Matching alerts are archived automatically as they arrive."
      >
        <div class="d-flex flex-wrap align-items-center gap-3">
          <label class="form-check-label d-flex align-items-center gap-2">
            <input
              class="form-check-input mt-0"
              type="checkbox"
              checked={showRaw()}
              onChange={(e) => setShowRaw(e.target.checked)}
            />
            Show raw JSON
          </label>
          <input
            type="text"
            class="form-control w-auto"
            placeholder="Filter..."
            onInput={(e) => setSearch(e.currentTarget.value)}
          />
        </div>
      </AdminPageHeader>
      <Show when={filters.data()}>
        {/* Keyed by id: a refetch returns new objects, and the rows that
            are still there keep their DOM. */}
        <For each={visibleFilters()} keyed={(filter) => filter.id}>
          {(filter) => {
            return (
              <>
                <div class="card mt-1">
                  <div class="card">
                    <div class="card-body">
                      <div class="row">
                        <div class="col">
                          <div class="fw-bold">Conditions:</div>
                          <For each={filter().filter.conditions}>
                            {(condition) => (
                              <div class="ms-3 app-break-anywhere">
                                <Show
                                  when={condition.field === "ether.mac"}
                                  fallback={<code>{condition.field}</code>}
                                >
                                  <span
                                    title={
                                      "Matches ether.src_mac or ether.dest_mac, ignoring case"
                                    }
                                  >
                                    Ethernet address (<code>ether.src_mac</code>{" "}
                                    or <code>ether.dest_mac</code>)
                                  </span>
                                </Show>{" "}
                                {condition.op === "eq" ? "=" : condition.op}{" "}
                                <code>{JSON.stringify(condition.value)}</code>
                              </div>
                            )}
                          </For>
                        </div>
                        <div class="col-auto text-end">
                          <button
                            class="btn btn-warning"
                            onClick={() => deleteFilter(filter().id)}
                          >
                            Delete
                          </button>
                        </div>
                        <Show when={filter().comment}>
                          <div class="col-12 mt-2">
                            <span class="fw-bold">Comment: </span>
                            {filter().comment}
                          </div>
                        </Show>
                        <Show when={showRaw()}>
                          <div class="col-12 mt-2">
                            <pre class="bg-body-tertiary border rounded p-2 mb-0 app-break-anywhere app-pre-wrap">
                              {JSON.stringify(filter().filter, undefined, 2)}
                            </pre>
                          </div>
                        </Show>
                      </div>
                    </div>
                  </div>
                </div>
              </>
            );
          }}
        </For>
      </Show>
    </>
  );
}
