'use strict';

const Rules = (typeof window !== 'undefined' && window.Rules) ? window.Rules : {
  ZONES: ['Г', 'К', 'Н'],
  SPLITS: { 'ГК': ['Г','К'], 'ГН': ['Г','Н'], 'КН': ['К','Н'] },
  MAX_SLOTS: 7,
  WINS_NEEDED: 2,
  MAX_ROUNDS: 5,
  HP_CLASSIC: 100,
  HP_HARDCORE: 100,
  INITIATIVE_COST: 5,
  newStreak: function(){ return { zones: [], length: 0, totalDamage: 0 }; },
  isLestenka: function(z){ return (z[0]==='Г'&&z[1]==='К'&&z[2]==='Н') || (z[0]==='Н'&&z[1]==='К'&&z[2]==='Г'); },
  isKacheli: function(z){ return (z[0]==='Г'&&z[1]==='Н'&&z[2]==='Г'&&z[3]==='Н') || (z[0]==='Н'&&z[1]==='Г'&&z[2]==='Н'&&z[3]==='Г'); },
  checkPowerBlock: function(attack, defense, unchained) {
    if (unchained) return false;
    const covered = defense && defense.length === 2 ? this.SPLITS[defense] : [defense];
    return covered.includes(attack);
  },
  checkCombo: function(){ return null; },
  resolvePvPSlot: function(){ throw new Error('Rules missing'); }
};
const ZONES = Rules.ZONES;
const SPLITS = Rules.SPLITS;
const MAX_SLOTS = Rules.MAX_SLOTS;
const MAX_STRIKE_SLOTS = 7;
const WINS_NEEDED = Rules.WINS_NEEDED;
const MAX_ROUNDS = Rules.MAX_ROUNDS;
const HP_CLASSIC = Rules.HP_CLASSIC;
const HP_HARDCORE = Rules.HP_HARDCORE;
const INITIATIVE_COST = Rules.INITIATIVE_COST;
const Power = (typeof window !== 'undefined' && window.Power) ? window.Power : null;
const LS_LOGS = 'trizone_logs';
const APP_VERSION = '1.0.0';
const COMBO_ICONS = {
  'Двойка': '✌️',
  'Тройка': '🤟',
  'Лесенка': '🪜',
  'Качели': '↕️',
  'Молот': '🔨',
  'Зеркало': '🪞',
  'Четверка': '🔥',
  'Хитрая Лесенка': '💫',
  'Горка': '⛰️',
  'V-combo': '🎢',
};
const COMBO_BADGE_ORDER = ['Горка', 'V-combo', 'Хитрая Лесенка', 'Четверка', 'Молот', 'Зеркало', 'Качели', 'Лесенка', 'Тройка', 'Двойка'];
const MAX_COMBO_BADGES = 9;
const HARD_ANIM_MS = 350;

let sessionLogs = [];
let useServerLogs = false;
let pvpState = null;
let pvpSplitMode = { p1: false, p2: false };
let pvpSplitUsed = { p1: false, p2: false };
let brain = null;
let game = null;
let hardcoreLockUntil = 0;
let hardcoreLockTimer = null;
let lastNetPvpTurn = null;

/* ===== Логи ===== */
async function loadLogs() {
  try {
    const r = await fetch('/api/logs');
    if (!r.ok) throw new Error();
    const data = await r.json();
    if (Array.isArray(data)) { sessionLogs = data; useServerLogs = true; return; }
  } catch(e) {}
  try {
    const s = JSON.parse(localStorage.getItem(LS_LOGS) || 'null');
    if (Array.isArray(s)) sessionLogs = s;
  } catch(_) {}
  useServerLogs = false;
}

async function saveLogs() {
  if (useServerLogs) {
    try {
      await fetch('/api/logs', {
        method: 'POST', headers: {'Content-Type':'application/json'},
        body: JSON.stringify(sessionLogs)
      });
      return;
    } catch(e) {}
  }
  try { localStorage.setItem(LS_LOGS, JSON.stringify(sessionLogs)); } catch(e) {}
}

function migrateComboStats(stats) {
  if (!stats || typeof stats !== 'object') return stats;
  for (const key of Object.keys(stats)) {
    if (!key.includes('Идеальная Лесенка')) continue;
    const nextKey = key.replace(/Идеальная Лесенка/g, 'Хитрая Лесенка');
    const old = stats[key];
    if (stats[nextKey]) {
      stats[nextKey].count = (stats[nextKey].count || 0) + (old.count || 0);
      stats[nextKey].totalDamage = (stats[nextKey].totalDamage || 0) + (old.totalDamage || 0);
      stats[nextKey].totalBonus = (stats[nextKey].totalBonus || 0) + (old.totalBonus || 0);
    } else {
      stats[nextKey] = { ...old };
    }
    stats[nextKey].tier = 'hard';
    delete stats[key];
  }
  return stats;
}

/* ===== Инициализация ===== */
function newStreak() { return Rules.newStreak(); }

function initGame() {
  pvpState = null;
  pvpSplitMode = { p1: false, p2: false };
  pvpSplitUsed = { p1: false, p2: false };
  hardcoreLockUntil = 0;
  lastNetPvpTurn = null;
  if (hardcoreLockTimer) { clearTimeout(hardcoreLockTimer); hardcoreLockTimer = null; }
  window.net = { roomId: null, role: null, connected: false, mode: null };
  window.netState = null;
  const netPanel = document.getElementById('netPanel');
  if (netPanel) netPanel.style.display = 'none';
  const netStatus = document.getElementById('netStatus');
  if (netStatus) netStatus.textContent = 'Создай комнату или введи код.';
  document.getElementById('nameP1').textContent = 'Ты';
  document.getElementById('nameP2').textContent = '🤖 AI';
  game = {
    online: false,
    matchLog: null,
    matchScore: { player: 0, ai: 0 },
    mode: null,
    opponent: null,
    awaitingModeSelect: true,
    awaitingOpponentSelect: false,
    awaitingInitiative: false,
    awaitingNextPhase: false,
    awaitingNextRound: false,
    awaitingSplitSelect: false,
    playerHP: 0, aiHP: 0,
    playerSplitUsed: false, aiSplitUsed: false,
    playerStreak: newStreak(), aiStreak: newStreak(),
    aiAttackCurrentPhase: [],
    attacker: 'player',
    round: 1, phase: 1, slot: 1,
    currentRound: null, currentPhase: null,
    phaseLog: [],
    matchHistory: { attacks: [], defenses: [] },
    comboStats: {},
    playerCombos: {},
    aiCombos: {},
    showCatMouse: false,
    playerPower: 0,
    aiPower: 0,
    powerUnchained: false,
    powerHitsLeft: 0,
    powerComboBase: 0,
    powerPlayerTurn: false,
    powerWaitingSide: null,
    aiPowerUnchained: false,
    aiPowerHitsLeft: 0,
    aiPowerComboBase: 0,
    powerRisk: false,
    powerBusy: false,
    powerContra: false,
    powerContraOwner: null,
    powerContraPending: null,
    powerRiskPending: null,
    aiPowerRiskPending: null,
  };
  render();
}

function chooseRules(mode) {
  if (mode === 'holdem') {
    openModeRules('holdem');
    showNetBanner("TriZone Hold'em — в разработке");
    return;
  }
  stopModeSelectAnimation();
  game.mode = mode;
  game.awaitingModeSelect = false;
  game.awaitingOpponentSelect = true;
  game.awaitingInitiative = false;
  render();
}

function startMode(opponent) {
  game.opponent = opponent;
  game.awaitingOpponentSelect = false;
  game.matchLog = {
    startedAt: new Date().toISOString(),
    mode: game.mode,
    opponent: game.opponent,
    rounds: [], result: null,
    matchScore: { player: 0, ai: 0 },
  };
  sessionLogs.push(game.matchLog);
  saveLogs();

  if (opponent === 'pvp') {
    document.getElementById('nameP1').textContent = 'Игрок 1';
    document.getElementById('nameP2').textContent = 'Игрок 2';
    pvpState = { turn: 'attack', attacker: 'p1', currentAttack: null };
    pvpSplitMode = { p1: false, p2: false };
    pvpSplitUsed = { p1: false, p2: false };
  } else if (opponent === 'net') {
    const role = window.net && window.net.role;
    document.getElementById('nameP1').textContent = role === 'p2' ? 'Оппонент' : 'Ты';
    document.getElementById('nameP2').textContent = role === 'p2' ? 'Ты' : 'Оппонент';
    pvpState = { turn: 'attack', attacker: 'p1', currentAttack: null };
    pvpSplitMode = { p1: false, p2: false };
    pvpSplitUsed = { p1: false, p2: false };
  } else {
    document.getElementById('nameP1').textContent = 'Ты';
    document.getElementById('nameP2').textContent = '🤖 AI';
  }

  if (game.mode === 'power') {
    game.playerHP = 300;
    game.aiHP = 300;
    game.playerPower = 0;
    game.aiPower = 0;
    game.powerUnchained = false;
    game.powerHitsLeft = 0;
    game.powerComboBase = 0;
    game.powerRisk = false;
    game.aiPowerUnchained = false;
    game.aiPowerHitsLeft = 0;
    game.aiPowerComboBase = 0;
    game.powerContra = false;
    game.powerContraOwner = null;
    game.powerContraPending = null;
    game.powerRiskPending = null;
    game.aiPowerRiskPending = null;
    game.powerPlayerTurn = true;
    game.powerWaitingSide = null;
    game.awaitingInitiative = false;
    game.round = 1;
    startRound(1);
    return;
  }

  if (game.mode === 'classic') {
    game.playerHP = HP_CLASSIC;
    game.aiHP = HP_CLASSIC;
    game.round = 1;
    startRound(1);
  } else {
    game.awaitingInitiative = true;
    game.playerHP = HP_HARDCORE;
    game.aiHP = HP_HARDCORE;
    game.playerSplitUsed = false;
    game.aiSplitUsed = false;
    render();
  }
}

function chooseInitiative(who, remote) {
  if (isNetMode() && !remote) {
    if (myNetSide() !== 'p1') return;
    sendAction({ kind: 'initiative', who: who === 'player' ? 'p1' : 'p2' });
    return;
  }
  game.awaitingInitiative = false;
  game.playerSplitUsed = false;
  game.aiSplitUsed = false;
  game.playerStreak = newStreak();
  game.aiStreak = newStreak();
  game.phaseLog = [];
  game.comboStats = {};
  game.matchHistory = { attacks: [], defenses: [] };
  game.currentRound = null;
  game.currentPhase = null;
  game.slot = 1;
  pvpSplitUsed = { p1: false, p2: false };
  if (who === 'player') { game.playerHP -= INITIATIVE_COST; game.attacker = 'player'; }
  else { game.aiHP -= INITIATIVE_COST; game.attacker = 'ai'; }
  if (game.opponent === 'pvp' || game.opponent === 'net') {
    pvpState = { turn: 'attack', attacker: (who === 'player' ? 'p1' : 'p2'), currentAttack: null };
    pvpSplitMode = { p1: false, p2: false };
  }
  render();
}

/* ===== Раунды и фазы ===== */
function startRound(n) {
  game.round = n;
  game.currentRound = { number: n, startedAt: new Date().toISOString(), phases: [], result: null, playerHP: game.playerHP, aiHP: game.aiHP };
  game.matchLog.rounds.push(game.currentRound);
  startPhase(1);
}

function startPhase(p) {
  game.phase = p;
  game.slot = 1;
  game.attacker = p === 1 ? 'player' : 'ai';
  game.playerStreak = newStreak();
  game.aiStreak = newStreak();
  game.playerSplitUsed = false;
  game.aiSplitUsed = false;
  game.awaitingNextPhase = false;
  game.awaitingNextRound = false;
  game.awaitingSplitSelect = false;
  game.phaseLog = [];
  game.showCatMouse = false;

  if (game.opponent === 'pvp') {
    pvpState = { turn: 'attack', attacker: (p === 1 ? 'p1' : 'p2'), currentAttack: null };
    pvpSplitMode = { p1: false, p2: false };
    pvpSplitUsed = { p1: false, p2: false };
  }

  game.currentPhase = {
    number: p,
    playerRole: p === 1 ? 'attacker' : 'defender',
    slots: [], playerDamageDealt: 0, aiDamageDealt: 0,
    playerHPStart: game.playerHP, aiHPStart: game.aiHP,
  };
  if (game.currentRound) game.currentRound.phases.push(game.currentPhase);
  render();
}

/* ===== Комбо ===== */
function isLestenka(z) { return Rules.isLestenka(z); }
function isKacheli(z) { return Rules.isKacheli(z); }
function checkCombo(zones) { return Rules.checkCombo(zones); }

function normalizeComboCounts(value) {
  if (!value) return {};
  if (Array.isArray(value)) {
    const counts = {};
    for (const name of value) counts[name] = (counts[name] || 0) + 1;
    return counts;
  }
  if (typeof value !== 'object') return {};
  const counts = {};
  for (const [name, raw] of Object.entries(value)) {
    const count = Number(raw);
    if (name && Number.isFinite(count) && count > 0) counts[name] = count;
  }
  return counts;
}

function recordCombo(side, name) {
  if (!game || !name) return;
  const key = side === 'player' ? 'playerCombos' : 'aiCombos';
  const counts = normalizeComboCounts(game[key]);
  counts[name] = (counts[name] || 0) + 1;
  game[key] = counts;
}

function getComboHint(streak) {
  if (!streak || streak.zones.length === 0) return "Выбери удар";
  const z = streak.zones;
  const n = z.length;
  const last = z[n-1];
  const prev = n >= 2 ? z[n-2] : null;
  const prev2 = n >= 3 ? z[n-3] : null;
  if (n >= 4) {
    const t4 = z.slice(-4).join('');
    if (t4 === 'ГКНГ' || t4 === 'НКГН') return `Удар в <b>К</b> завершит Хитрую Лесенку (11 урона)!`;
    if (t4 === 'ГКНК') return `Удар в <b>Г</b> завершит V-combo (17 урона)!`;
    if (t4 === 'НКГК') return `Удар в <b>Н</b> завершит Горку (17 урона)!`;
  }
  if (n >= 3) {
    const t3 = z.slice(-3).join('');
    if (prev2 === prev && prev === last) return `Удар в <b>${last}</b> завершит Четверку (+6)!`;
    if (prev2 === prev && prev !== last) return `Удар в <b>${last}</b> завершит Молот (+4)!`;
    if (t3 === 'ГНГ') return `Удар в <b>Н</b> завершит Качели (+4)`;
    if (t3 === 'НГН') return `Удар в <b>Г</b> завершит Качели (+4)`;
  }
  if (n >= 2) {
    if (prev === 'Г' && last === 'К') return `Удар в <b>Н</b> завершит Лесенку (+3)`;
    if (prev === 'Н' && last === 'К') return `Удар в <b>Г</b> завершит Лесенку (+3)`;
    if (prev === last) return `Удар в <b>${last}</b> даст Тройку`;
  }
  if (n === 1) {
    if (last === 'К') return `Удар в <b>К</b> начнёт Двойку`;
    return `Удар в <b>${last}</b> даст Двойку, а в <b>К</b> — Лесенку`;
  }
  return `Удар в <b>${last}</b> продолжит серию`;
}

/* ===== Бой ===== */
function resolveSlot(attack, defense, playerIsAttacker, aiReasoning, aiProbs, aiSplit) {
  const covered = defense.length === 2 ? SPLITS[defense] : [defense];
  const blocked = covered.includes(attack);
  const streak = playerIsAttacker ? game.playerStreak : game.aiStreak;
  let damage = 0, comboName = '', baseThisSlot = 0, combo = null;

  if (blocked) {
    if (!playerIsAttacker) {
      brain.recordAIAttempt([...streak.zones], attack, true);
    }
    streak.zones = []; streak.length = 0; streak.totalDamage = 0;
  } else {
    if (!playerIsAttacker) {
      brain.recordAIAttempt([...streak.zones], attack, false);
    }
    streak.length += 1;
    baseThisSlot = streak.length;
    if (baseThisSlot === 1 && attack === 'К') baseThisSlot = 2;
    damage = baseThisSlot;
    streak.zones.push(attack);
    combo = checkCombo(streak.zones);
    if (combo) {
      const bonus = combo.bonus;
      damage += bonus;
      comboName = `${combo.name} +${combo.totalBonus}`;
      recordCombo(playerIsAttacker ? 'player' : 'ai', combo.name);
      if (!brain.stats.comboStats) brain.stats.comboStats = {};
      const comboKey = `${playerIsAttacker ? (game.opponent === 'pvp' ? 'Игрок 1' : 'Ты') : (game.opponent === 'pvp' ? 'Игрок 2' : 'AI')}: ${combo.name}`;
      if (!brain.stats.comboStats[comboKey]) brain.stats.comboStats[comboKey] = { count: 0, totalDamage: 0, totalBonus: 0, tier: combo.tier };
      brain.stats.comboStats[comboKey].count++;
      brain.stats.comboStats[comboKey].totalBonus += bonus;
      brain.stats.comboStats[comboKey].totalDamage += damage;
      if (!game.comboStats[comboKey]) game.comboStats[comboKey] = { count: 0, totalDamage: 0, totalBonus: 0, tier: combo.tier };
      game.comboStats[comboKey].count++;
      game.comboStats[comboKey].totalBonus += bonus;
      game.comboStats[comboKey].totalDamage += damage;
      brain.save();
    }
    streak.totalDamage += damage;
  }

  if (playerIsAttacker) {
    game.aiHP = Math.max(0, game.aiHP - damage);
    if (game.currentPhase) game.currentPhase.playerDamageDealt += damage;
  } else {
    game.playerHP = Math.max(0, game.playerHP - damage);
    if (game.currentPhase) game.currentPhase.aiDamageDealt += damage;
  }

  const comboMeta = combo ? { name: combo.name, length: combo.length, icon: combo.icon, totalBonus: combo.totalBonus, bonus: combo.bonus } : null;
  const entry = {
    slot: game.slot,
    attacker: playerIsAttacker ? 'player' : 'ai',
    playerAction: playerIsAttacker ? attack : defense,
    aiAction: playerIsAttacker ? defense : attack,
    aiReasoning, blocked, damage, baseDamage: baseThisSlot, combo: comboName,
    comboMeta,
    playerComboMeta: playerIsAttacker ? comboMeta : null,
    aiComboMeta: playerIsAttacker ? null : comboMeta,
    aiProbs: aiProbs || null,
    aiSplit: !!aiSplit,
    playerStreakAfter: game.playerStreak.length, aiStreakAfter: game.aiStreak.length,
    playerStreakTotalDamage: game.playerStreak.totalDamage,
    aiStreakTotalDamage: game.aiStreak.totalDamage,
    playerHPAfter: game.playerHP, aiHPAfter: game.aiHP,
  };
  game.phaseLog.push(entry);
  if (game.currentPhase) game.currentPhase.slots.push(entry);
  game.showCatMouse = game.mode === 'hardcore' && !blocked && streak.length >= 7;
  animateHit(playerIsAttacker);
  return { blocked, damage };
}

