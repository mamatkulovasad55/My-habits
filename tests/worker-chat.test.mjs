// Отметка из чата: кнопки под напоминанием, каза и Джума, «Позже», «Не сегодня», повторы запросов Telegram.
import assert from 'node:assert/strict';
import { setNow, tashkent, memoryKV, memoryDO, fakeNet, runCron } from './helpers.mjs';
import { typicalData, activeDays } from './fixtures.mjs';

const { default: worker, ChatStore } = await import('../worker/index.js');
const { webhookSecret } = await import('../worker/telegram.js');
const net = fakeNet();
const BOT = '1:T';
const secret = await webhookSecret(BOT);
let env;
let press = 0;

function reset(change = () => {}) {
  const data = typicalData();
  data.logs.gone = activeDays();
  data.settings.checkin.enabled = false;
  data.habits = data.habits.filter((h) => h.id !== 'water');
  change(data);
  net.remote = JSON.stringify(data);
  net.tg.length = 0;
  net.ghPuts = 0;
  env = { KV: memoryKV(), BOT_TOKEN: BOT, DATA_TOKEN: 'gh', DATA_OWNER: 'me', APP_URL: 'https://x/' };
  env.CHAT = memoryDO(ChatStore, env);
  env.KV.map.set('owner', '777');
}
const at = (h, m, d = 11) => setNow(tashkent(2026, 11, d, h, m));
const saved = () => JSON.parse(net.remote);
const entry = (hid, day = '2026-11-11') => saved().logs[hid]?.[day];
const sent = () => net.tg.filter((c) => c.method === 'sendMessage').map((c) => c.body);
const keys = (body) => body.reply_markup.inline_keyboard.flat().filter((b) => b.callback_data);
const find = (body, text) => {
  const b = keys(body).find((x) => x.text.includes(text));
  assert.ok(b, `нет кнопки «${text}»: ${keys(body).map((x) => x.text).join(' | ')}`);
  return b.callback_data;
};

/** Нажать кнопку; вернуть { answer, edit } — ответ и новый вид сообщения. */
async function tap(data, { from = 777, id = `cq${++press}`, message = 50 } = {}) {
  const n = net.tg.length;
  const r = await worker.fetch(new Request('https://w/tg', {
    method: 'POST',
    headers: { 'X-Telegram-Bot-Api-Secret-Token': secret },
    body: JSON.stringify({ callback_query: { id, from: { id: from }, data, message: { message_id: message, chat: { id: 777 } } } }),
  }), env);
  assert.equal(r.status, 200);
  const calls = net.tg.slice(n);
  return { answer: calls.find((c) => c.method === 'answerCallbackQuery')?.body, edit: calls.find((c) => c.method === 'editMessageText')?.body };
}

/** Прогнать cron по минутам [с, до] и вернуть новые сообщения. */
async function cron(h1, m1, h2, m2, d = 11) {
  const n = sent().length;
  for (let m = h1 * 60 + m1; m <= h2 * 60 + m2; m++) {
    at(0, m, d);
    await runCron(worker, env);
  }
  return sent().slice(n);
}
const has = (list, text) => list.filter((b) => b.text.includes(text));

// 1. Обычная привычка: отметить, повтор запроса, второе нажатие, отменить, отметить снова
{
  reset();
  const [msg] = has(await cron(7, 15, 7, 15), 'Зарядка');
  assert.ok(keys(msg).every((b) => Buffer.byteLength(b.callback_data) <= 64));
  assert.ok(msg.reply_markup.inline_keyboard.flat().some((b) => b.web_app), 'кнопка «Открыть трекер» осталась');
  at(7, 20);
  const done = find(msg, 'Готово');
  const a = await tap(done, { id: 'same' });
  assert.match(a.edit.text, /Зарядка.*\n✅ Отмечено в 07:20/);
  assert.equal(entry('gym').v, 1);
  await tap(done, { id: 'same' });
  const again = await tap(done);
  assert.match(again.answer.text, /Уже отмечено/);
  assert.equal(entry('gym').v, 1, 'повтор не удваивает отметку');
  const u = await tap(find(a.edit, 'Отменить'));
  assert.equal(entry('gym').v, 0);
  await tap(find(u.edit, 'Готово'));
  assert.equal(entry('gym').v, 1, 'после отмены можно отметить снова');
  assert.equal(has(await cron(7, 21, 8, 30), 'Зарядка').length, 0, 'отмеченное больше не напоминает');
  console.log('✓ «Готово», повтор запроса, «Отменить» и новая отметка');
}

