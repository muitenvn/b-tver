'use strict';

// =============================================================================
// Bộ điều khiển chiến đấu PvE thông minh & sinh tồn (KHÔNG tìm tài nguyên/chế tạo)
// - Chỉ săn Zombie trên mặt đất trong hộp 3D 20 x 4 (độ cao) x 20 quanh bot
// - Canh đúng hồi chiêu từng loại vũ khí MC 1.9+ (kiếm / rìu / tay không) + jitter người thật
// - Kiểm tra tầm nhìn 3D (không đánh xuyên tường/hàng rào), bỏ qua mục tiêu bị nhốt/không tới được
// - Giữ khoảng cách 2.25-2.95 block, thả diều khi bị 2+ Zombie vây, W-tap đẩy lùi & chí mạng tự nhiên
// - Tự lùi ra khoảng an toàn để ăn khi máu thấp, tự dùng khiên tay phụ nếu sẵn có trong kho đồ
// =============================================================================

const ZOMBIE_TARGETS = new Set([
  'zombie',
  'husk',
  'drowned',
  'zombie_villager',
]);

const IMMEDIATE_DANGER_MOBS = new Set([
  'zombie',
  'husk',
  'drowned',
  'zombie_villager',
  'skeleton',
  'stray',
  'spider',
  'cave_spider',
  'pillager',
  'vindicator',
  'witch',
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
  'trident',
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

/**
 * Thời gian nạp đòn đầy sát thương theo chuẩn Minecraft Java 1.9+ (ms)
 * giúp đánh bằng rìu không bị hụt sát thương và đánh bằng kiếm đúng nhịp tối ưu.
 */
function getWeaponBaseCooldownMs(heldItemName) {
  if (!heldItemName) return 520;
  if (heldItemName.endsWith('_sword')) return 635;
  if (heldItemName === 'netherite_axe' || heldItemName === 'diamond_axe') return 1010;
  if (heldItemName === 'iron_axe') return 1120;
  if (heldItemName.endsWith('_axe')) return 1260;
  if (heldItemName === 'trident') return 920;
  return 540;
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
    getBlockSafe,
    isPassableBlock,
    triggerShortJump,
    setLookTarget,
  } = deps;

  let asyncTaskBusy = false;
  let nextEatRetryAt = 0;
  let lastAttackAt = 0;
  let nextAttackCooldownMs = 740;
  let combatStrafeDir = 0;
  let combatStrafeUntil = 0;
  let postCombatLootUntil = 0;
  let activeMobId = null;
  let targetAcquiredAt = 0;
  let targetFirstSwingAt = 0;
  let targetBestDist = Infinity;
  let lastStageLogged = '';

  // Trạng thái chiến thuật nâng cao: lùi hồi máu, chí mạng tự nhiên, W-tap, khiên tay phụ
  let retreatUntil = 0;
  let pendingCritJumpUntil = 0;
  let wTapUntil = 0;
  let shieldBlockingUntil = 0;
  let shieldCooldownUntil = 0;
  let shieldActive = false;

  // Bỏ qua tạm thời Zombie đứng sau tường/hàng rào không tới được trong 14 giây
  const unreachableTargets = new Map();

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

  function releaseShield() {
    if (!shieldActive) return;
    shieldActive = false;
    shieldBlockingUntil = 0;
    try {
      if (typeof bot.deactivateItem === 'function') {
        bot.deactivateItem();
      }
    } catch {
      // ignore
    }
  }

  function hasShieldInOffhand() {
    try {
      const offhandSlot = bot.inventory?.slots?.[45];
      return Boolean(offhandSlot && offhandSlot.name === 'shield');
    } catch {
      return false;
    }
  }

  async function equipBestGearIfAvailable() {
    try {
      const items = bot.inventory.items();
      // 1. Vũ khí tốt nhất ở tay chính
      for (let i = 0; i < WEAPON_PRIORITY.length; i++) {
        const found = items.find((it) => it.name === WEAPON_PRIORITY[i]);
        if (found) {
          if (!bot.heldItem || bot.heldItem.name !== found.name) {
            await bot.equip(found, 'hand');
          }
          break;
        }
      }
      // 2. Khiên ở tay phụ nếu sẵn có trong kho đồ (không chế tạo)
      if (!hasShieldInOffhand()) {
        const shield = items.find((it) => it.name === 'shield');
        if (shield) {
          await bot.equip(shield, 'off-hand');
        }
      }
    } catch {
      // Không có vũ khí/khiên thì dùng tay không bình thường
    }
  }

  function raiseShieldBriefly(durationMs, now) {
    if (!hasShieldInOffhand() || shieldActive || now < shieldCooldownUntil) return false;
    try {
      if (typeof bot.activateItem === 'function') {
        bot.setControlState('sprint', false);
        bot.activateItem(true); // off-hand shield
        shieldActive = true;
        shieldBlockingUntil = now + durationMs;
        shieldCooldownUntil = now + durationMs + randomInt(900, 1600);
        return true;
      }
    } catch {
      shieldActive = false;
    }
    return false;
  }

  /**
   * Kiểm tra tầm nhìn 3D nhanh (4 điểm mẫu) từ mắt bot tới thân mục tiêu
   * để tuyệt đối không vung kiếm xuyên tường/hàng rào (tránh anti-cheat WallHit).
   */
  function hasLineOfSightToEntity(pos, target) {
    if (!getBlockSafe || !isPassableBlock || !target || !target.position) return true;
    const eyeX = pos.x;
    const eyeY = pos.y + 1.62;
    const eyeZ = pos.z;

    const targetHeight = typeof target.height === 'number' && target.height > 0.3 ? target.height : 1.8;
    const tgtX = target.position.x;
    const tgtY = target.position.y + targetHeight * 0.55;
    const tgtZ = target.position.z;

    const samples = [0.28, 0.5, 0.72, 0.88];
    for (let i = 0; i < samples.length; i++) {
      const t = samples[i];
      const sx = eyeX + (tgtX - eyeX) * t;
      const sy = eyeY + (tgtY - eyeY) * t;
      const sz = eyeZ + (tgtZ - eyeZ) * t;
      const blk = getBlockSafe(bot, sx, sy, sz);
      if (blk && !isPassableBlock(blk)) {
        return false;
      }
    }
    return true;
  }

  function computeNextCooldownMs() {
    const base = getWeaponBaseCooldownMs(bot.heldItem?.name);
    // Thêm độ trễ người thật tự nhiên (+65ms..210ms) để không bao giờ đánh đều như máy
    return base + randomInt(65, 210);
  }

  // ---------------------------------------------------------------------------
  // Lái địa hình 3D bằng quạt tia dự phòng (dùng khi né Creeper, lùi hồi máu hoặc kiting)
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
      allowSprint && !shieldActive && best.steps >= 3 && best.firstKind === 'flat' && yawErr < 0.35
    );

    if (best.firstKind === 'step_up' && bot.entity.onGround) {
      triggerShortJump(240);
    }
    return true;
  }

  /**
   * Di chuyển thông minh tới điểm đích (Zombie hoặc thịt thối) bằng Micro-A* 3D có bộ đệm.
   */
  function steerTowardPointSmart(targetPos, allowSprint = false, keepAimAtTarget = false) {
    if (!bot.entity || !bot.entity.position || !targetPos) return false;
    const pos = bot.entity.position;
    const now = Date.now();

    const goalMoved = Math.hypot(targetPos.x - chaseGoalX, targetPos.z - chaseGoalZ) > 1.9;
    const needReplan =
      chasePath.length === 0 ||
      chasePathIdx >= chasePath.length ||
      (now - chasePathPlanAt >= 850 && goalMoved) ||
      now - chasePathPlanAt >= 2000;

    if (needReplan) {
      chasePathPlanAt = now;
      chaseGoalX = targetPos.x;
      chaseGoalZ = targetPos.z;
      const plan = findPath3D(bot, pos, targetPos, {
        avoidCaves: true,
        maxNodes: 100,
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
          allowSprint && !shieldActive && nearSafe.kind === 'flat' && midSafe.safe && midSafe.kind === 'flat' && yawErr < 0.35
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

      clearChasePath();
    }

    const dx = targetPos.x - pos.x;
    const dz = targetPos.z - pos.z;
    return steerTowardYaw3D(Math.atan2(-dx, -dz), allowSprint, !keepAimAtTarget);
  }

  // ---------------------------------------------------------------------------
  // 1. Tự động ăn an toàn khi đói (ưu tiên đồ ăn ngon nếu có, chủ yếu thịt thối)
  // ---------------------------------------------------------------------------
  function findEdibleFood() {
    try {
      const items = bot.inventory.items();
      const foodLevel = typeof bot.food === 'number' ? bot.food : 20;
      const healthLevel = typeof bot.health === 'number' ? bot.health : 20;

      if (foodLevel <= 16 || (healthLevel <= 13 && foodLevel < 19)) {
        const goodFood = items.find((i) => GOOD_FOOD_NAMES.has(i.name));
        if (goodFood) return goodFood;
      }

      if (foodLevel <= 14 || (healthLevel <= 13 && foodLevel < 18)) {
        const rotten = items.find((i) => i.name === 'rotten_flesh');
        if (rotten) return rotten;
      }
    } catch {
      // ignore
    }
    return null;
  }

  function findClosestImmediateThreat(maxDist = 6.5) {
    if (!bot.entity || !bot.entity.position) return null;
    const pos = bot.entity.position;
    let closest = null;
    let bestDist = maxDist;
    for (const id of Object.keys(bot.entities)) {
      const e = bot.entities[id];
      if (!e || e === bot.entity || !e.position || !e.name) continue;
      if (!IMMEDIATE_DANGER_MOBS.has(e.name) && e.name !== 'creeper') continue;
      const d = Math.hypot(e.position.x - pos.x, e.position.z - pos.z);
      const dy = Math.abs(e.position.y - pos.y);
      if (d <= bestDist && dy <= 3.5) {
        bestDist = d;
        closest = { entity: e, dist: d };
      }
    }
    return closest;
  }

  async function tryAutoEat() {
    const foodItem = findEdibleFood();
    if (!foodItem) return false;
    if (Date.now() < nextEatRetryAt) return false;

    asyncTaskBusy = true;
    releaseShield();
    clearChasePath();
    try {
      bot.clearControlStates();
      await bot.equip(foodItem, 'hand');
      log('FOOD', `Đói (${bot.food}/20, máu ${Math.round(bot.health ?? 20)}/20) — đang ăn ${foodItem.name}...`);
      await bot.consume();
      log('FOOD', `Đã ăn xong ${foodItem.name} (độ no: ${bot.food}/20).`);
      nextEatRetryAt = Date.now() + 2500;
      return true;
    } catch {
      nextEatRetryAt = Date.now() + 3800;
      return false;
    } finally {
      asyncTaskBusy = false;
    }
  }

  // ---------------------------------------------------------------------------
  // 2. Nhặt thịt thối rơi trên mặt đất sau khi hạ Zombie
  // ---------------------------------------------------------------------------
  function findNearbySurfaceDrop(maxDist = 6.8) {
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
  // 3. Quét mối nguy & chỉ săn Zombie trên mặt đất trong hộp 20 x 4 x 20
  // ---------------------------------------------------------------------------
  function findNearbyCreeper(maxDist = 6.5) {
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

  function findNearbySkeleton(maxDist = 10) {
    if (!bot.entity || !bot.entity.position) return null;
    try {
      return bot.nearestEntity((e) => {
        if (!e || !e.position) return false;
        if (e.name !== 'skeleton' && e.name !== 'stray' && e.name !== 'pillager') return false;
        return e.position.distanceTo(bot.entity.position) <= maxDist;
      });
    } catch {
      return null;
    }
  }

  function collectSurfaceZombiesInBox(now) {
    if (!config.enableMobCombat || !bot.entity || !bot.entity.position) return [];

    // Dọn cache mục tiêu bị kẹt đã hết hạn
    for (const [id, expiresAt] of unreachableTargets.entries()) {
      if (now >= expiresAt) unreachableTargets.delete(id);
    }

    const pos = bot.entity.position;
    const list = [];

    for (const id of Object.keys(bot.entities)) {
      const e = bot.entities[id];
      if (!e || e === bot.entity || !e.position || !e.name) continue;
      if (!ZOMBIE_TARGETS.has(e.name)) continue;
      if (unreachableTargets.has(e.id)) continue;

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
      const isBaby = Boolean(e.isBaby || (typeof e.height === 'number' && e.height < 1.2));
      const los = dist <= 5.5 ? hasLineOfSightToEntity(pos, e) : true;

      let score = 34 - dist * 2.3;
      if (activeMobId !== null && e.id === activeMobId) score += 9;
      if (isBaby && dist < 6.5) score += 6; // ưu tiên xử lý Zombie con nhanh trước khi nó áp sát
      if (!los) score -= 12;

      list.push({ entity: e, dist, isBaby, los, score });
    }

    list.sort((a, b) => b.score - a.score);
    return list;
  }

  /**
   * Lùi hoặc lách ngang an toàn (không bao giờ lùi xuống vực/lava/cửa hang).
   */
  function performSafeBackpedalOrStrafe(pos, awayYaw) {
    const backYaw = normalizeAngle(bot.entity.yaw + Math.PI);
    const backSafe = isDirectionSafeStep(bot, pos, backYaw, 0.92, true).safe;
    if (backSafe) {
      bot.setControlState('forward', false);
      bot.setControlState('sprint', false);
      bot.setControlState('back', true);
      bot.setControlState('left', false);
      bot.setControlState('right', false);
      return true;
    }

    bot.setControlState('back', false);
    const leftYaw = normalizeAngle(bot.entity.yaw + Math.PI / 2);
    const rightYaw = normalizeAngle(bot.entity.yaw - Math.PI / 2);
    const leftSafe = isDirectionSafeStep(bot, pos, leftYaw, 0.95, true).safe;
    const rightSafe = isDirectionSafeStep(bot, pos, rightYaw, 0.95, true).safe;

    if (leftSafe || rightSafe) {
      bot.setControlState('forward', false);
      bot.setControlState('sprint', false);
      const goLeft = leftSafe && (!rightSafe || combatStrafeDir <= 0);
      bot.setControlState('left', goLeft);
      bot.setControlState('right', !goLeft);
      return true;
    }

    // Nếu cả sau và 2 bên đều kẹt góc -> chạy vòng theo hướng thoát an toàn nhất
    return steerTowardYaw3D(awayYaw, false, false);
  }

  function handleZombieCombatTick(emergencyOnly = false) {
    if (!bot.entity || !bot.entity.position) return false;
    const pos = bot.entity.position;
    const now = Date.now();
    const health = typeof bot.health === 'number' ? bot.health : 20;

    if (shieldActive && now >= shieldBlockingUntil) {
      releaseShield();
    }

    // 1. Luôn lùi tránh Creeper an toàn trên mặt đất (bán kính 6.5 block)
    const creeper = findNearbyCreeper(6.5);
    if (creeper && creeper.position) {
      releaseShield();
      const dx = pos.x - creeper.position.x;
      const dz = pos.z - creeper.position.z;
      clearChasePath();
      logStageOnce('FLEE_CREEPER', 'Có Creeper gần — chạy lùi ra khoảng cách an toàn.');
      steerTowardYaw3D(Math.atan2(-dx, -dz), true, true);
      return true;
    }

    // 2. Rút lui chiến thuật khi máu thấp (<= 7.5 HP = 3.75 tim) để hồi sức & ăn an toàn
    const immediateThreat = findClosestImmediateThreat(7.8);
    if (health <= 7.5 && immediateThreat) {
      if (now >= retreatUntil) {
        retreatUntil = now + randomInt(3200, 4800);
        logStageOnce('LOW_HP_RETREAT', `Máu thấp (${Math.round(health)}/20) — tạm lùi giãn cách để hồi máu và ăn an toàn.`);
      }
    }

    if (now < retreatUntil && immediateThreat) {
      const te = immediateThreat.entity;
      const awayYaw = Math.atan2(-(pos.x - te.position.x), -(pos.z - te.position.z));
      clearChasePath();
      if (immediateThreat.dist >= 5.2 && findEdibleFood() && now >= nextEatRetryAt) {
        void tryAutoEat();
        return true;
      }
      // Nếu có cung thủ gần & sẵn khiên, giơ khiên chớp nhoáng khi đang lùi
      if (te.name === 'skeleton' || te.name === 'stray' || te.name === 'pillager') {
        if (raiseShieldBriefly(randomInt(500, 820), now)) {
          setLookTarget(Math.atan2(-(te.position.x - pos.x), -(te.position.z - pos.z)), 0);
        }
      }
      steerTowardYaw3D(awayYaw, true, !shieldActive);
      return true;
    }

    if (emergencyOnly || !config.enableMobCombat) return false;

    const candidates = collectSurfaceZombiesInBox(now);
    const primary = candidates[0] || null;

    if (!primary) {
      releaseShield();
      if (activeMobId !== null) {
        activeMobId = null;
        targetAcquiredAt = 0;
        targetBestDist = Infinity;
        clearChasePath();
        postCombatLootUntil = now + 3600;
        bot.setControlState('left', false);
        bot.setControlState('right', false);
        bot.setControlState('back', false);
        bot.setControlState('sprint', false);
      }

      if (now < postCombatLootUntil) {
        const drop = findNearbySurfaceDrop(6.8);
        if (drop && drop.position) {
          logStageOnce('LOOT_FLESH', 'Đang nhặt thịt thối rơi trên mặt đất...');
          steerTowardPointSmart(drop.position, false, false);
          return true;
        }
      }
      return false;
    }

    const zombie = primary.entity;
    const dist = primary.dist;
    const isBaby = primary.isBaby;

    // 3. Nếu phát hiện mục tiêu mới: ghi thời gian phản xạ tự nhiên (200-420ms) & đổi vũ khí + khiên
    if (activeMobId !== zombie.id) {
      activeMobId = zombie.id;
      targetAcquiredAt = now;
      targetFirstSwingAt = now + randomInt(200, 420);
      targetBestDist = dist;
      clearChasePath();
      nextAttackCooldownMs = computeNextCooldownMs();
      log(
        'COMBAT',
        `Phát hiện ${isBaby ? 'Zombie con' : zombie.name} trên mặt đất trong vùng 20x4x20 (cách ${dist.toFixed(1)} block) — giữ khoảng cách và giao chiến.`
      );
      equipBestGearIfAvailable().catch(() => {});
    } else {
      if (dist < targetBestDist - 0.5) {
        targetBestDist = dist;
        targetAcquiredAt = now;
      } else if (dist > 3.5 && now - targetAcquiredAt > 6800) {
        // Bỏ qua tạm Zombie bị nhốt sau tường/hàng rào không tiếp cận được
        unreachableTargets.set(zombie.id, now + 14000);
        log('COMBAT', `Không tiếp cận được ${zombie.name} sau 6.8 giây (có thể bị tường/rào chắn) — tạm bỏ qua.`);
        activeMobId = null;
        clearChasePath();
        return false;
      }
    }

    // 4. Đếm bầy Zombie sát gần (<= 4.8 block) để kích hoạt chế độ thả diều (Pack Kiting)
    const nearbyPack = candidates.filter((c) => c.dist <= 4.8);
    const isPackFight = nearbyPack.length >= 2;

    // Nếu có Skeleton gần & sẵn khiên trong tay phụ -> đỡ tên ngắn nếu chưa vào tầm đánh
    if (dist > 3.4 && hasShieldInOffhand()) {
      const skel = findNearbySkeleton(10);
      if (skel && skel.position && raiseShieldBriefly(randomInt(500, 780), now)) {
        const sdx = skel.position.x - pos.x;
        const sdz = skel.position.z - pos.z;
        setLookTarget(Math.atan2(-sdx, -sdz), 0);
        bot.setControlState('forward', false);
        bot.setControlState('sprint', false);
        return true;
      }
    }

    // 5. Ngắm mượt vào thân mục tiêu (điều chỉnh độ cao cho Zombie con, kèm độ lệch tự nhiên)
    const dx = zombie.position.x - pos.x;
    const dz = zombie.position.z - pos.z;
    const targetHeight = isBaby ? 0.9 : (zombie.height || 1.8);
    const aimHeightOffset = isBaby ? 0.52 : targetHeight * 0.6;
    const dy = zombie.position.y + aimHeightOffset - (pos.y + 1.62);
    const dist3D = Math.hypot(dx, dy, dz);

    const aimYaw = normalizeAngle(Math.atan2(-dx, -dz) + randomBetween(-0.075, 0.075));
    const aimPitch = Math.max(
      -0.95,
      Math.min(0.95, Math.atan2(dy, Math.max(0.4, dist)) + randomBetween(-0.05, 0.05))
    );
    setLookTarget(aimYaw, aimPitch);

    const los = hasLineOfSightToEntity(pos, zombie);
    const minSafeDist = isBaby ? 2.15 : 2.1;
    const maxHitReach = 3.05;

    // 6. Điều khiển vị trí chiến thuật (di chuyển thông minh / giữ khoảng cách / thả diều bầy)
    if (!los || dist > 3.15) {
      // Mục tiêu ở xa hoặc bị cây/tường che -> đi vòng bằng Micro-A* 3D
      clearShieldIfAttackReady(now);
      bot.setControlState('back', false);
      bot.setControlState('left', false);
      bot.setControlState('right', false);
      const shouldSprintApproach = dist > 5.0 && !isPackFight;
      steerTowardPointSmart(zombie.position, shouldSprintApproach, los);
    } else if (isPackFight) {
      // Bị 2+ Zombie vây: tính tâm bầy và thả diều lùi ra để dồn Zombie thành 1 hàng
      let sumX = 0;
      let sumZ = 0;
      for (let i = 0; i < nearbyPack.length; i++) {
        sumX += nearbyPack[i].entity.position.x;
        sumZ += nearbyPack[i].entity.position.z;
      }
      const cx = sumX / nearbyPack.length;
      const cz = sumZ / nearbyPack.length;
      const awayPackYaw = Math.atan2(-(pos.x - cx), -(pos.z - cz));

      clearChasePath();
      if (dist < 2.55) {
        performSafeBackpedalOrStrafe(pos, awayPackYaw);
      } else {
        bot.setControlState('forward', false);
        bot.setControlState('sprint', false);
        bot.setControlState('back', false);
        // Lách nhẹ theo rìa an toàn
        const sideDir = combatStrafeDir || 1;
        const sideYaw = normalizeAngle(bot.entity.yaw + (sideDir < 0 ? Math.PI / 2 : -Math.PI / 2));
        if (isDirectionSafeStep(bot, pos, sideYaw, 0.9, true).safe) {
          bot.setControlState('left', sideDir < 0);
          bot.setControlState('right', sideDir > 0);
        }
      }
    } else if (dist < minSafeDist) {
      // Zombie áp sát dưới tầm an toàn -> lùi nhẹ / lách ngang tránh bị cắn
      clearChasePath();
      const awayYaw = Math.atan2(-(pos.x - zombie.position.x), -(pos.z - zombie.position.z));
      performSafeBackpedalOrStrafe(pos, awayYaw);
    } else {
      // Vùng đánh vàng 2.1 - 3.05 block: giữ nhịp strafe mềm & thỉnh thoảng W-tap đẩy lùi
      clearChasePath();
      const wTapping = now < wTapUntil;
      bot.setControlState('back', false);
      bot.setControlState('forward', wTapping && dist > 2.35);
      bot.setControlState('sprint', wTapping && dist > 2.45 && !shieldActive);

      if (now > combatStrafeUntil) {
        const roll = Math.random();
        combatStrafeDir = roll < 0.36 ? -1 : roll < 0.72 ? 1 : 0;
        combatStrafeUntil = now + randomInt(420, 880);
      }

      let finalStrafe = combatStrafeDir;
      if (finalStrafe === -1) {
        const leftYaw = normalizeAngle(bot.entity.yaw + Math.PI / 2);
        if (!isDirectionSafeStep(bot, pos, leftYaw, 0.95, true).safe) finalStrafe = 0;
      } else if (finalStrafe === 1) {
        const rightYaw = normalizeAngle(bot.entity.yaw - Math.PI / 2);
        if (!isDirectionSafeStep(bot, pos, rightYaw, 0.95, true).safe) finalStrafe = 0;
      }

      bot.setControlState('left', finalStrafe === -1);
      bot.setControlState('right', finalStrafe === 1);
    }

    // 7. Nhịp ra đòn chuẩn vũ khí MC 1.9+ (có tầm nhìn, có chí mạng rơi tự nhiên & W-tap)
    const yawErr = Math.abs(normalizeAngle(aimYaw - bot.entity.yaw));
    const cooldownReady = now - lastAttackAt >= nextAttackCooldownMs && now >= targetFirstSwingAt;

    if (los && dist3D <= maxHitReach && yawErr < 0.42 && cooldownReady) {
      // Đôi khi (22% khi đấu 1v1, máu khỏe, trên mặt đất) nhảy lên để canh đòn chí mạng lúc rơi xuống
      const velY = bot.entity.velocity?.y ?? 0;
      if (
        !isPackFight &&
        health >= 12 &&
        bot.entity.onGround &&
        !bot.entity.isInWater &&
        now > pendingCritJumpUntil &&
        dist >= 2.25 &&
        dist <= 2.95 &&
        Math.random() < 0.22
      ) {
        releaseShield();
        pendingCritJumpUntil = now + 680;
        triggerShortJump(210);
        return true;
      }

      // Nếu đang trong pha nhảy chí mạng -> chờ bắt đầu rơi xuống (velY < -0.07) rồi mới đánh để trúng Crit!
      if (now < pendingCritJumpUntil && !bot.entity.onGround && velY > -0.07) {
        return true;
      }
      pendingCritJumpUntil = 0;

      releaseShield();
      lastAttackAt = now;
      nextAttackCooldownMs = computeNextCooldownMs();

      // 8% trượt nhẹ giống tay người (không đạt 100% chính xác bất thường)
      if (Math.random() < 0.08) {
        try {
          bot.swingArm('right');
        } catch {
          // ignore
        }
      } else {
        // 32% đòn đẩy lùi W-tap (nhấn tiến + chạy ngắn 160ms) để hất Zombie ra xa khỏi tầm cắn
        if (!isPackFight && dist > 2.35 && Math.random() < 0.32) {
          wTapUntil = now + 165;
          try {
            bot.setControlState('forward', true);
            bot.setControlState('sprint', true);
          } catch {
            // ignore
          }
        }

        try {
          bot.attack(zombie);
        } catch {
          // ignore
        }
      }
    }

    return true;
  }

  function clearShieldIfAttackReady(now) {
    if (shieldActive && now - lastAttackAt >= nextAttackCooldownMs - 120) {
      releaseShield();
    }
  }

  function tick(options = {}) {
    if (!isAlive() || isShuttingDown() || !bot.entity || !bot.entity.position) return false;
    if (asyncTaskBusy) return true;

    const now = Date.now();

    // Ưu tiên 1: Tự ăn an toàn khi đói (nếu quái đang áp sát quá gần < 3.6 block thì lùi giãn cách trước khi ăn!)
    if (findEdibleFood() && now >= nextEatRetryAt) {
      const threat = findClosestImmediateThreat(3.8);
      if (threat && threat.entity?.position) {
        const pos = bot.entity.position;
        const awayYaw = Math.atan2(-(pos.x - threat.entity.position.x), -(pos.z - threat.entity.position.z));
        retreatUntil = Math.max(retreatUntil, now + 1500);
        steerTowardYaw3D(awayYaw, true, true);
        return true;
      }
      void tryAutoEat();
      return true;
    }

    // Ưu tiên 2: Né Creeper, rút lui khi máu thấp & săn Zombie trên mặt đất trong hộp 20 x 4 x 20
    if (handleZombieCombatTick(Boolean(options.emergencyOnly))) {
      return true;
    }

    return false;
  }

  function resetOnSpawn() {
    releaseShield();
    asyncTaskBusy = false;
    activeMobId = null;
    targetAcquiredAt = 0;
    targetBestDist = Infinity;
    retreatUntil = 0;
    pendingCritJumpUntil = 0;
    wTapUntil = 0;
    lastStageLogged = '';
    steerProgressAt = 0;
    unreachableTargets.clear();
    clearChasePath();
  }

  function stop() {
    releaseShield();
    asyncTaskBusy = false;
    activeMobId = null;
    retreatUntil = 0;
    pendingCritJumpUntil = 0;
    wTapUntil = 0;
    clearChasePath();
  }

  return {
    tick,
    resetOnSpawn,
    stop,
    isBusy: () => asyncTaskBusy || activeMobId !== null || Date.now() < retreatUntil,
  };
}

module.exports = {
  createSurvivalController,
  getWeaponBaseCooldownMs,
};
