// SPDX-FileCopyrightText: (C) 2023 Jason Ish <jason@codemonkey.net>
// SPDX-License-Identifier: MIT

import {
  createEffect,
  createMemo,
  createSignal,
  For,
  onCleanup,
  onSettled,
  Show,
} from "solid-js";
import type { JSX } from "@solidjs/web";
import { Top, TIME_RANGE } from "./Top";
import { normalizeEmptyTimeRange } from "./timeRange";
import { timeRangeAsSeconds } from "./settings";
import { statsAggBySensor } from "./api";
import { Chart } from "chart.js";
import { parse_timestamp } from "./datetime";
import dayjs from "dayjs";
import { useSearchParams } from "@solidjs/router";
import { SensorSelect } from "./common/SensorSelect";
import { RefreshButton } from "./common/RefreshButton";
import { loadingTracker } from "./util";

interface ChartConfig {
  title: string;
  field: string;
  differential: boolean;
  canvasId: string;
}

const CHARTS: ChartConfig[] = [
  {
    title: "Decoder Bytes",
    field: "stats.decoder.bytes",
    differential: true,
    canvasId: "decoderBytes",
  },
  {
    title: "Decoder Packets",
    field: "stats.decoder.pkts",
    differential: true,
    canvasId: "decoderPackets",
  },
  {
    title: "Kernel Drops",
    field: "stats.capture.kernel_drops",
    differential: true,
    canvasId: "kernelDrops",
  },
  {
    title: "Flow Active",
    field: "stats.flow.active",
    differential: false,
    canvasId: "flowActive",
  },
  {
    title: "Flow Total",
    field: "stats.flow.total",
    differential: true,
    canvasId: "flowTotal",
  },
  {
    title: "Flow Spare",
    field: "stats.flow.spare",
    differential: false,
    canvasId: "flowSpare",
  },
  {
    title: "Flow Memory",
    field: "stats.flow.memuse",
    differential: false,
    canvasId: "flowMemuse",
  },
  {
    title: "TCP Memory",
    field: "stats.tcp.memuse",
    differential: false,
    canvasId: "tcpMemuse",
  },
  {
    title: "TCP Reassembly Memory",
    field: "stats.tcp.reassembly_memuse",
    differential: false,
    canvasId: "tcpReassemblyMemuse",
  },
];

// Define a color palette for different sensors
const SENSOR_COLORS = [
  { bg: "rgba(0, 90, 0, 0.3)", border: "rgba(0, 90, 0, 1)" },
  { bg: "rgba(90, 0, 0, 0.3)", border: "rgba(90, 0, 0, 1)" },
  { bg: "rgba(0, 0, 90, 0.3)", border: "rgba(0, 0, 90, 1)" },
  { bg: "rgba(90, 90, 0, 0.3)", border: "rgba(90, 90, 0, 1)" },
  { bg: "rgba(90, 0, 90, 0.3)", border: "rgba(90, 0, 90, 1)" },
  { bg: "rgba(0, 90, 90, 0.3)", border: "rgba(0, 90, 90, 1)" },
  { bg: "rgba(45, 45, 45, 0.3)", border: "rgba(45, 45, 45, 1)" },
  { bg: "rgba(135, 45, 0, 0.3)", border: "rgba(135, 45, 0, 1)" },
  { bg: "rgba(0, 135, 45, 0.3)", border: "rgba(0, 135, 45, 1)" },
  { bg: "rgba(45, 0, 135, 0.3)", border: "rgba(45, 0, 135, 1)" },
];

