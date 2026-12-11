'use strict';

const {
  normalizeAngle,
  getBlockSafe,
  isHazardBlock,
  isWaterBlock,
  isTallObstacle,
  isPassableBlock,
  isSolidBlock,
  isOpenToSky,
  isCaveMouthTrap,
  probeColumn3D,
} = require('./navigation3d');

// =============================================================================
// Bộ lập lịch di chuyển có mục đích (Goal Director) — chống đi lang thang vô định
// 3 nhóm mục tiêu tự nhiên:
//   1. vantage        : Lên điểm cao thoáng trời để quan sát xung quanh
//   2. poi            : Ghé thăm khu vực gần đuốc, nhà, bàn chế tạo, lò, rương
//   3. observe_entity : Tiến lại khoảng cách lịch sự quan sát người chơi / động vật
// =============================================================================

const POI_KEYWORDS = [
  'torch',
  'lantern',
  'campfire',
  'crafting_table',
  'chest',
  'barrel',
  'furnace',
  'smoker',
  'blast_furnace',
  'bed',
  'door',
  'fence_gate',
  'hay_block',
  'bell',
  'composter',
];

const FRIENDLY_ANIMALS = new Set([
  'cow',
  'sheep',
  'pig',
  'chicken',
  'horse',
  'donkey',
  'mule',
  'llama',
  'wolf',
  'cat',
  'fox',
  'rabbit',
  'villager',
  'iron_golem',
  'mooshroom',
  'goat',
  'camel',
]);

function randomBetween(min, max) {
  return min + Math.random() * (max - min);
}

function randomInt(min, max) {
  return Math.floor(randomBetween(min, max + 1));
}

function isPoiBlockName(name) {
  if (!name) return false;
  for (let i = 0; i < POI_KEYWORDS.length; i++) {
    if (name.includes(POI_KEYWORDS[i])) return true;
  }
  return false;
}

/**
 * Tìm một ô đứng an toàn thoáng trời quanh một điểm mốc (cách 2..4 block).
 */
function findSafeStandSpotNear(bot, anchorX, anchorY, anchorZ, minDist = 2, maxDist = 4) {
  let best = null;
  for (let dx = -maxDist; dx <= maxDist; dx++) {
    for (let dz = -maxDist; dz <= maxDist; dz++) {
      const dist = Math.hypot(dx, dz);
      if (dist < minDist || dist > maxDist) continue;
      const tx = Math.floor(anchorX + dx);
      const tz = Math.floor(anchorZ + dz);

      for (let dy = 2; dy >= -2; dy--) {
        const y = Math.floor(anchorY + dy);
        const below = getBlockSafe(bot, tx, y - 1, tz);
        const feet = getBlockSafe(bot, tx, y, tz);
        const head = getBlockSafe(bot, tx, y + 1, tz);

        if (
          isSolidBlock(below) &&
          !isHazardBlock(below) &&
          !isWaterBlock(below) &&
          isPassableBlock(feet) &&
          isPassableBlock(head) &&
          !isTallObstacle(feet) &&
          isOpenToSky(bot, tx, y, tz, 18) &&
          !isCaveMouthTrap(bot, tx, y, tz)
        ) {
          const score = 20 - Math.abs(dist - 2.8) * 3 - Math.abs(dy) * 2;
          if (!best || score > best.score) {
            best = { x: tx + 0.5, y, z: tz + 0.5, score };
          }
          break;
        }
      }
    }
  }
  return best;
}

