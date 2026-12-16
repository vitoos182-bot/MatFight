'use strict';

var LS_AI = 'trizone_ai_v1';
var ZONES_AI = ['Г', 'К', 'Н'];

class AIBrain {
  constructor() {
    this.stats = this.empty();
    this.useServer = false;
    this.saveTimer = null;
  }
  empty() {
    return {
      playerAttackSeq: [], playerDefenseSeq: [],
      playerAttackTransitions: {}, playerDefenseTransitions: {},
      playerSplitSlots: [], roundsPlayed: 0, totalSlotsPlayed: 0,
      comboStats: {},
      aiRecentAttempts: [],
      aiConsecutiveBlocks: 0, // НОВОЕ: счётчик блоков подряд
    };
  }
  async load() {
    try {
      const r = await fetch('/api/ai-memory');
      if (!r.ok) throw new Error('no server');
      const data = await r.json();
      this.stats = Object.assign(this.empty(), data || {});
      if (typeof this.stats.aiConsecutiveBlocks !== 'number') this.stats.aiConsecutiveBlocks = 0;
      this.useServer = true;
      return 'server';
    } catch(e) {
      try {
        const s = JSON.parse(localStorage.getItem(LS_AI) || 'null');
        if (s && s.playerAttackSeq) this.stats = Object.assign(this.empty(), s);
      } catch(_) {}
      this.useServer = false;
      return 'local';
    }
  }
  save() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.saveNow(), 300);
  }
  async saveNow() {
    if (this.useServer) {
      try {
        await fetch('/api/ai-memory', {
          method: 'POST', headers: {'Content-Type':'application/json'},
          body: JSON.stringify(this.stats)
        });
        return;
      } catch(e) {}
    }
    try { localStorage.setItem(LS_AI, JSON.stringify(this.stats)); } catch(e) {}
  }
  async reset() {
    this.stats = this.empty();
    if (this.useServer) {
      try { await fetch('/api/ai-memory', {
        method: 'POST', headers: {'Content-Type':'application/json'},
        body: JSON.stringify(this.stats)
      }); } catch(e) {}
    }
    try { localStorage.setItem(LS_AI, JSON.stringify(this.stats)); } catch(e) {}
  }
  recordPlayerAttack(z) {
    const seq = this.stats.playerAttackSeq;
    if (seq.length > 0) {
      const p = seq[seq.length-1];
      const t = this.stats.playerAttackTransitions;
      t[p] = t[p] || {}; t[p][z] = (t[p][z] || 0) + 1;
    }
    seq.push(z);
    this.stats.totalSlotsPlayed++;
    this.save();
  }
  recordPlayerDefense(zOrSplit) {
    const seq = this.stats.playerDefenseSeq;
    if (seq.length > 0) {
      const p = seq[seq.length-1];
      const t = this.stats.playerDefenseTransitions;
      t[p] = t[p] || {}; t[p][zOrSplit] = (t[p][zOrSplit] || 0) + 1;
    }
    seq.push(zOrSplit);
    if (zOrSplit.length > 1) this.stats.playerSplitSlots.push(seq.length);
    this.stats.totalSlotsPlayed++;
    this.save();
  }
  recordRoundComplete() { this.stats.roundsPlayed++; this.stats.aiConsecutiveBlocks = 0; this.save(); }

  recordAIAttempt(zones, nextAttack, blocked) {
    const s = this.stats;
    if (!s.aiRecentAttempts) s.aiRecentAttempts = [];
    
    if (blocked) {
      // Бот получает блок
      s.aiConsecutiveBlocks = (s.aiConsecutiveBlocks || 0) + 1;
      if (!zones || zones.length < 2) { this.save(); return; }
      const prev = zones[zones.length-2];
      const last = zones[zones.length-1];
      s.aiRecentAttempts.push({ key: `${prev}${last}→${nextAttack}`, ts: Date.now() });
      if (s.aiRecentAttempts.length > 40) s.aiRecentAttempts = s.aiRecentAttempts.slice(-40);
    } else {
      if (s.aiConsecutiveBlocks > 0) {
        s.aiConsecutiveBlocks--; 
      }
    }
    this.save();
  }

  predictPlayerAttack() {
    const seq = this.stats.playerAttackSeq;
    if (seq.length < 2) return { ranked: ZONES_AI.slice(), probs: [.33,.33,.33], reason: 'мало данных' };
    const last = seq[seq.length-1];
    const scores = { 'Г': .33, 'К': .33, 'Н': .33 };
    const reasons = [];
    const tr = this.stats.playerAttackTransitions[last];
    if (tr) {
      const tot = Object.values(tr).reduce((a,b)=>a+b,0);
      if (tot >= 2) for (const z of ZONES_AI) {
        const p = (tr[z]||0)/tot;
        if (p > .4) { scores[z] = Math.max(scores[z], p); reasons.push(`после ${last} часто ${z} (${tr[z]}/${tot})`); }
      }
    }
    if (seq.length >= 2) {
      const a = seq[seq.length-2], b = seq[seq.length-1];
      if (a!==b) {
        const third = ZONES_AI.find(z => z !== a && z !== b);
        const w = (b === 'К') ? 0.35 : 0.20;
        scores[third] += w;
        reasons.push((b === 'К' ? 'подозрение Лесенка' : 'подозрение серия') + ` → ${third}`);
      }
    }
    const same = seq.slice(1).filter((z,i)=>z===seq[i]).length;
    if (same/Math.max(1,seq.length-1) > .35) { scores[last] += .15; reasons.push(`склонность к повторам ${last}`); }
    for (const z of ZONES_AI) scores[z] = Math.max(0, scores[z]);
    const t = scores['Г']+scores['К']+scores['Н'] || 1;
    for (const z of ZONES_AI) scores[z] /= t;
    const ranked = ZONES_AI.slice().sort((a,b)=>scores[b]-scores[a]);
    return { ranked, probs: ranked.map(z=>scores[z]), reason: reasons.length?reasons.join(' | '):'нет явного паттерна' };
  }

  predictPlayerDefense() {
    const seq = this.stats.playerDefenseSeq;
    if (seq.length < 2) return { ranked: ZONES_AI.slice(), probs: [.33,.33,.33], reason: 'мало данных' };
    const last = seq[seq.length-1];
    const lastZone = last.length > 1 ? null : last;
    const scores = { 'Г': .33, 'К': .33, 'Н': .33 };
    const reasons = [];
    if (lastZone) {
      const tr = this.stats.playerDefenseTransitions[lastZone];
      if (tr) {
        const tot = Object.values(tr).reduce((a,b)=>a+b,0);
        if (tot >= 2) for (const z of ZONES_AI) {
          const p = (tr[z]||0)/tot;
          if (p > .35) { scores[z] = Math.max(scores[z], p); reasons.push(`после защиты ${lastZone} часто ${z}`); }
        }
      }
    }
    const emp = this.recentDefenseCounts(10);
    for (const z of ZONES_AI) scores[z] = scores[z] * 0.5 + emp[z] * 0.5;
    for (const z of ZONES_AI) scores[z] = Math.max(0, scores[z]);
    const t = scores['Г']+scores['К']+scores['Н'] || 1;
    for (const z of ZONES_AI) scores[z] /= t;
    const ranked = ZONES_AI.slice().sort((a,b)=>scores[b]-scores[a]);
    return { ranked, probs: ranked.map(z=>scores[z]), reason: reasons.length?reasons.join(' | '):'нет явного паттерна' };
  }

  recentDefenseCounts(n) {
    const recent = this.stats.playerDefenseSeq.slice(-n);
    const counts = { 'Г': 0.001, 'К': 0.001, 'Н': 0.001 };
    for (const d of recent) {
      if (d.length === 1) counts[d]++;
      else for (const z of d.split('')) counts[z] += 0.5;
    }
    for (const z of ZONES_AI) counts[z] = Math.max(0, counts[z]);
    const t = counts['Г'] + counts['К'] + counts['Н'] || 1;
    for (const z of ZONES_AI) counts[z] /= t;
    return counts;
  }

  detectComboIntent(playerZones) {
    const n = playerZones.length;
    if (n === 0) return { nextZones: [], weights: {}, strong: false };
    const last = playerZones[n-1];
    const prev = n >= 2 ? playerZones[n-2] : null;
    const prev2 = n >= 3 ? playerZones[n-3] : null;
    const weights = {};
    const add = (z, w) => { if (z) weights[z] = (weights[z] || 0) + w; };

    if (prev === 'Г' && last === 'К') add('Н', 0.60);
    if (prev === 'Н' && last === 'К') add('Г', 0.60);
    if (prev && prev !== last && prev !== 'К' && last !== 'К') {
      const third = ZONES_AI.find(z => z !== prev && z !== last);
      add(third, 0.40);
    }
    if (prev === 'К' && last !== 'К') {
      const third = ZONES_AI.find(z => z !== 'К' && z !== last);
      add(third, 0.35);
    }
    if (prev2 === 'Г' && prev === 'Н' && last === 'Г') add('Н', 0.60);
    if (prev2 === 'Н' && prev === 'Г' && last === 'Н') add('Г', 0.60);
    if (prev === last) {
      add(last, 0.55);
      for (const z of ZONES_AI) if (z !== last) add(z, 0.15);
    }
    if (prev2 === prev && prev === last) {
      add(last, 0.45); // Четверка
      for (const z of ZONES_AI) if (z !== last) add(z, 0.10);
    }
    if (prev2 === 'Г' && prev === 'К' && last === 'Н') { add('Н', 0.40); add('Г', 0.40); }
    if (prev2 === 'Н' && prev === 'К' && last === 'Г') { add('Г', 0.40); add('Н', 0.40); }
    if (prev2 && prev && prev2 === prev && prev !== last) {
      add(last, 0.55); // Молот (X-X-Y -> Y)
      add(prev2, 0.30);
    }
    if (prev2 && prev && prev2 !== prev && prev === last) {
      add(prev2, 0.50); // Зеркало (X-Y-Y -> X)
    }
    delete weights.null;
    delete weights.undefined;
    const nextZones = Object.keys(weights).sort((a,b) => weights[b] - weights[a]);
    return { nextZones, weights, strong: nextZones.length > 0 };
  }

  planCombo(myStreak, pred, gameState) {
    const mode = (gameState && gameState.mode) || 'classic';
    const myZones = (myStreak && myStreak.zones) || [];
    const n = myZones.length;
    const bluff = Math.random() < 0.35;
    const resetPlan = Math.random() < 0.15;
    const recent = (this.stats.aiRecentAttempts || []).slice(-15);
    
    const isRisky = (p, l, nx) => {
      if (p == null || l == null) return false;
      return recent.filter(a => a.key === `${p}${l}→${nx}`).length >= 1;
    };
    const pickFromPaths = (paths) => {
      const safe = paths.filter(p => !p.risky);
      const pool = safe.length > 0 ? safe : paths;
      pool.sort((a, b) => b.bonus - a.bonus);
      if (bluff && pool.length > 1) {
        const pick = pool[1 + Math.floor(Math.random() * (pool.length - 1))];
        return { zone: pick.zone, bonus: pick.bonus, reason: `блеф: ${pick.reason}` };
      }
      return { zone: pool[0].zone, bonus: pool[0].bonus, reason: pool[0].reason };
    };

    if (n === 0) {
      if (mode === 'power') {
        const pick = Math.random() < 0.55 ? 'Г' : 'Н';
        return { zone: pick, bonus: 0.35, reason: `power-старт ${pick} (для серии)` };
      }
      const hpMax = (mode === 'hardcore') ? 200 : (mode === 'power' ? 300 : 100);
      const diffPct = gameState ? ((gameState.playerHP - gameState.aiHP) / hpMax * 100) : 0;
      if (mode === 'hardcore') {
        const pick = Math.random() < 0.5 ? 'Г' : 'Н';
        return { zone: pick, bonus: 0.30, reason: `хардкор: старт ${pick} (длинная серия)` };
      }
      if (diffPct < -15) return { zone: 'К', bonus: 0.25, reason: 'старт К (надёжный poke)' };
      if (diffPct > 15) {
        const pick = Math.random() < 0.5 ? 'Г' : 'Н';
        return { zone: pick, bonus: 0.20, reason: `старт ${pick} (комбо)` };
      }
      const pick = ZONES_AI[Math.floor(Math.random() * 3)];
      return { zone: pick, bonus: 0.15, reason: `старт ${pick}` };
    }

    const last = myZones[n-1];
    const prev = n >= 2 ? myZones[n-2] : null;
    const prev2 = n >= 3 ? myZones[n-3] : null;

    if (n >= 2 && resetPlan) {
      const pick = ZONES_AI[Math.floor(Math.random() * 3)];
      return { zone: pick, bonus: 0.05, reason: `сброс плана: ${pick}` };
    }

    if (n === 2 && prev === last) {
      const others = ZONES_AI.filter(z => z !== last);
      return pickFromPaths([
        { zone: last, bonus: 0.60, reason: `Тройка ${last}`, risky: isRisky(prev, last, last) },
        { zone: others[0], bonus: 0.35, reason: `Смена на ${others[0]}`, risky: isRisky(prev, last, others[0]) },
        { zone: others[1], bonus: 0.35, reason: `Смена на ${others[1]}`, risky: isRisky(prev, last, others[1]) },
      ]);
    }

    if (n === 2 && last === 'К' && (prev === 'Г' || prev === 'Н')) {
      const finish = prev === 'Г' ? 'Н' : 'Г';
      return pickFromPaths([
        { zone: finish, bonus: 0.50, reason: `Лесенка ${prev}→К→${finish}`, risky: isRisky(prev, last, finish) },
        { zone: 'К', bonus: 0.30, reason: `Пара КК`, risky: isRisky(prev, last, 'К') },
        { zone: prev, bonus: 0.25, reason: `откат в ${prev}`, risky: false },
      ]);
    }

    if (n === 2 && prev && prev !== last && last !== 'К') {
      const third = ZONES_AI.find(z => z !== prev && z !== last);
      return pickFromPaths([
        { zone: third, bonus: 0.40, reason: `Серия ${prev}→${last}→${third}`, risky: isRisky(prev, last, third) },
        { zone: last, bonus: 0.30, reason: `пара ${last}${last}`, risky: isRisky(prev, last, last) },
        { zone: prev, bonus: 0.20, reason: `откат в ${prev}`, risky: false },
      ]);
    }

    if (n === 3 && prev2 && prev && prev2 === prev && prev !== last) {
      return pickFromPaths([
        { zone: last, bonus: 0.60, reason: `Молот`, risky: isRisky(prev, last, last) },
        { zone: prev2, bonus: 0.40, reason: `Возврат ${prev2}`, risky: isRisky(prev, last, prev2) },
      ]);
    }

    if (n === 3 && prev === 'К' && (prev2 === 'Г' || prev2 === 'Н') && last !== prev2) {
      const third = ZONES_AI.filter(z => z !== last && z !== prev2)[0];
      return pickFromPaths([
        { zone: last, bonus: 0.50, reason: `Продолжение ${last}${last}`, risky: isRisky(prev, last, last) },
        { zone: prev2, bonus: 0.40, reason: `Возврат ${prev2}`, risky: isRisky(prev, last, prev2) },
        { zone: third, bonus: 0.15, reason: `третья ${third}`, risky: false },
      ]);
    }

    if (n === 3 && prev2 === prev && prev === last) {
      const others = ZONES_AI.filter(z => z !== last);
      return pickFromPaths([
        { zone: last, bonus: 0.60, reason: `Четвёрка ${last}`, risky: isRisky(prev, last, last) },
        { zone: others[0], bonus: 0.20, reason: `уход в ${others[0]}`, risky: isRisky(prev, last, others[0]) },
        { zone: others[1], bonus: 0.20, reason: `уход в ${others[1]}`, risky: isRisky(prev, last, others[1]) },
      ]);
    }

    if (n === 1) {
      if (last === 'Г' || last === 'Н') {
        return pickFromPaths([
          { zone: 'К', bonus: 0.30, reason: `К для Лесенки`, risky: false },
          { zone: last, bonus: 0.25, reason: `пара ${last}${last}`, risky: false },
          { zone: ZONES_AI.filter(z => z !== last && z !== 'К')[0], bonus: 0.15, reason: `другая`, risky: false },
        ]);
      }
      if (last === 'К') {
        return pickFromPaths([
          { zone: 'К', bonus: 0.30, reason: `пара КК`, risky: false },
          { zone: 'Г', bonus: 0.28, reason: `после К в Г`, risky: false },
          { zone: 'Н', bonus: 0.28, reason: `после К в Н`, risky: false },
        ]);
      }
    }

    return { zone: null, bonus: 0, reason: '' };
  }

  chooseDefense(slot, canSplit, playerStreak, gameState) {
    const mode = (gameState && gameState.mode) || 'classic';
    const pred = this.predictPlayerAttack();
    const playerZones = (playerStreak && playerStreak.zones) || [];
    const comboIntent = this.detectComboIntent(playerZones);
    const scores = { 'Г': 0.01, 'К': 0.01, 'Н': 0.01 };
    for (let i = 0; i < pred.ranked.length; i++) scores[pred.ranked[i]] = pred.probs[i];
    const reasons = [pred.reason];
    if (comboIntent.weights) {
      for (const z in comboIntent.weights) {
        scores[z] += comboIntent.weights[z];
        reasons.push(`подозреваю ${z} (${(comboIntent.weights[z]*100).toFixed(0)}%)`);
      }
    }
    if (gameState && gameState.matchAttacks && gameState.matchAttacks.length >= 3) {
      const ma = { 'Г': 0.001, 'К': 0.001, 'Н': 0.001 };
      for (const a of gameState.matchAttacks) ma[a]++;
      for (const z of ZONES_AI) ma[z] = Math.max(0, ma[z]);
      const mt = ma['Г'] + ma['К'] + ma['Н'] || 1;
      for (const z of ZONES_AI) ma[z] /= mt;
      for (const z of ZONES_AI) {
        if (ma[z] > 0.45) { scores[z] += 0.10; reasons.push(`${z} часто атакует в этом матче`); }
      }
    }
    const hpDiff = (gameState ? gameState.aiHP - gameState.playerHP : 0);
    if (playerZones.length >= 2 && hpDiff < 0) reasons.push('игрок в серии и догоняет — жду комбо');

    // Угроза завершения комбо (по всем комбо, через Rules.checkCombo)
    const R = (typeof window !== 'undefined' && window.Rules) ? window.Rules : (typeof Rules !== 'undefined' ? Rules : null);
    let blockedComboName = null;
    if (R && R.checkCombo && playerZones.length >= 1) {
      let best = null;
      for (const z of ZONES_AI) {
        const hypothetical = playerZones.concat([z]);
        const combo = R.checkCombo(hypothetical);
        if (!combo) continue;
        const bonus = (combo.totalBonus || 0) * 0.35;
        scores[z] += bonus;
        if (!best || (combo.totalBonus || 0) > (best.totalBonus || 0) || ((combo.totalBonus || 0) === (best.totalBonus || 0) && (combo.length || 0) > (best.length || 0))) {
          best = { z, name: combo.name, totalBonus: combo.totalBonus, length: combo.length };
        }
      }
      if (best) {
        blockedComboName = best.name;
        reasons.push(`БЛОКИРУЮ комбо ${best.name} → ${best.z}`);
      }
    }
    
    for (const z of ZONES_AI) scores[z] = Math.max(0, scores[z]);
    const t = scores['Г'] + scores['К'] + scores['Н'] || 1;
    for (const z of ZONES_AI) scores[z] /= t;
    
    const ranked = ZONES_AI.slice().sort((a,b) => scores[b] - scores[a]);
    if (canSplit && slot >= 2) {
      const top2 = scores[ranked[0]] + scores[ranked[1]];
      const streakLen = playerZones.length;
      const shouldSplit = (streakLen >= 2) && (top2 > (mode === 'hardcore' ? 0.72 : 0.58));
      if (shouldSplit) {
        const splitKey = ['ГК','ГН','КН'].find(k => k.includes(ranked[0]) && k.includes(ranked[1]));
        if (splitKey) return { move: splitKey, isSplit: true, reasoning: `СПЛИТ ${ranked[0]}+${ranked[1]} (${Math.round(top2*100)}%): ${reasons.join(' | ')}` };
      }
    }
    let choice = ranked[0];
    const roll = Math.random();
    if (roll < 0.05 && ranked[2]) choice = ranked[2];
    else if (roll < 0.25 && ranked[1]) choice = ranked[1];
    const noiseNote = choice !== ranked[0] ? ' [noise]' : '';
    return { move: choice, isSplit: false, probs: { 'Г': scores['Г'], 'К': scores['К'], 'Н': scores['Н'] }, reasoning: `защита ${choice} (${Math.round(scores[choice]*100)}%): ${reasons.join(' | ')}${noiseNote}` };
  }

  chooseAttack(slot, phaseSeq, myStreak, gameState) {
    const mode = (gameState && gameState.mode) || 'classic';
    const hpMax = (mode === 'hardcore') ? 200 : (mode === 'power' ? 300 : 100);
    const pred = this.predictPlayerDefense();
    const emp = this.recentDefenseCounts(10);
    const scores = { 'Г': 0.3, 'К': 0.3, 'Н': 0.3 };
    const reasons = [];
    
    const plan = this.planCombo(myStreak, pred, gameState);
    
    // ФИКС: Если бот в панике (2+ блока подряд), он забывает про комбо и бьёт в самое открытое место
    const isPanic = (this.stats.aiConsecutiveBlocks >= 2);
    if (isPanic) {
      reasons.push('ПАНИКА: меняю тактику');
    } else if (plan.zone) {
      scores[plan.zone] += plan.bonus * 1.4; 
      reasons.push(plan.reason);
    }
    
    if (gameState && gameState.matchDefenses && gameState.matchDefenses.length >= 3) {
      const md = { 'Г': 0.001, 'К': 0.001, 'Н': 0.001 };
      for (const d of gameState.matchDefenses) {
        if (d.length === 1) md[d]++;
        else for (const z of d.split('')) md[z] += 0.5;
      }
      for (const z of ZONES_AI) md[z] = Math.max(0, md[z]);
      const mt = md['Г'] + md['К'] + md['Н'] || 1;
      for (const z of ZONES_AI) md[z] /= mt;
      for (const z of ZONES_AI) {
        const penalty = isPanic ? -1.5 : -0.6; // Если паника - зона почти запрещена
        if (md[z] > 0.30) { scores[z] += penalty; reasons.push(`${z} часто защищается в матче`); }
        else if (md[z] < 0.15) { scores[z] += 0.20; reasons.push(`${z} редко защищается в матче`); }
      }
    }
    for (const z of ZONES_AI) {
      const penalty = isPanic ? -0.70 : -0.30;
      if (emp[z] > 0.35) { scores[z] += penalty; reasons.push(`${z} часто защищается`); }
      if (emp[z] < 0.20) { scores[z] += 0.15; reasons.push(`${z} редко защищается`); }
    }
    const recentOwn = (phaseSeq || []).slice(-2);
    for (const z of ZONES_AI) {
      const cnt = recentOwn.filter(x => x === z).length;
      if (cnt > 0) scores[z] -= 0.35 * cnt;
    }
    
    if (gameState) {
      const diffPct = ((gameState.playerHP - gameState.aiHP) / hpMax * 100);
      if (diffPct > 15) { for (const z of ZONES_AI) scores[z] += 0.05; reasons.push('веду'); }
      else if (diffPct < -15 && plan.zone && !isPanic) { scores[plan.zone] += 0.20; reasons.push('отыгрываюсь'); }
    }
    
    for (const z of ZONES_AI) scores[z] += Math.random() * 0.25;
    for (const z of ZONES_AI) scores[z] = Math.max(0, scores[z]);
    const total = scores['Г'] + scores['К'] + scores['Н'] || 1;
    for (const z of ZONES_AI) scores[z] /= total;
    
    const ranked = ZONES_AI.slice().sort((a,b) => scores[b] - scores[a]);
    const pick = ranked[0];
    
    // В логе показываем, что это был не план, а паника
    let planNote = '';
    if (isPanic) {
      planNote = ` (ПАНИКА: бью в открытую зону ${pick})`;
    } else if (plan.zone && plan.zone !== pick) {
      planNote = ` (план ${plan.zone} → выбрал ${pick})`;
    }
    
    return { move: pick, reasoning: `атакую ${pick}: ${reasons.join(' | ')}${planNote}` };
  }

  choosePowerAction(gameState) {
    const playerStreak = gameState.playerStreak || { zones: [], length: 0 };
    const pn = playerStreak.length;
    const aiStreak = gameState.aiStreak || { zones: [], length: 0 };
    const myPower = gameState.aiPower || 0;

    if (gameState.aiPowerHitsLeft > 0 || myPower >= 100) {
      const pred = this.predictPlayerDefense();
      const plan = this.planCombo(aiStreak, pred, gameState);
      const zone = (plan && plan.zone) || (Math.random() < 0.5 ? 'Г' : 'Н');
      const reason = (plan && plan.reason) || `Старт серии ${zone}`;
      return { type: 'attack', zone, reasoning: `НЕУДЕРЖИМОСТЬ: ${reason}` };
    }

    if (pn >= 1) {
      const R = (typeof window !== 'undefined' && window.Rules) ? window.Rules : (typeof Rules !== 'undefined' ? Rules : null);
      if (R && R.checkCombo) {
        let best = null;
        for (const z of ZONES_AI) {
          const combo = R.checkCombo(playerStreak.zones.concat([z]));
          if (!combo) continue;
          if (!best || (combo.totalBonus || 0) > (best.totalBonus || 0) || ((combo.totalBonus || 0) === (best.totalBonus || 0) && (combo.length || 0) > (best.length || 0))) {
            best = { z, name: combo.name, totalBonus: combo.totalBonus, length: combo.length };
          }
        }
        const chance = best && best.length >= 4 ? 0.75 : 0.60;
        if (best && Math.random() < chance) {
          return { type: 'defend', zone: best.z, reasoning: `БЛОКИРУЮ комбо ${best.name} → ${best.z}` };
        }
      }
    }

    const pred = this.predictPlayerDefense();
    const plan = this.planCombo(aiStreak, pred, gameState);
    if (plan.zone) {
      return { type: 'attack', zone: plan.zone, reasoning: plan.reason };
    }

    if (myPower < 40 && Math.random() < 0.25) {
      return { type: 'defend', zone: ZONES_AI[Math.floor(Math.random() * 3)], reasoning: 'Защита (блок)' };
    }
    const startZone = Math.random() < 0.5 ? 'Г' : 'Н';
    return { type: 'attack', zone: startZone, reasoning: `Старт серии ${startZone}` };
  }
}

window.AIBrain = AIBrain;