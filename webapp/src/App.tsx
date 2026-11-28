// SPDX-FileCopyrightText: (C) 2023 Jason Ish <jason@codemonkey.net>
// SPDX-License-Identifier: MIT

import {
  Navigate,
  Route,
  HashRouter,
  useLocation,
  useNavigate,
} from "@solidjs/router";
import { createEffect, createSignal, onCleanup, onMount } from "solid-js";
import { Transition } from "solid-transition-group";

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
import { TopView } from "./TopView";
import { IS_AUTHENTICATED, SET_IS_AUTHENTICATED } from "./global";
import { PcapDownload } from "./PcapDownload";
import { Admin } from "./pages/admin/Admin";
import { AdminLayout } from "./pages/admin/AdminLayout";
import { AdminFilters } from "./pages/admin/AdminFilters";
import { AdminElastic } from "./pages/admin/AdminElastic";
import { AdminSqlite } from "./pages/admin/AdminSqlite";
import { AdminAgents } from "./pages/admin/AdminAgents";

export function AppRouter() {
  return (
    <HashRouter root={App}>
      <Route path={"/"} component={AuthenticationRequired}>
        <Route path={"/"} component={RedirectToIndex} />

        <Route path={"inbox"} component={AlertState}>
          <Route path={"/"} component={Alerts} />
          <Route path={":id"} component={EventView} />
        </Route>

        <Route path={"alerts"} component={AlertState}>
          <Route path={"/"} component={Alerts} />
          <Route path={":id"} component={EventView} />
        </Route>

        <Route path={"escalated"} component={AlertState}>
          <Route path={"/"} component={Alerts} />
          <Route path={":id"} component={EventView} />
        </Route>

        <Route path={"events"} component={Events} />
        <Route path={"live"} component={Live} />
        <Route path={"top"} component={TopView} />
        <Route path={"event/:id"} component={EventView} />
        <Route path={"pcap"} component={PcapDownload} />
        <Route path={"settings"} component={Settings} />
        <Route path={"dashboards/overview"} component={Overview} />
        <Route path={"dashboards/alerts"} component={AlertsDashboard} />
        <Route path={"dashboards/dhcp"} component={DHCP} />
        <Route path={"dashboards/dns"} component={DnsDashboard} />
        <Route path={"dashboards/tls"} component={TlsDashboard} />
        <Route path={"dashboards/http"} component={HttpDashboard} />
        <Route path={"dashboards/ssh"} component={SshDashboard} />
        <Route path={"dashboards/anomalies"} component={AnomaliesDashboard} />
        <Route path={"dashboards/address/:address"} component={Address} />
        <Route path={"stats"} component={Stats} />

        <Route path="admin" component={AdminLayout}>
          <Route path="/" component={Admin} />
          <Route path="filters" component={AdminFilters} />
          <Route path="elastic" component={AdminElastic} />
          <Route path="sqlite" component={AdminSqlite} />
          <Route path="agents" component={AdminAgents} />
        </Route>

        <Route path="*" component={RedirectToIndex} />
      </Route>
      <Route path={"/login"} component={Login} />
    </HashRouter>
  );
}

function App(props: any) {
  return <>{props.children}</>;
}

function RedirectToIndex() {
  const href = serverConfig()?.mode === "oneshot" ? "/events" : "/inbox";
  return <Navigate href={href} />;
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

  createEffect(() => {
    if (!IS_AUTHENTICATED() && mounted) {
      console.log(
        "App is mounted but not authenticated, redirecting to login.",
      );
      navigate(
        `/login?redirectTo=${encodeURIComponent(
          location.pathname + "?" + location.search,
        )}`,
      );
    }
  });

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
    <>
      <Transition name={"fade"}>{loading() && <Loader />}</Transition>
      <Transition name={"fade"}>
        {!loading() && (
          <div>
            <Notifications />
            {props.children}
          </div>
        )}
      </Transition>
    </>
  );
}
