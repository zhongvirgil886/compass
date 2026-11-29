# 498 代码设计附录

> 返回[技术方案](TECH_DESIGN.md)。以下片段均为**设计示意，未实现，也未运行**。路径相对 `apps/agent/src/compass_agent/`。外围样板（import、日志、类型别名）省略，决定正确性的分支都已写出。2026-11-26 按首评与复评意见修订：去掉 PG manifest 与跨 Run 解析，加入懒打开、写盘降级、`raw_rows`、Run 内结果映射，有界行改为原样执行基线语句。

## 1. `tools/result_store.py`（新增）

```python
RAW_LIMIT = 2048          # 等于阈值仍走原文（BR-01）
RECEIPT_LIMIT = 512
PREVIEW_ROWS = 5
CELL_CHARS = 32
PAGE_LIMIT = 2048
MAX_PAGE_ROWS = 200
MAX_STORED_BYTES = 32 * 1024 * 1024
READ_SOFT_DEADLINE_S = 4  # 先于连接级 statement_timeout=5000 停止


def size(value: object) -> int:
    """utf8_upper_bound：序列化后的 UTF-8 字节数即 token 上界。"""
    return len(json_bytes(value))


@dataclass(frozen=True, slots=True)
class StoredResult:          # 进入 Journal，不含数据行
    ref: str
    columns: tuple[str, ...]
    rows: int
    complete: bool           # 原查询完整性，回读页中称 sourceComplete
    bytes: int
    sha256: str


@dataclass(frozen=True, slots=True)
class Finished:
    raw_rows: tuple[tuple, ...] | None = None   # 小结果
    stored: StoredResult | None = None          # 大结果
    store_error: str | None = None              # 大结果但写盘失败
    rows: int = 0
    complete: bool = True


class TableSink:
    """一次工具调用的原件写入。先在内存缓冲，观察字节超过 RAW_LIMIT 才创建文件。"""

    def __init__(self, final: Path, result_id: str, *, reserve: int = 0,
                 max_bytes: int = MAX_STORED_BYTES):
        self.final = final                       # result_path(root, run_id, ref)
        self.temp: Path | None = None
        self.handle = None
        self.buffer: list[bytes] = []
        self.result_id = result_id               # 空表骨架字节按基线 observation()（含 resultId）计算
        self.observed = _base_bytes((), result_id) + reserve   # + handler 追加字段
        self.stored_bytes = 0
        self.rows = 0
        self.digest = hashlib.sha256()
        self.failed = False
        self.max_bytes = max_bytes

    def set_columns(self, columns: tuple[str, ...]) -> None:
        self.columns = columns
        self.observed += size(list(columns)) - 2   # 替换骨架中的 []

    def add_row(self, row: list) -> bool:
        """返回 False 表示达到 32 MiB，调用方停止读取并标 complete=False。"""
        cell = size(row)
        line = json_bytes(row) + b"\n"
        if self.stored_bytes + len(line) > self.max_bytes:
            return False
        self.observed += cell + (1 if self.rows else 0)   # 数组分隔逗号，首行没有
        self.rows += 1
        self.stored_bytes += len(line)
        self.digest.update(line)
        if self.failed:
            return True                     # 只计数，不再写盘
        if self.handle is None:
            self.buffer.append(line)
            if self.observed > RAW_LIMIT:
                self._open_and_flush()
            return True
        self._write(line)
        return True

    def _open_and_flush(self) -> None:
        try:
            self.final.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
            self.temp = self.final.with_name(f"{self.final.name}.tmp-{uuid4().hex}")
            fd = os.open(self.temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            self.handle = os.fdopen(fd, "wb")
            for line in self.buffer:
                self.handle.write(line)
        except OSError:
            self._fail()
        self.buffer = []                    # 不论成败都释放缓冲，避免内存随行数增长

    def _write(self, line: bytes) -> None:
        try:
            self.handle.write(line)
        except OSError:
            self._fail()

    def _fail(self) -> None:
        self.failed = True
        self.discard()

    def finish(self, *, complete: bool) -> Finished:
        if self.observed <= RAW_LIMIT and complete:          # 小结果：从未建文件
            rows = tuple(tuple(json.loads(line)) for line in self.buffer)
            return Finished(raw_rows=rows, rows=self.rows, complete=True)
        if self.handle is None and not self.failed:          # 达到上限但仍 ≤ 阈值的极端情况
            self._open_and_flush()
        if self.failed:
            return Finished(store_error="result_store_unavailable", rows=self.rows,
                            complete=complete)
        try:
            self.handle.flush()
            os.fsync(self.handle.fileno())
            self.handle.close()
            os.replace(self.temp, self.final)                # 原子发布；之前对外不可见
        except OSError:
            self._fail()
            return Finished(store_error="result_store_unavailable", rows=self.rows,
                            complete=complete)
        return Finished(stored=StoredResult(self.final.stem, self.columns, self.rows, complete,
                                            self.stored_bytes, self.digest.hexdigest()),
                        rows=self.rows, complete=complete)

    def discard(self) -> None:
        with contextlib.suppress(OSError):
            if self.handle is not None:
                self.handle.close()
            if self.temp is not None:
                self.temp.unlink(missing_ok=True)
        self.handle = None


def excerpt(value):
    if isinstance(value, str) and len(value) > CELL_CHARS:
        return {"excerpt": value[:CELL_CHARS] + "…", "chars": len(value)}
    return value


def fit_columns(columns, budget) -> dict:
    """宽表：列名超过 budget 字节时只保留能装下的前若干列，紧随其后加 columnCount。"""
    kept = list(columns)
    while kept and size(kept) > budget:
        kept.pop()
    if len(kept) == len(columns):
        return {"columns": kept}
    return {"columns": kept, "columnCount": len(columns)}


def build_receipt(*, returned_rows, complete, columns, ref, preview, extra=None, note=None):
    receipt = {"status": "ok", "returnedRows": returned_rows, "complete": complete,
               **fit_columns(columns, RECEIPT_LIMIT // 2), "ref": ref}   # 256 字节
    if note:
        receipt["note"] = note
    receipt.update(extra or {})                      # 语义注册字段；不含 resultId（D11）
    receipt["preview"] = []
    for row in preview[:PREVIEW_ROWS]:
        receipt["preview"].append([excerpt(v) for v in row])
        if size(receipt) > RECEIPT_LIMIT:
            receipt["preview"].pop()
            break
    return receipt
```

