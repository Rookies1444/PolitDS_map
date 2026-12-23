// PolitDS Interactive Map - Discord bot without a server.
// Reads the members of the Discord server that have the role «Країна», takes the country from the nickname
// («SWE | Швеція» -> SWE) and writes the players to the `players` table, so the map shows who plays which country.
// Runs every 10 minutes (pg_cron, see supabase/bot.sql) and when an admin presses «Оновити зараз».
//
// Secrets (Supabase -> Edge Functions -> Secrets):
//   DISCORD_BOT_TOKEN    the bot's token (Discord Developer Portal -> Bot -> Reset Token)
//   DISCORD_GUILD_ID     the server's ID (right click on the server -> «Копіювати ID сервера»)
//   DISCORD_PLAYER_ROLE  the players' role: its ID (right click on the role -> «Копіювати ID ролі») or its exact name
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided by Supabase itself.
import { createClient } from 'jsr:@supabase/supabase-js@2';

const API = 'https://discord.com/api/v10';
const MIN_GAP_MS = 30_000; // the function is public: never ask Discord more often than this
const NICK = /^\s*([A-Z]{3})\s*[|｜¦│┃/]\s*(.*)$/;

// Nicknames are often decorated: «ʙᴇʟ | Бельгія», «𝐁𝐄𝐋 | ...», or Cyrillic letters that look Latin («ВЕL»).
// Turn them into plain Latin capitals before reading the country code.
const LOOKALIKE: Record<string, string> = {
  А: 'A', В: 'B', Е: 'E', К: 'K', М: 'M', Н: 'H', О: 'O', Р: 'P', С: 'C', Т: 'T', Х: 'X', У: 'Y', І: 'I', Ј: 'J', Ѕ: 'S',
  а: 'A', в: 'B', е: 'E', к: 'K', м: 'M', н: 'H', о: 'O', р: 'P', с: 'C', т: 'T', х: 'X', у: 'Y', і: 'I', ј: 'J', ѕ: 'S',
  ᴀ: 'A', ʙ: 'B', ᴄ: 'C', ᴅ: 'D', ᴇ: 'E', ꜰ: 'F', ɢ: 'G', ʜ: 'H', ɪ: 'I', ᴊ: 'J', ᴋ: 'K', ʟ: 'L', ᴍ: 'M', ɴ: 'N',
  ᴏ: 'O', ᴘ: 'P', ǫ: 'Q', ʀ: 'R', ꜱ: 'S', ᴛ: 'T', ᴜ: 'U', ᴠ: 'V', ᴡ: 'W', ʏ: 'Y', ᴢ: 'Z',
};
function plain(nick: string) {
  // NFKC turns 𝐁𝐄𝐋, ＢＥＬ, Ⓑ… into ordinary letters; the table handles the rest
  const s = nick.normalize('NFKC');
  const head = [...s.slice(0, 12)].map((ch) => LOOKALIKE[ch] ?? ch).join('').toUpperCase();
  return head + s.slice(12);
}

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};
const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

async function discord(path: string, token: string) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const res = await fetch(API + path, { headers: { Authorization: `Bot ${token}` } });
    if (res.status === 429) { // rate limited: wait as long as Discord asks
      const { retry_after = 1 } = await res.json().catch(() => ({}));
      await new Promise((r) => setTimeout(r, Math.ceil(retry_after * 1000) + 100));
      continue;
    }
    if (!res.ok) {
      const text = await res.text();
      if (res.status === 401) throw new Error('Discord не прийняв токен бота (DISCORD_BOT_TOKEN). Згенеруй новий і заміни секрет.');
      if (res.status === 403) throw new Error('Бот не бачить учасників: увімкни «Server Members Intent» у Discord Developer Portal -> Bot і перевір, що бот є на сервері.');
      if (res.status === 404) throw new Error('Сервер не знайдено: перевір DISCORD_GUILD_ID і чи бота запросили на цей сервер.');
      throw new Error(`Discord ${res.status}: ${text.slice(0, 200)}`);
    }
    return res.json();
  }
  throw new Error('Discord довго відповідає «зачекайте», спробуй пізніше.');
}

