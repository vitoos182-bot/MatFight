'use strict';

const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const { WebSocketServer } = require('ws');
const Rules = require('./shared/rules');

const AI_MEMORY_PATH = path.join(__dirname, 'ai_memory.json');
const LOGS_PATH = path.join(__dirname, 'logs.json');

const app = express();

function readJsonSafe(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return fallback; }
}
function writeJsonSafe(file, data) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}

app.use(express.json({ limit: '2mb' }));
app.use(express.static(path.join(__dirname, 'public')));
app.use('/shared', express.static(path.join(__dirname, 'shared')));

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

const rooms = new Map(); // roomId -> room
const ROOM_TTL_MS = 60_000;
const pendingCleanup = new Map(); // roomId -> timeout

function cancelCleanup(roomId) {
  const t = pendingCleanup.get(roomId);
  if (t) { clearTimeout(t); pendingCleanup.delete(roomId); }
}

function scheduleCleanup(roomId) {
  cancelCleanup(roomId);
  const t = setTimeout(() => {
    pendingCleanup.delete(roomId);
    cleanupRoom(roomId, 'timeout');
  }, ROOM_TTL_MS);
  pendingCleanup.set(roomId, t);
}

app.get('/health', (_req, res) => res.status(200).json({
  ok: true, uptime: process.uptime(), rooms: rooms.size, wsClients: wss.clients.size,
}));

