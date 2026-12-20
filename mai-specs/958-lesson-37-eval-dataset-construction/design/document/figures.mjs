// 第 37 课阅读版。图内的实体和基数按 web/main 0014 绘制。
const ink = "#173e34",
  green = "#23624f",
  muted = "#466459",
  blue = "#265979",
  amber = "#905316";
const colors = {
  pine: [green, "#e8f3ed", "#9cc4b1"],
  sea: [blue, "#eaf3f9", "#aecbda"],
  ochre: [amber, "#fcf3e4", "#dec19b"],
};
const box = (x, y, w, h, fill = "#fff", stroke = "none", r = 12) =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}" stroke="${stroke}"/>`;
const text = (x, y, value, size = 16, fill = ink, weight = 500, anchor = "middle", mono = false) =>
  `<text x="${x}" y="${y}" text-anchor="${anchor}" font-size="${size}" fill="${fill}" font-weight="${weight}"${mono ? ' font-family="SFMono-Regular,Consolas,monospace"' : ""}>${value}</text>`;
const line = (d, dash = false, arrow = true) =>
  `<path d="${d}" stroke="${dash ? "#789689" : green}" stroke-width="1.8" fill="none" stroke-linejoin="round"${dash ? ' stroke-dasharray="6 5"' : ""}${arrow ? ' marker-end="url(#arrow)"' : ""}/>`;
const label = (x, y, s, w) =>
  box(x - w / 2, y - 15, w, 23, "#fff", "none", 6) + text(x, y + 2, s, 14, green, 600);