function animateHit(playerIsAttacker) {
  const atk = document.getElementById(playerIsAttacker ? 'playerFighter' : 'aiFighter');
  const def = document.getElementById(playerIsAttacker ? 'aiFighter' : 'playerFighter');
  atk.classList.add('attacking');
  setTimeout(() => def.classList.add('hit'), 150);
  setTimeout(() => { atk.classList.remove('attacking'); def.classList.remove('hit'); }, 600);
}

function showTurnSwitch(direction = 'cw') {
  const el = document.getElementById('turnSwitch');
  if (!el) return;
  el.classList.remove('show', 'ccw');
  // reflow to restart animation
  void el.offsetWidth;
  if (direction === 'ccw') el.classList.add('ccw');
  el.classList.add('show');
  clearTimeout(el._hideTimer);
  el._hideTimer = setTimeout(() => el.classList.remove('show', 'ccw'), 1000);
}

let _resonanceShownAt = 0;
function showResonanceBanner() {
  const now = Date.now();
  if (now - _resonanceShownAt < 1500) return;
  _resonanceShownAt = now;
  const el = document.getElementById('resonanceBanner');
  if (!el) return;
  el.classList.remove('show');
  void el.offsetWidth;
  el.classList.add('show');
  clearTimeout(el._hideTimer);
  el._hideTimer = setTimeout(() => el.classList.remove('show'), 1600);
}

function gameStateArg() {
  return {
    playerHP: game.playerHP, aiHP: game.aiHP,
    matchAttacks: game.matchHistory.attacks,
    matchDefenses: game.matchHistory.defenses,
    matchScore: game.matchScore,
    mode: game.mode,
    playerPower: game.playerPower,
    aiPower: game.aiPower,
    aiPowerHitsLeft: game.aiPowerHitsLeft,
    playerStreak: game.playerStreak,
    aiStreak: game.aiStreak,
  };
}

/* ===== PvP helpers ===== */
function resolvePvPSlot(attack, defense, attacker, defender) {
  const result = Rules.resolvePvPSlot(game, attack, defense, attacker);
  // sync local combo stats to AI memory for local PvP
  if (result && result.entry && result.entry.combo && brain && brain.stats) {
    if (!brain.stats.comboStats) brain.stats.comboStats = {};
    const m = String(result.entry.combo).match(/^(.+?) \+/);
    const name = m ? m[1] : null;
    if (name) {
      const comboKey = `${attacker === 'p1' ? 'Игрок 1' : 'Игрок 2'}: ${name}`;
      // Rules already updated game.comboStats; mirror to brain.stats
      if (game.comboStats && game.comboStats[comboKey]) brain.stats.comboStats[comboKey] = { ...game.comboStats[comboKey] };
      brain.save();
    }
  }
  return { blocked: result.blocked, damage: result.damage };
}

/* ===== Power mode ===== */
function powerComboBonus(combo) {
  return Power ? Power.powerComboBonus(combo) : (combo && combo.tier === 'epic' ? 30 : 15);
}

function powerCovered(zone) {
  return Power ? Power.powerCovered(zone) : (zone && zone.length === 2 ? SPLITS[zone] : [zone]);
}

function powerStrike(side, zone, multiplier) {
  const r = Power.powerStrike(game, side, zone, multiplier);
  if (r.comboMeta) {
    // sync brain memory (shared module already updated game.comboStats/playerCombos)
    if (!brain.stats.comboStats) brain.stats.comboStats = {};
    const comboKey = `${side === 'player' ? 'Ты' : 'AI'}: ${r.comboMeta.name}`;
    if (game.comboStats && game.comboStats[comboKey]) brain.stats.comboStats[comboKey] = { ...game.comboStats[comboKey] };
    brain.save();
  }
  return r;
}

function powerContraStrike(side, zone) {
  const r = Power.powerContraStrike(game, side, zone);
  if (r.comboMeta) {
    if (!brain.stats.comboStats) brain.stats.comboStats = {};
    const comboKey = `${side === 'player' ? 'Ты' : 'AI'}: ${r.comboMeta.name}`;
    if (game.comboStats && game.comboStats[comboKey]) brain.stats.comboStats[comboKey] = { ...game.comboStats[comboKey] };
    brain.save();
  }
  return r;
}

function powerAddPower(side, amount) {
  return Power.powerAddPower(game, side, amount);
}

function powerCheckActivation() {
  return Power.powerCheckActivation(game);
}

function syncBrainComboStatsFromEntry(entry) {
  if (!brain || !brain.stats || !entry) return;
  if (!brain.stats.comboStats) brain.stats.comboStats = {};
  const keys = [];
  if (entry.playerComboMeta) keys.push(`Ты: ${entry.playerComboMeta.name}`);
  if (entry.aiComboMeta) keys.push(`AI: ${entry.aiComboMeta.name}`);
  for (const k of keys) {
    if (game.comboStats && game.comboStats[k]) brain.stats.comboStats[k] = { ...game.comboStats[k] };
  }
  if (keys.length) brain.save();
}

function resolvePowerTurn(playerAction, aiAction) {
  const res = Power.resolvePowerTurn(game, playerAction, aiAction);
  // sync brain stats for any combos that happened this turn
  syncBrainComboStatsFromEntry(res.logEntry);
  game.phaseLog.push(res.logEntry);
  if (game.currentPhase) game.currentPhase.slots.push(res.logEntry);
  game.slot++;
  saveLogs();
  return res;
}

function localAIPowerStrike(activeGame) {
  if (game !== activeGame || !game || game.mode !== 'power' || game.opponent !== 'ai') return;
  if (!(game.aiPowerUnchained && (game.aiPowerHitsLeft || 0) > 0)) return;
  const isContra = !!game.powerContra;
  const zone = ZONES[Math.floor(Math.random() * 3)];
  const r = isContra ? powerContraStrike('ai', zone) : powerStrike('ai', zone, 1.5);
  game.aiPowerComboBase += r.dmg;
  game.aiPowerHitsLeft = Math.max(0, (game.aiPowerHitsLeft || 0) - 1);
  const logEntry = {
    slot: game.slot,
    attacker: 'ai',
    playerAction: '—',
    aiAction: zone,
    playerActionType: 'defend',
    aiActionType: 'attack',
    blocked: false,
    damage: r.dmg,
    baseDamage: r.base,
    combo: `${r.comboName ? r.comboName + ' ' : ''}${isContra ? 'КОНТРА ×1.0' : 'НЕУДЕРЖИМОСТЬ ×1.5'}`,
    comboMeta: r.comboMeta || null,
    playerComboMeta: null,
    aiComboMeta: r.comboMeta || null,
    aiReasoning: isContra ? 'Контра: 2 безответных удара после провала Риска' : 'Неудержимость AI: удар без ответа',
    aiProbs: null,
    aiSplit: false,
    playerHPAfter: game.playerHP, aiHPAfter: game.aiHP,
    playerStreakAfter: game.playerStreak.length, aiStreakAfter: game.aiStreak.length,
    playerStreakTotalDamage: game.playerStreak.totalDamage, aiStreakTotalDamage: game.aiStreak.totalDamage,
    playerPowerAfter: game.playerPower, aiPowerAfter: game.aiPower,
    playerDamage: 0, aiDamage: r.dmg,
    playerBaseDamage: 0, aiBaseDamage: r.base,
    playerCombo: '', aiCombo: r.comboName,
    playerBlocked: false, aiBlocked: false,
    powerAIBlocked: false, powerAIDamage: r.dmg, powerAICombo: r.comboName,
    unchained: true,
    contra: isContra,
  };
  game.phaseLog.push(logEntry);
  if (game.currentPhase) game.currentPhase.slots.push(logEntry);
  game.slot++;
  syncBrainComboStatsFromEntry(logEntry);
  saveLogs();
  if (game.playerHP <= 0) {
    game.aiPowerUnchained = false; game.aiPowerHitsLeft = 0; game.aiPowerComboBase = 0;
    game.powerContra = false; game.powerContraOwner = null; game.powerContraPending = null;
    game.powerBusy = false;
    render();
    setTimeout(() => koWin('ai'), 700);
    return;
  }
  if (game.aiPowerHitsLeft > 0) {
    if (game.powerContraPending) game.powerContraPending.hitsLeft = game.aiPowerHitsLeft;
    game.powerBusy = true;
    game.powerWaitingSide = 'player';
    render();
    setTimeout(() => localAIPowerStrike(activeGame), 1000);
    return;
  }
  game.aiPowerUnchained = false;
  game.aiPowerHitsLeft = 0;
  game.powerBusy = false;
  game.powerWaitingSide = null;
  if (isContra) {
    game.aiPowerComboBase = game.aiPowerComboBase || 0;
    game.powerContra = false;
    game.powerContraOwner = null;
    game.powerContraPending = null;
    powerCheckActivation();
    if (maybeRunLocalAIPowerUnchained(activeGame)) return;
  } else {
    game.aiPowerComboBase = 0;
    game.aiPower = 0;
    game.aiStreak = newStreak();
  }
  render();
}

function maybeRunLocalAIPowerUnchained(activeGame) {
  if (!game || game !== activeGame || game.mode !== 'power' || game.opponent !== 'ai') return false;
  if (!(game.aiPowerUnchained && (game.aiPowerHitsLeft || 0) > 0)) return false;
  game.powerBusy = true;
  game.powerWaitingSide = 'player';
  render();
  setTimeout(() => localAIPowerStrike(activeGame), game.powerContra ? 1000 : 450);
  return true;
}

function doPowerAction(type, zone) {
  if (!game || game.mode !== 'power') return;
  if (game.awaitingNextRound || game.powerBusy || game.powerContraPending) return;
  if (isNetMode()) {
    const my = myNetSide();
    const myRiskDefense = (my === 'p2' && !!game.powerRiskPending) || (my === 'p1' && !!game.aiPowerRiskPending);
    if (myRiskDefense && type === 'defend') {
      sendAction({ kind: 'powerAction', actionType: 'defend', zone });
      game.powerWaitingSide = my;
      render();
      return;
    }
    if (game.powerPending && game.powerPending[my]) return;
    if (game.powerUnchained || game.powerHitsLeft > 0 || game.aiPowerUnchained || game.aiPowerHitsLeft > 0) return;
    sendAction({ kind: 'powerAction', actionType: type, zone });
    game.powerPending = Object.assign({}, game.powerPending, { [my]: true });
    game.powerWaitingSide = my;
    game.powerBusy = true;
    render();
    return;
  }
  if (game.powerHitsLeft > 0 || game.powerUnchained || game.aiPowerUnchained || game.aiPowerHitsLeft > 0) return;
  const activeGame = game;
  game.powerBusy = true;
  game.powerWaitingSide = 'player';
  render();
  setTimeout(() => {
    if (game !== activeGame || game.mode !== 'power') return;
    const aiAction = (brain && brain.choosePowerAction)
      ? brain.choosePowerAction(gameStateArg())
      : { type: 'attack', zone: ZONES[Math.floor(Math.random() * 3)], reasoning: 'AI ход' };
    resolvePowerTurn({ type, zone }, aiAction);
    game.powerPlayerTurn = true;
    game.powerWaitingSide = 'ai';
    game.powerBusy = false;
    if (game.aiHP <= 0 || game.playerHP <= 0) { render(); setTimeout(() => koWin(game.aiHP <= 0 ? 'player' : 'ai'), 700); return; }
    if (maybeRunLocalAIPowerUnchained(activeGame)) return;
    render();
  }, 600);
}

let lastPowerUnchainedClickAt = 0;
let lastPowerContraClickAt = 0;
function myPowerUnchainedState() {
  const my = isNetMode() ? myNetSide() : 'p1';
  return my === 'p1'
    ? { unchained: !!game.powerUnchained, hitsLeft: game.powerHitsLeft || 0, risk: !!game.powerRisk }
    : { unchained: !!game.aiPowerUnchained, hitsLeft: game.aiPowerHitsLeft || 0, risk: !!game.aiPowerRisk };
}
function doPowerContraAction(zone) {
  if (!game || game.mode !== 'power' || !game.powerContraPending || !ZONES.includes(zone)) return;
  const myContra = isNetMode() ? game.powerContraPending.side === myNetSide() : game.powerContraPending.side === 'player';
  if (!myContra) return;
  if (isNetMode()) {
    if (Date.now() - lastPowerContraClickAt < 1100) {
      showNetBanner('⏳ Пауза 1с между ударами контры', 'error');
      return;
    }
    lastPowerContraClickAt = Date.now();
    sendAction({ kind: 'powerContraAction', zone });
    render();
    return;
  }
  doPowerAttack(zone);
}
function doPowerAttack(zone) {
  if (!game || game.mode !== 'power') return;
  if (isNetMode()) {
    // owner-only unchained strike (p1 or p2); server validates pause/turn
    const st = myPowerUnchainedState();
    if (!st.unchained || st.hitsLeft <= 0) return;
    if (Date.now() - lastPowerUnchainedClickAt < 1100) {
      showNetBanner('⏳ Пауза 1с между ударами Неудержимости', 'error');
      return;
    }
    lastPowerUnchainedClickAt = Date.now();
    sendAction({ kind: 'powerAction', actionType: 'attack', zone });
    render();
    return;
  }
  if (game.powerHitsLeft <= 0 || game.powerBusy) return;
  const isContra = !!game.powerContra;
  if (isContra && Date.now() - lastPowerContraClickAt < 1100) return;
  if (isContra) lastPowerContraClickAt = Date.now();
  game.powerBusy = true;
  game.powerWaitingSide = 'player';
  const r = isContra ? powerContraStrike('player', zone) : powerStrike('player', zone, 1.5);
  game.powerComboBase += r.dmg;
  game.powerHitsLeft--;
  // Во время "Неудержимости" бот не может атаковать — он только защищается (но защита не работает).
  const aiAction = { type: 'defend', zone: ZONES[Math.floor(Math.random() * 3)], reasoning: isContra ? 'Контра: бот не может ответить' : 'Неудержимость: бот не может ответить' };
  let aDamage = 0, aCombo = '';
  const logEntry = {
    slot: game.slot,
    attacker: 'player',
    playerAction: zone,
    aiAction: aiAction.zone,
    playerActionType: 'attack',
    aiActionType: aiAction.type,
    blocked: false,
    damage: r.dmg,
    baseDamage: r.base,
    combo: `${r.comboName ? r.comboName + ' ' : ''}${isContra ? 'КОНТРА ×1.0' : 'НЕУДЕРЖИМОСТЬ ×1.5'}`,
    comboMeta: r.comboMeta || null,
    playerComboMeta: r.comboMeta || null,
    aiComboMeta: null,
    aiReasoning: aiAction.reasoning || 'Power ход',
    aiProbs: null,
    aiSplit: aiAction.zone && aiAction.zone.length === 2,
    playerHPAfter: game.playerHP, aiHPAfter: game.aiHP,
    playerStreakAfter: game.playerStreak.length, aiStreakAfter: game.aiStreak.length,
    playerStreakTotalDamage: game.playerStreak.totalDamage, aiStreakTotalDamage: game.aiStreak.totalDamage,
    playerPowerAfter: game.playerPower, aiPowerAfter: game.aiPower,
    playerDamage: r.dmg, aiDamage: aDamage,
    playerBaseDamage: r.base, aiBaseDamage: 0,
    playerCombo: r.comboName, aiCombo: aCombo,
    playerBlocked: false, aiBlocked: false,
    powerAIBlocked: false, powerAIDamage: aDamage, powerAICombo: aCombo,
    unchained: true,
    contra: isContra,
  };
  game.phaseLog.push(logEntry);
  if (game.currentPhase) game.currentPhase.slots.push(logEntry);
  game.slot++;
  game.powerPlayerTurn = true;
  game.powerBusy = false;
  saveLogs();
  if (game.aiHP <= 0 || game.playerHP <= 0) { render(); setTimeout(() => koWin(game.aiHP <= 0 ? 'player' : 'ai'), 700); return; }
  if (game.powerHitsLeft <= 0) {
    if (isContra) {
      game.powerUnchained = false; game.powerHitsLeft = 0;
      game.powerContra = false; game.powerContraOwner = null; game.powerContraPending = null;
      powerCheckActivation();
    } else game.powerUnchained = true;
  } else if (game.powerContraPending) {
    game.powerContraPending.hitsLeft = game.powerHitsLeft;
  }
  render();
}

function doPowerFinish() {
  if (game.mode !== 'power' || game.powerContraPending) return;
  if (isNetMode()) {
    const st = myPowerUnchainedState();
    if (!st.unchained || st.hitsLeft > 0 || st.risk) return;
    sendAction({ kind: 'powerFinish' });
    return;
  }
  if (!game.powerUnchained || game.powerHitsLeft > 0) return;
  game.powerWaitingSide = 'player';
  game.powerUnchained = false;
  game.powerRisk = false;
  game.powerHitsLeft = 0;
  game.powerComboBase = 0;
  game.playerPower = 0;
  game.playerStreak = newStreak();
  render();
}

function doPowerRisk() {
  if (game.mode !== 'power' || game.powerContraPending) return;
  if (isNetMode()) {
    const st = myPowerUnchainedState();
    if (!st.unchained || st.hitsLeft > 0 || st.risk) return;
    sendAction({ kind: 'powerRisk' });
    return;
  }
  if (!game.powerUnchained || game.powerHitsLeft > 0) return;
  game.powerRisk = true;
  renderControls();
}

