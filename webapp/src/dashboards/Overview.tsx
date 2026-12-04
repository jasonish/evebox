// SPDX-FileCopyrightText: (C) 2023 Jason Ish <jason@codemonkey.net>
// SPDX-License-Identifier: MIT

import {
  createEffect,
  createSignal,
  createUniqueId,
  onCleanup,
  Show,
  createStore,
} from "solid-js";
import { API, AggRequest, AggResponseRow, fetchAgg } from "../api";
import { TIME_RANGE, Top } from "../Top";
import { Chart, ChartConfiguration } from "chart.js";
import { RefreshButton } from "../common/RefreshButton";
import { useSearchParams } from "@solidjs/router";
import { SensorSelect } from "../common/SensorSelect";
import { Colors } from "../common/colors";
import { getChartCanvasElement, loadingTracker } from "../util";

import { CountValueDataTable } from "../components/CountValueDataTable";
import { StatCard } from "../components/StatCard";
import dayjs from "dayjs";
import { formatSuffix } from "./common";

interface AggResults {
  loading: boolean;
  rows: any[];
  timestamp: Date | null;
}

function defaultAggResults(): AggResults {
  return {
    loading: false,
    rows: [],
    timestamp: null,
  };
}

interface Stats {
  events: number | null;
  alerts: number | null;
  eventTypes: number | null;
  sensors: number | null;
  sensorsCapped: boolean;
}

function defaultStats(): Stats {
  return {
    events: null,
    alerts: null,
    eventTypes: null,
    sensors: null,
    sensorsCapped: false,
  };
}

// The distinct sensor count is exact until this aggregation row limit
// is hit, then shown as a lower bound.
const SENSOR_LIMIT = 100;