function figure(title, height, items) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1080 ${height}" font-family="-apple-system, BlinkMacSystemFont, PingFang SC, Microsoft YaHei, sans-serif">
<title>${title}</title>
<defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0 0L10 5L0 10Z" fill="${green}"/></marker></defs>
${items.flat().join("\n")}
</svg>`;
  return { title, svg };
}
function moduleBox(x, y, w, title, caption, tone = "pine") {
  const [color, fill, border] = colors[tone];
  return (
    box(x, y, w, 80, fill, border) +
    text(x + w / 2, y + 32, title, 18, color, 700) +
    text(x + w / 2, y + 58, caption, 15, muted)
  );
}
const architecture = figure("从两种题源到一份冻结版本", 526, [
  box(4, 5, 1072, 116, "#f6f9fa", "#dae6eb", 16),
  box(4, 160, 1072, 184, "#f4f8f4", "#d2e2d8", 16),
  box(4, 385, 1072, 136, "#f5f7f3", "#d2e2d8", 16),
  text(74, 55, "输入", 19, blue, 700),
  text(74, 80, "题源与操作", 14, muted),
  text(74, 241, "Web", 20, green, 700),
  text(74, 266, "业务与权限", 14, muted),
  text(74, 445, "PostgreSQL", 16, green, 700),
  text(74, 469, "web/main", 14, muted, 600, "middle", true),
  moduleBox(153, 23, 287, "离线制题 · CLI", "题面、环境、脚本与 AI 建议", "sea"),
  moduleBox(459, 23, 287, "运行取样 · Agent", "从 agent/main 读取已结算任务", "sea"),
  moduleBox(765, 23, 287, "管理界面 · Web", "建集、标注、复核、发布", "sea"),
  line("M296 103 V183"),
  label(296, 145, "导入脚本", 80),
  line("M602 103 V183"),
  label(602, 145, "内部 HTTP", 98),
  line("M909 103 V183"),
  label(909, 145, "管理 API", 90),
  box(153, 184, 899, 37, green, "none", 8),
  text(602, 209, "EvalOps  ·  校验租户、工作区、操作人和来源权限", 16, "#fff", 650),
  [252, 486, 720, 954].map((x) => line(`M${x} 221 V243`)),
  moduleBox(153, 244, 198, "候选样本库", "固定 Case 与题源版本"),
  moduleBox(387, 244, 198, "评测集管理", "按集合新增成员"),
  moduleBox(621, 244, 198, "金标准复核", "分开保存建议与签认", "ochre"),
  moduleBox(855, 244, 198, "版本管理", "预检、冻结与重载"),
  [351, 585, 819].map((x) => line(`M${x} 284 h34`)),
  [252, 486, 720, 954].map((x) => line(`M${x} 324 V409`)),
  ["写入或复用", "关联题源", "按成员修订", "按版本固定"].map((s, i) =>
    label(252 + i * 234, 369, s, 90),
  ),
  moduleBox(153, 410, 198, "题源与批次", "case · import_batch"),
  moduleBox(387, 410, 198, "集合与成员", "set · set_member"),
  moduleBox(621, 410, 198, "判定稿与复核记录", "gold_revision · gold_review", "ochre"),
  moduleBox(855, 410, 198, "冻结清单与明细", "set_release · 成员快照"),
  text(603, 511, "管理数据由 Web 写入。运行原文与轨迹留在 Agent 库，回看时重新验权。", 14, muted),
]);

// 每个面板只列关系键及核心数据，列类型与 0014 保持一致。
function entity(col, row, name, role, fields, tone = "pine") {
  const x = 12 + 382 * col,
    y = 16 + 322 * row;
  const [color, fill, border] = colors[tone];
  return [
    box(x, y, 292, 74 + fields.length * 28, "#fff", border),
    box(x + 1, y + 1, 290, 62, fill, "none", 11),
    text(x + 14, y + 24, role, 15, color, 700, "start"),
    text(x + 14, y + 48, "evalops_" + name, 15, color, 650, "start", true),
    ...fields.map(([key, field, type], i) => {
      const top = y + 86 + 28 * i;
      return (
        (i
          ? line(`M${x + 13} ${top - 19} h266`, true, false).replace(
              'stroke-width="1.8"',
              'stroke-width=".45"',
            )
          : "") +
        text(x + 15, top, key, 12, color, 700, "start") +
        text(x + 62, top, field, 14, ink, 500, "start", true) +
        text(x + 279, top, type, 13, muted, 500, "end", true)
      );
    }),
  ].join("");
}
const member = (col) =>
  entity(col, 0, "set_member", "集合成员 · 一次入集", [
    ["PK", "membership_id", "uuid"],
    ["FK", "set_id", "uuid"],
    ["FK", "case_id", "uuid"],
    ["FK", "case_version", "int"],
    ["", "partition", "text"],
    ["", "visible_input", "jsonb"],
  ]);
const er1 = figure("ER ①  ·  题源复用、入集与导入回执", 596, [
  entity(
    0,
    0,
    "case",
    "候选题源 · 复用已有表",
    [
      ["PK", "case_id", "uuid"],
      ["", "case_version", "int"],
      ["", "source_kind", "text"],
      ["", "task_id", "text"],
      ["", "source_revision", "int"],
      ["", "payload", "jsonb"],
    ],
    "sea",
  ),
  member(1),
  entity(2, 0, "set", "评测集 · 当前版本", [
    ["PK", "set_id", "uuid"],
    ["", "version", "int"],
    ["", "revision", "int"],
    ["", "status", "text"],
    ["", "plan", "jsonb"],
    ["", "invocation", "jsonb"],
  ]),
  entity(
    0,
    1,
    "import_batch",
    "离线导入 · 批次回执",
    [
      ["PK", "batch_id", "uuid"],
      ["", "package_id", "text"],
      ["", "package_revision", "int"],
      ["", "content_digest", "text"],
      ["", "plan_digest", "text"],
      ["", "receipt", "jsonb"],
    ],
    "sea",
  ),
  entity(
    1,
    1,
    "gold_proposal",
    "可选的 AI 建议",
    [
      ["PK", "proposal_id", "uuid"],
      ["FK", "membership_id", "uuid"],
      ["FK", "batch_id", "uuid"],
      ["", "material_digest", "text"],
      ["", "payload", "jsonb"],
      ["", "checks", "jsonb"],
    ],
    "ochre",
  ),
  entity(2, 1, "set_change", "集合变更 · 请求回执", [
    ["PK", "change_id", "uuid"],
    ["FK", "set_id", "uuid"],
    ["", "revision", "int"],
    ["", "request_id", "uuid"],
    ["", "action", "text"],
    ["", "receipt", "jsonb"],
  ]),
  line("M304 138 H392"),
  label(349, 123, "1 → N", 61),
  line("M776 138 H688"),
  label(731, 123, "N ← 1", 61),
  line("M540 258 V336"),
  label(540, 302, "1 → N  ·  关联建议", 143),
  line("M922 258 V336"),
  label(922, 302, "1 → N  ·  记录操作", 144),
  line("M304 459 H392"),
  label(349, 444, "1 → N", 61),
]);

const er2 = figure("ER ②  ·  冻结成员与签认稿的绑定关系", 680, [
  member(0),
  entity(
    1,
    0,
    "gold_standard",
    "金标准 · 当前指针",
    [
      ["PK", "gold_id", "uuid"],
      ["FK U", "membership_id", "uuid"],
      ["", "review_status", "text"],
      ["", "review_round", "int"],
      ["FK", "current_revision", "int"],
      ["FK", "confirmed_review_id", "uuid"],
    ],
    "ochre",
  ),
  entity(
    2,
    0,
    "gold_revision",
    "判定稿 · 逐稿追加",
    [
      ["PK/FK", "gold_id", "uuid"],
      ["PK", "expectation_revision", "int"],
      ["", "method", "text"],
      ["", "expected", "jsonb"],
      ["", "material_snapshot", "jsonb"],
      ["", "basis_digest", "text"],
    ],
    "ochre",
  ),
  entity(
    0,
    1,
    "set_release",
    "冻结版本 · 引用评测集",
    [
      ["PK/FK", "set_id", "uuid"],
      ["PK", "version", "int"],
      ["", "revision", "int"],
      ["", "bundle_schema_version", "int"],
      ["", "manifest", "jsonb"],
      ["", "companion", "jsonb"],
      ["", "content_digest", "text"],
      ["", "published_by", "uuid"],
      ["", "published_at", "timestamptz"],
    ],
    "sea",
  ),
  entity(
    1,
    1,
    "set_release_member",
    "冻结明细 · 每题一行",
    [
      ["PK/FK", "set_id", "uuid"],
      ["PK/FK", "version", "int"],
      ["PK/FK", "case_id", "uuid"],
      ["FK", "case_version", "int"],
      ["FK", "membership_id", "uuid"],
      ["FK", "gold_id", "uuid"],
      ["FK", "expectation_revision", "int"],
      ["FK", "review_id", "uuid"],
      ["FK", "basis_digest", "text"],
    ],
    "sea",
  ),
  entity(
    2,
    1,
    "gold_review",
    "复核事件 · 含签认与退回",
    [
      ["PK", "review_id", "uuid"],
      ["FK", "gold_id", "uuid"],
      ["FK", "expectation_revision", "int"],
      ["FK", "submission_id", "uuid"],
      ["FK", "basis_digest", "text"],
      ["FK", "material_digest", "text"],
      ["", "actor_id", "uuid"],
      ["", "action", "text"],
      ["", "confidence", "text"],
    ],
    "ochre",
  ),
  line("M304 134 H392"),
  label(349, 119, "1 → 0..1", 77),
  line("M686 134 H774"),
  label(731, 119, "1 → N", 65),
  line("M540 258 V336"),
  label(540, 302, "1 → N", 69),
  line("M158 258 V298 H426 V336"),
  label(285, 283, "1 → N  ·  保留成员", 148),
  line("M922 258 V336"),
  label(922, 302, "0..1 → N  ·  签认必填", 163),
  line("M675 258 V298 H790 V336"),
  label(731, 283, "1 → N", 68),
  line("M304 500 H392"),
  label(349, 485, "1 → N", 61),
  line("M776 500 H688"),
  label(731, 485, "N ← 1", 61),
]);
const lanes = [117, 393, 676, 956];
function arrow(y, start, end, caption, back = false) {
  const x = lanes[start],
    dest = lanes[end];
  return (
    line(`M${x} ${y} H${dest + (x < dest ? -3 : 3)}`, back) +
    (Math.abs(start - end) > 1 ? box(lanes[1] - 4, y - 26, 8, 21) : "") +
    text((x + dest) / 2, y - 11, caption, 15, back ? muted : ink, 550)
  );
}
function phase(y, caption) {
  return (
    box(5, y, 1070, 32, "#edf4ee", "none", 6) + text(22, y + 22, caption, 15, green, 650, "start")
  );
}
const sequence = figure("导入、签认、发布和重载的调用时序", 750, [
  ["制题人 · 导入脚本", "复核人 · Web 界面", "Web · EvalOps", "PostgreSQL · web/main"].map(
    (s, i) =>
      box(lanes[i] - 113, 6, 226, 50, i === 3 ? blue : green) +
      text(lanes[i], 37, s, 16, "#fff", 650) +
      line(`M${lanes[i]} 56 V740`, true, false),
  ),
  phase(73, "01   导入草稿   /   先预检，再按两份摘要提交"),
  arrow(145, 0, 2, "提交离线包 · 只读预检"),
  arrow(184, 2, 3, "查权限、题源与已有草稿"),
  arrow(223, 2, 0, "返回题包内容摘要和变更计划摘要", true),
  arrow(262, 0, 2, "携两份摘要提交 · 冲突时重新预检"),
  arrow(301, 2, 3, "同一事务写题、集、成员和建议"),
  arrow(340, 2, 0, "返回批次回执与映射 · 同包重放沿用回执", true),
  phase(359, "02   复核成员   /   以验证组为例，独立核验在查看 AI 建议前完成"),
  arrow(431, 1, 2, "提交独立稿或复核已有建议"),
  arrow(470, 2, 3, "记录复核动作，保存判定稿"),
  arrow(509, 1, 2, "提交确认说明和目标稿次"),
  arrow(548, 2, 3, "核验资格并写签认，更新指针"),
  phase(569, "03   发布版本   /   预检失败留在草稿，摘要变化需重新预检"),
  arrow(640, 1, 2, "预检后按内容摘要确认发布"),
  arrow(684, 2, 3, "写冻结清单和明细，置为 frozen"),
  arrow(728, 2, 1, "按版本重载 · 复查当前权限", true),
]);
const lifecycle = figure("金标准复核与评测集版本的状态变化", 523, [
  box(4, 5, 1072, 295, "#f6f9f6", "#d5e4dc", 16),
  text(26, 38, "金标准", 19, green, 700, "start"),
  text(120, 38, "review_status", 15, muted, 500, "start", true),
  moduleBox(26, 83, 186, "待复核", "pending"),
  moduleBox(304, 83, 186, "已提交", "submitted", "ochre"),
  moduleBox(582, 83, 186, "已确认", "confirmed", "pine"),
  moduleBox(866, 83, 186, "已退回", "returned", "sea"),
  line("M212 123 H302"),
  label(258, 107, "提交", 46),
  line("M490 123 H580"),
  label(536, 107, "签认", 46),
  line("M397 83 V62 H959 V81"),
  label(677, 65, "退回并记录缺项", 140),
  line("M959 163 V197 H397 V165"),
  label(825, 200, "补齐后重新提交", 139),
  line("M675 163 V237 H119 V165"),
  label(398, 240, "分组变化或标注改变材料摘要 · 复核轮次加一", 320),
  text(
    539,
    278,
    "直接采纳 AI 建议时，系统在同一事务内记录提交、保存判定稿并签认。暂存独立稿只追加记录。",
    15,
    muted,
  ),
  box(4, 320, 1072, 198, "#f5f9fb", "#d4e3ea", 16),
  text(26, 352, "评测集", 19, blue, 700, "start"),
  text(120, 352, "status", 15, muted, 500, "start", true),
  moduleBox(26, 377, 215, "草稿 · v1", "draft", "sea"),
  moduleBox(432, 377, 215, "冻结 · v1", "frozen", "pine"),
  moduleBox(837, 377, 215, "新草稿 · v2", "draft", "sea"),
  line("M241 418 H430"),
  label(337, 403, "通过预检并发布", 132),
  line("M647 418 H835"),
  label(742, 403, "新建下一版", 114),
  text(
    539,
    492,
    "每个有效成员都要通过分组、可见性和签认检查。新版本继续编辑，旧版本按原稿次只读重载。",
    15,
    muted,
  ),
]);
export const drawings = { architecture, er1, er2, sequence, lifecycle };