function resolveLocalRiskOutcome(zone, def, activeGame) {
  if (game !== activeGame || game.mode !== 'power') return;
  const aiDefMove = typeof def === 'string' ? def : (def && def.move);
  const aiDefReasoning = (def && def.reasoning) || 'AI защита при риске';
  if (!aiDefMove) return;
  const blocked = powerCovered(aiDefMove).includes(zone);
  game.powerRiskPending = null;
  game.powerRisk = false;
  game.powerBusy = false;
  game.powerWaitingSide = null;
  if (blocked) {
    game.powerUnchained = false;
    game.powerHitsLeft = 0;
    game.powerComboBase = 0;
    game.playerPower = 0;
    game.playerStreak = newStreak();
    game.aiPowerUnchained = true;
    game.aiPowerHitsLeft = 2;
    game.powerContra = true;
    game.powerContraOwner = 'ai';
    game.powerContraPending = { side: 'ai', hitsLeft: 2 };
    lastPowerContraClickAt = 0;
    const entry = {
      slot: game.slot, attacker: 'player', playerAction: zone, aiAction: aiDefMove,
      playerActionType: 'attack', aiActionType: 'defend',
      blocked: true, damage: 0, baseDamage: 0, combo: 'РИСК не удался',
      aiReasoning: aiDefReasoning,
      playerHPAfter: game.playerHP, aiHPAfter: game.aiHP,
      playerStreakAfter: game.playerStreak.length, aiStreakAfter: game.aiStreak.length,
      playerStreakTotalDamage: game.playerStreak.totalDamage, aiStreakTotalDamage: game.aiStreak.totalDamage,
      playerPowerAfter: game.playerPower, aiPowerAfter: game.aiPower,
      playerDamage: 0, aiDamage: 0, playerBaseDamage: 0, aiBaseDamage: 0,
      playerCombo: '', aiCombo: '', playerBlocked: true, aiBlocked: false,
      riskFailed: true, contraPending: true,
    };
    game.phaseLog.push(entry);
    if (game.currentPhase) game.currentPhase.slots.push(entry);
    game.slot++;
    saveLogs();
    maybeRunLocalAIPowerUnchained(game);
    return;
  }
  const nextHit = game.playerStreak.length + 1;
  const mult = Power.riskMultiplier(nextHit);
  const r = powerStrike('player', zone, mult);
  game.powerComboBase += r.dmg;
  const entry = {
    slot: game.slot, attacker: 'player', playerAction: zone, aiAction: aiDefMove,
    playerActionType: 'attack', aiActionType: 'defend',
    blocked: false, damage: r.dmg, baseDamage: r.base,
    combo: `${r.comboName ? r.comboName + ' ' : ''}РИСК ×${mult}`,
    comboMeta: r.comboMeta || null,
    playerComboMeta: r.comboMeta || null,
    aiComboMeta: null,
    aiReasoning: aiDefReasoning, playerHPAfter: game.playerHP, aiHPAfter: game.aiHP,
    playerStreakAfter: game.playerStreak.length, aiStreakAfter: game.aiStreak.length,
    playerStreakTotalDamage: game.playerStreak.totalDamage, aiStreakTotalDamage: game.aiStreak.totalDamage,
    playerPowerAfter: game.playerPower, aiPowerAfter: game.aiPower,
    playerDamage: r.dmg, aiDamage: 0, playerBaseDamage: r.base, aiBaseDamage: 0,
    playerCombo: r.comboName, aiCombo: '', playerBlocked: false, aiBlocked: false,
    unchained: true, riskSuccess: true,
  };
  game.phaseLog.push(entry);
  if (game.currentPhase) game.currentPhase.slots.push(entry);
  game.slot++;
  game.powerUnchained = true;
  game.powerHitsLeft = 0;
  saveLogs();
  if (game.aiHP <= 0) { render(); setTimeout(() => koWin('player'), 700); return; }
  render();
}

function doPowerRiskAttack(zone) {
  if (game.mode !== 'power') return;
  if (isNetMode()) {
    const st = myPowerUnchainedState();
    if (!st.risk) return;
    sendAction({ kind: 'powerAction', actionType: 'attack', zone });
    game.powerRisk = false;
    game.powerRiskPending = { owner: myNetSide(), zone };
    render();
    return;
  }
  if (!game.powerRisk || game.powerRiskPending) return;
  game.powerRisk = false;
  game.powerRiskPending = { owner: 'player', zone };
  game.powerBusy = true;
  game.powerWaitingSide = 'ai';
  render();
  const activeGame = game;
  setTimeout(() => {
    if (game !== activeGame || game.mode !== 'power' || !game.powerRiskPending) return;
    let def;
    if (brain && brain.chooseDefense) {
      def = brain.chooseDefense(game.slot, !game.aiSplitUsed, game.playerStreak, gameStateArg());
      if (def && def.isSplit) game.aiSplitUsed = true;
      if (def) def.reasoning = `Риск: ${def.reasoning || 'AI выбирает защиту'}`;
    } else {
      def = { move: ZONES[Math.floor(Math.random() * 3)], reasoning: 'Риск: AI выбирает защиту' };
    }
    resolveLocalRiskOutcome(zone, def, activeGame);
  }, 600);
}

/* ===== Действия ===== */
function isNetMode() {
  return game && game.opponent === 'net' && window.net && window.net.connected;
}
function myNetSide() { return window.net && window.net.role === 'p2' ? 'p2' : 'p1'; }
function hardcoreActionLocked() {
  return !!game && game.mode === 'hardcore' && Date.now() < hardcoreLockUntil;
}
function lockHardcoreActions(ms) {
  hardcoreLockUntil = Date.now() + ms;
  if (hardcoreLockTimer) clearTimeout(hardcoreLockTimer);
  hardcoreLockTimer = setTimeout(() => {
    hardcoreLockTimer = null;
    hardcoreLockUntil = 0;
    if (game) renderControls();
  }, ms);
}
function updateFighterWaiting(state) {
  const pf = document.getElementById('playerFighter');
  const af = document.getElementById('aiFighter');
  if (!pf || !af) return;
  pf.classList.remove('fighter-waiting');
  af.classList.remove('fighter-waiting');
  pf.classList.remove('unchained-attacker', 'unchained-victim');
  af.classList.remove('unchained-attacker', 'unchained-victim');
  if (state && state.mode === 'power') {
    // Unchained visual: attacker pulses red, defender helpless (only while 2 strikes pending)
    if (state.powerUnchained && (state.powerHitsLeft || 0) > 0) { pf.classList.add('unchained-attacker'); af.classList.add('unchained-victim'); }
    if (state.aiPowerUnchained && (state.aiPowerHitsLeft || 0) > 0) { af.classList.add('unchained-attacker'); pf.classList.add('unchained-victim'); }
    if (state.awaitingNextRound || state.matchOver) return;
    const waiting = state.powerWaitingSide;
    if (waiting === 'p1' || waiting === 'player') pf.classList.add('fighter-waiting');
    else if (waiting === 'p2' || waiting === 'ai') af.classList.add('fighter-waiting');
    return;
  }
  if (state && state.pvpState) {
    if (state.awaitingNextPhase || state.awaitingNextRound || state.roundOver || state.matchOver) return;
    if (state.mode === 'hardcore') {
      if (state.pvpState.turn === 'defend') {
        (state.pvpState.attacker === 'p1' ? pf : af).classList.add('fighter-waiting');
      }
      return;
    }
    const localSide = myNetSide();
    const localFighter = localSide === 'p2' ? af : pf;
    const opponentFighter = localFighter === pf ? af : pf;
    if (state.pvpState.attacker === localSide) opponentFighter.classList.add('fighter-waiting');
    else localFighter.classList.add('fighter-waiting');
    return;
  }
  if (!game) return;
  if (game.awaitingModeSelect || game.awaitingOpponentSelect || game.awaitingInitiative ||
      game.awaitingNextPhase || game.awaitingNextRound || game.roundOver) return;
  if (game.mode === 'power') {
    const waiting = game.powerWaitingSide;
    if (waiting === 'player' || waiting === 'p1') pf.classList.add('fighter-waiting');
    else if (waiting === 'ai' || waiting === 'p2') af.classList.add('fighter-waiting');
    return;
  }
  if (game.opponent === 'pvp' && pvpState) {
    if (game.mode === 'hardcore') {
      if (pvpState.turn === 'defend') {
        (pvpState.attacker === 'p1' ? pf : af).classList.add('fighter-waiting');
      }
      return;
    }
    const waitingSide = pvpState.attacker === 'p1' ? 'p2' : 'p1';
    (waitingSide === 'p1' ? pf : af).classList.add('fighter-waiting');
    return;
  }
  if (game.mode === 'hardcore') {
    if (game.attacker === 'ai') af.classList.add('fighter-waiting');
    return;
  }
  if (game.attacker === 'ai') pf.classList.add('fighter-waiting');
  else if (game.attacker === 'player') af.classList.add('fighter-waiting');
}
function isMyNetTurn() {
  if (!isNetMode() || !window.netState) return false;
  const st = window.netState;
  const me = myNetSide();
  if (st.mode === 'power') {
    if (st.matchOver) return false;
    if (st.powerContraPending) return st.powerContraPending.side === me;
    if (st.powerRiskPending) return me === 'p2';
    if (st.aiPowerRiskPending) return me === 'p1';
    // unchained/risk: only owner acts
    if ((st.powerUnchained && (st.powerHitsLeft || 0) > 0) || (st.powerRisk && st.powerUnchained)) return me === 'p1';
    if ((st.aiPowerUnchained && (st.aiPowerHitsLeft || 0) > 0) || (st.aiPowerRisk && st.aiPowerUnchained)) return me === 'p2';
    if (st.powerUnchained && (st.powerHitsLeft || 0) === 0) return me === 'p1';
    if (st.aiPowerUnchained && (st.aiPowerHitsLeft || 0) === 0) return me === 'p2';
    // simultaneous: can act if not submitted yet
    const pending = st.powerPending || {};
    const myKey = me;
    return !pending[myKey];
  }
  if (st.awaitingInitiative) return me === 'p1';
  if (st.awaitingNextPhase) return true;
  if (st.awaitingNextRound) return true;
  if (!st.pvpState) return false;
  if (st.pvpState.turn === 'attack') return st.pvpState.attacker === me;
  if (st.pvpState.turn === 'defend') {
    const defender = st.pvpState.attacker === 'p1' ? 'p2' : 'p1';
    return defender === me;
  }
  return false;
}
function showNetPanel() {
  const p = document.getElementById('netPanel');
  if (p) p.style.display = 'flex';
  setNetStatus('Создай комнату или введи номер.');
}
function setNetStatus(text) {
  const el = document.getElementById('netStatus');
  if (el) el.textContent = text;
}
function showRoomInfo(roomId) {
  const box = document.getElementById('netRoomInfo');
  const num = document.getElementById('netRoomNumber');
  if (num) num.textContent = roomId ? `#${roomId}` : '—';
  if (box) box.classList.toggle('hidden', !roomId);
}
function roomShareUrl(roomId) {
  return `https://t.me/TriZone_Bot/Game?startapp=${encodeURIComponent(roomId)}`;
}
function roomBrowserJoinUrl(roomId) {
  return `https://matfight-pvp.onrender.com/?join=${encodeURIComponent(roomId)}`;
}
async function copyRoomNumber() {
  const roomId = window.net && window.net.roomId;
  if (!roomId) return;
  const modeLabel = game?.mode === 'classic' ? 'Slot 7' : game?.mode === 'hardcore' ? 'InitBreaker' : game?.mode === 'power' ? 'Power' : (game?.mode === 'holdem' ? "TriZone Hold'em" : (game?.mode || ''));
  const text = `Го, я создал. Режим ${modeLabel}, комната #${roomId}`;
  try {
    await navigator.clipboard.writeText(text);
    showNetBanner('Текст приглашения скопирован');
  } catch (_) {
    setNetStatus(text);
    showNetBanner(text);
  }
}
async function shareRoomNumber() {
  const roomId = window.net && window.net.roomId;
  if (!roomId) return;
  const modeLabel = game?.mode === 'classic' ? 'Slot 7' : game?.mode === 'hardcore' ? 'InitBreaker' : game?.mode === 'power' ? 'Power' : (game?.mode === 'holdem' ? "TriZone Hold'em" : (game?.mode || ''));
  const tgLink = roomShareUrl(roomId);
  const text = `Играй в TriZone со мной! Режим ${modeLabel}, комната #${roomId}`;
  try {
    const tg = window.Telegram && window.Telegram.WebApp;
    if (tg && typeof tg.openTelegramLink === 'function') {
      tg.openTelegramLink(`https://t.me/share/url?url=${encodeURIComponent(tgLink)}&text=${encodeURIComponent(text)}`);
      return;
    }
  } catch (_) {}
  if (navigator.share) {
    try { await navigator.share({ title: 'TriZone', text, url: tgLink }); return; } catch (_) {}
  }
  const browserUrl = roomBrowserJoinUrl(roomId);
  try {
    await navigator.clipboard.writeText(browserUrl);
    showNetBanner('Ссылка на комнату скопирована');
  } catch (_) {
    showNetBanner(`Ссылка: ${browserUrl}`, 'error');
  }
}
let netBannerTimer = null;
function hideNetBanner() {
  const el = document.getElementById('netBanner');
  if (!el) return;
  el.classList.add('hidden');
  el.classList.remove('error');
  el.textContent = '';
  if (netBannerTimer) { clearTimeout(netBannerTimer); netBannerTimer = null; }
}
function showNetBanner(text, kind) {
  const el = document.getElementById('netBanner');
  if (!el) return;
  el.textContent = text;
  el.classList.toggle('error', kind === 'error');
  el.classList.remove('hidden');
  if (netBannerTimer) { clearTimeout(netBannerTimer); netBannerTimer = null; }
  if (kind !== 'error') {
    netBannerTimer = setTimeout(() => { hideNetBanner(); }, 5000);
  }
}
async function createNetRoom() {
  try {
    showRoomInfo(null);
    setNetStatus('Создаём комнату...');
    await connectWS();
    await createRoom(game.mode);
  } catch (e) {
    setNetStatus('Ошибка подключения');
    showNetBanner('Не удалось подключиться к серверу', 'error');
  }
}
async function joinNetRoom() {
  const code = (document.getElementById('netRoomCode') || {}).value || '';
  if (!code.trim()) { showNetBanner('Введи номер комнаты', 'error'); return; }
  try {
    setNetStatus('Подключаемся...');
    await connectWS();
    await joinRoom(code.trim());
  } catch (e) {
    setNetStatus('Ошибка подключения');
    showNetBanner('Не удалось подключиться к серверу', 'error');
  }
}
async function quickMatchRoom() {
  try {
    showRoomInfo(null);
    setNetStatus('Ищем соперника...');
    showNetBanner('Ищем соперника...');
    await connectWS();
    await netApi.quickMatch(game.mode);
  } catch (e) {
    setNetStatus('Ошибка подключения');
    showNetBanner('Не удалось подключиться к серверу', 'error');
  }
}
function startNetGame() {
  const panel = document.getElementById('netPanel');
  if (panel) panel.style.display = 'none';
  stopModeSelectAnimation();
  game.opponent = 'net';
  game.online = true;
  game.awaitingModeSelect = false;
  game.awaitingOpponentSelect = false;
  const role = window.net && window.net.role;
  if (window.netState && window.netState.mode === 'power') {
    document.getElementById('nameP1').textContent = role === 'p2' ? 'Боец 1' : 'Боец 1 (Ты)';
    document.getElementById('nameP2').textContent = role === 'p2' ? 'Боец 2 (Ты)' : 'Боец 2';
  } else {
    document.getElementById('nameP1').textContent = role === 'p2' ? 'Оппонент' : 'Ты';
    document.getElementById('nameP2').textContent = role === 'p2' ? 'Ты' : 'Оппонент';
  }
  if (window.netState) renderFromState(window.netState);
  else {
    const c = document.getElementById('controls');
    if (c) c.innerHTML = '<div class="prompt">Подключение к матчу...</div>';
    renderHeader(); updateHP();
  }
}
function renderNetGame() {
  if (game && game.online && window.netState) renderFromState(window.netState);
}
window.renderNetGame = renderNetGame;
function applyNetAction() { /* legacy no-op: authoritative server */ }

function doAttack(zone, remote) {
  if (hardcoreActionLocked()) return;
  if (isNetMode()) {
    if (remote) return;
    if (!isMyNetTurn()) return;
    const st = window.netState;
    // Клиентская страховка от рассинхрона: не даём отправить атаку не в свой ход
    if (!st || !st.pvpState || st.pvpState.turn !== 'attack') return;
    sendAction({ kind: 'attack', zone });
    return;
  }
  if (game.mode === 'power') return;
  if (game.awaitingNextRound || game.awaitingNextPhase) return;
  if (game.mode === 'classic' && game.slot > MAX_SLOTS) return;

  if (game.opponent === 'pvp') {
    if (!pvpState || pvpState.turn !== 'attack') return;
    pvpState.currentAttack = zone;
    pvpState.turn = 'defend';
    if (game.mode === 'hardcore') lockHardcoreActions(HARD_ANIM_MS);
    render();
    return;
  }
  if (game.awaitingSplitSelect) return;

  const resolveAttack = () => {
    const aiChoice = brain.chooseDefense(game.slot, !game.aiSplitUsed, game.playerStreak, gameStateArg());
    if (aiChoice.isSplit) game.aiSplitUsed = true;
    const result = resolveSlot(zone, aiChoice.move, true, aiChoice.reasoning, aiChoice.probs, aiChoice.isSplit);
    brain.recordPlayerAttack(zone);
    game.matchHistory.attacks.push(zone);
    game.slot++;
    if (game.aiHP <= 0) { render(); setTimeout(() => koWin('player'), 700); return true; }
    if (game.mode === 'hardcore' && result.blocked) { game.attacker = 'ai'; showTurnSwitch('cw'); }
    if (game.mode === 'classic' && game.slot > MAX_SLOTS) { render(); setTimeout(endPhase, 500); return true; }
    return false;
  };

  if (game.mode === 'hardcore') {
    const activeGame = game;
    lockHardcoreActions(HARD_ANIM_MS);
    render();
    setTimeout(() => {
      if (game !== activeGame || game.mode !== 'hardcore') return;
      if (resolveAttack()) return;
      lockHardcoreActions(HARD_ANIM_MS);
      render();
    }, HARD_ANIM_MS - 20);
    return;
  }
  if (!resolveAttack()) render();
}

