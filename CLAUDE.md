# Goblin Helper Bot («Гоблин Помощник»)

Telegram-бот логова «Бережливый гоблин» (STL / миниатюры): онбординг, подписки, кикстартеры, лоялти/XP, рейды, голосования, платежи в Stars.

Стек: TypeScript (commonjs) + Telegraf 4, PostgreSQL через knex (миграции), Redis (сессии), pino, zod. Node 20. Окружение и первый запуск — `docs/dev-setup.md`.

## Язык и голос
- Общение — русский.
- Любой user-facing текст (реплики, кнопки, уведомления, ошибки) — только через агента `goblin-helper` (`.claude/agents/goblin-helper.md`): голос гоблина, тон зависит от standing получателя. Не сочинять тексты бота напрямую.

## Структура
- `src/core/` — обвязка: router, scenes, nav, permissions, sessions, config, redis, observability
- `src/features/<name>/` — фичи: achievements, admin, invitations, kickstarters, loyalty, onboarding, payments, polls, promo, raids, scrolls, subscriptions
- `src/shared/` — чистая логика; `src/db/` — client, migrations, repos, seeds; `tests/` — unit + integration
- Артефакты в корне: `menu-graph.html` (граф меню), `texts-map.html` + `npm run edit-texts` (редактор текстов)

## Команды
`npm run dev` (watch) · `build` · `typecheck` · `lint` / `lint:fix` · `test` / `test:watch` · `migrate` / `migrate:rollback` / `db:status` · `seed`

## Git
- Коммитить и пушить только по явной просьбе. Коммит — **один** на задачу, без разбивки.
- Пуш — `git push --no-verify`: pre-push (lefthook) гоняет весь vitest, владелец сознательно его пропускает. Pre-commit (tsc + eslint + prettier) не обходить, если не сказано иначе.

## БД — грабли
- `user_roles.role` — Postgres **enum** `userRole`. Новая роль в коде без миграции падает в рантайме: `invalid input value for enum "userRole"`. Добавлять через `ALTER TYPE "userRole" ADD VALUE IF NOT EXISTS '…'` — пример: `src/db/migrations/025_add_adminks_user_role.ts`.
- Значения enum (источник истины — миграции): admin, adminPlus, adminPolls, adminKs, goblin, polls, super, user, prereg, pending, preapproved, rejected, banned, selfbanned, protector, departed.

## UX-планка (обязательный минимум для любого нового меню/сцены — не ждать пинка)
- Списки — пагинация и/или поиск, а не простыня кнопок.
- Wizard-сцены: на каждом шаге кнопки **«Пропустить»** (для необязательных полей) и **«Отмена»** — отдельные; текстовое «пропустить» — плохой флоу.
- Действия — кнопками, не «напиши команду». При вводе значений — подсказки (список доступных ролей при выдаче роли, рублёвый эквивалент при цене в Stars).
- Сообщения в группу — с action-кнопкой (например, «Провести ритуал» у кикстартера).
- Меню зависят от роли и места: функционал ролей показывать в хабе действующего гоблина; «чужаку» — нет.

## Прод (VDS mimiron-hub)
- Бот живёт в `/opt/projects/goblin-bot`, поднимается **docker compose**: `docker compose up -d bot`
  · `docker compose logs -f bot` · `docker compose stop bot`. Образ `node:22-bookworm` с монтированием
  каталога (не собираем: `node_modules` с нативным `canvas` уже стоят на хосте), `restart: unless-stopped`,
  логи json-file с ротацией 10m×5. Postgres 14 и Redis слушают на хосте — отсюда `network_mode: host`.
- Деплой: `npm run build` на хосте (node через nvm) → `docker compose up -d bot`. Миграции — `npm run migrate` там же.
- Ошибки уезжают в **GlitchTip** (https://glitchtip.epinetov.com, проект «Goblin Helper Bot»); включает
  переменная `SENTRY_DSN`. Шлёт `src/core/error-reporting.ts`, подключён хуком pino — туда попадает
  любой `logger.error`/`logger.fatal`, ошибки хендлеров (`bot.catch`) и падения процесса. Без DSN молчит.

## Домен
- 100 ₽ ≈ 77 Telegram Stars (курс зафиксирован 2026-06-21 — при использовании перепроверять).
