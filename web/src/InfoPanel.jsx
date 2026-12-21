import Flag from './Flag.jsx';

function name(c, lang) {
  if (!c) return '';
  return (lang === 'en' ? c.name_en : c.name_uk) || c.code;
}

function fmt(n, lang) {
  if (n == null) return null;
  return new Intl.NumberFormat(lang === 'en' ? 'en-US' : 'uk-UA').format(n);
}

export default function InfoPanel({ info, countries, lang, t, onClose }) {
  const c = info.owner;
  const lord = c.overlord && countries[c.overlord];
  const rows = [
    [t.population, c.population != null && `${fmt(c.population, lang)} ${t.people}`],
    [t.gdp, c.gdp_musd != null && `${fmt(c.gdp_musd, lang)} ${t.musd}`],
    [t.salary, c.avg_salary != null && `${fmt(c.avg_salary, lang)} $`],
    [t.tax, c.avg_tax != null && `${c.avg_tax}%`],
  ];
  return (
    <aside className="panel">
      <button className="close" onClick={onClose} aria-label={t.close}>×</button>
      <div className="country">
        <Flag country={c} className="flag" />
        <div>
          <h2>{name(c, lang)}</h2>
          <div className="player">
            {c.player
              ? <>{c.player.avatar_url && <img src={c.player.avatar_url} alt="" />}{t.player}: {c.player.display_name}</>
              : <span className="npc">{t.npc}</span>}
          </div>
        </div>
      </div>
      {lord && <p className="muted">{t.puppetOf}: {name(lord, lang)}</p>}
      <dl>
        {rows.map(([k, v]) => (
          <div key={k}><dt>{k}</dt><dd className={v ? '' : 'muted'}>{v || t.noData}</dd></div>
        ))}
      </dl>
      <div className="sector">
        <div><span className="muted">{t.sector}:</span> {info.sector}</div>
        {info.region && <div><span className="muted">{t.region}:</span> {info.region}</div>}
        {info.controller && (
          <div className="occupied">
            {t.occupied}. {t.controller}: <strong>{name(info.controller, lang)}</strong>
          </div>
        )}
      </div>
    </aside>
  );
}
