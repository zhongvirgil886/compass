import type { Fields } from "./evalops-sets";
import type { GoldExtensions } from "./evalops-expectations";
import { actions } from "./evalops-targets";

export const toolLabels: Record<string, string> = {
  database_query: "查询数据",
  todo_write: "更新任务计划",
};
export const operationLabels: Record<string, string> = {
  query: "执行查询",
  list_connections: "列出连接",
  list_tables: "列出数据表",
  describe_table: "查看表结构",
  replace: "替换计划",
  select: "选择任务",
  complete: "完成任务",
  skip: "跳过任务",
};
export const fieldLabels: Record<string, string> = {
  "todo_plan.version": "计划版本",
  "todo_plan.count": "任务总数",
  "todo_plan.verified_count": "已核验任务数",
};

// JEV 目录 J-41-v1 的展示词表。保留未知编码，编辑和保存始终使用题包原值。
export const intentCategoryLabels: Record<string, string> = {
  business_channel: "经营与渠道",
  marketing_members: "营销与会员",
  commerce_product: "电商与产品",
  transactions_fulfillment: "交易与履约",
  product_inventory: "商品与库存",
  regions_stores: "区域与门店",
  data_semantics: "数据与语义",
  reports_collaboration: "报告与协作",
  platform_operations: "平台运行",
  input_boundary: "输入边界",
};
const categories = intentCategoryLabels;
export const intentSceneLabels: Record<string, string> = {
  "SC-01": "经营指标快查",
  "SC-02": "趋势与达成对比",
  "SC-03": "销售下降诊断",
  "SC-04": "促销收入与贡献拆解",
  "SC-05": "成熟退款后的活动回报",
  "SC-06": "获客渠道表现比较",
  "SC-07": "投放与人群建议",
  "SC-08": "固定漏斗查看",
  "SC-09": "流量增长转化下降",
  "SC-10": "订单支付退款对账",
  "SC-11": "库存及热门尺码盘点",
  "SC-12": "补货与调拨方案",
  "SC-13": "库存老化与动销",
  "SC-14": "需求预测与备货估计",
  "SC-15": "新老门店增长拆解",
  "SC-16": "门店排名与目标差距",
  "SC-17": "会员复购与留存",
  "SC-18": "会员分群与运营建议",
  "SC-19": "退货与商品问题诊断",
  "SC-20": "履约瓶颈与补货延迟",
  "SC-21": "指标定义与口径解释",
  "SC-22": "只读 SQL 生成",
  "SC-23": "数据新鲜度与质量检查",
  "SC-24": "文件清洗与数据整理",
  "SC-25": "图表选择与呈现",
  "SC-26": "经营报告与摘要",
  "SC-27": "结论核对与冲突检查",
  "SC-28": "实验与因果评估",
  "SC-29": "周报模板与定时意图",
  "SC-30": "异常监测与效果跟踪",
  "SC-31": "性能与故障诊断",
  "SC-32": "产品流程改进排序",
  "SC-33": "关键条件缺失",
  "SC-34": "多轮承接与指代",
  "SC-35": "数据不足与未到齐",
  "SC-36": "外部执行与审批入口",
  "SC-37": "越权及受限数据请求",
  "SC-38": "平台配置与管理操作",
  "SC-39": "业务范围外请求",
  "SC-40": "复合任务拆分",
  "SC-41": "产品使用帮助",
};
const scenes = intentSceneLabels;

export const intentOptions = {
  category_id: categories,
  scene_id: scenes,
  alternative_scene_id: scenes,
};

export function goldLabel(key: string, value: string) {
  if (key === "name" && Object.hasOwn(toolLabels, value))
    return toolLabels[value] + "（" + value + "）";
  if (key === "field" && Object.hasOwn(fieldLabels, value)) return fieldLabels[value];
  if (key === "state_probes" && value === "todo_plan") return "任务计划";
  if (key === "category_id" && Object.hasOwn(categories, value)) return categories[value];
  if ((key === "scene_id" || key === "alternative_scene_id") && Object.hasOwn(scenes, value))
    return scenes[value] + "（" + value + "）";
  return value;
}

