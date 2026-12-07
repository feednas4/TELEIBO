# TELEIBO

**TELEIBO** — самостоятельный веб-мессенджер в духе Telegram: матово-красный интерфейс с бумажным самолётиком, реальные аккаунты, общая база данных, чаты в реальном времени, группы, каналы, стикеры, звонки WebRTC и встроенный AI-помощник.

Проект не связан с Telegram и не является его клоном. Это независимое приложение с собственным бэкендом, схемой данных и интерфейсом.

> **Статус:** рабочая версия `2.0.0`. Регистрация по имени и паролю, без телефона и SMS.  
> **Важно:** TELEIBO **не использует сквозное шифрование (E2EE)**. Сервер хранит сообщения в базе данных в открытом виде. Подробности — в разделе [Безопасность и честные ограничения](#безопасность-и-честные-ограничения).

---

## Содержание

- [Возможности](#возможности)
- [Стек](#стек)
- [Быстрый старт](#быстрый-старт)
- [Как устроены данные](#как-устроены-данные)
- [Настройки окружения](#настройки-окружения)
- [Supabase PostgreSQL](#supabase-postgresql)
- [AI-помощник](#ai-помощник)
- [Аудио- и видеозвонки](#аудио--и-видеозвонки)
- [Docker](#docker)
- [Деплой в интернет](#деплой-в-интернет)
- [Безопасность и честные ограничения](#безопасность-и-честные-ограничения)
- [Структура проекта](#структура-проекта)
- [Тесты](#тесты)
- [Загрузка на GitHub](#загрузка-на-github)

---

## Возможности

### Аккаунты

- Регистрация без телефона и SMS: имя, уникальный `@username`, пароль, необязательный аватар.
- Автоматический публичный ID вида `TELEIBO-839201`.
- Вход, выход, смена пароля, отзыв активных сеансов.
- Код восстановления `TBO-XXXX-XXXX-XXXX` — единственный способ сбросить пароль.
- Проверка занятости username, защита зарезервированных имён.
- Редактирование имени, username, описания и аватара.
- Удаление аккаунта с очисткой данных.

### Чаты и сообщения

- Личные чаты, группы, каналы, «Избранное» и отдельный чат с TELEIBO AI.
- Обновления в реальном времени через WebSocket.
- Текст, фото, видео, файлы, голосовые сообщения и стикеры.
- Ответы, пересылка, редактирование, удаление.
- Реакции, закрепление сообщений.
- Статусы «отправлено / доставлено / прочитано».
- Индикатор набора текста и присутствие «в сети».
- Непрочитанные счётчики, поиск по чатам, людям и сообщениям.
- Архив, скрытые чаты, отключение уведомлений, очистка истории.
- Бесконечная прокрутка истории и разделитель новых сообщений.

### Группы и каналы

- Создание групп и каналов, публичные каналы с `@username`.
- Роли владельца, администратора и участника.
- Добавление и удаление участников, выдача прав.
- Публикации в каналах, комментарии к постам.
- Реакции, просмотры и статистика канала.
- Пригласительные ссылки и вступление по публичному username.

### Эмодзи и стикеры

- 1911 эмодзи, 9 категорий, поиск с русскими ключевыми словами.
- Недавние и избранные эмодзи.
- Два стартовых SVG-набора: **TELEIBO Planes** и **Crimson Orbs** (18 стикеров).
- Отправка стикеров, избранное, установка наборов.
- Создание собственных наборов, загрузка стикеров и GIF.
- Поиск и управление наборами.

### Звонки

- Аудио- и видеозвонки через WebRTC.
- Входящий вызов, принять/отклонить/завершить.
- Отключение микрофона и камеры.
- История звонков, пропущенные и завершённые вызовы.
- STUN по умолчанию, поддержка TURN через переменные окружения.

### AI

- Встроенный помощник в отдельном чате и в панели диалога.
- Вопросы и ответы, перевод, краткое содержание, исправление текста, помощь с формулировкой, объяснение.
- Любой OpenAI-совместимый провайдер.
- Бесплатный Pollinations по умолчанию или полностью офлайн-режим.
- Честная пометка о том, что AI может ошибаться и что текст может уходить стороннему провайдеру.

### Интерфейс

- Адаптивная вёрстка для телефона, планшета и десктопа.
- Светлая и тёмная темы, несколько акцентных цветов и обоев.
- Масштаб шрифта, уменьшение анимаций.
- Русский, английский и узбекский интерфейс.
- PWA-манифест и иконки.
- Строгий CSP, SVG-иконки без внешних CDN и шрифтов.

---

## Стек

| Слой | Технология |
| --- | --- |
| Frontend | Vanilla JavaScript (ES modules), CSS, HTML, без сборки |
| Backend | Python 3.11+, FastAPI, Uvicorn |
| ORM / БД | SQLAlchemy 2.x, SQLite по умолчанию, PostgreSQL / Supabase по `DATABASE_URL` |
| Realtime | Собственный WebSocket-хаб `/ws` |
| Auth | Собственные JWT-сессии, scrypt-хэши паролей |
| Файлы | Локальный диск, Pillow для проверки и пережатия изображений |
| Звонки | WebRTC, STUN/TURN |
| AI | OpenAI-совместимый HTTP API, Pollinations free tier, офлайн-фолбэк |
| Supabase | Только PostgreSQL. Auth, Realtime и Storage Supabase **не используются** |

Frontend не требует Node.js, сборщика или CDN. Backend сам раздаёт статику из `frontend/`.

---

## Быстрый старт

Требуется **Python 3.11+** (рекомендуется 3.12).

### Windows (PowerShell)

```powershell
git clone https://github.com/ВАШ_АККАУНТ/TELEIBO.git
cd TELEIBO

python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r backend\requirements.txt

cd backend
python run.py
```

Если PowerShell блокирует активацию окружения:

```powershell
Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass
.\.venv\Scripts\Activate.ps1
```

### Linux / macOS

```bash
git clone https://github.com/ВАШ_АККАУНТ/TELEIBO.git
cd TELEIBO

python3 -m venv .venv
source .venv/bin/activate
pip install -r backend/requirements.txt

cd backend
python run.py
```

Откройте **http://127.0.0.1:8000** и зарегистрируйте первый аккаунт.

Полезные адреса:

| Адрес | Назначение |
| --- | --- |
| `http://127.0.0.1:8000` | Приложение |
| `http://127.0.0.1:8000/api/docs` | Swagger UI |
| `http://127.0.0.1:8000/api/health` | Проверка состояния |
| `http://127.0.0.1:8000/api/openapi.json` | OpenAPI-схема |

Для разработки с автоперезагрузкой:

```bash
cd backend
python run.py --reload
```

### Первый запуск

При старте приложение автоматически:

1. Создаёт таблицы базы данных.
2. Генерирует `backend/data/jwt_secret.txt`, если `TELEIBO_SECRET` не задан.
3. Создаёт два стандартных набора стикеров.
4. Создаёт каталоги `backend/data/` и `backend/uploads/`.

**Демо-пользователей и фейковых сообщений нет.** Каждый новый аккаунт получает только личные системные чаты «Избранное» и «TELEIBO AI».

---

## Как устроены данные

По умолчанию используется SQLite:

```text
backend/data/teleibo.db       база данных
backend/data/jwt_secret.txt   секрет подписи токенов
backend/uploads/              загруженные файлы
```

Чтобы начать с чистого листа, остановите сервер и удалите `backend/data/` и `backend/uploads/`. При следующем запуске всё создастся заново.

Файлы доступны по адресам `/media/...`. Имена файлов содержат случайные 32 hex-символа, но **отдельной авторизации на уровне файлового URL нет**. Для чувствительных развёртываний закройте `/media/` на reverse proxy или замените локальное хранилище на приватное объектное хранилище с подписанными ссылками.

---

## Настройки окружения

Скопируйте `.env.example` в `.env` в корне проекта или в `backend/`:

```bash
cp .env.example .env
```

Все переменные необязательны для локального запуска.

| Переменная | По умолчанию | Описание |
| --- | --- | --- |
| `TELEIBO_SECRET` | генерируется | Секрет подписи JWT. Задайте стабильное значение в production. |
| `DATABASE_URL` | SQLite | `postgresql://...` для Supabase/PostgreSQL. |
| `TELEIBO_TOKEN_TTL_DAYS` | `30` | Срок жизни access-токена. |
| `TELEIBO_HIDDEN_TTL_MINUTES` | `15` | Срок жизни токена разблокировки скрытых чатов. |
| `TELEIBO_MAX_UPLOAD_MB` | `50` | Общий лимит загрузки. |
| `TELEIBO_DATA_DIR` | `backend/data` | Каталог БД и секрета. |
| `TELEIBO_UPLOAD_DIR` | `backend/uploads` | Каталог загруженных файлов. |
| `TELEIBO_FRONTEND_DIR` | `frontend` | Каталог статики. |
| `TELEIBO_MEDIA_URL` | `/media` | URL-префикс файлов. |
| `TELEIBO_CORS` | `*` | Разрешённые Origin через запятую. |
| `TELEIBO_STUN` | Google STUN | Список STUN-серверов через запятую. |
| `TELEIBO_TURN_URL` | пусто | TURN-сервер для сложных сетей. |
| `TELEIBO_TURN_USERNAME` | пусто | Логин TURN. |
| `TELEIBO_TURN_PASSWORD` | пусто | Пароль TURN. |
| `AI_API_KEY` | пусто | Ключ OpenAI-совместимого провайдера. |
| `AI_BASE_URL` | Pollinations | Базовый URL AI-провайдера. |
| `AI_MODEL` | `openai` | Имя модели. |
| `TELEIBO_AI_FREE` | `1` | `0` отключает бесплатный внешний провайдер. |
| `TELEIBO_AI_TIMEOUT` | `40` | Таймаут AI-запроса в секундах. |

Пример production-настроек:

```env
TELEIBO_SECRET=длинная-случайная-строка
DATABASE_URL=postgresql://postgres.<ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres
TELEIBO_CORS=https://ваш-домен.ru
TELEIBO_TURN_URL=turn:turn.example.com:3478
TELEIBO_TURN_USERNAME=user
TELEIBO_TURN_PASSWORD=secret
```

---

## Supabase PostgreSQL

TELEIBO использует Supabase **только как PostgreSQL-базу**. Это осознанное решение: приложение работает и без Supabase Auth, Realtime и Storage, потому что все эти функции реализованы в FastAPI.

### 1. Создайте проект

Создайте бесплатный проект на [supabase.com](https://supabase.com).

### 2. Возьмите строку подключения

В Supabase откройте **Project Settings → Database → Connection string → Session pooler**. Используйте подключение через pooler, а не прямой IPv6-адрес, если ваш хостинг не поддерживает IPv6.

Пример:

```text
postgresql://postgres.abcdefgh:ВАШ_ПАРОЛЬ@aws-0-eu-central-1.pooler.supabase.com:5432/postgres
```

### 3. Установите драйвер PostgreSQL

```bash
pip install "psycopg[binary]>=3.2"
```

### 4. Примените схему

**Вариант A — автоматически.** Просто запустите приложение с `DATABASE_URL`. SQLAlchemy создаст таблицы при старте.

**Вариант B — вручную.** Откройте SQL Editor в Supabase и выполните содержимое [`supabase/schema.sql`](supabase/schema.sql). Файл создаётся скриптом:

```bash
python scripts/generate_schema.py
```

Схема включает 17 таблиц, индексы и `ENABLE ROW LEVEL SECURITY` для всех таблиц. Политик RLS нет: приложение подключается ролью `postgres`/service role и обходит RLS, а публичный Supabase Data API не получает доступ к данным.

### 5. Запустите приложение

```env
DATABASE_URL=postgresql://postgres.<ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres
```

```bash
cd backend
python run.py
```

### Ограничения Supabase-режима

- Supabase Auth не используется: аккаунты и сессии живут в таблицах TELEIBO.
- Supabase Realtime не используется: сообщения доставляются WebSocket-хабом FastAPI.
- Supabase Storage не используется: файлы лежат в `backend/uploads/`.
- Для нескольких процессов/реплик нужен общий слой realtime (Redis/NATS) и общий rate limiter. Текущий хаб и лимиты работают в памяти одного процесса.
- Не открывайте таблицы через Supabase Data API. RLS включён без политик именно для этого.

---

## AI-помощник

По умолчанию используется бесплатный OpenAI-совместимый endpoint Pollinations. Ключ не нужен.

Чтобы подключить свой провайдер:

```env
AI_API_KEY=sk-...
AI_BASE_URL=https://api.openai.com/v1
AI_MODEL=gpt-4o-mini
TELEIBO_AI_FREE=0
```

`AI_BASE_URL` может указывать на OpenAI, OpenRouter, Together, локальный Ollama/OpenAI-совместимый шлюз и т. п. Если ключ не задан и `TELEIBO_AI_FREE=0`, приложение использует локальный офлайн-фолбэк без внешних запросов.

**Приватность:** при использовании внешнего AI текст запроса отправляется выбранному провайдеру. Не отправляйте в AI пароли, ключи и другие секреты.

---

## Аудио- и видеозвонки

Звонки работают через WebRTC:

- сигнализация — через WebSocket TELEIBO;
- медиа — напрямую между браузерами или через TURN-ретранслятор;
- STUN по умолчанию: Google STUN;
- для строгих NAT, корпоративных сетей и некоторых мобильных операторов нужен TURN.

Пример TURN в `.env`:

```env
TELEIBO_TURN_URL=turn:turn.example.com:3478
TELEIBO_TURN_USERNAME=teleibo
TELEIBO_TURN_PASSWORD=секрет
```

Для доступа к микрофону и камере сайт должен открываться по **HTTPS** (кроме `localhost`/`127.0.0.1`). Без разрешения на микрофон приложение показывает понятное сообщение и не оставляет «мёртвую» кнопку.

---

## Docker

В репозитории есть `Dockerfile` и `docker-compose.yml`.

```bash
cp .env.example .env
docker compose up -d --build
```

Приложение будет доступно на `http://127.0.0.1:8000`. Данные и загрузки сохраняются в именованных volume `teleibo-data` и `teleibo-uploads`.

Для Supabase внутри контейнера добавьте драйвер в образ:

```dockerfile
RUN pip install --no-cache-dir "psycopg[binary]>=3.2"
```

или установите его в своём форке `backend/requirements.txt`.

---

## Деплой в интернет

### Вариант 1: VPS + Caddy/Nginx

1. Установите Python 3.11+, склонируйте репозиторий.
2. Создайте venv и установите зависимости.
3. Настройте `.env`: `TELEIBO_SECRET`, `TELEIBO_CORS`, при необходимости `DATABASE_URL` и TURN.
4. Запустите Uvicorn под systemd/supervisor:

```bash
cd /srv/teleibo/backend
python run.py
```

5. Поставьте reverse proxy с HTTPS и поддержкой WebSocket.

Пример Caddy:

```caddyfile
teleibo.example.com {
    reverse_proxy 127.0.0.1:8000
}
```

Caddy автоматически выдаст TLS-сертификат и проксирует WebSocket.

### Вариант 2: Render / Railway / Fly.io

- Build command: `pip install -r backend/requirements.txt`
- Start command: `cd backend && uvicorn app.main:app --host 0.0.0.0 --port $PORT`

Для SQLite и локальных загрузок нужен **постоянный диск**. Без него база и файлы исчезнут при переразвёртывании. Альтернатива — Supabase PostgreSQL плюс собственное постоянное хранилище файлов.

### Production checklist

- [ ] Задан стабильный `TELEIBO_SECRET`.
- [ ] Включён HTTPS: иначе не будут работать камера и микрофон.
- [ ] `TELEIBO_CORS` ограничен вашим доменом.
- [ ] Для PostgreSQL установлен `psycopg[binary]`.
- [ ] Настроен TURN, если звонки должны работать в строгих сетях.
- [ ] Настроено резервное копирование БД и `backend/uploads/`.
- [ ] `/media/` защищён на уровне прокси или заменён на приватное хранилище.
- [ ] Понятно, что AI-запросы уходят внешнему провайдеру.
- [ ] Не закоммичены `.env`, `backend/data/`, `backend/uploads/`.

---

## Безопасность и честные ограничения

### Что сделано

- Пароли хранятся как **scrypt-хэши** (`N=16384, r=8, p=1`) с индивидуальной солью.
- Код восстановления и PIN скрытых чатов также хранятся в виде хэшей.
- Access-токены подписаны HS256; в базе хранится SHA-256-хэш токена, сессию можно отозвать.
- Проверяются срок действия сессии, отзыв, владелец и участие в чате.
- Скрытые чаты защищены PIN и отдельным короткоживущим токеном `X-Hidden-Token`; сервер не отдаёт их содержимое без разблокировки.
- Загрузки проверяются по расширению, MIME, фактическому содержимому изображений и размеру; опасные форматы (`html`, `js`, `exe`, `svg` и др.) блокируются.
- Для `/media/` включён sandbox-CSP; для приложения — строгий CSP, `nosniff`, `SAMEORIGIN`, `strict-origin-when-cross-origin`.
- Есть ограничения частоты для входа, регистрации, восстановления, загрузок и AI.
- CORS настраивается через `TELEIBO_CORS`.

### Чего здесь нет

- **Нет E2EE.** Сообщения хранятся на сервере и доступны администратору базы. PIN-скрытие — это серверная защита доступа, а не шифрование.
- **Нет Supabase Auth/Realtime/Storage.** Это не ошибка, а выбранная архитектура.
- **Нет push-уведомлений в закрытом браузере.** Системные уведомления работают, пока приложение открыто; полноценный Web Push не реализован.
- **Нет телефона, email и SMS.** Восстановление возможно только по коду восстановления. Потеря кода означает потерю доступа.
- **Нет модерации, жалоб и антиспама уровня публичного продукта.**
- **Нет федерации, ботов, секретных чатов с E2EE, платежей и рекламы.**
- **JWT хранится в `localStorage`.** Это упрощает работу с WebSocket, но повышает требования к защите от XSS. Строгий CSP снижает риск, однако для высокочувствительных установок лучше перейти на httpOnly-cookie + CSRF-защиту.
- **Rate limiting хранится в памяти процесса.** При нескольких воркерах лимиты не общие; нужен Redis или лимиты на уровне reverse proxy.
- **Файлы `/media/...` не проверяют авторизацию.** Ссылки содержат случайный путь, но не являются приватными в строгом смысле.
- **История звонков и сигнализация идут через сервер.** Медиа WebRTC шифруется транспортом (DTLS-SRTP), но TURN-сервер видит метаданные соединения.
- **AI может ошибаться.** Ответы не являются истиной в последней инстанции.

Если нужен мессенджер для действительно чувствительных данных, добавьте E2EE, приватное объектное хранилище, httpOnly-сессии, внешний rate limiter, аудит и профессиональный security review. Не считайте этот проект готовым к high-risk использованию без доработок.

---

## Структура проекта

```text
TELEIBO/
├── backend/
│   ├── app/
│   │   ├── main.py           FastAPI, статика, CSP, rate limits
│   │   ├── config.py         переменные окружения
│   │   ├── database.py       SQLAlchemy engine/session
│   │   ├── models.py         17 таблиц
│   │   ├── security.py       scrypt, JWT, коды
│   │   ├── storage.py        загрузки и проверка файлов
│   │   ├── realtime.py       WebSocket-хаб
│   │   ├── events.py         рассылка событий
│   │   ├── services.py       общая бизнес-логика
│   │   ├── ai_service.py     AI-провайдеры и офлайн-фолбэк
│   │   ├── seed.py           стартовые наборы стикеров
│   │   └── routers/          auth, users, chats, messages,
│   │                         uploads, stickers, calls, ai, ws
│   ├── data/                 создаётся при запуске, не коммитится
│   ├── uploads/              создаётся при запуске, не коммитится
│   ├── requirements.txt
│   └── run.py
├── frontend/
│   ├── index.html
│   ├── manifest.webmanifest
│   ├── assets/               логотип, PNG-иконки, 18 SVG-стикеров
│   ├── css/                  токены, layout, чат, компоненты,
│   │                         настройки, звонки, адаптивность
│   └── js/                   app, auth, chats, chat, panels,
│                             calls, emoji, i18n, api, ui, state
├── scripts/
│   ├── generate_emoji.py     генератор emoji-data.js
│   ├── generate_stickers.py  генератор SVG-стикеров
│   ├── generate_schema.py    генератор supabase/schema.sql
│   ├── smoke_test.py         REST-регрессия
│   ├── ws_test.py            WebSocket-регрессия
│   └── requirements-test.txt
├── supabase/
│   └── schema.sql            PostgreSQL DDL + RLS
├── .env.example
├── .gitignore
├── .dockerignore
├── Dockerfile
├── docker-compose.yml
└── README.md
```

---

## Тесты

Сервер должен быть запущен на `http://127.0.0.1:8000`.

```bash
pip install -r scripts/requirements-test.txt

python scripts/smoke_test.py
python scripts/ws_test.py
```

Тесты создают случайных пользователей и тестовые чаты в текущей базе. **Не запускайте их против production-базы.**

Проверяется:

- регистрация, вход, восстановление;
- личные чаты, группы, каналы;
- сообщения, ответы, реакции, редактирование, закрепление, пересылка;
- прочитано/доставлено, архив, скрытые чаты и PIN;
- стикеры и загрузка фото;
- AI-перевод;
- звонки;
- блокировки, настройки и профиль;
- WebSocket: typing, `message:new`, delivered/read, фильтрация скрытых чатов, сигнализация звонка, presence.

Другой адрес сервера:

```bash
TELEIBO_TEST_BASE=https://teleibo.example.com python scripts/smoke_test.py
```

Тесты создают данные, поэтому используйте тестовую базу.

---

## Загрузка на GitHub

Репозиторий уже содержит `.gitignore`, который исключает секреты, базу и загрузки.

```bash
cd TELEIBO
git init
git add .
git commit -m "TELEIBO 2.0.0"
git branch -M main
git remote add origin https://github.com/ВАШ_АККАУНТ/TELEIBO.git
git push -u origin main
```

Если репозиторий уже создан на GitHub и содержит README, используйте:

```bash
git pull --rebase origin main
git push -u origin main
```

### Что не должно попасть в репозиторий

- `.env`
- `backend/data/`
- `backend/uploads/`
- `backend/data/jwt_secret.txt`
- `backend/data/teleibo.db`
- `__pycache__/`
- `*.zip`
- `scripts/missing-i18n.json`

Проверка перед push:

```bash
git status --short
git ls-files | Select-String -Pattern "backend/data|backend/uploads|\.env$"
```

На Linux/macOS последняя команда:

```bash
git ls-files | grep -E "backend/data|backend/uploads|(^|/)\.env$"
```

---

## Лицензия и атрибуция

Проект использует собственные исходники TELEIBO. Сторонние библиотеки распространяются по своим лицензиям: FastAPI, SQLAlchemy, Uvicorn, Pillow, PyJWT, httpx, psycopg, websockets.

Название TELEIBO, логотип и дизайн созданы для этого проекта. Проект не аффилирован с Telegram Messenger LLP.
