// The owner's page (#owner): the team, who does how much, and whether the map, the bot and the database are well.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { loadBotStatus, ownerOverview, removeStaff, saveStaff, signOut } from './api.js';
import { AddPerson, addPerson, Avatar, gate, plural, useAct, useMe, useToast, when, WipePassword } from './common.jsx';
import { ROLES } from './log.js';
import { ago, daysToShow, health, shareOf } from './owner.js';
import { ask, AskHost, Icon, Segmented } from './ui.jsx';

export default function Owner() {
  const session = useMe();
  const { me } = session;
  // until there is an owner, admins see the page too; the database decides, see owner_overview()
  const closed = gate(session, 'Сторінка власника', (m) => m.role === 'admin' || m.role === 'owner', 'ця сторінка лише для власників сервера');
  return <div className="owner">{closed ?? <Dashboard me={me} />}<AskHost /></div>;
}

function Dashboard({ me }) {
  const [data, setData] = useState(null);
  const [bot, setBot] = useState(null);
  const [err, setErr] = useState('');
  const [loading, setLoading] = useState(false);
  const [notify, toast] = useToast();
  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const [o, b] = await Promise.all([ownerOverview(), loadBotStatus().catch(() => null)]);
      setData(o); setBot(b); setErr('');
    } catch (e) { setErr(e.message ?? String(e)); } finally { setLoading(false); }
  }, []);
  useEffect(() => { refresh(); }, [refresh]);
  const base = import.meta.env.BASE_URL;

  return (
    <>
      <header className="owner-head">
        <div className="owner-title">
          <strong>PolitDS</strong><h1>Сторінка власника</h1>
        </div>
        <nav>
          <a href="#admin">Адмінка</a>
          <a href={base}>Карта</a>
          <button className="icon-btn" onClick={refresh} disabled={loading} title="Оновити" aria-label="Оновити"><Icon name="refresh" size={19} /></button>
          {!me.demo && <button className="owner-me" onClick={async () => { if (await ask({ title: 'Вийти з акаунта?', ok: 'Вийти' })) signOut(); }} title="Вийти">
            <Avatar src={me.avatar} name={me.name} size={30} /><span>{me.name}</span></button>}
        </nav>
      </header>
      <main>
        {me.demo && <p className="note">Демо-режим: база не підключена, тут лише зміни з цього браузера.</p>}
        {err && !data && <div className="card"><p className="error" role="alert">{err}</p><div className="actions"><button onClick={refresh}>Спробувати ще раз</button></div></div>}
        {err && data && <p className="note" role="alert">Не вдалося оновити: {err}</p>}
        {!data && !err && <p className="muted">Завантаження…</p>}
        {data && (
          <>
            {!data.has_owner && <NoOwner me={me} notify={notify} />}
            <Tiles data={data} />
            <div className="owner-grid">
              <div className="col">
                <Team me={me} data={data} notify={notify} refresh={refresh} />
              </div>
              <div className="col">
                <Activity days={data.days} />
                {data.map && <Health data={data} bot={bot} me={me} notify={notify} refresh={refresh} />}
                <Events rows={data.events} />
              </div>
            </div>
          </>
        )}
      </main>
      {toast}
    </>
  );
}

/** The first owner can only be named in the database, so that no admin can do it alone from the site. */
function NoOwner({ me, notify }) {
  const sql = `update staff set role = 'owner' where discord_id = '${me.discordId}';`;
  const copy = async () => {
    try { await navigator.clipboard.writeText(sql); notify('Скопійовано'); } catch { notify('Не вдалося скопіювати, виділи текст вручну', 'error'); }
  };
  return (
    <section className="card no-owner">
      <div><h2>Власника ще не призначено</h2>
        <p>Поки що цю сторінку бачать усі адміни. Щоб її бачив лише власник, виконай цей рядок у Supabase → SQL Editor.
          Він робить власником тебе; для іншої людини заміни ID. Роль власника адміни не можуть забрати.</p></div>
      <code>{sql}</code>
      <button onClick={copy}>Скопіювати</button>
    </section>
  );
}

function Tiles({ data }) {
  const n = (role) => data.staff.filter((p) => p.role === role).length;
  const week = data.days.slice(-7).reduce((s, d) => s + d.actions, 0);
  const before = data.days.slice(-14, -7).reduce((s, d) => s + d.actions, 0);
  const m = data.map;
  const tiles = [
    ['Команда', data.staff.length, [n('owner') && plural(n('owner'), 'власник', 'власники', 'власників'), plural(n('admin'), 'адмін', 'адміни', 'адмінів'), plural(n('curator'), 'куратор', 'куратори', 'кураторів')].filter(Boolean).join(', ')],
    ['Дій за 7 днів', week, `попередні 7 днів: ${before}`],
    ...(m ? [
      ['Гравців', m.players, `країн на карті: ${m.countries}`],
      ['Під окупацією', m.occupied, `змінили власника: ${m.moved.toLocaleString('uk-UA')}`, 'районів'],
      ['Намальовано', m.drawn, `ліній фронту: ${m.fronts}`, 'регіонів'],
    ] : []),
  ];
  return (
    <section className="tiles" aria-label="Коротко">
      {tiles.map(([label, value, note, unit]) => (
        <div className="card tile" key={label}><span className="muted">{label}</span>
          <strong>{value.toLocaleString('uk-UA')}{unit && <small> {unit}</small>}</strong><span className="muted small">{note}</span></div>
      ))}
    </section>
  );
}

