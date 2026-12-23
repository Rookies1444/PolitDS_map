import { useEffect, useMemo, useState } from 'react';
import {
  whoAmI, onAuthChange, signIn, signOut, updateSectors, updateCountry, setOverlord, saveAlliance, deleteAlliance, createCountry, loadLog, uploadFlag, seedStatus, seedDatabase,
  saveFront, deleteFront, loadStaff, saveStaff, removeStaff, loadBotStatus, loadPlayers, runBotSync, wipeMap, wipePasswordSet, setWipePassword, loadSnapshots, restoreSnapshot, restoreDistricts, undo, exportLocal, clearLocal, applyDraw,
} from './api.js';
import { createPortal } from 'react-dom';
import Flag from './Flag.jsx';
import { groupLog, groupTitle, filterLog, sectorsToUndo, changedSince } from './log.js';
import { ask, CountryPicker, countryName, Icon, Segmented } from './ui.jsx';

const name = countryName;

/** Longer help that opens on demand, so the panel is not a wall of text. */
function Hint({ title = 'Як це працює', children }) {
  return <details className="hint"><summary>{title}<Icon name="chevron" size={14} /></summary><div>{children}</div></details>;
}

const TABS = [
  ['territory', 'Території'], ['draw', 'Межі'], ['front', 'Фронт'],
  ['country', 'Країни', true], ['alliance', 'Альянси', true], ['people', 'Люди', true], ['log', 'Журнал'],
];
const ROLES = { admin: 'адмін', curator: 'куратор' };

