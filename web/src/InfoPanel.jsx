import Flag from './Flag.jsx';
import { Icon, countryName } from './ui.jsx';

const locale = (lang) => (lang === 'en' ? 'en-US' : 'uk-UA');
const fmt = (n, lang, digits = 0) => new Intl.NumberFormat(locale(lang), { maximumFractionDigits: digits }).format(n);

/** GDP is stored in millions of dollars: 225337 -> «225,3 млрд $» */
function money(musd, lang, t) {
  if (musd >= 1e6) return `${fmt(musd / 1e6, lang, 2)} ${t.trillion} $`;
  if (musd >= 1e3) return `${fmt(musd / 1e3, lang, 1)} ${t.billion} $`;
  return `${fmt(musd, lang)} ${t.million} $`;
}

export default function InfoPanel({ info, countries, alliances, lang, t, onClose, onCountry }) {
  const c = info.owner;
  const lord = c.overlord && countries[c.overlord];
  const vassals = Object.values(countries).filter((x) => x.overlord === c.code && x.is_active !== false);
  const member = alliances.filter((a) => a.members.includes(c.code));
  const rows = [
    [t.population, c.population != null && fmt(c.population, lang)],
    [t.gdp, c.gdp_musd != null && money(c.gdp_musd, lang, t)],
    [t.salary, c.avg_salary != null && `${fmt(c.avg_salary, lang)} $`],
    [t.tax, c.avg_tax != null && `${fmt(c.avg_tax, lang, 1)}%`],
  ];
  return (
    <aside className="panel" style={{ '--country': c.color ?? '#888' }} aria-label={countryName(c, lang)}>
      <button className="close" onClick={onClose} aria-label={t.close} title={t.close}><Icon name="close" size={18} /></button>
      <div className="country">
        <Flag country={c} className="flag" />
        <div className="grow">
          <h2>{countryName(c, lang)}</h2>
          <div className="player">
            {c.player
              ? <>{c.player.avatar_url && <img src={c.player.avatar_url} alt="" onError={(e) => { e.currentTarget.hidden = true; }} />}
                <span>{t.player}: <strong>{c.player.display_name}</strong></span></>
              : <span className="npc">{t.npc}</span>}
          </div>
        </div>
      </div>

      {info.controller && (
        <div className="occupied">
          {t.occupied}. {t.controller}:{' '}
          <button className="link" onClick={() => onCountry(info.controller.code)}>{countryName(info.controller, lang)}</button>
        </div>
      )}

      <dl className="stats">
        {rows.map(([k, v]) => (
          <div key={k}><dt>{k}</dt><dd className={v ? '' : 'none'}>{v || t.noData}</dd></div>
        ))}
      </dl>

      {(lord || vassals.length > 0 || member.length > 0) && (
        <div className="ties">
          {member.length > 0 && (
            <div><span className="muted">{t.alliances}</span>
              <span className="chips">{member.map((a) => (
                <span key={a.id} className="chip"><i style={{ background: a.color ?? '#5b8def' }} />{lang === 'en' ? a.name_en : a.name_uk}</span>
              ))}</span></div>
          )}
          {lord && (
            <div><span className="muted">{t.puppetOf}</span>
              <span className="chips"><button className="chip" onClick={() => onCountry(lord.code)}>
                <Flag country={lord} className="mini" />{countryName(lord, lang)}</button></span></div>
          )}
          {vassals.length > 0 && (
            <div><span className="muted">{t.vassals}</span>
              <span className="chips">{vassals.map((v) => (
                <button key={v.code} className="chip" onClick={() => onCountry(v.code)}>
                  <Flag country={v} className="mini" />{countryName(v, lang)}</button>
              ))}</span></div>
          )}
        </div>
      )}

      {info.sector && (
        <div className="sector">
          <div><span className="muted">{t.sector}</span><span>{info.sector}</span></div>
          {info.region && <div><span className="muted">{t.region}</span><span>{info.region}</span></div>}
        </div>
      )}
    </aside>
  );
}
