"""Large tool-result storage, bounded receipts and paged read-back.

Producers stream rows into a ``TableSink``. While the exact model-visible observation stays within
``RAW_LIMIT`` bytes nothing touches the disk; once it grows past the threshold the rows are written
to a private file that is published atomically. The module has no Run, Journal or database
dependency so other producers (MCP, sub-agent reports) can reuse it.
"""

from __future__ import annotations

import base64
import binascii
import contextlib
import hashlib
import json
import logging
import os
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

from compass_agent.tools.contracts import json_bytes

logger = logging.getLogger(__name__)

RAW_LIMIT = 2048  # Token upper bound (UTF-8 bytes); equal to the limit still passes raw.
RECEIPT_LIMIT = 512
PREVIEW_ROWS = 5
CELL_CHARS = 32
PAGE_LIMIT = 2048
MAX_PAGE_ROWS = 200
MAX_STORED_BYTES = 32 * 1024 * 1024
# Budget from the start of a query (connect, baseline and full stream) to the end of the full
# stream; well inside the handler's 8 s perform timeout and the 5 s statement_timeout.
READ_SOFT_DEADLINE_S = 4.0
STORE_UNAVAILABLE = "result_store_unavailable"
STORE_NOTE = "完整结果暂不可读"


def size(value: object) -> int:
    """utf8_upper_bound: serialized UTF-8 bytes are the token upper bound."""
    return len(json_bytes(value))


@dataclass(frozen=True, slots=True)
class StoredResult:
    """Journal-safe description of a published table file. It never carries data rows."""

    ref: str
    columns: tuple[str, ...]
    rows: int
    complete: bool
    bytes: int
    sha256: str


@dataclass(frozen=True, slots=True)
class Returned:
    """Size of a governed result, kept even when its file could not be stored."""

    rows: int
    complete: bool
    columns: tuple[str, ...] = ()


@dataclass(frozen=True, slots=True)
class Finished:
    raw_rows: tuple[tuple[Any, ...], ...] | None = None
    stored: StoredResult | None = None
    store_error: str | None = None
    rows: int = 0
    complete: bool = True


def new_ref() -> str:
    from compass_agent.execution_context import uuid4 as deterministic_uuid4

    return "tr_" + deterministic_uuid4().hex


def result_path(root: Path, run_id: UUID, ref: str) -> Path:
    return root / str(run_id) / f"{ref}.jsonl"


