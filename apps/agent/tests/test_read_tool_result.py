"""database_query large-result governance and same-Run read_tool_result read-back."""

import asyncio
import json
from dataclasses import replace
from uuid import uuid4

import psycopg
import pytest
from compass_agent.models.errors import ModelError
from compass_agent.runtime.control import OwnerKey, RunRegistry
from compass_agent.tools import result_store
from compass_agent.tools.builtin.database_query import (
    MAX_RESULT_BYTES,
    MAX_ROWS,
    Published,
    _bounded_result,
    _stream_full,
)
from compass_agent.tools.builtin.database_query import handler as database_handler
from compass_agent.tools.builtin.python_analysis import python_analysis_tool
from compass_agent.tools.builtin.read_tool_result import read_tool_result_tool
from compass_agent.tools.contracts import (
    InProcessBinding,
    StopRequested,
    ToolExecutionContext,
    ToolRejected,
)
from compass_agent.tools.result_store import RECEIPT_LIMIT, size

from tests.test_agent_run import CHAT, binding
from tests.test_promptops import first_release
from tests.test_promptops import system as system


class Budget:
    def start_tool(self):
        pass


async def invoke(tool, args, context) -> dict:
    binding = tool.binding
    assert isinstance(binding, InProcessBinding)
    receipt = await binding.handler(args, context)
    assert isinstance(receipt.payload, dict)
    return receipt.payload


MAIN_TOOLS = frozenset({"database_query", "read_tool_result"})


def run_context(visible=MAIN_TOOLS):
    control = RunRegistry().register(OwnerKey.from_context(CHAT))
    return ToolExecutionContext(CHAT, control.id, uuid4(), control, Budget(), visible)


def call(context, call_id):
    return replace(context, call_id=call_id, step_id=uuid4())


def report_rows(count, *, width=0):
    return [
        {
            "n": index,
            "report_date": f"2025-11-{index % 28 + 1:02d}",
            "channel": f"C{index % 7}",
            "sku": f"SKU-{index}" + "x" * width,
        }
        for index in range(count)
    ]


class StreamCursor:
    def __init__(self, rows, *, cancel_after=None, cancel_delay=0.0):
        self.rows = rows
        self.cancel_after = cancel_after
        self.cancel_delay = cancel_delay
        self.finalized = False
        self.yielded = 0
        self.statements = []

    async def execute(self, statement, _values=None):
        self.statements.append(statement)

    async def stream(self, _query):
        try:
            for row in self.rows:
                if self.yielded == self.cancel_after:
                    await asyncio.sleep(self.cancel_delay)  # The server computes, then cancels.
                    raise psycopg.errors.QueryCanceled()
                self.yielded += 1
                yield (json.dumps(row, ensure_ascii=False),)
        finally:
            self.finalized = True  # psycopg cancels and drains here


def fake_query(rows, seen, cursors, cancel_after=None, cancel_delay=0.0):
    """Real baseline bounding and _stream_full over an in-memory cursor."""

    async def live(control, writer):
        budget_end = asyncio.get_running_loop().time() + (writer.soft_deadline_s if writer else 0)
        seen.append(writer)
        lines = [
            (json.dumps(row, ensure_ascii=False)[: MAX_RESULT_BYTES + 1],)
            for row in rows[: MAX_ROWS + 1]
        ]
        bounded = _bounded_result(lines, None)
        if writer is None:
            return bounded
        cursor = StreamCursor(rows, cancel_after=cancel_after, cancel_delay=cancel_delay)
        cursors.append(cursor)
        return await _stream_full(cursor, "SELECT 1", writer, control, bounded, budget_end)

    async def query(prepared, bound, control, *, writer=None):
        # Same Journal wrapping as the real query_database.
        from compass_agent.execution_context import recorded
        from compass_agent.schemas import RunToolError
        from compass_agent.tools.builtin.database_query import DatabaseResult

        return await recorded(
            "tool",
            f"database:{prepared.id}",
            {"call": prepared.model_dump(mode="json")},
            lambda: live(control, writer),
            DatabaseResult | RunToolError,
        )

    return query


