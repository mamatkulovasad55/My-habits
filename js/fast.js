// Пост: шаблоны, дни без поста, время сухура и ифтара, долги постов, напоминания. Чистая логика — приложение и Cloudflare Worker.
// Пост — обычная привычка-галочка с полем fast: 'fard' (Рамадан) или 'nafl' (добровольный): серия, расписание, итог дня
// и отметка из чата работают как у остальных. Дни, в которые пост не держат, отсекает isScheduled (fastBlocked в hijri.js).
import { getData, habitsAll, habitsActive } from './store.js';
import { isScheduled, isDone, firstDay } from './logic.js';
import { toHijri, fromHijri, monthLength, fastBlocked } from './hijri.js';
import { timesFor } from './calibrate.js';
import { fmtMin } from './prayer.js';
import { addDays, dkey, parseKey, startOfDay, today } from './util.js';

export const isFast = (h) => h?.fast === 'fard' || h?.fast === 'nafl';

/** Журнал восполненных постов (как __qada у намазов). */
export const FAST_QADA_LOG = '__fastqada';

/** За сколько минут до конца сухура приходит напоминание. */
export const SUHOOR_LEAD = 20;
/** Через сколько минут после начала Иши приходит «Завтра пост». */
const EVE_AFTER_ISHA = 15;

/** Шаблоны. id постоянный: включение на двух устройствах не создаёт двух привычек. */
export const FAST_TEMPLATES = [
  { id: 'fast-ramadan', fast: 'fard', name: 'Пост Рамадана', emoji: '🌙', color: '#5e5ce6', hint: 'весь месяц', schedule: { kind: 'hijri', hijri: { type: 'month', m: 9 } } },
  { id: 'fast-monthu', fast: 'nafl', name: 'Пост пн и чт', emoji: '🤍', color: '#30b0c7', hint: 'каждую неделю', schedule: { kind: 'weekdays', days: [1, 4] } },
  { id: 'fast-white', fast: 'nafl', name: 'Белые дни', emoji: '🌕', color: '#ff9f0a', hint: '13, 14 и 15 числа хиджры', schedule: { kind: 'hijri', hijri: { type: 'days', days: [13, 14, 15] } } },
  { id: 'fast-arafa', fast: 'nafl', name: 'День Арафа', emoji: '⛰️', color: '#a2845e', hint: '9 Зуль-хиджа', schedule: { kind: 'hijri', hijri: { type: 'date', m: 12, d: 9 } } },
  { id: 'fast-ashura', fast: 'nafl', name: 'Ашура', emoji: '💧', color: '#0a84ff', hint: '9 и 10 Мухаррама', schedule: { kind: 'hijri', hijri: { type: 'range', m: 1, from: 9, to: 10 } } },
];

/** Поля новой привычки по шаблону. */
export function fastHabit(t, now = Date.now()) {
  const { hint, ...rest } = t;
  return { ...rest, type: 'check', target: 1, unit: '', step: 1, stages: [], reminders: [], ibadah: true, createdAt: now, order: now, archived: false, deleted: false };
}

/** Почему в этот день пост не отмечается: текст или ''. */
export function fastBlockText(h, date, settings = getData().settings) {
  const why = isFast(h) ? fastBlocked(h.fast, date, settings) : '';
  if (why === 'holiday') return 'В дни праздника пост не держат';
  if (why === 'ramadan') return 'В Рамадан отмечается только пост Рамадана';
  return '';
}

/** Время поста в этот день (минуты от полуночи): { suhoor — закончить сухур (с запасом), fajr, iftar }. */
export function fastTimes(date, settings = getData().settings) {
  const t = timesFor(dkey(date), settings, settings?.prayer?.adj || {});
  return { suhoor: t.fajr - Math.max(0, Number(settings.fasts?.margin) || 0), fajr: t.fajr, iftar: t.maghrib };
}

/**
 * Долг постов: { total, missed: ['2027-02-10', …], oldLeft, repaid }.
 * missed — прошедшие дни Рамадана без отметки (сегодняшний день ещё идёт), old — долг, введённый вручную.
 * Восполненное гасит сначала старый долг, затем самые ранние дни.
 */
