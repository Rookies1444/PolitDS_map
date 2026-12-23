// Editing for admins and curators.
// With Supabase: writes go to the database (Row Level Security decides who may write) and the
// database keeps the change log. Without Supabase: demo mode, edits are kept in this browser only.
import { supabase, finishSignIn, pauseRealtime } from './state.js';
import { toEntry, wholeGroups, ROLES } from './log.js';
import { PAGE, rememberReturn } from './page.js';

const KEY = 'politds-local-edits-v1';

// Hand-drawn regions and reshaped districts of the starting map (state.json); demo edits start from them
let BASE = { custom: [], shapes: {} };
export function setBase(state) {
  BASE = { custom: state.custom ?? [], shapes: state.shapes ?? {} };
}
const fromBase = (raw) => ({
  ...raw,
  custom: raw.custom ?? JSON.parse(JSON.stringify(BASE.custom)),
  shapes: raw.shapes ?? JSON.parse(JSON.stringify(BASE.shapes)),
});

function read() {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY));
    if (raw && raw.sectors && raw.countries && raw.log) return fromBase({ fronts: [], staff: [], ...raw });
  } catch {}
  return fromBase({ sectors: {}, countries: {}, log: [], fronts: [], staff: [] });
}

function logLocal(d, entry) {
  d.log.unshift({ id: Date.now() + Math.random(), at: new Date().toISOString(), ...entry });
  d.log = d.log.slice(0, 300);
}

function markUndone(d, id) {
  const orig = d.log.find((e) => e.id === id);
  if (orig) { orig.undone = true; orig.undo = null; }
}

function write(data) {
  try {
    localStorage.setItem(KEY, JSON.stringify(data));
  } catch (e) {
    throw new Error('Не вдалося зберегти в браузері: ' + e.message);
  }
}

export function localEdits() {
  return read();
}

export const isDemo = () => !supabase;

/** Calls a function of the database (supabase/security.sql) and turns a failure into an understandable error. */
async function call(fn, args) {
  const { data, error } = await supabase.rpc(fn, args);
  if (error?.code === 'PGRST202') throw new Error('База ще не оновлена: виконай supabase/security.sql у Supabase → SQL Editor.');
  if (error) throw error;
  return data;
}

/** Row Level Security skips rows a person may not change without any error: check that something really changed. */
function mustChange({ data, error }) {
  if (error) throw error;
  if (!data?.length) throw new Error('База не прийняла зміну: немає прав або запису вже немає. Онови сторінку.');
}

export const isAdminRole = (role) => role === 'admin' || role === 'owner';

/** Who is signed in and with which role. */
export async function whoAmI() {
  if (!supabase) return { demo: true, role: 'admin', name: 'demo' };
  const problem = await finishSignIn(); // a sign-in that Discord has just sent back
  const { data } = await supabase.auth.getSession();
  const user = data?.session?.user;
  if (!user) return { signedIn: false, problem };
  // only for showing it on the page; the database finds out by itself who is asking
  const discordId = user.identities?.find((i) => i.provider === 'discord')?.id ?? user.user_metadata?.provider_id;
  const { data: role, error } = await supabase.rpc('staff_role');
  if (error) throw error;
  return {
    signedIn: true,
    role: role ?? null,
    name: user.user_metadata?.full_name ?? user.email,
    avatar: user.user_metadata?.avatar_url,
    discordId,
  };
}

/** Calls back whenever someone signs in or out (also right after coming back from Discord). */
export function onAuthChange(cb) {
  if (!supabase) return () => {};
  const { data } = supabase.auth.onAuthStateChange((event) => {
    if (['SIGNED_IN', 'SIGNED_OUT', 'TOKEN_REFRESHED', 'USER_UPDATED'].includes(event)) setTimeout(cb, 0);
  });
  return () => data.subscription.unsubscribe();
}

export async function signIn() {
  rememberReturn(PAGE); // «?admin» below stands for both pages, so that Supabase needs one allowed address only
  const { error } = await supabase.auth.signInWithOAuth({ provider: 'discord', // Discord drops the «#admin» part of the address, so say «come back to the admin panel» in the query instead
    options: { redirectTo: window.location.origin + window.location.pathname + '?admin' } });
  if (error) throw error;
}

export async function signOut() {
  await supabase.auth.signOut();
}

