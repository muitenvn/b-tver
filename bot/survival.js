'use strict';

// =============================================================================
// Bộ điều khiển chiến đấu PvE & sinh tồn nâng cao (KHÔNG tìm tài nguyên/chế tạo)
// - Phản công & né đòn quái tầm xa (Skeleton, Stray, Pillager, Witch, Blaze...):
//   nhận biết tức thì khi bị bắn/mất máu, chạy zig-zag né tên, áp sát khóa vòng tròn
// - Xử lý đa mục tiêu không bị đánh lén ("đánh con này bị con khác đánh"):
//   + Bị 2+ xạ thủ bắn chéo hoặc 3+ quái vây -> rút giãn cách zig-zag tách lẻ, chỉ hất văng con áp sát
//   + Vừa có quái tầm xa vừa có quái cận chiến -> hạ/đẩy lùi quái cận chiến TRƯỚC trong khi đi ngang né tên
//   + Đang đánh 1 con mà con khác áp sát <= 3.0 block -> lập tức xoay đẩy lùi con gần nhất
// - Chỉ chủ động săn Zombie trên mặt đất (hộp 20x4x20); tự vệ toàn diện 360° với mọi quái thù địch
// - KHÔNG nhảy lên đánh khi quái cận chiến ở gần; VỪA ĂN VỪA DI CHUYỂN zig-zag né tên
// =============================================================================

const ZOMBIE_TARGETS = new Set([
  'zombie',
  'husk',
  'drowned',
  'zombie_villager',
]);

// Nhóm SIÊU NGUY HIỂM: tuyệt đối không đứng đánh tay đôi -> lập tức chạy thoát tầm an toàn!
const EXTREME_AVOID_MOBS = new Set([
  'warden',
  'ravager',
  'evoker',
  'piglin_brute',
  'wither',
  'ender_dragon',
  'elder_guardian',
  'zoglin',
  'ghast',
]);

// Vùng độc / bẫy đất / cá nóc cần tránh tức thì
const HAZARD_ENTITIES = new Set([
  'area_effect_cloud',
  'evoker_fangs',
  'pufferfish',
]);

const RANGED_HOSTILES = new Set([
  'skeleton',
  'stray',
  'bogged',
  'pillager',
  'illusioner',
  'witch',
  'blaze',
  'breeze',
  'guardian',
  'shulker',
]);

const MELEE_HOSTILES = new Set([
  'zombie',
  'husk',
  'drowned',
  'zombie_villager',
  'spider',
  'cave_spider',
  'vindicator',
  'vex',
  'slime',
  'magma_cube',
  'phantom',
  'silverfish',
  'endermite',
  'hoglin',
  'wither_skeleton',
]);

// Quái gây ĐỘC / WITHER / SÁT THƯƠNG CỰC ĐAU cần cảnh giác cao độ
const TOXIC_OR_LETHAL_MOBS = new Set([
  'witch',
  'bogged',
  'cave_spider',
  'wither_skeleton',
  'vindicator',
  'vex',
]);

const IMMEDIATE_DANGER_MOBS = new Set([
  ...EXTREME_AVOID_MOBS,
  ...RANGED_HOSTILES,
  ...MELEE_HOSTILES,
]);