@pytest.fixture
def database(tmp_path, monkeypatch):
    state = {
        "rows": [],
        "allowed": True,
        "seen": [],
        "cursors": [],
        "events": [],
        "cancel_after": None,
        "cancel_delay": 0.0,
    }

    async def current():
        return (binding(),) if state["allowed"] else ()

    monkeypatch.setattr(
        database_handler,
        "query_database",
        lambda *args, **kwargs: fake_query(
            state["rows"],
            state["seen"],
            state["cursors"],
            state["cancel_after"],
            state["cancel_delay"],
        )(*args, **kwargs),
    )
    tool = database_handler.registration(
        (binding(),), emit=state["events"].append, current=current, result_root=tmp_path
    )
    state["tool"] = tool
    return state


async def query(state, context, rows, call_id="q1"):
    state["rows"] = rows
    return await invoke(
        state["tool"],
        {"op": "query", "sql": "SELECT * FROM retail_course.channel_product_daily"},
        call(context, call_id),
    )


async def read(context, call_id="r1", **args):
    return await invoke(read_tool_result_tool(), args, call(context, call_id))


def test_small_result_is_raw_with_result_id_and_no_file(database, tmp_path):
    async def scenario():
        context = run_context()
        payload = await query(database, context, report_rows(3))
        assert set(payload) == {"status", "columns", "rows", "truncated", "resultId"}
        assert len(payload["rows"]) == 3 and payload["truncated"] is False
        assert payload["resultId"] in context.sources and context.results == {}
        assert list(tmp_path.iterdir()) == []

    asyncio.run(scenario())


def test_small_result_beyond_fifty_rows_is_raw_but_timeline_stays_baseline(database):
    async def scenario():
        context = run_context()
        rows = [{"n": index} for index in range(120)]
        payload = await query(database, context, rows)
        assert size(payload) <= result_store.RAW_LIMIT
        assert len(payload["rows"]) == 120 and payload["truncated"] is False
        source = context.sources[payload["resultId"]].data
        # The sandbox never gets fewer rows than the baseline gave it.
        assert isinstance(source, dict) and len(source["rows"]) == 120
        finished = database["events"][-1].payload
        assert finished.row_count == MAX_ROWS  # Timeline keeps the baseline bounded preview.
        assert json.loads(finished.result_preview)["truncated"] is True

    asyncio.run(scenario())


def test_large_result_receipt_and_same_run_read_back(database):
    async def scenario():
        context = run_context()
        rows = report_rows(10000)
        receipt = await query(database, context, rows)
        assert size(receipt) <= RECEIPT_LIMIT
        assert receipt["status"] == "ok" and receipt["returnedRows"] == 10000
        assert receipt["complete"] is True
        assert receipt["columns"] == ["n", "report_date", "channel", "sku"]
        assert "resultId" not in receipt and len(receipt["preview"]) >= 1
        assert context.sources == {}  # A large result is not handed to python_analysis.
        ref = receipt["ref"]
        assert ref in context.results

        first = await read(context, "r1", ref=ref)
        assert first["data"][0] == list(rows[0].values())
        row = await read(context, "r2", ref=ref, offset=8000, limit=1)
        assert row["data"] == [list(rows[8000].values())]
        again = await read(context, "r3", ref=ref, offset=8000, limit=1)
        assert again["data"] == row["data"]
        last = await read(context, "r4", ref=ref, offset=9999)
        assert last["complete"] is True and last["sourceComplete"] is True

        following = await read(context, "r5", ref=ref, cursor=first["nextCursor"])
        assert following["range"]["start"] == first["range"]["end"]
        assert len(database["seen"]) == 1  # One SELECT for the whole Run.

        with pytest.raises(ToolRejected, match="sandbox_source_denied"):
            python_analysis_tool().authorize({"source_query_id": ref, "code": "x"}, context)

    asyncio.run(scenario())


