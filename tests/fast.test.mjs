// Пост: шаблоны и дни без поста, долги, время сухура, напоминания и отметка из чата. Даты — Рамадан 1448.
import assert from 'node:assert/strict';
import { setNow, tashkent, memoryKV, memoryDO, fakeNet, runCron } from './helpers.mjs';
import { typicalData } from './fixtures.mjs';

const { default: worker, ChatStore } = await import('../worker/index.js');
const { webhookSecret } = await import('../worker/telegram.js');
const { FAST_TEMPLATES, FAST_QADA_LOG, fastHabit, fastDebt, fastTimes, fastBlockText } = await import('../js/fast.js');
const { replaceData, getData, upsertHabit, removeHabit, habitsActive, addEvent, setLog, resetAll, prepareImport, merge } = await import('../js/store.js');
const { resetProgressNow } = await import('../js/backup.js');
const { isScheduled } = await import('../js/logic.js');
const { fromHijri, monthLength } = await import('../js/hijri.js');
const { dkey, addDays } = await import('../js/util.js');
const { fmtMin } = await import('../js/prayer.js');

const tpl = (id) => FAST_TEMPLATES.find((t) => t.id === id);
const CREATED = tashkent(2027, 1, 20, 12);
const S = typicalData().settings;
const R1 = fromHijri(1448, 9, 1, S);
const LEN = monthLength(1448, 9, S);
const EID = fromHijri(1448, 10, 1, S);
assert.equal(dkey(R1), '2027-02-08');

function data(ids, change = () => {}) {
  const d = typicalData();
  d.habits = ids.map((id) => fastHabit(tpl(id), CREATED));
  d.abstain = [];
  change(d);
  return d;
}
const use = (d) => (replaceData(d), d);
const range = (from, n) => Array.from({ length: n }, (_, i) => addDays(from, i));

// 1. Расписание и дни без поста
{
  use(data(['fast-ramadan', 'fast-monthu', 'fast-white', 'fast-arafa', 'fast-ashura']));
  const h = Object.fromEntries(habitsActive().map((x) => [x.id, x]));
  assert.ok(range(R1, LEN).every((d) => isScheduled(h['fast-ramadan'], d)));
  assert.ok(!isScheduled(h['fast-ramadan'], addDays(R1, -1)) && !isScheduled(h['fast-ramadan'], EID));
  assert.ok(range(R1, LEN).every((d) => !isScheduled(h['fast-monthu'], d) && !isScheduled(h['fast-white'], d)), 'в Рамадан — только фард');
  const white = (y, m, s = S) => range(fromHijri(y, m, 1, s), monthLength(y, m, s)).filter((d) => isScheduled(h['fast-white'], d)).map(dkey);
  assert.deepEqual(white(1448, 8), [13, 14, 15].map((n) => dkey(fromHijri(1448, 8, n, S))));
  assert.deepEqual(white(1448, 12), [14, 15].map((n) => dkey(fromHijri(1448, 12, n, S))), '13 Зуль-хиджа — день ташрика');
  assert.ok(isScheduled(h['fast-arafa'], fromHijri(1448, 12, 9, S)));
  assert.ok(isScheduled(h['fast-ashura'], fromHijri(1449, 1, 9, S)) && isScheduled(h['fast-ashura'], fromHijri(1449, 1, 10, S)) && !isScheduled(h['fast-ashura'], fromHijri(1449, 1, 11, S)));
  for (const d of [EID, ...[10, 11, 12, 13].map((n) => fromHijri(1448, 12, n, S))]) {
    assert.ok(habitsActive().every((x) => !isScheduled(x, d)), dkey(d));
    assert.match(fastBlockText(h['fast-monthu'], d), /праздника/);
  }
  // сдвиг УМУ: Рамадан на день позже
  const shifted = use(data(['fast-ramadan'], (d) => (d.settings.hijri = { offsets: [{ y: 1448, m: 9, offset: 1 }] })));
  assert.ok(!isScheduled(shifted.habits[0], R1) && isScheduled(shifted.habits[0], addDays(R1, 1)));
  console.log('✓ шаблоны, праздники, Рамадан без добровольных постов, сдвиг УМУ');
}