function doDefend(zone, remote) {
  if (hardcoreActionLocked()) return;
  if (isNetMode()) {
    if (remote) return;
    if (!isMyNetTurn()) return;
    const st = window.netState;
    // Клиентская страховка от рассинхрона: не даём отправить деф не в свой ход
    if (!st || !st.pvpState || st.pvpState.turn !== 'defend') return;
    sendAction({ kind: 'defend', zone });
    return;
  }
  if (game.mode === 'power') return;
  if (game.awaitingNextRound || game.awaitingNextPhase) return;
  if (game.mode === 'classic' && game.slot > MAX_SLOTS) return;

  if (game.opponent === 'pvp') {
    pvpSplitMode.p1 = false;
    pvpSplitMode.p2 = false;
    const attack = pvpState.currentAttack;
    const currentAttacker = pvpState.attacker;
    const defender = currentAttacker === 'p1' ? 'p2' : 'p1';
    if (zone.length === 2) pvpSplitUsed[defender] = true;
    const result = resolvePvPSlot(attack, zone, currentAttacker);
    game.slot++;
    pvpState.turn = 'attack';
    const nextAttacker = (game.mode === 'hardcore' && result.blocked)
      ? (currentAttacker === 'p1' ? 'p2' : 'p1')
      : currentAttacker;
    const switched = nextAttacker !== pvpState.attacker;
    pvpState.attacker = nextAttacker;
    pvpState.currentAttack = null;
    if (switched) showTurnSwitch(nextAttacker === 'p2' ? 'cw' : 'ccw');
    if (game.aiHP <= 0 || game.playerHP <= 0) { render(); setTimeout(() => koWin(game.aiHP <= 0 ? 'player' : 'ai'), 700); return; }
    if (game.mode === 'classic' && game.slot > MAX_SLOTS) { render(); setTimeout(endPhase, 500); return; }
    if (game.mode === 'hardcore') lockHardcoreActions(HARD_ANIM_MS);
    render();
    return;
  }

  const aiChoice = brain.chooseAttack(game.slot, game.aiAttackCurrentPhase, game.aiStreak, gameStateArg());
  game.aiAttackCurrentPhase.push(aiChoice.move);
  const result = resolveSlot(aiChoice.move, zone, false, aiChoice.reasoning, aiChoice.probs, false);
  brain.recordPlayerDefense(zone);
  game.matchHistory.defenses.push(zone);
  game.slot++;
  if (game.playerHP <= 0) { render(); setTimeout(() => koWin('ai'), 700); return; }
  if (game.mode === 'hardcore' && result.blocked) { game.attacker = 'player'; showTurnSwitch('ccw'); lockHardcoreActions(HARD_ANIM_MS); }
  if (game.mode === 'classic' && game.slot > MAX_SLOTS) { render(); setTimeout(endPhase, 500); return; }
  render();
}

function doSplit(key) {
  if (hardcoreActionLocked()) return;
  game.awaitingSplitSelect = false;
  game.playerSplitUsed = true;
  if (game.opponent === 'pvp') { doDefend(key); return; }
  if (game.mode === 'classic' && game.slot > MAX_SLOTS) { render(); return; }
  const aiChoice = brain.chooseAttack(game.slot, game.aiAttackCurrentPhase, game.aiStreak, gameStateArg());
  game.aiAttackCurrentPhase.push(aiChoice.move);
  const result = resolveSlot(aiChoice.move, key, false, aiChoice.reasoning, aiChoice.probs, false);
  brain.recordPlayerDefense(key);
  game.matchHistory.defenses.push(key);
  game.slot++;
  if (game.playerHP <= 0) { render(); setTimeout(() => koWin('ai'), 700); return; }
  if (game.mode === 'hardcore' && result.blocked) { game.attacker = 'player'; showTurnSwitch('ccw'); lockHardcoreActions(HARD_ANIM_MS); }
  if (game.mode === 'classic' && game.slot > MAX_SLOTS) { render(); setTimeout(endPhase, 500); return; }
  render();
}

function startSplit() {
  if (hardcoreActionLocked()) return;
  if (game.attacker === 'player') return;
  game.awaitingSplitSelect = true;
  renderControls();
}
function cancelSplit() { game.awaitingSplitSelect = false; renderControls(); }

function endPhase() {
  if (isNetMode()) return;
  if (game.opponent === 'pvp') { endRound(); return; }
  game.awaitingNextPhase = true;
  render();
}

function nextPhase() {
  if (isNetMode()) { sendAction({ kind: 'nextPhase' }); return; }
  game.awaitingNextPhase = false;
  if (game.phase === 1) startPhase(2);
  else endRound();
}

/* ===== Конец раунда ===== */
function resolveRoundWinner() {
  if (game.playerHP > game.aiHP) return 'player';
  if (game.aiHP > game.playerHP) return 'ai';
  return 'draw';
}

async function endRound() {
  game.awaitingNextRound = true;
  const r = game.currentRound;
  if (r) { r.playerHP = game.playerHP; r.aiHP = game.aiHP; }
  const winner = resolveRoundWinner();
  let result;
  if (winner === 'player') {
    game.matchScore.player++;
    if (r) r.result = 'player';
    result = (game.opponent === 'pvp' ? 'Игрок 1 победил раунд!' : 'Ты победил раунд!');
  } else if (winner === 'ai') {
    game.matchScore.ai++;
    if (r) r.result = 'ai';
    result = (game.opponent === 'pvp' ? 'Игрок 2 победил раунд.' : 'AI победил раунд.');
  } else {
    if (r) r.result = 'draw';
    result = 'Ничья в раунде.';
  }
  brain.recordRoundComplete();
  const matchOver = game.matchScore.player >= WINS_NEEDED || game.matchScore.ai >= WINS_NEEDED || game.round >= MAX_ROUNDS;
  if (matchOver) await finalizeMatch();
  const c = document.getElementById('controls');
  const finalWinner = game.matchScore.player > game.matchScore.ai ? 'player' : (game.matchScore.ai > game.matchScore.player ? 'ai' : 'draw');
  c.innerHTML = `<div class="phase-result"><h2>Раунд ${game.round} завершён</h2>
    <p>${result}</p><p>HP 1: ${game.playerHP} · HP 2: ${game.aiHP}</p>
    <p>Счёт матча: ${game.matchScore.player} — ${game.matchScore.ai}</p>
    ${matchOver
      ? `<h2 style="margin-top:8px">${finalWinner === 'player' ? '🏆 Игрок 1 победил!' : finalWinner === 'ai' ? '💀 Игрок 2 победил.' : '🤝 Ничья в матче.'}</h2>
         <button class="btn-next" onclick="initGame()">Новый матч</button>`
      : `<button class="btn-next" onclick="nextRound()">Следующий раунд</button>`}</div>`;
  updateHP(); renderAIStats(); renderComboStats(); renderHeader();
}

async function koWin(who) {
  game.awaitingNextRound = true;
  if (game.currentRound) { 
    game.currentRound.playerHP = game.playerHP; 
    game.currentRound.aiHP = game.aiHP;
    game.currentRound.result = who === 'player' ? 'player' : 'ai';
  }
  if (who === 'player') game.matchScore.player++;
  else game.matchScore.ai++;
  brain.recordRoundComplete();
  await finalizeMatch();
  const c = document.getElementById('controls');
  c.innerHTML = `<div class="phase-result"><h2>💥 НОКАУТ!</h2>
    <p>${who === 'player' ? (game.opponent === 'pvp' ? 'Игрок 1 победил!' : 'Ты победил!') : (game.opponent === 'pvp' ? 'Игрок 2 победил.' : 'AI победил.')}</p>
    <p>HP 1: ${game.playerHP} · HP 2: ${game.aiHP}</p>
    <button class="btn-next" onclick="initGame()">Новый матч</button></div>`;
  updateHP(); renderAIStats(); renderComboStats(); renderHeader();
}

async function finalizeMatch() {
  game.matchLog.matchScore = { ...game.matchScore };
  game.matchLog.result = game.matchScore.player > game.matchScore.ai ? 'player' : (game.matchScore.ai > game.matchScore.player ? 'ai' : 'draw');
  game.matchLog.finishedAt = new Date().toISOString();
  game.matchLog.comboStats = game.comboStats;
  await saveLogs();
  await brain.saveNow();
}

function nextRound() {
  if (isNetMode()) { sendAction({ kind: 'nextRound' }); return; }
  game.awaitingNextRound = false; startRound(game.round + 1);
}

/* ===== Рендеринг ===== */
function renderFromState(state) {
  if (!state) return;
  if (!game) return;
  game.online = true;
  game.opponent = 'net';
  game.mode = state.mode || game.mode;
  game.playerHP = state.playerHP;
  game.aiHP = state.aiHP;
  game.slot = state.slot;
  game.phase = state.phase;
  game.round = state.round;
  game.attacker = state.attacker === 'p1' ? 'player' : 'ai';
  game.playerStreak = state.playerStreak || newStreak();
  game.aiStreak = state.aiStreak || newStreak();
  game.phaseLog = Array.isArray(state.phaseLog) ? state.phaseLog : [];
  game.matchScore = state.matchScore || game.matchScore;
  pvpState = state.pvpState || null;
  const netTurn = state.pvpState ? state.pvpState.turn : null;
  if (state.mode === 'hardcore' && netTurn !== lastNetPvpTurn) {
    if (netTurn === 'defend') lockHardcoreActions(HARD_ANIM_MS);
    else if (lastNetPvpTurn === 'defend' && netTurn === 'attack') lockHardcoreActions(HARD_ANIM_MS);
  }
  lastNetPvpTurn = netTurn;
  game.playerSplitUsed = !!state.playerSplitUsed;
  game.aiSplitUsed = !!state.aiSplitUsed;
  pvpSplitUsed = state.pvpSplitUsed || { p1:false, p2:false };
  game.awaitingInitiative = !!state.awaitingInitiative;
  game.awaitingNextPhase = !!state.awaitingNextPhase;
  game.awaitingNextRound = !!state.awaitingNextRound;
  game.roundOver = !!state.roundOver;
  game.matchOver = !!state.matchOver;
  game.winner = state.winner || null;
  game.comboStats = migrateComboStats(state.comboStats || {});
  game.playerCombos = normalizeComboCounts(state.playerCombos);
  game.aiCombos = normalizeComboCounts(state.aiCombos);
  // power state
  if (state.mode === 'power') {
    game.playerPower = Number(state.playerPower || 0);
    game.aiPower = Number(state.aiPower || 0);
    game.powerUnchained = !!state.powerUnchained;
    game.powerHitsLeft = Number(state.powerHitsLeft || 0);
    game.powerComboBase = Number(state.powerComboBase || 0);
    game.powerRisk = !!state.powerRisk;
    game.aiPowerRisk = !!state.aiPowerRisk;
    game.aiPowerUnchained = !!state.aiPowerUnchained;
    game.aiPowerHitsLeft = Number(state.aiPowerHitsLeft || 0);
    game.aiPowerComboBase = Number(state.aiPowerComboBase || 0);
    game.powerContra = !!state.powerContra;
    game.powerContraOwner = state.powerContraOwner || null;
    game.powerContraPending = state.powerContraPending || null;
    game.powerRiskPending = state.powerRiskPending || null;
    game.aiPowerRiskPending = state.aiPowerRiskPending || null;
    game.powerPending = state.powerPending || { p1: null, p2: null };
    game.powerWaitingSide = state.powerWaitingSide || null;
    game.powerBusy = false;
    // show resonance banner once when flag present
    if (state.resonancePending) showResonanceBanner();
  }
  game.powerWaitingSide = state.powerWaitingSide || null;
  game.showCatMouse = state.mode === 'hardcore' && !!state.showCatMouse;
  if (state.mode === 'power' && state.matchOver && !game.netMatchLogFinalized) {
    game.netMatchLogFinalized = true;
    const baseLog = game.matchLog || {
      startedAt: new Date().toISOString(),
      mode: state.mode,
      opponent: 'net',
      rounds: [],
    };
    game.matchLog = Object.assign({}, baseLog, state.matchLog || {
      result: game.winner === 'p1' ? 'player' : (game.winner === 'p2' ? 'ai' : 'draw'),
    });
    game.matchLog.matchScore = { ...(state.matchScore || game.matchScore) };
    game.matchLog.comboStats = game.comboStats;
    if (!sessionLogs.includes(game.matchLog)) sessionLogs.push(game.matchLog);
    saveLogs();
  }

  const role = window.net && window.net.role;
  if (state.mode === 'power') {
    document.getElementById('nameP1').textContent = role === 'p2' ? 'Боец 1' : 'Боец 1 (Ты)';
    document.getElementById('nameP2').textContent = role === 'p2' ? 'Боец 2 (Ты)' : 'Боец 2';
  } else {
    document.getElementById('nameP1').textContent = role === 'p2' ? 'Оппонент' : 'Ты';
    document.getElementById('nameP2').textContent = role === 'p2' ? 'Ты' : 'Оппонент';
  }
  window.netState = state;
  updateFighterWaiting(state);

  updateHP(); renderLog(); renderControls(); renderAIStats(); renderStrikes(); renderComboStats(); renderHeader(); updateCatMouse();
  syncBackUI();
}

function updateCatMouse() {
  const el = document.getElementById('catMouse');
  if (!el) return;
  const show = !!game && game.mode === 'hardcore' && game.showCatMouse === true;
  el.classList.toggle('hidden', !show);
}

function render() {
  if (game && game.online && window.netState) { renderFromState(window.netState); return; }
  updateFighterWaiting(game && game.mode === 'power' ? game : null);
  updateHP(); renderLog(); renderControls(); renderAIStats(); renderStrikes(); renderComboStats(); renderHeader(); updateCatMouse();
  syncBackUI();
}

function renderHeader() {
  const hl = document.getElementById('headerLeft');
  const hc = document.getElementById('headerCenter');
  const hr = document.getElementById('headerRight');
  const pb = document.getElementById('powerBars');
  if (pb) pb.style.display = 'none';
  if (game.awaitingModeSelect) { hl.textContent = 'Выбор режима'; hc.textContent = '🥊'; hr.textContent = ''; return; }
  if (game.awaitingOpponentSelect) { hl.textContent = game.mode === 'classic' ? 'Slot 7' : (game.mode === 'power' ? 'Power' : 'InitBreaker'); hc.textContent = 'Выбор противника'; hr.textContent = ''; return; }
  if (game.awaitingInitiative) { hl.textContent = 'InitBreaker'; hc.textContent = 'Инициатива'; hr.textContent = `HP ${HP_HARDCORE}`; return; }
  if (game.mode === 'power' && isNetMode()) {
    const roomTag = (window.net && window.net.roomId) ? ` • #${window.net.roomId}` : '';
    hl.textContent = `🌐 Сеть • Power${roomTag}`;
    hc.textContent = `HP ${game.playerHP} — ${game.aiHP}`;
    const st = window.netState || {};
    const me = myNetSide();
    const pending = Object.assign({}, game.powerPending || {}, st.powerPending || {});
    const mySubmitted = !!pending[me];
    const oppSubmitted = !!pending[me === 'p1' ? 'p2' : 'p1'];
    const pUnch = !!st.powerUnchained;
    const aUnch = !!st.aiPowerUnchained;
    const pRisk = !!st.powerRisk;
    const aRisk = !!st.aiPowerRisk;
    const pDecision = pUnch && (st.powerHitsLeft || 0) === 0 && !pRisk;
    const aDecision = aUnch && (st.aiPowerHitsLeft || 0) === 0 && !aRisk;
    const pActive = (pUnch && !pDecision) || pRisk || pDecision;
    const aActive = (aUnch && !aDecision) || aRisk || aDecision;
    if (game.matchOver) hr.textContent = 'Матч завершён';
    else if (pActive || aActive) hr.textContent = (pActive ? (me === 'p1') : (me === 'p2')) ? '⚔ Твой ход' : '⏳ Ход оппонента';
    else if (st.powerContraPending) hr.textContent = st.powerContraPending.side === me ? '⚔ Твоя контра' : '⏳ Ждём контру';
    else if (mySubmitted) hr.textContent = '⏳ Ждём оппонента';
    else if (oppSubmitted) hr.textContent = '⚔ Твой ход';
    else hr.textContent = '⚔ Твой ход';
    const pbEl = document.getElementById('powerBars');
    if (pbEl) {
      pbEl.style.display = 'flex';
      document.getElementById('playerPowerFill').style.width = game.playerPower + '%';
      document.getElementById('playerPowerText').textContent = Math.round(game.playerPower) + '%';
      document.getElementById('aiPowerFill').style.width = game.aiPower + '%';
      document.getElementById('aiPowerText').textContent = Math.round(game.aiPower) + '%';
    }
    return;
  }
  if (game.mode === 'power') {
    hl.textContent = 'Power';
    hc.textContent = `HP ${game.playerHP} — ${game.aiHP}`;
    hr.textContent = game.powerPlayerTurn ? '⚔ Твой ход' : '🛡 Ход AI';
    const pbEl = document.getElementById('powerBars');
    if (pbEl) {
      pbEl.style.display = 'flex';
      document.getElementById('playerPowerFill').style.width = game.playerPower + '%';
      document.getElementById('playerPowerText').textContent = Math.round(game.playerPower) + '%';
      document.getElementById('aiPowerFill').style.width = game.aiPower + '%';
      document.getElementById('aiPowerText').textContent = Math.round(game.aiPower) + '%';
    }
    return;
  }
  if ((game.opponent === 'pvp' || game.opponent === 'net') && pvpState) {
    const modeLabel = game.mode === 'classic' ? 'Slot 7' : (game.mode === 'power' ? 'Power' : 'InitBreaker');
    const roomTag = (game.opponent === 'net' && window.net && window.net.roomId) ? ` • #${window.net.roomId}` : '';
    hl.textContent = game.opponent === 'net' ? `🌐 Сеть • ${modeLabel}${roomTag}` : 'ПвП';
    hc.textContent = game.mode === 'hardcore'
      ? `HP ${game.playerHP} — ${game.aiHP}`
      : `Матч: ${game.matchScore.player} — ${game.matchScore.ai}`;
    const acting = pvpState.turn === 'attack' ? pvpState.attacker : (pvpState.attacker === 'p1' ? 'p2' : 'p1');
    if (game.opponent === 'net') {
      const mine = acting === myNetSide();
      hr.textContent = mine ? '⚔ Твой ход' : '⏳ Ход оппонента';
    } else {
      hr.textContent = acting === 'p1' ? '⚔ Игрок 1' : '⚔ Игрок 2';
    }
    return;
  }
  if (game.mode === 'classic') {
    hl.textContent = `Раунд ${game.round}`;
    hc.textContent = `Матч: ${game.matchScore.player} — ${game.matchScore.ai}`;
    hr.textContent = `Слот ${Math.min(game.slot, MAX_SLOTS)}/7`;
  } else if (game.mode === 'hardcore') {
    hl.textContent = 'InitBreaker';
    hc.textContent = `HP ${game.playerHP} — ${game.aiHP}`;
    hr.textContent = game.attacker === 'player' ? '⚔ Твой ход' : '🛡 Защита';
  } else {
    hl.textContent = 'ПвП';
    hc.textContent = `Матч: ${game.matchScore.player} — ${game.matchScore.ai}`;
    hr.textContent = `Слот ${Math.min(game.slot, MAX_SLOTS)}/7`;
  }
}

function updateHP() {
  if (game.awaitingModeSelect) {
    const hp = _modeSelectHp;
    document.getElementById('playerHpFill').style.width = hp + '%';
    document.getElementById('playerHpText').textContent = `${hp} / 100`;
    document.getElementById('aiHpFill').style.width = hp + '%';
    document.getElementById('aiHpText').textContent = `${hp} / 100`;
    return;
  }
  const maxHP = game.mode === 'hardcore' ? HP_HARDCORE : (game.mode === 'power' ? 300 : HP_CLASSIC);
  document.getElementById('playerHpFill').style.width = Math.max(0, game.playerHP / maxHP * 100) + '%';
  document.getElementById('playerHpText').textContent = `${game.playerHP} / ${maxHP}`;
  document.getElementById('aiHpFill').style.width = Math.max(0, game.aiHP / maxHP * 100) + '%';
  document.getElementById('aiHpText').textContent = `${game.aiHP} / ${maxHP}`;
}

