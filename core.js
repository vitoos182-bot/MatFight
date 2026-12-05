'use strict';

const ZONES = ['Г', 'К', 'Н'];
const SPLITS = { 'ГК': ['Г', 'К'], 'ГН': ['Г', 'Н'], 'КН': ['К', 'Н'] };
const MAX_SLOTS = 7;
const MAX_ROUNDS = 5;
const WINS_NEEDED = 2;
const HP_CLASSIC = 100;
const HP_HARDCORE = 200;
const INITIATIVE_COST = 10;

function isLestenka(z) {
  return (z[0] === 'Г' && z[1] === 'К' && z[2] === 'Н') || (z[0] === 'Н' && z[1] === 'К' && z[2] === 'Г');
}
function isKacheli(z) {
  return (z[0] === 'Г' && z[1] === 'Н' && z[2] === 'Г' && z[3] === 'Н') || (z[0] === 'Н' && z[1] === 'Г' && z[2] === 'Н' && z[3] === 'Г');
}

function checkCombo(zones) {
  const n = zones.length;
  if (n >= 4) {
    const z = zones.slice(-4);
    if (z.every(x => x === z[0])) return { length: 4, mult: 1.50, name: 'Четвёрка в зону', tier: 'epic' };
    if (z[0] === z[1] && z[2] === z[3] && z[0] !== z[2]) return { length: 4, mult: .60, name: 'Молот', tier: 'epic' };
    if (isKacheli(z)) return { length: 4, mult: .75, name: 'Качели', tier: 'main' };
    if (z[2] === z[3] && (z[0] === 'Г' || z[0] === 'Н') && z[1] === 'К' && z[0] !== z[2]) return { length: 4, mult: .60, name: 'Глубина', tier: 'epic' };
    if (z[0] === z[3]) return { length: 4, mult: .50, name: 'Возврат', tier: 'discount' };
    if (z[0] === z[2] && z[1] === z[3] && z[0] !== z[1]) return { length: 4, mult: .50, name: 'Зигзаг', tier: 'discount' };
  }
  if (n >= 3) {
    const z = zones.slice(-3);
    if (isLestenka(z)) return { length: 3, mult: .50, name: 'Лесенка', tier: 'main' };
    if (z.every(x => x === z[0])) return { length: 3, mult: 1.00, name: 'Тройка в зону', tier: 'main' };
    if (z[0] === z[1] && z[0] !== z[2]) return { length: 3, mult: .45, name: 'Крюк', tier: 'discount' };
    if (z[0] !== z[1] && z[1] !== z[2] && z[0] !== z[2] && z[1] !== 'К') return { length: 3, mult: .30, name: 'Ступенька', tier: 'discount' };
  }
  if (n >= 2) {
    const z = zones.slice(-2);
    if (z[0] === z[1]) return { length: 2, mult: .25, name: 'Двойка в зону', tier: 'main' };
  }
  return null;
}

function emptyStreak() {
  return { zones: [], length: 0, totalDamage: 0 };
}

function makeRoom(mode, p1, p2) {
  const hp = mode === 'hardcore' ? HP_HARDCORE : HP_CLASSIC;
  return {
    mode,
    p1,
    p2,
    hp1: hp,
    hp2: hp,
    streak1: emptyStreak(),
    streak2: emptyStreak(),
    phaseLog: [],
    slot: 1,
    round: 1,
    phase: 1,
    turn: 'attack', // 'attack' | 'defend'
    attacker: 'p1',
    pendingAttack: null,
    matchScore: { p1: 0, p2: 0 },
    waitingInitiative: mode === 'hardcore',
    finished: false,
    winner: null,
    roundOver: false,
    matchOver: false,
    lastActionAt: Date.now(),
  };
}

function applyInitiative(room, who) {
  if (room.mode !== 'hardcore') {
    room.waitingInitiative = false;
    room.attacker = 'p1';
    room.turn = 'attack';
    room.lastActionAt = Date.now();
    return room;
  }
  if (who !== 'p1' && who !== 'p2') return room;
  if (who === 'p1') room.hp1 = Math.max(0, room.hp1 - INITIATIVE_COST);
  else room.hp2 = Math.max(0, room.hp2 - INITIATIVE_COST);
  room.attacker = who;
  room.turn = 'attack';
  room.waitingInitiative = false;
  room.lastActionAt = Date.now();
  return room;
}

function resolveRoomSlot(room, attacker, attack, defense) {
  const defender = attacker === 'p1' ? 'p2' : 'p1';
  const covered = defense.length === 2 ? (SPLITS[defense] || []) : [defense];
  const blocked = covered.includes(attack);
  const streakKey = attacker === 'p1' ? 'streak1' : 'streak2';
  const streak = room[streakKey];
  let damage = 0;
  let comboName = '';
  let baseThisSlot = 0;

  if (blocked) {
    streak.zones = [];
    streak.length = 0;
    streak.totalDamage = 0;
  } else {
    streak.length += 1;
    baseThisSlot = streak.length;
    if (baseThisSlot === 1 && attack === 'К') baseThisSlot = 2;
    damage = baseThisSlot;
    streak.zones.push(attack);
    const combo = checkCombo(streak.zones);
    if (combo) {
      let sum = 0;
      for (let i = streak.length - combo.length + 1; i <= streak.length; i++) sum += i;
      const bonus = Math.round(sum * combo.mult);
      damage += bonus;
      comboName = `${combo.name} +${Math.round(combo.mult * 100)}% (+${bonus})`;
    }
    streak.totalDamage += damage;
  }

  if (attacker === 'p1') room.hp2 = Math.max(0, room.hp2 - damage);
  else room.hp1 = Math.max(0, room.hp1 - damage);

  const entry = {
    slot: room.slot,
    attacker,
    defender,
    attack,
    defense,
    blocked,
    damage,
    baseDamage: baseThisSlot,
    combo: comboName,
    hp1After: room.hp1,
    hp2After: room.hp2,
    streakLenAfter: streak.length,
    streakTotalAfter: streak.totalDamage,
  };
  room.phaseLog.push(entry);
  room.slot += 1;
  room.lastActionAt = Date.now();
  return { room, blocked, damage, comboName };
}

module.exports = {
  ZONES,
  SPLITS,
  MAX_SLOTS,
  MAX_ROUNDS,
  WINS_NEEDED,
  HP_CLASSIC,
  HP_HARDCORE,
  INITIATIVE_COST,
  isLestenka,
  isKacheli,
  checkCombo,
  makeRoom,
  applyInitiative,
  resolveRoomSlot,
};
