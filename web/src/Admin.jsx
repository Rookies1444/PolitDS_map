import { useEffect, useMemo, useRef, useState } from 'react';
import {
  isAdminRole, signOut, updateSectors, updateCountry, setOverlord, saveAlliance, deleteAlliance, createCountry, loadLog, uploadFlag, seedStatus, seedDatabase,
  saveFront, deleteFront, loadStaff, saveStaff, removeStaff, loadBotStatus, loadPlayers, runBotSync, wipeMap, wipePasswordSet, loadSnapshots, restoreSnapshot, restoreDistricts, undo, exportLocal, clearLocal, applyDraw,
} from './api.js';
import { AddPerson, addPerson, Avatar, districts, gate, Hint, useAct, useMe, useToast, when, WipePassword } from './common.jsx';
import Flag from './Flag.jsx';
import { ROLES, dayName, groupLog, groupTitle, filterLog, sectorsToUndo, changedSince } from './log.js';
import { landCount, planMove } from './select.js';
import Territory from './Territory.jsx';
import { ask, CountryPicker, countryName, Icon, Pipette, Segmented } from './ui.jsx';

const name = countryName;

const TABS = [
  ['territory', 'Території'], ['draw', 'Межі'], ['front', 'Фронт'],
  ['country', 'Країни', true], ['alliance', 'Альянси', true], ['people', 'Люди', true], ['log', 'Журнал'],
];
const LAST_TAB = 'politds-tab';
const BIG = 300; // moving more districts than this asks first

