# PolitDS Interactive Map

![React](https://img.shields.io/badge/React-18-61dafb?logo=react&logoColor=white)
![Vite](https://img.shields.io/badge/Vite-6-646cff?logo=vite&logoColor=white)
![MapLibre GL](https://img.shields.io/badge/MapLibre_GL-5-396cb2?logo=maplibre&logoColor=white)
![Supabase](https://img.shields.io/badge/Supabase-Postgres-3ecf8e?logo=supabase&logoColor=white)
![GitHub Pages](https://img.shields.io/badge/GitHub_Pages-Actions-222?logo=github&logoColor=white)

**Інтерактивна карта світу для Discord-сервера PolitDS**, де гравці керують країнами, воюють і укладають союзи. Карта показує, кому зараз належить кожен район світу. Коли на сервері щось змінюється, куратори оновлюють карту, і всі бачать це одразу.

### [Відкрити карту](https://rookies1444.github.io/PolitDS_map/)

[![Карта Європи з відкритою карткою Австрії](docs/map.jpg)](https://rookies1444.github.io/PolitDS_map/)

## Що вміє

**Для всіх**

- 250 країн і територій, поділених на понад 51 000 районів
- картка країни: гравець, населення, ВВП, середня зарплата, альянси, васали
- окуповані території зі штрихуванням і лінії фронту
- три види карти: політична, рельєф, супутник
- дороги, залізниці, пошук країни, фільтр за альянсом, збереження карти картинкою
- українська й англійська, телефон і комп'ютер
- працює без інтернету після першого відкриття

**Для кураторів і адмінів**

- передати, окупувати або звільнити райони: по одному, областю, цілою країною чи рамкою
- намалювати нову межу пензлем або по точках
- нові країни, васали, альянси, лінії фронту
- журнал усіх змін зі скасуванням
- новий вайп, захищений паролем, зі збереженням старої карти
- сторінка власника: команда, активність, стан системи

**Автоматично**

- Discord-бот кожні 10 хвилин читає ніки на кшталт `SWE | Швеція` і показує на карті, хто за яку країну грає

## Що використано

| Частина | Технології |
| --- | --- |
| Сайт | React, Vite, JavaScript, CSS |
| Карта | MapLibre GL, PMTiles, polygon-clipping |
| База, вхід, оновлення наживо | Supabase: PostgreSQL з правами доступу на рівні рядків, вхід через Discord, Realtime |
| Discord-бот | Supabase Edge Function (TypeScript, Deno), запуск за розкладом через pg_cron |
| Обробка кордонів | Python (Shapely), mapshaper, tippecanoe |
| Офлайн | Service Worker, Cache Storage |
| Тести | Node.js test runner, тести бази на PostgreSQL |
| Хостинг | GitHub Pages, збірка через GitHub Actions |

## Як це працює

```mermaid
flowchart LR
  A[Відкриті дані кордонів] -->|Python, mapshaper, tippecanoe| B[Файл карти PMTiles]
  B --> C[Сайт на GitHub Pages]
  D[(Supabase)] <-->|стан карти, вхід, зміни| C
  E[Discord-сервер] -->|бот читає ніки| D
```

Контури районів лежать у файлі карти і не змінюються. У базі зберігається лише те, хто чим володіє, і намальовані вручну межі, тому зміни на карті з'являються швидко.

## Швидкий старт

Потрібен Node.js 22. Без бази сайт працює в демо-режимі: зміни зберігаються лише у твоєму браузері.

```bash
git clone https://github.com/Rookies1444/PolitDS_map.git
cd PolitDS_map/web
npm install
npm run dev      # http://localhost:5173
npm test         # тести
```

Файл карти з районами в git не зберігається, його треба зібрати окремо: див. [запуск і налаштування](docs/SETUP.md).

## Документація

| Файл | Про що |
| --- | --- |
| [docs/ADMIN.md](docs/ADMIN.md) | Ролі, адмінка, вайп, сторінка власника |
| [docs/SETUP.md](docs/SETUP.md) | Збірка карти, Supabase, бот, деплой, тести |
| [docs/DATA.md](docs/DATA.md) | Звідки кордони й цифри, стартові зміни карти |

## Структура

| Папка | Що там |
| --- | --- |
| `web/` | Сайт |
| `pipeline/` | Скрипти, які збирають файл карти з відкритих даних |
| `supabase/` | Таблиці, права, функції бази, бот і тести бази |
| `tools/` | Допоміжні скрипти: залізниці, список районів, далекий масштаб |
| `docs/` | Документація |

## Джерела даних

| Дані | Джерело | Ліцензія |
| --- | --- | --- |
| Кордони, області, райони | [geoBoundaries](https://www.geoboundaries.org/) | CC BY 4.0 |
| Спірні місця, назви, залізниці | [Natural Earth](https://www.naturalearthdata.com/) | public domain |
| Міста, дороги, вода | [OpenFreeMap](https://openfreemap.org/), [OpenMapTiles](https://openmaptiles.org/), © [OpenStreetMap](https://www.openstreetmap.org/copyright) | ODbL (дані OpenStreetMap) |
| Рельєф | [Terrain Tiles](https://registry.opendata.aws/terrain-tiles/), Mapzen, AWS Open Data | див. джерело |
| Супутник | [Sentinel-2 cloudless 2016](https://s2maps.eu) by EOX | CC BY 4.0 |
| Населення, ВВП, зарплати | англійська Вікіпедія | CC BY-SA 4.0 |
| Прапори | [flag-icons](https://github.com/lipis/flag-icons) | MIT |

Карта створена для гри: території на ній змінюються за сюжетом сервера.

## Автор

Розробник: **nazyxxs**
