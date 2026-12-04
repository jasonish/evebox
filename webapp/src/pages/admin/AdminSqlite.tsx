// SPDX-FileCopyrightText: (C) 2026 Jason Ish <jason@codemonkey.net>
// SPDX-License-Identifier: MIT

import { useNavigate } from "@solidjs/router";
import { Show, createSignal } from "solid-js";
import { API } from "../../api";
import { serverConfig } from "../../config";
import { formatBytes } from "../../formatters";
import { createFetch } from "../../ui/createFetch";
import { AdminPageHeader } from "./AdminLayout";

export function AdminSqlite() {
  return (
    <Show
      when={serverConfig()?.datastore === "sqlite"}
      fallback={<RedirectToAdmin />}
    >
      <SqliteDiagnostics />
    </Show>
  );
}

// Router 2.0 has no <Navigate>; redirect from component setup instead,
// replacing the history entry as <Navigate> did.
function RedirectToAdmin() {
  const navigate = useNavigate();
  navigate("/admin", { replace: true });
  return null;
}

function SqliteDiagnostics() {
  const info = createFetch(API.getSqliteInfo);

  return (
    <>
      <AdminPageHeader
        title="SQLite diagnostics"
        subtitle="Storage and search index health for the event database."
      >
        <button
          class="btn btn-outline-secondary btn-sm"
          disabled={info.loading()}
          onClick={() => info.refetch()}
        >
          Refresh details
        </button>
      </AdminPageHeader>
      <Show
        when={!info.error()}
        fallback={
          <p class="alert alert-danger" role="alert">
            Could not load database details: {String(info.error())}
          </p>
        }
      >
        <Show when={info.data()} fallback={<p>Loading database details…</p>}>
          {(db) => (
            <>
              <dl class="row">
                <dt class="col-sm-4">Database size</dt>
                <dd class="col-sm-8">{formatBytes(db().data_size)}</dd>
                <dt class="col-sm-4">Reusable space</dt>
                <dd class="col-sm-8">
                  {formatBytes(db().freelist_count * db().page_size)}
                </dd>
                <dt class="col-sm-4">Journal mode</dt>
                <dd class="col-sm-8">{db().journal_mode}</dd>
                <dt class="col-sm-4">Schema version</dt>
                <dd class="col-sm-8">{db().schema_version}</dd>
              </dl>
              <h5>Full-text search (FTS)</h5>
              <Show
                when={db().fts_enabled}
                fallback={
                  <p>FTS is disabled. There is no search index to check.</p>
                }
              >
                <FtsCheck />
              </Show>
            </>
          )}
        </Show>
      </Show>
    </>
  );
}

function FtsCheck() {
  const [running, setRunning] = createSignal(false);
  const [result, setResult] = createSignal<API.FtsCheckResult>();
  const [error, setError] = createSignal<string>();

  async function runCheck() {
    if (running()) return;
    setRunning(true);
    setResult(undefined);
    setError(undefined);
    try {
      setResult(await API.checkSqliteFts());
    } catch (err) {
      setError(String(err));
    } finally {
      setRunning(false);
    }
  }

  return (
    <>
      <p>
        FTS is enabled. The integrity check compares the index with the stored
        events. On a large database it can take a while and delay event writes.
      </p>
      <button
        class="btn btn-primary btn-sm mb-3"
        disabled={running()}
        onClick={runCheck}
      >
        {running() ? "Checking…" : "Check FTS integrity"}
      </button>
      <div aria-live="polite">
        <Show when={error()}>
          {(message) => (
            <p class="alert alert-danger">
              Could not run the check: {message()}
            </p>
          )}
        </Show>
        <Show when={result()}>
          {(check) => (
            <Show
              when={check().ok}
              fallback={
                <>
                  <p class="alert alert-danger">
                    FTS integrity check failed:{" "}
                    {check().error ?? "No details returned."}
                  </p>
                  <p>
                    If the index is inconsistent, stop EveBox and back up the
                    event database before rebuilding. Run these commands with
                    the path to your event database, then restart EveBox after
                    the check passes.
                  </p>
                  <pre>{`evebox sqlite fts disable /path/to/events.sqlite\nevebox sqlite fts enable /path/to/events.sqlite\nevebox sqlite fts check /path/to/events.sqlite`}</pre>
                </>
              }
            >
              <p class="alert alert-success">
                FTS integrity check passed. The index matches the stored events.
              </p>
            </Show>
          )}
        </Show>
      </div>
    </>
  );
}
