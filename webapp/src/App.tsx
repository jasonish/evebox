// SPDX-FileCopyrightText: (C) 2023 Jason Ish <jason@codemonkey.net>
// SPDX-License-Identifier: MIT

import {
  useLocation,
  useNavigate,
  type RouteSectionProps,
} from "@solidjs/router";
import {
  createEffect,
  createSignal,
  Loading,
  on,
  onCleanup,
  onMount,
  Show,
} from "solid-js";

import * as API from "./api";
import { serverConfig, serverConfigSet } from "./config";
import { IS_AUTHENTICATED, SET_IS_AUTHENTICATED } from "./global";
import { Loader } from "./Loader";
import { Notifications } from "./Notifications";
import { buildRouter } from "./router";
import { initializeTimeRange } from "./Top";

const Router = buildRouter(AuthenticationRequired, RedirectToIndex);

export function AppRouter() {
  return (
    <Router>
      {(props) => <Loading fallback={<Loader />}>{props.children}</Loading>}
    </Router>
  );
}

function RedirectToIndex() {
  const navigate = useNavigate();
  const href = serverConfig()?.mode === "oneshot" ? "/events" : "/inbox";
  navigate(href, { replace: true });
  return null;
}

function AuthenticationRequired(props: RouteSectionProps) {
  const [loading, setLoading] = createSignal(true);
  const navigate = useNavigate();
  const location = useLocation();
  let mounted = false;
  let configRefresh: number | undefined;

  onCleanup(() => {
    mounted = false;
    if (configRefresh !== undefined) {
      window.clearInterval(configRefresh);
    }
  });

  createEffect(
    on(IS_AUTHENTICATED, (authenticated) => {
      // The mounted flag guards the callback; it is not an auth change.
      if (!authenticated && mounted) {
        console.log(
          "App is mounted but not authenticated, redirecting to login.",
        );
        navigate(
          `/login?redirectTo=${encodeURIComponent(
            location.pathname + "?" + location.search,
          )}`,
        );
      }
    }),
  );

  onMount(() => {
    console.log("Wrapper.onMount: checking user");
    API.getUser()
      .then((user: any) => {
        console.log(`Hello ${user.username}`);
        console.log(user);
        if (!user.anonymous) {
          SET_IS_AUTHENTICATED(true);
        }
        API.getConfig().then((config) => {
          if (!mounted) return;
          console.log("Got server config:");
          console.log(config);
          initializeTimeRange(config);
          serverConfigSet(config);
          setLoading(false);
          // Agent-backed PCAP capability can change without a server restart.
          // Refresh the reactive config so navigation and event controls track
          // agents connecting, disconnecting, or being reaped as unresponsive.
          configRefresh = window.setInterval(() => {
            API.getConfig()
              .then((config) => {
                if (mounted) serverConfigSet(config);
              })
              .catch((error: any) => {
                console.debug(`Failed to refresh server config: ${error}`);
              });
          }, 5_000);
        });
      })
      .catch((error: any) => {
        console.log(`Failed to get user: ${error}`);
        navigate(
          `/login?redirectTo=${encodeURIComponent(
            location.pathname + "?" + location.search,
          )}`,
        );
      });
    mounted = true;
  });

  return (
    <Show when={!loading()} fallback={<Loader />}>
      <div class="app-fade-in">
        <Notifications />
        {props.children}
      </div>
    </Show>
  );
}
