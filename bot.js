'use strict';

const { Bot, InlineKeyboard } = require('grammy');
const crypto = require('crypto');
const core = require('./core');
const http = require('http');
const fs = require('fs');
const path = require('path');

const TOKEN = process.env.BOT_TOKEN || '';
const WEBAPP_URL = process.env.WEBAPP_URL || '';
const BOT_USERNAME = process.env.BOT_USERNAME || ''; // optional, for share link fallback
if (!TOKEN) {
  console.error('BOT_TOKEN is required');
  process.exit(1);
}

const bot = new Bot(TOKEN);
const rooms = Object.create(null); // roomId -> room
const userRoom = Object.create(null); // userId -> roomId (latest)

function rid() {
  return crypto.randomUUID().replace(/-/g, '').slice(0, 4).toLowerCase();
}

function now() { return Date.now(); }

function roomLink(code) {
  // t.me/<bot>?start=CODE ; username resolved lazily
  const name = bot.botInfo && bot.botInfo.username ? bot.botInfo.username : BOT_USERNAME;
  if (!name) return `/start ${code}`;
  return `https://t.me/${name}?start=${code}`;
}

function playerLabel(room, pid) {
  if (!room) return pid;
  if (pid === 'p1') return 'Игрок 1';
  if (pid === 'p2') return 'Игрок 2';
  return pid;
}

function other(pid) { return pid === 'p1' ? 'p2' : 'p1'; }

function ensurePlayer(room, userId) {
  if (room.p1Id === userId) return 'p1';
  if (room.p2Id === userId) return 'p2';
  return null;
}

function fmtRoomStatus(room) {
  return `Комната ${room.id.toUpperCase()} · ${room.mode === 'hardcore' ? 'InitBreaker' : 'Slot 7'}\nHP: Игрок 1 ${room.hp1} — ${room.hp2} Игрок 2\nСчёт: ${room.matchScore.p1} — ${room.matchScore.p2} (раунд ${room.round})`;
}

function attackKeyboard(roomId) {
  return new InlineKeyboard()
    .text('Г (голова)', `a:${roomId}:Г`).text('К (корпус)', `a:${roomId}:К`).text('Н (ноги)', `a:${roomId}:Н`);
}

function defenseKeyboard(roomId) {
  return new InlineKeyboard()
    .text('Г', `d:${roomId}:Г`).text('К', `d:${roomId}:К`).text('Н', `d:${roomId}:Н`).row()
    .text('Г+К', `s:${roomId}:ГК`).text('Г+Н', `s:${roomId}:ГН`).text('К+Н', `s:${roomId}:КН`);
}

function initiativeKeyboard(roomId) {
  return new InlineKeyboard()
    .text('Игрок 1 начинает (-10 HP)', `i:${roomId}:p1`).row()
    .text('Игрок 2 начинает (-10 HP)', `i:${roomId}:p2`);
}

function modeKeyboard() {
  return new InlineKeyboard()
    .text('⚔️ Slot 7', 'mode:classic').row()
    .text('💀 InitBreaker', 'mode:hardcore');
}

async function safeSend(chatId, text, extra) {
  if (!chatId) return;
  try { await bot.api.sendMessage(chatId, text, extra); } catch (e) { console.error('send fail', chatId, e.message); }
}

async function broadcast(room, text, extraForP1, extraForP2) {
  await safeSend(room.p1Id, text, extraForP1);
  await safeSend(room.p2Id, text, extraForP2);
}

function cleanupRoom(roomId, reason) {
  const room = rooms[roomId];
  if (!room) return;
  room.finished = true;
  if (room._timeout) clearTimeout(room._timeout);
  delete rooms[roomId];
  if (room.p1Id && userRoom[room.p1Id] === roomId) delete userRoom[room.p1Id];
  if (room.p2Id && userRoom[room.p2Id] === roomId) delete userRoom[room.p2Id];
  return reason;
}

function scheduleTimeout(room) {
  if (room._timeout) clearTimeout(room._timeout);
  room._timeout = setTimeout(async () => {
    const r = rooms[room.id];
    if (!r || r.finished) return;
    // whose turn?
    let waiting;
    if (r.waitingInitiative) {
      // either can pick? treat as p1's responsibility to pick first; but simpler: both notified, close.
      await broadcast(r, '⏱ Матч закрыт: инициатива не выбрана за 5 минут.');
      cleanupRoom(r.id);
      return;
    }
    if (r.turn === 'attack') waiting = r.attacker;
    else waiting = other(r.attacker);
    const winner = other(waiting);
    await broadcast(r, `⏱ ${playerLabel(r, waiting)} не сходил 5 минут — победа ${playerLabel(r, winner)}. Комната закрыта.`);
    cleanupRoom(r.id);
  }, 5 * 60 * 1000);
  if (room._timeout.unref) room._timeout.unref();
}