function Team({ me, data, notify, refresh }) {
  const [filter, setFilter] = useState('');
  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useState(null); // whose row is being changed
  const [busy, act] = useAct(notify, refresh);
  const isOwner = me.role === 'owner' || me.demo;
  const rows = data.staff.filter((p) => !filter || p.role === filter);
  const count = (role) => data.staff.filter((p) => p.role === role).length;
  const top = Math.max(1, ...data.staff.map((p) => p.month));
  const add = addPerson(act, data.staff, me.name ?? 'demo');
  return (
    <section className="card team">
      <div className="card-head"><h2>Команда</h2>
        <button className={adding ? '' : 'primary'} onClick={() => setAdding((a) => !a)}>{adding ? 'Закрити' : 'Додати людину'}</button></div>
      {adding && <div className="add-person"><AddPerson busy={busy} canOwner={isOwner} onSave={async (f) => { const ok = await add(f); if (ok) setAdding(false); return ok; }} /></div>}
      <Segmented label="Показати" value={filter} onChange={setFilter}
        options={[['', `Усі ${data.staff.length}`], ['owner', `Власники ${count('owner')}`], ['admin', `Адміни ${count('admin')}`], ['curator', `Куратори ${count('curator')}`]]} />
      {!rows.length && <p className="muted empty">Тут поки нікого.</p>}
      <ul className="people">
        {rows.map((p) => {
          const self = me.discordId === p.discord_id;
          const title = p.name || p.note || 'без імені';
          return (
            <li key={p.discord_id}>
              <Avatar src={p.avatar} name={title} size={42} />
              <div className="person">
                <div className="person-name"><strong>{title}</strong><span className={`badge role-${p.role}`}>{ROLES[p.role]}{self ? ', це ти' : ''}</span></div>
                <span className="muted small">{p.note && p.note !== p.name ? `${p.note} · ` : ''}{p.discord_id}</span>
                <span className="small muted">{p.last_change ? `Остання зміна ${ago(p.last_change)}` : 'Ще нічого не змінював'}
                  {!data.demo && !p.last_sign_in && !p.last_change && ', ще не заходив'}</span>
              </div>
              <div className="work" title={`Дій за 30 днів: ${p.month}, з них за тиждень: ${p.week}`}>
                <span><strong>{p.month.toLocaleString('uk-UA')}</strong> <span className="muted small">за 30 днів</span></span>
                <i><b style={{ width: `${shareOf(p.month, top)}%` }} /></i>
              </div>
              {(p.role !== 'owner' || isOwner) && (
                <button className="icon-btn" aria-expanded={open === p.discord_id} aria-label={`Змінити: ${title}`} title="Змінити"
                  onClick={() => setOpen(open === p.discord_id ? null : p.discord_id)}><Icon name="draw" size={17} /></button>
              )}
              {open === p.discord_id && (
                <EditPerson key={`${p.role}|${p.note}`} person={p} title={title} self={self} isOwner={isOwner} busy={busy}
                  onSave={(next) => act(() => saveStaff({ discord_id: p.discord_id, ...next }, me.name ?? 'demo'), `Збережено: ${next.note || title}, ${ROLES[next.role]}`)}
                  onRemove={async () => {
                    if (await ask({ title: `Зняти роль з ${title}?`, text: 'Людина більше не зможе редагувати карту. Її зміни залишаться.', ok: 'Зняти роль', danger: true })
                      && await act(() => removeStaff(p.discord_id, me.name ?? 'demo'), `З ${title} знято роль`)) setOpen(null);
                  }} />
              )}
            </li>
          );
        })}
      </ul>
      {data.former.length > 0 && !filter && (
        <details className="more">
          <summary>Редагували за 30 днів, але вже не в команді ({data.former.length})<Icon name="chevron" size={16} /></summary>
          <div><ul className="plain">
            {data.former.map((p) => <li key={p.discord_id}><strong>{p.name || p.discord_id}</strong> <span className="muted">
              {plural(p.actions, 'дія', 'дії', 'дій')}, остання {ago(p.last_change)}</span></li>)}
          </ul></div>
        </details>
      )}
    </section>
  );
}

