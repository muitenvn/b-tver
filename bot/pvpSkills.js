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

  const inventoryItems = typeof bot.inventory.items === 'function' ? bot.inventory.items() : [];
  const candidates = [];
  if (bot.heldItem) candidates.push(bot.heldItem);
  for (let i = 0; i < inventoryItems.length; i++) {
    if (inventoryItems[i]) candidates.push(inventoryItems[i]);
  }
  if (candidates.length === 0) return null;

  for (let s = 0; s < MLG_CLUTCH_SPECS.length; s++) {
    const spec = MLG_CLUTCH_SPECS[s];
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
    triggerShortJump,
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
  let lastCobwebAt = 0;
  let cobwebBusy = false;
  let cobwebBackoffUntil = 0;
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
  async function placeFaceFastNoHang(referenceBlock, face, timeoutMs = 200) {
    if (!referenceBlock) return false;
    const faceVec = toVec3(face);
    try {
      if (typeof bot._genericPlace === 'function') {
        await Promise.race([
          bot._genericPlace(referenceBlock, faceVec, { forceLook: true, swingArm: 'right' }),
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

  /**
   * Tự động múc lại nước / tuyết bột sau khi MLG đáp đất an toàn để giữ nguyên xô cho lần sau!
   */
  async function tryScoopPlacedLiquidAsync(now) {
    if (!pendingBucketScoop || clutchBusy) return;
    if (now - pendingBucketScoop.placedAt < 260) return;
    const scoop = pendingBucketScoop;
    if (now - scoop.placedAt > 2600) {
      pendingBucketScoop = null;
      return;
    }
    const emptyBucket = findItemByName(bot, 'bucket');
    if (!emptyBucket) {
      pendingBucketScoop = null;
      return;
    }
    const pos = bot.entity?.position;
    if (!pos) return;
    const dist = Math.hypot(scoop.x + 0.5 - pos.x, scoop.y - pos.y, scoop.z + 0.5 - pos.z);
    if (dist > 4.6) {
      pendingBucketScoop = null;
      return;
    }

    clutchBusy = true;
    pendingBucketScoop = null;
    try {
      await bot.equip(emptyBucket, 'hand');
      const dx = scoop.x + 0.5 - pos.x;
      const dy = scoop.y + 0.25 - (pos.y + 1.62);
      const dz = scoop.z + 0.5 - pos.z;
      const yaw = Math.atan2(-dx, -dz);
      const pitch = Math.atan2(dy, Math.max(0.15, Math.hypot(dx, dz)));
      if (typeof bot.look === 'function') {
        await bot.look(yaw, pitch, true).catch(() => {});
      }
      if (typeof bot.activateItem === 'function') {
        bot.activateItem();
      }
      log('MLG', `Đã múc lại ${scoop.bucketType === 'water_bucket' ? 'nước' : 'tuyết bột'} vào xô sau khi đáp đất an toàn.`);
    } catch {
      // ignore
    } finally {
      clutchBusy = false;
      if (typeof equipBestWeapon === 'function') {
        Promise.resolve(equipBestWeapon()).catch(() => {});
      }
    }
  }

  /**
   * Thực thi MLG đáp đất (xô nước / tuyết bột / slime / mạng nhện / cầu gió / giàn giáo / thang / rơm).
   * - Pha 2 (Burst): với xô nước/tuyết bột, gửi ĐỒNG THỜI _genericPlace vào mặt trên khối đất đích
   *   VÀ activateItem() để chắc chắn đặt nước thành công trên mọi máy chủ MC 1.16–1.21!
   * - Không vội đổi lại kiếm khi vẫn đang lơ lửng trên không để burst có thể bắn lại sau 65ms nếu lag gói tin.
   */
  async function executeMlgClutchAsync(pick, groundInfo, wallInfo) {
    if (clutchBusy || !pick || !groundInfo) return;
    clutchBusy = true;
    lastClutchAt = Date.now();
    try {
      const { item, spec } = pick;
      if (typeof bot.equip === 'function' && bot.heldItem?.name !== item.name) {
        await bot.equip(item, 'hand');
      }

      const lookDownPitch = -Math.PI / 2;
      const aimYaw = bot.entity ? bot.entity.yaw : 0;
      setLookTarget(aimYaw, lookDownPitch);
      if (typeof bot.look === 'function') {
        await bot.look(aimYaw, lookDownPitch, true).catch(() => {});
      }

      if (spec.kind === 'use_down') {
        if (typeof bot.activateItem === 'function') {
          bot.activateItem();
        }
        log('MLG', `Đáp đất bằng ${item.name} (cách đất ${groundInfo.heightAboveGround.toFixed(1)} block) — triệt tiêu sát thương rơi!`);
      } else if (spec.kind === 'bucket') {
        // Gửi ĐỒNG THỜI block_place vào mặt trên của khối đất bên dưới VÀ use_item (activateItem)
        // vì Mineflayer trên MC 1.19–1.21 cần gói block_place lên mặt trên khối đất để xả nước chuẩn xác!
        const placePromise = groundInfo.block
          ? placeFaceFastNoHang(groundInfo.block, new Vec3(0, 1, 0), 110)
          : Promise.resolve(false);
        if (typeof bot.activateItem === 'function') {
          try {
            bot.activateItem();
          } catch {
            // ignore
          }
        }
        await placePromise;

        const landX = groundInfo.block?.position ? Math.floor(groundInfo.block.position.x) : Math.floor(bot.entity.position.x);
        const landZ = groundInfo.block?.position ? Math.floor(groundInfo.block.position.z) : Math.floor(bot.entity.position.z);
        pendingBucketScoop = {
          x: landX,
          y: Math.floor(groundInfo.groundTopY),
          z: landZ,
          bucketType: item.name,
          placedAt: Date.now(),
        };
        if (mlgBurstCount <= 1) {
          log('MLG', `MLG đáp đất 0% sát thương bằng ${item.name} (cách đất ${groundInfo.heightAboveGround.toFixed(1)} block)!`);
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
   * - Pha 2 (Velocity-Adaptive Burst): tính cửa sổ kích hoạt theo tốc độ rơi thực tế (|vy| * 3.8 + 1.85),
   *   bắn burst đặt nước mỗi 65ms cho đến khi chạm nước hoặc chạm đất an toàn!
   */
  function tickSafeLanding(now = Date.now()) {
    if (!isAlive() || isShuttingDown() || !bot.entity?.position) return false;
    const pos = bot.entity.position;
    const feetBlk = getBlockSafe(bot, pos.x, pos.y, pos.z);
    const inWater = Boolean(bot.entity.isInWater || isWaterBlock(feetBlk));
    const onGround = Boolean(bot.entity.onGround);

    if (scaffoldingSneakUntil > 0 && now >= scaffoldingSneakUntil) {
      scaffoldingSneakUntil = 0;
      try {
        bot.setControlState('sneak', false);
      } catch {
        // ignore
      }
    }

    // Nếu vừa hạ cánh an toàn -> reset đỉnh rơi, khôi phục giáp ngực (nếu vừa bay Elytra) & múc lại nước!
    if (onGround || inWater) {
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
      if (pendingBucketScoop && now - pendingBucketScoop.placedAt >= 240) {
        void tryScoopPlacedLiquidAsync(now);
      } else if (mlgPreArmed && !pendingBucketScoop) {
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

    const vy = typeof bot.entity.velocity?.y === 'number' ? bot.entity.velocity.y : 0;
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

    // PHA 2 (VELOCITY-ADAPTIVE BURST): Tính khoảng cách kích hoạt theo tốc độ rơi thực tế
    const absVy = Math.abs(vy);
    const baseTriggerH = pick.spec.triggerHeight || 4.2;
    const dynamicTriggerH = Math.max(baseTriggerH, Math.min(5.4, absVy * 3.8 + 1.85));
    const burstCooldown = pick.spec.kind === 'bucket' ? 65 : 140;

    if (
      !clutchBusy &&
      now - lastClutchAt >= burstCooldown &&
      groundInfo.heightAboveGround <= dynamicTriggerH &&
      groundInfo.heightAboveGround >= 0.1 &&
      mlgBurstCount < 6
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
   * Bọc Totem bất tử vào tay phụ TỨC THÌ nếu tay phụ trống (VD: Totem vừa vỡ trong giao tranh PvP!).
   */
  function ensureTotemOffhandUrgent(now = Date.now()) {
    if (now - lastTotemSwapAt < 350) return false;
    const offhand = bot.inventory?.slots?.[45];
    if (offhand && offhand.name === 'totem_of_undying') return false;
    const spareTotem = findItemByName(bot, 'totem_of_undying');
    if (!spareTotem || typeof bot.equip !== 'function') return false;
    lastTotemSwapAt = now;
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
   * Ném Ender Pearl áp sát đối thủ PvP chạy xa (12–28 block) khi còn đủ máu (> 12 HP).
   */
  async function tryPearlGapCloseAsync(target, dist, now) {
    if (now - lastPearlAt < 6500 || dist < 12 || dist > 28) return false;
    const health = typeof bot.health === 'number' ? bot.health : 20;
    if (health <= 12) return false;
    const pearl = findItemByName(bot, 'ender_pearl');
    if (!pearl) return false;

    lastPearlAt = now;
    try {
      await bot.equip(pearl, 'hand');
      const pos = bot.entity.position;
      const dx = target.position.x - pos.x;
      const dy = target.position.y + 0.8 - (pos.y + 1.62);
      const dz = target.position.z - pos.z;
      const horiz = Math.max(1, Math.hypot(dx, dz));
      const yaw = Math.atan2(-dx, -dz);
      const pitch = Math.max(-0.4, Math.min(0.55, Math.atan2(dy + horiz * 0.14, horiz)));
      setLookTarget(yaw, pitch);
      if (typeof bot.look === 'function') {
        await bot.look(yaw, pitch, true).catch(() => {});
      }
      if (typeof bot.activateItem === 'function') bot.activateItem();
      log('PVP', `Ném Ender Pearl áp sát nhanh tới ${target.username || target.name} (${dist.toFixed(1)} block)!`);
      setTimeout(() => {
        if (typeof equipBestWeapon === 'function') {
          Promise.resolve(equipBestWeapon()).catch(() => {});
        }
      }, 160);
      return true;
    } catch {
      return false;
    }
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
   * Kiểm tra CHÂN ĐỐI THỦ có thực sự LỘ RA trước vụ nổ End Crystal hay không (Hit-Crystal / Low-ground Crystal):
   * - Nếu cả 2 đứng phẳng ở y = 64 và Obsidian đặt ở y = 64 (crystalY = 65), chân đối thủ ở 64.0 bị chính cục Obsidian che hộ -> KHÔNG NỔ VÔ ÍCH!
   * - Đối thủ chỉ lĩnh trọn sát thương khi:
   *   1. Chân đối thủ nằm NGANG HOẶC CAO HƠN mặt trên khối Obsidian (target.y >= crystalY - 0.18) — VD: đang nhảy, bị hất tung, hoặc bot đứng thấp hơn / đặt Obsidian âm xuống bậc dưới!
   *   2. Hoặc đối thủ vừa bị bot chém/nổ hất tung (Hit-Crystal window <= 550ms) và đang bay lên (vy > 0.12 hoặc y >= obsY + 0.35)!
   */
  function isTargetExposedToCrystal(target, obsY, crystalY, now = Date.now()) {
    if (!target?.position) return false;
    const targetFeetY = target.position.y;
    if (targetFeetY >= crystalY - 0.18) return true;
    const targetVy = typeof target.velocity?.y === 'number' ? target.velocity.y : 0;
    const recentlyLaunched = Boolean(lastLaunchTarget && lastLaunchTarget.id === target.id && now - lastLaunchTarget.at <= 550);
    if ((targetVy > 0.12 || recentlyLaunched) && targetFeetY >= obsY + 0.32) return true;
    return false;
  }

  function findDetonatableCrystal(pos, target, hasTotem, now = Date.now()) {
    if (!bot.entities || !pos || !target?.position) return null;
    let best = null;
    let bestScore = -Infinity;
    for (const id of Object.keys(bot.entities)) {
      const e = bot.entities[id];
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
      if (distTarget > 4.6) continue;
      if (!isCrystalBlastSafeForBot(pos, e.position.x, e.position.y, e.position.z, hasTotem)) continue;
      // Chỉ chủ động đập nổ Crystal sẵn có nếu nó gây sát thương thực lên đối thủ (tránh tự nổ hụt!)
      const crystalBaseY = Math.floor(e.position.y) - 1;
      if (!isTargetExposedToCrystal(target, crystalBaseY, e.position.y, now) && distTarget > 2.3) continue;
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
   * - CHỈ chọn điểm mà CHÂN ĐỐI THỦ LỘ RA (ăn sát thương thật) VÀ CHÂN BOT ĐƯỢC CHE KÍN (không tự vỡ Totem!).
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
      if (crystalY > target.position.y + 1.15) continue;

      // QUY TẮC CAO THỦ: Chân đối thủ PHẢI lộ ra so với mặt trên cục Obsidian (đang nhảy / bị hất tung / đứng cao hơn cục đặt)!
      if (!isTargetExposedToCrystal(target, by, crystalY, now)) continue;

      for (let dx = -2; dx <= 2; dx++) {
        for (let dz = -2; dz <= 2; dz++) {
          const bx = tx + dx;
          const bz = tz + dz;
          const cx = bx + 0.5;
          const cz = bz + 0.5;

          const distBotEye = Math.hypot(cx - pos.x, crystalY - (pos.y + 1.62), cz - pos.z);
          if (distBotEye > 4.45) continue;

          const distTarget = Math.hypot(cx - target.position.x, crystalY - target.position.y, cz - target.position.z);
          if (distTarget < 0.75 || distTarget > 3.9) continue;

          if (!isCrystalBlastSafeForBot(pos, cx, crystalY, cz, hasTotem)) continue;

          const aboveBlk = getBlockSafe(bot, bx, by + 1, bz);
          if (aboveBlk && !isPassableBlock(aboveBlk)) continue;

          const horizTarget = Math.hypot(cx - target.position.x, cz - target.position.z);
          if (horizTarget < 0.85 && Math.abs(crystalY - target.position.y) < 1.8) continue;
          const horizBot = Math.hypot(cx - pos.x, cz - pos.z);
          if (horizBot < 1.0 && Math.abs(crystalY - pos.y) < 1.8) continue;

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

  /**
   * Thực thi combo Hit-Crystal chuẩn cao thủ (< 180ms, KHÔNG BAO GIỜ tự vỡ Totem hay treo 5 giây!):
   * - Khóa không nhảy (blastJumpLockUntil) trong suốt lúc đặt và nổ để chân bot luôn dán sát mặt đất được che kín.
   * - Chỉ nổ khi chân đối thủ lộ ra (đang nhảy / vừa bị chém hất tung / đứng cao hơn khối đặt).
   */
  async function tryCrystalPvpAsync(target, now) {
    if (crystalBusy || anchorBusy || cobwebBusy || clutchBusy || elytraState || riptideBusy || windBounceBusy) return false;
    if (now - lastCrystalAt < 540) return false;

    const pos = bot.entity?.position;
    if (!pos || !target?.position) return false;

    const health = typeof bot.health === 'number' ? bot.health : 20;
    const hasTotem =
      bot.inventory?.slots?.[45]?.name === 'totem_of_undying' ||
      Boolean(findItemByName(bot, 'totem_of_undying'));

    if (!hasTotem && health < 13) return false;

    // 1. Có End Crystal sẵn đang lơ lửng gây sát thương thật lên đối thủ & an toàn cho bot -> đập nổ TỨC THÌ (không đổi tay!)
    const existingCrystal = findDetonatableCrystal(pos, target, hasTotem, now);
    if (existingCrystal) {
      lastCrystalAt = now;
      blastJumpLockUntil = now + 420;
      try {
        const dx = existingCrystal.position.x - pos.x;
        const dy = existingCrystal.position.y + 0.5 - (pos.y + 1.62);
        const dz = existingCrystal.position.z - pos.z;
        const yaw = Math.atan2(-dx, -dz);
        const pitch = Math.max(-1.2, Math.min(1.2, Math.atan2(dy, Math.max(0.25, Math.hypot(dx, dz)))));
        setLookTarget(yaw, pitch);
        if (typeof bot.look === 'function') {
          await bot.look(yaw, pitch, true).catch(() => {});
        }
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
    if (targetDist < 2.2 || targetDist > 4.6) return false;

    const crystalItem = findItemByName(bot, 'end_crystal');
    if (!crystalItem) return false;
    const obsidianItem = findItemByName(bot, 'obsidian');

    const spot = findBestCrystalSpot(pos, target, Boolean(obsidianItem), hasTotem, now);
    if (!spot) return false;

    crystalBusy = true;
    lastCrystalAt = now;
    blastJumpLockUntil = now + 650;
    let detonated = false;
    try {
      ensureTotemOffhandUrgent(now);

      // Bước A: Đặt Obsidian cực nhanh không treo
      if (!spot.isExistingObs) {
        if (!obsidianItem || !spot.supportBlk) {
          return false;
        }
        await bot.equip(obsidianItem, 'hand');
        await placeFaceFastNoHang(spot.supportBlk, spot.supportFace, 140);
        await new Promise((r) => setTimeout(r, 75));
      }

      if (!isAlive() || isShuttingDown()) return false;
      const obsBlock = getBlockSafe(bot, spot.x, spot.y, spot.z);
      if (!obsBlock || (obsBlock.name !== 'obsidian' && obsBlock.name !== 'bedrock')) {
        crystalFailStreak += 1;
        crystalBackoffUntil = Date.now() + (crystalFailStreak >= 2 ? 10000 : 4500);
        return false;
      }

      // Kiểm tra lại an toàn chân bot ngay trước khi đặt & nổ (phòng trường hợp bot bị đánh hất bay lên giữa chừng!)
      if (!isCrystalBlastSafeForBot(bot.entity.position, spot.x + 0.5, spot.crystalY, spot.z + 0.5, hasTotem)) {
        return false;
      }

      // Bước B: Đặt End Crystal lên Obsidian/Bedrock
      const freshCrystal = findItemByName(bot, 'end_crystal');
      if (!freshCrystal) return false;
      await bot.equip(freshCrystal, 'hand');

      const curPos = bot.entity.position;
      const dx = spot.x + 0.5 - curPos.x;
      const dy = spot.y + 1.0 - (curPos.y + 1.62);
      const dz = spot.z + 0.5 - curPos.z;
      const yaw = Math.atan2(-dx, -dz);
      const pitch = Math.max(-1.45, Math.min(1.45, Math.atan2(dy, Math.max(0.25, Math.hypot(dx, dz)))));
      setLookTarget(yaw, pitch);
      if (typeof bot.look === 'function') {
        await bot.look(yaw, pitch, true).catch(() => {});
      }

      const placedOk = await placeFaceFastNoHang(obsBlock, new Vec3(0, 1, 0), 140);
      if (!placedOk && typeof bot.activateBlock === 'function') {
        await Promise.race([
          bot.activateBlock(obsBlock, new Vec3(0, 1, 0)),
          new Promise((r) => setTimeout(r, 100)),
        ]).catch(() => {});
      }

      // Bước C: Chờ tối đa 120ms và ĐẬP KÍCH NỔ NGAY khi chân bot vẫn an toàn!
      for (let waitStep = 0; waitStep < 3; waitStep++) {
        await new Promise((r) => setTimeout(r, 40));
        if (!isAlive() || isShuttingDown() || !bot.entity?.position) break;
        const spawned = findDetonatableCrystal(bot.entity.position, target, hasTotem, Date.now());
        if (spawned) {
          try {
            bot.attack(spawned);
            detonated = true;
            crystalFailStreak = 0;
            lastLaunchTarget = { id: target.id, at: Date.now() };
            log(
              'PVP',
              `Hit-Crystal: đặt & kích nổ End Crystal tại (${spot.x}, ${spot.y + 1}, ${spot.z}) an toàn vào ${target.username || target.name}!`
            );
          } catch {
            // ignore
          }
          break;
        }
      }

      if (!detonated) {
        crystalFailStreak += 1;
        crystalBackoffUntil = Date.now() + (crystalFailStreak >= 2 ? 10000 : 4500);
      }
      return detonated;
    } catch {
      crystalFailStreak += 1;
      crystalBackoffUntil = Date.now() + (crystalFailStreak >= 2 ? 10000 : 4500);
      return false;
    } finally {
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
      ensureTotemOffhandUrgent(now);

      // Bước 1: Đặt Mỏ neo hồi sinh
      if (!spot.isExistingAnchor) {
        await bot.equip(anchorItem, 'hand');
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

      // Bước 4: ĐỔI TAY KHỎI GLOWSTONE (rút Kiếm / bất kỳ món nào khác Glowstone) -> bấm kích nổ Mỏ neo!
      if (typeof equipBestWeapon === 'function') {
        await Promise.resolve(equipBestWeapon()).catch(() => {});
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
  function evaluateAndRunPvpTricks(target, aim, dist, isPlayerTarget, isPackFight, now) {
    ensureTotemOffhandUrgent(now);

    if (elytraState) {
      if (tickElytraDive(target, now)) {
        return { handledMovement: true };
      }
    }

    const pos = bot.entity.position;
    const fallDist = getCurrentFallDistance(pos);
    const maceItem = findItemByName(bot, 'mace');

    // 1. MACE SMASH: CHỈ rút Mace khi đang rơi từ trên xuống mục tiêu nằm DƯỚI CHÂN mình trong tầm đập!
    const readyForMaceSmash =
      Boolean(maceItem) && canExecuteMaceSmashNow(pos, bot.entity.velocity, target, fallDist, aim.surfaceDist3D);

    if (readyForMaceSmash) {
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
      const axe = findBestAxeInInventory(bot);
      if (axe) {
        if (bot.heldItem?.name !== axe.name && typeof bot.equip === 'function') {
          bot.equip(axe, 'hand').catch(() => {});
        }
        return { handledMovement: false, wantMaceSmash: false, wantAxeBreak: true, wantCritJump: false };
      }
    }

    // 3. Khởi động các combo di chuyển / thiết lập Mace / Hit-Crystal / Respawn Anchor (không chạy chồng 2 kỹ năng đổi tay cùng lúc!):
    const anyHandTrickBusy = clutchBusy || crystalBusy || anchorBusy || cobwebBusy || windBounceBusy || riptideBusy;
    const health = typeof bot.health === 'number' ? bot.health : 20;
    const openSkyHere = isOpenToSky(bot, pos.x, Math.floor(pos.y + 0.15), pos.z, 18);

    const hasEndCrystal = Boolean(findItemByName(bot, 'end_crystal'));
    const hasObsidian = Boolean(findItemByName(bot, 'obsidian'));
    const hasAnchorAndGlow =
      isAnchorExplosiveDimension() &&
      Boolean(findItemByName(bot, 'respawn_anchor')) &&
      Boolean(findItemByName(bot, 'glowstone'));

    if (!anyHandTrickBusy) {
      // 3a. Bay cánh Elytra + Pháo hoa đập Mace (chỉ khi đủ Elytra + Firework + Mace, trời thoáng, đủ máu/Totem)
      if (
        !isPackFight &&
        maceItem &&
        dist >= 6.5 &&
        dist <= 26 &&
        openSkyHere &&
        bot.entity.onGround &&
        (health > 11 || bot.inventory?.slots?.[45]?.name === 'totem_of_undying') &&
        now - lastElytraDiveAt >= 9000 &&
        findItemByName(bot, 'elytra') &&
        findItemByName(bot, 'firework_rocket')
      ) {
        void startElytraMaceDiveAsync(target, now);
        return { handledMovement: true };
      }

      // 3b. Lướt Đinh ba Riptide (trong nước/trời mưa) — phóng lên cao đập Mace hoặc lướt thẳng áp sát!
      if (dist >= 5.0 && dist <= 18.0 && now - lastRiptideAt >= 2800 && findRiptideTrident(bot)) {
        const launchForMace = Boolean(maceItem && openSkyHere && dist <= 11.0);
        void tryRiptideDashAsync(target, now, launchForMace);
      } else if (
        // 3c. Nhảy Wind Charge + Mace Smash (khi có Wind Charge + Mace ở cự ly 2.8–6.5 block trên mặt đất)
        !isPackFight &&
        maceItem &&
        dist >= 2.8 &&
        dist <= 6.5 &&
        bot.entity.onGround &&
        now - lastWindBounceAt >= 4200 &&
        findItemByName(bot, 'wind_charge')
      ) {
        void tryWindChargeMaceBounceAsync(target, now);
      } else if (
        // 3d. Hit-Crystal chuẩn cao thủ:
        // - Đập nổ End Crystal sẵn có ngay lập tức nếu gây sát thương thật lên đối thủ & an toàn cho bot!
        // - Đặt nổ mới CHỈ khi chân đối thủ lộ ra (đang nhảy / vừa bị chém hất tung / đứng cao hơn cục đặt) & chân bot dán đất an toàn!
        (isPlayerTarget || isPackFight) &&
        dist >= 1.9 &&
        dist <= 4.7 &&
        now - lastCrystalAt >= 540 &&
        (findDetonatableCrystal(pos, target, true, now) ||
          (dist >= 2.2 &&
            now >= crystalBackoffUntil &&
            hasEndCrystal &&
            findBestCrystalSpot(pos, target, hasObsidian, true, now)))
      ) {
        void tryCrystalPvpAsync(target, now);
      } else if (
        // 3e. Respawn Anchor + Glowstone + Self-Shield Block (đặc biệt mạnh trên đất phẳng & khi đối thủ núp hố!)
        isPlayerTarget &&
        dist >= 2.2 &&
        dist <= 4.3 &&
        bot.entity.onGround &&
        now >= anchorBackoffUntil &&
        now - lastAnchorAt >= 1100 &&
        hasAnchorAndGlow
      ) {
        void tryAnchorPvpAsync(target, now);
      } else if (isPlayerTarget) {
        // 3f. Thủ thuật khác cho PvP với Người chơi: Pearl áp sát, Đinh ba Loyalty tầm xa, Cobweb khóa chân tầm trung
        if (dist >= 12 && dist <= 28 && now - lastPearlAt >= 6500) {
          void tryPearlGapCloseAsync(target, dist, now);
        } else if (dist >= 7.5 && dist <= 18 && now - lastTridentThrowAt >= 3800) {
          void tryLoyaltyTridentThrowAsync(target, now);
        } else if (dist >= 2.8 && dist <= 4.0 && now >= cobwebBackoffUntil && now - lastCobwebAt >= 7500) {
          void tryCobwebTrapAsync(target, dist, now);
        }
      }
    }

    // 4. Nhảy đánh chí mạng (Crit Jump) trong 1v1 PvP:
    // QUAN TRỌNG: KHÓA KHÔNG NHẢY khi đang có pha nổ Crystal/Anchor hoặc trong cửa sổ chuẩn bị Hit-Crystal (giữ chân dán đất che nổ 80%!)
    const inBlastWindow =
      now < blastJumpLockUntil ||
      crystalBusy ||
      anchorBusy ||
      Boolean(lastLaunchTarget && lastLaunchTarget.id === target.id && now - lastLaunchTarget.at <= 450 && hasEndCrystal);
    const wantCritJump = Boolean(
      isPlayerTarget &&
      !isPackFight &&
      !inBlastWindow &&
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
      handUtilityBusy: clutchBusy || crystalBusy || anchorBusy || cobwebBusy || windBounceBusy || riptideBusy,
    };
  }

  function onMeleeHitTarget(target, now = Date.now()) {
    if (!target) return;
    lastLaunchTarget = { id: target.id, at: now };
  }

  function onAxeHitTarget(target, now) {
    if (!target) return;
    if (now - lastAxeBreakAt >= 600) {
      lastAxeBreakAt = now;
      targetShieldBrokenUntil.set(target.id, now + 4800);
      log('PVP', `Đã dùng Rìu chặt phá khiên của ${target.username || target.name} — chuyển ngay về vũ khí chính dồn sát thương!`);
      if (typeof equipBestWeapon === 'function') {
        setTimeout(() => {
          if (isAlive() && !isShuttingDown()) {
            Promise.resolve(equipBestWeapon()).catch(() => {});
          }
        }, 70);
      }
    }
  }

  function reset() {
    fallPeakY = null;
    clutchBusy = false;
    pendingBucketScoop = null;
    scaffoldingSneakUntil = 0;
    preArmEquipBusy = false;
    lastPreArmAt = 0;
    mlgBurstCount = 0;
    mlgPreArmed = false;
    maceSwapActive = false;
    windBounceBusy = false;
    elytraState = null;
    riptideBusy = false;
    cobwebBusy = false;
    cobwebBackoffUntil = 0;
    crystalBusy = false;
    crystalFailStreak = 0;
    crystalBackoffUntil = 0;
    anchorBusy = false;
    anchorFailStreak = 0;
    anchorBackoffUntil = 0;
    blastJumpLockUntil = 0;
    lastLaunchTarget = null;
    targetShieldBrokenUntil.clear();
  }

  function isHandUtilityBusy() {
    return clutchBusy || crystalBusy || anchorBusy || cobwebBusy || windBounceBusy || riptideBusy || Boolean(elytraState);
  }

  return {
    tickSafeLanding,
    evaluateAndRunPvpTricks,
    ensureTotemOffhandUrgent,
    onMeleeHitTarget,
    onAxeHitTarget,
    getCurrentFallDistance,
    hasZeroDamageMlgItem: () => hasZeroDamageMlgItem(bot),
    findBestCrystalSpot,
    isCrystalBlastSafeForBot,
    isTargetExposedToCrystal,
    tryCrystalPvpAsync,
    findBestAnchorSpot,
    tryAnchorPvpAsync,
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