/**
 * changes: [{ sid, owner, controller, prev: { owner, controller } }]
 */
export async function updateSectors(changes, who = 'demo', opts = {}) {
  if (!changes.length) return;
  if (!supabase) {
    const d = read();
    for (const c of changes) {
      const piece = d.custom.find((x) => String(x.id) === String(c.sid));
      if (piece) { piece.owner = c.owner; piece.controller = c.controller; }
      else d.sectors[c.sid] = { ...d.sectors[c.sid], owner: c.owner, controller: c.controller, ...(c.orig ? { orig: c.orig } : {}) };
    }
    d.log.unshift({
      id: Date.now() + Math.random(), at: new Date().toISOString(), who, kind: 'sectors', count: changes.length,
      text: (opts.undoOf ? 'Скасування: ' : '') + summarize(changes),
      codes: [...new Set(changes.flatMap((c) => [c.owner, c.controller, c.prev?.owner, c.prev?.controller]).filter(Boolean))],
      undo: opts.undoOf ? null : changes.map((c) => ({ sid: c.sid, ...c.prev, was: { owner: c.owner, controller: c.controller }, orig: c.orig })),
    });
    if (opts.undoOf) {
      const orig = d.log.find((e) => e.id === opts.undoOf);
      if (orig) { orig.undone = true; orig.undo = null; }
    }
    d.log = d.log.slice(0, 300);
    write(d);
    return;
  }
  // one step in the database: all districts or none, however many there are
  const groups = {};
  for (const c of changes) (groups[`${c.owner}|${c.controller}`] ??= []).push(String(c.sid));
  await call('move_districts', { moves: Object.entries(groups).map(([k, sids]) => {
    const [owner, controller] = k.split('|');
    return { owner, controller, sids };
  }) });
}

/** Saves an alliance (create or edit): { id, name_uk, name_en, color, members: [codes] }. */
export async function saveAlliance(a, allAlliances, who = 'demo') {
  if (!supabase) {
    const d = read();
    const list = d.alliances ?? allAlliances.map((x) => ({ ...x }));
    const i = list.findIndex((x) => x.id === a.id);
    if (i >= 0) list[i] = a; else list.push(a);
    d.alliances = list;
    d.log.unshift({ id: Date.now() + Math.random(), at: new Date().toISOString(), who, kind: 'alliance',
      text: `Альянс «${a.name_uk}»: ${a.members.length} країн(и)` });
    write(d);
    return;
  }
  await call('save_alliance', { a: { id: a.id, name_uk: a.name_uk, name_en: a.name_en, color: a.color, members: a.members } });
}

export async function deleteAlliance(id, allAlliances, who = 'demo') {
  if (!supabase) {
    const d = read();
    d.alliances = (d.alliances ?? allAlliances.map((x) => ({ ...x }))).filter((x) => x.id !== id);
    d.log.unshift({ id: Date.now() + Math.random(), at: new Date().toISOString(), who, kind: 'alliance', text: `Альянс ${id} видалено` });
    write(d);
    return;
  }
  mustChange(await supabase.from('alliances').delete().eq('id', id).select('id'));
}

/** Creates a country (for example a breakaway republic) and, if given, hands it the picked districts. */
export async function createCountry(country, changes, who = 'demo') {
  await updateCountry(country.code, country, who);
  if (changes?.length) await updateSectors(changes, who);
}

/** Makes each of `codes` a vassal (puppet) of `overlord`, or frees them when overlord is null. */
export async function setOverlord(codes, overlord, who = 'demo') {
  for (const code of codes) await updateCountry(code, { overlord }, who);
}

export async function updateCountry(code, patch, who = 'demo') {
  if (!supabase) {
    const d = read();
    d.countries[code] = { ...(d.countries[code] ?? {}), ...patch };
    d.log.unshift({ at: new Date().toISOString(), who, kind: 'country', text: `${code}: ${Object.keys(patch).join(', ')}` });
    write(d);
    return;
  }
  const { label, ...columns } = patch; // label is stored as label_lng / label_lat in the database
  // An upsert would be checked as a whole new row (name required) even for a country that exists,
  // so change an existing country with an update and only make a new one with an insert.
  const { data: changed, error } = await supabase.from('countries').update(columns).eq('code', code).select('code');
  if (error) throw error;
  if (changed.length) return;
  if (!columns.name_uk && !columns.name_en) {
    throw new Error(`Країни ${code} вже немає в базі (можливо, її видалив вайп). Онови сторінку.`);
  }
  const { error: insertError } = await supabase.from('countries').insert({ code, ...columns });
  if (insertError) throw insertError;
}

