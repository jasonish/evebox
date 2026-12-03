// SPDX-FileCopyrightText: (C) 2023 Jason Ish <jason@codemonkey.net>
// SPDX-License-Identifier: MIT

import {
  HashRouter,
  type RouteDefinition,
  useLocation,
  useNavigate,
} from "@solidjs/router";
import {
  createEffect,
  createSignal,
  on,
  onCleanup,
  onMount,
  Show,
} from "solid-js";

import * as API from "./api";
import { Alerts, AlertState } from "./Alerts";
import { Loader } from "./Loader";
import { Login } from "./Login";
import { Settings } from "./Settings";

import { EventView } from "./EventView";
import { Notifications } from "./Notifications";
import { Events } from "./Events";
import { Live } from "./Live";
import { Stats } from "./Stats";
import { serverConfig, serverConfigSet } from "./config";
import { Address } from "./dashboards/Address";
import { AlertsDashboard } from "./dashboards/Alerts";
import { Overview } from "./dashboards/Overview";
import { DHCP } from "./dashboards/DHCP";
import { DnsDashboard } from "./dashboards/DNS";
import { TlsDashboard } from "./dashboards/TLS";
import { HttpDashboard } from "./dashboards/HTTP";
import { SshDashboard } from "./dashboards/SSH";
import { AnomaliesDashboard } from "./dashboards/Anomalies";
import { initializeTimeRange } from "./Top";
import { TopView } from "./TopView";
import { IS_AUTHENTICATED, SET_IS_AUTHENTICATED } from "./global";
import { PcapDownload } from "./PcapDownload";
import { Admin } from "./pages/admin/Admin";
import { AdminLayout } from "./pages/admin/AdminLayout";
import { AdminFilters } from "./pages/admin/AdminFilters";
import { AdminElastic } from "./pages/admin/AdminElastic";
import { AdminSqlite } from "./pages/admin/AdminSqlite";
import { AdminAgents } from "./pages/admin/AdminAgents";

const routes: RouteDefinition[] = [
  {
    path: "/",
    component: AuthenticationRequired,
    children: [
      { path: "/", component: RedirectToIndex },
      {
        path: "inbox",
        component: AlertState,
        children: [
          { path: "/", component: Alerts },
          { path: ":id", component: EventView },
        ],
      },
      {
        path: "alerts",
        component: AlertState,
        children: [
          { path: "/", component: Alerts },
          { path: ":id", component: EventView },
        ],
      },
      {
        path: "escalated",
        component: AlertState,
        children: [
          { path: "/", component: Alerts },
          { path: ":id", component: EventView },
        ],
      },
      { path: "events", component: Events },
      { path: "live", component: Live },
      { path: "top", component: TopView },
      { path: "event/:id", component: EventView },
      { path: "pcap", component: PcapDownload },
      { path: "settings", component: Settings },
      { path: "dashboards/overview", component: Overview },
      { path: "dashboards/alerts", component: AlertsDashboard },
      { path: "dashboards/dhcp", component: DHCP },
      { path: "dashboards/dns", component: DnsDashboard },
      { path: "dashboards/tls", component: TlsDashboard },
      { path: "dashboards/http", component: HttpDashboard },
      { path: "dashboards/ssh", component: SshDashboard },
      { path: "dashboards/anomalies", component: AnomaliesDashboard },
      { path: "dashboards/address/:address", component: Address },
      { path: "stats", component: Stats },
      {
        path: "admin",
        component: AdminLayout,
        children: [
          { path: "/", component: Admin },
          { path: "filters", component: AdminFilters },
          { path: "elastic", component: AdminElastic },
          { path: "sqlite", component: AdminSqlite },
          { path: "agents", component: AdminAgents },
        ],
      },
      { path: "*", component: RedirectToIndex },
    ],
  },
  { path: "/login", component: Login },
];

export function AppRouter() {
  return <HashRouter root={App}>{routes}</HashRouter>;
}

function App(props: any) {
  return <>{props.children}</>;
}

function RedirectToIndex() {
  const navigate = useNavigate();
  const href = serverConfig()?.mode === "oneshot" ? "/events" : "/inbox";
  navigate(href, { replace: true });
  return null;
}

function AuthenticationRequired(props: any) {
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