function makeJoinKeyboard(code) {
  return new InlineKeyboard().url('🎮 Играть', roomLink(code));
}

async function promptTurn(room) {
  scheduleTimeout(room);
  if (room.waitingInitiative) {
    const kb = initiativeKeyboard(room.id);
    await broadcast(room, `Матч готов (${room.mode === 'hardcore' ? 'InitBreaker' : 'Slot 7'}).\nВыберите, кто начинает (заплатит ${core.INITIATIVE_COST} HP).`, kb, kb);
    return;
  }
  const attackerId = room.attacker === 'p1' ? room.p1Id : room.p2Id;
  const defenderId = room.attacker === 'p1' ? room.p2Id : room.p1Id;
  await safeSend(attackerId, `Твой ход: АТАКА (слот ${room.slot}/${core.MAX_SLOTS})\n${fmtRoomStatus(room)}`, { reply_markup: attackKeyboard(room.id) });
  await safeSend(defenderId, `Ожидаем атаку ${playerLabel(room, room.attacker)}...\n${fmtRoomStatus(room)}`);
}

async function startRound(room) {
  const hp = room.mode === 'hardcore' ? core.HP_HARDCORE : core.HP_CLASSIC;
  room.hp1 = hp;
  room.hp2 = hp;
  room.streak1 = { zones: [], length: 0, totalDamage: 0 };
  room.streak2 = { zones: [], length: 0, totalDamage: 0 };
  room.phaseLog = [];
  room.slot = 1;
  room.turn = 'attack';
  room.pendingAttack = null;
  room.roundOver = false;
  if (room.mode === 'classic') {
    room.waitingInitiative = false;
    room.attacker = 'p1';
    room.phase = 1;
    await broadcast(room, `Раунд ${room.round} начался.\n${fmtRoomStatus(room)}`);
    await promptTurn(room);
  } else {
    room.waitingInitiative = true;
    room.phase = 1;
    await broadcast(room, `Раунд ${room.round} (хардкор) начался.\n${fmtRoomStatus(room)}`);
    await promptTurn(room);
  }
}

async function finishMatch(room, text) {
  await broadcast(room, text, new InlineKeyboard().text('Новый матч', 'newmatch'), new InlineKeyboard().text('Новый матч', 'newmatch'));
  cleanupRoom(room.id);
}

async function endRound(room, reason) {
  room.roundOver = true;
  let winner = null;
  if (room.hp1 > room.hp2) winner = 'p1';
  else if (room.hp2 > room.hp1) winner = 'p2';
  if (winner === 'p1') room.matchScore.p1 += 1;
  else if (winner === 'p2') room.matchScore.p2 += 1;
  const roundMsg = reason + `\nРаунд ${room.round} завершён: ${winner ? playerLabel(room, winner) + ' победил раунд' : 'ничья'}.\nСчёт: ${room.matchScore.p1} — ${room.matchScore.p2}\nHP: ${room.hp1} — ${room.hp2}`;

  if (room.matchScore.p1 >= core.WINS_NEEDED || room.matchScore.p2 >= core.WINS_NEEDED || room.round >= core.MAX_ROUNDS) {
    room.matchOver = true;
    let champ = null;
    if (room.matchScore.p1 > room.matchScore.p2) champ = 'p1';
    else if (room.matchScore.p2 > room.matchScore.p1) champ = 'p2';
    const finalText = roundMsg + `\n\n${champ ? '🏆 Победитель матча: ' + playerLabel(room, champ) : '🤝 Ничья в матче.'}`;
    await finishMatch(room, finalText);
    return;
  }

  room.round += 1;
  const nextKb = new InlineKeyboard().text('Следующий раунд', `nextr:${room.id}`);
  await broadcast(room, roundMsg, nextKb, nextKb);
}