/** The change log, newest first: { rows, more }. before: the id of the last line that is already shown. */
export async function loadLog(before = null) {
  if (!supabase) return { rows: read().log, more: false };
  return wholeGroups(async (id) => (await call('staff_log', { max_rows: 1000, before_id: id })).map(toEntry), before);
}

export async function undo(entry, who) {
  if (!entry.undo) return;
  if (entry.kind === 'countries') {
    await updateCountry(entry.undo.code, entry.undo.patch, who);
    return;
  }
  if (entry.kind === 'drawing') {
    await call('undo_drawing', { log_id: entry.undo });
    return;
  }
  if (entry.kind === 'front') {
    await deleteFront(entry.undo, who, { undoOf: entry.id });
    return;
  }
  if (entry.kind === 'custom') {
    await deleteCustom(entry.undo, who, { undoOf: entry.id });
    return;
  }
  if (entry.kind === 'draw') {
    const d = read();
    const u = entry.undo;
    d.custom = d.custom.filter((c) => c.id !== u.newId);
    for (const [sid, prev] of Object.entries(u.prevShapes)) {
      if (prev === null) delete d.shapes[sid]; else d.shapes[sid] = prev;
    }
    for (const [id, prev] of Object.entries(u.prevCustom)) {
      d.custom = d.custom.filter((c) => c.id !== id);
      if (prev) d.custom.push(prev);
    }
    d.log.unshift({ id: Date.now() + Math.random(), at: new Date().toISOString(), who, kind: 'undo',
      text: 'Скасування: ' + entry.text });
    const orig = d.log.find((e) => e.id === entry.id);
    if (orig) { orig.undone = true; orig.undo = null; }
    write(d);
    return;
  }
  await updateSectors(entry.undo.map((u) => ({ ...u, prev: { owner: u.owner, controller: u.controller } })), who,
    { undoOf: entry.id });
}

/**
 * Saves a drawing: a new region plus the new shapes of the districts it cut.
 * edit: { name, owner, controller, geometry, changes: [{ key, kind, geometry | null, meta }] }
 */
export async function applyDraw(edit, who = 'demo') {
  const label = `${edit.name}: → ${edit.owner}${edit.controller !== edit.owner ? `, контроль ${edit.controller}` : ''}` +
    ` (змінено районів: ${edit.changes.length})`;
  if (!supabase) {
    const d = read();
    const newId = 'c' + Date.now();
    const prevShapes = {}, prevCustom = {};
    d.custom.push({ id: newId, name: edit.name, geometry: edit.geometry, owner: edit.owner, controller: edit.controller });
    for (const ch of edit.changes) {
      if (ch.kind === 'custom') {
        const old = d.custom.find((c) => c.id === ch.key);
        prevCustom[ch.key] = old ? JSON.parse(JSON.stringify(old)) : null;
        d.custom = d.custom.filter((c) => c.id !== ch.key);
        if (ch.geometry && old) d.custom.push({ ...old, geometry: ch.geometry });
      } else {
        prevShapes[ch.key] = d.shapes[ch.key] ? d.shapes[ch.key] : null;
        d.shapes[ch.key] = { ...ch.meta, geometry: ch.geometry };
      }
    }
    d.log.unshift({ id: Date.now() + Math.random(), at: new Date().toISOString(), who, kind: 'draw', text: label,
      undo: { newId, prevShapes, prevCustom } });
    d.log = d.log.slice(0, 300);
    write(d);
    return;
  }
  // one step in the database: the region and all cut districts, or nothing
  await call('save_drawing', { edit: {
    name: edit.name, owner: edit.owner, controller: edit.controller, geometry: edit.geometry,
    changes: edit.changes.map(({ key, kind, geometry }) => ({ key, kind, geometry })),
  } });
}

/**
 * Saves «ordinary districts back» (see App restoreFor): the cut districts get their whole shape and owner back,
 * the hand-drawn regions over them shrink or go.
 */
