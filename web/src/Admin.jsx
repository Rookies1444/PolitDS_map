import { useEffect, useMemo, useState } from 'react';
import {
  whoAmI, onAuthChange, signIn, signOut, updateSectors, updateCountry, setOverlord, saveAlliance, deleteAlliance, createCountry, loadLog, uploadFlag, seedStatus, seedDatabase,
  saveFront, deleteFront, loadStaff, saveStaff, removeStaff, loadBotStatus, loadPlayers, runBotSync, wipeMap, putStartDrawings, loadSnapshots, restoreSnapshot, restoreDistricts, undo, exportLocal, clearLocal, applyDraw,
} from './api.js';
import Flag from './Flag.jsx';

const name = (c, lang) => (c ? (lang === 'en' ? c.name_en : c.name_uk) || c.code : '');

/** Country chooser with a search box: type a few letters of the name or the code. */
export function CountryPicker({ countries, value, onChange, lang, placeholder = 'Пошук країни…', allowNone }) {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const current = countries.find((c) => c.code === value);
  const needle = q.trim().toLowerCase();
  // exact code first, then names that start with the text, then anything that contains it
  const rank = (c) => {
    if (c.code.toLowerCase() === needle) return 0;
    if ([c.name_uk, c.name_en].some((x) => x && x.toLowerCase().startsWith(needle))) return 1;
    return 2;
  };
  const list = needle
    ? countries.filter((c) => [c.code, c.name_uk, c.name_en].some((x) => x && x.toLowerCase().includes(needle)))
      .sort((a, b) => rank(a) - rank(b))
    : countries;
  const choose = (code) => { onChange(code); setQ(''); setOpen(false); };
  return (
    <div className="picker">
      <input
        value={open ? q : current ? `${name(current, lang)} (${current.code})` : ''}
        placeholder={placeholder}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onChange={(e) => { setQ(e.target.value); setOpen(true); }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && list[0]) { e.preventDefault(); choose(list[0].code); }
          if (e.key === 'Escape') { setOpen(false); e.target.blur(); }
        }}
      />
      {open && (
        <ul className="picker-list">
          {allowNone && <li onMouseDown={() => choose('')}><span className="muted">немає</span></li>}
          {list.slice(0, 60).map((c) => (
            <li key={c.code} className={c.code === value ? 'on' : ''} onMouseDown={() => choose(c.code)}>
              <Flag country={c} className="mini" />
              {name(c, lang)} <span className="muted">{c.code}</span>
            </li>
          ))}
          {!list.length && <li className="muted">Нічого не знайдено</li>}
        </ul>
      )}
    </div>
  );
}