export function Overview() {
  const sse = API.createSseGroup();
  const [loading, setLoading] = createSignal(0);
  let histogram: any = undefined;
  let hiddenTypes: { [key: string]: boolean } = {
    anomaly: true,
    stats: true,
    netflow: true,
  };

  const [searchParams, setSearchParams] = useSearchParams<{
    sensor?: string;
    q?: string;
    exclude_archived?: string;
  }>();

  const excludeArchived = () => searchParams.exclude_archived === "true";

  const [stats, setStats] = createStore<Stats>(defaultStats());

  const [topAlerts, setTopAlerts] =
    createStore<AggResults>(defaultAggResults());

  const [topDnsRequests, setTopDnsRequests] =
    createStore<AggResults>(defaultAggResults());

  const [topTlsSni, setTopTlsSni] =
    createStore<AggResults>(defaultAggResults());

  const [topQuicSni, setTopQuicSni] =
    createStore<AggResults>(defaultAggResults());

  const [topSourceIp, setTopSourceIp] =
    createStore<AggResults>(defaultAggResults());

  const [topDestIp, setTopDestIp] =
    createStore<AggResults>(defaultAggResults());

  const [topSourcePort, setTopSourcePort] =
    createStore<AggResults>(defaultAggResults());

  const [topDestPort, setTopDestPort] =
    createStore<AggResults>(defaultAggResults());

  const [eventsOverTimeLoading, setEventsOverTimeLoading] = createSignal(0);

  const [protocols, setProtocols] = createStore<{
    loading: boolean;
    data: AggResponseRow[];
  }>({
    loading: false,
    data: [],
  });
  let protocolsPieChartRef;

  function initChart() {
    if (histogram) {
      histogram.destroy();
    }
    buildChart();
  }

  // Histogram responses check this generation's signal before applying.
  onCleanup(sse.cancelAllSse);

  const refreshInputs = () =>
    [
      TIME_RANGE(),
      searchParams.sensor,
      searchParams.q,
      excludeArchived(),
    ] as const;
  createEffect(refreshInputs, refresh);

  function refresh(
    [timeRange, sensor, query, archived] = refreshInputs(),
  ): void {
    const signal = sse.nextGeneration();

    // The user's query comes first, then the sensor and archived
    // filters. Each panel appends its own event type restriction.
    const parts = [query];
    if (sensor) {
      parts.push(`host:${sensor}`);
    }
    if (archived) {
      parts.push("-is:archived");
    }
    const q = parts.filter((p) => p && p.trim() !== "").join(" ");

    // Stat cards. The event type aggregation provides the total, the
    // alert count, and the distinct types seen.
    setStats((s) => {
      Object.assign(s, defaultStats());
    });
    loadingTracker(setLoading, async () => {
      const request = {
        order: "desc" as const,
        time_range: timeRange,
        q: q.trim() === "" ? undefined : q,
      };
      const [types, sensors] = await Promise.all([
        fetchAgg({ ...request, size: 100, field: "event_type" }),
        fetchAgg({ ...request, size: SENSOR_LIMIT, field: "host" }),
      ]);
      setStats((s) => {
        s.events = types.rows.reduce((acc, row) => acc + row.count, 0);
        s.alerts = types.rows.find((row) => row.key === "alert")?.count || 0;
        s.eventTypes = types.rows.length;
        s.sensors = sensors.rows.length;
        s.sensorsCapped = sensors.rows.length >= SENSOR_LIMIT;
      });
    });

    loadingTracker(setLoading, async () => {
      let request: AggRequest = {
        field: "alert.signature",
        size: 10,
        order: "desc",
        time_range: timeRange,
        q: q + " event_type:alert",
      };

      setTopAlerts((s) => {
        s.loading = true;
      });

      return API.getSseAgg(request, signal, (data) => {
        if (data === null) {
          setTopAlerts((s) => {
            s.loading = false;
          });
        } else {
          setTopAlerts((s) => {
            s.timestamp = dayjs(data.earliest_ts).toDate();
          });
          setTopAlerts((s) => {
            s.rows = data.rows;
          });
        }
      });
    });

    loadingTracker(setLoading, async () => {
      let request: AggRequest = {
        field: "dns.rrname",
        size: 10,
        order: "desc",
        time_range: timeRange,
        q: q + " event_type:dns dns.type:query",
      };

      setTopDnsRequests((s) => {
        s.loading = true;
      });

      return API.getSseAgg(request, signal, (data) => {
        if (data === null) {
          setTopDnsRequests((s) => {
            s.loading = false;
          });
        } else {
          setTopDnsRequests((s) => {
            s.timestamp = dayjs(data.earliest_ts).toDate();
          });
          setTopDnsRequests((s) => {
            s.rows = data.rows;
          });
        }
      });
    });

    loadingTracker(setLoading, async () => {
      let request: AggRequest = {
        field: "proto",
        size: 10,
        time_range: timeRange,

        // Limit to flow types to get an accurate count, otherwise
        // we'll get duplicate counts from different event types.
        q: q + " event_type:flow",
      };

      setProtocols((s) => {
        s.loading = true;
      });
      setProtocols((s) => {
        s.data = [];
      });

      // This only tracks whether this stream has populated the chart. Do not
      // use the reactive chart data as request bookkeeping.
      let hasProtocolRows = false;
      return API.getSseAgg(request, signal, (data) => {
        if (data) {
          if (!hasProtocolRows) {
            hasProtocolRows = data.rows.length > 0;
            console.log("SSE request for flow protos: first response");
            setProtocols((s) => {
              s.data = data.rows;
            });
          } else {
            console.log("SSE request for flow protos: subsequent response");
            let labels = data.rows.map((e: any) => e.key);
            let dataset = data.rows.map((e: any) => e.count);
            let chart: any = Chart.getChart(protocolsPieChartRef!);
            chart.data.labels = labels;
            chart.data.datasets[0].data = dataset;
            chart.data.datasets[0].backgroundColor = dataset.map(
              (_: unknown, i: number) => Colors[i % Colors.length],
            );
            chart.data.datasets[0].borderColor = dataset.map(
              (_: unknown, i: number) => Colors[i % Colors.length],
            );
            chart.update();
          }
        } else {
          setProtocols((s) => {
            s.loading = false;
          });
        }
      });
    });

    // TLS SNI.
    loadingTracker(setLoading, async () => {
      let request: AggRequest = {
        field: "tls.sni",
        size: 10,
        time_range: timeRange,
        q: q + " event_type:tls",
      };

      setTopTlsSni((s) => {
        s.loading = true;
      });

      return API.getSseAgg(request, signal, (data) => {
        if (data) {
          setTopTlsSni((s) => {
            s.timestamp = dayjs(data.earliest_ts).toDate();
          });
          setTopTlsSni((s) => {
            s.rows = data.rows;
          });
        } else {
          setTopTlsSni((s) => {
            s.loading = false;
          });
        }
      });
    });

    // Quic SNI.
    loadingTracker(setLoading, async () => {
      let request: AggRequest = {
        field: "quic.sni",
        size: 10,
        time_range: timeRange,
        q: q + " event_type:quic",
      };
      setTopQuicSni((s) => {
        s.loading = true;
      });

      return API.getSseAgg(request, signal, (data) => {
        if (data) {
          setTopQuicSni((s) => {
            s.timestamp = dayjs(data.earliest_ts).toDate();
          });
          setTopQuicSni((s) => {
            s.rows = data.rows;
          });
        } else {
          setTopQuicSni((s) => {
            s.loading = false;
          });
        }
      });
    });

    // Top Source IP.
    loadingTracker(setLoading, async () => {
      let request: AggRequest = {
        field: "src_ip",
        size: 10,
        time_range: timeRange,
        q: q + " event_type:flow",
      };
      setTopSourceIp((s) => {
        s.loading = true;
      });

      return API.getSseAgg(request, signal, (data) => {
        if (data) {
          setTopSourceIp((s) => {
            s.timestamp = dayjs(data.earliest_ts).toDate();
          });
          setTopSourceIp((s) => {
            s.rows = data.rows;
          });
        } else {
          setTopSourceIp((s) => {
            s.loading = false;
          });
        }
      });
    });

    // Top Destination IP.
    loadingTracker(setLoading, async () => {
      let request: AggRequest = {
        field: "dest_ip",
        size: 10,
        time_range: timeRange,
        q: q + " event_type:flow",
      };
      setTopDestIp((s) => {
        s.loading = true;
      });

      return API.getSseAgg(request, signal, (data) => {
        if (data) {
          setTopDestIp((s) => {
            s.timestamp = dayjs(data.earliest_ts).toDate();
          });
          setTopDestIp((s) => {
            s.rows = data.rows;
          });
        } else {
          setTopDestIp((s) => {
            s.loading = false;
          });
        }
      });
    });

    // Top Source Port.
    loadingTracker(setLoading, async () => {
      let request: AggRequest = {
        field: "src_port",
        size: 10,
        time_range: timeRange,
        q: q + " event_type:flow",
      };
      setTopSourcePort((s) => {
        s.loading = true;
      });

      return API.getSseAgg(request, signal, (data) => {
        if (data) {
          setTopSourcePort((s) => {
            s.timestamp = dayjs(data.earliest_ts).toDate();
          });
          setTopSourcePort((s) => {
            s.rows = data.rows;
          });
        } else {
          setTopSourcePort((s) => {
            s.loading = false;
          });
        }
      });
    });

    // Top Destination Port.
    loadingTracker(setLoading, async () => {
      let request: AggRequest = {
        field: "dest_port",
        size: 10,
        time_range: timeRange,
        q: q + " event_type:flow",
      };
      setTopDestPort((s) => {
        s.loading = true;
      });

      return API.getSseAgg(request, signal, (data) => {
        if (data) {
          setTopDestPort((s) => {
            s.timestamp = dayjs(data.earliest_ts).toDate();
          });
          setTopDestPort((s) => {
            s.rows = data.rows;
          });
        } else {
          setTopDestPort((s) => {
            s.loading = false;
          });
        }
      });
    });

    fetchEventsHistogram(q, timeRange, signal);
  }

  async function fetchEventsHistogram(
    q: string,
    timeRange: string,
    signal: AbortSignal,
  ) {
    initChart();

    let eventTypes = await API.getEventTypes({
      time_range: timeRange,
    });
    if (signal.aborted) return;

    let labels: number[] = [];

    for (const row of eventTypes) {
      let request = {
        time_range: timeRange,
        event_type: row,
        query_string: q,
      };

      loadingTracker(setLoading, async () => {
        setEventsOverTimeLoading((v) => v + 1);
        let response = await API.histogramTime(request);
        if (signal.aborted) return;

        if (labels.length === 0) {
          response.data.forEach((e) => {
            labels.push(e.time);
          });
          histogram.data.labels = labels;
        }

        if (response.data.length != labels.length) {
          console.log("ERROR: Label and data mismatch");
        } else {
          let values = response.data.map((e) => e.count);
          let hidden = hiddenTypes[row];
          let colorIdx = histogram.data.datasets.length;
          histogram.data.datasets.push({
            data: values,
            label: row,
            pointRadius: 0,
            hidden: hidden,
            backgroundColor: Colors[colorIdx % Colors.length],
            borderColor: Colors[colorIdx % Colors.length],
          });
          histogram.update();
        }
      }).finally(() => {
        setEventsOverTimeLoading((v) => v - 1);
      });
    }
  }

  function buildChart() {
    const ctx = getChartCanvasElement("histogram");

    const config: ChartConfiguration | any = {
      type: "bar",
      data: {
        labels: [],
        datasets: [],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,

        plugins: {
          title: {
            display: false,
            padding: 0,
          },
          tooltip: {
            enabled: true,
            callbacks: {
              label: function (context: any) {
                let label = context.dataset.label;
                let value = context.parsed.y;
                if (value == 0) {
                  return null;
                }
                return `${label}: ${value}`;
              },
            },
            // Sort items in descending order.
            itemSort: function (a: any, b: any) {
              return b.raw - a.raw;
            },
            // Limit the tooltip to the top 5 items. Like default Kibana.
            filter: function (item: any, _data: any) {
              return item.datasetIndex < 6;
            },
          },
          legend: {
            display: true,
            position: "top",
            onClick: (_e: any, legendItem: any, legend: any) => {
              const eventType = legendItem.text;
              const index = legendItem.datasetIndex;
              const ci = legend.chart;
              if (ci.isDatasetVisible(index)) {
                ci.hide(index);
                legendItem.hidden = true;
                hiddenTypes[eventType] = true;
              } else {
                ci.show(index);
                legendItem.hidden = false;
                hiddenTypes[eventType] = false;
              }
            },
          },
        },
        interaction: {
          intersect: false,
          mode: "nearest",
          axis: "x",
        },
        elements: {
          line: {
            tension: 0.4,
          },
        },
        scales: {
          x: {
            type: "time",
            ticks: {
              source: "auto",
            },
            stacked: true,
          },
          y: {
            display: true,
          },
        },
      },
    };
    if (histogram) {
      histogram.destroy();
    }
    histogram = new Chart(ctx, config);
  }

  return (
    <>
      <Top />
      <div class="container-fluid">
        <div class="row">
          <div class="mt-2 col">
            <form
              class="d-flex flex-wrap align-items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                const value = e.currentTarget.searchInput.value.trim();
                setSearchParams({ q: value === "" ? undefined : value });
                for (const input of e.currentTarget.getElementsByTagName(
                  "input",
                )) {
                  input.blur();
                }
              }}
            >
              <div>
                <RefreshButton loading={loading()} refresh={refresh} />
              </div>
              <div class="d-inline-flex">
                <SensorSelect
                  selected={searchParams.sensor}
                  onchange={(sensor) => {
                    setSearchParams({ sensor: sensor });
                  }}
                />
              </div>
              <div
                class="input-group flex-grow-1 w-auto"
                style={{ "min-width": "20rem" }}
              >
                <input
                  id="searchInput"
                  type="text"
                  class="form-control"
                  name="searchInput"
                  placeholder="Search..."
                  value={searchParams.q || ""}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      e.currentTarget.blur();
                    }
                    e.stopPropagation();
                  }}
                />
                <button class="btn btn-secondary" type="submit">
                  Apply
                </button>
                <button
                  class="btn btn-secondary"
                  type="button"
                  onClick={() => {
                    setSearchParams({ q: undefined });
                  }}
                >
                  Clear
                </button>
              </div>
              <div
                class="input-group w-auto"
                title="Exclude archived alerts. Only alerts can be archived, so this affects the alert count and the top alerts."
              >
                <div class="input-group-text">
                  <input
                    class="form-check-input mt-0"
                    type="checkbox"
                    id="overview-exclude-archived"
                    checked={excludeArchived()}
                    onChange={(e) => {
                      setSearchParams({
                        exclude_archived: e.currentTarget.checked
                          ? "true"
                          : undefined,
                      });
                    }}
                  />
                </div>
                <label class="input-group-text" for="overview-exclude-archived">
                  Exclude archived
                </label>
              </div>
            </form>
          </div>
        </div>

        <div class="row mt-2 g-2">
          <div class="col-6 col-lg">
            <StatCard
              value={
                stats.events === null ? null : stats.events.toLocaleString()
              }
              label="Events"
            />
          </div>
          <div class="col-6 col-lg">
            <StatCard
              value={
                stats.alerts === null ? null : stats.alerts.toLocaleString()
              }
              label="Alerts"
              sub={
                stats.alerts !== null && stats.events
                  ? `${((stats.alerts / stats.events) * 100).toFixed(1)}% of events`
                  : undefined
              }
            />
          </div>
          <div class="col-6 col-lg">
            <StatCard
              value={
                stats.eventTypes === null
                  ? null
                  : stats.eventTypes.toLocaleString()
              }
              label="Event Types"
            />
          </div>
          <div class="col-6 col-lg">
            <StatCard
              value={
                stats.sensorsCapped
                  ? `${stats.sensors}+`
                  : stats.sensors === null
                    ? null
                    : stats.sensors.toLocaleString()
              }
              label="Sensors"
            />
          </div>
        </div>

        <div class="row">
          <div class="mt-2 col col-lg-10 col-md-8 col-sm-12">
            <div class="card">
              <div class="card-header d-flex">
                <b>Events by Type Over Time</b>
                <Show when={eventsOverTimeLoading() > 0}>
                  <button
                    class="btn ms-auto app-spinner-button"
                    type="button"
                    disabled
                  >
                    <span
                      class="spinner-border spinner-border-sm"
                      aria-hidden="true"
                    ></span>
                    <span class="visually-hidden" role="status">
                      Loading...
                    </span>
                  </button>
                </Show>
              </div>
              <div class="card-body p-0">
                <div>
                  <canvas
                    id="histogram"
                    class="app-chart-overview-events"
                  ></canvas>
                </div>
              </div>
            </div>
          </div>
          <div class="mt-2 col col-lg-2 col-md-4 col-sm-12">
            <div class="card">
              <div class="card-header d-flex">
                Protocols
                <Show
                  when={protocols.loading !== undefined && protocols.loading}
                >
                  {/* Loader in a button for placement reason's. */}
                  <button
                    class="btn ms-auto app-spinner-button"
                    type="button"
                    disabled
                  >
                    <span
                      class="spinner-border spinner-border-sm"
                      aria-hidden="true"
                    ></span>
                    <span class="visually-hidden" role="status">
                      Loading...
                    </span>
                  </button>
                </Show>
              </div>
              <div class="card-body p-0">
                <PieChart data={protocols.data} ref={protocolsPieChartRef} />
              </div>
            </div>
          </div>
        </div>

        <div class="row mt-2">
          <div class="col">
            <CountValueDataTable
              title="Top Alerts"
              label="Signature"
              rows={topAlerts.rows}
              loading={topAlerts.loading}
              searchField="alert.signature"
              suffix={formatSuffix(topAlerts.timestamp)}
            />
          </div>
          <div class="col">
            <CountValueDataTable
              title="Top DNS Requests"
              label="Hostname"
              rows={topDnsRequests.rows}
              loading={topDnsRequests.loading}
              searchField="dns.rrname"
              suffix={formatSuffix(topDnsRequests.timestamp)}
            />
          </div>
        </div>

        <div class="row mt-2">
          <div class="col">
            <CountValueDataTable
              title="Top TLS SNI"
              label="Hostname"
              rows={topTlsSni.rows}
              loading={topTlsSni.loading}
              searchField="tls.sni"
              suffix={formatSuffix(topTlsSni.timestamp)}
            />
          </div>
          <div class="col">
            <CountValueDataTable
              title="Top Quic SNI"
              label="Hostname"
              rows={topQuicSni.rows}
              loading={topQuicSni.loading}
              searchField="quic.sni"
              suffix={formatSuffix(topQuicSni.timestamp)}
            />
          </div>
        </div>

        <div class="row mt-2">
          <div class="col">
            <CountValueDataTable
              title="Top Source IP Addresses"
              label="IP Address"
              rows={topSourceIp.rows}
              loading={topSourceIp.loading}
              searchField="src_ip"
              suffix={formatSuffix(topSourceIp.timestamp)}
              tooltip="Based on flow events"
            />
          </div>
          <div class="col">
            <CountValueDataTable
              title="Top Destination IP Addresses"
              label="IP Address"
              rows={topDestIp.rows}
              loading={topDestIp.loading}
              searchField="dest_ip"
              suffix={formatSuffix(topDestIp.timestamp)}
              tooltip="Based on flow events"
            />
          </div>
        </div>

        <div class="row mt-2">
          <div class="col">
            <CountValueDataTable
              title="Top Source Ports"
              label="Port"
              rows={topSourcePort.rows}
              loading={topSourcePort.loading}
              searchField="src_port"
              suffix={formatSuffix(topSourcePort.timestamp)}
              tooltip="Based on flow events"
            />
          </div>
          <div class="col">
            <CountValueDataTable
              title="Top Destination Ports"
              label="Port"
              rows={topDestPort.rows}
              loading={topDestPort.loading}
              searchField="dest_port"
              suffix={formatSuffix(topDestPort.timestamp)}
              tooltip="Based on flow events"
            />
          </div>
        </div>
      </div>
    </>
  );
}