export default function Admin({ state, picked, pickedInfo, onClearPicked, onPickRegion, onChanged, lang, draw }) {
  const [me, setMe] = useState(null);
  const [tab, setTabRaw] = useState('territory');
  const [target, setTarget] = useState('');
  const [busy, setBusy] = useState(false);
  const [authError, setAuthError] = useState('');
  const [folded, setFolded] = useState(false); // phone: only the panel's header, the map is free
  const [toast, setToast] = useState(null); // { text, kind: 'ok' | 'error', id }
  const notify = (text, kind = 'ok') => setToast({ text, kind, id: Date.now() });
  useEffect(() => {
    if (!toast) return undefined;
    const t = setTimeout(() => setToast(null), toast.kind === 'error' ? 10000 : 4500);
    return () => clearTimeout(t);
  }, [toast]);

  useEffect(() => {
    const refresh = () => whoAmI().then((m) => { setMe(m); setAuthError(''); }).catch((e) => setAuthError(e.message ?? String(e)));
    refresh();
    return onAuthChange(refresh);
  }, []);

  const countries = useMemo(
    () => Object.values(state.countries).sort((a, b) => name(a, lang).localeCompare(name(b, lang))),
    [state, lang],
  );

  const vassals = useMemo(() => Object.values(state.countries).filter((c) => c.overlord), [state]);

  if (!me) {
    return (
      <aside className="admin login">
        <h2>Адмінка</h2>
        {authError ? (
          <>
            <p className="error">Не вдалося перевірити вхід: {authError}</p>
            <button onClick={() => window.location.reload()}>Спробувати ще раз</button>
          </>
        ) : <p className="muted">Перевіряю вхід…</p>}
      </aside>
    );
  }
  if (!me.demo && !me.signedIn) {
    return (
      <aside className="admin login">
        <h2>Адмінка</h2>
        <p className="muted">Увійди через Discord, щоб редагувати карту.</p>
        {authError && <p className="error">Вхід не вдався: {authError}</p>}
        {me.problem && <p className="error">Вхід не вдався: {me.problem}</p>}
        <button className="primary" onClick={() => signIn().catch((e) => setAuthError(e.message ?? String(e)))}>Увійти через Discord</button>
        <a className="back" href={import.meta.env.BASE_URL}>До карти</a>
      </aside>
    );
  }
  if (!me.demo && !me.role) {
    return (
      <aside className="admin login">
        <h2>Адмінка</h2>
        <p>Ти увійшов як {me.name}, але не маєш ролі куратора чи адміна.</p>
        <p className="muted">Discord ID: {me.discordId}. Передай його адміну.</p>
        <button onClick={signOut}>Вийти</button>
        <a className="back" href={import.meta.env.BASE_URL}>До карти</a>
      </aside>
    );
  }
  const isAdmin = me.role === 'admin';
  const setTab = async (next) => {
    setFolded(false);
    if (next === tab) return;
    if (draw.points > 0 && !(await ask({
      title: 'Покинути малюнок?', text: 'Він ще не збережений і зникне.', ok: 'Покинути', danger: true }))) return;
    if (draw.active || draw.points) draw.reset();
    setTabRaw(next);
  };
  const who = me.name ?? 'demo';

  /** Runs a change, reloads the map and tells the admin how it went. Returns true on success. */
  const run = async (fn, okText) => {
    setBusy(true);
    try {
      const result = await fn();
      await onChanged();
      const text = typeof okText === 'function' ? okText(result) : okText;
      if (text) notify(text);
      return true;
    } catch (e) {
      notify(`Не вдалося: ${e.message ?? e}`, 'error');
      return false;
    } finally {
      setBusy(false);
    }
  };

  const cname = (code) => name(state.countries[code], lang) || code;
  const pickedOwners = [...new Set(pickedInfo.map((p) => p.owner))].filter(Boolean);
  const newVassals = pickedOwners.filter((c) => c !== target);
  const freeVassal = (code) => run(() => setOverlord([code], null, who), `${cname(code)} більше не васал`);
  const apply = (mode) => {
    const n = pickedInfo.length;
    let owners = pickedOwners;
    // say so when there is nothing to change, instead of reporting success
    if (mode === 'vassal') {
      owners = owners.filter((c) => c !== target);
      if (!owners.length) {
        notify(`Виділені райони вже належать країні ${cname(target)}. Виділи район майбутнього васала, а в полі «Країна» вибери сюзерена.`, 'error');
        return;
      }
      const loop = owners.find((c) => isUnder(state.countries, target, c));
      if (loop) {
        notify(`${cname(target)} сама є васалом країни ${cname(loop)}. Спершу зніми той васалітет.`, 'error');
        return;
      }
    }
    if (mode === 'free') {
      const none = owners;
      owners = owners.filter((c) => state.countries[c]?.overlord);
      if (!owners.length) { notify(`${none.map(cname).join(', ')}: ця країна не є васалом.`, 'error'); return; }
    }
    const texts = {
      transfer: `${districts(n)} передано країні ${cname(target)}`,
      occupy: `${cname(target)} тепер контролює ${districts(n)}`,
      liberate: `${districts(n)} звільнено`,
      vassal: `${owners.map(cname).join(', ')} - тепер ${owners.length > 1 ? 'васали' : 'васал'} країни ${cname(target)}`,
      free: `${owners.map(cname).join(', ')} більше не ${owners.length > 1 ? 'васали' : 'васал'}`,
    };
    return run(() => applyNow(mode, owners), texts[mode]);
  };
  const applyNow = async (mode, owners) => {
    if (mode === 'vassal' || mode === 'free') {
      // the owners of the picked districts become vassals of the chosen country (or independent again)
      await setOverlord(owners, mode === 'vassal' ? target : null, who);
      onClearPicked();
      return;
    }
    const changes = pickedInfo.map((p) => {
      const prev = { owner: p.owner, controller: p.controller };
      const orig = p.overlay ? undefined : p.iso;
      if (mode === 'transfer') return { sid: p.sid, owner: target, controller: target, prev, orig };
      if (mode === 'occupy') return { sid: p.sid, owner: p.owner, controller: target, prev, orig };
      return { sid: p.sid, owner: p.owner, controller: p.owner, prev, orig }; // liberate
    });
    await updateSectors(changes, who);
    onClearPicked();
  };

  const summary = tab === 'territory' && picked.size > 0 ? `виділено: ${picked.size}` : TABS.find(([id]) => id === tab)[1];
  return (
    <aside className={`admin${folded ? ' folded' : ''}${draw.active ? ' drawing' : ''}`}>
      <div className="admin-head">
        <h2>Адмінка</h2>
        <span className="muted summary">{summary}</span>
        <span className="role">{me.demo ? 'демо' : ROLES[me.role] ?? me.role}</span>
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
        <div className="admin-body">
          <p className="muted">
            Натисни на райони на карті, щоб виділити їх (ще раз - зняти).
            <span className="mouse-only"> Shift + клік виділяє всю область.</span>
          </p>
          <div className="picked">
            <div className="picked-head">
              <span>Виділено: <strong>{districts(picked.size)}</strong></span>
              {picked.size > 0 && <button className="link" onClick={onClearPicked}>очистити</button>}
            </div>
            {pickedInfo.length > 0 && (
              <ul className="picked-list">
                {pickedInfo.slice(0, 6).map((p) => (
                  <li key={p.sid}><span>{p.name}</span>
                    <span className="muted">{p.owner}{p.controller !== p.owner ? ` / ${p.controller}` : ''}</span></li>
                ))}
                {pickedInfo.length > 6 && <li className="muted">і ще {pickedInfo.length - 6}</li>}
              </ul>
            )}
            {pickedInfo.at(-1)?.rid && (
              <button className="link" onClick={() => onPickRegion(pickedInfo.at(-1).rid)}>
                + вся область{state.regions?.[pickedInfo.at(-1).rid] ? ` ${state.regions[pickedInfo.at(-1).rid]}` : ''}</button>
            )}
          </div>
          <label>
            Країна
            <CountryPicker countries={countries} value={target} onChange={setTarget} lang={lang} />
          </label>
          <div className="actions even">
            <button className="primary" disabled={busy || !target || !picked.size} onClick={() => apply('transfer')}
              title="Район стає частиною країни">Передати</button>
            <button disabled={busy || !target || !picked.size} onClick={() => apply('occupy')}
              title="Власник той самий, але район контролює інша країна">Окупувати</button>
            <button disabled={busy || !picked.size} onClick={() => apply('liberate')}
              title="Контроль повертається власнику">Звільнити</button>
          </div>
          {picked.size > 0 && !target && <p className="muted small">Щоб передати чи окупувати, вибери країну.</p>}
          {isAdmin && (
            <div className="actions even">
              <button disabled={busy || !target || !picked.size} onClick={() => apply('vassal')}
                title="Країни-власники виділених районів стають васалами вибраної країни (колір - відтінок її кольору)">Зробити васалом</button>
              <button disabled={busy || !picked.size} onClick={() => apply('free')}
                title="Країни-власники виділених районів більше не васали">Зняти васалітет</button>
            </div>
          )}
          {isAdmin && target && newVassals.length > 0 && (
            <p className="muted small">Васал: {newVassals.map(cname).join(', ')}. Сюзерен: {cname(target)}.</p>
          )}
          {isAdmin && (
            <NewCountryFromPicked picked={pickedInfo} state={state} busy={busy}
              onCreate={(country) => run(async () => {
                const changes = pickedInfo.map((p) => ({
                  sid: p.sid, owner: country.code, controller: country.code,
                  prev: { owner: p.owner, controller: p.controller }, orig: p.overlay ? undefined : p.iso,
                }));
                await createCountry(country, changes, who);
                onClearPicked();
              }, `Країну «${country.name_uk}» (${country.code}) створено, їй передано ${districts(pickedInfo.length)}`)} />
          )}
          {vassals.length > 0 && (
            <Hint title={`Васали (${vassals.length})`}>
              <ul className="plain">{vassals.map((c) => (
                <li key={c.code} className="row">
                  <span className="grow">{name(c, lang)} (сюзерен: {name(state.countries[c.overlord], lang) || c.overlord})</span>
                  {isAdmin && <button className="link" disabled={busy} onClick={() => freeVassal(c.code)}>зняти</button>}
                </li>
              ))}</ul>
            </Hint>
          )}
        </div>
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
        <AllianceEditor state={state} countries={countries} lang={lang} busy={busy}
          onSave={(a) => run(() => saveAlliance(a, state.alliances, who), `Альянс «${a.name_uk || a.name_en}» збережено`)}
          onDelete={(id) => run(() => deleteAlliance(id, state.alliances, who), 'Альянс видалено')} />
      )}

      {tab === 'country' && isAdmin && (
        <CountryEditor countries={countries} state={state} lang={lang} busy={busy}
          onSave={(code, patch) => run(() => updateCountry(code, patch, who),
            `${state.countries[code] ? 'Зміни країни' : 'Країну'} ${patch.name_uk || cname(code)} ${state.countries[code] ? 'збережено' : 'створено'}`)} />
      )}

      {tab === 'log' && <Log countries={countries} state={state} lang={lang} onUndo={(entry) => run(() => undo(entry, who), 'Зміну скасовано')} />}
      {tab === 'log' && isAdmin && !me.demo && <WipeCard onChanged={onChanged} notify={notify} />}

      </div>
      {toast && createPortal(
        <div key={toast.id} className={`toast ${toast.kind}`} role={toast.kind === 'error' ? 'alert' : 'status'} onClick={() => setToast(null)}>
          <span>{toast.kind === 'ok' ? '✓' : '!'}</span><div>{toast.text}</div>
        </div>, document.body)}
      <div className="admin-foot">
        {me.demo ? (
          <>
            <button onClick={exportLocal}>Вивантажити зміни</button>
            <button onClick={async () => {
              if (await ask({ title: 'Скинути всі локальні зміни?', ok: 'Скинути', danger: true })) { clearLocal(); onChanged(); }
            }}>Скинути</button>
          </>
        ) : (
          <button onClick={signOut}>Вийти ({me.name})</button>
        )}
        <a href={import.meta.env.BASE_URL}>До карти</a>
      </div>
    </aside>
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

