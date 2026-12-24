// SPDX-FileCopyrightText: (C) 2026 Jason Ish <jason@codemonkey.net>
// SPDX-License-Identifier: MIT

import type { EventSource } from "./types";

// Look up a dotted path such as "alert.signature_id" in an event.
function getField(source: EventSource, path: string): unknown {
  let node: any = source;
  for (const part of path.split(".")) {
    if (node === null || typeof node !== "object" || !Object.hasOwn(node, part))
      return undefined;
    node = node[part];
  }
  return node;
}

// Expand the {{field}} placeholders of an event service URL template,
// where {{raw}} is the whole event as JSON. Values are URL encoded, as
// they come from network traffic. A field the event does not have
// expands to an empty string.
export function expandServiceUrl(template: string, source: EventSource) {
  return template.replace(/{{(.*?)}}/g, (_match, name: string) => {
    const path = name.trim();
    const value = path === "raw" ? source : getField(source, path);
    if (value === undefined || value === null) {
      return "";
    }
    return encodeURIComponent(
      typeof value === "object" ? JSON.stringify(value) : String(value),
    );
  });
}
