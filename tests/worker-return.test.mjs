// Мягкое возвращение: после двух дней тишины — одно предложение вместо обычных напоминаний, намаз остаётся.
import assert from 'node:assert/strict';
import { setNow, tashkent, memoryKV, memoryDO, fakeNet, runCron } from './helpers.mjs';
import { typicalData } from './fixtures.mjs';

const { default: worker, ChatStore } = await import('../worker/index.js');
const { webhookSecret } = await import('../worker/telegram.js');
const { silentDays } = await import('../js/schedule.js');
const { replaceData } = await import('../js/store.js');
const net = fakeNet();
const BOT = '1:T';
const secret = await webhookSecret(BOT);
let env;
let press = 0;

const day = (d) => `2026-11-${String(d).padStart(2, '0')}`;
const mark = (d, n = 1, extra = {}) => ({ [day(d)]: { ev: [{ id: `e${d}`, ts: tashkent(2026, 11, d, 10), d: n, ...extra }], t: tashkent(2026, 11, d, 10), v: n } });

function reset(change = () => {}) {
  const data = typicalData();
  change(data);
  net.remote = JSON.stringify(data);
  net.tg.length = 0;
  net.ghPuts = 0;
  env = { KV: memoryKV(), BOT_TOKEN: BOT, DATA_TOKEN: 'gh', DATA_OWNER: 'me', APP_URL: 'https://x/' };
  env.CHAT = memoryDO(ChatStore, env);
  env.KV.map.set('owner', '777');
}
const saved = () => JSON.parse(net.remote);
const sent = () => net.tg.filter((c) => c.method === 'sendMessage').map((c) => c.body);
const buttons = (b) => b.reply_markup.inline_keyboard.flat();
const find = (b, text) => buttons(b).find((x) => x.text.includes(text))?.callback_data;
const offers = (list) => list.filter((b) => b.text.includes('Начнём с малого'));
const plain = (list) => list.filter((b) => /Зарядка|Вода|Итог дня/.test(b.text) && !b.text.includes('Начнём с малого'));
const prayers = (list) => list.filter((b) => /Фаджр|Зухр|Аср|Магриб|Иша|Джума/.test(b.text) && !/Итог дня/.test(b.text));

async function cron(d, h1, m1, h2, m2) {
  const n = sent().length;
  for (let m = h1 * 60 + m1; m <= h2 * 60 + m2; m++) {
    setNow(tashkent(2026, 11, d, 0, m));
    await runCron(worker, env);
  }
  return sent().slice(n);
}
const wholeDay = (d) => cron(d, 5, 0, 23, 59);
async function tap(data, id = `cq${++press}`) {
  const n = net.tg.length;
  await worker.fetch(new Request('https://w/tg', {
    method: 'POST',
    headers: { 'X-Telegram-Bot-Api-Secret-Token': secret },
    body: JSON.stringify({ callback_query: { id, from: { id: 777 }, data, message: { message_id: 50, chat: { id: 777 } } } }),
  }), env);
  return net.tg.slice(n).find((c) => c.method === 'editMessageText')?.body;
}

// 1. Два дня тишины → одно предложение; отметка возвращает напоминания
{
  reset((d) => (d.logs = { gym: { ...mark(5), ...mark(6), ...mark(7), ...mark(8) }, water: mark(8) }));
  const d10 = await wholeDay(10); // молчит один день (9-е)
  assert.equal(offers(d10).length, 0);
  assert.ok(plain(d10).length > 5, 'после одного дня всё как обычно');
  const d11 = await wholeDay(11); // молчат 9-е и 10-е
  assert.equal(plain(d11).length, 0, 'обычные напоминания и итог молчат');
  assert.ok(prayers(d11).length >= 5, 'намаз остаётся');
  const [offer, ...more] = offers(d11);
  assert.equal(more.length, 0);
  assert.match(offer.text, /хватит одного: 💪 Зарядка\./); // чаще всего отмечали её
  assert.match(offer.text, /О намазе напоминаю как обычно/);
  assert.ok(buttons(offer).every((b) => !b.callback_data || Buffer.byteLength(b.callback_data) <= 64));
  setNow(tashkent(2026, 11, 11, 19));
  const done = await tap(find(offer, 'Сделано'));
  assert.match(done.text, /С возвращением! Напоминания снова включены/);
  assert.equal(saved().logs.gym[day(11)].v, 1);
  const d12 = await wholeDay(12);
  assert.ok(plain(d12).length > 5, 'напоминания вернулись');
  assert.equal(offers(d12).length, 0);
  console.log('✓ одно предложение после двух дней тишины, отметка возвращает напоминания');
}

