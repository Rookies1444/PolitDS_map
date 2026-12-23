// The change log: what a row says, how rows are grouped, filtered and undone. No network, no React: easy to test.

export const ROLES = { owner: 'власник', admin: 'адмін', curator: 'куратор' };
const role = (x) => ROLES[x] ?? ROLES.curator;

const changes = (n) => `${n} ${n % 10 === 1 && n % 100 !== 11 ? 'зміна' : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? 'зміни' : 'змін'}`;

/** One database row of change_log in words. */
export function describeRow(r) {
  const b = r.before ?? {}, a = r.after ?? {};
  const what = !r.before ? 'додано' : !r.after ? 'видалено' : 'змінено';
  switch (r.table_name) {
    case 'sectors': return `${a.name ?? b.name ?? r.row_key}: ${b.owner}/${b.controller} → ${a.owner}/${a.controller}`;
    case 'front_lines': return `Лінія фронту «${a.war_name ?? b.war_name ?? ''}» ${what}`;
    case 'staff': return r.after ? `${a.note || r.row_key}: роль ${role(a.role)}` : `${b.note || r.row_key}: роль знято`;
    case 'countries': return `Країна ${r.row_key} ${what}`;
    case 'alliances': return `Альянс «${a.name_uk ?? b.name_uk ?? r.row_key}» ${what}`;
    case 'alliance_members': return `${a.country_code ?? b.country_code} ${r.after ? 'вступає в альянс' : 'виходить з альянсу'} ${a.alliance_id ?? b.alliance_id}`;
    case 'custom_sectors': return `Регіон «${a.name ?? b.name ?? r.row_key}» ${what}`
      + (r.before && r.after && (b.owner !== a.owner || b.controller !== a.controller) ? `: ${b.owner}/${b.controller} → ${a.owner}/${a.controller}` : '');
    case 'sector_shapes': return `Межі району ${r.row_key} ${what}`;
    case 'drawing': return `Намальовано «${a.name ?? ''}»${a.owner ? `: ${a.owner}` : ''}${a.controller !== a.owner ? `, контроль ${a.controller}` : ''}`;
    case 'drawing-undo': return `Скасовано малюнок «${a.name ?? ''}»`;
    case 'restore-districts': return `Повернуто звичайні райони: ${a.districts ?? 0}`;
    case 'wipe': return { wipe: 'НОВИЙ ВАЙП', password: 'Змінено пароль вайпу' }[r.row_key] ?? 'Неправильний пароль вайпу';
    default: return `${r.table_name} ${r.row_key} ${what}`;
  }
}

/** A database row as the log shows it. */
export function toEntry(r) {
  const a = r.after ?? {};
  let undo = null;
  if (r.table_name === 'sectors' && r.before && r.after) {
    undo = [{ sid: r.row_key, owner: r.before.owner, controller: r.before.controller, was: { owner: a.owner, controller: a.controller }, orig: a.orig_owner }];
  } else if (r.table_name === 'custom_sectors' && r.before && r.after && (r.before.owner !== a.owner || r.before.controller !== a.controller)) {
    undo = [{ sid: `c${r.row_key}`, owner: r.before.owner, controller: r.before.controller, was: { owner: a.owner, controller: a.controller } }];
  } else if (r.table_name === 'countries' && r.before && r.after) {
    const { code, updated_at, ...patch } = r.before;
    void updated_at;
    undo = { code, patch };
  } else if (r.table_name === 'drawing' && !a.undone) {
    undo = r.id;
  }
  const codes = [r.before?.owner, r.before?.controller, a.owner, a.controller, a.country_code, r.before?.country_code,
    r.table_name === 'countries' ? r.row_key : null].filter(Boolean);
  const sids = { sectors: [r.row_key], custom_sectors: [`c${r.row_key}`], drawing: [`c${r.row_key}`] }[r.table_name] ?? []; // to show it on the map
  return {
    id: r.id, sids, at: r.created_at, who: r.actor_name ?? r.actor ?? 'система', kind: r.table_name, text: describeRow(r),
    codes: [...new Set(codes)], undo, undone: !!a.undone,
  };
}