@pytest.mark.parametrize(
    ("change", "code"),
    [
        ("other_run", "result_unavailable"),
        ("forged", "result_unavailable"),
        ("bad_format", "result_unavailable"),
        ("revoked", "result_access_expired"),
        ("auth_down", "source_authorization_unavailable"),
        ("auth_error", "source_authorization_unavailable"),
        ("both_positions", "invalid_position"),
        ("bad_cursor", "invalid_position"),
        ("missing_file", "result_read_failed"),
    ],
)
def test_read_back_failures_return_no_content(database, change, code):
    async def scenario():
        context = run_context()
        receipt = await query(database, context, report_rows(3000))
        ref = receipt["ref"]
        args = {"ref": ref, "offset": 1}
        target = context
        if change == "other_run":
            target = run_context()  # Another Run (session, user) never sees this Run's map.
        elif change == "forged":
            args["ref"] = "tr_" + "f" * 32
        elif change == "bad_format":
            args["ref"] = "../../etc/passwd"
        elif change == "revoked":
            database["allowed"] = False
        elif change == "auth_down":
            handle = context.results[ref]

            async def unavailable():
                raise ModelError("source_settings_unavailable", 503)

            context.results[ref] = replace(handle, revalidate=unavailable)
        elif change == "auth_error":
            handle = context.results[ref]

            async def broken():
                raise RuntimeError("binding store unreachable")

            context.results[ref] = replace(handle, revalidate=broken)
        elif change == "both_positions":
            args["cursor"] = "abc"
        elif change == "bad_cursor":
            args = {"ref": ref, "cursor": "not-a-cursor"}
        elif change == "missing_file":
            context.results[ref].path.unlink()
        payload = await read(target, **args)
        assert payload["code"] == code
        assert "data" not in payload

    asyncio.run(scenario())


def test_storage_failure_keeps_query_success_without_ref(database, monkeypatch):
    def boom(*_args, **_kwargs):
        raise OSError("read-only filesystem")

    monkeypatch.setattr(result_store.os, "open", boom)

    async def scenario():
        context = run_context()
        receipt = await query(database, context, report_rows(3000))
        assert receipt["status"] == "ok" and receipt["ref"] is None
        assert receipt["note"] == "完整结果暂不可读" and receipt["returnedRows"] == 3000
        assert context.results == {} and context.sources == {}

    asyncio.run(scenario())


def test_storage_cap_stops_stream_and_finalizes_cursor(database, monkeypatch):
    monkeypatch.setattr(
        database_handler,
        "ResultWriter",
        lambda root, reserve=0: result_store.ResultWriter(root, reserve=reserve, max_bytes=40_000),
    )

    async def scenario():
        context = run_context()
        receipt = await query(database, context, report_rows(10000))
        cursor = database["cursors"][-1]
        assert cursor.finalized is True and cursor.yielded < 10000
        assert receipt["complete"] is False and receipt["returnedRows"] < 10000
        last = await read(context, ref=receipt["ref"], offset=receipt["returnedRows"] - 1)
        assert last["complete"] is True and last["sourceComplete"] is False

    asyncio.run(scenario())


def test_search_runs_keep_the_baseline(database, monkeypatch):
    from compass_agent.execution_context import current_execution

    class SearchJournal:
        search_snapshot = {"kinds": ["detail"]}
        context_binding = None

        @staticmethod
        def identifier(_path):
            return uuid4()

        @staticmethod
        async def call(_kind, _key, _inputs, operation, _result_type, **_options):
            return await operation()

    monkeypatch.setattr("compass_agent.semantic.service.remember_open", lambda *_args: None)

    async def scenario():
        token = current_execution.set(SearchJournal())
        try:
            context = run_context()
            payload = await query(database, context, report_rows(3000))
        finally:
            current_execution.reset(token)
        assert database["seen"] == [None]
        assert "ref" not in payload and payload["truncated"] is True
        assert len(payload["rows"]) <= MAX_ROWS

    asyncio.run(scenario())