审查问题：
- `observed` 是对基线 `observation()` 序列化长度的**精确**累计：骨架 + 列 + 行 + 逗号 + `reserve`。T1 用例要逐字节对比 `size(json.loads(result.observation()))`，确保 AC-02 的 2,048 / 2,049 不会判反（首评 P2-1）。
- 写盘失败后仍然计数，所以回执的 `returnedRows` 是真实值。代价是失败时查询会读到结束，但仍受 32 MiB 和软期限约束。
- 列名超过 256 字节（回执预算的一半）时截断列名并加 `columnCount`，回执始终不超过 512 字节；`preview` 行仍是全宽数组。回读页用同一规则，预算为 1,024 字节（代码评审 P2-2）。AC-03 的数据只有 15 列，不会触发。

### 1.1 读取页与 cursor

```python
@dataclass(frozen=True, slots=True)
class Position:
    row: int
    char: int = 0


def encode_cursor(ref: str, pos: Position) -> str:
    raw = json_bytes({"v": 1, "r": pos.row, "c": pos.char, "h": ref_hash(ref)})
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


def decode_cursor(ref: str, cursor: str, stored: StoredResult) -> Position:
    try:
        data = json.loads(base64.urlsafe_b64decode(cursor + "=" * (-len(cursor) % 4)))
        position = Position(int(data["r"]), int(data["c"]))
        valid = data["v"] == 1 and data["h"] == ref_hash(ref)
    except Exception as error:                 # 任何解码异常都只算位置错误（首评 P2-3）
        raise PositionError() from error
    if not valid or not 0 <= position.row < max(stored.rows, 1) or position.char < 0:
        raise PositionError()
    return position


def read_page(path: Path, stored: StoredResult, start: Position, limit: int | None) -> dict:
    if path.stat().st_size != stored.bytes:
        raise ResultReadFailed()
    if stored.rows and start.row >= stored.rows:
        raise PositionError()
    want = min(limit or MAX_PAGE_ROWS, MAX_PAGE_ROWS)
    page = {"status": "ok", "ref": stored.ref, "range": None,
            **fit_columns(stored.columns, PAGE_LIMIT // 2),               # 1,024 字节
            "data": [], "nextCursor": None, "complete": False,
            "sourceComplete": stored.complete}
    with path.open("rb") as handle:
        for index, raw in enumerate(handle):
            if index < start.row:
                continue
            text = raw.decode().rstrip("\n")
            if start.char or (not page["data"] and size({**page, "data": [json.loads(text)]}) > PAGE_LIMIT):
                return fragment(page, stored, index, text, start.char)   # 超长单行，§1.2
            page["data"].append(json.loads(text))
            if size(page) > PAGE_LIMIT:
                page["data"].pop()
                break
            if len(page["data"]) == want:
                break
    end = start.row + len(page["data"])
    page["range"] = {"unit": "row", "start": start.row, "end": end}
    page["complete"] = end >= stored.rows
    page["nextCursor"] = None if page["complete"] else encode_cursor(stored.ref, Position(end))
    return page
```

