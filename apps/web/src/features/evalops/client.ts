import { useEffect, useMemo, useRef, useState } from "react";
import type { DocumentSession } from "@/client/request-scope";
import { ApiError } from "@/client/request-scope";
import type { EvalCase, EvalDetail } from "@/contracts/evalops";
import type { StandardCommand, StandardRef } from "@/contracts/evalops-standards";

export type Scope = { tenantId: string; workspaceId: string };

export function evalClient(session: DocumentSession, scope: Scope) {
  const url = (path: string) =>
    "evalops/" + path + (path.includes("?") ? "&" : "?") + new URLSearchParams(scope);
  return {
    get<T>(path: string, signal: AbortSignal) {
      return session.request<T>(url(path), "GET", undefined, { signal, retainOnNotFound: true });
    },
    writeStandard(command: StandardCommand, signal: AbortSignal) {
      return session.request<StandardRef>(url("standards"), "POST", command, {
        signal,
        retainOnNotFound: true,
      });
    },
    writeSet<T>(command: Record<string, unknown>, signal: AbortSignal) {
      return session.request<T>(url("sets"), "POST", command, {
        signal,
        retainOnNotFound: true,
        retainOnForbidden: true,
      });
    },
    confirm(input: { run_id: string; revision: string; scenario?: string }, signal: AbortSignal) {
      return session.request<EvalDetail>(
        url("cases"),
        "POST",
        { ...input, kind: "run" },
        {
          signal,
          retainOnNotFound: true,
        },
      );
    },
  };
}
export type SetClient = ReturnType<typeof evalClient>;
export type Client = Pick<SetClient, "get" | "confirm">;
export type RuleClient = Pick<SetClient, "get" | "writeStandard">;
export type Address = Pick<EvalCase, "case_id" | "case_version">;
export const address = ({ case_id, case_version }: Address) =>
  `cases/${encodeURIComponent(case_id)}/${case_version}`;
export function messageFor(error: unknown) {
  return error instanceof ApiError ? error.message : "来源暂不可用，请重试。";
}

// 路径或代次变化后立即隐藏旧结果，清理时取消旧请求，防止晚到响应覆盖新选择。
export function useRead<T>(client: Pick<Client, "get">, path: string, delay = 0) {
  const [revision, reload] = useState(0);
  // 条件 A → B → A 快速切换时，第二次 A 也需要重新验权。
  const request = useMemo(() => ({ client, path, revision }), [client, path, revision]);
  const [result, setResult] = useState<{
    request: typeof request;
    value?: T;
    error?: string;
  }>();
  useEffect(() => {
    const c = new AbortController();
    const read = () =>
      request.client.get<T>(request.path, c.signal).then(
        (value) => {
          if (!c.signal.aborted) setResult({ request, value });
        },
        (error) => {
          if (!c.signal.aborted) setResult({ request, error: messageFor(error) });
        },
      );
    const timer = delay ? setTimeout(read, delay) : undefined;
    if (!delay) void read();
    return () => {
      clearTimeout(timer);
      c.abort();
    };
  }, [request, delay]);
  const current = result?.request === request ? result : undefined;
  return { value: current?.value, error: current?.error, retry: () => reload((v) => v + 1) };
}

type PendingCommand<T = StandardCommand> = T extends StandardCommand ? Omit<T, "requestId"> : never;

export function useStandardWrite(client: RuleClient, route: string) {
  const [busy, setBusy] = useState(false);
  const [failure, report] = useState<{ message: string; conflict: boolean }>();
  const active = useRef<AbortController | null>(null);
  const last = useRef<{ payload: string; requestId: string } | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  async function run(command: PendingCommand, success: (result: StandardRef) => void) {
    // hash 先更新，React 随后替换旧版按钮。此间的按键不能写入旧版本。
    if (active.current || window.location.hash !== route) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    report(undefined);
    try {
      // 超时后重试同一次写入，内容变化则使用新的请求号。
      const payload = JSON.stringify(command);
      if (last.current?.payload !== payload)
        last.current = { payload, requestId: crypto.randomUUID() };
      const ref = await client.writeStandard(
        { ...command, requestId: last.current.requestId },
        controller.signal,
      );
      if (!controller.signal.aborted && window.location.hash === route) {
        last.current = null;
        success(ref);
      }
    } catch (error) {
      if (!controller.signal.aborted && window.location.hash === route)
        report({
          message: messageFor(error),
          conflict: error instanceof ApiError && error.status === 409,
        });
    } finally {
      active.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  return { busy, failure, run };
}
