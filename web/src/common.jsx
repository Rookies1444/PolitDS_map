// Parts that the admin panel and the owner's page share.
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { onAuthChange, saveStaff, setWipePassword, signIn, signOut, whoAmI } from './api.js';
import { ROLES } from './log.js';
import { Icon, Segmented } from './ui.jsx';

export const when = (t) => (t ? new Date(t).toLocaleString('uk-UA', { dateStyle: 'short', timeStyle: 'short' }) : '-');

/** plural(3, 'район', 'райони', 'районів') -> «3 райони» */
export function plural(n, one, few, many) {
  const m10 = n % 10, m100 = n % 100;
  const w = m10 === 1 && m100 !== 11 ? one : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? few : many;
  return `${n.toLocaleString('uk-UA')} ${w}`;
}
export const districts = (n) => plural(n, 'район', 'райони', 'районів');

/** Longer help that opens on demand, so the panel is not a wall of text. */
export function Hint({ title = 'Як це працює', children }) {
  return <details className="hint"><summary>{title}<Icon name="chevron" size={14} /></summary><div>{children}</div></details>;
}

/** [notify(text, kind, action), element]. action: { label, run } adds a button, for example «Скасувати». */
export function useToast() {
  const [toast, setToast] = useState(null);
  const notify = useCallback((text, kind = 'ok', action = null) => setToast({ text, kind, action, id: Date.now() + Math.random() }), []);
  useEffect(() => {
    if (!toast) return undefined;
    const t = setTimeout(() => setToast(null), toast.kind === 'error' || toast.action ? 10000 : 4500);
    return () => clearTimeout(t);
  }, [toast]);
  return [notify, toast && createPortal(
    <div key={toast.id} className={`toast ${toast.kind}`} role={toast.kind === 'error' ? 'alert' : 'status'} onClick={() => setToast(null)}>
      <span>{toast.kind === 'ok' ? '✓' : '!'}</span><div>{toast.text}</div>
      {toast.action && <button onClick={(e) => { e.stopPropagation(); setToast(null); toast.action.run(); }}>{toast.action.label}</button>}
    </div>, document.body)];
}

/** Who is signed in: { me, error }; me is null while that is being checked. */
export function useMe() {
  const [me, setMe] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    const refresh = () => whoAmI().then((m) => { setMe(m); setError(''); }).catch((e) => setError(e.message ?? String(e)));
    refresh();
    return onAuthChange(refresh);
  }, []);
  return { me, error };
}

/** What to show instead of a page that needs a role; null when the person may go in. */
export function gate({ me, error }, title, allowed, denied) {
  const box = (children) => <aside className="admin login"><h2>{title}</h2>{children}</aside>;
  const back = <a className="back" href={import.meta.env.BASE_URL}>До карти</a>;
  if (!me) {
    return box(error ? (
      <>
        <p className="error">Не вдалося перевірити вхід: {error}</p>
        <button onClick={() => window.location.reload()}>Спробувати ще раз</button>
      </>
    ) : <p className="muted">Перевіряю вхід…</p>);
  }
  if (!me.demo && !me.signedIn) return box(<SignIn me={me} error={error} back={back} />);
  if (!me.demo && !allowed(me)) {
    return box(
      <>
        <p>Ти увійшов як {me.name}, але {denied}.</p>
        <p className="muted">Discord ID: {me.discordId}. Передай його адміну.</p>
        <button onClick={signOut}>Вийти</button>
        {back}
      </>);
  }
  return null;
}

function SignIn({ me, error, back }) {
  const [failed, setFailed] = useState('');
  const problem = failed || error || me.problem;
  return (
    <>
      <p className="muted">Увійди через Discord, щоб редагувати карту.</p>
      {problem && <p className="error">Вхід не вдався: {problem}</p>}
      <button className="primary" onClick={() => signIn().catch((e) => setFailed(e.message ?? String(e)))}>Увійти через Discord</button>
      {back}
    </>
  );
}