function renderStrikes() {
  const map = { 'Г': ['g', 'Голова'], 'К': ['k', 'Корпус'], 'Н': ['n', 'Ноги'] };
  const ps = document.getElementById('playerStrikes');
  const as = document.getElementById('aiStrikes');
  ps.innerHTML = ''; as.innerHTML = '';
  const playerStrikes = [];
  const aiStrikes = [];
  for (const e of game.phaseLog) {
    const pAction = e.playerAction || '';
    const aAction = e.aiAction || '';
    const pIsDefense = e.playerActionType ? e.playerActionType === 'defend' : (e.attacker === 'ai');
    const aIsDefense = e.aiActionType ? e.aiActionType === 'defend' : (e.attacker === 'player');
    const pMeta = !pIsDefense ? (e.playerComboMeta || (e.attacker === 'player' ? e.comboMeta : null)) : null;
    const aMeta = !aIsDefense ? (e.aiComboMeta || (e.attacker === 'ai' ? e.comboMeta : null)) : null;
    const pBlocked = e.powerBoth ? !!e.playerBlocked : (e.blocked && e.attacker === 'player');
    const aBlocked = e.powerBoth ? !!e.aiBlocked : (e.blocked && e.attacker === 'ai');
    if (pAction && pAction !== '—') playerStrikes.push({ raw: pAction, blocked: pBlocked, isDefense: pIsDefense, unchained: !!e.unchained && e.attacker === 'player', comboMeta: pMeta || null });
    if (aAction && aAction !== '—') aiStrikes.push({ raw: aAction, blocked: aBlocked, isDefense: aIsDefense, unchained: !!e.unchained && e.attacker === 'ai', comboMeta: aMeta || null });
  }
  const pSlice = playerStrikes.slice(-MAX_STRIKE_SLOTS);
  const aSlice = aiStrikes.slice(-MAX_STRIKE_SLOTS);

  const comboInfo = (slice) => {
    const zones = [];
    const atkIdxs = [];
    for (let i = 0; i < slice.length; i++) {
      const item = slice[i];
      if (item.blocked) {
        zones.length = 0;
        atkIdxs.length = 0;
        continue;
      }
      if (item.isDefense) continue;
      zones.push(item.raw);
      atkIdxs.push(i);
    }
    const combo = zones.length >= 2 ? checkCombo(zones) : null;
    let span = null;
    let comboAtkSet = null;
    if (combo && combo.length && atkIdxs.length >= combo.length) {
      const comboIdxs = atkIdxs.slice(-combo.length);
      const first = comboIdxs[0];
      const last = comboIdxs[comboIdxs.length - 1];
      if (last - first + 1 <= MAX_STRIKE_SLOTS) {
        span = { first, last };
        comboAtkSet = new Set(comboIdxs);
      }
    }
    return { span, combo: span ? combo : null, comboAtkSet };
  };
  const pCombo = comboInfo(pSlice);
  const aCombo = comboInfo(aSlice);

  const makeStrike = (item, animate) => {
    const defClass = item.isDefense ? ' defense-action' : '';
    const animClass = animate ? ' unchained-hit' : '';
    if (item.raw.length === 2) {
      const wrap = document.createElement('div');
      wrap.className = 'slot-split strike-stack';
      wrap.title = 'Сплит: ' + item.raw.split('').map(ch => map[ch][1]).join(' + ');
      for (const ch of item.raw) {
        const t = document.createElement('span');
        t.className = `strike strike-${map[ch][0]}${item.blocked ? ' blocked' : ''}${defClass}${animClass}`;
        t.textContent = ch;
        wrap.appendChild(t);
      }
      return wrap;
    }
    const t = document.createElement('span');
    t.className = `strike strike-${map[item.raw][0]}${item.blocked ? ' blocked' : ''}${defClass}${animClass}`;
    t.textContent = item.raw;
    t.title = map[item.raw][1];
    return t;
  };

  const renderSide = (parent, slice, info) => {
    const span = info.span;
    const iconText = info.combo ? (COMBO_ICONS[info.combo.name] || info.combo.icon) : null;
    const comboAtkSet = info.comboAtkSet || null;
    let block = null;
    let iconPlaced = false;
    for (let i = 0; i < slice.length; i++) {
      const isLast = i === slice.length - 1;
      const animate = isLast && !!slice[i].unchained;
      const node = makeStrike(slice[i], animate);
      const inCombo = !!span && i >= span.first && i <= span.last;
      const isPower = game && game.mode === 'power';
      if (inCombo) {
        if (!block) {
          block = document.createElement('div');
          block.className = 'combo-block';
          parent.appendChild(block);
          if (iconText && !iconPlaced) {
            const icon = document.createElement('span');
            icon.className = 'combo-icon';
            icon.textContent = iconText;
            block.appendChild(icon);
            iconPlaced = true;
          }
        }
        block.appendChild(node);
        if (isPower) {
          if (!slice[i].isDefense && comboAtkSet && comboAtkSet.has(i)) node.classList.add('slot-active');
        } else {
          if (isLast) node.classList.add('slot-active');
        }
      } else {
        block = null;
        if (!isPower || !span) {
          if (isLast) node.classList.add('slot-active');
        }
        parent.appendChild(node);
      }
    }
  };
  renderSide(ps, pSlice, pCombo);
  renderSide(as, aSlice, aCombo);
  renderComboBadges();
}

function renderComboBadges() {
  const sides = [
    ['playerFighter', normalizeComboCounts(game && game.playerCombos)],
    ['aiFighter', normalizeComboCounts(game && game.aiCombos)],
  ];
  for (const [id, combos] of sides) {
    const fighter = document.getElementById(id);
    if (!fighter) continue;
    let el = fighter.querySelector('.combo-badges');
    if (!el) {
      el = document.createElement('div');
      fighter.appendChild(el);
    }
    el.className = `combo-badges ${id === 'playerFighter' ? 'combo-badges-left' : 'combo-badges-right'}`;
    const shown = COMBO_BADGE_ORDER.filter(name => (combos[name] || 0) > 0).slice(0, MAX_COMBO_BADGES);
    el.innerHTML = '';
    for (const name of shown) {
      const badge = document.createElement('span');
      badge.className = 'combo-badge';
      badge.title = name;
      badge.textContent = COMBO_ICONS[name] || '';
      const count = combos[name] || 0;
      if (count > 1) {
        const counter = document.createElement('small');
        counter.className = 'combo-count';
        counter.textContent = `x${count}`;
        badge.appendChild(counter);
      }
      el.appendChild(badge);
    }
    el.classList.toggle('combo-badges-dense', shown.length > 6);
    el.style.display = shown.length ? 'grid' : 'none';
  }
}

function renderLog() {
  const l = document.getElementById('log');
  const compact = document.getElementById('logCompact');
  const logSummaryText = document.getElementById('logSummaryText');
  const zoneClass = { 'Г': 'g', 'К': 'k', 'Н': 'n' };
  const zoneMarkup = (raw, isDefense) => (raw || '').split('').filter(ch => ch !== '—' && zoneClass[ch]).map(ch => {
    const cls = isDefense ? 'defense-action' : `zone-${zoneClass[ch] || 'n'}`;
    return `<span class="zone-badge ${cls}">${ch}</span>`;
  }).join('<span class="zone-plus">+</span>');
  const actionIsDefense = (e, side) => side === 'player'
    ? (e.playerActionType ? e.playerActionType === 'defend' : (e.attacker === 'ai'))
    : (e.aiActionType ? e.aiActionType === 'defend' : (e.attacker === 'player'));
  const comboSummary = (base, combo, bonusMeta, dmg) => {
    let summary = `${base}`;
    if (combo) {
      const bonus = Number.isFinite(bonusMeta.bonus) ? bonusMeta.bonus : Math.max(0, dmg - base);
      const totalBonus = Number.isFinite(bonusMeta.totalBonus) ? bonusMeta.totalBonus : bonus;
      const name = bonusMeta.name || combo.replace(/\s+\+\d+$/, '');
      summary += totalBonus === bonus ? ` + ${name} +${bonus}` : ` + ${name} · серия +${bonus}`;
    }
    return summary;
  };
  const powerSelfSide = (isNetMode() && myNetSide() === 'p2') ? 'ai' : 'player';
  const powerOtherSide = powerSelfSide === 'player' ? 'ai' : 'player';
  const powerSideData = (e, side) => side === 'player'
    ? { action: e.playerAction, blocked: !!e.playerBlocked, otherBlocked: !!e.aiBlocked, base: e.playerBaseDamage || 0, dmg: e.playerDamage || 0, combo: e.playerCombo || '', bonusMeta: e.playerComboMeta || {}, streak: e.playerStreakTotalDamage || 0 }
    : { action: e.aiAction, blocked: !!e.aiBlocked, otherBlocked: !!e.playerBlocked, base: e.aiBaseDamage || 0, dmg: e.aiDamage || 0, combo: e.aiCombo || '', bonusMeta: e.aiComboMeta || {}, streak: e.aiStreakTotalDamage || 0 };
  const powerRowMarkup = (e, side) => {
    const isSelf = side === powerSelfSide;
    const otherSide = isSelf ? powerOtherSide : powerSelfSide;
    const self = powerSideData(e, side);
    const other = powerSideData(e, otherSide);
    const isDef = actionIsDefense(e, side);
    const otherIsDef = actionIsDefense(e, otherSide);
    const result = isDef ? (self.otherBlocked ? 'БЛОК' : '0') : (self.blocked ? 'БЛОК' : 'прошёл');
    const resultCls = result === 'БЛОК' ? 'block' : (result === '0' ? 'zero' : 'hit');
    const streakMarkup = self.streak > 0 ? `<span class="log-streak ${isSelf ? 'player' : 'ai'}">Σ${self.streak}</span>` : '';
    const actionZones = zoneMarkup(self.action, isDef);
    const otherZones = zoneMarkup(other.action, otherIsDef);
    const arrow = actionZones && otherZones ? '<span class="log-arrow">→</span>' : '';
    const after = isSelf ? '<span class="log-after"></span>' : `<span class="log-after">HP ${Math.round(e.playerHPAfter || 0)}/${Math.round(e.aiHPAfter || 0)} · ${Math.round(e.playerPowerAfter || 0)}%/${Math.round(e.aiPowerAfter || 0)}%${e.resonance ? ' ⚡' : ''}</span>`;
    return `<div class="log-row power-row${e.unchained ? ' unchained-row' : ''}">
      <span class="log-idx">#${e.slot} <span class="log-who ${isSelf ? 'player' : 'ai'}">${isSelf ? 'Ты' : 'Опп'}</span></span>
      <span class="log-zones">${actionZones}${arrow}${otherZones}</span>
      <span class="log-result ${resultCls}">${result}</span>
      <span class="log-summary-text">${comboSummary(self.base, self.combo, self.bonusMeta, self.dmg)}</span>
      ${streakMarkup}
      <span class="log-dmg ${self.dmg === 0 ? 'zero' : ''}">${self.dmg}</span>
      ${after}
    </div>`;
  };
  const compactPowerRow = e => {
    const self = powerSideData(e, powerSelfSide);
    const other = powerSideData(e, powerOtherSide);
    const selfZones = zoneMarkup(self.action, actionIsDefense(e, powerSelfSide));
    const otherZones = zoneMarkup(other.action, actionIsDefense(e, powerOtherSide));
    return `<div class="log-compact-row"><span class="log-idx">#${e.slot}</span> <span class="log-who player">Ты</span> ${selfZones}<span class="log-arrow">→</span>${otherZones} · <span class="log-who ai">Опп</span> ${otherZones}<span class="log-arrow">→</span>${selfZones} · ${self.dmg} / ${other.dmg}</div>`;
  };
  const rowMarkup = e => {
    if (e && e.resonance && !e.powerBoth) {
      return `<div class="log-row resonance-row">
        <span class="log-idx">#${e.slot}</span>
        <span class="log-zones"><span class="log-summary-text">⚡ Резонанс</span></span>
        <span class="log-result hit">−50%</span>
        <span class="log-summary-text">мощь у обоих</span>
        <span class="log-streak player">P1 ${Math.round(e.playerPowerAfter || 0)}%</span>
        <span class="log-dmg zero">P2 ${Math.round(e.aiPowerAfter || 0)}%</span>
      </div>`;
    }
    const playerAttacks = e.attacker === 'player';
    const attack = playerAttacks ? e.playerAction : e.aiAction;
    const defense = playerAttacks ? e.aiAction : e.playerAction;
    const pIsDefense = e.playerActionType ? e.playerActionType === 'defend' : (e.attacker === 'ai');
    const aIsDefense = e.aiActionType ? e.aiActionType === 'defend' : (e.attacker === 'player');
    const attackIsDefense = playerAttacks ? pIsDefense : aIsDefense;
    const defenseIsDefense = playerAttacks ? aIsDefense : pIsDefense;
    const base = e.baseDamage || 0;
    const bonusMeta = e.comboMeta || e.playerComboMeta || e.aiComboMeta || {};
    const summary = comboSummary(base, e.combo || '', bonusMeta, e.damage || 0);
    const streak = playerAttacks ? (e.playerStreakTotalDamage || 0) : (e.aiStreakTotalDamage || 0);
    const showStreak = streak > 0;
    const streakMarkup = showStreak ? `<span class="log-streak ${playerAttacks ? 'player' : 'ai'}">Σ${streak}</span>` : '';
    const pvpMarkup = !playerAttacks && (game.opponent === 'pvp' || game.opponent === 'net') ? '<span class="log-pvp">PVP</span>' : '';
    const damage = e.damage || 0;
    const unchainedClass = e.unchained ? ' unchained-row' : '';
    const attackZones = zoneMarkup(attack, attackIsDefense);
    const defenseZones = zoneMarkup(defense, defenseIsDefense);
    const arrow = attackZones && defenseZones ? '<span class="log-arrow">→</span>' : '';
    return `<div class="log-row${unchainedClass}">
      <span class="log-idx">#${e.slot}${pvpMarkup}</span>
      <span class="log-zones">${attackZones}${arrow}${defenseZones}</span>
      <span class="log-result ${e.blocked ? 'block' : 'hit'}">${e.blocked ? 'БЛОК' : 'прошёл'}</span>
      <span class="log-summary-text">${summary}</span>
      ${streakMarkup}
      <span class="log-dmg ${damage === 0 ? 'zero' : ''}">${damage}</span>
    </div>`;
  };

  if (game.phaseLog.length === 0) {
    const empty = '<div class="log-empty">Здесь будет история</div>';
    l.innerHTML = empty;
    if (compact) compact.innerHTML = empty;
    if (logSummaryText) logSummaryText.textContent = '📋 Лог боя';
    return;
  }

  let html = '';
  for (let i = game.phaseLog.length - 1; i >= 0; i--) {
    const e = game.phaseLog[i];
    if (e && e.powerBoth) html += powerRowMarkup(e, powerSelfSide) + powerRowMarkup(e, powerOtherSide);
    else html += rowMarkup(e);
  }
  l.innerHTML = html;
  l.scrollTop = 0;

  if (compact) {
    const last = game.phaseLog[game.phaseLog.length - 1];
    const prev = game.phaseLog.length > 1 ? game.phaseLog[game.phaseLog.length - 2] : null;
    const compactRow = e => (e && e.powerBoth) ? compactPowerRow(e) : rowMarkup(e);
    compact.innerHTML = compactRow(last) + (prev ? compactRow(prev) : '');
  }

  if (logSummaryText) {
    const total = game.phaseLog.length;
    logSummaryText.textContent = `📋 Лог боя · ${total} событий (нажми, чтобы раскрыть)`;
  }
}