// 2. Два одновременных нажатия — одна отметка
{
  reset();
  at(7, 20);
  await Promise.all([tap('m:d:20261111:gym:'), tap('m:d:20261111:gym:')]);
  assert.equal(entry('gym').v, 1);
  console.log('✓ два одновременных нажатия дают одну отметку');
}

// 3. Чужой и устаревшие кнопки
{
  reset();
  at(7, 20);
  await tap('m:d:20261111:gym:', { from: 999 });
  assert.equal(net.ghPuts, 0, 'чужое нажатие ничего не пишет');
  const gone = await tap('m:d:20261111:nope:');
  assert.match(gone.edit.text, /уже нет/);
  assert.equal(net.ghPuts, 0);
  console.log('✓ чужие нажатия и удалённая привычка ничего не записывают');
}

// 4. Количество: шаги и «Всё»; остальные данные не меняются
{
  reset((d) => d.habits.push({ id: 'cups', name: 'Вода', emoji: '💧', type: 'count', unit: 'стак.', target: 8, step: 1, createdAt: 1, updatedAt: 1, schedule: { kind: 'daily' }, reminders: [{ mode: 'fixed', at: '10:00' }] }));
  const [msg] = has(await cron(10, 0, 10, 0), 'Вода');
  const before = saved();
  const plus = find(msg, '+1 стак.');
  await tap(plus, { id: 'p1' });
  await tap(plus, { id: 'p1' });
  const two = await tap(plus, { id: 'p2' });
  assert.match(two.edit.text, /2 из 8 стак\./);
  assert.equal(entry('cups').v, 2, 'повтор запроса не добавил лишний шаг');
  const all = await tap(find(msg, 'Всё'));
  assert.equal(entry('cups').v, 8);
  await tap(find(all.edit, 'Отменить'));
  assert.equal(entry('cups').v, 2, 'отмена возвращает то, что было до «Всё»');
  const after = saved();
  assert.deepEqual(after.habits.map((h) => h.id).sort(), before.habits.map((h) => h.id).sort());
  assert.equal(after.settings.prayer.city, before.settings.prayer.city);
  assert.equal(after.settings.tz, before.settings.tz);
  console.log('✓ количество: шаги, «Всё», отмена; остальные данные на месте');
}

// 5. Намаз: вовремя, рано, каза после конца времени
{
  reset();
  at(3, 0);
  assert.match((await tap('m:d:20261111:namaz:p-dhuhr')).answer.text, /ещё не наступило/);
  assert.equal(net.ghPuts, 0);
  at(12, 40);
  assert.match((await tap('m:d:20261111:namaz:p-dhuhr')).edit.text, /Зухр.*\n✅ Отмечено/);
  assert.equal(entry('namaz').ev[0].k, undefined);
  at(12, 41);
  const q = await tap('m:d:20261111:namaz:p-fajr', { message: 51 });
  assert.match(q.edit.text, /Время закончилось/);
  assert.equal(entry('namaz').v, 1, 'вопрос ещё ничего не записал');
  assert.ok(!keys(q.edit).some((b) => b.text.includes('Не сегодня')), 'намаз нельзя отложить на день');
  await tap(find(q.edit, 'Каза'), { message: 51 });
  assert.equal(entry('namaz').ev.find((e) => e.s === 'p-fajr').k, 'qada');
  await tap('m:u:20261111:namaz:p-fajr', { message: 51 });
  await tap(find(q.edit, 'вовремя'), { message: 51 });
  assert.equal(entry('namaz').ev.at(-1).k, 'late');
  assert.equal(entry('namaz').v, 2);
  console.log('✓ намаз: рано — нельзя, вовремя, каза, «читал вовремя»');
}

