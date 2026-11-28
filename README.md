# SkyNet — ИИ-помощник по подбору тарифа и проверке роутера

Прототип чат-помощника в образе маскота для копии сайта SkyNet с проверкой адреса, подбором домашнего тарифа, диагностикой ограничений роутера, гибридным RAG и сохранением предзаполненных заявок на бесплатном тарифе Cloudflare.

## Демо для жюри

- **Публичный URL:** https://skynet-assistant.skynet-assistant-workspace.workers.dev/
- **QR-код для показа:** сгенерируйте QR-код на точную ссылку `https://skynet-assistant.skynet-assistant-workspace.workers.dev/` (например, через любой офлайн-генератор или встроенный QR-генератор браузера перед защитой).
- **Основные сценарии проверки (см. `TASK.md` и `demo-data/demo-scenarios.md`):**
  1. `DEMO-01`: `Демо-улица, 10, Санкт-Петербург` — один пользователь, сериалы, запрос акции (`demo_ineligible`) → объяснение ограничения акции и рекомендация `T-100` (`850 ₽` за 30 дней / `8400 ₽` за 365 дней, от `700 ₽/мес`).
  2. `DEMO-02`: `Демо-улица, 20, корпус 1, Санкт-Петербург` (`PON`) — семья из 4 человек, удалённая работа и игры, старый роутер `DemoRouter R100` → рекомендация `T-1000` (`2000 ₽` за 30 дней), выявление ограничения портов `100 Мбит/с`, предложение `Cudy WR3000` (`3500 ₽`) и терминала ONT `Eltex NTU-1L` (`1800 ₽` покупка / `100 ₽/мес`), передача в предзаполненную заявку.
  3. `TASK-05`: `Демо-улица, 99, Санкт-Петербург` — дом отсутствует в учебной базе → показ каталога зоны без ложного подтверждения покрытия и форма запроса технической возможности.

## Архитектура на Cloudflare Free

- **Единый Cloudflare Worker + Static Assets (`wrangler.jsonc`):**
  - `skynet-site/` собирается в чистую статику (`output: "export"`, `trailingSlash: true` → `skynet-site/out/`, 22 статических маршрута) и отдаётся с **0 мс CPU Worker** на том же origin без CORS.
  - Запросы `/api/*` обрабатывает лёгкий TypeScript Worker (`worker/src/`, бандл ~`153 KiB` / `30.5 KiB` gzip при лимите 3 MiB).
- **Cloudflare D1 (`DB`):** хранит структурированные справочники (`zones`, `addresses`, `tariffs`, `routers`), чанки знаний (`rag_chunks`), защищённые токеном сессии (`sessions`, `messages`), идемпотентные заявки (`applications`, `coverage_requests`) и воронку аналитики (`analytics_events`).
- **Двухконтурный RAG:**
  - *Офлайн:* `export_rag.py` конвертирует `TARIFS_RAG.md` и `PRODUCT_RAG.md` в `rag-data/catalog.json` (**106 чанков**), а `scripts/build-rag-and-seed.mjs` собирает миграцию D1 `worker/migrations/0002_seed.sql`. Опционально `scripts/index-vectorize.mjs` загружает эмбеддинги `@cf/baai/bge-m3` в **Cloudflare Vectorize** (`skynet-rag`).
  - *Рантайм:* `searchKnowledge` выполняет быстрый лексический поиск по 106 строкам D1 (< 1 мс CPU) и при заполненном Vectorize объединяет результаты через RRF (`hybrid` / `lexical_fallback`). Все цены, акции, зоны и скорости портов рассчитываются строго детерминированным кодом поверх D1.
- **LLM (`env.AI` / внешний провайдер):** по умолчанию используется `Cloudflare Workers AI` (`@cf/meta/llama-3.3-70b-instruct-fp8-fast`), через `.dev.vars` и секреты поддерживаются также `gemini` и `openai-compatible`.

## Локальный запуск и проверки

Требуются **Node.js >= 24** и **Python 3**. На Windows PowerShell используйте `npm.cmd` / `npx.cmd`.