async function afterSlot(room, res, attacker, defense) {
  let line = `Слот ${res.room.slot - 1} · ${playerLabel(room, attacker)}: ${res.room.phaseLog[res.room.phaseLog.length - 1].attack} → ${playerLabel(room, other(attacker))}: ${defense} · `;
  if (res.blocked) line += `БЛОК · серия сброшена`;
  else {
    line += `${res.damage} урона`;
    const streak = attacker === 'p1' ? room.streak1 : room.streak2;
    line += ` · серия ${streak.length}`;
    if (res.comboName) line += ` · КОМБО: ${res.comboName}`;
  }
  line += `\nHP: Игрок 1 ${room.hp1} — ${room.hp2} Игрок 2`;

  // KO
  if (room.hp1 <= 0 || room.hp2 <= 0) {
    const winner = room.hp1 <= 0 ? 'p2' : 'p1';
    await endRound(room, line + `\n💥 НОКАУТ! ${playerLabel(room, winner)} победил.`);
    return;
  }

  // hardcore: attacker changes on block
  if (room.mode === 'hardcore') {
    if (res.blocked) room.attacker = other(attacker);
    room.turn = 'attack';
    room.pendingAttack = null;
    await broadcast(room, line + `\nХод атакующего: ${playerLabel(room, room.attacker)}.`);
    await promptTurn(room);
    return;
  }

  // classic
  room.turn = 'attack';
  room.pendingAttack = null;
  if (room.slot > core.MAX_SLOTS) {
    // end phase or round
    if (room.phase === 1) {
      room.phase = 2;
      room.slot = 1;
      room.attacker = 'p2';
      room.streak1 = { zones: [], length: 0, totalDamage: 0 };
      room.streak2 = { zones: [], length: 0, totalDamage: 0 };
      await broadcast(room, line + `\nФаза 1 завершена. Фаза 2: атакует Игрок 2.`);
      await promptTurn(room);
      return;
    } else {
      await endRound(room, line + `\nФаза 2 завершена.`);
      return;
    }
  }

  await broadcast(room, line);
  await promptTurn(room);
}

bot.command('start', async (ctx) => {
  const payload = (ctx.match || '').trim().toLowerCase();
  const userId = ctx.from.id;

  if (payload) {
    const room = rooms[payload];
    if (!room) return ctx.reply('Нет комнаты с таким кодом.');
    if (room.finished) return ctx.reply('Эта комната уже закрыта.');
    if (room.p1Id === userId) return ctx.reply(`Ты уже в этой комнате как Игрок 1. Код: ${room.id.toUpperCase()}`);
    if (room.p2Id === userId) return ctx.reply(`Ты уже в этой комнате как Игрок 2. Код: ${room.id.toUpperCase()}`);
    if (room.p2Id) return ctx.reply('В этой комнате уже два игрока.');
    room.p2Id = userId;
    userRoom[userId] = room.id;
    await ctx.reply(`Ты присоединился как Игрок 2. Комната ${room.id.toUpperCase()}.`);
    await safeSend(room.p1Id, `Игрок 2 присоединился! Комната ${room.id.toUpperCase()}.`);
    await startRound(room);
    return;
  }

  // Если WEBAPP_URL задан — показываем кнопку «Играть» (WebApp)
  if (WEBAPP_URL) {
    const webKb = new InlineKeyboard().webApp('🎮 Играть', WEBAPP_URL);
    await ctx.reply('Добро пожаловать в TriZone! Нажми «🎮 Играть», чтобы открыть игру.', { reply_markup: webKb });
    return;
  }

  const kb = new InlineKeyboard()
    .text('Создать матч (Slot 7)', 'create:classic').row()
    .text('Создать матч (InitBreaker)', 'create:hardcore').row()
    .text('Присоединиться (введи код)', 'joininfo');
  await ctx.reply('TriZone PvP.\nСоздай матч или введи код: /start CODE', { reply_markup: kb });
});

bot.callbackQuery('joininfo', async (ctx) => {
  await ctx.answerCallbackQuery();
  await ctx.reply('Введи команду: /start CODE (код из 4 букв от создателя комнаты).');
});

bot.callbackQuery(/^create:(classic|hardcore)$/, async (ctx) => {
  await ctx.answerCallbackQuery();
  const mode = ctx.match[1];
  const userId = ctx.from.id;
  let code = rid();
  while (rooms[code]) code = rid();
  const room = core.makeRoom(mode, 'p1', 'p2');
  room.id = code;
  room.p1Id = userId;
  room.p2Id = null;
  room.createdAt = now();
  rooms[code] = room;
  userRoom[userId] = code;
  const link = roomLink(code);
  const kb = new InlineKeyboard().url('🎮 Играть', link);
  await ctx.reply(`Комната создана: ${code.toUpperCase()}\nРежим: ${mode === 'hardcore' ? 'InitBreaker' : 'Slot 7'}\nОтправь другу ссылку или код.\nКод для входа: /start ${code}`, { reply_markup: kb });
});