function renderControls() {
  syncFighterGlovesVisibility();
  const c = document.getElementById('controls');
  if (game.awaitingModeSelect) {
    c.innerHTML = `<div class="prompt">Выбери правила</div>
      <div class="mode-grid">
        <div class="mode-card">
          <button class="btn-mode mode-main" onclick="chooseRules('classic')">⚔️ Slot 7<br><small>100 HP · 7 слотов</small></button>
          <button class="mode-rules-btn" onclick="openModeRules('classic')" aria-label="Правила Slot 7">ⓘ</button>
        </div>
        <div class="mode-card">
          <button class="btn-mode hardcore mode-main" onclick="chooseRules('hardcore')">💀 InitBreaker<br><small>${HP_HARDCORE} HP · атака до блока</small></button>
          <button class="mode-rules-btn" onclick="openModeRules('hardcore')" aria-label="Правила InitBreaker">ⓘ</button>
        </div>
        <div class="mode-card">
          <button class="btn-mode power mode-main" onclick="chooseRules('power')">⚡ Power<br><small>300 HP · Мощь · Свободный бой</small></button>
          <button class="mode-rules-btn" onclick="openModeRules('power')" aria-label="Правила Power">ⓘ</button>
        </div>
        <div class="mode-card">
          <button class="btn-mode holdem mode-main" onclick="chooseRules('holdem')">🃏 TriZone Hold'em<br><small>В разработке</small></button>
          <button class="mode-rules-btn" onclick="openModeRules('holdem')" aria-label="Правила TriZone Hold'em">ⓘ</button>
        </div>
      </div>`;
    return;
  }
  if (game.awaitingOpponentSelect) {
    const rulesLabel = game.mode === 'classic' ? 'Slot 7' : (game.mode === 'power' ? 'Power' : 'InitBreaker');
    const pvpBtn = game.mode === 'power'
      ? ''
      : `<button class="btn-mode pvp" onclick="startMode('pvp')">👥 Против Человека (1 комп)</button>`;
    const netBtn = `<button class="btn-mode" onclick="showNetPanel()">🌐 Играть по сети</button>`;
    const aiBtn = `<button class="btn-mode" onclick="startMode('ai')">🤖 Против бота</button>`;
    const prompt = game.mode === 'power'
      ? 'Power: бот или сеть'
      : `Выбери противника (Правила: ${rulesLabel})`;
    c.innerHTML = `<div class="prompt">${prompt}</div>
      ${aiBtn}
      ${pvpBtn}
      ${netBtn}
      <button class="btn-mode" style="background:#555" onclick="initGame()">Назад</button>`;
    return;
  }
  if (game.awaitingInitiative) {
    const pvp = game.opponent === 'pvp' || game.opponent === 'net';
    const net = game.opponent === 'net';
    if (net && myNetSide() !== 'p1') {
      c.innerHTML = `<div class="prompt">Ожидаем выбор инициативы хостом...</div>`;
      return;
    }
    const firstText = pvp ? `Игрок 1 начинает (Игрок 1 −${INITIATIVE_COST} HP)` : `Я начинаю (−${INITIATIVE_COST} HP)`;
    const secondText = pvp ? `Игрок 2 начинает (Игрок 2 −${INITIATIVE_COST} HP)` : `AI начинает (AI −${INITIATIVE_COST} HP)`;
    c.innerHTML = `<div class="prompt">Кто начинает? (заплатит ${INITIATIVE_COST} HP)</div>
      <button class="btn-init" onclick="chooseInitiative('player')">${firstText}</button>
      <button class="btn-init" onclick="chooseInitiative('ai')">${secondText}</button>`;
    return;
  }
  if (game.awaitingNextRound) {
    if (isNetMode()) {
      const finalWinner = game.matchScore.player > game.matchScore.ai ? 'player' : (game.matchScore.ai > game.matchScore.player ? 'ai' : 'draw');
      const p1Name = (window.net && window.net.role === 'p2') ? 'Оппонент' : 'Ты';
      const p2Name = (window.net && window.net.role === 'p2') ? 'Ты' : 'Оппонент';
      const result = finalWinner === 'player' ? `${p1Name} победил(а) матч.` : (finalWinner === 'ai' ? `${p2Name} победил(а) матч.` : 'Ничья в матче.');
      c.innerHTML = `<div class="phase-result"><h2>${game.matchOver ? 'Матч завершён' : `Раунд ${game.round} завершён`}</h2>
        <p>HP 1: ${game.playerHP} · HP 2: ${game.aiHP}</p>
        <p>Счёт матча: ${game.matchScore.player} — ${game.matchScore.ai}</p>
        ${game.matchOver ? `<p>${result}</p><button class="btn-next" onclick="initGame()">Новый матч</button>` : `<button class="btn-next" onclick="nextRound()">Следующий раунд</button>`}</div>`;
      return;
    }
    return;
  }
  if (game.awaitingNextPhase) {
    const label = game.phase === 1 ? 'Фаза 1 (атака)' : 'Фаза 2 (защита)';
    c.innerHTML = `<div class="phase-result"><h2>${label}</h2>
      <p>HP: ${game.playerHP} — ${game.aiHP}</p>
      <button class="btn-next" onclick="nextPhase()">${game.phase === 1 ? 'Дальше → (защита)' : 'Дальше → (итог)'}</button></div>`;
    return;
  }
  if (game.awaitingSplitSelect) {
    c.innerHTML = `<div class="prompt">Сплит-защита: 2 зоны из 3</div>
      <div class="split-select">
        <button class="btn-split" onclick="doSplit('ГК')">Г + К <small>(ноги откр.)</small></button>
        <button class="btn-split" onclick="doSplit('ГН')">Г + Н <small>(корпус откр.)</small></button>
        <button class="btn-split" onclick="doSplit('КН')">К + Н <small>(голова откр.)</small></button>
      </div><div style="margin-top:10px"><button class="cancel-split" onclick="cancelSplit()">Отмена (Esc)</button></div>`;
    return;
  }
  if (game.mode === 'hardcore' && hardcoreActionLocked()) {
    c.innerHTML = `<div class="prompt">⏳ Боевая стойка...</div>`;
    return;
  }
  if (game.mode === 'power') {
    if (game.awaitingNextRound || game.roundOver || game.matchOver) {
      const net = isNetMode();
      let finalText;
      if (net) {
        let finalWinner = game.winner;
        if (finalWinner !== 'p1' && finalWinner !== 'p2' && finalWinner !== 'draw') {
          if (game.playerHP > game.aiHP) finalWinner = 'p1';
          else if (game.aiHP > game.playerHP) finalWinner = 'p2';
          else if (game.matchScore.player > game.matchScore.ai) finalWinner = 'p1';
          else if (game.matchScore.ai > game.matchScore.player) finalWinner = 'p2';
          else finalWinner = 'draw';
        }
        const who = finalWinner === 'draw' ? 'Ничья' : (finalWinner === 'p1' ? 'Боец 1 победил' : 'Боец 2 победил');
        const mine = finalWinner === 'draw' ? '' : `<p>${finalWinner === myNetSide() ? 'Победа' : 'Поражение'}</p>`;
        finalText = `<p>${who}</p>${mine}`;
      } else {
        finalText = `<p>${game.playerHP > 0 ? 'Ты выиграл!' : 'AI выиграл!'}</p>`;
      }
      c.innerHTML = `<div class="phase-result"><h2>⚡ Power завершён</h2>${finalText}
        <p>Счёт матча: ${game.matchScore.player} — ${game.matchScore.ai}</p>
        <button class="btn-next" onclick="initGame()">Новый матч</button></div>`;
      return;
    }
    const net = isNetMode();
    const mySide = net ? myNetSide() : 'p1';
    const myUnchained = mySide === 'p1' ? (!!game.powerUnchained && (game.powerHitsLeft || 0) > 0) : (!!game.aiPowerUnchained && (game.aiPowerHitsLeft || 0) > 0);
    const oppUnchained = mySide === 'p1' ? (!!game.aiPowerUnchained && (game.aiPowerHitsLeft || 0) > 0) : (!!game.powerUnchained && (game.powerHitsLeft || 0) > 0);
    const myRisk = mySide === 'p1' ? !!game.powerRisk : !!game.aiPowerRisk;
    const myDecision = mySide === 'p1' ? (!!game.powerUnchained && (game.powerHitsLeft || 0) === 0 && !game.powerRisk && !game.aiPowerRisk && !game.powerRiskPending && !game.aiPowerRiskPending && !game.powerContraPending) : (!!game.aiPowerUnchained && (game.aiPowerHitsLeft || 0) === 0 && !game.aiPowerRisk && !game.powerRisk && !game.powerRiskPending && !game.aiPowerRiskPending && !game.powerContraPending);
    const oppDecision = mySide === 'p1' ? (!!game.aiPowerUnchained && (game.aiPowerHitsLeft || 0) === 0 && !game.aiPowerRisk && !game.powerRisk && !game.powerRiskPending && !game.aiPowerRiskPending && !game.powerContraPending) : (!!game.powerUnchained && (game.powerHitsLeft || 0) === 0 && !game.powerRisk && !game.aiPowerRisk && !game.powerRiskPending && !game.aiPowerRiskPending && !game.powerContraPending);
    const myHitsLeft = mySide === 'p1' ? (game.powerHitsLeft || 0) : (game.aiPowerHitsLeft || 0);
    const myRiskDefense = mySide === 'p1' ? !!game.aiPowerRiskPending : !!game.powerRiskPending;
    const oppRiskDefense = mySide === 'p1' ? !!game.powerRiskPending : !!game.aiPowerRiskPending;
    const myRiskZone = myRiskDefense ? ((mySide === 'p1' ? game.aiPowerRiskPending : game.powerRiskPending).zone || '') : '';
    const oppRiskZone = oppRiskDefense ? ((mySide === 'p1' ? game.powerRiskPending : game.aiPowerRiskPending).zone || '') : '';

    if (game.powerContraPending) {
      const hitsLeft = game.powerContraPending.hitsLeft || 0;
      const myContra = net ? game.powerContraPending.side === mySide : game.powerContraPending.side === 'player';
      if (myContra) {
        c.innerHTML = `<div class="prompt" style="color:#e67e22">⚡ КОНТРА! Удар ${3 - hitsLeft}/2 — выбери зону (×1.0)</div>
          <div class="btn-row">
            <button class="btn-attack" onclick="doPowerContraAction('Г')">Г</button>
            <button class="btn-attack" onclick="doPowerContraAction('К')">К</button>
            <button class="btn-attack" onclick="doPowerContraAction('Н')">Н</button>
          </div>`;
      } else {
        c.innerHTML = `<div class="prompt">⏳ Оппонент бьёт контру (${hitsLeft} уд. осталось)... Ждём…</div>
          <div class="btn-row power-controls-disabled">
            <button class="btn-attack" disabled>Г</button>
            <button class="btn-attack" disabled>К</button>
            <button class="btn-attack" disabled>Н</button>
          </div>
          <div class="btn-row power-controls-disabled">
            <button class="btn-defend" disabled>Г</button>
            <button class="btn-defend" disabled>К</button>
            <button class="btn-defend" disabled>Н</button>
          </div>`;
      }
      return;
    }
    if (myRiskDefense) {
      c.innerHTML = `<div class="prompt" style="color:#e67e22">⚡ Оппонент рискует (атака ${myRiskZone})! Выбери защиту</div>
        <div class="btn-row">
          <button class="btn-defend" onclick="doPowerAction('defend', 'Г')">Защита Г</button>
          <button class="btn-defend" onclick="doPowerAction('defend', 'К')">Защита К</button>
          <button class="btn-defend" onclick="doPowerAction('defend', 'Н')">Защита Н</button>
        </div>`;
      return;
    }
    if (oppRiskDefense) {
      c.innerHTML = `<div class="prompt">⏳ Оппонент выбирает защиту от риска (${oppRiskZone})...</div>
        <div class="btn-row power-controls-disabled">
          <button class="btn-attack" disabled>Г</button>
          <button class="btn-attack" disabled>К</button>
          <button class="btn-attack" disabled>Н</button>
        </div>
        <div class="btn-row power-controls-disabled">
          <button class="btn-defend" disabled>Г</button>
          <button class="btn-defend" disabled>К</button>
          <button class="btn-defend" disabled>Н</button>
        </div>`;
      return;
    }

    if (oppUnchained) {
      c.innerHTML = `<div class="prompt">${game.powerContra ? '⚡ Контра оппонента: 2 безответных удара (×1.0). Жди...' : '⚡ Неудержимость оппонента: удар нельзя заблокировать. Жди...'}</div>
        <div class="btn-row power-controls-disabled">
          <button class="btn-attack" disabled>Г</button>
          <button class="btn-attack" disabled>К</button>
          <button class="btn-attack" disabled>Н</button>
        </div>
        <div class="btn-row power-controls-disabled">
          <button class="btn-defend" disabled>Г</button>
          <button class="btn-defend" disabled>К</button>
          <button class="btn-defend" disabled>Н</button>
        </div>`;
      return;
    }
    if (oppDecision) {
      c.innerHTML = `<div class="prompt">⚡ Оппонент решает: закончить серию или рискнуть...</div>`;
      return;
    }
    if (myUnchained) {
      c.innerHTML = `<div class="prompt" style="color:#e67e22">${game.powerContra ? `⚡ КОНТРА! Удар ${2 - myHitsLeft + 1}/2 (×1.0)` : `⚡ НЕУДЕРЖИМОСТЬ! Удар ${2 - myHitsLeft + 1}/2 (×1.5)`}</div>
        <div class="btn-row">
          <button class="btn-attack" onclick="doPowerAttack('Г')">Г</button>
          <button class="btn-attack" onclick="doPowerAttack('К')">К</button>
          <button class="btn-attack" onclick="doPowerAttack('Н')">Н</button>
        </div>`;
      return;
    }
    if (myRisk) {
      c.innerHTML = `<div class="prompt" style="color:#e67e22">⚡ РИСК! Выбери зону удара (×2/×3)</div>
        <div class="btn-row">
          <button class="btn-attack" onclick="doPowerRiskAttack('Г')">Удар Г</button>
          <button class="btn-attack" onclick="doPowerRiskAttack('К')">Удар К</button>
          <button class="btn-attack" onclick="doPowerRiskAttack('Н')">Удар Н</button>
        </div>`;
      return;
    }
    if (myDecision) {
      c.innerHTML = `<div class="prompt" style="color:#e67e22">⚡ Мощь накоплена! Продолжить серию?</div>
        <div class="btn-row">
          <button class="btn-panic" onclick="doPowerFinish()">ЗАВЕРШИТЬ (Забрать урон)</button>
          <button class="btn-next" onclick="doPowerRisk()">РИСКНУТЬ (Продолжить)</button>
        </div>`;
      return;
    }
    const mySubmitted = net && !!(game.powerPending && game.powerPending[mySide]);
    const waiting = net && (mySubmitted || game.powerWaitingSide === mySide);
    if (waiting) {
      c.innerHTML = `<div class="prompt">⏳ Ход отправлен. Ждём оппонента...</div>`;
      return;
    }
    c.innerHTML = `<div class="prompt">Выбери действие</div>
      <div class="btn-row" style="margin-bottom:10px">
        <button class="btn-attack" onclick="doPowerAction('attack', 'Г')">Удар Г</button>
        <button class="btn-attack" onclick="doPowerAction('attack', 'К')">Удар К</button>
        <button class="btn-attack" onclick="doPowerAction('attack', 'Н')">Удар Н</button>
      </div>
      <div class="btn-row">
        <button class="btn-defend" onclick="doPowerAction('defend', 'Г')">Защита Г</button>
        <button class="btn-defend" onclick="doPowerAction('defend', 'К')">Защита К</button>
        <button class="btn-defend" onclick="doPowerAction('defend', 'Н')">Защита Н</button>
      </div>`;
    return;
  }
  const isPvP = game.opponent === 'pvp' || game.opponent === 'net';
  if (isPvP) {
    if (!pvpState) return;
    if (game.opponent === 'net' && !isMyNetTurn()) {
      const who = pvpState.turn === 'attack' ? 'Оппонент атакует...' : 'Оппонент защищается...';
      c.innerHTML = `<div class="prompt"><span class="badge badge-defend">СЕТЬ</span> ${who}</div>
        <div class="streak-indicator">Ожидаем ход оппонента</div>`;
      return;
    }
    if (pvpState.turn === 'attack') {
      const attackerName = game.opponent === 'net' ? 'Ты' : (pvpState.attacker === 'p1' ? 'Игрок 1' : 'Игрок 2');
      const isP2Atk = game.opponent !== 'net' && pvpState.attacker === 'p2';
      const keys = (game.opponent === 'net') ? '1 (Г), 2 (К), 3 (Н)' : (pvpState.attacker === 'p1' ? '1 (Г), 2 (К), 3 (Н)' : '7 (Г), 8 (К), 9 (Н)');
      c.innerHTML = `<div class="streak-indicator">👤 <b>${attackerName}</b> атакует<br><span style="color:#f0c040;font-size:12px;margin-top:4px;display:inline-block">💡 Клавиши: ${keys}</span></div>
      <div class="prompt"><span class="badge badge-attack">АТАКА</span> Слот ${game.slot}: зона удара</div>
      <div class="btn-row">
        <button class="btn-attack" onclick="doAttack('Г')"><span class="key">${isP2Atk?'7':'1'}</span>Г<br><small>Голова</small></button>
        <button class="btn-attack" onclick="doAttack('К')"><span class="key">${isP2Atk?'8':'2'}</span>К<br><small>Корпус</small></button>
        <button class="btn-attack" onclick="doAttack('Н')"><span class="key">${isP2Atk?'9':'3'}</span>Н<br><small>Ноги</small></button>
      </div>`;
    } else {
      const defenderName = game.opponent === 'net' ? 'Ты' : (pvpState.attacker === 'p1' ? 'Игрок 2' : 'Игрок 1');
      const isP2Def = game.opponent === 'net' ? (myNetSide() === 'p2') : (pvpState.attacker === 'p1');
      const splitUsed = isP2Def ? pvpSplitUsed.p2 : pvpSplitUsed.p1;
      const splitMode = (isP2Def ? pvpSplitMode.p2 : pvpSplitMode.p1) && !splitUsed;
      const splitKey = isP2Def ? '0' : '4';
      const zoneKeys = isP2Def ? '7, 8, 9' : '1, 2, 3';
      let buttonsHtml = '';
      if (splitMode) {
        buttonsHtml = `
          <button class="btn-split" onclick="doDefend('ГК')">${isP2Def?'7':'1'} · Г+К</button>
          <button class="btn-split" onclick="doDefend('ГН')">${isP2Def?'8':'2'} · Г+Н</button>
          <button class="btn-split" onclick="doDefend('КН')">${isP2Def?'9':'3'} · К+Н</button>
          <button class="btn-split" style="background:#555" onclick="pvpSplitMode.${isP2Def?'p2':'p1'}=false; renderControls()">${splitKey} · Отмена</button>
        `;
      } else {
        const splitBtn = splitUsed
          ? `<span style="font-size:12px;color:#888;align-self:center">Сплит исп.</span>`
          : `<button class="btn-split" onclick="pvpSplitMode.${isP2Def?'p2':'p1'}=true; renderControls()">${splitKey} · Сплит</button>`;
        buttonsHtml = `
          <button class="btn-defend" onclick="doDefend('Г')"><span class="key">${isP2Def?'7':'1'}</span>Г<br><small>Голова</small></button>
          <button class="btn-defend" onclick="doDefend('К')"><span class="key">${isP2Def?'8':'2'}</span>К<br><small>Корпус</small></button>
          <button class="btn-defend" onclick="doDefend('Н')"><span class="key">${isP2Def?'9':'3'}</span>Н<br><small>Ноги</small></button>
          ${splitBtn}
        `;
      }
      c.innerHTML = `<div class="streak-indicator">👤 <b>${defenderName}</b> защищается<br><span style="color:#f0c040;font-size:12px;margin-top:4px;display:inline-block">💡 Клавиши: ${splitMode ? 'выбор зон' : zoneKeys}</span></div>
      <div class="prompt"><span class="badge badge-defend">ЗАЩИТА</span> Слот ${game.slot}: зона защиты</div>
      <div class="btn-row">${buttonsHtml}</div>`;
    }
    return;
  }
  const isAttackTurn = game.attacker === 'player';
  if (isAttackTurn) {
    const hint = getComboHint(game.playerStreak);
    const streakTotal = game.playerStreak.totalDamage > 0 ? ` · нанесено: <b style="color:#2ecc71">${game.playerStreak.totalDamage}</b>` : '';
    c.innerHTML = `<div class="streak-indicator">⚔️ <b>Ты атакуешь</b> · серия ${game.playerStreak.length}${streakTotal}<br>
      <span style="color:#f0c040;font-size:12px;margin-top:4px;display:inline-block">💡 ${hint}</span></div>
      <div class="prompt"><span class="badge badge-attack">АТАКА</span> Слот ${game.slot}: зона удара</div>
      <div class="btn-row">
        <button class="btn-attack" onclick="doAttack('Г')"><span class="key">1</span>Г<br><small>Голова</small></button>
        <button class="btn-attack" onclick="doAttack('К')"><span class="key">2</span>К<br><small>Корпус</small></button>
        <button class="btn-attack" onclick="doAttack('Н')"><span class="key">3</span>Н<br><small>Ноги</small></button>
      </div>`;
  } else {
    const streakTotal = game.aiStreak.totalDamage > 0 ? ` · нанесено: <b style="color:#e74c3c">${game.aiStreak.totalDamage}</b>` : '';
    const canSplit = !game.playerSplitUsed;
    const splitBtn = canSplit
      ? `<button class="btn-split" onclick="startSplit()">4 · Сплит</button>`
      : `<span style="font-size:12px;color:#888;align-self:center">Сплит исп.</span>`;
    c.innerHTML = `<div class="streak-indicator">🛡️ <b>AI атакует</b> · серия ${game.aiStreak.length}${streakTotal}</div>
      <div class="prompt"><span class="badge badge-defend">ЗАЩИТА</span> Слот ${game.slot}: зона защиты</div>
      <div class="btn-row">
        <button class="btn-defend" onclick="doDefend('Г')"><span class="key">1</span>Г<br><small>Голова</small></button>
        <button class="btn-defend" onclick="doDefend('К')"><span class="key">2</span>К<br><small>Корпус</small></button>
        <button class="btn-defend" onclick="doDefend('Н')"><span class="key">3</span>Н<br><small>Ноги</small></button>
        ${splitBtn}
      </div>`;
  }
}

