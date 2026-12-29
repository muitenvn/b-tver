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
  isDirectionSafeStep,
} = require('./navigation3d');

// =============================================================================
// Bộ lập lịch di chuyển có mục đích (Goal Director) & Tương tác xã hội siêu hiếm
// 3 nhóm mục tiêu tự nhiên:
//   1. vantage        : Lên điểm cao / vùng mới ít ghé để tránh lặp lại 1 chỗ quá nhiều
//   2. poi            : Ghé thăm khu vực gần đuốc, nhà, bàn chế tạo, lò, rương
//   3. observe_entity :
//      - Động vật thân thiện: ghé xem nhẹ nhàng
//      - Người chơi (XÁC SUẤT CỰC THẤP ~7% + hồi chiêu 5–8 phút):
//        Đi tới khoảng cách lịch sự 4.5–6.2 block (KHÔNG nhào vô) -> đứng nhìn & chào nhẹ ->
//        đi lượn 1 vòng nhỏ xung quanh -> chủ động chạy sang khu vực khác!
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

// Câu chat cực ngắn, tự nhiên như người chơi thật (chỉ gửi rất hiếm, tuyệt đối không spam)
const VISIT_GREETING_LINES = [
  'hi',
  'chao nha',
  'hello',
  'dang lam gi the',
  'choi vui nha',
];

const DIRECT_REPLY_GREETING_LINES = [
  'hi',
  'chao ban',
  'hello nha',
  'o day ne',
];

const DIRECT_REPLY_QUESTION_LINES = [
  'dang di dao thoi',
  'kham pha map chut',
  'di loanh quanh choi',
];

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
 * Tìm một ô đứng an toàn thoáng trời quanh một điểm mốc.
 */
