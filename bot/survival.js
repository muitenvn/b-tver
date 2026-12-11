'use strict';

// =============================================================================
// Bộ điều khiển chiến đấu PvE & sinh tồn nâng cao (KHÔNG tìm tài nguyên/chế tạo)
// - Chỉ săn Zombie trên mặt đất trong hộp 3D 20 x 4 (độ cao) x 20 quanh bot
// - KHÔNG nhảy lên đánh khi Zombie đang ở gần (giữ chân bám đất để đẩy lùi & né đòn chắc tay)
// - Vừa ăn vừa di chuyển liên tục (kite-eat): tuyệt đối không đứng yên cho quái đấm khi đang ăn
// - Chạy & đổi hướng không khựng: tự lùi/lách ngang ngay trong lúc xoay góc, giữ đà khi tính lại đường
// - Canh đúng hồi chiêu từng loại vũ khí MC 1.9+, kiểm tra tầm nhìn 3D không đánh xuyên tường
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
 * Thời gian nạp đòn đầy sát thương theo chuẩn Minecraft Java 1.9+ (ms) — canh sát mốc 100% không thừa trễ
 */
function getWeaponBaseCooldownMs(heldItemName) {
  if (!heldItemName) return 455;
  if (heldItemName.endsWith('_sword')) return 605;
  if (heldItemName === 'netherite_axe' || heldItemName === 'diamond_axe') return 995;
  if (heldItemName === 'iron_axe') return 1105;
  if (heldItemName.endsWith('_axe')) return 1245;
  if (heldItemName === 'trident') return 905;
  return 460;
}

/**
 * Tính điểm gần nhất trên hộp va chạm (AABB) thực tế của mục tiêu kèm dự đoán vận tốc 1.5 tick.
 * Hoàn toàn hợp lệ theo luật Minecraft Vanilla (vẫn ngắm trực tiếp vào thân mục tiêu trong tầm 3.0 block),
 * giúp tận dụng tối đa tầm với hợp lệ và khóa mục tiêu di chuyển mượt như cao thủ PvP.
 */
