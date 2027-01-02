'use strict';

// =============================================================================
// Hệ thống kỹ năng PvP nâng cao & MLG Đáp đất giảm/triệt tiêu sát thương rơi
// - MLG Clutch thông minh: ưu tiên tuyệt đối vật phẩm 0% sát thương rơi trước
//   (xô nước, tuyết bột, slime, mạng nhện, cầu gió, giàn giáo, dây xoắn, thang),
//   CHỈ dùng rơm / mật ong / giường khi KHÔNG có vật phẩm 0% sát thương!
// - Tự múc lại nước / tuyết bột sau khi đáp đất an toàn.
// - Kỹ thuật PvP đủ đồ:
//   + Phá khiên đối thủ bằng Rìu -> đổi ngược về Kiếm/Mace combo
//   + Đập Chùy Mace (chỉ rút Mace khi rơi từ trên xuống mục tiêu nằm dưới chân
//     trong tầm đập, hỗ trợ nhảy Wind Charge + bay cánh Elytra đập Mace!)
//   + Đinh ba Riptide lướt nước/mưa (lướt áp sát hoặc phóng lên trời đập Mace)
//   + Bọc Totem tay phụ tức thì khi Totem vừa vỡ
//   + Crystal PvP chuẩn cao thủ (Hit-Crystal: chỉ nổ khi chân đối thủ lộ/bị hất tung & chân bot dán đất được che kín, khóa nhảy lúc nổ!)
//   + Anchor PvP (Mỏ neo hồi sinh + Đá phát sáng ở Overworld/End: đặt Mỏ neo -> nạp 1 Glowstone -> đặt khối che chân -> đổi tay kích nổ!)
//   + Nhảy đánh chí mạng (Crit), nén khoảng cách bằng Ender Pearl / Cobweb
// =============================================================================

const { Vec3 } = require('vec3');
const { findPlaceableBlock } = require('./blockPlacer');
const { digBlockReliably } = require('./digHelper');

const ZERO_DAMAGE_GROUND_BLOCKS = new Set([
  'water',
  'flowing_water',
  'slime_block',
  'cobweb',
  'powder_snow',
  'sweet_berry_bush',
  'twisting_vines',
  'twisting_vines_plant',
  'weeping_vines',
  'ladder',
  'vine',
]);

// Thứ tự ưu tiên vật phẩm đáp đất MLG:
// Tier 1 = 0% sát thương rơi (LUÔN ưu tiên trước!)
// Tier 2 = giảm 50–80% sát thương rơi (CHỈ dùng khi không có món nào thuộc Tier 1!)
const MLG_CLUTCH_SPECS = [
  { name: 'water_bucket', tier: 1, kind: 'bucket', skipInNether: true, damageReduction: 1.0, triggerHeight: 4.2 },
  { name: 'powder_snow_bucket', tier: 1, kind: 'bucket', skipInNether: false, damageReduction: 1.0, triggerHeight: 4.2 },
  { name: 'slime_block', tier: 1, kind: 'place_top', skipInNether: false, damageReduction: 1.0, triggerHeight: 4.1 },
  { name: 'cobweb', tier: 1, kind: 'place_top', skipInNether: false, damageReduction: 1.0, triggerHeight: 4.1 },
  { name: 'wind_charge', tier: 1, kind: 'use_down', skipInNether: false, damageReduction: 1.0, triggerHeight: 3.6 },
  { name: 'scaffolding', tier: 1, kind: 'place_top_sneak', skipInNether: false, damageReduction: 1.0, triggerHeight: 4.0 },
  { name: 'twisting_vines', tier: 1, kind: 'place_top', skipInNether: false, damageReduction: 1.0, triggerHeight: 4.0 },
  { name: 'ladder', tier: 1, kind: 'place_wall', skipInNether: false, damageReduction: 1.0, triggerHeight: 4.0 },
  // Tier 2: Rơm / Mật ong / Giường — CHỈ dùng khi không có bất kỳ món Tier 1 nào!
  { name: 'hay_block', tier: 2, kind: 'place_top', skipInNether: false, damageReduction: 0.8, triggerHeight: 4.1 },
  { name: 'honey_block', tier: 2, kind: 'place_top', skipInNether: false, damageReduction: 0.8, triggerHeight: 4.1 },
  { name: '_bed', suffix: true, tier: 2, kind: 'place_top', skipInNether: true, skipInEnd: true, damageReduction: 0.5, triggerHeight: 4.0 },
  // Phương án cuối khi rơi vực quá sâu (>= 10 block) & còn đủ máu chịu 5 sát thương pearl
  { name: 'ender_pearl', tier: 3, kind: 'use_down', skipInNether: false, minFallDist: 10.0, minHealth: 7.0, damageReduction: 0.9, triggerHeight: 5.2 },
];

function getItemEnchantLevel(item, enchantName) {
  if (!item || !enchantName) return 0;
  const target = String(enchantName).toLowerCase().replace(/^minecraft:/, '');
  try {
    if (Array.isArray(item.enchants)) {
      for (let i = 0; i < item.enchants.length; i++) {
        const e = item.enchants[i];
        const n = String(e?.name || e?.id || '').toLowerCase().replace(/^minecraft:/, '');
        if (n === target) return Number(e.lvl || e.level || 1);
      }
    }
    const nbtEnch = item.nbt?.value?.Enchantments?.value?.value;
    if (Array.isArray(nbtEnch)) {
      for (let i = 0; i < nbtEnch.length; i++) {
        const idRaw = nbtEnch[i]?.id?.value || '';
        const n = String(idRaw).toLowerCase().replace(/^minecraft:/, '');
        if (n === target) return Number(nbtEnch[i]?.lvl?.value || 1);
      }
    }
  } catch {
    // ignore
  }
  return 0;
}

function getDimensionKind(bot) {
  const dim = String(bot?.game?.dimension || '').toLowerCase();
  if (dim.includes('nether')) return 'nether';
  if (dim.includes('end')) return 'end';
  return 'overworld';
}

function isPlayerCreativeOrSpectator(bot, playerName) {
  if (!bot?.players || !playerName) return false;
  const lower = String(playerName).toLowerCase();
  for (const [name, p] of Object.entries(bot.players)) {
    if (name.toLowerCase() !== lower) continue;
    const gm = p?.gamemode;
    if (gm === 1 || gm === 3) return true;
    if (typeof gm === 'string') {
      const g = gm.toLowerCase();
      if (g === 'creative' || g === 'spectator') return true;
    }
    return false;
  }
  return false;
}

/**
 * Kiểm tra mục tiêu (người chơi) có đang giơ khiên đỡ đòn hay không (để rút Rìu phá khiên!).
 */
function isTargetBlockingWithShield(target) {
  if (!target) return false;
  try {
    const mainHand = target.heldItem?.name || target.equipment?.[0]?.name || '';
    const offHand = target.equipment?.[1]?.name || '';
    const holdsShield = mainHand === 'shield' || offHand === 'shield';
    if (!holdsShield) return false;
    const meta = target.metadata;
    if (Array.isArray(meta)) {
      // MC 1.16–1.21: index 8 = LivingEntity hand states bitmask (bit 0 = is hand active)
      const handFlags = typeof meta[8] === 'number' ? meta[8] : 0;
      if ((handFlags & 0x01) !== 0) return true;
    }
    if (target.usingItem === true) return true;
  } catch {
    // ignore
  }
  return false;
}

/**
 * Kiểm tra điều kiện CHUẨN để rút Chùy Mace đập mục tiêu:
 * - Bot đang rơi từ trên xuống (vy < -0.18 & đã rơi >= 1.5 block)
 * - Mục tiêu nằm phía DƯỚI chân bot (pos.y >= target.y + 0.65)
 * - Mục tiêu nằm đúng trong tầm đập hợp lệ của Mace (ngang <= 3.35, 3D <= 3.15)
 */
function canExecuteMaceSmashNow(pos, velocity, target, fallDistance, surfaceDist3D) {
  if (!pos || !target?.position) return false;
  const vy = typeof velocity?.y === 'number' ? velocity.y : 0;
  if (vy >= -0.18) return false;
  if (fallDistance < 1.5) return false;
  const heightAboveTarget = pos.y - target.position.y;
  if (heightAboveTarget < 0.65) return false;
  const horizDist = Math.hypot(target.position.x - pos.x, target.position.z - pos.z);
  if (horizDist > 3.35) return false;
  if (typeof surfaceDist3D === 'number' && surfaceDist3D > 3.15) return false;
  return true;
}

/**
 * Quét tìm mặt đất đầu tiên bên dưới chân bot để tính chính xác khoảng cách rơi và thời điểm đặt đồ MLG.
 */
function scanGroundBelow(bot, pos, getBlockSafe, isPassableBlock, maxDepth = 48) {
  const sampleOffsets = [
    [0, 0],
    [0.28, 0.28],
    [0.28, -0.28],
    [-0.28, 0.28],
    [-0.28, -0.28],
  ];
  const seenCols = new Set();
  const cols = [];
  for (let i = 0; i < sampleOffsets.length; i++) {
    const cx = Math.floor(pos.x + sampleOffsets[i][0]);
    const cz = Math.floor(pos.z + sampleOffsets[i][1]);
    const key = `${cx},${cz}`;
    if (seenCols.has(key)) continue;
    seenCols.add(key);
    cols.push([cx, cz]);
  }

  const startY = Math.floor(pos.y - 0.05);
  let bestUnsafe = null;
  let bestSafe = null;

  for (let ci = 0; ci < cols.length; ci++) {
    const [bx, bz] = cols[ci];
    for (let y = startY; y >= startY - maxDepth; y--) {
      const blk = getBlockSafe(bot, bx, y, bz);
      if (!blk || !blk.name) continue;
      if (ZERO_DAMAGE_GROUND_BLOCKS.has(blk.name)) {
        const hit = {
          block: blk,
          groundTopY: y + 1,
          heightAboveGround: Math.max(0, pos.y - (y + 1)),
          alreadySafe: true,
        };
        if (!bestSafe || hit.groundTopY > bestSafe.groundTopY) bestSafe = hit;
        break;
      }
      if (!isPassableBlock(blk)) {
        const hit = {
          block: blk,
          groundTopY: y + 1,
          heightAboveGround: Math.max(0, pos.y - (y + 1)),
          alreadySafe: false,
        };
        if (!bestUnsafe || hit.groundTopY > bestUnsafe.groundTopY) bestUnsafe = hit;
        break;
      }
    }
  }

  // Nếu có góc hitbox chạm bờ cứng CAO HƠN hoặc NGANG bằng vũng nước bên dưới -> ưu tiên cảnh báo MLG theo bờ cứng!
  if (bestUnsafe && (!bestSafe || bestUnsafe.groundTopY >= bestSafe.groundTopY)) {
    return bestUnsafe;
  }
  return bestSafe || bestUnsafe || null;
}

/**
 * Chọn vật phẩm MLG đáp đất TỐI ƯU NHẤT trong túi đồ:
 * - LUÔN ưu tiên nhóm 0% sát thương rơi (nước, tuyết bột, slime, mạng nhện, cầu gió, giàn giáo, dây xoắn, thang)
 * - CHỈ chọn nhóm giảm sát thương (rơm hay_block, mật ong, giường) khi KHÔNG có bất kỳ món 0% sát thương nào!
 * - Tự tránh nước ở Nether và tránh giường ở Nether/End!
 */
function selectBestClutchItem(bot, predictedFallDist, options = {}) {
  if (!bot?.inventory) return null;
  const dim = getDimensionKind(bot);
  const health = typeof bot.health === 'number' ? bot.health : 20;
  const hasAdjacentWall = Boolean(options.hasAdjacentWall);
  const allowPearl = Boolean(options.allowPearl);

  const inventoryItems = typeof bot.inventory.items === 'function' ? bot.inventory.items() : [];
  const candidates = [];
  if (bot.heldItem) candidates.push(bot.heldItem);
  for (let i = 0; i < inventoryItems.length; i++) {
    if (inventoryItems[i]) candidates.push(inventoryItems[i]);
  }
  if (candidates.length === 0) return null;

  for (let s = 0; s < MLG_CLUTCH_SPECS.length; s++) {
    const spec = MLG_CLUTCH_SPECS[s];
    if (spec.name === 'ender_pearl' && !allowPearl) continue;
    if (spec.skipInNether && dim === 'nether') continue;
    if (spec.skipInEnd && dim === 'end') continue;
    if (spec.kind === 'place_wall' && !hasAdjacentWall) continue;
    if (spec.minFallDist && predictedFallDist < spec.minFallDist) continue;
    if (spec.minHealth && health < spec.minHealth) continue;

    const match = candidates.find((it) =>
      spec.suffix ? Boolean(it.name && it.name.endsWith(spec.name)) : it.name === spec.name
    );
    if (match) {
      return { item: match, spec };
    }
  }
  return null;
}

function findItemByName(bot, name) {
  if (!bot?.inventory) return null;
  if (bot.heldItem?.name === name) return bot.heldItem;
  const items = typeof bot.inventory.items === 'function' ? bot.inventory.items() : [];
  return items.find((it) => it && it.name === name) || null;
}

/**
 * Kiểm tra bot có đang mang vật phẩm MLG 0% sát thương rơi (ưu tiên xô nước / tuyết bột / slime / cobweb / wind_charge) hay không.
 * Dùng cho bộ tìm đường A* 3D quyết định có được phép nhảy rơi MLG xuống vách sâu hay không.
 */
function hasZeroDamageMlgItem(bot) {
  const pick = selectBestClutchItem(bot, 12, { hasAdjacentWall: false });
  if (!pick || !pick.spec || pick.spec.tier !== 1) return false;
  return (
    pick.spec.kind === 'bucket' ||
    pick.spec.name === 'slime_block' ||
    pick.spec.name === 'cobweb' ||
    pick.spec.name === 'wind_charge'
  );
}

function findBestAxeInInventory(bot) {
  const order = ['netherite_axe', 'diamond_axe', 'iron_axe', 'stone_axe', 'golden_axe', 'wooden_axe'];
  const items = typeof bot?.inventory?.items === 'function' ? bot.inventory.items() : [];
  const all = bot?.heldItem ? [bot.heldItem, ...items] : items;
  for (let i = 0; i < order.length; i++) {
    const found = all.find((it) => it && it.name === order[i]);
    if (found) return found;
  }
  return null;
}

function findBestChestplateInInventory(bot) {
  const order = [
    'netherite_chestplate',
    'diamond_chestplate',
    'iron_chestplate',
    'chainmail_chestplate',
    'golden_chestplate',
    'leather_chestplate',
  ];
  const items = typeof bot?.inventory?.items === 'function' ? bot.inventory.items() : [];
  for (let i = 0; i < order.length; i++) {
    const found = items.find((it) => it && it.name === order[i]);
    if (found) return found;
  }
  return null;
}

function findRiptideTrident(bot) {
  const items = typeof bot?.inventory?.items === 'function' ? bot.inventory.items() : [];
  const all = bot?.heldItem ? [bot.heldItem, ...items] : items;
  for (let i = 0; i < all.length; i++) {
    const it = all[i];
    if (it && it.name === 'trident' && getItemEnchantLevel(it, 'riptide') > 0) {
      return { item: it, level: getItemEnchantLevel(it, 'riptide') };
    }
  }
  return null;
}

function findLoyaltyTrident(bot) {
  const items = typeof bot?.inventory?.items === 'function' ? bot.inventory.items() : [];
  const all = bot?.heldItem ? [bot.heldItem, ...items] : items;
  for (let i = 0; i < all.length; i++) {
    const it = all[i];
    if (it && it.name === 'trident' && getItemEnchantLevel(it, 'loyalty') > 0) {
      return { item: it, level: getItemEnchantLevel(it, 'loyalty') };
    }
  }
  return null;
}