// 2. Долг: пропущенный день, сегодня ещё не долг, восполнение, старый долг, выключение
{
  setNow(tashkent(2027, 2, 12, 12)); // 5 Рамадана
  use(data(['fast-ramadan'], (d) => (d.logs['fast-ramadan'] = {})));
  const day = (n) => dkey(addDays(R1, n - 1));
  for (const n of [1, 3]) setLog('fast-ramadan', day(n), 1);
  assert.deepEqual(fastDebt().missed, [day(2), day(4)]);
  assert.equal(fastDebt().total, 2);
  addEvent(FAST_QADA_LOG, day(5), 1, '', Date.now(), 'fast_qada');
  assert.deepEqual(fastDebt().missed, [day(4)], 'гасится самый ранний');
  setLog('fast-ramadan', day(4), 1);
  assert.equal(fastDebt().total, 0, 'отмечено задним числом — долга нет, лишнее восполнение не уходит в минус');
  setLog('fast-ramadan', day(4), 0);
  upsertHabit({ id: 'fast-ramadan', archived: true });
  setNow(tashkent(2027, 2, 20, 12));
  assert.deepEqual(fastDebt().missed, [day(4)], 'после выключения новых долгов нет, прежние остаются');
  replaceData({ ...getData(), settings: { ...getData().settings, fasts: { ...getData().settings.fasts, old: 3 } } });
  assert.deepEqual([fastDebt().oldLeft, fastDebt().missed.length, fastDebt().total], [2, 2, 4], 'сначала гасится старый долг');
  // включили посреди месяца — прошлые дни не долг
  use(data(['fast-ramadan'], (d) => (d.habits[0].createdAt = tashkent(2027, 2, 18, 9))));
  assert.equal(fastDebt().total, 2);
  // после Рамадана долг не растёт
  use(data(['fast-ramadan']));
  assert.equal(fastDebt(addDays(EID, 40)).total, LEN);
  // удалили и включили снова
  removeHabit('fast-ramadan');
  upsertHabit(fastHabit(tpl('fast-ramadan')));
  assert.equal(habitsActive().length, 1);
  console.log('✓ долг постов: пропуск, восполнение, старый долг, выключение и повторное включение');
}

// 3. Сброс, удаление и импорт
{
  setNow(tashkent(2027, 2, 12, 12));
  const src = use(data(['fast-ramadan'], (d) => {
    d.settings.fasts.old = 2;
    d.logs[FAST_QADA_LOG] = { '2027-02-09': { ev: [{ id: 'r', ts: tashkent(2027, 2, 9, 20), d: 1 }], t: 1, v: 1 } };
  }));
  const backup = JSON.parse(JSON.stringify(getData()));
  assert.equal(fastDebt().total, 5); // 1 старый + 4 дня
  resetProgressNow();
  assert.equal(fastDebt().total, 5, 'долг перенесён числом');
  setNow(tashkent(2027, 2, 14, 12));
  assert.equal(fastDebt().total, 6, 'новые пропуски — с завтрашнего дня');
  replaceData(merge(getData(), prepareImport(getData(), backup)));
  assert.equal(fastDebt().total, 7, 'импорт: 1 старый + 6 дней, без двойного счёта');
  use(src);
  resetAll(null, Date.now(), fastDebt().oldLeft);
  assert.equal(fastDebt().total, 1);
  console.log('✓ сброс, удаление и импорт сохраняют долг');
}

// ---------- бот ----------
const net = fakeNet();
const BOT = '1:T';
const secret = await webhookSecret(BOT);
let env;
let press = 0;
function reset(d) {
  net.remote = JSON.stringify(d);
  net.tg.length = 0;
  env = { KV: memoryKV(), BOT_TOKEN: BOT, DATA_TOKEN: 'gh', DATA_OWNER: 'me', APP_URL: 'https://x/' };
  env.CHAT = memoryDO(ChatStore, env);
  env.KV.map.set('owner', '777');
}
const sent = () => net.tg.filter((c) => c.method === 'sendMessage').map((c) => c.body);
const hm = (m) => fmtMin(m);
async function cronDay(y, mo, d, from = 0, to = 1439) {
  const out = [];
  for (let m = from; m <= to; m++) {
    const n = sent().length;
    setNow(tashkent(y, mo, d, 0, m));
    await runCron(worker, env);
    for (const b of sent().slice(n)) out.push({ at: hm(m), text: b.text, body: b });
  }
  return out;
}
const buttons = (b) => b.reply_markup.inline_keyboard.flat();
const find = (b, text) => buttons(b).find((x) => x.text.includes(text))?.callback_data;
async function tap(data) {
  const n = net.tg.length;
  await worker.fetch(new Request('https://w/tg', {
    method: 'POST',
    headers: { 'X-Telegram-Bot-Api-Secret-Token': secret },
    body: JSON.stringify({ callback_query: { id: `c${++press}`, from: { id: 777 }, data, message: { message_id: 50, chat: { id: 777 } } } }),
  }), env);
  const calls = net.tg.slice(n);
  return { answer: calls.find((c) => c.method === 'answerCallbackQuery')?.body, edit: calls.find((c) => c.method === 'editMessageText')?.body };
}
const saved = () => JSON.parse(net.remote);

