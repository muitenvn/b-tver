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
  const bx = Math.floor(pos.x);
  const bz = Math.floor(pos.z);
  const startY = Math.floor(pos.y - 0.05);
  for (let y = startY; y >= startY - maxDepth; y--) {
    const blk = getBlockSafe(bot, bx, y, bz);
    if (!blk || !blk.name) continue;
    if (ZERO_DAMAGE_GROUND_BLOCKS.has(blk.name)) {
      return {
        block: blk,
        groundTopY: y + 1,
        heightAboveGround: Math.max(0, pos.y - (y + 1)),
        alreadySafe: true,
      };
    }
    if (!isPassableBlock(blk)) {
      return {
        block: blk,
        groundTopY: y + 1,
        heightAboveGround: Math.max(0, pos.y - (y + 1)),
        alreadySafe: false,
      };
    }
  }
  return null;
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
  let blastJumpLockUntil = 0;
  let lastLaunchTarget = null; // { id, at } — đối thủ vừa bị chém/nổ hất tung lên không (cửa sổ Hit-Crystal!)
  let lastAxeBreakAt = 0;
  let lastTotemSwapAt = 0;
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

  const BUCKET_SCOOP_MAX_WINDOW_MS = 4800;
  const BUCKET_SCOOP_MAX_ATTEMPTS = 8;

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
        for (let dx = -3; dx <= 3; dx++) {
          for (let dz = -3; dz <= 3; dz++) {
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
      // Nếu mới đặt/chạm đất < 950ms mà chunk/blockUpdate từ server chưa về -> tiếp tục đợi
      if (now - refTime < 950) return;
      const eyeY = pos.y + (typeof bot.entity?.eyeHeight === 'number' ? bot.entity.eyeHeight : 1.62);
      const distSaved = Math.hypot(scoop.x + 0.5 - pos.x, scoop.y + 0.5 - eyeY, scoop.z + 0.5 - pos.z);
      if (distSaved > 5.8 || now - scoop.placedAt > 2400) {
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

        if (!alreadyPlaced) {
          if (itemName === 'powder_snow_bucket') {
            // Tuyết bột đặt bằng SolidBucketItem.useOn (block_place) — KHÔNG gọi activateItem() ngay sau đó!
            if (groundInfo.block) {
              await placeFaceFastNoHang(groundInfo.block, new Vec3(0, 1, 0), 110, { forceLook: 'ignore' });
            }
          } else {
            // Xô nước: gửi block_place lên mặt trên khối đất đích rồi gửi use_item (activateItem)
            if (groundInfo.block) {
              await placeFaceFastNoHang(groundInfo.block, new Vec3(0, 1, 0), 90, { forceLook: 'ignore' });
            }
            if (bot.heldItem?.name === 'water_bucket' && typeof bot.activateItem === 'function') {
              try {
                bot.activateItem();
                bot.usingHeldItem = false;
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
    const pos = bot.entity.position;
    const feetBlk = getBlockSafe(bot, pos.x, pos.y, pos.z);
    const headBlk = getBlockSafe(bot, pos.x, pos.y + 1, pos.z);
    const inWater = Boolean(bot.entity.isInWater || isWaterBlock(feetBlk));
    const inPowderSnow = Boolean(feetBlk?.name === 'powder_snow' || headBlk?.name === 'powder_snow');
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

    // Bảo vệ chống đuối nước: nếu sắp hết hơi thở thì hủy chờ múc xô để nổi lên thở ngay
    if (pendingBucketScoop && typeof bot.oxygenLevel === 'number' && bot.oxygenLevel <= 6) {
      pendingBucketScoop = null;
    }

    // Xử lý múc lại xô nước/tuyết bột ngay cả khi bot khẽ nảy trong nước hoặc bị đẩy nhẹ (miễn không đang rơi tự do!)
    const canProcessScoopNow =
      Boolean(pendingBucketScoop) &&
      (onGround ||
        inWater ||
        inPowderSnow ||
        (vy > -0.35 && (pendingBucketScoop.landedAt > 0 || now - pendingBucketScoop.placedAt >= 120)));

    if (onGround || inWater || inPowderSnow) {
      fallPeakY = null;
      mlgBurstCount = 0;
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

        if (distToLiquid > 4.0 && distToLiquid <= 5.8 && !clutchBusy) {
          // Nếu bị đánh văng ra mép tầm với -> bước nhẹ lại gần vũng nước để múc lại thay vì bỏ luôn!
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

        const refTime = scoop.landedAt || scoop.placedAt;
        if (distToLiquid > 6.5 && now - refTime >= 400) {
          pendingBucketScoop = null;
          if (typeof equipBestWeapon === 'function') {
            Promise.resolve(equipBestWeapon()).catch(() => {});
          }
          return false;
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
   * Lướt Đinh ba Riptide (trong nước hoặc dưới mưa) để áp sát siêu tốc hoặc phóng lên trời đập Mace!
   */
  async function tryRiptideDashAsync(target, now, launchHighForMace = false) {
    if (riptideBusy || now - lastRiptideAt < 2800) return false;
    const riptide = findRiptideTrident(bot);
    if (!riptide) return false;
    const pos = bot.entity?.position;
    if (!pos) return false;

    const feetBlk = getBlockSafe(bot, pos.x, pos.y, pos.z);
    const inWater = Boolean(bot.entity.isInWater || isWaterBlock(feetBlk));
    const inRain = Boolean(bot.isRaining && isOpenToSky(bot, pos.x, Math.floor(pos.y + 0.15), pos.z, 20));
    if (!inWater && !inRain) return false;

    riptideBusy = true;
    lastRiptideAt = now;
    try {
      await bot.equip(riptide.item, 'hand');
      const dx = target.position.x - pos.x;
      const dy = target.position.y - pos.y;
      const dz = target.position.z - pos.z;
      const horiz = Math.max(0.5, Math.hypot(dx, dz));
      const yaw = Math.atan2(-dx, -dz);
      const pitch = launchHighForMace ? 0.72 : Math.max(-0.4, Math.min(0.45, Math.atan2(dy + 1.5, horiz)));
      setLookTarget(yaw, pitch);
      if (typeof bot.look === 'function') {
        await bot.look(yaw, pitch, true).catch(() => {});
      }
      if (typeof bot.activateItem === 'function') {
        bot.activateItem();
      }
      log('PVP', launchHighForMace ? 'Phóng Riptide lên cao chuẩn bị đập Mace!' : `Lướt Đinh ba Riptide áp sát ${target.username || target.name}!`);
      setTimeout(() => {
        try {
          if (typeof bot.deactivateItem === 'function') bot.deactivateItem();
        } catch {
          // ignore
        }
        riptideBusy = false;
        if (launchHighForMace) {
          const mace = findItemByName(bot, 'mace');
          if (mace && typeof bot.equip === 'function') {
            maceSwapActive = true;
            bot.equip(mace, 'hand').catch(() => {});
          }
        }
      }, 580);
      return true;
    } catch {
      riptideBusy = false;
      return false;
    }
  }

  /**
   * Ném Đinh ba Loyalty tầm xa khi mục tiêu đang chạy trốn (chỉ ném khi có phù phép Loyalty để không mất giáo!).
   */
  async function tryLoyaltyTridentThrowAsync(target, now) {
    if (riptideBusy || now - lastTridentThrowAt < 3800) return false;
    const loy = findLoyaltyTrident(bot);
    if (!loy) return false;
    const pos = bot.entity?.position;
    if (!pos || !target?.position) return false;

    lastTridentThrowAt = now;
    riptideBusy = true;
    try {
      await bot.equip(loy.item, 'hand');
      const dx = target.position.x - pos.x;
      const dy = target.position.y + 1.1 - (pos.y + 1.62);
      const dz = target.position.z - pos.z;
      const horiz = Math.max(0.5, Math.hypot(dx, dz));
      const yaw = Math.atan2(-dx, -dz);
      const pitch = Math.max(-0.7, Math.min(0.65, Math.atan2(dy + horiz * 0.08, horiz)));
      setLookTarget(yaw, pitch);
      if (typeof bot.look === 'function') {
        await bot.look(yaw, pitch, true).catch(() => {});
      }
      if (typeof bot.activateItem === 'function') bot.activateItem();
      setTimeout(() => {
        try {
          if (typeof bot.deactivateItem === 'function') bot.deactivateItem();
        } catch {
          // ignore
        }
        riptideBusy = false;
        if (typeof equipBestWeapon === 'function') {
          Promise.resolve(equipBestWeapon()).catch(() => {});
        }
      }, 620);
      log('PVP', `Ném Đinh ba Loyalty tầm xa vào ${target.username || target.name}!`);
      return true;
    } catch {
      riptideBusy = false;
      return false;
    }
  }

  /**
   * Mô phỏng quỹ đạo vật lý Ender Pearl chuẩn Minecraft Java (v0 = 1.5, drag = 0.99, g = 0.03/tick).
   */
  function simulatePearlArc(startPos, yaw, pitch, maxTicks = 55) {
    let x = startPos.x;
    let y = startPos.y + 1.62;
    let z = startPos.z;
    const cosP = Math.cos(pitch);
    let vx = -Math.sin(yaw) * cosP * 1.5;
    let vy = Math.sin(pitch) * 1.5;
    let vz = -Math.cos(yaw) * cosP * 1.5;

    for (let t = 1; t <= maxTicks; t++) {
      x += vx;
      y += vy;
      z += vz;
      const blk = getBlockSafe(bot, Math.floor(x), Math.floor(y), Math.floor(z));
      if (blk && isSolidBlock(blk)) {
        return { hit: true, hitTick: t, x, y, z, hitBlock: blk };
      }
      vx *= 0.99;
      vy = vy * 0.99 - 0.03;
      vz *= 0.99;
    }
    return { hit: false, hitTick: maxTicks, x, y, z, hitBlock: null };
  }

  /**
   * Giải góc pitch ném Ender Pearl chính xác để đáp tới (targetX, targetY, targetZ) mà không vướng trần/tường trước mặt.
   */
  function solvePearlThrowBallistic(startPos, targetX, targetY, targetZ, opts = {}) {
    if (!startPos) return null;
    const dx = targetX - startPos.x;
    const dz = targetZ - startPos.z;
    const horiz = Math.hypot(dx, dz);
    if (horiz < 1.2) return null;

    const yaw = Math.atan2(-dx, -dz);
    const minPitch = opts.minPitch !== undefined ? opts.minPitch : -0.25;
    const maxPitch = opts.maxPitch !== undefined ? opts.maxPitch : 1.28;
    const minClearTicks = opts.minClearTicks !== undefined ? opts.minClearTicks : 3;
    const maxError = opts.maxError !== undefined ? opts.maxError : 2.6;

    let best = null;
    let bestErr = Infinity;

    for (let pitch = minPitch; pitch <= maxPitch + 1e-6; pitch += 0.04) {
      let x = startPos.x;
      let y = startPos.y + 1.62;
      let z = startPos.z;
      const cosP = Math.cos(pitch);
      let vx = -Math.sin(yaw) * cosP * 1.5;
      let vy = Math.sin(pitch) * 1.5;
      let vz = -Math.cos(yaw) * cosP * 1.5;

      let blockedEarly = false;
      let closestErr = Infinity;
      let closestPos = null;

      for (let t = 1; t <= 60; t++) {
        x += vx;
        y += vy;
        z += vz;
        const err = Math.hypot(x - targetX, y - targetY, z - targetZ);
        if (err < closestErr) {
          closestErr = err;
          closestPos = { x, y, z };
        }
        const blk = getBlockSafe(bot, Math.floor(x), Math.floor(y), Math.floor(z));
        if (blk && isSolidBlock(blk)) {
          if (t < minClearTicks && err > 2.2) {
            blockedEarly = true;
          }
          break;
        }
        vx *= 0.99;
        vy = vy * 0.99 - 0.03;
        vz *= 0.99;
      }

      if (blockedEarly || !closestPos) continue;
      if (closestErr < bestErr) {
        bestErr = closestErr;
        best = { yaw, pitch, error: closestErr, landing: closestPos };
      }
    }

    if (!best || best.error > maxError) return null;
    return best;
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
   * ENDER PEARL 1 — THOÁT NẠN KHẨN CẤP (máu rất thấp / bị dồn góc / rơi lava hoặc vực):
   * - Quét 7 hướng ngược chiều mối nguy để tìm quỹ đạo thoáng trần, đáp xa kẻ địch và tránh lava/vực sâu!
   */
  async function tryPearlEscapeAsync(threatPos, now = Date.now(), opts = {}) {
    if (pearlBusy || clutchBusy || crystalShieldActive || cobwebEscapeBusy || ninjaBridgeBusy) return false;
    const minCd = opts.urgentLavaOrVoid ? 2200 : 4500;
    if (now - lastPearlAt < minCd) return false;
    const pos = bot.entity?.position;
    if (!pos) return false;

    const pearl = findItemByName(bot, 'ender_pearl');
    if (!pearl) return false;

    const health = typeof bot.health === 'number' ? bot.health : 20;
    const hasOffhandTotem = bot.inventory?.slots?.[45]?.name === 'totem_of_undying';
    // Nếu không phải rơi lava/vực mà máu quá thấp (<= 4.5 HP) và không có Totem -> tránh tự chết vì sát thương đáp Pearl!
    if (!opts.urgentLavaOrVoid && !hasOffhandTotem && health <= 4.5) return false;

    let baseAwayYaw = bot.entity ? bot.entity.yaw : 0;
    if (threatPos) {
      const awayX = pos.x - threatPos.x;
      const awayZ = pos.z - threatPos.z;
      if (Math.hypot(awayX, awayZ) > 0.2) {
        baseAwayYaw = Math.atan2(-awayX, -awayZ);
      }
    }

    const yawOffsets = [0, 0.42, -0.42, 0.88, -0.88, 1.35, -1.35];
    const pitchCandidates = [0.42, 0.56, 0.30];
    let bestShot = null;
    let bestScore = -Infinity;

    for (let yi = 0; yi < yawOffsets.length; yi++) {
      const yaw = normAngleLocal(baseAwayYaw + yawOffsets[yi]);
      for (let pi = 0; pi < pitchCandidates.length; pi++) {
        const pitch = pitchCandidates[pi];
        const sim = simulatePearlArc(pos, yaw, pitch, 48);
        // Tránh ném đập thẳng vào tường/cây ngay trước mặt (< 5 tick ~ 7 block)
        if (sim.hit && sim.hitTick < 5) continue;

        // Tránh đáp thẳng vào khối lava
        const hitName = String(sim.hitBlock?.name || '').toLowerCase();
        if (hitName.includes('lava') || hitName === 'magma_block' || hitName === 'cactus') continue;
        const aboveLand = getBlockSafe(bot, Math.floor(sim.x), Math.floor(sim.y) + 1, Math.floor(sim.z));
        const aboveName = String(aboveLand?.name || '').toLowerCase();
        if (aboveName.includes('lava')) continue;

        const flightDist = Math.hypot(sim.x - pos.x, sim.z - pos.z);
        if (flightDist < 7.5) continue;

        const threatDistAfter = threatPos ? Math.hypot(sim.x - threatPos.x, sim.z - threatPos.z) : flightDist;
        const anglePenalty = Math.abs(yawOffsets[yi]) * 3.5;
        const score = threatDistAfter * 1.4 + Math.min(24, flightDist) * 0.6 - anglePenalty + (sim.hit ? 2.0 : 0);

        if (score > bestScore) {
          bestScore = score;
          bestShot = { yaw, pitch, flightDist };
        }
      }
    }

    if (!bestShot) return false;
    const reasonText = opts.reason || (opts.urgentLavaOrVoid ? 'thoát lava/vực sâu' : `máu thấp (${Math.round(health)}/20)`);
    return executePearlThrowAsync(
      bestShot.yaw,
      bestShot.pitch,
      `Ném Ender Pearl thoát nạn (${reasonText}, bay xa ~${bestShot.flightDist.toFixed(0)} block)!`,
      now
    );
  }

  /**
   * ENDER PEARL 2 — LEO TRÈO ĐỊA HÌNH CAO / ÁP SÁT CAO ĐIỂM:
   * - Khi đối thủ đứng trên cao (cao hơn >= 4.8 block, tầm ngang 2.2–28 block) -> tính quỹ đạo đạn đạo chuẩn và ném Pearl leo lên ngay!
   */
  async function tryPearlClimbAsync(target, now = Date.now()) {
    if (pearlBusy || clutchBusy || crystalBusy || anchorBusy || ninjaBridgeBusy || cobwebEscapeBusy || elytraState || riptideBusy || crystalShieldActive) {
      return false;
    }
    if (now - lastPearlAt < 4800 || !target?.position || !bot.entity?.position) return false;

    const pos = bot.entity.position;
    const dy = target.position.y - pos.y;
    const horiz = Math.hypot(target.position.x - pos.x, target.position.z - pos.z);
    if (dy < 4.8 || dy > 24.0 || horiz < 2.2 || horiz > 28.0) return false;

    const health = typeof bot.health === 'number' ? bot.health : 20;
    const hasOffhandTotem = bot.inventory?.slots?.[45]?.name === 'totem_of_undying';
    if (!hasOffhandTotem && health <= 9.5) return false;

    const pearl = findItemByName(bot, 'ender_pearl');
    if (!pearl) return false;

    const solution = solvePearlThrowBallistic(pos, target.position.x, target.position.y + 0.65, target.position.z, {
      minPitch: 0.24,
      maxPitch: 1.32,
      minClearTicks: 3,
      maxError: 2.8,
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
   * ENDER PEARL 3 — ÁP SÁT NHANH ĐỐI THỦ CHẠY XA (11–28 block) có tính đạn đạo & né tường trước mặt.
   */
  async function tryPearlGapCloseAsync(target, dist, now) {
    if (pearlBusy || clutchBusy || crystalBusy || anchorBusy || ninjaBridgeBusy || cobwebEscapeBusy || crystalShieldActive) {
      return false;
    }
    if (now - lastPearlAt < 6000 || dist < 11.5 || dist > 28) return false;
    const health = typeof bot.health === 'number' ? bot.health : 20;
    const hasOffhandTotem = bot.inventory?.slots?.[45]?.name === 'totem_of_undying';
    if (!hasOffhandTotem && health <= 11.5) return false;
    if (!findItemByName(bot, 'ender_pearl') || !bot.entity?.position || !target?.position) return false;

    const pos = bot.entity.position;
    const solution = solvePearlThrowBallistic(pos, target.position.x, target.position.y + 0.5, target.position.z, {
      minPitch: -0.25,
      maxPitch: 0.85,
      minClearTicks: 4,
      maxError: 3.0,
    });
    if (!solution) return false;

    return executePearlThrowAsync(
      solution.yaw,
      solution.pitch,
      `Ném Ender Pearl áp sát nhanh tới ${target.username || target.name} (${dist.toFixed(1)} block)!`,
      now
    );
  }

  /**
   * Đặt mạng nhện khóa chân đối thủ PvP ở cự ly trung bình (2.8–4.0 block, KHÔNG phá nhịp khi đang chém giáp lá cà sát mặt!).
   */
  async function tryCobwebTrapAsync(target, dist, now) {
    if (cobwebBusy || crystalBusy || clutchBusy || elytraState || riptideBusy) return false;
    if (now < cobwebBackoffUntil || now - lastCobwebAt < 7500 || dist < 2.8 || dist > 4.0) return false;
    const items = typeof bot.inventory?.items === 'function' ? bot.inventory.items() : [];
    const cobweb = items.find((it) => it && it.name === 'cobweb');
    if (!cobweb) return false;
    const hasWater = Boolean(findItemByName(bot, 'water_bucket') || findItemByName(bot, 'powder_snow_bucket'));
    if (!hasWater && (cobweb.count || 1) < 2) return false;

    const tx = Math.floor(target.position.x);
    const ty = Math.floor(target.position.y);
    const tz = Math.floor(target.position.z);
    const feetAtTarget = getBlockSafe(bot, tx, ty, tz);
    if (feetAtTarget && !isPassableBlock(feetAtTarget)) return false;
    const belowTarget = getBlockSafe(bot, tx, ty - 1, tz);
    if (!belowTarget || !isSolidBlock(belowTarget)) return false;

    cobwebBusy = true;
    lastCobwebAt = now;
    try {
      await bot.equip(cobweb, 'hand');
      const ok = await placeFaceFastNoHang(belowTarget, new Vec3(0, 1, 0), 160);
      if (ok) {
        log('PVP', `Đặt mạng nhện khóa chân ${target.username || target.name}!`);
      } else {
        cobwebBackoffUntil = Date.now() + 9000;
      }
      return ok;
    } catch {
      cobwebBackoffUntil = Date.now() + 9000;
      return false;
    } finally {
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
        const wx = webBlk.position.x;
        const wy = webBlk.position.y;
        const wz = webBlk.position.z;
        const support = findSupportFaceForCell(wx, wy, wz);

        if (typeof bot.equip === 'function' && bot.heldItem?.name !== 'water_bucket') {
          await bot.equip(waterBucket, 'hand');
        }

        const livePos = bot.entity?.position || pos;
        const aimX = support ? support.refBlock.position.x + 0.5 + support.face.x * 0.5 : wx + 0.5;
        const aimY = support ? support.refBlock.position.y + 0.5 + support.face.y * 0.5 : wy + 0.1;
        const aimZ = support ? support.refBlock.position.z + 0.5 + support.face.z * 0.5 : wz + 0.5;
        const dx = aimX - livePos.x;
        const dy = aimY - (livePos.y + 1.62);
        const dz = aimZ - livePos.z;
        const horiz = Math.hypot(dx, dz);
        const yaw = horiz < 0.08 && bot.entity ? bot.entity.yaw : Math.atan2(-dx, -dz);
        const pitch = horiz < 0.08 ? -Math.PI / 2 : Math.max(-Math.PI / 2, Math.min(Math.PI / 2, Math.atan2(dy, horiz)));

        setLookTarget(yaw, pitch);
        if (typeof bot.look === 'function') {
          await bot.look(yaw, pitch, true).catch(() => {});
        }
        flushServerLookPacket(yaw, pitch);
        await waitOnePhysicsTick(60);
        flushServerLookPacket(yaw, pitch);

        const placedViaFace = support
          ? await placeFaceFastNoHang(support.refBlock, support.face, 140, { forceLook: 'ignore' })
          : false;
        if ((!placedViaFace || bot.heldItem?.name === 'water_bucket') && typeof bot.activateItem === 'function') {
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

      // Dự phòng không có xô nước (hoặc ở Nether): ưu tiên Kiếm trước (phá nhanh 15x, giữ sẵn vũ khí PvP), rồi mới tới Kéo!
      // Dùng digBlockReliably để giữ chặt liên tục tới khi vỡ hẳn (tính cả hệ số chậm x5 khi đang lơ lửng trong mạng nhện),
      // tuyệt đối KHÔNG ngắt ngang ở 750ms rồi đổi tay làm reset tiến trình đập!
      const items = typeof bot.inventory?.items === 'function' ? bot.inventory.items() : [];
      const sword =
        (bot.heldItem?.name?.endsWith('_sword') ? bot.heldItem : null) ||
        items.find((it) => it && it.name && it.name.endsWith('_sword'));
      const shears = items.find((it) => it && it.name === 'shears');
      const cutter = sword || shears;
      if (cutter && typeof bot.equip === 'function' && bot.heldItem?.name !== cutter.name) {
        await bot.equip(cutter, 'hand').catch(() => {});
      }
      const digRes = await digBlockReliably(bot, webBlk, {
        isAlive,
        isShuttingDown,
        getBlockSafe,
        isPassableBlock,
        setManualLookLock,
        hardMaxMs: 6500,
        maxAttempts: 2,
      });
      if (digRes.broken) {
        log('PVP', `Dính mạng nhện (không có xô nước) — đã phá sạch bằng ${cutter ? cutter.name : 'tay'}!`);
        return true;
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
   * KỸ NĂNG PvP CƠ BẢN 2: Đặt block Ninja Bridge THỰC CHIẾN trên server Java:
   * - ĐỨNG lùi nhanh bên trong khối tựa → NGỒI (sneak) chồm hẳn ra mép ngoài khối tựa để mặt bên lộ hoàn toàn trước tầm nhìn
   *   (tránh bị mặt trên khối che khuất khiến Paper/Spigot từ chối đặt!) → đồng bộ physicsTick → đặt khối
   *   → CHỜ XÁC NHẬN khối đã đặc thật sự rồi mới ĐỨNG DẬY (không bao giờ thả Shift rơi xuống vực!) → lặp liên tục.
   * - Theo dõi trực tiếp tọa độ khối tựa (anchorX, anchorZ) thay vì Math.floor(pos) để không bị ngắt khi người chồm qua ranh giới khối.
   * - CHỈ áp dụng cho PvP với người chơi.
   */
  async function tryPvpNinjaBridgeAsync(target, opp, now = Date.now()) {
    if (ninjaBridgeBusy || clutchBusy || crystalBusy || anchorBusy || cobwebEscapeBusy || crystalShieldActive || pearlBusy) {
      return false;
    }
    if (!opp || !target?.position || now - lastNinjaBridgeAt < 450) return false;

    ninjaBridgeBusy = true;
    lastNinjaBridgeAt = now;
    const { dirX, dirZ, floorY } = opp;
    const faceVec = new Vec3(dirX, 0, dirZ);
    // Quay lưng về hướng bắc cầu: trong Mineflayer hướng đi lùi là (+sin(yaw), +cos(yaw)) == (dirX, dirZ)
    const backYaw = normalizeAngle(Math.atan2(dirX, dirZ));
    const approachPitch = -1.34;
    let anchorX = opp.startBx;
    let anchorZ = opp.startBz;
    let placedCount = 0;

    async function waitSolidConfirm(bx, by, bz, maxMs = 180) {
      const start = Date.now();
      while (Date.now() - start <= maxMs) {
        const blk = getBlockSafe(bot, bx, by, bz);
        if (blk && isSolidBlock(blk)) return true;
        await new Promise((r) => setTimeout(r, 25));
      }
      return false;
    }

    try {
      if (typeof setManualLookLock === 'function') setManualLookLock(true);

      const maxSteps = 6;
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
          await waitOnePhysicsTick(55);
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

        // Kiểm tra vẫn còn là khe hở (nếu phía trước là nền liền kề thì dừng bắc cầu để chạy bình thường)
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

        // Xoay lưng thẳng trục bắc cầu
        setLookTarget(backYaw, approachPitch);
        if (typeof bot.look === 'function') {
          await bot.look(backYaw, approachPitch, true).catch(() => {});
        }

        // Tọa độ đường mép trước của khối tựa (edgeCoord) và vị trí chồm mép khi ngồi (overhang)
        const anchorCenter = dirX !== 0 ? anchorX + 0.5 : anchorZ + 0.5;
        const edgeCoord = anchorCenter + (dirX !== 0 ? dirX : dirZ) * 0.5;
        const dirSign = dirX !== 0 ? dirX : dirZ;

        // Căn nhẹ trục ngang nếu lệch tâm > 0.24 block để không trượt ngang khỏi cầu 1 block
        const lateralDelta = dirX !== 0 ? (anchorZ + 0.5 - pos.z) : (anchorX + 0.5 - pos.x);
        if (Math.abs(lateralDelta) > 0.24) {
          // Với backYaw, vector phải của bot là (-cos(backYaw), +sin(backYaw))
          const rightX = -Math.cos(backYaw);
          const rightZ = Math.sin(backYaw);
          const projRight = (dirX !== 0 ? 0 : lateralDelta) * rightX + (dirX !== 0 ? lateralDelta : 0) * rightZ;
          bot.setControlState('sneak', true);
          bot.setControlState('right', projRight > 0);
          bot.setControlState('left', projRight < 0);
          await new Promise((r) => setTimeout(r, 70));
          bot.setControlState('right', false);
          bot.setControlState('left', false);
        }

        // PHA 1 — ĐỨNG (sneak = false): lùi nhanh trong vùng an toàn của khối tựa (dừng trước mép 0.22 block)
        bot.setControlState('forward', false);
        bot.setControlState('sprint', false);
        bot.setControlState('jump', false);
        bot.setControlState('left', false);
        bot.setControlState('right', false);

        const curCoord1 = dirX !== 0 ? bot.entity.position.x : bot.entity.position.z;
        const distToEdge1 = (edgeCoord - curCoord1) * dirSign;
        if (distToEdge1 > 0.24) {
          bot.setControlState('sneak', false);
          bot.setControlState('back', true);
          const standStart = Date.now();
          while (Date.now() - standStart < 260) {
            if (!isAlive() || isShuttingDown() || !bot.entity?.position || !bot.entity.onGround) break;
            const c = dirX !== 0 ? bot.entity.position.x : bot.entity.position.z;
            if ((edgeCoord - c) * dirSign <= 0.24) break;
            await new Promise((r) => setTimeout(r, 20));
          }
        }

        // PHA 2 — NGỒI (sneak = true): tiếp tục lùi trong tư thế ngồi để CHỒM HẲN RA MÉP NGOÀI (overhang >= 0.14 block)
        // Khi tâm người vượt qua edgeCoord >= 0.14, tầm mắt lộ hoàn toàn mặt bên của khối tựa -> server chấp nhận đặt 100%!
        bot.setControlState('sneak', true);
        bot.setControlState('back', true);
        let prevEdgeCoord = dirX !== 0 ? bot.entity.position.x : bot.entity.position.z;
        let stagnantTicks = 0;
        const sneakStart = Date.now();
        while (Date.now() - sneakStart < 420) {
          if (!isAlive() || isShuttingDown() || !bot.entity?.position || !bot.entity.onGround) break;
          await new Promise((r) => setTimeout(r, 25));
          const c = dirX !== 0 ? bot.entity.position.x : bot.entity.position.z;
          const overhang = (c - edgeCoord) * dirSign;
          if (overhang >= 0.16) break;
          if (Math.abs(c - prevEdgeCoord) < 0.008 && overhang >= 0.04) {
            stagnantTicks++;
            if (stagnantTicks >= 2) break; // Đã chạm kịch giới hạn sneak edge của Minecraft!
          } else {
            stagnantTicks = 0;
          }
          prevEdgeCoord = c;
        }
        bot.setControlState('back', false);
        // GIỮ NGUYÊN sneak = true trong suốt lúc ngắm, đặt và chờ xác nhận!
        await waitOnePhysicsTick(60);

        if (!isAlive() || isShuttingDown() || !bot.entity?.position || !bot.entity.onGround) break;

        // Ngắm chính xác vào tâm mặt bên của khối tựa từ chiều cao mắt khi ngồi (y + 1.27)
        const livePos = bot.entity.position;
        const faceX = anchorX + 0.5 + dirX * 0.5;
        const faceY = floorY + 0.5;
        const faceZ = anchorZ + 0.5 + dirZ * 0.5;
        const fdx = faceX - livePos.x;
        const fdy = faceY - (livePos.y + 1.27);
        const fdz = faceZ - livePos.z;
        const fHoriz = Math.max(0.06, Math.hypot(fdx, fdz));
        const fYaw = Math.atan2(-fdx, -fdz);
        const fPitch = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, Math.atan2(fdy, fHoriz)));
        setLookTarget(fYaw, fPitch);
        if (typeof bot.look === 'function') {
          await bot.look(fYaw, fPitch, true).catch(() => {});
        }
        flushServerLookPacket(fYaw, fPitch);
        await waitOnePhysicsTick(60);
        flushServerLookPacket(fYaw, fPitch);

        // Đảm bảo vẫn đang cầm đúng block trước khi gửi gói đặt (không bị bất kỳ luồng nào cướp tay)
        const freshBlock = findPlaceableBlock(bot, { allowGravity: false });
        if (!freshBlock) break;
        if (typeof bot.equip === 'function' && bot.heldItem?.name !== freshBlock.name) {
          await bot.equip(freshBlock, 'hand');
          await waitOnePhysicsTick(55);
        }

        // Đặt block vào mặt bên khối tựa + chờ server xác nhận thực sự đã đặc!
        await placeFaceFastNoHang(anchorBlk, faceVec, 180, { forceLook: 'ignore' });
        let confirmed = await waitSolidConfirm(nextX, floorY, nextZ, 120);
        if (!confirmed && isAlive() && !isShuttingDown()) {
          // Thử đặt bồi 1 nhịp (hữu ích khi ping cao hoặc server vừa nhận gói look)
          await placeFaceFastNoHang(anchorBlk, faceVec, 160, { forceLook: 'ignore' });
          confirmed = await waitSolidConfirm(nextX, floorY, nextZ, 150);
        }

        if (!confirmed) {
          // Chưa đặt được -> KHÔNG thả Shift kẻo rơi! Lùi nhẹ về trong khối tựa rồi dừng an toàn
          bot.setControlState('forward', true);
          await new Promise((r) => setTimeout(r, 110));
          bot.setControlState('forward', false);
          break;
        }

        placedCount++;
        anchorX = nextX;
        anchorZ = nextZ;

        // PHA 3 — ĐỨNG DẬY NGAY LẬP TỨC (sneak = false) sau khi khối mới đã chắc chắn tồn tại & lùi nhanh sang khối mới!
        bot.setControlState('sneak', false);
        setLookTarget(backYaw, approachPitch);
        if (typeof bot.look === 'function') {
          await bot.look(backYaw, approachPitch, true).catch(() => {});
        }
        bot.setControlState('back', true);
        const newCenter = dirX !== 0 ? anchorX + 0.5 : anchorZ + 0.5;
        const stepStart = Date.now();
        while (Date.now() - stepStart < 230) {
          if (!isAlive() || isShuttingDown() || !bot.entity?.position || !bot.entity.onGround) break;
          const c = dirX !== 0 ? bot.entity.position.x : bot.entity.position.z;
          if ((c - newCenter) * dirSign >= -0.05) break;
          await new Promise((r) => setTimeout(r, 20));
        }
        bot.setControlState('back', false);
      }

      if (placedCount > 0) {
        log('PVP', `Ninja Bridge PvP (đứng → ngồi chồm mép → đặt → đứng): vừa bắc chuẩn ${placedCount} block áp sát đối thủ!`);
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
      return { item: bow, kind: 'bow', chargeMs: 960 };
    }
    const crossbow = all.find((it) => it && it.name === 'crossbow');
    if (crossbow && (hasArrow || hasFirework)) {
      const quickCharge = getItemEnchantLevel(crossbow, 'quick_charge');
      const chargeMs = Math.max(550, 1250 - quickCharge * 250);
      return { item: crossbow, kind: 'crossbow', chargeMs };
    }
    return null;
  }

  /**
   * Tính góc ngắm bắn cung có bù trọng lực đường đạn & đón đầu tốc độ di chuyển của mục tiêu.
   */
  function computeBallisticAim(pos, target, dist) {
    const tPos = target.position;
    const tvx = typeof target.velocity?.x === 'number' ? target.velocity.x : 0;
    const tvy = typeof target.velocity?.y === 'number' ? target.velocity.y : 0;
    const tvz = typeof target.velocity?.z === 'number' ? target.velocity.z : 0;
    const flightTicks = Math.min(20, dist / 2.65);
    const leadX = tPos.x + tvx * flightTicks * 0.65;
    const leadY = tPos.y + 1.15 + tvy * flightTicks * 0.35;
    const leadZ = tPos.z + tvz * flightTicks * 0.65;

    const dx = leadX - pos.x;
    const dy = leadY - (pos.y + 1.62);
    const dz = leadZ - pos.z;
    const horiz = Math.max(0.25, Math.hypot(dx, dz));
    const yaw = Math.atan2(-dx, -dz);
    // Bù rơi trọng lực của mũi tên theo khoảng cách ngang
    const gravityBoost = Math.min(0.42, horiz * horiz * 0.00068 + horiz * 0.0095);
    const pitch = Math.max(-1.25, Math.min(1.25, Math.atan2(dy, horiz) + gravityBoost));
    return { yaw, pitch };
  }

  function cancelBowCharge(restoreSword = true) {
    if (!bowChargeState) return;
    bowChargeState = null;
    try {
      if (typeof bot.deactivateItem === 'function') {
        bot.deactivateItem();
      }
    } catch {
      // ignore
    }
    if (restoreSword && typeof equipBestWeapon === 'function') {
      Promise.resolve(equipBestWeapon()).catch(() => {});
    }
  }

  /**
   * Bắn cung / nỏ thông minh ở tầm trung-xa (6.2–26 block có tầm nhìn rõ):
   * - Tự kéo cung đủ lực chí mạng (~960ms) kèm ngắm đón hướng + bù trọng lực rồi thả tên!
   * - Tự hủy NGAY LẬP TỨC và rút kiếm nếu mục tiêu áp sát <= 5.2 block hoặc khuất tầm nhìn!
   */
  function tickRangedBowCombat(target, dist, los, now = Date.now()) {
    if (!target?.position || !bot.entity?.position) {
      cancelBowCharge(true);
      return false;
    }

    // Nếu đang kéo cung mà đối thủ lao vào cận chiến <= 5.2 block hoặc mất tầm nhìn -> HỦY NGAY đổi Kiếm!
    if (bowChargeState) {
      if (!los || dist <= 5.2 || dist > 28 || crystalShieldActive || clutchBusy || crystalBusy || anchorBusy) {
        cancelBowCharge(true);
        return false;
      }
      const aimB = computeBallisticAim(bot.entity.position, target, dist);
      setLookTarget(aimB.yaw, aimB.pitch);
      if (typeof bot.look === 'function') {
        bot.look(aimB.yaw, aimB.pitch, true).catch(() => {});
      }
      if (now - bowChargeState.startedAt >= bowChargeState.chargeMs) {
        try {
          if (typeof bot.deactivateItem === 'function') {
            bot.deactivateItem();
          }
          // Với Nỏ (crossbow): thả lần 1 để nạp xong, kích hoạt lần 2 để bắn!
          if (bowChargeState.kind === 'crossbow' && typeof bot.activateItem === 'function') {
            bot.activateItem();
          }
        } catch {
          // ignore
        }
        lastBowShotAt = now;
        log('PVP', `Bắn ${bowChargeState.kind === 'crossbow' ? 'Nỏ' : 'Cung'} đón hướng vào ${target.username || target.name} (cách ${dist.toFixed(1)} block)!`);
        bowChargeState = null;
      }
      return true;
    }

    if (!los || dist < 6.2 || dist > 26 || bowEquipBusy || crystalShieldActive) return false;
    if (now - lastBowShotAt < 450) return false;

    const ranged = findRangedWeaponAndAmmo();
    if (!ranged || typeof bot.equip !== 'function') return false;

    bowEquipBusy = true;
    const aimB = computeBallisticAim(bot.entity.position, target, dist);
    setLookTarget(aimB.yaw, aimB.pitch);
    Promise.resolve(bot.heldItem?.name === ranged.item.name ? null : bot.equip(ranged.item, 'hand'))
      .then(() => {
        if (!isAlive() || isShuttingDown() || !bot.entity?.position) return;
        const curDist = Math.hypot(target.position.x - bot.entity.position.x, target.position.z - bot.entity.position.z);
        if (curDist <= 5.2) return;
        if (typeof bot.activateItem === 'function') {
          bot.activateItem();
        }
        bowChargeState = {
          kind: ranged.kind,
          weaponName: ranged.item.name,
          startedAt: Date.now(),
          chargeMs: ranged.chargeMs,
          targetId: target.id,
        };
      })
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

  /**
   * Tìm vị trí tối ưu đặt & kích nổ Mỏ neo hồi sinh (Respawn Anchor) an toàn tự thân:
   * - Đánh mạnh ngay cả trên mặt đất phẳng hoặc khi đối thủ núp hố (không cần chờ đối thủ nhảy!).
   * - BẮT BUỘC có khối che chân sẵn HOẶC đặt được 1 khối Glowstone che chân giữa bot và Mỏ neo HOẶC bot đứng xa >= 4.05 block!
   */
  function findBestAnchorSpot(pos, target, glowstoneCount) {
    if (!pos || !target?.position || !isAnchorExplosiveDimension()) return null;
    if (bot.entity && bot.entity.onGround === false) return null;

    const tx = Math.floor(target.position.x);
    const ty = Math.floor(target.position.y);
    const tz = Math.floor(target.position.z);

    let bestSpot = null;
    let bestScore = -Infinity;

    for (let dy = 0; dy <= 1; dy++) {
      const ay = ty + dy;
      for (let dx = -2; dx <= 2; dx++) {
        for (let dz = -2; dz <= 2; dz++) {
          const ax = tx + dx;
          const az = tz + dz;
          const cx = ax + 0.5;
          const cy = ay + 0.5;
          const cz = az + 0.5;

          const distBotEye = Math.hypot(cx - pos.x, cy - (pos.y + 1.62), cz - pos.z);
          if (distBotEye > 4.35) continue;

          const distBotFeet = Math.hypot(cx - pos.x, cy - pos.y, cz - pos.z);
          if (distBotFeet < 2.15) continue;

          const distTarget = Math.hypot(cx - target.position.x, cy - target.position.y, cz - target.position.z);
          if (distTarget < 0.85 || distTarget > 3.15) continue;

          const horizTarget = Math.hypot(cx - target.position.x, cz - target.position.z);
          if (horizTarget < 0.85 && Math.abs(ay - target.position.y) < 1.8) continue;
          const horizBot = Math.hypot(cx - pos.x, cz - pos.z);
          if (horizBot < 1.15 && Math.abs(ay - pos.y) < 1.8) continue;

          const curBlk = getBlockSafe(bot, ax, ay, az);
          if (!curBlk) continue;
          const isExistingAnchor = curBlk.name === 'respawn_anchor';
          let sup = null;
          if (!isExistingAnchor) {
            if (!isPassableBlock(curBlk)) continue;
            sup = findSolidNeighborSupport(ax, ay, az);
            if (!sup) continue;
          }

          // Kiểm tra điều kiện tự bảo vệ chân (cấm tuyệt đối nổ trần ở tầm gần làm vỡ Totem mình!)
          const hasCover = hasCoverBetweenFeetAndBlock(pos, ax, ay, az) || pos.y <= ay - 0.85;
          let shieldSpot = null;
          if (!hasCover && distBotFeet < 4.05) {
            // Cần ít nhất 2 Glowstone (1 nạp Mỏ neo + 1 đặt che chân trước mặt mình!)
            if (glowstoneCount < 2) continue;
            shieldSpot = findSelfShieldSpotForAnchor(pos, ax, ay, az, target);
            if (!shieldSpot) continue;
          }

          const score =
            (isExistingAnchor ? 6.0 : 0) +
            (hasCover ? 5.5 : shieldSpot ? 4.2 : 2.5) +
            (3.4 - distTarget) * 3.0 +
            (dy === 0 ? 2.0 : 0) -
            Math.max(0, 2.5 - horizBot) * 2.0;

          if (score > bestScore) {
            bestScore = score;
            bestSpot = {
              x: ax,
              y: ay,
              z: az,
              isExistingAnchor,
              supportBlk: sup ? sup.supportBlk : null,
              supportFace: sup ? sup.supportFace : null,
              hasCover,
              shieldSpot,
              distTarget,
              distBotFeet,
            };
          }
        }
      }
    }

    return bestSpot;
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
   * Thực thi combo Mỏ neo hồi sinh (Respawn Anchor + Glowstone + tự đặt khối che chân) chuẩn cao thủ!
   * 4 bước siêu tốc (< 240ms):
   *   1. Đặt Mỏ neo hồi sinh sát đối thủ
   *   2. Nạp 1 cục Đá phát sáng (Glowstone)
   *   3. Đặt 1 cục Đá phát sáng ngay trước chân bot (che chân giảm ~80% sát thương nổ!)
   *   4. Đổi tay về Kiếm (KHÔNG cầm Glowstone!) -> bấm kích nổ Mỏ neo!
   */
  async function tryAnchorPvpAsync(target, now) {
    // Anchor PvP CHỈ dành cho giao tranh với Người chơi (tuyệt đối không dùng cho quái!)
    if (!target || target.type !== 'player') return false;
    if (anchorBusy || crystalBusy || cobwebBusy || clutchBusy || elytraState || riptideBusy || windBounceBusy) return false;
    if (now < anchorBackoffUntil || now - lastAnchorAt < 1100) return false;
    if (!isAnchorExplosiveDimension()) return false;

    const pos = bot.entity?.position;
    if (!pos || !target?.position) return false;

    const health = typeof bot.health === 'number' ? bot.health : 20;
    const hasTotem =
      bot.inventory?.slots?.[45]?.name === 'totem_of_undying' ||
      Boolean(findItemByName(bot, 'totem_of_undying'));
    if (!hasTotem && health < 13) return false;

    const anchorItem = findItemByName(bot, 'respawn_anchor');
    const glowstoneItems = (typeof bot.inventory?.items === 'function' ? bot.inventory.items() : []).filter(
      (it) => it && it.name === 'glowstone'
    );
    const glowstoneCount = glowstoneItems.reduce((sum, it) => sum + (it.count || 1), 0);
    if (!anchorItem || glowstoneCount < 1) return false;

    const spot = findBestAnchorSpot(pos, target, glowstoneCount);
    if (!spot) return false;

    anchorBusy = true;
    lastAnchorAt = now;
    blastJumpLockUntil = now + 750;
    let detonated = false;
    try {
      if (typeof setManualLookLock === 'function') setManualLookLock(true);
      ensureTotemOffhandUrgent(now);

      // Bước 1: Đặt Mỏ neo hồi sinh
      if (!spot.isExistingAnchor) {
        await bot.equip(anchorItem, 'hand');
        await waitOnePhysicsTick(50);
        await placeFaceFastNoHang(spot.supportBlk, spot.supportFace, 140);
        await new Promise((r) => setTimeout(r, 65));
      }

      if (!isAlive() || isShuttingDown()) return false;
      const anchorBlk = getBlockSafe(bot, spot.x, spot.y, spot.z);
      if (!anchorBlk || anchorBlk.name !== 'respawn_anchor') {
        anchorFailStreak += 1;
        anchorBackoffUntil = Date.now() + (anchorFailStreak >= 2 ? 10000 : 5000);
        return false;
      }

      // Bước 2: Nạp đúng 1 cục Đá phát sáng (Glowstone) vào Mỏ neo
      const freshGlow = findItemByName(bot, 'glowstone');
      if (!freshGlow) return false;
      await bot.equip(freshGlow, 'hand');
      await waitOnePhysicsTick(50);
      const faceToBot = computeFaceTowardBot(bot.entity.position, spot.x, spot.y, spot.z);
      await placeFaceFastNoHang(anchorBlk, faceToBot, 130);

      // Bước 3: Tự đặt 1 khối Đá phát sáng che chân ngay trước mặt bot (nếu chưa có vật che & bot đứng gần < 4.05 block!)
      let protectedFeet = spot.hasCover || spot.distBotFeet >= 4.05;
      if (!protectedFeet && spot.shieldSpot) {
        const shieldGlow = findItemByName(bot, 'glowstone');
        if (shieldGlow) {
          await placeFaceFastNoHang(spot.shieldSpot.supportBlk, spot.shieldSpot.supportFace, 120);
          await new Promise((r) => setTimeout(r, 50));
          const placedShield = getBlockSafe(bot, spot.shieldSpot.x, spot.shieldSpot.y, spot.shieldSpot.z);
          if (placedShield && isSolidBlock(placedShield)) {
            protectedFeet = true;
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
          anchorBackoffUntil = Date.now() + 4500;
          return false;
        }
      }

      // Bước 4: ĐỔI TAY KHỎI GLOWSTONE (rút Kiếm / bất kỳ món nào khác Glowstone) + chờ 1 tick để server xác nhận slot mới -> bấm kích nổ Mỏ neo!
      if (typeof equipBestWeapon === 'function') {
        await Promise.resolve(equipBestWeapon({ force: true })).catch(() => {});
      }
      if (bot.heldItem?.name === 'glowstone') {
        const nonGlow = (typeof bot.inventory?.items === 'function' ? bot.inventory.items() : []).find(
          (it) => it && it.name !== 'glowstone' && it.name !== 'respawn_anchor'
        );
        if (nonGlow && typeof bot.equip === 'function') {
          await bot.equip(nonGlow, 'hand').catch(() => {});
        }
      }
      if (bot.heldItem?.name === 'glowstone') {
        // Không thể đổi khỏi glowstone -> bấm sẽ chỉ nạp thêm chứ không nổ
        return false;
      }
      await waitOnePhysicsTick(55);

      const liveAnchor = getBlockSafe(bot, spot.x, spot.y, spot.z);
      if (!liveAnchor || liveAnchor.name !== 'respawn_anchor') {
        return false;
      }
      const detonateFace = computeFaceTowardBot(bot.entity.position, spot.x, spot.y, spot.z);
      const detOk = await placeFaceFastNoHang(liveAnchor, detonateFace, 130);
      if (detOk) {
        detonated = true;
        anchorFailStreak = 0;
        lastLaunchTarget = { id: target.id, at: Date.now() };
        log(
          'PVP',
          `Anchor PvP: nạp Glowstone + ${spot.shieldSpot ? 'đặt khối che chân + ' : ''}kích nổ Mỏ neo tại (${spot.x}, ${spot.y}, ${spot.z}) vào ${target.username || target.name}!`
        );
      } else {
        anchorFailStreak += 1;
        anchorBackoffUntil = Date.now() + (anchorFailStreak >= 2 ? 10000 : 5000);
      }
      return detonated;
    } catch {
      anchorFailStreak += 1;
      anchorBackoffUntil = Date.now() + (anchorFailStreak >= 2 ? 10000 : 5000);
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

    // 0b. KỸ NĂNG PvP: Đang thực hiện thoát mạng nhện, Ninja Bridge hoặc ném Pearl -> giữ độc quyền di chuyển & tay cầm!
    if (cobwebEscapeBusy || ninjaBridgeBusy || pearlBusy) {
      cancelBowCharge(false);
      return { handledMovement: cobwebEscapeBusy || ninjaBridgeBusy, wantMaceSmash: false, wantAxeBreak: false, wantCritJump: false, handUtilityBusy: true };
    }

    const pos = bot.entity.position;
    const health = typeof bot.health === 'number' ? bot.health : 20;
    const hasOffhandTotem = bot.inventory?.slots?.[45]?.name === 'totem_of_undying';
    const invItems = getInvItemsCached(now);
    const hasPearl = Boolean(findItemInCachedList(invItems, 'ender_pearl'));

    // 0c. KỸ NĂNG PvP CƠ BẢN 1 (CHỈ PvP): Dính mạng nhện -> xả xô nước rửa trôi ngay (và tự múc lại xô)!
    if (
      isPlayerTarget &&
      skillConfig.cobweb &&
      !clutchBusy &&
      !crystalShieldActive &&
      now - lastCobwebEscapeAt >= 650 &&
      findTrappingCobweb(pos)
    ) {
      cancelBowCharge(false);
      void tryEscapeCobwebWithWaterAsync(now);
      return { handledMovement: true, wantMaceSmash: false, wantAxeBreak: false, wantCritJump: false, handUtilityBusy: true };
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

    // 2. PHÁ KHIÊN ĐỐI THỦ BẰNG RÌU (Shield Breaker): Khi người chơi đang giơ khiên -> rút Rìu chặt vỡ 5s rồi đổi Kiếm!
    const shieldBrokenEnd = targetShieldBrokenUntil.get(target.id) || 0;
    if (isPlayerTarget && dist <= 3.6 && now >= shieldBrokenEnd && isTargetBlockingWithShield(target)) {
      cancelBowCharge(false);
      const axe = findBestAxeInInventory(bot);
      if (axe) {
        if (bot.heldItem?.name !== axe.name && typeof bot.equip === 'function') {
          bot.equip(axe, 'hand').catch(() => {});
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
      windBounceBusy ||
      riptideBusy ||
      crystalShieldActive;
    const openSkyHere = isOpenToSky(bot, pos.x, Math.floor(pos.y + 0.15), pos.z, 18);

    const hasEndCrystal = skillConfig.crystal && Boolean(findItemInCachedList(invItems, 'end_crystal'));
    const hasObsidian = skillConfig.crystal && Boolean(findItemInCachedList(invItems, 'obsidian'));
    const hasAnchorAndGlow =
      skillConfig.crystal &&
      isAnchorExplosiveDimension() &&
      Boolean(findItemInCachedList(invItems, 'respawn_anchor')) &&
      Boolean(findItemInCachedList(invItems, 'glowstone'));
    const crystalMinCd = pvpStyle === 'crystal' ? 210 : 260;
    const targetDy = target.position.y - pos.y;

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
      } else if (
        // 3e. Respawn Anchor + Glowstone + Self-Shield Block
        isPlayerTarget &&
        skillConfig.crystal &&
        dist >= 2.2 &&
        dist <= 4.3 &&
        bot.entity.onGround &&
        now >= anchorBackoffUntil &&
        now - lastAnchorAt >= 1000 &&
        hasAnchorAndGlow
      ) {
        cancelBowCharge(false);
        void tryAnchorPvpAsync(target, now);
      } else {
        // 3e2. Ninja Bridge PvP (CHỈ PvP với người chơi — tính 1 lần duy nhất mỗi tick!)
        const ninjaOpp =
          isPlayerTarget && skillConfig.ninja && dist >= 3.2 && dist <= 24 && now - lastNinjaBridgeAt >= 450
            ? detectPvpNinjaBridgeOpportunity(pos, target)
            : null;
        if (ninjaOpp) {
          cancelBowCharge(false);
          void tryPvpNinjaBridgeAsync(target, ninjaOpp, now);
          return { handledMovement: true, wantMaceSmash: false, wantAxeBreak: false, wantCritJump: false, handUtilityBusy: true };
        }

        // 3e3. ENDER PEARL LEO CAO (CHỈ KHI PvP!): đối thủ đứng trên cao >= 4.8 block -> ném Pearl leo thẳng lên áp sát!
        if (
          isPlayerTarget &&
          skillConfig.pearl &&
          hasPearl &&
          targetDy >= 4.8 &&
          targetDy <= 24.0 &&
          dist >= 2.2 &&
          dist <= 28.0 &&
          now - lastPearlAt >= 4800 &&
          (health > 9.5 || hasOffhandTotem)
        ) {
          cancelBowCharge(false);
          void tryPearlClimbAsync(target, now);
        } else if (
          skillConfig.bow &&
          target.name !== 'enderman' &&
          dist >= (pvpStyle === 'bow' ? 4.8 : 6.2) &&
          dist <= 26.0 &&
          los &&
          tickRangedBowCombat(target, dist, los, now)
        ) {
          // 3f. Bắn Cung / Nỏ tầm trung-xa đón hướng & bù trọng lực
        } else if (isPlayerTarget) {
          if (bowChargeState) cancelBowCharge(true);
          // 3g. Thủ thuật khác cho PvP với Người chơi: Pearl áp sát, Đinh ba Loyalty tầm xa, Cobweb khóa chân tầm trung
          if (skillConfig.pearl && hasPearl && dist >= 11.5 && dist <= 28 && now - lastPearlAt >= 6000) {
            void tryPearlGapCloseAsync(target, dist, now);
          } else if (dist >= 7.5 && dist <= 18 && now - lastTridentThrowAt >= 3800) {
            void tryLoyaltyTridentThrowAsync(target, now);
          } else if (skillConfig.cobweb && dist >= 2.8 && dist <= 4.0 && now >= cobwebBackoffUntil && now - lastCobwebAt >= 7500) {
            void tryCobwebTrapAsync(target, dist, now);
          }
        } else if (bowChargeState) {
          cancelBowCharge(true);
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
      const minCd = pvpStyle === 'crystal' ? 210 : 260;
      if (hasCrystal && now >= crystalBackoffUntil && now - lastCrystalAt >= minCd) {
        setTimeout(() => {
          if (!isAlive() || isShuttingDown() || !bot.entity?.position || !target?.position) return;
          void tryCrystalPvpAsync(target, Date.now());
        }, 55);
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
        }, 70);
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
    mlgPreArmed = false;
    maceSwapActive = false;
    windBounceBusy = false;
    elytraState = null;
    riptideBusy = false;
    pearlBusy = false;
    cobwebBusy = false;
    cobwebBackoffUntil = 0;
    cobwebEscapeBusy = false;
    ninjaBridgeBusy = false;
    crystalBusy = false;
    crystalFailStreak = 0;
    crystalBackoffUntil = 0;
    anchorBusy = false;
    anchorFailStreak = 0;
    anchorBackoffUntil = 0;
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
    const scoopActive = Boolean(pendingBucketScoop && Date.now() - pendingBucketScoop.placedAt <= BUCKET_SCOOP_MAX_WINDOW_MS);
    return (
      clutchBusy ||
      scoopActive ||
      crystalBusy ||
      anchorBusy ||
      cobwebBusy ||
      cobwebEscapeBusy ||
      ninjaBridgeBusy ||
      pearlBusy ||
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
