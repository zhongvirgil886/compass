"use client";

import { useState } from "react";
import { Button } from "antd";
import { Plus } from "lucide-react";
import type { EvolutionTaskSummary } from "@/contracts/evalops-evolution";
import { formatTime } from "../fields";
import { useRead, type SetClient } from "../client";
import { Reading } from "../widgets";
import { BadcaseCenter } from "./badcase-center";
import { EVO_METHOD_LABELS, EVOLUTION_COPY, TASK_STATUS_LABELS } from "./evolution-labels";
import { TaskCreateDrawer } from "./task-create-drawer";
import { TaskDetailView } from "./task-detail";
import "./eval-evolution.css";

type TaskListResponse = {
  items: EvolutionTaskSummary[];
  canRelease: boolean;
};

export function EvolutionRoot({
  client,
  subtab,
  itemId,
}: {
  client: SetClient;
  subtab?: string;
  itemId?: string;
}) {
  const activeTab: "badcases" | "tasks" = subtab === "tasks" ? "tasks" : "badcases";
  const [createOpen, setCreateOpen] = useState(false);
  const [createSeq, setCreateSeq] = useState(0);
  const [prefill, setPrefill] = useState<{
    assetPath?: string | null;
    badcaseIds?: string[];
  } | null>(null);

  const tasksQuery = useRead<TaskListResponse>(client, "evolution/tasks");

  function switchSubtab(next: "badcases" | "tasks") {
    window.location.hash = `#evolution/${next}`;
  }

  function openCreateWithPrefill(data?: { assetPath?: string | null; badcaseIds?: string[] }) {
    setPrefill(data ?? null);
    setCreateSeq((n) => n + 1);
    setCreateOpen(true);
  }

  return (
    <div>
      <div className="evo-subnav" role="tablist" aria-label="受控进化二级视图">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "badcases"}
          onClick={() => switchSubtab("badcases")}
        >
          {EVOLUTION_COPY.C02_SUBTABS.badcases}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "tasks"}
          onClick={() => switchSubtab("tasks")}
        >
          {EVOLUTION_COPY.C02_SUBTABS.tasks}
        </button>
      </div>

      {activeTab === "badcases" ? (
        <BadcaseCenter
          key={itemId ? `bc-${itemId}` : "bc-list"}
          client={client}
          initialBadcaseId={itemId}
          onStartEvolution={(data) => {
            switchSubtab("tasks");
            openCreateWithPrefill(data);
          }}
        />
      ) : itemId ? (
        <TaskDetailView
          key={itemId}
          client={client}
          taskId={itemId}
          onBack={() => {
            window.location.hash = "#evolution/tasks";
            tasksQuery.retry();
          }}
        />
      ) : (
        <div>
          <div className="exec-toolbar">
            <span style={{ fontSize: 13.5, color: "var(--muted)" }}>
              每次受控进化实验必须先选定 PromptOps 中具体的白名单 Prompt 或无脚本内置 Skill，采用
              Smoke → Validation → 限次 Holdout → 人工审阅发布闭环。
            </span>
            <div className="exec-toolbar-right">
              <Button
                type="primary"
                size="small"
                icon={<Plus size={14} />}
                onClick={() => openCreateWithPrefill()}
              >
                新建进化任务
              </Button>
            </div>
          </div>

          {tasksQuery.error && (
            <div className="evo-banner tone-danger" role="alert">
              {tasksQuery.error}
            </div>
          )}

          {!tasksQuery.value && !tasksQuery.error ? (
            <Reading
              error={tasksQuery.error}
              retry={tasksQuery.retry}
              label="正在加载受控进化任务…"
            />
          ) : (
            <div className="exec-table-wrap">
              <table className="exec-table">
                <thead>
                  <tr>
                    <th>任务名称与编号</th>
                    <th>目标优化资产（PromptOps）</th>
                    <th>评测集与方法</th>
                    <th>轮次与 Holdout</th>
                    <th>状态</th>
                    <th>发布 / 回滚快照</th>
                    <th>更新时间</th>
                  </tr>
                </thead>
                <tbody>
                  {(tasksQuery.value?.items ?? []).length === 0 ? (
                    <tr>
                      <td colSpan={7} style={{ textAlign: "center", color: "var(--muted)" }}>
                        暂无受控进化任务。可点击右上角「新建进化任务」，或从问题中心已确认问题发起。
                      </td>
                    </tr>
                  ) : (
                    (tasksQuery.value?.items ?? []).map((task) => {
                      const st = TASK_STATUS_LABELS[task.status];
                      return (
                        <tr key={task.taskId} className="clickable">
                          <td>
                            <div className="exec-stack">
                              <button
                                type="button"
                                className="exec-link-btn"
                                onClick={() => {
                                  window.location.hash = `#evolution/tasks/${encodeURIComponent(task.taskId)}`;
                                }}
                              >
                                {task.name}
                              </button>
                              <span className="evo-code-pill">{task.taskCode}</span>
                            </div>
                          </td>
                          <td>
                            <div className="exec-stack">
                              <span className="evo-code-pill">{task.targetAssetPath}</span>
                              <span className="exec-sub">
                                {task.targetAssetType === "skill" ? "Skill" : "Prompt"} · 基线快照 v
                                {task.baselineSnapshotNo} (v{task.baselineFileVersion})
                              </span>
                            </div>
                          </td>
                          <td>
                            <div className="exec-stack">
                              <span>
                                {task.setName} v{task.setVersion}
                              </span>
                              <span className="exec-sub">{EVO_METHOD_LABELS[task.method]}</span>
                            </div>
                          </td>
                          <td>
                            <div className="exec-stack">
                              <span>
                                R{task.currentRound}/{task.maxRounds}
                              </span>
                              <span className="exec-sub">
                                Holdout {task.holdoutRunsCount}/1
                                {task.holdoutContaminated ? " · 已污染阻断" : ""}
                              </span>
                            </div>
                          </td>
                          <td>
                            <span className={`evo-badge tone-${st.tone}`}>{st.label}</span>
                          </td>
                          <td>
                            {task.rollbackSnapshotNo
                              ? `回滚 v${task.rollbackSnapshotNo}`
                              : task.releasedSnapshotNo
                                ? `发布 v${task.releasedSnapshotNo}`
                                : "—"}
                          </td>
                          <td>{formatTime(task.updatedAt, "Asia/Shanghai")}</td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {createOpen && (
        <TaskCreateDrawer
          key={createSeq}
          client={client}
          open={createOpen}
          prefill={prefill}
          onClose={() => setCreateOpen(false)}
          onCreated={(detail) => {
            setCreateOpen(false);
            tasksQuery.retry();
            window.location.hash = `#evolution/tasks/${encodeURIComponent(detail.taskId)}`;
          }}
        />
      )}
    </div>
  );
}