### 1.2 片段页

```python
def fragment(page, stored, row, text, char):
    if char >= len(text):
        raise PositionError()
    # 预留 page 骨架与 nextCursor 的开销后，按 UTF-8 字节二分出本页可放下的字符数
    budget = PAGE_LIMIT - size({**page, "range": {"unit": "char", "row": row, "start": char, "end": char},
                                "data": {"row": row, "text": ""},
                                "nextCursor": encode_cursor(stored.ref, Position(row, char))})
    end = char + fit_chars(text[char:], budget)   # 至少前进 1 个字符，保证有进展
    done_row = end >= len(text)
    next_pos = Position(row + 1) if done_row else Position(row, end)
    complete = done_row and row + 1 >= stored.rows
    return {**page, "range": {"unit": "char", "row": row, "start": char, "end": end},
            "data": {"row": row, "text": text[char:end]},
            "complete": complete,
            "nextCursor": None if complete else encode_cursor(stored.ref, next_pos)}
```

不变量：
- 片段 `text` 依次拼接后等于该行 JSON 文本（AC-05）。
- 每页都至少前进 1 行或 1 个字符，不会死循环。
- 页序列化后不超过 `PAGE_LIMIT`。`fit_chars` 只在单个字符就超预算的极端情况下突破这个上限，而一个字符最多 4 字节，实际不会发生。

## 2. `tools/builtin/database_query/__init__.py`（修改 `op=query` 分支）