function findSafeStandSpotNear(bot, anchorX, anchorY, anchorZ, minDist = 2, maxDist = 4, requireOpenSky = false) {
  let best = null;
  for (let dx = -maxDist; dx <= maxDist; dx++) {
    for (let dz = -maxDist; dz <= maxDist; dz++) {
      const dist = Math.hypot(dx, dz);
      if (dist < minDist || dist > maxDist) continue;
      const tx = Math.floor(anchorX + dx);
      const tz = Math.floor(anchorZ + dz);

      for (let dy = 3; dy >= -3; dy--) {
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
          (!requireOpenSky || isOpenToSky(bot, tx, y, tz, 18)) &&
          !isCaveMouthTrap(bot, tx, y, tz)
        ) {
          const mid = (minDist + maxDist) * 0.5;
          const skyBonus = isOpenToSky(bot, tx, y, tz, 18) ? 4 : 0;
          const score = 20 + skyBonus - Math.abs(dist - mid) * 3 - Math.abs(dy) * 2;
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
  const { log, countRecentVisits, getZonePenalty, shouldMigrateAway, setLookTarget } = deps;

  let activeGoal = null;
  let lastGoalType = '';
  let nextPlayerVisitAllowedAt = Date.now() + randomInt(90000, 180000); // Đợi 1.5-3 phút sau spawn mới có cơ hội ghé người chơi
  let nextCasualChatAllowedAt = Date.now() + randomInt(60000, 120000);
  let preferFarDepart = false;
  let lastDepartFromPos = null;

  const recentGoalCooldowns = new Map();
  const chatReplyCooldownByPlayer = new Map();
  const pendingChatTimers = new Set();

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

  function scheduleSafeCasualChat(playerName, text, delayMs) {
    if (!playerName || !text) return;
    if (typeof playerName !== 'string' || !/^\.?[A-Za-z0-9_]{3,16}$/.test(playerName)) return;
    if (bot?.username && playerName.toLowerCase() === String(bot.username).toLowerCase()) return;
    const cleanText = String(text)
      .replace(/[\r\n\t]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 140);
    if (!cleanText) return;

    const t = setTimeout(() => {
      pendingChatTimers.delete(t);
      try {
        if (bot && typeof bot.chat === 'function' && bot.entity) {
          // Luôn nhắn riêng (/msg), tuyệt đối không bao giờ chat công khai
          bot.chat(`/msg ${playerName} ${cleanText}`);
          if (typeof log === 'function') {
            log('CHAT', `Nhắn riêng cho ${playerName}: "${cleanText}"`);
          }
        }
      } catch {
        // ignore
      }
    }, delayMs);
    pendingChatTimers.add(t);
  }

  /**
   * Trả lời nhẹ nhàng QUA NHẮN RIÊNG (/msg) nếu có người chơi đứng gần (< 7.5 block) chào, nhắc tên bot, hoặc nhắn riêng.
   * Người chơi có thể nhắn công khai, nhưng bot LUÔN trả lời riêng qua /msg.
   * Giới hạn nghiêm ngặt 45s/người & 28-55s toàn cục, chỉ dùng mẫu câu cố định an toàn.
   */
  function handleCasualChatReply(username, message, fromWhisper = false) {
    if (!username || username === bot.username || !message) return false;
    const trimmed = String(message).trim();
    if (!trimmed || trimmed.startsWith('!') || trimmed.startsWith('/') || trimmed.length > 90) {
      return false;
    }

    const now = Date.now();
    if (now < nextCasualChatAllowedAt) return false;
    const lowerUser = username.toLowerCase();
    const prevReply = chatReplyCooldownByPlayer.get(lowerUser) || 0;
    if (now - prevReply < 45000) return false;

    const lowerMsg = trimmed.toLowerCase();
    const botNameLower = String(bot.username || '').toLowerCase();
    const mentionsBot = botNameLower.length >= 3 && lowerMsg.includes(botNameLower);

    // Kiểm tra xem người chơi có đang đứng gần bot (< 7.5 block) không
    let isNearby = false;
    const playerEnt = bot.players?.[username]?.entity;
    if (playerEnt?.position && bot.entity?.position) {
      isNearby = playerEnt.position.distanceTo(bot.entity.position) <= 7.5;
    }

    if (!fromWhisper && !mentionsBot && !isNearby) return false;

    const isGreeting = /\b(hi|hello|helo|chao|alo|yo|hey)\b/i.test(lowerMsg);
    const isQuestion = /\b(lam gi|o dau|di dau|bot|ai vay|sao vay)\b/i.test(lowerMsg) || lowerMsg.includes('?');
    if (!fromWhisper && !isGreeting && !isQuestion && !mentionsBot) return false;

    const pool = isQuestion ? DIRECT_REPLY_QUESTION_LINES : DIRECT_REPLY_GREETING_LINES;
    const reply = pool[randomInt(0, pool.length - 1)];

    chatReplyCooldownByPlayer.set(lowerUser, now);
    nextCasualChatAllowedAt = now + randomInt(28000, 55000);
    // Độ trễ gõ phím tự nhiên 1.4 - 2.6 giây, luôn trả lời riêng qua /msg
    scheduleSafeCasualChat(username, reply, randomInt(1400, 2600));
    return true;
  }

  // ---------------------------------------------------------------------------
  // 1. Tìm điểm cao / vùng mới ít lặp (tự đi xa hơn khi cần rời khu vực cũ hoặc vừa chào người chơi xong)
  // ---------------------------------------------------------------------------
  function findVantageGoal(pos, homePos, orbitSign, now) {
    const baseY = Math.floor(pos.y + 0.15);
    const migrating = preferFarDepart || Boolean(shouldMigrateAway?.(pos.x, pos.z, now));
    const minDist = migrating ? 14 : 10;
    const maxDist = migrating ? 24 : 20;
    let best = null;

    for (let i = 0; i < 20; i++) {
      const angle = (i * Math.PI * 2) / 20 + randomBetween(-0.14, 0.14);
      const dist = randomBetween(minDist, maxDist);
      const tx = Math.floor(pos.x - Math.sin(angle) * dist);
      const tz = Math.floor(pos.z - Math.cos(angle) * dist);

      const zoneKey = `vantage:${Math.floor(tx / 4)},${Math.floor(tz / 4)}`;
      if (isGoalOnCooldown(zoneKey, now)) continue;

      let surfaceY = null;
      for (let dy = 6; dy >= -4; dy--) {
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
      if (isCaveMouthTrap(bot, tx, surfaceY, tz)) continue;
      const openSky = isOpenToSky(bot, tx, surfaceY, tz, 20);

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

      const elevGain = Math.min(4, surfaceY - baseY);
      let score = 26 + (openSky ? 8 : 0) + elevGain * 6 + openHorizon * 4.2;

      const visits = typeof countRecentVisits === 'function' ? countRecentVisits(tx, tz) : 0;
      score -= visits * 14;

      // Hạn chế mềm ở lại 1 khu vực quá nhiều lần (từ areaSensor)
      const zonePen = typeof getZonePenalty === 'function' ? getZonePenalty(tx, tz, now) : 0;
      score -= zonePen * 3.8;

      // Nếu vừa ghé chào người chơi -> ưu tiên chạy ra chỗ khác xa vị trí người chơi đó
      if (preferFarDepart && lastDepartFromPos) {
        const distFromPrev = Math.hypot(tx - lastDepartFromPos.x, tz - lastDepartFromPos.z);
        score += Math.min(22, distFromPrev * 1.2);
      }

      if (homePos) {
        const curHome = Math.hypot(homePos.x - pos.x, homePos.z - pos.z);
        const nextHome = Math.hypot(homePos.x - tx, homePos.z - tz);
        if (curHome > 34) {
          score += (curHome - nextHome) * 4.0;
        } else if (nextHome > 38) {
          score -= (nextHome - 34) * 3.5;
        } else if (curHome > 5) {
          const angleToHome = Math.atan2(-(homePos.x - pos.x), -(homePos.z - pos.z));
          const tangentYaw = normalizeAngle(angleToHome + orbitSign * (Math.PI / 2));
          const candYaw = Math.atan2(-(tx - pos.x), -(tz - pos.z));
          score += (Math.PI - Math.abs(normalizeAngle(candYaw - tangentYaw))) * 3.0;
        }
      }

      score += randomBetween(-4, 4);

      if (!best || score > best.score) {
        best = {
          type: 'vantage',
          key: zoneKey,
          label: migrating
            ? `khu vực mới thoáng (Y=${surfaceY})`
            : elevGain >= 1
              ? `điểm cao thoáng (Y=${surfaceY})`
              : `bãi quan sát thoáng (Y=${surfaceY})`,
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
        maxDistance: 16,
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
      if (dist < 4.0 || dist > 16) continue;

      const poiKey = `poi:${Math.floor(m.x / 3)},${Math.floor(m.z / 3)}`;
      if (isGoalOnCooldown(poiKey, now)) continue;

      const standSpot = findSafeStandSpotNear(bot, m.x, m.y, m.z, 2, 4, false);
      if (!standSpot) continue;

      const blk = getBlockSafe(bot, m.x, m.y, m.z);
      const blkName = blk?.name || 'điểm mốc';
      const zonePen = typeof getZonePenalty === 'function' ? getZonePenalty(m.x, m.z, now) : 0;
      const score = 36 - dist * 0.8 - zonePen * 3.0 + randomBetween(-3, 3);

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
  // 3. Quan sát động vật thân thiện HOẶC ghé thăm người chơi với XÁC SUẤT CỰC THẤP (~7%)
  // ---------------------------------------------------------------------------
  function findRarePlayerVisitGoal(pos, now) {
    if (!bot.entities || now < nextPlayerVisitAllowedAt || preferFarDepart) return null;
    // Xác suất cực thấp (~7%) để bot tuyệt đối không đi tìm/bám người chơi liên tục
    if (Math.random() > 0.07) return null;

    let best = null;
    for (const id of Object.keys(bot.entities)) {
      const e = bot.entities[id];
      if (!e || e === bot.entity || e.type !== 'player' || !e.position) continue;

      const dist = Math.hypot(e.position.x - pos.x, e.position.z - pos.z);
      const dy = Math.abs(e.position.y - pos.y);
      if (dist < 5.0 || dist > 48 || dy > 10) continue;

      const entKey = `player_visit:${e.username || e.id}`;
      if (isGoalOnCooldown(entKey, now)) continue;

      // Đứng cách lịch sự 4.0..5.8 block (không bắt buộc thoáng trời tuyệt đối nên tìm thấy cả trong rừng/mái nhà!)
      const standSpot = findSafeStandSpotNear(bot, e.position.x, e.position.y, e.position.z, 4.0, 5.8, false);
      if (!standSpot) continue;

      const score = 48 - dist * 0.4 + randomBetween(-2, 2);
      if (!best || score > best.score) {
        best = {
          type: 'visit_player',
          key: entKey,
          label: `ghé nhìn ${e.username || 'người chơi'} từ xa`,
          isPlayer: true,
          playerName: e.username || null,
          targetPos: { x: standSpot.x, y: standSpot.y, z: standSpot.z },
          focusPos: {
            x: e.position.x,
            y: e.position.y + 1.45,
            z: e.position.z,
          },
          entityId: e.id,
          score,
        };
      }
    }

    return best;
  }

  function findObserveAnimalGoal(pos, now) {
    if (!bot.entities) return null;

    let best = null;
    for (const id of Object.keys(bot.entities)) {
      const e = bot.entities[id];
      if (!e || e === bot.entity || !e.position || !e.name) continue;
      if (!FRIENDLY_ANIMALS.has(e.name)) continue;

      const dist = Math.hypot(e.position.x - pos.x, e.position.z - pos.z);
      const dy = Math.abs(e.position.y - pos.y);
      if (dist < 2.8 || dist > 22 || dy > 6) continue;

      const entKey = `ent:${e.id}`;
      if (isGoalOnCooldown(entKey, now)) continue;

      const standSpot = findSafeStandSpotNear(bot, e.position.x, e.position.y, e.position.z, 3.0, 5.0, false);
      if (!standSpot) continue;

      const score = 31 - dist * 0.8 + randomBetween(-3, 3);
      if (!best || score > best.score) {
        best = {
          type: 'observe_entity',
          key: entKey,
          label: `động vật ${e.name}`,
          isPlayer: false,
          targetPos: { x: standSpot.x, y: standSpot.y, z: standSpot.z },
          focusPos: {
            x: e.position.x,
            y: e.position.y + (e.height || 1.3) * 0.7,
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
   * Chọn mục tiêu mới.
   */
  function selectNextGoal(pos, homePos, orbitSign, now) {
    const candidates = [];

    const vantage = findVantageGoal(pos, homePos, orbitSign, now);
    if (vantage) candidates.push(vantage);

    if (!preferFarDepart) {
      const poi = findPoiGoal(pos, now);
      if (poi) candidates.push(poi);

      const animal = findObserveAnimalGoal(pos, now);
      if (animal) candidates.push(animal);

      const playerVisit = findRarePlayerVisitGoal(pos, now);
      if (playerVisit) candidates.push(playerVisit);
    }

    if (candidates.length === 0) {
      preferFarDepart = false;
      return null;
    }

    for (let i = 0; i < candidates.length; i++) {
      if (candidates[i].type === lastGoalType && candidates.length > 1) {
        candidates[i].score -= 12;
      }
    }

    candidates.sort((a, b) => b.score - a.score);
    const chosen = candidates[0];

    if (preferFarDepart && chosen.type === 'vantage') {
      preferFarDepart = false;
      lastDepartFromPos = null;
    }

    activeGoal = {
      ...chosen,
      state: 'traveling',
      startedAt: now,
      travelDeadline: now + randomInt(11000, 17000),
      inspectUntil: 0,
      circleUntil: 0,
      circleDir: Math.random() < 0.5 ? -1 : 1,
      nextGlanceAt: 0,
      greetedPlayer: false,
    };

    lastGoalType = chosen.type;
    if (chosen.type === 'visit_player') {
      // Hồi chiêu toàn cục rất dài (5–8 phút) để giữ xác suất ghé người chơi thật sự thấp!
      nextPlayerVisitAllowedAt = now + randomInt(300000, 480000);
      markGoalCooldown(chosen.key, 600000, now);
    } else {
      const cdMs = chosen.type === 'observe_entity' ? 55000 : chosen.type === 'poi' ? 75000 : 45000;
      markGoalCooldown(chosen.key, cdMs, now);
    }

    log('GOAL', `Mục tiêu mới: di chuyển tới ${chosen.label}.`);
    return activeGoal;
  }

  /**
   * Chuyển sang pha quan sát tại đích đến.
   * Với visit_player: đứng nhìn 2.2-3.4s (+ chào cực nhẹ nếu đến lượt) -> lượn 1 vòng nhỏ 2.4-3.8s -> chạy sang chỗ khác!
   */
  function beginInspection(pos, now) {
    if (!activeGoal) return;
    activeGoal.state = 'inspecting';
    activeGoal.nextGlanceAt = now;

    bot.setControlState('forward', false);
    bot.setControlState('sprint', false);
    bot.setControlState('left', false);
    bot.setControlState('right', false);
    bot.setControlState('back', false);

    if (activeGoal.type === 'visit_player') {
      activeGoal.inspectUntil = now + randomInt(1600, 2600);
      activeGoal.circleUntil = activeGoal.inspectUntil + randomInt(900, 1500);
      // Cúi nhẹ 1 cái như gật đầu chào
      if (Math.random() < 0.55) {
        activeGoal.greetedPlayer = true;
        bot.setControlState('sneak', true);
        setTimeout(() => {
          try {
            bot.setControlState('sneak', false);
          } catch {
            // ignore
          }
        }, randomInt(260, 480));
      }
      // Rất hiếm (35% của những lần ghé hiếm hoi, tối thiểu cách nhau 10 phút) mới nhắn riêng 1 câu siêu ngắn
      const targetPlayerName =
        activeGoal.playerName ||
        (activeGoal.entityId !== null ? bot.entities?.[activeGoal.entityId]?.username : null);
      if (targetPlayerName && now >= nextCasualChatAllowedAt && Math.random() < 0.35) {
        nextCasualChatAllowedAt = now + randomInt(600000, 900000);
        const line = VISIT_GREETING_LINES[randomInt(0, VISIT_GREETING_LINES.length - 1)];
        scheduleSafeCasualChat(targetPlayerName, line, randomInt(850, 1750));
      }
      return;
    }

    // Dừng ngắm cực gọn (1.0–2.1s) rồi đi tiếp — không đứng ngơ 5–6 giây nhìn đất!
    activeGoal.inspectUntil =
      now +
      (activeGoal.type === 'vantage'
        ? randomInt(900, 1600)
        : activeGoal.type === 'poi'
          ? randomInt(1200, 2100)
          : randomInt(1100, 1900));

    bot.setControlState('sneak', false);
  }

  /**
   * Thực thi pha đứng nhìn & đi vòng quanh nhẹ (cho visit_player) trước khi chạy sang khu vực khác.
   */
  function tickInspection(pos, now) {
    if (!activeGoal || activeGoal.state !== 'inspecting') return false;

    // 1. Kịch bản đặc biệt cho ghé nhìn người chơi: nhìn -> đi lượn 1 vòng nhỏ -> rời đi chỗ khác
    if (activeGoal.type === 'visit_player') {
      const ent = activeGoal.entityId !== null ? bot.entities?.[activeGoal.entityId] : null;
      const entPos = ent?.position || activeGoal.focusPos;

      if (now >= activeGoal.circleUntil || !entPos) {
        bot.setControlState('sneak', false);
        bot.setControlState('left', false);
        bot.setControlState('right', false);
        bot.setControlState('forward', false);
        bot.setControlState('back', false);
        // Đánh dấu chạy sang chỗ khác ngay ở mục tiêu kế tiếp!
        preferFarDepart = true;
        lastDepartFromPos = entPos ? { x: entPos.x, z: entPos.z } : { x: pos.x, z: pos.z };
        activeGoal = null;
        return false;
      }

      const dx = entPos.x - pos.x;
      const dz = entPos.z - pos.z;
      const dist = Math.hypot(dx, dz);
      const dy = (ent?.position ? ent.position.y + 1.5 : entPos.y) - (pos.y + 1.62);
      const lookYaw = Math.atan2(-dx, -dz);
      setLookTarget(lookYaw, Math.max(-0.5, Math.min(0.4, Math.atan2(dy, Math.max(0.6, dist)))));

      // Pha 1 & 2: Đứng nhìn ngắn rồi chỉ lách ngang khi thực sự thoáng an toàn (không đâm tường/hố)
      bot.setControlState('sneak', false);
      bot.setControlState('sprint', false);
      if (now < activeGoal.inspectUntil) {
        bot.setControlState('forward', false);
        bot.setControlState('left', false);
        bot.setControlState('right', false);
        if (dist < 3.4) {
          const backYaw = normalizeAngle(bot.entity.yaw + Math.PI);
          bot.setControlState('back', isDirectionSafeStep(bot, pos, backYaw, 0.9, false).safe);
        } else {
          bot.setControlState('back', false);
        }
        return true;
      }

      const sideYaw = normalizeAngle(
        bot.entity.yaw + (activeGoal.circleDir < 0 ? Math.PI / 2 : -Math.PI / 2)
      );
      const sideCheck = isDirectionSafeStep(bot, pos, sideYaw, 0.95, false);
      if (!sideCheck.safe || sideCheck.kind !== 'flat') {
        activeGoal.circleUntil = now;
        bot.setControlState('left', false);
        bot.setControlState('right', false);
        bot.setControlState('back', false);
        bot.setControlState('forward', false);
        return true;
      }
      bot.setControlState('left', activeGoal.circleDir < 0);
      bot.setControlState('right', activeGoal.circleDir > 0);
      bot.setControlState('back', false);
      bot.setControlState('forward', false);
      return true;
    }

    // 2. Các mục tiêu quan sát bình thường (điểm cao, điểm mốc, động vật)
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
        const dy = ent.position.y + (ent.height || 1.3) * 0.72 - (pos.y + 1.62);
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
        setLookTarget(baseYaw, basePitch);
      } else {
        setLookTarget(
          normalizeAngle(bot.entity.yaw + randomBetween(-0.55, 0.55)),
          randomBetween(-0.08, 0.08)
        );
      }
      activeGoal.nextGlanceAt = now + randomInt(900, 1400);
    }

    return true;
  }

  function markGoalUnreachable(goal, now = Date.now()) {
    if (goal && goal.key) {
      markGoalCooldown(goal.key, 60000, now);
    }
    if (activeGoal && (!goal || activeGoal === goal)) {
      activeGoal = null;
    }
  }

  function clearGoal() {
    activeGoal = null;
  }

  function reset() {
    activeGoal = null;
    lastGoalType = '';
    preferFarDepart = false;
    lastDepartFromPos = null;
    recentGoalCooldowns.clear();
    for (const t of pendingChatTimers) {
      clearTimeout(t);
    }
    pendingChatTimers.clear();
  }

  return {
    getActiveGoal: () => activeGoal,
    selectNextGoal,
    beginInspection,
    tickInspection,
    handleCasualChatReply,
    markGoalUnreachable,
    clearGoal,
    reset,
  };
}

module.exports = {
  createGoalEngine,
  isPoiBlockName,
  FRIENDLY_ANIMALS,
};