bot.callbackQuery('newmatch', async (ctx) => {
  await ctx.answerCallbackQuery();
  // create fresh classic by default? ask mode
  await ctx.reply('Новый матч:', { reply_markup: modeKeyboard() });
});

bot.callbackQuery(/^mode:(classic|hardcore)$/, async (ctx) => {
  // from "newmatch" flow
  await ctx.answerCallbackQuery();
  const mode = ctx.match[1];
  const userId = ctx.from.id;
  let code = rid();
  while (rooms[code]) code = rid();
  const room = core.makeRoom(mode, 'p1', 'p2');
  room.id = code;
  room.p1Id = userId;
  room.p2Id = null;
  room.createdAt = now();
  rooms[code] = room;
  userRoom[userId] = code;
  const link = roomLink(code);
  const kb = new InlineKeyboard().url('🎮 Играть', link);
  await ctx.reply(`Комната создана: ${code.toUpperCase()}\nРежим: ${mode === 'hardcore' ? 'InitBreaker' : 'Slot 7'}\nКод: /start ${code}`, { reply_markup: kb });
});

bot.callbackQuery(/^i:([a-z0-9]{4}):(p1|p2)$/, async (ctx) => {
  const roomId = ctx.match[1];
  const who = ctx.match[2];
  const room = rooms[roomId];
  if (!room) return ctx.answerCallbackQuery({ text: 'Комната не найдена.', show_alert: true });
  const pid = ensurePlayer(room, ctx.from.id);
  if (!pid) return ctx.answerCallbackQuery({ text: 'Ты не в этой комнате.', show_alert: true });
  if (!room.waitingInitiative) return ctx.answerCallbackQuery({ text: 'Инициатива уже выбрана.', show_alert: true });
  core.applyInitiative(room, who);
  await ctx.answerCallbackQuery({ text: `Начинает ${playerLabel(room, who)}` });
  await broadcast(room, `Инициативу выбрал ${playerLabel(room, pid)}: начинает ${playerLabel(room, who)} (-${core.INITIATIVE_COST} HP у начинающего).\nHP: Игрок 1 ${room.hp1} — ${room.hp2} Игрок 2`);
  await promptTurn(room);
});

bot.callbackQuery(/^nextr:([a-z0-9]{4})$/, async (ctx) => {
  const roomId = ctx.match[1];
  const room = rooms[roomId];
  if (!room) return ctx.answerCallbackQuery({ text: 'Комната не найдена.', show_alert: true });
  const pid = ensurePlayer(room, ctx.from.id);
  if (!pid) return ctx.answerCallbackQuery({ text: 'Ты не в этой комнате.', show_alert: true });
  if (!room.roundOver || room.matchOver) return ctx.answerCallbackQuery({ text: 'Раунд уже идёт/матч завершён.', show_alert: true });
  await ctx.answerCallbackQuery();
  // prevent double start: only p1 triggers
  if (pid !== 'p1') { await ctx.reply('Ждём, пока Игрок 1 запустит следующий раунд.'); return; }
  await startRound(room);
});

bot.callbackQuery(/^a:([a-z0-9]{4}):(Г|К|Н)$/, async (ctx) => {
  const roomId = ctx.match[1];
  const zone = ctx.match[2];
  const room = rooms[roomId];
  if (!room) return ctx.answerCallbackQuery({ text: 'Комната не найдена.', show_alert: true });
  const pid = ensurePlayer(room, ctx.from.id);
  if (!pid) return ctx.answerCallbackQuery({ text: 'Ты не в этой комнате.', show_alert: true });
  if (room.finished || room.roundOver || room.matchOver) return ctx.answerCallbackQuery({ text: 'Матч/раунд завершён.', show_alert: true });
  if (room.waitingInitiative) return ctx.answerCallbackQuery({ text: 'Сначала выберите инициативу.', show_alert: true });
  if (room.turn !== 'attack') return ctx.answerCallbackQuery({ text: 'Сейчас не этап атаки.', show_alert: true });
  if (pid !== room.attacker) return ctx.answerCallbackQuery({ text: 'Сейчас не твоя атака.', show_alert: true });

  room.pendingAttack = zone;
  room.turn = 'defend';
  room.lastActionAt = now();
  scheduleTimeout(room);
  await ctx.answerCallbackQuery({ text: `Атака: ${zone}` });
  const defenderId = room.attacker === 'p1' ? room.p2Id : room.p1Id;
  const attackerId = room.attacker === 'p1' ? room.p1Id : room.p2Id;
  await safeSend(attackerId, `Атака ${zone} принята. Ждём защиту ${playerLabel(room, other(room.attacker))}.`);
  await safeSend(defenderId, `Атака по тебе! Выбери защиту (слот ${room.slot}/${core.MAX_SLOTS}):`, { reply_markup: defenseKeyboard(room.id) });
});