```python
@dataclass(frozen=True, slots=True)
class DatabaseResult:
    id: str
    columns: tuple[str, ...]
    rows: tuple[tuple, ...]          # 永远来自基线语句（D13）
    truncated: bool                  # 同上
    next_offset: int | None = None
    source_ref: dict | None = None
    raw_rows: tuple[tuple, ...] | None = None    # 新增：小结果模型可见的全部行
    stored: StoredResult | None = None           # 新增：大结果
    preview: tuple[tuple, ...] | None = None     # 新增：前 5 行
    returned: Returned | None = None             # 新增：大结果的行数与完整性（写盘失败时也有值）
    store_error: str | None = None               # 新增

    def observation(self, *, include_result_id: bool = True) -> str:
        if self.raw_rows is not None:            # 小结果原文，结构同基线
            return _payload(self, rows=self.raw_rows, truncated=False, include_result_id=include_result_id)
        return _payload(self, rows=self.rows, truncated=self.truncated,
                        include_result_id=include_result_id)   # 基线；大结果回执由 handler 生成


# 变更前后：基线语句（LIMIT 51 预览 + retail 见证）与 _bounded_result 一字不改，所有模式都先执行（D13）。
# 变更后只在其后追加：ReadSql 且调用方传入 writer 时，在同一 REPEATABLE READ 快照内流式完整取数。
async def read(cursor):                        # query_database_live 内的 read 回调（节选）
    ...                                        # 只读校验、search_path、关系白名单：基线原样
    bounded = replace(_bounded_result(rows, offset), source_ref=ref)   # 基线原样
    if writer is None or not isinstance(action, ReadSql):
        return bounded                         # 检索模式、语义复核、元数据浏览：与基线完全相同
    return await _stream_full(cursor, query, writer, control, bounded, budget_end, published)


class Published:
    """本次调用发布的原件；调用方拿不到结果时删除（N-4）。"""
    def __init__(self):
        self.paths, self.abandoned = [], False

    def keep(self, path):
        self.paths.append(path)
        if self.abandoned:                     # shield 任务在调用方离开后才发布
            self.abandon()

    def abandon(self):
        self.abandoned = True
        for path in self.paths:
            path.unlink(missing_ok=True)       # 忽略 OSError
        self.paths = []


# query_database_live 中：published = Published()，调用方拿不到结果时删除已发布原件（N-4）
try:
    return await read_database(binding, control, read, snapshot=full)
except BaseException:
    published.abandon()                        # 之后才 keep 的文件也立即删除（shield 任务可能晚到）
    raise


async def _stream_full(cursor, query, writer, control, bounded, budget_end, published=None) -> DatabaseResult:
    # budget_end = query_database_live 开始时刻 + 4 秒，连接与基线语句已用掉的时间都算在内（D7）
    deadline = min(budget_end, control.phase_deadline or budget_end)
    remaining = deadline - loop.time()
    if remaining < MIN_STREAM_S:
        return bounded                           # 预算已耗尽：基线结果原样返回，不建文件
    await cursor.execute(f"SET LOCAL statement_timeout = {max(1, int(remaining * 1000))}")  # 也约束首行很慢的查询
    ref = "tr_" + uuid4().hex                  # execution_context.uuid4，在 recorded 内，重放与并行下确定
    sink = writer.open(control.id, ref, bounded.id)  # ResultWriter.open(run_id, ref, result_id)
    preview, complete, columns = [], True, ()  # Returned(rows, complete) 是 frozen 小数据类
    try:
        try:
            async with contextlib.aclosing(cursor.stream(
                f"SELECT pg_catalog.row_to_json(result)::text FROM ({query}) AS result"
            )) as rows:                              # stream 是异步生成器：aclosing 在 break / 异常时
                                                     # 立即执行其 finally（取消、排空并释放 conn.lock）
                async for (line,) in rows:
                    control.require_running()
                    decoded = json.loads(line, object_pairs_hook=JsonPairs, parse_float=str)
                    if not columns:
                        columns = tuple(name for name, _ in decoded)
                        sink.set_columns(columns)
                    row = [_json_value(v) for _, v in decoded]
                    if not sink.add_row(row):
                        complete = False             # 32 MiB：该行未保存
                        break
                    if len(preview) < PREVIEW_ROWS:
                        preview.append(tuple(excerpt(v) for v in row))   # 入 Journal 前先节选
                    if loop.time() > deadline:
                        complete = False             # 该行已保存，也已进预览
                        break
        except psycopg.errors.QueryCanceled:
            if loop.time() < deadline - CANCEL_SLACK_S:
                sink.discard()                       # 停止、外层超时或服务端取消：不发布，保留基线（N-5）
                return bounded
            complete = False                         # 自身 statement_timeout：部分结果
        except psycopg.Error as error:
            logger.warning("database_query.full_stream_failed", extra={"error": type(error).__name__})
            sink.discard()                           # 第 51 行之后的除零、类型转换：保留基线（N-7）；断连时清理仍报未确认
            return bounded
        if not complete and sink.rows <= len(bounded.rows):
            sink.discard()
            return bounded                       # 不比基线多：丢弃原件，返回基线结果（代码评审 P1-1）
        control.require_running()                # 停止或 Run 期限与自身期限同时到达：不发布（N-4）
        done = sink.finish(complete=complete)
        if done.stored is not None and published is not None:
            published.keep(sink.final)
        if done.raw_rows is not None:
            return replace(bounded, raw_rows=done.raw_rows)
        return replace(bounded, stored=done.stored, store_error=done.store_error,
                       returned=Returned(done.rows, done.complete, columns), preview=tuple(preview))
    except BaseException:
        sink.discard()
        raise
```

审查问题：
- 有界行、`truncated` 与见证都来自基线语句本身，`verify_open` 重算时执行的是同一条 SQL，指纹必然一致，对没有全序 ORDER BY 的查询也成立（D13）。不再需要从完整取数中复刻基线截断规则。
- 两条语句共用 REPEATABLE READ 快照（D6），有界行与原件看到相同的数据；对没有全序的查询，两者的行顺序仍可能不同。有界行只用于 `tool.finished` 与语义指纹，模型看到的预览和回读都来自原件，口径一致。
- 每次 `op=query` 多一条最多 51 行的查询，受连接级 `statement_timeout=5000` 约束；完整取数与连接、基线语句共用 4 秒预算，并以剩余毫秒数设 `SET LOCAL statement_timeout`，整体远低于 handler 的 8 秒 `perform` 超时。
- `sink.add_row` 的写盘 IO 是同步的，位于 async 流式循环里。一万行约 3 MiB，阻塞时间可以忽略；数据量上限提高时，需要改为批量写入加 `asyncio.to_thread`。
- `writer` 不进入 `recorded` 的输入摘要（`query_database` 的 inputs 只含 call、scope、连接与 revision），同一 Run 内是否传 writer 由 `search_snapshot` 与本步可见工具决定，是确定的。

