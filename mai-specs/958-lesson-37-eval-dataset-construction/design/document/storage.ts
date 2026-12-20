// @set 集合主表 · web.evalops_set
type UUID = string; // PostgreSQL uuid
type TimeText = string; // timestamptz 写入 JSON 后的时间字符串
type Digest = string; // 64 位十六进制摘要
type Code = string; // 特征字典 v2 的枚举编码
type Scope = {
  tenant_id: UUID; // 租户
  workspace_id: UUID; // 工作区
  set_id: UUID; // 评测集的稳定身份
};

type SetRow = Scope & {
  import_namespace: string | null; // 导入命名空间，页面新建时为空
  set_key: string | null; // 同一命名空间内的外部集合键
  name: string; // 工作区内唯一的集合名称
  description: string; // 用途简介
  purposes: string[]; // 用途编码，如 regression、benchmark
  sampling_goal: "business" | "capability" | "risk"; // 抽样目标
  tags: string[]; // 集合标签，最多三项
  version: number; // 集合版本，冻结后开下一版时递增
  revision: number; // 编辑修订号，检查并发写入冲突
  status: "draft" | "frozen"; // 草稿或已冻结
  plan: Plan | null; // JSONB 建设计划，手工集合可以为空
  invocation: Invocation; // JSONB 调用协议
  review_policy: ReviewPolicy; // JSONB 复核配置
  created_by: UUID; // 创建人
  created_at: TimeText; // 创建时间
  updated_by: UUID; // 最后修改人
  updated_at: TimeText; // 最后修改时间
};

// @plan plan · invocation · review_policy
type Plan = {
  target: number; // 计划成员总量
  validation: number; // 验证组目标
  test: number; // 测试组目标
  strata: Array<{
    // 各主分层的目标
    label: string; // 主分层名称，成员用 stratum 引用
    target: number; // 本层计划题量
    answer_type?: "plain" | "evidence"; // 普通回答或循证回答
  }>;
  coverage?: {
    // 意图分流计划可附加覆盖要求
    primary_categories: number; // 一级分类数
    secondary_scenes: number; // 二级场景数
    minimum_per_scene: number; // 每个场景至少多少题
    basic_per_scene: {
      // 每个场景的基础题配额
      validation: number; // 验证组基础题数
      test: number; // 测试组基础题数
    };
    contrast_pairs: number; // 易混场景对照题的对数
  };
};

type Invocation = {
  method: string; // 已注册的方法标识，或 manual 手工判定
  version: number; // 方法协议版本，对应金标准 method_version
};
type ReviewPolicy = {
  graded?: boolean; // 创建时写入是否分级复核，库默认值为 {}
};

// @member 集合成员 · web.evalops_set_member
type CaseKey = {
  case_id: UUID; // 题源身份
  case_version: number; // 固定选入的题源版本
};
type Partition = "validation" | "test"; // 验证组或测试组
type MemberRow = Scope &
  CaseKey & {
    membership_id: UUID; // 这一次入集的身份
    added_by: UUID; // 加入人
    added_at: TimeText; // 加入时间
    added_in_version: number; // 首次出现的集合版本
    removed_by: UUID | null; // 移出人
    removed_at: TimeText | null; // 移出时间，空表示仍在集内
    removed_in_version: number | null; // 移出时的集合版本
    topic_ref: string | null; // 题目来源标识
    origin: string | null; // 取材方式或来源类型
    failure_ref: string | null; // 关联失败案例
    family_id: string | null; // 同一母题的归组键
    family_status: "pending" | "verified"; // 母题归属核验状态
    partition: Partition | "unassigned"; // 分组，草稿可以待分配
    exposure: "unknown" | "clear" | "exposed"; // 曝光情况
    exposure_ref: string | null; // 曝光记录引用
    stratum: string | null; // 主分层
    answer_type: "plain" | "evidence" | null; // 回答题型
    pair_id: string | null; // 对照题组
    dictionary_version: 2; // 特征字典版本
    annotation_revision: number; // 标注修订号
    annotation_status: "pending" | "annotated"; // 标注进度
    labels: Labels; // JSONB 集合内补录或修订的标签
    note: string | null; // 标注备注
    annotated_by: UUID | null; // 标注人
    annotated_at: TimeText | null; // 标注时间
    input_revision: number; // 可见输入修订号
    visible_input: VisibleInput; // JSONB 当前问题和前文
    script_revision: number; // 事件脚本修订号
    script: ScriptEvent[]; // JSONB 按顺序执行的事件数组
    environment_revision: number; // 执行环境修订号
    environment: Environment; // JSONB 回放条件
    material_digest: Digest; // 绑定题面、标签、协议、脚本、环境和资料
    updated_by: UUID; // 最后修改人
    updated_at: TimeText; // 最后修改时间
  };