export default function Admin({ state, pickedInfo, selection, clickRef, onChanged, lang, draw }) {
  const session = useMe();
  const { me } = session;
  const [tab, setTabRaw] = useState(() => { try { return sessionStorage.getItem(LAST_TAB) ?? 'territory'; } catch { return 'territory'; } });
  const [busy, setBusy] = useState(false);
  const [folded, setFolded] = useState(false); // only the panel's header, the map is free
  const [notify, toast] = useToast();
  const stateRef = useRef(state);
  stateRef.current = state;

  const countries = useMemo(
    () => Object.values(state.countries).sort((a, b) => name(a, lang).localeCompare(name(b, lang))),
    [state, lang],
  );

  // A click on the map: normally it selects districts. The «pipette» of a country chooser takes the next click,
  // and the tabs «Країни» and «Альянси» take all of them (mapClick); in the other tabs a click does nothing.
  const mapClick = useRef(null);
  const [pipette, setPipette] = useState(null); // { id, pick }
  const pipetteContext = useMemo(() => ({ active: pipette?.id ?? null, start: (id, pick) => setPipette(id ? { id, pick } : null) }), [pipette]);
  const role = me?.demo ? 'admin' : me?.role;
  useEffect(() => {
    if (!role) return undefined;
    clickRef.current = pipette
      ? ({ owner }) => { if (pipette.pick(owner)) setPipette(null); else notify(`${name(stateRef.current.countries[owner], lang) || owner}: цю країну тут вибрати не можна`, 'error'); }
      : tab === 'territory' ? null : (info) => mapClick.current?.(info);
    return () => { clickRef.current = null; };
  }, [clickRef, pipette, tab, role, notify, lang]);
  useEffect(() => {
    if (!pipette) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') { e.stopImmediatePropagation(); setPipette(null); } };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [pipette]);

  const isAdmin = isAdminRole(role);
  const shownTab = TABS.some(([id, , adminOnly]) => id === tab && (isAdmin || !adminOnly)) ? tab : 'territory';
  useEffect(() => { if (role && shownTab !== tab) setTabRaw(shownTab); }, [role, shownTab, tab]);

  const closed = gate(session, 'Адмінка', (m) => m.role, 'не маєш ролі куратора чи адміна');
  if (closed) return closed;
  const setTab = async (next) => {
    setFolded(false);
    if (next === tab) return;
    if (draw.points > 0 && !(await ask({
      title: 'Покинути малюнок?', text: 'Він ще не збережений і зникне.', ok: 'Покинути', danger: true }))) return;
    if (draw.active || draw.points) draw.reset();
    setPipette(null);
    if (next !== 'territory') selection.setMode('one'); // a box in another tab would only block moving the map
    setTabRaw(next);
    try { sessionStorage.setItem(LAST_TAB, next); } catch { /* private mode */ }
  };
  const who = me.name ?? 'demo';

  /** Runs a change, reloads the map and tells the admin how it went (action: a button in the message). True on success. */
  const run = async (fn, okText, action) => {
    setBusy(true);
    try {
      const result = await fn();
      await onChanged();
      const text = typeof okText === 'function' ? okText(result) : okText;
      if (text) notify(text, 'ok', action);
      return true;
    } catch (e) {
      notify(`Не вдалося: ${e.message ?? e}`, 'error');
      return false;
    } finally {
      setBusy(false);
    }
  };

  const cname = (code) => name(state.countries[code], lang) || code;
  const freeVassals = (codes) => {
    const vassals = codes.filter((c) => state.countries[c]?.overlord);
    if (!vassals.length) { notify(`${codes.map(cname).join(', ')}: ${codes.length > 1 ? 'ці країни не є васалами' : 'ця країна не є васалом'}.`, 'error'); return undefined; }
    return run(async () => { await setOverlord(vassals, null, who); selection.clear(false); },
      `${vassals.map(cname).join(', ')} більше не ${vassals.length > 1 ? 'васали' : 'васал'}`);
  };
  /** The owners of the picked districts become vassals of `lord`. */
  const makeVassals = (owners, lord) => {
    const codes = owners.filter((c) => c !== lord);
    if (!codes.length) {
      notify(`Виділені райони вже належать країні ${cname(lord)}. Виділи район майбутнього васала, а в полі «Кому» вибери сюзерена.`, 'error');
      return undefined;
    }
    const loop = codes.find((c) => isUnder(state.countries, lord, c));
    if (loop) {
      notify(`${cname(lord)} сама є васалом країни ${cname(loop)}. Спершу зніми той васалітет.`, 'error');
      return undefined;
    }
    return run(async () => { await setOverlord(codes, lord, who); selection.clear(false); },
      `${codes.map(cname).join(', ')} - тепер ${codes.length > 1 ? 'васали' : 'васал'} країни ${cname(lord)}`);
  };
  const holderNow = (sid) => {
    const now = stateRef.current;
    const o = String(sid).startsWith('c') ? now.custom?.find((c) => String(c.id) === String(sid)) : now.overrides.find((x) => x.sid === sid);
    return o ? { owner: o.owner, controller: o.controller } : null;
  };
  /** Hands over, occupies or frees the picked districts. The message has a button that takes it back. */
  const move = async (mode, target) => {
    const changes = planMove(mode, pickedInfo, target);
    if (!changes.length) return;
    const n = changes.length;
    const what = { transfer: `передано країні ${cname(target)}`, occupy: `тепер під контролем країни ${cname(target)}`, liberate: 'звільнено' }[mode];
    if (n > BIG && !(await ask({ title: `Змінити ${districts(n)}?`, ok: 'Так, змінити',
      text: { transfer: `Вони перейдуть до країни ${cname(target)}.`, occupy: `Їх контролюватиме ${cname(target)}.`, liberate: 'Контроль повернеться власникам.' }[mode] }))) return;
    const back = changes.map((c) => ({ sid: c.sid, ...c.prev, prev: { owner: c.owner, controller: c.controller }, was: { owner: c.owner, controller: c.controller }, orig: c.orig }));
    await run(async () => { await updateSectors(changes, who); selection.clear(false); }, `${districts(n)} ${what}`, {
      label: 'Скасувати',
      run: () => {
        if (changedSince(back, holderNow).length) { notify('Ці райони вже встигли змінити ще раз. Скасуй потрібне в «Журналі».', 'error'); return; }
        run(() => updateSectors(back, who), 'Скасовано, райони повернуто');
      },
    });
  };

  const summary = tab === 'territory' && pickedInfo.length > 0 ? `виділено: ${pickedInfo.length}` : TABS.find(([id]) => id === tab)[1];
  return (
    <Pipette.Provider value={pipetteContext}>
    <aside className={`admin${folded ? ' folded' : ''}${draw.active ? ' drawing' : ''}`}>
      <div className="admin-head">
        <Avatar src={me.avatar} name={who} />
        <div className="who"><h2>{me.demo ? 'Адмінка' : who}</h2>
          <span className="muted summary">{summary}</span><span className="muted role">{me.demo ? 'демо-режим' : ROLES[me.role] ?? me.role}</span></div>
        <button className="fold" onClick={() => setFolded((f) => !f)} aria-expanded={!folded}
          aria-label={folded ? 'Розгорнути панель' : 'Згорнути панель'}><Icon name="chevron" size={20} /></button>
      </div>
      <nav className="tabs" aria-label="Розділи адмінки">
        {TABS.filter(([, , adminOnly]) => isAdmin || !adminOnly).map(([id, label]) => (
          <button key={id} className={tab === id ? 'on' : ''} aria-current={tab === id ? 'page' : undefined} onClick={() => setTab(id)}>
            <Icon name={id} size={18} />{label}
          </button>
        ))}
      </nav>
      <div className="admin-scroll" key={tab}>
      {me.demo && (
        <p className="note demo">
          Supabase ще не підключений: зміни зберігаються лише в цьому браузері. Їх можна вивантажити у файл.
        </p>
      )}
      {isAdmin && !me.demo && <SeedCard onChanged={onChanged} notify={notify} />}

      {tab === 'territory' && (
        <Territory picked={pickedInfo} state={state} countries={countries} lang={lang} busy={busy} isAdmin={isAdmin} selection={selection}
          onMove={move} onVassal={makeVassals} onFree={freeVassals}>
          <NewCountryFromPicked picked={pickedInfo} state={state} busy={busy}
            onCreate={(country) => run(async () => {
              const changes = pickedInfo.map((p) => ({
                sid: p.sid, owner: country.code, controller: country.code,
                prev: { owner: p.owner, controller: p.controller }, orig: p.overlay ? undefined : p.iso,
              }));
              await createCountry(country, changes, who);
              selection.clear(false);
            }, `Країну «${country.name_uk}» (${country.code}) створено, їй передано ${districts(pickedInfo.length)}`)} />
        </Territory>
      )}

      {tab === 'draw' && (
        <DrawTab draw={draw} countries={countries} state={state} lang={lang} busy={busy}
          onSave={(args) => run(async () => { const edit = await draw.compute(args); await applyDraw(edit, who); draw.reset(); },
            `Регіон «${args.name}» збережено`)}
          onRestore={(code) => run(async () => {
            const plan = await draw.restoreFor(code);
            await restoreDistricts(plan, who);
            return plan;
          }, `Звичайні райони повернуто`)} />
      )}

      {tab === 'front' && (
        <FrontTab draw={draw} state={state} busy={busy}
          onSave={(f) => run(async () => { await saveFront(f, who); draw.reset(); },
            `Лінію фронту «${f.war_name}» ${f.id ? 'змінено' : 'збережено'}`)}
          onDelete={(id) => run(() => deleteFront(id, who), 'Лінію фронту видалено')} />
      )}

      {tab === 'people' && isAdmin && <PeopleTab me={me} who={who} notify={notify} />}

      {tab === 'alliance' && isAdmin && (
        <AllianceEditor mapClick={mapClick} state={state} countries={countries} lang={lang} busy={busy}
          onSave={(a) => run(() => saveAlliance(a, state.alliances, who), `Альянс «${a.name_uk || a.name_en}» збережено`)}
          onDelete={(id) => run(() => deleteAlliance(id, state.alliances, who), 'Альянс видалено')} />
      )}

      {tab === 'country' && isAdmin && (
        <CountryEditor mapClick={mapClick} selection={selection} notify={notify} countries={countries} state={state} lang={lang} busy={busy}
          onSave={(code, patch) => run(() => updateCountry(code, patch, who),
            `${state.countries[code] ? 'Зміни країни' : 'Країну'} ${patch.name_uk || cname(code)} ${state.countries[code] ? 'збережено' : 'створено'}`)} />
      )}

      {tab === 'log' && <Log countries={countries} state={state} lang={lang} onUndo={(entry) => run(() => undo(entry, who), 'Зміну скасовано')}
        onShow={(sids) => { if (!selection.show(sids)) notify('Цих районів на карті вже немає', 'error'); }} onCountry={selection.goTo} />}
      {tab === 'log' && isAdmin && !me.demo && <WipeCard isOwner={me.role === 'owner'} onChanged={onChanged} notify={notify} />}

      </div>
      {toast}
      <div className="admin-foot">
        {me.demo ? (
          <>
            <button onClick={exportLocal}>Вивантажити зміни</button>
            <button onClick={async () => {
              if (await ask({ title: 'Скинути всі локальні зміни?', ok: 'Скинути', danger: true })) { clearLocal(); onChanged(); }
            }}>Скинути</button>
          </>
        ) : (
          <button onClick={signOut}>Вийти</button>
        )}
        {(me.demo || me.role === 'owner') && <a href="#owner">Власник</a>}
        <a href={import.meta.env.BASE_URL}>До карти</a>
      </div>
    </aside>
    </Pipette.Provider>
  );
}

/** Is `code` a vassal of `lord`, directly or through other vassals? */
function isUnder(countries, code, lord) {
  const seen = new Set();
  for (let c = countries[code]?.overlord; c && !seen.has(c); c = countries[c]?.overlord) {
    if (c === lord) return true;
    seen.add(c);
  }
  return false;
}

function CountryEditor({ mapClick, selection, notify, countries, state, lang, busy, onSave }) {
  const [code, setCode] = useState('');
  const [form, setForm] = useState(null);
  const [newCode, setNewCode] = useState('');

  // Fill the form when another country is chosen or its saved data changed. The map reloads often (someone
  // moves a district, the bot updates players), and that must not wipe what is being typed here.
  const saved = useMemo(() => {
    const c = state.countries[code];
    return c ? JSON.stringify({
      name_uk: c.name_uk ?? '', name_en: c.name_en ?? '', color: c.color ?? '#999999', flag_url: c.flag_url ?? '',
      overlord: c.overlord ?? '', population: c.population ?? '', gdp_musd: c.gdp_musd ?? '',
      avg_salary: c.avg_salary ?? '', avg_tax: c.avg_tax ?? '', is_active: c.is_active !== false,
    }) : '';
  }, [code, state]);
  useEffect(() => { setForm(saved ? JSON.parse(saved) : null); }, [code, saved]);
  const dirty = !!form && JSON.stringify(form) !== saved;

  // a click on the map opens that country
  const open = (next) => {
    if (next === code) return;
    if (dirty) { notify('Спершу збережи або скасуй зміни цієї країни.', 'error'); return; }
    setCode(next);
  };
  useEffect(() => { mapClick.current = ({ owner }) => open(owner); return () => { mapClick.current = null; }; });
  const land = useMemo(() => landCount(state), [state]);

  const num = (v) => (v === '' || v == null ? null : Number(v));
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  const save = () => onSave(code, {
    name_uk: form.name_uk, name_en: form.name_en, color: form.color, flag_url: form.flag_url || null,
    overlord: form.overlord || null, population: num(form.population), gdp_musd: num(form.gdp_musd),
    avg_salary: num(form.avg_salary), avg_tax: num(form.avg_tax), is_active: form.is_active,
  });
  const [codeErr, setCodeErr] = useState('');
  const create = async () => {
    const c = newCode.trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(c)) { setCodeErr('Код - три латинські літери, як у ніках (наприклад PMR).'); return; }
    setCodeErr('');
    if (state.countries[c] || await onSave(c, { name_uk: c, name_en: c, color: '#888888' })) { setCode(c); setNewCode(''); }
  };
  const [uploading, setUploading] = useState(false);
  const [flagErr, setFlagErr] = useState('');
  const upload = async (file) => {
    if (!file) return;
    setUploading(true); setFlagErr('');
    try {
      const url = await uploadFlag(code, file);
      setForm((f) => ({ ...f, flag_url: url }));
    } catch (e) {
      setFlagErr(e.message ?? String(e));
    } finally {
      setUploading(false);
    }
  };
  const localPath = /^file:|^[a-z]:\\/i.test(form?.flag_url ?? '');

  return (
    <div className="admin-body">
      <label>
        Країна
        <CountryPicker countries={countries} value={code} onChange={open} lang={lang} />
      </label>
      {!form && <p className="muted small">Або натисни на країну на карті.</p>}
      {!form && (
        <label>
          Або створи нову
          <div className="row">
            <input placeholder="Код, напр. PMR" value={newCode} maxLength={3} autoComplete="off"
              onChange={(e) => { setNewCode(e.target.value.toUpperCase()); setCodeErr(''); }}
              onKeyDown={(e) => { if (e.key === 'Enter') create(); }} />
            <button disabled={busy || !newCode.trim()} onClick={create}>Створити</button>
          </div>
          {codeErr && <p className="error">{codeErr}</p>}
        </label>
      )}
      {form && (
        <>
          <div className="facts">
            <span>{state.countries[code].player ? <>Гравець: <strong>{state.countries[code].player.display_name}</strong></> : 'Без гравця'}</span>
            {state.counts && <span>Територія: <strong>{districts(land[code] ?? 0)}</strong></span>}
            {state.countries[code].label && <button className="link" onClick={() => selection.goTo(code)}>показати на карті</button>}
          </div>
          <div className="row">
            <Flag country={{ ...state.countries[code], color: form.color, flag_url: form.flag_url }} className="flag" />
            <label className="inline">Колір на карті<input type="color" value={form.color} onChange={set('color')} /></label>
          </div>
          <label>Назва (UA)<input value={form.name_uk} onChange={set('name_uk')} /></label>
          <label>Назва (EN)<input value={form.name_en} onChange={set('name_en')} /></label>
          <div className="flag-field">
            <span>Прапор</span>
            <div className="actions">
              <label className="button">
                {uploading ? 'Завантаження…' : 'Завантажити з комп\'ютера'}
                <input type="file" accept="image/*" hidden disabled={uploading}
                  onChange={(e) => { upload(e.target.files?.[0]); e.target.value = ''; }} />
              </label>
              {form.flag_url && <button className="link" onClick={() => setForm({ ...form, flag_url: '' })}>стандартний</button>}
            </div>
            <input value={form.flag_url.startsWith('data:') ? '(завантажена картинка)' : form.flag_url}
              readOnly={form.flag_url.startsWith('data:')} placeholder="або посилання https://…" onChange={set('flag_url')} />
            {localPath && <p className="error">Це шлях до файлу на твоєму комп'ютері, інші його не побачать. Натисни «Завантажити з комп'ютера».</p>}
            {flagErr && <p className="error">{flagErr}</p>}
          </div>
          <label>
            Сюзерен (для маріонеток і колоній)
            <CountryPicker countries={countries.filter((c) => c.code !== code && !isUnder(state.countries, c.code, code))} value={form.overlord} allowNone
              placeholder="немає" onChange={(v) => setForm({ ...form, overlord: v })} lang={lang} />
          </label>
          <div className="two"><label>Населення<input type="number" min="0" step="any" inputMode="decimal" value={form.population} onChange={set('population')} /></label>
          <label>ВВП, млн $<input type="number" min="0" step="any" inputMode="decimal" value={form.gdp_musd} onChange={set('gdp_musd')} /></label></div>
          <div className="two"><label>Середня зарплата, $<input type="number" min="0" step="any" inputMode="decimal" value={form.avg_salary} onChange={set('avg_salary')} /></label>
          <label>Податок на фізособу, %<input type="number" min="0" step="any" inputMode="decimal" value={form.avg_tax} onChange={set('avg_tax')} /></label></div>
          <label className="check"><input type="checkbox" checked={form.is_active} onChange={set('is_active')} /> Країна існує</label>
          <div className="save-bar">
            <button className="primary" disabled={busy || uploading || !dirty || !form.name_uk.trim()} onClick={save}>
              {busy ? 'Зберігаю…' : dirty ? 'Зберегти' : 'Збережено'}</button>
            {dirty && <button disabled={busy} onClick={() => setForm(JSON.parse(saved))}>Скасувати</button>}
          </div>
        </>
      )}
    </div>
  );
}

const LOG_PAGE = 25;

function Log({ countries, state, lang, onUndo, onShow, onCountry }) {
  const [rows, setRows] = useState(null);
  const [err, setErr] = useState('');
  const [done, setDone] = useState(() => new Set());
  const [openKeys, setOpenKeys] = useState(() => new Set());
  const [shown, setShown] = useState(LOG_PAGE);
  const [more, setMore] = useState(false); // older lines are still in the database
  const [loading, setLoading] = useState(false);
  const refresh = () => loadLog().then((r) => {
    // keep the older pages that are already open
    setRows((prev) => {
      const older = r.more && prev ? prev.filter((x) => x.id < r.rows[r.rows.length - 1].id) : [];
      if (!older.length) setMore(r.more);
      return [...r.rows, ...older];
    });
    setErr('');
  }).catch((e) => setErr(e.message));
  const loadOlder = async () => {
    setLoading(true);
    try {
      const r = await loadLog(rows[rows.length - 1].id);
      setRows((prev) => [...prev, ...r.rows]); setMore(r.more); setShown((n) => n + LOG_PAGE);
    } catch (e) { setErr(e.message); } finally { setLoading(false); }
  };
  useEffect(() => { refresh(); }, [state]); // every change of the map is a new line here
  const [who, setWho] = useState('');
  const [country, setCountry] = useState('');
  const people = useMemo(() => [...new Set((rows ?? []).map((r) => r.who))].sort(), [rows]);
  const groups = useMemo(() => groupLog(filterLog(rows ?? [], { who, country })), [rows, who, country]);
  const current = (sid) => {
    const o = String(sid).startsWith('c') ? state.custom?.find((c) => String(c.id) === String(sid)) : state.overrides.find((x) => x.sid === sid);
    return o ? { owner: o.owner, controller: o.controller } : null;
  };
  if (err) return <p className="error">{err}</p>;
  if (!rows) return <p className="muted">Завантаження…</p>;
  if (!rows.length) return <p className="muted empty">Змін ще не було.</p>;

  const isUndone = (r) => r.undone || done.has(r.id);
  const time = (t) => new Date(t).toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit' });
  const undoItems = async (items) => {
    const todo = items.filter((r) => r.undo && !isUndone(r));
    if (!todo.length) return;
    const sectorUndo = sectorsToUndo(todo.filter((r) => r.kind === 'sectors'));
    const later = changedSince(sectorUndo, current);
    if (later.length && !(await ask({ title: 'Ці райони потім міняли ще раз', danger: true, ok: 'Усе одно скасувати',
      text: `Районів, які змінили пізніше: ${later.length}. Якщо скасувати, новіші зміни в них теж пропадуть.` }))) return;
    setDone((d) => { const n = new Set(d); for (const r of todo) n.add(r.id); return n; });
    // district changes are undone together, in one save
    const sectors = todo.filter((r) => r.kind === 'sectors');
    let ok = true;
    if (sectors.length) ok = await onUndo({ ...sectors[0], undo: sectorUndo });
    for (const r of todo.filter((x) => x.kind !== 'sectors')) ok = await onUndo(r) && ok;
    if (!ok) setDone((d) => { const n = new Set(d); for (const r of todo) n.delete(r.id); return n; });
    refresh();
  };
  const toggle = (key) => setOpenKeys((s) => { const n = new Set(s); if (n.has(key)) n.delete(key); else n.add(key); return n; });

  return (
    <>
      <div className="two">
        <label>Хто
          <select value={who} onChange={(e) => setWho(e.target.value)}>
            <option value="">Усі</option>
            {people.map((p) => <option key={p} value={p}>{p}</option>)}
          </select>
        </label>
        <label>Країна<CountryPicker countries={countries} value={country} onChange={setCountry} lang={lang} allowNone placeholder="Усі" /></label>
      </div>
      {!groups.length && <p className="muted empty">Таких змін немає.</p>}
      <ul className="log compact">
        {groups.slice(0, shown).flatMap((g, i, all) => {
          const day = dayName(g.at);
          const heading = i === 0 || dayName(all[i - 1].at) !== day ? [<li key={`day-${g.key}`} className="day">{day}</li>] : [];
          const sids = [...new Set(g.items.flatMap((r) => r.sids ?? (Array.isArray(r.undo) ? r.undo.map((u) => String(u.sid)) : [])))];
          const country = g.kind === 'countries' && g.items.length === 1 && state.countries[g.items[0].codes[0]] ? g.items[0].codes[0] : null;
          const many = g.items.length > 1;
          const open = openKeys.has(g.key);
          const allUndone = g.items.every(isUndone);
          const canUndo = g.items.some((r) => r.undo && !isUndone(r));
          return [...heading, (
            <li key={g.key} className={allUndone ? 'undone' : ''}>
              {many ? (
                <button className={`log-head${open ? ' open' : ''}`} aria-expanded={open} onClick={() => toggle(g.key)}>
                  <span className="muted">{time(g.at)} · {g.who}</span>
                  <span className="count">{g.items.length}<Icon name="chevron" size={14} /></span>
                </button>
              ) : <div className="log-head"><span className="muted">{time(g.at)} · {g.who}</span></div>}
              <div>{groupTitle(g)}</div>
              <div className="actions">
                {allUndone ? <span className="muted">скасовано</span> : canUndo && (
                  <button className="link" onClick={() => undoItems(g.items)}>{many ? 'скасувати все' : 'скасувати'}</button>
                )}
                {sids.length > 0 && <button className="link" onClick={() => onShow(sids)}>показати</button>}
                {country && <button className="link" onClick={() => onCountry(country)}>показати</button>}
              </div>
              {many && open && (
                <ul className="log-items">
                  {g.items.map((r) => (
                    <li key={r.id} className={isUndone(r) ? 'undone' : ''}>
                      {r.text}
                      {!isUndone(r) && r.undo && <button className="link" onClick={() => undoItems([r])}>скасувати</button>}
                    </li>
                  ))}
                </ul>
              )}
            </li>
          )];
        })}
      </ul>
      {groups.length > shown
        ? <button className="link" onClick={() => setShown((n) => n + LOG_PAGE)}>показати ще ({groups.length - shown})</button>
        : more && <button className="link" disabled={loading} onClick={loadOlder}>{loading ? 'Завантажую…' : 'завантажити старіші зміни'}</button>}
    </>
  );
}

const BRUSH_SIZES = [[4, 'Тонкий'], [12, 'Середній'], [28, 'Товстий']];

/** The controls while something is being drawn; on a phone they are all that is left of the panel. */
function DrawControls({ draw, min }) {
  if (draw.mode === 'freeline') {
    return (
      <div className="draw-controls">
        <p>Проведи лінію по карті<span className="mouse-only">, затиснувши кнопку миші</span>.</p>
        <button onClick={draw.reset}>Скасувати</button>
      </div>
    );
  }
  if (draw.mode === 'brush') {
    const tool = draw.brush.pan ? 'pan' : draw.brush.fill ? 'fill' : draw.brush.erase ? 'erase' : 'paint';
    return (
      <div className="draw-controls">
        <Segmented label="Інструмент" value={tool} options={[['paint', 'Пензель'], ['fill', 'Заливка'], ['erase', 'Гумка'], ['pan', 'Рух']]}
          onChange={(v) => draw.setBrush({ erase: v === 'erase', pan: v === 'pan', fill: v === 'fill' })} />
        {(tool === 'paint' || tool === 'erase') && (
          <Segmented label="Розмір пензля" value={draw.brush.px} options={BRUSH_SIZES} onChange={(px) => draw.setBrush({ px })} />
        )}
        {tool === 'fill' && (draw.note
          ? <p className="error small" role="alert">{draw.note}</p>
          : <p className="muted small">Обведи ділянку пензлем, а потім натисни всередині контуру.</p>)}
        <p className="muted small mouse-only">Права кнопка миші стирає, Ctrl+Z скасовує мазок.</p>
        <p className="muted small touch-only">Двома пальцями можна наближати карту.</p>
        <div className="actions even">
          <button onClick={draw.undoStroke} disabled={!draw.strokes}>Назад</button>
          <button onClick={draw.reset}>Скасувати</button>
          <button className="primary" onClick={draw.finish} disabled={!draw.points}>Готово</button>
        </div>
      </div>
    );
  }
  return (
    <div className="draw-controls">
      <p>Натискай на карту, щоб ставити точки. Поставлено: <strong>{draw.points}</strong>{draw.points < min && ` (треба ще ${min - draw.points})`}</p>
      <div className="actions even">
        <button onClick={draw.undoPoint} disabled={!draw.points}>Назад</button>
        <button onClick={draw.reset}>Скасувати</button>
        <button className="primary" onClick={draw.finish} disabled={draw.points < min}>Готово</button>
      </div>
    </div>
  );
}

function DrawTab({ draw, countries, state, lang, busy, onSave, onRestore }) {
  const [owner, setOwner] = useState('');
  const [mode, setMode] = useState('transfer');
  const [ctrl, setCtrl] = useState('');
  const [title, setTitle] = useState('');
  const [restoreCode, setRestoreCode] = useState('');
  const ready = draw.finished && (draw.mode === 'brush' || draw.mode === 'polygon');
  const canSave = draw.finished && owner && (mode === 'transfer' || ctrl);
  const save = async () => {
    const ok = await onSave({
      owner, controller: mode === 'transfer' ? owner : ctrl,
      name: title.trim() || `Нова територія ${drawn.length + 1}`,
    });
    if (ok) setTitle('');
  };
  // regions that belong to the starting map (Kosovo, Northern Cyprus…) are not the curators' drawings; newest first
  const drawn = useMemo(() => (state.custom ?? []).filter((c) => c.note !== 'start').reverse(), [state.custom]);
  const restoreCountries = useMemo(() => {
    const codes = new Set(drawn.flatMap((c) => [c.owner, c.controller]));
    return countries.filter((c) => codes.has(c.code));
  }, [countries, drawn]);
  return (
    <div className="admin-body">
      {draw.active ? <DrawControls draw={draw} min={3} /> : !ready && (
        <>
          <p className="muted">Намалюй ділянку, яка перейде до іншої країни.</p>
          <div className="actions even">
            <button className="primary" onClick={() => draw.start('brush')}>Пензлем</button>
            <button onClick={() => draw.start('polygon')}>Точками</button>
          </div>
          <Hint>
            Намальована ділянка стає окремим регіоном, а райони під нею обрізаються. Дрібні залишки приєднуються до
            сусіднього району. Малюнок зупиняється на кордоні країни, яка забирає територію, і не чіпає море, тож краї
            можна вести з запасом.
          </Hint>
        </>
      )}
      {draw.finished && (draw.mode === 'brush' || draw.mode === 'polygon') && (
        <>
          <label>Назва регіону<input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Нова територія" /></label>
          <label>Країна-власник<CountryPicker countries={countries} value={owner} onChange={setOwner} lang={lang} /></label>
          <Segmented label="Що з ділянкою" value={mode} onChange={setMode}
            options={[['transfer', 'Передати власнику'], ['occupy', 'Окупована']]} />
          {mode === 'occupy' && (
            <label>Хто контролює<CountryPicker countries={countries} value={ctrl} onChange={setCtrl} lang={lang} /></label>
          )}
          <button className="primary" disabled={busy || !canSave} onClick={save}>{busy ? 'Обрізаю райони…' : 'Зберегти регіон'}</button>
          <div className="actions even">
            <button onClick={draw.resume} disabled={busy}>Домалювати</button>
            <button onClick={draw.reset} disabled={busy}>Скасувати</button>
          </div>
        </>
      )}

      {!ready && drawn.length > 0 && (
        <>
          <h3>Намальовані регіони <span className="muted">{drawn.length}</span></h3>
          <ul className="log scroll">
            {drawn.map((c, i) => (
              <li key={c.id ?? i} className="line">
                <span className="grow"><strong>{c.name ?? 'Нова територія'}</strong>
                  <span className="muted block">{name(state.countries[c.owner], lang) || c.owner}
                    {c.controller !== c.owner && `, контроль: ${name(state.countries[c.controller], lang) || c.controller}`}</span></span>
                <button className="link" onClick={() => draw.zoomTo(c.geometry)}>показати</button>
              </li>
            ))}
          </ul>
          <h3>Повернути звичайні райони</h3>
          <p className="muted">Прибирає намальовані регіони країни, коли війна закінчилась.</p>
          <label>Чиї намальовані регіони<CountryPicker countries={restoreCountries} value={restoreCode} onChange={setRestoreCode} lang={lang} /></label>
          <button disabled={busy || !restoreCode} onClick={async () => {
            if (await ask({ title: 'Повернути звичайні райони?', ok: 'Повернути',
              text: `Намальовані регіони країни ${name(state.countries[restoreCode], lang)} знову стануть звичайними районами.` })
              && await onRestore(restoreCode)) setRestoreCode('');
          }}>{busy ? 'Рахую…' : 'Повернути райони'}</button>
          <Hint>
            Кожен обрізаний район знову стає цілим і дістається тому, хто тримає більшу його частину. Перед цим карта
            зберігається: адмін може повернути її в «Журналі», у «Збережених картах».
          </Hint>
        </>
      )}
    </div>
  );
}

function randomColor(taken) {
  for (let i = 0; i < 50; i++) {
    const h = Math.floor(Math.random() * 360), sat = 45 + Math.random() * 30, l = 40 + Math.random() * 20;
    const c = hsl(h, sat, l);
    if (!taken.has(c)) return c;
  }
  return '#888888';
}
function hsl(h, s, l) {
  s /= 100; l /= 100;
  const k = (n) => (n + h / 30) % 12, a = s * Math.min(l, 1 - l);
  const f = (n) => Math.round(255 * (l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1))));
  return '#' + [f(0), f(8), f(4)].map((x) => x.toString(16).padStart(2, '0')).join('');
}