## 3. `tools/builtin/database_query/handler.py`（修改成功分支）

```python
search = getattr(journal, "search_snapshot", None)
registry = bool((getattr(journal, "context_binding", None) or {}).get("registry"))
readable = "read_tool_result" in context.visible_names   # 子 Agent / 工作流子任务看不到，保持基线
writer = None if search or not readable else ResultWriter(settings.compass_tool_result_dir,
                                          reserve=SEMANTIC_FIELDS_BYTES if registry else 0)
result = await context.control.perform(
    lambda: (query or query_database)(call, binding, context.control, writer=writer), timeout_s=8
)
...
payload = json.loads(result.observation())       # 小结果原文 / 基线 payload
# remember_open、record_source 与基线相同，略
if result.stored is None and result.store_error is None:          # 小结果或基线路径：sources 指向模型可见 payload（小结果即 raw_rows 原文）
    context.sources[payload["resultId"]] = AuthorizedInput(
        context.run_id, context.owner, payload, revalidate
    )
    model_payload = payload
else:                                                              # 大结果：不写 sources（D11）
    extra = {k: payload[k] for k in ("calculation_mode", "semantic_result_ref") if k in payload}
    if result.stored is not None:
        context.results[result.stored.ref] = ResultHandle(
            result.stored, context.run_id, context.owner, revalidate
        )
    model_payload = build_receipt(
        returned_rows=result.returned.rows,
        complete=result.returned.complete,
        columns=result.columns,
        ref=result.stored.ref if result.stored else None,
        preview=result.preview,
        extra=extra,
        note=None if result.stored else "完整结果暂不可读",
    )
# tool.finished：rowCount 与 resultPreview 仍用基线 observation(include_result_id=False)
return ExecutionReceipt(context.call_id, "ok", "confirmed", model_payload)
```

说明：
- 这里没有任何 PG 写入。重放时 `recorded` 返回同一个 `DatabaseResult`，这段代码再执行一遍，只是重新写入 Run 内映射，首评 P0-2 的冲突不再存在。
- `SEMANTIC_FIELDS_BYTES` 是 `,"calculation_mode":"open_sql","semantic_result_ref":"<36 字符 uuid>"` 的定长字节数。`remember_open` 把 `resultId` 换成等长的 uuid5，长度不变。T1 用例校验「语义注册开启时恰好 2,048 字节仍是原文」。
- 写盘失败时回执的 `complete` 仍表示查询本身是否完整（取 sink 的实际状态，含 32 MiB 与软期限），原件不可读由 `ref: null` 与 `note` 表达。

## 4. Run 内结果映射（修改）

```python
# tools/contracts.py
@dataclass(frozen=True, slots=True)
class ResultHandle:
    stored: StoredResult
    run_id: UUID
    owner: tuple[UUID, UUID, UUID]
    revalidate: Callable[[], Awaitable[bool]] | None = field(default=None, repr=False)


@dataclass(frozen=True, slots=True)
class ToolExecutionContext:
    ...
    sources: MutableMapping[str, AuthorizedInput] = field(default_factory=dict, repr=False)
    results: MutableMapping[str, ResultHandle] = field(default_factory=dict, repr=False)   # 新增


# tools/loader.py
@dataclass
class RunTools:
    ...
    sources: dict[str, AuthorizedInput] = field(default_factory=dict, repr=False)
    results: dict[str, ResultHandle] = field(default_factory=dict, repr=False)            # 新增


# runtime/tool_bindings.py:366
context = ToolExecutionContext(..., sources=runtime.sources, results=runtime.results, ...)


# runtime/subagent.py:260-268（复评 P1-2：replace 会按引用沿用父 Run 的映射，必须显式重置）
child_context = replace(context, ..., sources={}, results={})
```

`python_analysis` 只查 `sources`，传入 `tr_…` 会得到 `sandbox_source_denied`（首评 P1-2）。子 Agent 既读不到父 Run 的原件，自己的大结果也不会写进父 Run 的映射。

## 5. `tools/builtin/read_tool_result/__init__.py`（新增）

