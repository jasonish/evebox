// SPDX-FileCopyrightText: (C) 2023 Jason Ish <jason@codemonkey.net>
// SPDX-License-Identifier: MIT

import { createMemo, Show } from "solid-js";
import { Link } from "../ui/Link";

export function SearchLink(props: {
  children?: any;
  field?: string;
  value: any;
  class?: string;
  // Such as "_blank" to open in a new tab.
  target?: string;
}) {
  const href = createMemo(() => {
    const value = props.value;
    if (value === undefined) return;

    const field = props.field ? props.field + ":" : "";
    let term;
    if (typeof value === "number" || typeof value === "boolean") {
      term = value;
    } else {
      let escaped;
      try {
        escaped = value.replaceAll('"', '\\"');
      } catch {
        console.log(`Failed to escape ${value}`);
      }
      term = `"${escaped}"`;
    }
    return `/events?q=${encodeURIComponent(`${field}${term}`)}`;
  });

  return (
    <Show when={href()}>
      {(link) => (
        <Link href={link()} class={props.class} target={props.target}>
          {props.children ?? String(props.value)}
        </Link>
      )}
    </Show>
  );
}

export function RawSearchLink(props: { children: any; q: string }) {
  return (
    <Link href={`/events?q=${encodeURIComponent(props.q)}`}>
      {props.children}
    </Link>
  );
}