function EditPerson({ person, title, self, isOwner, busy, onSave, onRemove }) {
  const [role, setRole] = useState(person.role);
  const [note, setNote] = useState(person.note ?? '');
  const changed = role !== person.role || note.trim() !== (person.note ?? '');
  return (
    <form className="edit-person" onSubmit={(e) => { e.preventDefault(); onSave({ role, note }); }}>
      <label>Нік для себе<input value={note} onChange={(e) => setNote(e.target.value)} placeholder={title} /></label>
      {self ? <p className="muted small">Свою роль змінити не можна, щоб випадково не втратити доступ.</p>
        : <Segmented label="Роль" value={role} onChange={setRole} options={[['curator', 'Куратор'], ['admin', 'Адмін'], ...(isOwner ? [['owner', 'Власник']] : [])]} />}
      <div className="actions">
        <button className="primary" disabled={busy || !changed}>Зберегти</button>
        {!self && <button type="button" className="danger-text" disabled={busy} onClick={onRemove}>Зняти роль</button>}
      </div>
    </form>
  );
}

const dayText = (d) => new Date(`${d}T12:00:00`).toLocaleDateString('uk-UA', { day: 'numeric', month: 'long' });

function Activity({ days }) {
  const [at, setAt] = useState(null);
  const { top, bars } = useMemo(() => daysToShow(days), [days]);
  const shown = at === null ? null : days[at];
  const total = days.reduce((s, d) => s + d.actions, 0);
  return (
    <section className="card">
      <div className="card-head"><h2>Активність за 30 днів</h2>
        <span className="muted small" aria-live="polite">{shown
          ? `${dayText(shown.day)}: ${plural(shown.actions, 'дія', 'дії', 'дій')}${shown.people ? `, ${plural(shown.people, 'людина', 'людини', 'людей')}` : ''}`
          : plural(total, 'дія', 'дії', 'дій')}</span></div>
      {total === 0 ? <p className="muted empty">За цей час змін не було.</p> : (
        <div className="chart" onMouseLeave={() => setAt(null)}>
          <span className="axis top">{top}</span>
          <div className="bars">
            {bars.map((h, i) => (
              <button key={days[i].day} type="button" className={at === i ? 'on' : ''} aria-label={`${dayText(days[i].day)}: ${days[i].actions}`}
                onMouseEnter={() => setAt(i)} onFocus={() => setAt(i)} onBlur={() => setAt(null)} onClick={() => setAt(i)}><i style={{ height: `${h}%` }} /></button>
            ))}
          </div>
          <div className="axis dates"><span>{dayText(days[0].day)}</span><span>сьогодні</span></div>
        </div>
      )}
      <p className="muted small">Дія - це одне збереження: передача цілої області рахується один раз.</p>
    </section>
  );
}

const STATUS = { ok: ['✓', 'гаразд'], warn: ['!', 'зверни увагу'], bad: ['×', 'проблема'] };

function Health({ data, bot, me, notify, refresh }) {
  const [password, setPassword] = useState(false);
  const rows = health(data, bot);
  return (
    <section className="card">
      <div className="card-head"><h2>Стан</h2></div>
      <ul className="health">
        {rows.map((r) => (
          <li key={r.id}><span className={`dot-status ${r.status}`} title={STATUS[r.status][1]} aria-label={STATUS[r.status][1]}>{STATUS[r.status][0]}</span>
            <div className="grow"><strong>{r.title}</strong><span className="muted small block">{r.text}</span></div>
            {r.id === 'wipe' && !password && <button className="link" onClick={() => setPassword(true)}>{data.wipe.password_set ? 'змінити' : 'задати'}</button>}
          </li>
        ))}
      </ul>
      {bot?.unmatched?.length > 0 && (
        <details className="more"><summary>Ніки, які бот не зрозумів ({bot.unmatched.length})<Icon name="chevron" size={16} /></summary>
          <div><ul className="plain">{bot.unmatched.map((u, i) => <li key={i}><strong>{u.nick}</strong> <span className="muted">({u.name}) - {u.reason}</span></li>)}</ul></div></details>
      )}
      {password && <WipePassword isSet={data.wipe.password_set} needOld={data.wipe.password_set && me.role !== 'owner'} notify={notify}
        onDone={() => { setPassword(false); refresh(); }} />}
    </section>
  );
}

function Events({ rows }) {
  return (
    <section className="card">
      <div className="card-head"><h2>Важливі події</h2></div>
      {!rows.length ? <p className="muted empty">Поки нічого: тут з'являться ролі, вайпи й неправильні паролі.</p> : (
        <ul className="events">
          {rows.map((r) => <li key={r.id}><span>{r.text}</span><span className="muted small">{r.who} · {when(r.at)}</span></li>)}
        </ul>
      )}
    </section>
  );
}
