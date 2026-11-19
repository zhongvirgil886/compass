"use client";

import { useId, useMemo, useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import { CalendarCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { courseChapters } from "@/lib/course-map";
import {
  LESSON_MAX,
  LESSON_MIN,
  NOTE_MAX,
  addCheckin,
  localDate,
  noteLength,
  parseCheckins,
  readStored,
  writeStored,
  type Checkin,
  type CheckinErrors,
  type CheckinField,
} from "@/lib/checkin";
import styles from "./checkin-tool.module.css";

const changeEvent = "compass-checkin";
const lessonTitles = new Map(
  courseChapters.flatMap((chapter) => chapter.lessons.map((l) => [l.number, l.title] as const)),
);
const lessonOptions = Array.from({ length: LESSON_MAX - LESSON_MIN + 1 }, (_, i) => {
  const number = LESSON_MIN + i;
  const title = lessonTitles.get(number);
  return { number, label: title ? `第 ${number} 课 ${title}` : `第 ${number} 课` };
});
const lessonLabel = (n: number) => lessonOptions[n - LESSON_MIN]?.label ?? `第 ${n} 课`;

function subscribe(callback: () => void) {
  window.addEventListener("storage", callback);
  window.addEventListener(changeEvent, callback);
  return () => {
    window.removeEventListener("storage", callback);
    window.removeEventListener(changeEvent, callback);
  };
}
const readSnapshot = () => readStored(localStorage) ?? "[]";
const noop = () => () => {};
const newId = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;

export function CheckinTool() {
  const uid = useId();
  const stored = useSyncExternalStore(subscribe, readSnapshot, () => "[]");
  const today = useSyncExternalStore(
    noop,
    () => localDate(),
    () => "",
  );
  const parsed = useMemo(() => parseCheckins(stored), [stored]);
  // The ref is read in event handlers so rapid repeat clicks see the latest fallback.
  const fallbackRef = useRef<Checkin[] | null>(null);
  const [fallback, setFallback] = useState<Checkin[] | null>(null);
  const records = fallback ?? parsed.records;

  const [lesson, setLesson] = useState(11);
  const [dateInput, setDateInput] = useState<string | null>(null);
  const date = dateInput ?? today;
  const [note, setNote] = useState("");
  const [errors, setErrors] = useState<CheckinErrors>({});
  const [status, setStatus] = useState<{ tone: "ok" | "warn"; text: string } | null>(null);
  const lessonRef = useRef<HTMLSelectElement>(null);
  const dateRef = useRef<HTMLInputElement>(null);
  const noteRef = useRef<HTMLInputElement>(null);
  const ids = {
    lesson: `${uid}-lesson`,
    date: `${uid}-date`,
    note: `${uid}-note`,
    count: `${uid}-count`,
  };

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const base = fallbackRef.current ?? parseCheckins(readStored(localStorage)).records;
    const result = addCheckin(
      base,
      { lesson, date, note },
      { today: localDate(), now: new Date().toISOString(), id: newId() },
    );
    if (!result.ok) {
      setErrors(result.errors);
      const first = result.errors.lesson ? lessonRef : result.errors.date ? dateRef : noteRef;
      first.current?.focus();
      return;
    }
    setErrors({});
    setNote("");
    noteRef.current?.focus();
    const saved = `第 ${result.record.lesson} 课 · ${result.record.date}`;
    if (writeStored(localStorage, result.records)) {
      fallbackRef.current = null;
      setFallback(null);
      window.dispatchEvent(new Event(changeEvent));
      setStatus({ tone: "ok", text: `已打卡：${saved}` });
    } else {
      fallbackRef.current = result.records;
      setFallback(result.records);
      setStatus({ tone: "warn", text: "当前浏览器无法保存，这条记录刷新后会丢失。" });
    }
  }

  const describedBy = (field: CheckinField, extra?: string) =>
    [errors[field] ? `${ids[field]}-error` : null, extra].filter(Boolean).join(" ") || undefined;
  const error = (field: CheckinField) =>
    errors[field] ? (
      <p id={`${ids[field]}-error`} className={styles.error}>
        {errors[field]}
      </p>
    ) : null;
  const length = noteLength(note);

  return (
    <div className={styles.tool}>
      <form className={styles.form} onSubmit={submit} noValidate aria-label="学习打卡">
        <div className={styles.field}>
          <label htmlFor={ids.lesson}>课次</label>
          <select
            id={ids.lesson}
            ref={lessonRef}
            className={styles.select}
            value={lesson}
            aria-invalid={errors.lesson ? true : undefined}
            aria-describedby={describedBy("lesson")}
            onChange={(e) => setLesson(Number(e.target.value))}
          >
            {lessonOptions.map((o) => (
              <option key={o.number} value={o.number}>
                {o.label}
              </option>
            ))}
          </select>
          {error("lesson")}
        </div>
        <div className={styles.field}>
          <label htmlFor={ids.date}>学习日期</label>
          <Input
            id={ids.date}
            ref={dateRef}
            type="date"
            value={date}
            max={today || undefined}
            aria-invalid={errors.date ? true : undefined}
            aria-describedby={describedBy("date")}
            onChange={(e) => setDateInput(e.target.value)}
          />
          {error("date")}
        </div>
        <div className={styles.field}>
          <div className={styles.labelRow}>
            <label htmlFor={ids.note}>学习收获</label>
            <span id={ids.count} className={length > NOTE_MAX ? styles.over : undefined}>
              {length} / {NOTE_MAX}
            </span>
          </div>
          <Input
            id={ids.note}
            ref={noteRef}
            value={note}
            placeholder="一句话写下这节课最重要的收获"
            autoComplete="off"
            aria-invalid={errors.note ? true : undefined}
            aria-describedby={describedBy("note", ids.count)}
            onChange={(e) => setNote(e.target.value)}
          />
          {error("note")}
        </div>
        <div className={styles.actions}>
          <Button type="submit" variant="default" size="lg">
            <CalendarCheck data-icon="inline-start" />
            打卡
          </Button>
          <p
            role="status"
            aria-live="polite"
            className={status?.tone === "warn" ? styles.warn : ""}
          >
            {status?.text}
          </p>
        </div>
      </form>
      <section className={styles.history} aria-labelledby={`${uid}-history`}>
        <header>
          <h3 id={`${uid}-history`}>打卡历史</h3>
          <span>共 {records.length} 条</span>
        </header>
        {parsed.corrupted && !fallback ? (
          <p className={styles.warn}>部分历史记录无法读取，已跳过。</p>
        ) : null}
        {records.length === 0 ? (
          <p className={styles.empty}>还没有打卡记录，完成第一条后会显示在这里。</p>
        ) : (
          <ol>
            {records.map((r) => (
              <li key={r.id}>
                <div>
                  <strong>{lessonLabel(r.lesson)}</strong>
                  <time dateTime={r.date}>{r.date}</time>
                </div>
                <p>{r.note}</p>
              </li>
            ))}
          </ol>
        )}
      </section>
    </div>
  );
}