def test_journal_round_trips_governed_results_and_old_records(database):
    from compass_agent.schemas import RunToolError
    from compass_agent.tools.builtin.database_query import DatabaseResult
    from pydantic import TypeAdapter

    adapter = TypeAdapter(DatabaseResult | RunToolError)
    captured = []

    async def scenario():
        original = database_handler.query_database

        async def capture(*args, **kwargs):
            result = await original(*args, **kwargs)
            captured.append(result)
            return result

        database_handler.query_database = capture
        try:
            await query(database, run_context(), report_rows(3000))
            await query(database, run_context(), report_rows(3), call_id="q2")
        finally:
            database_handler.query_database = original

    asyncio.run(scenario())
    for result in captured:
        encoded = adapter.dump_python(result, mode="json")
        assert adapter.validate_json(json.dumps(encoded)) == result
    governed = adapter.dump_python(captured[0], mode="json")
    assert governed["stored"]["rows"] == 3000  # A count only; data rows stay in the file.
    assert len(governed["rows"]) <= MAX_ROWS and governed["raw_rows"] is None
    old = {
        key: governed[key]
        for key in ("id", "columns", "rows", "truncated", "next_offset", "source_ref")
    }
    decoded = adapter.validate_json(json.dumps(old))
    assert isinstance(decoded, DatabaseResult) and decoded.governed is False
    assert decoded.raw_rows is None


class ReplayJournal:
    """Stores operation results with the Journal codec and replays them without re-running."""

    search_snapshot = None
    context_binding = None

    def __init__(self):
        self.saved: dict[str, str] = {}
        self.executed: list[str] = []
        self.counter = 0

    def identifier(self, _path):
        from uuid import UUID

        self.counter += 1
        return UUID(int=self.counter)

    async def call(self, kind, key, inputs, operation, result_type, **_options):
        from pydantic import TypeAdapter

        adapter = TypeAdapter(result_type)
        if key in self.saved:
            return adapter.validate_json(self.saved[key])
        self.executed.append(key)
        result = await operation()
        self.saved[key] = json.dumps(adapter.dump_python(result, mode="json"))
        return result


def test_boundary_replay_refills_run_map_without_requerying(database):
    from compass_agent.execution_context import current_execution

    journal = ReplayJournal()

    async def turn(context, step):
        receipt = await invoke(
            database["tool"],
            {"op": "query", "sql": "SELECT * FROM retail_course.channel_product_daily"},
            replace(context, call_id="q1", step_id=step),
        )
        page = await invoke(
            read_tool_result_tool(),
            {"ref": receipt["ref"], "offset": 8000, "limit": 1},
            replace(context, call_id="r1", step_id=step),
        )
        return receipt, page

    async def scenario():
        database["rows"] = report_rows(10000)
        token = current_execution.set(journal)
        try:
            first_context = run_context()
            step = uuid4()
            receipt, page = await turn(first_context, step)
            # A boundary rebuilds RunTools: same Run, new empty maps, same Journal.
            replayed_context = replace(first_context, sources={}, results={})
            replay_receipt, replay_page = await turn(replayed_context, step)
        finally:
            current_execution.reset(token)
        assert replay_receipt == receipt and replay_page == page
        assert page["data"] == [list(database["rows"][8000].values())]
        assert receipt["ref"] in replayed_context.results
        assert len(database["seen"]) == 1  # The query ran once; replay used the Journal.
        assert journal.executed == ["root/database:q1", "root/read_tool_result:r1"]

    asyncio.run(scenario())


@pytest.mark.parametrize(
    "visible", [frozenset({"database_query"}), frozenset({"database_query", "todo_write"})]
)
def test_callers_without_read_back_keep_the_baseline(database, tmp_path, visible):
    """Sub-agents and workflow children see database_query alone (CHILD_TOOLS): no receipt."""

    async def scenario():
        context = run_context(visible)
        payload = await query(database, context, report_rows(3000))
        assert len(payload["rows"]) == MAX_ROWS and payload["truncated"] is True
        assert "ref" not in payload and payload["resultId"] in context.sources
        assert database["seen"] == [None] and context.results == {}
        assert list(tmp_path.iterdir()) == []

    asyncio.run(scenario())


