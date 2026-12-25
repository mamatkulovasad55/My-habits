// Отметка привычек прямо из сообщений бота: кнопки под напоминанием, ответы на нажатия, отложенные напоминания.
// planPress/snoozeMessage — чистая логика над данными из store.js (без сети), её вызывает worker/index.js.
import { getData, getEvents, getLog, getStageLog, entryEvents, entryValue, findHabit, QADA_LOG } from '../js/store.js';
import { stagesForDay, prayerKeyOf, isNamazHabit, prayerNotStarted, stageExpired, qadaDebt, QADA_NAMES } from '../js/schedule.js';
import { hasStages, stageDone, isDone, goalOf, forbiddenAt, tartibHint } from '../js/logic.js';
import { fmtMin } from '../js/prayer.js';
import { dkey, parseKey, fmtDateShort } from '../js/util.js';
import { escHtml, openButton } from './telegram.js';

/** На сколько минут откладывает «Позже». */
export const SNOOZE_MIN = 30;
/** Отложенное напоминание о намазе приходит не позже, чем за столько минут до конца его времени. */
const PRAYER_RESERVE = 10;

// ---------- Кнопки ----------
// callback_data (Telegram: до 64 байт) — `m:<действие>:<ГГГГММДД>:<привычка>:<этап>`.
// Заглавная буква действия — «Иша и Витр» вместе.
//  d готово · p +шаг · s позже · n не сегодня · r вернуть напоминания · u отменить
//  q каза · w каза в запретное время · l читал вовремя · j Джума · z Зухр вместо Джума
//  f сначала восполнил долг · g то же в запретное время · t отметить только текущий намаз

const PRESS = /^m:([a-zA-Z]):(\d{4})(\d{2})(\d{2}):([^:]+):([^:]*)$/;

export function parsePress(data) {
  const m = PRESS.exec(String(data || ''));
  if (!m) return null;
  const a = m[1].toLowerCase();
  return { action: a, both: m[1] !== a, day: `${m[2]}-${m[3]}-${m[4]}`, hid: m[5], sid: m[6] };
}

function button(text, action, t, both = t.both) {
  const data = `m:${both ? action.toUpperCase() : action}:${t.day.replaceAll('-', '')}:${t.hid}:${t.sid || ''}`;
  // слишком длинный id (данные из чужого файла): Telegram отклонил бы всё сообщение
  return new TextEncoder().encode(data).length <= 64 ? { text, callback_data: data } : null;
}

function keyboard(rows, appUrl) {
  const list = rows.map((r) => r.filter(Boolean)).filter((r) => r.length);
  return { inline_keyboard: [...list, ...openButton(appUrl).inline_keyboard] };
}

/** Привычка и этап, на которые указывает кнопка; null — их больше нет. */
function resolve(t) {
  const h = findHabit(t.hid);
  if (!h) return null;
  const date = parseKey(t.day);
  if (!t.sid) return hasStages(h) ? null : { h, date, s: null, isPrayer: false };
  const s = stagesForDay(h, date).find((x) => x.id === t.sid);
  return s ? { h, date, s, isPrayer: Boolean(prayerKeyOf(s)) } : null;
}

const vitrOf = ({ h, date, s }) => (s && prayerKeyOf(s) === 'isha' ? stagesForDay(h, date).find((x) => x.role === 'vitr' && !stageDone(h, date, x)) : null);

function rowsFor(t, x) {
  const { h, s, isPrayer } = x;
  const later = button('⏰ Позже', 's', t);
  if (isPrayer) {
    const done = t.both && vitrOf(x) ? [button(`✅ ${s.name}`, 'd', t, false), button(`✅ ${s.name} и Витр`, 'd', t, true)] : [button('✅ Готово', 'd', t, false)];
    return [done, [later]];
  }
  const skip = isNamazHabit(h) ? null : button('Не сегодня', 'n', t); // намаз на день не отключается
  if (!s && h.type === 'count') return [[button(`+${Number(h.step) || 1} ${h.unit || ''}`.trim(), 'p', t), button('✅ Всё', 'd', t)], [later, skip]];
  return [[button('✅ Готово', 'd', t)], [later, skip]];
}