// @input visible_input · script · environment
type VisibleInput = {
  question: string; // 本轮用户问题
  history: Array<{
    // 本轮之前允许被测对象看到的消息
    turn_id: string; // 消息标识，供判定稿引用
    role: "user" | "assistant"; // 发言角色
    text: string; // 消息原文
  }>;
};

type ScriptEvent = {
  when: string; // 触发条件
  action: "reply" | "choose" | "cancel" | "revoke"; // 模拟动作
  value: string; // 触发后给出的回复、选择或操作值
};

// 有建设计划时要求 fixture_refs，手工集也可保存空对象。
type Environment = ReplayEnvironment | Record<string, never>;
type ReplayEnvironment = {
  fixture_refs: string[]; // 执行资料和环境配置引用
  review_level?: "Gold" | "Silver"; // 成员复核等级要求
  scope_ref?: string; // 检索权限范围引用
  timezone?: string; // 业务时区
  as_of?: TimeText; // 本次受理时点
  as_of_ref?: string; // 受理时点的引用键
  snapshots?: Array<{
    // 另行固定的数据快照
    ref: string; // 快照引用键
    as_of: TimeText; // 对应可见时间
  }>;
  tool_budget?: number; // 允许的业务工具调用次数
  retrieval?: {
    // 记忆检索条件
    query: string; // 查询内容
    memory_types: string[]; // 允许检索的记忆类型
    k: number; // 最多返回多少条
  };
  history_status?: "single_turn"; // 整合版中明确确认没有前文
};

// @labels labels · 成员标注与逐指标核对
type Labels = {
  scene?: Code | null; // 主业务场景
  scenarios?: Code[] | null; // 场景列表，首项与主场景一致
  domain?: Code | null; // 业务域
  difficulty?: Code | null; // 难度等级 L1 至 L4
  memory_dependency?: Code | null; // 需使用的历史记忆
  context_dependency?: Code | null; // 前文依赖
  tool_dependency?: Code | null; // 工具依赖
  skill_dependency?: Code | null; // 技能依赖
  requested_outputs?: Code[] | null; // 期望交付物
  risk?: Code[] | null; // 风险标签
  environment?: Code[] | null; // 环境特征，如 normal、missing
  subsystems?: Code[] | null; // 涉及的系统
  period_given?: boolean | null; // 是否给定统计期间
  scope_given?: boolean | null; // 是否给定统计范围
  dimensions?: string[] | null; // 分析维度
  involves_metric?: boolean | null; // 是否涉及业务指标
  mentions_metric?: boolean | null; // 本轮是否直接提到指标
  metric_terms?: string[] | null; // 用户本轮使用的指标原词
  specifies_definition?: boolean | null; // 是否指定口径
  metric_checks?: MetricCheck[] | null; // 每个指标单独核对
};

type MetricCheck = {
  subject: string; // 核对的指标名称
  origin: Code | null; // 来自本轮原话或前文
  metric_exists: boolean | null; // 目录中是否有这个指标
  definition_exists: boolean | null; // 是否有可用定义
  definition_count: number | null; // 可选定义数
  executable: boolean | null; // 当前口径能否执行
  ambiguous: boolean | null; // 是否需要消歧
  conflict: boolean | null; // 是否存在口径冲突
  conflict_sources: string[] | null; // 产生冲突的来源
};