app.get('/api/ai-memory', (_req, res) => res.json(readJsonSafe(AI_MEMORY_PATH, {})));
app.post('/api/ai-memory', (req, res) => {
  if (!req.body || typeof req.body !== 'object') return res.status(400).json({ error: 'bad body' });
  try { writeJsonSafe(AI_MEMORY_PATH, req.body); res.json({ ok: true }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/logs', (_req, res) => res.json(readJsonSafe(LOGS_PATH, [])));
app.post('/api/logs', (req, res) => {
  if (!Array.isArray(req.body)) return res.status(400).json({ error: 'expected array' });
  try { writeJsonSafe(LOGS_PATH, req.body); res.json({ ok: true }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

function makeId() {
  return String(Math.floor(100000 + Math.random() * 900000));
}

function safeSend(ws, payload) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(payload));
}

function getRoomByWs(ws) {
  const roomId = ws.roomId;
  if (!roomId) return null;
  return rooms.get(roomId) || null;
}

function cleanupRoom(roomId, reason) {
  cancelCleanup(roomId);
  const room = rooms.get(roomId);
  if (!room) return;
  rooms.delete(roomId);
  for (const p of room.players) {
    if (p && p.readyState === 1) {
      safeSend(p, { type: 'room_closed', reason: reason || 'closed' });
      try { p.close(); } catch (_) {}
    }
    if (p) p.roomId = null;
  }
}

function createGameState(mode) {
  const hp = mode === 'hardcore' ? Rules.HP_HARDCORE : Rules.HP_CLASSIC;
  return {
    mode,
    playerHP: hp,
    aiHP: hp,
    slot: 1,
    phase: 1,
    round: 1,
    attacker: 'p1',
    playerStreak: Rules.newStreak(),
    aiStreak: Rules.newStreak(),
    phaseLog: [],
    matchScore: { player: 0, ai: 0 },
    pvpState: { turn: 'attack', attacker: 'p1', currentAttack: null },
    // extra fields for correct play
    playerSplitUsed: false,
    aiSplitUsed: false,
    pvpSplitUsed: { p1: false, p2: false },
    awaitingInitiative: mode === 'hardcore',
    awaitingNextPhase: false,
    awaitingNextRound: false,
    roundOver: false,
    matchOver: false,
    winner: null,
    currentRound: { number: 1, phases: [], result: null, playerHP: hp, aiHP: hp },
    currentPhase: null,
    comboStats: {},
    playerCombos: {},
    aiCombos: {},
    showCatMouse: false,
  };
}

function startPhase(state, phase, attacker) {
  state.phase = phase;
  state.slot = 1;
  state.attacker = attacker;
  state.playerStreak = Rules.newStreak();
  state.aiStreak = Rules.newStreak();
  state.playerSplitUsed = false;
  state.aiSplitUsed = false;
  state.pvpSplitUsed = { p1: false, p2: false };
  state.awaitingNextPhase = false;
  state.awaitingNextRound = false;
  state.phaseLog = [];
  state.pvpState = { turn: 'attack', attacker, currentAttack: null };
  state.showCatMouse = false;
  state.currentPhase = {
    number: phase,
    playerRole: phase === 1 ? 'attacker' : 'defender',
    slots: [],
    playerDamageDealt: 0,
    aiDamageDealt: 0,
    playerHPStart: state.playerHP,
    aiHPStart: state.aiHP,
  };
  if (state.currentRound && state.currentRound.phases) state.currentRound.phases.push(state.currentPhase);
}

function startRound(state, n) {
  state.round = n;
  state.roundOver = false;
  state.awaitingNextRound = false;
  state.currentRound = { number: n, phases: [], result: null, playerHP: state.playerHP, aiHP: state.aiHP };
  startPhase(state, 1, 'p1');
}

function broadcastState(room) {
  const payload = { type: 'state', state: room.gameState };
  for (const p of room.players) safeSend(p, payload);
}

function resolveRoundWinner(state) {
  if (state.playerHP > state.aiHP) return 'player';
  if (state.aiHP > state.playerHP) return 'ai';
  return 'draw';
}

function finishMatchIfNeeded(state, koWinner) {
  if (koWinner) {
    if (koWinner === 'p1') state.matchScore.player++;
    else state.matchScore.ai++;
    state.matchOver = true;
    state.roundOver = true;
    state.awaitingNextRound = true;
    state.winner = state.matchScore.player > state.matchScore.ai ? 'player' : (state.matchScore.ai > state.matchScore.player ? 'ai' : 'draw');
    if (state.matchScore.player === state.matchScore.ai) state.winner = koWinner === 'p1' ? 'player' : 'ai';
    return true;
  }
  return false;
}

function endRound(state) {
  state.awaitingNextRound = true;
  state.roundOver = true;
  if (state.currentRound) { state.currentRound.playerHP = state.playerHP; state.currentRound.aiHP = state.aiHP; }
  const winner = resolveRoundWinner(state);
  if (winner === 'player') { state.matchScore.player++; if (state.currentRound) state.currentRound.result = 'player'; }
  else if (winner === 'ai') { state.matchScore.ai++; if (state.currentRound) state.currentRound.result = 'ai'; }
  else { if (state.currentRound) state.currentRound.result = 'draw'; }
  const matchOver = state.matchScore.player >= Rules.WINS_NEEDED || state.matchScore.ai >= Rules.WINS_NEEDED || state.round >= Rules.MAX_ROUNDS;
  state.matchOver = matchOver;
  if (matchOver) {
    state.winner = state.matchScore.player > state.matchScore.ai ? 'player' : (state.matchScore.ai > state.matchScore.player ? 'ai' : 'draw');
  }
}

function endPhaseOrRound(state) {
  if (state.mode === 'hardcore') return; // hardcore has no slot phases
  if (state.phase === 1) {
    // Авто-переход во 2 фазу: атакует p2, защищается p1
    startPhase(state, 2, 'p2');
  } else {
    endRound(state);
  }
}

function nextPhase(state) {
  if (!state.awaitingNextPhase) return;
  state.awaitingNextPhase = false;
  if (state.phase === 1) startPhase(state, 2, 'p2');
  else endRound(state);
}

function nextRound(state) {
  if (!state.awaitingNextRound || state.matchOver) return;
  startRound(state, state.round + 1);
}

function roleToSide(role) { return role === 'p2' ? 'p2' : 'p1'; }

function isActionAllowed(state, role, action) {
  const side = roleToSide(role);
  if (state.matchOver || state.awaitingNextRound || state.awaitingNextPhase) {
    // allow control actions
    if (action.kind === 'nextPhase' || action.kind === 'nextRound') return true;
    return false;
  }
  if (state.awaitingInitiative) {
    return action.kind === 'initiative' && side === 'p1';
  }
  if (!state.pvpState) return false;

  if (action.kind === 'attack') {
    // Строгая валидация очереди: атака только когда ход атаки и игрок — атакующий
    if (state.pvpState.turn !== 'attack') return false;
    if (state.pvpState.attacker !== side) return false;
    return true;
  }
  if (action.kind === 'defend') {
    // Строгая валидация очереди: защита только когда ход защиты и игрок — защищающийся
    if (state.pvpState.turn !== 'defend') return false;
    const defender = state.pvpState.attacker === 'p1' ? 'p2' : 'p1';
    if (defender !== side) return false;
    return true;
  }
  return false;
}

function applyAction(room, role, action) {
  const state = room.gameState;
  if (!state || !action || typeof action !== 'object') return false;
  if (!isActionAllowed(state, role, action)) return false;

  if (action.kind === 'nextPhase') { nextPhase(state); return true; }
  if (action.kind === 'nextRound') { nextRound(state); return true; }

  if (action.kind === 'initiative') {
    if (!state.awaitingInitiative) return false;
    const who = action.who === 'p2' ? 'p2' : 'p1';
    state.awaitingInitiative = false;
    state.playerSplitUsed = false;
    state.aiSplitUsed = false;
    state.playerStreak = Rules.newStreak();
    state.aiStreak = Rules.newStreak();
    state.phaseLog = [];
    state.comboStats = {};
    state.playerCombos = {};
    state.aiCombos = {};
    state.showCatMouse = false;
    state.slot = 1;
    state.pvpSplitUsed = { p1: false, p2: false };
    if (who === 'p1') { state.playerHP -= Rules.INITIATIVE_COST; state.attacker = 'p1'; }
    else { state.aiHP -= Rules.INITIATIVE_COST; state.attacker = 'p2'; }
    state.pvpState = { turn: 'attack', attacker: who, currentAttack: null };
    if (state.mode === 'hardcore') {
      state.currentRound = { number: 1, phases: [], result: null, playerHP: state.playerHP, aiHP: state.aiHP };
      state.currentPhase = { number: 1, playerRole: who === 'p1' ? 'attacker' : 'defender', slots: [], playerDamageDealt: 0, aiDamageDealt: 0, playerHPStart: state.playerHP, aiHPStart: state.aiHP };
      state.currentRound.phases.push(state.currentPhase);
    }
    return true;
  }

  if (action.kind === 'attack') {
    const zone = action.zone;
    if (!Rules.ZONES.includes(zone)) return false;
    state.pvpState.currentAttack = zone;
    state.pvpState.turn = 'defend';
    return true;
  }

  if (action.kind === 'defend') {
    const zone = action.zone;
    const valid = Rules.ZONES.includes(zone) || ['ГК','ГН','КН'].includes(zone);
    if (!valid) return false;
    const attack = state.pvpState.currentAttack;
    if (!attack || !Rules.ZONES.includes(attack)) return false;

    const currentAttacker = state.pvpState.attacker;
    const defender = currentAttacker === 'p1' ? 'p2' : 'p1';
    if (zone.length === 2) {
      if (state.pvpSplitUsed[defender]) return false;
      state.pvpSplitUsed[defender] = true;
      if (defender === 'p1') state.playerSplitUsed = true; else state.aiSplitUsed = true;
    }

    const result = Rules.resolvePvPSlot(state, attack, zone, currentAttacker);
    state.slot++;
    state.pvpState.currentAttack = null;

    // КО завершает матч/раунд сразу
    if (state.playerHP <= 0 || state.aiHP <= 0) {
      const koWinner = state.playerHP <= 0 ? 'p2' : 'p1';
      finishMatchIfNeeded(state, koWinner);
      return true;
    }

    if (state.mode === 'classic' && state.slot > Rules.MAX_SLOTS) {
      // Завершение фазы: принудительно переключаем атакующего/фазу/раунд
      endPhaseOrRound(state);
      return true;
    }

    // Обычный переход после слота
    state.pvpState.turn = 'attack';
    const nextAttacker = (state.mode === 'hardcore' && result.blocked)
      ? (currentAttacker === 'p1' ? 'p2' : 'p1')
      : currentAttacker;
    state.pvpState.attacker = nextAttacker;
    state.attacker = nextAttacker;
    return true;
  }

  return false;
}

wss.on('connection', (ws) => {
  ws.roomId = null;
  ws.role = null;

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch (_) { return; }
    if (!msg || typeof msg.type !== 'string') return;

    if (msg.type === 'create') {
      const mode = msg.mode === 'hardcore' ? 'hardcore' : 'classic';
      let id = makeId();
      while (rooms.has(id)) id = makeId();
      const room = { id, mode, players: [ws], createdAt: Date.now(), gameState: createGameState(mode) };
      if (mode === 'classic') startRound(room.gameState, 1);
      rooms.set(id, room);
      ws.roomId = id;
      ws.role = 'p1';
      cancelCleanup(id);
      safeSend(ws, { type: 'created', roomId: id, role: 'p1', mode });
      safeSend(ws, { type: 'state', state: room.gameState });
      return;
    }

    if (msg.type === 'join') {
      const roomId = String(msg.roomId || '').trim();
      const room = rooms.get(roomId);
      if (!room) { safeSend(ws, { type: 'error', message: 'Комната не найдена' }); return; }
      if (room.players.length >= 2) { safeSend(ws, { type: 'error', message: 'Комната уже заполнена' }); return; }
      if (!room.gameState) {
        room.gameState = createGameState(room.mode || 'classic');
        if (room.gameState.mode === 'classic') startRound(room.gameState, 1);
      }
      room.players.push(ws);
      ws.roomId = roomId;
      ws.role = 'p2';
      cancelCleanup(roomId);
      safeSend(ws, { type: 'joined', roomId, role: 'p2', mode: room.mode });
      safeSend(ws, { type: 'state', state: room.gameState });
      safeSend(room.players[0], { type: 'opponent_joined', roomId, mode: room.mode });
      safeSend(room.players[0], { type: 'state', state: room.gameState });
      return;
    }

    if (msg.type === 'quickMatch') {
      const mode = msg.mode === 'hardcore' ? 'hardcore' : 'classic';
      let waiting = null;
      for (const r of rooms.values()) {
        if (r.isQuick && r.mode === mode && Array.isArray(r.players) && r.players.length === 1) {
          const p1 = r.players[0];
          if (p1 && p1.readyState === 1) { waiting = r; break; }
        }
      }
      if (waiting) {
        if (!waiting.gameState) {
          waiting.gameState = createGameState(waiting.mode || 'classic');
          if (waiting.gameState.mode === 'classic') startRound(waiting.gameState, 1);
        }
        waiting.players.push(ws);
        ws.roomId = waiting.id;
        ws.role = 'p2';
        cancelCleanup(waiting.id);
        safeSend(ws, { type: 'quickMatched', roomId: waiting.id, role: 'p2', mode: waiting.mode });
        safeSend(ws, { type: 'state', state: waiting.gameState });
        safeSend(waiting.players[0], { type: 'quickMatched', roomId: waiting.id, role: 'p1', mode: waiting.mode });
        safeSend(waiting.players[0], { type: 'state', state: waiting.gameState });
        return;
      }
      let id = makeId();
      while (rooms.has(id)) id = makeId();
      const room = { id, mode, players: [ws], createdAt: Date.now(), gameState: createGameState(mode), isQuick: true };
      if (mode === 'classic') startRound(room.gameState, 1);
      rooms.set(id, room);
      ws.roomId = id;
      ws.role = 'p1';
      cancelCleanup(id);
      safeSend(ws, { type: 'created', roomId: id, role: 'p1', mode, waiting: true, quick: true });
      safeSend(ws, { type: 'state', state: room.gameState });
      return;
    }

    if (msg.type === 'rejoin') {
      const roomId = String(msg.roomId || '').trim();
      const role = msg.role === 'p2' ? 'p2' : (msg.role === 'p1' ? 'p1' : null);
      const room = rooms.get(roomId);
      if (!room || !role) { safeSend(ws, { type: 'error', message: 'Комната для реконнекта не найдена' }); return; }
      const slot = role === 'p1' ? 0 : 1;
      const prev = room.players[slot];
      if (prev && prev !== ws && prev.readyState === 1) {
        try { prev.close(); } catch (_) {}
      }
      room.players[slot] = ws;
      ws.roomId = roomId;
      ws.role = role;
      cancelCleanup(roomId);
      safeSend(ws, { type: 'rejoined', roomId, role, mode: room.mode });
      safeSend(ws, { type: 'state', state: room.gameState });
      const opp = room.players.find(p => p && p !== ws && p.readyState === 1);
      if (opp) safeSend(opp, { type: 'opponent_reconnected', roomId });
      return;
    }

    if (msg.type === 'action') {
      const room = getRoomByWs(ws);
      if (!room) { safeSend(ws, { type: 'error', message: 'Вы не в комнате' }); return; }
      const opp = room.players.find(p => p !== ws);
      if (!opp) { safeSend(ws, { type: 'error', message: 'Оппонент не подключен' }); return; }
      const ok = applyAction(room, ws.role, msg.action);
      if (!ok) {
        safeSend(ws, { type: 'error', message: 'Недопустимый ход' });
        safeSend(ws, { type: 'state', state: room.gameState });
        return;
      }
      broadcastState(room);
      return;
    }
  });

  ws.on('close', () => {
    const roomId = ws.roomId;
    if (!roomId) return;
    const room = rooms.get(roomId);
    if (!room) return;
    const opp = room.players.find(p => p && p !== ws);
    const oppConnected = !!(opp && opp.readyState === 1);
    if (oppConnected) {
      safeSend(opp, { type: 'opponent_disconnected', roomId, ttl: ROOM_TTL_MS });
      scheduleCleanup(roomId);
    } else {
      cleanupRoom(roomId, 'both_left');
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Server listening on port ${PORT}`);
  if (!process.env.BOT_TOKEN) {
    console.log('BOT_TOKEN не задан — Telegram-бот отключён, доступна только веб/сетевая игра.');
    return;
  }
  try {
    require('./bot');
  } catch (e) {
    console.error('Bot failed to start (server continues):', e.message);
  }
});