function createGoalEngine(bot, deps) {
  const { log, countRecentVisits, setLookTarget } = deps;

  let activeGoal = null;
  let lastGoalType = '';
  // Bộ nhớ cooldown mục tiêu (tối đa 40 mục, <2KB RAM) tránh ghé lại 1 chỗ liên tục
  const recentGoalCooldowns = new Map();

  function pruneCooldowns(now) {
    if (recentGoalCooldowns.size <= 40) return;
    for (const [k, exp] of recentGoalCooldowns.entries()) {
      if (exp <= now) recentGoalCooldowns.delete(k);
    }
    while (recentGoalCooldowns.size > 40) {
      const firstKey = recentGoalCooldowns.keys().next().value;
      if (firstKey === undefined) break;
      recentGoalCooldowns.delete(firstKey);
    }
  }

  function isGoalOnCooldown(key, now) {
    const exp = recentGoalCooldowns.get(key);
    return typeof exp === 'number' && exp > now;
  }

  function markGoalCooldown(key, durationMs, now) {
    recentGoalCooldowns.set(key, now + durationMs);
    pruneCooldowns(now);
  }

  // ---------------------------------------------------------------------------
  // 1. Tìm điểm cao thoáng trời (Vantage Point) để lên quan sát xung quanh
  // ---------------------------------------------------------------------------
  function findVantageGoal(pos, homePos, orbitSign, now) {
    const baseY = Math.floor(pos.y + 0.15);
    let best = null;

    for (let i = 0; i < 16; i++) {
      const angle = (i * Math.PI * 2) / 16 + randomBetween(-0.2, 0.2);
      const dist = randomBetween(8, 15);
      const tx = Math.floor(pos.x - Math.sin(angle) * dist);
      const tz = Math.floor(pos.z - Math.cos(angle) * dist);

      const zoneKey = `vantage:${Math.floor(tx / 4)},${Math.floor(tz / 4)}`;
      if (isGoalOnCooldown(zoneKey, now)) continue;

      let surfaceY = null;
      for (let dy = 5; dy >= -2; dy--) {
        const y = baseY + dy;
        const below = getBlockSafe(bot, tx, y - 1, tz);
        const feet = getBlockSafe(bot, tx, y, tz);
        const head = getBlockSafe(bot, tx, y + 1, tz);
        if (
          isSolidBlock(below) &&
          !isHazardBlock(below) &&
          !isWaterBlock(below) &&
          isPassableBlock(feet) &&
          isPassableBlock(head) &&
          !isTallObstacle(feet)
        ) {
          surfaceY = y;
          break;
        }
      }

      if (surfaceY === null) continue;
      if (!isOpenToSky(bot, tx, surfaceY, tz, 20)) continue;
      if (isCaveMouthTrap(bot, tx, surfaceY, tz)) continue;

      // Đảm bảo không sát vực sâu hoặc lava và đo độ thoáng tầm nhìn xung quanh
      let safe = true;
      let openHorizon = 0;
      const dirs = [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ];
      for (let d = 0; d < dirs.length; d++) {
        const col = probeColumn3D(bot, tx + dirs[d][0], surfaceY, tz + dirs[d][1]);
        if (col.kind === 'hazard' || col.kind === 'deep_drop') {
          safe = false;
          break;
        }
        const farEye = getBlockSafe(bot, tx + dirs[d][0] * 2, surfaceY + 1, tz + dirs[d][1] * 2);
        if (isPassableBlock(farEye)) openHorizon++;
      }
      if (!safe) continue;

      // Ưu tiên điểm cao hơn mặt bằng hiện tại (+1..+4 block) và tầm nhìn thoáng cả 4 hướng
      const elevGain = Math.min(4, surfaceY - baseY);
      let score = 26 + elevGain * 7.5 + openHorizon * 4.5;

      const visits = typeof countRecentVisits === 'function' ? countRecentVisits(tx, tz) : 0;
      score -= visits * 14;

      if (homePos) {
        const curHome = Math.hypot(homePos.x - pos.x, homePos.z - pos.z);
        const nextHome = Math.hypot(homePos.x - tx, homePos.z - tz);
        if (curHome > 24) {
          score += (curHome - nextHome) * 4.5;
        } else if (nextHome > 28) {
          score -= (nextHome - 25) * 4.5;
        } else if (curHome > 5) {
          const angleToHome = Math.atan2(-(homePos.x - pos.x), -(homePos.z - pos.z));
          const tangentYaw = normalizeAngle(angleToHome + orbitSign * (Math.PI / 2));
          const candYaw = Math.atan2(-(tx - pos.x), -(tz - pos.z));
          score += (Math.PI - Math.abs(normalizeAngle(candYaw - tangentYaw))) * 3.5;
        }
      }

      score += randomBetween(-4, 4);

      if (!best || score > best.score) {
        best = {
          type: 'vantage',
          key: zoneKey,
          label: elevGain >= 1 ? `điểm cao thoáng (Y=${surfaceY})` : `bãi quan sát thoáng (Y=${surfaceY})`,
          targetPos: { x: tx + 0.5, y: surfaceY, z: tz + 0.5 },
          focusPos: null,
          entityId: null,
          score,
        };
      }
    }

    return best;
  }

  // ---------------------------------------------------------------------------
  // 2. Tìm điểm mốc quen thuộc (đuốc, đèn, bàn chế tạo, rương, lò, nhà...)
  // ---------------------------------------------------------------------------
  function findPoiGoal(pos, now) {
    if (typeof bot.findBlocks !== 'function') return null;

    let matches = [];
    try {
      matches = bot.findBlocks({
        matching: (blk) => Boolean(blk && isPoiBlockName(blk.name)),
        maxDistance: 15,
        count: 10,
      });
    } catch {
      return null;
    }

    if (!matches || matches.length === 0) return null;

    let best = null;
    for (let i = 0; i < matches.length; i++) {
      const m = matches[i];
      if (Math.abs(m.y - pos.y) > 4) continue;
      const dist = Math.hypot(m.x - pos.x, m.z - pos.z);
      if (dist < 3.5 || dist > 15) continue;

      const poiKey = `poi:${Math.floor(m.x / 3)},${Math.floor(m.z / 3)}`;
      if (isGoalOnCooldown(poiKey, now)) continue;

      if (!isOpenToSky(bot, m.x, m.y, m.z, 18)) continue;

      const standSpot = findSafeStandSpotNear(bot, m.x, m.y, m.z, 2, 4);
      if (!standSpot) continue;

      const blk = getBlockSafe(bot, m.x, m.y, m.z);
      const blkName = blk?.name || 'điểm mốc';
      const score = 38 - dist * 0.8 + randomBetween(-3, 3);

      if (!best || score > best.score) {
        best = {
          type: 'poi',
          key: poiKey,
          label: `khu vực gần ${blkName}`,
          targetPos: { x: standSpot.x, y: standSpot.y, z: standSpot.z },
          focusPos: { x: m.x + 0.5, y: m.y + 0.6, z: m.z + 0.5 },
          entityId: null,
          score,
        };
      }
    }

    return best;
  }

  // ---------------------------------------------------------------------------
  // 3. Tìm người chơi hoặc động vật thân thiện gần đó để lại quan sát lịch sự
  // ---------------------------------------------------------------------------
  function findObserveEntityGoal(pos, now) {
    if (!bot.entities) return null;

    let best = null;
    for (const id of Object.keys(bot.entities)) {
      const e = bot.entities[id];
      if (!e || e === bot.entity || !e.position) continue;

      const isPlayer = e.type === 'player';
      const isFriendly = Boolean(e.name && FRIENDLY_ANIMALS.has(e.name));
      if (!isPlayer && !isFriendly) continue;

      const dist = Math.hypot(e.position.x - pos.x, e.position.z - pos.z);
      const dy = Math.abs(e.position.y - pos.y);
      if (dist < 2.2 || dist > 14 || dy > 4) continue;

      const entKey = `ent:${e.id}`;
      if (isGoalOnCooldown(entKey, now)) continue;

      if (!isOpenToSky(bot, e.position.x, Math.floor(e.position.y + 0.15), e.position.z, 18)) {
        continue;
      }

      // Giữ khoảng cách lịch sự 3.5..5.5 block (không đi sát đẩy vào người chơi/động vật)
      const standSpot = findSafeStandSpotNear(bot, e.position.x, e.position.y, e.position.z, 3.2, 5.2);
      if (!standSpot) continue;

      const score = (isPlayer ? 42 : 34) - dist * 1.1 + randomBetween(-3, 3);
      if (!best || score > best.score) {
        best = {
          type: 'observe_entity',
          key: entKey,
          label: isPlayer ? `người chơi ${e.username || 'gần đó'}` : `động vật ${e.name}`,
          isPlayer,
          targetPos: { x: standSpot.x, y: standSpot.y, z: standSpot.z },
          focusPos: {
            x: e.position.x,
            y: e.position.y + (e.height || 1.5) * 0.7,
            z: e.position.z,
          },
          entityId: e.id,
          score,
        };
      }
    }

    return best;
  }

  /**
   * Chọn mục tiêu có mục đích mới, xoay vòng loại nhiệm vụ để không nhàm chán hay lặp lối.
   */
  function selectNextGoal(pos, homePos, orbitSign, now) {
    const candidates = [];

    const vantage = findVantageGoal(pos, homePos, orbitSign, now);
    if (vantage) candidates.push(vantage);

    const poi = findPoiGoal(pos, now);
    if (poi) candidates.push(poi);

    const ent = findObserveEntityGoal(pos, now);
    if (ent) candidates.push(ent);

    if (candidates.length === 0) return null;

    // Giảm nhẹ điểm của loại nhiệm vụ vừa làm để ưu tiên luân phiên tự nhiên
    for (let i = 0; i < candidates.length; i++) {
      if (candidates[i].type === lastGoalType && candidates.length > 1) {
        candidates[i].score -= 12;
      }
    }

    candidates.sort((a, b) => b.score - a.score);
    const chosen = candidates[0];

    activeGoal = {
      ...chosen,
      state: 'traveling',
      startedAt: now,
      travelDeadline: now + randomInt(11000, 17000),
      inspectUntil: 0,
      nextGlanceAt: 0,
      greetedPlayer: false,
    };

    lastGoalType = chosen.type;
    const cdMs = chosen.type === 'observe_entity' ? 50000 : chosen.type === 'poi' ? 75000 : 45000;
    markGoalCooldown(chosen.key, cdMs, now);

    log('GOAL', `Mục tiêu mới: di chuyển tới ${chosen.label}.`);
    return activeGoal;
  }

  /**
   * Chuyển mục tiêu hiện tại sang pha dừng quan sát tự nhiên tại đích đến.
   */
  function beginInspection(pos, now) {
    if (!activeGoal) return;
    activeGoal.state = 'inspecting';
    activeGoal.inspectUntil =
      now +
      (activeGoal.type === 'vantage'
        ? randomInt(3400, 6200)
        : activeGoal.type === 'poi'
          ? randomInt(2800, 5000)
          : randomInt(2600, 4800));
    activeGoal.nextGlanceAt = now;

    bot.setControlState('forward', false);
    bot.setControlState('sprint', false);
    bot.setControlState('left', false);
    bot.setControlState('right', false);
    bot.setControlState('back', false);

    // Nếu đang quan sát người chơi ở khoảng cách lịch sự -> thỉnh thoảng ngồi chào ngắn như người thật
    if (activeGoal.type === 'observe_entity' && activeGoal.isPlayer && Math.random() < 0.55) {
      activeGoal.greetedPlayer = true;
      bot.setControlState('sneak', true);
      setTimeout(() => {
        try {
          bot.setControlState('sneak', false);
        } catch {
          // ignore
        }
      }, randomInt(420, 820));
    } else if (activeGoal.type === 'poi' && Math.random() < 0.25) {
      bot.setControlState('sneak', true);
    } else {
      bot.setControlState('sneak', false);
    }
  }

  /**
   * Thực thi hành vi dừng quan sát có chủ đích tại đích đến.
   * Trả về true nếu vẫn đang quan sát, false nếu đã hoàn thành nhiệm vụ.
   */
  function tickInspection(pos, now) {
    if (!activeGoal || activeGoal.state !== 'inspecting') return false;

    if (now >= activeGoal.inspectUntil) {
      bot.setControlState('sneak', false);
      activeGoal = null;
      return false;
    }

    bot.setControlState('forward', false);
    bot.setControlState('sprint', false);

    if (activeGoal.type === 'observe_entity' && activeGoal.entityId !== null) {
      const ent = bot.entities?.[activeGoal.entityId];
      if (ent && ent.position && ent.position.distanceTo(pos) <= 14) {
        const dx = ent.position.x - pos.x;
        const dz = ent.position.z - pos.z;
        const dy = ent.position.y + (ent.height || 1.5) * 0.72 - (pos.y + 1.62);
        setLookTarget(Math.atan2(-dx, -dz), Math.atan2(dy, Math.max(0.5, Math.hypot(dx, dz))));
      }
      return true;
    }

    if (now >= activeGoal.nextGlanceAt) {
      if (activeGoal.type === 'poi' && activeGoal.focusPos) {
        const dx = activeGoal.focusPos.x - pos.x;
        const dz = activeGoal.focusPos.z - pos.z;
        const dy = activeGoal.focusPos.y - (pos.y + 1.62);
        const baseYaw = Math.atan2(-dx, -dz);
        const basePitch = Math.atan2(dy, Math.max(0.5, Math.hypot(dx, dz)));
        setLookTarget(
          normalizeAngle(baseYaw + randomBetween(-0.28, 0.28)),
          basePitch + randomBetween(-0.08, 0.08)
        );
      } else {
        // Điểm cao quan sát: quét ánh nhìn rộng theo đường chân trời
        setLookTarget(
          normalizeAngle(bot.entity.yaw + randomBetween(-1.35, 1.35)),
          randomBetween(-0.16, 0.16)
        );
      }
      activeGoal.nextGlanceAt = now + randomInt(1450, 2600);
    }

    return true;
  }

  function clearGoal() {
    activeGoal = null;
  }

  function reset() {
    activeGoal = null;
    lastGoalType = '';
    recentGoalCooldowns.clear();
  }

  return {
    getActiveGoal: () => activeGoal,
    selectNextGoal,
    beginInspection,
    tickInspection,
    clearGoal,
    reset,
  };
}

module.exports = {
  createGoalEngine,
  isPoiBlockName,
  FRIENDLY_ANIMALS,
};