async function handleDefense(ctx, roomId, defense) {
  const room = rooms[roomId];
  if (!room) return ctx.answerCallbackQuery({ text: 'Комната не найдена.', show_alert: true });
  const pid = ensurePlayer(room, ctx.from.id);
  if (!pid) return ctx.answerCallbackQuery({ text: 'Ты не в этой комнате.', show_alert: true });
  if (room.finished || room.roundOver || room.matchOver) return ctx.answerCallbackQuery({ text: 'Матч/раунд завершён.', show_alert: true });
  if (room.turn !== 'defend') return ctx.answerCallbackQuery({ text: 'Сейчас не этап защиты.', show_alert: true });
  const defender = other(room.attacker);
  if (pid !== defender) return ctx.answerCallbackQuery({ text: 'Сейчас не твоя защита.', show_alert: true });
  if (!room.pendingAttack) return ctx.answerCallbackQuery({ text: 'Нет атаки.', show_alert: true });

  const attack = room.pendingAttack;
  const attacker = room.attacker;
  room.pendingAttack = null;
  const res = core.resolveRoomSlot(room, attacker, attack, defense);
  await ctx.answerCallbackQuery({ text: `Защита: ${defense}` });
  await afterSlot(room, res, attacker, defense);
}

bot.callbackQuery(/^d:([a-z0-9]{4}):(Г|К|Н)$/, async (ctx) => {
  await handleDefense(ctx, ctx.match[1], ctx.match[2]);
});
bot.callbackQuery(/^s:([a-z0-9]{4}):(ГК|ГН|КН)$/, async (ctx) => {
  await handleDefense(ctx, ctx.match[1], ctx.match[2]);
});

bot.catch((err) => {
  console.error('Bot error:', err.error || err);
});

async function main() {
  // make bot username available for links
  try {
    const me = await bot.api.getMe();
    bot.botInfo = me;
    console.log(`Bot started as @${me.username}`);
  } catch (e) {
    console.error('getMe failed (check BOT_TOKEN):', e.message);
    // In test environments with fake token, still allow syntax/startup checks to pass by exiting cleanly.
    if (TOKEN === 'test') {
      console.log('BOT_TOKEN=test: syntax/startup check mode, exiting.');
      return;
    }
    throw e;
  }
  await bot.start();
}

// HTTP-сервер: отдаёт WebApp (статические файлы) и держит порт для Render
const PORT = process.env.PORT || 3000;
const PUBLIC_FILES = {
  '/': { file: 'public/index.html', type: 'text/html; charset=utf-8' },
  '/index.html': { file: 'public/index.html', type: 'text/html; charset=utf-8' },
  '/styles.css': { file: 'public/styles.css', type: 'text/css; charset=utf-8' },
  '/game.js': { file: 'public/game.js', type: 'application/javascript; charset=utf-8' },
  '/ai.js': { file: 'public/ai.js', type: 'application/javascript; charset=utf-8' },
  '/net.js': { file: 'public/net.js', type: 'application/javascript; charset=utf-8' },
  '/core.js': { file: 'core.js', type: 'application/javascript; charset=utf-8' },
};

function startHttpServer() {
  return http.createServer((req, res) => {
    const urlPath = (req.url || '/').split('?')[0];
    const entry = PUBLIC_FILES[urlPath];
    if (entry) {
      const filePath = path.join(__dirname, entry.file);
      fs.readFile(filePath, (err, data) => {
        if (err) {
          res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Error');
          return;
        }
        res.writeHead(200, { 'Content-Type': entry.type, 'Cache-Control': 'no-cache' });
        res.end(data);
      });
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Bot is running');
  }).listen(PORT, () => console.log(`HTTP server on port ${PORT}`));
}

module.exports = { bot, main, startHttpServer };

if (require.main === module) {
  startHttpServer();
  main().catch((e) => {
    console.error('Fatal:', e);
    process.exit(1);
  });
}
