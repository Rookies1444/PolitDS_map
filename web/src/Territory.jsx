// The «Території» tab: select districts on the map, then hand them over, occupy or free them.
import { useMemo, useState } from 'react';
import Flag from './Flag.jsx';
import { districts, Hint } from './common.jsx';
import { addRecent, groupPicked, planMove } from './select.js';
import { CountryPicker, countryName as name, Icon, Segmented } from './ui.jsx';

const RECENT = 'politds-recent-countries';
const loadRecent = () => { try { return JSON.parse(localStorage.getItem(RECENT)) ?? []; } catch { return []; } };

const MODES = [['one', 'Район'], ['region', 'Область'], ['country', 'Країна'], ['box', 'Рамка']]
  .map(([id, text]) => [id, <span key={id} className="mode"><Icon name={id === 'country' ? 'flag' : id} size={17} />{text}</span>]);

const HELP = {
  one: <>Натискай на райони на карті, ще раз - зняти. <span className="mouse-only">Shift + клік бере область, Shift + протягнути - рамку.</span></>,
  region: <>Клік бере всю область, ще раз - знімає.</>,
  country: <>Клік бере всі райони країни, якій вони належать зараз.</>,
  box: <><span className="mouse-only">Протягни рамку по карті, затиснувши кнопку миші.</span><span className="touch-only">Протягни рамку одним пальцем, карту рухай двома.</span> Ще раз та сама рамка - зняти.</>,
};