/** Breakaway state / new country made from the picked districts (e.g. a republic on occupied land). */
function NewCountryFromPicked({ picked, state, busy, onCreate }) {
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState('');
  const [nameUk, setNameUk] = useState('');
  const [nameEn, setNameEn] = useState('');
  const [color, setColor] = useState(() => randomColor(new Set(Object.values(state.countries).map((c) => c.color))));
  if (!open) {
    return <button disabled={!picked.length} onClick={() => setOpen(true)}
      title="Нова країна, якій одразу передаються виділені райони">Створити країну з виділених</button>;
  }
  const c = code.trim().toUpperCase();
  const valid = picked.length > 0 && /^[A-Z]{3}$/.test(c) && !state.countries[c] && nameUk.trim();
  // label in the middle of the picked districts' click points
  const pts = picked.map((p) => p.at).filter(Boolean);
  const label = pts.length ? [pts.reduce((s, p) => s + p[0], 0) / pts.length, pts.reduce((s, p) => s + p[1], 0) / pts.length] : null;
  return (
    <div className="admin-body new-country">
      <h3>Нова країна: {districts(picked.length)}</h3>
      <label>Код (3 літери, як у ніках)<input value={code} maxLength={3} onChange={(e) => setCode(e.target.value)} placeholder="DNR" /></label>
      {state.countries[c] && <p className="error">Код {c} вже зайнятий.</p>}
      <label>Назва (UA)<input value={nameUk} onChange={(e) => setNameUk(e.target.value)} placeholder="Донецька Народна Республіка" /></label>
      <label>Назва (EN)<input value={nameEn} onChange={(e) => setNameEn(e.target.value)} placeholder="Donetsk People's Republic" /></label>
      <label className="inline">Колір<input type="color" value={color} onChange={(e) => setColor(e.target.value)} /></label>
      <div className="actions">
        <button className="primary" disabled={busy || !valid} onClick={async () => {
          const ok = await onCreate({
            code: c, name_uk: nameUk.trim(), name_en: nameEn.trim() || nameUk.trim(), color, is_active: true,
            ...(label ? { label, label_lng: label[0], label_lat: label[1] } : {}),
          });
          if (ok) { setOpen(false); setCode(''); setNameUk(''); setNameEn(''); }
        }}>Створити і передати райони</button>
        <button onClick={() => setOpen(false)}>Скасувати</button>
      </div>
    </div>
  );
}