/** Клавиатура под напоминанием. t — { day, hid, sid, both } из dueReminders. */
export function reminderKeyboard(t, appUrl) {
  const x = resolve(t);
  return x ? keyboard(rowsFor(t, x), appUrl) : openButton(appUrl);
}

// ---------- Тексты ----------

function titleOf({ h, date, s, isPrayer }, now, both = false) {
  const name = isPrayer ? `${s.name}${both ? ' и Витр' : ''}` : s ? `${h.name} · ${s.name}` : h.name;
  const day = dkey(date) === dkey(now) ? '' : ` · ${fmtDateShort(date)}`;
  return `<b>${escHtml(`${h.emoji || ''} ${name}${day}`.trim())}</b>`;
}

const minutesOf = (d) => d.getHours() * 60 + d.getMinutes();

function progressText(h, day) {
  const v = getLog(h.id, day);
  const g = goalOf(h, day);
  return h.type === 'timer' ? `${Math.floor(v / 60)} из ${Math.round(g / 60)} мин` : `${Math.round(v * 10) / 10} из ${g} ${h.unit || ''}`.trim();
}

/** Вид сообщения, пока привычка не отмечена. */
function openView(t, x, now, appUrl) {
  const rest = x.isPrayer ? `Время до ${fmtMin(x.s.end)}.` : !x.s && x.h.type !== 'check' ? `Сейчас ${escHtml(progressText(x.h, t.day))}.` : 'Ещё не отмечено.';
  return { text: `${titleOf(x, now, t.both && Boolean(vitrOf(x)))}\n${rest}`, reply_markup: keyboard(rowsFor(t, x), appUrl) };
}

const doneNow = ({ h, s }, day) => (s ? stageDone(h, day, s) : isDone(h, day));

// ---------- Нажатия ----------

/**
 * Что сделать по нажатию. ctx — { now: местные дата и время («наивные»), ts, messageId, pressId, appUrl }.
 * Возвращает { toast, alert, view, events: [{ hid, day, ev }], snooze, skip, unskip }.
 * id событий строятся из id сообщения: повтор того же запроса от Telegram не создаёт вторую отметку.
 */
