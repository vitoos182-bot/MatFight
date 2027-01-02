'use strict';

const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const { WebSocketServer } = require('ws');
const Rules = require('./shared/rules');
const Power = require('./shared/power');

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
  const hp = mode === 'hardcore' ? Rules.HP_HARDCORE : (mode === 'power' ? 300 : Rules.HP_CLASSIC);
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
    // power
    playerPower: 0,
    aiPower: 0,
    powerUnchained: false,
    powerHitsLeft: 0,
    powerComboBase: 0,
    powerRisk: false,
    aiPowerRisk: false,
    aiPowerUnchained: false,
    aiPowerHitsLeft: 0,
    aiPowerComboBase: 0,
    powerWaitingSide: null,
    powerBusy: false,
    powerPending: { p1: null, p2: null },
    resonancePending: false,
    lastUnchainedAt: 0,
    powerContra: false,
    powerContraOwner: null,
    powerContraPending: null,
    lastContraAt: 0,
    powerRiskPending: null,
    aiPowerRiskPending: null,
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

function stateForClient(state) {
  if (!state || state.mode !== 'power' || !state.powerPending) return state;
  const p = state.powerPending;
  return Object.assign({}, state, {
    powerPending: { p1: !!p.p1, p2: !!p.p2 },
  });
}

