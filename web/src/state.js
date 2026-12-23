// Loads the game state: countries, sectors whose owner/controller changed since the wipe, alliances.
// With Supabase configured it reads the database; otherwise it uses the offline starting state
// plus any edits made in this browser in demo mode (see api.js).
import { createClient } from '@supabase/supabase-js';
import { localEdits, setBase } from './api.js';

const url = import.meta.env.VITE_SUPABASE_URL;
const key = import.meta.env.VITE_SUPABASE_ANON_KEY;
export const supabase = url && key
  ? createClient(url, key, { auth: { flowType: 'pkce', detectSessionInUrl: false, persistSession: true, autoRefreshToken: true } })
  : null;

/**
 * Finishes a Discord sign-in when Discord/Supabase sent the browser back to this page: reads the code (or the
 * tokens, or the error) from the address, stores the session and cleans the address. Runs once per page load.
 * Returns an error text if the sign-in failed, so the admin panel can show it.
 */
let finishing = null;
export function finishSignIn() {
  if (!supabase) return Promise.resolve(null);
  finishing ??= (async () => {
    const q = new URLSearchParams(window.location.search);
    const h = new URLSearchParams(window.location.hash.replace(/^#/, ''));
    const err = q.get('error_description') || h.get('error_description') || q.get('error') || h.get('error');
    let problem = err ? decodeURIComponent(err.replace(/\+/g, ' ')) : null;
    try {
      if (q.get('code')) {
        const { error } = await supabase.auth.exchangeCodeForSession(q.get('code'));
        if (error) problem = error.message;
      } else if (h.get('access_token') && h.get('refresh_token')) {
        const { error } = await supabase.auth.setSession({ access_token: h.get('access_token'), refresh_token: h.get('refresh_token') });
        if (error) problem = error.message;
      }
    } catch (e) {
      problem = e.message ?? String(e);
    }
    if (q.get('code') || err || h.get('access_token') || q.has('admin')) {
      // drop the one-time code / tokens from the address bar, stay in the admin panel
      const admin = window.location.hash === '#admin' || q.has('admin');
      const clean = window.location.pathname + (admin ? '#admin' : '');
      window.history.replaceState(null, '', clean);
    }
    if (problem) console.warn('Discord sign-in failed:', problem);
    return problem;
  })();
  return finishing;
}

const countsPromise = fetch(`${import.meta.env.BASE_URL}data/counts.json`).then((r) => r.json()).catch(() => null);

/** Supabase returns at most 1000 rows per request: read a whole table page by page. */
async function all(make, ...order) {
  const rows = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await order.reduce((q, o) => q.order(o), make()).range(from, from + 999);
    if (error) return { data: null, error };
    rows.push(...data);
    if (data.length < 1000) return { data: rows, error: null };
  }
}

async function offlineState(counts, withLocalEdits = true) {
  const res = await fetch(`${import.meta.env.BASE_URL}data/state.json`);
  const base = normalize(await res.json());
  setBase(base);
  return { ...(withLocalEdits ? applyLocal(base) : base), counts };
}

// The last map that was read is kept in the browser: without a connection (or when the database is down) the site
// shows it, with a note since when it is.
const LAST = 'https://politds.state/last';
export async function keepState(state) {
  try {
    const store = await caches.open('politds-state');
    await store.put(LAST, new Response(JSON.stringify({ at: new Date().toISOString(), state })));
  } catch { /* private mode: no copy */ }
}
export async function lastState() {
  try {
    const hit = await (await caches.open('politds-state')).match(LAST);
    const { at, state } = await hit.json();
    return { ...state, offlineSince: at };
  } catch { return null; }
}

const WAIT_MS = 15000; // a phone with one bar of signal can wait for an answer for minutes

export async function loadState() {
  finishSignIn(); // also on the map page: keep a sign-in that came back here
  const counts = await countsPromise;
  if (!supabase) {
    try { const s = await offlineState(counts); keepState(s); return s; } catch (e) {
      const last = await lastState();
      if (last) return last;
      throw e;
    }
  }
  let timer;
  const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('База довго не відповідає. Перевір інтернет.')), WAIT_MS); });
  try {
    const state = await Promise.race([readDatabase(counts), late]);
    if (!state.emptyDatabase) keepState(state);
    return state;
  } catch (e) {
    const last = await lastState();
    if (last) { console.warn('The database is not available, showing the last map', e); return last; }
    throw e;
  } finally { clearTimeout(timer); }
}

