// SPDX-FileCopyrightText: (C) 2023 Jason Ish <jason@codemonkey.net>
// SPDX-License-Identifier: MIT

import { Link } from "../ui/Link";

export function SearchLink(props: {
  children?: any;
  field?: string;
  value: any;
  class?: string;
  // Such as "_blank" to open in a new tab.
  target?: string;
}) {
  if (props.value === undefined) {
    return <></>;
  }

  let q;
  switch (typeof props.value) {
    case "number":
    case "boolean":
      q = encodeURIComponent(
        `${props.field ? props.field + ":" : ""}${props.value}`,
      );
      break;
    default:
      let value;
      try {
        value = props.value.replaceAll('"', '\\"');
      } catch (_err) {
        console.log(`Failed to escape ${props.value}`);
      }
      q = encodeURIComponent(
        `${props.field ? props.field + ":" : ""}"${value}"`,
      );
      break;
  }
  return (
    <Link href={`/events?q=${q}`} class={props.class} target={props.target}>
      {props.children ?? String(props.value)}
    </Link>
  );
}

export function RawSearchLink(props: { children: any; q: string }) {
  return (
    <Link href={`/events?q=${encodeURIComponent(props.q)}`}>
      {props.children}
    </Link>
  );
}