// 6. Каза в запретное время — сначала предупреждение
{
  reset();
  const { dayContext } = await import('../js/schedule.js');
  const { sunrise } = dayContext(new Date(2026, 10, 11), typicalData().settings).prayers;
  at(0, Math.ceil(sunrise) + 3);
  const q = await tap('m:d:20261111:namaz:p-fajr');
  const w = await tap(find(q.edit, 'Каза'));
  assert.match(w.edit.text, /запретное время/);
  assert.equal(net.ghPuts, 0);
  await tap(find(w.edit, 'Всё равно'));
  assert.equal(entry('namaz').ev[0].k, 'qada');
  console.log('✓ каза в запретное время — после подтверждения');
}

// 7. Джума: вопрос по пятницам (13.11.2026 — пятница)
{
  reset();
  at(13, 40, 13);
  const q = await tap('m:d:20261113:namaz:p-dhuhr');
  await tap(find(q.edit, 'Джума'));
  assert.equal(entry('namaz', '2026-11-13').ev[0].k, 'juma');
  await tap('m:u:20261113:namaz:p-dhuhr');
  await tap(find(q.edit, 'не успел'));
  assert.equal(entry('namaz', '2026-11-13').ev.at(-1).k, 'dhuhr');
  assert.equal(entry('namaz', '2026-11-13').v, 1);
  console.log('✓ пятница: Джума или Зухр');
}

// 8. Иша и Витр: вместе, по отдельности, после полуночи — во вчерашний день
{
  reset();
  const [msg] = has(await cron(18, 0, 19, 30), 'Иша и Витр');
  at(20, 0);
  const both = await tap(find(msg, 'Иша и Витр'));
  assert.equal(entry('namaz').v, 2);
  assert.match(both.edit.text, /Иша и Витр/);
  const u = await tap(find(both.edit, 'Отменить'));
  assert.equal(entry('namaz').v, 0, 'отмена снимает обе отметки');
  assert.match(u.edit.text, /Иша и Витр/);
  at(1, 0, 12);
  const one = await tap(keys(u.edit).find((b) => b.text === '✅ Иша').callback_data);
  assert.equal(entry('namaz').v, 1, 'до Фаджра отмечается вчерашний день');
  assert.equal(entry('namaz').ev.at(-1).k, undefined, 'и это не каза');
  const v = await tap(find(one.edit, 'Витр'));
  assert.equal(entry('namaz').v, 2);
  await tap(find(v.edit, 'Отменить'));
  assert.deepEqual([entry('namaz').v, entry('namaz').ev.at(-1).s], [1, 'p-vitr'], 'снят только Витр');
  console.log('✓ Иша и Витр вместе и по отдельности, отметка после полуночи');
}

// 9. Порядок восполнения (тартиб)
{
  reset((d) => {
    d.settings.tartib.enabled = true;
    d.settings.qada.since = '2026-11-11';
  });
  at(12, 40);
  const q = await tap('m:d:20261111:namaz:p-dhuhr');
  assert.match(q.edit.text, /Сначала восполни Фаджр/);
  assert.equal(net.ghPuts, 0);
  const d = await tap(find(q.edit, 'Восполнил сначала'));
  const ev = Object.fromEntries(entry('namaz').ev.map((e) => [e.s, e]));
  assert.equal(ev['p-fajr'].k, 'qada');
  assert.ok(ev['p-fajr'].ts < ev['p-dhuhr'].ts);
  await tap(find(d.edit, 'Отменить'));
  assert.equal(entry('namaz').v, 1, 'отмена снимает Зухр, восполненный Фаджр остаётся');
  console.log('✓ тартиб: подсказка, восполнение и текущий намаз');
}

// 10. «Позже»: одно напоминание вместо автоповтора, потом обычный ход
{
  reset();
  const [msg] = has(await cron(7, 15, 7, 15), 'Зарядка');
  at(7, 16);
  const s = await tap(find(msg, 'Позже'));
  assert.match(s.edit.text, /Напомню в 07:46/);
  const got = [];
  for (let m = 17; m < 120; m++) if (has(await cron(7, m, 7, m), 'Зарядка').length) got.push(m);
  assert.deepEqual(got, [46], 'ровно одно напоминание, без автоповтора в 07:45');
  assert.ok(find(sent().at(-1), 'Готово'));
  // отложено, но отмечено раньше — не напоминаем
  reset();
  at(7, 16);
  await tap('m:s:20261111:gym:');
  await tap('m:d:20261111:gym:');
  assert.equal(has(await cron(7, 17, 9, 0), 'Зарядка').length, 0);
  console.log('✓ «Позже»: одно напоминание, отмеченное не напоминает');
}

