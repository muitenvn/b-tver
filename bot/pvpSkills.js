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
//   + Nhảy đánh chí mạng (Crit), nén khoảng cách bằng Ender Pearl / Cobweb
// =============================================================================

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

  // Trạng thái theo dõi rơi & MLG đáp đất
  let fallPeakY = null;
  let clutchBusy = false;
  let lastClutchAt = 0;
  let pendingBucketScoop = null; // { x, y, z, bucketType, placedAt }
  let scaffoldingSneakUntil = 0;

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
  let lastAxeBreakAt = 0;
  let lastTotemSwapAt = 0;
  const targetShieldBrokenUntil = new Map();

  function findAdjacentWallForLadder(pos, groundTopY) {
    const bx = Math.floor(pos.x);
    const bz = Math.floor(pos.z);
    const dirs = [
      { dx: 1, dz: 0, face: { x: -1, y: 0, z: 0 } },
      { dx: -1, dz: 0, face: { x: 1, y: 0, z: 0 } },
      { dx: 0, dz: 1, face: { x: 0, y: 0, z: -1 } },
      { dx: 0, dz: -1, face: { x: 0, y: 0, z: 1 } },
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
      setLookTarget(bot.entity.yaw, lookDownPitch);
      if (typeof bot.look === 'function') {
        await bot.look(bot.entity.yaw, lookDownPitch, true).catch(() => {});
      }

      if (spec.kind === 'use_down') {
        if (typeof bot.activateItem === 'function') {
          bot.activateItem();
        }
        log('MLG', `Đáp đất bằng ${item.name} (cách đất ${groundInfo.heightAboveGround.toFixed(1)} block) — triệt tiêu sát thương rơi!`);
      } else if (spec.kind === 'bucket') {
        if (typeof bot.activateItem === 'function') {
          bot.activateItem();
        }
        pendingBucketScoop = {
          x: Math.floor(bot.entity.position.x),
          y: Math.floor(groundInfo.groundTopY),
          z: Math.floor(bot.entity.position.z),
          bucketType: item.name,
          placedAt: Date.now(),
        };
        log('MLG', `MLG đáp đất 0% sát thương bằng ${item.name} (cách đất ${groundInfo.heightAboveGround.toFixed(1)} block)!`);
      } else if (spec.kind === 'place_wall' && wallInfo?.wallBlock) {
        if (typeof bot.placeBlock === 'function') {
          await bot.placeBlock(wallInfo.wallBlock, wallInfo.face).catch(() => {});
        }
        log('MLG', `MLG bám tường bằng ${item.name} giảm sát thương rơi!`);
      } else {
        if (spec.kind === 'place_top_sneak') {
          scaffoldingSneakUntil = Date.now() + 650;
          bot.setControlState('sneak', true);
        }
        if (typeof bot.placeBlock === 'function' && groundInfo.block) {
          await bot.placeBlock(groundInfo.block, { x: 0, y: 1, z: 0 }).catch(() => {});
        }
        const tierLabel = spec.tier === 1 ? '0% sát thương' : `giảm ${Math.round(spec.damageReduction * 100)}% sát thương (dự phòng khi không có đồ 0%)`;
        log('MLG', `Đáp đất bằng ${item.name} (${tierLabel}) ở độ cao ${groundInfo.heightAboveGround.toFixed(1)} block!`);
      }
    } catch {
      // ignore server reject
    } finally {
      clutchBusy = false;
    }
  }

  /**
   * Vòng lặp kiểm tra đáp đất MLG chạy ở 20 TPS (50ms) — bảo vệ bot MỌI LÚC (đi bình thường, PvP, Mace, Elytra)!
   * Trả về true nếu đang trực tiếp xử lý pha đáp đất khẩn cấp.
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
      if (maceSwapActive) {
        maceSwapActive = false;
        if (typeof equipBestWeapon === 'function') {
          Promise.resolve(equipBestWeapon()).catch(() => {});
        }
      }
      if (elytraState && now - elytraState.startedAt > 500) {
        restoreChestplateAfterElytra('đã hạ cánh an toàn');
      }
      if (pendingBucketScoop && now - pendingBucketScoop.placedAt >= 260) {
        void tryScoopPlacedLiquidAsync(now);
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
    if (vy >= -0.22) return false;

    const groundInfo = scanGroundBelow(bot, pos, getBlockSafe, isPassableBlock, 48);
    if (!groundInfo || groundInfo.alreadySafe) return false;

    const predictedFall = fallPeakY - groundInfo.groundTopY;
    const health = typeof bot.health === 'number' ? bot.health : 20;
    const minDangerFall = health <= 10 ? 3.2 : 3.8;
    if (predictedFall < minDangerFall) return false;

    const wallInfo = findAdjacentWallForLadder(pos, groundInfo.groundTopY);
    const pick = selectBestClutchItem(bot, predictedFall, {
      hasAdjacentWall: Boolean(wallInfo),
    });
    if (!pick) return false;

    // Canh đúng cửa sổ độ cao đặt vật phẩm (không đặt quá sớm ngoài tầm với, không đặt quá trễ!)
    const triggerH = pick.spec.triggerHeight || 4.1;
    if (
      !clutchBusy &&
      now - lastClutchAt >= 450 &&
      groundInfo.heightAboveGround <= triggerH &&
      groundInfo.heightAboveGround >= 0.3
    ) {
      void executeMlgClutchAsync(pick, groundInfo, wallInfo);
      return true;
    }

    // Đang rơi sát mặt đất sắp đặt MLG -> giữ góc nhìn hướng xuống sẵn để đặt chuẩn 100%
    if (groundInfo.heightAboveGround <= triggerH + 1.8 && predictedFall >= 5.5) {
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
   * Đặt mạng nhện khóa chân đối thủ PvP ở cự ly gần (chỉ dùng khi còn >= 2 cobweb hoặc đã có xô nước MLG!).
   */
  async function tryCobwebTrapAsync(target, dist, now) {
    if (now - lastCobwebAt < 5500 || dist < 1.9 || dist > 3.7) return false;
    const items = typeof bot.inventory?.items === 'function' ? bot.inventory.items() : [];
    const cobweb = items.find((it) => it && it.name === 'cobweb');
    if (!cobweb) return false;
    const hasWater = Boolean(findItemByName(bot, 'water_bucket') || findItemByName(bot, 'powder_snow_bucket'));
    if (!hasWater && (cobweb.count || 1) < 2) return false;

    const belowTarget = getBlockSafe(
      bot,
      Math.floor(target.position.x),
      Math.floor(target.position.y - 0.1),
      Math.floor(target.position.z)
    );
    if (!belowTarget || !isSolidBlock(belowTarget)) return false;

    lastCobwebAt = now;
    try {
      await bot.equip(cobweb, 'hand');
      if (typeof bot.placeBlock === 'function') {
        await bot.placeBlock(belowTarget, { x: 0, y: 1, z: 0 }).catch(() => {});
      }
      log('PVP', `Đặt mạng nhện khóa chân ${target.username || target.name}!`);
      if (typeof equipBestWeapon === 'function') {
        Promise.resolve(equipBestWeapon()).catch(() => {});
      }
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Quyết định thủ thuật PvP tối ưu trước nhịp đánh (Mace Smash đúng điều kiện, Phá khiên bằng Rìu,
   * Bay cánh Elytra / Wind Charge / Riptide / Pearl / Cobweb khi có đủ đồ!).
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

    // 3. Khởi động các combo di chuyển / thiết lập Mace khi CÓ ĐỦ ĐỒ:
    const health = typeof bot.health === 'number' ? bot.health : 20;
    const openSkyHere = isOpenToSky(bot, pos.x, Math.floor(pos.y + 0.15), pos.z, 18);

    // 3a. Bay cánh Elytra + Pháo hoa đập Mace (chỉ khi đủ Elytra + Firework + Mace, trời thoáng, đủ máu/Totem)
    if (
      !isPackFight &&
      maceItem &&
      dist >= 5.5 &&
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
    }

    // 3c. Nhảy Wind Charge + Mace Smash (khi có Wind Charge + Mace & ở cự ly 2.0–6.5 block trên mặt đất)
    if (
      !isPackFight &&
      maceItem &&
      dist >= 2.0 &&
      dist <= 6.5 &&
      bot.entity.onGround &&
      now - lastWindBounceAt >= 3500 &&
      findItemByName(bot, 'wind_charge')
    ) {
      void tryWindChargeMaceBounceAsync(target, now);
    }

    // 3d. Thủ thuật riêng cho PvP với Người chơi: Pearl áp sát, Đinh ba Loyalty tầm xa, Cobweb khóa chân
    if (isPlayerTarget) {
      if (dist >= 12 && dist <= 28 && now - lastPearlAt >= 6500) {
        void tryPearlGapCloseAsync(target, dist, now);
      } else if (dist >= 7.5 && dist <= 18 && now - lastTridentThrowAt >= 3800) {
        void tryLoyaltyTridentThrowAsync(target, now);
      } else if (dist >= 2.0 && dist <= 3.6 && now - lastCobwebAt >= 5500) {
        void tryCobwebTrapAsync(target, dist, now);
      }
    }

    // 4. Nhảy đánh chí mạng (Crit Jump) trong 1v1 PvP khi cự ly đẹp & khỏe
    const wantCritJump = Boolean(
      isPlayerTarget &&
      !isPackFight &&
      dist >= 2.35 &&
      dist <= 3.1 &&
      health > 12 &&
      bot.entity.onGround &&
      !maceSwapActive
    );

    return {
      handledMovement: false,
      wantMaceSmash: false,
      wantAxeBreak: false,
      wantCritJump,
    };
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
    maceSwapActive = false;
    windBounceBusy = false;
    elytraState = null;
    riptideBusy = false;
    targetShieldBrokenUntil.clear();
  }

  return {
    tickSafeLanding,
    evaluateAndRunPvpTricks,
    ensureTotemOffhandUrgent,
    onAxeHitTarget,
    getCurrentFallDistance,
    isBusy: () => clutchBusy || Boolean(elytraState) || windBounceBusy || riptideBusy,
    reset,
  };
}

module.exports = {
  createPvpSkillsController,
  selectBestClutchItem,
  scanGroundBelow,
  canExecuteMaceSmashNow,
  isTargetBlockingWithShield,
  isPlayerCreativeOrSpectator,
  getItemEnchantLevel,
  MLG_CLUTCH_SPECS,
  ZERO_DAMAGE_GROUND_BLOCKS,
};