@pytest.mark.parametrize(("cancel_after", "stored"), [(0, False), (MAX_ROWS, False), (500, True)])
def test_statement_timeout_never_returns_less_than_the_baseline(
    database, tmp_path, monkeypatch, cancel_after, stored
):
    """A slow full stream is canceled by its remaining budget; few rows fall back (P1-1)."""
    budget = 0.3
    monkeypatch.setattr(
        database_handler,
        "ResultWriter",
        lambda root, **options: result_store.ResultWriter(root, soft_deadline_s=budget, **options),
    )
    database["cancel_after"] = cancel_after
    database["cancel_delay"] = budget + 0.05  # statement_timeout fires at the budget.

    async def scenario():
        context = run_context()
        payload = await query(database, context, report_rows(3000))
        cursor = database["cursors"][-1]
        assert cursor.finalized is True
        assert cursor.statements and cursor.statements[0].startswith(
            "SET LOCAL statement_timeout = "
        )
        assert 0 < int(cursor.statements[0].rsplit(" ", 1)[1]) <= budget * 1000
        if stored:
            assert payload["complete"] is False and payload["returnedRows"] == cancel_after
            assert payload["ref"] in context.results
        else:
            assert len(payload["rows"]) == MAX_ROWS and payload["truncated"] is True
            assert "ref" not in payload and context.results == {}
            assert not any(tmp_path.rglob("*.jsonl")) and not any(tmp_path.rglob("*.tmp-*"))

    asyncio.run(scenario())


def test_exhausted_budget_skips_the_full_stream(tmp_path):
    async def scenario():
        control = RunRegistry().register(OwnerKey.from_context(CHAT))
        bounded = _bounded_result([(json.dumps({"n": 1}),)], None)
        cursor = StreamCursor(report_rows(10))
        loop = asyncio.get_running_loop()
        writer = result_store.ResultWriter(tmp_path)
        result = await _stream_full(cursor, "SELECT 1", writer, control, bounded, loop.time())
        assert result is bounded and cursor.statements == [] and cursor.yielded == 0

    asyncio.run(scenario())


def test_row_that_reaches_the_deadline_is_previewed(tmp_path):
    class SlowCursor(StreamCursor):
        async def stream(self, _query):
            for index, row in enumerate(self.rows):
                if index:
                    await asyncio.sleep(0.3)
                self.yielded += 1
                yield (json.dumps(row),)

    async def scenario():
        control = RunRegistry().register(OwnerKey.from_context(CHAT))
        bounded = _bounded_result([], None)  # The baseline saw nothing.
        cursor = SlowCursor(report_rows(5))
        budget_end = asyncio.get_running_loop().time() + 0.2
        writer = result_store.ResultWriter(tmp_path)
        result = await _stream_full(cursor, "SELECT 1", writer, control, bounded, budget_end)
        assert result.stored is not None and result.stored.rows == 2
        assert result.returned is not None and result.returned.complete is False
        assert result.preview is not None and len(result.preview) == 2

    asyncio.run(scenario())


def test_wide_tables_keep_receipts_and_pages_within_budget(tmp_path):
    columns = tuple(f"metric_column_with_a_long_name_{index:03d}" for index in range(100))
    receipt = result_store.build_receipt(
        returned_rows=3000, complete=True, columns=columns, ref="tr_" + "a" * 32, preview=()
    )
    assert size(receipt) <= RECEIPT_LIMIT and receipt["columnCount"] == 100
    assert receipt["columns"] == list(columns[: len(receipt["columns"])])
    narrow = result_store.build_receipt(
        returned_rows=3, complete=True, columns=("a", "b"), ref=None, preview=()
    )
    assert "columnCount" not in narrow

    sink = result_store.TableSink(tmp_path / "r" / "tr_wide.jsonl", "id")
    sink.set_columns(columns)
    for index in range(20):
        sink.add_row(tuple(range(index, index + 100)))
    done = sink.finish(complete=True)
    assert done.stored is not None
    page = result_store.read_page(
        tmp_path / "r" / "tr_wide.jsonl", done.stored, result_store.Position(0), None
    )
    assert size(page) <= result_store.PAGE_LIMIT and page["columnCount"] == 100
    assert page["data"][0] == list(range(100))