function renderAIStats() {
  if (!brain) return;
  const s = brain.stats;
  const el = document.getElementById('aiStats');
  const source = brain.useServer ? '<span class="status-ok">✓ память на диске</span>' : '<span class="status-warn">⚠ localStorage</span>';
  if (s.totalSlotsPlayed === 0) { el.innerHTML = `${source}<br><b>Память AI пуста.</b>`; return; }
  let topPattern = '—', maxCount = 0;
  for (const from in s.playerAttackTransitions) {
    for (const to in s.playerAttackTransitions[from]) {
      const cnt = s.playerAttackTransitions[from][to];
      if (cnt > maxCount) { maxCount = cnt; topPattern = `после ${from} → ${to} (${cnt}×)`; }
    }
  }
  el.innerHTML = `${source} · слотов ${s.totalSlotsPlayed} · раундов ${s.roundsPlayed}<br><b>Топ-паттерн:</b> ${topPattern}`;
}

function renderComboStats() {
  const el = document.getElementById('comboStats');
  if (!el) return;
  const stats = migrateComboStats((brain && brain.stats && brain.stats.comboStats) || {});
  if (game && game.comboStats) migrateComboStats(game.comboStats);
  if (Object.keys(stats).length === 0) { el.innerHTML = '<b>Пока ни одного</b>'; return; }
  const byTier = { main: [], hard: [], epic: [] };
  for (const [key, s] of Object.entries(stats)) {
    const tier = s.tier || 'main';
    if (byTier[tier]) byTier[tier].push([key, s]);
  }
  const tierInfo = {
    epic: { label: '🔥 ЭПИК', color: '#f39c12' },
    hard: { label: '🧩 СЛОЖНЫЕ', color: '#9b59b6' },
    main: { label: '⚔️ ОСНОВА', color: '#4fc3f7' },
    discount: { label: '💨 ДИСКОНТ', color: '#95a5a6' }
  };
  let html = '';
  for (const tier of ['main', 'hard', 'epic']) {
    const items = byTier[tier].sort((a,b) => b[1].totalDamage - a[1].totalDamage);
    if (items.length === 0) continue;
    html += `<div class="tier-label" style="color:${tierInfo[tier].color}">${tierInfo[tier].label}</div>`;
    for (const [name, s] of items) {
      const avg = s.count > 0 ? Math.round(s.totalDamage / s.count) : 0;
      html += `<div class="row"><span class="name">${name}</span><span class="val">${s.count}× · ${s.totalDamage} HP · ср.${avg}</span></div>`;
    }
  }
  el.innerHTML = html;
}

function toggleMenu() {
  const menu = document.getElementById('menuContent');
  if (menu) menu.classList.toggle('hidden');
  syncBackUI();
}

function canNavigateBack() {
  const menu = document.getElementById('menuContent');
  if (menu && !menu.classList.contains('hidden')) return true;
  return !!(game && !game.awaitingModeSelect);
}

function syncBackUI() {
  const show = canNavigateBack();
  const btn = document.getElementById('headerBack');
  if (btn) btn.classList.toggle('hidden', !show);
  const bb = window.Telegram && window.Telegram.WebApp && window.Telegram.WebApp.BackButton;
  if (bb) {
    if (show) bb.show();
    else bb.hide();
  }
}

function navigateBack() {
  const menu = document.getElementById('menuContent');
  if (menu && !menu.classList.contains('hidden')) {
    menu.classList.add('hidden');
    syncBackUI();
    return;
  }
  if (game && !game.awaitingModeSelect) {
    initGame();
    startModeSelectAnimation();
  }
}
window.navigateBack = navigateBack;
window.syncBackUI = syncBackUI;

function applyPlatformClass() {
  const b = document.body;
  if (!b) return;
  let isDesktop = false;
  let platform = null;
  try {
    const tg = window.Telegram && window.Telegram.WebApp;
    platform = (tg && tg.platform) ? String(tg.platform).toLowerCase() : null;
    if (platform) {
      isDesktop = ['tdesktop', 'macos', 'web', 'weba', 'webk', 'windows', 'linux'].includes(platform);
      // android/ios/android_x/ios/... -> mobile
    } else {
      isDesktop = !!(window.matchMedia && window.matchMedia('(pointer: fine)').matches) || (navigator.maxTouchPoints === 0);
    }
  } catch (_) {
    isDesktop = !!(window.matchMedia && window.matchMedia('(pointer: fine)').matches) || (navigator.maxTouchPoints === 0);
  }
  b.classList.toggle('is-desktop', isDesktop);
  b.classList.toggle('is-mobile', !isDesktop);
  try { console.info('[TriZone platform]', { platform, isDesktop, maxTouchPoints: navigator.maxTouchPoints, pointerFine: !!(window.matchMedia && window.matchMedia('(pointer: fine)').matches) }); } catch (_) {}
  return { platform, isDesktop };
}
window.applyPlatformClass = applyPlatformClass;

const MODE_RULES = {
  classic: { title: 'Slot 7', text: '<b>Slot 7:</b> 100 HP · 7 слотов на фазу · 2 фазы · до 2 побед.' },
  hardcore: { title: 'InitBreaker', text: `<b>InitBreaker:</b> ${HP_HARDCORE} HP · Инициатива за ${INITIATIVE_COST} HP · Бить до блока.` },
  power: { title: 'Power', text: '<b>Power:</b> 300 HP · Одновременные ходы · Мощь за комбо · Неудержимость при 100.' },
  holdem: { title: "TriZone Hold'em", text: "<b>TriZone Hold'em:</b> концепт в разработке. Покерная подача боя: ставки, давление и чтение оппонента в формате TriZone." },
};
function openModeRules(mode) {
  const m = MODE_RULES[mode];
  if (!m) return;
  const modal = document.getElementById('rulesModal');
  const title = document.getElementById('rulesModalTitle');
  const body = document.getElementById('rulesModalBody');
  if (title) title.textContent = `Правила — ${m.title}`;
  if (body) body.innerHTML = `<div>${m.text}</div>`;
  if (modal) modal.classList.remove('hidden');
}
function closeModeRules(ev) {
  if (ev && ev.target && ev.target.id !== 'rulesModal') return;
  const modal = document.getElementById('rulesModal');
  if (modal) modal.classList.add('hidden');
}

function buildLogsExport() {
  const currentMatch = game ? {
    mode: game.mode,
    opponent: game.opponent,
    round: game.round,
    phase: game.phase,
    slot: game.slot,
    phaseLog: Array.isArray(game.phaseLog) ? game.phaseLog : [],
    comboStats: game.comboStats || {},
    matchHistory: game.matchHistory || { attacks: [], defenses: [] },
    matchScore: game.matchScore || { player: 0, ai: 0 },
    playerHP: game.playerHP,
    aiHP: game.aiHP,
    matchLog: game.matchLog || null,
  } : null;
  return {
    version: APP_VERSION,
    exportedAt: new Date().toISOString(),
    currentMatch,
    aiStats: brain ? brain.stats : null,
    sessionLogs: Array.isArray(sessionLogs) ? sessionLogs : [],
    comboStats: (brain && brain.stats && brain.stats.comboStats) || {},
  };
}
function logsFileName() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}-${pad(d.getMinutes())}`;
  return `trizone_logs_${stamp}.json`;
}
async function exportLogs() {
  if (game && game.matchLog && !sessionLogs.includes(game.matchLog)) {
    sessionLogs.push(game.matchLog);
  }
  await saveLogs();
  const data = buildLogsExport();
  const json = JSON.stringify(data, null, 2);
  const file = new File([json], logsFileName(), { type: 'application/json' });
  try {
    if (navigator.canShare && navigator.canShare({ files: [file] }) && navigator.share) {
      await navigator.share({ files: [file], title: 'TriZone logs' });
      showNetBanner('Логи готовы к отправке');
      return;
    }
  } catch (e) {
    // fall through to download/clipboard
  }
  try {
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = file.name; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showNetBanner('Логи сохранены файлом');
    return;
  } catch (_) {}
  try {
    await navigator.clipboard.writeText(json);
    showNetBanner('Логи скопированы в буфер');
  } catch (_) {
    showNetBanner('Не удалось экспортировать логи', 'error');
  }
}

async function copyLogsCompact() {
  if (game && game.matchLog && !sessionLogs.includes(game.matchLog)) {
    sessionLogs.push(game.matchLog);
  }
  await saveLogs();
  const lines = [];
  const sourceLog = (game && Array.isArray(game.phaseLog) && game.phaseLog.length)
    ? game.phaseLog
    : (() => {
        const logs = Array.isArray(sessionLogs) ? sessionLogs : [];
        const last = logs[logs.length - 1];
        const slots = [];
        for (const p of (last && last.phases) || []) for (const e of (p.slots || [])) slots.push(e);
        return slots;
      })();
  for (const e of sourceLog) {
    if (e && e.powerBoth) {
      lines.push(`slot ${e.slot ?? ''} | Ты ${e.playerAction ?? ''}→${e.aiAction ?? ''} dmg ${e.playerDamage ?? 0} base ${e.playerBaseDamage ?? 0} combo ${e.playerCombo || '—'} streak ${e.playerStreakAfter ?? 0} Σ${e.playerStreakTotalDamage ?? 0} | Опп ${e.aiAction ?? ''}→${e.playerAction ?? ''} dmg ${e.aiDamage ?? 0} base ${e.aiBaseDamage ?? 0} combo ${e.aiCombo || '—'} streak ${e.aiStreakAfter ?? 0} Σ${e.aiStreakTotalDamage ?? 0}`);
      continue;
    }
    const atk = e.attacker === 'player' ? (e.playerAction ?? '') : (e.aiAction ?? '');
    const def = e.attacker === 'player' ? (e.aiAction ?? '') : (e.playerAction ?? '');
    const res = e.blocked ? 'block' : 'hit';
    const combo = e.combo ? e.combo : '—';
    const streak = e.attacker === 'player'
      ? (e.playerStreakAfter ?? e.playerStreakTotalDamage ?? 0)
      : (e.aiStreakAfter ?? e.aiStreakTotalDamage ?? 0);
    lines.push(`slot ${e.slot ?? ''} | atk ${atk} | def ${def} | ${res} | dmg ${e.damage ?? 0} | combo ${combo} | streak ${streak}`);
  }
  const text = lines.join('\n') || 'no logs';
  try {
    await navigator.clipboard.writeText(text);
    showNetBanner('Краткий лог скопирован');
  } catch (e) {
    console.warn('copyLogsCompact failed', e);
    showNetBanner('Не удалось скопировать лог', 'error');
  }
}

function openCheatsheet() {
  const w = window.open('cheatsheet.html', '_blank');
  if (!w) {
    alert('Не удалось открыть шпаргалку. Проверь, что всплывающие окна разрешены.');
  }
}

async function resetAIMemory() {
  if (!confirm('Сбросить память AI? (логи матчей останутся)')) return;
  await brain.reset();
  renderAIStats(); renderComboStats();
  alert('Память AI сброшена.');
}

/* ===== Клавиатура ===== */
document.addEventListener('keydown', (e) => {
  if (!game || game.awaitingModeSelect || game.awaitingOpponentSelect || game.awaitingInitiative || game.awaitingNextPhase || game.awaitingNextRound) return;
  if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;
  const key = e.key.toLowerCase();
  if (game.mode === 'power') {
    if (game.powerContraPending) {
      const myContra = isNetMode() ? game.powerContraPending.side === myNetSide() : game.powerContraPending.side === 'player';
      if (myContra) {
        if (key === '1') doPowerContraAction('Г');
        if (key === '2') doPowerContraAction('К');
        if (key === '3') doPowerContraAction('Н');
      }
      return;
    }
    if (game.powerHitsLeft > 0) {
      if (key === '1') doPowerAttack('Г');
      if (key === '2') doPowerAttack('К');
      if (key === '3') doPowerAttack('Н');
    } else if (game.powerUnchained) {
      if (game.powerRisk) {
        if (key === '1') doPowerRiskAttack('Г');
        if (key === '2') doPowerRiskAttack('К');
        if (key === '3') doPowerRiskAttack('Н');
      } else {
        if (key === 'f') doPowerFinish();
        if (key === 'r') doPowerRisk();
      }
    } else {
      if (key === '1') doPowerAction('attack', 'Г');
      if (key === '2') doPowerAction('attack', 'К');
      if (key === '3') doPowerAction('attack', 'Н');
      if (key === '7') doPowerAction('defend', 'Г');
      if (key === '8') doPowerAction('defend', 'К');
      if (key === '9') doPowerAction('defend', 'Н');
    }
    return;
  }
  if (game.opponent === 'pvp') {
    if (!pvpState) return;
    const isP1Turn = (pvpState.attacker === 'p1' && pvpState.turn === 'attack') || (pvpState.attacker === 'p2' && pvpState.turn === 'defend');
    const isP2Turn = (pvpState.attacker === 'p2' && pvpState.turn === 'attack') || (pvpState.attacker === 'p1' && pvpState.turn === 'defend');
    if (isP1Turn) {
      if (pvpState.turn === 'attack') {
        if (key === '1') doAttack('Г');
        if (key === '2') doAttack('К');
        if (key === '3') doAttack('Н');
      } else {
        if (pvpSplitMode.p1 && !pvpSplitUsed.p1) {
          if (key === '1') doDefend('ГК');
          if (key === '2') doDefend('ГН');
          if (key === '3') doDefend('КН');
          if (key === '4') { pvpSplitMode.p1 = false; renderControls(); }
        } else {
          if (key === '1') doDefend('Г');
          if (key === '2') doDefend('К');
          if (key === '3') doDefend('Н');
          if (key === '4' && !pvpSplitUsed.p1) { pvpSplitMode.p1 = true; renderControls(); }
        }
      }
    }
    if (isP2Turn) {
      if (pvpState.turn === 'attack') {
        if (key === '7') doAttack('Г');
        if (key === '8') doAttack('К');
        if (key === '9') doAttack('Н');
      } else {
        if (pvpSplitMode.p2 && !pvpSplitUsed.p2) {
          if (key === '7') doDefend('ГК');
          if (key === '8') doDefend('ГН');
          if (key === '9') doDefend('КН');
          if (key === '0') { pvpSplitMode.p2 = false; renderControls(); }
        } else {
          if (key === '7') doDefend('Г');
          if (key === '8') doDefend('К');
          if (key === '9') doDefend('Н');
          if (key === '0' && !pvpSplitUsed.p2) { pvpSplitMode.p2 = true; renderControls(); }
        }
      }
    }
    return;
  }
  if (game.attacker === 'player') {
    if (key === '1') doAttack('Г');
    if (key === '2') doAttack('К');
    if (key === '3') doAttack('Н');
  } else {
    if (game.awaitingSplitSelect) {
      if (key === '1') doSplit('ГК');
      if (key === '2') doSplit('ГН');
      if (key === '3') doSplit('КН');
      if (key === 'escape') cancelSplit();
    } else {
      if (key === '1') doDefend('Г');
      if (key === '2') doDefend('К');
      if (key === '3') doDefend('Н');
      if (key === '4') startSplit();
    }
  }
});

window.addEventListener('beforeunload', () => {
  saveLogs();
  if (brain && brain.useServer) brain.saveNow();
});

async function autoJoinFromLink() {
  try {
    const params = new URLSearchParams(location.search);
    const joinCode = String(params.get('join') || '').trim();
    let startCode = String(params.get('start') || params.get('tgWebAppStartParam') || '').trim();
    try {
      const tg = window.Telegram && window.Telegram.WebApp;
      const sp = tg && tg.initDataUnsafe && tg.initDataUnsafe.start_param;
      if (!startCode && sp) startCode = String(sp).trim();
    } catch (_) {}
    const code = joinCode || startCode;
    if (!/^\d{4,8}$/.test(code)) return;
    if (game && game.online) return;
    if (!game) initGame();
    game.mode = 'classic';
    showNetPanel();
    setNetStatus(`Подключаемся к комнате ${code}...`);
    await connectWS();
    await joinRoom(code);
  } catch (e) {
    console.warn('autoJoin failed', e);
    setNetStatus('Не удалось подключиться к комнате');
    showNetBanner('Не удалось подключиться к комнате', 'error');
  }
}

// ===== Перчатки (демо-рецепт, строго) =====
const GLOVE_DEFS = {
  L: { path: "M194 49 L211 50 L227 58 L294 125 L357 137 L423 159 L483 189 L515 216 L526 241 L523 272 L508 298 L519 332 L518 376 L501 422 L472 463 L452 483 L423 505 L375 527 L351 531 L335 530 L291 512 L257 487 L215 443 L165 371 L126 295 L55 223 L49 207 L49 194 L57 175 L175 57 L193 50 Z", fill: "#BFE6FF", stroke: "#FFFFFF", strokeWidth: 6, viewBox: [0,0,980,980] },
  R: { path: "M719 453 L738 453 L757 460 L773 473 L792 499 L810 533 L829 580 L847 642 L855 686 L921 752 L927 762 L930 785 L922 804 L804 922 L785 930 L768 929 L752 921 L684 853 L608 814 L536 764 L493 723 L467 688 L449 644 L448 629 L452 604 L474 556 L490 534 L516 507 L555 479 L598 462 L640 459 L661 463 L681 471 L704 457 L718 454 Z", fill: "#BFE6FF", stroke: "#FFFFFF", strokeWidth: 6, viewBox: [0,0,980,980] }
};
// Параметры — НЕ менять
const GLOVE_PARAMS = {
  L: { scale: 1.75, rot: -41, x: 50, y: 38, flipX: false, flipY: false },
  R: { scale: 1.75, rot: -135, x: 0, y: 30, flipX: false, flipY: true }
};
const _gloveImgs = { L: null, R: null };

function _gloveDataUrl(def) {
  const vb = def.viewBox || [0,0,980,980];
  // SVG 980x980, viewBox 0 0 980 980 — НЕ менять/не нормализовать
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb[0]} ${vb[1]} ${vb[2]} ${vb[3]}" width="980" height="980">` +
    `<path d="${def.path}" fill="${def.fill}" stroke="${def.stroke}" stroke-width="${def.strokeWidth}" stroke-linejoin="round"/></svg>`;
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
}
function _loadGloveImgs() {
  for (const side of ['L','R']) {
    if (_gloveImgs[side]) continue;
    const img = new Image();
    img.src = _gloveDataUrl(GLOVE_DEFS[side]);
    _gloveImgs[side] = img;
  }
}
function _drawGlove(ctx, img, side, el, ha, k = 1) {
  if (!img || !img.complete || !img.naturalWidth) return;
  const st = GLOVE_PARAMS[side];
  const ang = Math.atan2(ha.y - el.y, ha.x - el.x);
  const rot = st.rot * Math.PI / 180;
  const ux = Math.cos(ang), uy = Math.sin(ang), vx = -uy, vy = ux;
  const px = ha.x + ux * st.x + vx * st.y;
  const py = ha.y + uy * st.x + vy * st.y;
  const pivot = { x: img.width / 2, y: img.height * 0.85 }; // манжета
  ctx.save();
  ctx.translate(px, py);
  ctx.rotate(ang + rot);
  const s = (72 / img.width) * st.scale * k;   // img.width=980 → s≈0.1286
  ctx.scale((st.flipX ? -1 : 1) * s, (st.flipY ? -1 : 1) * s);
  ctx.drawImage(img, -pivot.x, -pivot.y);
  ctx.restore();
}

