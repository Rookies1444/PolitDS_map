// PolitDS Interactive Map - Discord bot without a server.
// Reads the members of the Discord server that have the role «Країна», takes the country from the nickname
// («SWE | Швеція» -> SWE) and writes the players to the `players` table, so the map shows who plays which country.
// Runs every 10 minutes (pg_cron, see supabase/bot.sql) and when an admin presses «Оновити зараз».
//
// Secrets (Supabase -> Edge Functions -> Secrets):
//   DISCORD_BOT_TOKEN    the bot's token (Discord Developer Portal -> Bot -> Reset Token)
//   DISCORD_GUILD_ID     the server's ID (right click on the server -> «Копіювати ID сервера»)
//   DISCORD_PLAYER_ROLE  optional, the name of the players' role; «Країна» by default
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided by Supabase itself.
import { createClient } from 'jsr:@supabase/supabase-js@2';

const API = 'https://discord.com/api/v10';
const MIN_GAP_MS = 30_000; // the function is public: never ask Discord more often than this
const NICK = /^\s*([A-Za-z]{3})\s*[|｜¦]\s*(.*)$/;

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
  const roleName = (Deno.env.get('DISCORD_PLAYER_ROLE') ?? 'Країна').trim();
  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
    auth: { persistSession: false },
  });

  const { data: last } = await db.from('bot_status').select('*').eq('id', 1).maybeSingle();
  if (last?.started_at && Date.now() - new Date(last.started_at).getTime() < MIN_GAP_MS) {
    return reply({ skipped: true, status: last });
  }
  await db.from('bot_status').upsert({ id: 1, started_at: new Date().toISOString() });

  const finish = async (fields: Record<string, unknown>, status = 200) => {
    const row = { id: 1, finished_at: new Date().toISOString(), ...fields };
    await db.from('bot_status').upsert(row);
    return reply(row, status);
  };

  try {
    if (!token || !guild) throw new Error('Не задані секрети DISCORD_BOT_TOKEN і DISCORD_GUILD_ID.');

    const roles: any[] = await discord(`/guilds/${guild}/roles`, token);
    const role = roles.find((r) => r.name.trim().toLowerCase() === roleName.toLowerCase());
    if (!role) throw new Error(`На сервері немає ролі «${roleName}».`);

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
      const match = NICK.exec(nick);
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

    if (players.length) {
      const { error } = await db.from('players').upsert(players);
      if (error) throw error;
    }
    // people who lost the role or left the server are no longer players
    const keep = new Set(players.map((p) => p.discord_id));
    const { data: old } = await db.from('players').select('discord_id');
    const gone = (old ?? []).map((p) => p.discord_id).filter((id) => !keep.has(id));
    if (gone.length) await db.from('players').delete().in('discord_id', gone);

    return await finish({
      ok: true, error: null, members: members.length, players: players.filter((p) => p.confirmed).length,
      removed: gone.length, unmatched,
    });
  } catch (e) {
    return await finish({ ok: false, error: (e as Error).message ?? String(e) }, 500);
  }
});