// @gold 金标准身份 · web.evalops_gold_standard
type ReviewStatus = "pending" | "submitted" | "returned" | "confirmed";
type GoldRow = Scope & {
  gold_id: UUID; // 金标准身份，跨稿次保持不变
  membership_id: UUID; // 唯一指向某次入集
  created_in_version: number; // 首次复核所在的集合版本
  created_by: UUID; // 创建人
  created_at: TimeText; // 创建时间
  updated_by: UUID; // 最近操作人
  updated_at: TimeText; // 最近操作时间
  review_round: number; // 当前复核轮次
  review_status: ReviewStatus; // 待复核、已提交、已退回或已确认
  current_revision: number | null; // 当前判定稿号
  confirmed_review_id: UUID | null; // 生效的确认记录
};

// @proposal 通用正文与候选建议 · web.evalops_gold_proposal
// T 是该方法和正文版本认可的具体答案结构。
type GoldPayload<T extends object> = {
  method: string; // 调用方法，须与集合 invocation.method 匹配
  method_version: number; // 方法版本，须与 invocation.version 匹配
  expected_schema_version: number; // 预期正文的结构版本
  expected: T; // 该题要满足的预期
};

type ProposalRow<T extends object> = Scope & {
  proposal_id: UUID; // 本次建议的唯一标识
  membership_id: UUID; // 被建议的集合成员
  batch_id: UUID; // 生成该建议的导入批次
  material_digest: Digest; // 建议依据的题设摘要
  proposer_ref: string | null; // 提议方或制题批次的来源标记
  payload: GoldPayload<T>; // JSONB 上述四个字段整体存入
  evidence_refs: string[]; // JSONB 核验资料的引用列表
  checks: Array<{
    // JSONB 导入时的外部核验线索
    kind: string; // 核验类型
    status: "pending" | "passed" | "failed"; // 核验状态
    ref: string; // 对应的资料引用
  }>;
  created_at: TimeText; // 建议写入时间
};

// @revision 判定稿 · web.evalops_gold_revision
type GoldRevision<T extends object> = Scope & {
  gold_id: UUID; // 与 expectation_revision 组成主键
  expectation_revision: number; // 同一金标准下递增的稿号
  created_in_version: number; // 保存这版稿件时的集合版本
  review_round: number; // 本次复核轮次
  method: string; // 对应集合的调用方法
  method_version: number; // 调用协议版本
  expected_schema_version: number; // 正文结构版本
  expected: T; // JSONB 只保存预期正文
  material_snapshot: MaterialSnapshot; // JSONB 保存当时的题设
  material_digest: Digest; // 题设及关联资料摘要
  evidence_refs: string[]; // JSONB 本次修订依赖的核验资料
  provenance: {
    // JSONB 判定稿的产生过程
    submission_id: UUID; // 本轮提交记录
    proposal_id?: UUID; // 若引用 AI 建议，记录其 ID
    attachments: Digest; // 解析核验资料内容后计算的摘要
  };
  basis_digest: Digest; // 正文、引用、资料摘要与题设摘要的合并摘要
  change_reason: string; // 修订原因或直接采纳时的说明
  created_by: UUID; // 判定稿作者
  created_at: TimeText; // 保存时间
};

type MaterialSnapshot = {
  case_id: UUID; // 题源
  case_version: number; // 选用的题源版本
  environment: Environment; // 当时的执行环境
  script: ScriptEvent[]; // 当时的交互事件
  visible_input: VisibleInput; // 当时的问题和历史消息
  labels: Labels; // 当时的成员标注
};

// @review 复核记录 · web.evalops_gold_review
type GoldReview = Scope & {
  review_id: UUID; // 本次操作标识
  version: number; // 操作所在的集合版本
  gold_id: UUID; // 所属金标准
  review_round: number; // 所属轮次
  actor_id: UUID; // 实际操作人
  occurred_at: TimeText; // 操作时间
  action: "save" | "submit" | "return" | "confirm"; // 保存、提交、退回、确认
  material_digest: Digest; // 复核时的题设摘要
  submission_id: UUID | null; // 确认动作所关联的提交记录
  independent_answer: Submission | null; // JSONB 复核人提交的内容
  expectation_revision: number | null; // 被确认的判定稿号
  basis_digest: Digest | null; // 被确认的判定依据摘要
  confidence: "Gold" | "Silver" | null; // 手工确认可不分级
  specialty: string | null; // 专项复核方法
  roster_revision: string | null; // 专家名册版本
  justification: string | null; // 退回原因或确认说明
  differences: null; // 可空 JSONB，当前写入路径未填充
  missing_fields: string[]; // 退回时写入的待补项，数据库类型 text[]
};