function PieChart(props: { data: any[]; ref?: any }) {
  const chartId = createUniqueId();
  let chart: any = null;

  createEffect(
    () => props.data.map(({ key, count }) => ({ key, count })),
    (rows) => {
      const element = getChartCanvasElement(chartId);

      if (chart != null) {
        chart.destroy();
      }

      chart = new Chart(element, {
        type: "pie",
        data: {
          labels: rows.map((e) => e.key),
          datasets: [
            {
              data: rows.map((e) => e.count),
              backgroundColor: rows.map(
                (_: unknown, i: number) => Colors[i % Colors.length],
              ),
              borderColor: rows.map(
                (_: unknown, i: number) => Colors[i % Colors.length],
              ),
              borderWidth: 1,
            },
          ],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: {
            legend: {
              display: true,
              labels: {
                font: {
                  size: 10,
                },
              },
              onHover: (_evt, legendItem) => {
                const activeElement = {
                  datasetIndex: 0,
                  index: legendItem.index,
                };
                chart.tooltip.setActiveElements([activeElement]);
                chart.update();
              },
            },
          },
        },
      });
    },
  );

  return (
    <>
      <div>
        <div class="app-chart-pie-wrap">
          <canvas ref={props.ref} id={chartId} class="app-chart-pie"></canvas>
        </div>
      </div>
    </>
  );
}
