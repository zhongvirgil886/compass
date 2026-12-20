"use client";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { ConfigProvider } from "antd";
import { BookOpen, ClipboardCheck, Database, Folder } from "lucide-react";
import { useDocumentSession } from "@/components/shell/session-boundary";
import type { PagePayload } from "@/contracts/page";
import { evalClient, type Scope } from "./client";
import { Dictionary } from "./dictionary";
import { Pool, initial } from "./pool";
import { Rules } from "./rules";
import { Sets } from "./sets";
import { evalopsAntTheme } from "./set-common";
import "./evalops.css";
import "./sets.css";
import "./rules.css";

const sections = [
  ["pool", "候选样本库", Database],
  ["dictionary", "特征字典", BookOpen],
  ["sets", "评测集", Folder],
  ["rules", "评估标准", ClipboardCheck],
] as const;
function listen(handler: () => void) {
  window.addEventListener("hashchange", handler);
  return () => window.removeEventListener("hashchange", handler);
}
function current() {
  return location.hash.slice(1);
}
function server() {
  return "pool";
}
export function EvalOpsPage({ scope }: { payload: PagePayload; scope: Scope }) {
  const session = useDocumentSession();
  const { tenantId, workspaceId } = scope;
  const client = useMemo(
    () => evalClient(session, { tenantId, workspaceId }),
    [session, tenantId, workspaceId],
  );
  const [state, setState] = useState(initial);
  const [tab, param, detailTab, version] = useSyncExternalStore(listen, current, server).split("/");
  const [id] = sections.find(([k]) => k === tab) ?? sections[0];
  const tabs = useRef<HTMLElement>(null);
  useEffect(() => {
    const bar = tabs.current;
    if (!bar) return;
    const reveal = () => {
      const active = bar.querySelector('[aria-current="page"]');
      if (!active || bar.scrollWidth <= bar.clientWidth) return;
      const item = active.getBoundingClientRect();
      const frame = bar.getBoundingClientRect();
      if (item.left < frame.left || item.right > frame.right)
        bar.scrollBy({ left: item.left - frame.left + (item.width - frame.width) / 2 });
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(bar);
    return () => observer.disconnect();
  }, [id]);
  return (
    <ConfigProvider theme={evalopsAntTheme}>
      <section className="evalops" aria-label="EvalOps">
        <nav aria-label="EvalOps 功能" ref={tabs}>
          {sections.map(([key, label, Icon]) => (
            <a key={key} href={"#" + key} aria-current={id === key ? "page" : undefined}>
              <Icon size={16} aria-hidden="true" />
              {label}
            </a>
          ))}
        </nav>
        {id === "pool" ? (
          <Pool client={client} state={state} change={setState} />
        ) : id === "dictionary" ? (
          <Dictionary active={param} client={client} />
        ) : id === "sets" ? (
          <Sets
            key={[tenantId, workspaceId, param, detailTab, version].join("/")}
            client={client}
            id={param}
            view={detailTab}
            version={version}
          />
        ) : (
          <Rules
            key={[tenantId, workspaceId].join("/")}
            client={client}
            id={param}
            version={detailTab}
          />
        )}
      </section>
    </ConfigProvider>
  );
}