// 11. «Позже» у намаза не выходит за его время; сбой Telegram не теряет напоминание
{
  reset();
  const { dayContext } = await import('../js/schedule.js');
  const end = dayContext(new Date(2026, 10, 11), typicalData().settings).prayers.asr;
  at(0, Math.floor(end) - 25);
  const s = await tap('m:s:20261111:namaz:p-dhuhr');
  assert.match(s.answer.text, /Напомню в/);
  at(0, Math.floor(end) - 9);
  net.tgFail = 1;
  await runCron(worker, env);
  at(0, Math.floor(end) - 8);
  await runCron(worker, env);
  assert.equal(has(sent(), 'Зухр').length, 1, 'дошло со второй попытки');
  assert.match((await tap('m:s:20261111:namaz:p-dhuhr')).answer.text, /некуда/);
  console.log('✓ «Позже» у намаза — до конца времени, сбой Telegram не теряет напоминание');
}

// 12. «Не сегодня»: тишина до завтра, можно вернуть
{
  const water = typicalData().habits.find((h) => h.id === 'water');
  reset((d) => {
    d.habits.push(water);
    d.settings.checkin.enabled = true;
  });
  const [msg] = has(await cron(7, 30, 7, 30), 'Вода');
  const n = await tap(find(msg, 'Не сегодня'));
  const day = await cron(7, 31, 23, 0);
  assert.equal(has(day, 'Вода').length, 0, 'ни напоминаний, ни строки в чек-ине');
  assert.equal(net.ghPuts, 0, 'в историю ничего не записано');
  assert.ok(has(await cron(7, 30, 7, 30, 12), 'Вода').length, 'завтра напоминает снова');
  at(8, 0);
  await tap(find(n.edit, 'Вернуть'));
  console.log('✓ «Не сегодня»: тишина до завтра');
  reset((d) => d.habits.push(water));
  at(7, 31);
  await tap('m:n:20261111:water:w0');
  await tap('m:r:20261111:water:w0');
  assert.ok(has(await cron(9, 0, 9, 0), 'Вода').length, 'напоминания вернулись');
}

// 13. GitHub недоступен — честный ответ, кнопки остаются
{
  reset();
  at(7, 20);
  const real = globalThis.fetch;
  globalThis.fetch = async (u, o) => (String(u).includes('api.github.com') ? new Response('{}', { status: 500 }) : real(u, o));
  const r = await tap('m:d:20261111:gym:');
  globalThis.fetch = real;
  assert.match(r.answer.text, /Не получилось сохранить/);
  assert.equal(r.answer.show_alert, true);
  assert.equal(r.edit, undefined);
  console.log('✓ сбой сохранения: сообщение не меняется, можно нажать ещё раз');
}

// 14. Без хранилища чата напоминания и отметки работают
{
  reset();
  delete env.CHAT;
  assert.equal(has(await cron(7, 15, 7, 15), 'Зарядка').length, 1);
  at(7, 20);
  await tap('m:d:20261111:gym:');
  assert.equal(entry('gym').v, 1);
  console.log('✓ без хранилища чата напоминания и отметки работают');
}

// ---------- Итог дня ----------
const labels = (body) => keys(body).map((b) => b.text);
const evening = (change) => {
  reset((d) => {
    d.settings.checkin.enabled = true;
    d.habits.push(typicalData().habits.find((h) => h.id === 'water'));
    change?.(d);
  });
  return cron(21, 30, 21, 30).then((l) => has(l, 'Итог дня')[0]);
};

