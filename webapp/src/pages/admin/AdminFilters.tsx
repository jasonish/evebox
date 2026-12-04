// SPDX-FileCopyrightText: (C) 2025 Jason Ish <jason@codemonkey.net>
// SPDX-License-Identifier: MIT

import { For, Show, createEffect, createSignal } from "solid-js";
import { API } from "../../api";
import { createFetch } from "../../ui/createFetch";
import { AdminPageHeader } from "./AdminLayout";

export function AdminFilters() {
  const [filters0, setFilters] = createSignal<any[]>([]);
  const filters = createFetch(API.fetchFilters);
  createEffect(filters.error, (error) => {
    if (error) console.error("Failed to load auto-archive filters:", error);
  });
  const [showRaw, setShowRaw] = createSignal(false);
  let filterRef: any = undefined;

  createEffect(filters.data, (value) => {
    setFilters(value ?? []);
  });

  const onFilterChange = () => {
    const filterString = filterRef?.value;
    if (!filterString) {
      setFilters(filters.data() ?? []);
      return;
    }

    setFilters(
      (filters.data() ?? []).filter((a: any) => {
        return JSON.stringify(a).indexOf(filterString) > -1;
      }),
    );
  };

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
            ref={filterRef}
            type="text"
            class="form-control w-auto"
            placeholder="Filter..."
            onInput={onFilterChange}
          />
        </div>
      </AdminPageHeader>
      <Show when={filters.data()}>
        <For each={filters0()}>
          {(filter) => {
            return (
              <>
                <div class="card mt-1">
                  <div class="card">
                    <div class="card-body">
                      <div class="row">
                        <div class="col">
                          <div class="fw-bold">Conditions:</div>
                          <For each={filter.filter.conditions}>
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
                            onClick={() => deleteFilter(filter.id)}
                          >
                            Delete
                          </button>
                        </div>
                        <Show when={filter.comment}>
                          <div class="col-12 mt-2">
                            <span class="fw-bold">Comment: </span>
                            {filter.comment}
                          </div>
                        </Show>
                        <Show when={showRaw()}>
                          <div class="col-12 mt-2">
                            <pre class="bg-body-tertiary border rounded p-2 mb-0 app-break-anywhere app-pre-wrap">
                              {JSON.stringify(filter.filter, undefined, 2)}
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
