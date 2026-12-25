// Программа Рамадана: какой сегодня день, что отмечено и что осталось. Чистая логика без DOM.
// Программа — три обычные привычки (пост, таравих, Коран) с хиджрийским расписанием: каждый год включаются сами.
import { getData, habitsAll, habitsActive, getLog } from './store.js';
import { isDone, isScheduled, firstDay } from './logic.js';
import { toHijri, fromHijri, monthLength } from './hijri.js';
import { FAST_TEMPLATES, fastHabit } from './fast.js';
import { addDays, dkey, startOfDay, today } from './util.js';

const DAY = 86400000;
/** Страниц в мединском мусхафе; у других изданий число своё — меняется на экране программы. */
export const MUSHAF_PAGES = 604;
/** За сколько дней до начала и сколько дней после конца карточка видна на «Сегодня». */
export const CARD_BEFORE = 10;
export const CARD_AFTER = 5;

export const TARAWEEH_ID = 'ramadan-taraweeh';
export const QURAN_ID = 'ramadan-quran';
export const RAMADAN_TEMPLATES = [
  { ...FAST_TEMPLATES.find((t) => t.id === 'fast-ramadan'), hint: 'сухур, ифтар и долги — в разделе «Пост»' },
  // eve: таравих читают вечером накануне — первый вечером последнего дня Шаабана, в последний день Рамадана его нет
  { id: TARAWEEH_ID, name: 'Таравих', emoji: '🕌', color: '#34c759', hint: 'напомню через 1,5 часа после начала Иши', schedule: { kind: 'hijri', hijri: { type: 'month', m: 9, eve: true } }, reminders: [{ mode: 'prayer', prayer: 'isha', minutes: 90 }] },
  { id: QURAN_ID, name: 'Чтение Корана', emoji: '📖', color: '#ff9f0a', type: 'count', unit: 'стр.', step: 5, hint: 'напомню через полчаса после Асра', schedule: { kind: 'hijri', hijri: { type: 'month', m: 9 } }, reminders: [{ mode: 'prayer', prayer: 'asr', minutes: 30 }] },
];

const daysBetween = (a, b) => Math.round((startOfDay(b) - startOfDay(a)) / DAY);

/**
 * Ближайший Рамадан: { y, start, len, phase, day, daysTo, daysAfter }.
 * phase: 'before' | 'during' | 'after' (до конца Шавваля показываем итог прошедшего).
 */
export function ramadanAt(date = today(), settings = getData().settings) {
  const h = toHijri(date, settings);
  const y = h.m > 10 ? h.y + 1 : h.y;
  const start = fromHijri(y, 9, 1, settings);
  const len = monthLength(y, 9, settings);
  const i = daysBetween(start, date);
  const phase = i < 0 ? 'before' : i < len ? 'during' : 'after';
  return { y, start, len, phase, day: phase === 'during' ? i + 1 : 0, daysTo: Math.max(0, -i), daysAfter: phase === 'after' ? i - len + 1 : 0 };
}

const planOf = (settings) => ({ khatm: 1, pages: MUSHAF_PAGES, ...(settings?.ramadan || {}) });
/** Сколько страниц прочитать за месяц. */
export const quranGoal = (settings = getData().settings) => {
  const p = planOf(settings);
  return Math.max(1, Math.round((Number(p.pages) || MUSHAF_PAGES) * (Number(p.khatm) || 1)));
};
/** Дневная норма, чтобы прочитать цель за месяц. */
export const quranDaily = (len, settings) => Math.ceil(quranGoal(settings) / len);

/** Поля новой привычки программы. */
export function ramadanHabit(t, now = Date.now()) {
  const { reminders = [], type = 'check', unit = '', step = 1 } = t;
  return { ...fastHabit(t, now), type, unit, step, reminders, target: t.id === QURAN_ID ? quranDaily(ramadanAt().len) : 1 };
}

export const programHabits = () => habitsActive().filter((h) => RAMADAN_TEMPLATES.some((t) => t.id === h.id));

/**
 * Итоги программы на дату: { r, fast, taraweeh, quran } — каждая часть null, если её не включали.
 * fast.days — состояние каждого дня: done | missed | today | future | none (привычки ещё не было).
 * quran.pace — сколько страниц в день осталось, чтобы успеть (сегодня считается, пока норма не выполнена).
 */
export function ramadanStats(date = today()) {
  const { settings } = getData();
  const r = ramadanAt(date, settings);
  const find = (id) => habitsAll().find((h) => h.id === id && (!h.archived || Object.keys(getData().logs[id] || {}).length));
  const t = startOfDay(date);
  const res = { r, fast: null, taraweeh: null, quran: null };

  const f = find('fast-ramadan');
  if (f) {
    const days = Array.from({ length: r.len }, (_, i) => {
      const d = addDays(r.start, i);
      if (isDone(f, d)) return 'done';
      if (d > t) return 'future';
      if (dkey(d) === dkey(t)) return 'today';
      return d < firstDay(f) ? 'none' : 'missed';
    });
    res.fast = { days, done: days.filter((x) => x === 'done').length, missed: days.filter((x) => x === 'missed').length };
  }
  const w = find(TARAWEEH_ID);
  if (w) {
    // ночь перед каждым днём Рамадана
    const nights = Array.from({ length: r.len }, (_, i) => addDays(r.start, i - 1));
    res.taraweeh = { done: nights.filter((d) => isDone(w, d)).length, total: r.len };
  }
  const q = find(QURAN_ID);
  if (q) {
    let read = 0;
    for (let i = 0; i < r.len; i++) read += getLog(q.id, dkey(addDays(r.start, i)));
    const goal = quranGoal(settings);
    const left = Math.max(0, Math.round(goal - read));
    let daysLeft = r.phase === 'before' ? r.len : r.phase === 'after' ? 0 : r.len - r.day + 1;
    if (r.phase === 'during' && isDone(q, t)) daysLeft--;
    res.quran = { read: Math.round(read), goal, left, daysLeft, pace: left && daysLeft ? Math.ceil(left / daysLeft) : 0 };
  }
  return res;
}

/** Что из программы ещё не отмечено сегодня. */
export const leftToday = (date = today()) => programHabits().filter((h) => isScheduled(h, date) && !isDone(h, date));
