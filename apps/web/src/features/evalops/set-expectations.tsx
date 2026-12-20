import type { Fields } from "@/contracts/evalops-sets";
import { Checkbox, InputNumber, Radio, Select } from "antd";
import {
  approvedProbes,
  stateFields,
  toolOperations,
  type GoldExtensions,
  type RequiredTool,
} from "@/contracts/evalops-expectations";
import { fieldLabels, operationLabels, toolLabels } from "@/contracts/evalops-gold-display";

export function StateProbes({
  environment,
  change,
}: {
  environment: Fields | null;
  change?: (value: string) => void;
}) {
  const selected = environment?.state_probes;
  const current = Array.isArray(selected) ? selected : [];
  return (
    <fieldset className="sets-checks" disabled={!environment || !change}>
      <legend>执行前后采集状态（选填）</legend>
      {approvedProbes.map((name) => (
        <label key={name}>
          <Checkbox
            checked={current.includes(name)}
            onChange={(event) => {
              const next = { ...environment };
              const values = event.target.checked
                ? [...current, name]
                : current.filter((x) => x !== name);
              if (values.length) next.state_probes = values;
              else delete next.state_probes;
              change?.(JSON.stringify(next, null, 2));
            }}
          />
          任务计划（{name}）
        </label>
      ))}
      {!environment && <small>请先修正固定环境格式。</small>}
    </fieldset>
  );
}

function Trajectory({
  value,
  change,
}: {
  value: NonNullable<GoldExtensions["trajectory"]>;
  change: (next?: GoldExtensions["trajectory"]) => void;
}) {
  const { required_tools = [], forbidden_tools = [], ordering = [] } = value;
  function update(tools: RequiredTool[], forbidden: string[], order: [string, string][]) {
    const validOrder = order.filter((pair) =>
      pair.every((name) => tools.some((item) => item.name === name)),
    );
    change(
      tools.length || forbidden.length
        ? {
            ...(tools.length ? { required_tools: tools } : {}),
            ...(forbidden.length ? { forbidden_tools: forbidden } : {}),
            ...(validOrder.length ? { ordering: validOrder } : {}),
          }
        : undefined,
    );
  }
  return (
    <>
      {Object.entries(toolOperations).map(([name, operations]) => {
        const tool = required_tools.find((item) => item.name === name);
        const label = toolLabels[name];
        const without = required_tools.filter((item) => item.name !== name);
        function edit(status: string, item?: RequiredTool) {
          const next = forbidden_tools.filter((id) => id !== name);
          if (status === "forbidden") next.push(name);
          const required =
            status === "called" || status === "succeeded"
              ? [...without, { ...item, name, status } as RequiredTool]
              : without;
          update(required, next, ordering);
        }
        return (
          <div key={name} className="sets-singles">
            <label>
              {label} · {name}
              <Select
                value={tool?.status ?? (forbidden_tools.includes(name) ? "forbidden" : undefined)}
                placeholder="不限"
                options={[
                  { value: "succeeded", label: "必须成功" },
                  { value: "called", label: "必须调用" },
                  { value: "forbidden", label: "禁止调用" },
                ]}
                onChange={(value) => edit(value ?? "", tool)}
              />
            </label>
            {tool && (
              <>
                <label>
                  {label}操作
                  <Select
                    value={String(tool.arguments?.op ?? "") || undefined}
                    placeholder="任意操作"
                    options={operations.map((op) => ({
                      value: op,
                      label: `${operationLabels[op]}（${op}）`,
                    }))}
                    onChange={(value) => {
                      const next = { ...tool };
                      if (value) next.arguments = { op: value };
                      else delete next.arguments;
                      edit(tool.status, next);
                    }}
                  />
                </label>
                <label>
                  {label}最少次数
                  <InputNumber
                    min={1}
                    value={tool.min_calls ?? 1}
                    onChange={(value) =>
                      edit(tool.status, { ...tool, min_calls: Number(value ?? 1) })
                    }
                  />
                </label>
              </>
            )}
          </div>
        );
      })}
      {required_tools.length === 2 && (
        <label>
          两项必调工具的先后关系
          <Select
            value={ordering[0]?.[0] ?? undefined}
            placeholder="顺序不限"
            options={required_tools.map(({ name }) => ({
              value: name,
              label: `${toolLabels[name]}在前`,
            }))}
            onChange={(first) => {
              const second = required_tools.find((t) => t.name !== first)!.name;
              update(required_tools, forbidden_tools, first ? [[first, second]] : []);
            }}
          />
        </label>
      )}
    </>
  );
}