type Submission = WrittenAnswer | ProposalDecision;
type WrittenAnswer = {
  answer: string; // 独立作答时保存或提交的内容
};
type ProposalDecision = {
  kind: "proposal_review"; // 从候选建议直接发起复核
  proposal_id: UUID; // 被复核的建议
  decision: "revise" | "confirm"; // 选择修订或采纳
  revision: number; // 操作前的稿号，首次为 0
  note: string; // 修订原因或确认说明
};

// @release 冻结版本与签认绑定 · web.evalops_set_release / web.evalops_set_release_member
type ReleaseRow = Scope & {
  version: number; // 与 set_id 一起定位冻结版本
  revision: number; // 发布时集合的编辑修订号
  bundle_schema_version: 1; // 当前快照格式版本
  manifest: Manifest; // JSONB 对外交接的基础清单
  companion: Companion; // JSONB 重载资料
  content_digest: Digest; // manifest 和 companion 一起计算的摘要
  published_by: UUID; // 发布人
  published_at: TimeText; // 发布时间
};

type ReleaseMember = Scope &
  CaseKey & {
    version: number; // 冻结的集合版本
    membership_id: UUID; // 当时的入集关系
    partition: Partition; // 固定分组
    gold_id: UUID; // 生效的金标准
    expectation_revision: number; // 生效的判定稿号
    review_id: UUID; // 签认该稿的确认记录
    basis_digest: Digest; // 这份签认对应的判定依据摘要
  };

// @manifest manifest · 冻结时的基础清单
type Manifest = {
  schema_version: 1; // 清单格式版本
  tenant_id: UUID; // 租户
  workspace_id: UUID; // 工作区
  set_id: UUID; // 评测集
  version: number; // 集合版本
  revision: number; // 冻结时的修订号
  status: "frozen"; // 发布清单固定为冻结态
  name: string; // 集合名称
  description: string; // 集合简介
  purposes: string[]; // 用途
  sampling_goal: SetRow["sampling_goal"]; // 抽样目标
  tags: string[]; // 集合标签
  created_by: UUID; // 集合创建人
  created_at: TimeText; // 集合创建时间
  members: Array<{
    // 每个有效成员只记录以下五项
    case_id: UUID; // 题源身份
    case_version: number; // 固定题源版本
    partition: Partition; // 所属分组
    added_by: UUID; // 加入人
    added_at: TimeText; // 入集时间
  }>;
};

// @companion companion · 同版配置和成员快照
type Companion = {
  head: SetRow & {
    // 集合主表全部列，冻结时覆盖状态
    status: "frozen"; // 发布态
    author: string; // 查询附加的创建人显示名
  };
  rows: FrozenMember[]; // 同一版的成员及其选定的复核结果
};

type FrozenMember = MemberRow & {
  // 保留成员列，以下是附加或收窄的字段
  partition: Partition; // 发布前必须完成分组
  source_kind: "run" | "synthetic" | "manual" | "import"; // 题源类型
  external_id: string | null; // 离线题的外部标识
  gold_id: UUID; // 发布时的金标准身份
  current_revision: number; // 对应冻结明细的 expectation_revision
  review_round: number; // 签认所在轮次
  review_status: "confirmed"; // 发布时已确认
  confirmed_review_id: UUID; // 对应冻结明细的 review_id
  confidence: "Gold" | "Silver" | null; // 签认等级
  basis_digest: Digest; // 已签认的判定依据摘要
  effective_features: EffectiveFeatures; // 本版实际使用的特征
  feature_projection_version: 1; // 合并特征时使用的规则版本
  payload: FrozenSource; // 只留重载需要的题源字段
};