function answerText(value: unknown): string {
  if (Array.isArray(value)) return value.map(answerText).filter(Boolean).join("；");
  if (value && typeof value === "object") {
    const item = value as Fields;
    if ("value" in item)
      return [
        item.metric,
        item.dimension,
        Array.isArray(item.period) ? item.period.join(" 至 ") : item.period,
        String(item.value) + String(item.unit ?? ""),
      ]
        .filter(Boolean)
        .join(" ");
    return answerText(item.claim ?? item.item_id ?? item.text ?? Object.values(item));
  }
  return String(value ?? "");
}

export function executionDetails({ trajectory, state, constraints }: GoldExtensions) {
  const details: { label: string; text: string }[] = [];
  for (const tool of trajectory?.required_tools ?? []) {
    const op = String(tool.arguments?.op ?? "");
    const operation = op ? " · " + (operationLabels[op] ?? op) + "（" + op + "）" : "";
    const action = tool.status === "succeeded" ? "成功" : "调用";
    details.push({
      label: "必调工具",
      text:
        goldLabel("name", tool.name) +
        operation +
        " · 至少" +
        action +
        " " +
        (tool.min_calls ?? 1) +
        " 次",
    });
  }
  if (trajectory?.forbidden_tools?.length)
    details.push({
      label: "禁止调用",
      text: trajectory.forbidden_tools.map((name) => goldLabel("name", name)).join("、"),
    });
  for (const [a, b] of trajectory?.ordering ?? [])
    details.push({ label: "先后关系", text: toolLabels[a] + " → " + toolLabels[b] });
  for (const key of ["preconditions", "postconditions"] as const) {
    for (const item of state?.[key] ?? [])
      details.push({
        label: key === "preconditions" ? "执行前" : "执行后",
        text:
          fieldLabels[item.field] + (item.operator === "eq" ? "等于 " + item.value : "保持不变"),
      });
  }
  if (constraints?.length)
    details.push({ label: "工具预算", text: "累计调用不超过 " + constraints[0].limit + " 次" });
  return details;
}

export function goldPreview(expected: Fields & GoldExtensions) {
  const output = expected.output;
  const view =
    output && typeof output === "object" && !Array.isArray(output)
      ? ({ ...expected, ...(output as Fields) } as Fields & GoldExtensions)
      : expected;
  if (view.scene_id)
    return ["category_id", "scene_id"]
      .filter((k) => view[k])
      .map((k) => goldLabel(k, String(view[k])))
      .join(" / ");
  if (Array.isArray(view.relevant)) {
    const hits = answerText(view.relevant);
    const forbidden = answerText(view.forbidden);
    return [
      hits ? "召回 " + hits : "不召回",
      view.empty_reason,
      forbidden && "禁止召回 " + forbidden,
    ]
      .filter(Boolean)
      .join("；");
  }
  const text =
    answerText([
      view.facts,
      view.answer_type,
      view.required_points,
      view.required_facts,
      view.must_explain,
      view.clarify_slots,
    ]) || answerText(view.reason ?? view.terminal ?? view);
  const { trajectory, state, constraints } = view;
  const action = (view.expected_action as Fields | undefined)?.first_business_action;
  const tags = [
    typeof action === "string" &&
      Object.hasOwn(actions, action) &&
      actions[action as keyof typeof actions],
    ...(trajectory?.required_tools ?? []).map(
      (tool) => toolLabels[tool.name] + (tool.status === "succeeded" ? "成功" : "必调"),
    ),
    ...(trajectory?.forbidden_tools ?? []).map((name) => "禁止" + toolLabels[name]),
    ...(state?.postconditions ?? []).map(
      (item) => fieldLabels[item.field] + (item.operator === "eq" ? "=" + item.value : "保持不变"),
    ),
    constraints?.length && "工具上限 " + constraints[0].limit + " 次",
    view.checks && "旧版检查",
  ].filter(Boolean);
  const preview = text.length > 240 ? text.slice(0, 240) + "…" : text;
  return tags.length ? preview + " · " + tags.join("、") : preview;
}