export function planPress(t, ctx) {
  const { now, ts, messageId, pressId, appUrl } = ctx;
  const x = resolve(t);
  if (!x) return { toast: 'Этой привычки уже нет', view: { text: 'Этой привычки в трекере уже нет.', reply_markup: openButton(appUrl) }, events: [] };
  const { h, date, s, isPrayer } = x;
  const today = dkey(now) === t.day;
  const events = [];
  const ask = (text, rows) => ({ events, view: { text: `${titleOf(x, now, t.both)}\n${text}`, reply_markup: keyboard(rows, appUrl) } });
  const open = () => openView(t, x, now, appUrl);

  const stages = s ? [s, t.both ? vitrOf(x) : null].filter((st) => st && !stageDone(h, t.day, st)) : [];
  const prefix = `b${messageId}-`;

  const doneView = (label) => {
    // отмечена только Иша — Витр можно отметить следующим нажатием
    const marked = new Set(events.map((e) => e.ev.s));
    const vitr = s && !marked.has(vitrOf(x)?.id) ? vitrOf(x) : null;
    const own = events.some((e) => e.ev.id.startsWith(prefix)) || getEvents(h.id, t.day).some((e) => String(e.id).startsWith(prefix));
    return {
      text: `${titleOf(x, now, t.both && marked.size > 1)}\n${label}`,
      reply_markup: keyboard([[vitr && button('✅ Витр', 'd', { ...t, sid: vitr.id }, false), own && button('Отменить', 'u', t)]], appUrl),
    };
  };

  const mark = (k, label) => {
    const add = (sid, d) => {
      const own = `${prefix}${sid || '0'}-`;
      const n = getEvents(h.id, t.day).filter((e) => String(e.id).startsWith(own)).length + 1;
      const ev = { id: own + n, ts, d };
      if (sid) ev.s = sid;
      if (k) ev.k = k;
      events.push({ hid: h.id, day: t.day, ev });
    };
    if (s) for (const st of stages) add(st.id, h.type === 'count' ? Math.max(1, Number(st.min) || 1) - getStageLog(h.id, t.day, st.id) : 1);
    else add('', goalOf(h, t.day) - getLog(h.id, t.day));
    return { events, toast: label, view: doneView(`${k === 'qada' ? '🕰️' : '✅'} ${label} в ${fmtMin(minutesOf(now))}`) };
  };

  const already = () => ({ events, toast: 'Уже отмечено', view: doneView('✅ Уже отмечено') });
  const notDone = s ? stages.length > 0 : !isDone(h, t.day);

  if (t.action === 'u') {
    // снимаем только то, что отмечено из этого сообщения (Витр — отдельно от Иши, если его отметили следом)
    const vitrOnly = s?.role === 'vitr';
    const net = new Map();
    for (const e of getEvents(h.id, t.day)) if (String(e.id).startsWith(prefix) && (!vitrOnly || e.s === s.id)) net.set(e.s || '', (net.get(e.s || '') || 0) + (e.d || 0));
    for (const [sid, v] of net) {
      const d = Math.min(v, sid ? getStageLog(h.id, t.day, sid) : getLog(h.id, t.day));
      if (d <= 0) continue;
      const own = `${prefix}${sid || '0'}-`;
      const n = getEvents(h.id, t.day).filter((e) => String(e.id).startsWith(own)).length + 1;
      const ev = { id: own + n, ts, d: -d };
      if (sid) ev.s = sid;
      events.push({ hid: h.id, day: t.day, ev });
    }
    if (!events.length) return { events, toast: 'Отметки уже нет', view: notDone ? open() : doneView('✅ Уже отмечено') };
    // данные ещё без снятия: Витр, снятый вместе с Ишей, вернётся в кнопки
    const both = t.both || net.size > 1;
    const tt = { ...t, both };
    const text = isPrayer ? `Отметка снята. Время до ${fmtMin(s.end)}.` : 'Отметка снята.';
    const rows = isPrayer && both
      ? [[button(`✅ ${s.name}`, 'd', tt, false), button(`✅ ${s.name} и Витр`, 'd', tt, true)], [button('⏰ Позже', 's', tt)]]
      : rowsFor(tt, x);
    return { events, toast: 'Отметка снята', view: { text: `${titleOf(x, now, isPrayer && both)}\n${text}`, reply_markup: keyboard(rows, appUrl) } };
  }

  if (!notDone) return already();

  if (t.action === 'r') return { events, unskip: { day: t.day, hid: h.id }, toast: 'Напоминания включены', view: open() };

  if (t.action === 'n' && !isNamazHabit(h)) {
    if (!today) return { events, alert: 'Этот день уже прошёл' };
    return {
      events,
      skip: { day: t.day, hid: h.id },
      toast: 'Сегодня не напомню',
      view: { text: `${titleOf({ ...x, s: null }, now)}\nСегодня больше не напомню.`, reply_markup: keyboard([[button('✅ Готово', 'd', t), button('Вернуть напоминания', 'r', t)]], appUrl) },
    };
  }

  const expired = isPrayer && stageExpired(date, s, now);

  if (t.action === 's' && !expired) {
    let wait = SNOOZE_MIN;
    if (isPrayer) {
      const left = s.end - (Math.round((parseKey(dkey(now)) - date) / 86400000) * 1440 + minutesOf(now));
      wait = Math.min(wait, left - PRAYER_RESERVE);
      if (wait < 5) return { events, alert: `Время заканчивается в ${fmtMin(s.end)} — откладывать уже некуда` };
    } else if (!today) return { events, alert: 'Этот день уже прошёл' };
    const at = fmtMin(minutesOf(now) + wait);
    return {
      events,
      snooze: { day: t.day, hid: h.id, sid: t.sid || '', both: t.both, at: ts + wait * 60000 },
      toast: `Напомню в ${at}`,
      view: { text: `${titleOf(x, now, t.both)}\n⏰ Напомню в ${at}.`, reply_markup: keyboard(rowsFor(t, x), appUrl) },
    };
  }

  if (t.action === 'p' && !s && h.type === 'count') {
    const step = Number(h.step) || 1;
    // каждое нажатие — отдельный шаг; повтор того же нажатия от Telegram узнаётся по его id
    const id = `p${pressId}`;
    const repeated = getEvents(h.id, t.day).some((e) => e.id === id);
    if (!repeated) events.push({ hid: h.id, day: t.day, ev: { id, ts, d: step } });
    const v = getLog(h.id, t.day) + (repeated ? 0 : step);
    const g = goalOf(h, t.day);
    const line = `${Math.round(v * 10) / 10} из ${g} ${h.unit || ''}`.trim();
    if (v >= g) return { events, toast: 'Цель выполнена', view: { text: `${titleOf(x, now)}\n✅ ${escHtml(line)}`, reply_markup: openButton(appUrl) } };
    return { events, toast: line, view: { text: `${titleOf(x, now)}\nСейчас ${escHtml(line)}.`, reply_markup: keyboard(rowsFor(t, x), appUrl) } };
  }

  if (!'dqwljzfgt'.includes(t.action) && !(t.action === 's' && expired)) return { events, alert: 'Открой трекер, чтобы отметить' };

  if (!isPrayer) return mark('', 'Отмечено');

  // ---------- Намаз: те же вопросы, что в приложении (markStage в js/app.js) ----------
  const early = prayerNotStarted(date, s, now);
  if (early != null) return { events, alert: `Время ещё не наступило — отметить можно с ${fmtMin(early)}` };

  if (expired) {
    const forbidden = t.action === 'q' ? forbiddenAt(now, getData().settings) : null;
    if (forbidden) {
      return ask(`Сейчас запретное время (${escHtml(forbidden.name)}) — восполнить лучше после ${forbidden.until}.`, [[button('Всё равно отметить каза', 'w', t)], [button('Читал вовремя', 'l', t)]]);
    }
    if (t.action === 'q' || t.action === 'w') return mark('qada', 'Каза засчитан');
    if (t.action === 'l') return mark('late', 'Отмечено');
    return ask(`Время закончилось в ${fmtMin(s.end)}. Как отметить?`, [[button('🕰️ Каза — восполняю', 'q', t)], [button('Читал вовремя', 'l', t)]]);
  }

  // порядок восполнения (тартиб): мягкая подсказка, что сначала восполнить
  if (['d', 'f', 'g'].includes(t.action) && getData().settings.tartib?.enabled) {
    const it = tartibHint(qadaDebt(now, minutesOf(now)), getData().settings, { day: t.day, sid: s.id })?.item;
    if (it) {
      const what = it.old ? `${QADA_NAMES[it.p]} (старый долг)` : `${QADA_NAMES[it.p]} от ${fmtDateShort(parseKey(it.day))}`;
      if (t.action === 'd') return ask(`Сначала восполни ${escHtml(what)}, затем читай ${escHtml(s.name)}.`, [[button('Восполнил сначала', 'f', t)], [button(`Отметить только ${s.name}`, 't', t)]]);
      const forbidden = t.action === 'f' ? forbiddenAt(now, getData().settings) : null;
      if (forbidden) return ask(`Сейчас запретное время (${escHtml(forbidden.name)}) — восполнить лучше после ${forbidden.until}.`, [[button('Всё равно отметить', 'g', t)], [button(`Отметить только ${s.name}`, 't', t)]]);
      // долг — чуть раньше текущего намаза
      const ev = { id: `r${messageId}-${it.old ? 'old' : `${it.day}-${it.sid}`}`, ts: ts - 1000, d: 1, s: it.old ? it.p : it.sid, k: 'qada' };
      events.push(it.old ? { hid: QADA_LOG, day: dkey(now), ev } : { hid: it.hid, day: it.day, ev });
    }
  }

  if (s.juma) {
    if (t.action === 'j') return mark('juma', 'Джума отмечена');
    if (t.action === 'z') return mark('dhuhr', 'Зухр отмечен');
    return ask('Что отметить?', [[button('🕌 Джума', 'j', t)], [button('Зухр — не успел на Джума', 'z', t)]]);
  }
  return mark('', 'Отмечено');
}