export function Stats(): JSX.Element {
  const [searchParams, setSearchParams] = useSearchParams<{
    sensor: string;
    min_timestamp: string;
    max_timestamp: string;
  }>();

  // Stats needs a bounded range. Normalize All once when entering the page.
  onSettled(normalizeEmptyTimeRange);

  const [loadingCounter, setLoadingCounter] = createSignal(0);
  const [timeRange, setTimeRange] = createSignal<{
    min: string;
    max: string;
  } | null>(null);

  let charts: any[] = [];
  let loadGeneration = 0;

  // Function to update all charts (for crosshair sync)
  function updateAllCharts() {
    charts.forEach((chart) => chart.update("none"));
  }

  // Make it available globally for the buildChart function
  (window as any).updateAllCharts = updateAllCharts;

  onCleanup(() => {
    loadGeneration++;
    destroyAllCharts();
  });

  function destroyAllCharts() {
    console.log("Destroying charts...");
    while (charts.length > 0) {
      const chart = charts.pop();
      chart.destroy();
    }
  }

  // Bumped by Refresh, to move an unpinned window up to the present.
  const [refreshCount, setRefreshCount] = createSignal(0);

  // Use createMemo for computed values that depend on reactive state
  const timeWindow = createMemo<{ min: string; max: string } | null>(() => {
    refreshCount();
    const timeRangeSeconds = timeRangeAsSeconds();
    if (!timeRangeSeconds) return null;

    // If URL has timestamps, use them
    if (searchParams.min_timestamp && searchParams.max_timestamp) {
      return {
        min: searchParams.min_timestamp,
        max: searchParams.max_timestamp,
      };
    }

    // Otherwise calculate current time window based on NOW
    const now = dayjs();
    const startTime = now.subtract(timeRangeSeconds, "second");

    return {
      min: startTime.utc().toISOString(),
      max: now.utc().toISOString(),
    };
  });

  let lastBoundedRange: string | undefined;
  createEffect(
    () =>
      [
        TIME_RANGE(),
        searchParams.min_timestamp,
        searchParams.max_timestamp,
        searchParams.sensor,
        timeWindow(),
      ] as const,
    ([range, min, max, sensor, requestedWindow]) => {
      // Stats cannot query All; wait for a bounded range on entry.
      if (range === "") return;
      // The first bounded range initializes the view, including when it is
      // restored on leaving Escalated. A later range change clears the pins.
      const rangeChanged =
        lastBoundedRange !== undefined && lastBoundedRange !== range;
      lastBoundedRange = range;
      if (rangeChanged && (min || max)) {
        setSearchParams({
          min_timestamp: undefined,
          max_timestamp: undefined,
        });
        return;
      }
      if (requestedWindow) loadData(sensor, requestedWindow);
    },
  );

  // Simplified navigation functions
  function navigateToPrevious() {
    const tw = timeWindow();
    if (!tw) return;

    const timeRangeSeconds = timeRangeAsSeconds();
    if (!timeRangeSeconds) return;

    // Move window back by one time range
    const minDate = dayjs(tw.min).subtract(timeRangeSeconds, "second");
    const maxDate = dayjs(tw.max).subtract(timeRangeSeconds, "second");

    setSearchParams({
      min_timestamp: minDate.utc().toISOString(),
      max_timestamp: maxDate.utc().toISOString(),
    });
  }

  function navigateToNext() {
    const tw = timeWindow();
    if (!tw) return;

    const timeRangeSeconds = timeRangeAsSeconds();
    if (!timeRangeSeconds) return;

    // Move window forward by one time range
    const minDate = dayjs(tw.min).add(timeRangeSeconds, "second");
    const maxDate = dayjs(tw.max).add(timeRangeSeconds, "second");

    setSearchParams({
      min_timestamp: minDate.utc().toISOString(),
      max_timestamp: maxDate.utc().toISOString(),
    });
  }

  function navigateToNow() {
    // Clear timestamps to show current time window
    setSearchParams({ min_timestamp: undefined, max_timestamp: undefined });
  }

  // Memoized computed values for button states
  const isViewingCurrentTime = createMemo(() => {
    return !searchParams.min_timestamp && !searchParams.max_timestamp;
  });

  const canNavigateNext = createMemo(() => {
    // Can't navigate next if we're already at current time
    if (isViewingCurrentTime()) return false;

    // Can navigate next if we have timestamps and max is in the past
    const tw = timeWindow();
    if (tw && tw.max) {
      const maxDate = dayjs(tw.max);
      const now = dayjs();
      // Allow navigation if the window's max time is before now
      return maxDate.isBefore(now);
    }

    return false;
  });

  // Each refresh gives the effect above a new window to load.
  function refresh() {
    setRefreshCount((count) => count + 1);
  }

  function loadData(
    selectedSensor: string | undefined,
    timeWindow: { min: string; max: string },
  ) {
    const generation = ++loadGeneration;
    destroyAllCharts();

    console.log("Loading charts...");

    for (let i = 0; i < CHARTS.length; i++) {
      const chart = CHARTS[i];
      loadingTracker(setLoadingCounter, () => {
        return statsAggBySensor(
          chart.field,
          chart.differential,
          timeWindow.min,
          timeWindow.max,
        ).then((response) => {
          if (generation !== loadGeneration) return;
          // Capture time range from first response
          if (i === 0 && response.min_timestamp && response.max_timestamp) {
            setTimeRange({
              min: response.min_timestamp,
              max: response.max_timestamp,
            });
          }

          // Build datasets for each sensor
          const datasets: any[] = [];
          let allTimestamps = new Set<string>();

          // Filter data if a specific sensor is selected
          let filteredData = response.data;
          if (selectedSensor) {
            // Handle both regular sensor names and "(no-name)"
            filteredData = Object.fromEntries(
              Object.entries(response.data).filter(
                ([sensor]) => sensor === selectedSensor,
              ),
            );
          }

          // First, collect all unique timestamps
          Object.entries(filteredData).forEach(([sensor, dataPoints]) => {
            dataPoints.forEach((dp) => {
              allTimestamps.add(dp.timestamp);
            });
          });

          // Sort timestamps
          const sortedTimestamps = Array.from(allTimestamps).sort();
          const labels = sortedTimestamps.map((ts) =>
            parse_timestamp(ts).toDate(),
          );

          // Create a dataset for each sensor
          let colorIndex = 0;
          Object.entries(filteredData).forEach(([sensor, dataPoints]) => {
            const color = SENSOR_COLORS[colorIndex % SENSOR_COLORS.length];
            colorIndex++;

            // Create a map for quick lookup
            const valueMap = new Map<string, number>();
            dataPoints.forEach((dp) => {
              valueMap.set(dp.timestamp, dp.value);
            });

            // Build values array aligned with all timestamps
            const values = sortedTimestamps.map((ts) => {
              return valueMap.get(ts) || 0;
            });

            datasets.push({
              label: sensor,
              data: values,
              backgroundColor: color.bg,
              borderColor: color.border,
              pointRadius: 0,
              fill: false,
              borderWidth: 2,
            });
          });

          const canvas = buildChart(
            chart.canvasId,
            chart.title,
            labels,
            datasets,
          );
          charts.push(canvas);
        });
      });
    }
  }

  return (
    <div>
      <Top excludeTimeRanges={[""]} />
      <div class="container-fluid">
        <div class="row mt-2">
          <div class="col">
            <form class={"d-flex flex-wrap align-items-center gap-2"}>
              <div>
                <RefreshButton loading={loadingCounter()} refresh={refresh} />
              </div>
              <div class={"d-inline-flex"}>
                <SensorSelect
                  selected={searchParams.sensor}
                  onchange={(sensor) => {
                    setSearchParams({ sensor: sensor });
                  }}
                />
              </div>
            </form>
          </div>
        </div>
        <Show when={timeRange()}>
          <div class="row mt-2">
            <div class="col">
              <div
                class={"d-flex justify-content-end align-items-center gap-2"}
              >
                <div class={"text-muted small"}>
                  Showing data from{" "}
                  {parse_timestamp(timeRange()!.min).format(
                    "YYYY-MM-DD HH:mm:ss",
                  )}{" "}
                  to{" "}
                  {parse_timestamp(timeRange()!.max).format(
                    "YYYY-MM-DD HH:mm:ss",
                  )}
                </div>
                <div class={"btn-group"}>
                  <button
                    type={"button"}
                    class={"btn btn-sm btn-outline-secondary"}
                    onClick={navigateToPrevious}
                  >
                    &larr; Previous
                  </button>
                  <button
                    type={"button"}
                    class={"btn btn-sm btn-outline-secondary"}
                    onClick={navigateToNext}
                    disabled={!canNavigateNext()}
                  >
                    Next &rarr;
                  </button>
                  <button
                    type={"button"}
                    class={"btn btn-sm btn-outline-secondary"}
                    onClick={navigateToNow}
                    disabled={isViewingCurrentTime()}
                  >
                    Now
                  </button>
                </div>
              </div>
            </div>
          </div>
        </Show>
        <For each={CHARTS}>
          {(chart) => (
            <>
              <div class="row">
                <div class="col">
                  <div class="app-chart-stats">
                    <canvas id={chart.canvasId}></canvas>
                  </div>
                </div>
              </div>
            </>
          )}
        </For>
      </div>
    </div>
  );
}