async function readDatabase(counts) {
  const [countries, overrides, alliances, members, regions, players, custom, shapes, fronts] = await Promise.all([
    all(() => supabase.from('countries').select('*'), 'code'),
    all(() => supabase.from('sector_overrides').select('sid, owner, controller, orig'), 'sid'),
    all(() => supabase.from('alliances').select('*'), 'id'),
    all(() => supabase.from('alliance_members').select('alliance_id, country_code'), 'alliance_id', 'country_code'),
    all(() => supabase.from('regions').select('rid, name'), 'rid'),
    all(() => supabase.from('players').select('discord_id, display_name, avatar_url, country_code').eq('confirmed', true), 'discord_id'),
    all(() => supabase.from('custom_sectors').select('id, name, geometry, owner, controller, note'), 'id'),
    all(() => supabase.from('sector_shapes').select('sid, geometry, sectors(name, rid, orig_owner)'), 'sid'),
    all(() => supabase.from('front_lines').select('id, war_name, color, geometry'), 'id'),
  ]);
  for (const r of [countries, overrides, alliances, members, regions, players, custom, shapes, fronts]) if (r.error) throw r.error;
  // A new, still empty database: show the starting map until an admin fills it («Заповнити базу»)
  if (!countries.data.length) return { ...(await offlineState(counts, false)), emptyDatabase: true };
  const playerByCode = Object.fromEntries(players.data.map((p) => [p.country_code, p]));
  return normalize({
    counts,
    countries: countries.data.map((c) => ({
      ...c,
      label: c.label_lng != null ? [c.label_lng, c.label_lat] : null,
      player: playerByCode[c.code] ?? null,
      is_npc: !playerByCode[c.code],
    })),
    overrides: overrides.data,
    alliances: alliances.data.map((a) => ({
      ...a,
      members: members.data.filter((m) => m.alliance_id === a.id).map((m) => m.country_code),
    })),
    regions: Object.fromEntries(regions.data.map((r) => [r.rid, r.name])),
    custom: custom.data.map((c) => ({ ...c, id: `c${c.id}` })),
    fronts: fronts.data,
    shapes: Object.fromEntries(shapes.data.map((x) => [x.sid, {
      geometry: x.geometry, name: x.sectors?.name, rid: x.sectors?.rid, iso: x.sectors?.orig_owner,
    }])),
  });
}

function normalize(raw) {
  const countries = Object.fromEntries(raw.countries.map((c) => [c.code, c]));
  return { custom: [], shapes: {}, fronts: [], ...raw, countries };
}

function applyLocal(state) {
  const edits = localEdits();
  const overrides = Object.fromEntries(state.overrides.map((o) => [o.sid, o]));
  for (const [sid, o] of Object.entries(edits.sectors)) overrides[sid] = { sid, ...o };
  const countries = { ...state.countries };
  for (const [code, patch] of Object.entries(edits.countries)) {
    countries[code] = { ...(countries[code] ?? { code, name_uk: code, name_en: code, color: '#999999' }), ...patch };
  }
  return { ...state, countries, overrides: Object.values(overrides), custom: edits.custom, shapes: edits.shapes,
    alliances: edits.alliances ?? state.alliances, fronts: edits.fronts ?? [] };
}

/** Re-reads the state whenever an admin changes something (Supabase Realtime). */
let realtimePaused = false;
/** While the database is being filled, every inserted row would trigger a full reload: pause that. */
export function pauseRealtime(on) { realtimePaused = on; }

export function subscribe(onChangeNow) {
  if (!supabase) return () => {};
  // Many rows change at once (a whole region, a war): reload once, a moment after the last change
  let timer = null;
  let connected = false;
  const onChange = () => {
    if (realtimePaused) return;
    clearTimeout(timer);
    timer = setTimeout(onChangeNow, 1500);
  };
  const channel = supabase
    .channel('map-changes')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'sectors' }, onChange)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'countries' }, onChange)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'alliance_members' }, onChange)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'custom_sectors' }, onChange)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'sector_shapes' }, onChange)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'front_lines' }, onChange)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'alliances' }, onChange)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'players' }, onChange)
    .subscribe((status) => {
      // changes made while the connection was down are not sent again: read everything after it comes back
      if (status !== 'SUBSCRIBED') return;
      if (connected) onChange();
      connected = true;
    });
  // a phone puts the page to sleep, and a laptop its lid: catch up when the page is looked at again
  let hiddenAt = 0;
  const onVisible = () => {
    if (document.visibilityState === 'hidden') hiddenAt = Date.now();
    else if (hiddenAt && Date.now() - hiddenAt > 30_000) onChange();
  };
  document.addEventListener('visibilitychange', onVisible);
  window.addEventListener('online', onChange);
  return () => {
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', onVisible);
    window.removeEventListener('online', onChange);
    supabase.removeChannel(channel);
  };
}