/** Данные с добавленными событиями (для слияния с репозиторием). */
export function withEvents(data, events) {
  const logs = { ...data.logs };
  for (const { hid, day, ev } of events) {
    const list = entryEvents(logs[hid]?.[day]);
    if (list.some((e) => e.id === ev.id)) continue;
    const next = { ev: [...list, ev], t: ev.ts };
    next.v = entryValue(next);
    logs[hid] = { ...logs[hid], [day]: next };
  }
  return { ...data, logs };
}

/** Отложенное напоминание: сообщение или null, если оно уже не нужно (отмечено, время вышло, день прошёл). */
export function snoozeMessage(t, now, appUrl) {
  const x = resolve(t);
  if (!x || x.h.archived || doneNow(x, t.day)) return null;
  if (x.isPrayer ? stageExpired(x.date, x.s, now) : dkey(now) !== t.day) return null;
  return openView(t, x, now, appUrl);
}

// ---------- Хранилище отложенных напоминаний ----------
// Durable Object: в KV запись видна с задержкой до минуты, и два нажатия подряд затирали бы друг друга.

const idOf = (x) => `${x.day}:${x.hid}:${x.sid || ''}`;

export class ChatStore {
  constructor(state) {
    this.state = state;
  }

  async fetch(req) {
    const body = await req.json().catch(() => ({}));
    return new Response(JSON.stringify(await this.handle(body)), { headers: { 'Content-Type': 'application/json' } });
  }

