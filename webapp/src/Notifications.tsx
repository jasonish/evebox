// SPDX-FileCopyrightText: (C) 2023 Jason Ish <jason@codemonkey.net>
// SPDX-License-Identifier: MIT

import { For } from "solid-js";
import { createSignal } from "solid-js";
import { Toast } from "./ui/Toast";

const DEFAULT_DELAY = 3000;

let notificationId = 0;

interface Notification {
  bg: string;
  id: number;
  message: string;
  delay: number;
}

const [notifications, setNotifications] = createSignal<Notification[]>([]);

export function addNotification(message: string, options?: { delay?: number }) {
  setNotifications((l: any) => [
    {
      id: notificationId++,
      message: message,
      delay: options?.delay || DEFAULT_DELAY,
    },
    ...l,
  ]);
}

export function addError(message: string, options?: { delay?: number }) {
  setNotifications((l: any) => [
    {
      id: notificationId++,
      message: message,
      delay: options?.delay || DEFAULT_DELAY,
      bg: "danger",
    },
    ...l,
  ]);
}

export function removeNotification(e: any) {
  setNotifications((l) => {
    const index = l.indexOf(e);
    if (index > -1) {
      l.splice(index, 1);
    }
    return [...l];
  });
}

export function Notifications() {
  return (
    <div class="toast-container position-fixed top-0 end-0 p-3">
      <For each={notifications()}>
        {(e) => (
          <>
            <Toast
              bg={e.bg || "info"}
              autohide
              delay={e.delay}
              onClose={() => {
                removeNotification(e);
              }}
            >
              <div class="toast-header">
                Info
                <button
                  type="button"
                  class="btn-close"
                  aria-label="Close"
                  onClick={() => removeNotification(e)}
                />
              </div>
              <div class="toast-body">{e.message}</div>
            </Toast>
          </>
        )}
      </For>
    </div>
  );
}