class TableSink:
    """One tool call's original rows, buffered in memory until they outgrow the raw limit."""

    def __init__(
        self,
        final: Path,
        result_id: str,
        *,
        reserve: int = 0,
        max_bytes: int = MAX_STORED_BYTES,
    ):
        self.final = final
        self.result_id = result_id
        self.reserve = reserve
        self.max_bytes = max_bytes
        self.columns: tuple[str, ...] = ()
        self.base = self._base_bytes(())
        self.row_bytes = 0
        self.rows = 0
        self.stored_bytes = 0
        self.digest = hashlib.sha256()
        self.pending: list[tuple[bytes, tuple[Any, ...]]] = []
        self.temp: Path | None = None
        self.handle: Any = None
        self.failed = False

    def _base_bytes(self, columns: tuple[str, ...]) -> int:
        # The exact baseline observation of an empty table: DatabaseResult.observation().
        return size(
            {
                "status": "ok",
                "columns": columns,
                "rows": [],
                "truncated": False,
                "resultId": self.result_id,
            }
        )

    @property
    def observed(self) -> int:
        separators = max(self.rows - 1, 0)
        return self.base + self.reserve + self.row_bytes + separators

    def set_columns(self, columns: tuple[str, ...]) -> None:
        self.columns = columns
        self.base = self._base_bytes(columns)

    def add_row(self, row: tuple[Any, ...]) -> bool:
        """Return False at the storage cap; the caller then stops and marks the result partial."""
        encoded = json_bytes(list(row))
        line = encoded + b"\n"
        if self.stored_bytes + len(line) > self.max_bytes:
            return False
        self.rows += 1
        self.row_bytes += len(encoded)
        self.stored_bytes += len(line)
        self.digest.update(line)
        if self.failed:
            return True  # Keep counting so the receipt reports the real size.
        if self.handle is None:
            self.pending.append((line, row))
            if self.observed > RAW_LIMIT:
                self._open_and_flush()
            return True
        self._write(line)
        return True

    def _open_and_flush(self) -> None:
        pending, self.pending = self.pending, []
        try:
            self.final.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
            self.temp = self.final.with_name(f"{self.final.name}.tmp-{uuid4().hex}")
            descriptor = os.open(self.temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            self.handle = os.fdopen(descriptor, "wb")
            for line, _row in pending:
                self.handle.write(line)
        except OSError:
            self._fail()

    def _write(self, line: bytes) -> None:
        try:
            self.handle.write(line)
        except OSError:
            self._fail()

    def _fail(self) -> None:
        if not self.failed:
            logger.warning("tool_result.store_failed")
        self.failed = True
        self.discard()

    def finish(self, *, complete: bool) -> Finished:
        if complete and not self.failed and self.handle is None and self.observed <= RAW_LIMIT:
            return Finished(raw_rows=tuple(row for _line, row in self.pending), rows=self.rows)
        if self.handle is None and not self.failed:
            self._open_and_flush()  # Partial results are always kept, even when small.
        if self.failed:
            return Finished(store_error=STORE_UNAVAILABLE, rows=self.rows, complete=complete)
        handle = self.handle
        assert handle is not None
        try:
            handle.flush()
            os.fsync(handle.fileno())
            handle.close()
            self.handle = None
            assert self.temp is not None
            os.replace(self.temp, self.final)
            self.temp = None
        except OSError:
            self._fail()
            return Finished(store_error=STORE_UNAVAILABLE, rows=self.rows, complete=complete)
        stored = StoredResult(
            self.final.stem,
            self.columns,
            self.rows,
            complete,
            self.stored_bytes,
            self.digest.hexdigest(),
        )
        return Finished(stored=stored, rows=self.rows, complete=complete)

    def discard(self) -> None:
        with contextlib.suppress(OSError):
            if self.handle is not None:
                self.handle.close()
        self.handle = None
        with contextlib.suppress(OSError):
            if self.temp is not None:
                self.temp.unlink(missing_ok=True)
        self.temp = None
        self.pending = []


@dataclass(frozen=True, slots=True)
class ResultWriter:
    root: Path
    reserve: int = 0
    max_bytes: int = MAX_STORED_BYTES
    soft_deadline_s: float = READ_SOFT_DEADLINE_S

    def open(self, run_id: UUID, ref: str, result_id: str) -> TableSink:
        return TableSink(
            result_path(self.root, run_id, ref),
            result_id,
            reserve=self.reserve,
            max_bytes=self.max_bytes,
        )


def excerpt(value: Any) -> Any:
    if isinstance(value, str) and len(value) > CELL_CHARS:
        return {"excerpt": value[:CELL_CHARS] + "…", "chars": len(value)}
    return value


def fit_columns(columns: tuple[str, ...], budget: int) -> dict[str, Any]:
    """Column names within ``budget`` bytes; a wide table also reports its full column count."""
    kept: list[str] = []
    for name in columns:
        if size([*kept, name]) > budget:
            return {"columns": kept, "columnCount": len(columns)}
        kept.append(name)
    return {"columns": kept}


def build_receipt(
    *,
    returned_rows: int,
    complete: bool,
    columns: tuple[str, ...],
    ref: str | None,
    preview: tuple[tuple[Any, ...], ...],
    extra: dict | None = None,
    note: str | None = None,
) -> dict:
    receipt: dict[str, Any] = {
        "status": "ok",
        "returnedRows": returned_rows,
        "complete": complete,
        **fit_columns(columns, RECEIPT_LIMIT // 2),
        "ref": ref,
    }
    if note:
        receipt["note"] = note
    receipt.update(extra or {})
    receipt["preview"] = []
    if size(receipt) > RECEIPT_LIMIT:
        # Status, scale, completeness, columns and ref take priority over the budget (FR-03).
        logger.info("tool_result.receipt_over_budget columns=%s", len(columns))
        return receipt
    for row in preview[:PREVIEW_ROWS]:
        receipt["preview"].append([excerpt(value) for value in row])
        if size(receipt) > RECEIPT_LIMIT:
            receipt["preview"].pop()
            break
    return receipt


class PositionError(ValueError):
    pass


class ResultReadFailed(OSError):
    pass


@dataclass(frozen=True, slots=True)
class Position:
    row: int
    char: int = 0


def _ref_hash(ref: str) -> str:
    return hashlib.sha256(ref.encode()).hexdigest()[:8]


def encode_cursor(ref: str, position: Position) -> str:
    raw = json_bytes({"v": 1, "r": position.row, "c": position.char, "h": _ref_hash(ref)})
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


def decode_cursor(ref: str, cursor: str, stored: StoredResult) -> Position:
    try:
        data = json.loads(base64.urlsafe_b64decode(cursor + "=" * (-len(cursor) % 4)))
        row, char = data["r"], data["c"]
        valid = (
            data["v"] == 1
            and data["h"] == _ref_hash(ref)
            and type(row) is int
            and type(char) is int
        )
    except (ValueError, TypeError, KeyError, binascii.Error) as error:
        raise PositionError() from error
    if not valid or row < 0 or char < 0 or (stored.rows and row >= stored.rows):
        raise PositionError()
    return Position(row, char)


def read_page(path: Path, stored: StoredResult, start: Position, limit: int | None) -> dict:
    try:
        if path.stat().st_size != stored.bytes:
            raise ResultReadFailed()
    except FileNotFoundError as error:
        raise ResultReadFailed() from error
    if start.row > 0 and start.row >= stored.rows:
        raise PositionError()
    want = min(limit or MAX_PAGE_ROWS, MAX_PAGE_ROWS)
    page: dict[str, Any] = {
        "status": "ok",
        "ref": stored.ref,
        "range": None,
        **fit_columns(stored.columns, PAGE_LIMIT // 2),
        "data": [],
        "nextCursor": None,
        "complete": False,
        "sourceComplete": stored.complete,
    }
    data: list[Any] = page["data"]
    with path.open("rb") as handle:
        for index, raw in enumerate(handle):
            if index < start.row:
                continue
            text = raw.decode().removesuffix("\n")
            row = json.loads(text)
            if start.char or (
                not data
                and size(
                    {
                        **page,
                        "range": {"unit": "row", "start": index, "end": index + 1},
                        "data": [row],
                        "nextCursor": encode_cursor(stored.ref, Position(index + 1)),
                    }
                )
                > PAGE_LIMIT
            ):
                return _fragment(page, stored, index, text, start.char)
            data.append(row)
            end = start.row + len(data)
            trial = {
                **page,
                "range": {"unit": "row", "start": start.row, "end": end},
                "nextCursor": encode_cursor(stored.ref, Position(end)),
            }
            if size(trial) > PAGE_LIMIT:
                data.pop()
                break
            if len(data) == want:
                break
    end = start.row + len(data)
    page["range"] = {"unit": "row", "start": start.row, "end": end}
    page["complete"] = end >= stored.rows
    page["nextCursor"] = None if page["complete"] else encode_cursor(stored.ref, Position(end))
    return page


def _fragment(page: dict, stored: StoredResult, row: int, text: str, char: int) -> dict:
    if char >= len(text):
        raise PositionError()

    def candidate(end: int) -> dict:
        done = end >= len(text)
        complete = done and row + 1 >= stored.rows
        following = Position(row + 1) if done else Position(row, end)
        return {
            **page,
            "range": {"unit": "char", "row": row, "start": char, "end": end},
            "data": {"row": row, "text": text[char:end]},
            "complete": complete,
            "nextCursor": None if complete else encode_cursor(stored.ref, following),
        }

    # Largest end that fits the page budget; always advance at least one character.
    low, high = char + 1, len(text)
    while low < high:
        middle = (low + high + 1) // 2
        if size(candidate(middle)) <= PAGE_LIMIT:
            low = middle
        else:
            high = middle - 1
    return candidate(low)
