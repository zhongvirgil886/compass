"""Large tool-result storage: thresholds, receipts, atomic files and paged read-back."""

import json
import os
import stat
from uuid import UUID

import pytest
from compass_agent.tools import result_store as store
from compass_agent.tools.builtin.database_query import DatabaseResult
from compass_agent.tools.result_store import (
    PAGE_LIMIT,
    RAW_LIMIT,
    RECEIPT_LIMIT,
    Position,
    PositionError,
    ResultReadFailed,
    ResultWriter,
    build_receipt,
    decode_cursor,
    encode_cursor,
    read_page,
    size,
)

RUN = UUID("00000000-0000-4000-8000-000000000001")
RESULT_ID = "00000000-0000-4000-8000-0000000000aa"
REF = "tr_" + "1" * 32


def sink_for(tmp_path, columns=("n", "label"), *, reserve=0, max_bytes=store.MAX_STORED_BYTES):
    sink = ResultWriter(tmp_path, reserve=reserve, max_bytes=max_bytes).open(RUN, REF, RESULT_ID)
    sink.set_columns(columns)
    return sink


def observation_bytes(columns, rows):
    result = DatabaseResult(RESULT_ID, tuple(columns), tuple(rows), False)
    return len(result.observation().encode())


def fill_to(tmp_path, target, *, reserve=0):
    """Rows whose exact observation (plus reserve) equals ``target`` bytes."""
    columns = ("v",)
    rows = []
    while observation_bytes(columns, [*rows, ("x" * 20,)]) + reserve <= target:
        rows.append(("x" * 20,))
    gap = target - reserve - observation_bytes(columns, rows)
    assert gap > 5, "fixture needs room for one more padded row"
    rows.append(("y" * (gap - 5),))  # ,["…"] adds 5 bytes of framing
    assert observation_bytes(columns, rows) + reserve == target
    sink = sink_for(tmp_path, columns, reserve=reserve)
    for row in rows:
        assert sink.add_row(row)
    return sink, rows


@pytest.mark.parametrize("reserve", [0, 97])
def test_threshold_uses_exact_model_visible_bytes(tmp_path, reserve):
    equal, rows = fill_to(tmp_path / "equal", RAW_LIMIT, reserve=reserve)
    assert equal.observed == RAW_LIMIT
    done = equal.finish(complete=True)
    assert done.raw_rows == tuple(rows) and done.stored is None
    assert not (tmp_path / "equal").exists()  # Small results never create a file.

    over, rows = fill_to(tmp_path / "over", RAW_LIMIT + 1, reserve=reserve)
    done = over.finish(complete=True)
    assert done.raw_rows is None and done.stored is not None
    assert done.stored.rows == len(rows) and done.stored.complete is True


def test_published_file_is_complete_private_and_atomic(tmp_path):
    sink = sink_for(tmp_path)
    rows = [(i, f"label-{i}") for i in range(500)]
    for row in rows:
        assert sink.add_row(row)
    path = tmp_path / str(RUN) / f"{REF}.jsonl"
    assert not path.exists()  # Not visible before publish.
    assert [p.name for p in path.parent.iterdir()][0].startswith(f"{REF}.jsonl.tmp-")
    done = sink.finish(complete=True)
    stored = done.stored
    assert stored is not None
    assert [tuple(json.loads(line)) for line in path.read_text().splitlines()] == rows
    assert stored.bytes == path.stat().st_size and stored.rows == 500
    assert stat.S_IMODE(path.stat().st_mode) == 0o600
    assert stat.S_IMODE(path.parent.stat().st_mode) == 0o700
    assert [p.name for p in path.parent.iterdir()] == [path.name]


def test_storage_cap_marks_partial_result(tmp_path):
    sink = sink_for(tmp_path, max_bytes=100)
    accepted = 0
    while sink.add_row((accepted, "label")):
        accepted += 1
    done = sink.finish(complete=False)
    assert done.stored is not None and done.stored.complete is False
    assert done.stored.rows == accepted and done.stored.bytes <= 100


def test_partial_small_result_is_still_stored(tmp_path):
    sink = sink_for(tmp_path)
    sink.add_row((1, "a"))
    done = sink.finish(complete=False)
    assert done.raw_rows is None and done.stored is not None and done.stored.complete is False


@pytest.mark.parametrize("failure", ["mkdir", "open", "write", "fsync", "replace"])
def test_storage_failures_degrade_without_raising(tmp_path, monkeypatch, failure):
    def boom(*_args, **_kwargs):
        raise OSError("injected")

    if failure == "mkdir":
        monkeypatch.setattr(store.Path, "mkdir", boom)
    elif failure == "open":
        monkeypatch.setattr(store.os, "open", boom)
    elif failure == "fsync":
        monkeypatch.setattr(store.os, "fsync", boom)
    elif failure == "replace":
        monkeypatch.setattr(store.os, "replace", boom)
    sink = sink_for(tmp_path)
    rows = [(i, "label" * 10) for i in range(200)]
    for index, row in enumerate(rows):
        if failure == "write" and sink.handle is not None and index == 150:

            class Broken:
                def write(self, _line):
                    raise OSError("disk full")

                def close(self):
                    pass

            sink.handle.close()
            sink.handle = Broken()
        assert sink.add_row(row)
    done = sink.finish(complete=True)
    assert done.store_error == "result_store_unavailable" and done.stored is None
    assert done.rows == 200  # Counting continues after a storage failure.
    leftovers = list((tmp_path / str(RUN)).glob("*")) if (tmp_path / str(RUN)).exists() else []
    assert leftovers == []


