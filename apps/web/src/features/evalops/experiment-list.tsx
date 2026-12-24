"use client";

import { useState } from "react";
import { Copy, FlaskConical, Plus, RefreshCw } from "lucide-react";
import { UiButton } from "@/components/ui/button";
import type { EvalExperiment } from "@/contracts/evalops-execution";
import type { EditorInit } from "./job-create-drawer";
import { useRead, type ExecClient } from "./client";
import { metricLabels, sampleSummary } from "./experiment-format";
import { formatTime } from "./fields";
import { Reading, SearchBox } from "./widgets";

export function ExperimentList({
  client,
  open,
}: {
  client: ExecClient;
  open: (init: EditorInit) => void;
}) {
  const { value, error, retry } = useRead<{ items: EvalExperiment[] }>(client, "jobs/experiments");
  const [search, filter] = useState("");
  const visible = value?.items.filter((e) =>
    [e.name, e.setName, e.standardName, e.description]
      .join(" ")
      .toLowerCase()
      .includes(search.trim().toLowerCase()),
  );
  return (
    <>
      <div className="exec-toolbar">
        <SearchBox label="搜索实验、评测集或标准" value={search} change={filter} />
        <div className="exec-toolbar-right">
          <UiButton variant="secondary" onClick={retry}>
            <RefreshCw size={15} aria-hidden="true" />
            刷新
          </UiButton>
          <UiButton variant="primary" onClick={() => open({})}>
            <Plus size={15} aria-hidden="true" />
            新建实验
          </UiButton>
        </div>
      </div>
      {!visible ? (
        <Reading error={error} retry={retry} label="正在读取实验…" />
      ) : visible.length ? (
        <div className="exec-table-wrap">
          <table className="exec-table exec-experiments" aria-label="评测实验">
            <thead>
              <tr>
                <th>实验名称</th>
                <th>评测集 / 配套标准</th>
                <th>样本与执行方式</th>
                <th>最近更新 / 报告</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((experiment) => {
                const binding = experiment.input.bindings[0];
                return (
                  <tr key={experiment.experimentId} className="clickable">
                    <td>
                      <div className="exec-stack">
                        <button
                          type="button"
                          className="exec-link-btn"
                          onClick={() => open({ experiment })}
                        >
                          {experiment.name}
                        </button>
                        <span className="exec-clip exec-sub">
                          修订 {experiment.revision}
                          {experiment.description && " · " + experiment.description}
                        </span>
                      </div>
                    </td>
                    <td>
                      <div className="exec-stack">
                        <span>
                          {experiment.setName ?? "评测集"} v{binding.setVersion}
                        </span>
                        <span className="exec-sub">
                          {experiment.standardName ?? "配套标准"} v{binding.standardVersion}
                        </span>
                      </div>
                    </td>
                    <td>
                      <div className="exec-stack">
                        <span>{sampleSummary(binding)}</span>
                        <span className="exec-sub">
                          {binding.metrics.map((key) => metricLabels[key]).join(" · ")}
                        </span>
                      </div>
                    </td>
                    <td>
                      <div className="exec-stack">
                        <span>{formatTime(experiment.updatedAt, "Asia/Shanghai")}</span>
                        {experiment.latestReportId && (
                          <a
                            className="exec-link-btn"
                            aria-label={`查看报告 · ${experiment.name}`}
                            href={`#reports/${experiment.latestReportId}`}
                          >
                            查看报告
                          </a>
                        )}
                      </div>
                    </td>
                    <td>
                      <div className="exec-experiment-actions">
                        <button
                          className="exec-link-btn"
                          type="button"
                          onClick={() => open({ experiment })}
                        >
                          编辑与运行
                        </button>
                        <button
                          className="exec-link-btn"
                          type="button"
                          onClick={() => open({ experiment, copy: true })}
                        >
                          <Copy size={14} aria-hidden="true" />
                          复制
                        </button>
                        <a className="exec-link-btn" href={"#jobs/runs/" + experiment.experimentId}>
                          运行记录
                        </a>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="exec-empty">
          <FlaskConical size={28} aria-hidden="true" />
          {value?.items.length ? (
            <>
              <h3>未找到匹配的实验</h3>
              <UiButton variant="quiet" onClick={() => filter("")}>
                清空筛选
              </UiButton>
            </>
          ) : (
            <>
              <h3>还没有评测实验</h3>
              <p>新建实验，选择一套评测集。标准跟随发布版本，实验可保存并多次运行。</p>
            </>
          )}
        </div>
      )}
    </>
  );
}