export function fastDebt(dateArg) {
  const data = getData();
  const st = data.settings.fasts || {};
  const now = startOfDay(dateArg || today());
  const missed = new Set();
  const done = new Set();
  for (const h of habitsAll().filter((x) => x.fast === 'fard')) {
    // выключенная привычка новых долгов не создаёт
    const off = h.archived ? startOfDay(new Date(h.updatedAt || 0)) : now;
    const end = off < now ? off : now;
    let from = firstDay(h);
    if (st.since && parseKey(st.since) > from) from = parseKey(st.since);
    if (from >= end) continue;
    for (let y = toHijri(from, data.settings).y, last = toHijri(end, data.settings).y; y <= last; y++) {
      const start = fromHijri(y, 9, 1, data.settings);
      for (let i = 0, n = monthLength(y, 9, data.settings); i < n; i++) {
        const d = addDays(start, i);
        if (d < from || d >= end || !isScheduled(h, d)) continue;
        (isDone(h, d) ? done : missed).add(dkey(d));
      }
    }
  }
  let repaid = 0;
  for (const e of Object.values(data.logs[FAST_QADA_LOG] || {})) for (const ev of e.ev || []) repaid += Number(ev.d) || 0;
  repaid = Math.max(0, repaid);
  const old = Math.max(0, Number(st.old) || 0);
  const list = [...missed].filter((d) => !done.has(d)).sort().slice(Math.max(0, repaid - old));
  const oldLeft = Math.max(0, old - repaid);
  return { total: oldLeft + list.length, missed: list, oldLeft, repaid };
}

/** Посты, которые держат в этот день. */
const fastsOn = (date, skipped = []) => habitsActive().filter((h) => isFast(h) && !skipped.includes(h.id) && isScheduled(h, date));

/**
 * Напоминания о посте для dueReminders: накануне после Иши, перед концом сухура, на Магрибе.
 * Приходят и в тихие часы (как намаз). fard — не замолкают при мягком возвращении.
 */
export function fastReminders(date, inWindow, skipped = []) {
  const { settings } = getData();
  if (!habitsActive().some(isFast)) return [];
  const st = settings.fasts || {};
  const key = dkey(date);
  const out = [];
  const names = (list) => list.map((h) => h.name).join(', ');
  const add = (id, list, title, body, mark) => out.push({ key: `${key}:fast:${id}`, title, body, url: './#today', fard: list.some((h) => h.fast === 'fard'), ...(mark ? { mark } : {}) });

  if (st.eve !== false) {
    const next = addDays(date, 1);
    const isha = timesFor(key, settings, settings.prayer?.adj || {}).isha;
    const list = inWindow(isha + EVE_AFTER_ISHA) ? fastsOn(next) : [];
    if (list.length) add('eve', list, '🌙 Завтра пост', `${names(list)}. Сухур до ${fmtMin(fastTimes(next).suhoor)}.`);
  }
  const { suhoor, fajr, iftar } = fastTimes(date);
  if (st.suhoor !== false && inWindow(suhoor - SUHOOR_LEAD)) {
    const list = fastsOn(date, skipped);
    if (list.length) add('suhoor', list, `🥣 Сухур до ${fmtMin(suhoor)}`, `Осталось ${SUHOOR_LEAD} минут. Фаджр в ${fmtMin(fajr)}.`);
  }
  if (st.iftar !== false && inWindow(iftar)) {
    const list = fastsOn(date, skipped);
    const open = list.filter((h) => !isDone(h, key));
    // у каждого неотмеченного поста свои кнопки; если всё отмечено — одно сообщение без них
    for (const h of open) add(`iftar:${h.id}`, [h], '🌇 Время ифтара', `${h.name}: отметь, если день удался.`, { day: key, hid: h.id, sid: '', both: false });
    if (list.length && !open.length) add('iftar', list, '🌇 Время ифтара', `Магриб в ${fmtMin(iftar)}.`);
  }
  return out;
}