export default function Admin({ state, picked, pickedInfo, onClearPicked, onPickRegion, onChanged, lang, draw }) {
  const [me, setMe] = useState(null);
  const [tab, setTabRaw] = useState('territory');
  const [target, setTarget] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [toast, setToast] = useState(null); // { text, kind: 'ok' | 'error', id }
  const notify = (text, kind = 'ok') => setToast({ text, kind, id: Date.now() });
  useEffect(() => {
    if (!toast) return undefined;
    const t = setTimeout(() => setToast(null), toast.kind === 'error' ? 8000 : 4500);
    return () => clearTimeout(t);
  }, [toast]);

  useEffect(() => {
    const refresh = () => whoAmI().then(setMe).catch((e) => setError(e.message));
    refresh();
    return onAuthChange(refresh);
  }, []);

  const countries = useMemo(
    () => Object.values(state.countries).sort((a, b) => name(a, lang).localeCompare(name(b, lang))),
    [state, lang],
  );

  const vassals = useMemo(() => Object.values(state.countries).filter((c) => c.overlord), [state]);

  if (!me) return <aside className="admin">…</aside>;
  if (!me.demo && !me.signedIn) {
    return (
      <aside className="admin">
        <h2>Адмінка</h2>
        <p className="muted">Увійди через Discord, щоб редагувати карту.</p>
        {me.problem && <p className="error">Вхід не вдався: {me.problem}</p>}
        <button className="primary" onClick={signIn}>Увійти через Discord</button>
      </aside>
    );
  }
  if (!me.demo && !me.role) {
    return (
      <aside className="admin">
        <h2>Адмінка</h2>
        <p>Ти увійшов як {me.name}, але не маєш ролі куратора чи адміна.</p>
        <p className="muted">Discord ID: {me.discordId}. Передай його адміну.</p>
        <button onClick={signOut}>Вийти</button>
      </aside>
    );
  }
  const isAdmin = me.role === 'admin';
  const setTab = (next) => { if (draw.active || draw.points) draw.reset(); setTabRaw(next); };
  const who = me.name ?? 'demo';

  /** Runs a change, reloads the map and tells the admin how it went. Returns true on success. */
  const run = async (fn, okText) => {
    setBusy(true);
    setError('');
    try {
      const result = await fn();
      await onChanged();
      const text = typeof okText === 'function' ? okText(result) : okText;
      if (text) notify(text);
      return true;
    } catch (e) {
      const msg = e.message ?? String(e);
      setError(msg);
      notify(`Не вдалося: ${msg}`, 'error');
      return false;
    } finally {
      setBusy(false);
    }
  };

  const cname = (code) => name(state.countries[code], lang) || code;
  const apply = (mode) => {
    const n = pickedInfo.length;
    const owners = [...new Set(pickedInfo.map((p) => p.owner))].filter((c) => c !== target);
    const texts = {
      transfer: `${districts(n)} передано країні ${cname(target)}`,
      occupy: `${cname(target)} тепер контролює ${districts(n)}`,
      liberate: `${districts(n)} звільнено`,
      vassal: `${owners.map(cname).join(', ')} - тепер васал ${cname(target)}`,
      free: `${owners.map(cname).join(', ')} більше не васал`,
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

  return (
    <aside className="admin">
      <div className="admin-head">
        <h2>Адмінка</h2>
        <span className="role">{me.demo ? 'демо' : me.role}</span>
      </div>
      {me.demo && (
        <p className="note">
          Supabase ще не підключений: зміни зберігаються лише в цьому браузері. Їх можна вивантажити у файл.
        </p>
      )}
      {isAdmin && !me.demo && <SeedCard onChanged={onChanged} notify={notify} />}
      <div className="tabs">
        <button className={tab === 'territory' ? 'on' : ''} onClick={() => setTab('territory')}>Території</button>
        <button className={tab === 'draw' ? 'on' : ''} onClick={() => setTab('draw')}>Межі</button>
        <button className={tab === 'front' ? 'on' : ''} onClick={() => setTab('front')}>Фронт</button>
        {isAdmin && <button className={tab === 'country' ? 'on' : ''} onClick={() => setTab('country')}>Країни</button>}
        {isAdmin && <button className={tab === 'alliance' ? 'on' : ''} onClick={() => setTab('alliance')}>Альянси</button>}
        {isAdmin && <button className={tab === 'people' ? 'on' : ''} onClick={() => setTab('people')}>Люди</button>}
        <button className={tab === 'log' ? 'on' : ''} onClick={() => setTab('log')}>Журнал</button>
      </div>

      {tab === 'territory' && (
        <div className="admin-body">
          <p className="muted">
            Клікни по районах на карті, щоб виділити їх (ще раз - зняти). Утримуй Shift і клікни, щоб виділити всю область.
          </p>
          <div className="picked">
            Виділено: <strong>{picked.size}</strong>
            {picked.size > 0 && <button className="link" onClick={onClearPicked}>очистити</button>}
          </div>
          {pickedInfo.length > 0 && (
            <ul className="picked-list">
              {pickedInfo.slice(0, 8).map((p) => (
                <li key={p.sid}>{p.name} <span className="muted">({p.owner}{p.controller !== p.owner ? ` / ${p.controller}` : ''})</span></li>
              ))}
              {pickedInfo.length > 8 && <li className="muted">і ще {pickedInfo.length - 8}</li>}
            </ul>
          )}
          {pickedInfo.length === 1 && pickedInfo[0].rid && (
            <button onClick={() => onPickRegion(pickedInfo[0].rid)}>Виділити всю область</button>
          )}
          <label>
            Країна
            <CountryPicker countries={countries} value={target} onChange={setTarget} lang={lang} />
          </label>
          <div className="actions">
            <button className="primary" disabled={busy || !target || !picked.size} onClick={() => apply('transfer')}
              title="Район стає частиною країни">Передати</button>
            <button disabled={busy || !target || !picked.size} onClick={() => apply('occupy')}
              title="Власник той самий, але район контролює інша країна">Окупувати</button>
            <button disabled={busy || !picked.size} onClick={() => apply('liberate')}
              title="Контроль повертається власнику">Звільнити</button>
          </div>
          <div className="actions">
            <button disabled={busy || !target || !picked.size} onClick={() => apply('vassal')}
              title="Країни-власники виділених районів стають васалами вибраної країни (колір - відтінок її кольору)">Зробити васалом</button>
            <button disabled={busy || !picked.size} onClick={() => apply('free')}
              title="Країни-власники виділених районів більше не васали">Зняти васалітет</button>
          </div>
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
            <p className="muted">
              Васали: {vassals.map((c) => `${name(c, lang)} → ${name(state.countries[c.overlord], lang) || c.overlord}`).join('; ')}
            </p>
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

      {tab === 'log' && <Log who={who} onUndo={(entry) => run(() => undo(entry, who), 'Зміну скасовано')} />}
      {tab === 'log' && isAdmin && !me.demo && <WipeCard onChanged={onChanged} notify={notify} />}

      {error && <p className="error">{error}</p>}
      {toast && (
        <div key={toast.id} className={`toast ${toast.kind}`} role="status" onClick={() => setToast(null)}>
          <span>{toast.kind === 'ok' ? '✓' : '!'}</span> {toast.text}
        </div>
      )}
      <div className="admin-foot">
        {me.demo ? (
          <>
            <button onClick={exportLocal}>Вивантажити зміни</button>
            <button onClick={() => { if (confirm('Скинути всі локальні зміни?')) { clearLocal(); onChanged(); } }}>Скинути</button>
          </>
        ) : (
          <button onClick={signOut}>Вийти ({me.name})</button>
        )}
        <a href={import.meta.env.BASE_URL}>До карти</a>
      </div>
    </aside>
  );
}

function CountryEditor({ countries, state, lang, busy, onSave }) {
  const [code, setCode] = useState('');
  const [form, setForm] = useState(null);
  const [newCode, setNewCode] = useState('');

  useEffect(() => {
    const c = state.countries[code];
    setForm(c ? {
      name_uk: c.name_uk ?? '', name_en: c.name_en ?? '', color: c.color ?? '#999999', flag_url: c.flag_url ?? '',
      overlord: c.overlord ?? '', population: c.population ?? '', gdp_musd: c.gdp_musd ?? '',
      avg_salary: c.avg_salary ?? '', avg_tax: c.avg_tax ?? '', is_active: c.is_active !== false,
    } : null);
  }, [code, state]);

  const num = (v) => (v === '' || v == null ? null : Number(v));
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  const save = () => onSave(code, {
    name_uk: form.name_uk, name_en: form.name_en, color: form.color, flag_url: form.flag_url || null,
    overlord: form.overlord || null, population: num(form.population), gdp_musd: num(form.gdp_musd),
    avg_salary: num(form.avg_salary), avg_tax: num(form.avg_tax), is_active: form.is_active,
  });
  const create = () => {
    const c = newCode.trim().toUpperCase();
    if (!/^[A-Z0-9]{3}$/.test(c)) return alert('Код - три латинські літери, як у ніках (наприклад PMR).');
    if (state.countries[c]) return setCode(c);
    onSave(c, { name_uk: c, name_en: c, color: '#888888' });
    setCode(c);
    setNewCode('');
  };
  const [uploading, setUploading] = useState(false);
  const [flagErr, setFlagErr] = useState('');
  const upload = async (file) => {
    if (!file) return;
    setUploading(true); setFlagErr('');
    try {
      setForm((f) => ({ ...f, flag_url: '' }));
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
      <div className="row">
        <input placeholder="Новий код, напр. PMR" value={newCode} onChange={(e) => setNewCode(e.target.value)} maxLength={3} />
        <button onClick={create}>Створити</button>
      </div>
      {form && (
        <>
          <div className="row">
            <Flag country={{ ...state.countries[code], color: form.color, flag_url: form.flag_url }} className="flag" />
            <input type="color" value={form.color} onChange={set('color')} title="Колір на карті" />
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
            <p className="muted">Після вибору прапора натисни «Зберегти» внизу.</p>
          </div>
          <label>
            Сюзерен (для маріонеток і колоній)
            <CountryPicker countries={countries.filter((c) => c.code !== code)} value={form.overlord} allowNone
              placeholder="немає" onChange={(v) => setForm({ ...form, overlord: v })} lang={lang} />
          </label>
          <label>Населення<input type="number" value={form.population} onChange={set('population')} /></label>
          <label>ВВП, млн $<input type="number" value={form.gdp_musd} onChange={set('gdp_musd')} /></label>
          <label>Середня зарплата, $<input type="number" value={form.avg_salary} onChange={set('avg_salary')} /></label>
          <label>Середній податок на фізособу, %<input type="number" value={form.avg_tax} onChange={set('avg_tax')} /></label>
          <label className="check"><input type="checkbox" checked={form.is_active} onChange={set('is_active')} /> Країна існує</label>
          <button className="primary" disabled={busy} onClick={save}>Зберегти</button>
        </>
      )}
    </div>
  );
}

/**
 * Changes made in one go (a whole region handed over, a war) arrive as many rows: show them as one line
 * that opens into the list, and only the newest groups until «показати ще».
 */
function groupLog(rows) {
  const groups = [];
  for (const r of rows) {
    const g = groups[groups.length - 1];
    const close = g && g.who === r.who && g.kind === r.kind && Math.abs(new Date(g.at) - new Date(r.at)) < 10_000;
    if (close) g.items.push(r); else groups.push({ key: r.id, who: r.who, kind: r.kind, at: r.at, items: [r] });
  }
  return groups;
}

/** «Mostyska, Stryi, Zolochiv і ще 6: UKR/UKR → GNR/GNR» for a group of district changes. */
function groupTitle(g) {
  if (g.items.length === 1) return g.items[0].text;
  const parts = g.items.map((r) => r.text.split(': '));
  const sameChange = parts.every((p) => p.length === 2 && p[1] === parts[0][1]);
  const names = parts.map((p) => p[0]);
  const list = names.slice(0, 3).join(', ') + (names.length > 3 ? ` і ще ${names.length - 3}` : '');
  return sameChange ? `${list}: ${parts[0][1]}` : `${g.items.length} змін: ${list}`;
}

const LOG_PAGE = 25;

function Log({ onUndo }) {
  const [rows, setRows] = useState(null);
  const [err, setErr] = useState('');
  const [done, setDone] = useState(() => new Set());
  const [openKeys, setOpenKeys] = useState(() => new Set());
  const [shown, setShown] = useState(LOG_PAGE);
  const refresh = () => loadLog().then(setRows).catch((e) => setErr(e.message));
  useEffect(() => { refresh(); }, []);
  const groups = useMemo(() => groupLog(rows ?? []), [rows]);
  if (err) return <p className="error">{err}</p>;
  if (!rows) return <p className="muted">Завантаження…</p>;
  if (!rows.length) return <p className="muted">Змін ще не було.</p>;

  const isUndone = (r) => r.undone || done.has(r.id);
  const time = (t) => new Date(t).toLocaleString('uk-UA', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  const undoItems = async (items) => {
    const todo = items.filter((r) => r.undo && !isUndone(r));
    if (!todo.length) return;
    setDone((d) => { const n = new Set(d); for (const r of todo) n.add(r.id); return n; });
    // district changes are undone together, in one save
    const sectors = todo.filter((r) => r.kind === 'sectors');
    if (sectors.length) await onUndo({ ...sectors[0], undo: sectors.flatMap((r) => r.undo) });
    for (const r of todo.filter((x) => x.kind !== 'sectors')) await onUndo(r);
    refresh();
  };
  const toggle = (key) => setOpenKeys((s) => { const n = new Set(s); if (n.has(key)) n.delete(key); else n.add(key); return n; });

  return (
    <>
      <ul className="log compact">
        {groups.slice(0, shown).map((g) => {
          const many = g.items.length > 1;
          const open = openKeys.has(g.key);
          const allUndone = g.items.every(isUndone);
          const canUndo = g.items.some((r) => r.undo && !isUndone(r));
          return (
            <li key={g.key} className={allUndone ? 'undone' : ''}>
              <div className="log-head" onClick={many ? () => toggle(g.key) : undefined} role={many ? 'button' : undefined}>
                <span className="muted">{time(g.at)} · {g.who}</span>
                {many && <span className="count">{open ? '▾' : '▸'} {g.items.length}</span>}
              </div>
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

const BRUSH_SIZES = [[8, 'Малий'], [16, 'Середній'], [32, 'Великий']];

function DrawTab({ draw, countries, state, lang, busy, onSave, onRestore }) {
  const [owner, setOwner] = useState('');
  const [mode, setMode] = useState('transfer');
  const [ctrl, setCtrl] = useState('');
  const [title, setTitle] = useState('');
  const [restoreCode, setRestoreCode] = useState('');
  const brushing = draw.mode === 'brush';
  const canSave = draw.finished && owner && (mode === 'transfer' || ctrl);
  const save = () => onSave({
    owner, controller: mode === 'transfer' ? owner : ctrl,
    name: title.trim() || `Нова територія ${(state.custom?.length ?? 0) + 1}`,
  });
  const restoreCountries = useMemo(() => {
    const codes = new Set((state.custom ?? []).filter((c) => c.note !== 'start').flatMap((c) => [c.owner, c.controller]));
    return countries.filter((c) => codes.has(c.code));
  }, [countries, state.custom]);
  return (
    <div className="admin-body">
      <p className="muted">
        Намалюй нову межу пензлем або точками. Намальована ділянка стає окремим регіоном, а райони під нею
        обрізаються. Дрібні залишки районів приєднуються до сусіднього району. Море ігнорується, тож краї можна вести з запасом.
      </p>
      {!draw.active ? (
        <div className="actions">
          <button className="primary" onClick={() => draw.start('brush')}>Малювати пензлем</button>
          <button onClick={() => draw.start('polygon')}>Точками</button>
        </div>
      ) : brushing ? (
        <div className="note">
          <p className="muted">
            Малюй, затиснувши кнопку миші (на телефоні - пальцем). Права кнопка або «Гумка» - стерти.
            Щоб посунути карту, увімкни «Рухати карту» або тягни двома пальцями.
          </p>
          <div className="actions">
            {BRUSH_SIZES.map(([px, label]) => (
              <button key={px} className={draw.brush.px === px ? 'primary' : ''} disabled={draw.points > 0}
                title={draw.points > 0 ? 'Розмір пензля задається до першого мазка' : ''}
                onClick={() => draw.setBrush({ px })}>{label}</button>
            ))}
          </div>
          <div className="actions">
            <button className={draw.brush.erase ? 'primary' : ''} onClick={() => draw.setBrush({ erase: !draw.brush.erase, pan: false })}>Гумка</button>
            <button className={draw.brush.pan ? 'primary' : ''} onClick={() => draw.setBrush({ pan: !draw.brush.pan })}>Рухати карту</button>
            <button onClick={draw.clearBrush} disabled={!draw.points}>Очистити</button>
          </div>
          <div className="actions">
            <button className="primary" onClick={draw.finish} disabled={!draw.points}>Готово</button>
            <button onClick={draw.reset}>Скасувати</button>
          </div>
        </div>
      ) : (
        <div className="actions">
          <span>Точок: <strong>{draw.points}</strong></span>
          <button onClick={draw.undoPoint} disabled={!draw.points}>Назад</button>
          <button className="primary" onClick={draw.finish} disabled={draw.points < 3}>Готово</button>
          <button onClick={draw.reset}>Скасувати</button>
        </div>
      )}
      {draw.finished && (draw.mode === 'brush' || draw.mode === 'polygon') && (
        <>
          <label>Назва регіону<input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Нова територія" /></label>
          <label>Країна-власник<CountryPicker countries={countries} value={owner} onChange={setOwner} lang={lang} /></label>
          <div className="actions">
            <button className={mode === 'transfer' ? 'primary' : ''} onClick={() => setMode('transfer')}>Передати</button>
            <button className={mode === 'occupy' ? 'primary' : ''} onClick={() => setMode('occupy')}>Окупована</button>
          </div>
          {mode === 'occupy' && (
            <label>Хто контролює<CountryPicker countries={countries} value={ctrl} onChange={setCtrl} lang={lang} /></label>
          )}
          <div className="actions">
            <button className="primary" disabled={busy || !canSave} onClick={save}>{busy ? 'Обрізаю райони…' : 'Зберегти регіон'}</button>
            {brushing && <button onClick={() => draw.start('brush')} disabled={busy}>Почати заново</button>}
          </div>
        </>
      )}

      <h3>Повернути звичайні райони</h3>
      <p className="muted">
        Коли війна закінчилась (наприклад, країну захопили повністю), намальовані регіони країни можна знову
        перетворити на звичайні райони й області. Кожен обрізаний район стає цілим і дістається тому, хто тримає
        більшу його частину. Перед цим карта зберігається: повернути її можна в «Журналі» → «Збережені карти».
      </p>
      {restoreCountries.length ? (
        <>
          <label>Чиї намальовані регіони<CountryPicker countries={restoreCountries} value={restoreCode} onChange={setRestoreCode} lang={lang} /></label>
          <button disabled={busy || !restoreCode} onClick={() => {
            if (confirm('Повернути звичайні райони там, де намальовані регіони цієї країни?')) onRestore(restoreCode);
          }}>{busy ? 'Рахую…' : 'Повернути райони'}</button>
        </>
      ) : <p className="muted">Поки немає намальованих регіонів.</p>}

      {state.custom?.length > 0 && (
        <>
          <h3>Намальовані регіони</h3>
          <ul className="log">
            {state.custom.map((c, i) => (
              <li key={c.id ?? i}>
                <strong>{c.name ?? 'Нова територія'}</strong> · {name(state.countries[c.owner], lang) || c.owner}
                {c.controller !== c.owner && <span className="muted"> · контроль {name(state.countries[c.controller], lang) || c.controller}</span>}
                <button className="link" onClick={() => draw.zoomTo(c.geometry)}>показати</button>
              </li>
            ))}
          </ul>
          <p className="muted">Скасувати малювання можна в «Журналі».</p>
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
  const valid = /^[A-Z0-9]{3}$/.test(c) && !state.countries[c] && nameUk.trim();
  // label in the middle of the picked districts' click points
  const pts = picked.map((p) => p.at).filter(Boolean);
  const label = pts.length ? [pts.reduce((s, p) => s + p[0], 0) / pts.length, pts.reduce((s, p) => s + p[1], 0) / pts.length] : null;
  return (
    <div className="admin-body new-country">
      <h3>Нова країна з {picked.length} район(ів)</h3>
      <label>Код (3 літери, як у ніках)<input value={code} maxLength={3} onChange={(e) => setCode(e.target.value)} placeholder="DNR" /></label>
      {state.countries[c] && <p className="error">Код {c} вже зайнятий.</p>}
      <label>Назва (UA)<input value={nameUk} onChange={(e) => setNameUk(e.target.value)} placeholder="Донецька Народна Республіка" /></label>
      <label>Назва (EN)<input value={nameEn} onChange={(e) => setNameEn(e.target.value)} placeholder="Donetsk People's Republic" /></label>
      <div className="row"><span className="muted">Колір</span><input type="color" value={color} onChange={(e) => setColor(e.target.value)} /></div>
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
  const current = state.alliances.find((a) => a.id === id);
  useEffect(() => {
    setForm(current ? { ...current, members: [...current.members] } : null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, state]);
  const startNew = () => {
    const nid = 'a' + Date.now().toString(36);
    setId('');
    setForm({ id: nid, name_uk: '', name_en: '', color: '#3355aa', members: [], isNew: true });
  };
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });
  const save = () => {
    const { isNew, ...a } = form;
    onSave({ ...a, name_en: a.name_en || a.name_uk });
    if (isNew) setId(a.id);
  };
  return (
    <div className="admin-body">
      <div className="row">
        <select value={id} onChange={(e) => setId(e.target.value)}>
          <option value="">— вибери альянс —</option>
          {state.alliances.map((a) => <option key={a.id} value={a.id}>{lang === 'en' ? a.name_en : a.name_uk} ({a.members.length})</option>)}
        </select>
        <button onClick={startNew}>Новий</button>
      </div>
      {form && (
        <>
          <label>Назва (UA)<input value={form.name_uk} onChange={set('name_uk')} placeholder="Наприклад, Балтійський союз" /></label>
          <label>Назва (EN)<input value={form.name_en} onChange={set('name_en')} /></label>
          <div className="row"><span className="muted">Колір</span><input type="color" value={form.color} onChange={set('color')} /></div>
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
                  {name(c, lang) || code}
                  <button className="link" onClick={() => setForm({ ...form, members: form.members.filter((m) => m !== code) })}>×</button>
                </li>
              );
            })}
            {!form.members.length && <li className="muted">Поки без учасників</li>}
          </ul>
          <div className="actions">
            <button className="primary" disabled={busy || !form.name_uk.trim()} onClick={save}>Зберегти альянс</button>
            {!form.isNew && (
              <button disabled={busy} onClick={() => { if (confirm(`Видалити альянс «${form.name_uk}»?`)) { onDelete(form.id); setId(''); } }}>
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
      <p className="muted">
        Лінія фронту - це лише позначка на карті, власників районів вона не змінює.
        «Від руки» - проведи лінію, затиснувши кнопку миші (на телефоні - пальцем). «Точками» - клікай точки
        вздовж фронту і заверши подвійним кліком або «Готово».
      </p>
      {!(draw.active && drawingLine) ? (
        <div className="actions">
          <button className="primary" onClick={() => draw.start('freeline')}>Нова лінія від руки</button>
          <button onClick={() => draw.start('line')}>Точками</button>
        </div>
      ) : draw.mode === 'freeline' ? (
        <div className="actions">
          <span className="muted">Веди лінію по карті…</span>
          <button onClick={draw.reset}>Скасувати</button>
        </div>
      ) : (
        <div className="actions">
          <span>Точок: <strong>{draw.points}</strong></span>
          <button onClick={draw.undoPoint} disabled={!draw.points}>Назад</button>
          <button className="primary" onClick={draw.finish} disabled={draw.points < 2}>Готово</button>
          <button onClick={draw.reset}>Скасувати</button>
        </div>
      )}
      {drawingLine && draw.finished && (
        <>
          <label>Назва війни<input value={warName} onChange={(e) => setWarName(e.target.value)} placeholder="Наприклад, Польсько-литовська війна" /></label>
          <ColorChoice value={color} onChange={setColor} />
          <button className="primary" disabled={busy} onClick={() => onSave({
            war_name: warName.trim() || 'Фронт', color, geometry: { type: 'LineString', coordinates: draw.coords },
          })}>Зберегти лінію</button>
        </>
      )}
      {fronts.length > 0 && (
        <>
          <h3>Лінії фронту ({fronts.length})</h3>
          <ul className="log">
            {fronts.map((f) => (
              <li key={f.id}>
                {editing?.id === f.id ? (
                  <>
                    <input value={editing.war_name} onChange={(e) => setEditing({ ...editing, war_name: e.target.value })} />
                    <ColorChoice value={editing.color} onChange={(c) => setEditing({ ...editing, color: c })} />
                    <div className="actions">
                      <button className="primary" disabled={busy} onClick={() => { onSave({ ...f, ...editing }); setEditing(null); }}>Зберегти</button>
                      <button onClick={() => setEditing(null)}>Скасувати</button>
                    </div>
                  </>
                ) : (
                  <>
                    <span className="dot" style={{ background: f.color || FRONT_COLORS[0] }} /> <strong>{f.war_name || 'Фронт'}</strong>
                    <button className="link" onClick={() => draw.zoomTo(f.geometry)}>показати</button>
                    <button className="link" onClick={() => setEditing({ id: f.id, war_name: f.war_name ?? '', color: f.color || FRONT_COLORS[0] })}>змінити</button>
                    <button className="link" disabled={busy}
                      onClick={() => { if (confirm(`Видалити лінію «${f.war_name || 'Фронт'}»?`)) onDelete(f.id); }}>видалити</button>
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
    try { await fn(); await refresh(); if (okText) notify(okText); } catch (e) { setErr(e.message ?? String(e)); notify(`Не вдалося: ${e.message ?? e}`, 'error'); } finally { setBusy(false); }
  };
  const roleName = (r) => (r === 'admin' ? 'адмін' : 'куратор');
  return (
    <div className="admin-body">
      <p className="muted">
        Куратор змінює території, межі й лінії фронту. Адмін може все, зокрема країни, альянси і цей список.
        Discord ID: у Discord увімкни «Режим розробника» (Налаштування → Розширені), потім ПКМ по людині → «Копіювати ID».
        Також людина побачить свій ID, якщо увійде в адмінку без ролі.
      </p>
      <h3>Додати людину</h3>
      <label>Discord ID<input value={form.discord_id} inputMode="numeric" placeholder="123456789012345678"
        onChange={(e) => setForm({ ...form, discord_id: e.target.value })} /></label>
      <label>Хто це (нік, для себе)<input value={form.note} placeholder="Наприклад, Іван"
        onChange={(e) => setForm({ ...form, note: e.target.value })} /></label>
      <div className="actions">
        {['curator', 'admin'].map((r) => (
          <button key={r} className={form.role === r ? 'primary' : ''} onClick={() => setForm({ ...form, role: r })}>{roleName(r)}</button>
        ))}
      </div>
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
                        onClick={() => { if (confirm(`Зняти роль з ${p.note || p.discord_id}?`)) act(() => removeStaff(p.discord_id, who), `З ${p.note || p.discord_id} знято роль`); }}>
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
        Бот раз на 10 хвилин дивиться, у кого на сервері є роль «Країна», і бере країну з ніку: «SWE | Швеція» → Швеція.
        Країни без гравця на карті позначені як NPC.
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

/** Shown to an admin while the connected database is empty or was filled only part of the way. */
const WIPE_WORD = 'ВАЙП';

/** A new wipe: the whole map back to the start. Saved first, so a wipe pressed by mistake can be undone. */
function WipeCard({ onChanged, notify }) {
  const [open, setOpen] = useState(false);
  const [word, setWord] = useState('');
  const [resetCountries, setResetCountries] = useState(false);
  const [progress, setProgress] = useState(null);
  const [err, setErr] = useState('');
  const [needDrawings, setNeedDrawings] = useState(false);
  const [snaps, setSnaps] = useState(null);
  const refresh = () => loadSnapshots().then(setSnaps).catch(() => setSnaps([]));
  useEffect(() => { refresh(); }, []);
  const when = (t) => new Date(t).toLocaleString('uk-UA', { dateStyle: 'short', timeStyle: 'short' });
  const noteName = (n) => ({ 'before wipe': 'перед вайпом', 'before restore': 'перед відновленням',
    'before restore districts': 'перед поверненням районів' }[n] ?? n);

  const step = async (fn, okText) => {
    setErr('');
    try {
      await fn();
      setProgress(null);
      await onChanged();
      await refresh();
      notify(okText);
    } catch (e) {
      setProgress(null);
      setErr(e.message ?? String(e));
      notify(`Не вдалося: ${e.message ?? e}`, 'error');
    }
  };
  const wipe = () => step(async () => {
    try {
      await wipeMap({ resetCountries }, (label, done, total) => setProgress({ label, done, total }));
      setNeedDrawings(false);
    } catch (e) {
      // the districts were reset but the starting drawn regions did not all arrive: offer to send them again
      if (e.stage === 'drawings') setNeedDrawings(true);
      throw e;
    }
    setOpen(false); setWord('');
  }, 'Новий вайп: карту повернуто до старту. Попередню карту збережено');

  return (
    <div className="admin-body wipe">
      <h3>Новий вайп</h3>
      <p className="muted">
        Повертає всю карту до старту: райони - стартовим власникам, намальовані регіони, обрізані райони й лінії
        фронту - як на початку. Перед цим база зберігає поточну карту, і її можна повернути нижче.
      </p>
      {!open ? (
        <button className="danger" onClick={() => setOpen(true)}>Почати новий вайп…</button>
      ) : (
        <div className="note">
          <label className="check">
            <input type="checkbox" checked={resetCountries} onChange={(e) => setResetCountries(e.target.checked)} />
            Також видалити країни, створені за сезон, і зняти всі васалітети
          </label>
          <label>Щоб підтвердити, напиши <strong>{WIPE_WORD}</strong>
            <input value={word} onChange={(e) => setWord(e.target.value)} placeholder={WIPE_WORD} autoComplete="off" />
          </label>
          {progress ? (
            <div className="progress">
              <div style={{ width: `${Math.round((100 * progress.done) / Math.max(1, progress.total))}%` }} />
              <span>{progress.label}</span>
            </div>
          ) : (
            <div className="actions">
              <button className="danger" disabled={word.trim().toUpperCase() !== WIPE_WORD} onClick={wipe}>Скинути карту</button>
              <button onClick={() => { setOpen(false); setWord(''); }}>Скасувати</button>
            </div>
          )}
        </div>
      )}
      {needDrawings && !progress && (
        <button className="primary" onClick={() => step(async () => {
          await putStartDrawings(null, (label, done, total) => setProgress({ label, done, total }));
          setNeedDrawings(false);
        }, 'Стартові регіони дозалито')}>Дозалити стартові регіони</button>
      )}
      {err && <p className="error">{err}</p>}

      <h3>Збережені карти</h3>
      {!snaps ? <p className="muted">Завантаження…</p> : !snaps.length ? <p className="muted">Поки немає.</p> : (
        <ul className="log">
          {snaps.map((s) => (
            <li key={s.id}>
              <strong>{when(s.created_at)}</strong> <span className="muted">{noteName(s.note)}</span>
              <div className="actions">
                <button className="link" disabled={!!progress} onClick={() => {
                  if (!confirm(`Повернути карту, збережену ${when(s.created_at)}? Поточну карту теж буде збережено.`)) return;
                  setProgress({ label: 'Повертаю карту', done: 0, total: 1 });
                  step(() => restoreSnapshot(s.id), 'Карту повернуто');
                }}>повернути цю карту</button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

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
