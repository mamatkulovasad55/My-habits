// Каза: «Читал вовремя, просто не отметил» для пропуска по трекеру и смена вида отметки (каза → вовремя).
import assert from 'node:assert/strict';
import { setNow } from './helpers.mjs';
import { typicalData } from './fixtures.mjs';
import { replaceData, findHabit, setStageLog } from '../js/store.js';
import { qadaDebt, stagesForDay, stageStatus, namazStats } from '../js/schedule.js';

const ALL = ['p-fajr', 'p-dhuhr', 'p-asr', 'p-maghrib', 'p-isha', 'p-vitr'];
const d = typicalData();
d.settings.qada = { ...d.settings.qada, since: '2026-11-01', vitrSince: '2026-11-01' };
d.habits.forEach((h) => (h.createdAt = new Date(2026, 9, 1).getTime()));
d.logs = { namaz: {} };
for (const day of ['2026-11-27', '2026-11-28', '2026-11-29']) {
  const list = day === '2026-11-29' ? ALL.filter((s) => s !== 'p-isha') : ALL; // Иша 29-го не отмечен
  const ts = new Date(day + 'T19:00:00').getTime();
  d.logs.namaz[day] = { ev: list.map((s, i) => ({ id: `${day}${i}`, ts, d: 1, s })), t: ts, v: list.length };
}
d.settings.qada.since = '2026-11-27';
d.settings.qada.vitrSince = '2026-11-27';
replaceData(d);
setNow(new Date(2026, 10, 30, 7, 17).getTime()); // утро 30-го, после Фаджра

const h = findHabit('namaz');
const day = new Date(2026, 10, 29);
const isha = stagesForDay(h, day).find((s) => s.id === 'p-isha');
const ishaDebt = () => qadaDebt().byPrayer.isha.missed.length;

assert.equal(ishaDebt(), 1, 'неотмеченная Иша после Фаджра — долг');
assert.equal(stageStatus(h, day, isha), 'missed');

// «Читал вовремя, просто не отметил» из списка каза
setStageLog('namaz', '2026-11-29', 'p-isha', 1, 'late');
assert.equal(ishaDebt(), 0, 'отмечен вовремя — долга нет');
assert.equal(stageStatus(h, day, isha), 'late');
let st = namazStats(h, 30);
assert.equal(st.qada, 0);
assert.ok(st.late >= 1, 'в статистике — «отмечено с опозданием»');
console.log('✓ пропуск по трекеру → «читал вовремя»: долг снят, в статистике не каза');

// ошибочно отмечен как каза → поменять на «вовремя» (снять и поставить с k='late')
setStageLog('namaz', '2026-11-29', 'p-isha', 0);
setStageLog('namaz', '2026-11-29', 'p-isha', 1, 'qada');
assert.equal(stageStatus(h, day, isha), 'qada');
assert.equal(namazStats(h, 30).qada, 1);
const lateBefore = namazStats(h, 30).late;
setStageLog('namaz', '2026-11-29', 'p-isha', 0);
setStageLog('namaz', '2026-11-29', 'p-isha', 1, 'late');
assert.equal(stageStatus(h, day, isha), 'late');
st = namazStats(h, 30);
assert.equal(st.qada, 0, 'каза ушла из статистики');
assert.equal(st.late, lateBefore + 1, 'Иша вернулась как «прочитан вовремя»');
assert.equal(ishaDebt(), 0, 'долг не появился');
console.log('✓ каза → «вовремя»: статус и статистика исправлены, долг не появился');
