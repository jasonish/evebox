// SPDX-FileCopyrightText: (C) 2024 Jason Ish <jason@codemonkey.net>
// SPDX-License-Identifier: MIT

import { createStore, Show, createMemo } from "solid-js";
import * as api from "../../api";

import { createFetch, type Fetch } from "../../ui/createFetch";
import { distributionName, serverConfig } from "../../config";
import { AdminPageHeader } from "./AdminLayout";

interface MaintenanceSettings {
  enabled: boolean;
  value: number;
}

// An error response may itself be valid JSON. Only a successful GET can
// establish a baseline for Reset.
async function fetchSettingsConfig() {
  const response = await fetch("api/admin/kv/config");
  if (!response.ok) {
    throw new Error(`Failed to load settings: ${response.status}`);
  }
  return await response.json();
}

async function fetchAutoArchiveSettings(): Promise<MaintenanceSettings> {
  const json = await fetchSettingsConfig();
  const config = json["config.autoarchive"];
  if (config) {
    return config;
  } else {
    return defaultAutoArchiveSettings();
  }
}

function defaultAutoArchiveSettings(): MaintenanceSettings {
  return {
    enabled: false,
    value: 7,
  };
}

async function fetchRetentionSettings(): Promise<MaintenanceSettings> {
  const json = await fetchSettingsConfig();
  const config = json["config.retention"];
  if (config) {
    return config;
  } else {
    return defaultRetentionSettings();
  }
}

async function fetchRetentionSizeSettings(): Promise<MaintenanceSettings> {
  const json = await fetchSettingsConfig();
  const config = json["config.retention.size"];
  if (config) {
    return config;
  } else {
    return defaultRetentionSizeSettings();
  }
}

function defaultRetentionSettings(): MaintenanceSettings {
  return {
    enabled: false,
    value: 365,
  };
}

function defaultRetentionSizeSettings(): MaintenanceSettings {
  return {
    enabled: false,
    value: 20,
  };
}

function SettingsActions(props: {
  settings: Fetch<MaintenanceSettings>;
  localSettings: MaintenanceSettings;
  onSave: () => void;
  onReset: () => void;
}) {
  const loadFailed = () => props.settings.error() !== undefined;
  const showActions = createMemo(() => {
    const baseline = props.settings.data();
    return (
      baseline !== undefined &&
      (loadFailed() ||
        JSON.stringify(props.localSettings) != JSON.stringify(baseline))
    );
  });

  return (
    <>
      <Show when={props.settings.data() === undefined && loadFailed()}>
        <div class="text-danger small mb-1">Could not load settings.</div>
        <button
          class="btn btn-outline-secondary"
          disabled={props.settings.loading()}
          onClick={() => {
            props.settings.refetch();
          }}
        >
          Retry
        </button>
      </Show>
      <Show when={showActions()}>
        <button class="btn btn-success me-2" onClick={() => props.onSave()}>
          Save
        </button>
        <button
          class="btn btn-danger"
          disabled={loadFailed()}
          onClick={() => props.onReset()}
        >
          Reset
        </button>
        <Show when={loadFailed()}>
          <div class="text-danger small mt-1">
            Could not reload the saved settings from the server.
          </div>
        </Show>
      </Show>
    </>
  );
}

function createSettingsDraft(
  settings: Fetch<MaintenanceSettings>,
  defaults: MaintenanceSettings,
) {
  // Update the draft in the same flush as its baseline, while still
  // allowing edits between successful loads.
  return createStore((draft) => {
    const baseline = settings.data();
    if (baseline !== undefined) {
      Object.assign(draft, baseline);
    }
  }, defaults);
}

