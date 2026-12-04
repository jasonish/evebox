// SPDX-FileCopyrightText: (C) 2026 Jason Ish <jason@codemonkey.net>
// SPDX-License-Identifier: MIT

import type { JSX } from "@solidjs/web";
import { useLocation } from "@solidjs/router";

// An absolute or protocol-relative URL, which is not an application
// route.
const HAS_SCHEME = /^(?:[a-z0-9]+:)?\/\//i;

// The href of an application route under hash routing: "/inbox" becomes
// "#/inbox". The path must start with "/" and may carry a query
// string. An absolute URL is returned unchanged.
export function hashHref(path: string): string {
  return HAS_SCHEME.test(path) ? path : `#${path}`;
}

// A link to an application route, given as a path such as
// "/events?q=dns". The anchor carries the real "#/..." href, so the
// browser can open it in a new tab. All other anchor attributes pass
// through.
export function Link(
  props: Omit<JSX.AnchorHTMLAttributes<HTMLAnchorElement>, "href"> & {
    href: string;
  },
) {
  return <a {...props} href={hashHref(props.href)} />;
}

// The router's own path normalisation: no leading or repeated trailing
// slashes, then a single leading slash.
function normalizePath(path: string): string {
  const trimmed = path.replace(/^\/+|(\/)\/+$/g, "$1");
  return trimmed ? `/${trimmed}` : "";
}

// A Link that adds the "active" class while the current route is the
// link's route or below it, or only the route itself with `end`. An
// exact match also sets aria-current="page".
export function NavLink(props: {
  href: string;
  class?: string;
  end?: boolean;
  children?: JSX.Element;
}) {
  const location = useLocation();

  const path = () =>
    normalizePath(props.href.split(/[?#]/, 1)[0]).toLowerCase();
  const current = () =>
    decodeURI(normalizePath(location.pathname).toLowerCase());
  const exact = () => path() === current();
  const active = () =>
    exact() || (!props.end && current().startsWith(`${path()}/`));
  const classes = () =>
    [props.class, active() && "active"].filter(Boolean).join(" ");

  return (
    <a
      href={hashHref(props.href)}
      class={classes()}
      aria-current={exact() ? "page" : undefined}
    >
      {props.children}
    </a>
  );
}