const INCOMING_PROJECTILES = new Set([
  'arrow',
  'spectral_arrow',
  'trident',
  'potion',
  'small_fireball',
  'fireball',
  'wind_charge',
  'llama_spit',
  'shulker_bullet',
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

const ARMOR_SLOTS = [
  {
    dest: 'head',
    slotIndex: 5,
    priority: [
      'netherite_helmet',
      'diamond_helmet',
      'turtle_helmet',
      'iron_helmet',
      'chainmail_helmet',
      'golden_helmet',
      'leather_helmet',
    ],
  },
  {
    dest: 'torso',
    slotIndex: 6,
    priority: [
      'netherite_chestplate',
      'diamond_chestplate',
      'iron_chestplate',
      'chainmail_chestplate',
      'golden_chestplate',
      'leather_chestplate',
    ],
  },
  {
    dest: 'legs',
    slotIndex: 7,
    priority: [
      'netherite_leggings',
      'diamond_leggings',
      'iron_leggings',
      'chainmail_leggings',
      'golden_leggings',
      'leather_leggings',
    ],
  },
  {
    dest: 'feet',
    slotIndex: 8,
    priority: [
      'netherite_boots',
      'diamond_boots',
      'iron_boots',
      'chainmail_boots',
      'golden_boots',
      'leather_boots',
    ],
  },
];

function getItemEnchantBonus(item) {
  if (!item) return 0;
  try {
    if (Array.isArray(item.enchants) && item.enchants.length > 0) {
      return Math.min(0.45, item.enchants.length * 0.12);
    }
    const nbtEnch = item.nbt?.value?.Enchantments?.value?.value;
    if (Array.isArray(nbtEnch) && nbtEnch.length > 0) {
      return Math.min(0.45, nbtEnch.length * 0.12);
    }
  } catch {
    // ignore
  }
  return 0;
}

function getArmorScore(item, priorityList) {
  if (!item || !item.name) return -1;
  const idx = priorityList.indexOf(item.name);
  if (idx === -1) return -1;
  return (priorityList.length - idx) * 10 + getItemEnchantBonus(item);
}

function getWeaponScore(item) {
  if (!item || !item.name) return -1;
  const idx = WEAPON_PRIORITY.indexOf(item.name);
  if (idx === -1) return -1;
  return (WEAPON_PRIORITY.length - idx) * 10 + getItemEnchantBonus(item);
}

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

/**
 * Tính hướng chạy giãn cách tổng hợp tránh TẤT CẢ mối đe dọa xung quanh (trọng số lũy thừa theo khoảng cách)
 * để không bao giờ chạy né con này mà đâm thẳng vào mặt con khác.
 */
function computeMultiThreatAwayYaw(pos, threats) {
  let repX = 0;
  let repZ = 0;
  for (let i = 0; i < threats.length; i++) {
    const t = threats[i];
    const tp = t.entity?.position || t.position;
    if (!tp) continue;
    const dx = pos.x - tp.x;
    const dz = pos.z - tp.z;
    const dist = Math.max(0.8, Math.hypot(dx, dz));
    const isCreeper = (t.entity?.name || t.name) === 'creeper';
    const baseWeight = isCreeper ? 2.4 : t.isRanged ? 1.15 : 1.45;
    const w = baseWeight / Math.pow(dist, 1.45);
    repX += (dx / dist) * w;
    repZ += (dz / dist) * w;
  }
  if (Math.hypot(repX, repZ) < 1e-4) {
    return 0;
  }
  return Math.atan2(-repX, -repZ);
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

  // Trạng thái chiến thuật: lùi hồi máu, W-tap đẩy lùi, khiên tay phụ, né tên zig-zag & cảm biến bị bắn
  let retreatUntil = 0;
  let wTapUntil = 0;
  let postHitBackUntil = 0;
  let shieldBlockingUntil = 0;
  let shieldCooldownUntil = 0;
  let shieldActive = false;
  let lastKnownHealth = typeof bot.health === 'number' ? bot.health : 20;
  let lastDamagedAt = 0;
  let rangedZigZagDir = Math.random() < 0.5 ? -1 : 1;
  let rangedZigZagUntil = 0;
  let lastProjectileFlipAt = 0;

  if (bot && typeof bot.on === 'function') {
    bot.on('health', () => {
      if (!isAlive() || isShuttingDown()) return;
      const h = typeof bot.health === 'number' ? bot.health : lastKnownHealth;
      if (h < lastKnownHealth - 0.1) {
        lastDamagedAt = Date.now();
        // Đảo chiều né ngay khi trúng tên/đòn để cắt hướng ngắm của quái tầm xa
        rangedZigZagDir = -rangedZigZagDir;
        rangedZigZagUntil = lastDamagedAt + randomInt(420, 740);
      }
      lastKnownHealth = h;
    });
  }

  // Bỏ qua tạm thời quái bị tường/hàng rào/vách đá chặn không tới được trong 14 giây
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

  let equipBusy = false;

  function hasShieldInOffhand() {
    try {
      const offhandSlot = bot.inventory?.slots?.[45];
      return Boolean(offhandSlot && offhandSlot.name === 'shield');
    } catch {
      return false;
    }
  }

  function hasTotemInOffhand() {
    try {
      const offhandSlot = bot.inventory?.slots?.[45];
      return Boolean(offhandSlot && offhandSlot.name === 'totem_of_undying');
    } catch {
      return false;
    }
  }

  async function equipBestArmorIfAvailable() {
    if (isEating || !bot.inventory || typeof bot.equip !== 'function') return false;
    let changed = false;
    try {
      const items = bot.inventory.items();
      if (!items || items.length === 0) return false;

      for (let s = 0; s < ARMOR_SLOTS.length; s++) {
        const spec = ARMOR_SLOTS[s];
        const worn = bot.inventory.slots?.[spec.slotIndex] || null;
        const wornScore = getArmorScore(worn, spec.priority);

        let bestItem = null;
        let bestScore = wornScore;
        for (let i = 0; i < items.length; i++) {
          const cand = items[i];
          const sc = getArmorScore(cand, spec.priority);
          if (sc > bestScore) {
            bestScore = sc;
            bestItem = cand;
          }
        }

        if (bestItem) {
          await bot.equip(bestItem, spec.dest);
          changed = true;
          log('GEAR', `Đã tự mặc giáp: ${bestItem.name} (${spec.dest}).`);
          await new Promise((r) => setTimeout(r, 90));
        }
      }
    } catch {
      // Bỏ qua nếu server từ chối đổi slot lúc đang bận
    }
    return changed;
  }

  async function equipBestGearIfAvailable(options = {}) {
    if (isEating || equipBusy || !bot.inventory || typeof bot.equip !== 'function') return;
    const includeWeapon = options.includeWeapon !== false;
    equipBusy = true;
    try {
      await equipBestArmorIfAvailable();

      const items = bot.inventory.items();
      if (includeWeapon && items && items.length > 0) {
        const heldScore = getWeaponScore(bot.heldItem);
        let bestWeapon = null;
        let bestWeaponScore = heldScore;
        for (let i = 0; i < items.length; i++) {
          const sc = getWeaponScore(items[i]);
          if (sc > bestWeaponScore) {
            bestWeaponScore = sc;
            bestWeapon = items[i];
          }
        }
        if (bestWeapon) {
          await bot.equip(bestWeapon, 'hand');
          log('GEAR', `Đã trang bị vũ khí tốt nhất: ${bestWeapon.name}.`);
        }
      }

      if (!hasTotemInOffhand() && !hasShieldInOffhand() && items && items.length > 0) {
        const totem = items.find((it) => it.name === 'totem_of_undying');
        const shield = items.find((it) => it.name === 'shield');
        const offhandPick = totem || shield;
        if (offhandPick) {
          await bot.equip(offhandPick, 'off-hand');
          log('GEAR', `Đã cầm tay phụ: ${offhandPick.name}.`);
        }
      }
    } catch {
      // Không có vũ khí/giáp/khiên thì dùng đồ hiện có bình thường
    } finally {
      equipBusy = false;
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

  const ARMOR_VALUE_MAP = {
    leather_helmet: 1, leather_chestplate: 3, leather_leggings: 2, leather_boots: 1,
    golden_helmet: 2, golden_chestplate: 5, golden_leggings: 3, golden_boots: 1,
    chainmail_helmet: 2, chainmail_chestplate: 5, chainmail_leggings: 4, chainmail_boots: 1,
    turtle_helmet: 2,
    iron_helmet: 2, iron_chestplate: 6, iron_leggings: 5, iron_boots: 2,
    diamond_helmet: 3, diamond_chestplate: 8, diamond_leggings: 6, diamond_boots: 3,
    netherite_helmet: 3, netherite_chestplate: 8, netherite_leggings: 6, netherite_boots: 3,
  };

  function getEquippedArmorPoints() {
    let pts = 0;
    try {
      const slots = bot.inventory?.slots;
      if (!slots) return 0;
      for (let i = 5; i <= 8; i++) {
        const name = slots[i]?.name;
        if (name && ARMOR_VALUE_MAP[name]) pts += ARMOR_VALUE_MAP[name];
      }
    } catch {
      // ignore
    }
    return pts;
  }

  /**
   * Kiểm tra tầm nhìn 3D nhanh từ 1 điểm bất kỳ tới 1 mục tiêu (4 điểm mẫu).
   */
  function hasLineOfSightFromPoint(fromPos, targetPos, targetHeight = 1.8) {
    if (!getBlockSafe || !isPassableBlock || !fromPos || !targetPos) return true;
    const eyeX = fromPos.x;
    const eyeY = fromPos.y + 1.62;
    const eyeZ = fromPos.z;
    const tgtX = targetPos.x;
    const tgtY = targetPos.y + targetHeight * 0.55;
    const tgtZ = targetPos.z;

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

  /**
   * Kiểm tra tầm nhìn 3D nhanh (4 điểm mẫu) tránh đánh xuyên tường/hàng rào.
   */
  function hasLineOfSightToEntity(pos, target) {
    if (!target || !target.position) return true;
    const targetHeight = typeof target.height === 'number' && target.height > 0.3 ? target.height : 1.8;
    return hasLineOfSightFromPoint(pos, target.position, targetHeight);
  }

  /**
   * Quét siêu nhanh 8 hướng (tốn < 0.2ms) để tìm chỗ nấp sau thân cây / gò đất / góc tường
   * cắt đứt ngay tầm ngắm của Skeleton / Pillager / Bogged / Witch mà không phải chạy đuổi xa!
   */
  function findQuickCoverYaw(pos, shooterEntity) {
    if (!shooterEntity?.position || !getBlockSafe || !isPassableBlock) return null;
    const shooterPos = shooterEntity.position;
    const shooterHeight =
      typeof shooterEntity.height === 'number' && shooterEntity.height > 0.3 ? shooterEntity.height : 1.8;
    const awayFromShooter = Math.atan2(-(pos.x - shooterPos.x), -(pos.z - shooterPos.z));

    let bestYaw = null;
    let bestScore = -Infinity;
    const offsets = [0, 0.55, -0.55, 1.1, -1.1, 1.57, -1.57];
    for (let i = 0; i < offsets.length; i++) {
      const candYaw = normalizeAngle(awayFromShooter + offsets[i]);
      const stepCheck = isDirectionSafeStep(bot, pos, candYaw, 1.05, true);
      if (!stepCheck.safe) continue;

      // Kiểm tra điểm cách 3.5 và 5.2 block xem có khuất tầm bắn xạ thủ không
      for (const probeDist of [3.4, 5.2]) {
        const px = pos.x - Math.sin(candYaw) * probeDist;
        const pz = pos.z - Math.cos(candYaw) * probeDist;
        const testPos = { x: px, y: pos.y, z: pz };
        if (!hasLineOfSightFromPoint(testPos, shooterPos, shooterHeight)) {
          const distFromShooter = Math.hypot(px - shooterPos.x, pz - shooterPos.z);
          const score = 40 - probeDist * 3.5 + distFromShooter * 0.6 - Math.abs(offsets[i]) * 2.5;
          if (score > bestScore) {
            bestScore = score;
            bestYaw = candYaw;
          }
          break;
        }
      }
    }
    return bestYaw;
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

  function findIncomingProjectile(pos, maxDist = 11.5) {
    if (!bot.entities) return null;
    let best = null;
    let bestDist = maxDist;
    for (const id of Object.keys(bot.entities)) {
      const e = bot.entities[id];
      if (!e || !e.position || !e.name) continue;
      if (!INCOMING_PROJECTILES.has(e.name)) continue;
      const dx = pos.x - e.position.x;
      const dy = pos.y + 1.0 - e.position.y;
      const dz = pos.z - e.position.z;
      const dist = Math.hypot(dx, dy, dz);
      if (dist > bestDist || dist < 0.4) continue;
      const vx = e.velocity?.x || 0;
      const vy = e.velocity?.y || 0;
      const vz = e.velocity?.z || 0;
      const speed = Math.hypot(vx, vy, vz);
      if (speed < 0.12) continue;
      // Chỉ tính tên/lọ thuốc/cầu lửa đang bay HƯỚNG VỀ PHÍA BOT
      const approachDot = (vx * dx + vy * dy + vz * dz) / (speed * dist);
      if (approachDot > 0.45) {
        bestDist = dist;
        best = { entity: e, dist };
      }
    }
    return best;
  }

  function findClosestImmediateThreat(maxMeleeDist = 8.5, maxRangedDist = 15.5) {
    if (!bot.entity || !bot.entity.position) return null;
    const pos = bot.entity.position;
    let closest = null;
    let bestEffectiveDist = Infinity;
    for (const id of Object.keys(bot.entities)) {
      const e = bot.entities[id];
      if (!e || e === bot.entity || !e.position || !e.name) continue;
      const isCreeper = e.name === 'creeper';
      const isExtreme = EXTREME_AVOID_MOBS.has(e.name);
      const isHazardEnt = HAZARD_ENTITIES.has(e.name);
      const isRanged = RANGED_HOSTILES.has(e.name);
      const isMelee = MELEE_HOSTILES.has(e.name);
      if (!isCreeper && !isExtreme && !isHazardEnt && !isRanged && !isMelee) continue;

      const d = Math.hypot(e.position.x - pos.x, e.position.z - pos.z);
      const dy = Math.abs(e.position.y - pos.y);
      const limit = isExtreme ? 16.5 : isHazardEnt ? 5.2 : isRanged ? maxRangedDist : maxMeleeDist;
      const maxDy = isRanged || isExtreme ? 6.5 : 3.5;
      if (d > limit || dy > maxDy) continue;
      if (isRanged && d > 10.5 && !hasLineOfSightToEntity(pos, e)) continue;

      const effDist = isExtreme || isHazardEnt ? d * 0.75 : isRanged ? d * 1.15 : d;
      if (effDist < bestEffectiveDist) {
        bestEffectiveDist = effDist;
        closest = { entity: e, dist: d, isRanged, isCreeper, isExtreme, isHazardEnt };
      }
    }
    return closest;
  }

  /**
   * Chạy mỗi nhịp TRONG KHI ĐANG ĂN (bot.consume()):
   * - Nếu có quái tầm xa hoặc tên đang bay tới -> di chuyển chéo zig-zag né tên trong lúc ăn!
   * - Nếu có nhiều quái -> chạy tránh trọng tâm toàn bộ đàn quái, tuyệt đối không đứng yên chịu đấm.
   */
  function moveWhileEatingTick(pos) {
    const now = Date.now();
    bot.setControlState('sprint', false);
    if (now > rangedZigZagUntil) {
      rangedZigZagDir = -rangedZigZagDir;
      rangedZigZagUntil = now + randomInt(450, 780);
    }

    const threats = collectCombatThreats(now, true);
    const allNear = [...threats.creepers, ...threats.meleeClose, ...threats.rangedActive];
    if (allNear.length > 0) {
      let escapeYaw = computeMultiThreatAwayYaw(pos, allNear);
      if (threats.rangedActive.length > 0 || threats.incomingProjectile) {
        // Bẻ góc chéo ±55° khỏi đường đạn để không ăn tên sau lưng khi đang nhai thức ăn
        escapeYaw = normalizeAngle(escapeYaw + rangedZigZagDir * 0.96);
      }
      steerTowardYaw3D(escapeYaw, false, true);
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
  // 3. Quét toàn diện 360° mối nguy: Creeper, quái tầm xa, quái cận chiến & săn Zombie
  // ---------------------------------------------------------------------------
  function collectCombatThreats(now, selfDefenseOnly = false) {
    const empty = {
      creepers: [],
      extremeThreats: [],
      hazardEntities: [],
      meleeClose: [],
      rangedActive: [],
      huntZombies: [],
      allActiveThreats: [],
      incomingProjectile: null,
      recentlyDamaged: false,
    };
    if (!bot.entity || !bot.entity.position || !bot.entities) return empty;

    for (const [id, expiresAt] of unreachableTargets.entries()) {
      if (now >= expiresAt) unreachableTargets.delete(id);
    }

    const pos = bot.entity.position;
    const recentlyDamaged = now - lastDamagedAt <= 6500;
    const incomingProjectile = findIncomingProjectile(pos, 11.5);
    const creepers = [];
    const extremeThreats = [];
    const hazardEntities = [];
    const meleeClose = [];
    const rangedActive = [];
    const huntZombies = [];
    const allActiveThreats = [];

    for (const id of Object.keys(bot.entities)) {
      const e = bot.entities[id];
      if (!e || e === bot.entity || !e.position || !e.name) continue;

      const dxAbs = Math.abs(e.position.x - pos.x);
      const dzAbs = Math.abs(e.position.z - pos.z);
      const dyAbs = Math.abs(e.position.y - pos.y);
      const dist = Math.hypot(dxAbs, dzAbs);

      if (e.name === 'creeper') {
        if (dist <= 7.2 && dyAbs <= 4.5) {
          creepers.push({ entity: e, dist, dy: dyAbs, isRanged: false, isCreeper: true });
        }
        continue;
      }

      if (HAZARD_ENTITIES.has(e.name)) {
        const hazLimit = e.name === 'area_effect_cloud' ? 5.2 : 4.4;
        if (dist <= hazLimit && dyAbs <= 3.0) {
          hazardEntities.push({ entity: e, dist, dy: dyAbs, isHazard: true });
        }
        continue;
      }

      if (EXTREME_AVOID_MOBS.has(e.name)) {
        const extLimit = e.name === 'warden' || e.name === 'ravager' ? 18.0 : 15.5;
        if (dist <= extLimit && dyAbs <= 7.0) {
          const entry = { entity: e, dist, dy: dyAbs, isExtreme: true };
          extremeThreats.push(entry);
          allActiveThreats.push(entry);
        }
        continue;
      }

      if (RANGED_HOSTILES.has(e.name)) {
        const maxRanged = recentlyDamaged || incomingProjectile ? 18.0 : 14.8;
        if (dist > maxRanged || dyAbs > 6.5) continue;
        const los = hasLineOfSightToEntity(pos, e);
        // Nếu quái tầm xa đang nhìn thấy bot (có thể bắn!) hoặc ở gần <= 9.5 block -> ĐƯA VÀO DANH SÁCH NGUY HIỂM
        if (!los && dist > 9.5 && !recentlyDamaged) continue;
        const isToxic = e.name === 'witch' || e.name === 'bogged';
        const entry = {
          entity: e,
          dist,
          dy: dyAbs,
          isBaby: false,
          isRanged: true,
          isToxic,
          los,
          unreachable: unreachableTargets.has(e.id),
          score: 52 - dist * 2.2 + (los ? 10 : -15) + (isToxic ? 7 : 0),
        };
        rangedActive.push(entry);
        allActiveThreats.push(entry);
        continue;
      }

      if (MELEE_HOSTILES.has(e.name)) {
        const isBaby = Boolean(e.isBaby || (typeof e.height === 'number' && e.height < 1.2));
        const isDangerousMelee =
          e.name === 'vindicator' || e.name === 'wither_skeleton' || e.name === 'cave_spider' || e.name === 'vex';
        const detectRadius = isDangerousMelee ? 9.0 : 6.5;
        // Tự vệ với MỌI quái cận chiến trong bán kính phát hiện
        if (dist <= detectRadius && dyAbs <= 3.8) {
          const los = dist <= 6.5 ? hasLineOfSightToEntity(pos, e) : true;
          const entry = {
            entity: e,
            dist,
            dy: dyAbs,
            isBaby,
            isRanged: false,
            isDangerousMelee,
            los,
            unreachable: unreachableTargets.has(e.id),
            score:
              56 -
              dist * 4.2 +
              (dist <= 3.3 ? 18 : 0) +
              (isBaby ? 9 : 0) +
              (isDangerousMelee ? 12 : 0) +
              (los ? 4 : -18),
          };
          meleeClose.push(entry);
          allActiveThreats.push(entry);
        }

        // Chủ động săn Zombie trên mặt đất trong hộp 20x4x20 (chỉ khi không ở chế độ tự vệ thuần)
        if (
          !selfDefenseOnly &&
          config.enableMobCombat &&
          ZOMBIE_TARGETS.has(e.name) &&
          !unreachableTargets.has(e.id) &&
          dxAbs <= HUNT_HALF_XZ &&
          dzAbs <= HUNT_HALF_XZ &&
          dyAbs <= HUNT_HALF_Y &&
          isOpenToSky(bot, e.position.x, Math.floor(e.position.y + 0.15), e.position.z, 20)
        ) {
          const los = dist <= 6.0 ? hasLineOfSightToEntity(pos, e) : true;
          huntZombies.push({
            entity: e,
            dist,
            dy: dyAbs,
            isBaby,
            isRanged: false,
            los,
            unreachable: false,
            score:
              42 -
              dist * 3.1 +
              (dist <= 3.4 ? 14 : 0) +
              (activeMobId !== null && e.id === activeMobId && dist <= 4.2 ? 4 : 0) +
              (isBaby && dist < 6.5 ? 8 : 0) +
              (los ? 0 : -14),
          });
        }
      }
    }

    creepers.sort((a, b) => a.dist - b.dist);
    extremeThreats.sort((a, b) => a.dist - b.dist);
    hazardEntities.sort((a, b) => a.dist - b.dist);
    meleeClose.sort((a, b) => b.score - a.score);
    rangedActive.sort((a, b) => b.score - a.score);
    huntZombies.sort((a, b) => b.score - a.score);

    return {
      creepers,
      extremeThreats,
      hazardEntities,
      meleeClose,
      rangedActive,
      huntZombies,
      allActiveThreats,
      incomingProjectile,
      recentlyDamaged,
    };
  }

  /**
   * Lùi / lách ngang an toàn (không lùi xuống vực/lava/cửa hang và KHÔNG đứng yên).
   * Hỗ trợ ép ưu tiên hướng lách ngang vuông góc với đường bắn của quái tầm xa!
   */
  function performSafeBackpedalOrStrafe(pos, awayYaw, preferredStrafeDir = null) {
    const strafePref = preferredStrafeDir !== null ? preferredStrafeDir : combatStrafeDir;
    const backYaw = normalizeAngle(bot.entity.yaw + Math.PI);
    const backSafe = isDirectionSafeStep(bot, pos, backYaw, 0.92, true).safe;
    if (backSafe) {
      bot.setControlState('forward', false);
      bot.setControlState('sprint', false);
      bot.setControlState('back', true);
      const sideYaw = normalizeAngle(bot.entity.yaw + (strafePref < 0 ? Math.PI / 2 : -Math.PI / 2));
      const sideSafe = isDirectionSafeStep(bot, pos, sideYaw, 0.9, true).safe;
      bot.setControlState('left', sideSafe && strafePref < 0);
      bot.setControlState('right', sideSafe && strafePref > 0);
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
      const goLeft = leftSafe && (!rightSafe || strafePref <= 0);
      bot.setControlState('left', goLeft);
      bot.setControlState('right', !goLeft);
      return true;
    }

    return steerTowardYaw3D(awayYaw, false, false);
  }

  /**
   * Tung 1 đòn đẩy lùi phòng thủ tức thì vào quái cận chiến đang áp sát <= 2.96 block
   * (dùng khi đang rút lui hoặc tách bầy để không bị quái bám lưng cắn liên tục).
   */
  function tryEmergencyPeelHit(pos, meleeCandidate, now) {
    if (!meleeCandidate || !meleeCandidate.entity?.position) return false;
    const mob = meleeCandidate.entity;
    const aim = computeOptimalHitboxAim(pos, mob, meleeCandidate.isBaby);
    if (aim.surfaceDist3D > 2.96 || !hasLineOfSightToEntity(pos, mob)) return false;

    const cooldownReady = now - lastAttackAt >= nextAttackCooldownMs;
    if (!cooldownReady) return false;

    setLookTarget(aim.aimYaw, aim.aimPitch);
    const yawErr = Math.abs(normalizeAngle(aim.aimYaw - bot.entity.yaw));
    const pitchErr = Math.abs(aim.aimPitch - bot.entity.pitch);
    if (yawErr < 0.42 && pitchErr < 0.55) {
      releaseShield();
      lastAttackAt = now;
      nextAttackCooldownMs = computeNextCooldownMs();
      try {
        bot.attack(mob);
      } catch {
        // ignore
      }
      return true;
    }
    return false;
  }

  function handleZombieCombatTick(emergencyOnly = false, selfDefenseOnly = false) {
    if (!bot.entity || !bot.entity.position) return false;
    const pos = bot.entity.position;
    const now = Date.now();
    const health = typeof bot.health === 'number' ? bot.health : 20;

    if (shieldActive && now >= shieldBlockingUntil) {
      releaseShield();
    }

    if (now > rangedZigZagUntil) {
      rangedZigZagDir = -rangedZigZagDir;
      rangedZigZagUntil = now + randomInt(440, 780);
    }

    const threats = collectCombatThreats(now, selfDefenseOnly);

    // Nếu phát hiện tên/đạn đang bay tới -> đảo hướng zig-zag tức thì & giơ khiên nếu có
    if (threats.incomingProjectile && now - lastProjectileFlipAt >= 360) {
      lastProjectileFlipAt = now;
      rangedZigZagDir = -rangedZigZagDir;
      rangedZigZagUntil = now + randomInt(420, 700);
    }

    const armorPoints = getEquippedArmorPoints();
    const hasStrongGear = armorPoints >= 14 && getWeaponScore(bot.heldItem) >= 90;

    // 1. Ưu tiên TỐI THƯỢNG: Né Creeper, vùng thuốc độc/răng Evoker/cá nóc & quái SIÊU NGUY HIỂM (Warden, Ravager, Evoker, Piglin Brute...)
    if (threats.hazardEntities.length > 0) {
      releaseShield();
      clearChasePath();
      const awayHazYaw = computeMultiThreatAwayYaw(pos, [
        ...threats.hazardEntities,
        ...threats.creepers,
        ...threats.meleeClose,
      ]);
      logStageOnce(
        'AVOID_HAZARD',
        `Tránh vùng nguy hiểm (${threats.hazardEntities[0].entity.name}) — bước ra ngoài bán kính an toàn.`
      );
      steerTowardYaw3D(awayHazYaw, true, true);
      return true;
    }

    if (threats.extremeThreats.length > 0) {
      releaseShield();
      clearChasePath();
      const awayExtYaw = computeMultiThreatAwayYaw(pos, [
        ...threats.extremeThreats,
        ...threats.creepers,
        ...threats.meleeClose,
      ]);
      logStageOnce(
        'FLEE_EXTREME',
        `Phát hiện quái siêu nguy hiểm (${threats.extremeThreats[0].entity.name}) — không giao chiến, chạy thoát ngay!`
      );
      steerTowardYaw3D(normalizeAngle(awayExtYaw + rangedZigZagDir * 0.45), true, true);
      return true;
    }

    if (threats.creepers.length > 0 && threats.creepers[0].dist <= 6.5) {
      releaseShield();
      clearChasePath();
      const avoidList = [...threats.creepers, ...threats.meleeClose, ...threats.rangedActive];
      let escapeYaw = computeMultiThreatAwayYaw(pos, avoidList);
      if (threats.rangedActive.length > 0) {
        escapeYaw = normalizeAngle(escapeYaw + rangedZigZagDir * 0.55);
      }
      logStageOnce('FLEE_CREEPER', 'Có Creeper gần — chạy giãn cách né nổ an toàn.');
      steerTowardYaw3D(escapeYaw, true, true);
      return true;
    }

    const meleeReachable = threats.meleeClose.filter((m) => !m.unreachable);
    const rangedReachable = threats.rangedActive.filter((r) => !r.unreachable && r.dy <= 2.4);
    const rangedDangerous = threats.rangedActive.filter((r) => r.los || r.dist <= 11.5);
    const totalImmediateCount = threats.meleeClose.length + rangedDangerous.length;

    // 1.5. Đánh giá quái ĐỘC / ILLAGER CỰC ĐAU (Vindicator rìu phá khiên, Cave Spider, Wither Skeleton, Witch):
    // Nếu gặp Vindicator mà chưa đủ giáp cứng/máu khỏe, hoặc gặp >=2 con độc/wither -> chủ động rút giãn cách!
    const dangerousLethalMelee = threats.meleeClose.filter((m) => m.isDangerousMelee);
    const shouldFleeLethalMelee =
      dangerousLethalMelee.some(
        (m) =>
          (m.entity.name === 'vindicator' && (!hasStrongGear || health < 16)) ||
          ((m.entity.name === 'wither_skeleton' || m.entity.name === 'cave_spider') &&
            (dangerousLethalMelee.length >= 2 || health < 14))
      );

    // 2. Xử lý tình huống QUÁ TẢI / BỊ BẮN CHÉO / MÁU THẤP / XẠ THỦ Ở XA -> CẮT TẦM NHÌN HOẶC RÚT LUI THÔNG MINH!
    const isCrossfireOrSwarm =
      rangedDangerous.length >= 2 ||
      (rangedDangerous.length >= 1 && threats.meleeClose.length >= 2) ||
      threats.meleeClose.length >= 3 ||
      (health <= 11.5 && totalImmediateCount >= 2);

    const lowHpUnderFire =
      (health <= 8.5 && threats.allActiveThreats.length > 0) ||
      (emergencyOnly && health <= 12.5 && (rangedDangerous.length > 0 || threats.recentlyDamaged));

    // Giải pháp tối ưu cho quái tầm xa (Skeleton / Pillager / Bogged tên độc / Witch):
    // - KHÔNG chạy đuổi 12–18 block ăn thêm tên tốn thời gian!
    // - Nếu xạ thủ ở XA (Skeleton/Pillager > 10.0 block, Bogged > 7.5 block, Witch > 5.5 block),
    //   HOẶC đứng chênh cao/vướng địa hình, HOẶC máu < 13 -> NẤP SAU VẬT CẢN CẮT TẦM NGẮM hoặc CHẠY CHÉO RA NGOÀI TẦM BẮN!
    // - Chỉ lao vào đánh dứt điểm nhanh khi xạ thủ ở GẦN và đứng lẻ!
    const soloShooter =
      threats.meleeClose.length === 0 && threats.rangedActive.length > 0 ? threats.rangedActive[0] : null;
    const maxWorthRushDist =
      !config.enableMobCombat || !soloShooter
        ? 0
        : soloShooter.entity.name === 'witch'
          ? hasStrongGear && health >= 16
            ? 5.5
            : 0
          : soloShooter.entity.name === 'bogged'
            ? hasStrongGear && health >= 15
              ? 7.5
              : 4.5
            : health >= 13
              ? 10.0
              : 5.5;

    const shouldBreakLosInsteadOfChasing = Boolean(
      !emergencyOnly &&
        soloShooter &&
        (soloShooter.los || threats.recentlyDamaged || threats.incomingProjectile) &&
        (soloShooter.dist > maxWorthRushDist ||
          soloShooter.dy > 2.4 ||
          soloShooter.unreachable ||
          rangedReachable.length === 0)
    );

    if (shouldFleeLethalMelee || isCrossfireOrSwarm || lowHpUnderFire || shouldBreakLosInsteadOfChasing) {
      if (now >= retreatUntil) {
        retreatUntil = now + (shouldBreakLosInsteadOfChasing ? randomInt(1600, 2400) : randomInt(2500, 3600));
        if (shouldFleeLethalMelee) {
          logStageOnce(
            'FLEE_LETHAL',
            `Gặp quái sát thương/độc mạnh (${dangerousLethalMelee[0].entity.name}) — chạy giãn cách an toàn!`
          );
        } else if (shouldBreakLosInsteadOfChasing && soloShooter) {
          logStageOnce(
            'BREAK_LOS_RANGED',
            `Quái tầm xa (${soloShooter.entity.name}, cách ${soloShooter.dist.toFixed(1)} block) quá xa/nguy hiểm để đuổi — tìm vật cản cắt tầm bắn hoặc chạy chéo thoát tầm!`
          );
        } else if (isCrossfireOrSwarm) {
          logStageOnce(
            'DISENGAGE_MULTI',
            `Phát hiện ${totalImmediateCount} quái vây/bắn chéo (${rangedDangerous.length} tầm xa, ${threats.meleeClose.length} cận chiến) — chạy zig-zag tách lẻ tránh bị hội đồng!`
          );
        } else {
          logStageOnce(
            'LOW_HP_RETREAT',
            `Máu thấp (${Math.round(health)}/20) — chạy giãn cách zig-zag để vừa đi vừa ăn hồi máu.`
          );
        }
      }
    }

    if (now < retreatUntil && threats.allActiveThreats.length > 0) {
      clearChasePath();
      const closestMelee = threats.meleeClose[0] || null;
      const closestRanged = threats.rangedActive[0] || null;

      // Nếu đã giãn cách đủ xa quái cận chiến & có đồ ăn -> vừa chạy zig-zag vừa ăn hồi máu ngay!
      if ((!closestMelee || closestMelee.dist >= 4.2) && findEdibleFood() && now >= nextEatRetryAt) {
        void tryAutoEat();
        moveWhileEatingTick(pos);
        return true;
      }

      // Khi rút lui khỏi xạ thủ (KHÔNG phải Witch thuốc xuyên khiên & KHÔNG có Vindicator rìu phá khiên gần) -> giơ khiên đỡ tên bay tới
      const hasShieldBreakerNear = Boolean(
        closestMelee && closestMelee.entity.name === 'vindicator' && closestMelee.dist <= 4.5
      );
      if (
        closestRanged &&
        closestRanged.entity.name !== 'witch' &&
        !hasShieldBreakerNear &&
        hasShieldInOffhand() &&
        threats.incomingProjectile &&
        (!closestMelee || closestMelee.dist > 3.2)
      ) {
        if (raiseShieldBriefly(randomInt(300, 460), now)) {
          setLookTarget(
            Math.atan2(-(closestRanged.entity.position.x - pos.x), -(closestRanged.entity.position.z - pos.z)),
            0
          );
        }
      }

      // Nếu đang né xạ thủ đứng lẻ -> ưu tiên nấp sau cây/gò đất cắt tầm ngắm trong ~1 giây!
      let awayAllYaw = null;
      if (!closestMelee && closestRanged && closestRanged.los) {
        awayAllYaw = findQuickCoverYaw(pos, closestRanged.entity);
      }
      if (awayAllYaw === null) {
        awayAllYaw = computeMultiThreatAwayYaw(pos, [...threats.allActiveThreats, ...threats.creepers]);
        if (threats.rangedActive.length > 0 || threats.incomingProjectile) {
          // Chạy chéo ±48° để vừa thoát tầm 17 block thật nhanh vừa né tên sau lưng!
          awayAllYaw = normalizeAngle(awayAllYaw + rangedZigZagDir * 0.84);
        }
      }

      // Vừa rút vừa đẩy lùi nhanh nếu có con cận chiến áp sát lưng <= 2.95 block (không dừng lại đánh nhau!)
      let peeled = false;
      if (!emergencyOnly && closestMelee && closestMelee.dist <= 3.05) {
        peeled = tryEmergencyPeelHit(pos, closestMelee, now);
      }

      steerTowardYaw3D(awayAllYaw, true, !shieldActive && !peeled);
      return true;
    }

    // Nếu đang ở chế độ emergencyOnly (đang làm lệnh người dùng) mà bị bắn lẻ nhưng máu vẫn khỏe:
    // không bỏ dở nhiệm vụ!
    if (emergencyOnly || !config.enableMobCombat) return false;

    // 3. CHỌN MỤC TIÊU THÔNG MINH THEO CHIẾN THUẬT ĐA MỤC TIÊU:
    //    - Ưu tiên A: Vừa có quái cận chiến gần VỪA có quái tầm xa -> HẠ/ĐẨY LÙI CẬN CHIẾN TRƯỚC (kết hợp đi ngang né tên!)
    //    - Ưu tiên B: Có quái cận chiến áp sát -> tự vệ đẩy lùi con gần nhất ngay
    //    - Ưu tiên C: Quái tầm xa đứng lẻ TRONG TẦM ĐÁNH NHANH (<= maxWorthRushDist) -> ÁP SÁT NHANH DỨT ĐIỂM GỌN!
    //    - Ưu tiên D: Săn Zombie trên mặt đất (nếu không ở chế độ tự vệ thuần)
    let primary = null;
    let combatMode = 'melee'; // 'melee' | 'mixed_peel' | 'ranged_rush'
    let activeShooterToDodge = null;

    if (meleeReachable.length > 0 && rangedDangerous.length > 0) {
      primary = meleeReachable[0];
      combatMode = 'mixed_peel';
      activeShooterToDodge = rangedDangerous[0];
    } else if (meleeReachable.length > 0) {
      primary = meleeReachable[0];
      combatMode = 'melee';
    } else if (rangedReachable.length > 0 && rangedReachable[0].dist <= maxWorthRushDist) {
      const shooter = rangedReachable[0];
      // Không lao vào xạ thủ nếu có Creeper đứng cản gần xạ thủ!
      const creeperNearShooter = threats.creepers.some(
        (c) =>
          Math.hypot(
            c.entity.position.x - shooter.entity.position.x,
            c.entity.position.z - shooter.entity.position.z
          ) <= 6.2
      );
      if (creeperNearShooter) {
        const awayYaw = computeMultiThreatAwayYaw(pos, [...threats.creepers, shooter]);
        steerTowardYaw3D(normalizeAngle(awayYaw + rangedZigZagDir * 0.75), true, true);
        return true;
      }
      primary = shooter;
      combatMode = 'ranged_rush';
      activeShooterToDodge = shooter;
    } else if (!selfDefenseOnly && threats.huntZombies.length > 0) {
      primary = threats.huntZombies[0];
      combatMode = 'melee';
    }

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
          logStageOnce('LOOT_FLESH', 'Đang nhặt vật phẩm rơi trên mặt đất...');
          steerTowardPointSmart(drop.position, false, false);
          return true;
        }
      }
      return false;
    }

    // 4. Đổi mục tiêu tức thì (Dynamic Peel) nếu đang đuổi con xa mà có con cận chiến khác áp sát mặt <= 3.1 block!
    if (meleeReachable.length > 0 && primary.entity.id !== meleeReachable[0].entity.id) {
      const urgentFlanker = meleeReachable[0];
      if (urgentFlanker.dist <= 3.15 && urgentFlanker.dist < primary.dist - 0.3) {
        primary = urgentFlanker;
        combatMode = rangedDangerous.length > 0 ? 'mixed_peel' : 'melee';
      }
    }

    const target = primary.entity;
    const dist = primary.dist;
    const isBaby = Boolean(primary.isBaby);
    const isRangedTarget = Boolean(primary.isRanged);

    // 5. Khóa mục tiêu sắc bén (xoay mặt nhìn thẳng trước khi đánh — hợp lệ 100%, không đánh sau lưng)
    if (activeMobId !== target.id) {
      activeMobId = target.id;
      targetAcquiredAt = now;
      targetFirstSwingAt = now + randomInt(30, 65);
      targetBestDist = dist;
      clearChasePath();
      nextAttackCooldownMs = computeNextCooldownMs();
      const modeDesc =
        combatMode === 'ranged_rush'
          ? 'chạy zig-zag né tên áp sát phản công'
          : combatMode === 'mixed_peel'
            ? 'hạ quái cận chiến trước trong khi đi ngang né tên'
            : 'giữ combo đẩy lùi chuẩn tầm';
      log(
        'COMBAT',
        `Khóa mục tiêu ${isBaby ? 'Zombie con' : target.name} (cách ${dist.toFixed(1)} block) — ${modeDesc}.`
      );
      equipBestGearIfAvailable().catch(() => {});
    } else {
      if (dist < targetBestDist - 0.45) {
        targetBestDist = dist;
        targetAcquiredAt = now;
      } else if (dist > 3.5 && now - targetAcquiredAt > 5200) {
        unreachableTargets.set(target.id, now + 14000);
        log('COMBAT', `Không tiếp cận được ${target.name} sau 5.2 giây (vướng tường/vách đá) — tạm bỏ qua.`);
        activeMobId = null;
        clearChasePath();
        return false;
      }
    }

    const nearbyMeleePack = meleeReachable.filter((c) => c.dist <= 5.4);
    const isPackFight = nearbyMeleePack.length >= 2;

    // Giơ khiên đỡ nhanh nếu đang đối mặt xạ thủ ở xa và có mũi tên đang bay tới
    if (
      activeShooterToDodge &&
      dist > 3.6 &&
      hasShieldInOffhand() &&
      threats.incomingProjectile &&
      (!meleeReachable[0] || meleeReachable[0].dist > 3.3)
    ) {
      if (raiseShieldBriefly(randomInt(340, 520), now)) {
        const sdx = activeShooterToDodge.entity.position.x - pos.x;
        const sdz = activeShooterToDodge.entity.position.z - pos.z;
        setLookTarget(Math.atan2(-sdx, -sdz), 0);
        bot.setControlState('forward', false);
        bot.setControlState('sprint', false);
        return true;
      }
    }

    // 6. Ngắm đúng điểm gần nhất trên hộp va chạm (AABB) kèm dự đoán vận tốc 1.5 tick
    const aim = computeOptimalHitboxAim(pos, target, isBaby);
    const aimYaw = normalizeAngle(aim.aimYaw + randomBetween(-0.018, 0.018));
    const aimPitch = Math.max(-1.05, Math.min(1.05, aim.aimPitch + randomBetween(-0.014, 0.014)));
    setLookTarget(aimYaw, aimPitch);

    const los = hasLineOfSightToEntity(pos, target);
    const minSafeDist = isRangedTarget ? 1.55 : isBaby ? 2.6 : 2.52;
    const maxLegalSurfaceReach = 2.96;

    if (now > combatStrafeUntil) {
      combatStrafeDir = Math.random() < 0.5 ? -1 : 1;
      combatStrafeUntil = now + (isRangedTarget ? randomInt(300, 520) : randomInt(380, 760));
    }

    // Nếu đang ở chế độ mixed_peel (vừa đánh cận chiến vừa né xạ thủ) -> ép hướng lách ngang vuông góc tia bắn xạ thủ!
    let antiArrowStrafeDir = combatStrafeDir;
    if (combatMode === 'mixed_peel' && activeShooterToDodge?.entity?.position) {
      const shooterYaw = Math.atan2(
        -(activeShooterToDodge.entity.position.x - pos.x),
        -(activeShooterToDodge.entity.position.z - pos.z)
      );
      const rel = normalizeAngle(shooterYaw - bot.entity.yaw);
      // Lách ngang vuông góc với hướng xạ thủ + đảo chiều định kỳ để cắt đường đạn
      antiArrowStrafeDir = Math.abs(rel) < 0.7 ? rangedZigZagDir : rel > 0 ? -1 : 1;
    }

    // 7. Điều khiển vị trí chiến thuật theo từng tình huống
    if (!los || aim.surfaceDist3D > 3.05) {
      clearShieldIfAttackReady(now);
      if (isRangedTarget && los && dist > 3.1 && dist <= 10.5) {
        // PHẢN CÔNG QUÁI TẦM XA Ở GẦN: Sprint chéo góc hẹp (±28°–34°) để đóng khoảng cách CỰC NHANH trong < 2 giây!
        const directYaw = Math.atan2(-(target.position.x - pos.x), -(target.position.z - pos.z));
        const zigZagAngle = dist > 6.0 ? 0.56 : 0.42;
        const approachYaw = normalizeAngle(directYaw + rangedZigZagDir * zigZagAngle);
        const zigSafe = isDirectionSafeStep(bot, pos, approachYaw, 1.05, true);
        if (zigSafe.safe) {
          clearChasePath();
          applyNonStopMovement(pos, approachYaw, zigSafe.kind, true, true);
        } else {
          steerTowardPointSmart(target.position, true, true);
        }
      } else {
        const shouldSprintApproach = dist > 3.8 && !isPackFight;
        steerTowardPointSmart(target.position, shouldSprintApproach, los);
      }
    } else if (isRangedTarget) {
      // ĐÃ ÁP SÁT QUÁI TẦM XA (<= 3.05 block): Quấn vòng tròn gắt quanh xạ thủ để làm loạn góc bắn của nó!
      clearChasePath();
      const leftYaw = normalizeAngle(bot.entity.yaw + Math.PI / 2);
      const rightYaw = normalizeAngle(bot.entity.yaw - Math.PI / 2);
      const leftSafe = isDirectionSafeStep(bot, pos, leftYaw, 0.9, true).safe;
      const rightSafe = isDirectionSafeStep(bot, pos, rightYaw, 0.9, true).safe;
      const goLeft = leftSafe && (!rightSafe || rangedZigZagDir < 0);
      bot.setControlState('back', dist < minSafeDist);
      bot.setControlState('forward', dist > 2.25);
      bot.setControlState('sprint', now < wTapUntil && dist > 2.1);
      bot.setControlState('left', goLeft && leftSafe);
      bot.setControlState('right', !goLeft && rightSafe);
    } else if (isPackFight) {
      // Bị 2 quái cận chiến vây: thả diều lùi ra khỏi trọng tâm CẢ ĐÀN để dồn thành 1 hàng và đẩy lùi từng con
      const awayPackYaw = computeMultiThreatAwayYaw(pos, nearbyMeleePack);
      clearChasePath();
      if (dist < 2.95) {
        performSafeBackpedalOrStrafe(pos, awayPackYaw, antiArrowStrafeDir);
      } else {
        bot.setControlState('forward', false);
        bot.setControlState('sprint', false);
        bot.setControlState('back', false);
        const sideYaw = normalizeAngle(bot.entity.yaw + (antiArrowStrafeDir < 0 ? Math.PI / 2 : -Math.PI / 2));
        if (isDirectionSafeStep(bot, pos, sideYaw, 0.9, true).safe) {
          bot.setControlState('left', antiArrowStrafeDir < 0);
          bot.setControlState('right', antiArrowStrafeDir > 0);
        }
      }
    } else if (dist < minSafeDist || now < postHitBackUntil) {
      // Quái cận chiến áp sát dưới 2.52 block hoặc vừa tung đòn -> LÙI + LÁCH NGANG NGAY (ưu tiên né đường bắn nếu có xạ thủ!)
      clearChasePath();
      const awayYaw = Math.atan2(-(pos.x - target.position.x), -(pos.z - target.position.z));
      performSafeBackpedalOrStrafe(pos, awayYaw, antiArrowStrafeDir);
    } else {
      // Vùng combo vàng: bám chân trên mặt đất (KHÔNG nhảy đánh!) + W-tap đẩy lùi + đi ngang né tên nếu có xạ thủ
      clearChasePath();
      const wTapping = now < wTapUntil;
      bot.setControlState('back', false);
      bot.setControlState('forward', wTapping && dist > 2.58);
      bot.setControlState('sprint', wTapping && dist > 2.62 && !shieldActive);

      let finalStrafe = antiArrowStrafeDir;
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

    // 8. Tung đòn chuẩn xác tuyệt đối (hợp lệ 100%: xoay mặt đúng mục tiêu & trong tầm <= 2.96 block AABB)
    const yawErr = Math.abs(normalizeAngle(aimYaw - bot.entity.yaw));
    const pitchErr = Math.abs(aimPitch - bot.entity.pitch);
    const cooldownReady = now - lastAttackAt >= nextAttackCooldownMs && now >= targetFirstSwingAt;

    if (los && aim.surfaceDist3D <= maxLegalSurfaceReach && yawErr < 0.36 && pitchErr < 0.48 && cooldownReady) {
      releaseShield();
      lastAttackAt = now;
      nextAttackCooldownMs = computeNextCooldownMs();

      // W-tap sprint-reset đúng tick tung đòn để tối đa lực đẩy lùi hợp lệ
      if (!isPackFight && dist >= (isRangedTarget ? 1.8 : 2.35)) {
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
        bot.attack(target);
      } catch {
        // ignore
      }

      // Với quái cận chiến: lùi nhẹ sau đòn để né tầm cắn; với quái tầm xa: tiếp tục áp sát vòng tròn không thả khoảng trống cho nó bắn!
      if (!isRangedTarget && dist < 2.85) {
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

    // Ưu tiên 1: Tự ăn khi đói (nếu quái cận chiến đang đứng sát < 3.8 block thì chạy bứt ra tối đa 1.1s rồi vừa đi vừa ăn ngay!)
    if (findEdibleFood() && now >= nextEatRetryAt) {
      const threat = findClosestImmediateThreat(3.8, 0);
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

    // Ưu tiên 2: Né Creeper, rút lui zig-zag khi bị vây/bắn chéo, phản công quái tầm xa & tự vệ/săn quái cận chiến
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
    lastKnownHealth = typeof bot.health === 'number' ? bot.health : 20;
    lastDamagedAt = 0;
    lastProjectileFlipAt = 0;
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
    const now = Date.now();
    if (isEating || activeMobId !== null || now < retreatUntil || now - lastDamagedAt <= 6500) {
      return true;
    }
    return Boolean(findClosestImmediateThreat(9.5, 16.5));
  }

  return {
    tick,
    resetOnSpawn,
    stop,
    equipBestArmorAndGear: (opts) => equipBestGearIfAvailable(opts),
    isBusy: () => isEating || activeMobId !== null || Date.now() < retreatUntil,
    isCombatUrgent: () => isEating || activeMobId !== null || Date.now() < retreatUntil,
    hasNearbyThreat,
  };
}

module.exports = {
  createSurvivalController,
  getWeaponBaseCooldownMs,
  computeOptimalHitboxAim,
  computeMultiThreatAwayYaw,
  EXTREME_AVOID_MOBS,
  HAZARD_ENTITIES,
  RANGED_HOSTILES,
  MELEE_HOSTILES,
  TOXIC_OR_LETHAL_MOBS,
};
