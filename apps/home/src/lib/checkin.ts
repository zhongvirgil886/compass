// Learning check-in rules for the Home guide. Pure functions, no React or DOM,
// so `node --test` can import this file directly.
export const CHECKIN_STORAGE_KEY = "compass-home-checkin-v1";
export const NOTE_MAX = 140;
export const LESSON_MIN = 1;
export const LESSON_MAX = 43;

export type Checkin = {
  id: string;
  lesson: number;
  date: string;
  note: string;
  createdAt: string;
};
export type CheckinInput = { lesson: number; date: string; note: string };
export type CheckinField = "lesson" | "date" | "note";
export type CheckinErrors = Partial<Record<CheckinField, string>>;
export type AddResult =
  { ok: true; record: Checkin; records: Checkin[] } | { ok: false; errors: CheckinErrors };
type StorageLike = Pick<Storage, "getItem" | "setItem">;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isCalendarDate(value: string) {
  if (!DATE_RE.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function isLesson(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= LESSON_MIN &&
    value <= LESSON_MAX
  );
}

/** Characters counted by code point after trimming, so an emoji counts as one. */
export function noteLength(note: string) {
  return [...note.trim()].length;
}

/** Local calendar date as YYYY-MM-DD (not UTC). */
export function localDate(now = new Date()) {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

export function validateCheckin(input: CheckinInput, today: string): CheckinErrors {
  const errors: CheckinErrors = {};
  if (!isLesson(input.lesson)) errors.lesson = "请选择课次";
  if (!isCalendarDate(input.date)) errors.date = "请选择学习日期";
  else if (input.date > today) errors.date = "学习日期不能晚于今天";
  const length = noteLength(input.note);
  if (length === 0) errors.note = "请写一句学习收获";
  else if (length > NOTE_MAX) errors.note = `学习收获最多 ${NOTE_MAX} 字，当前 ${length} 字`;
  return errors;
}

export function sortCheckins(records: Checkin[]) {
  return [...records].sort(
    (a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt),
  );
}

/** Pure: never mutates `records`; a duplicate (same lesson and date) leaves it as is. */
export function addCheckin(
  records: Checkin[],
  input: CheckinInput,
  ctx: { today: string; now: string; id: string },
): AddResult {
  const errors = validateCheckin(input, ctx.today);
  // A duplicate is rejected whatever the note says, so a second rapid click
  // (whose note was just cleared) reports the duplicate, not an empty note.
  if (
    !errors.lesson &&
    !errors.date &&
    records.some((r) => r.lesson === input.lesson && r.date === input.date)
  ) {
    return { ok: false, errors: { lesson: `第 ${input.lesson} 课在 ${input.date} 已打卡` } };
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  const record: Checkin = {
    id: ctx.id,
    lesson: input.lesson,
    date: input.date,
    note: input.note.trim(),
    createdAt: ctx.now,
  };
  return { ok: true, record, records: sortCheckins([...records, record]) };
}

function isCheckin(value: unknown): value is Checkin {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.id === "string" &&
    v.id.length > 0 &&
    typeof v.createdAt === "string" &&
    v.createdAt.length > 0 &&
    isLesson(v.lesson) &&
    typeof v.date === "string" &&
    isCalendarDate(v.date) &&
    typeof v.note === "string" &&
    noteLength(v.note) > 0 &&
    noteLength(v.note) <= NOTE_MAX
  );
}

/**
 * Parse the raw stored value. Invalid JSON or invalid entries are dropped and
 * flagged; duplicates keep the first entry. "Not after today" is not checked
 * here, so a timezone change never discards saved records.
 */
export function parseCheckins(raw: string | null): { records: Checkin[]; corrupted: boolean } {
  if (raw === null) return { records: [], corrupted: false };
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return { records: [], corrupted: true };
  }
  if (!Array.isArray(value)) return { records: [], corrupted: true };
  const records: Checkin[] = [];
  let corrupted = false;
  for (const item of value) {
    if (!isCheckin(item)) {
      corrupted = true;
      continue;
    }
    if (records.some((r) => r.lesson === item.lesson && r.date === item.date)) continue;
    const { id, lesson, date, note, createdAt } = item;
    records.push({ id, lesson, date, note, createdAt });
  }
  return { records: sortCheckins(records), corrupted };
}

export function readStored(storage: StorageLike): string | null {
  try {
    return storage.getItem(CHECKIN_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function writeStored(storage: StorageLike, records: Checkin[]): boolean {
  try {
    storage.setItem(CHECKIN_STORAGE_KEY, JSON.stringify(records));
    return true;
  } catch {
    return false;
  }
}