```powershell
# 1. Установка зависимостей (корень и сайт)
npm.cmd install
cd skynet-site
npm.cmd install
cd ..

# 2. Сборка статики, экспорт RAG/сида D1 и проверка типов
npm.cmd run build:all

# 3. Применение миграций в локальную D1
npm.cmd run db:migrate:local

# 4. Запуск модульных и интеграционных тестов (9/9 кейсов)
npm.cmd test

# 5. Запуск единого локального сервера (статика + /api/*)
npm.cmd run dev
```

Для работы живого LLM в локальном режиме (`wrangler dev --local`) скопируйте `.dev.vars.example` в `.dev.vars` и задайте `LLM_PROVIDER` + `LLM_API_KEY` (например `gemini`) и `ADMIN_TOKEN` (файл `.dev.vars` добавлен в `.gitignore`).

## Обновление базы знаний RAG и деплой

```powershell
# 1. Обновить JSON и SQL-сид после правок в TARIFS_RAG.md / PRODUCT_RAG.md
npm.cmd run rag:seed

# 2. Применить миграции на удалённую D1
npx.cmd wrangler d1 migrations apply skynet-assistant-db --remote

# 3. (Опционально, при наличии CF_API_TOKEN в .dev.vars) обновить эмбеддинги в Vectorize
npm.cmd run rag:vectorize

# 4. Задать продакшн-секреты (если ещё не заданы) и задеплоить
npx.cmd wrangler secret put ADMIN_TOKEN
npm.cmd run build:all
npm.cmd run deploy

# 5. Проверить живой деплой сквозным smoke-скриптом
node scripts/e2e-smoke.mjs https://skynet-assistant.skynet-assistant-workspace.workers.dev
```

## Структура репозитория

| Путь | Назначение |
|---|---|
| `TASK.md`, `METRICS.md`, `DEVELOPMENT_PLAN.md` | Постановка задачи, критерии жюри (`JURY-01`..`JURY-04`) и рабочий план. |
| `TARIFS_RAG.md`, `PRODUCT_RAG.md`, `rag-data/catalog.json` | Исходные знания о тарифах и оборудовании (срез `2026-11-27`, 106 чанков). |
| `demo-data/` | Учебные адреса, зоны, тарифы, роутеры, правила диалога и сценарии приёмки. |
| `worker/` | Код Cloudflare Worker, доменные сервисы, RAG-поиск, миграции D1 и тесты. |
| `skynet-site/` | Копия сайта SkyNet (Next.js 16 static export) + изолированный виджет `src/components/assistant/`. |
| `scripts/` | Скрипты генерации сидов (`build-rag-and-seed.mjs`), индексации Vectorize (`index-vectorize.mjs`) и E2E-приёмки (`e2e-smoke.mjs`). |
| `docs/AGENT_CONTEXT.md`, `docs/EXECUTION_PROMPTS.md` | Технический якорь проекта и пошаговые промпты реализации. |

## Известные ограничения демо и план пилота (`JURY-04`)

- **Учебная база домов:** `demo-data/addresses.json` содержит 6 демонстрационных адресов; для промышленного пилота нужна интеграция с реальным API адресной доступности SkyNet (включая технологию дома и применимость промоакций после SMS-подтверждения).
- **Приём заявок:** заявки (`applications`) и запросы проверки покрытия (`coverage_requests`) сохраняются в D1 со статусами `demo_saved` / `pending_technical_check`; для пилота подключается адаптер отправки в CRM/биллинг SkyNet.
- **Акционные даты:** срок подключения по ноябрьским акциям в срезе — `2026-11-30`; в `wrangler.jsonc` задан `DEMO_DATE_OVERRIDE="2026-11-28"` для воспроизводимости демонстрации (уберите переменную после обновления тарифного среза).
- **Векторный индекс Vectorize:** без `CF_API_TOKEN` для офлайн-загрузки в `skynet-rag` поиск по `rag_chunks` работает через лексический индекс D1 (`lexical_fallback`).
- **Метрика пилота:** конверсия подбора в заявку (`applicationsCount / startedSelectionSessions`), собираемая в `analytics_events` и доступная через защищённый эндпоинт `GET /api/metrics`.
