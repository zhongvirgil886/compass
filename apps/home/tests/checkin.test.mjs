import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CHECKIN_STORAGE_KEY,
  addCheckin,
  parseCheckins,
  readStored,
  sortCheckins,
  writeStored,
} from "../src/lib/checkin.ts";

const today = "2026-11-18";
const s001 = { lesson: 11, date: "2026-11-18", note: "Harness 管任务，Runtime 管一次逻辑调用。" };
const ctx = (id, now = "2026-11-18T10:00:00.000Z") => ({ today, now, id });

function memoryStorage(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => data.set(key, String(value)),
  };
}
const brokenStorage = (raw = null) => ({
  getItem: () => raw,
  setItem: () => {
    throw new DOMException("quota", "QuotaExceededError");
  },
});

test("S-001 a valid check-in is saved and read back after a reload", () => {
  const storage = memoryStorage();
  const result = addCheckin(parseCheckins(readStored(storage)).records, s001, ctx("a"));
  assert.equal(result.ok, true);
  assert.equal(writeStored(storage, result.records), true);
  // simulated refresh: parse again from the raw stored value
  const reloaded = parseCheckins(readStored(storage));
  assert.equal(reloaded.corrupted, false);
  assert.deepEqual(reloaded.records, [
    {
      id: "a",
      lesson: 11,
      date: "2026-11-18",
      note: s001.note,
      createdAt: "2026-11-18T10:00:00.000Z",
    },
  ]);
  assert.ok(storage.getItem(CHECKIN_STORAGE_KEY));
});

test("S-002 the same lesson on the same date is rejected and the list is unchanged", () => {
  const storage = memoryStorage();
  const first = addCheckin([], s001, ctx("a"));
  writeStored(storage, first.records);
  // a second click re-reads storage before checking for duplicates
  const base = parseCheckins(readStored(storage)).records;
  const again = addCheckin(base, { ...s001, note: "另一句收获" }, ctx("b"));
  assert.equal(again.ok, false);
  assert.equal(again.errors.lesson, "第 11 课在 2026-11-18 已打卡");
  assert.equal(parseCheckins(readStored(storage)).records.length, 1);
  assert.equal(base.length, 1);
  // rapid second click: the note was cleared after the first save
  const doubleClick = addCheckin(base, { ...s001, note: "" }, ctx("c"));
  assert.deepEqual(doubleClick, { ok: false, errors: { lesson: "第 11 课在 2026-11-18 已打卡" } });
});

test("S-003 a failed write reports false and keeps existing plus new records in memory", () => {
  const existing = addCheckin(
    [],
    { lesson: 12, date: "2026-11-17", note: "路由按任务分流。" },
    ctx("old"),
  );
  const storage = brokenStorage(JSON.stringify(existing.records));
  const base = parseCheckins(readStored(storage)).records;
  const result = addCheckin(base, s001, ctx("new"));
  assert.equal(result.ok, true);
  assert.equal(writeStored(storage, result.records), false);
  assert.deepEqual(
    result.records.map((r) => r.id),
    ["new", "old"],
  );
});

test("AC-04 empty, whitespace-only and over-long notes are rejected", () => {
  assert.equal(addCheckin([], { ...s001, note: "" }, ctx("x")).errors.note, "请写一句学习收获");
  assert.equal(addCheckin([], { ...s001, note: "   " }, ctx("x")).errors.note, "请写一句学习收获");
  assert.equal(
    addCheckin([], { ...s001, note: "字".repeat(141) }, ctx("x")).errors.note,
    "学习收获最多 140 字，当前 141 字",
  );
  const ok = addCheckin([], { ...s001, note: `  ${"字".repeat(140)}  ` }, ctx("x"));
  assert.equal(ok.ok, true);
  assert.equal(ok.record.note, "字".repeat(140));
});

test("AC-05 future, empty and impossible dates and invalid lessons are rejected", () => {
  assert.equal(
    addCheckin([], { ...s001, date: "2026-11-19" }, ctx("x")).errors.date,
    "学习日期不能晚于今天",
  );
  assert.equal(addCheckin([], { ...s001, date: "" }, ctx("x")).errors.date, "请选择学习日期");
  assert.equal(
    addCheckin([], { ...s001, date: "2026-02-30" }, ctx("x")).errors.date,
    "请选择学习日期",
  );
  assert.equal(addCheckin([], { ...s001, lesson: 0 }, ctx("x")).errors.lesson, "请选择课次");
  assert.equal(addCheckin([], { ...s001, lesson: 44 }, ctx("x")).errors.lesson, "请选择课次");
  assert.equal(addCheckin([], { ...s001, lesson: 1 }, ctx("x")).ok, true);
});

test("AC-06 corrupt storage keeps only valid entries and flags it", () => {
  assert.deepEqual(parseCheckins("not json"), { records: [], corrupted: true });
  assert.deepEqual(parseCheckins("{}"), { records: [], corrupted: true });
  assert.deepEqual(parseCheckins(null), { records: [], corrupted: false });
  const valid = addCheckin([], s001, ctx("a")).record;
  const parsed = parseCheckins(
    JSON.stringify([valid, { ...valid, id: "b", lesson: "11" }, { foo: 1 }, null]),
  );
  assert.equal(parsed.corrupted, true);
  assert.deepEqual(parsed.records, [valid]);
});

test("AC-07 history is sorted by date desc, then createdAt desc", () => {
  const r = (id, date, createdAt) => ({ id, lesson: 11, date, note: "n", createdAt });
  const sorted = sortCheckins([
    r("old", "2026-11-10", "2026-11-18T09:00:00.000Z"),
    r("early", "2026-11-18", "2026-11-18T08:00:00.000Z"),
    r("late", "2026-11-18", "2026-11-18T12:00:00.000Z"),
  ]);
  assert.deepEqual(
    sorted.map((x) => x.id),
    ["late", "early", "old"],
  );
});

test("reading from storage that throws is treated as no records", () => {
  const storage = {
    getItem: () => {
      throw new Error("blocked");
    },
    setItem: () => {},
  };
  assert.equal(readStored(storage), null);
});