export async function restoreDistricts(plan, who = 'demo') {
  if (!supabase) {
    const d = read();
    for (const x of plan.sectors) delete d.shapes[x.sid];
    for (const ch of plan.custom) {
      const old = d.custom.find((c) => c.id === ch.id);
      d.custom = d.custom.filter((c) => c.id !== ch.id);
      if (ch.geometry && old) d.custom.push({ ...old, geometry: ch.geometry });
    }
    write(d);
    await updateSectors(plan.sectors.map(({ sid, owner, controller, prev, orig }) => ({ sid, owner, controller, prev, orig })), who);
    return;
  }
  // one step in the database; the whole map is saved first (Журнал → Збережені карти)
  await call('restore_districts', { plan: {
    custom: plan.custom.map(({ id, geometry }) => ({ id: String(id), geometry })),
    sectors: plan.sectors.map(({ sid, owner, controller }) => ({ sid, owner, controller })),
  } });
}

/** Hand-drawn territory: a polygon that belongs to `owner` and is held by `controller`. */
export async function addCustom(piece, who = 'demo') {
  if (!supabase) {
    const d = read();
    const id = 'c' + Date.now();
    d.custom.push({ id, ...piece });
    d.log.unshift({ id: Date.now() + Math.random(), at: new Date().toISOString(), who, kind: 'custom',
      text: `Намальована територія → ${piece.owner}${piece.controller !== piece.owner ? `, контроль ${piece.controller}` : ''}`,
      undo: id });
    write(d);
    return;
  }
  const { error } = await supabase.from('custom_sectors').insert({
    geometry: piece.geometry, owner: piece.owner, controller: piece.controller, note: piece.note ?? null,
  });
  if (error) throw error;
}

export async function deleteCustom(id, who = 'demo', opts = {}) {
  if (!supabase) {
    const d = read();
    d.custom = d.custom.filter((c) => c.id !== id);
    d.log.unshift({ id: Date.now() + Math.random(), at: new Date().toISOString(), who, kind: 'custom-delete',
      text: (opts.undoOf ? 'Скасування: ' : '') + 'намальовану територію видалено' });
    if (opts.undoOf) {
      const orig = d.log.find((e) => e.id === opts.undoOf);
      if (orig) { orig.undone = true; orig.undo = null; }
    }
    write(d);
    return;
  }
  const { error } = await supabase.from('custom_sectors').delete().eq('id', id);
  if (error) throw error;
}

// ---------- Front lines ----------

/** front: { id?, war_name, color, geometry (LineString) }. Without id a new line is added. */
export async function saveFront(front, who = 'demo') {
  const text = `Лінія фронту «${front.war_name || 'без назви'}» ${front.id ? 'змінена' : 'додана'}`;
  if (!supabase) {
    const d = read();
    if (front.id) {
      d.fronts = d.fronts.map((f) => (f.id === front.id ? { ...f, ...front } : f));
      logLocal(d, { who, kind: 'front-edit', text });
    } else {
      const id = 'f' + Date.now();
      d.fronts.push({ ...front, id });
      logLocal(d, { who, kind: 'front', text, undo: id });
    }
    write(d);
    return;
  }
  const row = { war_name: front.war_name, color: front.color, geometry: front.geometry };
  mustChange(front.id
    ? await supabase.from('front_lines').update(row).eq('id', front.id).select('id')
    : await supabase.from('front_lines').insert(row).select('id'));
}

export async function deleteFront(id, who = 'demo', opts = {}) {
  if (!supabase) {
    const d = read();
    const f = d.fronts.find((x) => x.id === id);
    d.fronts = d.fronts.filter((x) => x.id !== id);
    logLocal(d, { who, kind: 'front-delete',
      text: `${opts.undoOf ? 'Скасування: ' : ''}лінію фронту «${f?.war_name || 'без назви'}» видалено` });
    if (opts.undoOf) markUndone(d, opts.undoOf);
    write(d);
    return;
  }
  mustChange(await supabase.from('front_lines').delete().eq('id', id).select('id'));
}

// ---------- People: curators and admins ----------

export async function loadStaff() {
  if (!supabase) return read().staff;
  const { data, error } = await supabase.from('staff').select('discord_id, role, note').order('role');
  if (error) throw error;
  return data;
}