function computeOptimalHitboxAim(pos, target, isBaby) {
  const eyeX = pos.x;
  const eyeY = pos.y + 1.62;
  const eyeZ = pos.z;

  const vx = Math.max(-0.22, Math.min(0.22, target.velocity?.x || 0));
  const vz = Math.max(-0.22, Math.min(0.22, target.velocity?.z || 0));
  // Dự đoán nhẹ vị trí sau ~1.5 tick (75ms) để bù trễ mạng hợp lệ
  const predX = target.position.x + vx * 1.5;
  const predY = target.position.y;
  const predZ = target.position.z + vz * 1.5;

  const halfW = 0.27;
  const height = isBaby ? 0.92 : (typeof target.height === 'number' && target.height > 0.5 ? target.height : 1.9);

  // Kẹp tia mắt vào bề mặt gần nhất trên hộp AABB của quái
  const aimX = Math.max(predX - halfW, Math.min(predX + halfW, eyeX));
  const aimY = Math.max(predY + 0.22, Math.min(predY + height - 0.14, eyeY));
  const aimZ = Math.max(predZ - halfW, Math.min(predZ + halfW, eyeZ));

  const dx = aimX - eyeX;
  const dy = aimY - eyeY;
  const dz = aimZ - eyeZ;
  const horizDist = Math.hypot(dx, dz);
  const surfaceDist3D = Math.hypot(dx, dy, dz);

  return {
    aimYaw: Math.atan2(-dx, -dz),
    aimPitch: Math.max(-1.05, Math.min(1.05, Math.atan2(dy, Math.max(0.25, horizDist)))),
    surfaceDist3D,
    centerHorizDist: Math.hypot(predX - pos.x, predZ - pos.z),
  };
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

  let isEating = false;
  let eatKiteStartedAt = 0;
  let nextEatRetryAt = 0;
  let lastAttackAt = 0;
  let nextAttackCooldownMs = 680;
  let combatStrafeDir = 1;
  let combatStrafeUntil = 0;
  let postCombatLootUntil = 0;
  let activeMobId = null;
  let targetAcquiredAt = 0;
  let targetFirstSwingAt = 0;
  let targetBestDist = Infinity;
  let lastStageLogged = '';

  // Trạng thái chiến thuật: lùi hồi máu, W-tap đẩy lùi, khiên tay phụ
  let retreatUntil = 0;
  let wTapUntil = 0;
  let postHitBackUntil = 0;
  let shieldBlockingUntil = 0;
  let shieldCooldownUntil = 0;
  let shieldActive = false;

  // Bỏ qua tạm thời Zombie bị tường/hàng rào chặn không tới được trong 14 giây
  const unreachableTargets = new Map();

  // Bộ nhớ đường đi Micro-A* 3D giữ đà mượt (không xóa đường gây khựng)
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
    if (isEating) return;
    try {
      const items = bot.inventory.items();
      for (let i = 0; i < WEAPON_PRIORITY.length; i++) {
        const found = items.find((it) => it.name === WEAPON_PRIORITY[i]);
        if (found) {
          if (!bot.heldItem || bot.heldItem.name !== found.name) {
            await bot.equip(found, 'hand');
          }
          break;
        }
      }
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
    if (isEating || !hasShieldInOffhand() || shieldActive || now < shieldCooldownUntil) return false;
    try {
      if (typeof bot.activateItem === 'function') {
        bot.setControlState('sprint', false);
        bot.activateItem(true);
        shieldActive = true;
        shieldBlockingUntil = now + durationMs;
        shieldCooldownUntil = now + durationMs + randomInt(900, 1500);
        return true;
      }
    } catch {
      shieldActive = false;
    }
    return false;
  }

  /**
   * Kiểm tra tầm nhìn 3D nhanh (4 điểm mẫu) tránh đánh xuyên tường/hàng rào.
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
    // Canh sát mốc hồi chiêu chuẩn MC 1.9+ (+6..28ms) để phản đòn sắc bén không để Zombie kịp áp sát
    return base + randomInt(6, 28);
  }

  /**
   * Điều khiển chân KHÔNG KHỰNG (Zero-Stop Steering):
   * Khi cần đổi hướng gấp (kể cả quay 180 độ để chạy thoát Zombie), bot KHÔNG BAO GIỜ dừng chân chờ xoay đầu;
   * thay vào đó lập tức dùng phím lùi/lách ngang theo hướng chạy an toàn trong lúc đầu đang xoay mượt sang hướng mới!
   */
  function applyNonStopMovement(pos, desiredYaw, firstKind, allowSprint, requireOpenSky = true) {
    const signedErr = normalizeAngle(desiredYaw - bot.entity.yaw);
    const absErr = Math.abs(signedErr);
    const canSprintNow = allowSprint && !isEating && !shieldActive && firstKind === 'flat';

    bot.setControlState('sneak', false);

    if (absErr <= 0.78) {
      // Đang hướng thẳng về phía đi -> đi tới (kèm chạy nhanh nếu được phép)
      bot.setControlState('back', false);
      bot.setControlState('left', false);
      bot.setControlState('right', false);
      bot.setControlState('forward', true);
      bot.setControlState('sprint', canSprintNow && absErr < 0.45);
    } else if (absErr <= 2.15) {
      // Đang cua ngang 45°-123° -> vừa lách ngang theo hướng đích vừa xoay đầu, tuyệt đối không dừng chân!
      const goLeft = signedErr > 0;
      const sideYaw = normalizeAngle(bot.entity.yaw + (goLeft ? Math.PI / 2 : -Math.PI / 2));
      const sideSafe = isDirectionSafeStep(bot, pos, sideYaw, 0.9, requireOpenSky).safe;
      bot.setControlState('back', false);
      bot.setControlState('sprint', false);
      bot.setControlState('forward', absErr < 1.35);
      bot.setControlState('left', sideSafe && goLeft);
      bot.setControlState('right', sideSafe && !goLeft);
      if (!sideSafe && absErr < 1.55) {
        bot.setControlState('forward', true);
      }
    } else {
      // Đang quay gần 180° (VD: thấy quái trước mặt và quay đầu chạy) -> LÙI NGAY LẬP TỨC trong khi xoay đầu!
      const backYaw = normalizeAngle(bot.entity.yaw + Math.PI);
      const backSafe = isDirectionSafeStep(bot, pos, backYaw, 0.9, requireOpenSky).safe;
      bot.setControlState('forward', false);
      bot.setControlState('sprint', false);
      if (backSafe) {
        bot.setControlState('back', true);
        bot.setControlState('left', false);
        bot.setControlState('right', false);
      } else {
        bot.setControlState('back', false);
        const goLeft = signedErr > 0;
        bot.setControlState('left', goLeft);
        bot.setControlState('right', !goLeft);
      }
    }

    // Chỉ nhảy khi thực sự cần leo bậc cao 1 khối (và KHÔNG nhảy nếu đang ăn mà gần quái để tránh mất đà ngang)
    if (firstKind === 'step_up' && bot.entity.onGround && absErr < 1.1) {
      triggerShortJump(230);
    }
  }

  // ---------------------------------------------------------------------------
  // Lái địa hình 3D liên tục bằng quạt tia (không dừng khựng khi xoay hướng)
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
      if (!isEating && moved < 0.25 && now - lastSteerCarveAt >= 1600) {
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
      if (!isEating && now - lastSteerCarveAt >= 1400) {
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

    applyNonStopMovement(
      pos,
      best.yaw,
      best.firstKind,
      allowSprint && best.steps >= 2,
      true
    );
    return true;
  }

  /**
   * Di chuyển thông minh tới mục tiêu bằng Micro-A* 3D GIỮ ĐÀ LIÊN TỤC:
   * - Không dừng chân chờ tính đường
   * - Bỏ qua ngay các điểm nút phía sau lưng sau khi tính lại để không bao giờ giật lùi/khựng nhịp
   * - Nếu cần cua gấp, dùng applyNonStopMovement để chân vẫn đi liên tục trong lúc xoay đầu
   */
  function steerTowardPointSmart(targetPos, allowSprint = false, keepAimAtTarget = false) {
    if (!bot.entity || !bot.entity.position || !targetPos) return false;
    const pos = bot.entity.position;
    const now = Date.now();

    const goalMoved = Math.hypot(targetPos.x - chaseGoalX, targetPos.z - chaseGoalZ) > 1.85;
    const needReplan =
      chasePath.length === 0 ||
      chasePathIdx >= chasePath.length ||
      (now - chasePathPlanAt >= 420 && goalMoved) ||
      now - chasePathPlanAt >= 1200;

    if (needReplan) {
      chasePathPlanAt = now;
      chaseGoalX = targetPos.x;
      chaseGoalZ = targetPos.z;
      const plan = findPath3D(bot, pos, targetPos, {
        avoidCaves: true,
        maxNodes: 120,
        maxRange: 18,
        goalRadius: 1.5,
        checkAdjacentHazards: false,
      });
      if (plan.waypoints.length > 0) {
        chasePath = plan.waypoints;
        chasePathIdx = 0;

        // Nhảy thẳng qua các điểm nút nằm quá gần hoặc phía sau hướng tới đích để giữ đà chạy mượt
        const toGoalX = targetPos.x - pos.x;
        const toGoalZ = targetPos.z - pos.z;
        while (chasePathIdx < chasePath.length - 1) {
          const wp = chasePath[chasePathIdx];
          const wx = wp.x - pos.x;
          const wz = wp.z - pos.z;
          const distWp = Math.hypot(wx, wz);
          const dot = wx * toGoalX + wz * toGoalZ;
          if (distWp < 1.05 || (distWp < 1.8 && dot < 0)) {
            chasePathIdx++;
          } else {
            break;
          }
        }
      }
      // Chú ý: Nếu plan rỗng, KHÔNG xóa đường cũ vội mà để rơi thẳng xuống steerTowardYaw3D giữ nguyên đà!
    }

    while (chasePathIdx < chasePath.length) {
      const wp = chasePath[chasePathIdx];
      if (Math.hypot(wp.x - pos.x, wp.z - pos.z) <= 0.95 && Math.abs(wp.y - pos.y) <= 1.35) {
        chasePathIdx++;
      } else {
        break;
      }
    }

    if (chasePathIdx < chasePath.length) {
      const wp = chasePath[chasePathIdx];
      const nextWp = chasePath[chasePathIdx + 1] || null;
      const distWp = Math.hypot(wp.x - pos.x, wp.z - pos.z);

      // Pha trộn mềm sang điểm kế tiếp (look-ahead) để ôm cua trơn tru khi đang chạy
      let steerX = wp.x;
      let steerZ = wp.z;
      if (nextWp && distWp < 1.45 && Math.abs(nextWp.y - wp.y) <= 1) {
        const blend = Math.max(0, Math.min(0.55, (1.45 - distWp) / 1.45));
        steerX = wp.x + (nextWp.x - wp.x) * blend;
        steerZ = wp.z + (nextWp.z - wp.z) * blend;
      }

      const dx = steerX - pos.x;
      const dz = steerZ - pos.z;
      const moveYaw = Math.atan2(-dx, -dz);

      const nearSafe = isDirectionSafeStep(bot, pos, moveYaw, 0.78, true);
      const midSafe = isDirectionSafeStep(bot, pos, moveYaw, 1.15, true);

      if (nearSafe.safe) {
        if (!keepAimAtTarget) {
          setLookTarget(moveYaw, nearSafe.kind === 'step_up' ? -0.18 : 0.02);
        } else if (Math.abs(normalizeAngle(moveYaw - bot.entity.yaw)) > 0.85) {
          setLookTarget(moveYaw, nearSafe.kind === 'step_up' ? -0.16 : 0);
        }

        const firstKind =
          nearSafe.kind === 'step_up' || (midSafe.safe && midSafe.kind === 'step_up')
            ? 'step_up'
            : nearSafe.kind;

        applyNonStopMovement(
          pos,
          moveYaw,
          firstKind,
          allowSprint && midSafe.safe && midSafe.kind === 'flat',
          true
        );
        return true;
      }

      clearChasePath();
    }

    const dx = targetPos.x - pos.x;
    const dz = targetPos.z - pos.z;
    return steerTowardYaw3D(Math.atan2(-dx, -dz), allowSprint, !keepAimAtTarget);
  }

  // ---------------------------------------------------------------------------
  // 1. Tự động ăn VỪA ĂN VỪA DI CHUYỂN (tuyệt đối không đứng yên chịu đấm!)
  // ---------------------------------------------------------------------------
  function findEdibleFood() {
    try {
      const items = bot.inventory.items();
      const foodLevel = typeof bot.food === 'number' ? bot.food : 20;
      const healthLevel = typeof bot.health === 'number' ? bot.health : 20;

      if (foodLevel <= 16 || (healthLevel <= 14 && foodLevel < 19)) {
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

  function findClosestImmediateThreat(maxDist = 8.5) {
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

  /**
   * Chạy mỗi nhịp 160ms TRONG KHI ĐANG ĂN (bot.consume()):
   * Luôn giữ chân di chuyển tránh xa quái gần nhất (không chạy nhanh vì MC không cho sprint khi ăn),
   * đảm bảo Zombie không thể chạy lại đấm bot trong lúc đang nhai thức ăn.
   */
  function moveWhileEatingTick(pos) {
    bot.setControlState('sprint', false);
    const threat = findClosestImmediateThreat(11.5);
    if (threat && threat.entity?.position) {
      const awayYaw = Math.atan2(
        -(pos.x - threat.entity.position.x),
        -(pos.z - threat.entity.position.z)
      );
      steerTowardYaw3D(awayYaw, false, true);
      return;
    }

    // Không có quái gần -> vẫn đi bộ chậm về phía an toàn thoáng trước mặt thay vì đứng chết dí
    const forwardYaw = bot.entity.yaw;
    if (isDirectionSafeStep(bot, pos, forwardYaw, 0.95, true).safe) {
      bot.setControlState('back', false);
      bot.setControlState('left', false);
      bot.setControlState('right', false);
      bot.setControlState('forward', true);
    } else {
      steerTowardYaw3D(normalizeAngle(forwardYaw + 0.9), false, true);
    }
  }

  async function tryAutoEat() {
    const foodItem = findEdibleFood();
    if (!foodItem || isEating) return false;
    if (Date.now() < nextEatRetryAt) return false;

    isEating = true;
    eatKiteStartedAt = 0;
    releaseShield();
    clearChasePath();

    try {
      // KHÔNG gọi clearControlStates()! Chỉ tắt sprint để ăn hợp lệ mà chân vẫn tiếp tục bước đi!
      bot.setControlState('sprint', false);
      await bot.equip(foodItem, 'hand');
      log('FOOD', `Đói (${bot.food}/20, máu ${Math.round(bot.health ?? 20)}/20) — đang vừa đi vừa ăn ${foodItem.name}...`);
      await bot.consume();
      log('FOOD', `Đã ăn xong ${foodItem.name} (độ no: ${bot.food}/20).`);
      nextEatRetryAt = Date.now() + 2400;
      return true;
    } catch {
      nextEatRetryAt = Date.now() + 3400;
      return false;
    } finally {
      isEating = false;
      // Trang bị lại vũ khí ngay sau khi ăn xong
      equipBestGearIfAvailable().catch(() => {});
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

  function collectSurfaceZombiesInBox(now, maxDistLimit = null) {
    if (!config.enableMobCombat || !bot.entity || !bot.entity.position) return [];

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
      if (typeof maxDistLimit === 'number' && dist > maxDistLimit) continue;
      const isBaby = Boolean(e.isBaby || (typeof e.height === 'number' && e.height < 1.2));
      const los = dist <= 6.0 ? hasLineOfSightToEntity(pos, e) : true;

      // Ưu tiên cực cao cho Zombie đang áp sát nhất (kể cả từ sau lưng 360° kiểu F5) để hất văng kịp lúc!
      let score = 42 - dist * 3.1;
      if (dist <= 3.4) score += 14;
      if (activeMobId !== null && e.id === activeMobId && dist <= 4.2) score += 4;
      if (isBaby && dist < 6.5) score += 8;
      if (!los) score -= 14;

      list.push({ entity: e, dist, isBaby, los, score });
    }

    list.sort((a, b) => b.score - a.score);
    return list;
  }

  /**
   * Lùi / lách ngang an toàn (không lùi xuống vực/lava/cửa hang và KHÔNG đứng yên).
   */
  function performSafeBackpedalOrStrafe(pos, awayYaw) {
    const backYaw = normalizeAngle(bot.entity.yaw + Math.PI);
    const backSafe = isDirectionSafeStep(bot, pos, backYaw, 0.92, true).safe;
    if (backSafe) {
      bot.setControlState('forward', false);
      bot.setControlState('sprint', false);
      bot.setControlState('back', true);
      // Kết hợp lách ngang nhẹ khi lùi giúp tránh đòn và đổi góc mượt
      const sideYaw = normalizeAngle(bot.entity.yaw + (combatStrafeDir < 0 ? Math.PI / 2 : -Math.PI / 2));
      const sideSafe = isDirectionSafeStep(bot, pos, sideYaw, 0.9, true).safe;
      bot.setControlState('left', sideSafe && combatStrafeDir < 0);
      bot.setControlState('right', sideSafe && combatStrafeDir > 0);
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

    return steerTowardYaw3D(awayYaw, false, false);
  }

  function handleZombieCombatTick(emergencyOnly = false, selfDefenseOnly = false) {
    if (!bot.entity || !bot.entity.position) return false;
    const pos = bot.entity.position;
    const now = Date.now();
    const health = typeof bot.health === 'number' ? bot.health : 20;

    if (shieldActive && now >= shieldBlockingUntil) {
      releaseShield();
    }

    // 1. Luôn chạy tránh Creeper liên tục không khựng (bán kính 6.5 block)
    const creeper = findNearbyCreeper(6.5);
    if (creeper && creeper.position) {
      releaseShield();
      const dx = pos.x - creeper.position.x;
      const dz = pos.z - creeper.position.z;
      clearChasePath();
      logStageOnce('FLEE_CREEPER', 'Có Creeper gần — chạy giãn cách liên tục tránh nổ.');
      steerTowardYaw3D(Math.atan2(-dx, -dz), true, true);
      return true;
    }

    // 2. Rút lui chiến thuật khi máu thấp (<= 7.5 HP) để vừa chạy giãn cách vừa ăn hồi máu
    const immediateThreat = findClosestImmediateThreat(8.0);
    if (health <= 7.5 && immediateThreat) {
      if (now >= retreatUntil) {
        retreatUntil = now + randomInt(3200, 4600);
        logStageOnce('LOW_HP_RETREAT', `Máu thấp (${Math.round(health)}/20) — chạy giãn cách để vừa đi vừa ăn hồi máu.`);
      }
    }

    if (now < retreatUntil && immediateThreat) {
      const te = immediateThreat.entity;
      const awayYaw = Math.atan2(-(pos.x - te.position.x), -(pos.z - te.position.z));
      clearChasePath();
      if (immediateThreat.dist >= 4.2 && findEdibleFood() && now >= nextEatRetryAt) {
        void tryAutoEat();
        moveWhileEatingTick(pos);
        return true;
      }
      if (te.name === 'skeleton' || te.name === 'stray' || te.name === 'pillager') {
        if (raiseShieldBriefly(randomInt(480, 760), now)) {
          setLookTarget(Math.atan2(-(te.position.x - pos.x), -(te.position.z - pos.z)), 0);
        }
      }
      steerTowardYaw3D(awayYaw, true, !shieldActive);
      return true;
    }

    if (emergencyOnly || !config.enableMobCombat) return false;

    // Nếu đã có nguồn thức ăn ổn định từ rương spawn -> chỉ tự vệ khi Zombie tiến sát (<= 5.5 block), không chủ động đi săn
    const candidates = collectSurfaceZombiesInBox(now, selfDefenseOnly ? 5.5 : null);
    const primary = candidates[0] || null;

    if (!primary) {
      releaseShield();
      if (activeMobId !== null) {
        activeMobId = null;
        targetAcquiredAt = 0;
        targetBestDist = Infinity;
        clearChasePath();
        postCombatLootUntil = selfDefenseOnly ? 0 : now + 3600;
        bot.setControlState('left', false);
        bot.setControlState('right', false);
        bot.setControlState('back', false);
        bot.setControlState('sprint', false);
      }

      if (!selfDefenseOnly && now < postCombatLootUntil) {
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

    // 3. Khóa mục tiêu sắc bén (phản xạ 30-65ms kiểu cao thủ, xoay mặt nhìn thẳng trước khi đánh — KHÔNG đánh sau lưng!)
    if (activeMobId !== zombie.id) {
      activeMobId = zombie.id;
      targetAcquiredAt = now;
      targetFirstSwingAt = now + randomInt(30, 65);
      targetBestDist = dist;
      clearChasePath();
      nextAttackCooldownMs = computeNextCooldownMs();
      log(
        'COMBAT',
        `Khóa mục tiêu ${isBaby ? 'Zombie con' : zombie.name} (cách ${dist.toFixed(1)} block) — giữ combo đẩy lùi chuẩn tầm.`
      );
      equipBestGearIfAvailable().catch(() => {});
    } else {
      if (dist < targetBestDist - 0.45) {
        targetBestDist = dist;
        targetAcquiredAt = now;
      } else if (dist > 3.5 && now - targetAcquiredAt > 5600) {
        unreachableTargets.set(zombie.id, now + 14000);
        log('COMBAT', `Không tiếp cận được ${zombie.name} sau 5.6 giây (vướng tường/rào) — tạm bỏ qua.`);
        activeMobId = null;
        clearChasePath();
        return false;
      }
    }

    const nearbyPack = candidates.filter((c) => c.dist <= 5.2);
    const isPackFight = nearbyPack.length >= 2;

    if (dist > 3.6 && hasShieldInOffhand()) {
      const skel = findNearbySkeleton(10);
      if (skel && skel.position && raiseShieldBriefly(randomInt(480, 740), now)) {
        const sdx = skel.position.x - pos.x;
        const sdz = skel.position.z - pos.z;
        setLookTarget(Math.atan2(-sdx, -sdz), 0);
        bot.setControlState('forward', false);
        bot.setControlState('sprint', false);
        return true;
      }
    }

    // 4. Ngắm vào ĐÚNG điểm gần nhất trên hộp va chạm (AABB) kèm dự đoán vận tốc 1.5 tick!
    const aim = computeOptimalHitboxAim(pos, zombie, isBaby);
    const aimYaw = normalizeAngle(aim.aimYaw + randomBetween(-0.018, 0.018));
    const aimPitch = Math.max(-1.05, Math.min(1.05, aim.aimPitch + randomBetween(-0.014, 0.014)));
    setLookTarget(aimYaw, aimPitch);

    const los = hasLineOfSightToEntity(pos, zombie);
    // Giữ khoảng cách vàng 2.55 - 2.98 block (luôn xa hơn tầm cắn ~1.7 block của Zombie nhưng vừa khít tầm với hợp lệ 3.0 block!)
    const minSafeDist = isBaby ? 2.6 : 2.52;
    const maxLegalSurfaceReach = 2.96;

    if (now > combatStrafeUntil) {
      combatStrafeDir = Math.random() < 0.5 ? -1 : 1;
      combatStrafeUntil = now + randomInt(380, 760);
    }

    // 5. Điều khiển vị trí chiến thuật (KHÔNG nhảy đánh khi Zombie gần, KHÔNG khựng chân khi di chuyển)
    if (!los || aim.surfaceDist3D > 3.05) {
      clearShieldIfAttackReady(now);
      const shouldSprintApproach = dist > 3.8 && !isPackFight;
      steerTowardPointSmart(zombie.position, shouldSprintApproach, los);
    } else if (isPackFight) {
      // Bị 2+ Zombie vây: thả diều lùi liên tục ra khỏi tâm bầy để dồn Zombie thành 1 hàng và lần lượt đẩy lùi từng con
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
      if (dist < 2.95) {
        performSafeBackpedalOrStrafe(pos, awayPackYaw);
      } else {
        bot.setControlState('forward', false);
        bot.setControlState('sprint', false);
        bot.setControlState('back', false);
        const sideYaw = normalizeAngle(bot.entity.yaw + (combatStrafeDir < 0 ? Math.PI / 2 : -Math.PI / 2));
        if (isDirectionSafeStep(bot, pos, sideYaw, 0.9, true).safe) {
          bot.setControlState('left', combatStrafeDir < 0);
          bot.setControlState('right', combatStrafeDir > 0);
        }
      }
    } else if (dist < minSafeDist || now < postHitBackUntil) {
      // Zombie áp sát dưới 2.52 block hoặc vừa tung đòn -> LÙI + LÁCH NGANG NGAY để tránh ăn đấm!
      clearChasePath();
      const awayYaw = Math.atan2(-(pos.x - zombie.position.x), -(pos.z - zombie.position.z));
      performSafeBackpedalOrStrafe(pos, awayYaw);
    } else {
      // Vùng combo vàng: bám chân trên mặt đất (KHÔNG nhảy lên đánh!) + W-tap đẩy lùi sắc bén
      clearChasePath();
      const wTapping = now < wTapUntil;
      bot.setControlState('back', false);
      bot.setControlState('forward', wTapping && dist > 2.58);
      bot.setControlState('sprint', wTapping && dist > 2.62 && !shieldActive);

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

    // 6. Tung đòn chuẩn xác tuyệt đối (hợp lệ 100%: phải xoay mặt đúng mục tiêu & trong tầm <= 2.96 block AABB):
    //    - W-tap sprint-reset đúng tick đánh để tối đa lực đẩy lùi, giữ Zombie kẹt mãi ngoài tầm cắn!
    //    - Không nhảy đánh khi Zombie gần, không cố tình đánh trượt.
    const yawErr = Math.abs(normalizeAngle(aimYaw - bot.entity.yaw));
    const pitchErr = Math.abs(aimPitch - bot.entity.pitch);
    const cooldownReady = now - lastAttackAt >= nextAttackCooldownMs && now >= targetFirstSwingAt;

    if (los && aim.surfaceDist3D <= maxLegalSurfaceReach && yawErr < 0.36 && pitchErr < 0.48 && cooldownReady) {
      releaseShield();
      lastAttackAt = now;
      nextAttackCooldownMs = computeNextCooldownMs();

      // W-tap sprint-reset đúng tick tung đòn để tối đa hóa knockback hợp lệ
      if (!isPackFight && dist >= 2.35) {
        wTapUntil = now + 95;
        try {
          bot.setControlState('back', false);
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

      // Ngay sau khi đánh trúng -> bật nhịp lùi ngắn 190-270ms để giãn khỏi tầm phản công
      if (dist < 2.85) {
        postHitBackUntil = now + randomInt(190, 270);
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
    const pos = bot.entity.position;
    const now = Date.now();

    // Đang ăn -> LUÔN tiếp tục di chuyển né quái trong lúc nhai (không bao giờ đứng yên cho quái đấm!)
    if (isEating) {
      moveWhileEatingTick(pos);
      return true;
    }

    // Ưu tiên 1: Tự ăn khi đói (nếu quái đang đứng sát < 3.6 block thì chạy bứt ra tối đa 1.1s rồi vừa đi vừa ăn ngay!)
    if (findEdibleFood() && now >= nextEatRetryAt) {
      const threat = findClosestImmediateThreat(3.8);
      if (threat && threat.entity?.position) {
        if (eatKiteStartedAt === 0) eatKiteStartedAt = now;
        if (now - eatKiteStartedAt < 1100) {
          const awayYaw = Math.atan2(
            -(pos.x - threat.entity.position.x),
            -(pos.z - threat.entity.position.z)
          );
          steerTowardYaw3D(awayYaw, true, true);
          return true;
        }
      }
      void tryAutoEat();
      moveWhileEatingTick(pos);
      return true;
    } else {
      eatKiteStartedAt = 0;
    }

    // Ưu tiên 2: Né Creeper, rút lui khi máu thấp & săn Zombie trên mặt đất (hoặc chỉ tự vệ nếu đã có thức ăn từ rương spawn)
    if (handleZombieCombatTick(Boolean(options.emergencyOnly), Boolean(options.selfDefenseOnly))) {
      return true;
    }

    return false;
  }

  function resetOnSpawn() {
    releaseShield();
    isEating = false;
    eatKiteStartedAt = 0;
    activeMobId = null;
    targetAcquiredAt = 0;
    targetBestDist = Infinity;
    retreatUntil = 0;
    wTapUntil = 0;
    postHitBackUntil = 0;
    lastStageLogged = '';
    steerProgressAt = 0;
    unreachableTargets.clear();
    clearChasePath();
  }

  function stop() {
    releaseShield();
    isEating = false;
    eatKiteStartedAt = 0;
    activeMobId = null;
    retreatUntil = 0;
    wTapUntil = 0;
    postHitBackUntil = 0;
    clearChasePath();
  }

  function hasNearbyThreat() {
    if (!isAlive() || isShuttingDown() || !bot.entity?.position) return false;
    if (isEating || activeMobId !== null || Date.now() < retreatUntil) return true;
    return Boolean(findClosestImmediateThreat(9.5));
  }

  return {
    tick,
    resetOnSpawn,
    stop,
    isBusy: () => isEating || activeMobId !== null || Date.now() < retreatUntil,
    isCombatUrgent: () => isEating || activeMobId !== null || Date.now() < retreatUntil,
    hasNearbyThreat,
  };
}

module.exports = {
  createSurvivalController,
  getWeaponBaseCooldownMs,
  computeOptimalHitboxAim,
};