export default function Territory({ picked, state, countries, lang, busy, isAdmin, selection, onMove, onVassal, onFree, children }) {
  const [target, setTarget] = useState('');
  const [recent, setRecent] = useState(loadRecent);
  const [allNames, setAllNames] = useState(false);
  const groups = useMemo(() => groupPicked(picked), [picked]);
  const changes = useMemo(() => ({
    transfer: target ? planMove('transfer', picked, target).length : 0,
    occupy: target ? planMove('occupy', picked, target).length : 0,
    liberate: planMove('liberate', picked).length,
  }), [picked, target]);
  const cname = (code) => name(state.countries[code], lang) || code;
  const last = picked[picked.length - 1];
  const names = picked.slice(0, allNames ? 200 : 6);
  const vassals = useMemo(() => Object.values(state.countries).filter((c) => c.overlord), [state]);
  const owners = [...new Set(picked.map((p) => p.owner))];

  const move = async (mode) => {
    if (target && mode !== 'liberate') {
      const next = addRecent(recent, target);
      setRecent(next);
      try { localStorage.setItem(RECENT, JSON.stringify(next)); } catch { /* private mode */ }
    }
    await onMove(mode, target);
  };
  const chips = recent.filter((c) => state.countries[c] && c !== target).slice(0, 5);

  return (
    <div className="admin-body">
      <div className="step">
        <Segmented label="Що виділяє клік" value={selection.mode} options={MODES} onChange={selection.setMode} />
        <p className="muted small">{HELP[selection.mode]}</p>
      </div>

      <div className={`picked${picked.length ? ' has' : ''}`}>
        <div className="picked-head">
          <span>{picked.length ? <>Виділено: <strong>{districts(picked.length)}</strong></> : <span className="muted">Нічого не виділено</span>}</span>
          <span className="picked-tools">
            {selection.canUndo && <button className="icon-btn" onClick={selection.undo} title="Попереднє виділення (Ctrl+Z)" aria-label="Попереднє виділення"><Icon name="back" size={18} /></button>}
            {picked.length > 0 && <button className="link" onClick={() => selection.clear()}>очистити</button>}
          </span>
        </div>
        {groups.length > 0 && (
          <ul className="owners">
            {groups.slice(0, 5).map((g) => (
              <li key={g.key}>
                <Flag country={state.countries[g.owner] ?? { code: g.owner }} className="mini" />
                <span className="grow">{cname(g.owner)}{g.controller !== g.owner && <span className="muted">, контроль: {cname(g.controller)}</span>}</span>
                <span className="num">{g.items.length.toLocaleString('uk-UA')}</span>
                {groups.length > 1 && <button className="icon-btn" onClick={() => selection.drop(g.items)} title="Прибрати з виділення"
                  aria-label={`Прибрати з виділення: ${cname(g.owner)}`}><Icon name="close" size={14} /></button>}
              </li>
            ))}
            {groups.length > 5 && <li className="muted">і ще власників: {groups.length - 5}</li>}
          </ul>
        )}
        {picked.length > 0 && (
          <p className="names">{names.map((p) => p.name).join(', ')}
            {picked.length > names.length && (names.length < 200
              ? <> <button className="link" onClick={() => setAllNames(true)}>і ще {picked.length - names.length}</button></>
              : ` і ще ${picked.length - names.length}`)}</p>
        )}
        {last && selection.mode === 'one' && picked.length <= 6 && (
          <div className="actions">
            {last.rid && <button className="link" onClick={() => selection.region(last.rid)}>+ вся область{state.regions?.[last.rid] ? ` ${state.regions[last.rid]}` : ''}</button>}
            <button className="link" onClick={() => selection.country(last.owner)}>+ вся країна ({cname(last.owner)})</button>
          </div>
        )}
      </div>

      <div className="step">
        <label>Кому
          <CountryPicker countries={countries} value={target} onChange={setTarget} lang={lang} />
        </label>
        {chips.length > 0 && (
          <div className="chips" aria-label="Нещодавні країни">
            {chips.map((c) => (
              <button key={c} type="button" className="chip" onClick={() => setTarget(c)}>
                <Flag country={state.countries[c]} className="mini" />{cname(c)}</button>
            ))}
          </div>
        )}
      </div>

      <div className="actions even">
        <button className="primary" disabled={busy || !changes.transfer} onClick={() => move('transfer')}
          title="Район стає частиною країни">Передати</button>
        <button disabled={busy || !changes.occupy} onClick={() => move('occupy')}
          title="Власник той самий, але район контролює інша країна">Окупувати</button>
        <button disabled={busy || !changes.liberate} onClick={() => move('liberate')}
          title="Контроль повертається власнику">Звільнити</button>
      </div>
      <p className="muted small" aria-live="polite">
        {busy ? 'Зберігаю…'
          : !picked.length ? 'Спершу виділи райони на карті.'
            : !target ? 'Щоб передати чи окупувати, вибери країну.'
              : !changes.transfer && !changes.occupy ? `Виділене вже належить країні ${cname(target)}.`
                : `«Передати» змінить ${districts(changes.transfer)}, «Окупувати» - ${changes.occupy.toLocaleString('uk-UA')}.`}
      </p>

      {isAdmin && (
        <details className="more">
          <summary>Васали й нова країна<Icon name="chevron" size={16} /></summary>
          <div>
            <div className="actions even">
              <button disabled={busy || !target || !picked.length} onClick={() => onVassal(owners, target)}
                title="Країни-власники виділених районів стають васалами вибраної країни (колір - відтінок її кольору)">Зробити васалом</button>
              <button disabled={busy || !picked.length} onClick={() => onFree(owners)}
                title="Країни-власники виділених районів більше не васали">Зняти васалітет</button>
            </div>
            <p className="muted small">{target && owners.some((c) => c !== target)
              ? `Васал: ${owners.filter((c) => c !== target).map(cname).join(', ')}. Сюзерен: ${cname(target)}.`
              : 'Виділи район майбутнього васала, а в полі «Кому» вибери сюзерена.'}</p>
            {children}
          </div>
        </details>
      )}
      {vassals.length > 0 && (
        <Hint title={`Васали (${vassals.length})`}>
          <ul className="plain">{vassals.map((c) => (
            <li key={c.code} className="row">
              <span className="grow">{name(c, lang)} (сюзерен: {cname(c.overlord)})</span>
              {isAdmin && <button className="link" disabled={busy} onClick={() => onFree([c.code])}>зняти</button>}
            </li>
          ))}</ul>
        </Hint>
      )}
    </div>
  );
}