function avatarUrl(m: any) {
  if (m.avatar) return `https://cdn.discordapp.com/guilds/${m.guild_id}/users/${m.user.id}/avatars/${m.avatar}.png?size=64`;
  if (m.user.avatar) return `https://cdn.discordapp.com/avatars/${m.user.id}/${m.user.avatar}.png?size=64`;
  return null;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return reply('ok');
  const token = Deno.env.get('DISCORD_BOT_TOKEN');
  const guild = Deno.env.get('DISCORD_GUILD_ID');
  const roleSetting = (Deno.env.get('DISCORD_PLAYER_ROLE') ?? 'Країна').trim();
  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
    auth: { persistSession: false },
  });

  // Anyone can call this address (the timer has no sign-in), so names and roles are told only to curators and admins
  const auth = req.headers.get('Authorization') ?? '';
  let staff = false;
  if (/^Bearer ey/.test(auth)) {
    const asCaller = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY') ?? '', {
      auth: { persistSession: false }, global: { headers: { Authorization: auth } },
    });
    staff = (await asCaller.rpc('is_staff')).data === true;
  }
  const answer = (body: Record<string, unknown>, status = 200) => reply(staff ? body : { ok: body.ok ?? true }, status);

  const { data: last } = await db.from('bot_status').select('*').eq('id', 1).maybeSingle();
  if (last?.started_at && Date.now() - new Date(last.started_at).getTime() < MIN_GAP_MS) {
    return answer({ skipped: true, status: last });
  }
  await db.from('bot_status').upsert({ id: 1, started_at: new Date().toISOString() });

  const finish = async (fields: Record<string, unknown>) => {
    const row = { id: 1, finished_at: new Date().toISOString(), ...fields };
    await db.from('bot_status').upsert(row);
    return row;
  };

  try {
    if (!token || !guild) throw new Error('Не задані секрети DISCORD_BOT_TOKEN і DISCORD_GUILD_ID.');

    const roles: any[] = await discord(`/guilds/${guild}/roles`, token);
    const role = roles.find((r) => r.id === roleSetting)
      ?? roles.find((r) => r.name.trim().toLowerCase() === roleSetting.toLowerCase());
    if (!role) throw new Error(`На сервері немає ролі «${roleSetting}» (перевір DISCORD_PLAYER_ROLE).`);

    // all members, 1000 per request
    const members: any[] = [];
    for (let after = '0'; ;) {
      const page: any[] = await discord(`/guilds/${guild}/members?limit=1000&after=${after}`, token);
      members.push(...page);
      if (page.length < 1000) break;
      after = page[page.length - 1].user.id;
    }

    const { data: countries, error: cErr } = await db.from('countries').select('code');
    if (cErr) throw cErr;
    const known = new Set(countries!.map((c) => c.code));

    const players: any[] = [];
    const unmatched: { name: string; nick: string; reason: string }[] = [];
    for (const m of members) {
      if (m.user.bot || !m.roles.includes(role.id)) continue;
      m.guild_id = guild;
      const person = m.user.global_name || m.user.username;
      const nick = m.nick || m.user.global_name || m.user.username;
      const match = NICK.exec(plain(nick));
      const code = match?.[1].toUpperCase();
      if (!code) unmatched.push({ name: person, nick, reason: 'нік не у форматі «SWE | Швеція»' });
      else if (!known.has(code)) unmatched.push({ name: person, nick, reason: `немає країни з кодом ${code}` });
      players.push({
        discord_id: m.user.id,
        display_name: person,
        avatar_url: avatarUrl(m),
        country_code: code && known.has(code) ? code : null,
        confirmed: !!code && known.has(code),
        updated_at: new Date().toISOString(),
      });
    }

    // one country, two players: the map can show only one of them, so tell the admins
    const byCode: Record<string, any[]> = {};
    for (const p of players) if (p.country_code) (byCode[p.country_code] ??= []).push(p);
    for (const [code, list] of Object.entries(byCode)) {
      if (list.length > 1) {
        for (const p of list) unmatched.push({ name: p.display_name, nick: code, reason: `країну ${code} мають одразу ${list.length} гравці` });
      }
    }

    if (players.length) {
      const { error } = await db.from('players').upsert(players);
      if (error) throw error;
    }
    // people who lost the role or left the server are no longer players
    const keep = new Set(players.map((p) => p.discord_id));
    const old: string[] = [];
    for (let from = 0; ; from += 1000) { // at most 1000 rows come at once
      const { data, error } = await db.from('players').select('discord_id').order('discord_id').range(from, from + 999);
      if (error) throw error;
      old.push(...data.map((p) => p.discord_id));
      if (data.length < 1000) break;
    }
    const gone = old.filter((id) => !keep.has(id));
    for (let i = 0; i < gone.length; i += 100) { // the ids go into the address of the request: keep it short
      const { error } = await db.from('players').delete().in('discord_id', gone.slice(i, i + 100));
      if (error) throw error;
    }

    // For checking the setup: which roles do people with a country nickname have?
    const roleName = Object.fromEntries(roles.map((r) => [r.id, r.name]));
    const byRole: Record<string, number> = {};
    let countryNicks = 0;
    for (const m of members) {
      if (m.user.bot || !NICK.exec(plain(m.nick || m.user.global_name || m.user.username))) continue;
      countryNicks++;
      for (const id of m.roles) byRole[roleName[id] ?? id] = (byRole[roleName[id] ?? id] ?? 0) + 1;
    }
    const commonRoles = Object.entries(byRole).sort((a, b) => b[1] - a[1]).slice(0, 8);
    console.log(JSON.stringify({ role: role.name, countryNicks, commonRoles }));

    const row = await finish({
      ok: true, error: null, members: members.length, players: players.filter((p) => p.confirmed).length,
      removed: gone.length, unmatched,
    });
    return answer({ ...row, role: role.name, countryNicks, commonRoles });
  } catch (e) {
    const row = await finish({ ok: false, error: (e as Error).message ?? String(e) });
    return answer(row, 500);
  }
});
