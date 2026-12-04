// SPDX-FileCopyrightText: (C) 2023 Jason Ish <jason@codemonkey.net>
// SPDX-License-Identifier: MIT

import { createEffect, createSignal, For, Show } from "solid-js";
import { API } from "../api";
import { serverConfig } from "../config";

type SensorSelectProps = {
  selected: string | undefined;
  onchange: (value: string | undefined) => void;
};

export function SensorSelect(props: SensorSelectProps) {
  return (
    <Show when={serverConfig()?.mode !== "oneshot"}>
      <SensorSelectControl
        selected={props.selected}
        onchange={(value) => props.onchange(value)}
      />
    </Show>
  );
}

function SensorSelectControl(props: SensorSelectProps) {
  const [sensors, setSensors] = createSignal<string[]>([]);
  const [loading, setLoading] = createSignal(true);

  // Fetch the available sensors once per mount, not when selection changes.
  createEffect(
    () => [] as const,
    () => {
      API.getSensors()
        .then((response) => {
          setSensors(response.data);
        })
        .finally(() => {
          setLoading(false);
        });
    },
  );
  function setSensor(event: any) {
    let sensor = event.currentTarget.value;
    if (sensor === "") {
      props.onchange(undefined);
    } else {
      props.onchange(sensor);
    }
  }

  return (
    <div class="input-group">
      <label class="input-group-text">Sensor</label>
      <Show
        when={!loading()}
        fallback={
          <button type="button" class="btn btn-outline-secondary" disabled>
            {"Loading "}
            <span
              class="spinner-grow spinner-grow-sm"
              role="status"
              aria-hidden="true"
            />
          </button>
        }
      >
        <select class="form-select" onChange={setSensor}>
          <option value={""}>All</option>
          <For each={sensors()}>
            {(sensor) => (
              <option value={sensor} selected={sensor == props.selected}>
                {sensor}
              </option>
            )}
          </For>
        </select>
      </Show>
    </div>
  );
}