def test_cancel_before_the_deadline_keeps_the_baseline(tmp_path):
    """A stop, an outer timeout or a server cancel arrives early: no file, baseline kept (N-5)."""

    async def scenario():
        control = RunRegistry().register(OwnerKey.from_context(CHAT))
        bounded = _bounded_result([(json.dumps({"n": index}),) for index in range(51)], None)
        cursor = StreamCursor(report_rows(300, width=200), cancel_after=120)
        budget_end = asyncio.get_running_loop().time() + 4
        writer = result_store.ResultWriter(tmp_path)
        published = Published()
        result = await _stream_full(
            cursor, "SELECT 1", writer, control, bounded, budget_end, published
        )
        assert result is bounded and len(result.rows) == MAX_ROWS and result.truncated
        assert cursor.yielded == 120 and cursor.finalized is True and published.paths == []
        assert not any(tmp_path.rglob("*.jsonl")) and not any(tmp_path.rglob("*.tmp-*"))

    asyncio.run(scenario())


def test_database_error_after_the_baseline_keeps_the_baseline(tmp_path):
    """A row past LIMIT 51 fails on the server: the call still answers with the baseline (N-7)."""

    class FailingCursor(StreamCursor):
        async def stream(self, _query):
            try:
                for row in self.rows:
                    if self.yielded == 120:
                        raise psycopg.errors.DivisionByZero()
                    self.yielded += 1
                    yield (json.dumps(row),)
            finally:
                self.finalized = True

    async def scenario():
        control = RunRegistry().register(OwnerKey.from_context(CHAT))
        bounded = _bounded_result([(json.dumps({"n": index}),) for index in range(51)], None)
        cursor = FailingCursor(report_rows(300, width=200))
        budget_end = asyncio.get_running_loop().time() + 4
        writer = result_store.ResultWriter(tmp_path)
        published = Published()
        result = await _stream_full(
            cursor, "SELECT 1", writer, control, bounded, budget_end, published
        )
        assert result is bounded and cursor.finalized is True and published.paths == []
        assert not any(tmp_path.rglob("*.jsonl")) and not any(tmp_path.rglob("*.tmp-*"))

    asyncio.run(scenario())


def test_stop_inside_the_deadline_window_publishes_nothing(tmp_path):
    """The stop lands while the server is about to time out: the cancel looks like our own (N-4)."""

    async def scenario():
        control = RunRegistry().register(OwnerKey.from_context(CHAT))
        bounded = _bounded_result([], None)
        cursor = StreamCursor(report_rows(300, width=200), cancel_after=120, cancel_delay=0.3)
        loop = asyncio.get_running_loop()
        budget_end = loop.time() + 0.2
        loop.call_at(budget_end - 0.02, control.request_stop, "user")
        writer = result_store.ResultWriter(tmp_path)
        published = Published()
        with pytest.raises(StopRequested):
            await _stream_full(cursor, "SELECT 1", writer, control, bounded, budget_end, published)
        assert cursor.yielded == 120 and published.paths == []
        assert not any(tmp_path.rglob("*.jsonl")) and not any(tmp_path.rglob("*.tmp-*"))

    asyncio.run(scenario())


def test_abandoned_call_removes_its_published_original(tmp_path):
    """The read is shielded: a file published before or after the caller left is removed (N-4)."""
    before = tmp_path / "before.jsonl"
    after = tmp_path / "after.jsonl"
    before.write_text("[1]\n")
    published = Published()
    published.keep(before)
    published.abandon()
    assert not before.exists() and published.paths == []
    after.write_text("[2]\n")
    published.keep(after)  # The shielded read finished late.
    assert not after.exists() and published.paths == []
    published.abandon()  # Idempotent, and a missing file is not an error.


