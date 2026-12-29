# 第 39 课｜实验保存、独立试次和判分的代码设计

v4.0 · 与 [技术方案](TECH_DESIGN.md) 和 [验收条件](../spec/PRD.md) 对照阅读。下列伪代码说明实现边界，业务实现以 Web 和 Agent 的源码为准。

## 1. 读写契约

| 入口                       | 实现责任                                                                                                                                    |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `sets/publish.ts`          | 预检、发布接收成对的 standardId 和 standardVersion，核对发布记录、方法与版本，在 companion 内固定引用与摘要。预检和提交采用相同的摘要算法。 |
| `execution/experiments.ts` | 读取可见版本和不可用原因，验证唯一配套标准，按工作区保存和列出实验。                                                                        |
| `execution/commands.ts`    | 严格解析命令，拒绝多集和比较，先命中幂等请求，再保存实验、运行及试次。                                                                      |
| `execution/preflight.ts`   | 逐题核对 v4、材料、输入、授权和分区。对实际入选题估算预算。                                                                                 |
| `execution/coordinator.ts` | 派发题设和目标，区分每题重复序号与网络尝试。                                                                                                |
| `execution/report.ts`      | 按题聚合，按运行生成分析快照，支持 Markdown 与 JSON。                                                                                       |

GET `jobs/options` 返回评测集候选、锁定的标准引用、不可用原因、可选验证题号及可用模型。GET `jobs/experiments` 返回实验列表。POST `jobs` 以 action 区分 save_experiment、preflight、create、prepare_clone、cancel 和 retry_failed。创建和预检共用输入，实验名称与说明在保存和启动时提交。

```typescript
type ExperimentInput = {
  mode: "single";
  bindings: [
    {
      setId: string;
      setVersion: number;
      standardId: string;
      standardVersion: number;
      partition: "validation" | "test";
      sampleStrategy: "full" | "stratified_cap" | "explicit_ids";
      sampleSeed?: string;
      sampleCap?: number;
      explicitCaseIds?: string[];
      repeatCount: 1 | 2 | 3;
      metrics: ("pass_rate" | "mean_score" | "pass_at_k" | "pass_pow_k")[];
    },
  ];
  targetA: EvalTargetConfig;
  judgeProviderId?: string | null;
  budget: EvalJobBudget;
};
```

服务端负责约束集合长度、枚举、互斥字段及标准匹配。判分方式从发布定义推导。验证题号在预检时重新求交并核对数量。测试集拒绝抽样参数。单次模式不接受 K 指标。模型裁判需要可用模型，E02 的 `memory_top_k` 只覆盖送往适配器的检索参数。

## 2. 实验定义与事务

`web.evalops_experiment` 存当前配方和 revision。运行的 `target_config` 记录实验 ID、修订号和说明。绑定与题目快照存储实际配置、金标和执行计划。修改实验不会更新历史绑定。数据库所有者执行 0020 迁移，运行角色无删除和 DDL 权限。

```mermaid 启动事务
flowchart TD
  A["校验工作区及写权限"] --> B{"已处理的请求键"}
  B -->|是| C["返回已有运行"]
  B -->|否| D["复核冻结清单和选题"]
  D --> E["检查实验修订号"]
  E --> F["保存实验及运行快照"]
  F --> H["逐题生成 K 个独立试次"]
  H --> I["提交后交给协调器"]
```

更新时先在当前工作区锁定实验。旧版编辑冲突返回可恢复错误。未更改的配方复跑沿用修订号。save_experiment 只写定义。创建同时固化标准依赖，检查失败时事务整体回滚。独立创建请求使用新的幂等键。

## 3. 从题目到试次

```typescript
function expandTrials(caseIds: string[], k: number) {
  return caseIds.flatMap((caseId) =>
    Array.from({ length: k }, (_, index) => ({
      caseId,
      repeatIndex: index + 1,
    })),
  );
}
```

服务端使用固定种子对每层排序，再轮询抽取。Agent 的领取和写回沿用租约机制。调度重试只增加 attempt，终判使用同一试次最近有效结果。执行失败和业务答错分开保存。E02 沙箱按试次装载和清理，另存 item_id、version 映射。原始材料引用不得作为 Memory 的未知写入参数。

### 资料的两个读取入口

`sets/materials.ts` 的 `readMaterials` 给核验侧返回登记原文。`readRuntimeMaterials` 只处理题设 `fixture_refs`，读取明确授权的 `runtimeText`，校验 `runtimeDigest`、可见范围、有效期、分区和长度。预检把各题摘要固化到 `sourceDigestByCaseId`，协调器派发前重新读取。被测侧收到的 `source_materials` 只含 ref 与 text。缺少执行授权的材料保留核验用途。

`adapters.py` 对搜索、回答固定关闭线上长期记忆，并记录实际提供的资料、工具回执和多轮澄清。`sources` 记录本次提供的资料引用，`tool_sources` 记录工具名称。`judge.py` 对 `evalops-v4` 观测按条件逐项返回判断。`grading.ts` 只接受已观察来源，`evalops-trial.ts` 独立核对结构化门槛，文字条件按编号关联判定。缺少完整轨迹或语义依据时转入复核。实际运行状态、工具行为和预算由程序核对。

`queue.py` 在候选任务限额前排除没有可领取试次、仍在退避和并发已满的任务。已结束任务不会占满候选窗口。Memory 试次按实际检索 Top K 派发、判分、复核和重评。清扫失败返回执行错误。

## 4. 结果怎样成为报告

```mermaid 从执行到修订
flowchart LR
  T["Trial"] --> E["Observation"]
  E --> J["规则或量规"]
  J --> G["Grading Run"]
  G --> R["报告 rev.1"]
  E --> H["复核或重评"]
  H --> N["新增判分"]
  N --> S["报告 rev.2"]
```

只读取冻结的 v4 定义与 `expected.output`。原生方法通过各自的计算器核对，声明式规则继续核查字段、轨迹和前置条件。系统事实优先，裁判不可改写，裁判只为授权维度给出档位。缺项、不可评和基础设施异常需单独标记。重评复用观测，禁止在分析层重放业务调用。

```typescript
function completeCase(verdicts: ("passed" | "failed")[]) {
  return {
    passAtK: verdicts.some((v) => v === "passed"),
    passPowK: verdicts.every((v) => v === "passed"),
  };
}
```

Pass@K 取同一题各次结果的逻辑或，Pass^K 取逻辑与。上述函数仅处理已核对序号且已判齐的非空分组。缺题、缺序号、重复序号与待复核应先处理。每题权重相同，分母取题数。切片单列去重题数与试次数。可用性理由、选中指标、抽样、目标和版本写入快照。报告组件与导出读相同快照，禁止写死单次采样。

## 5. 改造和验证顺序

先备份、恢复演练，校验 DDL 和发布绑定，再接入单集实验、运行时和分析。仅对选定课程工作区执行四套资产重建。检查 292 道参考内容和配套标准后，分别在浏览器启动小范围实验、检查分区、复跑、导出和修订。真实模型、合成故障与单测各自记录覆盖。

## 6. 复审约束

原生方法的字段定义校验参考答案结构，具体观测由适配器投影。显式比较和过程约束优先。启动幂等限定工作区和配置指纹，同键异参返回冲突。显式模型、快照和标准失效时拒绝静默替换。
