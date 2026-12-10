'use strict';

// =============================================================================
// Bộ điều khiển săn Zombie lấy thịt thối & tự ăn khi đói (KHÔNG tìm tài nguyên/chế tạo)
// - Chỉ nhắm Zombie trên mặt đất nằm trong hộp 3D 20 x 4 (độ cao) x 20 quanh bot
// - Dùng Micro-A* 3D đi vòng qua cây/tường/hàng rào/vực và kiểm tra an toàn khi lùi/lách ngang
// =============================================================================

const ZOMBIE_TARGETS = new Set([
  'zombie',
  'husk',
  'drowned',
  'zombie_villager',
]);

const GOOD_FOOD_NAMES = new Set([
  'cooked_beef',
  'cooked_porkchop',
  'cooked_mutton',
  'cooked_chicken',
  'cooked_rabbit',
  'cooked_cod',
  'cooked_salmon',
  'bread',
  'baked_potato',
  'golden_carrot',
  'apple',
  'carrot',
  'melon_slice',
  'sweet_berries',
  'cookie',
  'pumpkin_pie',
  'beef',
  'porkchop',
  'mutton',
  'chicken',
]);

const WEAPON_PRIORITY = [
  'netherite_sword',
  'diamond_sword',
  'iron_sword',
  'stone_sword',
  'golden_sword',
  'wooden_sword',
  'netherite_axe',
  'diamond_axe',
  'iron_axe',
  'stone_axe',
  'wooden_axe',
];

// Hộp 3D 20 x 4 x 20 tính từ vị trí bot: X trong [-10, +10], Z trong [-10, +10], Y trong [-2, +2]
const HUNT_HALF_XZ = 10;
const HUNT_HALF_Y = 2;

function randomBetween(min, max) {
  return min + Math.random() * (max - min);
}

function randomInt(min, max) {
  return Math.floor(randomBetween(min, max + 1));
}