def test_replayed_receipt_survives_a_step_without_read_back(database, monkeypatch):
    """A governed record replayed into a step that no longer declares read_tool_result."""

    async def scenario():
        context = run_context()
        receipt = await query(database, context, report_rows(3000))
        stored = database["cursors"][-1]
        assert receipt["ref"] in context.results and stored.finalized
        recorded_result = None

        async def replay(*_args, **_kwargs):
            return recorded_result

        live = database_handler.query_database

        async def capture(*args, **kwargs):
            nonlocal recorded_result
            recorded_result = await live(*args, **kwargs)
            return recorded_result

        monkeypatch.setattr(database_handler, "query_database", capture)
        second = await query(database, context, report_rows(3000), call_id="q2")
        monkeypatch.setattr(database_handler, "query_database", replay)
        first = context.results[second["ref"]]
        narrowed = replace(context, results={}, visible_names=frozenset({"database_query"}))
        again = await query(database, narrowed, report_rows(3000), call_id="q2")
        assert again["ref"] == first.ref and again["ref"] in narrowed.results
        handle = narrowed.results[again["ref"]]
        assert handle.path == first.path and handle.path.exists()
        page = await read(
            replace(context, results=narrowed.results), "r1", ref=again["ref"], offset=2999, limit=1
        )
        assert page["data"] == [list(report_rows(3000)[2999].values())]

    asyncio.run(scenario())


def test_expired_run_sources_stop_read_back_before_dispatch(database, monkeypatch):
    """AC-07: once the Run's source grants lapse, a read-back step fails before any tool runs."""
    from types import SimpleNamespace

    from compass_agent.context_runtime import source_access
    from compass_agent.execution_context import current_execution
    from compass_agent.runtime.tool_bindings import RunToolBindings
    from compass_agent.schemas import ToolDefinition, ToolFunction

    class Spy:
        touched: list[str] = []

        def __getattr__(self, name):
            self.touched.append(name)
            raise AssertionError(f"runtime.{name} used after the source check")

    async def capabilities():
        return {"analysis": True, "model": True, "plugins": True}

    def lapsed(*_args, **_kwargs):
        raise source_access.source_denial([{"kind": "retail", "name": "channel_product_daily"}])

    monkeypatch.setattr(source_access, "require_run_sources", lapsed)

    async def scenario():
        context = run_context()
        receipt = await query(database, context, report_rows(3000))
        assert receipt["ref"] in context.results  # A readable original exists.
        bindings = object.__new__(RunToolBindings)
        bindings.runtime = Spy()  # type: ignore[assignment]
        bindings.state = SimpleNamespace(trace=None)
        bindings.trusted, bindings.controlled = SimpleNamespace(), None
        bindings.control, bindings.budget = SimpleNamespace(id=uuid4()), Budget()
        journal = SimpleNamespace(
            context_binding={"generation": 1},
            capabilities=capabilities,
            store=None,
            run_id=uuid4(),
            epoch=uuid4(),
        )
        call = SimpleNamespace(
            id="r1",
            function=SimpleNamespace(
                name="read_tool_result",
                arguments=json.dumps({"ref": receipt["ref"], "offset": 0}),
            ),
        )
        step = SimpleNamespace(id=uuid4(), index=1, tool_calls=[call])
        definitions = [ToolDefinition(function=ToolFunction(name="read_tool_result"))]
        token = current_execution.set(journal)
        try:
            with pytest.raises(ModelError) as error:
                await bindings.dispatch(step, definitions)
        finally:
            current_execution.reset(token)
        assert (error.value.code, error.value.reason_code) == (
            "source_access_denied",
            "database_access_denied",
        )
        assert Spy.touched == []  # No tool context was built, so no content was read.

    asyncio.run(scenario())


@pytest.mark.parametrize(
    ("snapshot", "expected"),
    [(None, ["database_query", "read_tool_result"]), ({"kinds": ["detail"]}, ["database_query"])],
)
def test_query_provider_declares_read_back_beside_database_query(snapshot, expected):
    """A real Run gets database_query from the connection provider, so read-back must come too."""
    from types import SimpleNamespace

    from compass_agent.data_connections.tools import provider
    from compass_agent.execution_context import current_execution

    bound = SimpleNamespace(
        connection_id=uuid4(), revision=1, tenant_id=uuid4(), workspace_id=uuid4()
    )
    connections = SimpleNamespace(bindings_for_run=lambda _scope: (bound,))
    if snapshot:
        snapshot = {
            **snapshot,
            "connectionId": str(bound.connection_id),
            "connectionRevision": 1,
            "tenantId": str(bound.tenant_id),
            "workspaceId": str(bound.workspace_id),
        }
    journal = SimpleNamespace(search_snapshot=snapshot, store=None, run_id=uuid4())
    if snapshot:
        journal.store = SimpleNamespace(source_settings=None)

    async def scenario():
        control = RunRegistry().register(OwnerKey.from_context(CHAT))
        token = current_execution.set(journal)
        try:
            if snapshot:
                from compass_agent.documents import client

                verified = client.verify
                client.verify = lambda *_args, **_kwargs: True
                try:
                    entries = await provider(connections)(CHAT, control, lambda _event: None)
                finally:
                    client.verify = verified
            else:
                entries = await provider(connections)(CHAT, control, lambda _event: None)
        finally:
            current_execution.reset(token)
        assert [entry.name for entry in entries] == expected

    asyncio.run(scenario())