function AllianceEditor({ mapClick, state, countries, lang, busy, onSave, onDelete }) {
  const [id, setId] = useState('');
  const [form, setForm] = useState(null);
  const [add, setAdd] = useState('');
  // refill the form only when another alliance is chosen or its saved data changed, not on every map reload
  const found = state.alliances.find((a) => a.id === id);
  const saved = found ? JSON.stringify(found) : '';
  useEffect(() => { if (saved) setForm(JSON.parse(saved)); }, [id, saved]);
  // a click on the map adds a country to the open alliance or takes it out
  useEffect(() => {
    mapClick.current = ({ owner }) => setForm((f) => (!f ? f
      : { ...f, members: f.members.includes(owner) ? f.members.filter((m) => m !== owner) : [...f.members, owner] }));
    return () => { mapClick.current = null; };
  }, [mapClick]);
  const startNew = () => {
    setId('');
    setForm({ id: 'a' + Date.now().toString(36), name_uk: '', name_en: '', color: '#3355aa', members: [], isNew: true });
  };
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });
  const save = async () => {
    const { isNew, ...a } = form;
    if (await onSave({ ...a, name_en: a.name_en || a.name_uk })) { setForm({ ...a, name_en: a.name_en || a.name_uk }); setId(a.id); }
  };
  return (
    <div className="admin-body">
      <div className="row">
        <select value={id} aria-label="Альянс" onChange={(e) => { setId(e.target.value); if (!e.target.value) setForm(null); }}>
          <option value="">{form?.isNew ? 'новий альянс' : 'вибери альянс'}</option>
          {state.alliances.map((a) => <option key={a.id} value={a.id}>{lang === 'en' ? a.name_en : a.name_uk} ({a.members.length})</option>)}
        </select>
        <button onClick={startNew}>Новий</button>
      </div>
      {form && (
        <>
          <label>Назва (UA)<input value={form.name_uk} onChange={set('name_uk')} placeholder="Наприклад, Балтійський союз" /></label>
          <label>Назва (EN)<input value={form.name_en} onChange={set('name_en')} /></label>
          <label className="inline">Колір<input type="color" value={form.color ?? '#3355aa'} onChange={set('color')} /></label>
          <label>Додати країну
            <CountryPicker countries={countries.filter((c) => !form.members.includes(c.code))} value={add} lang={lang}
              onChange={(code) => { if (code) setForm({ ...form, members: [...form.members, code] }); setAdd(''); }} />
          </label>
          <p className="muted small">Натискай на країни на карті, щоб додати їх або прибрати. Учасників: {form.members.length}.</p>
          <ul className="members">
            {form.members.map((code) => {
              const c = state.countries[code];
              return (
                <li key={code}>
                  <Flag country={c ?? { code }} className="mini" />
                  <span className="grow">{name(c, lang) || code}</span>
                  <button className="link" aria-label={`Прибрати ${name(c, lang) || code}`} onClick={() => setForm({ ...form, members: form.members.filter((m) => m !== code) })}><Icon name="close" size={14} /></button>
                </li>
              );
            })}
            {!form.members.length && <li className="muted">Поки без учасників</li>}
          </ul>
          <div className="actions">
            <button className="primary" disabled={busy || !form.name_uk.trim()} onClick={save}>Зберегти альянс</button>
            {!form.isNew && (
              <button disabled={busy} onClick={async () => {
                if (await ask({ title: `Видалити альянс «${form.name_uk}»?`, text: 'Країни залишаться, зникне лише сам альянс.', ok: 'Видалити', danger: true })
                  && await onDelete(form.id)) { setId(''); setForm(null); }
              }}>
                Видалити</button>
            )}
          </div>
        </>
      )}
    </div>
  );
}