function createSurvivalController(bot, deps) {
  const {
    config,
    log,
    isAlive,
    isShuttingDown,
    normalizeAngle,
    probeColumn3D,
    isOpenToSky,
    isDirectionSafeStep,
    findPath3D,
    carveEscapeStep3D,
    triggerShortJump,
    setLookTarget,
  } = deps;

  let asyncTaskBusy = false;
  let nextEatRetryAt = 0;
  let lastAttackAt = 0;
  let nextAttackCooldownMs = 820;
  let combatStrafeDir = 0;
  let combatStrafeUntil = 0;
  let postCombatLootUntil = 0;
  let activeMobId = null;
  let lastStageLogged = '';

  // Bộ nhớ đường đi Micro-A* 3D cho truy đuổi Zombie / nhặt thịt thối
  let chasePath = [];
  let chasePathIdx = 0;
  let chasePathPlanAt = 0;
  let chaseGoalX = 0;
  let chaseGoalZ = 0;

  let steerProgressAt = 0;
  let steerLastX = 0;
  let steerLastZ = 0;
  let lastSteerCarveAt = 0;

  function clearChasePath() {
    chasePath = [];
    chasePathIdx = 0;
  }

  function logStageOnce(stage, message) {
    if (lastStageLogged !== stage) {
      lastStageLogged = stage;
      log('COMBAT', message);
    }
  }

  async function equipBestWeaponIfAvailable() {
    try {
      const items = bot.inventory.items();
      for (let i = 0; i < WEAPON_PRIORITY.length; i++) {
        const found = items.find((it) => it.name === WEAPON_PRIORITY[i]);
        if (found) {
          if (bot.heldItem && bot.heldItem.name === found.name) return true;
          await bot.equip(found, 'hand');
          return true;
        }
      }
    } catch {
      // Không có vũ khí thì dùng tay không bình thường
    }
    return false;
  }

  // ---------------------------------------------------------------------------
  // Lái địa hình 3D bằng quạt tia dự phòng (dùng khi né Creeper hoặc khi không cần A*)
  // ---------------------------------------------------------------------------
  function steerTowardYaw3D(desiredYaw, allowSprint = false, overrideLook = true) {
    if (!bot.entity || !bot.entity.position) return false;
    const pos = bot.entity.position;
    const now = Date.now();
    const currentlyUnderSky = isOpenToSky(bot, pos.x, Math.floor(pos.y + 0.15), pos.z, 20);

    if (steerProgressAt === 0) {
      steerProgressAt = now;
      steerLastX = pos.x;
      steerLastZ = pos.z;
    } else if (now - steerProgressAt >= 2000) {
      const moved = Math.hypot(pos.x - steerLastX, pos.z - steerLastZ);
      steerProgressAt = now;
      steerLastX = pos.x;
      steerLastZ = pos.z;
      if (moved < 0.25 && now - lastSteerCarveAt >= 1600) {
        lastSteerCarveAt = now;
        clearChasePath();
        void carveEscapeStep3D(desiredYaw, 'đập khối vượt vật cản');
        return true;
      }
    }

    const offsetsDeg = [0, 22, -22, 48, -48, 78, -78, 115, -115];
    let best = null;

    for (let i = 0; i < offsetsDeg.length; i++) {
      const yaw = normalizeAngle(desiredYaw + (offsetsDeg[i] * Math.PI) / 180);
      const fx = -Math.sin(yaw);
      const fz = -Math.cos(yaw);
      let simY = Math.floor(pos.y + 0.15);
      let score = -Math.abs(offsetsDeg[i]) * 0.45;
      let firstKind = 'flat';
      let steps = 0;

      for (let s = 0; s < 3; s++) {
        const dist = s === 0 ? 0.9 : s === 1 ? 1.85 : 2.8;
        const tx = pos.x + fx * dist;
        const tz = pos.z + fz * dist;
        const col = probeColumn3D(bot, tx, simY, tz);
        if (s === 0) firstKind = col.kind;

        if (col.kind === 'hazard') {
          score = -1000;
          steps = 0;
          break;
        }
        if (col.kind === 'blocked' || col.kind === 'deep_drop' || col.kind === 'water') {
          if (s === 0) {
            score = -500;
            steps = 0;
          } else {
            score -= (3 - s) * 16;
          }
          break;
        }
        steps++;
        score += 22;

        // Tránh tuyệt đối việc đi vào hang khi đang ở trên mặt đất
        const stepOpenSky = isOpenToSky(bot, tx, col.nextY, tz, 20);
        if (currentlyUnderSky && !stepOpenSky) {
          score -= s === 0 ? 72 : s === 1 ? 50 : 32;
        } else if (!currentlyUnderSky && stepOpenSky) {
          score += 80;
        }

        if (!currentlyUnderSky) {
          if (col.kind === 'step_up') score += 22;
          if (col.kind === 'step_down') score -= 26;
        } else {
          if (col.kind === 'step_up') score -= 3;
          if (col.kind === 'step_down') score -= 7;
        }

        simY = col.nextY;
      }

      if (!best || score > best.score) {
        best = { yaw, score, firstKind, steps };
      }
    }

    if (!best || best.steps === 0) {
      bot.setControlState('forward', false);
      bot.setControlState('sprint', false);
      if (now - lastSteerCarveAt >= 1400) {
        lastSteerCarveAt = now;
        clearChasePath();
        void carveEscapeStep3D(desiredYaw, 'mở đường bậc thang 3D');
        return true;
      }
      return false;
    }

    if (overrideLook) {
      setLookTarget(best.yaw, best.firstKind === 'step_up' ? -0.18 : 0.02);
    }
    const yawErr = Math.abs(normalizeAngle(best.yaw - bot.entity.yaw));

    bot.setControlState('sneak', false);
    bot.setControlState('back', false);
    bot.setControlState('left', false);
    bot.setControlState('right', false);

    if (yawErr > 1.1) {
      setLookTarget(best.yaw, 0);
      bot.setControlState('forward', false);
      bot.setControlState('sprint', false);
      return true;
    }

    bot.setControlState('forward', true);
    bot.setControlState(
      'sprint',
      allowSprint && best.steps >= 3 && best.firstKind === 'flat' && yawErr < 0.35
    );

    if (best.firstKind === 'step_up' && bot.entity.onGround) {
      triggerShortJump(240);
    }
    return true;
  }

  /**
   * Di chuyển thông minh tới điểm đích (Zombie hoặc thịt thối) bằng Micro-A* 3D có bộ đệm:
   * tự đi vòng qua cây, tường, hàng rào, ao nước, hố sâu và cửa hang thay vì húc thẳng mặt vào vật cản.
   */
  function steerTowardPointSmart(targetPos, allowSprint = false, keepAimAtTarget = false) {
    if (!bot.entity || !bot.entity.position || !targetPos) return false;
    const pos = bot.entity.position;
    const now = Date.now();

    // Tính lại Micro-A* nếu chưa có đường, hết điểm, đã quá 950ms, hoặc mục tiêu dịch chuyển > 2.1 block
    const goalMoved = Math.hypot(targetPos.x - chaseGoalX, targetPos.z - chaseGoalZ) > 2.1;
    const needReplan =
      chasePath.length === 0 ||
      chasePathIdx >= chasePath.length ||
      (now - chasePathPlanAt >= 950 && goalMoved) ||
      now - chasePathPlanAt >= 2200;

    if (needReplan) {
      chasePathPlanAt = now;
      chaseGoalX = targetPos.x;
      chaseGoalZ = targetPos.z;
      const plan = findPath3D(bot, pos, targetPos, {
        avoidCaves: true,
        maxNodes: 95,
        maxRange: 14,
        goalRadius: 1.5,
      });
      if (plan.waypoints.length > 0) {
        chasePath = plan.waypoints;
        chasePathIdx = 0;
      } else {
        clearChasePath();
      }
    }

    while (chasePathIdx < chasePath.length) {
      const wp = chasePath[chasePathIdx];
      if (Math.hypot(wp.x - pos.x, wp.z - pos.z) <= 0.85 && Math.abs(wp.y - pos.y) <= 1.3) {
        chasePathIdx++;
      } else {
        break;
      }
    }

    if (chasePathIdx < chasePath.length) {
      const wp = chasePath[chasePathIdx];
      const dx = wp.x - pos.x;
      const dz = wp.z - pos.z;
      const moveYaw = Math.atan2(-dx, -dz);

      const nearSafe = isDirectionSafeStep(bot, pos, moveYaw, 0.75, true);
      const midSafe = isDirectionSafeStep(bot, pos, moveYaw, 1.15, true);

      if (nearSafe.safe) {
        if (!keepAimAtTarget) {
          setLookTarget(moveYaw, nearSafe.kind === 'step_up' ? -0.18 : 0.02);
        } else if (Math.abs(normalizeAngle(moveYaw - bot.entity.yaw)) > 0.75) {
          // Đang vòng qua vật cản -> quay đầu nhìn hướng đi một chút cho tự nhiên
          setLookTarget(moveYaw, nearSafe.kind === 'step_up' ? -0.16 : 0);
        }

        const yawErr = Math.abs(normalizeAngle(moveYaw - bot.entity.yaw));
        bot.setControlState('sneak', false);
        bot.setControlState('back', false);
        bot.setControlState('left', false);
        bot.setControlState('right', false);

        if (yawErr > 1.05) {
          setLookTarget(moveYaw, 0);
          bot.setControlState('forward', false);
          bot.setControlState('sprint', false);
          return true;
        }

        bot.setControlState('forward', true);
        bot.setControlState(
          'sprint',
          allowSprint && nearSafe.kind === 'flat' && midSafe.safe && midSafe.kind === 'flat' && yawErr < 0.35
        );

        const needJump =
          nearSafe.kind === 'step_up' ||
          (midSafe.safe && midSafe.kind === 'step_up') ||
          (wp.y > pos.y + 0.45 && Math.hypot(dx, dz) < 1.3);

        if (needJump && bot.entity.onGround) {
          triggerShortJump(240);
        }
        return true;
      }

      // Lối A* bị chắn đột ngột -> xóa đường để lần sau lập lại và dùng quạt 3D dự phòng
      clearChasePath();
    }

    const dx = targetPos.x - pos.x;
    const dz = targetPos.z - pos.z;
    return steerTowardYaw3D(Math.atan2(-dx, -dz), allowSprint, !keepAimAtTarget);
  }

  // ---------------------------------------------------------------------------
  // 1. Tự động ăn khi đói (ưu tiên đồ ăn ngon nếu sẵn có, chủ yếu ăn thịt thối)
  // ---------------------------------------------------------------------------
  function findEdibleFood() {
    try {
      const items = bot.inventory.items();
      const foodLevel = typeof bot.food === 'number' ? bot.food : 20;
      const healthLevel = typeof bot.health === 'number' ? bot.health : 20;

      if (foodLevel <= 16) {
        const goodFood = items.find((i) => GOOD_FOOD_NAMES.has(i.name));
        if (goodFood) return goodFood;
      }

      if (foodLevel <= 14 || (healthLevel <= 14 && foodLevel < 18)) {
        const rotten = items.find((i) => i.name === 'rotten_flesh');
        if (rotten) return rotten;
      }
    } catch {
      // ignore
    }
    return null;
  }

  async function tryAutoEat() {
    const foodItem = findEdibleFood();
    if (!foodItem) return false;
    if (Date.now() < nextEatRetryAt) return false;

    asyncTaskBusy = true;
    clearChasePath();
    try {
      bot.clearControlStates();
      await bot.equip(foodItem, 'hand');
      log('FOOD', `Đói (${bot.food}/20) — đang ăn ${foodItem.name}...`);
      await bot.consume();
      log('FOOD', `Đã ăn xong ${foodItem.name} (độ no: ${bot.food}/20).`);
      nextEatRetryAt = Date.now() + 2500;
      return true;
    } catch {
      nextEatRetryAt = Date.now() + 4000;
      return false;
    } finally {
      asyncTaskBusy = false;
    }
  }

  // ---------------------------------------------------------------------------
  // 2. Nhặt thịt thối rơi trên mặt đất sau khi giết Zombie
  // ---------------------------------------------------------------------------
  function findNearbySurfaceDrop(maxDist = 6.5) {
    if (!bot.entity || !bot.entity.position) return null;
    const pos = bot.entity.position;
    try {
      return bot.nearestEntity((e) => {
        if (!e || !e.position) return false;
        const isItem = e.name === 'item' || e.type === 'object' || e.displayName === 'Item';
        if (!isItem || e.name === 'experience_orb') return false;
        const dist = e.position.distanceTo(pos);
        const dy = Math.abs(e.position.y - pos.y);
        if (dist > maxDist || dy > HUNT_HALF_Y) return false;
        return isOpenToSky(bot, e.position.x, Math.floor(e.position.y + 0.15), e.position.z, 20);
      });
    } catch {
      return null;
    }
  }

  // ---------------------------------------------------------------------------
  // 3. Chỉ săn Zombie trên mặt đất nằm trong hộp 20 x 4 (độ cao) x 20
  // ---------------------------------------------------------------------------
  function findNearbyCreeper(maxDist = 5.5) {
    if (!bot.entity || !bot.entity.position) return null;
    try {
      return bot.nearestEntity((e) => {
        if (!e || !e.position || e.name !== 'creeper') return false;
        return e.position.distanceTo(bot.entity.position) <= maxDist;
      });
    } catch {
      return null;
    }
  }

  function findZombieInSurfaceBox() {
    if (!config.enableMobCombat || !bot.entity || !bot.entity.position) return null;

    const pos = bot.entity.position;
    let bestZombie = null;
    let bestScore = -999;

    for (const id of Object.keys(bot.entities)) {
      const e = bot.entities[id];
      if (!e || e === bot.entity || !e.position || !e.name) continue;
      if (!ZOMBIE_TARGETS.has(e.name)) continue;

      const dx = Math.abs(e.position.x - pos.x);
      const dz = Math.abs(e.position.z - pos.z);
      const dy = Math.abs(e.position.y - pos.y);

      // Ràng buộc cứng hộp 20 x 4 (độ cao) x 20 quanh bot
      if (dx > HUNT_HALF_XZ || dz > HUNT_HALF_XZ || dy > HUNT_HALF_Y) continue;

      // Ràng buộc cứng: Zombie phải ở trên mặt đất (thoáng trời, không chui hang đuổi theo)
      if (!isOpenToSky(bot, e.position.x, Math.floor(e.position.y + 0.15), e.position.z, 20)) {
        continue;
      }

      const dist = Math.hypot(dx, dz);
      let score = 30 - dist * 2;
      if (activeMobId !== null && e.id === activeMobId) {
        score += 10;
      }

      if (score > bestScore) {
        bestScore = score;
        bestZombie = e;
      }
    }

    return bestZombie;
  }

  function handleZombieCombatTick() {
    if (!config.enableMobCombat || !bot.entity || !bot.entity.position) return false;
    const pos = bot.entity.position;
    const now = Date.now();

    // Lùi tránh Creeper an toàn trên mặt đất nếu có Creeper tiến sát
    const creeper = findNearbyCreeper(5.8);
    if (creeper && creeper.position) {
      const dx = pos.x - creeper.position.x;
      const dz = pos.z - creeper.position.z;
      clearChasePath();
      logStageOnce('FLEE_CREEPER', 'Có Creeper gần — lùi ra khoảng cách an toàn.');
      steerTowardYaw3D(Math.atan2(-dx, -dz), true, true);
      return true;
    }

    const zombie = findZombieInSurfaceBox();
    if (!zombie || !zombie.position) {
      if (activeMobId !== null) {
        activeMobId = null;
        clearChasePath();
        postCombatLootUntil = now + 3800;
        bot.setControlState('left', false);
        bot.setControlState('right', false);
        bot.setControlState('back', false);
      }

      if (now < postCombatLootUntil) {
        const drop = findNearbySurfaceDrop(6.5);
        if (drop && drop.position) {
          logStageOnce('LOOT_FLESH', 'Đang nhặt thịt thối rơi trên mặt đất...');
          steerTowardPointSmart(drop.position, false, false);
          return true;
        }
      }
      return false;
    }

    if (activeMobId !== zombie.id) {
      activeMobId = zombie.id;
      clearChasePath();
      log(
        'COMBAT',
        `Phát hiện ${zombie.name} trên mặt đất trong vùng 20x4x20 (cách ${zombie.position.distanceTo(pos).toFixed(1)} block) — tiến tới đánh lấy thịt thối.`
      );
      equipBestWeaponIfAvailable().catch(() => {});
    }

    const dx = zombie.position.x - pos.x;
    const dz = zombie.position.z - pos.z;
    const dy = zombie.position.y + (zombie.height || 1.8) * 0.62 - (pos.y + 1.62);
    const dist = Math.hypot(dx, dz);

    // Ngắm hơi lệch nhẹ tự nhiên, xoay đầu mượt (không khóa tâm như máy)
    const aimYaw = normalizeAngle(Math.atan2(-dx, -dz) + randomBetween(-0.085, 0.085));
    const aimPitch = Math.max(
      -0.9,
      Math.min(0.9, Math.atan2(dy, Math.max(0.4, dist)) + randomBetween(-0.06, 0.06))
    );
    setLookTarget(aimYaw, aimPitch);

    // Tiếp cận Zombie bằng Micro-A* 3D (đi vòng cây/đá/hàng rào) và giữ vị trí an toàn khi giao chiến
    if (dist > 3.0) {
      bot.setControlState('back', false);
      bot.setControlState('left', false);
      bot.setControlState('right', false);
      steerTowardPointSmart(zombie.position, false, true);
    } else if (dist < 1.7) {
      bot.setControlState('forward', false);
      bot.setControlState('sprint', false);
      clearChasePath();

      // Kiểm tra an toàn phía sau trước khi lùi để không bao giờ tự tụt xuống vực/lava/hang!
      const backYaw = normalizeAngle(bot.entity.yaw + Math.PI);
      const backSafe = isDirectionSafeStep(bot, pos, backYaw, 0.9, true).safe;
      if (backSafe) {
        bot.setControlState('back', true);
        bot.setControlState('left', false);
        bot.setControlState('right', false);
      } else {
        bot.setControlState('back', false);
        // Phía sau là vực/hang/tường -> lách ngang sang bên an toàn
        const leftYaw = normalizeAngle(bot.entity.yaw + Math.PI / 2);
        const rightYaw = normalizeAngle(bot.entity.yaw - Math.PI / 2);
        const leftSafe = isDirectionSafeStep(bot, pos, leftYaw, 0.9, true).safe;
        const rightSafe = isDirectionSafeStep(bot, pos, rightYaw, 0.9, true).safe;
        bot.setControlState('left', leftSafe && !rightSafe ? true : leftSafe && combatStrafeDir <= 0);
        bot.setControlState('right', rightSafe && !leftSafe ? true : rightSafe && combatStrafeDir > 0);
      }
    } else {
      bot.setControlState('forward', false);
      bot.setControlState('back', false);
      bot.setControlState('sprint', false);
      clearChasePath();

      if (now > combatStrafeUntil) {
        const roll = Math.random();
        combatStrafeDir = roll < 0.3 ? -1 : roll < 0.6 ? 1 : 0;
        combatStrafeUntil = now + randomInt(450, 950);
      }

      // Chỉ lách ngang nếu bên đó có mặt đất thoáng trời an toàn
      let finalStrafe = combatStrafeDir;
      if (finalStrafe === -1) {
        const leftYaw = normalizeAngle(bot.entity.yaw + Math.PI / 2);
        if (!isDirectionSafeStep(bot, pos, leftYaw, 0.9, true).safe) finalStrafe = 0;
      } else if (finalStrafe === 1) {
        const rightYaw = normalizeAngle(bot.entity.yaw - Math.PI / 2);
        if (!isDirectionSafeStep(bot, pos, rightYaw, 0.9, true).safe) finalStrafe = 0;
      }

      bot.setControlState('left', finalStrafe === -1);
      bot.setControlState('right', finalStrafe === 1);
    }

    // Nhịp đánh tự nhiên (680ms - 1080ms), có tỷ lệ khựng/trượt nhẹ cho giống người
    const yawErr = Math.abs(normalizeAngle(aimYaw - bot.entity.yaw));
    if (dist <= 3.15 && yawErr < 0.45 && now - lastAttackAt >= nextAttackCooldownMs) {
      lastAttackAt = now;
      nextAttackCooldownMs = randomInt(680, 1080);

      if (Math.random() < 0.14) {
        try {
          bot.swingArm('right');
        } catch {
          // ignore
        }
      } else {
        try {
          bot.attack(zombie);
        } catch {
          // ignore
        }
        if (bot.entity.onGround && Math.random() < 0.12) {
          triggerShortJump(200);
        }
      }
    }

    return true;
  }

  function tick() {
    if (!isAlive() || isShuttingDown() || !bot.entity || !bot.entity.position) return false;
    if (asyncTaskBusy) return true;

    const now = Date.now();

    // Ưu tiên 1: Tự ăn thịt thối / thức ăn khi đói
    if (findEdibleFood() && now >= nextEatRetryAt) {
      void tryAutoEat();
      return true;
    }

    // Ưu tiên 2: Săn Zombie trên mặt đất trong vùng 20 x 4 x 20 & nhặt thịt thối
    if (handleZombieCombatTick()) {
      return true;
    }

    return false;
  }

  function resetOnSpawn() {
    asyncTaskBusy = false;
    activeMobId = null;
    lastStageLogged = '';
    steerProgressAt = 0;
    clearChasePath();
  }

  function stop() {
    asyncTaskBusy = false;
    activeMobId = null;
    clearChasePath();
  }

  return {
    tick,
    resetOnSpawn,
    stop,
    isBusy: () => asyncTaskBusy || activeMobId !== null,
  };
}

module.exports = { createSurvivalController };
