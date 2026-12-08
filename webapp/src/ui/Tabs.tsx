// SPDX-FileCopyrightText: (C) 2026 Jason Ish <jason@codemonkey.net>
// SPDX-License-Identifier: MIT

import {
  children,
  createMemo,
  createSignal,
  createUniqueId,
  For,
} from "solid-js";
import type { JSX } from "@solidjs/web";

export interface TabProps {
  eventKey: string;
  title: JSX.Element;
  children?: JSX.Element;
}

// Describes one tab to the enclosing <Tabs>, which renders both the tab
// button and the pane. It renders nothing on its own.
export function Tab(props: TabProps): JSX.Element {
  return props as unknown as JSX.Element;
}

// Whether a resolved child is what <Tab> returned.
function isTab(child: unknown): child is TabProps {
  return typeof child === "object" && child !== null && "eventKey" in child;
}

const KEY_STEPS: { [key: string]: number } = {
  ArrowLeft: -1,
  ArrowUp: -1,
  ArrowRight: 1,
  ArrowDown: 1,
};

// Bootstrap tabs: a .nav-tabs list followed by the .tab-content panes.
// Every pane stays mounted; only the active one is displayed.
//
// The children must be <Tab> elements, directly or through <For> and
// <Show>. Anything else among them is ignored, such as what a <Show>
// that is off or `condition && <Tab />` leaves behind. Pass `activeKey`
// and `onSelect` to control the selection, or leave `activeKey` out to
// let the component keep it, starting from `defaultActiveKey` or the
// first tab.
export function Tabs(props: {
  activeKey?: string;
  defaultActiveKey?: string;
  onSelect?: (key: string) => void;
  children?: JSX.Element;
}) {
  const id = createUniqueId();
  const resolved = children(() => props.children);
  const tabs = createMemo(() =>
    (resolved.toArray() as unknown[]).filter(isTab),
  );
  // The user's choice, used when `activeKey` is not given.
  const [selected, setSelected] = createSignal<string>();

  // A key that no tab has is skipped: the tabs can change under the
  // user's choice, and one of them must stay active.
  const activeKey = () => {
    const keys = tabs().map((tab) => tab.eventKey);
    return (
      props.activeKey ??
      [selected(), props.defaultActiveKey].find(
        (key) => key !== undefined && keys.includes(key),
      ) ??
      keys[0]
    );
  };
  const isActive = (tab: TabProps) => activeKey() === tab.eventKey;
  const tabId = (key: string) => `${id}-tab-${key}`;
  const paneId = (key: string) => `${id}-pane-${key}`;

  const select = (key: string) => {
    setSelected(key);
    props.onSelect?.(key);
  };

  // The arrow keys move between the tabs, wrapping at the ends. Only
  // the active tab is in the tab order.
  const onKeyDown = (event: KeyboardEvent) => {
    const step = KEY_STEPS[event.key];
    const keys = tabs().map((tab) => tab.eventKey);
    if (!step || keys.length === 0) {
      return;
    }
    const current = keys.indexOf(activeKey() ?? "");
    const next = keys[(current + step + keys.length) % keys.length];
    event.preventDefault();
    select(next);
    document.getElementById(tabId(next))?.focus();
  };

  return (
    <>
      <ul class="nav nav-tabs" role="tablist" onKeyDown={onKeyDown}>
        <For each={tabs()}>
          {(tab) => (
            <li class="nav-item" role="presentation">
              <button
                type="button"
                role="tab"
                id={tabId(tab.eventKey)}
                class={isActive(tab) ? "nav-link active" : "nav-link"}
                aria-controls={paneId(tab.eventKey)}
                aria-selected={isActive(tab) ? "true" : undefined}
                tabindex={isActive(tab) ? undefined : -1}
                onClick={() => select(tab.eventKey)}
              >
                {tab.title}
              </button>
            </li>
          )}
        </For>
      </ul>
      <div class="tab-content">
        <For each={tabs()}>
          {(tab) => (
            <div
              role="tabpanel"
              id={paneId(tab.eventKey)}
              class={isActive(tab) ? "tab-pane active" : "tab-pane"}
              aria-labelledby={tabId(tab.eventKey)}
            >
              {tab.children}
            </div>
          )}
        </For>
      </div>
    </>
  );
}
