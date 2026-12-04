// SPDX-FileCopyrightText: (C) 2026 Jason Ish <jason@codemonkey.net>
// SPDX-License-Identifier: MIT

import { createEffect, createSignal, on, onCleanup, Show } from "solid-js";
import type { JSX } from "@solidjs/web";

// The length of Bootstrap's .fade transition.
const FADE_MS = 150;

const DEFAULT_DELAY = 5000;

// A Bootstrap toast. It fades in when it is created or `show` turns
// true, and fades out before it is removed when `show` turns false.
// Place it in a .toast-container.
//
// With `autohide`, `onClose` is called after `delay` milliseconds. The
// toast does not hide itself: the owner removes it or turns `show`
// off, which is also what a close button should do.
export function Toast(props: {
  // Defaults to true.
  show?: boolean;
  autohide?: boolean;
  // Milliseconds, 5000 by default.
  delay?: number;
  onClose?: () => void;
  // A Bootstrap background colour name, such as "info" or "danger".
  bg?: string;
  class?: string;
  // The .toast-header and .toast-body elements.
  children?: JSX.Element;
}) {
  // "leaving" keeps the toast in the document while it fades out.
  const [phase, setPhase] = createSignal<"hidden" | "shown" | "leaving">(
    "hidden",
  );
  let leaveTimer: number | undefined;
  let closeTimer: number | undefined;

  createEffect(
    on(
      () => props.show ?? true,
      (show) => {
        window.clearTimeout(leaveTimer);
        if (show) {
          setPhase("shown");
          return;
        }
        setPhase((current) => (current === "hidden" ? current : "leaving"));
        leaveTimer = window.setTimeout(() => setPhase("hidden"), FADE_MS);
      },
    ),
  );

  createEffect(
    on(
      () =>
        props.autohide && (props.show ?? true)
          ? (props.delay ?? DEFAULT_DELAY)
          : undefined,
      (delay) => {
        window.clearTimeout(closeTimer);
        if (delay !== undefined) {
          closeTimer = window.setTimeout(() => props.onClose?.(), delay);
        }
      },
    ),
  );

  onCleanup(() => {
    window.clearTimeout(leaveTimer);
    window.clearTimeout(closeTimer);
  });

  // Bootstrap's "showing" makes a displayed toast transparent.
  const classes = () =>
    [
      "toast fade show app-fade-in-fast",
      phase() === "leaving" && "showing",
      props.bg && `bg-${props.bg}`,
      props.class,
    ]
      .filter(Boolean)
      .join(" ");

  return (
    <Show when={phase() !== "hidden"}>
      <div
        class={classes()}
        role="alert"
        aria-live="assertive"
        aria-atomic="true"
      >
        {props.children}
      </div>
    </Show>
  );
}
