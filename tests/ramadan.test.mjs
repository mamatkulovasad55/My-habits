// Программа Рамадана: день и фаза, таравих накануне, темп чтения, итог, напоминания в боте. Рамадан 1448: 8 февраля — 8 марта 2027.
import assert from 'node:assert/strict';
import { setNow, tashkent, memoryKV, memoryDO, fakeNet, runCron } from './helpers.mjs';
import { typicalData } from './fixtures.mjs';

const { default: worker, ChatStore } = await import('../worker/index.js');
const { ramadanAt, ramadanStats, ramadanHabit, leftToday, quranDaily, RAMADAN_TEMPLATES, TARAWEEH_ID, QURAN_ID } = await import('../js/ramadan.js');
const { replaceData, habitsActive, setLog, upsertHabit } = await import('../js/store.js');
const { isScheduled, scheduleText } = await import('../js/logic.js');
const { dkey, addDays } = await import('../js/util.js');

const START = new Date(2027, 1, 8);
const day = (n) => addDays(START, n - 1);
function program(change = () => {}) {
  setNow(tashkent(2027, 1, 25, 12));
  replaceData(typicalData());
  const d = typicalData();
  d.habits = RAMADAN_TEMPLATES.map((t) => ramadanHabit(t));
  d.abstain = [];
  change(d);
  return d;
}

// 1. Фазы и день
{
  replaceData(program());
  const at = (d) => ramadanAt(d);
  const len = at(START).len;
  assert.deepEqual([at(START).phase, at(START).day, dkey(at(START).start)], ['during', 1, '2027-02-08']);
  assert.deepEqual([at(day(0)).phase, at(day(0)).daysTo], ['before', 1]);
  assert.deepEqual([at(day(len)).phase, at(day(len)).day], ['during', len]);
  assert.deepEqual([at(day(len + 1)).phase, at(day(len + 1)).daysAfter], ['after', 1]);
  assert.equal(at(addDays(START, 80)).y, 1449, 'после Шавваля — следующий Рамадан');
  replaceData(program((d) => (d.settings.hijri = { offsets: [{ y: 1448, m: 9, offset: 1 }] })));
  assert.equal(at(START).phase, 'before', 'сдвиг УМУ');
  console.log('✓ фаза и день программы, сдвиг УМУ');
}

// 2. Таравих — с вечера накануне и не в последний день; пост и Коран — в сам месяц
{
  replaceData(program());
  const h = Object.fromEntries(habitsActive().map((x) => [x.id, x]));
  const len = ramadanAt(START).len;
  const on = (id, n) => isScheduled(h[id], day(n));
  assert.deepEqual([on(TARAWEEH_ID, -1), on(TARAWEEH_ID, 0), on(TARAWEEH_ID, len - 1), on(TARAWEEH_ID, len)], [false, true, true, false]);
  for (const id of ['fast-ramadan', QURAN_ID]) assert.deepEqual([on(id, 0), on(id, 1), on(id, len), on(id, len + 1)], [false, true, true, false]);
  assert.match(scheduleText(h[TARAWEEH_ID]), /Вечера · Рамадан/);
  assert.deepEqual(leftToday(day(0)).map((x) => x.id), [TARAWEEH_ID]);
  assert.equal(leftToday(day(1)).length, 3);
  assert.equal(h[QURAN_ID].target, Math.ceil(604 / len));
  assert.equal(quranDaily(30, { ramadan: { khatm: 0.5, pages: 600 } }), 10);
  console.log('✓ таравих накануне, дневная норма чтения');
}

// 3. Как идёт месяц и итог
{
  replaceData(program());
  setNow(tashkent(2027, 2, 12, 12)); // день 5
  for (const n of [1, 2, 4]) setLog('fast-ramadan', dkey(day(n)), 1);
  for (const n of [0, 1, 3]) setLog(TARAWEEH_ID, dkey(day(n)), 1);
  for (const n of [1, 2, 3]) setLog(QURAN_ID, dkey(day(n)), 20);
  let s = ramadanStats(day(5));
  assert.deepEqual(s.fast.days.slice(0, 6), ['done', 'done', 'missed', 'done', 'today', 'future']);
  assert.equal(s.taraweeh.done, 3);
  const left = s.r.len - 4;
  assert.deepEqual([s.quran.read, s.quran.left, s.quran.daysLeft, s.quran.pace], [60, 544, left, Math.ceil(544 / left)]);
  setLog(QURAN_ID, dkey(day(5)), 21);
  s = ramadanStats(day(5));
  assert.equal(s.quran.daysLeft, left - 1, 'норма на сегодня выполнена — считаем с завтра');
  s = ramadanStats(day(s.r.len + 2));
  assert.equal(s.r.phase, 'after');
  assert.equal(s.fast.missed, s.r.len - 3);
  assert.deepEqual([s.quran.left, s.quran.pace], [523, 0]);
  // включили на третий день — первые дни не пропуски
  replaceData(program((d) => d.habits.forEach((h) => (h.createdAt = tashkent(2027, 2, 10, 9)))));
  assert.deepEqual(ramadanStats(day(5)).fast.days.slice(0, 5), ['none', 'none', 'missed', 'missed', 'today']);
  // выключенный таравих: история в итоге остаётся
  replaceData(program());
  setLog(TARAWEEH_ID, dkey(day(1)), 1);
  upsertHabit({ id: TARAWEEH_ID, archived: true });
  assert.equal(ramadanStats(day(5)).taraweeh.done, 1);
  console.log('✓ пост по дням, таравих, темп чтения, итог');
}

// 4. Бот: таравих накануне первого дня, Коран после Асра, итог дня
{
  const net = fakeNet();
  net.remote = JSON.stringify(program((d) => (d.logs.gone = { '2027-02-07': { ev: [{ id: 'g', ts: tashkent(2027, 2, 7, 9), d: 1 }], t: tashkent(2027, 2, 7, 9), v: 1 } })));
  const env = { KV: memoryKV(), BOT_TOKEN: '1:T', DATA_TOKEN: 'gh', DATA_OWNER: 'me', APP_URL: 'https://x/' };
  env.CHAT = memoryDO(ChatStore, env);
  env.KV.map.set('owner', '777');
  const run = async (d) => {
    const n = net.tg.length;
    for (let m = 0; m < 1440; m++) {
      setNow(tashkent(2027, 2, d, 0, m));
      await runCron(worker, env);
    }
    return net.tg.slice(n).filter((c) => c.method === 'sendMessage').map((c) => c.body);
  };
  const eve = await run(7);
  assert.ok(eve.some((b) => b.text.includes('🕌 Таравих')) && !eve.some((b) => b.text.includes('📖')));
  const first = await run(8);
  assert.ok(first.some((b) => b.text.includes('📖 Чтение Корана')));
  const sum = first.find((b) => b.text.includes('Итог дня'));
  assert.match(sum.text, /0 из 3/);
  assert.equal(sum.reply_markup.inline_keyboard.flat().filter((b) => b.callback_data).length, 3);
  assert.ok(sum.reply_markup.inline_keyboard.flat().every((b) => !b.callback_data || Buffer.byteLength(b.callback_data) <= 64));
  console.log('✓ бот: таравих, чтение, итог дня');
}
