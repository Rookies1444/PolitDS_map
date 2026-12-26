# Запуск і налаштування

[← До головної](../README.md)

## Запуск локально

Потрібні Node.js 20+. Файл карти збирається в Linux або WSL (потрібні `tippecanoe` і `python3` з `shapely`):

```bash
sudo apt install tippecanoe && pip install shapely
bash pipeline/build.sh        # ~8 хв, скачує ~500 МБ даних у pipeline/raw
cd web
npm install
npm run dev                   # http://localhost:5173
```

Без налаштованого Supabase сайт бере стартовий стан з `web/public/data/state.json`.

## Supabase

1. Створити проєкт на supabase.com.
2. SQL Editor → виконати `supabase/schema.sql`.
3. Виконати `supabase/seed.sql`. Файл великий (~5 МБ); якщо редактор не впорається, запустити через `psql`:
   `psql "<connection string>" -f supabase/seed.sql`
4. Виконати по черзі `supabase/wipe.sql`, `supabase/bot.sql` і **останнім** `supabase/security.sql`. Його можна запускати повторно. Якщо колись запускаєш заново `schema.sql`, `wipe.sql` чи `bot.sql`, після них знову запусти `security.sql`.
5. Authentication → Providers → **Discord** (Client ID і Secret з Discord Developer Portal).
6. Додати першого адміна: `insert into staff (discord_id, role, note) values ('<Discord ID>', 'admin', '<нік>');`. Решту кураторів і адмінів він уже додає в адмінці, вкладка «Люди».
7. Discord-бот: Edge Functions → функція `discord-sync` з кодом `supabase/functions/discord-sync/index.ts`, перевірка JWT вимкнена. Які потрібні секрети, написано на початку цього файлу. Запуск що 10 хвилин налаштовує `bot.sql`.

## Деплой на GitHub Pages

1. Settings → Pages → Source: **GitHub Actions**.
2. Push у `main`. Workflow сам збирає `sectors.pmtiles` і сайт. Зазвичай це 1-2 хвилини; якщо змінилось щось у `pipeline/`, карта збирається заново, 30-40 хвилин.
3. Сайт буде на `https://<нік>.github.io/PolitDS_map/`.

Змінні для збірки задаються в Settings → Secrets and variables → Actions → **Variables**: `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `VITE_TILES_URL` (необов'язково, якщо карта лежить у Cloudflare R2).

## Хостинг і якість

Файл карти (`sectors.pmtiles`, ~200 МБ, деталі до зуму 10, далі збільшується) не зберігається в git: його збирає GitHub Actions перед деплоєм, тож ліміт GitHub у 100 МБ на файл у репозиторії тут не заважає.

Для найкращої швидкості й запасу на більшу деталізацію: сайт на **Cloudflare Pages**, файл карти в **Cloudflare R2** (10 ГБ безкоштовно, трафік безкоштовний), адреса файлу в змінній `VITE_TILES_URL`.

## Тести

```bash
cd web && npm test                          # логіка сайту і бота; запускається і перед кожною збіркою
PGHOST=/tmp PGPORT=5432 PGUSER=postgres bash supabase/tests/run.sh   # права і функції бази на тимчасовому PostgreSQL 15+
```

Якщо `npm test` падає, сайт не збереться і стара версія лишиться на місці.

## Офлайн

Після першого відкриття з інтернетом браузер зберігає сайт, останній стан карти і ті її частини, які вже переглядали. Без інтернету відкриється ця карта з позначкою, за який вона час; рельєфу, супутника і нових ділянок зблизька не буде. З меню браузера сайт можна додати на головний екран. Код: `web/sw.template.js`, `web/src/state.js`, `web/src/tiles.js`.