// 4. Накануне, сухур (в тихие часы, с запасом), ифтар, «Держал», «Не держал», итог дня
{
  reset(data(['fast-ramadan'], (d) => (d.logs.gone = { '2027-02-07': { ev: [{ id: 'g', ts: tashkent(2027, 2, 7, 9), d: 1 }], t: tashkent(2027, 2, 7, 9), v: 1 } })));
  const t = fastTimes(R1, S);
  assert.equal(t.fajr - t.suhoor, 10);
  const eve = await cronDay(2027, 2, 7);
  assert.deepEqual(eve.map((x) => x.text), [`<b>🌙 Завтра пост</b>\nПост Рамадана. Сухур до ${hm(t.suhoor)}.`]);
  const first = await cronDay(2027, 2, 8);
  assert.equal(first[0].at, hm(t.suhoor - 20));
  assert.ok(first[0].at < '07:00', 'в тихие часы');
  assert.match(first[0].text, new RegExp(`Сухур до ${hm(t.suhoor)}`));
  assert.equal(first[1].at, hm(t.iftar));
  assert.match(first[1].text, /Время ифтара/);
  assert.match(first.find((x) => x.text.includes('Итог дня')).text, /Привычки: 0 из 1/);
  assert.match(first.at(-1).text + first.at(-2).text, /Завтра пост/);
  setNow(tashkent(2027, 2, 8, 23));
  const yes = await tap(find(first[1].body, 'Держал пост'));
  assert.match(yes.edit.text, /✅ Отмечено/);
  assert.equal(saved().logs['fast-ramadan']['2027-02-08'].v, 1);

  const second = await cronDay(2027, 2, 9, 0, 1200);
  const no = await tap(find(second.find((x) => x.text.includes('ифтара')).body, 'Не держал'));
  assert.match(no.edit.text, /Завтра этот день попадёт в долг/);
  const rest = await cronDay(2027, 2, 9, 1201);
  assert.ok(!rest.some((x) => x.text.includes('Итог дня')), 'после «Не держал» итог про пост не спрашивает');
  // отметили до Магриба — ифтар без кнопок отметки
  setNow(tashkent(2027, 2, 10, 12));
  await tap('m:d:20270210:fast-ramadan:');
  const third = await cronDay(2027, 2, 10, 720);
  const iftar = third.filter((x) => x.text.includes('ифтара'));
  assert.equal(iftar.length, 1);
  assert.ok(!buttons(iftar[0].body).some((b) => b.callback_data));
  replaceData(saved());
  assert.equal(fastDebt(new Date(2027, 1, 11)).total, 1);
  console.log('✓ бот: накануне, сухур, ифтар, «Держал» и «Не держал»');
}

// 5. Пауза: пост Рамадана не замолкает, добровольный молчит; праздник не отметить; выключатели
{
  const old = (d) => (d.logs.gone = { '2027-01-25': { ev: [{ id: 'g', ts: tashkent(2027, 1, 25, 9), d: 1 }], t: tashkent(2027, 1, 25, 9), v: 1 } });
  reset(data(['fast-ramadan'], old));
  const ram = await cronDay(2027, 2, 15);
  assert.ok(ram.some((x) => x.text.includes('Сухур')) && ram.some((x) => x.text.includes('ифтара')));
  reset(data(['fast-monthu'], old));
  const nafl = await cronDay(2027, 2, 4); // четверг до Рамадана
  assert.ok(!nafl.some((x) => /Сухур|ифтара/.test(x.text)));
  assert.ok(!nafl.some((x) => x.text.includes('хватит одного')), 'пост не предлагаем как маленький шаг');
  const eid = await tap(`m:d:${dkey(EID).replaceAll('-', '')}:fast-monthu:`);
  assert.equal(eid.answer.show_alert, true);
  assert.match(eid.answer.text, /праздника/);
  assert.ok(!saved().logs['fast-monthu']);
  reset(data(['fast-ramadan'], (d) => (d.settings.fasts = { ...d.settings.fasts, eve: false, suhoor: false, iftar: false })));
  assert.ok(!(await cronDay(2027, 2, 8)).some((x) => /Сухур|ифтара|Завтра/.test(x.text)));
  console.log('✓ пауза, праздник, выключатели');
}