def test_receipt_fits_budget_and_marks_excerpts():
    columns = tuple(f"column_{i}" for i in range(15))
    preview = tuple(tuple("v" * 40 for _ in columns) for _ in range(5))
    receipt = build_receipt(
        returned_rows=10000, complete=True, columns=columns, ref=REF, preview=preview
    )
    assert size(receipt) <= RECEIPT_LIMIT
    assert list(receipt)[:5] == ["status", "returnedRows", "complete", "columns", "ref"]
    assert "resultId" not in receipt
    narrow = build_receipt(
        returned_rows=10000,
        complete=True,
        columns=("n",),
        ref=REF,
        preview=(("x" * 40,),) * 5,
    )
    assert len(narrow["preview"]) == 5
    assert narrow["preview"][0][0] == {"excerpt": "x" * 32 + "…", "chars": 40}
    failed = build_receipt(
        returned_rows=3,
        complete=True,
        columns=("n",),
        ref=None,
        preview=(),
        note="完整结果暂不可读",
    )
    assert failed["ref"] is None and failed["note"] == "完整结果暂不可读"


def stored_file(tmp_path, rows, columns=("n", "label")):
    sink = sink_for(tmp_path, columns)
    for row in rows:
        sink.add_row(row)
    sink.reserve = RAW_LIMIT  # Force storage for small fixtures.
    done = sink.finish(complete=True)
    assert done.stored is not None
    return tmp_path / str(RUN) / f"{REF}.jsonl", done.stored


def test_reads_first_middle_and_last_rows(tmp_path):
    rows = [(i, f"label-{i}") for i in range(10000)]
    path, stored = stored_file(tmp_path, rows)
    first = read_page(path, stored, Position(0), None)
    assert first["range"] == {"unit": "row", "start": 0, "end": len(first["data"])}
    assert size(first) <= PAGE_LIMIT and first["complete"] is False
    middle = read_page(path, stored, Position(8000), 1)
    assert middle["data"] == [[8000, "label-8000"]] and middle["nextCursor"]
    last = read_page(path, stored, Position(9999), None)
    assert last["data"] == [[9999, "label-9999"]]
    assert last["complete"] is True and last["nextCursor"] is None
    assert last["sourceComplete"] is True
    with pytest.raises(PositionError):
        read_page(path, stored, Position(10000), None)


def test_cursor_pages_are_contiguous(tmp_path):
    rows = [(i, f"label-{i}") for i in range(700)]
    path, stored = stored_file(tmp_path, rows)
    seen, position = [], Position(0)
    while True:
        page = read_page(path, stored, position, None)
        assert size(page) <= PAGE_LIMIT
        seen.extend(tuple(row) for row in page["data"])
        if page["nextCursor"] is None:
            break
        position = decode_cursor(REF, page["nextCursor"], stored)
    assert seen == rows


def test_oversized_field_continues_with_fragment_cursor(tmp_path):
    long_value = "长" * 3000 + "end"
    rows = [(0, "short"), (1, long_value), (2, "after")]
    path, stored = stored_file(tmp_path, rows)
    page = read_page(path, stored, Position(1), None)
    assert page["range"]["unit"] == "char"
    pieces = []
    while page["range"]["unit"] == "char" and page["range"]["row"] == 1:
        assert size(page) <= PAGE_LIMIT
        pieces.append(page["data"]["text"])
        page = read_page(path, stored, decode_cursor(REF, page["nextCursor"], stored), None)
    assert json.loads("".join(pieces)) == [1, long_value]
    assert page["data"] == [[2, "after"]] and page["complete"] is True


def test_cursor_rejects_other_refs_garbage_and_out_of_range(tmp_path):
    path, stored = stored_file(tmp_path, [(i, "x") for i in range(10)])
    good = encode_cursor(REF, Position(3))
    assert decode_cursor(REF, good, stored) == Position(3)
    for cursor in (
        encode_cursor("tr_" + "2" * 32, Position(3)),
        "!!!",
        "e30",  # {}
        encode_cursor(REF, Position(99)),
        encode_cursor(REF, Position(-1)),
    ):
        with pytest.raises(PositionError):
            decode_cursor(REF, cursor, stored)


def test_size_mismatch_and_missing_file_are_read_failures(tmp_path):
    path, stored = stored_file(tmp_path, [(i, "x") for i in range(10)])
    with path.open("ab") as handle:
        handle.write(b"[]\n")
    with pytest.raises(ResultReadFailed):
        read_page(path, stored, Position(0), None)
    os.unlink(path)
    with pytest.raises(ResultReadFailed):
        read_page(path, stored, Position(0), None)