export function Avatar({ src, name, size = 32 }) {
  const [bad, setBad] = useState(false);
  return src && !bad
    ? <img className="avatar" src={src} alt="" width={size} height={size} referrerPolicy="no-referrer" onError={() => setBad(true)} />
    : <span className="avatar" style={{ width: size, height: size, fontSize: size * 0.42 }} aria-hidden="true">{[...(name || '?').trim()][0]?.toUpperCase()}</span>;
}

/** The form «add a person». onSave(person) -> true when it worked. */
export function AddPerson({ busy, onSave, canOwner }) {
  const empty = { discord_id: '', note: '', role: 'curator' };
  const [form, setForm] = useState(empty);
  const id = form.discord_id.trim();
  const wrong = id && !/^\d{15,21}$/.test(id);
  return (
    <form className="admin-body" onSubmit={async (e) => { e.preventDefault(); if (await onSave(form)) setForm(empty); }}>
      <Hint title="Хто що може і де взяти Discord ID">
        <p>Куратор змінює території, межі й лінії фронту. Адмін може все, зокрема країни, альянси і цей список.
          {canOwner && ' Власник - це адмін, чию роль інші адміни не можуть забрати.'}</p>
        <p>Discord ID: у Discord увімкни «Режим розробника» (Налаштування → Розширені), потім права кнопка по людині →
          «Копіювати ID». Людина також побачить свій ID, якщо увійде в адмінку без ролі.</p>
      </Hint>
      <label>Discord ID<input value={form.discord_id} inputMode="numeric" placeholder="123456789012345678" autoComplete="off"
        aria-invalid={!!wrong} onChange={(e) => setForm({ ...form, discord_id: e.target.value })} /></label>
      {wrong && id.length > 3 && <p className="muted small">ID - це число з 17-19 цифр, без літер.</p>}
      <label>Хто це (нік, для себе)<input value={form.note} placeholder="Наприклад, Іван" autoComplete="off"
        onChange={(e) => setForm({ ...form, note: e.target.value })} /></label>
      <Segmented label="Роль" value={form.role} onChange={(role) => setForm({ ...form, role })}
        options={[['curator', 'Куратор'], ['admin', 'Адмін'], ...(canOwner ? [['owner', 'Власник']] : [])]} />
      <button className="primary" disabled={busy || !id || !!wrong}>Додати</button>
    </form>
  );
}

/** Saving people: [busy, act(fn, okText)] with a message about how it went. */
export function useAct(notify, after) {
  const [busy, setBusy] = useState(false);
  const last = useRef(after);
  last.current = after;
  const act = async (fn, okText) => {
    setBusy(true);
    try { await fn(); await last.current?.(); if (okText) notify(okText); return true; }
    catch (e) { notify(`Не вдалося: ${e.message ?? e}`, 'error'); return false; }
    finally { setBusy(false); }
  };
  return [busy, act];
}

export const addPerson = (act, rows, who) => async (form) => {
  const old = rows?.find((p) => p.discord_id === form.discord_id.trim());
  const name = form.note.trim() || old?.note || form.discord_id.trim();
  return act(() => saveStaff({ ...form, note: form.note.trim() || old?.note }, who), `${name} тепер ${ROLES[form.role]}`);
};

/** Sets or changes the password that a new wipe asks for. The database keeps only its hash. */
export function WipePassword({ isSet, needOld = isSet, onDone, notify }) {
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
      {needOld && <label>Старий пароль<input type="password" autoComplete="off" value={old} onChange={(e) => setOld(e.target.value)} /></label>}
      <label>Новий пароль (від 8 символів)<input type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} /></label>
      <label>Ще раз<input type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} /></label>
      {err && <p className="error" role="alert">{err}</p>}
      <div className="actions">
        <button className="primary" disabled={busy || next.length < 8 || !again || (needOld && !old)}>Зберегти пароль</button>
        {isSet && <button type="button" onClick={onDone}>Скасувати</button>}
      </div>
    </form>
  );
}