/** person: { discord_id, role: 'curator' | 'admin' | 'owner', note } */
export async function saveStaff(person, who = 'demo') {
  const discord_id = String(person.discord_id).trim();
  if (!/^\d{15,21}$/.test(discord_id)) throw new Error('Discord ID - це число з 17-19 цифр (ПКМ по людині → «Копіювати ID»).');
  const row = { discord_id, role: person.role, note: person.note?.trim() || null };
  if (!supabase) {
    const d = read();
    d.staff = [...d.staff.filter((x) => x.discord_id !== discord_id), row];
    logLocal(d, { who, kind: 'staff', text: `${row.note || discord_id}: роль ${ROLES[row.role]}` });
    write(d);
    return;
  }
  const { error } = await supabase.from('staff').upsert(row);
  if (error) throw error;
}

export async function removeStaff(discordId, who = 'demo') {
  if (!supabase) {
    const d = read();
    const p = d.staff.find((x) => x.discord_id === discordId);
    d.staff = d.staff.filter((x) => x.discord_id !== discordId);
    logLocal(d, { who, kind: 'staff', text: `${p?.note || discordId}: роль знято` });
    write(d);
    return;
  }
  mustChange(await supabase.from('staff').delete().eq('discord_id', discordId).select('discord_id'));
}

/** Everything the owner's page shows, see owner_overview() in supabase/security.sql. */
export async function ownerOverview() {
  if (supabase) {
    const o = await call('owner_overview');
    return { ...o, events: o.events.map(toEntry) };
  }
  const { staff, log } = read();
  const day = (t) => new Date(t).toLocaleDateString('sv-SE'); // YYYY-MM-DD
  return {
    demo: true, has_owner: true, former: [], events: log.filter((e) => e.kind === 'staff').slice(0, 15),
    staff: staff.map((p) => ({ ...p, week: 0, month: 0 })),
    days: Array.from({ length: 30 }, (_, i) => {
      const d = day(Date.now() - (29 - i) * 864e5);
      const n = log.filter((e) => day(e.at) === d).length;
      return { day: d, actions: n, people: n ? 1 : 0 };
    }),
    map: null, wipe: null, snapshots: null, db_bytes: null,
  };
}

// ---------- Discord bot (players from nicknames) ----------
/** What the bot found the last time it read the server; null before its first run or in demo mode. */
export async function loadBotStatus() {
  if (!supabase) return null;
  const { data, error } = await supabase.from('bot_status').select('*').eq('id', 1).maybeSingle();
  if (error) throw error;
  return data;
}

/** All players the bot knows, with their country. */
export async function loadPlayers() {
  if (!supabase) return [];
  const { data, error } = await supabase.from('players').select('discord_id, display_name, avatar_url, country_code, confirmed').order('country_code');
  if (error) throw error;
  return data;
}

/** Asks the bot to read the server right now instead of waiting for the next 10-minute run. */
export async function runBotSync() {
  if (!supabase) throw new Error('Бот працює лише з підключеною базою.');
  const { data, error } = await supabase.functions.invoke('discord-sync', { body: {} });
  if (error) {
    const body = await error.context?.json?.().catch(() => null);
    throw new Error(body?.error || error.message);
  }
  return data;
}

// ---------- First fill of an empty database ----------

/**
 * How full the connected database is compared with the starting map (seed_meta.json).
 * Returns null without Supabase, else { complete, have: {...}, want: {...} }.
 */
export async function seedStatus() {
  if (!supabase) return null;
  const want = await fetch(`${import.meta.env.BASE_URL}data/seed_meta.json`).then((r) => r.json());
  const tables = { countries: 'countries', regions: 'regions', sectors: 'sectors', alliances: 'alliances', custom: 'custom_sectors', shapes: 'sector_shapes' };
  const have = {};
  await Promise.all(Object.entries(tables).map(async ([k, t]) => {
    const { count, error } = await supabase.from(t).select('*', { count: 'exact', head: true });
    if (error) throw error;
    have[k] = count ?? 0;
  }));
  // more rows than at the start is fine (new countries, drawn regions); fewer means the fill stopped half-way
  const complete = Object.keys(want).every((k) => have[k] >= want[k]);
  return { complete, have, want };
}

/**
 * Sends the starting map (state.json + seed_sectors.json, the same data as seed.sql) to the database in
 * batches through the admin-only admin_seed() function. Safe to run again: existing rows are kept.
 * onProgress(text, done, total) reports where it is.
 */
