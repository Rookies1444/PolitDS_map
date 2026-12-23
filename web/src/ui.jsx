// Small shared interface parts: icons, a confirmation dialog, a segmented switch, the country chooser.
import { createContext, useContext, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import Flag from './Flag.jsx';

const PATHS = {
  roads: <><path d="M8 3 4 21M16 3l4 18" /><path d="M12 4v3M12 10.5v3M12 17v3" /></>,
  rails: <><path d="M8 2v20M16 2v20" /><path d="M5 5h14M5 9.7h14M5 14.3h14M5 19h14" strokeWidth="1.5" /></>,
  camera: <><path d="M4 8h3l2-3h6l2 3h3v11H4z" /><circle cx="12" cy="13" r="3.5" /></>,
  search: <><circle cx="11" cy="11" r="6.5" /><path d="m16 16 4.5 4.5" /></>,
  heart: <path d="M12 20.5C5 15.5 3 12 3 8.8 3 6 5.2 4 7.6 4c1.9 0 3.5 1 4.4 2.7C12.9 5 14.5 4 16.4 4 18.8 4 21 6 21 8.8c0 3.2-2 6.7-9 11.7z" />,
  close: <path d="M6 6l12 12M18 6 6 18" />,
  chevron: <path d="m6 9 6 6 6-6" />,
  territory: <path d="M4 6l5-2 6 2 5-2v14l-5 2-6-2-5 2zM9 4v14M15 6v14" />,
  draw: <path d="M4 20l1-5L16 4l4 4L9 19zM13 7l4 4" />,
  front: <path d="M3 17l5-6 4 4 4-8 5 4" />,
  country: <path d="M6 21V4M6 5h12l-2.5 4L18 13H6" />,
  alliance: <><circle cx="8" cy="9" r="4" /><circle cx="16" cy="9" r="4" /><circle cx="12" cy="15.5" r="4" /></>,
  people: <><circle cx="12" cy="8" r="4" /><path d="M4.5 20c1-4 4-6 7.5-6s6.5 2 7.5 6" /></>,
  pipette: <><circle cx="12" cy="12" r="6.5" /><path d="M12 2.5v5M12 16.5v5M2.5 12h5M16.5 12h5" /></>,
  one: <path d="M6 3l13 7-6 2-2 6z" />,
  region: <><path d="M4 7l6-3 4 3 6-2v11l-6 4-5-3-5 2z" /></>,
  flag: <path d="M6 21V4M6 5h12l-2.5 4L18 13H6" />,
  box: <path d="M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4M11 4h2M11 20h2M4 11v2M20 11v2" />,
  back: <path d="M9 7 4 12l5 5M4 12h10a6 6 0 0 1 6 6" />,
  shield: <path d="M12 3l7.5 3v5.5c0 4.5-3 8-7.5 9.5-4.5-1.5-7.5-5-7.5-9.5V6z" />,
  refresh: <path d="M20 11a8 8 0 1 0-2.3 6.3M20 4v7h-7" />,
  log: <><path d="M12 7v5l3.5 2" /><circle cx="12" cy="12" r="8.5" /></>,
};

/** off: the icon is crossed out (a layer that is switched off) */
export function Icon({ name, size = 21, off = false }) {
  return (
    <svg className="icon" viewBox="0 0 24 24" width={size} height={size} aria-hidden="true" fill="none"
      stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      {PATHS[name]}
      {off && <path d="M3 3l18 18" />}
    </svg>
  );
}

// ---------- Confirmation dialog (instead of the browser's own window) ----------
let openDialog = null;

/** ask({ title, text, ok, danger }) -> Promise<boolean> */
export function ask(options) {
  if (!openDialog) return Promise.resolve(window.confirm([options.title, options.text].filter(Boolean).join('\n\n')));
  return new Promise((resolve) => openDialog({ ...options, resolve }));
}

export function AskHost() {
  const [q, setQ] = useState(null);
  const firstRef = useRef(null);
  useEffect(() => { openDialog = setQ; return () => { openDialog = null; }; }, []);
  const answer = (value) => { q?.resolve(value); setQ(null); };
  useEffect(() => {
    if (!q) return undefined;
    firstRef.current?.focus();
    // capture: Escape closes the dialog only, not the drawing or the panel under it
    const onKey = (e) => { if (e.key === 'Escape') { e.stopImmediatePropagation(); answer(false); } };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);
  if (!q) return null;
  return createPortal(
    <div className="dialog-back" onClick={() => answer(false)}>
      <div className="dialog" role="alertdialog" aria-modal="true" aria-label={q.title} onClick={(e) => e.stopPropagation()}>
        <h3>{q.title}</h3>
        {q.text && <p>{q.text}</p>}
        <div className="dialog-actions">
          {/* the safe answer gets the focus when the action deletes something */}
          <button ref={q.danger ? firstRef : null} onClick={() => answer(false)}>Скасувати</button>
          <button ref={q.danger ? null : firstRef} className={q.danger ? 'danger' : 'primary'} onClick={() => answer(true)}>{q.ok ?? 'Так'}</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/** One choice out of a few: options = [[value, label], ...] */
export function Segmented({ value, options, onChange, disabled, title, label }) {
  return (
    <div className="seg" role="group" aria-label={label} title={title}>
      {options.map(([v, text]) => (
        <button key={String(v)} type="button" className={v === value ? 'on' : ''} aria-pressed={v === value} disabled={disabled}
          onClick={() => onChange(v)}>{text}</button>
      ))}
    </div>
  );
}

/**
 * «Take the country from the map»: a button inside the country chooser. The admin panel provides { active, start }:
 * the next click on the map gives the country. Elsewhere (the search on the map) there is no such button.
 */
export const Pipette = createContext(null);

export const countryName = (c, lang) => (c ? (lang === 'en' ? c.name_en : c.name_uk) || c.code : '');

/** Country chooser with a search box: type a few letters of the name or the code; arrows and Enter work too. */
export function CountryPicker({ countries, value, onChange, lang, placeholder, allowNone, autoFocus }) {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState(0);
  const listRef = useRef(null);
  const id = useId();
  const pipette = useContext(Pipette);
  const waiting = pipette?.active === id;
  const en = lang === 'en';
  const current = countries.find((c) => c.code === value);
  const needle = q.trim().toLowerCase();
  // exact code first, then names that start with the text, then anything that contains it
  const rank = (c) => {
    if (c.code.toLowerCase() === needle) return 0;
    if ([c.name_uk, c.name_en].some((x) => x && x.toLowerCase().startsWith(needle))) return 1;
    return 2;
  };
  const found = (needle
    ? countries.filter((c) => [c.code, c.name_uk, c.name_en].some((x) => x && x.toLowerCase().includes(needle)))
      .sort((a, b) => rank(a) - rank(b))
    : countries);
  const list = found.slice(0, 60);
  const choose = (code) => { onChange(code); setQ(''); setOpen(false); setAt(0); };

  // the list may open below the visible part of a scrolling panel: bring it into view
  useEffect(() => { if (open) listRef.current?.scrollIntoView({ block: 'nearest' }); }, [open]);
  useEffect(() => { listRef.current?.querySelector('.at')?.scrollIntoView({ block: 'nearest' }); }, [at]);

  return (
    // a click inside a <label> would focus the input again and reopen the list right after choosing
    <div className={`picker${pipette ? ' with-pipette' : ''}`} onClick={(e) => { if (e.target.tagName !== 'INPUT') e.preventDefault(); }}>
      <input
        value={open ? q : waiting ? '' : current ? `${countryName(current, lang)} (${current.code})` : ''}
        placeholder={waiting ? 'Натисни на країну на карті…' : open && current ? countryName(current, lang) : placeholder ?? (en ? 'Find a country…' : 'Пошук країни…')}
        autoFocus={autoFocus} autoComplete="off" spellCheck={false}
        role="combobox" aria-expanded={open} aria-autocomplete="list"
        onFocus={() => setOpen(true)}
        onClick={() => setOpen(true)}
        onBlur={() => { setOpen(false); setQ(''); }}
        onChange={(e) => { setQ(e.target.value); setOpen(true); setAt(0); }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setAt((i) => Math.min(i + 1, list.length - 1)); }
          if (e.key === 'ArrowUp') { e.preventDefault(); setAt((i) => Math.max(i - 1, 0)); }
          if (e.key === 'Enter' && open && list[at]) { e.preventDefault(); choose(list[at].code); e.target.blur(); }
          if (e.key === 'Escape' && open) { e.stopPropagation(); setOpen(false); e.target.blur(); }
        }}
      />
      {pipette && (
        <button type="button" className={`pipette${waiting ? ' on' : ''}`} aria-pressed={waiting} aria-label="Вибрати країну на карті" title="Вибрати країну на карті"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => pipette.start(waiting ? null : id, (code) => {
            if (countries.some((c) => c.code === code)) onChange(code); else return false;
            return true;
          })}><Icon name="pipette" size={18} /></button>
      )}
      {open && (
        // preventDefault on mousedown keeps the input focused, so the list does not close before the click
        <ul className="picker-list" ref={listRef} role="listbox" onMouseDown={(e) => e.preventDefault()}>
          {allowNone && !needle && (
            <li role="option" aria-selected={!value} onClick={(e) => { choose(''); e.currentTarget.closest('.picker').querySelector('input').blur(); }}>
              <span className="muted">{en ? 'none' : 'немає'}</span></li>
          )}
          {list.map((c, i) => (
            <li key={c.code} role="option" aria-selected={c.code === value}
              className={`${c.code === value ? 'on' : ''}${i === at ? ' at' : ''}`}
              onClick={(e) => { e.currentTarget.closest('.picker').querySelector('input').blur(); choose(c.code); }}>
              <Flag country={c} className="mini" />
              <span className="grow">{countryName(c, lang)}</span> <span className="muted">{c.code}</span>
            </li>
          ))}
          {!list.length && <li className="muted empty">{en ? 'Nothing found' : 'Нічого не знайдено'}</li>}
        </ul>
      )}
    </div>
  );
}