```python
class ReadToolResultInput(RunContractModel):
    ref: str = Field(pattern=r"^tr_[0-9a-f]{32}$")
    offset: int | None = Field(default=None, ge=0)
    limit: int | None = Field(default=None, ge=1, le=MAX_PAGE_ROWS)
    cursor: str | None = Field(default=None, max_length=256)


async def execute(args, context):
    try:
        request = ReadToolResultInput.model_validate(args)
    except ValidationError:
        return error("invalid_position")
    if request.cursor is not None and (request.offset is not None or request.limit is not None):
        return error("invalid_position")
    handle = context.results.get(request.ref)
    if handle is None or handle.run_id != context.run_id or handle.owner != context.owner:
        return rejected("result_unavailable")      # 其他 Run / 会话 / 用户 / 伪造，统一一个码
    try:
        if handle.revalidate and not await context.control.perform(handle.revalidate):
            return rejected("result_access_expired")
    except ModelError:
        return error("source_authorization_unavailable")
    return await recorded(
        "tool", f"read_tool_result:{context.call_id}",
        {"ref": request.ref, "offset": request.offset, "limit": request.limit,
         "cursor": request.cursor},
        lambda: asyncio.to_thread(read, handle, request, context.run_id),
        ReadPage | ReadError,
    )


def read(handle, request, run_id):
    stored = handle.stored
    try:
        start = (decode_cursor(stored.ref, request.cursor, stored) if request.cursor
                 else Position(request.offset or 0))
        return ReadPage(read_page(path_for(run_id, stored.ref), stored, start, request.limit))
    except PositionError:
        return ReadError("invalid_position")
    except (OSError, ResultReadFailed, UnicodeDecodeError, json.JSONDecodeError):
        return ReadError("result_read_failed")
```

审查问题：
- 授权复核放在 `recorded` 之外，与 `database_query` 的 `revalidate`（`handler.py:121`）位置一致；读页放在 `recorded` 之内，重放时返回同一页。
- 本 Run 来源授权失效的情况不在这里处理。`require_run_sources` 在分派前以 403 `ModelError` 让整个 Run 失败（`source_access.py:292-297`），不是工具状态。本地只有当前 epoch 的 transient 来源，AC-07 的这一场景用注入非当前 epoch 或 metadata revision 触发，断言 Run 失败且无任何原件内容进入消息。
- `ReadPage`、`ReadError` 是为 Journal 编解码准备的小数据类，具体形式按 `recorded` 的 `result_type` 约定实现。

## 6. 测试骨架（拟新增）

| 文件 | 覆盖 |
|---|---|
| `tests/test_result_store.py` | 2,048 / 2,049 按最终 payload 判定（含 `reserve`）；回执 ≤512 且不含 `resultId`；节选；懒打开（小结果不建文件）；mkdir、open、写到一半、`fsync`、发布失败都降级为 `store_error`；0700 / 0600；发布前读不到文件；页预算；cursor 续页不重不漏；片段拼接；跨 ref、越界、乱码 cursor 拒绝 |
| `tests/test_read_tool_result.py` | 同 Run 两次回读一致；互斥参数；撤权；其他 Run 的 ref 与伪造 ref；文件缺失与大小不符；ref 传给 `python_analysis` 被拒；子 Agent 读不到父 Run 的 ref，子 Agent 的大结果不进入父 Run 映射 |
| `tests/test_database_tools.py`（规划，未采用：覆盖并入下方实际落点） | 小结果原文结构；任意结果 `rows/truncated` 与基线逐字节一致；写入失败回执；小结果 `python_analysis` 的 sources 为原文 payload（`raw_rows`），行数不少于基线；检索模式输出与基线一致；元数据 `nextOffset` |
| `tests/test_database_tools_integration.py`（规划，未采用：覆盖并入下方实际落点） | PostgreSQL 一万行逐值一致；REPEATABLE READ 快照下有界行与原件数据一致；无全序查询的 `rows/truncated` 与 `verify_open` 重算一致；32 MiB 与软期限截断（小上限注入），断言清理已确认、不出现 `unconfirmed`；`StopRequested` 中途停止同样确认清理 |
| 实际落点 | 数据库相关用例落在 `tests/test_read_tool_result.py`（替身游标）与 `tests/test_generic_database_integration.py`（PostgreSQL：一万行、慢查询、三种中断、完整取数出错、清理未确认）；`tests/test_tool_run.py`、`tests/test_showcase_isolation.py` 只做适配 |
| 运行时回归（扩展现有 durable / journal 用例） | `distributed=True` 下大结果跨步骤边界重放：不重跑查询、无冲突、回读成功；旧 Journal 记录按默认值解码 |
| `tests/test_tool_catalog.py`（规划，未改动：既有用例已覆盖目录登记与上限） | 目录登记；检索模式不出现；最大能力组合不超过 16 个声明 |
