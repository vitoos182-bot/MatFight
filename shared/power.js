'use strict';

(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./rules.js'));
  } else {
    root.Power = factory(root.Rules);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (Rules) {
  const ZONES = Rules.ZONES;
  const SPLITS = Rules.SPLITS;

  function newStreak() {
    return Rules.newStreak();
  }

  function powerCovered(zone) {
    return zone && zone.length === 2 ? SPLITS[zone] : [zone];
  }

  function checkPowerBlock(attackZone, defenseZone, isUnchained) {
    if (isUnchained) return false;
    const covered = defenseZone && defenseZone.length === 2 ? SPLITS[defenseZone] : [defenseZone];
    return covered.includes(attackZone);
  }

  function powerComboBonus(combo) {
    if (!combo) return 0;
    const map = {
      'Двойка': 10,
      'Лесенка': 20,
      'Тройка': 20,
      'Качели': 25,
      'Молот': 15,
      'Зеркало': 15,
      'Четверка': 40,
      'Хитрая Лесенка': 50,
    };
    if (map[combo.name] != null) return map[combo.name];
    return combo.tier === 'epic' ? 30 : 15;
  }

  function ensureComboStats(state) {
    if (!state.comboStats) state.comboStats = {};
    if (!state.playerCombos || typeof state.playerCombos !== 'object' || Array.isArray(state.playerCombos)) state.playerCombos = {};
    if (!state.aiCombos || typeof state.aiCombos !== 'object' || Array.isArray(state.aiCombos)) state.aiCombos = {};
  }

  function recordComboStats(state, side, combo, bonus, damage) {
    ensureComboStats(state);
    const who = side === 'player' ? 'Ты' : 'AI';
    const comboKey = `${who}: ${combo.name}`;
    if (!state.comboStats[comboKey]) state.comboStats[comboKey] = { count: 0, totalDamage: 0, totalBonus: 0, tier: combo.tier };
    state.comboStats[comboKey].count++;
    state.comboStats[comboKey].totalBonus += bonus;
    state.comboStats[comboKey].totalDamage += damage;
    const combosKey = side === 'player' ? 'playerCombos' : 'aiCombos';
    state[combosKey][combo.name] = (state[combosKey][combo.name] || 0) + 1;
  }

  function getComboForWindow(state, side, currentZone, maxSlots) {
    const limit = maxSlots || 7;
    const items = [];
    const log = state.phaseLog || [];
    for (const e of log) {
      const action = side === 'player' ? e.playerAction : e.aiAction;
      if (!action || action === '—') continue;
      const isDefense = side === 'player'
        ? (e.playerActionType ? e.playerActionType === 'defend' : (e.attacker === 'ai'))
        : (e.aiActionType ? e.aiActionType === 'defend' : (e.attacker === 'player'));
      const blocked = !!e.blocked && (
        (side === 'player' && e.attacker === 'player') ||
        (side === 'ai' && e.attacker === 'ai')
      );
      items.push({ zone: action, isDefense, blocked });
    }
    items.push({ zone: currentZone, isDefense: false, blocked: false });
    const slice = items.slice(-limit);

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
      zones.push(item.zone);
      atkIdxs.push(i);
    }
    const combo = zones.length >= 2 ? Rules.checkCombo(zones) : null;
    if (!combo || !combo.length || atkIdxs.length < combo.length) return null;
    const comboIdxs = atkIdxs.slice(-combo.length);
    const first = comboIdxs[0];
    const last = comboIdxs[comboIdxs.length - 1];
    if (last - first + 1 > limit) return null;
    return combo;
  }

  function powerStrike(state, side, zone, multiplier) {
    const streak = side === 'player' ? state.playerStreak : state.aiStreak;
    streak.length += 1;
    let base = streak.length;
    if (base === 1 && zone === 'К') base = 2;
    let dmg = base;
    streak.zones.push(zone);
    const combo = getComboForWindow(state, side, zone, 7);
    let comboName = '', comboPower = 0, comboMeta = null;
    let comboBonus = 0;
    if (combo) {
      comboBonus = combo.bonus;
      dmg += comboBonus;
      comboName = `${combo.name} +${combo.totalBonus}`;
      comboPower = powerComboBonus(combo);
      comboMeta = { name: combo.name, length: combo.length, icon: combo.icon, totalBonus: combo.totalBonus, bonus: combo.bonus };
    }
    dmg = Math.max(1, Math.round(dmg * (multiplier || 1)));
    if (combo) recordComboStats(state, side, combo, comboBonus, dmg);
    streak.totalDamage += dmg;
    if (side === 'player') {
      state.aiHP = Math.max(0, state.aiHP - dmg);
    } else {
      state.playerHP = Math.max(0, state.playerHP - dmg);
    }
    return { dmg, comboName, comboPower, base, comboMeta, combo };
  }

  function riskMultiplier(nextHit) {
    return nextHit >= 5 ? 3 : 2;
  }

  function powerContraStrike(state, side, zone) {
    const r = powerStrike(state, side, zone, 1);
    if (r.comboPower > 0) powerAddPower(state, side, r.comboPower);
    return r;
  }

  function powerAddPower(state, side, amount) {
    if (side === 'player') state.playerPower = Math.min(100, (state.playerPower || 0) + amount);
    else state.aiPower = Math.min(100, (state.aiPower || 0) + amount);
  }

  function powerCheckActivation(state) {
    const pReady = (state.playerPower || 0) >= 100 && !state.powerUnchained && (state.powerHitsLeft || 0) === 0 && !state.powerRisk;
    const aReady = (state.aiPower || 0) >= 100 && !state.aiPowerUnchained && (state.aiPowerHitsLeft || 0) === 0 && !state.aiPowerRisk;
    if (pReady && aReady) {
      state.playerPower = 50;
      state.aiPower = 50;
      state.resonancePending = true;
      return { resonance: true };
    }
    if (pReady) {
      state.powerUnchained = true;
      state.powerHitsLeft = 2;
      state.powerComboBase = state.playerStreak.totalDamage;
    }
    if (aReady) {
      state.aiPowerUnchained = true;
      state.aiPowerHitsLeft = 2;
      state.aiPowerComboBase = state.aiStreak.totalDamage;
    }
    return { resonance: false };
  }

  function resolvePowerTurn(state, playerAction, aiAction) {
    const pAtk = playerAction.type === 'attack';
    const aAtk = aiAction.type === 'attack';
    const pUnchained = state.powerUnchained || (state.powerHitsLeft || 0) > 0;
    const aiUnchained = state.aiPowerUnchained || (state.aiPowerHitsLeft || 0) > 0;
    const aiMult = (state.aiPowerHitsLeft || 0) > 0 ? 1.5 : 1;
    let pDamage = 0, aDamage = 0, pCombo = '', aCombo = '';
    let pComboMeta = null, aComboMeta = null;
    let pBlocked = false, aBlocked = false;
    let pBase = 0, aBase = 0;

    if (pAtk) {
      if (!aAtk && checkPowerBlock(playerAction.zone, aiAction.zone, pUnchained)) {
        pBlocked = true;
        state.playerStreak = newStreak();
      } else {
        const r = powerStrike(state, 'player', playerAction.zone, 1);
        pDamage = r.dmg; pCombo = r.comboName; pComboMeta = r.comboMeta; pBase = r.base;
        if (r.comboPower > 0) powerAddPower(state, 'player', r.comboPower);
      }
    }

    if (aAtk) {
      if (!pAtk && checkPowerBlock(aiAction.zone, playerAction.zone, aiUnchained)) {
        aBlocked = true;
        state.aiStreak = newStreak();
      } else {
        const r = powerStrike(state, 'ai', aiAction.zone, aiMult);
        aDamage = r.dmg; aCombo = r.comboName; aComboMeta = r.comboMeta; aBase = r.base;
        if (r.comboPower > 0) powerAddPower(state, 'ai', r.comboPower);
      }
      if ((state.aiPowerHitsLeft || 0) > 0) {
        state.aiPowerHitsLeft--;
        if (state.aiPowerHitsLeft <= 0) { state.aiPowerUnchained = false; state.aiPower = 0; }
      }
    }

    const activation = powerCheckActivation(state) || { resonance: false };

    const logEntry = {
      slot: state.slot,
      attacker: pAtk ? 'player' : 'ai',
      playerAction: playerAction.zone,
      aiAction: aiAction.zone,
      playerActionType: playerAction.type,
      aiActionType: aiAction.type,
      blocked: pBlocked || aBlocked,
      damage: pDamage,
      baseDamage: pBase,
      combo: pCombo,
      comboMeta: pComboMeta,
      playerComboMeta: pComboMeta,
      aiComboMeta: aComboMeta,
      aiReasoning: aiAction.reasoning || 'Power ход',
      aiProbs: null,
      aiSplit: !!(aiAction.zone && aiAction.zone.length === 2),
      playerHPAfter: state.playerHP, aiHPAfter: state.aiHP,
      playerStreakAfter: state.playerStreak.length, aiStreakAfter: state.aiStreak.length,
      playerStreakTotalDamage: state.playerStreak.totalDamage, aiStreakTotalDamage: state.aiStreak.totalDamage,
      playerPowerAfter: state.playerPower, aiPowerAfter: state.aiPower,
      playerDamage: pDamage, aiDamage: aDamage,
      playerBaseDamage: pBase, aiBaseDamage: aBase,
      playerCombo: pCombo, aiCombo: aCombo,
      playerBlocked: pBlocked, aiBlocked: aBlocked,
      powerAIBlocked: aBlocked, powerAIDamage: aDamage, powerAICombo: aCombo,
      powerBoth: true,
      resonance: !!activation.resonance,
    };
    return { state, logEntry, pDamage, aDamage, pCombo, aCombo, pBlocked, aBlocked, resonance: !!activation.resonance };
  }

  return {
    ZONES,
    SPLITS,
    newStreak,
    powerCovered,
    checkPowerBlock,
    powerComboBonus,
    powerStrike,
    riskMultiplier,
    powerContraStrike,
    powerAddPower,
    powerCheckActivation,
    resolvePowerTurn,
  };
});