function broadcastState(room) {
  const payload = { type: 'state', state: stateForClient(room.gameState) };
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
  if (state.mode === 'power') {
    if (state.matchOver) return false;
    if (action.kind === 'powerContraAction') {
      if (!state.powerContraPending) return false;
      if (side !== state.powerContraPending.side) return false;
      return Rules.ZONES.includes(action.zone);
    }
    if (state.powerContraPending) return false;
    if (action.kind === 'powerAction') {
      const zone = action.zone;
      const type = action.actionType;
      if (!Rules.ZONES.includes(zone) || !['attack', 'defend'].includes(type)) return false;
      if (state.powerRiskPending) return side !== state.powerRiskPending.owner && type === 'defend';
      if (state.aiPowerRiskPending) return side !== state.aiPowerRiskPending.owner && type === 'defend';
      // during unchained for someone, only that side can send unchained attacks
      if (state.powerUnchained && (state.powerHitsLeft || 0) > 0) return side === 'p1';
      if (state.aiPowerUnchained && (state.aiPowerHitsLeft || 0) > 0) return side === 'p2';
      // risk resolution step is owner-only
      if (state.powerRisk) return side === 'p1' && type === 'attack';
      if (state.aiPowerRisk) return side === 'p2' && type === 'attack';
      // normal simultaneous turn: one action per side
      if (!state.powerPending) state.powerPending = { p1: null, p2: null };
      if (state.powerPending[side]) return false;
      return true;
    }
    if (action.kind === 'powerFinish') {
      if (state.powerRiskPending || state.aiPowerRiskPending) return false;
      if (side === 'p1') return !!state.powerUnchained && (state.powerHitsLeft || 0) === 0 && !state.powerRisk;
      return !!state.aiPowerUnchained && (state.aiPowerHitsLeft || 0) === 0 && !state.aiPowerRisk;
    }
    if (action.kind === 'powerRisk') {
      if (state.powerRiskPending || state.aiPowerRiskPending) return false;
      if (side === 'p1') return !!state.powerUnchained && (state.powerHitsLeft || 0) === 0 && !state.powerRisk;
      return !!state.aiPowerUnchained && (state.aiPowerHitsLeft || 0) === 0 && !state.aiPowerRisk;
    }
    return false;
  }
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

function sideToKeys(side) {
  return side === 'p1'
    ? { hp: 'playerHP', oppHp: 'aiHP', power: 'playerPower', streak: 'playerStreak', unchained: 'powerUnchained', hitsLeft: 'powerHitsLeft', comboBase: 'powerComboBase', risk: 'powerRisk', label: 'player' }
    : { hp: 'aiHP', oppHp: 'playerHP', power: 'aiPower', streak: 'aiStreak', unchained: 'aiPowerUnchained', hitsLeft: 'aiPowerHitsLeft', comboBase: 'aiPowerComboBase', risk: 'aiPowerRisk', label: 'ai' };
}

function finalizePowerKO(state) {
  if (state.playerHP > 0 && state.aiHP > 0) return;
  state.matchOver = true;
  state.roundOver = true;
  const playerDead = state.playerHP <= 0;
  const aiDead = state.aiHP <= 0;
  if (playerDead && aiDead) {
    state.winner = 'draw';
    if (state.currentRound) state.currentRound.result = 'draw';
  } else {
    const winner = aiDead ? 'player' : 'ai';
    state.winner = winner === 'player' ? 'p1' : 'p2';
    state.matchScore[winner]++;
    if (state.currentRound) state.currentRound.result = winner;
  }
  state.matchLog = {
    mode: 'power',
    result: state.winner === 'p1' ? 'player' : (state.winner === 'p2' ? 'ai' : 'draw'),
    matchScore: { ...state.matchScore },
    playerHP: state.playerHP,
    aiHP: state.aiHP,
    finishedAt: new Date().toISOString(),
  };
}

function resolveRiskDefense(state, owner, attackZone, defZone) {
  const k = sideToKeys(owner);
  const blocked = Power.powerCovered(defZone).includes(attackZone);
  state[k.risk] = false;
  if (blocked) {
    state[k.unchained] = false;
    state[k.hitsLeft] = 0;
    state[k.comboBase] = 0;
    state[k.power] = 0;
    state[k.streak] = Rules.newStreak();
    state.powerContra = true;
    state.powerContraOwner = owner === 'p1' ? 'p2' : 'p1';
    state.powerContraPending = { side: state.powerContraOwner, hitsLeft: 2 };
    state.lastContraAt = 0;
    const entry = {
      slot: state.slot,
      attacker: owner === 'p1' ? 'player' : 'ai',
      playerAction: owner === 'p1' ? attackZone : defZone,
      aiAction: owner === 'p2' ? attackZone : defZone,
      playerActionType: owner === 'p1' ? 'attack' : 'defend',
      aiActionType: owner === 'p2' ? 'attack' : 'defend',
      blocked: true, damage: 0, baseDamage: 0, combo: 'РИСК не удался',
      aiReasoning: 'Защита отбила риск',
      aiProbs: null, aiSplit: false,
      playerHPAfter: state.playerHP, aiHPAfter: state.aiHP,
      playerStreakAfter: state.playerStreak.length, aiStreakAfter: state.aiStreak.length,
      playerStreakTotalDamage: state.playerStreak.totalDamage, aiStreakTotalDamage: state.aiStreak.totalDamage,
      playerPowerAfter: state.playerPower, aiPowerAfter: state.aiPower,
      playerDamage: 0, aiDamage: 0, playerBaseDamage: 0, aiBaseDamage: 0,
      playerCombo: '', aiCombo: '',
      playerBlocked: owner === 'p1', aiBlocked: owner === 'p2',
      riskFailed: true, contraPending: true,
      unchained: false,
    };
    state.phaseLog.push(entry);
    state.slot++;
    state.powerWaitingSide = state.powerContraOwner;
    state.powerPending = { p1: null, p2: null };
    finalizePowerKO(state);
    return true;
  }
  const nextHit = state[k.streak].length + 1;
  const mult = Power.riskMultiplier(nextHit);
  const r = Power.powerStrike(state, k.label, attackZone, mult);
  state[k.comboBase] = (state[k.comboBase] || 0) + r.dmg;
  const entry = {
    slot: state.slot,
    attacker: owner === 'p1' ? 'player' : 'ai',
    playerAction: owner === 'p1' ? attackZone : defZone,
    aiAction: owner === 'p2' ? attackZone : defZone,
    playerActionType: owner === 'p1' ? 'attack' : 'defend',
    aiActionType: owner === 'p2' ? 'attack' : 'defend',
    blocked: false, damage: r.dmg, baseDamage: r.base,
    combo: `${r.comboName ? r.comboName + ' ' : ''}РИСК ×${mult}`,
    comboMeta: r.comboMeta || null,
    playerComboMeta: owner === 'p1' ? (r.comboMeta || null) : null,
    aiComboMeta: owner === 'p2' ? (r.comboMeta || null) : null,
    aiReasoning: 'Не отбил риск',
    aiProbs: null, aiSplit: false,
    playerHPAfter: state.playerHP, aiHPAfter: state.aiHP,
    playerStreakAfter: state.playerStreak.length, aiStreakAfter: state.aiStreak.length,
    playerStreakTotalDamage: state.playerStreak.totalDamage, aiStreakTotalDamage: state.aiStreak.totalDamage,
    playerPowerAfter: state.playerPower, aiPowerAfter: state.aiPower,
    playerDamage: owner === 'p1' ? r.dmg : 0, aiDamage: owner === 'p2' ? r.dmg : 0,
    playerBaseDamage: owner === 'p1' ? r.base : 0, aiBaseDamage: owner === 'p2' ? r.base : 0,
    playerCombo: owner === 'p1' ? r.comboName : '', aiCombo: owner === 'p2' ? r.comboName : '',
    playerBlocked: false, aiBlocked: false,
    powerAIBlocked: false, powerAIDamage: owner === 'p2' ? r.dmg : 0, powerAICombo: owner === 'p2' ? r.comboName : '',
    unchained: true,
    unchainedOwner: owner,
    riskSuccess: true,
  };
  state.phaseLog.push(entry);
  state.slot++;
  finalizePowerKO(state);
  state.powerWaitingSide = owner === 'p1' ? 'p2' : 'p1';
  return true;
}

function applyContraAction(state, side, zone) {
  const pending = state.powerContraPending;
  if (!pending || pending.side !== side || !Rules.ZONES.includes(zone)) return false;
  if (state.lastContraAt && Date.now() - state.lastContraAt < 1000) return false;
  const k = sideToKeys(side);
  const r = Power.powerContraStrike(state, k.label, zone);
  state[k.comboBase] = (state[k.comboBase] || 0) + r.dmg;
  pending.hitsLeft = Math.max(0, (pending.hitsLeft || 0) - 1);
  state.lastContraAt = Date.now();
  const entry = {
    slot: state.slot,
    attacker: k.label,
    playerAction: side === 'p1' ? zone : '—',
    aiAction: side === 'p2' ? zone : '—',
    playerActionType: side === 'p1' ? 'attack' : 'defend',
    aiActionType: side === 'p2' ? 'attack' : 'defend',
    blocked: false,
    damage: r.dmg,
    baseDamage: r.base,
    combo: `${r.comboName ? r.comboName + ' ' : ''}КОНТРА ×1.0`,
    comboMeta: r.comboMeta || null,
    playerComboMeta: side === 'p1' ? (r.comboMeta || null) : null,
    aiComboMeta: side === 'p2' ? (r.comboMeta || null) : null,
    aiReasoning: 'Контра: 2 безответных удара после провала Риска',
    aiProbs: null, aiSplit: false,
    playerHPAfter: state.playerHP, aiHPAfter: state.aiHP,
    playerStreakAfter: state.playerStreak.length, aiStreakAfter: state.aiStreak.length,
    playerStreakTotalDamage: state.playerStreak.totalDamage, aiStreakTotalDamage: state.aiStreak.totalDamage,
    playerPowerAfter: state.playerPower, aiPowerAfter: state.aiPower,
    playerDamage: side === 'p1' ? r.dmg : 0, aiDamage: side === 'p2' ? r.dmg : 0,
    playerBaseDamage: side === 'p1' ? r.base : 0, aiBaseDamage: side === 'p2' ? r.base : 0,
    playerCombo: side === 'p1' ? r.comboName : '', aiCombo: side === 'p2' ? r.comboName : '',
    playerBlocked: false, aiBlocked: false,
    powerAIBlocked: false, powerAIDamage: side === 'p2' ? r.dmg : 0, powerAICombo: side === 'p2' ? r.comboName : '',
    unchained: true,
    unchainedOwner: side,
    contra: true,
  };
  state.phaseLog.push(entry);
  state.slot++;
  if (pending.hitsLeft <= 0) {
    state.powerContraPending = null;
    state.powerContra = false;
    state.powerContraOwner = null;
    state.lastContraAt = 0;
    state.powerPending = { p1: null, p2: null };
    Power.powerCheckActivation(state);
    state.powerWaitingSide = null;
  } else {
    state.powerWaitingSide = side;
  }
  finalizePowerKO(state);
  return true;
}

function applyPowerAction(room, role, action) {
  const state = room.gameState;
  const side = roleToSide(role);
  if (!state.powerPending) state.powerPending = { p1: null, p2: null };
  state.resonancePending = false;

  // Unchained: owner makes 2 unanswered strikes (no opponent action)
  if ((state.powerUnchained && state.powerHitsLeft > 0) || (state.aiPowerUnchained && state.aiPowerHitsLeft > 0)) {
    const owner = (state.powerUnchained && state.powerHitsLeft > 0) ? 'p1' : 'p2';
    if (side !== owner) return false;
    if (action.actionType !== 'attack' || !Rules.ZONES.includes(action.zone)) return false;
    // pause >= 1s between 1st and 2nd unchained strike
    if (state.lastUnchainedAt && Date.now() - state.lastUnchainedAt < 1000) return false;
    const k = sideToKeys(owner);
    const r = Power.powerStrike(state, k.label, action.zone, 1.5);
    state[k.comboBase] = (state[k.comboBase] || 0) + r.dmg;
    state[k.hitsLeft] = Math.max(0, (state[k.hitsLeft] || 0) - 1);
    state.lastUnchainedAt = Date.now();
    const logEntry = {
      slot: state.slot,
      attacker: k.label,
      playerAction: owner === 'p1' ? action.zone : '—',
      aiAction: owner === 'p2' ? action.zone : '—',
      playerActionType: owner === 'p1' ? 'attack' : 'defend',
      aiActionType: owner === 'p2' ? 'attack' : 'defend',
      blocked: false,
      damage: r.dmg,
      baseDamage: r.base,
      combo: `${r.comboName ? r.comboName + ' ' : ''}НЕУДЕРЖИМОСТЬ ×1.5`,
      comboMeta: r.comboMeta || null,
      playerComboMeta: owner === 'p1' ? (r.comboMeta || null) : null,
      aiComboMeta: owner === 'p2' ? (r.comboMeta || null) : null,
      aiReasoning: owner === 'p2' ? 'Неудержимость' : 'Неудержимость: оппонент не может ответить',
      aiProbs: null,
      aiSplit: false,
      playerHPAfter: state.playerHP, aiHPAfter: state.aiHP,
      playerStreakAfter: state.playerStreak.length, aiStreakAfter: state.aiStreak.length,
      playerStreakTotalDamage: state.playerStreak.totalDamage, aiStreakTotalDamage: state.aiStreak.totalDamage,
      playerPowerAfter: state.playerPower, aiPowerAfter: state.aiPower,
      playerDamage: owner === 'p1' ? r.dmg : 0, aiDamage: owner === 'p2' ? r.dmg : 0,
      playerBaseDamage: owner === 'p1' ? r.base : 0, aiBaseDamage: owner === 'p2' ? r.base : 0,
      playerCombo: owner === 'p1' ? r.comboName : '', aiCombo: owner === 'p2' ? r.comboName : '',
      playerBlocked: false, aiBlocked: false,
      powerAIBlocked: false, powerAIDamage: owner === 'p2' ? r.dmg : 0, powerAICombo: owner === 'p2' ? r.comboName : '',
      unchained: true,
      unchainedOwner: owner,
    };
    state.phaseLog.push(logEntry);
    state.slot++;
    if (state[k.hitsLeft] <= 0) {
      state[k.hitsLeft] = 0;
      state.lastUnchainedAt = 0;
    }
    state.powerWaitingSide = owner === 'p1' ? 'p2' : 'p1'; // opponent waits while owner acts
    finalizePowerKO(state);
    return true;
  }

  // Risk decision resolution (attack only) after unchained 2 hits
  if (state.powerRisk || state.aiPowerRisk) {
    const owner = state.powerRisk ? 'p1' : 'p2';
    if (side !== owner) return false;
    if (action.actionType !== 'attack' || !Rules.ZONES.includes(action.zone)) return false;
    const pending = { owner, zone: action.zone };
    if (owner === 'p1') { state.powerRisk = false; state.powerRiskPending = pending; }
    else { state.aiPowerRisk = false; state.aiPowerRiskPending = pending; }
    state.powerWaitingSide = owner;
    return true;
  }

  if (state.powerRiskPending || state.aiPowerRiskPending) {
    const pending = state.powerRiskPending || state.aiPowerRiskPending;
    if (side === pending.owner) return false;
    if (action.actionType !== 'defend' || !Rules.ZONES.includes(action.zone)) return false;
    if (state.powerRiskPending) state.powerRiskPending = null;
    else state.aiPowerRiskPending = null;
    return resolveRiskDefense(state, pending.owner, pending.zone, action.zone);
  }

  // Normal simultaneous action
  state.powerPending[side] = { type: action.actionType, zone: action.zone };
  if (!state.powerPending.p1 || !state.powerPending.p2) {
    state.powerWaitingSide = side; // submitter waits for opponent
    return true;
  }

  const p1 = state.powerPending.p1;
  const p2 = state.powerPending.p2;
  state.powerPending = { p1: null, p2: null };
  state.resonancePending = false;
  const res = Power.resolvePowerTurn(state, p1, p2);
  state.phaseLog.push(res.logEntry);
  state.slot++;
  if (res.resonance) {
    state.resonancePending = true;
    state.phaseLog.push({
      slot: state.slot - 1,
      attacker: 'system',
      playerAction: '—',
      aiAction: '—',
      playerActionType: 'system',
      aiActionType: 'system',
      blocked: false,
      damage: 0,
      baseDamage: 0,
      combo: '⚡ РЕЗОНАНС: мощь −50% у обоих',
      aiReasoning: 'Резонанс',
      playerHPAfter: state.playerHP,
      aiHPAfter: state.aiHP,
      playerStreakTotalDamage: state.playerStreak.totalDamage,
      aiStreakTotalDamage: state.aiStreak.totalDamage,
      playerPowerAfter: state.playerPower,
      aiPowerAfter: state.aiPower,
      resonance: true,
    });
  }
  // keep resonancePending as set by resolvePowerTurn for this broadcast; client can consume it
  state.powerWaitingSide = null;
  finalizePowerKO(state);
  if (!state.matchOver) {
    // if someone activated unchained, the other side waits
    if (state.powerUnchained && (state.powerHitsLeft || 0) > 0) state.powerWaitingSide = 'p2';
    else if (state.aiPowerUnchained && (state.aiPowerHitsLeft || 0) > 0) state.powerWaitingSide = 'p1';
  }
  return true;
}

function applyAction(room, role, action) {
  const state = room.gameState;
  if (!state || !action || typeof action !== 'object') return false;
  if (!isActionAllowed(state, role, action)) return false;

  if (state.mode === 'power') {
    if (action.kind === 'powerContraAction') return applyContraAction(state, roleToSide(role), action.zone);
    if (action.kind === 'powerAction') return applyPowerAction(room, role, action);
    if (action.kind === 'powerFinish') {
      const side = roleToSide(role);
      const k = sideToKeys(side);
      state[k.unchained] = false; state[k.risk] = false; state[k.hitsLeft] = 0; state[k.comboBase] = 0; state[k.power] = 0; state[k.streak] = Rules.newStreak();
      state.powerPending = { p1: null, p2: null };
      state.powerWaitingSide = null;
      return true;
    }
    if (action.kind === 'powerRisk') {
      const side = roleToSide(role);
      const k = sideToKeys(side);
      state[k.risk] = true;
      state.powerWaitingSide = side === 'p1' ? 'p2' : 'p1';
      return true;
    }
    return false;
  }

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
      const mode = msg.mode === 'hardcore' ? 'hardcore' : (msg.mode === 'power' ? 'power' : 'classic');
      let id = makeId();
      while (rooms.has(id)) id = makeId();
      const room = { id, mode, players: [ws], createdAt: Date.now(), gameState: createGameState(mode) };
      if (mode === 'classic') startRound(room.gameState, 1);
      if (mode === 'power') { room.gameState.currentRound = { number: 1, phases: [], result: null, playerHP: room.gameState.playerHP, aiHP: room.gameState.aiHP }; room.gameState.currentPhase = { number: 1, playerRole: 'attacker', slots: [], playerDamageDealt: 0, aiDamageDealt: 0, playerHPStart: room.gameState.playerHP, aiHPStart: room.gameState.aiHP }; room.gameState.currentRound.phases.push(room.gameState.currentPhase); }
      rooms.set(id, room);
      ws.roomId = id;
      ws.role = 'p1';
      cancelCleanup(id);
      safeSend(ws, { type: 'created', roomId: id, role: 'p1', mode });
      safeSend(ws, { type: 'state', state: stateForClient(room.gameState) });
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
        if (room.gameState.mode === 'power') { room.gameState.currentRound = { number: 1, phases: [], result: null, playerHP: room.gameState.playerHP, aiHP: room.gameState.aiHP }; room.gameState.currentPhase = { number: 1, playerRole: 'attacker', slots: [], playerDamageDealt: 0, aiDamageDealt: 0, playerHPStart: room.gameState.playerHP, aiHPStart: room.gameState.aiHP }; room.gameState.currentRound.phases.push(room.gameState.currentPhase); }
      }
      room.players.push(ws);
      ws.roomId = roomId;
      ws.role = 'p2';
      cancelCleanup(roomId);
      safeSend(ws, { type: 'joined', roomId, role: 'p2', mode: room.mode });
      safeSend(ws, { type: 'state', state: stateForClient(room.gameState) });
      safeSend(room.players[0], { type: 'opponent_joined', roomId, mode: room.mode });
      safeSend(room.players[0], { type: 'state', state: stateForClient(room.gameState) });
      return;
    }

    if (msg.type === 'quickMatch') {
      const mode = msg.mode === 'hardcore' ? 'hardcore' : (msg.mode === 'power' ? 'power' : 'classic');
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
          if (waiting.gameState.mode === 'power') { waiting.gameState.currentRound = { number: 1, phases: [], result: null, playerHP: waiting.gameState.playerHP, aiHP: waiting.gameState.aiHP }; waiting.gameState.currentPhase = { number: 1, playerRole: 'attacker', slots: [], playerDamageDealt: 0, aiDamageDealt: 0, playerHPStart: waiting.gameState.playerHP, aiHPStart: waiting.gameState.aiHP }; waiting.gameState.currentRound.phases.push(waiting.gameState.currentPhase); }
        }
        waiting.players.push(ws);
        ws.roomId = waiting.id;
        ws.role = 'p2';
        cancelCleanup(waiting.id);
        safeSend(ws, { type: 'quickMatched', roomId: waiting.id, role: 'p2', mode: waiting.mode });
        safeSend(ws, { type: 'state', state: stateForClient(waiting.gameState) });
        safeSend(waiting.players[0], { type: 'quickMatched', roomId: waiting.id, role: 'p1', mode: waiting.mode });
        safeSend(waiting.players[0], { type: 'state', state: stateForClient(waiting.gameState) });
        return;
      }
      let id = makeId();
      while (rooms.has(id)) id = makeId();
      const room = { id, mode, players: [ws], createdAt: Date.now(), gameState: createGameState(mode), isQuick: true };
      if (mode === 'classic') startRound(room.gameState, 1);
      if (mode === 'power') { room.gameState.currentRound = { number: 1, phases: [], result: null, playerHP: room.gameState.playerHP, aiHP: room.gameState.aiHP }; room.gameState.currentPhase = { number: 1, playerRole: 'attacker', slots: [], playerDamageDealt: 0, aiDamageDealt: 0, playerHPStart: room.gameState.playerHP, aiHPStart: room.gameState.aiHP }; room.gameState.currentRound.phases.push(room.gameState.currentPhase); }
      rooms.set(id, room);
      ws.roomId = id;
      ws.role = 'p1';
      cancelCleanup(id);
      safeSend(ws, { type: 'created', roomId: id, role: 'p1', mode, waiting: true, quick: true });
      safeSend(ws, { type: 'state', state: stateForClient(room.gameState) });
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
      safeSend(ws, { type: 'state', state: stateForClient(room.gameState) });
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
        safeSend(ws, { type: 'state', state: stateForClient(room.gameState) });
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
if (require.main === module) {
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
}

module.exports = { createGameState, finalizePowerKO, applyPowerAction, applyContraAction, isActionAllowed, stateForClient };
