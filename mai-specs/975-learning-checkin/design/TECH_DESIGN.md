# 技术方案：Home 学习打卡工具

> Feature：975 | Profile：simple | 状态：draft | 代码基线：`main@ce360a9`，工作区仅有 `.gitignore`、`.my-ai-infra.json`、`mai-specs/` 的未提交改动，`apps/home` 无改动
> 需求来源：[PRD](../spec/PRD.md)（2026-11-18） | 模板来源：`.claude/skills/my-create-design/assets/templates/TECH_DESIGN.simple.tmpl.md`（项目无 simple 覆盖模板）

返回 [BRIEF](../BRIEF.md)

## 需求依据与验收

需求范围与 AC-01～AC-09 以 [PRD](../spec/PRD.md) 为唯一维护源，本文只引用编号。S-001～S-003 分别对应 AC-01～AC-03。

## 最小实现方案

纯前端，只改 `apps/home`，不新增依赖、不加后端或共享包。

| 位置 | 现状 | 本次 |
|---|---|---|
| `src/lib/checkin.ts` | 无 | 新增纯逻辑：校验、判重、排序、解析、写入。不依赖 React、DOM 或其他模块，`node --test` 可直接导入 |
| `src/components/checkin-tool.tsx` | 无 | 新增客户端组件：表单 + 历史，调用逻辑模块 |
| `src/app/learning/page.tsx` | 5 个章节 | `chapters` 在 `ready` 后插入 `["checkin", "学习打卡"]`；插入 `<section id="checkin">` |
| `src/components/checkin-tool.module.css` | 无 | 新增组件样式（与组件同目录，不让组件反向依赖页面样式）：两栏，≤ 900px 单栏 |
| `tests/checkin.test.mjs` | 无 | 新增 S-001～S-003 与 AC-04～AC-07 单测 |

复用点：

- 存储订阅照搬 `ReadinessChecklist`：`useSyncExternalStore` 订阅 `storage` 与同页自定义事件 `compass-checkin`。服务端快照返回 `"[]"`，避免水合不一致。
- 写入失败降级沿用其思路：失败时用组件内 fallback 列表顶替存储快照。
- 控件沿用 `@/components/ui/input` 与 `@/components/ui/button`。课次用原生 `<select>`，日期用原生 `<input type="date">`，以获得最好的键盘与移动端支持。
- 课次标题取自 `courseChapters`（`@/lib/course-map`），只在组件中拼选项。逻辑模块只认 1–43 的整数，这样 node 测试不需要解析 `@/` 别名。

调用链：

```text
提交 → readStored(localStorage)（每次提交都重新读，防连点）
     → base = fallback ?? 存储中的合法记录
     → addCheckin(base, input, ctx) → 错误 | 新列表
     → writeStored(localStorage, 新列表) → true：清 fallback，并派发 compass-checkin 事件
                                         → false：fallback = 新列表，提示刷新后会丢失
```

## 供评审的代码设计（for review check）

以下是拟议代码，未实现、未运行。

### `src/lib/checkin.ts`

```ts
export const CHECKIN_STORAGE_KEY = "compass-home-checkin-v1";
export const NOTE_MAX = 140;
export const LESSON_MIN = 1;
export const LESSON_MAX = 43;

export type Checkin = { id: string; lesson: number; date: string; note: string; createdAt: string };
export type CheckinInput = { lesson: number; date: string; note: string };
export type CheckinErrors = Partial<Record<"lesson" | "date" | "note", string>>;
type StorageLike = Pick<Storage, "getItem" | "setItem">;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
// 只接受真实存在的日历日期，例如拒绝 2026-02-30
function isCalendarDate(v: string) {
  if (!DATE_RE.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}
export const noteLength = (note: string) => [...note.trim()].length; // 按码点计，emoji 计 1 字

export function validateCheckin(input: CheckinInput, today: string): CheckinErrors {
  const errors: CheckinErrors = {};
  if (!Number.isInteger(input.lesson) || input.lesson < LESSON_MIN || input.lesson > LESSON_MAX)
    errors.lesson = "请选择课次";
  if (!isCalendarDate(input.date)) errors.date = "请选择学习日期";
  else if (input.date > today) errors.date = "学习日期不能晚于今天"; // YYYY-MM-DD 可按字典序比较
  const n = noteLength(input.note);
  if (n === 0) errors.note = "请写一句学习收获";
  else if (n > NOTE_MAX) errors.note = `学习收获最多 ${NOTE_MAX} 字，当前 ${n} 字`;
  return errors;
}

export type AddResult = { ok: true; record: Checkin; records: Checkin[] } | { ok: false; errors: CheckinErrors };

// 纯函数：不修改 records；重复时 records 原样保留
export function addCheckin(
  records: Checkin[],
  input: CheckinInput,
  ctx: { today: string; now: string; id: string },
): AddResult {
  const errors = validateCheckin(input, ctx.today);
  if (Object.keys(errors).length) return { ok: false, errors };
  if (records.some((r) => r.lesson === input.lesson && r.date === input.date))
    return { ok: false, errors: { lesson: `第 ${input.lesson} 课在 ${input.date} 已打卡` } };
  const record = { id: ctx.id, lesson: input.lesson, date: input.date, note: input.note.trim(), createdAt: ctx.now };
  return { ok: true, record, records: sortCheckins([...records, record]) };
}

export const sortCheckins = (records: Checkin[]) =>
  [...records].sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt));

// 解析存储原文：坏 JSON 或坏条目被丢弃并标记 corrupted；同课次同日期重复时保留先出现的一条
export function parseCheckins(raw: string | null): { records: Checkin[]; corrupted: boolean } { /* … */ }

export function readStored(storage: StorageLike): string | null {
  try { return storage.getItem(CHECKIN_STORAGE_KEY); } catch { return null; }
}
export function writeStored(storage: StorageLike, records: Checkin[]): boolean {
  try { storage.setItem(CHECKIN_STORAGE_KEY, JSON.stringify(records)); return true; } catch { return false; }
}
```

