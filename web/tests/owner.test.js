import test from 'node:test';
import assert from 'node:assert/strict';
import { ago, daysToShow, health, shareOf } from '../src/owner.js';
import { landCount } from '../src/select.js';

const now = Date.parse('2026-12-24T12:00:00Z');
const before = (min) => new Date(now - min * 60_000).toISOString();

test('how long ago', () => {
  const say = (min) => ago(before(min), now);
  assert.equal(say(0.5), 'щойно'); assert.equal(say(-5), 'щойно');
  assert.equal(say(1), '1 хвилину тому'); assert.equal(say(12), '12 хвилин тому'); assert.equal(say(22), '22 хвилини тому');
  assert.equal(say(60 * 21), '21 годину тому'); assert.equal(say(60 * 24 * 3), '3 дні тому'); assert.equal(say(60 * 24 * 61), '2 місяці тому');
});
test('bars: nothing is flat zero, one action is still visible, the top is a round number', () => {
  const r = daysToShow([{ actions: 0 }, { actions: 1 }, { actions: 130 }]);
  assert.deepEqual(r, { top: 200, bars: [0, 3, 65] });
  assert.deepEqual(daysToShow([{ actions: 0 }]), { top: 1, bars: [0] });
  assert.equal(daysToShow([{ actions: 10 }]).top, 10);
  assert.equal(shareOf(5, 5), 100);
});
const good = { wipe: { password_set: true, changed_at: before(9999), locked_until: null, last_wipe: null }, snapshots: { count: 0, last: null }, db_bytes: 50 * 1048576 };
const status = (data, bot) => Object.fromEntries(health({ ...good, ...data }, bot, now).map((r) => [r.id, r.status]));
const bot = { ok: true, finished_at: before(5), players: 3 };
test('all is well', () => assert.deepEqual(status({}, bot), { bot: 'ok', wipe: 'ok', db: 'ok', saved: 'ok' }));
test('trouble is shown', () => {
  assert.equal(status({}, null).bot, 'warn');
  assert.equal(status({}, { ...bot, ok: false, error: 'x' }).bot, 'bad');
  assert.equal(status({}, { ...bot, finished_at: before(45) }).bot, 'warn');
  assert.equal(status({ wipe: { password_set: false } }, bot).wipe, 'warn');
  assert.equal(status({ wipe: { ...good.wipe, locked_until: before(-5) } }, bot).wipe, 'bad');
  assert.equal(status({ wipe: { ...good.wipe, locked_until: before(5) } }, bot).wipe, 'ok', 'an old lock is over');
  assert.equal(status({ db_bytes: 400 * 1048576 }, bot).db, 'warn');
  assert.equal(status({ db_bytes: 480 * 1048576 }, bot).db, 'bad');
});
test('no text has «undefined» or «NaN»', () => {
  for (const b of [null, bot, { ok: false, finished_at: before(1), error: 'x' }]) {
    for (const r of health(good, b, now)) assert.doesNotMatch(r.title + r.text, /undefined|NaN|null|Invalid/);
  }
});
test('land of a country: districts now and hand-drawn regions', () => {
  const n = landCount({ counts: { A: 5, B: 2 }, overrides: [{ sid: '1', owner: 'B', controller: 'B', orig: 'A' }, { sid: '2', owner: 'A', controller: 'B', orig: 'A' }], custom: [{ owner: 'C' }] });
  assert.deepEqual(n, { A: 4, B: 3, C: 1 });
});
