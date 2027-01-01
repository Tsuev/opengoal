# OpenGoal

Персональное приложение для управления жизненными целями, задачами, привычками и адаптивного планирования с ИИ-помощником DeepSeek. Один владелец, одна SQLite-база, один Node.js-процесс, без Docker, Redis, PM2 и микросервисов.

## Возможности

- **Авторизация**: единственный владелец из `AUTH_USERNAME` + Argon2id-хеш пароля, серверные сессии в SQLite с хешами токенов, persistent HttpOnly Secure SameSite cookie (10 лет, скользящее продление), CSRF-защита, rate limit против перебора, список и отзыв сессий.
- **Разделы**: Сегодня, Неделя, Календарь, Цели, Задачи, Регулярные занятия, Входящие, Отложенные задачи, Банк идей, Статистика, ИИ-помощник, История, Настройки.
- **Цели**: иерархия (годовая → этапы → месячные планы → недельные нормы → задачи/привычки), типы увеличение/уменьшение/качественная/этапы/удержание/накопление, история показателей, прогресс, честный прогноз (без выдумки при малых данных), пауза/архив/удаление.
- **Задачи**: типы, статусы, P0–P3, план/дедлайн/дата возврата отдельно, подзадачи, повторения (следующая копия создаётся только при выполнении), быстрый ввод строкой (`Название !p1 @категория ~30м завтра`), поиск, фильтры, сортировка, массовые действия, таймер, дублирование.
- **Регулярные занятия**: недельные/месячные/ежедневные/по дням/интервальные нормы, минимальная и стандартная длительность, пауза, пропуск повторения, изменение нормы без потери истории. Создаются только занятия текущего периода; пропуски не переносятся.
- **Режимы нагрузки**: Обычный, Загруженный, Кризисный + пользовательские; переключение пересчитывает оставшиеся занятия с учётом выполненных; временный режим до даты с авто-возвратом; история режимов.
- **Автопланирование**: 70% доступного времени, резерв 30%, максимум 3 гибкие задачи в день, 1 сложная задача вечером, минимум 1 свободный день в неделю, приоритеты/дедлайны/длительность, без пересечений, без планирования в прошлом, без перегрузки после пропусков.
- **«Не успеваю»**: осталось 15/30/60/своё время, освободить день/несколько дней, облегчить неделю, пауза занятий, перепланировать неделю. Предпросмотр изменений, подтверждение, отмена последнего перепланирования.
- **Откладывание**: на часы, завтра, ближайший свободный день, следующую неделю, до даты, в очередь, пропуск; авто-возврат; после 3 переносов — предложения разобрать задачу.
- **Возвращение после перерыва**: нет накопленных занятий и устаревших уведомлений, показаны реальные обязательства, предложен облегчённый режим и пересчёт недели.
- **Статистика**: день/неделя/месяц/квартал/год/произвольный период, выполнение плана, переносы, пропуски, план/факт времени, направления, календарь активности, привычки, продуктивные дни, часто откладываемые задачи, прогноз целей, режимы; предупреждение после 3 недель ниже 70% с исключением официальных пауз.
- **Недельный обзор**: вопросы в конце недели + авто-формирование плана без опроса.
- **DeepSeek**: OpenAI-совместимый API, стриминга нет, только агрегированный контекст, tool calling `propose_actions`, серверная Zod-валидация, подтверждение пользователя, учёт токенов и лимиты, работа приложения без ИИ.
- **Уведомления**: Web Push (VAPID, Service Worker), утренний план 09:00, вечерние итоги 20:30, тихие часы 21:30–08:30, максимум 2 необязательных в сутки, Europe/Moscow, дедупликация, очистка недействительных подписок, тестовая отправка, приватность текста, планировщик внутри backend (проверка раз в минуту).
- **PWA и офлайн**: manifest, service worker, standalone, установка на iPhone/Android/desktop, IndexedDB-кэш и очередь операций с идемпотентной синхронизацией и разрешением конфликтов.
- **Логи**: собственный ротатор с жёстким лимитом 5 МиБ (активный файл + 4 предыдущих по 1 МиБ), только warn/error в production, без логирования запросов/SQL/секретов/DeepSeek.

## Структура

```
opengoal/
├── frontend/            Vue 3 + TS + Pinia + Router + Vite + PWA
├── backend/             Fastify + TS + better-sqlite3 + Drizzle + Zod
│   ├── src/
│   ├── migrations/
│   ├── tests/           vitest: планировщик, нормы, режимы, откат, sync, auth, логи
│   └── .env.example
├── infrastructure/
│   ├── nginx/opengoal.conf.template
│   ├── systemd/opengoal.service
│   ├── scripts/install.sh
│   ├── scripts/activate-release.sh
│   └── known_hosts
├── .github/workflows/deploy.yml
├── pnpm-workspace.yaml
└── package.json
```

## Локальная разработка

Требуется Node.js 22 и pnpm 10.

