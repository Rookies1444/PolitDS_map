-- PolitDS Interactive Map - Discord bot. Run once in Supabase -> SQL Editor, after schema.sql.
-- 1) bot_status: when the bot last read the server and what it found (shown in the admin panel, «Люди»).
-- 2) A job that calls the discord-sync function every 10 minutes. It also keeps the free project awake.

create table if not exists bot_status (
  id           int primary key default 1 check (id = 1),
  started_at   timestamptz,
  finished_at  timestamptz,
  ok           boolean,
  error        text,
  members      int,
  players      int,
  removed      int,
  unmatched    jsonb                                   -- players whose nickname the bot could not read
);
alter table bot_status enable row level security;
drop policy if exists "bot_status staff read" on bot_status;
create policy "bot_status staff read" on bot_status for select using (is_staff());
grant select on bot_status to authenticated;

-- The Discord bot (Edge Function) works with the service role: new projects give it no table access by themselves
grant usage on schema public to service_role;
grant all on all tables in schema public to service_role;
grant usage, select on all sequences in schema public to service_role;

-- the map updates by itself when players change
do $$
begin
  alter publication supabase_realtime add table players;
exception when duplicate_object then null;
end $$;

create extension if not exists pg_cron;
create extension if not exists pg_net;

select cron.unschedule('discord-sync') where exists (select 1 from cron.job where jobname = 'discord-sync');
select cron.schedule('discord-sync', '*/10 * * * *', $$
  select net.http_post(
    url := 'https://ajhrzkqzmtowcgciuqqp.supabase.co/functions/v1/discord-sync',
    headers := '{"Content-Type": "application/json"}'::jsonb,
    body := '{}'::jsonb
  );
$$);