// 15. Список, отметка и снятие, привычка с этапами целиком, детокс
{
  const msg = await evening((d) => {
    d.logs.gym = { '2026-11-11': { ev: [{ id: 'g', ts: tashkent(2026, 11, 11, 8), d: 1 }], t: 1, v: 1 } };
  });
  assert.match(msg.text, /Привычки: 1 из 3/);
  assert.deepEqual(labels(msg), ['⬜ Фаджр', '⬜ Зухр', '⬜ Аср', '⬜ Магриб', '⬜ Иша', '⬜ Витр', '⬜ 💧 Вода · 0 из 8 стак.', '⬜ 🚭 Без сигарет · чистый день']);
  assert.ok(keys(msg).every((b) => Buffer.byteLength(b.callback_data) <= 64));
  assert.ok(msg.reply_markup.inline_keyboard.flat().some((b) => b.web_app?.url.includes('screen=checkin')));
  at(21, 35);
  const w = await tap(find(msg, 'Вода'));
  assert.equal(entry('water').v, 8);
  assert.ok(labels(w.edit).includes('✅ 💧 Вода · 8 из 8 стак.'));
  assert.match(w.edit.text, /Привычки: 2 из 3/);
  const off = await tap(find(w.edit, 'Вода'));
  assert.equal(entry('water').v, 0);
  assert.ok(labels(off.edit).includes('⬜ 💧 Вода · 0 из 8 стак.'));
  // повтор старого нажатия после снятия — это новая отметка, а повтор того же снятия ничего не меняет
  await tap(find(w.edit, 'Вода'));
  assert.equal(entry('water').v, 0);
  const c = await tap(find(msg, 'Без сигарет'));
  assert.deepEqual(saved().abstain[0].cleanDays, ['2026-11-11']);
  assert.equal(saved().abstain[0].startedAt, typicalData().abstain[0].startedAt);
  await tap(find(msg, 'Без сигарет'));
  assert.deepEqual(saved().abstain[0].cleanDays, ['2026-11-11'], 'повтор не снимает чистый день');
  await tap(find(c.edit, 'Без сигарет'));
  assert.deepEqual(saved().abstain[0].cleanDays, []);
  assert.equal(entry('gym').v, 1, 'остальное не тронуто');
  console.log('✓ итог дня: список, отметка, снятие, детокс');
}

// 16. Намаз в итоге: каза через вопрос, «Назад», Иша отдельно от Витра
{
  const msg = await evening();
  at(21, 35);
  const q = await tap(find(msg, 'Аср'));
  assert.match(q.edit.text, /Время закончилось/);
  assert.equal(net.ghPuts, 0);
  const back = await tap(find(q.edit, 'Назад'));
  assert.deepEqual(labels(back.edit), labels(msg));
  const k = await tap(find(q.edit, 'Каза'));
  assert.equal(entry('namaz').ev[0].k, 'qada');
  assert.ok(labels(k.edit).includes('✅ Аср · каза'));
  const i = await tap(find(k.edit, 'Иша'));
  assert.deepEqual(entry('namaz').ev.map((e) => e.s), ['p-asr', 'p-isha']);
  assert.ok(labels(i.edit).includes('⬜ Витр'));
  await tap(find(i.edit, '✅ Аср'));
  assert.equal(entry('namaz').ev.reduce((n, e) => n + (e.s === 'p-asr' ? e.d : 0), 0), 0);
  assert.equal(entry('namaz').v, 1, 'снят только Аср');
  console.log('✓ итог дня: каза, «Назад», отдельные намазы');
}

// 17. Всё закрыто; «Не сегодня» не попадает в итог; после полуночи — тот же день
{
  const msg = await evening((d) => {
    d.habits = d.habits.filter((h) => h.id === 'gym' || h.id === 'water');
    d.abstain = [];
  });
  await tap('m:n:20261111:water:w0', { message: 60 });
  at(0, 20, 12);
  const g = await tap(find(msg, 'Зарядка'));
  assert.equal(entry('gym').v, 1);
  assert.match(g.edit.text, /Итог дня · 11 ноя/);
  assert.match(g.edit.text, /1 из 1\.\nВсё отмечено/);
  assert.deepEqual(labels(g.edit), ['✅ 💪 Зарядка']);
  console.log('✓ итог дня: закрытый день, отключённая привычка, нажатие после полуночи');
}

// 18. Защищённый «Детокс» не раскрывается и не отмечается старой кнопкой
{
  const msg = await evening((d) => (d.settings.privacy = { enabled: true, relock: 'now' }));
  assert.ok(!JSON.stringify(msg).includes('сигарет'));
  const r = await tap('e:c:20261111:a1:');
  assert.equal(net.ghPuts, 0);
  assert.equal(r.answer.show_alert, true);
  console.log('✓ защищённый «Детокс» в итоге не раскрывается');
}
