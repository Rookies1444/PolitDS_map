// The Discord bot (supabase/functions/discord-sync) with a pretend Discord and a pretend database.
import test from 'node:test';
import assert from 'node:assert/strict';
import { stripTypeScriptTypes } from 'node:module';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../../supabase/functions/discord-sync/index.ts', import.meta.url), 'utf8')
  .replace(/^import .*jsr:.*$/m, 'const createClient = globalThis.__createClient;');

/** Runs the bot once. members: [{ id, nick, roles, name, bot }] */
async function run({ members = [], old = [], staff = false, startedAt = null, discordStatus = 200, headers = {} }) {
  const db = { players: old.map((discord_id) => ({ discord_id })), bot_status: startedAt ? { id: 1, started_at: startedAt } : null, deletes: [] };
  const query = (table) => {
    const q = { op: 'select' };
    const done = () => {
      if (table === 'countries') return { data: ['SWE', 'UKR', 'POL', 'BEL'].map((code) => ({ code })), error: null };
      if (table === 'players' && q.op === 'select') return { data: db.players.slice(q.from ?? 0, (q.to ?? 1e9) + 1).slice(0, 1000), error: null };
      if (table === 'players' && q.op === 'upsert') { for (const r of q.rows) { db.players = db.players.filter((p) => p.discord_id !== r.discord_id); db.players.push(r); } return { error: null }; }
      if (table === 'players' && q.op === 'delete') {
        db.deletes.push(q.ids.length);
        if (q.ids.length > 200) return { error: new Error('URI too long') };
        db.players = db.players.filter((p) => !q.ids.includes(p.discord_id));
        return { error: null };
      }
      if (table === 'bot_status' && q.op === 'upsert') { db.bot_status = { ...db.bot_status, ...q.rows }; return { error: null }; }
      return { data: db.bot_status, error: null };
    };
    const chain = { select: () => chain, eq: () => chain, order: () => chain, maybeSingle: () => chain,
      range: (a, b) => { q.from = a; q.to = b; return chain; }, in: (_, ids) => { q.ids = ids; return chain; },
      upsert: (rows) => { q.op = 'upsert'; q.rows = rows; return chain; }, delete: () => { q.op = 'delete'; return chain; },
      then: (ok, no) => Promise.resolve(done()).then(ok, no) };
    return chain;
  };
  globalThis.__createClient = () => ({ from: query, rpc: async () => ({ data: staff }) });
  const all = members.map((m) => ({ user: { id: m.id, username: m.name ?? `user${m.id}`, bot: m.bot }, nick: m.nick, roles: m.roles ?? ['r1'] }));
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (discordStatus !== 200) return new Response('{}', { status: discordStatus });
    if (url.endsWith('/roles')) return Response.json([{ id: 'r1', name: '🌍 | Країни' }, { id: 'r2', name: 'other' }]);
    const after = new URL(url).searchParams.get('after');
    const i = after === '0' ? 0 : all.findIndex((m) => m.user.id === after) + 1;
    return Response.json(all.slice(i, i + 1000));
  };
  let handler;
  globalThis.Deno = { env: { get: (k) => ({ DISCORD_BOT_TOKEN: 't', DISCORD_GUILD_ID: 'g', DISCORD_PLAYER_ROLE: 'r1', SUPABASE_URL: 'u', SUPABASE_SERVICE_ROLE_KEY: 'k' })[k] }, serve: (h) => { handler = h; } };
  const log = console.log; console.log = () => {};
  try {
    await import(`data:text/javascript;base64,${Buffer.from(`${stripTypeScriptTypes(source)}\n//${Math.random()}`).toString('base64')}`);
    const res = await handler(new Request('https://x', { method: 'POST', headers }));
    return { status: res.status, body: await res.json(), db };
  } finally { console.log = log; globalThis.fetch = realFetch; }
}
const me = { Authorization: 'Bearer eyJstaff' };
const country = (r, id) => r.db.players.find((p) => p.discord_id === id)?.country_code;

test('reads the country from all kinds of nicknames', async () => {
  const nicks = ['SWE | Швеція', 'swe|x', 'SWE｜Швеція', '𝐒𝐖𝐄 | Швеція', 'ＳＷＥ | x', 'ꜱᴡᴇ | x', '  SWE  /  x'];
  const r = await run({ members: nicks.map((nick, i) => ({ id: String(i + 1), nick })) });
  nicks.forEach((nick, i) => assert.equal(country(r, String(i + 1)), 'SWE', nick));
  assert.equal(country(await run({ members: [{ id: '1', nick: 'ВЕL | Бельгія' }] }), '1'), 'BEL', 'Cyrillic look-alikes');
});

test('other nicknames, unknown codes, bots and people without the role', async () => {
  const r = await run({ staff: true, headers: me, members: [{ id: '1', nick: 'Вася' }, { id: '2', nick: 'QQQ | x' }, { id: '3', nick: 'UKR | x', roles: ['r2'] }, { id: '4', nick: 'POL | x', bot: true }] });
  assert.deepEqual(r.db.players.map((p) => [p.discord_id, p.country_code, p.confirmed]), [['1', null, false], ['2', null, false]]);
  assert.equal(r.body.unmatched.length, 2);
});

test('two players of one country are reported to the admins', async () => {
  const r = await run({ staff: true, headers: me, members: [{ id: '1', nick: 'UKR | a' }, { id: '2', nick: 'UKR | b' }, { id: '3', nick: 'POL | c' }] });
  assert.equal(r.body.unmatched.length, 2);
  assert.match(r.body.unmatched[0].reason, /2 гравці/);
});

test('after a wipe thousands of former players are really removed', async () => {
  const r = await run({ staff: true, headers: me, old: Array.from({ length: 2300 }, (_, i) => `old${i}`), members: [{ id: '1', nick: 'UKR | a' }] });
  assert.equal(r.body.ok, true);
  assert.deepEqual(r.db.players.map((p) => p.discord_id), ['1']);
});

test('a server with more than 1000 members is read to the end', async () => {
  const r = await run({ members: Array.from({ length: 2500 }, (_, i) => ({ id: String(i + 1), nick: i === 2400 ? 'UKR | x' : 'x', roles: i === 2400 ? ['r1'] : [] })) });
  assert.equal(country(r, '2401'), 'UKR');
});

test('strangers get no names and no roles', async () => {
  const members = [{ id: '1', nick: 'Секретний нік', name: 'secret' }];
  assert.deepEqual((await run({ members })).body, { ok: true });
  assert.deepEqual((await run({ members, headers: me, staff: false })).body, { ok: true });
  assert.deepEqual((await run({ members, startedAt: new Date().toISOString() })).body, { ok: true });
});

test('a wrong token does not remove the players and is explained', async () => {
  const r = await run({ staff: true, headers: me, old: ['1', '2'], discordStatus: 401 });
  assert.equal(r.status, 500);
  assert.match(r.body.error, /токен/);
  assert.equal(r.db.players.length, 2);
});