export async function seedDatabase(onProgress = () => {}) {
  pauseRealtime(true);
  try {
    return await seedAll(onProgress);
  } finally {
    pauseRealtime(false);
  }
}

async function seedAll(onProgress) {
  const base = import.meta.env.BASE_URL;
  const [state, sectors] = await Promise.all([
    fetch(`${base}data/state.json`).then((r) => r.json()),
    fetch(`${base}data/seed_sectors.json`).then((r) => r.json()),
  ]);
  const countries = state.countries.map((c) => ({
    code: c.code, iso2: c.iso2 ?? null, name_uk: c.name_uk, name_en: c.name_en, color: c.color, flag_url: c.flag_url ?? null,
    population: c.population ?? null, gdp_musd: c.gdp_musd ?? null, avg_salary: c.avg_salary ?? null, avg_tax: c.avg_tax ?? null,
    label_lng: c.label?.[0] ?? null, label_lat: c.label?.[1] ?? null,
  }));
  const regionCode = {};
  for (const [, rid, , iso] of sectors) if (rid && !regionCode[rid]) regionCode[rid] = iso;
  const regions = Object.entries(state.regions ?? {}).map(([rid, name]) => ({ rid, code: regionCode[rid] ?? null, name }));
  const alliances = (state.alliances ?? []).map(({ id, name_uk, name_en, color }) => ({ id, name_uk, name_en, color }));
  const members = (state.alliances ?? []).flatMap((a) => a.members.map((m) => ({ alliance_id: a.id, country_code: m })));
  const custom = (state.custom ?? []).map((c) => ({ name: c.name, owner: c.owner, controller: c.controller, geometry: c.geometry }));
  const shapes = Object.entries(state.shapes ?? {}).map(([sid, sh]) => ({ sid, geometry: sh.geometry }));
  const overlords = state.countries.filter((c) => c.overlord).map((c) => ({ code: c.code, overlord: c.overlord }));

  const steps = [
    ['countries', countries, 500, 'Країни'], ['overlords', overlords, 500, 'Сюзерени'], ['regions', regions, 1000, 'Області'],
    ['sectors', sectors, 1000, 'Райони'], ['alliances', alliances, 100, 'Альянси'], ['alliance_members', members, 1000, 'Члени альянсів'],
    ['custom', custom, 25, 'Намальовані регіони'], ['shapes', shapes, 25, 'Обрізані райони'],
  ];
  const total = steps.reduce((n, [, rows]) => n + rows.length, 0);
  let done = 0;
  const skipped = [];
  let failures = 0;
  const send = async (kind, rows) => {
    const { error } = await supabase.rpc('admin_seed', { kind, rows });
    if (error) {
      if (++failures > 60) throw new Error(`немає зв'язку з базою (${error.message}). Перевір інтернет або вимкни VPN`);
      throw error;
    }
  };
  // A batch that fails (a dropped connection, or a firewall that dislikes some text in it) is split in
  // halves until the bad row is found; a single bad district is retried with plain quotes, then skipped.
  const sendSafely = async (kind, rows) => {
    for (let attempt = 0; attempt < 2; attempt++) {
      try { await send(kind, rows); return; } catch (e) {
        if (failures > 60) throw e;
        if (attempt === 0) await new Promise((r) => setTimeout(r, 1200));
        else if (rows.length === 1) {
          const row = JSON.parse(JSON.stringify(rows[0]).replace(/'/g, '\u2019'));
          try { await send(kind, [row]); return; } catch { skipped.push({ kind, row: rows[0], error: e.message }); return; }
        }
      }
    }
    const mid = Math.ceil(rows.length / 2);
    await sendSafely(kind, rows.slice(0, mid));
    await sendSafely(kind, rows.slice(mid));
  };
  for (const [kind, rows, size, label] of steps) {
    for (let i = 0; i < rows.length; i += size) {
      onProgress(label, done, total);
      await sendSafely(kind, rows.slice(i, i + size));
      done += Math.min(size, rows.length - i);
    }
  }
  if (skipped.length) console.warn('Not written to the database:', skipped);
  onProgress('Готово', total, total);
  return { countries: countries.length, sectors: sectors.length, skipped: skipped.length };
}

// ---------- New wipe / saved maps ----------

/** What the database answers about the wipe password, in words. null = all right. */
export function passwordProblem(r) {
  switch (r?.error) {
    case undefined: return null;
    case 'unset': return 'Спершу задай пароль вайпу.';
    case 'length': return 'Пароль: від 8 символів і не довше 36 кириличних або 72 латинських.';
    case 'locked': return `Забагато неправильних спроб. Спробуй через ${r.minutes} хв.`;
    default: return `Неправильний пароль. Залишилось спроб: ${r.left}.`;
  }
}

/**
 * Puts the map back to the start of a wipe, in one step in the database: it checks the password, saves the current
 * map (restoreSnapshot brings it back), then resets everything. If anything fails, nothing changes.
 * resetCountries: also remove countries made during the season and reset vassals.
 */
export async function wipeMap({ password, resetCountries }) {
  if (!supabase) throw new Error('Новий вайп працює лише з підключеною базою.');
  const res = await fetch(`${import.meta.env.BASE_URL}data/state.json`);
  if (!res.ok) throw new Error('Не вдалося завантажити стартову карту. Перевір інтернет.');
  const state = await res.json();
  pauseRealtime(true);
  try {
    const r = await call('start_wipe', { password, reset_countries: !!resetCountries, start: {
      sectors: state.overrides.map((o) => [o.sid, o.owner, o.controller]),
      overlords: state.countries.filter((c) => c.overlord).map((c) => ({ code: c.code, overlord: c.overlord })),
      codes: state.countries.map((c) => c.code),
      custom: (state.custom ?? []).map((c) => ({ name: c.name, owner: c.owner, controller: c.controller, geometry: c.geometry })),
      shapes: Object.entries(state.shapes ?? {}).map(([sid, sh]) => ({ sid, geometry: sh.geometry })),
    } });
    const problem = passwordProblem(r);
    if (problem) throw new Error(problem);
    return r;
  } finally {
    pauseRealtime(false);
  }
}

export const wipePasswordSet = () => call('wipe_password_set');

export async function setWipePassword(password, old) {
  const problem = passwordProblem(await call('set_wipe_password', { new_password: password, old_password: old || null }));
  if (problem) throw new Error(problem);
}

/** Saved maps (made before every wipe and every restore), newest first. */
export async function loadSnapshots() {
  if (!supabase) return [];
  const { data, error } = await supabase.from('snapshots').select('id, created_at, note').order('id', { ascending: false }).limit(20);
  if (error) throw error;
  return data;
}

export async function restoreSnapshot(id) {
  pauseRealtime(true);
  try {
    const { error } = await supabase.rpc('admin_restore', { snapshot_id: id });
    if (error) throw error;
  } finally {
    pauseRealtime(false);
  }
}

// ---------- Flags ----------

/** Shrinks a picture to flag size (at most 240x160) and returns it as PNG. */
async function shrinkImage(file) {
  if (!file.type.startsWith('image/')) throw new Error('Це не картинка.');
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error('Не вдалося відкрити картинку.'));
      i.src = url;
    });
    const w0 = img.naturalWidth || 240, h0 = img.naturalHeight || 160;
    const k = Math.min(1, 240 / w0, 160 / h0);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(w0 * k));
    canvas.height = Math.max(1, Math.round(h0 * k));
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Uploads a flag picture and returns its address for countries.flag_url. */
export async function uploadFlag(code, file) {
  const canvas = await shrinkImage(file);
  if (!supabase) return canvas.toDataURL('image/png'); // demo: kept inside the browser's saved edits
  const blob = await new Promise((r) => canvas.toBlob(r, 'image/png'));
  const path = `${code}-${Date.now()}.png`;
  const { error } = await supabase.storage.from('flags').upload(path, blob, { contentType: 'image/png', upsert: true });
  if (error) throw error;
  return supabase.storage.from('flags').getPublicUrl(path).data.publicUrl;
}

export function exportLocal() {
  const blob = new Blob([JSON.stringify(read(), null, 1)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'politds-edits.json';
  a.click();
}

export function clearLocal() {
  write({ sectors: {}, countries: {}, log: [], fronts: [], staff: [] });
}

function summarize(changes) {
  const by = {};
  for (const c of changes) {
    const k = c.owner === c.controller ? `→ ${c.owner}` : `${c.owner}, контроль ${c.controller}`;
    by[k] = (by[k] ?? 0) + 1;
  }
  return Object.entries(by).map(([k, n]) => `${n} р-н(ів) ${k}`).join('; ');
}