`parseCheckins` 的合法条目判定：

- `id`、`createdAt` 为非空字符串；
- `lesson` 是 1–43 的整数；
- `date` 是合法日历日期；
- `note` 去空格后为 1–140 字。

这里不校验“不晚于今天”，因为时区变化可能让旧记录看起来在未来，不应因此丢数据。省略号部分的实现就是上述判定加去重，无其他待审决策。

### `src/components/checkin-tool.tsx`（骨架）

```tsx
"use client";
export function CheckinTool() {
  const stored = useSyncExternalStore(subscribe, () => readStored(localStorage) ?? "[]", () => "[]");
  const [fallback, setFallback] = useState<Checkin[] | null>(null);
  const parsed = useMemo(() => parseCheckins(stored), [stored]);
  const records = fallback ?? parsed.records;
  const [lesson, setLesson] = useState(11);
  const [date, setDate] = useState(""); // 首次挂载后在 effect 中设为本地今天，避免服务端/客户端日期不一致
  const [note, setNote] = useState("");
  const [errors, setErrors] = useState<CheckinErrors>({});
  const [status, setStatus] = useState<{ tone: "ok" | "warn"; text: string } | null>(null);

  function submit(e: FormEvent) {
    e.preventDefault();
    // 每次重新读存储，所以第二次连点能看到第一次已写入的记录
    const base = fallback ?? parseCheckins(readStored(localStorage)).records;
    const result = addCheckin(base, { lesson, date, note }, { today: localToday(), now: new Date().toISOString(), id: crypto.randomUUID() });
    if (!result.ok) { setErrors(result.errors); focusFirstError(result.errors); return; } // 输入保留
    setErrors({}); setNote(""); noteRef.current?.focus();
    if (writeStored(localStorage, result.records)) {
      setFallback(null); window.dispatchEvent(new Event("compass-checkin"));
      setStatus({ tone: "ok", text: `已打卡：第 ${lesson} 课 · ${date}` });
    } else {
      setFallback(result.records); // 页面内保留，含已有记录
      setStatus({ tone: "warn", text: "当前浏览器无法保存，这条记录刷新后会丢失。" });
    }
  }
  // 渲染：<form noValidate> 三个带 <label> 的字段，错误 <p id> 通过 aria-describedby 关联并加 aria-invalid；
  // 状态区 aria-live="polite"；历史 <ol> + “共 N 条”；parsed.corrupted 时显示损坏提示；空列表显示空状态。
}
```

连点判重的依据：两次 click 是两个独立事件，第一次的 `writeStored` 是同步写入。第二次提交重新 `readStored`，所以必然看到第一次的记录。fallback 模式下第一次 `setFallback` 尚未重渲染，第二次可能读到旧 fallback。因此组件用 `useRef` 同步保存 fallback 的最新值，状态只用于触发渲染。

`localToday()` 用 `getFullYear/getMonth/getDate` 拼出本地日期，不用 `toISOString`，因为后者是 UTC。`crypto.randomUUID` 只在安全上下文可用，127.0.0.1 与 GitHub Pages 均满足。不可用时退回 `` `${Date.now()}-${Math.random()}` ``。

### 审查问题

1. `id` 只用于 React key，判重只靠“课次 + 日期”。这样做是否足够？
2. 损坏数据在下次成功保存时被覆盖为只含合法记录。PRD 已接受这一点，是否需要先备份原文？结论是不需要，最小版本不做。

## 实施任务与验证

| 任务 | 变更文件/模块 | 关联 AC | 依赖 | 完成条件与验证 |
|---|---|---|---|---|
| T1 先写失败单测 | `tests/checkin.test.mjs` | AC-01～AC-07 | — | 实现前运行 `pnpm test -F home`，新测试因模块缺失而失败 |
| T2 逻辑模块 | `src/lib/checkin.ts` | AC-01～AC-07 | T1 | T1 用例全部通过 |
| T3 组件与页面接入 | `src/components/checkin-tool.tsx`、`checkin-tool.module.css`、`src/app/learning/page.tsx` | AC-01～AC-03、AC-08 | T2 | 浏览器 `/learning#checkin` 走 S-001～S-003；章节导航出现“学习打卡” |
| T4 回归 | — | AC-09 | T3 | `pnpm lint -F home`、`pnpm typecheck -F home`、`pnpm test -F home` 通过 |
| T5 验收补齐（样品通过后） | `mai-specs/975-learning-checkin/` 验收记录、Prompt 记录 | AC-08、全部 | T4 | `pnpm build -F home`；桌面、390px 与键盘检查；逐条记录 pass/fail |

## 关键决定与未决问题

- 逻辑与组件分离，只为让核心规则能在现有 `node --test` 下测试，不引入 Vitest 或 jsdom。组件交互用浏览器手工验证并记录，不新增 UI 测试框架。
- 不把存储读写抽成通用 hook：课前清单是唯一的另一个使用方，按项目规则不提前抽象。
- 无未决问题。
