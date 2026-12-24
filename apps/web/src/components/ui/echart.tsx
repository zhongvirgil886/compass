"use client";

import { useEffect, useRef } from "react";
import * as echarts from "echarts/core";
import { SVGRenderer } from "echarts/renderers";

echarts.use([SVGRenderer]);

export interface UiEChartClickEvent {
  dataIndex: number;
  seriesIndex: number;
  seriesName?: string;
  name?: string;
  data?: unknown;
}

/** Palette aligned with `ui-system.css` and `eval-exec.css` variables. */
export const CHART_COLORS = {
  ink: "#202b27",
  muted: "#62716a",
  primary: "#1c5145",
  focus: "#28725e",
  primarySoft: "#e5eee7",
  border: "#dce2da",
  grid: "#edf1ec",
  surface: "#ffffff",
  danger: "#a34236",
  dangerSoft: "#fff4f1",
  warning: "#c5882a",
  warningDark: "#745018",
  info: "#678fb4",
  purple: "#937abb",
  coral: "#cd7566",
  neutral: "#b9c4bc",
} as const;

/** One SVG ECharts instance per container; updates replace option cleanly and support click drilldown. */
export function UiEChart({
  option,
  label,
  className,
  height,
  onPointClick,
}: {
  option: echarts.EChartsCoreOption;
  label: string;
  className?: string;
  height: number;
  onPointClick?: (event: UiEChartClickEvent) => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const instanceRef = useRef<echarts.ECharts | null>(null);
  const clickRef = useRef(onPointClick);

  useEffect(() => {
    clickRef.current = onPointClick;
  }, [onPointClick]);

  useEffect(() => {
    const node = containerRef.current;
    if (!node) return;
    const instance = echarts.init(node, undefined, { renderer: "svg" });
    instanceRef.current = instance;

    const handleClick = (params: {
      dataIndex?: number;
      seriesIndex?: number;
      seriesName?: string;
      name?: string;
      data?: unknown;
    }) => {
      if (!clickRef.current || typeof params.dataIndex !== "number") return;
      clickRef.current({
        dataIndex: params.dataIndex,
        seriesIndex: params.seriesIndex ?? 0,
        seriesName: params.seriesName,
        name: params.name,
        data: params.data,
      });
    };
    instance.on("click", handleClick);

    const observer = new ResizeObserver(() => instance.resize());
    observer.observe(node);

    return () => {
      instance.off("click", handleClick);
      observer.disconnect();
      instance.dispose();
      instanceRef.current = null;
    };
  }, []);

  useEffect(() => {
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    instanceRef.current?.setOption(
      { animation: !reduced, animationDuration: 260, ...option },
      true,
    );
  }, [option]);

  return (
    <div
      ref={containerRef}
      className={className}
      style={{ height, cursor: onPointClick ? "pointer" : undefined }}
      role="img"
      aria-label={label}
    />
  );
}