function createPvpSkillsController(bot, deps) {
  const {
    log,
    isAlive,
    isShuttingDown,
    getBlockSafe,
    isPassableBlock,
    isSolidBlock,
    isWaterBlock,
    isOpenToSky,
    isDirectionSafeStep,
    normalizeAngle,
    triggerShortJump,
    setManualLookLock,
    setLookTarget,
    equipBestWeapon,
  } = deps;

  // Trạng thái theo dõi rơi & MLG đáp đất (2 pha: Pre-Arm + Velocity-Adaptive Burst)
  let fallPeakY = null;
  let clutchBusy = false;
  let lastClutchAt = 0;
  let pendingBucketScoop = null; // { x, y, z, bucketType, placedAt }
  let scaffoldingSneakUntil = 0;
  let preArmEquipBusy = false;
  let lastPreArmAt = 0;
  let mlgBurstCount = 0;
  let mlgPreArmed = false;
  let lastWaterPlaceSent = null; // { x, y, z, at } — chống bấm đúp múc ngược nước giữa trời khi server phản hồi set_slot chậm!

  // Trạng thái kỹ năng PvP nâng cao (Mace, Wind Charge, Elytra dive, Riptide, Shield-break, Pearl, Cobweb)
  let maceSwapActive = false;
  let lastWindBounceAt = 0;
  let windBounceBusy = false;

  let elytraState = null; // null | { phase: 'launch'|'climb'|'dive', startedAt, targetId, boostedAt, savedChestName }
  let lastElytraDiveAt = 0;

  let riptideBusy = false;
  let lastRiptideAt = 0;
  let lastTridentThrowAt = 0;
  let lastPearlAt = 0;
  let pearlBusy = false;
  let lastCobwebAt = 0;
  let cobwebBusy = false;
  let cobwebBackoffUntil = 0;
  let cobwebEscapeBusy = false;
  let lastCobwebEscapeAt = 0;
  let boxEscapeBusy = false;
  let lastBoxEscapeAt = 0;
  let boxWaterClimbUntil = 0;
  let boxWaterClimbYaw = 0;
  let boxPillarFailCount = 0;
  let boxPillarFailResetAt = 0;
  let ninjaBridgeBusy = false;
  let lastNinjaBridgeAt = 0;
  let lastCrystalAt = 0;
  let crystalBusy = false;
  let crystalFailStreak = 0;
  let crystalBackoffUntil = 0;
  let lastAnchorAt = 0;
  let anchorBusy = false;
  let anchorFailStreak = 0;
  let anchorBackoffUntil = 0;
  let lastPlacedAnchor = null; // { x, y, z, at } — ghi nhớ Mỏ neo vừa đặt để tái sử dụng/kích nổ, không đặt bừa bãi!
  let blastJumpLockUntil = 0;
  let lastLaunchTarget = null; // { id, at } — đối thủ vừa bị chém/nổ hất tung lên không (cửa sổ Hit-Crystal!)
  let lastAxeBreakAt = 0;
  let lastTotemSwapAt = 0;
  let potionBusy = false;
  let lastPotionAt = 0;
  let fireExtinguishBusy = false;
  let lastFireExtinguishAt = 0;
  const targetShieldBrokenUntil = new Map();

  // Trạng thái Khiên phản xạ đỡ End Crystal (hoạt động cả khi tay phụ cầm Totem bằng cách giơ khiên tay chính!)
  let crystalShieldActive = false;
  let crystalShieldOffhand = false;
  let crystalShieldUntil = 0;
  let crystalShieldEquipBusy = false;
  let lastCrystalShieldAt = 0;
  let crystalShieldEntityId = null;
  let crystalShieldStareStartAt = 0;
  let crystalEvadeState = null; // null | { crystalId, until }
  const crystalShieldIgnoreUntil = new Map(); // crystalId -> expiresAt (phá thế giằng co 2 bot ôm Crystal)

  // Trạng thái bắn Cung / Nỏ tầm trung-xa có tính đón hướng & độ rơi tên
  let bowChargeState = null; // null | { weaponName, startedAt, chargeMs, targetId }
  let bowEquipBusy = false;
  let lastBowShotAt = 0;

  // Cấu hình kiểu đánh PvP & bật/tắt từng kỹ năng (dễ chỉnh từ mod TouchSMP / lệnh !kieupvp / !caidat)
  let pvpStyle = 'full'; // 'full' | 'sword' | 'crystal' | 'bow' | 'defensive'
  const skillConfig = {
    crystal: true,
    pearl: true,
    ninja: true,
    bow: true,
    mace: true,
    cobweb: true,
  };

  // Bộ đệm túi đồ 1 tick (<= 45ms) giúp giảm ~75% cấp phát mảng thừa trên CPU 0.1 vCPU
  let invCacheAt = 0;
  let invCacheList = [];
  function getInvItemsCached(now = Date.now()) {
    if (now - invCacheAt <= 45 && invCacheList) return invCacheList;
    invCacheAt = now;
    try {
      invCacheList = typeof bot.inventory?.items === 'function' ? bot.inventory.items() : [];
    } catch {
      invCacheList = [];
    }
    return invCacheList;
  }

  function findItemInCachedList(items, name) {
    if (!Array.isArray(items) || !name) return null;
    for (let i = 0; i < items.length; i++) {
      if (items[i] && items[i].name === name) return items[i];
    }
    return null;
  }

  function setPvpStyle(styleName) {
    const clean = String(styleName || '').toLowerCase().trim();
    const map = {
      full: 'full',
      toandien: 'full',
      all: 'full',
      sword: 'sword',
      kiem: 'sword',
      melee: 'sword',
      crystal: 'crystal',
      cpvp: 'crystal',
      bow: 'bow',
      cung: 'bow',
      ranged: 'bow',
      defensive: 'defensive',
      thu: 'defensive',
      phongthu: 'defensive',
      safe: 'defensive',
    };
    const resolved = map[clean];
    if (!resolved) return null;
    pvpStyle = resolved;
    if (resolved === 'full') {
      skillConfig.crystal = true;
      skillConfig.pearl = true;
      skillConfig.ninja = true;
      skillConfig.bow = true;
      skillConfig.mace = true;
      skillConfig.cobweb = true;
    } else if (resolved === 'sword') {
      skillConfig.crystal = false;
      skillConfig.pearl = false;
      skillConfig.ninja = true;
      skillConfig.bow = false;
      skillConfig.mace = true;
      skillConfig.cobweb = true;
    } else if (resolved === 'crystal') {
      skillConfig.crystal = true;
      skillConfig.pearl = true;
      skillConfig.ninja = true;
      skillConfig.bow = false;
      skillConfig.mace = false;
      skillConfig.cobweb = true;
    } else if (resolved === 'bow') {
      skillConfig.crystal = false;
      skillConfig.pearl = true;
      skillConfig.ninja = false;
      skillConfig.bow = true;
      skillConfig.mace = false;
      skillConfig.cobweb = true;
    } else if (resolved === 'defensive') {
      skillConfig.crystal = true;
      skillConfig.pearl = true;
      skillConfig.ninja = false;
      skillConfig.bow = true;
      skillConfig.mace = false;
      skillConfig.cobweb = true;
    }
    return pvpStyle;
  }

  function setPvpSkillFlag(key, enabled) {
    if (!Object.prototype.hasOwnProperty.call(skillConfig, key)) return false;
    skillConfig[key] = Boolean(enabled);
    return true;
  }

  function getPvpConfig() {
    return {
      style: pvpStyle,
      skills: { ...skillConfig },
    };
  }

  function pruneCaches(now = Date.now()) {
    for (const [k, exp] of targetShieldBrokenUntil.entries()) {
      if (now >= exp) targetShieldBrokenUntil.delete(k);
    }
    for (const [k, exp] of crystalShieldIgnoreUntil.entries()) {
      if (now >= exp) crystalShieldIgnoreUntil.delete(k);
    }
    invCacheAt = 0;
  }

  function toVec3(face) {
    if (!face) return new Vec3(0, 1, 0);
    if (typeof face.plus === 'function' && typeof face.scaled === 'function') return face;
    return new Vec3(Number(face.x) || 0, Number(face.y) || 0, Number(face.z) || 0);
  }

  /**
   * Đặt khối / kích hoạt mặt khối TỐC ĐỘ CAO KHÔNG BAO GIỜ TREO 5 GIÂY như bot.placeBlock/placeEntity mặc định của Mineflayer!
   * - Ưu tiên bot._genericPlace (gửi gói block_place trực tiếp, trả về ngay lập tức).
   * - Nếu không có _genericPlace, bọc bot.placeBlock bằng timeout cứng <= timeoutMs để không bao giờ kẹt tay cầm cục block!
   */
  async function placeFaceFastNoHang(referenceBlock, face, timeoutMs = 200, opts = {}) {
    if (!referenceBlock) return false;
    const faceVec = toVec3(face);
    const forceLook = opts.forceLook !== undefined ? opts.forceLook : true;
    try {
      if (typeof bot._genericPlace === 'function') {
        await Promise.race([
          bot._genericPlace(referenceBlock, faceVec, { forceLook, swingArm: 'right' }),
          new Promise((_, reject) => setTimeout(() => reject(new Error('place_timeout')), timeoutMs)),
        ]);
        return true;
      }
      if (typeof bot.placeBlock === 'function') {
        await Promise.race([
          bot.placeBlock(referenceBlock, faceVec),
          new Promise((_, reject) => setTimeout(() => reject(new Error('place_timeout')), timeoutMs)),
        ]);
        return true;
      }
      if (typeof bot.activateBlock === 'function') {
        await Promise.race([
          bot.activateBlock(referenceBlock, faceVec),
          new Promise((_, reject) => setTimeout(() => reject(new Error('place_timeout')), timeoutMs)),
        ]);
        return true;
      }
    } catch {
      return false;
    }
    return false;
  }

  function findAdjacentWallForLadder(pos, groundTopY) {
    const bx = Math.floor(pos.x);
    const bz = Math.floor(pos.z);
    const dirs = [
      { dx: 1, dz: 0, face: new Vec3(-1, 0, 0) },
      { dx: -1, dz: 0, face: new Vec3(1, 0, 0) },
      { dx: 0, dz: 1, face: new Vec3(0, 0, -1) },
      { dx: 0, dz: -1, face: new Vec3(0, 0, 1) },
    ];
    for (let dy = 0; dy <= 1; dy++) {
      const checkY = Math.floor(groundTopY) + dy;
      for (let i = 0; i < dirs.length; i++) {
        const d = dirs[i];
        const wall = getBlockSafe(bot, bx + d.dx, checkY, bz + d.dz);
        if (wall && isSolidBlock(wall)) {
          return { wallBlock: wall, face: d.face };
        }
      }
    }
    return null;
  }

  function getCurrentFallDistance(pos) {
    if (!pos || !bot.entity) return 0;
    if (bot.entity.onGround || bot.entity.isInWater) {
      fallPeakY = null;
      return 0;
    }
    if (fallPeakY === null || pos.y > fallPeakY) {
      fallPeakY = pos.y;
    }
    return Math.max(0, fallPeakY - pos.y);
  }

  function waitOnePhysicsTick(fallbackMs = 60) {
    return new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (bot && typeof bot.removeListener === 'function') {
          bot.removeListener('physicsTick', onTick);
        }
        resolve();
      };
      const onTick = () => {
        setTimeout(done, 8);
      };
      const timer = setTimeout(done, fallbackMs);
      if (bot && typeof bot.once === 'function') {
        bot.once('physicsTick', onTick);
      }
    });
  }

  const BUCKET_SCOOP_MAX_WINDOW_MS = 9500;
  const BUCKET_SCOOP_MAX_ATTEMPTS = 12;

  function toNotchianYawDeg(yawRad) {
    const deg = (((Math.PI - yawRad) * 180) / Math.PI) % 360;
    return deg < 0 ? deg + 360 : deg;
  }

  function toNotchianPitchDeg(pitchRad) {
    return (-pitchRad * 180) / Math.PI;
  }

  function flushServerLookPacket(yawRad, pitchRad) {
    if (!bot) return;
    if (bot.entity) {
      bot.entity.yaw = yawRad;
      bot.entity.pitch = pitchRad;
    }
    const client = bot._client;
    if (!client || typeof client.write !== 'function') return;
    if (client.state && client.state !== 'play') return;
    const onGround = Boolean(bot.entity?.onGround);
    try {
      client.write('look', {
        yaw: Math.fround(toNotchianYawDeg(yawRad)),
        pitch: Math.fround(toNotchianPitchDeg(pitchRad)),
        onGround,
        flags: { onGround, hasHorizontalCollision: undefined },
      });
    } catch {
      // ignore if mock or socket closing
    }
  }

  function isWaterloggedBlock(blk) {
    if (!blk || !blk.name || blk.name === 'water') return false;
    if (typeof blk.getProperties === 'function') {
      const props = blk.getProperties();
      if (props && (props.waterlogged === true || props.waterlogged === 'true')) {
        return true;
      }
    }
    return false;
  }

  function isWaterSourceBlock(blk) {
    if (!blk || !blk.name) return false;
    if (isWaterloggedBlock(blk)) return true;
    if (blk.name !== 'water') return false;
    if (typeof blk.getProperties === 'function') {
      const props = blk.getProperties();
      if (props && props.level !== undefined) {
        return Number(props.level) === 0;
      }
    }
    return blk.metadata === 0 || blk.metadata === undefined;
  }

  function findPlacedBucketBlock(pos, scoop) {
    if (!pos || !scoop) return null;
    const wantSnow = scoop.bucketType === 'powder_snow_bucket';
    const isMatch = (blk) => {
      if (!blk || !blk.name) return false;
      return wantSnow ? blk.name === 'powder_snow' : isWaterSourceBlock(blk);
    };

    // Ưu tiên 1: kiểm tra chính xác tọa độ đã ghi nhận khi đặt (nếu vẫn trong tầm với)
    const exact = getBlockSafe(bot, scoop.x, scoop.y, scoop.z);
    if (isMatch(exact)) {
      const eyeY = pos.y + (typeof bot.entity?.eyeHeight === 'number' ? bot.entity.eyeHeight : 1.62);
      const exactDist = Math.hypot(scoop.x + 0.5 - pos.x, scoop.y + 0.5 - eyeY, scoop.z + 0.5 - pos.z);
      if (exactDist <= 4.6) return exact;
    }

    // Ưu tiên 2: quét rộng quanh vị trí bot và điểm đặt (hỗ trợ cả nước nguồn, khối waterlogged và tuyết bột)
    const centers = [
      { cx: Math.floor(pos.x), cy: Math.floor(pos.y), cz: Math.floor(pos.z) },
      { cx: Math.floor(scoop.x), cy: Math.floor(scoop.y), cz: Math.floor(scoop.z) },
    ];
    const eyeY = pos.y + (typeof bot.entity?.eyeHeight === 'number' ? bot.entity.eyeHeight : 1.62);
    let best = null;
    let bestDist = Infinity;
    const seen = new Set();

    for (let c = 0; c < centers.length; c++) {
      const { cx, cy, cz } = centers[c];
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -4; dx <= 4; dx++) {
          for (let dz = -4; dz <= 4; dz++) {
            const bx = cx + dx;
            const by = cy + dy;
            const bz = cz + dz;
            const key = `${bx},${by},${bz}`;
            if (seen.has(key)) continue;
            seen.add(key);
            const blk = getBlockSafe(bot, bx, by, bz);
            if (!isMatch(blk)) continue;
            const d = Math.hypot(bx + 0.5 - pos.x, by + 0.5 - eyeY, bz + 0.5 - pos.z);
            if (d <= 4.6 && d < bestDist) {
              bestDist = d;
              best = blk;
            }
          }
        }
      }
    }
    return best;
  }

  function pickFaceTowardBot(pos, blk) {
    if (!pos || !blk?.position) return new Vec3(0, 1, 0);
    const eyeY = pos.y + (typeof bot.entity?.eyeHeight === 'number' ? bot.entity.eyeHeight : 1.62);
    const dx = pos.x - (blk.position.x + 0.5);
    const dy = eyeY - (blk.position.y + 0.5);
    const dz = pos.z - (blk.position.z + 0.5);
    if (dy >= 0.35) return new Vec3(0, 1, 0);
    if (Math.abs(dx) >= Math.abs(dz)) {
      return new Vec3(dx >= 0 ? 1 : -1, 0, 0);
    }
    return new Vec3(0, 0, dz >= 0 ? 1 : -1);
  }

  function computeScoopAimAngles(livePos, targetBlk, wantSnow, attemptNum = 1) {
    const eyeY = livePos.y + (typeof bot.entity?.eyeHeight === 'number' ? bot.entity.eyeHeight : 1.62);
    const bx = targetBlk.position.x;
    const by = targetBlk.position.y;
    const bz = targetBlk.position.z;
    const sameColumn = Math.floor(livePos.x) === bx && Math.floor(livePos.z) === bz && livePos.y >= by - 0.1;

    // Đứng trực tiếp trên/trong khối nguồn nước hoặc tuyết bột -> nhìn thẳng xuống tâm khối (an toàn tuyệt đối!)
    if (sameColumn && attemptNum <= 2) {
      const yaw = bot.entity ? bot.entity.yaw : 0;
      return { yaw, pitch: -Math.PI / 2 };
    }

    // Lệch nhẹ cao độ mục tiêu qua các lần thử để tránh vướng mép khối khi đứng cách 1–3 block
    const yOffsets = wantSnow ? [0.5, 0.75, 0.35, 0.62] : [0.55, 0.35, 0.72, 0.45];
    const yOff = yOffsets[(Math.max(1, attemptNum) - 1) % yOffsets.length];
    const tx = bx + 0.5;
    const ty = by + yOff;
    const tz = bz + 0.5;
    const dx = tx - livePos.x;
    const dy = ty - eyeY;
    const dz = tz - livePos.z;
    const horiz = Math.hypot(dx, dz);
    const yaw = horiz < 0.08 && bot.entity ? bot.entity.yaw : Math.atan2(-dx, -dz);
    const pitch = horiz < 0.08 ? -Math.PI / 2 : Math.max(-Math.PI / 2, Math.min(Math.PI / 2, Math.atan2(dy, horiz)));
    return { yaw, pitch };
  }

  function countItemsByName(name) {
    if (!bot?.inventory || typeof bot.inventory.items !== 'function') return 0;
    const items = bot.inventory.items();
    let total = 0;
    for (let i = 0; i < items.length; i++) {
      if (items[i] && items[i].name === name) {
        total += items[i].count || 1;
      }
    }
    return total;
  }

  function clearMovementForScoop() {
    try {
      bot.setControlState('forward', false);
      bot.setControlState('back', false);
      bot.setControlState('left', false);
      bot.setControlState('right', false);
      bot.setControlState('sprint', false);
      bot.setControlState('jump', false);
      bot.setControlState('sneak', false);
    } catch {
      // ignore
    }
  }

  async function equipEmptyBucketFast(emptyBucket) {
    if (!emptyBucket) return false;
    if (bot.heldItem?.name === 'bucket') return false;
    let slotChanged = false;
    if (
      typeof emptyBucket.slot === 'number' &&
      emptyBucket.slot >= 36 &&
      emptyBucket.slot <= 44 &&
      typeof bot.setQuickBarSlot === 'function'
    ) {
      const targetBar = emptyBucket.slot - 36;
      if (bot.quickBarSlot !== targetBar) {
        bot.setQuickBarSlot(targetBar);
        slotChanged = true;
      }
    }
    if (bot.heldItem?.name !== 'bucket' && typeof bot.equip === 'function') {
      await bot.equip(emptyBucket, 'hand');
      slotChanged = true;
    }
    return slotChanged;
  }

  /**
   * Tự động múc lại nước / tuyết bột sau khi MLG đáp đất hoặc xả nước thoát mạng nhện:
   * - KHÔNG xóa hàng đợi múc nếu gói tin set_slot (đổi xô nước -> xô rỗng) bị trễ ping từ server!
   * - Quét cả khối nước nguồn (level 0), khối bị ngập nước (waterlogged) và khối tuyết bột (powder_snow).
   * - Cầm xô rỗng, đồng bộ slot + ép gửi gói look chuẩn xác qua 1 physicsTick trước khi gửi use_item.
   * - Với tuyết bột hoặc khối waterlogged (hoặc lần thử lại >= 2 với nước): gửi đúng chuỗi block_place (forceLook='ignore') + activateItem() chuẩn Vanilla Client!
   * - Kiểm chứng thật bằng cả số xô trong túi lẫn trạng thái khối trước khi kết thúc (thử lại tối đa 8 lần trong 4.8 giây).
   */
  async function tryScoopPlacedLiquidAsync(now) {
    if (!pendingBucketScoop || clutchBusy) return;
    const scoop = pendingBucketScoop;
    const refTime = scoop.landedAt || scoop.placedAt;
    if (now - refTime < 120) return;
    if (now - (scoop.lastAttemptAt || 0) < 185) return;

    // Hết thời gian chờ hoặc quá số lần thử -> bỏ sạch để tránh kẹt
    if (now - scoop.placedAt > BUCKET_SCOOP_MAX_WINDOW_MS || (scoop.attempts || 0) >= BUCKET_SCOOP_MAX_ATTEMPTS) {
      pendingBucketScoop = null;
      if (typeof equipBestWeapon === 'function') {
        Promise.resolve(equipBestWeapon()).catch(() => {});
      }
      return;
    }

    const pos = bot.entity?.position;
    if (!pos) return;

    invCacheAt = 0;
    const emptyBucket = findItemByName(bot, 'bucket');
    const targetBlk = findPlacedBucketBlock(pos, scoop);

    if (!emptyBucket) {
      // QUAN TRỌNG: Trên server thật có ping 50–300ms, gói set_slot đổi water_bucket -> bucket
      // thường về CHẬM hơn lúc bot chạm nước vài tick! Tuyệt đối KHÔNG xóa pendingBucketScoop sớm!
      const waitElapsed = now - refTime;
      if (waitElapsed < 1500) {
        return;
      }
      // Sau 1.5s vẫn không hề có xô rỗng (tức là xô chưa từng xả ra hoặc đã múc từ trước) -> kết thúc sạch
      pendingBucketScoop = null;
      if (typeof equipBestWeapon === 'function') {
        Promise.resolve(equipBestWeapon()).catch(() => {});
      }
      return;
    }

    if (!targetBlk) {
      // Chờ server gửi chunk/blockUpdate hoặc bot đi bộ quay lại tầm múc — không xoá sớm sau 2.4s!
      if (now - refTime < 950) return;
      const eyeY = pos.y + (typeof bot.entity?.eyeHeight === 'number' ? bot.entity.eyeHeight : 1.62);
      const distSaved = Math.hypot(scoop.x + 0.5 - pos.x, scoop.y + 0.5 - eyeY, scoop.z + 0.5 - pos.z);
      if (distSaved > 11.5 || now - scoop.placedAt > 6500) {
        pendingBucketScoop = null;
        if (typeof equipBestWeapon === 'function') {
          Promise.resolve(equipBestWeapon()).catch(() => {});
        }
      }
      return;
    }

    // Cập nhật tọa độ khối mục tiêu thực tế tìm thấy để khóa góc nhìn chuẩn giữa các nhịp
    scoop.x = targetBlk.position.x;
    scoop.y = targetBlk.position.y;
    scoop.z = targetBlk.position.z;

    clutchBusy = true;
    scoop.attempts = (scoop.attempts || 0) + 1;
    scoop.lastAttemptAt = now;
    const wantSnow = scoop.bucketType === 'powder_snow_bucket';
    const targetIsWaterlogged = !wantSnow && isWaterloggedBlock(targetBlk);
    const prevFullCount = countItemsByName(scoop.bucketType);
    const prevEmptyCount = countItemsByName('bucket');

    try {
      if (typeof setManualLookLock === 'function') setManualLookLock(true);
      clearMovementForScoop();

      const slotChanged = await equipEmptyBucketFast(emptyBucket);
      if (slotChanged) {
        // Chờ 1 tick để server xác nhận gói held_item_slot (đã cầm xô rỗng) trước khi bấm múc
        await waitOnePhysicsTick(60);
      }

      const livePos = bot.entity?.position || pos;
      const { yaw, pitch } = computeScoopAimAngles(livePos, targetBlk, wantSnow, scoop.attempts);

      setLookTarget(yaw, pitch);
      if (typeof bot.look === 'function') {
        await bot.look(yaw, pitch, true).catch(() => {});
      }
      // Ép đồng bộ gói look tới server (tránh trường hợp Mineflayer bỏ qua gói look khi force=true hoặc delta=0)
      flushServerLookPacket(yaw, pitch);
      await waitOnePhysicsTick(65);
      clearMovementForScoop();
      // Đảm bảo góc nhìn trên client vẫn chính xác ngay trước khi gửi use_item (dùng cho rotation MC 1.21+)
      flushServerLookPacket(yaw, pitch);

      if (wantSnow || targetIsWaterlogged) {
        // Tuyết bột & khối waterlogged: chuẩn Vanilla Client gửi block_place (KHÔNG ghi đè góc nhìn!) rồi gửi use_item (BucketItem.use -> BucketPickup.pickupBlock)
        const face = pickFaceTowardBot(bot.entity?.position || livePos, targetBlk);
        await placeFaceFastNoHang(targetBlk, face, 120, { forceLook: 'ignore' });
        if (typeof bot.activateItem === 'function') {
          try {
            bot.activateItem();
          } catch {
            // ignore
          }
        }
      } else {
        // Nước nguồn: từ lần thử thứ 2 trở đi, gửi kèm block_place vào mặt trên khối rắn dưới đáy nước
        // đúng trình tự Vanilla Client (UseItemOn -> UseItem) cho các server Paper/GrimAC kiểm tra chặt!
        if (scoop.attempts >= 2) {
          const underBlk = getBlockSafe(bot, targetBlk.position.x, targetBlk.position.y - 1, targetBlk.position.z);
          if (underBlk && isSolidBlock(underBlk)) {
            await placeFaceFastNoHang(underBlk, new Vec3(0, 1, 0), 90, { forceLook: 'ignore' });
          }
        }
        if (typeof bot.activateItem === 'function') {
          bot.activateItem();
        }
      }

      if (typeof bot.swingArm === 'function') {
        try {
          bot.swingArm('right');
        } catch {
          // ignore
        }
      }
      // Xô không phải vật phẩm giữ chuột lâu (ăn/giơ khiên): trả cờ usingHeldItem về false để tránh bị kẹt tốc độ di chuyển!
      bot.usingHeldItem = false;

      // Chờ ~125ms để server xử lý gói tin và gửi lại set_slot + block_change
      await new Promise((r) => setTimeout(r, 125));

      invCacheAt = 0;
      const afterFullCount = countItemsByName(scoop.bucketType);
      const afterEmptyCount = countItemsByName('bucket');
      const blkAfter = getBlockSafe(bot, targetBlk.position.x, targetBlk.position.y, targetBlk.position.z);
      const blockGone = wantSnow ? blkAfter?.name !== 'powder_snow' : !isWaterSourceBlock(blkAfter);
      const bucketRefilled = afterFullCount > prevFullCount || afterEmptyCount < prevEmptyCount;

      if (bucketRefilled || (blockGone && !findPlacedBucketBlock(bot.entity?.position || livePos, scoop))) {
        pendingBucketScoop = null;
        log(
          'MLG',
          `Đã múc lại ${wantSnow ? 'tuyết bột' : 'nước'} vào xô thành công (lần thử ${scoop.attempts}).`
        );
      } else if (scoop.attempts >= BUCKET_SCOOP_MAX_ATTEMPTS) {
        pendingBucketScoop = null;
      }
    } catch {
      if ((scoop.attempts || 0) >= BUCKET_SCOOP_MAX_ATTEMPTS) {
        pendingBucketScoop = null;
      }
    } finally {
      if (typeof setManualLookLock === 'function') setManualLookLock(false);
      clutchBusy = false;
      if (!pendingBucketScoop && typeof equipBestWeapon === 'function') {
        Promise.resolve(equipBestWeapon()).catch(() => {});
      }
    }
  }

  /**
   * Thực thi MLG đáp đất (xô nước / tuyết bột / slime / mạng nhện / cầu gió / giàn giáo / thang / rơm).
   * - Với xô nước: gửi block_place lên mặt trên khối đất + activateItem() (use_item) rồi reset usingHeldItem.
   * - Với xô tuyết bột: CHỈ gửi block_place lên mặt trên khối đất (SolidBucketItem.useOn), tuyệt đối KHÔNG bắn
   *   activateItem() ngay sau đó để tránh vừa đặt tuyết bột đã vô tình múc ngược lại giữa không trung!
   */
  async function executeMlgClutchAsync(pick, groundInfo, wallInfo) {
    if (clutchBusy || !pick || !groundInfo) return;
    clutchBusy = true;
    lastClutchAt = Date.now();
    try {
      const { item, spec } = pick;
      const itemName = spec?.name || item?.name;
      if (typeof bot.equip === 'function' && bot.heldItem?.name !== itemName) {
        await bot.equip(item, 'hand');
      }

      const lookDownPitch = -Math.PI / 2;
      const aimYaw = bot.entity ? bot.entity.yaw : 0;
      setLookTarget(aimYaw, lookDownPitch);
      if (typeof bot.look === 'function') {
        await bot.look(aimYaw, lookDownPitch, true).catch(() => {});
      }
      flushServerLookPacket(aimYaw, lookDownPitch);

      if (spec.kind === 'use_down') {
        if (typeof bot.activateItem === 'function') {
          bot.activateItem();
          bot.usingHeldItem = false;
        }
        log('MLG', `Đáp đất bằng ${itemName} (cách đất ${groundInfo.heightAboveGround.toFixed(1)} block) — triệt tiêu sát thương rơi!`);
      } else if (spec.kind === 'bucket') {
        const landX = groundInfo.block?.position ? Math.floor(groundInfo.block.position.x) : Math.floor(bot.entity.position.x);
        const landY = Math.floor(groundInfo.groundTopY);
        const landZ = groundInfo.block?.position ? Math.floor(groundInfo.block.position.z) : Math.floor(bot.entity.position.z);

        // Nếu nước / tuyết bột đã xuất hiện ở điểm đáp (từ nhịp burst trước) -> KHÔNG bấm thêm để tránh múc ngược giữa trời!
        const existingAtLand = getBlockSafe(bot, landX, landY, landZ);
        const alreadyPlaced =
          itemName === 'powder_snow_bucket'
            ? existingAtLand?.name === 'powder_snow'
            : isWaterSourceBlock(existingAtLand);

        const pingMs = typeof bot.player?.ping === 'number' && bot.player.ping > 0 ? Math.min(350, bot.player.ping) : 80;
        const recentlySentSameWater =
          itemName === 'water_bucket' &&
          lastWaterPlaceSent &&
          lastWaterPlaceSent.x === landX &&
          lastWaterPlaceSent.y === landY &&
          lastWaterPlaceSent.z === landZ &&
          Date.now() - lastWaterPlaceSent.at < Math.max(240, pingMs + 100);

        if (!alreadyPlaced && !recentlySentSameWater) {
          if (itemName === 'powder_snow_bucket') {
            // Tuyết bột đặt bằng SolidBucketItem.useOn (block_place) — KHÔNG gọi activateItem() ngay sau đó!
            if (groundInfo.block) {
              await placeFaceFastNoHang(groundInfo.block, new Vec3(0, 1, 0), 110, { forceLook: 'ignore' });
            }
          } else {
            // Xô nước: CHỈ gửi 1 gói duy nhất (block_place lên mặt đất đích; CHỈ fallback activateItem nếu không có/lỗi placeFace)!
            // Tránh gửi cả 2 gói liên tiếp khiến gói thứ 2 múc ngược nước vừa đặt ngay giữa không trung khi ping > 0!
            let placedOk = false;
            if (groundInfo.block) {
              placedOk = await placeFaceFastNoHang(groundInfo.block, new Vec3(0, 1, 0), 90, { forceLook: 'ignore' });
            }
            if (placedOk) {
              lastWaterPlaceSent = { x: landX, y: landY, z: landZ, at: Date.now() };
            } else if (bot.heldItem?.name === 'water_bucket' && typeof bot.activateItem === 'function') {
              try {
                bot.activateItem();
                bot.usingHeldItem = false;
                lastWaterPlaceSent = { x: landX, y: landY, z: landZ, at: Date.now() };
              } catch {
                // ignore
              }
            }
          }
        }

        const nowMs = Date.now();
        if (pendingBucketScoop && pendingBucketScoop.bucketType === itemName) {
          pendingBucketScoop.x = landX;
          pendingBucketScoop.y = landY;
          pendingBucketScoop.z = landZ;
          pendingBucketScoop.placedAt = nowMs;
        } else {
          pendingBucketScoop = {
            x: landX,
            y: landY,
            z: landZ,
            bucketType: itemName,
            placedAt: nowMs,
            landedAt: 0,
            attempts: 0,
            lastAttemptAt: 0,
          };
        }
        if (mlgBurstCount <= 1) {
          log('MLG', `MLG đáp đất 0% sát thương bằng ${itemName} (cách đất ${groundInfo.heightAboveGround.toFixed(1)} block)!`);
        }
      } else if (spec.kind === 'place_wall' && wallInfo?.wallBlock) {
        await placeFaceFastNoHang(wallInfo.wallBlock, wallInfo.face, 140);
        log('MLG', `MLG bám tường bằng ${item.name} giảm sát thương rơi!`);
      } else {
        if (spec.kind === 'place_top_sneak') {
          scaffoldingSneakUntil = Date.now() + 650;
          bot.setControlState('sneak', true);
        }
        if (groundInfo.block) {
          await placeFaceFastNoHang(groundInfo.block, new Vec3(0, 1, 0), 140);
        }
        const tierLabel = spec.tier === 1 ? '0% sát thương' : `giảm ${Math.round(spec.damageReduction * 100)}% sát thương (dự phòng khi không có đồ 0%)`;
        log('MLG', `Đáp đất bằng ${item.name} (${tierLabel}) ở độ cao ${groundInfo.heightAboveGround.toFixed(1)} block!`);
      }
    } catch {
      // ignore server reject
    } finally {
      clutchBusy = false;
      const stillAirborne = Boolean(bot.entity && !bot.entity.onGround && !bot.entity.isInWater);
      if (!stillAirborne && !pendingBucketScoop && typeof equipBestWeapon === 'function') {
        Promise.resolve(equipBestWeapon()).catch(() => {});
      }
    }
  }

  /**
   * Vòng lặp kiểm tra đáp đất MLG 2 pha chạy ở 20 TPS (50ms) với quyền ưu tiên CAO NHẤT:
   * - Pha 1 (Pre-Arm): ngay khi đang rơi và dự báo độ rơi >= 3.5 block (cách đất <= 13.5 block),
   *   lập tức rút sẵn xô nước / vật phẩm MLG ra tay chính và khóa đầu nhìn thẳng xuống (-PI/2).
   * - Pha 2 (Velocity-Adaptive Burst): kích hoạt khi vào đúng tầm với server (<= 4.5 block),
   *   sau khi chạm đất/nước/tuyết sẽ khóa di chuyển & khóa góc nhìn tới khi múc lại xô xong hẳn!
   */
  function tickSafeLanding(now = Date.now(), opts = {}) {
    if (!isAlive() || isShuttingDown() || !bot.entity?.position) return false;

    // Bảo vệ Totem tay phụ ở tần số 20 TPS (ngay cả khi đang ăn Táo Vàng, đang rơi hoặc đang đào block!)
    ensureTotemOffhandUrgent(now);

    const pos = bot.entity.position;
    const feetBlk = getBlockSafe(bot, pos.x, pos.y, pos.z);
    const headBlk = getBlockSafe(bot, pos.x, pos.y + 1, pos.z);
    const inWater = Boolean(bot.entity.isInWater || isWaterBlock(feetBlk));
    const inPowderSnow = Boolean(feetBlk?.name === 'powder_snow' || headBlk?.name === 'powder_snow');

    // Tự động HỦY đập mạng nhện ngay ở 20 TPS nếu bot đã rời khỏi ô mạng nhện (tránh đứng chém mạng nhện sau khi đã thoát!)
    if (bot.targetDigBlock && bot.targetDigBlock.name === 'cobweb' && !findTrappingCobweb(pos)) {
      if (typeof bot.stopDigging === 'function') {
        try {
          bot.stopDigging();
        } catch {
          // ignore
        }
      }
    }
    const onGround = Boolean(bot.entity.onGround);
    const vy = typeof bot.entity.velocity?.y === 'number' ? bot.entity.velocity.y : 0;

    if (scaffoldingSneakUntil > 0 && now >= scaffoldingSneakUntil) {
      scaffoldingSneakUntil = 0;
      try {
        bot.setControlState('sneak', false);
      } catch {
        // ignore
      }
    }

    // Bảo vệ chống đuối nước: TẠM HOÃN múc xô (KHÔNG xóa lịch!) để bot nổi lên thở rồi quay lại múc sau
    const lowOxygenDefer = Boolean(pendingBucketScoop && typeof bot.oxygenLevel === 'number' && bot.oxygenLevel <= 6);

    // Trong PvP nguy kịch (máu rất thấp và không có Totem tay phụ): tạm hoãn múc xô 1 nhịp để ưu tiên sống sót/Pearl/Totem trước
    const liveHealth = typeof bot.health === 'number' ? bot.health : 20;
    const hasTotemOffhandNow = bot.inventory?.slots?.[45]?.name === 'totem_of_undying';
    const criticalPvpDefer = Boolean(
      pendingBucketScoop &&
      opts?.inPvp &&
      !hasTotemOffhandNow &&
      liveHealth <= 6.5
    );

    // Khi đang dùng nước làm thang bơi thoát hố bị giam -> CHỜ bot bơi vượt thành hố xong mới múc lại nước!
    const deferredForWaterClimb = Boolean(
      pendingBucketScoop &&
      typeof pendingBucketScoop.minExitY === 'number' &&
      pos.y < pendingBucketScoop.minExitY &&
      now - pendingBucketScoop.placedAt < 4200
    );

    // Xử lý múc lại xô nước/tuyết bột ngay cả khi bot khẽ nảy trong nước hoặc bị đẩy nhẹ (miễn không đang rơi tự do / ngạt / nguy kịch!)
    const canProcessScoopNow =
      Boolean(pendingBucketScoop) &&
      !lowOxygenDefer &&
      !criticalPvpDefer &&
      !deferredForWaterClimb &&
      (onGround ||
        inWater ||
        inPowderSnow ||
        (vy > -0.35 && (pendingBucketScoop.landedAt > 0 || now - pendingBucketScoop.placedAt >= 120)));

    if (onGround || inWater || inPowderSnow) {
      fallPeakY = null;
      mlgBurstCount = 0;
      lastWaterPlaceSent = null;
      if (maceSwapActive) {
        maceSwapActive = false;
        if (typeof equipBestWeapon === 'function') {
          Promise.resolve(equipBestWeapon()).catch(() => {});
        }
      }
      if (elytraState && now - elytraState.startedAt > 500) {
        restoreChestplateAfterElytra('đã hạ cánh an toàn');
      }
      if (pendingBucketScoop && !pendingBucketScoop.landedAt) {
        pendingBucketScoop.landedAt = now;
      }
    }

    if (canProcessScoopNow && pendingBucketScoop) {
      if (now - pendingBucketScoop.placedAt > BUCKET_SCOOP_MAX_WINDOW_MS) {
        pendingBucketScoop = null;
        if (typeof equipBestWeapon === 'function') {
          Promise.resolve(equipBestWeapon()).catch(() => {});
        }
      } else {
        const scoop = pendingBucketScoop;
        const targetBlk = findPlacedBucketBlock(pos, scoop);
        const aimPos = targetBlk?.position || new Vec3(scoop.x, scoop.y, scoop.z);
        const eyeY = pos.y + (typeof bot.entity?.eyeHeight === 'number' ? bot.entity.eyeHeight : 1.62);
        const distToLiquid = Math.hypot(aimPos.x + 0.5 - pos.x, aimPos.y + 0.5 - eyeY, aimPos.z + 0.5 - pos.z);

        // Giữ góc nhìn khóa thẳng vào vũng nước/tuyết bột giữa các nhịp để tickSmoothLook không quay đầu đi chỗ khác!
        const aimFakeBlk = targetBlk || { position: aimPos };
        const { yaw, pitch } = computeScoopAimAngles(pos, aimFakeBlk, scoop.bucketType === 'powder_snow_bucket', (scoop.attempts || 0) + 1);
        setLookTarget(yaw, pitch);

        const refTime = scoop.landedAt || scoop.placedAt;
        if (distToLiquid > 11.5 && now - refTime >= 600) {
          pendingBucketScoop = null;
          if (typeof equipBestWeapon === 'function') {
            Promise.resolve(equipBestWeapon()).catch(() => {});
          }
          return false;
        }

        if (distToLiquid > 4.0 && distToLiquid <= 8.5 && !clutchBusy) {
          // Bị đánh văng khỏi mép nước -> chủ động bước quay lại lấy xô nước khi vẫn an toàn!
          try {
            bot.setControlState('forward', true);
            bot.setControlState('back', false);
            bot.setControlState('left', false);
            bot.setControlState('right', false);
            bot.setControlState('sprint', false);
            bot.setControlState('jump', false);
          } catch {
            // ignore
          }
        } else {
          clearMovementForScoop();
        }

        if (now - refTime >= 120 && distToLiquid <= 4.6) {
          void tryScoopPlacedLiquidAsync(now);
        }
        return true;
      }
    }

    if (onGround || inWater || inPowderSnow) {
      if (mlgPreArmed && !pendingBucketScoop) {
        mlgPreArmed = false;
        if (typeof equipBestWeapon === 'function') {
          Promise.resolve(equipBestWeapon()).catch(() => {});
        }
      }
      return false;
    }

    // Đang trên không: liên tục ghi nhận đỉnh cao nhất của cú rơi
    if (fallPeakY === null || pos.y > fallPeakY) {
      fallPeakY = pos.y;
    }

    // Nếu đang ở giai đoạn bay lên của Elytra thì không MLG giữa trời
    if (elytraState && (elytraState.phase === 'launch' || elytraState.phase === 'climb')) {
      return false;
    }

    if (vy >= -0.18) return false;

    const groundInfo = scanGroundBelow(bot, pos, getBlockSafe, isPassableBlock, 52);
    if (!groundInfo || groundInfo.alreadySafe) return false;

    const predictedFall = fallPeakY - groundInfo.groundTopY;
    const health = typeof bot.health === 'number' ? bot.health : 20;
    const minDangerFall = health <= 10 ? 3.2 : 3.5;
    if (predictedFall < minDangerFall) return false;

    const wallInfo = findAdjacentWallForLadder(pos, groundInfo.groundTopY);
    const pick = selectBestClutchItem(bot, predictedFall, {
      hasAdjacentWall: Boolean(wallInfo),
      allowPearl: Boolean(opts?.inPvp && skillConfig.pearl),
    });
    if (!pick) return false;

    // PHA 1 (PRE-ARM): Rút sẵn xô nước / vật phẩm MLG & khóa đầu nhìn thẳng xuống trước khi tới gần mặt đất
    if (groundInfo.heightAboveGround <= 13.5) {
      mlgPreArmed = true;
      if (
        !preArmEquipBusy &&
        !clutchBusy &&
        now - lastPreArmAt >= 120 &&
        typeof bot.equip === 'function' &&
        bot.heldItem?.name !== pick.item.name
      ) {
        preArmEquipBusy = true;
        lastPreArmAt = now;
        Promise.resolve(bot.equip(pick.item, 'hand'))
          .catch(() => {})
          .finally(() => {
            preArmEquipBusy = false;
          });
      }
      setLookTarget(bot.entity.yaw, -Math.PI / 2);
      if (typeof bot.look === 'function' && Math.abs((bot.entity.pitch || 0) - -Math.PI / 2) > 0.16) {
        bot.look(bot.entity.yaw, -Math.PI / 2, true).catch(() => {});
      }
    }

    // PHA 2 (VELOCITY-ADAPTIVE BURST): Tính khoảng cách kích hoạt trong tầm với thực tế của server (<= 4.5 block)
    const absVy = Math.abs(vy);
    const baseTriggerH = pick.spec.triggerHeight || 4.2;
    const dynamicTriggerH =
      pick.spec.kind === 'bucket'
        ? Math.max(3.6, Math.min(4.45, absVy * 3.2 + 1.65))
        : Math.max(baseTriggerH, Math.min(5.2, absVy * 3.8 + 1.85));
    const burstCooldown = pick.spec.kind === 'bucket' ? 95 : 140;
    const maxBursts = pick.spec.kind === 'bucket' ? 4 : 6;

    if (
      !clutchBusy &&
      now - lastClutchAt >= burstCooldown &&
      groundInfo.heightAboveGround <= dynamicTriggerH &&
      groundInfo.heightAboveGround >= 0.1 &&
      mlgBurstCount < maxBursts
    ) {
      mlgBurstCount++;
      void executeMlgClutchAsync(pick, groundInfo, wallInfo);
      return true;
    }

    // Đang rơi sát mặt đất sắp đặt MLG -> giữ độc quyền góc nhìn hướng thẳng xuống
    if (groundInfo.heightAboveGround <= dynamicTriggerH + 3.0 && predictedFall >= 4.2) {
      setLookTarget(bot.entity.yaw, -Math.PI / 2);
      return true;
    }

    return false;
  }

  /**
   * Bọc Totem bất tử vào tay phụ TỨC THÌ (< 90ms) nếu tay phụ vừa vỡ Totem trong giao tranh PvP!
   */
  function ensureTotemOffhandUrgent(now = Date.now()) {
    if (now - lastTotemSwapAt < 90) return false;
    const offhand = bot.inventory?.slots?.[45];
    if (offhand && offhand.name === 'totem_of_undying') return false;
    const spareTotem = findItemByName(bot, 'totem_of_undying');
    if (!spareTotem || typeof bot.equip !== 'function') return false;
    lastTotemSwapAt = now;
    invCacheAt = 0;
    bot.equip(spareTotem, 'off-hand')
      .then(() => {
        log('PVP', 'Totem tay phụ vừa kích hoạt/trống — đã bọc ngay Totem mới vào tay phụ!');
      })
      .catch(() => {});
    return true;
  }

  function restoreChestplateAfterElytra(reason = '') {
    elytraState = null;
    const chest = findBestChestplateInInventory(bot);
    if (chest && typeof bot.equip === 'function') {
      bot.equip(chest, 'torso')
        .then(() => {
          log('PVP', `Đã mặc lại giáp ngực ${chest.name} sau khi bay Elytra${reason ? ` (${reason})` : ''}.`);
        })
        .catch(() => {});
    }
  }

  /**
   * Khởi động pha bay cánh Elytra + pháo hoa để lao xuống đập Chùy Mace (CHỈ khi đủ 3 món: Elytra + Firework + Mace)!
   */
  async function startElytraMaceDiveAsync(target, now) {
    const elytraItem = findItemByName(bot, 'elytra');
    const firework = findItemByName(bot, 'firework_rocket');
    const mace = findItemByName(bot, 'mace');
    if (!elytraItem || !firework || !mace || elytraState) return false;

    lastElytraDiveAt = now;
    elytraState = {
      phase: 'launch',
      startedAt: now,
      boostedAt: 0,
      targetId: target.id,
    };

    try {
      const wornTorso = bot.inventory?.slots?.[6];
      if (!wornTorso || wornTorso.name !== 'elytra') {
        await bot.equip(elytraItem, 'torso');
      }
      await bot.equip(firework, 'hand');
      log('PVP', `Kích hoạt combo Elytra + Pháo hoa + Mace nhắm tới ${target.username || target.name}!`);

      // Nhảy lên & gửi gói start_fall_flying (actionId: 8) chuẩn Minecraft Java để bung cánh
      triggerShortJump(220);
      setTimeout(() => {
        if (!elytraState || !isAlive() || isShuttingDown()) return;
        try {
          if (bot._client && typeof bot._client.write === 'function') {
            bot._client.write('entity_action', {
              entityId: bot.entity.id,
              actionId: 8,
              jumpBoost: 0,
            });
          }
          const dx = target.position.x - bot.entity.position.x;
          const dz = target.position.z - bot.entity.position.z;
          const yawToTarget = Math.atan2(-dx, -dz);
          setLookTarget(yawToTarget, 0.72);
          if (typeof bot.look === 'function') {
            bot.look(yawToTarget, 0.72, true).catch(() => {});
          }
          if (typeof bot.activateItem === 'function') {
            bot.activateItem();
          }
          elytraState.phase = 'climb';
          elytraState.boostedAt = Date.now();
        } catch {
          restoreChestplateAfterElytra('lỗi bung cánh');
        }
      }, 170);
      return true;
    } catch {
      restoreChestplateAfterElytra('không thể trang bị Elytra');
      return false;
    }
  }

  /**
   * Điều khiển bay Elytra lao xuống đầu mục tiêu để đập Mace Smash!
   */
  function tickElytraDive(target, now) {
    if (!elytraState || !bot.entity?.position) return false;
    const pos = bot.entity.position;

    // Timeout an toàn 6.5 giây -> hạ cánh & mặc lại giáp ngực
    if (now - elytraState.startedAt > 6500 || !target?.position) {
      restoreChestplateAfterElytra('hết pha bay');
      return false;
    }

    const dx = target.position.x - pos.x;
    const dy = target.position.y - pos.y;
    const dz = target.position.z - pos.z;
    const horizDist = Math.hypot(dx, dz);
    const yawToTarget = Math.atan2(-dx, -dz);

    if (elytraState.phase === 'launch') {
      setLookTarget(yawToTarget, 0.68);
      bot.setControlState('forward', true);
      return true;
    }

    if (elytraState.phase === 'climb') {
      setLookTarget(yawToTarget, 0.55);
      bot.setControlState('forward', true);
      // Khi đã lên cao hơn mục tiêu >= 8 block hoặc bay lên được 900ms -> chuyển pha lao xuống (dive)!
      if (pos.y - target.position.y >= 8.0 || now - (elytraState.boostedAt || elytraState.startedAt) >= 950) {
        elytraState.phase = 'dive';
        const mace = findItemByName(bot, 'mace');
        if (mace && typeof bot.equip === 'function') {
          maceSwapActive = true;
          bot.equip(mace, 'hand').catch(() => {});
        }
        log('PVP', 'Đạt độ cao chuẩn — lao xuống đầu mục tiêu đập Mace Smash!');
      }
      return true;
    }

    // Pha dive: hướng thẳng xuống đầu mục tiêu; khi sắp tới ngay trên đầu mục tiêu -> tháo cánh để rơi tự do đập Mace!
    const divePitch = Math.max(-1.35, Math.min(-0.2, Math.atan2(dy, Math.max(0.5, horizDist))));
    setLookTarget(yawToTarget, divePitch);
    bot.setControlState('forward', horizDist > 1.8);

    if (horizDist <= 3.6 && pos.y - target.position.y <= 6.5) {
      // Tháo Elytra mặc lại giáp ngực NGAY TRÊN KHÔNG để tăng tốc rơi + nhận full giáp khi chạm đất!
      restoreChestplateAfterElytra('chuyển rơi tự do đập Mace');
      return false;
    }
    return true;
  }

  /**
   * Nhảy Cầu gió (Wind Charge Bounce) kết hợp đập Chùy Mace!
   */
  async function tryWindChargeMaceBounceAsync(target, now) {
    if (windBounceBusy || now - lastWindBounceAt < 3500) return false;
    const wc = findItemByName(bot, 'wind_charge');
    const mace = findItemByName(bot, 'mace');
    if (!wc || !mace || !bot.entity?.onGround) return false;

    windBounceBusy = true;
    lastWindBounceAt = now;
    try {
      await bot.equip(wc, 'hand');
      const dx = target.position.x - bot.entity.position.x;
      const dz = target.position.z - bot.entity.position.z;
      const yawToTarget = Math.atan2(-dx, -dz);
      setLookTarget(yawToTarget, -Math.PI / 2);
      if (typeof bot.look === 'function') {
        await bot.look(yawToTarget, -Math.PI / 2, true).catch(() => {});
      }
      triggerShortJump(240);
      bot.setControlState('forward', true);
      bot.setControlState('sprint', true);
      if (typeof bot.activateItem === 'function') {
        bot.activateItem();
      }
      log('PVP', `Bật Wind Charge phóng lên không chuẩn bị đập Mace vào ${target.username || target.name}!`);
      setTimeout(() => {
        if (!isAlive() || isShuttingDown()) return;
        const m = findItemByName(bot, 'mace');
        if (m && typeof bot.equip === 'function') {
          maceSwapActive = true;
          bot.equip(m, 'hand').catch(() => {});
        }
      }, 160);
      return true;
    } catch {
      return false;
    } finally {
      windBounceBusy = false;
    }
  }

  /**
   * Lướt Đinh ba Riptide (trong nước hoặc dưới mưa): khóa góc nhìn + đồng bộ look trước khi kích hoạt và trước khi nhả!
   */
  async function tryRiptideDashAsync(target, now, launchHighForMace = false) {
    if (riptideBusy || now - lastRiptideAt < 2800) return false;
    const riptide = findRiptideTrident(bot);
    if (!riptide) return false;
    const pos = bot.entity?.position;
    if (!pos || !target?.position) return false;

    const feetBlk = getBlockSafe(bot, pos.x, pos.y, pos.z);
    const inWater = Boolean(bot.entity.isInWater || isWaterBlock(feetBlk));
    const inRain = Boolean(bot.isRaining && isOpenToSky(bot, pos.x, Math.floor(pos.y + 0.15), pos.z, 20));
    if (!inWater && !inRain) return false;

    riptideBusy = true;
    lastRiptideAt = now;
    try {
      if (typeof setManualLookLock === 'function') setManualLookLock(true);
      await bot.equip(riptide.item, 'hand');
      const computeDashAim = () => {
        const curPos = bot.entity?.position || pos;
        const dx = target.position.x - curPos.x;
        const dy = target.position.y - curPos.y;
        const dz = target.position.z - curPos.z;
        const horiz = Math.max(0.5, Math.hypot(dx, dz));
        const yaw = Math.atan2(-dx, -dz);
        const pitch = launchHighForMace ? 0.72 : Math.max(-0.45, Math.min(0.45, Math.atan2(dy + 1.2, horiz)));
        return { yaw, pitch };
      };
      const initAim = computeDashAim();
      setLookTarget(initAim.yaw, initAim.pitch);
      if (typeof bot.look === 'function') {
        await bot.look(initAim.yaw, initAim.pitch, true).catch(() => {});
      }
      flushServerLookPacket(initAim.yaw, initAim.pitch);
      await waitOnePhysicsTick(55);
      if (!isAlive() || isShuttingDown() || bot.heldItem?.name !== 'trident') {
        riptideBusy = false;
        return false;
      }
      if (typeof bot.activateItem === 'function') {
        bot.activateItem();
      }
      log('PVP', launchHighForMace ? 'Phóng Riptide lên cao chuẩn bị đập Mace!' : `Lướt Đinh ba Riptide áp sát ${target.username || target.name}!`);

      // Bám mục tiêu đều trong lúc nạp Riptide rồi đồng bộ gói look cuối cùng trước khi phóng!
      const chargeEnd = Date.now() + 560;
      while (Date.now() < chargeEnd && isAlive() && !isShuttingDown() && target?.position) {
        await new Promise((r) => setTimeout(r, 60));
        const track = computeDashAim();
        setLookTarget(track.yaw, track.pitch);
        if (typeof bot.look === 'function') {
          await bot.look(track.yaw, track.pitch, true).catch(() => {});
        }
        flushServerLookPacket(track.yaw, track.pitch);
      }
      const finalAim = computeDashAim();
      setLookTarget(finalAim.yaw, finalAim.pitch);
      flushServerLookPacket(finalAim.yaw, finalAim.pitch);
      try {
        if (typeof bot.deactivateItem === 'function') bot.deactivateItem();
      } catch {
        // ignore
      }
      bot.usingHeldItem = false;
      if (launchHighForMace) {
        const mace = findItemByName(bot, 'mace');
        if (mace && typeof bot.equip === 'function') {
          maceSwapActive = true;
          bot.equip(mace, 'hand').catch(() => {});
        }
      }
      return true;
    } catch {
      return false;
    } finally {
      if (typeof setManualLookLock === 'function') setManualLookLock(false);
      riptideBusy = false;
    }
  }

  /**
   * Ném Đinh ba Loyalty tầm xa có tính đạn đạo 3D (v=2.5, g=0.05, drag=0.99), kiểm tra không vướng tường,
   * kìm bước ngang + bám mục tiêu suốt lúc giương giáo và chỉ phóng sau khi góc ngang/dọc đã hội tụ!
   */
  async function tryLoyaltyTridentThrowAsync(target, now) {
    if (riptideBusy || now - lastTridentThrowAt < 3800) return false;
    const loy = findLoyaltyTrident(bot);
    if (!loy) return false;
    const pos = bot.entity?.position;
    if (!pos || !target?.position) return false;

    const dist3D = Math.hypot(
      target.position.x - pos.x,
      target.position.y - pos.y,
      target.position.z - pos.z
    );
    if (dist3D < 6.5 || dist3D > 20.0) return false;

    const preAim = computeBallisticAim(pos, target, dist3D, 2.5);
    if (!preAim.arcClear) return false;

    lastTridentThrowAt = now;
    riptideBusy = true;
    try {
      if (typeof setManualLookLock === 'function') setManualLookLock(true);
      // Hãm di chuyển ngang để giữ ổn định khi giương đinh ba
      clearMovementForScoop();
      await bot.equip(loy.item, 'hand');
      if (!isAlive() || isShuttingDown() || bot.heldItem?.name !== 'trident') return false;

      const curPos0 = bot.entity?.position || pos;
      const d0 = Math.hypot(target.position.x - curPos0.x, target.position.y - curPos0.y, target.position.z - curPos0.z);
      const aim0 = computeBallisticAim(curPos0, target, d0, 2.5);
      if (!aim0.arcClear) return false;

      setLookTarget(aim0.yaw, aim0.pitch);
      if (typeof bot.look === 'function') {
        await bot.look(aim0.yaw, aim0.pitch, true).catch(() => {});
      }
      flushServerLookPacket(aim0.yaw, aim0.pitch);
      await waitOnePhysicsTick(55);
      if (!isAlive() || isShuttingDown() || bot.heldItem?.name !== 'trident') return false;

      if (typeof bot.activateItem === 'function') bot.activateItem();

      // Theo dõi mục tiêu cả trục ngang & dọc suốt lúc giương (~550ms) thay vì phóng mù theo góc cũ!
      const chargeStart = Date.now();
      const minChargeMs = 550;
      const maxHoldMs = 1050;
      let finalAim = aim0;
      let aimReady = false;

      while (Date.now() - chargeStart < maxHoldMs && isAlive() && !isShuttingDown() && target?.position && bot.entity?.position) {
        const livePos = bot.entity.position;
        const liveDist = Math.hypot(
          target.position.x - livePos.x,
          target.position.y - livePos.y,
          target.position.z - livePos.z
        );
        if (liveDist < 4.5 || liveDist > 24.0) {
          // Đối thủ đã áp sát hoặc chạy quá xa -> hủy ném thay vì phóng bừa
          break;
        }
        finalAim = computeBallisticAim(livePos, target, liveDist, 2.5);
        setLookTarget(finalAim.yaw, finalAim.pitch);
        if (typeof bot.look === 'function') {
          await bot.look(finalAim.yaw, finalAim.pitch, true).catch(() => {});
        }
        clearMovementForScoop();
        flushServerLookPacket(finalAim.yaw, finalAim.pitch);

        const elapsed = Date.now() - chargeStart;
        const curYaw = bot.entity.yaw || 0;
        const curPitch = bot.entity.pitch || 0;
        const yawErr = Math.abs(normAngleLocal(finalAim.yaw - curYaw));
        const pitchErr = Math.abs(finalAim.pitch - curPitch);

        if (elapsed >= minChargeMs && finalAim.arcClear && yawErr <= 0.065 && pitchErr <= 0.065) {
          aimReady = true;
          break;
        }
        await waitOnePhysicsTick(45);
      }

      if (aimReady) {
        flushServerLookPacket(finalAim.yaw, finalAim.pitch);
        try {
          if (typeof bot.deactivateItem === 'function') bot.deactivateItem();
        } catch {
          // ignore
        }
        bot.usingHeldItem = false;
        log('PVP', `Ném Đinh ba Loyalty canh chuẩn vào ${target.username || target.name}!`);
        return true;
      }

      // Chưa khóa được đường ngắm rõ hoặc bị áp sát -> hủy cầm (tránh ném lệch bừa bãi)
      try {
        if (typeof bot.deactivateItem === 'function') bot.deactivateItem();
      } catch {
        // ignore
      }
      bot.usingHeldItem = false;
      return false;
    } catch {
      return false;
    } finally {
      if (typeof setManualLookLock === 'function') setManualLookLock(false);
      riptideBusy = false;
      if (typeof equipBestWeapon === 'function') {
        Promise.resolve(equipBestWeapon()).catch(() => {});
      }
    }
  }

  /**
   * Mô phỏng quỹ đạo vật lý Ender Pearl chuẩn Minecraft Java (v0 = 1.5, drag = 0.99, g = 0.03/tick).
   */
  /**
   * Dò va chạm từng đoạn ngắn (~0.35 block/bước) cho Ender Pearl để không bao giờ xuyên tường mỏng 1 block / kính / gờ đá!
   */
  function tracePearlSegment(px, py, pz, nx, ny, nz) {
    const segLen = Math.hypot(nx - px, ny - py, nz - pz);
    const subSteps = Math.max(6, Math.ceil(segLen / 0.22));
    let lastAirX = px;
    let lastAirY = py;
    let lastAirZ = pz;
    for (let s = 1; s <= subSteps; s++) {
      const f = s / subSteps;
      const sx = px + (nx - px) * f;
      const sy = py + (ny - py) * f;
      const sz = pz + (nz - pz) * f;
      const blk = getBlockSafe(bot, Math.floor(sx), Math.floor(sy), Math.floor(sz));
      if (blk && isSolidBlock(blk)) {
        return {
          hit: true,
          frac: f,
          hitX: sx,
          hitY: sy,
          hitZ: sz,
          airX: lastAirX,
          airY: lastAirY,
          airZ: lastAirZ,
          hitBlock: blk,
        };
      }
      lastAirX = sx;
      lastAirY = sy;
      lastAirZ = sz;
    }
    return { hit: false };
  }

  function simulatePearlArc(startPos, yaw, pitch, maxTicks = 55) {
    let x = startPos.x;
    let y = startPos.y + 1.62;
    let z = startPos.z;
    const cosP = Math.cos(pitch);
    let vx = -Math.sin(yaw) * cosP * 1.5;
    let vy = Math.sin(pitch) * 1.5;
    let vz = -Math.cos(yaw) * cosP * 1.5;

    for (let t = 1; t <= maxTicks; t++) {
      const nx = x + vx;
      const ny = y + vy;
      const nz = z + vz;
      const seg = tracePearlSegment(x, y, z, nx, ny, nz);
      if (seg.hit) {
        return {
          hit: true,
          hitTick: t - 1 + seg.frac,
          x: seg.airX,
          y: seg.airY,
          z: seg.airZ,
          hitX: seg.hitX,
          hitY: seg.hitY,
          hitZ: seg.hitZ,
          hitBlock: seg.hitBlock,
        };
      }
      x = nx;
      y = ny;
      z = nz;
      vx *= 0.99;
      vy = vy * 0.99 - 0.03;
      vz *= 0.99;
    }
    return { hit: false, hitTick: maxTicks, x, y, z, hitBlock: null };
  }

  function isPearlLandingSpotSafe(sim) {
    if (!sim) return false;
    const hitName = String(sim.hitBlock?.name || '').toLowerCase();
    if (hitName.includes('lava') || hitName === 'magma_block' || hitName === 'cactus' || hitName === 'fire') {
      return false;
    }
    const bx = Math.floor(sim.x);
    const by = Math.floor(sim.y);
    const bz = Math.floor(sim.z);
    const atSpot = String(getBlockSafe(bot, bx, by, bz)?.name || '').toLowerCase();
    if (atSpot.includes('lava') || atSpot === 'fire' || atSpot === 'cactus') return false;
    const above1 = String(getBlockSafe(bot, bx, by + 1, bz)?.name || '').toLowerCase();
    if (above1.includes('lava') || above1 === 'fire') return false;
    const below1 = String(getBlockSafe(bot, bx, by - 1, bz)?.name || '').toLowerCase();
    if (below1.includes('lava') || below1 === 'magma_block' || below1 === 'cactus' || below1 === 'fire') {
      return false;
    }
    // Nếu tia chưa chạm đất chắc chắn, quét xuống tối đa 6 block xem có nền an toàn (không phải vực/lava) không
    if (!sim.hit) {
      let hasSafeFloor = false;
      for (let d = 0; d <= 6; d++) {
        const below = getBlockSafe(bot, bx, by - d, bz);
        if (!below) continue;
        const bName = String(below.name || '').toLowerCase();
        if (bName.includes('lava') || bName === 'fire' || bName === 'cactus') return false;
        if (isSolidBlock(below) || isWaterBlock(below)) {
          hasSafeFloor = true;
          break;
        }
      }
      return hasSafeFloor;
    }
    // Nếu trúng mặt bên của tường/mép đảo, kiểm tra 2 block ngay dưới chân vị trí dịch chuyển để không rơi thẳng xuống lava
    const bBelow = getBlockSafe(bot, bx, by - 1, bz);
    if (!bBelow || !isSolidBlock(bBelow)) {
      const below2 = String(getBlockSafe(bot, bx, by - 2, bz)?.name || '').toLowerCase();
      if (below2.includes('lava') || below2 === 'fire' || below2 === 'cactus') return false;
    }
    return true;
  }

  /**
   * Giải góc pitch ném Ender Pearl chính xác theo ĐIỂM CHẠM THỰC TẾ (có raycast sub-step chống xuyên tường 1 block,
   * hỗ trợ cả ném xuống dốc/chân lẫn ném leo cao/qua đầu, và tinh chỉnh 2 bước thô -> mịn!).
   */
  function solvePearlThrowBallistic(startPos, targetX, targetY, targetZ, opts = {}) {
    if (!startPos) return null;
    const dx = targetX - startPos.x;
    const dz = targetZ - startPos.z;
    const horiz = Math.hypot(dx, dz);
    if (horiz < 1.2) return null;

    const yaw = Math.atan2(-dx, -dz);
    const minPitch = opts.minPitch !== undefined ? opts.minPitch : -1.38;
    const maxPitch = opts.maxPitch !== undefined ? opts.maxPitch : 1.52;
    const minClearTicks = opts.minClearTicks !== undefined ? opts.minClearTicks : 2.5;
    const maxError = opts.maxError !== undefined ? opts.maxError : 2.1;
    const maxTicks = opts.maxTicks !== undefined ? opts.maxTicks : 110;

    function evalPearlPitch(pitch) {
      const sim = simulatePearlArc(startPos, yaw, pitch, maxTicks);
      if (!sim.hit) return null;
      const err = Math.hypot(sim.x - targetX, sim.y - targetY, sim.z - targetZ);
      if (sim.hitTick < minClearTicks && err > 1.8) return null;
      if (!isPearlLandingSpotSafe(sim)) return null;
      // Phạt nhẹ nếu điểm đáp bị thấp hơn mục tiêu đáng kể (ví dụ đập hông tường dưới mép bục cao)
      const belowPenalty = Math.max(0, targetY - sim.y - 0.85) * 0.45;
      // Ưu tiên cú ném phẳng, bay nhanh và sát đích hơn thay vì câu bổng quá cao
      const arcScore = err + belowPenalty + Math.max(0, pitch) * 0.06 + sim.hitTick * 0.006;
      return {
        yaw,
        pitch,
        error: err,
        score: arcScore,
        landing: { x: sim.x, y: sim.y, z: sim.z },
        hitTick: sim.hitTick,
      };
    }

    // Bước 1: Quét thô toàn bộ khoảng góc (step mịn hơn ở góc dốc > 1.15 rad để không lọt mục tiêu trên bục cao!)
    const topCandidates = [];
    for (let pitch = minPitch; pitch <= maxPitch + 1e-6; pitch += pitch > 1.15 ? 0.015 : 0.025) {
      const cand = evalPearlPitch(pitch);
      if (!cand) continue;
      const nearIdx = topCandidates.findIndex((c) => Math.abs(c.pitch - cand.pitch) < 0.06);
      if (nearIdx >= 0) {
        if (cand.score < topCandidates[nearIdx].score) topCandidates[nearIdx] = cand;
      } else {
        topCandidates.push(cand);
        topCandidates.sort((a, b) => a.score - b.score);
        if (topCandidates.length > 5) topCandidates.pop();
      }
    }

    if (topCandidates.length === 0) return null;

    // Bước 2: Tinh chỉnh mịn quanh các vùng tốt nhất (step 0.004 rad ≈ 0.23°) để rơi đúng mép bục / chân mục tiêu!
    let best = topCandidates[0];
    for (let ci = 0; ci < topCandidates.length; ci++) {
      const center = topCandidates[ci].pitch;
      const lo = Math.max(minPitch, center - 0.032);
      const hi = Math.min(maxPitch, center + 0.032);
      for (let p = lo; p <= hi + 1e-6; p += 0.004) {
        const cand = evalPearlPitch(p);
        if (cand && cand.score < best.score) best = cand;
      }
    }

    if (!best || best.error > maxError) return null;
    return {
      yaw: best.yaw,
      pitch: best.pitch,
      error: best.error,
      landing: best.landing,
      hitTick: best.hitTick,
    };
  }

  /**
   * Thực thi 1 cú ném Ender Pearl an toàn: khóa góc nhìn + giữ chặt tay cầm (pearlBusy) + đồng bộ 1 physicsTick trước khi bấm!
   */
  async function executePearlThrowAsync(yaw, pitch, logMsg, now = Date.now()) {
    const pearl = findItemByName(bot, 'ender_pearl');
    if (!pearl) return false;
    pearlBusy = true;
    lastPearlAt = now;
    try {
      if (typeof setManualLookLock === 'function') setManualLookLock(true);
      if (typeof bot.equip === 'function' && bot.heldItem?.name !== 'ender_pearl') {
        await bot.equip(pearl, 'hand');
      }
      if (!isAlive() || isShuttingDown() || bot.heldItem?.name !== 'ender_pearl') return false;
      setLookTarget(yaw, pitch);
      if (typeof bot.look === 'function') {
        await bot.look(yaw, pitch, true).catch(() => {});
      }
      flushServerLookPacket(yaw, pitch);
      await waitOnePhysicsTick(60);
      flushServerLookPacket(yaw, pitch);
      if (!isAlive() || isShuttingDown() || bot.heldItem?.name !== 'ender_pearl') return false;
      if (typeof bot.activateItem === 'function') {
        bot.activateItem();
        bot.usingHeldItem = false;
      }
      if (logMsg) log('PVP', logMsg);
      await new Promise((r) => setTimeout(r, 150));
      return true;
    } catch {
      return false;
    } finally {
      if (typeof setManualLookLock === 'function') setManualLookLock(false);
      pearlBusy = false;
      if (typeof equipBestWeapon === 'function') {
        Promise.resolve(equipBestWeapon()).catch(() => {});
      }
    }
  }

  /**
   * ENDER PEARL 1 — THOÁT NẠN / TÁI ĐỊNH VỊ THÔNG MINH:
   * - Trong giao tranh thường: kẹp tầm đáp đẹp 7–18 block (ngọt nhất ~12–15 block) để KHÔNG ném văng bot ra khỏi sân PvP!
   * - Khi rơi lava/vực sâu: cho phép tầm rộng hơn (6–28 block) và bắt buộc chọn mặt đất an toàn!
   */
  async function tryPearlEscapeAsync(threatPos, now = Date.now(), opts = {}) {
    if (pearlBusy || clutchBusy || crystalShieldActive || cobwebEscapeBusy || ninjaBridgeBusy) return false;
    const urgent = Boolean(opts.urgentLavaOrVoid);
    const minCd = urgent ? 2200 : 4500;
    if (now - lastPearlAt < minCd) return false;
    const pos = bot.entity?.position;
    if (!pos) return false;

    const pearl = findItemByName(bot, 'ender_pearl');
    if (!pearl) return false;

    const health = typeof bot.health === 'number' ? bot.health : 20;
    const hasOffhandTotem = bot.inventory?.slots?.[45]?.name === 'totem_of_undying';
    if (!urgent && !hasOffhandTotem && health <= 4.5) return false;

    let baseAwayYaw = bot.entity ? bot.entity.yaw : 0;
    if (threatPos) {
      const awayX = pos.x - threatPos.x;
      const awayZ = pos.z - threatPos.z;
      if (Math.hypot(awayX, awayZ) > 0.2) {
        baseAwayYaw = Math.atan2(-awayX, -awayZ);
      }
    }

    const yawOffsets = [0, 0.38, -0.38, 0.78, -0.78, 1.22, -1.22];
    // Vật lý Pearl MC Java trên mặt phẳng: -0.16 rad ≈ 8.7m, -0.05 rad ≈ 13m, 0.00 rad ≈ 17m, 0.12 rad ≈ 26m, 0.42 rad ≈ 47m!
    const pitchCandidates = urgent ? [-0.10, 0.00, 0.12, 0.24] : [-0.20, -0.12, -0.05, 0.01, 0.08, 0.22];
    const minFlight = urgent ? 6.0 : 7.0;
    const maxFlight = urgent ? 28.0 : 19.5;
    let bestShot = null;
    let bestScore = -Infinity;

    for (let yi = 0; yi < yawOffsets.length; yi++) {
      const yaw = normAngleLocal(baseAwayYaw + yawOffsets[yi]);
      for (let pi = 0; pi < pitchCandidates.length; pi++) {
        const pitch = pitchCandidates[pi];
        const sim = simulatePearlArc(pos, yaw, pitch, 48);
        if (sim.hit && sim.hitTick < 4) continue;
        if (!isPearlLandingSpotSafe(sim)) continue;

        const flightDist = Math.hypot(sim.x - pos.x, sim.z - pos.z);
        if (flightDist < minFlight || flightDist > maxFlight) continue;

        const threatDistAfter = threatPos ? Math.hypot(sim.x - threatPos.x, sim.z - threatPos.z) : flightDist;
        const anglePenalty = Math.abs(yawOffsets[yi]) * 3.0;
        const overshootPenalty = urgent ? 0 : Math.max(0, flightDist - 16.5) * 1.9;
        const sweetSpotBonus = urgent ? Math.min(20, flightDist) * 0.4 : -Math.abs(flightDist - 13.0) * 0.45;
        const score = threatDistAfter * 1.1 + sweetSpotBonus - anglePenalty - overshootPenalty + (sim.hit ? 3.5 : -2.0);

        if (score > bestScore) {
          bestScore = score;
          bestShot = { yaw, pitch, flightDist };
        }
      }
    }

    if (!bestShot) return false;
    const reasonText = opts.reason || (urgent ? 'thoát lava/vực sâu' : `tái định vị an toàn (${Math.round(health)}/20 HP)`);
    return executePearlThrowAsync(
      bestShot.yaw,
      bestShot.pitch,
      `Ném Ender Pearl ${reasonText} (bay chuẩn ~${bestShot.flightDist.toFixed(0)} block)!`,
      now
    );
  }

  /**
   * ENDER PEARL 2 — LEO TRÈO ĐỊA HÌNH CAO / ÁP SÁT CAO ĐIỂM (siết sai số <= 2.2 block, ưu tiên đường bay phẳng hơn).
   */
  async function tryPearlClimbAsync(target, now = Date.now()) {
    if (pearlBusy || clutchBusy || crystalBusy || anchorBusy || ninjaBridgeBusy || cobwebEscapeBusy || elytraState || riptideBusy || crystalShieldActive) {
      return false;
    }
    if (now - lastPearlAt < 4800 || !target?.position || !bot.entity?.position) return false;

    const pos = bot.entity.position;
    const dy = target.position.y - pos.y;
    const horiz = Math.hypot(target.position.x - pos.x, target.position.z - pos.z);
    if (dy < 4.8 || dy > 24.0 || horiz < 2.2 || horiz > 26.0) return false;

    const health = typeof bot.health === 'number' ? bot.health : 20;
    const hasOffhandTotem = bot.inventory?.slots?.[45]?.name === 'totem_of_undying';
    if (!hasOffhandTotem && health <= 9.5) return false;

    const pearl = findItemByName(bot, 'ender_pearl');
    if (!pearl) return false;

    const solution = solvePearlThrowBallistic(pos, target.position.x, target.position.y + 0.55, target.position.z, {
      minPitch: 0.15,
      maxPitch: 1.52,
      minClearTicks: 2.5,
      maxError: 2.2,
      maxTicks: 110,
    });
    if (!solution) return false;

    return executePearlThrowAsync(
      solution.yaw,
      solution.pitch,
      `Ném Ender Pearl leo cao (+${dy.toFixed(1)} block) áp sát ${target.username || target.name}!`,
      now
    );
  }

  /**
   * ENDER PEARL 3 — ÁP SÁT NHANH ĐỐI THỦ (10–25 block): đón nhẹ vận tốc mục tiêu, không ném vọt qua đầu và né mặt đất nguy hiểm.
   */
  async function tryPearlGapCloseAsync(target, dist, now) {
    if (pearlBusy || clutchBusy || crystalBusy || anchorBusy || ninjaBridgeBusy || cobwebEscapeBusy || crystalShieldActive) {
      return false;
    }
    if (now - lastPearlAt < 6000 || dist < 10.5 || dist > 25.0) return false;
    const health = typeof bot.health === 'number' ? bot.health : 20;
    const hasOffhandTotem = bot.inventory?.slots?.[45]?.name === 'totem_of_undying';
    if (!hasOffhandTotem && health <= 11.5) return false;
    if (!findItemByName(bot, 'ender_pearl') || !bot.entity?.position || !target?.position) return false;

    const pos = bot.entity.position;
    const tvx = Math.max(-0.35, Math.min(0.35, typeof target.velocity?.x === 'number' ? target.velocity.x : 0));
    const tvz = Math.max(-0.35, Math.min(0.35, typeof target.velocity?.z === 'number' ? target.velocity.z : 0));
    const estTicks = Math.min(14, dist / 1.45);
    const predX = target.position.x + tvx * estTicks * 0.5;
    const predZ = target.position.z + tvz * estTicks * 0.5;

    const solution = solvePearlThrowBallistic(pos, predX, target.position.y + 0.4, predZ, {
      minPitch: -1.15,
      maxPitch: 0.85,
      minClearTicks: 3,
      maxError: 2.0,
    });
    if (!solution) return false;

    const landDist = Math.hypot(solution.landing.x - pos.x, solution.landing.z - pos.z);
    if (landDist > dist + 2.8) return false;

    return executePearlThrowAsync(
      solution.yaw,
      solution.pitch,
      `Ném Ender Pearl áp sát chuẩn tới ${target.username || target.name} (${dist.toFixed(1)} block)!`,
      now
    );
  }

  function getSplashPotionKind(item) {
    if (!item || item.name !== 'splash_potion') return null;
    let rawId = '';
    try {
      // MC 1.16 - 1.20.4: item.nbt.value.Potion.value
      const nbtPotion = item.nbt?.value?.Potion?.value;
      if (typeof nbtPotion === 'string' && nbtPotion) {
        rawId = nbtPotion;
      }
      // MC 1.20.5 - 1.21.4: item.components / item.componentMap -> potion_contents
      if (!rawId && Array.isArray(item.components)) {
        const comp = item.components.find((c) => c && (c.type === 'potion_contents' || c.name === 'potion_contents'));
        const d = comp?.data || comp?.value || comp;
        if (typeof d?.potion === 'string') rawId = d.potion;
        else if (typeof d?.potionId === 'string') rawId = d.potionId;
        else if (typeof d?.potionId === 'number' && bot.registry?.potions?.[d.potionId]?.name) {
          rawId = bot.registry.potions[d.potionId].name;
        }
      }
      if (!rawId && item.componentMap && typeof item.componentMap.get === 'function') {
        const comp = item.componentMap.get('potion_contents');
        const d = comp?.data || comp?.value || comp;
        if (typeof d?.potion === 'string') rawId = d.potion;
        else if (typeof d?.potionId === 'string') rawId = d.potionId;
        else if (typeof d?.potionId === 'number' && bot.registry?.potions?.[d.potionId]?.name) {
          rawId = bot.registry.potions[d.potionId].name;
        }
      }
    } catch {
      // ignore malformed NBT/component
    }
    const clean = String(rawId || '')
      .toLowerCase()
      .replace(/^minecraft:/, '')
      .trim();
    if (!clean) return null;
    if (clean.includes('healing')) return 'healing';
    if (clean.includes('fire_resistance')) return 'fire_resistance';
    if (clean.includes('regeneration')) return 'regeneration';
    if (clean.includes('strength')) return 'strength';
    if (clean.includes('swiftness') || clean.includes('speed')) return 'speed';
    return null;
  }

  function hasActiveBotEffect(effectKey) {
    const effects = bot.entity?.effects;
    if (!effects || typeof effects !== 'object') return false;
    const defaultIdByKey = {
      speed: 1,
      strength: 5,
      regeneration: 10,
      fire_resistance: 12,
    };
    const targetNameClean = String(effectKey || '').toLowerCase().replace(/_/g, '');
    const entries = Object.values(effects);
    for (let i = 0; i < entries.length; i++) {
      const eff = entries[i];
      if (!eff || (typeof eff.duration === 'number' && eff.duration <= 20)) continue;
      if (defaultIdByKey[effectKey] && eff.id === defaultIdByKey[effectKey]) return true;
      const regEff = bot.registry?.effects?.[eff.id];
      const regName = String(regEff?.name || regEff?.displayName || '')
        .toLowerCase()
        .replace(/[\s_]+/g, '');
      if (regName && regName === targetNameClean) return true;
    }
    return false;
  }

  function selectBestPvpSplashPotion(invItems, health, dist) {
    if (!Array.isArray(invItems) || invItems.length === 0) return null;
    const onFireOrLava = Boolean(bot.entity?.onFire || bot.entity?.isInLava);
    let healPot = null;
    let fireResPot = null;
    let regenPot = null;
    let strPot = null;
    let speedPot = null;

    for (let i = 0; i < invItems.length; i++) {
      const it = invItems[i];
      if (!it || it.name !== 'splash_potion') continue;
      const kind = getSplashPotionKind(it);
      if (kind === 'healing' && !healPot) healPot = it;
      else if (kind === 'fire_resistance' && !fireResPot) fireResPot = it;
      else if (kind === 'regeneration' && !regenPot) regenPot = it;
      else if (kind === 'strength' && !strPot) strPot = it;
      else if (kind === 'speed' && !speedPot) speedPot = it;
    }

    if (healPot && health <= 11.5) return { item: healPot, kind: 'healing', label: 'Hồi Máu Tức Thì' };
    if (fireResPot && onFireOrLava && !hasActiveBotEffect('fire_resistance')) {
      return { item: fireResPot, kind: 'fire_resistance', label: 'Kháng Lửa' };
    }
    if (regenPot && health <= 14.5 && !hasActiveBotEffect('regeneration')) {
      return { item: regenPot, kind: 'regeneration', label: 'Hồi Phục' };
    }
    if (strPot && dist <= 12.0 && !hasActiveBotEffect('strength')) {
      return { item: strPot, kind: 'strength', label: 'Sức Mạnh' };
    }
    if (speedPot && dist <= 14.0 && !hasActiveBotEffect('speed')) {
      return { item: speedPot, kind: 'speed', label: 'Tốc Độ' };
    }
    return null;
  }

  /**
   * Tự ném thuốc Splash Potion xuống chân trong PvP (Hồi máu tức thì ưu tiên hơn ăn táo, Kháng lửa, Hồi phục, Sức mạnh, Tốc độ).
   */
  async function tryUsePvpSplashPotionAsync(invItems, dist, now = Date.now()) {
    if (potionBusy || clutchBusy || crystalBusy || anchorBusy || cobwebEscapeBusy || ninjaBridgeBusy || pearlBusy || elytraState) {
      return false;
    }
    const health = typeof bot.health === 'number' ? bot.health : 20;
    const minCd = health <= 11.5 ? 650 : 1800;
    if (now - lastPotionAt < minCd) return false;

    const pick = selectBestPvpSplashPotion(invItems, health, dist);
    if (!pick) return false;

    potionBusy = true;
    lastPotionAt = now;
    try {
      if (typeof setManualLookLock === 'function') setManualLookLock(true);
      if (pick.item.slot >= 36 && pick.item.slot <= 44 && typeof bot.setQuickBarSlot === 'function') {
        bot.setQuickBarSlot(pick.item.slot - 36);
      } else if (typeof bot.equip === 'function') {
        await bot.equip(pick.item, 'hand');
      }

      const yaw = bot.entity?.yaw || 0;
      const pitch = -Math.PI / 2;
      setLookTarget(yaw, pitch);
      if (typeof bot.look === 'function') {
        await bot.look(yaw, pitch, true).catch(() => {});
      }
      flushServerLookPacket(yaw, pitch);
      await waitOnePhysicsTick(55);
      flushServerLookPacket(yaw, pitch);

      if (typeof bot.activateItem === 'function') {
        bot.activateItem();
        bot.usingHeldItem = false;
      }
      invCacheAt = 0;
      log('PVP', `Đã ném thuốc ${pick.label} xuống chân trong giao tranh PvP!`);
      await waitOnePhysicsTick(55);
      return true;
    } catch {
      return false;
    } finally {
      if (typeof setManualLookLock === 'function') setManualLookLock(false);
      potionBusy = false;
      if (typeof equipBestWeapon === 'function') {
        Promise.resolve(equipBestWeapon()).catch(() => {});
      }
    }
  }

  /**
   * Tự xả xô nước xuống chân để dập lửa trong PvP (Overworld/End) khi không có Kháng Lửa, sau đó tự múc lại xô ngay!
   */
  async function tryExtinguishFireWithWaterAsync(now = Date.now()) {
    if (fireExtinguishBusy || clutchBusy || pendingBucketScoop || crystalShieldActive || cobwebEscapeBusy || ninjaBridgeBusy || pearlBusy) {
      return false;
    }
    if (now - lastFireExtinguishAt < 4500) return false;
    if (!bot.entity?.position || !bot.entity.onGround || !bot.entity.onFire || bot.entity.isInWater || bot.entity.isInLava) {
      return false;
    }
    if (hasActiveBotEffect('fire_resistance')) return false;
    const dim = String(bot.game?.dimension || '').toLowerCase();
    const inNether = dim.includes('nether');

    const waterBucket = !inNether ? findItemByName(bot, 'water_bucket') : null;
    const powderBucket = !waterBucket ? findItemByName(bot, 'powder_snow_bucket') : null;
    const chosenBucket = waterBucket || powderBucket;
    if (!chosenBucket) return false;
    const chosenBucketName = chosenBucket.name;

    fireExtinguishBusy = true;
    lastFireExtinguishAt = now;
    try {
      if (typeof setManualLookLock === 'function') setManualLookLock(true);
      if (chosenBucket.slot >= 36 && chosenBucket.slot <= 44 && typeof bot.setQuickBarSlot === 'function') {
        bot.setQuickBarSlot(chosenBucket.slot - 36);
      } else if (typeof bot.equip === 'function') {
        await bot.equip(chosenBucket, 'hand');
      }

      const yaw = bot.entity?.yaw || 0;
      const pitch = -Math.PI / 2;
      setLookTarget(yaw, pitch);
      if (typeof bot.look === 'function') {
        await bot.look(yaw, pitch, true).catch(() => {});
      }
      flushServerLookPacket(yaw, pitch);
      await waitOnePhysicsTick(55);
      flushServerLookPacket(yaw, pitch);

      const livePosForPlace = bot.entity?.position;
      const belowBlk = livePosForPlace
        ? getBlockSafe(bot, Math.floor(livePosForPlace.x), Math.floor(livePosForPlace.y - 0.1), Math.floor(livePosForPlace.z))
        : null;

      if (chosenBucketName === 'powder_snow_bucket') {
        // Tuyết bột BẮT BUỘC đặt bằng block_place (SolidBucketItem.useOn) — gọi activateItem() sẽ KHÔNG đặt được tuyết!
        if (belowBlk && isSolidBlock(belowBlk)) {
          await placeFaceFastNoHang(belowBlk, new Vec3(0, 1, 0), 120, { forceLook: 'ignore' });
        } else {
          return false;
        }
      } else {
        // Xô nước: ưu tiên 1 gói block_place lên khối dưới chân; chỉ fallback activateItem() nếu không có khối đỡ/thất bại
        let placedWaterOk = false;
        if (belowBlk && isSolidBlock(belowBlk)) {
          placedWaterOk = await placeFaceFastNoHang(belowBlk, new Vec3(0, 1, 0), 100, { forceLook: 'ignore' });
        }
        if (!placedWaterOk && typeof bot.activateItem === 'function') {
          bot.activateItem();
          bot.usingHeldItem = false;
        }
      }

      const livePos = bot.entity?.position;
      const placedAt = Date.now();
      if (livePos) {
        pendingBucketScoop = {
          x: Math.floor(livePos.x),
          y: Math.floor(livePos.y),
          z: Math.floor(livePos.z),
          bucketType: chosenBucketName,
          placedAt,
          landedAt: placedAt,
          attempts: 0,
        };
      }
      invCacheAt = 0;
      log(
        'PVP',
        chosenBucketName === 'powder_snow_bucket'
          ? 'Đang bị cháy (không có xô nước) — xả nhanh xô tuyết bột dập lửa và lên lịch múc lại xô!'
          : 'Đang bị cháy trong PvP — xả nhanh xô nước dập lửa và lên lịch múc lại xô!'
      );
      return true;
    } catch {
      return false;
    } finally {
      if (typeof setManualLookLock === 'function') setManualLookLock(false);
      fireExtinguishBusy = false;
    }
  }

  /**
   * Đặt mạng nhện khóa chân đối thủ PvP ở cự ly trung bình (2.8–4.0 block, KHÔNG phá nhịp khi đang chém giáp lá cà sát mặt!).
   * Dự đoán hướng chạy 1.5 tick phía trước + khóa góc nhìn đồng bộ gói tin look trước khi đặt.
   */
  async function tryCobwebTrapAsync(target, dist, now) {
    if (cobwebBusy || crystalBusy || clutchBusy || elytraState || riptideBusy || potionBusy || fireExtinguishBusy) return false;
    if (now < cobwebBackoffUntil || now - lastCobwebAt < 7500 || dist < 2.8 || dist > 4.0) return false;
    const items = typeof bot.inventory?.items === 'function' ? bot.inventory.items() : [];
    const cobweb = items.find((it) => it && it.name === 'cobweb');
    if (!cobweb) return false;
    const hasWater = Boolean(findItemByName(bot, 'water_bucket') || findItemByName(bot, 'powder_snow_bucket'));
    if (!hasWater && (cobweb.count || 1) < 2) return false;

    const botPos = bot.entity?.position;
    if (!botPos || !target?.position) return false;
    const vx = typeof target.velocity?.x === 'number' ? target.velocity.x : 0;
    const vz = typeof target.velocity?.z === 'number' ? target.velocity.z : 0;
    const ty = Math.floor(target.position.y);

    const candidateCells = [
      { x: Math.floor(target.position.x + vx * 1.5), y: ty, z: Math.floor(target.position.z + vz * 1.5) },
      { x: Math.floor(target.position.x), y: ty, z: Math.floor(target.position.z) },
    ];

    let chosenBelow = null;
    for (let i = 0; i < candidateCells.length; i++) {
      const c = candidateCells[i];
      const feetAtTarget = getBlockSafe(bot, c.x, c.y, c.z);
      if (feetAtTarget && (!isPassableBlock(feetAtTarget) || feetAtTarget.name === 'cobweb')) continue;
      const headAtTarget = getBlockSafe(bot, c.x, c.y + 1, c.z);
      if (headAtTarget && headAtTarget.name === 'cobweb') continue;
      if (Math.hypot(c.x + 0.5 - botPos.x, c.z + 0.5 - botPos.z) < 1.35) continue;
      const belowTarget = getBlockSafe(bot, c.x, c.y - 1, c.z);
      if (!belowTarget || !isSolidBlock(belowTarget)) continue;
      const eyeY = botPos.y + (typeof bot.entity?.eyeHeight === 'number' ? bot.entity.eyeHeight : 1.62);
      const reachDist = Math.hypot(c.x + 0.5 - botPos.x, c.y - eyeY, c.z + 0.5 - botPos.z);
      if (reachDist <= 4.35) {
        chosenBelow = belowTarget;
        break;
      }
    }
    if (!chosenBelow) return false;

    cobwebBusy = true;
    lastCobwebAt = now;
    try {
      if (typeof setManualLookLock === 'function') setManualLookLock(true);
      if (cobweb.slot >= 36 && cobweb.slot <= 44 && typeof bot.setQuickBarSlot === 'function') {
        bot.setQuickBarSlot(cobweb.slot - 36);
      } else if (typeof bot.equip === 'function') {
        await bot.equip(cobweb, 'hand');
      }

      const livePos = bot.entity?.position || botPos;
      const eyeY = livePos.y + (typeof bot.entity?.eyeHeight === 'number' ? bot.entity.eyeHeight : 1.62);
      const dx = chosenBelow.position.x + 0.5 - livePos.x;
      const dy = chosenBelow.position.y + 1.0 - eyeY;
      const dz = chosenBelow.position.z + 0.5 - livePos.z;
      const horiz = Math.hypot(dx, dz);
      const yaw = horiz < 0.05 && bot.entity ? bot.entity.yaw : Math.atan2(-dx, -dz);
      const pitch = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, Math.atan2(dy, Math.max(0.05, horiz))));

      setLookTarget(yaw, pitch);
      if (typeof bot.look === 'function') {
        await bot.look(yaw, pitch, true).catch(() => {});
      }
      flushServerLookPacket(yaw, pitch);
      await waitOnePhysicsTick(55);
      flushServerLookPacket(yaw, pitch);

      const ok = await placeFaceFastNoHang(chosenBelow, new Vec3(0, 1, 0), 160, { forceLook: 'ignore' });
      if (ok) {
        log('PVP', `Đặt mạng nhện đón đầu khóa chân ${target.username || target.name}!`);
      } else {
        cobwebBackoffUntil = Date.now() + 9000;
      }
      return ok;
    } catch {
      cobwebBackoffUntil = Date.now() + 9000;
      return false;
    } finally {
      if (typeof setManualLookLock === 'function') setManualLookLock(false);
      cobwebBusy = false;
      if (typeof equipBestWeapon === 'function') {
        Promise.resolve(equipBestWeapon()).catch(() => {});
      }
    }
  }

  /**
   * Dò khối mạng nhện (cobweb) đang dính vào hitbox chân/đầu bot trong PvP.
   */
  function findTrappingCobweb(pos) {
    if (!pos) return null;
    const offsets = [
      [0, 0],
      [0.28, 0],
      [-0.28, 0],
      [0, 0.28],
      [0, -0.28],
    ];
    const yLevels = [Math.floor(pos.y), Math.floor(pos.y + 1.0)];
    for (let yi = 0; yi < yLevels.length; yi++) {
      const by = yLevels[yi];
      for (let oi = 0; oi < offsets.length; oi++) {
        const bx = Math.floor(pos.x + offsets[oi][0]);
        const bz = Math.floor(pos.z + offsets[oi][1]);
        const blk = getBlockSafe(bot, bx, by, bz);
        if (blk && blk.name === 'cobweb') {
          return blk;
        }
      }
    }
    return null;
  }

  function findSupportFaceForCell(bx, by, bz) {
    const candidates = [
      { x: bx, y: by - 1, z: bz, face: new Vec3(0, 1, 0) },
      { x: bx + 1, y: by, z: bz, face: new Vec3(-1, 0, 0) },
      { x: bx - 1, y: by, z: bz, face: new Vec3(1, 0, 0) },
      { x: bx, y: by, z: bz + 1, face: new Vec3(0, 0, -1) },
      { x: bx, y: by, z: bz - 1, face: new Vec3(0, 0, 1) },
    ];
    for (let i = 0; i < candidates.length; i++) {
      const c = candidates[i];
      const ref = getBlockSafe(bot, c.x, c.y, c.z);
      if (ref && isSolidBlock(ref) && ref.name !== 'cobweb') {
        return { refBlock: ref, face: c.face };
      }
    }
    return null;
  }

  /**
   * KỸ NĂNG PvP CƠ BẢN 1: Thoát mạng nhện (Cobweb) bằng xô nước — tự múc lại xô ngay sau khi rửa trôi!
   * - CHỈ áp dụng khi đang giao tranh PvP.
   * - Ưu tiên 1: có xô nước (và không ở Nether) -> xả nước thẳng vào ô mạng nhện để cuốn bay tức thì + đặt lịch tự múc lại xô nước!
   * - Dự phòng (không có xô nước hoặc ở Nether): đổi sang Kéo (shears) hoặc Kiếm chặt nhanh khối mạng nhện.
   */
  async function tryEscapeCobwebWithWaterAsync(now = Date.now()) {
    if (cobwebEscapeBusy || clutchBusy || crystalShieldActive) return false;
    if (now - lastCobwebEscapeAt < 650) return false;
    const pos = bot.entity?.position;
    if (!pos) return false;

    const webBlk = findTrappingCobweb(pos);
    if (!webBlk || !webBlk.position) return false;

    const dim = String(bot.game?.dimension || '').toLowerCase();
    const inNether = dim.includes('nether');
    const waterBucket = !inNether ? findItemByName(bot, 'water_bucket') : null;

    cobwebEscapeBusy = true;
    lastCobwebEscapeAt = now;
    try {
      if (typeof setManualLookLock === 'function') setManualLookLock(true);

      if (waterBucket) {
        // Nếu đang dở tay đập mạng nhện thì HỦY đập ngay trước khi xả xô nước!
        if (bot.targetDigBlock && typeof bot.stopDigging === 'function') {
          try {
            bot.stopDigging();
          } catch {
            // ignore
          }
        }
        const wx = webBlk.position.x;
        const wy = webBlk.position.y;
        const wz = webBlk.position.z;
        const support = findSupportFaceForCell(wx, wy, wz);

        if (bot.heldItem?.name !== 'water_bucket') {
          if (waterBucket.slot >= 36 && waterBucket.slot <= 44 && typeof bot.setQuickBarSlot === 'function') {
            bot.setQuickBarSlot(waterBucket.slot - 36);
          } else if (typeof bot.equip === 'function') {
            await bot.equip(waterBucket, 'hand');
          }
        }

        const livePos = bot.entity?.position || pos;
        const eyeY = livePos.y + (typeof bot.entity?.eyeHeight === 'number' ? bot.entity.eyeHeight : 1.62);
        const aimX = support ? support.refBlock.position.x + 0.5 + support.face.x * 0.5 : wx + 0.5;
        const aimY = support ? support.refBlock.position.y + 0.5 + support.face.y * 0.5 : wy + 0.1;
        const aimZ = support ? support.refBlock.position.z + 0.5 + support.face.z * 0.5 : wz + 0.5;
        const dx = aimX - livePos.x;
        const dy = aimY - eyeY;
        const dz = aimZ - livePos.z;
        const horiz = Math.hypot(dx, dz);
        const yaw = horiz < 0.08 && bot.entity ? bot.entity.yaw : Math.atan2(-dx, -dz);
        const pitch = horiz < 0.08 ? -Math.PI / 2 : Math.max(-Math.PI / 2, Math.min(Math.PI / 2, Math.atan2(dy, horiz)));

        setLookTarget(yaw, pitch);
        if (typeof bot.look === 'function') {
          await bot.look(yaw, pitch, true).catch(() => {});
        }
        flushServerLookPacket(yaw, pitch);
        await waitOnePhysicsTick(55);
        flushServerLookPacket(yaw, pitch);

        const placedViaFace = support
          ? await placeFaceFastNoHang(support.refBlock, support.face, 140, { forceLook: 'ignore' })
          : false;
        // Chỉ fallback activateItem() khi placeFaceFastNoHang thất bại / không có khối đỡ — tránh bấm đúp tự múc ngược nước giữa lúc đang chờ server set_slot!
        if (!placedViaFace && bot.heldItem?.name === 'water_bucket' && typeof bot.activateItem === 'function') {
          try {
            bot.activateItem();
            bot.usingHeldItem = false;
          } catch {
            // ignore
          }
        }

        // Đặt lịch tự múc lại xô nước ngay sau khi nước rửa trôi mạng nhện!
        const placedNow = Date.now();
        pendingBucketScoop = {
          x: wx,
          y: wy,
          z: wz,
          bucketType: 'water_bucket',
          placedAt: placedNow,
          landedAt: placedNow,
          attempts: 0,
          lastAttemptAt: 0,
        };
        log('PVP', 'Dính mạng nhện trong PvP — xả xô nước rửa trôi ngay và tự múc lại xô!');
        return true;
      }

      // Dự phòng không có xô nước (hoặc ở Nether): ưu tiên Kiếm trước (phá nhanh 15x), rồi mới tới Kéo!
      // Tự động HỦY đập NGAY LẬP TỨC nếu bot đã rời khỏi mạng nhện, mạng nhện đã biến mất hoặc vừa có xô nước!
      const items = typeof bot.inventory?.items === 'function' ? bot.inventory.items() : [];
      const sword =
        (bot.heldItem?.name?.endsWith('_sword') ? bot.heldItem : null) ||
        items.find((it) => it && it.name && it.name.endsWith('_sword'));
      const shears = items.find((it) => it && it.name === 'shears');
      const cutter = sword || shears;
      if (cutter && bot.heldItem?.name !== cutter.name) {
        if (cutter.slot >= 36 && cutter.slot <= 44 && typeof bot.setQuickBarSlot === 'function') {
          bot.setQuickBarSlot(cutter.slot - 36);
        } else if (typeof bot.equip === 'function') {
          await bot.equip(cutter, 'hand').catch(() => {});
        }
      }
      const webPosX = webBlk.position.x;
      const webPosY = webBlk.position.y;
      const webPosZ = webBlk.position.z;
      const digRes = await digBlockReliably(bot, webBlk, {
        isAlive,
        isShuttingDown,
        getBlockSafe,
        isPassableBlock,
        setManualLookLock,
        shouldAbort: () => {
          const livePos = bot.entity?.position;
          if (!livePos) return true;
          // Đã thoát ra khỏi vùng mạng nhện -> HỦY ĐẬP NGAY LẬP TỨC!
          if (!findTrappingCobweb(livePos)) return true;
          // Khối mạng nhện đã bị nước cuốn hoặc bị phá -> HỦY ĐẬP NGAY!
          const curWeb = getBlockSafe(bot, webPosX, webPosY, webPosZ);
          if (!curWeb || curWeb.name !== 'cobweb') return true;
          // Vừa có lại xô nước (ngoài Nether) -> dừng đập để xả nước tức thì!
          if (!inNether && findItemByName(bot, 'water_bucket')) return true;
          return false;
        },
        hardMaxMs: cutter ? 6500 : 2400,
        maxAttempts: cutter ? 2 : 1,
      });
      if (digRes.aborted) {
        log('PVP', 'Đã rời khỏi mạng nhện — tự động hủy thao tác đập mạng nhện để quay lại giao tranh!');
        return false;
      }
      if (digRes.broken) {
        log('PVP', `Dính mạng nhện (không có xô nước) — đã phá sạch bằng ${cutter ? cutter.name : 'tay'}!`);
        return true;
      }
      if (!cutter) {
        log('PVP', 'Thiếu xô nước, kiếm và kéo khi kẹt mạng nhện — dừng đập tay để tránh đứng yên chịu đòn!');
      }
      return false;
    } catch {
      return false;
    } finally {
      if (typeof setManualLookLock === 'function') setManualLookLock(false);
      cobwebEscapeBusy = false;
      if (!pendingBucketScoop && typeof equipBestWeapon === 'function') {
        Promise.resolve(equipBestWeapon()).catch(() => {});
      }
    }
  }

  // ===========================================================================
  // PHÁT HIỆN & THOÁT HỐ / LỒNG BLOCK BỊ GIAM (Pillar-Up -> Xô nước bơi ra -> Pearl -> Đập khối thoát!)
  // ===========================================================================
  const BOX_UNBREAKABLE_NAMES = new Set([
    'bedrock',
    'barrier',
    'command_block',
    'repeating_command_block',
    'chain_command_block',
    'structure_block',
    'jigsaw',
    'end_portal_frame',
    'end_portal',
    'nether_portal',
    'reinforced_deepslate',
  ]);

  const BOX_PILLAR_EXCLUDE_NAMES = new Set([
    'tnt',
    'sand',
    'red_sand',
    'gravel',
    'anvil',
    'chipped_anvil',
    'damaged_anvil',
    'cactus',
    'magma_block',
    'campfire',
    'soul_campfire',
    'powder_snow',
    'scaffolding',
    'slime_block',
    'honey_block',
    'respawn_anchor',
    'chest',
    'trapped_chest',
    'ender_chest',
    'shulker_box',
    'crafting_table',
    'furnace',
    'blast_furnace',
    'smoker',
    'enchanting_table',
    'brewing_stand',
    'bed',
    'cobweb',
  ]);

  function findEscapePillarBlock(botRef) {
    if (!botRef?.inventory || typeof botRef.inventory.items !== 'function') return null;
    const items = botRef.inventory.items();
    let best = null;
    let bestScore = -1;
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (!it || !it.name || it.count <= 0) continue;
      const n = it.name;
      if (BOX_PILLAR_EXCLUDE_NAMES.has(n)) continue;
      if (
        n.includes('slab') ||
        n.includes('stairs') ||
        n.includes('fence') ||
        n.includes('wall') ||
        n.includes('door') ||
        n.includes('trapdoor') ||
        n.includes('sign') ||
        n.includes('button') ||
        n.includes('plate') ||
        n.includes('torch') ||
        n.includes('carpet') ||
        n.includes('glass_pane') ||
        n.includes('bed') ||
        n.includes('shulker_box') ||
        n.includes('banner') ||
        n.includes('rail') ||
        n.includes('sapling') ||
        n.includes('flower') ||
        n.includes('seed') ||
        n.includes('bucket') ||
        n.includes('sword') ||
        n.includes('pickaxe') ||
        n.includes('axe') ||
        n.includes('shovel') ||
        n.includes('hoe') ||
        n.includes('bow') ||
        n.includes('apple') ||
        n.includes('potion') ||
        n.includes('pearl') ||
        n.includes('crystal') ||
        n.includes('totem') ||
        n.includes('shield') ||
        n.includes('helmet') ||
        n.includes('chestplate') ||
        n.includes('leggings') ||
        n.includes('boots')
      ) {
        continue;
      }
      // Xác nhận thật sự là khối rắn trong registry (hoặc nằm trong danh sách khối xây dựng phổ biến)
      const blkDef = botRef.registry?.blocksByName?.[n];
      const isCommonSolid =
        CHEAP_ANCHOR_SHIELD_BLOCKS.has(n) ||
        n.endsWith('_planks') ||
        n.endsWith('_log') ||
        n.endsWith('_wool') ||
        n.endsWith('_concrete') ||
        n.endsWith('_terracotta') ||
        n.endsWith('_bricks') ||
        n === 'obsidian' ||
        n === 'crying_obsidian' ||
        n === 'stone' ||
        n === 'end_stone' ||
        n === 'basalt' ||
        n === 'smooth_stone' ||
        n === 'sandstone';
      if (!isCommonSolid && (!blkDef || blkDef.boundingBox !== 'block')) continue;

      let score = CHEAP_ANCHOR_SHIELD_BLOCKS.has(n) ? 100 : n === 'obsidian' ? 35 : 70;
      if (it.slot >= 36 && it.slot <= 44) score += 20; // ưu tiên ô hotbar để đổi 0-tick!
      score += Math.min(15, it.count);
      if (score > bestScore) {
        bestScore = score;
        best = it;
      }
    }
    return best;
  }

  function findBestEscapeToolForBlock(botRef, block) {
    if (!botRef?.inventory || typeof botRef.inventory.items !== 'function' || !block?.name) return null;
    const n = block.name;
    const items = botRef.inventory.items();
    let wantedSuffix = null;
    if (
      n.includes('stone') ||
      n.includes('cobble') ||
      n.includes('deepslate') ||
      n.includes('brick') ||
      n.includes('obsidian') ||
      n.includes('netherrack') ||
      n.includes('basalt') ||
      n.includes('concrete') ||
      n.includes('terracotta') ||
      n.includes('andesite') ||
      n.includes('granite') ||
      n.includes('diorite') ||
      n.includes('iron_block') ||
      n.includes('gold_block') ||
      n.includes('diamond_block') ||
      n.includes('ice')
    ) {
      wantedSuffix = '_pickaxe';
    } else if (n.includes('plank') || n.includes('log') || n.includes('wood') || n.includes('fence') || n.includes('chest') || n.includes('barrel')) {
      wantedSuffix = '_axe';
    } else if (n.includes('dirt') || n.includes('grass') || n.includes('sand') || n.includes('gravel') || n.includes('clay') || n.includes('snow') || n.includes('soul')) {
      wantedSuffix = '_shovel';
    } else if (n.includes('wool') || n.includes('leaves')) {
      wantedSuffix = 'shears';
    }
    if (!wantedSuffix) return null;

    const tierScore = (name) => {
      if (name === 'shears') return 50;
      if (name.startsWith('netherite_')) return 60;
      if (name.startsWith('diamond_')) return 50;
      if (name.startsWith('iron_')) return 40;
      if (name.startsWith('stone_')) return 30;
      if (name.startsWith('golden_')) return 35;
      if (name.startsWith('wooden_')) return 20;
      return 10;
    };

    let best = null;
    let bestScore = -1;
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (!it || !it.name) continue;
      const matches = wantedSuffix === 'shears' ? it.name === 'shears' : it.name.endsWith(wantedSuffix);
      if (!matches) continue;
      const sc = tierScore(it.name) + (it.slot >= 36 && it.slot <= 44 ? 5 : 0);
      if (sc > bestScore) {
        bestScore = sc;
        best = it;
      }
    }
    return best;
  }

  /**
   * Nhận diện O(1) bot có đang bị giam/nhốt trong hố block hoặc lồng 4 vách hay không.
   * Trả về: { isBoxedIn, blockedSides, canClimbUp, roofedIn, bestRimYaw, lowestWallHeight, sideWalls }
   */
  function detectEnclosedBoxTrap(pos) {
    if (!pos) {
      return { isBoxedIn: false, blockedSides: 0, canClimbUp: true, roofedIn: false, bestRimYaw: 0, lowestWallHeight: 0, sideWalls: [] };
    }
    const bx = Math.floor(pos.x);
    const by = Math.floor(pos.y + 0.15);
    const bz = Math.floor(pos.z);

    const headAbove = getBlockSafe(bot, bx, by + 2, bz);
    const canClimbUp = Boolean(!headAbove || isPassableBlock(headAbove) || isWaterBlock(headAbove));
    const roofedIn = !canClimbUp;

    const dirs = [
      { dx: 1, dz: 0, yaw: -Math.PI / 2, faceIntoBot: new Vec3(-1, 0, 0) },
      { dx: -1, dz: 0, yaw: Math.PI / 2, faceIntoBot: new Vec3(1, 0, 0) },
      { dx: 0, dz: 1, yaw: Math.PI, faceIntoBot: new Vec3(0, 0, -1) },
      { dx: 0, dz: -1, yaw: 0, faceIntoBot: new Vec3(0, 0, 1) },
    ];

    let blockedSides = 0;
    let lowestWallHeight = 99;
    let bestRimYaw = bot.entity?.yaw || 0;
    const sideWalls = [];

    for (let i = 0; i < dirs.length; i++) {
      const d = dirs[i];
      const nx = bx + d.dx;
      const nz = bz + d.dz;
      const b0 = getBlockSafe(bot, nx, by, nz);
      const b1 = getBlockSafe(bot, nx, by + 1, nz);
      const b2 = getBlockSafe(bot, nx, by + 2, nz);
      const b3 = getBlockSafe(bot, nx, by + 3, nz);
      const floorOut = getBlockSafe(bot, nx, by - 1, nz);

      const p0 = !b0 || isPassableBlock(b0);
      const p1 = !b1 || isPassableBlock(b1);
      const p2 = !b2 || isPassableBlock(b2);
      const isDangerousOut =
        b0?.name === 'lava' ||
        b0?.name === 'flowing_lava' ||
        floorOut?.name === 'lava' ||
        floorOut?.name === 'flowing_lava';

      // Có thể đi thẳng ra ngoài (2 ô trống) HOẶC nhảy bước lên 1 block (b0 rắn, b1 & b2 & headAbove trống)
      const canWalkOut = p0 && p1 && !isDangerousOut;
      const canStep1Out = !p0 && p1 && p2 && canClimbUp && !isDangerousOut;

      if (!canWalkOut && !canStep1Out) {
        blockedSides++;
        let wallH = 2;
        if (!p2) wallH = !b3 || isPassableBlock(b3) ? 3 : 4;
        if (wallH < lowestWallHeight) {
          lowestWallHeight = wallH;
          bestRimYaw = d.yaw;
        }
        sideWalls.push({
          dx: d.dx,
          dz: d.dz,
          nx,
          nz,
          yaw: d.yaw,
          faceIntoBot: d.faceIntoBot,
          wallHeight: wallH,
          b0,
          b1,
          b2,
          isDangerousOut,
        });
      }
    }

    return {
      isBoxedIn: blockedSides >= 4,
      mostlyEnclosed: blockedSides >= 3,
      blockedSides,
      canClimbUp,
      roofedIn,
      headAbove,
      bestRimYaw,
      lowestWallHeight: lowestWallHeight === 99 ? 0 : lowestWallHeight,
      sideWalls,
      bx,
      by,
      bz,
    };
  }

  /**
   * Khi bot vừa tự xả nước trong hố bị giam: giữ phím nhảy + bơi hướng về phía thành thấp nhất để vọt ra khỏi hố!
   * Trả về true nếu đang chủ động điều khiển bơi thoát hố (không khóa tay cầm nên vẫn CHÉM PHẢN CÔNG được trong lúc bơi!).
   */
  function tickBoxWaterSwimOut(pos, now = Date.now(), options = {}) {
    if (!pos || now >= boxWaterClimbUntil) return false;
    const feetBlk = getBlockSafe(bot, pos.x, pos.y, pos.z);
    const headBlk = getBlockSafe(bot, pos.x, pos.y + 1, pos.z);
    const inWaterNow = Boolean(bot.entity?.isInWater || isWaterBlock(feetBlk) || isWaterBlock(headBlk));
    const trap = detectEnclosedBoxTrap(pos);
    if (!inWaterNow && !trap.isBoxedIn) {
      boxWaterClimbUntil = 0;
      try {
        bot.setControlState('jump', false);
      } catch {
        // ignore
      }
      return false;
    }
    try {
      if (options.steerLook && typeof setLookTarget === 'function') {
        const rimYaw = Number.isFinite(boxWaterClimbYaw) ? boxWaterClimbYaw : trap.bestRimYaw;
        setLookTarget(rimYaw, -0.18);
      }
      bot.setControlState('sneak', false);
      bot.setControlState('back', false);
      bot.setControlState('left', false);
      bot.setControlState('right', false);
      bot.setControlState('sprint', false);
      bot.setControlState('jump', true);
      bot.setControlState('forward', true);
    } catch {
      // ignore
    }
    return true;
  }

  /**
   * Thoát khỏi lồng/hố block bị giam siêu nhanh & chủ động:
   *  1. Đầu thoáng + có Block -> Nhảy đặt block dưới chân (Pillar-Up chống knockback!) leo vọt lên trên thành hố!
   *  2. Đầu thoáng + có Xô nước (hết block hoặc pillar vướng) -> Đổ nước lên thành hố rồi giữ nhảy BƠI VỌT RA + tự múc nước lại sau khi thoát!
   *  3. Đang PvP + có Ender Pearl + hở trời/khe -> Ném Pearl vọt ra ngoài!
   *  4. Bị đậy nắp kín đầu HOẶC không có block & không có nước -> Đập xuyên khối vách/mái mềm nhất bằng đúng công cụ để thoát ra!
   * KHÔNG BAO GIỜ đứng yên chờ chết!
   */
  async function tryEscapeBoxTrapAsync(target = null, now = Date.now(), opts = {}) {
    if (
      boxEscapeBusy ||
      cobwebEscapeBusy ||
      clutchBusy ||
      crystalBusy ||
      anchorBusy ||
      pearlBusy ||
      ninjaBridgeBusy ||
      !isAlive() ||
      isShuttingDown() ||
      !bot.entity?.position
    ) {
      return false;
    }
    if (now - lastBoxEscapeAt < 280) return false;

    const pos = bot.entity.position;
    const trap = detectEnclosedBoxTrap(pos);
    const allowMostly = Boolean(opts.forceWhenStuck && trap.mostlyEnclosed);
    if (!trap.isBoxedIn && !allowMostly) return false;

    // Nếu đang nằm sẵn trong nước ở hố hở đầu -> chỉ cần giữ nhảy bơi lên, không xả thêm nước nữa!
    const feetNow = getBlockSafe(bot, pos.x, pos.y, pos.z);
    const headNow = getBlockSafe(bot, pos.x, pos.y + 1, pos.z);
    const alreadyInWater = Boolean(bot.entity.isInWater || isWaterBlock(feetNow) || isWaterBlock(headNow));
    if (alreadyInWater && trap.canClimbUp) {
      boxWaterClimbYaw = trap.bestRimYaw;
      boxWaterClimbUntil = now + 2200;
      tickBoxWaterSwimOut(pos, now);
      return true;
    }

    if (now > boxPillarFailResetAt) {
      boxPillarFailCount = 0;
    }

    boxEscapeBusy = true;
    lastBoxEscapeAt = now;
    try {
      if (typeof setManualLookLock === 'function') setManualLookLock(true);

      const { bx, by, bz } = trap;
      const inNether = String(bot.game?.dimension || '').toLowerCase().includes('nether');

      const floorUnder = getBlockSafe(bot, bx, by - 1, bz);
      const waterBucket = !inNether && trap.canClimbUp ? findItemByName(bot, 'water_bucket') : null;

      // === ƯU TIÊN XÔ NƯỚC KHI ĐANG PvP CĂNG THẲNG (chống nổ Crystal + không mạo hiểm nhảy đặt block giữa mưa đòn!) ===
      const tryWaterClimbEscape = async () => {
        if (!waterBucket || !isAlive() || isShuttingDown() || !bot.entity?.position) return false;
        await fastEquipHandItem(waterBucket);
        if (bot.heldItem?.name !== 'water_bucket') return false;
        let waterRef = null;
        let waterFace = new Vec3(0, 1, 0);
        let waterDest = { x: bx, y: by, z: bz };

        for (let i = 0; i < trap.sideWalls.length; i++) {
          const w = trap.sideWalls[i];
          if (w.b1 && isSolidBlock(w.b1)) {
            waterRef = w.b1;
            waterFace = w.faceIntoBot;
            waterDest = { x: bx, y: by + 1, z: bz };
            break;
          }
        }
        if (!waterRef && floorUnder && isSolidBlock(floorUnder)) {
          waterRef = floorUnder;
          waterFace = new Vec3(0, 1, 0);
          waterDest = { x: bx, y: by, z: bz };
        }
        if (!waterRef) return false;

        await aimAndFlushBlockFace(waterRef, waterFace);
        const beforeWaterCount = countItemsByName('water_bucket');
        await placeFaceFastNoHang(waterRef, waterFace, 100, { forceLook: 'ignore' });
        if (bot.heldItem?.name === 'water_bucket' && typeof bot.activateItem === 'function') {
          try {
            bot.activateItem();
            bot.usingHeldItem = false;
          } catch {
            // ignore
          }
        }
        await new Promise((r) => setTimeout(r, 70));

        const afterWaterCount = countItemsByName('water_bucket');
        const chkW0 = getBlockSafe(bot, bx, by, bz);
        const chkW1 = getBlockSafe(bot, bx, by + 1, bz);
        const waterPlaced =
          afterWaterCount < beforeWaterCount || isWaterBlock(chkW0) || isWaterBlock(chkW1);

        if (waterPlaced) {
          // Hẹn múc lại xô nước CHỈ SAU KHI bot đã bơi vượt lên cao hơn mặt hố (minExitY = by + 1.45)!
          pendingBucketScoop = {
            x: waterDest.x,
            y: waterDest.y,
            z: waterDest.z,
            bucketType: 'water_bucket',
            placedAt: Date.now(),
            landedAt: 0,
            attempts: 0,
            minExitY: by + 1.45,
          };
          boxWaterClimbYaw = trap.bestRimYaw;
          boxWaterClimbUntil = Date.now() + 2600;
          setLookTarget(trap.bestRimYaw, 0.35);
          tickBoxWaterSwimOut(bot.entity.position, Date.now());
          log('PVP', 'Bị giam trong hố block — xả xô nước bơi thoát an toàn (tự múc lại sau khi lên mặt hố)!');
          return true;
        }
        return false;
      };

      if (opts.inPvp && waterBucket) {
        const swamOut = await tryWaterClimbEscape();
        if (swamOut) return true;
      }

      // === CÁCH PILLAR-UP: ĐẦU THOÁNG + CÓ BLOCK RẮN (dùng trước ngoài PvP hoặc dự phòng khi không có xô nước) ===
      const pillarItem = trap.canClimbUp && boxPillarFailCount < 2 ? findEscapePillarBlock(bot) : null;
      if (pillarItem && floorUnder && isSolidBlock(floorUnder)) {
        await fastEquipHandItem(pillarItem);
        if (isAlive() && !isShuttingDown() && bot.heldItem?.name === pillarItem.name) {
          const curYaw = bot.entity.yaw || 0;
          const downPitch = -Math.PI / 2;
          setLookTarget(curYaw, downPitch);
          if (typeof bot.look === 'function') {
            await bot.look(curYaw, downPitch, true).catch(() => {});
          }
          flushServerLookPacket(curYaw, downPitch);
          await waitOnePhysicsTick(55);

          if (isAlive() && !isShuttingDown() && bot.entity?.position) {
            try {
              bot.setControlState('sneak', false);
              bot.setControlState('forward', false);
              bot.setControlState('back', false);
              bot.setControlState('left', false);
              bot.setControlState('right', false);
              bot.setControlState('jump', true);
            } catch {
              // ignore
            }

            const targetTopY = by + 1.0;
            const jumpStart = Date.now();
            let placedOk = false;
            while (Date.now() - jumpStart < 560) {
              await waitOnePhysicsTick(45);
              if (!isAlive() || isShuttingDown() || !bot.entity?.position) break;
              const livePos = bot.entity.position;
              const liveBlk = getBlockSafe(bot, bx, by, bz);
              if (liveBlk && isSolidBlock(liveBlk)) {
                placedOk = true;
                break;
              }
              if (livePos.y >= targetTopY + 0.03) {
                if (bot.heldItem?.name !== pillarItem.name) {
                  await fastEquipHandItem(pillarItem);
                }
                flushServerLookPacket(bot.entity.yaw || curYaw, downPitch);
                await placeFaceFastNoHang(floorUnder, new Vec3(0, 1, 0), 140, { forceLook: 'ignore' });
                await new Promise((r) => setTimeout(r, 35));
                const checkBlk = getBlockSafe(bot, bx, by, bz);
                if (checkBlk && isSolidBlock(checkBlk)) {
                  placedOk = true;
                  break;
                }
              }
            }
            try {
              bot.setControlState('jump', false);
            } catch {
              // ignore
            }
            if (placedOk) {
              boxPillarFailCount = 0;
              log('PVP', `Bị giam trong hố block — đã nhảy đặt ${pillarItem.name} dưới chân leo thoát lên!`);
              return true;
            }
            boxPillarFailCount++;
            boxPillarFailResetAt = Date.now() + 4500;
          }
        }
      }

      // === CÁCH XÔ NƯỚC DỰ PHÒNG (ngoài PvP hoặc sau khi Pillar thất bại) ===
      if (!opts.inPvp && waterBucket) {
        const swamOut = await tryWaterClimbEscape();
        if (swamOut) return true;
      }

      // === CÁCH 3: ĐANG PvP + CÓ ENDER PEARL + ĐẦU THOÁNG -> NÉM PEARL VỌT RA NGOÀI ===
      if (opts.inPvp && trap.canClimbUp && pvpConfig.skills.pearl && findItemByName(bot, 'ender_pearl')) {
        if (typeof setManualLookLock === 'function') setManualLookLock(false);
        boxEscapeBusy = false;
        const pearled = await tryPearlEscapeAsync(target?.position || null, Date.now(), {
          reason: 'thoát hố bị giam block khi PvP',
        });
        if (pearled) return true;
        boxEscapeBusy = true;
        if (typeof setManualLookLock === 'function') setManualLookLock(true);
      }

      // === CÁCH 4: BỊ ĐẬY NẮP KÍN ĐẦU HOẶC KHÔNG CÓ BLOCK & XÔ NƯỚC -> ĐẬP XUYÊN KHỐI MỀM NHẤT ĐỂ THOÁT! ===
      if (!waterBucket && !pillarItem) {
        log('PVP', 'Thiếu cả xô nước lẫn block để leo hố — chuyển sang đập xuyên khối mềm nhất để thoát!');
      }
      const digCandidates = [];
      const evalDigCandidate = (blk, priorityBonus) => {
        if (!blk || !blk.name || isPassableBlock(blk) || isWaterBlock(blk)) return;
        if (BOX_UNBREAKABLE_NAMES.has(blk.name)) return;
        if (blk.name === 'lava' || blk.name === 'flowing_lava' || blk.name === 'fire') return;
        const bestTool = findBestEscapeToolForBlock(bot, blk);
        // Ước lượng thời gian đập (ưu tiên khối vỡ nhanh: gỗ, đất, len, kính, đá cuội có cúp; tránh đập tay vào obsidian 250 giây!)
        let estMs = 1500;
        if (blk.name === 'obsidian' || blk.name === 'crying_obsidian' || blk.name === 'ancient_debris' || blk.name === 'respawn_anchor') {
          if (!bestTool || (!bestTool.name.startsWith('diamond_') && !bestTool.name.startsWith('netherite_'))) {
            return; // Không có cúp Kim Cương/Netherite -> tuyệt đối không đứng đập obsidian vô vọng!
          }
          estMs = 9500;
        } else if (typeof bot.digTime === 'function') {
          try {
            const rawT = Number(bot.digTime(blk));
            if (Number.isFinite(rawT) && rawT > 0) estMs = rawT;
          } catch {
            // ignore
          }
        }
        // Nếu có đúng công cụ trong túi thì thời gian thực tế nhanh hơn rất nhiều so với tay không
        if (bestTool && bot.heldItem?.name !== bestTool.name) {
          estMs = Math.min(estMs, estMs * 0.25);
        }
        if (estMs > 12000) return;
        digCandidates.push({ blk, tool: bestTool, score: priorityBonus - estMs * 0.01 });
      };

      // Nếu bị đậy nắp kín đầu -> ưu tiên cao đập nắp nếu có block/xô nước để vọt lên, hoặc vẫn xét làm phương án dự phòng nếu 4 vách quá cứng
      if (trap.roofedIn && trap.headAbove) {
        const canClimbAfterRoofBreak = Boolean(findEscapePillarBlock(bot) || (!inNether && findItemByName(bot, 'water_bucket')));
        evalDigCandidate(trap.headAbove, canClimbAfterRoofBreak ? 45 : 18);
      }

      // Đánh giá 4 vách xung quanh (ưu tiên hoàn thành vách đã đục sẵn 1 ô để mở cửa ra ngay; tránh vách tiếp giáp lava)
      for (let i = 0; i < trap.sideWalls.length; i++) {
        const w = trap.sideWalls[i];
        if (w.isDangerousOut) continue;
        const b1Open = !w.b1 || isPassableBlock(w.b1);
        const b0Open = !w.b0 || isPassableBlock(w.b0);
        if (!b1Open) evalDigCandidate(w.b1, b0Open ? 55 : 30);
        if (!b0Open) evalDigCandidate(w.b0, b1Open ? 55 : 26);
      }

      if (digCandidates.length > 0) {
        digCandidates.sort((a, b) => b.score - a.score);
        const pick = digCandidates[0];
        if (pick.tool) {
          await fastEquipHandItem(pick.tool);
        }
        if (!isAlive() || isShuttingDown()) return false;
        const bxDig = pick.blk.position.x;
        const byDig = pick.blk.position.y;
        const bzDig = pick.blk.position.z;
        log('PVP', `Bị giam kín block — đang phá ${pick.blk.name} bằng ${pick.tool ? pick.tool.name : 'tay'} để mở đường thoát!`);
        const digRes = await digBlockReliably(bot, pick.blk, {
          isAlive,
          isShuttingDown,
          getBlockSafe,
          isPassableBlock,
          setManualLookLock,
          shouldAbort: () => {
            const livePos = bot.entity?.position;
            if (!livePos) return true;
            // Chỉ hủy ngang nếu bot đã thực sự thoát khỏi hố bị giam TRƯỚC khi khối mục tiêu vỡ
            const curBlk = getBlockSafe(bot, bxDig, byDig, bzDig);
            if (!curBlk || isPassableBlock(curBlk)) return false;
            if (!detectEnclosedBoxTrap(livePos).isBoxedIn) return true;
            return false;
          },
          hardMaxMs: 6500,
          maxAttempts: 1,
        });
        if (digRes.broken || !getBlockSafe(bot, bxDig, byDig, bzDig) || isPassableBlock(getBlockSafe(bot, bxDig, byDig, bzDig))) {
          return true;
        }
      }

      return false;
    } catch {
      return false;
    } finally {
      if (typeof setManualLookLock === 'function') setManualLookLock(false);
      boxEscapeBusy = false;
      const scoopDeferredForClimb = Boolean(pendingBucketScoop && typeof pendingBucketScoop.minExitY === 'number');
      if ((!pendingBucketScoop || scoopDeferredForClimb) && typeof equipBestWeapon === 'function') {
        Promise.resolve(equipBestWeapon()).catch(() => {});
      }
    }
  }

  /**
   * Phát hiện cơ hội đặt block Ninja Bridge (chỉ áp dụng cho PvP với người chơi!):
   * - Khi đang đuổi đối thủ qua khe hở / vực / hố sâu >= 2 block (hoặc rãnh nước/lava) cùng cao độ.
   */
  function detectPvpNinjaBridgeOpportunity(pos, target) {
    if (!pos || !target?.position || !bot.entity?.onGround) return null;
    const dx = target.position.x - pos.x;
    const dz = target.position.z - pos.z;
    const dy = target.position.y - pos.y;
    const horizDist = Math.hypot(dx, dz);
    if (horizDist < 3.2 || horizDist > 30) return null;
    if (dy < -3.0 || dy > 4.5) return null;

    const blockItem = findPlaceableBlock(bot, { allowGravity: false });
    if (!blockItem) return null;

    const dirX = Math.abs(dx) >= Math.abs(dz) ? Math.sign(dx) : 0;
    const dirZ = Math.abs(dx) >= Math.abs(dz) ? 0 : Math.sign(dz);
    if (dirX === 0 && dirZ === 0) return null;

    const bx = Math.floor(pos.x);
    const floorY = Math.floor(pos.y + 0.15) - 1;
    const bz = Math.floor(pos.z);

    // Cho phép đứng ngay trên khối tựa HOẶC đang hơi chồm mép sang ô kế tiếp
    let startBx = bx;
    let startBz = bz;
    let curFloor = getBlockSafe(bot, startBx, floorY, startBz);
    if (!curFloor || !isSolidBlock(curFloor)) {
      const prevFloor = getBlockSafe(bot, bx - dirX, floorY, bz - dirZ);
      if (prevFloor && isSolidBlock(prevFloor)) {
        startBx = bx - dirX;
        startBz = bz - dirZ;
        curFloor = prevFloor;
      } else {
        return null;
      }
    }

    const nextX = startBx + dirX;
    const nextZ = startBz + dirZ;
    const nextFloor = getBlockSafe(bot, nextX, floorY, nextZ);
    const nextFeet = getBlockSafe(bot, nextX, floorY + 1, nextZ);
    const nextHead = getBlockSafe(bot, nextX, floorY + 2, nextZ);

    // Phải là khoảng trống phía trước mặt sàn và thoáng đầu để bắc cầu
    if (!isPassableBlock(nextFloor) || isSolidBlock(nextFloor)) return null;
    if (!isPassableBlock(nextFeet) || !isPassableBlock(nextHead)) return null;

    // Phải là hố/rãnh thực sự (sâu >= 2 block hoặc có nước/lava bên dưới), không phải bậc thang 1 block
    const belowNext1 = getBlockSafe(bot, nextX, floorY - 1, nextZ);
    const isRealGap =
      !belowNext1 ||
      isPassableBlock(belowNext1) ||
      isWaterBlock(belowNext1) ||
      belowNext1.name === 'lava' ||
      belowNext1.name === 'flowing_lava';
    if (!isRealGap) return null;

    return {
      dirX,
      dirZ,
      floorY,
      startBx,
      startBz,
      blockItem,
    };
  }

  /**
   * KỸ NĂNG PvP CƠ BẢN 2: Ninja Bridge (Speed-Bridge) chuẩn người chơi thật, thân thiện anti-cheat:
   * - Giữ hướng lưng thẳng trục & di chuyển liền mạch qua nhiều block (không dừng khựng đầu-cuối mỗi nhịp).
   * - Đứng chạy lùi nhanh ở phần an toàn của khối -> nháy ngồi (tap-sneak) đúng sát mép khối ->
   *   xoay sẵn vào mặt bên thật từ lúc tiến tới mép (chỉ 1 nhịp sync look gọn gàng) ->
   *   đặt khối mặt thật -> xác nhận tức thì bằng blockUpdate -> ĐỨNG DẬY (un-sneak) ngay để nối nhịp kế tiếp!
   * - Không dùng air-place / góc quay giả kiểu hack; nếu đặt hụt vẫn giữ Shift kéo người về an toàn.
   */
  async function tryPvpNinjaBridgeAsync(target, opp, now = Date.now()) {
    if (ninjaBridgeBusy || clutchBusy || crystalBusy || anchorBusy || cobwebEscapeBusy || crystalShieldActive || pearlBusy) {
      return false;
    }
    if (!opp || !target?.position || now - lastNinjaBridgeAt < 400) return false;

    ninjaBridgeBusy = true;
    lastNinjaBridgeAt = now;
    const { dirX, dirZ, floorY } = opp;
    const faceVec = new Vec3(dirX, 0, dirZ);
    const dirSign = dirX !== 0 ? dirX : dirZ;
    // Quay lưng về hướng bắc cầu: trong Mineflayer hướng đi lùi là (+sin(yaw), +cos(yaw)) == (dirX, dirZ)
    const backYaw = normalizeAngle(Math.atan2(dirX, dirZ));
    const approachPitch = -1.34;
    let anchorX = opp.startBx;
    let anchorZ = opp.startBz;
    let placedCount = 0;

    function waitSolidConfirmFast(bx, by, bz, maxMs = 150) {
      const first = getBlockSafe(bot, bx, by, bz);
      if (first && isSolidBlock(first)) return Promise.resolve(true);
      return new Promise((resolve) => {
        let settled = false;
        let pollTimer = null;
        let endTimer = null;
        const cleanup = () => {
          if (pollTimer) clearInterval(pollTimer);
          if (endTimer) clearTimeout(endTimer);
          if (bot && typeof bot.removeListener === 'function') {
            bot.removeListener('blockUpdate', onUpdate);
          }
        };
        const done = (val) => {
          if (settled) return;
          settled = true;
          cleanup();
          resolve(val);
        };
        const onUpdate = (_oldBlk, newBlk) => {
          if (!newBlk?.position) return;
          if (
            Math.floor(newBlk.position.x) === bx &&
            Math.floor(newBlk.position.y) === by &&
            Math.floor(newBlk.position.z) === bz &&
            isSolidBlock(newBlk)
          ) {
            done(true);
          }
        };
        if (bot && typeof bot.on === 'function') {
          bot.on('blockUpdate', onUpdate);
        }
        pollTimer = setInterval(() => {
          const blk = getBlockSafe(bot, bx, by, bz);
          if (blk && isSolidBlock(blk)) done(true);
        }, 12);
        endTimer = setTimeout(() => {
          const blk = getBlockSafe(bot, bx, by, bz);
          done(Boolean(blk && isSolidBlock(blk)));
        }, maxMs);
      });
    }

    async function smoothTurnLook(targetYaw, targetPitch, opts = {}) {
      const startYaw = typeof bot.entity?.yaw === 'number' ? bot.entity.yaw : targetYaw;
      const startPitch = typeof bot.entity?.pitch === 'number' ? bot.entity.pitch : targetPitch;
      const dYaw = normalizeAngle(targetYaw - startYaw);
      const dPitch = targetPitch - startPitch;
      const maxDelta = Math.max(Math.abs(dYaw), Math.abs(dPitch));
      const stepMs = opts.stepMs ?? 20;
      const minSteps = opts.minSteps ?? 2;
      const maxSteps = opts.maxSteps ?? 5;
      const steps =
        maxDelta < 0.08
          ? 1
          : Math.max(minSteps, Math.min(maxSteps, Math.ceil(maxDelta / 0.68)));

      for (let s = 1; s <= steps; s++) {
        if (!isAlive() || isShuttingDown() || !bot.entity) break;
        // Đường cong giảm tốc (ease-out) giống tay chuột người chơi thật khi quay đầu
        const rawT = s / steps;
        const easeT = 1 - (1 - rawT) * (1 - rawT);
        const curY = normalizeAngle(startYaw + dYaw * easeT);
        const curP = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, startPitch + dPitch * easeT));
        setLookTarget(curY, curP);
        if (typeof bot.look === 'function') {
          await bot.look(curY, curP, s === steps).catch(() => {});
        }
        flushServerLookPacket(curY, curP);
        if (s < steps) {
          await new Promise((r) => setTimeout(r, stepMs));
        }
      }
    }

    function computeSideFaceAim(livePos, ax, az) {
      const faceX = ax + 0.5 + dirX * 0.5;
      const faceY = floorY + 0.52;
      const faceZ = az + 0.5 + dirZ * 0.5;
      const fdx = faceX - livePos.x;
      const fdy = faceY - (livePos.y + 1.27);
      const fdz = faceZ - livePos.z;
      const fHoriz = Math.max(0.06, Math.hypot(fdx, fdz));
      // Độ lệch tay chuột cực nhỏ (±0.024 rad) để không khóa pixel giống robot
      const jitterYaw = (Math.random() - 0.5) * 0.048;
      const jitterPitch = (Math.random() - 0.5) * 0.036;
      return {
        yaw: normalizeAngle(Math.atan2(-fdx, -fdz) + jitterYaw),
        pitch: Math.max(-Math.PI / 2, Math.min(Math.PI / 2, Math.atan2(fdy, fHoriz) + jitterPitch)),
      };
    }

    try {
      if (typeof setManualLookLock === 'function') setManualLookLock(true);

      const maxSteps = 7;
      for (let step = 0; step < maxSteps; step++) {
        if (!isAlive() || isShuttingDown() || !bot.entity?.position || !target?.position) break;
        const pos = bot.entity.position;
        if (!bot.entity.onGround) break;
        if (findDangerousCrystalThreat(pos)) break;
        const distToTarget = Math.hypot(target.position.x - pos.x, target.position.z - pos.z);
        if (distToTarget <= 3.05) break;

        const blockItem = findPlaceableBlock(bot, { allowGravity: false });
        if (!blockItem) break;
        if (typeof bot.equip === 'function' && bot.heldItem?.name !== blockItem.name) {
          await bot.equip(blockItem, 'hand');
          await waitOnePhysicsTick(30);
        }

        const anchorBlk = getBlockSafe(bot, anchorX, floorY, anchorZ);
        if (!anchorBlk || !isSolidBlock(anchorBlk)) break;

        const nextX = anchorX + dirX;
        const nextZ = anchorZ + dirZ;
        const nextFloor = getBlockSafe(bot, nextX, floorY, nextZ);
        const nextFeet = getBlockSafe(bot, nextX, floorY + 1, nextZ);
        const nextHead = getBlockSafe(bot, nextX, floorY + 2, nextZ);
        if (!isPassableBlock(nextFloor) || isSolidBlock(nextFloor) || !isPassableBlock(nextFeet) || !isPassableBlock(nextHead)) {
          break;
        }

        if (step > 0) {
          const belowNext = getBlockSafe(bot, nextX, floorY - 1, nextZ);
          const stillGap =
            !belowNext ||
            isPassableBlock(belowNext) ||
            isWaterBlock(belowNext) ||
            belowNext.name === 'lava' ||
            belowNext.name === 'flowing_lava';
          if (!stillGap) break;
        }

        const anchorCenter = dirX !== 0 ? anchorX + 0.5 : anchorZ + 0.5;
        const edgeCoord = anchorCenter + dirSign * 0.5;

        // Căn nhẹ trục ngang nếu lệch khỏi tâm dải cầu > 0.22 block
        const lateralDelta = dirX !== 0 ? (anchorZ + 0.5 - pos.z) : (anchorX + 0.5 - pos.x);
        if (Math.abs(lateralDelta) > 0.22) {
          const rightX = -Math.cos(backYaw);
          const rightZ = Math.sin(backYaw);
          const projRight = (dirX !== 0 ? 0 : lateralDelta) * rightX + (dirX !== 0 ? lateralDelta : 0) * rightZ;
          bot.setControlState('sneak', true);
          bot.setControlState('right', projRight > 0);
          bot.setControlState('left', projRight < 0);
          await new Promise((r) => setTimeout(r, 45));
          bot.setControlState('right', false);
          bot.setControlState('left', false);
        }

        bot.setControlState('forward', false);
        bot.setControlState('sprint', false);
        bot.setControlState('jump', false);
        bot.setControlState('left', false);
        bot.setControlState('right', false);

        // Ở khối đầu tiên: chạy thẳng (đứng) ra gần mép khe hở trước rồi MỚI quay người 180° cúi xuống đặt block!
        const forwardGapYaw = normalizeAngle(Math.atan2(-dirX, -dirZ));
        if (step === 0) {
          const initCoord = dirX !== 0 ? bot.entity.position.x : bot.entity.position.z;
          const initDistToEdge = (edgeCoord - initCoord) * dirSign;
          if (initDistToEdge > 0.34) {
            await smoothTurnLook(forwardGapYaw, -0.22, { stepMs: 18, minSteps: 2, maxSteps: 3 });
            bot.setControlState('sneak', false);
            bot.setControlState('forward', true);
            const runStart = Date.now();
            while (Date.now() - runStart < 280) {
              if (!isAlive() || isShuttingDown() || !bot.entity?.position || !bot.entity.onGround) break;
              const c = dirX !== 0 ? bot.entity.position.x : bot.entity.position.z;
              if ((edgeCoord - c) * dirSign <= 0.32) break;
              await new Promise((r) => setTimeout(r, 14));
            }
            bot.setControlState('forward', false);
          }
          // Quay người mượt ~180° + cúi nhìn xuống mặt bên của khối tựa
          await smoothTurnLook(backYaw, approachPitch, { stepMs: 22, minSteps: 3, maxSteps: 5 });
        }

        // PHA 1 — ĐỨNG LÙI NHANH (sneak = false) tới sát ngưỡng 0.20 block trước mép
        const curCoord1 = dirX !== 0 ? bot.entity.position.x : bot.entity.position.z;
        const distToEdge1 = (edgeCoord - curCoord1) * dirSign;
        if (distToEdge1 > 0.20) {
          bot.setControlState('sneak', false);
          bot.setControlState('back', true);
          const standStart = Date.now();
          while (Date.now() - standStart < 220) {
            if (!isAlive() || isShuttingDown() || !bot.entity?.position || !bot.entity.onGround) break;
            const c = dirX !== 0 ? bot.entity.position.x : bot.entity.position.z;
            if ((edgeCoord - c) * dirSign <= 0.20) break;
            await new Promise((r) => setTimeout(r, 12));
          }
        }

        // PHA 2 — NHÁY NGỒI (TAP-SNEAK) ĐÚNG MÉP: vừa chạm ngưỡng overhang (>= 0.12) là dừng nhịp & canh mặt bên!
        bot.setControlState('sneak', true);
        bot.setControlState('back', true);
        let prevEdgeCoord = dirX !== 0 ? bot.entity.position.x : bot.entity.position.z;
        let stagnantTicks = 0;
        const sneakStart = Date.now();
        while (Date.now() - sneakStart < 260) {
          if (!isAlive() || isShuttingDown() || !bot.entity?.position || !bot.entity.onGround) break;
          await new Promise((r) => setTimeout(r, 14));
          const c = dirX !== 0 ? bot.entity.position.x : bot.entity.position.z;
          const overhang = (c - edgeCoord) * dirSign;
          if (overhang >= 0.12) break;
          if (Math.abs(c - prevEdgeCoord) < 0.008 && overhang >= 0.03) {
            stagnantTicks++;
            if (stagnantTicks >= 2) break;
          } else {
            stagnantTicks = 0;
          }
          prevEdgeCoord = c;
        }
        bot.setControlState('back', false);

        if (!isAlive() || isShuttingDown() || !bot.entity?.position || !bot.entity.onGround) break;

        // Xoay mượt (không teleport 1 tick) vào mặt bên thật từ mắt khi ngồi và chờ 1 nhịp để server ghi nhận tư thế ngồi + quay mặt
        const aim = computeSideFaceAim(bot.entity.position, anchorX, anchorZ);
        await smoothTurnLook(aim.yaw, aim.pitch, { stepMs: 18, minSteps: 2, maxSteps: 3 });
        await waitOnePhysicsTick(35);
        flushServerLookPacket(aim.yaw, aim.pitch);

        const freshBlock = findPlaceableBlock(bot, { allowGravity: false });
        if (!freshBlock) break;
        if (typeof bot.equip === 'function' && bot.heldItem?.name !== freshBlock.name) {
          await bot.equip(freshBlock, 'hand');
          await waitOnePhysicsTick(25);
        }

        // Đặt vào mặt bên thật + vung tay rõ ràng + chờ xác nhận blockUpdate (tối đa 150ms)
        await placeFaceFastNoHang(anchorBlk, faceVec, 150, { forceLook: 'ignore' });
        if (typeof bot._genericPlace !== 'function' && typeof bot.swingArm === 'function') {
          try { bot.swingArm('right'); } catch { /* ignore */ }
        }
        let confirmed = await waitSolidConfirmFast(nextX, floorY, nextZ, 150);
        if (!confirmed && isAlive() && !isShuttingDown()) {
          const retryAim = computeSideFaceAim(bot.entity.position, anchorX, anchorZ);
          await smoothTurnLook(retryAim.yaw, retryAim.pitch, { stepMs: 16, minSteps: 1, maxSteps: 2 });
          await placeFaceFastNoHang(anchorBlk, faceVec, 140, { forceLook: 'ignore' });
          if (typeof bot._genericPlace !== 'function' && typeof bot.swingArm === 'function') {
            try { bot.swingArm('right'); } catch { /* ignore */ }
          }
          confirmed = await waitSolidConfirmFast(nextX, floorY, nextZ, 155);
        }

        if (!confirmed) {
          // Chưa đặt được -> giữ Shift kéo người về trên khối tựa an toàn rồi dừng!
          bot.setControlState('forward', true);
          await new Promise((r) => setTimeout(r, 95));
          bot.setControlState('forward', false);
          break;
        }

        placedCount++;
        anchorX = nextX;
        anchorZ = nextZ;

        // PHA 3 — Giữ ngồi ~1 nhịp cực ngắn cho tự nhiên rồi mới đứng dậy lùi nối tiếp sang khối kế!
        await new Promise((r) => setTimeout(r, 26));
        bot.setControlState('sneak', false);
        await smoothTurnLook(backYaw, approachPitch, { stepMs: 16, minSteps: 1, maxSteps: 2 });
        bot.setControlState('back', true);

        const newCenter = dirX !== 0 ? anchorX + 0.5 : anchorZ + 0.5;
        const stepStart = Date.now();
        while (Date.now() - stepStart < 175) {
          if (!isAlive() || isShuttingDown() || !bot.entity?.position || !bot.entity.onGround) break;
          const c = dirX !== 0 ? bot.entity.position.x : bot.entity.position.z;
          if ((c - newCenter) * dirSign >= -0.06) break;
          await new Promise((r) => setTimeout(r, 12));
        }
      }
      bot.setControlState('back', false);

      // Xong cầu -> quay đầu mượt lại phía trước hướng đối thủ thay vì giật 180° trong 1 tick!
      if (placedCount > 0 && isAlive() && !isShuttingDown() && target?.position && bot.entity?.position) {
        const dxEnd = target.position.x - bot.entity.position.x;
        const dzEnd = target.position.z - bot.entity.position.z;
        const targetYaw = Math.atan2(-dxEnd, -dzEnd);
        await smoothTurnLook(targetYaw, 0.0, { stepMs: 18, minSteps: 2, maxSteps: 4 });
        log('PVP', `Ninja Bridge (chạy tới mép, quay người mượt, nháy ngồi): đã nối ${placedCount} block áp sát đối thủ!`);
      }
      return placedCount > 0;
    } catch {
      return placedCount > 0;
    } finally {
      try {
        bot.setControlState('sneak', false);
        bot.setControlState('back', false);
        bot.setControlState('forward', false);
        bot.setControlState('left', false);
        bot.setControlState('right', false);
      } catch {
        // ignore
      }
      if (typeof setManualLookLock === 'function') setManualLookLock(false);
      ninjaBridgeBusy = false;
      if (typeof equipBestWeapon === 'function') {
        Promise.resolve(equipBestWeapon()).catch(() => {});
      }
    }
  }

  /**
   * Kiểm tra an toàn tự thân NGHIÊM NGẶT cho vụ nổ End Crystal (tránh tuyệt đối cảnh tự làm vỡ Totem!):
   * - Trong Minecraft Java, khối Obsidian chỉ che chân bot khi CHÂN BOT THỰC SỰ DÁN ĐẤT VÀ THẤP HƠN MẶT TRÊN OBSIDIAN (pos.y <= crystalY - 0.72),
   *   hoặc bot đứng sâu trong hố thấp hơn khối Obsidian (pos.y <= crystalY - 0.85).
   * - Nếu bot đang nhảy lên ngang mặt trên Obsidian -> KHÔNG ĐƯỢC CHE CHÂN -> bắt buộc đứng xa >= 4.2 block!
   */
  function isCrystalBlastSafeForBot(pos, crystalX, crystalY, crystalZ, hasTotem) {
    if (!pos) return false;
    const botDist = Math.hypot(crystalX - pos.x, crystalY - pos.y, crystalZ - pos.z);
    if (botDist < 1.85) return false;

    const onGround = bot.entity?.onGround !== false;
    const feetInHoleBelow = pos.y <= crystalY - 0.85;
    const feetGroundedBehindObs = onGround && pos.y <= crystalY - 0.72;

    if (feetInHoleBelow && botDist >= 1.85) return true;
    if (feetGroundedBehindObs && botDist >= 1.95) return true;
    if (botDist >= 4.45) return true;
    if (hasTotem && onGround && botDist >= 4.05 && pos.y <= crystalY + 0.15) return true;
    return false;
  }

  /**
   * Kiểm tra ô đặt End Crystal (bx, by+1, bz) có bị bất kỳ thực thể nào (người chơi, quái, crystal khác...) chắn hitbox hay không.
   * Trong Minecraft Java, server TỪ CHỐI sinh End Crystal nếu hộp 1x2 phía trên Obsidian trùng với hitbox thực thể!
   */
  function isCrystalSpaceClearOfEntities(bx, by, bz) {
    if (!bot.entities) return true;
    const minX = bx;
    const maxX = bx + 1;
    const minY = by + 1;
    const maxY = by + 3;
    const minZ = bz;
    const maxZ = bz + 1;

    for (const id in bot.entities) {
      const e = bot.entities[id];
      if (!e || !e.position) continue;
      const hw = e.type === 'player' ? 0.34 : 0.32;
      const eh = e.type === 'player' ? 1.82 : 1.6;
      const ex = e.position.x;
      const ey = e.position.y;
      const ez = e.position.z;
      if (ex + hw > minX && ex - hw < maxX && ez + hw > minZ && ez - hw < maxZ && ey + eh > minY && ey < maxY) {
        return false;
      }
    }
    return true;
  }

  /**
   * Kiểm tra CHÂN ĐỐI THỦ có thực sự LỘ RA trước vụ nổ End Crystal hay không (Hit-Crystal / Low-ground Crystal):
   * - Đối thủ lĩnh trọn sát thương (phá Totem cực nhanh!) khi:
   *   1. Chân đối thủ nằm NGANG HOẶC CAO HƠN mặt trên khối Obsidian (target.y >= crystalY - 0.32) — đang nhảy, đứng cao hơn, hoặc Obsidian nằm âm trong sàn!
   *   2. Đối thủ vừa bị bot chém/nổ hất tung trong cửa sổ Hit-Crystal (<= 950ms) ở cùng độ cao trở lên (target.y >= obsY - 0.15) — đánh kiếm xong đặt nổ ngay!
   *   3. Đối thủ đang bật lên / rời mặt đất (vy > 0.05 || onGround === false) ở độ cao >= obsY + 0.05.
   */
  function isTargetExposedToCrystal(target, obsY, crystalY, now = Date.now()) {
    if (!target?.position) return false;
    const targetFeetY = target.position.y;
    if (targetFeetY >= crystalY - 0.32) return true;
    const targetVy = typeof target.velocity?.y === 'number' ? target.velocity.y : 0;
    const recentlyLaunched = Boolean(lastLaunchTarget && lastLaunchTarget.id === target.id && now - lastLaunchTarget.at <= 950);
    if (recentlyLaunched && targetFeetY >= obsY - 0.15) return true;
    if ((targetVy > 0.05 || target.onGround === false) && targetFeetY >= obsY + 0.05) return true;
    return false;
  }

  function normAngleLocal(a) {
    if (typeof normalizeAngle === 'function') return normalizeAngle(a);
    let r = a;
    while (r > Math.PI) r -= Math.PI * 2;
    while (r < -Math.PI) r += Math.PI * 2;
    return r;
  }

  /**
   * Tìm End Crystal nguy hiểm gần bot mà chân bot KHÔNG được che bởi Obsidian.
   */
  function findDangerousCrystalThreat(pos, now = Date.now(), respectIgnore = false) {
    if (!bot.entities || !pos) return null;
    let closest = null;
    let bestDist = 5.8;
    const ids = Object.keys(bot.entities);
    for (let i = 0; i < ids.length; i++) {
      const e = bot.entities[ids[i]];
      if (!e || !e.position) continue;
      const n = String(e.name || '').toLowerCase();
      if (n !== 'end_crystal' && n !== 'ender_crystal') continue;
      if (respectIgnore) {
        const exp = crystalShieldIgnoreUntil.get(e.id);
        if (exp && now < exp) continue;
      }
      const d = Math.hypot(e.position.x - pos.x, e.position.y - pos.y, e.position.z - pos.z);
      if (d >= bestDist) continue;
      // Nếu chân bot KHÔNG được che an toàn bởi khối Obsidian phía dưới -> đây là Crystal gây sát thương cực lớn!
      if (!isCrystalBlastSafeForBot(pos, e.position.x, e.position.y, e.position.z, false)) {
        bestDist = d;
        closest = { entity: e, dist: d };
      }
    }
    return closest;
  }

  /**
   * Chọn hướng chạy thoát an toàn nhất ra xa End Crystal (ưu tiên tụt xuống thấp hơn mặt Obsidian để lấy lá chắn chân!).
   */
  function pickBestCrystalEscapeYaw(pos, crystalPos) {
    const dx = pos.x - crystalPos.x;
    const dz = pos.z - crystalPos.z;
    const horiz = Math.hypot(dx, dz);
    const awayYaw = horiz > 0.08 ? Math.atan2(-dx, -dz) : normAngleLocal((bot.entity?.yaw || 0) + Math.PI);

    if (typeof isDirectionSafeStep !== 'function') {
      return awayYaw;
    }

    const offsets = [0, 0.55, -0.55, 1.15, -1.15, 1.57, -1.57, 2.2, -2.2];
    let bestYaw = awayYaw;
    let bestScore = -Infinity;
    for (let i = 0; i < offsets.length; i++) {
      const candYaw = normAngleLocal(awayYaw + offsets[i]);
      const step = isDirectionSafeStep(bot, pos, candYaw, 1.05, false);
      if (!step || !step.safe) continue;
      let score = 5.0 - Math.abs(offsets[i]) * 1.4;
      // Ưu tiên cực mạnh hướng tụt xuống 1 bậc (rơi khỏi khối Obsidian -> chân được che kín giảm 80% sát thương nổ!)
      if (step.kind === 'drop' || (typeof step.nextY === 'number' && step.nextY < pos.y - 0.5)) {
        score += 4.5;
      } else if (step.kind === 'flat') {
        score += 1.2;
      }
      if (score > bestScore) {
        bestScore = score;
        bestYaw = candYaw;
      }
    }
    return bestYaw;
  }

  /**
   * Vừa giữ mặt quay thẳng vào End Crystal (để Khiên chắn 180° phía trước) vừa lùi/lách dần ra khỏi vùng nổ.
   */
  function steerAwayWhileFacingCrystal(pos, crystalPos, faceYaw) {
    const escapeYaw = pickBestCrystalEscapeYaw(pos, crystalPos);
    const rel = normAngleLocal(escapeYaw - faceYaw);
    const cosRel = Math.cos(rel);
    const sinRel = Math.sin(rel);
    try {
      bot.setControlState('sprint', false);
      bot.setControlState('sneak', false);
      bot.setControlState('back', cosRel < -0.2);
      bot.setControlState('forward', cosRel > 0.45);
      bot.setControlState('left', sinRel > 0.35);
      bot.setControlState('right', sinRel < -0.35);
    } catch {
      // ignore
    }
  }

  function clearCrystalEvadeControls() {
    try {
      bot.setControlState('forward', false);
      bot.setControlState('back', false);
      bot.setControlState('left', false);
      bot.setControlState('right', false);
      bot.setControlState('sprint', false);
    } catch {
      // ignore
    }
  }

  function releaseCrystalShield() {
    if (!crystalShieldActive) return;
    crystalShieldActive = false;
    crystalShieldUntil = 0;
    try {
      if (typeof bot.deactivateItem === 'function') {
        bot.deactivateItem();
      }
    } catch {
      // ignore
    }
    clearCrystalEvadeControls();
    if (!crystalShieldOffhand && typeof equipBestWeapon === 'function') {
      Promise.resolve(equipBestWeapon()).catch(() => {});
    }
    crystalShieldOffhand = false;
  }

  function startCrystalEvade(crystalEntity, pos, now, durationMs = 680, ignoreMs = 2400) {
    if (!crystalEntity?.position || !pos) return false;
    releaseCrystalShield();
    crystalShieldEntityId = null;
    crystalShieldStareStartAt = 0;
    if (crystalShieldIgnoreUntil.size > 24) {
      for (const [k, exp] of crystalShieldIgnoreUntil.entries()) {
        if (now >= exp) crystalShieldIgnoreUntil.delete(k);
      }
    }
    crystalShieldIgnoreUntil.set(crystalEntity.id, now + ignoreMs);
    crystalEvadeState = {
      crystalId: crystalEntity.id,
      until: now + durationMs,
    };
    const escapeYaw = pickBestCrystalEscapeYaw(pos, crystalEntity.position);
    setLookTarget(escapeYaw, -0.05);
    if (typeof bot.look === 'function') {
      bot.look(escapeYaw, -0.05, true).catch(() => {});
    }
    try {
      bot.setControlState('sneak', false);
      bot.setControlState('back', false);
      bot.setControlState('left', false);
      bot.setControlState('right', false);
      bot.setControlState('forward', true);
      bot.setControlState('sprint', true);
    } catch {
      // ignore
    }
    return true;
  }

  /**
   * Phản xạ GIƠ KHIÊN + CHỦ ĐỘNG THOÁT VÙNG NỔ END CRYSTAL (phá triệt để thế 2 bot ôm Crystal đứng đỡ nhau!):
   * - Khi đang giơ khiên đỡ: LUÔN lùi/lách khỏi đỉnh khối Obsidian và giãn ra ngoài tầm nổ.
   * - Nếu 1 End Crystal tồn tại quá 850ms mà đối thủ không kích nổ (cùng đứng ôm khiên):
   *   lập tức hạ khiên, CHẠY NƯỚC RÚT thoát khỏi vùng nổ rồi quay lại kích nổ thẳng vào mặt đối thủ!
   * - Nếu không có Khiên: chạy nước rút thoát tầm nổ ngay lập tức thay vì đứng chịu mất Totem.
   */
  function tickReactiveCrystalShield(now = Date.now()) {
    if (!isAlive() || isShuttingDown() || !bot.entity?.position) return false;
    const pos = bot.entity.position;

    // 1. Pha chạy nước rút thoát khỏi vùng nổ End Crystal (sau khi phá thế giằng co hoặc khi không có khiên)
    if (crystalEvadeState) {
      const activeDanger = findDangerousCrystalThreat(pos, now, false);
      if (!activeDanger || now >= crystalEvadeState.until) {
        crystalEvadeState = null;
        clearCrystalEvadeControls();
        return false;
      }
      const cPos = activeDanger.entity.position;
      const escapeYaw = pickBestCrystalEscapeYaw(pos, cPos);
      setLookTarget(escapeYaw, -0.05);
      if (typeof bot.look === 'function') {
        bot.look(escapeYaw, -0.05, true).catch(() => {});
      }
      try {
        bot.setControlState('sneak', false);
        bot.setControlState('back', false);
        bot.setControlState('left', false);
        bot.setControlState('right', false);
        bot.setControlState('forward', true);
        bot.setControlState('sprint', true);
        if (typeof isDirectionSafeStep === 'function' && bot.entity.onGround) {
          const step = isDirectionSafeStep(bot, pos, escapeYaw, 1.0, false);
          if (step && step.safe && step.kind === 'step_up' && typeof triggerShortJump === 'function') {
            triggerShortJump(210);
          }
        }
      } catch {
        // ignore
      }
      return true;
    }

    const rawDanger = findDangerousCrystalThreat(pos, now, false);

    // 2. Pha đang giơ Khiên đỡ Crystal: vừa khóa mặt chắn 180°, vừa lùi dần khỏi tầm nổ, và tự phá bế tắc sau 850ms!
    if (crystalShieldActive) {
      if (!rawDanger) {
        releaseCrystalShield();
        crystalShieldEntityId = null;
        crystalShieldStareStartAt = 0;
        return false;
      }

      const cPos = rawDanger.entity.position;
      const staredSameMs =
        crystalShieldEntityId === rawDanger.entity.id && crystalShieldStareStartAt > 0
          ? now - crystalShieldStareStartAt
          : 0;

      // PHÁ THẾ GIẰNG CO: đã ôm khiên nhìn cùng 1 Crystal >= 850ms mà chưa nổ -> hạ khiên chạy thoát vùng nổ rồi phản công!
      if (staredSameMs >= 850) {
        const hasTotem =
          bot.inventory?.slots?.[45]?.name === 'totem_of_undying' ||
          Boolean(findItemByName(bot, 'totem_of_undying'));
        const safeToPopNow = isCrystalBlastSafeForBot(pos, cPos.x, cPos.y, cPos.z, hasTotem);
        if (safeToPopNow) {
          releaseCrystalShield();
          crystalShieldIgnoreUntil.set(rawDanger.entity.id, now + 2400);
          crystalShieldEntityId = null;
          crystalShieldStareStartAt = 0;
          return false;
        }
        log('PVP', 'Phá thế giằng co End Crystal — chạy thoát khỏi vùng nổ trước rồi phản công!');
        return startCrystalEvade(rawDanger.entity, pos, now, 680, 2400);
      }

      if (now >= crystalShieldUntil) {
        releaseCrystalShield();
        return false;
      }

      // Tiếp tục xoay mặt khóa chặt về phía End Crystal để khiên chắn trọn góc nổ 180° + chủ động bước lùi khỏi khối Obsidian!
      const dx = cPos.x - pos.x;
      const dy = cPos.y + 0.5 - (pos.y + 1.62);
      const dz = cPos.z - pos.z;
      const yaw = Math.atan2(-dx, -dz);
      const pitch = Math.max(-1.2, Math.min(1.2, Math.atan2(dy, Math.max(0.25, Math.hypot(dx, dz)))));
      setLookTarget(yaw, pitch);
      if (typeof bot.look === 'function') {
        bot.look(yaw, pitch, true).catch(() => {});
      }
      flushServerLookPacket(yaw, pitch);
      steerAwayWhileFacingCrystal(pos, cPos, yaw);
      return true;
    }

    // 3. Phát hiện Crystal nguy hiểm mới (bỏ qua Crystal đang trong thời gian phá thế giằng co)
    const danger = findDangerousCrystalThreat(pos, now, true);
    if (!danger) {
      if (!rawDanger) {
        crystalShieldEntityId = null;
        crystalShieldStareStartAt = 0;
      }
      return false;
    }
    if (crystalBusy || clutchBusy || crystalShieldEquipBusy) return false;

    const offhand = bot.inventory?.slots?.[45];
    const hasOffhandShield = Boolean(offhand && offhand.name === 'shield');
    const invShield = hasOffhandShield ? offhand : findItemByName(bot, 'shield');

    // Không có Khiên trong túi -> chạy nước rút thoát ngay khỏi vùng nổ thay vì đứng chịu vỡ Totem!
    if (!invShield) {
      log('PVP', `Không có Khiên gần End Crystal cách ${danger.dist.toFixed(1)} block — chạy thoát vùng nổ!`);
      return startCrystalEvade(danger.entity, pos, now, 650, 1800);
    }

    // Theo dõi tổng thời gian nhìn cùng 1 End Crystal (kể cả qua nhiều nhịp nâng/hạ khiên)
    if (crystalShieldEntityId !== danger.entity.id) {
      crystalShieldEntityId = danger.entity.id;
      crystalShieldStareStartAt = now;
    } else if (now - crystalShieldStareStartAt >= 850) {
      log('PVP', 'End Crystal tồn tại quá lâu sát chân — chạy thoát vùng nổ để tránh giằng co!');
      return startCrystalEvade(danger.entity, pos, now, 680, 2400);
    }

    if (now - lastCrystalShieldAt < 180) return false;

    // Xoay thẳng mặt về phía End Crystal ngay lập tức + bước lùi ra khỏi đỉnh Obsidian
    const cPos = danger.entity.position;
    const dx = cPos.x - pos.x;
    const dy = cPos.y + 0.5 - (pos.y + 1.62);
    const dz = cPos.z - pos.z;
    const yaw = Math.atan2(-dx, -dz);
    const pitch = Math.max(-1.2, Math.min(1.2, Math.atan2(dy, Math.max(0.25, Math.hypot(dx, dz)))));
    setLookTarget(yaw, pitch);
    if (typeof bot.look === 'function') {
      bot.look(yaw, pitch, true).catch(() => {});
    }
    flushServerLookPacket(yaw, pitch);

    lastCrystalShieldAt = now;
    if (hasOffhandShield) {
      try {
        if (typeof bot.activateItem === 'function') {
          bot.activateItem(true);
        }
        crystalShieldActive = true;
        crystalShieldOffhand = true;
        crystalShieldUntil = now + 420;
        steerAwayWhileFacingCrystal(pos, cPos, yaw);
        log('PVP', `Phát hiện End Crystal nguy hiểm cách ${danger.dist.toFixed(1)} block — giơ Khiên & lùi khỏi vùng nổ!`);
        return true;
      } catch {
        return false;
      }
    }

    // Tay phụ đang cầm Totem -> rút Khiên ra tay chính giơ đỡ tức thì (giữ nguyên Totem tay phụ!) + vừa đỡ vừa lùi
    if (typeof bot.equip === 'function') {
      crystalShieldEquipBusy = true;
      steerAwayWhileFacingCrystal(pos, cPos, yaw);
      Promise.resolve(bot.heldItem?.name === 'shield' ? null : bot.equip(invShield, 'hand'))
        .then(() => {
          if (!isAlive() || isShuttingDown()) return;
          if (typeof bot.activateItem === 'function') {
            bot.activateItem(false);
          }
          crystalShieldActive = true;
          crystalShieldOffhand = false;
          crystalShieldUntil = Date.now() + 420;
          log('PVP', `Giơ Khiên tay chính đỡ & lùi khỏi End Crystal cách ${danger.dist.toFixed(1)} block (vẫn giữ Totem tay phụ)!`);
        })
        .catch(() => {})
        .finally(() => {
          crystalShieldEquipBusy = false;
        });
      return true;
    }

    return false;
  }

  /**
   * Tìm Cung/Nỏ kèm mũi tên (hoặc cung có phù phép Infinity) trong kho đồ.
   */
  function findRangedWeaponAndAmmo() {
    if (!bot?.inventory) return null;
    const items = typeof bot.inventory.items === 'function' ? bot.inventory.items() : [];
    const all = bot.heldItem ? [bot.heldItem, ...items] : items;
    const hasArrow = all.some(
      (it) => it && (it.name === 'arrow' || it.name === 'spectral_arrow' || it.name === 'tipped_arrow') && it.count > 0
    );
    const hasFirework = all.some((it) => it && it.name === 'firework_rocket' && it.count > 0);

    const bow = all.find((it) => it && it.name === 'bow');
    if (bow && (hasArrow || getItemEnchantLevel(bow, 'infinity') > 0)) {
      // Kéo đủ 20 tick (~1040ms tính bù TPS) để đạt 100% lực + tốc độ 3.0 blk/tick + Crit Arrow!
      return { item: bow, kind: 'bow', chargeMs: 1040, speed: 3.0 };
    }
    const crossbow = all.find((it) => it && it.name === 'crossbow');
    if (crossbow && (hasArrow || hasFirework)) {
      const quickCharge = getItemEnchantLevel(crossbow, 'quick_charge');
      const chargeMs = Math.max(580, 1280 - quickCharge * 250);
      return { item: crossbow, kind: 'crossbow', chargeMs, speed: 3.15 };
    }
    return null;
  }

  /**
   * Mô phỏng vật lý mũi tên CHUẨN Minecraft Java (drag = 0.99/tick, gravity = 0.05 blk/tick², v0 = 3.0 cung / 3.15 nỏ)
   * + giải chính xác góc nâng pitch theo cả trục ngang và trục Y (bắn lên cao / bắn xuống thấp / đón tốc độ mục tiêu 3D)
   * + kiểm tra vật cản trên đường bay để không bắn cắm vào tường/trần trước mặt!
   */
  function simulateArrowAtPitch(startX, startY, startZ, yaw, pitch, speed, targetHoriz, maxTicks = 45, checkBlocks = false, targetYForVertical = null) {
    let x = startX;
    let y = startY;
    let z = startZ;
    const cosP = Math.cos(pitch);
    let vx = -Math.sin(yaw) * cosP * speed;
    let vy = Math.sin(pitch) * speed;
    let vz = -Math.cos(yaw) * cosP * speed;

    let prevX = x;
    let prevY = y;
    let prevZ = z;
    let prevH = 0;
    const targetDist3D =
      targetYForVertical !== null ? Math.hypot(targetHoriz, targetYForVertical - startY) : targetHoriz;

    for (let t = 1; t <= maxTicks; t++) {
      x += vx;
      y += vy;
      z += vz;
      vx *= 0.99;
      vy = vy * 0.99 - 0.05;
      vz *= 0.99;

      const curH = Math.hypot(x - startX, z - startZ);
      if (checkBlocks) {
        const segLen = Math.hypot(x - prevX, y - prevY, z - prevZ);
        const subSteps = Math.max(6, Math.ceil(segLen / 0.35));
        const maxCheckDist3D = Math.max(0.2, targetDist3D - 0.55);
        for (let s = 1; s <= subSteps; s++) {
          const frac = s / subSteps;
          const sx = prevX + (x - prevX) * frac;
          const sy = prevY + (y - prevY) * frac;
          const sz = prevZ + (z - prevZ) * frac;
          const subDist3D = Math.hypot(sx - startX, sy - startY, sz - startZ);
          if (subDist3D >= maxCheckDist3D) break;
          if (subDist3D < 0.25) continue;
          const blk = getBlockSafe(bot, Math.floor(sx), Math.floor(sy), Math.floor(sz));
          if (blk && isSolidBlock(blk)) {
            return { blocked: true, ticks: t - 1 + frac, yAtTarget: sy };
          }
        }
      }
      if (curH >= targetHoriz && targetHoriz >= 0.35) {
        const frac = curH > prevH ? (targetHoriz - prevH) / (curH - prevH) : 1;
        const yInterp = prevY + (y - prevY) * frac;
        return { blocked: false, ticks: t - 1 + frac, yAtTarget: yInterp };
      }
      if (targetHoriz < 0.35 && targetYForVertical !== null) {
        const dirY = targetYForVertical - startY;
        if ((dirY >= 0 && y >= targetYForVertical) || (dirY < 0 && y <= targetYForVertical)) {
          return { blocked: false, ticks: t, yAtTarget: y };
        }
      }
      prevX = x;
      prevY = y;
      prevZ = z;
      prevH = curH;
    }
    return { blocked: false, ticks: maxTicks, yAtTarget: y };
  }

  function solveArrowPitchToTarget(startX, startY, startZ, yaw, speed, horiz, targetY, minPitch, maxPitch, maxTicks = 45) {
    // Phương pháp lặp Newton có kẹp cos²(pitch) + chia đôi (bisection) khi đổi dấu -> hội tụ chuẩn cả góc dốc ±85°!
    const dy = targetY - startY;
    let pitch = Math.max(minPitch, Math.min(maxPitch, Math.atan2(dy, horiz)));
    let lo = null;
    let hi = null;
    let bestPitch = pitch;
    let bestErrAbs = Infinity;
    let bestTicks = Math.max(1, horiz / Math.max(1.5, speed));

    for (let iter = 0; iter < 12; iter++) {
      const sim = simulateArrowAtPitch(startX, startY, startZ, yaw, pitch, speed, horiz, maxTicks, false);
      const yErr = targetY - sim.yAtTarget;
      const errAbs = Math.abs(yErr);
      if (errAbs < bestErrAbs) {
        bestErrAbs = errAbs;
        bestPitch = pitch;
        bestTicks = sim.ticks;
      }
      if (errAbs < 0.03) break;

      if (yErr > 0) {
        lo = pitch;
      } else {
        hi = pitch;
      }

      if (lo !== null && hi !== null && hi > lo) {
        pitch = (lo + hi) * 0.5;
      } else {
        // Đạo hàm dy/dp ≈ horiz / cos²(pitch) nên bước góc phải nhân cos²(pitch) để không dao động ở góc ±60°..±85°!
        const cosP = Math.cos(pitch);
        const sens = Math.max(0.015, cosP * cosP);
        const rawStep = (yErr / Math.max(0.5, horiz)) * sens * 1.15;
        const clampedStep = Math.max(-0.22, Math.min(0.22, rawStep));
        const nextPitch = Math.max(minPitch, Math.min(maxPitch, pitch + clampedStep));
        if (Math.abs(nextPitch - pitch) < 1e-4) break;
        pitch = nextPitch;
      }
    }

    return { pitch: bestPitch, error: bestErrAbs, ticks: bestTicks };
  }

  function computeBallisticAim(pos, target, dist, speed = 3.0) {
    const tPos = target.position;
    const eyeH = typeof bot.entity?.eyeHeight === 'number' ? bot.entity.eyeHeight : 1.62;
    const startX = pos.x;
    const startY = pos.y + eyeH - 0.1; // Mũi tên trong Minecraft xuất phát thấp hơn mắt 0.1 block!
    const startZ = pos.z;

    const tvx = Math.max(-0.42, Math.min(0.42, typeof target.velocity?.x === 'number' ? target.velocity.x : 0));
    const rawTvy = typeof target.velocity?.y === 'number' ? target.velocity.y : 0;
    const targetGrounded = target.onGround === true || Math.abs(rawTvy) < 0.04;
    const tvy = targetGrounded ? 0 : Math.max(-0.55, Math.min(0.45, rawTvy));
    const tvz = Math.max(-0.42, Math.min(0.42, typeof target.velocity?.z === 'number' ? target.velocity.z : 0));

    const targetHeight = typeof target.height === 'number' && target.height > 0.5 ? target.height : 1.8;
    const aimBodyOffset = targetHeight * 0.64; // Ngắm phần ngực (~1.15 block cho người chơi 1.8m)

    // Bước 1: Lặp tinh chỉnh thời gian bay mũi tên (3 vòng) để đón đúng vị trí 3D theo trọng lực người chơi thật (g=0.08, drag=0.98)
    let flightTicks = Math.min(28, Math.max(1.5, dist / Math.max(2.0, speed)));
    let leadX = tPos.x;
    let leadY = tPos.y + aimBodyOffset;
    let leadZ = tPos.z;
    let pitch = 0;
    let yaw = 0;

    for (let leadIter = 0; leadIter < 3; leadIter++) {
      const effTicks = Math.min(22, flightTicks);
      const horizLeadFactor = dist > 14 ? 0.80 : 0.88;
      leadX = tPos.x + tvx * effTicks * horizLeadFactor;
      leadZ = tPos.z + tvz * effTicks * horizLeadFactor;

      let predDeltaY = 0;
      if (!targetGrounded) {
        let vySim = tvy;
        let dySim = 0;
        const steps = Math.max(1, Math.round(effTicks));
        for (let k = 0; k < steps; k++) {
          dySim += vySim;
          vySim = (vySim - 0.08) * 0.98;
          const blkUnder = getBlockSafe(bot, Math.floor(leadX), Math.floor(tPos.y + dySim - 0.05), Math.floor(leadZ));
          if (blkUnder && isSolidBlock(blkUnder) && vySim < 0) {
            dySim = Math.floor(tPos.y + dySim - 0.05) + 1.0 - tPos.y;
            break;
          }
        }
        predDeltaY = dySim * 0.9;
      }
      leadY = tPos.y + aimBodyOffset + predDeltaY;

      const dx = leadX - startX;
      const dy = leadY - startY;
      const dz = leadZ - startZ;
      const horiz = Math.hypot(dx, dz);
      yaw = horiz < 0.05 && bot.entity ? bot.entity.yaw : Math.atan2(-dx, -dz);

      if (horiz < 0.35) {
        pitch = Math.max(-1.52, Math.min(1.52, Math.atan2(dy, Math.max(0.08, horiz))));
        flightTicks = Math.abs(dy) / Math.max(2.0, speed);
        break;
      }

      const solved = solveArrowPitchToTarget(startX, startY, startZ, yaw, speed, horiz, leadY, -1.5, 1.5, 48);
      pitch = solved.pitch;
      flightTicks = solved.ticks;

      // Nếu góc thấp chưa đủ tầm (ví dụ mục tiêu trên cao / quá xa), thử dò nhanh nhánh góc cao hơn
      if (solved.error > 0.35) {
        let bestHi = solved;
        for (let pScan = Math.max(-1.4, solved.pitch + 0.08); pScan <= 1.48; pScan += 0.08) {
          const simS = simulateArrowAtPitch(startX, startY, startZ, yaw, pScan, speed, horiz, 52, false);
          const e = Math.abs(leadY - simS.yAtTarget);
          if (e < bestHi.error) {
            bestHi = { pitch: pScan, error: e, ticks: simS.ticks };
          }
        }
        if (bestHi.error < solved.error) {
          const refined = solveArrowPitchToTarget(
            startX,
            startY,
            startZ,
            yaw,
            speed,
            horiz,
            leadY,
            Math.max(-1.5, bestHi.pitch - 0.12),
            Math.min(1.5, bestHi.pitch + 0.12),
            52
          );
          pitch = refined.pitch;
          flightTicks = refined.ticks;
        }
      }
    }

    // Bước 2: Kiểm tra vật cản dọc toàn bộ đường đạn (kể cả góc gần thẳng đứng!)
    const finalHoriz = Math.hypot(leadX - startX, leadZ - startZ);
    const arcCheck = simulateArrowAtPitch(startX, startY, startZ, yaw, pitch, speed, finalHoriz, 52, true, leadY);

    // Bước 3: Nếu đường bắn trực tiếp bị tường thấp / bờ gờ chắn và cự ly >= 3 block -> thử nhánh cầu vồng cao!
    if (arcCheck.blocked && finalHoriz >= 3.0) {
      const loLob = Math.max(0.28, pitch + 0.12);
      for (let pLob = loLob; pLob <= 1.44; pLob += 0.05) {
        const simLob = simulateArrowAtPitch(startX, startY, startZ, yaw, pLob, speed, finalHoriz, 65, true, leadY);
        if (!simLob.blocked && Math.abs(leadY - simLob.yAtTarget) <= 0.95) {
          const refinedLob = solveArrowPitchToTarget(
            startX,
            startY,
            startZ,
            yaw,
            speed,
            finalHoriz,
            leadY,
            Math.max(loLob - 0.04, pLob - 0.08),
            Math.min(1.48, pLob + 0.08),
            65
          );
          const verifyLob = simulateArrowAtPitch(startX, startY, startZ, yaw, refinedLob.pitch, speed, finalHoriz, 65, true, leadY);
          if (!verifyLob.blocked && refinedLob.error <= 0.55) {
            return {
              yaw,
              pitch: refinedLob.pitch,
              flightTicks: verifyLob.ticks,
              arcClear: true,
            };
          }
        }
      }
    }

    return {
      yaw,
      pitch,
      flightTicks: arcCheck.ticks,
      arcClear: !arcCheck.blocked,
    };
  }

  function cancelBowCharge(restoreSword = true) {
    if (!bowChargeState) return;
    bowChargeState = null;
    try {
      if (typeof bot.deactivateItem === 'function') {
        bot.deactivateItem();
      }
      bot.usingHeldItem = false;
    } catch {
      // ignore
    }
    if (restoreSword && typeof equipBestWeapon === 'function') {
      Promise.resolve(equipBestWeapon()).catch(() => {});
    }
  }

  /**
   * Bắn cung / nỏ chuẩn xạ thủ ở tầm trung-xa VÀ khi đối thủ đứng lệch cao độ trục Y (>= 3.0 block):
   * - Giải đạn đạo chính xác theo vật lý Minecraft (drag 0.99, g 0.05) + đồng bộ gói tin look trước khi nhả dây!
   * - Tự hủy NGAY LẬP TỨC và rút kiếm nếu mục tiêu áp sát cận chiến <= 4.8 block cùng cao độ hoặc khuất tầm nhìn / bị chắn đường đạn!
   * - Tự bắn chuẩn cho cả Nỏ (đợi 1 tick sau khi nạp xong rồi mới nhấp bắn).
   */
  function tickRangedBowCombat(target, dist, los, now = Date.now()) {
    if (!target?.position || !bot.entity?.position) {
      cancelBowCharge(true);
      return false;
    }

    const pos = bot.entity.position;
    const dySigned = target.position.y - pos.y;
    const absDy = Math.abs(dySigned);
    const dist3D = Math.hypot(target.position.x - pos.x, dySigned, target.position.z - pos.z);
    // Nếu đối thủ đứng cao hơn hoặc thấp hơn rõ rệt (>= 2.8 block) -> cho phép bắn cung ngay cả khi khoảng cách ngang gần!
    const highOrLowElevation = absDy >= 2.8;
    const minShootDist3D = highOrLowElevation ? 3.8 : pvpStyle === 'bow' ? 4.8 : 6.0;
    const cancelMeleeDist3D = highOrLowElevation ? 3.1 : 4.8;

    // Nếu đang kéo cung mà đối thủ áp sát cận chiến cùng cao độ hoặc mất tầm nhìn -> HỦY NGAY đổi Kiếm!
    if (bowChargeState) {
      if (!los || dist3D <= cancelMeleeDist3D || dist3D > 34 || crystalShieldActive || clutchBusy || crystalBusy || anchorBusy) {
        cancelBowCharge(true);
        return false;
      }

      // Pha chờ 1 tick để bắn Nỏ vừa nạp xong — đứng vững hoàn toàn trước khi bóp cò!
      if (bowChargeState.crossbowReadyToFire) {
        clearMovementForScoop();
        const aimFire = computeBallisticAim(pos, target, dist3D, bowChargeState.speed || 3.15);
        setLookTarget(aimFire.yaw, aimFire.pitch);
        if (typeof bot.look === 'function') {
          bot.look(aimFire.yaw, aimFire.pitch, true).catch(() => {});
        }
        flushServerLookPacket(aimFire.yaw, aimFire.pitch);
        const yawErrC = Math.abs(normAngleLocal(aimFire.yaw - (bot.entity?.yaw || 0)));
        const pitchErrC = Math.abs(aimFire.pitch - (bot.entity?.pitch || 0));
        if (now >= bowChargeState.crossbowFireAt && ((yawErrC <= 0.065 && pitchErrC <= 0.065) || now >= bowChargeState.crossbowFireAt + 280)) {
          try {
            if (typeof bot.activateItem === 'function') {
              bot.activateItem();
              bot.usingHeldItem = false;
            }
          } catch {
            // ignore
          }
          lastBowShotAt = now;
          log('PVP', `Bắn Nỏ đạn đạo chuẩn vào ${target.username || target.name} (cách ${dist3D.toFixed(1)} block, ΔY=${dySigned.toFixed(1)})!`);
          bowChargeState = null;
        }
        return true;
      }

      // Tính lực kéo chuẩn Minecraft Java: tầm xa giữ đủ 1040ms (20+ tick = full 3.0 blk/tick + Crit Arrow);
      // cự ly rất gần (< 7.5 block) nhả nhanh 800ms nhưng truyền ĐÚNG vận tốc thực tế theo công thức BowItem.getPowerForTime!
      const effectiveChargeMs =
        bowChargeState.kind === 'bow' && dist3D < 7.5 ? Math.min(bowChargeState.chargeMs, 800) : bowChargeState.chargeMs;
      let releaseSpeed = bowChargeState.speed || 3.0;
      if (bowChargeState.kind === 'bow' && effectiveChargeMs < 1000) {
        const powerT = Math.min(1.0, effectiveChargeMs / 1000);
        const mcPower = Math.min(1.0, (powerT * powerT + powerT * 2) / 3);
        releaseSpeed = 3.0 * mcPower;
      }

      const aimB = computeBallisticAim(pos, target, dist3D, releaseSpeed);
      setLookTarget(aimB.yaw, aimB.pitch);
      if (typeof bot.look === 'function') {
        bot.look(aimB.yaw, aimB.pitch, true).catch(() => {});
      }

      const elapsedDraw = now - bowChargeState.startedAt;
      const inSteadyAimWindow = elapsedDraw >= effectiveChargeMs - 260;

      // Đầu pha kéo: lách ngang có kiểm soát; 260ms cuối trước khi nhả tên: HÃM CHÂN ĐỨNG VỮNG để không bắn lệch!
      try {
        bot.setControlState('sprint', false);
        bot.setControlState('forward', false);
        bot.setControlState('jump', false);
        if (inSteadyAimWindow || dist3D > 16 || highOrLowElevation) {
          bot.setControlState('back', false);
          bot.setControlState('left', false);
          bot.setControlState('right', false);
        } else {
          bot.setControlState('back', dist3D < 6.5);
          const strafeDir = Math.floor(now / 850) % 2 === 0 ? -1 : 1;
          bot.setControlState('left', strafeDir < 0);
          bot.setControlState('right', strafeDir > 0);
        }
      } catch {
        // ignore
      }

      if (elapsedDraw >= effectiveChargeMs) {
        const curYaw = bot.entity?.yaw || 0;
        const curPitch = bot.entity?.pitch || 0;
        const yawErr = Math.abs(normAngleLocal(aimB.yaw - curYaw));
        const pitchErr = Math.abs(aimB.pitch - curPitch);
        const aimLocked = yawErr <= 0.065 && pitchErr <= 0.065;

        // Giữ tối đa thêm 380ms để đường đạn thoáng VÀ tâm ngắm thực sự hội tụ trước khi thả dây cung!
        if ((!aimB.arcClear || !aimLocked) && elapsedDraw < effectiveChargeMs + 380) {
          flushServerLookPacket(aimB.yaw, aimB.pitch);
          return true;
        }
        // ĐỒNG BỘ GÓI TIN LOOK LÊN SERVER NGAY TRƯỚC KHI NHẢ DÂY CUNG!
        flushServerLookPacket(aimB.yaw, aimB.pitch);
        try {
          if (typeof bot.deactivateItem === 'function') {
            bot.deactivateItem();
          }
          bot.usingHeldItem = false;
        } catch {
          // ignore
        }

        if (bowChargeState.kind === 'crossbow') {
          // Đợi đúng 1 tick (~65ms) cho server cập nhật NBT Charged của Nỏ rồi mới nhấp bắn!
          bowChargeState.crossbowReadyToFire = true;
          bowChargeState.crossbowFireAt = now + 65;
          return true;
        }

        lastBowShotAt = now;
        log('PVP', `Bắn Cung đạn đạo chuẩn vào ${target.username || target.name} (cách ${dist3D.toFixed(1)} block, ΔY=${dySigned.toFixed(1)})!`);
        bowChargeState = null;
      }
      return true;
    }

    if (!los || dist3D < minShootDist3D || dist3D > 32 || bowEquipBusy || crystalShieldActive) return false;
    if (now - lastBowShotAt < 380) return false;

    const ranged = findRangedWeaponAndAmmo();
    if (!ranged) return false;

    const preAim = computeBallisticAim(pos, target, dist3D, ranged.speed || 3.0);
    // Không kéo cung vô ích nếu đường đạn bị tường/trần chặn cứng
    if (!preAim.arcClear) return false;

    setLookTarget(preAim.yaw, preAim.pitch);
    flushServerLookPacket(preAim.yaw, preAim.pitch);

    const startDrawing = () => {
      if (!isAlive() || isShuttingDown() || !bot.entity?.position) return;
      const curPos = bot.entity.position;
      const curDist3D = Math.hypot(
        target.position.x - curPos.x,
        target.position.y - curPos.y,
        target.position.z - curPos.z
      );
      if (curDist3D <= cancelMeleeDist3D) return;
      const drawAim = computeBallisticAim(curPos, target, curDist3D, ranged.speed || 3.0);
      setLookTarget(drawAim.yaw, drawAim.pitch);
      flushServerLookPacket(drawAim.yaw, drawAim.pitch);
      if (typeof bot.activateItem === 'function') {
        bot.activateItem();
      }
      bowChargeState = {
        kind: ranged.kind,
        weaponName: ranged.item.name,
        startedAt: Date.now(),
        chargeMs: ranged.chargeMs,
        speed: ranged.speed || 3.0,
        targetId: target.id,
        crossbowReadyToFire: false,
        crossbowFireAt: 0,
      };
    };

    if (bot.heldItem?.name === ranged.item.name) {
      startDrawing();
      return true;
    }
    if (ranged.item.slot >= 36 && ranged.item.slot <= 44 && typeof bot.setQuickBarSlot === 'function') {
      bot.setQuickBarSlot(ranged.item.slot - 36);
      startDrawing();
      return true;
    }
    if (typeof bot.equip !== 'function') return false;

    bowEquipBusy = true;
    Promise.resolve(bot.equip(ranged.item, 'hand'))
      .then(() => startDrawing())
      .catch(() => {})
      .finally(() => {
        bowEquipBusy = false;
      });

    return true;
  }

  function findDetonatableCrystal(pos, target, hasTotem, now = Date.now()) {
    if (!bot.entities || !pos || !target?.position) return null;
    let best = null;
    let bestScore = -Infinity;
    const ids = Object.keys(bot.entities);
    for (let i = 0; i < ids.length; i++) {
      const e = bot.entities[ids[i]];
      if (!e || !e.position) continue;
      const n = String(e.name || '').toLowerCase();
      if (n !== 'end_crystal' && n !== 'ender_crystal') continue;
      const distBot = Math.hypot(e.position.x - pos.x, e.position.y - (pos.y + 1.2), e.position.z - pos.z);
      if (distBot > 4.6) continue;
      const distTarget = Math.hypot(
        e.position.x - target.position.x,
        e.position.y - target.position.y,
        e.position.z - target.position.z
      );
      if (distTarget > 4.8) continue;
      if (!isCrystalBlastSafeForBot(pos, e.position.x, e.position.y, e.position.z, hasTotem)) continue;
      // Chỉ chủ động đập nổ Crystal sẵn có nếu nó gây sát thương thực lên đối thủ (tránh tự nổ hụt!)
      const crystalBaseY = Math.floor(e.position.y) - 1;
      if (!isTargetExposedToCrystal(target, crystalBaseY, e.position.y, now) && distTarget > 2.5) continue;
      const score = 10 - distTarget * 2.2 + (pos.y <= e.position.y - 0.72 ? 4.0 : 0);
      if (score > bestScore) {
        bestScore = score;
        best = e;
      }
    }
    return best;
  }

  /**
   * Tìm tọa độ Hit-Crystal / Low-ground Crystal tối ưu quanh mục tiêu:
   * - CHỈ chọn điểm mà CHÂN ĐỐI THỦ LỘ RA (hoặc vừa ăn kiếm Hit-Crystal) VÀ CHÂN BOT ĐƯỢC CHE KÍN (không tự vỡ Totem!).
   */
  function findBestCrystalSpot(pos, target, hasObsidian, hasTotem, now = Date.now()) {
    if (!pos || !target?.position) return null;
    // Khi bot đang nhảy trên không -> không bao giờ đặt nổ Crystal vì chân bot mất lá chắn!
    if (bot.entity && bot.entity.onGround === false && pos.y >= target.position.y - 0.2) return null;

    const tx = Math.floor(target.position.x);
    const ty = Math.floor(target.position.y);
    const tz = Math.floor(target.position.z);

    let bestSpot = null;
    let bestScore = -Infinity;

    for (let dy = -2; dy <= 0; dy++) {
      const by = ty + dy;
      const crystalY = by + 1.0;
      if (crystalY > target.position.y + 1.2) continue;

      if (!isTargetExposedToCrystal(target, by, crystalY, now)) continue;

      for (let dx = -2; dx <= 2; dx++) {
        for (let dz = -2; dz <= 2; dz++) {
          const bx = tx + dx;
          const bz = tz + dz;
          const cx = bx + 0.5;
          const cz = bz + 0.5;

          const distBotEye = Math.hypot(cx - pos.x, crystalY - (pos.y + 1.62), cz - pos.z);
          if (distBotEye > 4.55) continue;

          const distTarget = Math.hypot(cx - target.position.x, crystalY - target.position.y, cz - target.position.z);
          if (distTarget < 0.7 || distTarget > 4.2) continue;

          if (!isCrystalBlastSafeForBot(pos, cx, crystalY, cz, hasTotem)) continue;

          const aboveBlk = getBlockSafe(bot, bx, by + 1, bz);
          if (aboveBlk && !isPassableBlock(aboveBlk)) continue;
          const above2Blk = getBlockSafe(bot, bx, by + 2, bz);
          if (above2Blk && !isPassableBlock(above2Blk)) continue;

          if (!isCrystalSpaceClearOfEntities(bx, by, bz)) continue;

          const horizTarget = Math.hypot(cx - target.position.x, cz - target.position.z);
          if (horizTarget < 0.8 && Math.abs(crystalY - target.position.y) < 1.8) continue;
          const horizBot = Math.hypot(cx - pos.x, cz - pos.z);
          if (horizBot < 0.95 && Math.abs(crystalY - pos.y) < 1.8) continue;

          const baseBlk = getBlockSafe(bot, bx, by, bz);
          if (!baseBlk) continue;

          const isExistingObs = baseBlk.name === 'obsidian' || baseBlk.name === 'bedrock';
          let supportBlk = null;
          let supportFace = null;

          if (!isExistingObs) {
            if (!hasObsidian || !isPassableBlock(baseBlk)) continue;
            const neighborOffsets = [
              { ox: 0, oy: -1, oz: 0, face: new Vec3(0, 1, 0) },
              { ox: 1, oy: 0, oz: 0, face: new Vec3(-1, 0, 0) },
              { ox: -1, oy: 0, oz: 0, face: new Vec3(1, 0, 0) },
              { ox: 0, oy: 0, oz: 1, face: new Vec3(0, 0, -1) },
              { ox: 0, oy: 0, oz: -1, face: new Vec3(0, 0, 1) },
            ];
            for (let k = 0; k < neighborOffsets.length; k++) {
              const nb = neighborOffsets[k];
              const ref = getBlockSafe(bot, bx + nb.ox, by + nb.oy, bz + nb.oz);
              if (ref && isSolidBlock(ref)) {
                supportBlk = ref;
                supportFace = nb.face;
                break;
              }
            }
            if (!supportBlk) continue;
          }

          const feetProtected = pos.y <= crystalY - 0.72;
          const targetElevationBonus = Math.max(0, target.position.y - crystalY + 0.2) * 3.0;
          const score =
            (isExistingObs ? 6.0 : 0) +
            (feetProtected ? 6.5 : 0) +
            targetElevationBonus +
            (4.2 - distTarget) * 2.5 -
            Math.max(0, 2.3 - horizBot) * 2.2;

          if (score > bestScore) {
            bestScore = score;
            bestSpot = {
              x: bx,
              y: by,
              z: bz,
              crystalY,
              isExistingObs,
              baseBlk,
              supportBlk,
              supportFace,
              distTarget,
              feetProtected,
            };
          }
        }
      }
    }

    return bestSpot;
  }

  /**
   * Kiểm tra chiều không gian hiện tại có kích nổ được Mỏ neo hồi sinh (Respawn Anchor) không:
   * - Overworld và The End: CÓ (nổ cực mạnh khi nạp Glowstone + bấm tay không cầm Glowstone!)
   * - The Nether (Địa ngục): KHÔNG (bấm vào chỉ đặt điểm hồi sinh).
   */
  function isAnchorExplosiveDimension() {
    const dim = String(bot.game?.dimension || 'overworld').toLowerCase();
    return !dim.includes('nether');
  }

  /**
   * Kiểm tra giữa CHÂN BOT và tâm khối Mỏ neo (ax, ay, az) đã có khối đặc che chân hay chưa.
   */
  function hasCoverBetweenFeetAndBlock(pos, ax, ay, az) {
    if (!pos) return false;
    const startX = pos.x;
    const startY = pos.y + 0.25;
    const startZ = pos.z;
    const endX = ax + 0.5;
    const endY = ay + 0.5;
    const endZ = az + 0.5;
    const samples = [0.28, 0.45, 0.62, 0.78];
    for (let i = 0; i < samples.length; i++) {
      const t = samples[i];
      const sx = Math.floor(startX + (endX - startX) * t);
      const sy = Math.floor(startY + (endY - startY) * t);
      const sz = Math.floor(startZ + (endZ - startZ) * t);
      if (sx === ax && sy === ay && sz === az) continue;
      const blk = getBlockSafe(bot, sx, sy, sz);
      if (blk && isSolidBlock(blk)) return true;
    }
    return false;
  }

  function findSolidNeighborSupport(bx, by, bz, excludePos = null) {
    const neighborOffsets = [
      { ox: 0, oy: -1, oz: 0, face: new Vec3(0, 1, 0) },
      { ox: 1, oy: 0, oz: 0, face: new Vec3(-1, 0, 0) },
      { ox: -1, oy: 0, oz: 0, face: new Vec3(1, 0, 0) },
      { ox: 0, oy: 0, oz: 1, face: new Vec3(0, 0, -1) },
      { ox: 0, oy: 0, oz: -1, face: new Vec3(0, 0, 1) },
    ];
    for (let k = 0; k < neighborOffsets.length; k++) {
      const nb = neighborOffsets[k];
      const nx = bx + nb.ox;
      const ny = by + nb.oy;
      const nz = bz + nb.oz;
      if (excludePos && nx === excludePos.x && ny === excludePos.y && nz === excludePos.z) continue;
      const ref = getBlockSafe(bot, nx, ny, nz);
      if (ref && isSolidBlock(ref)) {
        return { supportBlk: ref, supportFace: nb.face };
      }
    }
    return null;
  }

  function computeFaceTowardBot(pos, bx, by, bz) {
    const dx = pos.x - (bx + 0.5);
    const dy = pos.y + 1.2 - (by + 0.5);
    const dz = pos.z - (bz + 0.5);
    const adx = Math.abs(dx);
    const ady = Math.abs(dy);
    const adz = Math.abs(dz);
    if (ady >= adx && ady >= adz) return new Vec3(0, dy >= 0 ? 1 : -1, 0);
    if (adx >= adz) return new Vec3(dx >= 0 ? 1 : -1, 0, 0);
    return new Vec3(0, 0, dz >= 0 ? 1 : -1);
  }

  /**
   * Tìm 1 ô trống ngay trước chân bot (nằm giữa bot và Mỏ neo) để đặt khối Đá phát sáng che chân tự bảo vệ!
   */
  function findSelfShieldSpotForAnchor(pos, ax, ay, az, target) {
    const vx = ax + 0.5 - pos.x;
    const vz = az + 0.5 - pos.z;
    const len = Math.hypot(vx, vz);
    if (len < 1.8) return null;
    const ux = vx / len;
    const uz = vz / len;
    const sy = Math.floor(pos.y);

    const steps = [1.05, 1.4, 0.9];
    for (let i = 0; i < steps.length; i++) {
      const s = steps[i];
      if (s >= len - 0.65) continue;
      const sx = Math.floor(pos.x + ux * s);
      const sz = Math.floor(pos.z + uz * s);
      if (sx === ax && sy === ay && sz === az) continue;

      const distBot = Math.hypot(sx + 0.5 - pos.x, sz + 0.5 - pos.z);
      if (distBot < 0.85 || distBot > 3.6) continue;
      if (target?.position) {
        const distTarget = Math.hypot(sx + 0.5 - target.position.x, sz + 0.5 - target.position.z);
        if (distTarget < 0.85 && Math.abs(sy - target.position.y) < 1.8) continue;
      }

      const blk = getBlockSafe(bot, sx, sy, sz);
      if (!blk || !isPassableBlock(blk)) continue;
      const sup = findSolidNeighborSupport(sx, sy, sz, { x: ax, y: ay, z: az });
      if (!sup) continue;

      return {
        x: sx,
        y: sy,
        z: sz,
        supportBlk: sup.supportBlk,
        supportFace: sup.supportFace,
      };
    }
    return null;
  }

  const CHEAP_ANCHOR_SHIELD_BLOCKS = new Set([
    'obsidian',
    'crying_obsidian',
    'cobblestone',
    'cobbled_deepslate',
    'netherrack',
    'stone',
    'deepslate',
    'blackstone',
    'basalt',
    'end_stone',
    'andesite',
    'diorite',
    'granite',
    'dirt',
    'oak_planks',
    'spruce_planks',
    'birch_planks',
    'jungle_planks',
    'acacia_planks',
    'dark_oak_planks',
  ]);

  function getAnchorCharges(blk) {
    if (!blk || blk.name !== 'respawn_anchor') return 0;
    try {
      if (typeof blk.getProperties === 'function') {
        const props = blk.getProperties();
        if (props && props.charges !== undefined) {
          const n = Number(props.charges);
          if (Number.isFinite(n)) return n;
        }
      }
    } catch {
      // ignore
    }
    if (typeof blk.metadata === 'number' && blk.metadata >= 0 && blk.metadata <= 4) {
      return blk.metadata;
    }
    return 0;
  }

  function findBestAnchorShieldBlock(invItems, glowstoneCount, anchorNeedsCharge) {
    if (!Array.isArray(invItems)) return null;
    for (let i = 0; i < invItems.length; i++) {
      const it = invItems[i];
      if (it && it.count > 0 && CHEAP_ANCHOR_SHIELD_BLOCKS.has(it.name)) {
        return it;
      }
    }
    // Chỉ dùng Glowstone làm khối che chân nếu còn dư sau khi nạp Mỏ neo!
    const minGlowForShield = anchorNeedsCharge ? 2 : 1;
    if (glowstoneCount >= minGlowForShield) {
      return invItems.find((it) => it && it.name === 'glowstone' && it.count > 0) || null;
    }
    return null;
  }

  async function fastEquipHandItem(item) {
    if (!item) return false;
    if (bot.heldItem && bot.heldItem.name === item.name) return true;
    if (item.slot >= 36 && item.slot <= 44 && typeof bot.setQuickBarSlot === 'function') {
      try {
        bot.setQuickBarSlot(item.slot - 36);
        return true;
      } catch {
        // fallback below
      }
    }
    if (typeof bot.equip === 'function') {
      await bot.equip(item, 'hand');
      return true;
    }
    return false;
  }

  async function aimAndFlushBlockFace(refBlock, faceVec) {
    if (!refBlock?.position || !bot.entity?.position) return;
    const livePos = bot.entity.position;
    const eyeY = livePos.y + (typeof bot.entity.eyeHeight === 'number' ? bot.entity.eyeHeight : 1.62);
    const fv = toVec3(faceVec);
    const tx = refBlock.position.x + 0.5 + fv.x * 0.5;
    const ty = refBlock.position.y + 0.5 + fv.y * 0.5;
    const tz = refBlock.position.z + 0.5 + fv.z * 0.5;
    const dx = tx - livePos.x;
    const dy = ty - eyeY;
    const dz = tz - livePos.z;
    const horiz = Math.hypot(dx, dz);
    const yaw = horiz < 0.05 ? bot.entity.yaw || 0 : Math.atan2(-dx, -dz);
    const pitch = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, Math.atan2(dy, Math.max(0.05, horiz))));
    setLookTarget(yaw, pitch);
    if (typeof bot.look === 'function') {
      await bot.look(yaw, pitch, true).catch(() => {});
    }
    const stealth = bot._protocolStealth;
    if (stealth && typeof stealth.isLookSyncedOnWire === 'function') {
      const targetYawDeg = toNotchianYawDeg(yaw);
      const targetPitchDeg = toNotchianPitchDeg(pitch);
      if (!stealth.isLookSyncedOnWire(targetYawDeg, targetPitchDeg, 2.2)) {
        await waitOnePhysicsTick(55);
      }
    }
    flushServerLookPacket(yaw, pitch);
  }

  function isCellBlockedByEntity(ax, ay, az, target) {
    const checkEntity = (ent) => {
      if (!ent?.position) return false;
      const hw = 0.34;
      const eh = typeof ent.height === 'number' && ent.height > 0.5 ? ent.height : 1.8;
      const ex = ent.position.x;
      const ey = ent.position.y;
      const ez = ent.position.z;
      return ex + hw > ax && ex - hw < ax + 1 && ez + hw > az && ez - hw < az + 1 && ey + eh > ay && ey < ay + 1;
    };
    if (checkEntity(bot.entity) || checkEntity(target)) return true;
    return false;
  }

  /**
   * Đánh giá THỜI ĐIỂM VÀNG để đặt Mỏ neo hồi sinh mới (tránh đặt bừa bãi tốn tài nguyên!):
   * - ĐỐI THỦ BỊ KHÓA / CHẬM: dính mạng nhện, kẹt góc/hố (>= 2 mặt tường), tốc độ thấp (<= 0.14), đang ăn/giơ khiên
   * - CỬA SỔ COMBO: vừa bị chém/nổ hất tung (<= 600ms) hoặc đang lơ lửng
   * - CỰ LY VÀNG TẦM GẦN: đứng lộ chân trong vòng <= 3.7 block và KHÔNG đang chạy nước rút xa khỏi bot!
   */
  function assessAnchorGoldenTiming(pos, target, now = Date.now()) {
    if (!pos || !target?.position) return { isGolden: false, reason: 'invalid' };
    const tp = target.position;
    const vx = typeof target.velocity?.x === 'number' ? target.velocity.x : 0;
    const vz = typeof target.velocity?.z === 'number' ? target.velocity.z : 0;
    const vy = typeof target.velocity?.y === 'number' ? target.velocity.y : 0;
    const speedHoriz = Math.hypot(vx, vz);

    // 1. Đối thủ dính mạng nhện -> thời điểm vàng tuyệt đối!
    const tFeet = getBlockSafe(bot, tp.x, tp.y, tp.z);
    if (tFeet && tFeet.name === 'cobweb') {
      return { isGolden: true, reason: 'trapped_cobweb', bonus: 5.0 };
    }

    // 2. Đối thủ đang bị ép góc / chui hố (có >= 2 mặt khối đặc quanh chân)
    const tx = Math.floor(tp.x);
    const ty = Math.floor(tp.y);
    const tz = Math.floor(tp.z);
    let solidSides = 0;
    const dirs = [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ];
    for (let i = 0; i < 4; i++) {
      const nb = getBlockSafe(bot, tx + dirs[i][0], ty, tz + dirs[i][1]);
      if (nb && isSolidBlock(nb)) solidSides++;
    }
    if (solidSides >= 2) {
      return { isGolden: true, reason: 'cornered', bonus: 4.0 };
    }

    // 3. Đối thủ đang dùng đồ (ăn táo, uống thuốc, giơ khiên) hoặc đứng gần như yên tại chỗ
    const meta = target.metadata;
    const isUsingItem =
      target.usingItem === true || (Array.isArray(meta) && typeof meta[8] === 'number' && (meta[8] & 0x01) !== 0);
    if (isUsingItem || speedHoriz <= 0.13) {
      return { isGolden: true, reason: isUsingItem ? 'using_item' : 'slow_target', bonus: 3.2 };
    }

    // 4. Vừa ăn đòn cận chiến / đang lơ lửng (cửa sổ combo!)
    if ((lastLaunchTarget && lastLaunchTarget.id === target.id && now - lastLaunchTarget.at <= 620) || vy > 0.08) {
      return { isGolden: true, reason: 'combo_launch', bonus: 3.0 };
    }

    // 5. Nếu đối thủ đang chạy nước rút RA XA khỏi bot -> KHÔNG đặt bừa bãi (sẽ chạy khỏi vùng nổ trước khi kịp nạp!)
    const dx = tp.x - pos.x;
    const dz = tp.z - pos.z;
    const horizDist = Math.max(0.1, Math.hypot(dx, dz));
    const radialAwaySpeed = (vx * dx + vz * dz) / horizDist;
    if (radialAwaySpeed > 0.14) {
      return { isGolden: false, reason: 'target_fleeing' };
    }

    // 6. Cự ly gần ổn định (không chạy trốn) -> mở cửa sổ đặt chính xác
    if (horizDist <= 3.7 && speedHoriz <= 0.23) {
      return { isGolden: true, reason: 'close_pocket', bonus: 1.5 };
    }
    return { isGolden: false, reason: 'wait_better_window' };
  }

  /**
   * Tìm vị trí tối ưu đặt & kích nổ Mỏ neo hồi sinh (Respawn Anchor) thông minh, tiết kiệm và tư duy cực nhanh:
   * - ƯU TIÊN SỐ 1: Tái sử dụng / kích nổ Mỏ neo ĐÃ ĐẶT SẴN quanh đối thủ (không bao giờ spam đặt cái thứ 2 khi cái cũ còn dùng được!).
   * - CHỈ đặt Mỏ neo MỚI ở THỜI ĐIỂM VÀNG (đối thủ chậm/kẹt/ăn táo/vừa dính combo, lộ chân không bị tường che, không đang chạy trốn!).
   * - Dự đoán vị trí đối thủ 2 tick phía trước + chấm điểm cả trục Y (ưu tiên đặt ngang/dưới chân đối thủ, có khối che chân bot).
   * - Tự tiết kiệm Glowstone: tận dụng khối đặc rẻ làm lá chắn chân trước, chỉ lấy Glowstone che chân khi hết khối khác!
   */
  function findBestAnchorSpot(pos, target, glowstoneCount, opts = {}) {
    if (!pos || !target?.position || !isAnchorExplosiveDimension()) return null;
    if (bot.entity && bot.entity.onGround === false) return null;

    const now = opts.now || Date.now();
    const hasAnchorItem = opts.hasAnchorItem !== undefined ? Boolean(opts.hasAnchorItem) : true;
    const hasExtraShieldBlock = Boolean(opts.hasExtraShieldBlock);

    const vx = Math.max(-0.32, Math.min(0.32, typeof target.velocity?.x === 'number' ? target.velocity.x : 0));
    const vz = Math.max(-0.32, Math.min(0.32, typeof target.velocity?.z === 'number' ? target.velocity.z : 0));
    const speedHoriz = Math.hypot(vx, vz);
    const predTargetPos = new Vec3(target.position.x + vx * 2.0, target.position.y, target.position.z + vz * 2.0);
    const tx = Math.floor(predTargetPos.x);
    const ty = Math.floor(predTargetPos.y);
    const tz = Math.floor(predTargetPos.z);

    let bestExisting = null;
    let bestExistingScore = -Infinity;
    let anyLiveAnchorNearTarget = false;

    const evaluateCandidate = (ax, ay, az, curBlk, isExistingAnchor, goldenBonus) => {
      const cx = ax + 0.5;
      const cy = ay + 0.5;
      const cz = az + 0.5;

      const distBotEye = Math.hypot(cx - pos.x, cy - (pos.y + 1.62), cz - pos.z);
      if (distBotEye > 4.35) return null;

      const distBotFeet = Math.hypot(cx - pos.x, cy - pos.y, cz - pos.z);
      if (distBotFeet < 2.0) return null;

      const evalTargetPos = isExistingAnchor ? target.position : predTargetPos;
      const distTarget = Math.hypot(cx - evalTargetPos.x, cy - evalTargetPos.y, cz - evalTargetPos.z);
      const maxTargetDist = isExistingAnchor ? 3.85 : 2.95;
      if (distTarget < 0.75 || distTarget > maxTargetDist) return null;

      // KHÔNG BAO GIỜ đặt/nổ Mỏ neo bị khối đặc chắn ngang chân đối thủ (gây ~0 sát thương = phí đồ!)
      if (hasCoverBetweenFeetAndBlock(evalTargetPos, ax, ay, az)) return null;

      const charges = isExistingAnchor ? getAnchorCharges(curBlk) : 0;
      const needsCharge = charges === 0;
      if (needsCharge && glowstoneCount < 1) return null;

      let sup = null;
      if (!isExistingAnchor) {
        if (!isPassableBlock(curBlk)) return null;
        if (isCellBlockedByEntity(ax, ay, az, target)) return null;
        // Không đặt sau lưng đối thủ đang chạy nhanh hướng ra xa vị trí đặt!
        if (speedHoriz > 0.16) {
          const toAx = cx - target.position.x;
          const toAz = cz - target.position.z;
          const toLen = Math.max(0.1, Math.hypot(toAx, toAz));
          const approachDot = (vx * toAx + vz * toAz) / toLen;
          if (approachDot < -0.1) return null;
        }
        sup = findSolidNeighborSupport(ax, ay, az);
        if (!sup) return null;
      }

      // Kiểm tra tự bảo vệ chân bot (ưu tiên tận dụng khối che sẵn -> dùng khối đặc rẻ -> cuối cùng mới dùng Glowstone!)
      const hasCover = hasCoverBetweenFeetAndBlock(pos, ax, ay, az) || pos.y <= ay - 0.85;
      let shieldSpot = null;
      if (!hasCover && distBotFeet < 4.05) {
        const canPlaceShield = hasExtraShieldBlock || glowstoneCount >= (needsCharge ? 2 : 1);
        if (!canPlaceShield) return null;
        shieldSpot = findSelfShieldSpotForAnchor(pos, ax, ay, az, target);
        if (!shieldSpot) return null;
      }

      const horizBot = Math.hypot(cx - pos.x, cz - pos.z);
      // Thưởng điểm khi đối thủ đang tiến về phía ô đặt Mỏ neo (đi thẳng vào tâm nổ!)
      let approachBonus = 0;
      if (!isExistingAnchor && speedHoriz > 0.05) {
        const toAx = cx - target.position.x;
        const toAz = cz - target.position.z;
        const toLen = Math.max(0.1, Math.hypot(toAx, toAz));
        const dot = (vx * toAx + vz * toAz) / toLen;
        if (dot > 0.04) approachBonus = Math.min(2.4, dot * 8.0);
      }

      // Ưu tiên trục Y: đặt ngang chân hoặc dưới chân đối thủ 1 chút cho sát thương nổ lớn nhất!
      const dyTarget = ay - ty;
      const yBonus = dyTarget === 0 ? 2.8 : dyTarget === -1 ? 1.8 : 0.2;

      const score =
        (isExistingAnchor ? (charges >= 1 ? 16.0 : 11.5) : goldenBonus) +
        (hasCover ? 7.5 : shieldSpot ? (hasExtraShieldBlock ? 5.6 : 4.2) : 2.8) +
        (3.4 - distTarget) * 3.6 +
        yBonus +
        approachBonus -
        Math.max(0, 2.4 - horizBot) * 2.0;

      return {
        x: ax,
        y: ay,
        z: az,
        isExistingAnchor,
        charges,
        needsCharge,
        supportBlk: sup ? sup.supportBlk : null,
        supportFace: sup ? sup.supportFace : null,
        hasCover,
        shieldSpot,
        distTarget,
        distBotFeet,
        score,
      };
    };

    // PHA 1: Quét nhanh Mỏ neo ĐÃ ĐẶT SẴN quanh đối thủ (kể cả lastPlacedAnchor!) — ĐÃ ĐẶT LÀ PHẢI DÙNG!
    if (lastPlacedAnchor && now - lastPlacedAnchor.at <= 12000) {
      const memBlk = getBlockSafe(bot, lastPlacedAnchor.x, lastPlacedAnchor.y, lastPlacedAnchor.z);
      if (memBlk && memBlk.name === 'respawn_anchor') {
        const dMemTarget = Math.hypot(
          lastPlacedAnchor.x + 0.5 - target.position.x,
          lastPlacedAnchor.y + 0.5 - target.position.y,
          lastPlacedAnchor.z + 0.5 - target.position.z
        );
        if (dMemTarget <= 4.3 && !hasCoverBetweenFeetAndBlock(target.position, lastPlacedAnchor.x, lastPlacedAnchor.y, lastPlacedAnchor.z)) {
          anyLiveAnchorNearTarget = true;
        }
        const cand = evaluateCandidate(lastPlacedAnchor.x, lastPlacedAnchor.y, lastPlacedAnchor.z, memBlk, true, 0);
        if (cand && cand.score > bestExistingScore) {
          bestExistingScore = cand.score;
          bestExisting = cand;
        }
      } else {
        lastPlacedAnchor = null;
      }
    }

    for (let dy = -1; dy <= 1; dy++) {
      const ay = ty + dy;
      for (let dx = -2; dx <= 2; dx++) {
        for (let dz = -2; dz <= 2; dz++) {
          const ax = tx + dx;
          const az = tz + dz;
          const curBlk = getBlockSafe(bot, ax, ay, az);
          if (!curBlk || curBlk.name !== 'respawn_anchor') continue;
          const dT = Math.hypot(ax + 0.5 - target.position.x, ay + 0.5 - target.position.y, az + 0.5 - target.position.z);
          if (dT <= 4.3 && !hasCoverBetweenFeetAndBlock(target.position, ax, ay, az)) {
            anyLiveAnchorNearTarget = true;
          }
          const cand = evaluateCandidate(ax, ay, az, curBlk, true, 0);
          if (cand && cand.score > bestExistingScore) {
            bestExistingScore = cand.score;
            bestExisting = cand;
          }
        }
      }
    }

    // Luôn ưu tiên dùng/kích nổ Mỏ neo có sẵn thay vì đặt thêm Mỏ neo mới!
    if (bestExisting) return bestExisting;

    // Nếu đã có 1 Mỏ neo sống lộ thiên sát đối thủ mà chưa kịp vào góc nổ -> KHÔNG spam đặt thêm cái thứ 2!
    if (anyLiveAnchorNearTarget) return null;

    // PHA 2: Kiểm tra THỜI ĐIỂM VÀNG trước khi tốn 1 Mỏ neo mới!
    if (!hasAnchorItem || glowstoneCount < 1 || opts.allowNewPlacement === false) return null;
    const timing = assessAnchorGoldenTiming(pos, target, now);
    if (!timing.isGolden) return null;

    // PHA 3: Tư duy chọn ô đặt Mỏ neo mới cực nhanh quanh vị trí dự đoán của đối thủ!
    let bestNew = null;
    let bestNewScore = -Infinity;
    const dyOrder = [0, -1, 1];
    for (let yi = 0; yi < dyOrder.length; yi++) {
      const ay = ty + dyOrder[yi];
      for (let dx = -2; dx <= 2; dx++) {
        for (let dz = -2; dz <= 2; dz++) {
          // Lọc nhanh khoảng cách bình phương trước khi gọi getBlockSafe
          if (dx === 0 && dz === 0 && dyOrder[yi] === 0) continue;
          const ax = tx + dx;
          const az = tz + dz;
          const curBlk = getBlockSafe(bot, ax, ay, az);
          if (!curBlk || !isPassableBlock(curBlk)) continue;
          const cand = evaluateCandidate(ax, ay, az, curBlk, false, timing.bonus || 0);
          if (cand && cand.score > bestNewScore) {
            bestNewScore = cand.score;
            bestNew = cand;
          }
        }
      }
    }

    if (bestNew) {
      bestNew.goldenReason = timing.reason;
    }
    return bestNew;
  }

  function findSpawnedCrystalNearSpot(pos, spotX, spotY, spotZ, hasTotem) {
    if (!bot.entities || !pos) return null;
    const cx = spotX + 0.5;
    const cy = spotY + 1.0;
    const cz = spotZ + 0.5;
    const ids = Object.keys(bot.entities);
    for (let i = 0; i < ids.length; i++) {
      const e = bot.entities[ids[i]];
      if (!e || !e.position) continue;
      const n = String(e.name || '').toLowerCase();
      if (n !== 'end_crystal' && n !== 'ender_crystal') continue;
      const dSpot = Math.hypot(e.position.x - cx, e.position.y - cy, e.position.z - cz);
      if (dSpot > 1.55) continue;
      if (!isCrystalBlastSafeForBot(pos, e.position.x, e.position.y, e.position.z, hasTotem)) continue;
      return e;
    }
    return null;
  }

  /**
   * Thực thi combo Auto-Crystal / Hit-Crystal chuẩn thực chiến trên server Java:
   * - Khóa góc nhìn (manualLookLock) + khóa tay cầm (crystalBusy) + khóa nhảy (blastJumpLockUntil) trong suốt chuỗi đặt -> sinh -> nổ.
   * - Xác nhận Obsidian đã tồn tại thật, kiểm tra ô phía trên sạch thực thể, đồng bộ physicsTick rồi đặt End Crystal lên mặt trên (0, 1, 0),
   *   kèm fallback activateBlock/placeEntity nếu server chưa nhận và đập nổ ngay khi thực thể Crystal xuất hiện!
   */
  async function tryCrystalPvpAsync(target, now) {
    // Crystal PvP CHỈ dành cho giao tranh với Người chơi (tuyệt đối không dùng cho quái!)
    if (!target || target.type !== 'player') return false;
    if (crystalBusy || anchorBusy || cobwebBusy || clutchBusy || elytraState || riptideBusy || windBounceBusy || crystalShieldActive || ninjaBridgeBusy || pearlBusy) {
      return false;
    }
    if (now - lastCrystalAt < 260) return false;

    const pos = bot.entity?.position;
    if (!pos || !target?.position) return false;

    const health = typeof bot.health === 'number' ? bot.health : 20;
    const hasTotem =
      bot.inventory?.slots?.[45]?.name === 'totem_of_undying' ||
      Boolean(findItemByName(bot, 'totem_of_undying'));

    if (!hasTotem && health < 13) return false;

    // 1. Có End Crystal sẵn đang lơ lửng gây sát thương thật lên đối thủ & an toàn cho bot -> đập nổ TỨC THÌ!
    const existingCrystal = findDetonatableCrystal(pos, target, hasTotem, now);
    if (existingCrystal) {
      lastCrystalAt = now;
      blastJumpLockUntil = now + 450;
      try {
        const dx = existingCrystal.position.x - pos.x;
        const dy = existingCrystal.position.y + 0.5 - (pos.y + 1.62);
        const dz = existingCrystal.position.z - pos.z;
        const yaw = Math.atan2(-dx, -dz);
        const pitch = Math.max(-1.35, Math.min(1.35, Math.atan2(dy, Math.max(0.25, Math.hypot(dx, dz)))));
        setLookTarget(yaw, pitch);
        if (typeof bot.look === 'function') {
          await bot.look(yaw, pitch, true).catch(() => {});
        }
        flushServerLookPacket(yaw, pitch);
        bot.attack(existingCrystal);
        crystalFailStreak = 0;
        lastLaunchTarget = { id: target.id, at: Date.now() };
        log('PVP', `Hit-Crystal: kích nổ End Crystal sẵn có sát ${target.username || target.name}!`);
        return true;
      } catch {
        return false;
      }
    }

    if (now < crystalBackoffUntil) return false;

    const targetDist = Math.hypot(target.position.x - pos.x, target.position.z - pos.z);
    if (targetDist < 1.85 || targetDist > 5.2) return false;

    const crystalItem = findItemByName(bot, 'end_crystal');
    if (!crystalItem) return false;
    const obsidianItem = findItemByName(bot, 'obsidian');

    const spot = findBestCrystalSpot(pos, target, Boolean(obsidianItem), hasTotem, now);
    if (!spot) return false;

    crystalBusy = true;
    lastCrystalAt = now;
    blastJumpLockUntil = now + 760;
    let detonated = false;
    try {
      if (typeof setManualLookLock === 'function') setManualLookLock(true);
      ensureTotemOffhandUrgent(now);

      // Bước A: Đặt Obsidian (nếu chưa có sẵn) + chờ server xác nhận Obsidian đã đặc (tối đa 220ms chịu ping cao!)
      if (!spot.isExistingObs) {
        if (!obsidianItem || !spot.supportBlk) {
          return false;
        }
        if (typeof bot.equip === 'function' && bot.heldItem?.name !== 'obsidian') {
          await bot.equip(obsidianItem, 'hand');
        }
        if (!isAlive() || isShuttingDown() || bot.heldItem?.name !== 'obsidian') return false;

        const supPos = spot.supportBlk.position;
        const sf = toVec3(spot.supportFace);
        const livePosA = bot.entity.position;
        const aimAx = supPos.x + 0.5 + sf.x * 0.5 - livePosA.x;
        const aimAy = supPos.y + 0.5 + sf.y * 0.5 - (livePosA.y + 1.62);
        const aimAz = supPos.z + 0.5 + sf.z * 0.5 - livePosA.z;
        const yawA = Math.atan2(-aimAx, -aimAz);
        const pitchA = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, Math.atan2(aimAy, Math.max(0.12, Math.hypot(aimAx, aimAz)))));
        setLookTarget(yawA, pitchA);
        if (typeof bot.look === 'function') {
          await bot.look(yawA, pitchA, true).catch(() => {});
        }
        flushServerLookPacket(yawA, pitchA);
        await waitOnePhysicsTick(55);
        flushServerLookPacket(yawA, pitchA);

        await placeFaceFastNoHang(spot.supportBlk, sf, 160, { forceLook: 'ignore' });
        const obsWaitStart = Date.now();
        while (Date.now() - obsWaitStart < 220) {
          const chk = getBlockSafe(bot, spot.x, spot.y, spot.z);
          if (chk && (chk.name === 'obsidian' || chk.name === 'bedrock')) break;
          await new Promise((r) => setTimeout(r, 25));
        }
      }

      if (!isAlive() || isShuttingDown() || !bot.entity?.position) return false;
      const obsBlock = getBlockSafe(bot, spot.x, spot.y, spot.z);
      if (!obsBlock || (obsBlock.name !== 'obsidian' && obsBlock.name !== 'bedrock')) {
        crystalFailStreak += 1;
        crystalBackoffUntil = Date.now() + (crystalFailStreak >= 2 ? 3200 : 1200);
        return false;
      }

      // Kiểm tra lại khoảng trống phía trên Obsidian và an toàn chân bot ngay trước khi đặt Crystal!
      if (!isCrystalSpaceClearOfEntities(spot.x, spot.y, spot.z)) {
        return false;
      }
      if (!isCrystalBlastSafeForBot(bot.entity.position, spot.x + 0.5, spot.crystalY, spot.z + 0.5, hasTotem)) {
        return false;
      }

      // Bước B: Cầm End Crystal -> ngắm thẳng tâm mặt trên Obsidian (0, 1, 0) -> đồng bộ 1 physicsTick -> sinh Crystal!
      const freshCrystal = findItemByName(bot, 'end_crystal');
      if (!freshCrystal) return false;
      if (typeof bot.equip === 'function' && bot.heldItem?.name !== 'end_crystal') {
        await bot.equip(freshCrystal, 'hand');
      }
      if (!isAlive() || isShuttingDown() || bot.heldItem?.name !== 'end_crystal') return false;

      const curPos = bot.entity.position;
      const dx = spot.x + 0.5 - curPos.x;
      const dy = spot.y + 1.0 - (curPos.y + 1.62);
      const dz = spot.z + 0.5 - curPos.z;
      const yaw = Math.atan2(-dx, -dz);
      const pitch = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, Math.atan2(dy, Math.max(0.15, Math.hypot(dx, dz)))));
      setLookTarget(yaw, pitch);
      if (typeof bot.look === 'function') {
        await bot.look(yaw, pitch, true).catch(() => {});
      }
      flushServerLookPacket(yaw, pitch);
      await waitOnePhysicsTick(60);
      flushServerLookPacket(yaw, pitch);

      if (!isAlive() || isShuttingDown() || bot.heldItem?.name !== 'end_crystal') return false;
      const topFace = new Vec3(0, 1, 0);
      await placeFaceFastNoHang(obsBlock, topFace, 150, { forceLook: 'ignore' });

      // Bước C: Chờ thực thể End Crystal sinh ra (tối đa ~240ms, có gọi fallback activateBlock nếu server chưa sinh ở nhịp 2) -> ĐẬP KÍCH NỔ NGAY!
      let triedFallbackSpawn = false;
      for (let waitStep = 0; waitStep < 8; waitStep++) {
        await new Promise((r) => setTimeout(r, 30));
        if (!isAlive() || isShuttingDown() || !bot.entity?.position) break;
        const spawned =
          findSpawnedCrystalNearSpot(bot.entity.position, spot.x, spot.y, spot.z, hasTotem) ||
          findDetonatableCrystal(bot.entity.position, target, hasTotem, Date.now());
        if (spawned) {
          try {
            const pNow = bot.entity.position;
            const cdx = spawned.position.x - pNow.x;
            const cdy = spawned.position.y + 0.5 - (pNow.y + 1.62);
            const cdz = spawned.position.z - pNow.z;
            const cYaw = Math.atan2(-cdx, -cdz);
            const cPitch = Math.max(-1.45, Math.min(1.45, Math.atan2(cdy, Math.max(0.2, Math.hypot(cdx, cdz)))));
            setLookTarget(cYaw, cPitch);
            if (typeof bot.look === 'function') {
              await bot.look(cYaw, cPitch, true).catch(() => {});
            }
            flushServerLookPacket(cYaw, cPitch);
            bot.attack(spawned);
            // Đập bồi nếu ping cao làm thực thể vẫn tồn tại sau 45ms
            await new Promise((r) => setTimeout(r, 45));
            if (bot.entities && bot.entities[spawned.id] && isAlive() && !isShuttingDown()) {
              bot.attack(spawned);
            }
            detonated = true;
            crystalFailStreak = 0;
            lastLaunchTarget = { id: target.id, at: Date.now() };
            log(
              'PVP',
              `Auto-Crystal: đặt & kích nổ End Crystal tại (${spot.x}, ${spot.y + 1}, ${spot.z}) vào ${target.username || target.name}!`
            );
          } catch {
            // ignore
          }
          break;
        }
        if (waitStep === 2 && !triedFallbackSpawn && bot.heldItem?.name === 'end_crystal') {
          triedFallbackSpawn = true;
          if (typeof bot.activateBlock === 'function') {
            await Promise.race([
              bot.activateBlock(obsBlock, topFace),
              new Promise((r) => setTimeout(r, 80)),
            ]).catch(() => {});
          } else if (typeof bot.placeEntity === 'function') {
            await Promise.race([
              bot.placeEntity(obsBlock, topFace),
              new Promise((r) => setTimeout(r, 80)),
            ]).catch(() => {});
          }
        }
      }

      if (!detonated) {
        crystalFailStreak += 1;
        crystalBackoffUntil = Date.now() + (crystalFailStreak >= 2 ? 3200 : 1200);
      }
      return detonated;
    } catch {
      crystalFailStreak += 1;
      crystalBackoffUntil = Date.now() + (crystalFailStreak >= 2 ? 3200 : 1200);
      return false;
    } finally {
      if (typeof setManualLookLock === 'function') setManualLookLock(false);
      crystalBusy = false;
      if (typeof equipBestWeapon === 'function') {
        Promise.resolve(equipBestWeapon()).catch(() => {});
      }
    }
  }

  /**
   * Thực thi combo Mỏ neo hồi sinh (Respawn Anchor + Glowstone + tự che chân) SIÊU TỐC & TIẾT KIỆM:
   * - Ưu tiên tận dụng Mỏ neo đã đặt sẵn (đã đặt là phải dùng, nạp sẵn thì kích nổ tức thì!).
   * - Đổi slot hotbar 0-tick + khóa góc nhìn đồng bộ gói tin look ở từng thao tác!
   * - Tận dụng khối đặc rẻ làm khối che chân để tiết kiệm Glowstone!
   * - Nếu đối thủ bất ngờ chạy thoát khỏi vùng nổ trước bước nạp Glowstone -> DỪNG tiết kiệm Glowstone và nhớ Mỏ neo để nổ khi đối thủ quay lại!
   */
  async function tryAnchorPvpAsync(target, now, precomputedSpot = null) {
    // Anchor PvP CHỈ dành cho giao tranh với Người chơi (tuyệt đối không dùng cho quái!)
    if (!target || target.type !== 'player') return false;
    if (anchorBusy || crystalBusy || cobwebBusy || clutchBusy || elytraState || riptideBusy || windBounceBusy || potionBusy || fireExtinguishBusy) {
      return false;
    }
    const minAnchorCd = lastPlacedAnchor && now - lastPlacedAnchor.at <= 12000 ? 450 : 900;
    if (now < anchorBackoffUntil || now - lastAnchorAt < minAnchorCd) return false;
    if (!isAnchorExplosiveDimension()) return false;

    const pos = bot.entity?.position;
    if (!pos || !target?.position) return false;

    const health = typeof bot.health === 'number' ? bot.health : 20;
    const hasTotem =
      bot.inventory?.slots?.[45]?.name === 'totem_of_undying' ||
      Boolean(findItemByName(bot, 'totem_of_undying'));
    if (!hasTotem && health < 13) return false;

    const invItems = typeof bot.inventory?.items === 'function' ? bot.inventory.items() : [];
    const anchorItem = invItems.find((it) => it && it.name === 'respawn_anchor' && it.count > 0) || null;
    const glowstoneCount = invItems.reduce((sum, it) => (it && it.name === 'glowstone' ? sum + (it.count || 1) : sum), 0);
    const hasExtraShieldBlock = invItems.some((it) => it && it.count > 0 && CHEAP_ANCHOR_SHIELD_BLOCKS.has(it.name));

    const spot =
      precomputedSpot ||
      findBestAnchorSpot(pos, target, glowstoneCount, {
        hasAnchorItem: Boolean(anchorItem),
        hasExtraShieldBlock,
        now,
      });
    if (!spot) return false;

    anchorBusy = true;
    lastAnchorAt = now;
    blastJumpLockUntil = now + 750;
    let detonated = false;
    try {
      if (typeof setManualLookLock === 'function') setManualLookLock(true);
      ensureTotemOffhandUrgent(now);

      // Bước 1: Đặt Mỏ neo hồi sinh (chỉ khi chưa có sẵn tại tọa độ mục tiêu!)
      if (!spot.isExistingAnchor) {
        if (!anchorItem || !spot.supportBlk) return false;
        await fastEquipHandItem(anchorItem);
        await aimAndFlushBlockFace(spot.supportBlk, spot.supportFace);
        await placeFaceFastNoHang(spot.supportBlk, spot.supportFace, 130, { forceLook: 'ignore' });
        const placeWaitStart = Date.now();
        while (Date.now() - placeWaitStart < 140) {
          const chk = getBlockSafe(bot, spot.x, spot.y, spot.z);
          if (chk && chk.name === 'respawn_anchor') break;
          await new Promise((r) => setTimeout(r, 15));
        }
      }

      if (!isAlive() || isShuttingDown() || !bot.entity?.position) return false;
      const anchorBlk = getBlockSafe(bot, spot.x, spot.y, spot.z);
      if (!anchorBlk || anchorBlk.name !== 'respawn_anchor') {
        anchorFailStreak += 1;
        anchorBackoffUntil = Date.now() + (anchorFailStreak >= 2 ? 6000 : 2500);
        return false;
      }

      // Ghi nhớ Mỏ neo đang tồn tại để đảm bảo "đã đặt là phải dùng", không bao giờ đặt chồng thêm cái mới!
      lastPlacedAnchor = { x: spot.x, y: spot.y, z: spot.z, at: Date.now() };

      // Kiểm tra tức thì trước khi nạp Glowstone: đối thủ có bất ngờ chạy vọt ra ngoài vùng nổ chưa?
      const liveDistTarget = Math.hypot(
        spot.x + 0.5 - target.position.x,
        spot.y + 0.5 - target.position.y,
        spot.z + 0.5 - target.position.z
      );
      const currentCharges = getAnchorCharges(anchorBlk);
      if (liveDistTarget > 4.45) {
        // Đối thủ đã vọt ra xa -> KHÔNG lãng phí Glowstone hoặc nổ hụt! Giữ nhớ Mỏ neo để nổ khi đối thủ quay lại!
        return false;
      }

      // Bước 2: Nạp đúng 1 cục Đá phát sáng (CHỈ nạp nếu Mỏ neo hiện có charges === 0!)
      if (currentCharges === 0) {
        const freshGlow = findItemByName(bot, 'glowstone');
        if (!freshGlow) return false;
        await fastEquipHandItem(freshGlow);
        const faceToBot = computeFaceTowardBot(bot.entity.position, spot.x, spot.y, spot.z);
        await aimAndFlushBlockFace(anchorBlk, faceToBot);
        await placeFaceFastNoHang(anchorBlk, faceToBot, 120, { forceLook: 'ignore' });
      }

      // Bước 3: Tự đặt 1 khối che chân trước mặt bot (dùng khối đặc rẻ trước để tiết kiệm Glowstone!)
      let protectedFeet =
        spot.hasCover ||
        spot.distBotFeet >= 4.05 ||
        hasCoverBetweenFeetAndBlock(bot.entity.position, spot.x, spot.y, spot.z);
      if (!protectedFeet && spot.shieldSpot) {
        const liveInv = typeof bot.inventory?.items === 'function' ? bot.inventory.items() : [];
        const liveGlowCount = liveInv.reduce((s, it) => (it && it.name === 'glowstone' ? s + (it.count || 1) : s), 0);
        const shieldItem = findBestAnchorShieldBlock(liveInv, liveGlowCount, false);
        if (shieldItem) {
          await fastEquipHandItem(shieldItem);
          await aimAndFlushBlockFace(spot.shieldSpot.supportBlk, spot.shieldSpot.supportFace);
          await placeFaceFastNoHang(spot.shieldSpot.supportBlk, spot.shieldSpot.supportFace, 120, { forceLook: 'ignore' });
          const shieldWaitStart = Date.now();
          while (Date.now() - shieldWaitStart < 100) {
            const placedShield = getBlockSafe(bot, spot.shieldSpot.x, spot.shieldSpot.y, spot.shieldSpot.z);
            if (placedShield && isSolidBlock(placedShield)) {
              protectedFeet = true;
              break;
            }
            await new Promise((r) => setTimeout(r, 15));
          }
        }
      }

      // Kiểm tra chốt an toàn cuối cùng: nếu bot đứng gần mà KHÔNG che được chân -> HỦY KÍCH NỔ để bảo vệ Totem!
      if (!protectedFeet && !hasCoverBetweenFeetAndBlock(bot.entity.position, spot.x, spot.y, spot.z)) {
        const liveDist = Math.hypot(
          spot.x + 0.5 - bot.entity.position.x,
          spot.y + 0.5 - bot.entity.position.y,
          spot.z + 0.5 - bot.entity.position.z
        );
        if (liveDist < 4.0) {
          anchorFailStreak += 1;
          anchorBackoffUntil = Date.now() + 2800;
          return false;
        }
      }

      // Bước 4: ĐỔI TAY KHỎI GLOWSTONE SIÊU TỐC (ưu tiên chuyển hotbar 0-tick!) -> đồng bộ look -> kích nổ Mỏ neo!
      const liveItems2 = typeof bot.inventory?.items === 'function' ? bot.inventory.items() : [];
      const hotbarNonGlow = liveItems2.find(
        (it) => it && it.slot >= 36 && it.slot <= 44 && it.name !== 'glowstone' && it.name !== 'respawn_anchor'
      );
      if (hotbarNonGlow && typeof bot.setQuickBarSlot === 'function') {
        bot.setQuickBarSlot(hotbarNonGlow.slot - 36);
      } else if (typeof equipBestWeapon === 'function') {
        await Promise.resolve(equipBestWeapon({ force: true })).catch(() => {});
      }
      if (bot.heldItem?.name === 'glowstone') {
        const nonGlow = liveItems2.find((it) => it && it.name !== 'glowstone' && it.name !== 'respawn_anchor');
        if (nonGlow) {
          await fastEquipHandItem(nonGlow).catch(() => {});
        }
      }
      if (bot.heldItem?.name === 'glowstone') {
        return false;
      }

      const liveAnchor = getBlockSafe(bot, spot.x, spot.y, spot.z);
      if (!liveAnchor || liveAnchor.name !== 'respawn_anchor') {
        lastPlacedAnchor = null;
        return false;
      }
      const detonateFace = computeFaceTowardBot(bot.entity.position, spot.x, spot.y, spot.z);
      await aimAndFlushBlockFace(liveAnchor, detonateFace);
      const detOk = await placeFaceFastNoHang(liveAnchor, detonateFace, 120, { forceLook: 'ignore' });
      if (detOk) {
        detonated = true;
        anchorFailStreak = 0;
        lastPlacedAnchor = null;
        lastLaunchTarget = { id: target.id, at: Date.now() };
        log(
          'PVP',
          `Anchor PvP: ${spot.isExistingAnchor ? 'tái sử dụng & ' : ''}${currentCharges === 0 ? 'nạp Glowstone + ' : ''}${spot.shieldSpot ? 'che chân + ' : ''}kích nổ Mỏ neo tại (${spot.x}, ${spot.y}, ${spot.z}) vào ${target.username || target.name}!`
        );
      } else {
        anchorFailStreak += 1;
        anchorBackoffUntil = Date.now() + (anchorFailStreak >= 2 ? 6000 : 2500);
      }
      return detonated;
    } catch {
      anchorFailStreak += 1;
      anchorBackoffUntil = Date.now() + (anchorFailStreak >= 2 ? 6000 : 2500);
      return false;
    } finally {
      if (typeof setManualLookLock === 'function') setManualLookLock(false);
      anchorBusy = false;
      if (typeof equipBestWeapon === 'function') {
        Promise.resolve(equipBestWeapon()).catch(() => {});
      }
    }
  }

  /**
   * Quyết định thủ thuật PvP tối ưu trước nhịp đánh (Mace Smash đúng điều kiện, Phá khiên bằng Rìu,
   * Crystal PvP, Bay cánh Elytra / Wind Charge / Riptide / Pearl / Cobweb khi có đủ đồ!).
   * Trả về:
   *  - { handledMovement: true } nếu đang thực hiện pha bay Elytra / Riptide
   *  - { handledMovement: false, wantMaceSmash, wantAxeBreak, wantCritJump }
   */
  function evaluateAndRunPvpTricks(target, aim, dist, isPlayerTarget, isPackFight, now, los = true) {
    ensureTotemOffhandUrgent(now);

    // 0. ƯU TIÊN TUYỆT ĐỐI: Giơ Khiên xoay mặt đỡ End Crystal nguy hiểm của đối thủ trước khi làm bất kỳ combo nào!
    if (tickReactiveCrystalShield(now)) {
      cancelBowCharge(false);
      return { handledMovement: false, wantMaceSmash: false, wantAxeBreak: false, wantCritJump: false, handUtilityBusy: true };
    }

    if (elytraState) {
      cancelBowCharge(false);
      if (tickElytraDive(target, now)) {
        return { handledMovement: true };
      }
    }

    // 0b. KỸ NĂNG PvP: Đang thực hiện thoát mạng nhện, Ninja Bridge, ném Pearl, ném thuốc hoặc dập lửa -> giữ độc quyền tay cầm!
    if (cobwebEscapeBusy || ninjaBridgeBusy || pearlBusy || potionBusy || fireExtinguishBusy) {
      cancelBowCharge(false);
      return { handledMovement: cobwebEscapeBusy || ninjaBridgeBusy, wantMaceSmash: false, wantAxeBreak: false, wantCritJump: false, handUtilityBusy: true };
    }

    const pos = bot.entity.position;
    const health = typeof bot.health === 'number' ? bot.health : 20;
    const hasOffhandTotem = bot.inventory?.slots?.[45]?.name === 'totem_of_undying';
    const invItems = getInvItemsCached(now);
    const hasPearl = Boolean(findItemInCachedList(invItems, 'ender_pearl'));

    // 0c. KỸ NĂNG PvP CƠ BẢN 1 (CHỈ PvP): Dính mạng nhện -> xả xô nước rửa trôi; thiếu nước & kiếm/kéo -> ưu tiên ném Pearl thoát nếu nguy cấp!
    if (
      isPlayerTarget &&
      skillConfig.cobweb &&
      !clutchBusy &&
      !crystalShieldActive &&
      now - lastCobwebEscapeAt >= 650 &&
      findTrappingCobweb(pos)
    ) {
      const inNetherNow = String(bot.game?.dimension || '').toLowerCase().includes('nether');
      const hasWaterNow = !inNetherNow && Boolean(findItemInCachedList(invItems, 'water_bucket'));
      const hasCutterNow = invItems.some((it) => it && it.name && (it.name.endsWith('_sword') || it.name === 'shears'));
      if (!hasWaterNow && !hasCutterNow && hasPearl && skillConfig.pearl && (health <= 14 || dist <= 5.5) && now - lastPearlAt >= 2800) {
        cancelBowCharge(false);
        void tryPearlEscapeAsync(target?.position || null, now, {
          reason: 'thoát mạng nhện khi thiếu xô nước, kiếm và kéo',
        });
        return { handledMovement: true, wantMaceSmash: false, wantAxeBreak: false, wantCritJump: false, handUtilityBusy: true };
      }
      cancelBowCharge(false);
      void tryEscapeCobwebWithWaterAsync(now);
      return { handledMovement: true, wantMaceSmash: false, wantAxeBreak: false, wantCritJump: false, handUtilityBusy: true };
    }

    // 0c2. NÉM THUỐC SPLASH POTION KHẨN CẤP (Hồi máu tức thì / Kháng lửa / Buff Sức mạnh & Tốc độ trong PvP!)
    if (
      isPlayerTarget &&
      !clutchBusy &&
      !crystalShieldActive &&
      selectBestPvpSplashPotion(invItems, health, dist) &&
      now - lastPotionAt >= (health <= 11.5 ? 650 : 1800)
    ) {
      cancelBowCharge(false);
      void tryUsePvpSplashPotionAsync(invItems, dist, now);
      return { handledMovement: false, wantMaceSmash: false, wantAxeBreak: false, wantCritJump: false, handUtilityBusy: true };
    }

    // 0c3. DẬP LỬA BẰNG XÔ NƯỚC (hoặc Xô tuyết bột dự phòng kể cả ở Nether) TRONG PvP!
    const inNetherForFire = String(bot.game?.dimension || '').toLowerCase().includes('nether');
    const hasExtinguishBucket =
      (!inNetherForFire && Boolean(findItemInCachedList(invItems, 'water_bucket'))) ||
      Boolean(findItemInCachedList(invItems, 'powder_snow_bucket'));
    if (
      isPlayerTarget &&
      !clutchBusy &&
      !crystalShieldActive &&
      !pendingBucketScoop &&
      bot.entity.onGround &&
      bot.entity.onFire &&
      !bot.entity.isInWater &&
      !bot.entity.isInLava &&
      health <= 14 &&
      !hasActiveBotEffect('fire_resistance') &&
      now - lastFireExtinguishAt >= 4500 &&
      hasExtinguishBucket
    ) {
      cancelBowCharge(false);
      void tryExtinguishFireWithWaterAsync(now);
      return { handledMovement: false, wantMaceSmash: false, wantAxeBreak: false, wantCritJump: false, handUtilityBusy: true };
    }

    // 0d. ENDER PEARL THOÁT NẠN KHẨN CẤP (CHỈ KHI PvP!): máu nguy hiểm / bị ép sát -> ném Pearl thoát khỏi vùng chết ngay!
    const escapeHpNoTotem = pvpStyle === 'defensive' ? 10.5 : 8.5;
    const escapeHpWithTotem = pvpStyle === 'defensive' ? 8.0 : 6.5;
    if (
      isPlayerTarget &&
      skillConfig.pearl &&
      hasPearl &&
      !clutchBusy &&
      !crystalShieldActive &&
      now - lastPearlAt >= 4500 &&
      ((!hasOffhandTotem && health <= escapeHpNoTotem && health > 4.5 && dist <= 7.8) ||
        (health <= escapeHpWithTotem && dist <= 6.2))
    ) {
      cancelBowCharge(false);
      void tryPearlEscapeAsync(target.position, now, { reason: `máu nguy hiểm (${Math.round(health)}/20)` });
      return { handledMovement: false, wantMaceSmash: false, wantAxeBreak: false, wantCritJump: false, handUtilityBusy: true };
    }

    const fallDist = getCurrentFallDistance(pos);
    const maceItem = skillConfig.mace ? findItemInCachedList(invItems, 'mace') : null;

    // 1. MACE SMASH: CHỈ rút Mace khi đang rơi từ trên xuống mục tiêu nằm DƯỚI CHÂN mình trong tầm đập!
    const readyForMaceSmash =
      Boolean(maceItem) && canExecuteMaceSmashNow(pos, bot.entity.velocity, target, fallDist, aim.surfaceDist3D);

    if (readyForMaceSmash) {
      cancelBowCharge(false);
      if (bot.heldItem?.name !== 'mace' && typeof bot.equip === 'function') {
        maceSwapActive = true;
        bot.equip(maceItem, 'hand').catch(() => {});
      }
      return { handledMovement: false, wantMaceSmash: true, wantAxeBreak: false, wantCritJump: false };
    }

    // Nếu vừa cầm Mace mà đã không còn điều kiện rơi đập -> đổi ngay về vũ khí chính (Kiếm)
    if (maceSwapActive && bot.entity.onGround) {
      maceSwapActive = false;
      if (typeof equipBestWeapon === 'function') {
        Promise.resolve(equipBestWeapon()).catch(() => {});
      }
    }

    // 2. PHÁ KHIÊN ĐỐI THỦ BẰNG RÌU (Shield Breaker): Rút Rìu tức thì qua hotbar (0 tick delay!) để chặt vỡ khiên 5s rồi đổi Kiếm!
    const shieldBrokenEnd = targetShieldBrokenUntil.get(target.id) || 0;
    if (isPlayerTarget && dist <= 3.6 && now >= shieldBrokenEnd && isTargetBlockingWithShield(target)) {
      cancelBowCharge(false);
      const axe = findBestAxeInInventory(bot);
      if (axe) {
        if (bot.heldItem?.name !== axe.name) {
          if (axe.slot >= 36 && axe.slot <= 44 && typeof bot.setQuickBarSlot === 'function') {
            try {
              bot.setQuickBarSlot(axe.slot - 36);
            } catch {
              if (typeof bot.equip === 'function') bot.equip(axe, 'hand').catch(() => {});
            }
          } else if (typeof bot.equip === 'function') {
            bot.equip(axe, 'hand').catch(() => {});
          }
        }
        return { handledMovement: false, wantMaceSmash: false, wantAxeBreak: true, wantCritJump: false };
      }
    }

    // 3. Khởi động các combo di chuyển / thiết lập Mace / Hit-Crystal / Respawn Anchor / Ninja Bridge / Pearl leo cao / Cung tên:
    const anyHandTrickBusy =
      clutchBusy ||
      crystalBusy ||
      anchorBusy ||
      cobwebBusy ||
      cobwebEscapeBusy ||
      ninjaBridgeBusy ||
      pearlBusy ||
      potionBusy ||
      fireExtinguishBusy ||
      windBounceBusy ||
      riptideBusy ||
      crystalShieldActive;
    const openSkyHere = isOpenToSky(bot, pos.x, Math.floor(pos.y + 0.15), pos.z, 18);

    const hasEndCrystal = skillConfig.crystal && Boolean(findItemInCachedList(invItems, 'end_crystal'));
    const hasObsidian = skillConfig.crystal && Boolean(findItemInCachedList(invItems, 'obsidian'));
    const hasAnchorItem = Boolean(findItemInCachedList(invItems, 'respawn_anchor'));
    const glowstoneCount = invItems.reduce((s, it) => (it && it.name === 'glowstone' ? s + (it.count || 1) : s), 0);
    const hasAnchorCandidate =
      skillConfig.crystal &&
      isAnchorExplosiveDimension() &&
      ((hasAnchorItem && glowstoneCount >= 1) ||
        Boolean(lastPlacedAnchor && now - lastPlacedAnchor.at <= 12000));
    const crystalMinCd = pvpStyle === 'crystal' ? 180 : 235;
    const targetDy = target.position.y - pos.y;
    const absTargetDy = Math.abs(targetDy);
    const dist3D = Math.hypot(target.position.x - pos.x, targetDy, target.position.z - pos.z);
    const bowEligibleDist = absTargetDy >= 2.8 ? dist3D >= 3.8 : dist3D >= (pvpStyle === 'bow' ? 4.8 : 6.0);

    if (!anyHandTrickBusy) {
      // 3a. Bay cánh Elytra + Pháo hoa đập Mace (chỉ khi bật mace, đủ Elytra + Firework + Mace, trời thoáng, đủ máu/Totem)
      if (
        !isPackFight &&
        maceItem &&
        dist >= 6.5 &&
        dist <= 26 &&
        openSkyHere &&
        bot.entity.onGround &&
        (health > 11 || hasOffhandTotem) &&
        now - lastElytraDiveAt >= 9000 &&
        findItemInCachedList(invItems, 'elytra') &&
        findItemInCachedList(invItems, 'firework_rocket')
      ) {
        cancelBowCharge(false);
        void startElytraMaceDiveAsync(target, now);
        return { handledMovement: true };
      }

      // 3b. Lướt Đinh ba Riptide (trong nước/trời mưa)
      if (dist >= 5.0 && dist <= 18.0 && now - lastRiptideAt >= 2800 && findRiptideTrident(bot)) {
        cancelBowCharge(false);
        const launchForMace = Boolean(maceItem && openSkyHere && dist <= 11.0);
        void tryRiptideDashAsync(target, now, launchForMace);
      } else if (
        // 3c. Nhảy Wind Charge + Mace Smash
        !isPackFight &&
        maceItem &&
        dist >= 2.8 &&
        dist <= 6.5 &&
        bot.entity.onGround &&
        now - lastWindBounceAt >= 4200 &&
        findItemInCachedList(invItems, 'wind_charge')
      ) {
        cancelBowCharge(false);
        void tryWindChargeMaceBounceAsync(target, now);
      } else if (
        // 3d. Auto-Crystal / Hit-Crystal phá Totem — CHỈ DÀNH CHO PvP VỚI NGƯỜI CHƠI (không bao giờ dùng cho quái!):
        isPlayerTarget &&
        skillConfig.crystal &&
        dist >= 1.8 &&
        dist <= 5.2 &&
        now - lastCrystalAt >= crystalMinCd &&
        (findDetonatableCrystal(pos, target, true, now) ||
          (dist >= 1.85 &&
            now >= crystalBackoffUntil &&
            hasEndCrystal &&
            findBestCrystalSpot(pos, target, hasObsidian, true, now)))
      ) {
        cancelBowCharge(false);
        void tryCrystalPvpAsync(target, now);
      } else {
        // 3e. Respawn Anchor (kiểm tra nhanh ô đặt/tái sử dụng vàng trước khi chiếm nhánh; không đạt thời điểm vàng -> nhường ngay cho Cung/Pearl/Cobweb!)
        let anchorSpotNow = null;
        if (
          isPlayerTarget &&
          hasAnchorCandidate &&
          dist3D >= 1.8 &&
          dist3D <= 4.6 &&
          bot.entity.onGround &&
          now >= anchorBackoffUntil &&
          now - lastAnchorAt >= (lastPlacedAnchor ? 450 : 900)
        ) {
          const hasExtraShieldBlock = invItems.some((it) => it && it.count > 0 && CHEAP_ANCHOR_SHIELD_BLOCKS.has(it.name));
          anchorSpotNow = findBestAnchorSpot(pos, target, glowstoneCount, {
            hasAnchorItem,
            hasExtraShieldBlock,
            now,
          });
        }
        if (anchorSpotNow) {
          cancelBowCharge(false);
          void tryAnchorPvpAsync(target, now, anchorSpotNow);
        } else {
          // 3e2. Ninja Bridge PvP (CHỈ PvP với người chơi — bỏ qua quét tốn CPU ngay nếu hết sạch block!)
          const hasAnyBridgeBlock = Boolean(
            isPlayerTarget &&
            skillConfig.ninja &&
            dist >= 3.2 &&
            dist <= 24 &&
            now - lastNinjaBridgeAt >= 450 &&
            findEscapePillarBlock(bot)
          );
          const ninjaOpp = hasAnyBridgeBlock
            ? detectPvpNinjaBridgeOpportunity(pos, target)
            : null;
          if (ninjaOpp) {
            cancelBowCharge(false);
            void tryPvpNinjaBridgeAsync(target, ninjaOpp, now);
            return { handledMovement: true, wantMaceSmash: false, wantAxeBreak: false, wantCritJump: false, handUtilityBusy: true };
          }

          // 3e3. ENDER PEARL LEO CAO (CHỈ KHI PvP!): đối thủ đứng trên cao >= 3.8 block -> ném Pearl leo thẳng lên áp sát!
          if (
            isPlayerTarget &&
            skillConfig.pearl &&
            hasPearl &&
            targetDy >= 3.8 &&
            targetDy <= 24.0 &&
            dist >= 2.0 &&
            dist <= 28.0 &&
            now - lastPearlAt >= 4800 &&
            (health > 9.5 || hasOffhandTotem)
          ) {
            cancelBowCharge(false);
            void tryPearlClimbAsync(target, now);
          } else if (
            skillConfig.bow &&
            target.name !== 'enderman' &&
            bowEligibleDist &&
            dist3D <= 32.0 &&
            los &&
            tickRangedBowCombat(target, dist, los, now)
          ) {
            // 3f. Bắn Cung / Nỏ đạn đạo 3D (kể cả khi đối thủ đứng trên cột/đồi cao lệch trục Y!)
            return { handledMovement: true, wantMaceSmash: false, wantAxeBreak: false, wantCritJump: false, handUtilityBusy: true };
          } else if (isPlayerTarget) {
            if (bowChargeState) cancelBowCharge(true);
            // 3g. Thủ thuật khác cho PvP với Người chơi: Pearl áp sát, Đinh ba Loyalty tầm xa (có LOS!), Cobweb khóa chân tầm trung
            if (skillConfig.pearl && hasPearl && dist >= 10.5 && dist <= 25.0 && now - lastPearlAt >= 6000) {
              void tryPearlGapCloseAsync(target, dist, now);
            } else if (los && dist >= 6.5 && dist <= 20.0 && now - lastTridentThrowAt >= 3800) {
              void tryLoyaltyTridentThrowAsync(target, now);
            } else if (skillConfig.cobweb && dist >= 2.8 && dist <= 4.0 && now >= cobwebBackoffUntil && now - lastCobwebAt >= 7500) {
              void tryCobwebTrapAsync(target, dist, now);
            }
          } else if (bowChargeState) {
            cancelBowCharge(true);
          }
        }
      }
    } else if (bowChargeState) {
      cancelBowCharge(false);
    }

    // 4. Nhảy đánh chí mạng (Crit Jump) trong 1v1 PvP:
    // KHÓA KHÔNG NHẢY trong cửa sổ Hit-Crystal/Anchor để giữ chân dán đất giảm 80% sát thương nổ!
    const inBlastWindow =
      now < blastJumpLockUntil ||
      crystalBusy ||
      anchorBusy ||
      crystalShieldActive ||
      Boolean(lastLaunchTarget && lastLaunchTarget.id === target.id && now - lastLaunchTarget.at <= 500 && hasEndCrystal);
    const wantCritJump = Boolean(
      isPlayerTarget &&
      !isPackFight &&
      pvpStyle !== 'crystal' &&
      !inBlastWindow &&
      !bowChargeState &&
      dist >= 1.9 &&
      dist <= 3.0 &&
      health > 11 &&
      bot.entity.onGround &&
      !maceSwapActive &&
      !anyHandTrickBusy
    );

    return {
      handledMovement: false,
      wantMaceSmash: false,
      wantAxeBreak: false,
      wantCritJump,
      handUtilityBusy: isHandUtilityBusy(),
    };
  }

  /**
   * Ngay khi vừa chém trúng đối thủ bằng kiếm -> ghi nhận cửa sổ Hit-Crystal
   * VÀ tự kích hoạt combo đặt Obsidian + End Crystal + nổ phá Totem sau 55ms khi lực đẩy vừa hất chân đối thủ lên!
   */
  function onMeleeHitTarget(target, now = Date.now()) {
    if (!target) return;
    lastLaunchTarget = { id: target.id, at: now };

    if (
      skillConfig.crystal &&
      target.type === 'player' &&
      !crystalBusy &&
      !anchorBusy &&
      !clutchBusy &&
      !crystalShieldActive &&
      !ninjaBridgeBusy &&
      !pearlBusy
    ) {
      const hasCrystal = Boolean(findItemByName(bot, 'end_crystal'));
      const minCd = pvpStyle === 'crystal' ? 180 : 235;
      if (hasCrystal && now >= crystalBackoffUntil && now - lastCrystalAt >= minCd) {
        setTimeout(() => {
          if (!isAlive() || isShuttingDown() || !bot.entity?.position || !target?.position) return;
          void tryCrystalPvpAsync(target, Date.now());
        }, 50);
      }
    }
  }

  function onAxeHitTarget(target, now) {
    if (!target) return;
    if (now - lastAxeBreakAt >= 600) {
      lastAxeBreakAt = now;
      if (targetShieldBrokenUntil.size > 24) {
        for (const [k, exp] of targetShieldBrokenUntil.entries()) {
          if (now >= exp) targetShieldBrokenUntil.delete(k);
        }
      }
      targetShieldBrokenUntil.set(target.id, now + 4800);
      log('PVP', `Đã dùng Rìu chặt phá khiên của ${target.username || target.name} — chuyển ngay về vũ khí chính dồn sát thương!`);
      if (typeof equipBestWeapon === 'function') {
        setTimeout(() => {
          if (isAlive() && !isShuttingDown() && !isHandUtilityBusy()) {
            Promise.resolve(equipBestWeapon()).catch(() => {});
          }
        }, 45);
      }
    }
  }

  function reset(opts = {}) {
    fallPeakY = null;
    clutchBusy = false;
    if (!opts?.preserveBucketScoop) {
      pendingBucketScoop = null;
    }
    scaffoldingSneakUntil = 0;
    preArmEquipBusy = false;
    lastPreArmAt = 0;
    mlgBurstCount = 0;
    lastWaterPlaceSent = null;
    mlgPreArmed = false;
    maceSwapActive = false;
    windBounceBusy = false;
    elytraState = null;
    riptideBusy = false;
    pearlBusy = false;
    potionBusy = false;
    fireExtinguishBusy = false;
    cobwebBusy = false;
    cobwebBackoffUntil = 0;
    cobwebEscapeBusy = false;
    boxEscapeBusy = false;
    lastBoxEscapeAt = 0;
    boxWaterClimbUntil = 0;
    boxPillarFailCount = 0;
    ninjaBridgeBusy = false;
    crystalBusy = false;
    crystalFailStreak = 0;
    crystalBackoffUntil = 0;
    anchorBusy = false;
    anchorFailStreak = 0;
    anchorBackoffUntil = 0;
    lastPlacedAnchor = null;
    blastJumpLockUntil = 0;
    lastLaunchTarget = null;
    crystalShieldEntityId = null;
    crystalShieldStareStartAt = 0;
    crystalEvadeState = null;
    crystalShieldIgnoreUntil.clear();
    releaseCrystalShield();
    cancelBowCharge(false);
    targetShieldBrokenUntil.clear();
    invCacheAt = 0;
  }

  function isHandUtilityBusy() {
    const now = Date.now();
    const pos = bot.entity?.position;
    const deferredClimb = Boolean(
      pendingBucketScoop &&
      typeof pendingBucketScoop.minExitY === 'number' &&
      pos &&
      pos.y < pendingBucketScoop.minExitY &&
      now - pendingBucketScoop.placedAt < 4200
    );
    const lowOxygenDefer = Boolean(
      pendingBucketScoop && typeof bot.oxygenLevel === 'number' && bot.oxygenLevel <= 6
    );
    const liveHealth = typeof bot.health === 'number' ? bot.health : 20;
    const hasTotemOffhandNow = bot.inventory?.slots?.[45]?.name === 'totem_of_undying';
    const criticalPvpDefer = Boolean(
      pendingBucketScoop && !hasTotemOffhandNow && liveHealth <= 6.5
    );
    const scoopActive = Boolean(
      pendingBucketScoop &&
      !deferredClimb &&
      !lowOxygenDefer &&
      !criticalPvpDefer &&
      now - pendingBucketScoop.placedAt <= BUCKET_SCOOP_MAX_WINDOW_MS
    );
    return (
      clutchBusy ||
      scoopActive ||
      crystalBusy ||
      anchorBusy ||
      cobwebBusy ||
      cobwebEscapeBusy ||
      boxEscapeBusy ||
      ninjaBridgeBusy ||
      pearlBusy ||
      potionBusy ||
      fireExtinguishBusy ||
      windBounceBusy ||
      riptideBusy ||
      crystalShieldActive ||
      Boolean(crystalEvadeState) ||
      Boolean(bowChargeState) ||
      Boolean(elytraState)
    );
  }

  return {
    tickSafeLanding,
    tickReactiveCrystalShield,
    tickRangedBowCombat,
    cancelBowCharge,
    evaluateAndRunPvpTricks,
    tryEscapeCobwebWithWaterAsync,
    detectEnclosedBoxTrap,
    tickBoxWaterSwimOut,
    tryEscapeBoxTrapAsync,
    tryUsePvpSplashPotionAsync,
    tryExtinguishFireWithWaterAsync,
    getSplashPotionKind,
    detectPvpNinjaBridgeOpportunity,
    tryPvpNinjaBridgeAsync,
    tryPearlEscapeAsync,
    tryPearlClimbAsync,
    tryPearlGapCloseAsync,
    solvePearlThrowBallistic,
    ensureTotemOffhandUrgent,
    onMeleeHitTarget,
    onAxeHitTarget,
    getCurrentFallDistance,
    hasZeroDamageMlgItem: () => hasZeroDamageMlgItem(bot),
    findDangerousCrystalThreat,
    findRangedWeaponAndAmmo,
    computeBallisticAim,
    isCrystalSpaceClearOfEntities,
    findBestCrystalSpot,
    isCrystalBlastSafeForBot,
    isTargetExposedToCrystal,
    tryCrystalPvpAsync,
    findBestAnchorSpot,
    tryAnchorPvpAsync,
    setPvpStyle,
    setPvpSkillFlag,
    getPvpConfig,
    pruneCaches,
    isHandUtilityBusy,
    isBusy: () => isHandUtilityBusy(),
    reset,
  };
}

module.exports = {
  createPvpSkillsController,
  selectBestClutchItem,
  hasZeroDamageMlgItem,
  scanGroundBelow,
  canExecuteMaceSmashNow,
  isTargetBlockingWithShield,
  isPlayerCreativeOrSpectator,
  getItemEnchantLevel,
  MLG_CLUTCH_SPECS,
  ZERO_DAMAGE_GROUND_BLOCKS,
};
