// What the owner's page says about its numbers. No network, no React: easy to test.

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const word = (n, one, few, many) => {
  const m10 = n % 10, m100 = n % 100;
  return `${n} ${m10 === 1 && m100 !== 11 ? one : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? few : many}`;
};

/** «5 хвилин тому», «3 дні тому»; later than now (a wrong clock) counts as now. */
export function ago(t, now = Date.now()) {
  const d = now - new Date(t).getTime();
  if (d < MIN) return 'щойно';
  if (d < HOUR) return `${word(Math.floor(d / MIN), 'хвилину', 'хвилини', 'хвилин')} тому`;
  if (d < DAY) return `${word(Math.floor(d / HOUR), 'годину', 'години', 'годин')} тому`;
  if (d < 60 * DAY) return `${word(Math.floor(d / DAY), 'день', 'дні', 'днів')} тому`;
  return `${word(Math.floor(d / (30 * DAY)), 'місяць', 'місяці', 'місяців')} тому`;
}

/** Length of a bar in percent; something that is not zero is never invisible. */
export const shareOf = (n, top) => (n <= 0 ? 0 : Math.max(3, Math.min(100, Math.round((100 * n) / top))));

/** Bars of the activity chart: { top: the round number at the top, bars: heights in percent }. */
export function daysToShow(days) {
  const max = Math.max(0, ...days.map((d) => d.actions));
  const step = 10 ** Math.floor(Math.log10(Math.max(max, 1)));
  const top = [1, 2, 5, 10].map((k) => k * step).find((v) => v >= max) ?? max;
  return { top, bars: days.map((d) => shareOf(d.actions, top)) };
}

const FREE_DB = 500 * 1024 * 1024; // the free plan of Supabase
const BOT_EVERY = 10 * MIN;

/** [{ id, status: 'ok' | 'warn' | 'bad', title, text }] */
export function health(data, bot, now = Date.now()) {
  const rows = [];
  const late = bot?.finished_at ? now - new Date(bot.finished_at).getTime() : null;
  if (late === null) rows.push({ id: 'bot', status: 'warn', title: 'Discord-бот', text: 'Ще жодного разу не запускався.' });
  else if (bot.ok === false) rows.push({ id: 'bot', status: 'bad', title: 'Discord-бот', text: `Помилка ${ago(bot.finished_at, now)}: ${bot.error}` });
  else if (late > 3 * BOT_EVERY) rows.push({ id: 'bot', status: 'warn', title: 'Discord-бот', text: `Мовчить: останнє оновлення ${ago(bot.finished_at, now)}, а має бути щодесять хвилин.` });
  else rows.push({ id: 'bot', status: 'ok', title: 'Discord-бот', text: `Оновив гравців ${ago(bot.finished_at, now)}, гравців: ${bot.players ?? 0}.` });

  const w = data.wipe;
  if (!w.password_set) rows.push({ id: 'wipe', status: 'warn', title: 'Пароль вайпу', text: 'Ще не задано. Без нього новий вайп не почати.' });
  else if (w.locked_until && new Date(w.locked_until).getTime() > now) rows.push({ id: 'wipe', status: 'bad', title: 'Пароль вайпу', text: 'Хтось п\'ять разів помилився, вайп тимчасово заблоковано. Подивись у подіях, хто це.' });
  else rows.push({ id: 'wipe', status: 'ok', title: 'Пароль вайпу', text: `Заданий ${ago(w.changed_at, now)}.${w.last_wipe ? ` Останній вайп: ${ago(w.last_wipe, now)}.` : ''}` });

  const part = data.db_bytes / FREE_DB;
  rows.push({ id: 'db', status: part > 0.9 ? 'bad' : part > 0.7 ? 'warn' : 'ok', title: 'Місце в базі',
    text: `${Math.round(data.db_bytes / 1048576)} МБ з 500 безкоштовних (${Math.round(part * 100)}%).${part > 0.7 ? ' Коли місце закінчиться, база перестане зберігати зміни.' : ''}` });

  rows.push({ id: 'saved', status: 'ok', title: 'Збережені карти', text: data.snapshots.count
    ? `Є ${data.snapshots.count}, остання ${ago(data.snapshots.last, now)}. Повернути можна в адмінці, у «Журналі».`
    : 'Поки немає: карта зберігається сама перед кожним вайпом.' });
  return rows;
}