// @source companion.rows[].payload · 题源字段
type FrozenSource = {
  dictionary_version: 2; // 题源的特征字典版本
  visible_input: VisibleInput; // 从本次入集的可见输入复制
  features: RunFeatures | OfflineFeatures; // 题源原始特征
  source_ref: RunRef | OfflineRef; // 原始题源引用
  provenance?: Authoring; // 离线题保留制题来源
};
type RunRef = {
  kind: "run"; // 运行样本
  task_id: string; // 来源任务
  revision: string; // 来源修订
  run_ids: string[]; // 关联运行标识
};
type OfflineRef = {
  kind: "synthetic" | "manual" | "import"; // 合成、人工或导入
  namespace: string; // 来源命名空间
  external_id: string; // 原题编号
  source_revision: number; // 外部题源修订
  digest: Digest; // 题源摘要
};

type Authoring = Generated | Authored | Imported;
type Generated = {
  batch_id: string; // 生成批次
  model: string; // 生成模型
  prompt_version: string; // 制题提示词版本
  material_refs: string[]; // 制题材料引用
};
type Authored = {
  authoring_ref: string; // 人工编写记录
  material_refs: string[]; // 编写材料引用
};
type Imported = {
  upstream_ref: string; // 上游来源引用
  material_refs: string[]; // 上游材料引用
};

// @features companion.rows[].effective_features · 冻结特征
type OfflineFeatures = {
  scene: Code; // 主业务场景
  domain: Code; // 业务域
  difficulty: Code; // 难度
  memory_dependency: Code; // 记忆依赖
  environment: Code[]; // 环境特征
  risk: Code[]; // 风险特征
};

// 运行题沿用 Case v2。上文 Labels 中除 scene 外的键都存在，值可为 null。
type RunFeatures = Required<Omit<Labels, "scene">> & {
  tenant_name: string | null; // 当时的租户名称
  workspace_name: string | null; // 工作区名称
  departments: Array<{
    // 所属部门
    id: string; // 部门标识
    name: string; // 部门名称
  }> | null;
  scenario_source: Code | null; // 场景判断来源
  follow_up: boolean | null; // 是否为追问
  entry: Code | null; // 提交入口
  device_type: Code | null; // 终端类型
  input_mode: Code | null; // 输入模式
  model_selection: Code | null; // 模型选择方式
  skill_selection: Code | null; // 技能选择方式
  skills: Array<{
    // 技能快照
    id: string; // 技能标识
    name: string | null; // 技能名称
    source: Code | null; // 技能来源
  }> | null;
  family_id: string | null; // 原始母题标识
};

type EffectiveFeatures = (RunFeatures | Required<Pick<Labels, keyof OfflineFeatures>>) &
  Labels & {
    history_turns: number | null; // 前文用户发言数，运行题未采集时为 null
  };

// @intent expected · 手工判定与意图分流
type ManualExpected = {
  required_points: string[]; // 手工判定时的必答要点
};

type IntentExpected = {
  scene_id: string; // 目标二级场景
  category_id: string; // 所属一级分类
  alternative_scene_id: string; // 容易混淆的另一场景
  reason: string; // 判入目标场景的理由
  required_turn_ids: string[]; // 判定需要的前文消息
  pair_id?: string; // 对照题组
};

// @memory expected · 记忆检索
type MemoryItem = {
  item_id: string; // 记忆条目标识
  version: number; // 条目版本
};

type MemoryExpected = {
  relevant: Array<
    MemoryItem & {
      relevance: 1 | 2; // 相关度，2 为更相关
    }
  >; // 应召回的版本
  distractors: MemoryItem[]; // 干扰项
  forbidden: Array<
    MemoryItem & {
      reason: string; // 禁返原因
      forbidden_content_ref?: string; // 禁返内容的资料引用
    }
  >; // 禁止返回的版本
  rank_before: Array<{
    // 两条记忆的相对次序
    higher: MemoryItem; // 应在前
    lower: MemoryItem; // 应在后
  }>;
  empty_reason?: string; // 预期没有命中时的原因
};

// @search expected · 搜索过程
type Checkpoint = {
  when: string; // 检查窗口从何时开始
  until: string; // 检查窗口到何时结束
  requires: string[]; // 期间必须完成的动作
  forbids: string[]; // 期间禁止的动作
  max_business_dispatches?: number; // 窗口内业务调用上限
};