export function Admin() {
  // Auto archive.
  const autoArchiveSettings = createFetch(fetchAutoArchiveSettings);
  const [localAutoArchiveSettings, setLocalAutoArchiveSettings] =
    createSettingsDraft(autoArchiveSettings, defaultAutoArchiveSettings());

  // Retention by age.
  const retentionSettings = createFetch(fetchRetentionSettings);
  const [localRetentionSettings, setLocalRetentionSettings] =
    createSettingsDraft(retentionSettings, defaultRetentionSettings());

  // Retention by size.
  const retentionSizeSettings = createFetch(fetchRetentionSizeSettings);
  const [localRetentionSizeSettings, setLocalRetentionSizeSettings] =
    createSettingsDraft(retentionSizeSettings, defaultRetentionSizeSettings());

  const saveAutoArchiveSettings = async () => {
    await api.API.postJson(
      "api/admin/kv/config/config.autoarchive",
      localAutoArchiveSettings,
    );
    autoArchiveSettings.refetch();
  };

  const saveRetentionSettings = async () => {
    await api.API.postJson(
      "api/admin/kv/config/config.retention",
      localRetentionSettings,
    );
    retentionSettings.refetch();
  };

  const saveRetentionSizeSettings = async () => {
    await api.API.postJson(
      "api/admin/kv/config/config.retention.size",
      localRetentionSizeSettings,
    );
    retentionSizeSettings.refetch();
  };

  return (
    <>
      <AdminPageHeader
        title="General"
        subtitle="Server maintenance and event retention."
      />

      {/* Auto archive. */}
      <div class="row mt-2">
        <div class="col">
          <div class="card">
            <div class="card-body">
              <div class="row">
                <label class="col col-form-label">
                  <div class="form-check form-switch">
                    <input
                      class="form-check-input"
                      type="checkbox"
                      role="switch"
                      disabled={autoArchiveSettings.data() === undefined}
                      checked={localAutoArchiveSettings.enabled}
                      onChange={(e) => {
                        setLocalAutoArchiveSettings((s) => {
                          s.enabled = e.target.checked;
                        });
                      }}
                    />
                    <label class="form-check-label">
                      Auto-archive events older than:
                    </label>
                  </div>
                </label>
                <div class="col">
                  <div class="input-group">
                    <input
                      type="number"
                      class="form-control"
                      disabled={autoArchiveSettings.data() === undefined}
                      value={localAutoArchiveSettings.value}
                      onInput={(e) => {
                        setLocalAutoArchiveSettings((s) => {
                          s.value = +e.target.value;
                        });
                      }}
                      onChange={(e) => {
                        setLocalAutoArchiveSettings((s) => {
                          s.value = +e.target.value;
                        });
                      }}
                    />
                    <span class="input-group-text">Days</span>
                  </div>
                </div>
                <div class="col text-end">
                  <SettingsActions
                    settings={autoArchiveSettings}
                    localSettings={localAutoArchiveSettings}
                    onSave={saveAutoArchiveSettings}
                    onReset={() =>
                      setLocalAutoArchiveSettings((s) => {
                        Object.assign(s, autoArchiveSettings.data()!);
                      })
                    }
                  />
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Retention by age. */}
      <div class="row mt-2">
        <div class="col">
          <div class="card">
            <div class="card-body">
              <Show when={serverConfig()?.datastore === "elasticsearch"}>
                <div class="row mt-2">
                  <div class="col">
                    Warning: Do not enable if you have {distributionName()}{" "}
                    {serverConfig()?.distribution === "opensearch"
                      ? "ISM"
                      : "ILM"}{" "}
                    policies managing your indices.
                  </div>
                </div>
              </Show>
              <Show when={serverConfig()?.datastore === "sqlite"}>
                <div class="row mt-2">
                  <div class="col">
                    Warning: This setting will not be effective if age retention
                    is set in the configuration file.
                  </div>
                </div>
              </Show>
              <div class="row mt-2">
                <label class="col col-form-label">
                  <div class="form-check form-switch">
                    <input
                      class="form-check-input"
                      type="checkbox"
                      role="switch"
                      disabled={retentionSettings.data() === undefined}
                      checked={localRetentionSettings.enabled}
                      onChange={(e) => {
                        setLocalRetentionSettings((s) => {
                          s.enabled = e.target.checked;
                        });
                      }}
                    />
                    <label class="form-check-label">
                      <Show
                        when={serverConfig()?.datastore === "elasticsearch"}
                      >
                        Delete indices older than:
                      </Show>
                      <Show when={serverConfig()?.datastore === "sqlite"}>
                        Delete events older than:
                      </Show>
                    </label>
                  </div>
                </label>
                <div class="col">
                  <div class="input-group">
                    <input
                      type="number"
                      class="form-control"
                      disabled={retentionSettings.data() === undefined}
                      value={localRetentionSettings.value}
                      onInput={(e) => {
                        setLocalRetentionSettings((s) => {
                          s.value = +e.target.value;
                        });
                      }}
                      onChange={(e) => {
                        setLocalRetentionSettings((s) => {
                          s.value = +e.target.value;
                        });
                      }}
                    />
                    <span class="input-group-text">Days</span>
                  </div>
                </div>
                <div class="col text-end">
                  <SettingsActions
                    settings={retentionSettings}
                    localSettings={localRetentionSettings}
                    onSave={saveRetentionSettings}
                    onReset={() =>
                      setLocalRetentionSettings((s) => {
                        Object.assign(s, retentionSettings.data()!);
                      })
                    }
                  />
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Retention by disk size. */}
      <Show when={serverConfig()?.datastore === "sqlite"}>
        <div class="row mt-2">
          <div class="col">
            <div class="card">
              <div class="card-body">
                <div class="row mt-2">
                  <div class="col">
                    Warning: This setting will not be effective if size
                    retention is set in the configuration file.
                  </div>
                </div>
                <div class="row mt-2">
                  <label class="col col-form-label">
                    <div class="form-check form-switch">
                      <input
                        class="form-check-input"
                        type="checkbox"
                        role="switch"
                        disabled={retentionSizeSettings.data() === undefined}
                        checked={localRetentionSizeSettings.enabled}
                        onChange={(e) => {
                          setLocalRetentionSizeSettings((s) => {
                            s.enabled = e.target.checked;
                          });
                        }}
                      />
                      <label class="form-check-label">
                        Limit event database to size:
                      </label>
                    </div>
                  </label>
                  <div class="col">
                    <div class="input-group">
                      <input
                        type="number"
                        class="form-control"
                        disabled={retentionSizeSettings.data() === undefined}
                        value={localRetentionSizeSettings.value}
                        onInput={(e) => {
                          setLocalRetentionSizeSettings((s) => {
                            s.value = +e.target.value;
                          });
                        }}
                        onChange={(e) => {
                          setLocalRetentionSizeSettings((s) => {
                            s.value = +e.target.value;
                          });
                        }}
                      />
                      <span class="input-group-text">Gigabytes</span>
                    </div>
                  </div>
                  <div class="col text-end">
                    <SettingsActions
                      settings={retentionSizeSettings}
                      localSettings={localRetentionSizeSettings}
                      onSave={saveRetentionSizeSettings}
                      onReset={() =>
                        setLocalRetentionSizeSettings((s) => {
                          Object.assign(s, retentionSizeSettings.data()!);
                        })
                      }
                    />
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </Show>
    </>
  );
}
