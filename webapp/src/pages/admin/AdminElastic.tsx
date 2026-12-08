// SPDX-FileCopyrightText: (C) 2025 Jason Ish <jason@codemonkey.net>
// SPDX-License-Identifier: MIT

import { For, Show, createEffect, createSignal } from "solid-js";
import { API } from "../../api";
import { addError, addNotification } from "../../Notifications";
import { distributionName } from "../../config";
import { formatBytes } from "../../formatters";
import { createFetch } from "../../ui/createFetch";
import { AdminPageHeader } from "./AdminLayout";

interface IndexStats {
  name: string;
  doc_count: number;
  store_size: number;
}

interface IndexGroup {
  // The "YYYY.MM.DD" date the indices share, or "" when undated.
  date: string;
  label: string;
  indices: IndexStats[];
  docCount: number;
  storeSize: number;
}

const DATE_RE = /(\d{4}\.\d{2}\.\d{2})/;

async function fetchIndices(): Promise<IndexStats[]> {
  const response = await fetch("api/admin/elastic/indices");
  if (!response.ok) {
    throw new Error(`Index request failed (${response.status})`);
  }
  return response.json();
}

// Group indices by their date suffix so the daily event index and its companion
// stats index (e.g. logstash-2026.06.28 and logstash-stats-2026.06.28) appear
// together. Dated groups are sorted newest-first; undated indices go last.
function groupByDate(indices: IndexStats[]): IndexGroup[] {
  const groups = new Map<string, IndexGroup>();
  for (const index of indices) {
    const match = index.name.match(DATE_RE);
    const date = match ? match[1] : "";
    let group = groups.get(date);
    if (!group) {
      group = {
        date,
        label: date || "Undated",
        indices: [],
        docCount: 0,
        storeSize: 0,
      };
      groups.set(date, group);
    }
    group.indices.push(index);
    group.docCount += index.doc_count ?? 0;
    group.storeSize += index.store_size ?? 0;
  }
  for (const group of groups.values()) {
    group.indices.sort((a, b) => a.name.localeCompare(b.name));
  }
  return [...groups.values()].sort((a, b) => {
    if (a.date === "") return 1;
    if (b.date === "") return -1;
    return b.date.localeCompare(a.date);
  });
}

export function AdminElastic() {
  const indices = createFetch(fetchIndices);
  createEffect(indices.error, (error) => {
    if (error) console.error("Failed to load index details:", error);
  });
  const [pendingDeleteDate, setPendingDeleteDate] = createSignal<string>();

  const groups = () => groupByDate(indices.data() ?? []);

  const deleteIndex = (name: string) => {
    API.doDelete(`api/admin/elastic/index/${name}`)
      .then(() => {
        addNotification(`Index ${name} has been deleted.`);
        indices.refetch();
      })
      .catch((error: any) => {
        addError(`error: ${error}`);
      });
  };

  // Delete every index in the group with one request. Elasticsearch and
  // OpenSearch accept a comma-separated index list, and delete nothing if any
  // named index is missing.
  const deleteGroup = (group: IndexGroup) => {
    const names = group.indices.map((index) => index.name);
    setPendingDeleteDate(undefined);

    API.doDelete(`api/admin/elastic/index/${names.join(",")}`)
      .then(() => {
        addNotification(
          `Deleted ${names.length} ${
            names.length === 1 ? "index" : "indices"
          } for ${group.date}.`,
        );
        indices.refetch();
      })
      .catch((error: any) => {
        addError(`error: ${error}`);
      });
  };

  return (
    <>
      <AdminPageHeader
        title={`${distributionName()} Index Management`}
        subtitle="Per-day event indices, document counts, and disk usage."
      />
      <Show when={indices.error()}>
        <div class="alert alert-danger d-flex align-items-center" role="alert">
          <span class="me-auto">
            Could not load index details: {String(indices.error())}
          </span>
          <button
            class="btn btn-outline-danger btn-sm"
            disabled={indices.loading()}
            onClick={() => indices.refetch()}
          >
            Retry
          </button>
        </div>
      </Show>
      <Show when={!indices.error() && indices.data()}>
        <table class="table table-striped app-index-management-table">
          <thead>
            <tr>
              <th>Name</th>
              <th class="text-end">Doc Count</th>
              <th class="text-end">Store Size</th>
              <th class="app-index-management-actions"></th>
            </tr>
          </thead>
          <tbody>
            <For each={groups()}>
              {(group) => (
                <>
                  <tr class="table-secondary">
                    <th class="align-middle">{group.label}</th>
                    <th class="align-middle text-end">
                      {group.docCount.toLocaleString()}
                    </th>
                    <th class="align-middle text-end">
                      {formatBytes(group.storeSize)}
                    </th>
                    <th class="align-middle text-end app-index-management-actions">
                      <Show when={group.date !== ""}>
                        <Show
                          when={pendingDeleteDate() === group.date}
                          fallback={
                            <button
                              class="btn btn-danger btn-sm"
                              title={`Delete all indices for ${group.date}`}
                              onClick={() => {
                                setPendingDeleteDate(group.date);
                              }}
                            >
                              Delete Day
                            </button>
                          }
                        >
                          <div
                            class="btn-group btn-group-sm"
                            role="group"
                            aria-label={`Confirm deleting all indices for ${group.date}`}
                          >
                            <button
                              class="btn btn-secondary"
                              onClick={() => {
                                setPendingDeleteDate(undefined);
                              }}
                            >
                              Cancel
                            </button>
                            <button
                              class="btn btn-danger"
                              onClick={() => {
                                deleteGroup(group);
                              }}
                            >
                              Confirm
                            </button>
                          </div>
                        </Show>
                      </Show>
                    </th>
                  </tr>
                  <For each={group.indices}>
                    {(e) => (
                      <tr>
                        <td class="align-middle ps-4">{e.name}</td>
                        <td class="align-middle text-end">
                          {e.doc_count.toLocaleString()}
                        </td>
                        <td class="align-middle text-end">
                          {formatBytes(e.store_size)}
                        </td>
                        <td class="align-middle text-end app-index-management-actions">
                          <Show when={group.date === ""}>
                            <button
                              class="btn btn-danger btn-sm"
                              onClick={() => {
                                deleteIndex(e.name);
                              }}
                            >
                              Delete
                            </button>
                          </Show>
                        </td>
                      </tr>
                    )}
                  </For>
                </>
              )}
            </For>
          </tbody>
        </table>
      </Show>
    </>
  );
}
