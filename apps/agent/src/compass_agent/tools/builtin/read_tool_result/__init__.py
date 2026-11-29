"""Read back a stored large tool result in the Run that produced it."""

import asyncio
import json
import logging

from pydantic import Field, ValidationError, model_validator

from compass_agent.prompt_assets import tool_text
from compass_agent.schemas import RunContractModel, ToolDefinition, ToolFunction
from compass_agent.tools.catalog_contracts import ToolSpec
from compass_agent.tools.contracts import (
    ExecutionError,
    ExecutionReceipt,
    InProcessBinding,
    RegisteredTool,
    ResourceUnconfirmed,
    ResultHandle,
    StopRequested,
    ToolExecutionContext,
    ToolPolicy,
)
from compass_agent.tools.registry import bounded_payload, parse_arguments
from compass_agent.tools.result_store import (
    MAX_PAGE_ROWS,
    Position,
    PositionError,
    ResultReadFailed,
    decode_cursor,
    read_page,
)

logger = logging.getLogger(__name__)

NAME = "read_tool_result"
REF_PATTERN = r"^tr_[0-9a-f]{32}$"


class ReadToolResultInput(RunContractModel):
    ref: str = Field(pattern=REF_PATTERN)
    offset: int | None = Field(default=None, ge=0)
    limit: int | None = Field(default=None, ge=1, le=MAX_PAGE_ROWS)
    cursor: str | None = Field(default=None, min_length=1, max_length=256)

    @model_validator(mode="after")
    def check_position(self):
        if self.cursor is not None and (self.offset is not None or self.limit is not None):
            raise ValueError("cursor 与 offset/limit 互斥")
        return self


def definition(_context=None) -> ToolDefinition:
    schema = ReadToolResultInput.model_json_schema(by_alias=True)
    schema.pop("title", None)
    return ToolDefinition(
        function=ToolFunction(
            name=NAME,
            description=tool_text(NAME),
            parameters={"type": "object", **schema},
        )
    )


def _status(context: ToolExecutionContext, status, code: str) -> ExecutionReceipt:
    return ExecutionReceipt(context.call_id, status, "confirmed", {"status": status, "code": code})


def _read(handle: ResultHandle, request: ReadToolResultInput) -> dict:
    stored = handle.stored
    try:
        start = (
            decode_cursor(stored.ref, request.cursor, stored)
            if request.cursor is not None
            else Position(request.offset or 0)
        )
        return read_page(handle.path, stored, start, request.limit)
    except PositionError:
        return {"status": "error", "code": "invalid_position"}
    except (OSError, ResultReadFailed, UnicodeDecodeError, json.JSONDecodeError):
        return {"status": "error", "code": "result_read_failed"}


async def execute(args: object, context: ToolExecutionContext) -> ExecutionReceipt:
    try:
        request = ReadToolResultInput.model_validate(args)
    except ValidationError as error:
        if any(item["loc"][:1] == ("ref",) for item in error.errors()):
            return _status(context, "rejected", "result_unavailable")
        return _status(context, "error", "invalid_position")
    handle = context.results.get(request.ref)
    if handle is None or handle.run_id != context.run_id or handle.owner != context.owner:
        # Other Runs, sessions, users and forged refs share one code; existence is not revealed.
        return _status(context, "rejected", "result_unavailable")
    try:
        if handle.revalidate is not None and not await context.control.perform(handle.revalidate):
            return _status(context, "rejected", "result_access_expired")
    except (StopRequested, ExecutionError, ResourceUnconfirmed, TimeoutError):
        raise  # Run control and dispatcher signals keep their own handling.
    except Exception:
        # Any failure to confirm the source is one safe code; details stay out of the model.
        logger.warning("read_tool_result.revalidate_failed", exc_info=True)
        return _status(context, "error", "source_authorization_unavailable")
    context.require_running()
    from compass_agent.execution_context import recorded

    page = await recorded(
        "tool",
        f"{NAME}:{context.call_id}",
        request.model_dump(mode="json"),
        lambda: asyncio.to_thread(_read, handle, request),
        dict,
    )
    status = "ok" if page.get("status") == "ok" else "error"
    return ExecutionReceipt(context.call_id, status, "confirmed", page)


def read_tool_result_tool() -> RegisteredTool:
    return RegisteredTool(
        NAME,
        definition(),
        ToolPolicy(),
        InProcessBinding(execute),
        parse_arguments,
        lambda _args, execution: execution.require_running(),
        bounded_payload,
        parallel_safe=True,
        timeout_s=5,
    )


SPEC = ToolSpec(
    NAME,
    "builtin",
    "database",
    definition,
    lambda context: context.database,
    parallel_safe=True,
    factory=read_tool_result_tool,
)