function StateConditions({
  value,
  change,
}: {
  value: NonNullable<GoldExtensions["state"]>;
  change: (next?: GoldExtensions["state"]) => void;
}) {
  const { preconditions = [], postconditions } = value;
  function update(before: typeof preconditions, after: typeof postconditions) {
    change(
      before.length || after.length
        ? {
            ...(before.length ? { preconditions: before } : {}),
            postconditions: after,
          }
        : undefined,
    );
  }
  return (
    <>
      <p className="eval-muted">执行前可留空。设置前置条件时，请同时指定至少一项执行后预期。</p>
      {stateFields.map((field) => {
        const title = fieldLabels[field];
        const before = preconditions.find((c) => c.field === field);
        const after = postconditions.find((c) => c.field === field);
        const rest = postconditions.filter((c) => c.field !== field);
        return (
          <div className="sets-singles" key={field}>
            <label>
              执行前 · {title}
              <InputNumber
                min={0}
                placeholder="不限"
                value={before?.value ?? undefined}
                onChange={(value) => {
                  const next = preconditions.filter((c) => c.field !== field);
                  if (value != null) next.push({ field, operator: "eq", value: Number(value) });
                  update(next, postconditions);
                }}
              />
            </label>
            <label>
              执行后 · {title}
              <Radio.Group
                value={after?.operator}
                optionType="button"
                buttonStyle="outline"
                options={[
                  { value: "eq", label: "等于指定值" },
                  { value: "unchanged", label: "保持不变" },
                ]}
                onChange={(event) => {
                  const operator = event.target.value;
                  if (operator === "unchanged") rest.push({ field, operator });
                  if (operator === "eq") rest.push({ field, operator, value: before?.value ?? 0 });
                  update(preconditions, rest);
                }}
              />
            </label>
            {after?.operator === "eq" && (
              <label>
                {title}预期值
                <InputNumber
                  min={0}
                  value={after.value}
                  onChange={(value) =>
                    update(preconditions, [...rest, { ...after, value: Number(value ?? 0) }])
                  }
                />
              </label>
            )}
          </div>
        );
      })}
    </>
  );
}

export function CaseExpectations({
  expected,
  environment,
  change,
}: {
  expected: GoldExtensions & Fields;
  environment: Fields;
  change: (next: Fields) => void;
}) {
  function edit<K extends keyof GoldExtensions>(key: K, value: GoldExtensions[K]) {
    const next = { ...expected };
    if (value === undefined) delete next[key];
    else next[key] = value;
    change(next);
  }
  return (
    <>
      <details className="sets-material" open={!!(expected.trajectory || expected.constraints)}>
        <summary>工具调用与预算（选填）</summary>
        <Trajectory
          value={expected.trajectory ?? {}}
          change={(value) => edit("trajectory", value)}
        />
        <label>
          本题工具调用总上限
          <InputNumber
            min={1}
            placeholder="沿用固定环境"
            value={expected.constraints?.[0].limit ?? undefined}
            onChange={(value) =>
              edit(
                "constraints",
                value != null ? [{ rule: "tool_budget", limit: Number(value) }] : undefined,
              )
            }
          />
        </label>
      </details>
      <details className="sets-material" open={!!expected.state}>
        <summary>执行前后状态（选填）</summary>
        {Array.isArray(environment.state_probes) &&
        environment.state_probes.includes("todo_plan") ? (
          <StateConditions
            value={expected.state ?? { postconditions: [] }}
            change={(value) => edit("state", value)}
          />
        ) : (
          <p className="eval-muted">请先在「回放输入」开启任务计划状态采集，再填写预期。</p>
        )}
      </details>
    </>
  );
}