  async handle({ op, item, now, days = [] }) {
    const st = (await this.state.storage.get('chat')) || {};
    const snooze = st.snooze || [];
    const skips = st.skips || [];
    const save = (next) => this.state.storage.put('chat', { snooze, skips, ...next });
    const sameSkip = (x) => x.day === item.day && x.hid === item.hid;
    switch (op) {
      case 'snooze':
        await save({ snooze: [...snooze.filter((x) => idOf(x) !== idOf(item)), item] });
        return { ok: true };
      case 'restore': // бот не смог отправить: вернуть, если за это время не отложили заново
        if (!snooze.some((x) => idOf(x) === idOf(item))) await save({ snooze: [...snooze, item] });
        return { ok: true };
      case 'skip':
        await save({ skips: [...skips.filter((x) => !sameSkip(x)), { day: item.day, hid: item.hid }], snooze: snooze.filter((x) => !sameSkip(x)) });
        return { ok: true };
      case 'unskip':
        await save({ skips: skips.filter((x) => !sameSkip(x)) });
        return { ok: true };
      case 'tick': {
        // наступившие сразу убираются: лучше не прислать одно напоминание, чем слать его каждую минуту
        const due = snooze.filter((x) => x.at <= now);
        const pending = snooze.filter((x) => x.at > now);
        const alive = skips.filter((x) => days.includes(x.day));
        if (due.length || alive.length !== skips.length) await save({ snooze: pending, skips: alive });
        return { ok: true, due, pending, skips: alive };
      }
      default:
        return { ok: false };
    }
  }
}