/**
 * Changes made in one go (a whole region handed over, a war) arrive as many rows: show them as one line
 * that opens into the list, and only the newest groups until «показати ще».
 */
export function groupLog(rows) {
  const groups = [];
  for (const r of rows) {
    const g = groups[groups.length - 1];
    const last = g?.items[g.items.length - 1];
    const close = g && g.who === r.who && g.kind === r.kind && Math.abs(new Date(last.at) - new Date(r.at)) < 10_000;
    // the same district again (a change and, seconds later, its undoing) is another action
    const again = close && g.rows.has(r.sids?.[0]);
    if (close && !again) { g.items.push(r); g.rows.add(r.sids?.[0] ?? r.id); } else groups.push({ key: r.id, who: r.who, kind: r.kind, at: r.at, items: [r], rows: new Set([r.sids?.[0] ?? r.id]) });
  }
  return groups;
}

/**
 * Reads the log in pages until it has whole groups: a war of 3000 districts must not be cut in the middle, or
 * «undo all» would undo a part of it. page(beforeId) -> up to `size` entries, newest first.
 * Returns { rows, more }.
 */
export async function wholeGroups(page, before = null, size = 1000) {
  let rows = [];
  for (;;) {
    const next = await page(before);
    rows = rows.concat(next);
    if (next.length < size) return { rows, more: false };
    before = next[next.length - 1].id;
    const groups = groupLog(rows);
    if (groups.length > 1) return { rows: rows.slice(0, rows.length - groups[groups.length - 1].items.length), more: true };
  }
}

/** «сьогодні», «вчора» or the date: headings of the log. */
export function dayName(at, now = new Date()) {
  const d = new Date(at);
  const days = Math.round((new Date(now.getFullYear(), now.getMonth(), now.getDate()) - new Date(d.getFullYear(), d.getMonth(), d.getDate())) / 864e5);
  if (days === 0) return 'Сьогодні';
  if (days === 1) return 'Вчора';
  return d.toLocaleDateString('uk-UA', { day: 'numeric', month: 'long', ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}) });
}

/** «Mostyska, Stryi, Zolochiv і ще 6: UKR/UKR → GNR/GNR» for a group of district changes. */
export function groupTitle(g) {
  if (g.items.length === 1) return g.items[0].text;
  const parts = g.items.map((r) => { const i = r.text.lastIndexOf(': '); return i < 0 ? [r.text] : [r.text.slice(0, i), r.text.slice(i + 2)]; });
  const sameChange = parts.every((p) => p.length === 2 && p[1] === parts[0][1]);
  const names = parts.map((p) => p[0]);
  const list = names.slice(0, 3).join(', ') + (names.length > 3 ? ` і ще ${names.length - 3}` : '');
  return sameChange ? `${list}: ${parts[0][1]}` : `${changes(g.items.length)}: ${list}`;
}

/** who: exact name or ''; country: code or ''. */
export function filterLog(rows, { who = '', country = '' } = {}) {
  return rows.filter((r) => (!who || r.who === who)
    && (!country || (r.codes ? r.codes.includes(country) : new RegExp(`(^|[^A-Z])${country}([^A-Z]|$)`).test(r.text))));
}

/**
 * District changes to undo together. rows: newest first. A district changed several times goes back to what it was
 * before the first of these changes; `was` is what it should look like now if nobody touched it since.
 */
export function sectorsToUndo(rows) {
  const out = new Map();
  for (const u of rows.flatMap((r) => r.undo)) {
    const newer = out.get(u.sid);
    out.set(u.sid, { ...u, was: newer ? newer.was : u.was });
  }
  return [...out.values()];
}

/** Which of these districts were changed again after the change that is being undone. current(sid) -> {owner, controller} | null */
export function changedSince(undo, current) {
  return undo.filter((u) => {
    if (!u.was) return false;
    const now = current(u.sid) ?? (u.orig ? { owner: u.orig, controller: u.orig } : null);
    return now && (now.owner !== u.was.owner || now.controller !== u.was.controller);
  });
}
