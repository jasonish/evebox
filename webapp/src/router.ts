// SPDX-FileCopyrightText: (C) 2023 Jason Ish <jason@codemonkey.net>
// SPDX-License-Identifier: MIT

import {
  createRouter,
  hashHistory,
  type RouteDefinition,
  type RouteSectionProps,
} from "@solidjs/router";
import { Alerts, AlertState } from "./Alerts";
import { Login } from "./Login";
import { Settings } from "./Settings";

import { EventView } from "./EventView";
import { Events } from "./Events";
import { Live } from "./Live";
import { Stats } from "./Stats";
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
import { PcapDownload } from "./PcapDownload";
import { Admin } from "./pages/admin/Admin";
import { AdminLayout } from "./pages/admin/AdminLayout";
import { AdminFilters } from "./pages/admin/AdminFilters";
import { AdminElastic } from "./pages/admin/AdminElastic";
import { AdminSqlite } from "./pages/admin/AdminSqlite";
import { AdminAgents } from "./pages/admin/AdminAgents";

import type { Component } from "solid-js";

export function buildRouter(
  AuthenticationRequired: Component<RouteSectionProps>,
  RedirectToIndex: Component,
) {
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

  return createRouter({ routes, history: hashHistory() });
}