function _posePoint(pose, name, scale, ox, oy) {
  const p = pose[name];
  return { x: p.x * scale + ox, y: p.y * scale + oy };
}

function renderFighterBody(canvasId, pose, opts, color, mirror) {
  const canvas = document.getElementById(canvasId);
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.save();
  if (mirror) { ctx.translate(canvas.width, 0); ctx.scale(-1, 1); }
  const scale = (opts && opts.scale) || 1.0;
  const ox = (opts && opts.ox) || 0;
  const oy = (opts && opts.oy) || 0;
  const P = (name) => _posePoint(pose, name, scale, ox, oy);
  const limb = (a, b, w) => {
    const A = P(a), B = P(b);
    ctx.strokeStyle = color;
    ctx.lineWidth = w;
    ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(A.x, A.y); ctx.lineTo(B.x, B.y); ctx.stroke();
  };
  limb('hip','kn_l',30); limb('kn_l','ft_l',28);
  limb('hip','kn_r',30); limb('kn_r','ft_r',28);
  limb('sh','hip',38);
  const H = P('hip'), KL = P('kn_l'), KR = P('kn_r');
  const hem = (K) => ({ x: H.x + (K.x - H.x) * 0.44, y: H.y + (K.y - H.y) * 0.44 });
  const hl = hem(KL), hr = hem(KR);
  ctx.lineCap = 'butt';
  ctx.strokeStyle = '#FFFFFF';
  ctx.lineWidth = 46;
  ctx.beginPath();
  ctx.moveTo(H.x, H.y); ctx.lineTo(hl.x, hl.y);
  ctx.moveTo(H.x, H.y); ctx.lineTo(hr.x, hr.y);
  ctx.stroke();
  ctx.lineWidth = 50;
  ctx.beginPath(); ctx.moveTo(H.x - 20, H.y - 10); ctx.lineTo(H.x + 20, H.y - 10); ctx.stroke();
  const cuff = (A, B) => {
    const dx = B.x - A.x, dy = B.y - A.y;
    const len = Math.hypot(dx, dy) || 1;
    const ux = dx / len, uy = dy / len;
    ctx.strokeStyle = '#DCE6F0';
    ctx.lineWidth = 48;
    ctx.beginPath();
    ctx.moveTo(B.x - ux * 10, B.y - uy * 10);
    ctx.lineTo(B.x, B.y);
    ctx.stroke();
    ctx.strokeStyle = '#FFFFFF';
    ctx.lineWidth = 44;
    ctx.beginPath();
    ctx.moveTo(B.x - ux * 9, B.y - uy * 9);
    ctx.lineTo(B.x - ux * 2, B.y - uy * 2);
    ctx.stroke();
  };
  cuff(H, hl); cuff(H, hr);
  const hd = P('head');
  ctx.beginPath(); ctx.arc(hd.x, hd.y, 36, 0, Math.PI * 2);
  ctx.fillStyle = color; ctx.fill();
  limb('sh','j_1',26); limb('j_1','el_l',26); limb('el_l','ha_l',24);
  limb('sh','j_2',26); limb('j_2','el_r',26); limb('el_r','ha_r',24);
  ctx.restore();
}

function renderFighterGloves(canvasId, pose, opts, mirror) {
  const canvas = document.getElementById(canvasId);
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.save();
  if (mirror) { ctx.translate(canvas.width, 0); ctx.scale(-1, 1); }
  const scale = (opts && opts.scale) || 0.5;
  const ox = (opts && opts.ox) || 0;
  const oy = (opts && opts.oy) || 0;
  const P = (name) => _posePoint(pose, name, scale, ox, oy);
  const elL = P('el_l'), haL = P('ha_l'), elR = P('el_r'), haR = P('ha_r');
  const gloveK = (opts && opts.gloveScale) || 1;
  _drawGlove(ctx, _gloveImgs.L, 'L', elL, haL, gloveK);
  _drawGlove(ctx, _gloveImgs.R, 'R', elR, haR, gloveK);
  ctx.restore();
}

let _STICKMAN3_IDLE = null;

function _cubicBezierY(t, p1x, p1y, p2x, p2y) {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  const cx = 3 * p1x, bx = 3 * (p2x - p1x) - cx, ax = 1 - cx - bx;
  const cy = 3 * p1y, by = 3 * (p2y - p1y) - cy, ay = 1 - cy - by;
  const sampleX = (u) => ((ax * u + bx) * u + cx) * u;
  const sampleDerivX = (u) => (3 * ax * u + 2 * bx) * u + cx;
  let u = t;
  for (let i = 0; i < 8; i++) {
    const err = sampleX(u) - t;
    if (Math.abs(err) < 1e-6) break;
    const d = sampleDerivX(u);
    if (Math.abs(d) < 1e-6) break;
    u -= err / d;
  }
  if (u < 0 || u > 1 || Math.abs(sampleX(u) - t) > 1e-4) {
    let lo = 0, hi = 1;
    u = t;
    for (let i = 0; i < 20; i++) {
      u = (lo + hi) / 2;
      if (sampleX(u) < t) lo = u; else hi = u;
    }
  }
  return ((ay * u + by) * u + cy) * u;
}

function _easeFactor(t, ease) {
  if (ease && typeof ease === 'object' && ease.type === 'cubic') {
    return _cubicBezierY(t, ease.p1x, ease.p1y, ease.p2x, ease.p2y);
  }
  return t * t * (3 - 2 * t);
}

function _sampleStickPose(keyframes, frame) {
  if (!keyframes || !keyframes.length) return null;
  if (frame <= keyframes[0].frame) return keyframes[0].pose;
  for (let i = 0; i < keyframes.length - 1; i++) {
    const a = keyframes[i], b = keyframes[i + 1];
    if (frame >= a.frame && frame <= b.frame) {
      const span = Math.max(1, b.frame - a.frame);
      const t = (frame - a.frame) / span;
      const e = _easeFactor(t, b.ease);
      const out = {};
      for (const k of Object.keys(a.pose)) {
        const p0 = a.pose[k], p1 = (b.pose && b.pose[k]) || p0;
        out[k] = { x: p0.x + (p1.x - p0.x) * e, y: p0.y + (p1.y - p0.y) * e };
      }
      return out;
    }
  }
  return keyframes[keyframes.length - 1].pose;
}

function _sampleClipPose(clip, frame) {
  if (!clip || !clip.keyframes || !clip.keyframes.length) return null;
  const keyframes = clip.keyframes;
  const last = keyframes[keyframes.length - 1];
  const duration = clip.durationFrames || last.frame;
  if (duration > last.frame && frame > last.frame) {
    const t = Math.min(1, (frame - last.frame) / (duration - last.frame));
    const e = _easeFactor(t, keyframes[0].ease);
    const from = last.pose, to = keyframes[0].pose;
    const out = {};
    for (const k of Object.keys(from)) {
      const p0 = from[k], p1 = (to && to[k]) || p0;
      out[k] = { x: p0.x + (p1.x - p0.x) * e, y: p0.y + (p1.y - p0.y) * e };
    }
    return out;
  }
  return _sampleStickPose(keyframes, Math.min(frame, last.frame));
}

function syncFighterGlovesVisibility() {
  const on = !!game;
  for (const id of ['playerGloves','aiGloves']) {
    const c = document.getElementById(id);
    if (c) c.classList.toggle('hidden', !on);
  }
}

function _fallbackStickPose() {
  // Текущий SVG-стикмэн (viewBox 0 0 60 120), точки рук для рецепта перчаток
  return {
    el_l:{x:20,y:55}, ha_l:{x:10,y:65},
    el_r:{x:40,y:55}, ha_r:{x:50,y:65}
  };
}

function renderStickman3Gloves(frame) {
  let pose = null;
  let scale, ox, oy;
  if (_STICKMAN3_IDLE && _STICKMAN3_IDLE.keyframes) {
    pose = _sampleStickPose(_STICKMAN3_IDLE.keyframes, frame);
    // stickman3.json (реальный, демо): canvas 560, SCALE=1.0, OX=70, OY=20
    scale = 1.0;
    ox = 70;
    oy = 20;
  } else {
    // Fallback: текущие стикмэны (SVG 60x120 -> canvas 560x620), те же пропорции что и 120x160
    pose = _fallbackStickPose();
    scale = 55 / 60;
    ox = (120 - 55) / 2; // 32.5 в "120"-пространстве
    oy = 0;
    // масштабируем fallback в 560-коорд. пространство (560/120)
    const k = 560 / 120;
    scale *= k; ox *= k; oy *= k;
  }
  if (!pose) return;
  const opts = { scale, ox, oy };
  renderFighterBody('playerBody', pose, opts, '#4FC3FF', false);
  renderFighterBody('aiBody', pose, opts, '#FFB347', true);
  renderFighterGloves('playerGloves', pose, opts, false);
  renderFighterGloves('aiGloves', pose, opts, true);
}

async function initFighterGloves() {
  _loadGloveImgs();
  try {
    const res = await fetch('stickman3.json', { cache: 'no-store' });
    if (res.ok) {
      const data = await res.json();
      const clip = (data.clips && (data.clips.idle || data.clips.startAnimation)) || data.idle || (data.keyframes ? data : null);
      if (clip && clip.keyframes) _STICKMAN3_IDLE = clip;
    }
  } catch (_) {}
  const draw = () => {
    if (!_gloveImgs.L || !_gloveImgs.L.complete || !_gloveImgs.R || !_gloveImgs.R.complete) {
      requestAnimationFrame(draw);
      return;
    }
    if (!game || !game.awaitingModeSelect) renderStickman3Gloves(0); // кадр 0
    // expose for manual check / steps 2-3 (boxer body + start animation)
    window.__renderStickman3Frame = (f) => renderStickman3Gloves(f);
    window.__setFighterGlovesVisible = (on) => {
      for (const id of ['playerGloves','aiGloves']) {
        const c = document.getElementById(id);
        if (c) c.classList.toggle('hidden', !on);
      }
      if (on) renderStickman3Gloves(0);
    };
    syncFighterGlovesVisibility();
  };
  requestAnimationFrame(draw);
}

let _startAnimClip = null;
let _modeSelectRaf = null;
let _modeSelectHp = 0;
let _modeSelectStopped = true;

function _renderMainPose(pose) {
  if (!pose) return;
  const opts = { scale: 1.0, ox: 70, oy: 20 };
  renderFighterBody('playerBody', pose, opts, '#4FC3FF', false);
  renderFighterBody('aiBody', pose, opts, '#FFB347', true);
  renderFighterGloves('playerGloves', pose, opts, false);
  renderFighterGloves('aiGloves', pose, opts, true);
}

function stopModeSelectAnimation() {
  if (_modeSelectRaf) { cancelAnimationFrame(_modeSelectRaf); _modeSelectRaf = null; }
  if (!_modeSelectStopped) {
    _modeSelectStopped = true;
    renderStickman3Gloves(0);
  }
}

function startModeSelectAnimation() {
  stopModeSelectAnimation();
  _modeSelectHp = 0;
  _modeSelectStopped = false;
  updateHP();
  if (!_startAnimClip || !_startAnimClip.keyframes) return;
  const duration = 2500; // idle 75 @ 30fps, один раз
  const srcDuration = _startAnimClip.durationFrames || _startAnimClip.keyframes[_startAnimClip.keyframes.length - 1].frame || 45;
  const start = performance.now();
  window.__renderModeSelectFrame = (f) => _renderMainPose(_sampleStickPose(_startAnimClip.keyframes, f));
  const tick = (now) => {
    if (_modeSelectStopped || !game || !game.awaitingModeSelect) return;
    const t = Math.min(1, (now - start) / duration);
    _modeSelectHp = Math.round(t * 100);
    updateHP();
    _renderMainPose(_sampleStickPose(_startAnimClip.keyframes, t * srcDuration));
    if (t < 1) _modeSelectRaf = requestAnimationFrame(tick);
    else { _modeSelectRaf = null; _modeSelectStopped = true; }
  };
  _modeSelectRaf = requestAnimationFrame(tick);
}

let _splashRaf = null;

function _renderSplashPose(pose) {
  if (!pose) return;
  for (const id of ['splashPlayerBody', 'splashPlayerGloves']) {
    const c = document.getElementById(id);
    if (c) c.getContext('2d').clearRect(0, 0, c.width, c.height);
  }
  const opts = { scale: 1.0, ox: 70, oy: 20 };
  renderFighterBody('splashAiBody', pose, opts, '#FFB347', true);
  renderFighterGloves('splashAiGloves', pose, opts, true);
}

async function loadModeSelectClip() {
  try {
    const res = await fetch('start-animation.json', { cache: 'no-store' });
    if (!res.ok) return;
    const data = await res.json();
    const clip = data && data.clips && (data.clips.startAnimation || data.clips.idle);
    if (clip && clip.keyframes) _startAnimClip = clip;
  } catch (_) {}
}

async function showStartSplash() {
  const splash = document.getElementById('splash');
  const skipBtn = document.getElementById('splashSkip');
  if (!splash) return;

  let data = null;
  try {
    const res = await fetch('splash-animation.json', { cache: 'no-store' });
    if (res.ok) data = await res.json();
  } catch (_) {}
  const clip = data && data.clips && (data.clips.startAnimation || data.clips.idle);
  if (!clip || !clip.keyframes) { splash.classList.add('hidden'); return; }

  _loadGloveImgs();
  await new Promise((resolve) => {
    const ready = () => {
      if (_gloveImgs.L && _gloveImgs.L.complete && _gloveImgs.R && _gloveImgs.R.complete) resolve();
      else requestAnimationFrame(ready);
    };
    ready();
  });

  splash.classList.remove('hidden');
  const srcDuration = clip.durationFrames || clip.keyframes[clip.keyframes.length - 1].frame || 45;
  const fps = clip.fps || 30;
  const duration = (srcDuration / fps) * 1000;
  const start = performance.now();
  let stopped = false;
  window.__renderSplashFrame = (f) => _renderSplashPose(_sampleClipPose(clip, f));

  return new Promise((resolve) => {
    const finish = () => {
      if (stopped) return;
      stopped = true;
      if (_splashRaf) { cancelAnimationFrame(_splashRaf); _splashRaf = null; }
      _renderSplashPose(_sampleClipPose(clip, srcDuration));
      splash.classList.add('hidden');
      setTimeout(() => { splash.style.display = 'none'; resolve(); }, 250);
    };
    skipBtn.onclick = finish;
    const tick = (now) => {
      if (stopped) return;
      const t = Math.min(1, (now - start) / duration);
      const frame = t * srcDuration;
      _renderSplashPose(_sampleClipPose(clip, frame));
      if (t < 1) _splashRaf = requestAnimationFrame(tick);
      else finish();
    };
    _splashRaf = requestAnimationFrame(tick);
    setTimeout(() => { if (!stopped) finish(); }, duration + 500);
  });
}

(async () => {
  applyPlatformClass();
  brain = new AIBrain();
  await brain.load();
  migrateComboStats(brain.stats.comboStats);
  await loadLogs();
  await Promise.all([showStartSplash(), loadModeSelectClip()]);
  initGame();
  startModeSelectAnimation();
  initFighterGloves();
  await autoJoinFromLink();
  if (window.netApi && window.netApi.onNetEvent) {
    window.netApi.onNetEvent((event, data) => {
      if (event === 'created') {
        window.net.roomId = data.roomId; window.net.role = data.role; window.net.connected = false; window.net.mode = data.mode;
        setNetStatus(`Комната ${data.roomId} создана. Ждём оппонента...`);
        showRoomInfo(data.roomId);
        showNetBanner(`Номер комнаты: ${data.roomId}. Ждём оппонента...`);
      } else if (event === 'joined' || event === 'rejoined') {
        window.net.roomId = data.roomId; window.net.role = data.role; window.net.connected = true; window.net.mode = data.mode;
        setNetStatus(`Подключено к комнате ${data.roomId}.`);
        showRoomInfo(data.roomId);
        if (game) game.mode = data.mode;
        startNetGame();
        hideNetBanner();
      } else if (event === 'quickMatched') {
        window.net.roomId = data.roomId; window.net.role = data.role; window.net.connected = true; window.net.mode = data.mode;
        setNetStatus(`Соперник найден. Комната ${data.roomId}.`);
        showRoomInfo(data.roomId);
        if (game) game.mode = data.mode;
        startNetGame();
        hideNetBanner();
      } else if (event === 'opponent_joined') {
        window.net.connected = true; window.net.mode = data.mode;
        setNetStatus(`Оппонент подключился. Комната ${window.net.roomId}.`);
        startNetGame();
        hideNetBanner();
      } else if (event === 'opponent_disconnected') {
        if (window.net) window.net.connected = false;
        const sec = Math.round((data && data.ttl ? data.ttl : 60000) / 1000);
        showNetBanner(`Соперник отключился. Ждём ${sec} сек...`, 'error');
      } else if (event === 'opponent_reconnected') {
        if (window.net) window.net.connected = true;
        showNetBanner('Соперник вернулся. Игра продолжается.');
      } else if (event === 'error') {
        showNetBanner((data && data.message) || 'Ошибка сети', 'error');
      } else if (event === 'opponent_left' || event === 'room_closed') {
        if (window.net) window.net.connected = false;
        if (game) game.online = false;
        showNetBanner(event === 'room_closed' ? 'Комната закрыта' : 'Оппонент покинул матч', 'error');
      }
    });
  }
})();