function CountryEditor({ countries, state, lang, busy, onSave }) {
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
        <CountryPicker countries={countries} value={code} onChange={setCode} lang={lang} />
      </label>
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

function Log({ countries, state, lang, onUndo }) {
  const [rows, setRows] = useState(null);
  const [err, setErr] = useState('');
  const [done, setDone] = useState(() => new Set());
  const [openKeys, setOpenKeys] = useState(() => new Set());
  const [shown, setShown] = useState(LOG_PAGE);
  const refresh = () => loadLog().then((r) => { setRows(r); setErr(''); }).catch((e) => setErr(e.message));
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
  const time = (t) => new Date(t).toLocaleString('uk-UA', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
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
        {groups.slice(0, shown).map((g) => {
          const many = g.items.length > 1;
          const open = openKeys.has(g.key);
          const allUndone = g.items.every(isUndone);
          const canUndo = g.items.some((r) => r.undo && !isUndone(r));
          return (
            <li key={g.key} className={allUndone ? 'undone' : ''}>
              {many ? (
                <button className={`log-head${open ? ' open' : ''}`} aria-expanded={open} onClick={() => toggle(g.key)}>
                  <span className="muted">{time(g.at)} · {g.who}</span>
                  <span className="count">{g.items.length}<Icon name="chevron" size={14} /></span>
                </button>
              ) : <div className="log-head"><span className="muted">{time(g.at)} · {g.who}</span></div>}
              <div>{groupTitle(g)}</div>
              {allUndone ? <span className="muted">скасовано</span> : canUndo && (
                <button className="link" onClick={() => undoItems(g.items)}>{many ? 'скасувати все' : 'скасувати'}</button>
              )}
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
          );
        })}
      </ul>
      {groups.length > shown && (
        <button className="link" onClick={() => setShown((n) => n + LOG_PAGE)}>показати ще ({groups.length - shown})</button>
      )}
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

function AllianceEditor({ state, countries, lang, busy, onSave, onDelete }) {
  const [id, setId] = useState('');
  const [form, setForm] = useState(null);
  const [add, setAdd] = useState('');
  // refill the form only when another alliance is chosen or its saved data changed, not on every map reload
  const found = state.alliances.find((a) => a.id === id);
  const saved = found ? JSON.stringify(found) : '';
  useEffect(() => { if (saved) setForm(JSON.parse(saved)); }, [id, saved]);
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
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({ discord_id: '', note: '', role: 'curator' });
  const refresh = () => loadStaff().then(setRows).catch((e) => setErr(e.message));
  useEffect(() => { refresh(); }, []);
  const act = async (fn, okText) => {
    setBusy(true); setErr('');
    try { await fn(); await refresh(); if (okText) notify(okText); } catch (e) { notify(`Не вдалося: ${e.message ?? e}`, 'error'); } finally { setBusy(false); }
  };
  const roleName = (r) => ROLES[r] ?? r;
  return (
    <div className="admin-body">
      <h3>Додати людину</h3>
      <Hint title="Хто що може і де взяти Discord ID">
        <p>Куратор змінює території, межі й лінії фронту. Адмін може все, зокрема країни, альянси і цей список.</p>
        <p>Discord ID: у Discord увімкни «Режим розробника» (Налаштування → Розширені), потім права кнопка по людині →
          «Копіювати ID». Людина також побачить свій ID, якщо увійде в адмінку без ролі.</p>
      </Hint>
      <label>Discord ID<input value={form.discord_id} inputMode="numeric" placeholder="123456789012345678"
        onChange={(e) => setForm({ ...form, discord_id: e.target.value })} /></label>
      <label>Хто це (нік, для себе)<input value={form.note} placeholder="Наприклад, Іван"
        onChange={(e) => setForm({ ...form, note: e.target.value })} /></label>
      <Segmented label="Роль" value={form.role} options={[['curator', 'Куратор'], ['admin', 'Адмін']]} onChange={(role) => setForm({ ...form, role })} />
      <button className="primary" disabled={busy || !form.discord_id.trim()}
        onClick={() => act(async () => { await saveStaff(form, who); setForm({ discord_id: '', note: '', role: 'curator' }); },
          `${form.note.trim() || form.discord_id.trim()} тепер ${roleName(form.role)}`)}>
        Додати
      </button>
      {err && <p className="error">{err}</p>}
      <h3>Куратори й адміни</h3>
      {!rows ? <p className="muted">Завантаження…</p> : !rows.length ? <p className="muted">Поки нікого.</p> : (
        <ul className="log">
          {rows.map((p) => {
            const self = me.discordId && p.discord_id === me.discordId;
            return (
              <li key={p.discord_id}>
                <strong>{p.note || 'без імені'}</strong> <span className="muted">{p.discord_id}</span>
                <div className="actions">
                  <span>{roleName(p.role)}{self ? ' (це ти)' : ''}</span>
                  {!self && (
                    <>
                      <button className="link" disabled={busy}
                        onClick={() => act(() => saveStaff({ ...p, role: p.role === 'admin' ? 'curator' : 'admin' }, who),
                          `${p.note || p.discord_id} тепер ${roleName(p.role === 'admin' ? 'curator' : 'admin')}`)}>
                        зробити {p.role === 'admin' ? 'куратором' : 'адміном'}
                      </button>
                      <button className="link" disabled={busy}
                        onClick={async () => { if (await ask({ title: `Зняти роль з ${p.note || p.discord_id}?`, text: 'Людина більше не зможе редагувати карту.', ok: 'Зняти роль', danger: true })) act(() => removeStaff(p.discord_id, who), `З ${p.note || p.discord_id} знято роль`); }}>
                        зняти роль
                      </button>
                    </>
                  )}
                </div>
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
  const when = (t) => (t ? new Date(t).toLocaleString('uk-UA', { dateStyle: 'short', timeStyle: 'short' }) : '-');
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

/** "1 район", "3 райони", "12 районів" */
function districts(n) {
  const m10 = n % 10, m100 = n % 100;
  const w = m10 === 1 && m100 !== 11 ? 'район' : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? 'райони' : 'районів';
  return `${n} ${w}`;
}

const WIPE_WORD = 'ВАЙП';

/** Sets or changes the password that a new wipe asks for. The database keeps only its hash. */
function WipePassword({ isSet, onDone, notify }) {
  const [old, setOld] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const save = async (e) => {
    e.preventDefault();
    if (next !== again) { setErr('Паролі не збігаються.'); return; }
    setBusy(true); setErr('');
    try {
      await setWipePassword(next, old);
      notify(isSet ? 'Пароль вайпу змінено' : 'Пароль вайпу задано');
      onDone();
    } catch (x) { setErr(x.message ?? String(x)); setBusy(false); }
  };
  return (
    <form className="note" onSubmit={save} autoComplete="off">
      {isSet && <label>Старий пароль<input type="password" autoComplete="off" value={old} onChange={(e) => setOld(e.target.value)} /></label>}
      <label>Новий пароль (від 8 символів)<input type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} /></label>
      <label>Ще раз<input type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} /></label>
      {err && <p className="error" role="alert">{err}</p>}
      <div className="actions">
        <button className="primary" disabled={busy || next.length < 8 || !again || (isSet && !old)}>Зберегти пароль</button>
        {isSet && <button type="button" onClick={onDone}>Скасувати</button>}
      </div>
    </form>
  );
}

/** A new wipe: the whole map back to the start. Saved first, so a wipe pressed by mistake can be undone. */
function WipeCard({ onChanged, notify }) {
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
  const when = (t) => new Date(t).toLocaleString('uk-UA', { dateStyle: 'short', timeStyle: 'short' });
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
      {hasPassword && mode === 'password' && <WipePassword isSet onDone={() => { setMode(''); refresh(); }} notify={notify} />}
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