// 2. Следующие предложения всё реже
{
  reset((d) => (d.logs = { gym: mark(3) }));
  const days = [];
  for (let d = 4; d <= 27; d++) if (offers(await cron(d, 17, 58, 18, 5)).length) days.push(d);
  assert.deepEqual(days, [6, 10, 17, 24]);
  console.log('✓ предложения: на 3-й день, через 4 дня, дальше раз в неделю');
}

// 3. Маленький шаг: стакан воды, «Показать весь день», возвращение любой отметкой — в том числе намаза
{
  reset((d) => (d.logs = { water: { ...mark(7), ...mark(8) } }));
  const [offer] = offers(await cron(11, 18, 0, 18, 3));
  assert.match(offer.text, /💧 Вода · 1 стак\./);
  const list = await tap(find(offer, 'Показать весь день'));
  assert.match(list.text, /Итог дня/);
  assert.equal(net.ghPuts, 0);
  assert.ok(!list.text.includes('С возвращением'));
  const back = await tap(find(list, 'Зарядка'));
  assert.match(back.text, /С возвращением/);
  const next = await tap(find(back, 'Вода'));
  assert.ok(!next.text.includes('С возвращением'), 'поздравляем один раз');

  reset((d) => (d.logs = { water: mark(8) }));
  const [offer2] = offers(await cron(11, 18, 0, 18, 3));
  await tap(find(offer2, 'Сделано'));
  assert.equal(saved().logs.water[day(11)].v, 1, 'один стакан, а не вся норма');

  reset((d) => (d.logs = { water: mark(8) }));
  const asr = prayers(await cron(11, 15, 20, 15, 40)).find((b) => b.text.includes('Аср'));
  assert.match((await tap(find(asr, 'Готово'))).text, /С возвращением/);
  assert.equal(offers(await cron(11, 18, 0, 18, 3)).length, 0, 'уже вернулся');
  console.log('✓ маленький шаг, весь день, возвращение любой отметкой');
}

// 4. Что не считается паузой
{
  const count = (d, change) => {
    const data = typicalData();
    change(data);
    replaceData(data);
    return silentDays(new Date(2026, 10, d));
  };
  assert.equal(count(11, (d) => (d.logs = { gym: mark(8) })), 2);
  assert.equal(count(11, (d) => (d.logs = { gym: mark(11) })), 0, 'отметка сегодня');
  assert.equal(count(11, (d) => (d.logs = { gym: { ...mark(8), ...mark(25) } })), 2, 'отметка из будущего не мешает');
  assert.equal(count(11, (d) => (d.abstain[0].cleanDays = [day(10)])), 0, 'чистый день — тоже отметка');
  assert.equal(count(11, (d) => (d.habits[2].createdAt = Date.UTC(2026, 10, 10, 5))), 0, 'новая привычка');
  // зал по понедельникам и четвергам: вторник и среда — не пауза
  assert.equal(count(12, (d) => {
    d.habits = [{ ...d.habits[2], schedule: { kind: 'weekdays', days: [1, 4] } }];
    d.abstain = [];
    d.logs = { gym: mark(9) };
  }), 0);
  // старый день отмечен сегодня
  assert.equal(count(11, (d) => (d.logs = { gym: { [day(5)]: { ev: [{ id: 'q', ts: tashkent(2026, 11, 11, 9), d: 1 }], t: tashkent(2026, 11, 11, 9), v: 1 } } })), 0);
  assert.equal(count(11, (d) => ((d.habits = []), (d.abstain = []))), 0, 'пустой трекер');
  console.log('✓ редкие привычки, новые привычки и отметки задним числом — не пауза');
}

// 5. Только намаз и только «Детокс»; защита
{
  reset((d) => {
    d.habits = [];
    d.settings.privacy = { enabled: true, relock: 'now' };
    d.abstain[0].cleanDays = [day(8)];
  });
  const list = await wholeDay(11);
  assert.equal(list.length, 1);
  assert.ok(!JSON.stringify(list).includes('сигарет'));
  assert.ok(!list[0].text.includes('намазе'));
  reset((d) => {
    d.habits = d.habits.slice(0, 1);
    d.abstain = [];
    d.settings.checkin.enabled = false;
  });
  const only = await wholeDay(11);
  assert.equal(offers(only).length, 0);
  assert.ok(prayers(only).length >= 5);
  console.log('✓ только намаз, только «Детокс», защита');
}