const FRONT_COLORS = ['#d7191c', '#111111', '#ff7f00', '#7b2cbf', '#1f78b4'];

function FrontTab({ draw, state, busy, onSave, onDelete }) {
  const [warName, setWarName] = useState('');
  const [color, setColor] = useState(FRONT_COLORS[0]);
  const [editing, setEditing] = useState(null); // { id, war_name, color }
  const drawingLine = draw.mode === 'line' || draw.mode === 'freeline';
  const fronts = state.fronts ?? [];
  return (
    <div className="admin-body">
      {draw.active && drawingLine ? <DrawControls draw={draw} min={2} /> : !(drawingLine && draw.finished) && (
        <>
          <p className="muted">Лінія фронту - лише позначка на карті. Власників районів вона не змінює.</p>
          <div className="actions even">
            <button className="primary" onClick={() => draw.start('freeline')}>Від руки</button>
            <button onClick={() => draw.start('line')}>Точками</button>
          </div>
        </>
      )}
      {drawingLine && draw.finished && (
        <>
          <label>Назва війни<input value={warName} onChange={(e) => setWarName(e.target.value)} placeholder="Наприклад, Польсько-литовська війна" /></label>
          <ColorChoice value={color} onChange={setColor} />
          <div className="actions even">
            <button className="primary" disabled={busy} onClick={async () => {
              if (await onSave({
                war_name: warName.trim() || 'Фронт', color, geometry: { type: 'LineString', coordinates: draw.coords },
              })) setWarName('');
            }}>Зберегти лінію</button>
            <button disabled={busy} onClick={draw.reset}>Скасувати</button>
          </div>
        </>
      )}
      {fronts.length > 0 && (
        <>
          <h3>Лінії фронту <span className="muted">{fronts.length}</span></h3>
          <ul className="log">
            {fronts.map((f) => (
              <li key={f.id}>
                {editing?.id === f.id ? (
                  <>
                    <input value={editing.war_name} onChange={(e) => setEditing({ ...editing, war_name: e.target.value })} />
                    <ColorChoice value={editing.color} onChange={(c) => setEditing({ ...editing, color: c })} />
                    <div className="actions">
                      <button className="primary" disabled={busy} onClick={async () => { if (await onSave({ ...f, ...editing })) setEditing(null); }}>Зберегти</button>
                      <button onClick={() => setEditing(null)}>Скасувати</button>
                    </div>
                  </>
                ) : (
                  <>
                    <div className="front-name"><span className="dot" style={{ background: f.color || FRONT_COLORS[0] }} /><strong>{f.war_name || 'Фронт'}</strong></div>
                    <button className="link" onClick={() => draw.zoomTo(f.geometry)}>показати</button>
                    <button className="link" onClick={() => setEditing({ id: f.id, war_name: f.war_name ?? '', color: f.color || FRONT_COLORS[0] })}>змінити</button>
                    <button className="link" disabled={busy}
                      onClick={async () => { if (await ask({ title: `Видалити лінію «${f.war_name || 'Фронт'}»?`, ok: 'Видалити', danger: true })) onDelete(f.id); }}>видалити</button>
                  </>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

function ColorChoice({ value, onChange }) {
  return (
    <div className="colors">
      Колір
      {FRONT_COLORS.map((c) => (
        <button key={c} className={`fswatch${c === value ? ' on' : ''}`} style={{ background: c }} onClick={() => onChange(c)}
          aria-label={c} />
      ))}
      <input type="color" value={value} onChange={(e) => onChange(e.target.value)} />
    </div>
  );
}

function PeopleTab({ me, who, notify }) {
  const [rows, setRows] = useState(null);
  const [err, setErr] = useState('');
  const refresh = () => loadStaff().then((r) => { setRows(r); setErr(''); }).catch((e) => setErr(e.message));
  useEffect(() => { refresh(); }, []);
  const [busy, act] = useAct(notify, refresh);
  const order = Object.keys(ROLES);
  const sorted = [...(rows ?? [])].sort((a, b) => order.indexOf(a.role) - order.indexOf(b.role));
  const isOwner = me.role === 'owner' || me.demo;
  return (
    <div className="admin-body">
      <h3>Додати людину</h3>
      <AddPerson busy={busy} onSave={addPerson(act, rows, who)} canOwner={isOwner} />
      {err && <p className="error">{err}</p>}
      <h3>Команда {rows && <span className="muted">{rows.length}</span>}</h3>
      {rows && (isOwner || !rows.some((p) => p.role === 'owner')) && (
        <p className="muted small">Хто скільки змінив і коли був востаннє - <a href="#owner">на сторінці власника</a>.</p>
      )}
      {!rows ? !err && <p className="muted">Завантаження…</p> : !rows.length ? <p className="muted">Поки нікого.</p> : (
        <ul className="log">
          {sorted.map((p) => {
            const self = me.discordId && p.discord_id === me.discordId;
            const other = p.role === 'curator' ? 'admin' : 'curator';
            return (
              <li key={p.discord_id}>
                <div className="line-head"><strong>{p.note || 'без імені'}</strong><span className={`badge role-${p.role}`}>{ROLES[p.role]}{self ? ', це ти' : ''}</span></div>
                <span className="muted">{p.discord_id}</span>
                {!self && (p.role !== 'owner' || isOwner) && (
                  <div className="actions">
                    <button className="link" disabled={busy}
                      onClick={() => act(() => saveStaff({ ...p, role: other }, who), `${p.note || p.discord_id} тепер ${ROLES[other]}`)}>
                      зробити {other === 'admin' ? 'адміном' : 'куратором'}
                    </button>
                    <button className="link" disabled={busy}
                      onClick={async () => { if (await ask({ title: `Зняти роль з ${p.note || p.discord_id}?`, text: 'Людина більше не зможе редагувати карту.', ok: 'Зняти роль', danger: true })) act(() => removeStaff(p.discord_id, who), `З ${p.note || p.discord_id} знято роль`); }}>
                      зняти роль
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <BotSection notify={notify} />
    </div>
  );
}

/** Players the Discord bot read from nicknames («SWE | Швеція») of people with the role «Країна». */
function BotSection({ notify }) {
  const [status, setStatus] = useState(null);
  const [players, setPlayers] = useState([]);
  const [busy, setBusy] = useState(false);
  const refresh = () => Promise.all([loadBotStatus(), loadPlayers()])
    .then(([s, p]) => { setStatus(s); setPlayers(p); }).catch(() => {});
  useEffect(() => { refresh(); }, []);
  const sync = async () => {
    setBusy(true);
    try {
      const r = await runBotSync();
      await refresh();
      if (r?.skipped) notify('Бот щойно оновлювався, спробуй за пів хвилини');
      else notify(`Бот оновив гравців: ${r?.players ?? 0}`);
    } catch (e) {
      await refresh();
      notify(`Бот не зміг оновити: ${e.message ?? e}`, 'error');
    } finally { setBusy(false); }
  };
  const confirmed = players.filter((p) => p.confirmed);
  return (
    <>
      <h3>Гравці з Discord</h3>
      <p className="muted">
        Бот раз на 10 хвилин дивиться, у кого на сервері є роль «🌍 | Країни», і бере країну з ніку: «SWE | Швеція».
      </p>
      {status ? (
        <p className={status.ok === false ? 'error' : 'muted'}>
          Останнє оновлення: {when(status.finished_at)}
          {status.ok === false ? `. Помилка: ${status.error}` : `. Гравців: ${status.players ?? 0}`}
        </p>
      ) : <p className="muted">Бот ще жодного разу не запускався.</p>}
      <button disabled={busy} onClick={sync}>{busy ? 'Оновлюю…' : 'Оновити зараз'}</button>
      {status?.unmatched?.length > 0 && (
        <>
          <p className="muted">Бот не зрозумів ці ніки (треба формат «SWE | Швеція» з кодом країни з адмінки):</p>
          <ul className="log">
            {status.unmatched.map((u, i) => (
              <li key={i}><strong>{u.nick}</strong> <span className="muted">({u.name}) - {u.reason}</span></li>
            ))}
          </ul>
        </>
      )}
      {confirmed.length > 0 && (
        <ul className="log">
          {confirmed.map((p) => (
            <li key={p.discord_id}><strong>{p.country_code}</strong> - {p.display_name}</li>
          ))}
        </ul>
      )}
    </>
  );
}

const WIPE_WORD = 'ВАЙП';

/** A new wipe: the whole map back to the start. Saved first, so a wipe pressed by mistake can be undone. */
function WipeCard({ onChanged, notify, isOwner }) {
  const [mode, setMode] = useState(''); // '', 'wipe' or 'password'
  const [hasPassword, setHasPassword] = useState(null);
  const [word, setWord] = useState('');
  const [password, setPassword] = useState('');
  const [resetCountries, setResetCountries] = useState(false);
  const [progress, setProgress] = useState(''); // what is running now
  const [err, setErr] = useState('');
  const [snaps, setSnaps] = useState(null);
  const refresh = () => Promise.all([
    loadSnapshots().then(setSnaps).catch(() => setSnaps([])),
    wipePasswordSet().then(setHasPassword).catch((e) => setErr(e.message ?? String(e))),
  ]);
  useEffect(() => { refresh(); }, []);
  const noteName = (n) => ({ 'before wipe': 'перед вайпом', 'before restore': 'перед відновленням',
    'before restore districts': 'перед поверненням районів' }[n] ?? n);
  const close = () => { setMode(''); setWord(''); setPassword(''); setErr(''); };

  const step = async (label, fn, okText) => {
    setErr(''); setProgress(label);
    try {
      await fn();
      await onChanged();
      await refresh();
      notify(okText);
    } catch (e) {
      setErr(e.message ?? String(e));
      notify(`Не вдалося: ${e.message ?? e}`, 'error');
    } finally { setProgress(''); }
  };
  const wipe = (e) => {
    e.preventDefault();
    return step('Зберігаю поточну карту і скидаю', async () => {
      await wipeMap({ password, resetCountries });
      close();
    }, 'Новий вайп: карту повернуто до старту. Попередню карту збережено');
  };

  return (
    <div className="admin-body wipe">
      <h3>Новий вайп</h3>
      <p className="muted">
        Повертає всю карту до старту: райони - стартовим власникам, намальовані регіони, обрізані райони й лінії
        фронту - як на початку. Перед цим база зберігає поточну карту, і її можна повернути нижче.
      </p>
      {hasPassword === false && (
        <>
          <p>Вайп захищений паролем, але його ще не задано. Придумай його і дай лише тим, кому довіряєш.</p>
          <WipePassword isSet={false} onDone={refresh} notify={notify} />
        </>
      )}
      {hasPassword && mode === '' && (
        <div className="actions">
          <button className="danger" onClick={() => setMode('wipe')}>Почати новий вайп…</button>
          <button className="link" onClick={() => setMode('password')}>змінити пароль</button>
        </div>
      )}
      {hasPassword && mode === 'password' && <WipePassword isSet needOld={!isOwner} onDone={() => { setMode(''); refresh(); }} notify={notify} />}
      {hasPassword && mode === 'wipe' && (
        <form className="note" onSubmit={wipe} autoComplete="off">
          <label className="check">
            <input type="checkbox" checked={resetCountries} onChange={(e) => setResetCountries(e.target.checked)} />
            Також видалити країни, створені за сезон, і зняти всі васалітети
          </label>
          <label>Щоб підтвердити, напиши <strong>{WIPE_WORD}</strong>
            <input value={word} onChange={(e) => setWord(e.target.value)} placeholder={WIPE_WORD} autoComplete="off" />
          </label>
          <label>Пароль вайпу
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="off" />
          </label>
          <div className="actions">
            <button className="danger" disabled={!!progress || !password || word.trim().toUpperCase() !== WIPE_WORD}>Скинути карту</button>
            <button type="button" disabled={!!progress} onClick={close}>Скасувати</button>
          </div>
        </form>
      )}
      {err && <p className="error" role="alert">{err}</p>}
      {progress && <p className="muted">{progress}…</p>}

      <h3>Збережені карти</h3>
      {!snaps ? <p className="muted">Завантаження…</p> : !snaps.length ? <p className="muted">Поки немає.</p> : (
        <ul className="log">
          {snaps.map((s) => (
            <li key={s.id}>
              <strong>{when(s.created_at)}</strong> <span className="muted">{noteName(s.note)}</span>
              <div className="actions">
                <button className="link" disabled={!!progress} onClick={async () => {
                  if (!(await ask({ title: `Повернути карту від ${when(s.created_at)}?`, text: 'Поточну карту теж буде збережено.', ok: 'Повернути' }))) return;
                  step('Повертаю карту', () => restoreSnapshot(s.id), 'Карту повернуто');
                }}>повернути цю карту</button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Shown to an admin while the connected database is empty or was filled only part of the way. */
function SeedCard({ onChanged, notify }) {
  const [status, setStatus] = useState(null);
  const [progress, setProgress] = useState(null); // { label, done, total }
  const [err, setErr] = useState('');
  const check = () => seedStatus().then(setStatus).catch((e) => setErr(e.message));
  useEffect(() => { check(); }, []);
  if ((!status || status.complete) && !progress && !err) return null;
  const empty = status && status.have.countries === 0;
  const start = async () => {
    setErr('');
    try {
      const r = await seedDatabase((label, done, total) => setProgress({ label, done, total }));
      setProgress(null);
      await check();
      await onChanged();
      notify(r.skipped ? `Базу заповнено, але ${r.skipped} записів не вдалося зберегти (подробиці в консолі браузера)` : `Базу заповнено: ${r.countries} країн, ${r.sectors} районів`, r.skipped ? 'error' : 'ok');
    } catch (e) {
      setErr(`${e.message ?? e}. Натисни кнопку ще раз: уже записане не дублюється, заповнення продовжиться.`);
      setProgress(null);
    }
  };
  return (
    <div className="note seed">
      {empty ? (
        <span><strong>База даних порожня.</strong> Заповни її стартовою картою вайпу (усі країни, райони, альянси,
          окуповані території). Це роблять один раз; займе 1-2 хвилини, не закривай сторінку.</span>
      ) : status && (
        <span><strong>Базу заповнено не до кінця</strong> (районів {status.have.sectors.toLocaleString('uk')} з{' '}
          {status.want.sectors.toLocaleString('uk')}, альянсів {status.have.alliances} з {status.want.alliances}).
          Натисни «Продовжити»: уже записане не дублюється.</span>
      )}
      {progress ? (
        <div className="progress">
          <div style={{ width: `${Math.round((100 * progress.done) / Math.max(1, progress.total))}%` }} />
          <span>{progress.label}: {progress.done} / {progress.total}</span>
        </div>
      ) : (
        <button className="primary" onClick={start}>{empty ? 'Заповнити базу' : 'Продовжити заповнення'}</button>
      )}
      {err && <p className="error">{err}</p>}
    </div>
  );
}
