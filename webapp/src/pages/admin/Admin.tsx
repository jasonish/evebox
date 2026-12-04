// SPDX-FileCopyrightText: (C) 2024 Jason Ish <jason@codemonkey.net>
// SPDX-License-Identifier: MIT

import { createStore, Show, createEffect, createMemo } from "solid-js";
import * as api from "../../api";

import { createFetch } from "../../ui/createFetch";
import { distributionName, serverConfig } from "../../config";
import { AdminPageHeader } from "./AdminLayout";

interface AutoArchiveSettings {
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

async function fetchAutoArchiveSettings(): Promise<AutoArchiveSettings> {
  const json = await fetchSettingsConfig();
  const config = json["config.autoarchive"];
  if (config) {
    return config;
  } else {
    return defaultAutoArchiveSettings();
  }
}

function defaultAutoArchiveSettings(): AutoArchiveSettings {
  return {
    enabled: false,
    value: 7,
  };
}

interface RetentionSettings {
  enabled: boolean;
  value: number;
}

async function fetchRetentionSettings(): Promise<AutoArchiveSettings> {
  const json = await fetchSettingsConfig();
  const config = json["config.retention"];
  if (config) {
    return config;
  } else {
    return defaultRetentionSettings();
  }
}

async function fetchRetentionSizeSettings(): Promise<AutoArchiveSettings> {
  const json = await fetchSettingsConfig();
  const config = json["config.retention.size"];
  if (config) {
    return config;
  } else {
    return defaultRetentionSizeSettings();
  }
}

function defaultRetentionSettings(): RetentionSettings {
  return {
    enabled: false,
    value: 365,
  };
}

function defaultRetentionSizeSettings(): RetentionSettings {
  return {
    enabled: false,
    value: 20,
  };
}

function SettingsActions(props: {
  reloadFailed: boolean;
  onSave: () => void;
  onReset: () => void;
}) {
  return (
    <>
      <button class="btn btn-success me-2" onClick={() => props.onSave()}>
        Save
      </button>
      <button
        class="btn btn-danger"
        disabled={props.reloadFailed}
        onClick={() => props.onReset()}
      >
        Reset
      </button>
      <Show when={props.reloadFailed}>
        <div class="text-danger small mt-1">
          Could not reload the saved settings from the server.
        </div>
      </Show>
    </>
  );
}

export function Admin() {
  // Auto archive.
  const autoArchiveSettings = createFetch(fetchAutoArchiveSettings);
  const [localAutoArchiveSettings, setLocalAutoArchiveSettings] =
    createStore<AutoArchiveSettings>(defaultAutoArchiveSettings());

  // Retention by age.
  const retentionSettings = createFetch(fetchRetentionSettings);
  const [localRetentionSettings, setLocalRetentionSettings] =
    createStore<RetentionSettings>(defaultRetentionSettings());

  // Retention by size.
  const retentionSizeSettings = createFetch(fetchRetentionSizeSettings);
  const [localRetentionSizeSettings, setLocalRetentionSizeSettings] =
    createStore<RetentionSettings>(defaultRetentionSizeSettings());

  createEffect(autoArchiveSettings.data, (settings) => {
    if (settings) {
      setLocalAutoArchiveSettings((s) => {
        Object.assign(s, settings);
      });
    }
  });

  createEffect(retentionSettings.data, (settings) => {
    if (settings) {
      setLocalRetentionSettings((s) => {
        Object.assign(s, settings);
      });
    }
  });

  createEffect(retentionSizeSettings.data, (settings) => {
    if (settings) {
      setLocalRetentionSizeSettings((s) => {
        Object.assign(s, settings);
      });
    }
  });

  const archiveSettingsModified = createMemo(() => {
    return (
      autoArchiveSettings.error() !== undefined ||
      JSON.stringify(localAutoArchiveSettings) !=
        JSON.stringify(autoArchiveSettings.data())
    );
  });

  const retentionSettingsModified = createMemo(() => {
    return (
      retentionSettings.error() !== undefined ||
      JSON.stringify(localRetentionSettings) !=
        JSON.stringify(retentionSettings.data())
    );
  });

  const retentionSizeSettingsModified = createMemo(() => {
    return (
      retentionSizeSettings.error() !== undefined ||
      JSON.stringify(localRetentionSizeSettings) !=
        JSON.stringify(retentionSizeSettings.data())
    );
  });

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
                  <Show when={archiveSettingsModified()}>
                    <SettingsActions
                      reloadFailed={autoArchiveSettings.error() !== undefined}
                      onSave={saveAutoArchiveSettings}
                      onReset={() =>
                        setLocalAutoArchiveSettings((s) => {
                          Object.assign(s, autoArchiveSettings.data()!);
                        })
                      }
                    />
                  </Show>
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
                  <Show when={retentionSettingsModified()}>
                    <SettingsActions
                      reloadFailed={retentionSettings.error() !== undefined}
                      onSave={saveRetentionSettings}
                      onReset={() =>
                        setLocalRetentionSettings((s) => {
                          Object.assign(s, retentionSettings.data()!);
                        })
                      }
                    />
                  </Show>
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
                    <Show when={retentionSizeSettingsModified()}>
                      <SettingsActions
                        reloadFailed={
                          retentionSizeSettings.error() !== undefined
                        }
                        onSave={saveRetentionSizeSettings}
                        onReset={() =>
                          setLocalRetentionSizeSettings((s) => {
                            Object.assign(s, retentionSizeSettings.data()!);
                          })
                        }
                      />
                    </Show>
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