```bash
pnpm install
cp backend/.env.example backend/.env   # заполнить AUTH_USERNAME и AUTH_PASSWORD_HASH
# хеш пароля:
pnpm --filter @opengoal/backend hash-password "ваш-пароль"
pnpm dev                                # backend :3100 + frontend :5173 (proxy /api)
```

Команды из корня:

```bash
pnpm install
pnpm dev
pnpm build
pnpm test
pnpm typecheck
pnpm lint
```

Для локального backend в `.env`: `NODE_ENV=development`, `DATABASE_PATH=./data/opengoal.sqlite`, `APP_URL=http://127.0.0.1:5173`, `LOG_DIRECTORY=./data/logs`, `AUTH_USERNAME=owner`, `AUTH_PASSWORD_HASH=...`. В dev cookies не Secure; в production — Secure.

## Первоначальная настройка сервера

Скопировать `infrastructure/` на сервер и выполнить от root:

```bash
sudo APP_DOMAIN=opengoal.alwib.ru \
     APP_URL=https://opengoal.alwib.ru \
     DEPLOY_USER=qarimansur \
     LETSENCRYPT_EMAIL=admin@alwib.ru \
     bash infrastructure/scripts/install.sh
```

Скрипт идемпотентен: проверяет Node.js >= 20, создаёт системного пользователя `opengoal`, каталоги `/var/www/opengoal/{releases,current,shared}`, генерирует `SESSION_SECRET` и VAPID-ключи (только при первом создании `.env`), ставит `systemd`-юнит, поднимает HTTP для ACME, выпускает сертификат Let's Encrypt через webroot и включает HTTPS-конфиг Nginx (порт 443 или 8444, если 443 занят Xray; можно задать `NGINX_LISTEN_PORT`). Существующие `.env`, БД и ключи не перезаписываются.

После первого деплоя задать пароль:

```bash
sudo opengoal-hash-password            # интерактивно, печатает Argon2id-хеш
sudo nano /var/www/opengoal/shared/.env
# AUTH_PASSWORD_HASH=<хеш>
sudo systemctl restart opengoal
```

DeepSeek (опционально): вписать `DEEPSEEK_API_KEY` в `/var/www/opengoal/shared/.env` и перезапустить сервис. Модель задаётся `DEEPSEEK_MODEL`, базовый URL — `DEEPSEEK_BASE_URL`.

## Деплой (GitHub Actions)

Push в `main` запускает `.github/workflows/deploy.yml`:

1. checkout → Node 22 → pnpm 10.26.1 → `pnpm install --frozen-lockfile`;
2. `pnpm typecheck` и `pnpm test`;
3. сборка frontend и компиляция backend;
4. `pnpm deploy --prod` готовит production `node_modules` (better-sqlite3 собирается под Ubuntu 22.04 GitHub Runner);
5. SSH (пароль из `DEPLOY_PASSWORD`, host key проверяется по закреплённому `infrastructure/known_hosts`) → загрузка архива в `/var/www/opengoal/incoming`;
6. удалённый `activate-release.sh`: миграции SQLite → атомарная замена symlink `current` → `systemctl restart opengoal` → health-check backend и frontend → откат на предыдущий релиз при ошибке → удаление старых релизов (остаются текущий и один предыдущий).

Секреты репозитория: `DEPLOY_IP`, `DEPLOY_USER`, `DEPLOY_PASSWORD`.

На сервере:

```
/var/www/opengoal/
├── current -> releases/<sha>
├── releases/            (текущий + предыдущий)
└── shared/
    ├── .env             (root:opengoal 640, не перезаписывается)
    ├── opengoal.sqlite  (WAL, не перезаписывается)
    └── logs/            (opengoal.log* ≤ 5 МиБ)
```

Service: `opengoal.service`, пользователь `opengoal`, слушает `127.0.0.1:3100`. Nginx раздаёт статику, проксирует `/api/`, не кэширует `index.html` и `sw.js`, кэширует `/assets/` и `/fonts/`, `access_log off`, `error_log stderr crit`.

## Переменные окружения backend

См. `backend/.env.example`. Ключевые: `PORT`, `HOST`, `APP_URL`, `TZ`, `DATABASE_PATH`, `AUTH_USERNAME`, `AUTH_PASSWORD_HASH`, `SESSION_SECRET`, `DEEPSEEK_API_KEY`, `DEEPSEEK_BASE_URL`, `DEEPSEEK_MODEL`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`, `LOG_LEVEL`, `LOG_DIRECTORY`, `LOG_MAX_TOTAL_BYTES`.

## Тесты

`pnpm test` запускает 45+ автотестов: авторизация и persistent-сессии, CSRF/перебор, планировщик (70% резерв, лимиты дня, свободный день, дедлайны, прошлое, вечерние сложные задачи), недельные нормы и перенос недель, режимы и кризис/облегчение, откладывание и авто-возврат, «не успеваю» (preview/apply/undo), восстановление после паузы, статистика и недельная проверка, офлайн-синхронизация и конфликты, ротация логов ≤ 5 МиБ, первичный импорт целей.