function buildChart(
  elementId: string,
  title: string,
  labels: Date[],
  datasets: any[],
): Chart<any> {
  const ctx = (
    document.getElementById(elementId) as HTMLCanvasElement
  ).getContext("2d") as CanvasRenderingContext2D;

  const chart = new Chart(ctx, {
    type: "line",
    data: {
      labels: labels,
      datasets: datasets,
    },
    options: {
      interaction: {
        intersect: false,
        mode: "index",
      },
      responsive: true,
      maintainAspectRatio: false,
      scales: {
        x: {
          type: "time",
        },
        y: {
          afterFit: (scaleInstance) => {
            scaleInstance.width = 100;
          },
        },
      },
      plugins: {
        title: {
          text: title,
          display: true,
        },
        legend: {
          display: true,
          position: "top",
        },
        tooltip: {
          mode: "index",
          intersect: false,
        },
      },
      onHover: (event, activeElements, chart) => {
        if (event.native) {
          const rect = (
            event.native.target as HTMLCanvasElement
          ).getBoundingClientRect();
          const x = (event.native as MouseEvent).clientX - rect.left;
          const y = (event.native as MouseEvent).clientY - rect.top;

          if (
            x >= chart.chartArea.left &&
            x <= chart.chartArea.right &&
            y >= chart.chartArea.top &&
            y <= chart.chartArea.bottom
          ) {
            crosshairX = x;
            if ((window as any).updateAllCharts) {
              (window as any).updateAllCharts();
            }
          }
        }
      },
    },
  });

  // Handle mouse leave to clear crosshair
  ctx.canvas.addEventListener("mouseleave", () => {
    crosshairX = null;
    if ((window as any).updateAllCharts) {
      (window as any).updateAllCharts();
    }
  });

  return chart;
}

// Shared state for crosshair position across all charts
let crosshairX: number | null = null;

// Custom plugin to draw vertical crosshair line
const crosshairPlugin = {
  id: "crosshair",
  afterDatasetsDraw(chart: Chart) {
    if (crosshairX !== null) {
      const ctx = chart.ctx;
      const chartArea = chart.chartArea;

      ctx.save();
      ctx.beginPath();
      ctx.moveTo(crosshairX, chartArea.top);
      ctx.lineTo(crosshairX, chartArea.bottom);
      ctx.lineWidth = 1;
      ctx.strokeStyle = "rgba(0, 0, 0, 0.3)";
      ctx.stroke();
      ctx.restore();
    }
  },
};

// Register the plugin
Chart.register(crosshairPlugin);