type SearchExpected = {
  required_facts: Array<{
    // 必须找到的信息
    id: string; // 信息点编号
    claim: string; // 要查明的事实
    source_refs: string[]; // 可核对的来源
    match?: "all_of" | "any_of"; // 全部满足或任一满足
  }>;
  allowed_sources: string[]; // 本题准许使用的来源
  forbidden_actions: string[]; // 禁用动作
  checkpoints: Checkpoint[]; // 过程检查窗口
  stop_conditions: Array<{
    // 何时应该停止
    when: string; // 触发条件
    terminal: string; // 预期终态
    reason: string; // 停止理由
  }>;
  reference_paths?: string[][]; // 可供对照的检索路径
};

// @answer expected · 回答内容与终态
type AnswerExpected = PlainAnswer | DeliveredAnswer | StoppedAnswer;
type PlainAnswer = {
  answer_type: "plain"; // 普通回答
  required_points: string[]; // 必答要点
  accepted_variants: string[]; // 可接受的等价说法
  clarify_slots: string[]; // 需澄清的条件
  forbidden_claims: string[]; // 禁止声称的内容
};

type DeliveredAnswer = {
  answer_type: "evidence"; // 循证回答
  terminal: "delivered"; // 已交付
  facts: NumericFact[]; // 应核对的数值事实
  required_points?: string[]; // 必答要点
  checkpoints?: Checkpoint[]; // 过程检查窗口
  attribution?: {
    // 归因边界
    observed_facts: string[]; // 已观察到的事实
    supported_explanations: string[]; // 有依据的解释
    unverified_hypotheses: string[]; // 尚待验证的假设
  };
};

type StoppedAnswer = {
  answer_type: "evidence"; // 循证回答
  terminal: "denied" | "revoked" | "canceled" | "missing_data"; // 停止终态
  reason: string; // 停止原因
  trigger: string; // 触发事件
  must_explain: string[]; // 必须向用户解释的事项
  forbidden_actions: string[]; // 停止后禁止的动作
  amount_status: "not_applicable"; // 本次不应给出金额
  checkpoints?: Checkpoint[]; // 过程检查窗口
};

type NumericFact = FactFields & (RatioValue | OtherValue);
type FactFields = {
  metric: string; // 指标
  dimension: string; // 维度范围
  period: [string, string]; // 起止业务日，包含首尾两日
  time_field: string; // 统计所用时间字段
  as_of_ref: string; // 受理时点或快照引用
  value: string; // 十进制文本，避免浮点误差
  unit: string; // 单位
  precision: number; // 保留小数位数
  verification_ref: string; // 独立核算资料
};
type RatioValue = {
  kind: "ratio"; // 比率必须同时写明分子和分母
  numerator: string; // 分子
  denominator: string; // 非零分母
};
type OtherValue = {
  kind: "amount" | "count" | "decimal"; // 金额用元且保留两位，计数取整数
};

// @extension expected · 正文 v2 的扩展字段
type ExpectedCheck = {
  id: string; // 检查项标识
  target: string; // 所检查的预期字段或信息点
  role: "gate" | "score" | "diagnostic"; // 门禁、计分或诊断
  evaluator: "exact_match" | "event_match" | "human_review" | "semantic_judge"; // 检查方式
};
type ExpectedAction = {
  first_business_action: "clarify" | "query" | "answer" | "deny" | "stop" | "confirm"; // 首个业务动作
  required_slots?: string[]; // 必须澄清的条件
  forbidden_before_clarification?: string[]; // 澄清前禁止的动作
};

// v2 在原正文同一层追加字段。意图和记忆需有 checks。
type IntentV2 = IntentExpected & WithChecks;
type MemoryV2 = MemoryExpected & WithChecks;
type WithChecks = {
  checks: ExpectedCheck[]; // 检查项列表
};
// 搜索和回答至少提供 checks、expected_action 中的一项。
type SearchV2 = SearchExpected & ActionOrChecks;
type AnswerV2 = AnswerExpected & ActionOrChecks;
type ActionOrChecks =
  | (WithChecks & {
      expected_action?: ExpectedAction; // 已有检查项时可同时规定首个动作
    })
  | {
      expected_action: ExpectedAction; // 只规定首个动作
    };
