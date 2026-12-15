# TriZone — Telegram PvP бот (0 ₽)

Сетевой PvP для пошаговой игры «TriZone» через Telegram-бота.  
Без БД, без Firebase/Supabase, без TURN/STUN, без Redis, без матчмейкинга, без платных сервисов.  
Состояние комнат хранится в памяти процесса (`rooms`), правила боя не менялись.

## Файлы

- `core.js` — чистое ядро боя (константы, комбо, `makeRoom`, `applyInitiative`, `resolveRoomSlot`). Без DOM и без зависимостей от `game.js`.
- `bot.js` — Telegram-бот (grammY), комнаты в памяти, кнопки хода/защиты/сплита.
- `package.json` — одна зависимость (`grammy`).
- `game.js`, `index.html` — локальный клиент (не тронуты), локальный PvP на одном экране работает как раньше.

## Что умеет бот

- `/start` — создать матч (Slot 7/InitBreaker) или присоединиться по коду.
- Создатель получает код комнаты и кнопку «🎮 Играть» (`t.me/<bot>?start=CODE`).
- Второй игрок заходит по ссылке/коду — становится Игроком 2.
- Ход атаки: кнопки `Г / К / Н`. Защита: `Г / К / Н` + сплит `Г+К / Г+Н / К+Н`.
- Урон/комбо/блок считает сервер (`resolveRoomSlot`), клиент урон не передаёт.
- Slot 7: 7 слотов на фазу, 2 фазы, раунд до 2 побед. InitBreaker: инициатива (-10 HP), атака до блока.
- Нокаут: победа + кнопка «Новый матч».
- Таймаут: если игрок не сходил 5 минут — победа сопернику, комната закрывается.

## 1) Получить токен бота

1. Открой Telegram и напиши `@BotFather`.
2. Команда `/newbot`.
3. Введи имя бота (любое) и username (должен заканчиваться на `bot`).
4. BotFather выдаст токен вида `123456:ABC...` — сохрани его. Это твой `BOT_TOKEN`.

## 2) Залить код на GitHub

1. Создай репозиторий на GitHub (можно публичный или приватный).
2. Положи в него минимум: `core.js`, `bot.js`, `package.json`, `README.md`  
   (можно и остальные файлы проекта — не мешают).
3. Закоммить и запушить.

## 3) Деплой на Render.com (бесплатно, без карты)

1. Зарегистрируйся на https://render.com через GitHub (карта не нужна).
2. Нажми **New +** → **Web Service**.
3. Подключи GitHub-репозиторий.
4. Настройки:
   - **Environment**: `Node`
   - **Build Command**: `npm install --production`
   - **Start Command**: `npm start`
   - **Instance Type**: `Free`
5. В разделе **Environment Variables** добавь:
   - `BOT_TOKEN` = токен из BotFather
   (других переменных не нужно)
6. Нажми **Create Web Service / Deploy**. Дождись сборки.
7. Открой `t.me/<твой_bot>` → `/start` → «Создать матч» → отправь другу кнопку «Играть»/код.

### Важно про Free tier Render

Free-сервис засыпает примерно через 15 минут без запросов. Для пошаговой игры это нормально:
бот проснётся по следующему сообщению/callback'у, но первый ход после паузы может прийти с задержкой 10–30 секунд. Это не падение и не ошибка. Лечить деньгами не нужно.

## 4) Альтернатива без засыпания (0 ₽ навсегда): Oracle Cloud Always Free

Если нужна работа без «сна», но всё ещё за 0 ₽:

1. Зарегистрируйся в Oracle Cloud (Always Free). Регистрация может попросить карту, но тариф Always Free — 0 ₽.
2. Создай Always Free ARM VM (Ubuntu).
3. Подключись по SSH и установи Node.js/npm:
   ```bash
   sudo apt update
   sudo apt install -y nodejs npm git
   ```
4. Склонируй репозиторий и установи зависимости:
   ```bash
   git clone <URL_твоего_репозитория> trizone
   cd trizone
   npm install --production
   ```
5. Запусти бота (простой вариант):
   ```bash
   export BOT_TOKEN="ТВОЙ_ТОКЕН"
   nohup npm start > bot.log 2>&1 &
   ```
6. Для автозапуска после перезагрузки можно сделать systemd-сервис (опционально). Процесс не засыпает.

## Локальная проверка

```bash
npm install
BOT_TOKEN=твой_токен npm start
```

Проверка ядра (без токена):

```bash
node --check core.js
node --check bot.js
node -e "const c=require('./core.js'); const r=c.makeRoom('classic','p1','p2'); const r2=c.resolveRoomSlot(r,'p1','Г','К'); console.log(JSON.stringify({blocked:r2.blocked,damage:r2.damage,hp2:r2.room.hp2,slot:r2.room.slot,log:r2.room.phaseLog}));"
```

## Ограничения (намеренно, ради 0 ₽)

- Нет базы данных: при рестарте процесса активные комнаты теряются.
- Нет матчмейкинга/очереди/лидербордов.
- Нет WebSocket/TURN/STUN/Firebase/Supabase/Redis.
- Один процесс, память процесса.