@pytest.mark.parametrize("scope", ["platform", "operations", "finance"])
@pytest.mark.parametrize("search", [None, {"connectionId": "c1", "connectionRevision": 1}])
def test_every_scope_profile_exposes_read_back_only_with_database_query(scope, search):
    # Managed Runs pass through resolve_profile; a scope ceiling that drops read_tool_result
    # would silently fall back to the 50-row baseline (the N-10 failure class).
    from compass_agent.context_runtime.profiles import PHASES, resolve_profile

    for phase in PHASES:
        tools = resolve_profile(
            scope,
            "business_qa",
            "SC-01",
            phase,
            available=("todo_write", "database_query", "read_tool_result"),
            plugins=False,
            search=search,
        ).tools
        expected = phase in ("query", "analyze") and search is None
        assert ("read_tool_result" in tools) is expected, (scope, phase, search, tools)
        if search is None:
            assert ("database_query" in tools) is expected, (scope, phase, tools)


@pytest.mark.parametrize(
    ("sources", "expected"),
    [({"fixture": 1}, ["database_query", "read_tool_result"]), ({}, [])],
)
def test_managed_run_without_sources_drops_read_back_with_database_query(
    system, monkeypatch, sources, expected
):
    from datetime import date

    from compass_agent.context_runtime.contracts import ContextRequest
    from compass_agent.context_runtime.pipeline import prepare_input
    from compass_agent.promptops.reader import PromptReader
    from compass_agent.schemas import (
        ChatMessage,
        GenerateInput,
        ModelTokenLimits,
        TenantScope,
        ToolDefinition,
        ToolFunction,
        TrustedContext,
    )
    from sqlalchemy.orm import Session

    client, engine = system
    generation = first_release(client)["generation"]
    monkeypatch.setattr(
        "compass_agent.context_runtime.pipeline.sources", lambda _tx, _scope: sources
    )
    owner = TrustedContext(
        actor_user_id=uuid4(),
        purpose="chat",
        scope=TenantScope(kind="tenant", tenant_id=uuid4(), workspace_id=uuid4()),
    )
    names = ("todo_write", "database_query", "read_tool_result")
    with Session(engine) as tx:
        info = PromptReader.describe(tx, generation)
        compiled = prepare_input(
            tx,
            ContextRequest(
                str(uuid4()),
                "model:1",
                "tenant",
                "workspace",
                "finance",
                "business_qa",
                "SC-01",
                "query",
                generation,
                1,
            ),
            {
                "generation": generation,
                "policyVersion": info.policy_version,
                "policyDigest": info.policy_digest,
                "manifestDigest": info.manifest_digest,
                "scopeProfile": "finance",
                "registry": True,
            },
            GenerateInput(
                messages=[ChatMessage(role="user", content="核对本周指标")],
                tools=[ToolDefinition(function=ToolFunction(name=n)) for n in names],
            ),
            ModelTokenLimits(max_input_tokens=98304, max_output_tokens=4096),
            owner,
            {"analysis": True, "model": True, "plugins": False},
            None,
            variables={"period": "本周", "unit": "元", "audience": "经营负责人"},
            as_of=date(2026, 11, 22),
        )
    declared = [t.function.name for t in compiled.request.tools or []]
    assert [n for n in declared if n != "todo_write"] == expected
