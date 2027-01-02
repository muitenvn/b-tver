'use strict';

const {
  createPvpSkillsController,
  isPlayerCreativeOrSpectator,
  getItemEnchantLevel,
} = require('./pvpSkills');

// =============================================================================
// Bộ điều khiển chiến đấu PvE, PvP nâng cao & sinh tồn (KHÔNG tìm tài nguyên/chế tạo)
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

// Quái TRUNG LẬP (Enderman, Piglin, Iron Golem, Sói...): KHÔNG tự ý chọc khi hiền hòa,
// nhưng nếu chúng nổi giận tấn công bot thì kích hoạt đánh trả tự vệ ngay!
const NEUTRAL_RETALIATE_MOBS = new Set([
  'enderman',
  'zombified_piglin',
  'piglin',
  'iron_golem',
  'wolf',
  'polar_bear',
  'bee',
  'goat',
  'panda',
  'llama',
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

// Thực phẩm có tác dụng phụ xấu -> KHÔNG bao giờ tự ăn
const HARMFUL_FOOD_NAMES = new Set([
  'spider_eye',
  'pufferfish',
  'poisonous_potato',
  'chorus_fruit',
  'suspicious_stew',
]);

// Thực phẩm dự phòng (chỉ ăn khi hết sạch thức ăn bình thường)
const LAST_RESORT_FOOD_NAMES = new Set([
  'rotten_flesh',
  'chicken',
]);

// Thức ăn hồi máu khẩn cấp (có thể ăn ngay cả khi thanh đói đã đầy 20/20!)
const EMERGENCY_HEAL_FOODS = new Set([
  'enchanted_golden_apple',
  'golden_apple',
]);

// Danh sách dự phòng đầy đủ mọi thức ăn an toàn trong Minecraft (dùng kèm bot.registry.foodsByName)
const FALLBACK_SAFE_FOOD_PRIORITY = {
  enchanted_golden_apple: 100,
  golden_apple: 95,
  golden_carrot: 92,
  cooked_beef: 90,
  cooked_porkchop: 90,
  cooked_mutton: 86,
  cooked_salmon: 84,
  rabbit_stew: 82,
  cooked_chicken: 78,
  cooked_cod: 76,
  cooked_rabbit: 76,
  baked_potato: 74,
  pumpkin_pie: 72,
  bread: 70,
  mushroom_stew: 68,
  beetroot_soup: 68,
  honey_bottle: 65,
  apple: 58,
  carrot: 56,
  beef: 54,
  porkchop: 54,
  mutton: 52,
  rabbit: 50,
  cod: 48,
  salmon: 48,
  melon_slice: 46,
  sweet_berries: 46,
  glow_berries: 46,
  cookie: 45,
  potato: 44,
  beetroot: 44,
  dried_kelp: 42,
  tropical_fish: 40,
};

const WEAPON_PRIORITY = [
  'netherite_sword',
  'diamond_sword',
  'netherite_spear',
  'diamond_spear',
  'iron_sword',
  'iron_spear',
  'stone_sword',
  'stone_spear',
  'golden_sword',
  'wooden_sword',
  'wooden_spear',
  'netherite_axe',
  'diamond_axe',
  'iron_axe',
  'stone_axe',
  'wooden_axe',
  'trident',
  'mace',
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

const IMPROVISED_WEAPON_PRIORITY = [
  'netherite_pickaxe',
  'diamond_pickaxe',
  'iron_pickaxe',
  'stone_pickaxe',
  'golden_pickaxe',
  'wooden_pickaxe',
  'netherite_shovel',
  'diamond_shovel',
  'iron_shovel',
  'stone_shovel',
  'golden_shovel',
  'wooden_shovel',
  'netherite_hoe',
  'diamond_hoe',
  'iron_hoe',
  'stone_hoe',
  'golden_hoe',
  'wooden_hoe',
];

/**
 * Điểm cầm tay chiến đấu:
 * - Vũ khí thật (kiếm, rìu, giáo, đinh ba, mace) giữ nguyên điểm >= 10.
 * - Khi KHÔNG có vũ khí thật, chọn tạm cúp/xẻng/cuốc (điểm 0.5..9) thay vì đấm bằng đất/đồ ăn/tay không.
 * - Không làm sai lệch getWeaponTier (vẫn = 0 cho công cụ đào!).
 */
function getCombatHandScore(item) {
  const realScore = getWeaponScore(item);
  if (realScore >= 0) return realScore;
  if (!item || !item.name) return -1;
  const idx = IMPROVISED_WEAPON_PRIORITY.indexOf(item.name);
  if (idx === -1) return -1;
  return 0.5 + ((IMPROVISED_WEAPON_PRIORITY.length - idx) / IMPROVISED_WEAPON_PRIORITY.length) * 8.0;
}

const LOADOUT_NON_BLOCK_SUFFIXES = [
  '_sword',
  '_axe',
  '_pickaxe',
  '_shovel',
  '_hoe',
  '_spear',
  '_helmet',
  '_chestplate',
  '_leggings',
  '_boots',
  '_bucket',
  '_arrow',
  '_potion',
  '_ingot',
  '_nugget',
  '_dye',
  '_seed',
  '_seeds',
  '_spawn_egg',
];

const LOADOUT_NON_BLOCK_EXACT = new Set([
  'air',
  'bow',
  'crossbow',
  'trident',
  'mace',
  'shield',
  'totem_of_undying',
  'elytra',
  'ender_pearl',
  'end_crystal',
  'firework_rocket',
  'wind_charge',
  'shears',
  'flint_and_steel',
  'fishing_rod',
  'stick',
  'feather',
  'bone',
  'string',
  'gunpowder',
  'emerald',
  'diamond',
  'coal',
  'charcoal',
  'redstone',
  'lapis_lazuli',
  'quartz',
  'blaze_rod',
  'ghast_tear',
  'gold_apple',
  'golden_apple',
  'enchanted_golden_apple',
  'arrow',
  'spectral_arrow',
  'tipped_arrow',
  'compass',
  'clock',
  'book',
  'paper',
  'glass_bottle',
  'experience_bottle',
  'tnt',
  'obsidian',
  'respawn_anchor',
  'glowstone',
  'cobweb',
  'lava_bucket',
  'water_bucket',
  'powder_snow_bucket',
  'bucket',
]);

function isSimpleBuildBlockItem(item, bot) {
  if (!item || !item.name || (item.count || 0) <= 0) return false;
  const n = item.name;
  if (LOADOUT_NON_BLOCK_EXACT.has(n)) return false;
  for (let i = 0; i < LOADOUT_NON_BLOCK_SUFFIXES.length; i++) {
    if (n.endsWith(LOADOUT_NON_BLOCK_SUFFIXES[i])) return false;
  }
  if (bot?.registry?.foodsByName?.[n]) return false;
  if (bot?.registry?.blocksByName) {
    const blk = bot.registry.blocksByName[n];
    return Boolean(blk && blk.boundingBox === 'block' && !n.includes('shulker_box') && !n.includes('bed'));
  }
  return (
    n.includes('cobblestone') ||
    n.includes('stone') ||
    n.includes('dirt') ||
    n.includes('planks') ||
    n.includes('log') ||
    n.includes('deepslate') ||
    n.includes('netherrack') ||
    n.includes('sandstone') ||
    n.includes('terracotta') ||
    n.includes('wool') ||
    n.includes('bricks') ||
    n.includes('basalt') ||
    n.includes('end_stone') ||
    n.includes('granite') ||
    n.includes('diorite') ||
    n.includes('andesite')
  );
}

/**
 * Ước lượng nhanh trang bị đối thủ (người chơi) nếu server có gửi gói equipment.
 * Trả về { known, armorCount, armed, tier }.
 */
function assessEnemyThreatLevel(entity) {
  if (!entity) return { known: false, armorCount: 0, armed: false, tier: 0 };
  const eq = Array.isArray(entity.equipment) ? entity.equipment : null;
  if (!eq) return { known: false, armorCount: 0, armed: false, tier: 0 };
  let armorCount = 0;
  let maxArmorVal = 0;
  for (let i = 2; i <= 5; i++) {
    const piece = eq[i];
    if (piece && piece.name && ARMOR_VALUE_MAP[piece.name]) {
      armorCount++;
      maxArmorVal += ARMOR_VALUE_MAP[piece.name];
    }
  }
  const held = eq[0] || null;
  const wTier = getWeaponTier(held);
  const heldName = held?.name || '';
  const hasRanged = heldName === 'bow' || heldName === 'crossbow' || heldName === 'end_crystal';
  const armed = wTier >= 1 || hasRanged;
  let tier = 0;
  if (maxArmorVal >= 15 || wTier >= 3) tier = 3;
  else if (maxArmorVal >= 8 || wTier >= 2) tier = 2;
  else if (armorCount >= 1 || armed) tier = 1;
  return { known: true, armorCount, armed, tier };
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

/**
 * Tính độ bền còn lại của khiên (Minecraft vanilla: 336). Trả về 0 nếu không phải khiên hoặc đã hỏng.
 */
function getShieldRemainingDurability(item) {
  if (!item || item.name !== 'shield') return 0;
  const maxDur =
    typeof item.maxDurability === 'number' && item.maxDurability > 0
      ? item.maxDurability
      : 336;
  let used = 0;
  if (typeof item.durabilityUsed === 'number' && item.durabilityUsed >= 0) {
    used = item.durabilityUsed;
  } else if (typeof item.nbt?.value?.Damage?.value === 'number') {
    used = item.nbt.value.Damage.value;
  } else if (typeof item.metadata === 'number' && item.metadata > 0) {
    used = item.metadata;
  }
  return Math.max(0, maxDur - used);
}

/**
 * Phân cấp sức mạnh vũ khí thực tế:
 * 0 = tay không / dụng cụ yếu
 * 1 = kiếm gỗ, kiếm vàng, rìu gỗ, rìu đá (đồ đầu game yếu)
 * 2 = kiếm đá, kiếm sắt, rìu sắt, rìu vàng, đinh ba (trung bình)
 * 3 = kiếm/rìu kim cương hoặc Netherite (đồ mạnh/boss)
 */
function getWeaponTier(item) {
  if (!item || !item.name) return 0;
  const n = item.name;
  if (
    n === 'netherite_sword' ||
    n === 'diamond_sword' ||
    n === 'netherite_axe' ||
    n === 'diamond_axe' ||
    n === 'netherite_spear' ||
    n === 'diamond_spear' ||
    n === 'mace'
  ) {
    return 3;
  }
  if (
    n === 'iron_sword' ||
    n === 'stone_sword' ||
    n === 'iron_axe' ||
    n === 'golden_axe' ||
    n === 'iron_spear' ||
    n === 'stone_spear' ||
    n === 'trident'
  ) {
    return 2;
  }
  if (n === 'wooden_sword' || n === 'golden_sword' || n === 'wooden_axe' || n === 'stone_axe' || n === 'wooden_spear') {
    return 1;
  }
  return 0;
}

function countItemEnchants(item) {
  if (!item) return 0;
  try {
    if (Array.isArray(item.enchants)) return item.enchants.length;
    const nbtEnch = item.nbt?.value?.Enchantments?.value?.value;
    if (Array.isArray(nbtEnch)) return nbtEnch.length;
  } catch {
    // ignore
  }
  return 0;
}

/**
 * Đánh giá toàn diện trang bị THỰC TẾ bot đang mặc/cầm ở thời điểm hiện tại:
 * giáp + cấp độ phù phép (Protection/Blast/Projectile), vũ khí + Sharpness/Smite/Sweeping Edge,
 * khiên còn dùng được hay không, số lượng Totem (Phật Tổ), Táo Vàng Enchanted / Táo Vàng thường
 * -> tự quyết định tư thế chiến đấu ('fragile' | 'standard' | 'tank' | 'juggernaut') và ngưỡng chịu tải bầy quái thực tế!
 */
function assessCombatLoadout(bot, now = Date.now(), shieldDisabledUntil = 0) {
  let armorPoints = 0;
  let armorEnchantCount = 0;
  let armorProtLevels = 0;
  let totemCount = 0;
  let hasTotemInOffhand = false;
  let shieldRemaining = 0;
  let hasGoldenApple = false;
  let gappleCount = 0;
  let enchantedGappleCount = 0;
  let hasGoodFood = false;
  let bestInvWeapon = null;
  let bestInvWeaponScore = -1;
  let bestInvHandScore = -1;
  let hasWaterBucket = false;
  let hasPowderSnowBucket = false;
  let hasMlgItem = false;
  let hasBlocks = false;
  let blockCount = 0;
  let hasBow = false;
  let hasBowInfinity = false;
  let hasCrossbow = false;
  let hasArrow = false;
  let hasFirework = false;
  let hasPearl = false;
  let hasEndCrystal = false;
  let hasObsidian = false;
  let hasAnchor = false;
  let glowstoneCount = 0;
  let hasCobweb = false;

  try {
    const slots = bot?.inventory?.slots;
    if (slots) {
      for (let i = 5; i <= 8; i++) {
        const piece = slots[i];
        if (!piece || !piece.name) continue;
        if (ARMOR_VALUE_MAP[piece.name]) {
          armorPoints += ARMOR_VALUE_MAP[piece.name];
        }
        armorEnchantCount += countItemEnchants(piece);
        armorProtLevels +=
          getItemEnchantLevel(piece, 'protection') * 1.0 +
          getItemEnchantLevel(piece, 'blast_protection') * 0.6 +
          getItemEnchantLevel(piece, 'projectile_protection') * 0.6;
      }
      const offhand = slots[45];
      if (offhand) {
        if (offhand.name === 'totem_of_undying') {
          hasTotemInOffhand = true;
          totemCount += offhand.count || 1;
        }
        if (offhand.name === 'shield') {
          shieldRemaining = getShieldRemainingDurability(offhand);
        }
        if (offhand.name === 'water_bucket') {
          hasWaterBucket = true;
          hasMlgItem = true;
        }
      }
    }

    const items = typeof bot?.inventory?.items === 'function' ? bot.inventory.items() : [];
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (!it || !it.name) continue;
      const nm = it.name;
      const cnt = it.count || 1;
      if (nm === 'totem_of_undying') {
        // Tránh đếm trùng slot offhand nếu inventory.items() có bao gồm offhand
        if (it !== slots?.[45]) {
          totemCount += cnt;
        }
      } else if (nm === 'enchanted_golden_apple') {
        enchantedGappleCount += cnt;
        hasGoldenApple = true;
        hasGoodFood = true;
      } else if (nm === 'golden_apple') {
        gappleCount += cnt;
        hasGoldenApple = true;
        hasGoodFood = true;
      } else if (nm === 'water_bucket') {
        hasWaterBucket = true;
        hasMlgItem = true;
      } else if (nm === 'powder_snow_bucket') {
        hasPowderSnowBucket = true;
        hasMlgItem = true;
      } else if (nm === 'hay_block' || nm === 'slime_block' || nm === 'twisting_vines' || nm === 'scaffolding') {
        hasMlgItem = true;
      } else if (nm === 'cobweb') {
        hasCobweb = true;
        hasMlgItem = true;
      } else if (nm === 'bow') {
        hasBow = true;
        if (getItemEnchantLevel(it, 'infinity') > 0) hasBowInfinity = true;
      } else if (nm === 'crossbow') {
        hasCrossbow = true;
      } else if (nm === 'arrow' || nm === 'spectral_arrow' || nm === 'tipped_arrow') {
        hasArrow = true;
      } else if (nm === 'firework_rocket') {
        hasFirework = true;
      } else if (nm === 'ender_pearl') {
        hasPearl = true;
      } else if (nm === 'end_crystal') {
        hasEndCrystal = true;
      } else if (nm === 'obsidian') {
        hasObsidian = true;
      } else if (nm === 'respawn_anchor') {
        hasAnchor = true;
      } else if (nm === 'glowstone') {
        glowstoneCount += cnt;
      } else if (!HARMFUL_FOOD_NAMES.has(nm) && !LAST_RESORT_FOOD_NAMES.has(nm)) {
        if (FALLBACK_SAFE_FOOD_PRIORITY[nm] !== undefined || bot?.registry?.foodsByName?.[nm]) {
          hasGoodFood = true;
        }
      }
      if (isSimpleBuildBlockItem(it, bot)) {
        hasBlocks = true;
        blockCount += cnt;
      }
      const wSc = getWeaponScore(it);
      if (wSc > bestInvWeaponScore) {
        bestInvWeaponScore = wSc;
        bestInvWeapon = it;
      }
      const hSc = getCombatHandScore(it);
      if (hSc > bestInvHandScore) {
        bestInvHandScore = hSc;
      }
    }
  } catch {
    // ignore
  }

  const held = bot?.heldItem || null;
  const heldScore = getWeaponScore(held);
  const heldHandScore = getCombatHandScore(held);
  const heldTier = getWeaponTier(held);
  const bestInvTier = getWeaponTier(bestInvWeapon);
  const bestWeaponItem = heldScore >= bestInvWeaponScore ? held : bestInvWeapon;
  const weaponTier = Math.max(heldTier, bestInvTier);
  const weaponScore = Math.max(heldScore, bestInvWeaponScore);
  const weaponName = bestWeaponItem?.name || null;
  const isSword = Boolean(weaponName && weaponName.endsWith('_sword'));
  const hasWeapon = weaponTier >= 1;
  const hasImprovisedTool = !hasWeapon && Math.max(heldHandScore, bestInvHandScore) > 0;
  const hasRangedReady = Boolean(
    (hasBow && (hasArrow || hasBowInfinity)) ||
    (hasCrossbow && (hasArrow || hasFirework))
  );
  const hasAnchorPvp = Boolean(hasAnchor && glowstoneCount >= 1);
  const hasCrystalPvp = Boolean(hasEndCrystal);
  const hasAnyOffense = hasWeapon || hasRangedReady || hasCrystalPvp || hasAnchorPvp;
  const hasArmor = armorPoints > 0;

  const missingKey = [];
  if (!hasWeapon) missingKey.push('vũ khí');
  if (!hasArmor) missingKey.push('giáp');
  if (!hasWaterBucket && !hasPowderSnowBucket) missingKey.push('xô nước');
  if (!hasBlocks) missingKey.push('block');
  if (!hasRangedReady) missingKey.push('cung/tên');
  if (!hasGoodFood) missingKey.push('đồ ăn');

  const weaponEnchantPower = bestWeaponItem
    ? getItemEnchantLevel(bestWeaponItem, 'sharpness') * 1.0 +
      getItemEnchantLevel(bestWeaponItem, 'smite') * 1.1 +
      getItemEnchantLevel(bestWeaponItem, 'sweeping_edge') * 1.4 +
      getItemEnchantLevel(bestWeaponItem, 'fire_aspect') * 0.6 +
      getItemEnchantLevel(bestWeaponItem, 'knockback') * 0.5
    : 0;

  const hasTotem = totemCount > 0;
  const armorEnchantBonus = Math.min(10, Math.max(armorEnchantCount * 0.75, armorProtLevels * 0.7));
  const effectiveArmor = armorPoints + armorEnchantBonus;

  const shieldDisabled = now < shieldDisabledUntil;
  const hasUsableShield = shieldRemaining > 0 && !shieldDisabled;

  const health = typeof bot?.health === 'number' ? bot.health : 20;

  let tier = 'fragile';
  const hasBossSustain =
    hasTotem ||
    enchantedGappleCount > 0 ||
    gappleCount >= 2 ||
    armorProtLevels >= 6 ||
    weaponEnchantPower >= 4;

  if (armorPoints >= 18 && weaponTier >= 3 && hasBossSustain) {
    tier = 'juggernaut';
  } else if (effectiveArmor >= 15 && weaponTier >= 3) {
    tier = 'tank';
  } else if (effectiveArmor >= 8 && weaponTier >= 2) {
    tier = 'standard';
  }

  // Chỉ hạ cấp chiến thuật khi máu tụt thật thấp và KHÔNG có Totem/Táo Vàng Enchanted bảo hiểm
  if (health <= 8.0 && !hasTotem && enchantedGappleCount === 0) {
    if (tier === 'juggernaut') tier = 'tank';
    else if (tier === 'tank') tier = 'standard';
    else if (tier === 'standard') tier = 'fragile';
  }

  // Sức chịu tải thực tế tính theo TRỌNG SỐ MỐI ĐE DỌA (Zombie thường ~0.45-0.8, Skeleton ~1.8, Vindicator ~3.5)
  let maxThreatWeight = 1.8;
  if (tier === 'juggernaut') {
    maxThreatWeight =
      34 +
      Math.min(20, totemCount * 8) +
      Math.min(24, enchantedGappleCount * 12) +
      Math.min(10, gappleCount * 2) +
      Math.min(12, armorProtLevels * 0.8 + weaponEnchantPower * 0.8);
  } else if (tier === 'tank') {
    maxThreatWeight =
      14 +
      (hasTotem ? 8 : 0) +
      Math.min(8, gappleCount * 2) +
      Math.min(6, armorProtLevels * 0.5 + weaponEnchantPower * 0.5);
  } else if (tier === 'standard') {
    maxThreatWeight = health <= 10 && !hasTotem ? 3.0 : 5.2;
  } else {
    maxThreatWeight = 1.8;
  }

  const maxBrawlThreats =
    tier === 'juggernaut' ? Math.round(maxThreatWeight) : tier === 'tank' ? Math.round(maxThreatWeight) : tier === 'standard' ? 4 : 1;

  return {
    armorPoints,
    armorEnchantBonus,
    armorProtLevels,
    effectiveArmor,
    hasArmor,
    weaponName,
    weaponScore,
    weaponTier,
    weaponEnchantPower,
    isSword,
    hasWeapon,
    hasImprovisedTool,
    hasAnyOffense,
    hasTotem,
    hasTotemInOffhand,
    totemCount,
    shieldRemaining,
    shieldDisabled,
    hasUsableShield,
    hasGoldenApple,
    gappleCount,
    enchantedGappleCount,
    hasGoodFood,
    hasWaterBucket,
    hasPowderSnowBucket,
    hasMlgItem,
    hasBlocks,
    blockCount,
    hasRangedReady,
    hasPearl,
    hasCrystalPvp,
    hasObsidian,
    hasAnchorPvp,
    hasCobweb,
    missingKey,
    tier,
    maxThreatWeight,
    maxBrawlThreats,
  };
}

const LIGHT_HORDE_MOBS = new Set([
  'zombie',
  'husk',
  'drowned',
  'zombie_villager',
  'spider',
  'slime',
  'magma_cube',
  'silverfish',
  'endermite',
  'zombified_piglin',
]);

/**
 * Tính tổng TRỌNG SỐ ĐE DỌA thực tế của bầy quái xung quanh:
 * - Zombie/Husk/Nhện không bao giờ ngang hàng với Vindicator/Creeper!
 * - Khi bot cầm Kiếm (Sweeping Attack chém quét toàn bộ đám trước mặt cùng lúc) và mặc giáp mạnh,
 *   những con Zombie đứng chụm đông tăng trọng số rất chậm -> đồ Netherite/Boss tự tin càn quét cả bầy 25-40 Zombie!
 */
function computePackThreatWeight(threats, rangedDangerous, closestCreeper, loadout) {
  let total = 0;
  let lightMeleeSeen = 0;
  const isHeavyArmor = loadout.tier === 'juggernaut' || loadout.tier === 'tank';

  for (let i = 0; i < threats.meleeClose.length; i++) {
    const m = threats.meleeClose[i];
    const name = m.entity?.name || '';
    if (name === 'vindicator' || name === 'wither_skeleton' || name === 'hoglin') {
      total += loadout.tier === 'juggernaut' ? 2.2 : 3.5;
    } else if (name === 'cave_spider' || name === 'vex' || name === 'blaze') {
      total += loadout.tier === 'juggernaut' ? 1.4 : 2.2;
    } else if (LIGHT_HORDE_MOBS.has(name)) {
      lightMeleeSeen += 1;
      // 3 con đầu tính đầy đủ, từ con thứ 4 trở đi khi có Kiếm chém quét chỉ cộng thêm trọng số nhỏ!
      const base = isHeavyArmor ? 0.65 : 1.0;
      const crowdFactor = loadout.isSword && lightMeleeSeen > 3 ? 0.45 : 0.85;
      total += base * crowdFactor;
    } else {
      total += isHeavyArmor ? 0.9 : 1.2;
    }
  }

  for (let i = 0; i < rangedDangerous.length; i++) {
    const r = rangedDangerous[i];
    const name = r.entity?.name || '';
    if (name === 'witch') {
      total += loadout.tier === 'juggernaut' ? 1.8 : 2.8;
    } else {
      total += loadout.tier === 'juggernaut' ? 1.1 : 1.8;
    }
  }

  if (closestCreeper && closestCreeper.dist <= 6.8) {
    total += 3.5;
  }

  return Math.round(total * 100) / 100;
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
  if (heldItemName === 'mace') return 1650;
  if (heldItemName.endsWith('_sword')) return 605;
  if (heldItemName.endsWith('_spear')) return 780;
  if (heldItemName === 'netherite_axe' || heldItemName === 'diamond_axe') return 995;
  if (heldItemName === 'iron_axe') return 1105;
  if (heldItemName.endsWith('_axe')) return 1245;
  if (heldItemName === 'trident') return 905;
  return 460;
}

/**
 * Tính điểm gần nhất trên hộp va chạm (AABB) thực tế của mục tiêu kèm dự đoán vận tốc theo ping thực tế.
 * Hoàn toàn hợp lệ theo luật Minecraft Vanilla (vẫn ngắm trực tiếp vào thân mục tiêu trong tầm 3.0 block),
 * giúp khóa mục tiêu di chuyển mượt hơn khi độ trễ mạng thay đổi.
 */
function computeOptimalHitboxAim(pos, target, isBaby, pingMs = 0) {
  const eyeX = pos.x;
  const eyeY = pos.y + (typeof pos.eyeHeight === 'number' ? pos.eyeHeight : 1.62);
  const eyeZ = pos.z;

  const vx = Math.max(-0.22, Math.min(0.22, target.velocity?.x || 0));
  const rawVy = typeof target.velocity?.y === 'number' ? target.velocity.y : 0;
  const vy = target.onGround === true || Math.abs(rawVy) < 0.04 ? 0 : Math.max(-0.35, Math.min(0.35, rawVy));
  const vz = Math.max(-0.22, Math.min(0.22, target.velocity?.z || 0));
  const clampedPing = Number.isFinite(pingMs) && pingMs > 0 ? Math.min(250, pingMs) : 50;
  const leadTicks = Math.max(1.0, Math.min(2.2, 1.0 + clampedPing / 120));
  const leadTicksY = leadTicks * 0.85;
  const predX = target.position.x + vx * leadTicks;
  const predY = target.position.y + vy * leadTicksY;
  const predZ = target.position.z + vz * leadTicks;

  const halfW = 0.27;
  const height = isBaby ? 0.92 : (typeof target.height === 'number' && target.height > 0.5 ? target.height : 1.9);

  // Kẹp tia mắt vào bề mặt gần nhất trên hộp AABB của mục tiêu (hỗ trợ đầy đủ góc nhìn thẳng lên/xuống ±87° theo trục Y!)
  const aimX = Math.max(predX - halfW, Math.min(predX + halfW, eyeX));
  const aimY = Math.max(predY + 0.18, Math.min(predY + height - 0.12, eyeY));
  const aimZ = Math.max(predZ - halfW, Math.min(predZ + halfW, eyeZ));

  const dx = aimX - eyeX;
  const dy = aimY - eyeY;
  const dz = aimZ - eyeZ;
  const horizDist = Math.hypot(dx, dz);
  const surfaceDist3D = Math.hypot(dx, dy, dz);

  return {
    aimYaw: horizDist < 0.04 ? 0 : Math.atan2(-dx, -dz),
    aimPitch: Math.max(-1.52, Math.min(1.52, Math.atan2(dy, Math.max(0.08, horizDist)))),
    surfaceDist3D,
    centerHorizDist: Math.hypot(predX - pos.x, predZ - pos.z),
    dySigned: target.position.y - pos.y,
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

/**
 * Đo góc bao vây của bầy quái quanh bot & tìm khe hở rộng nhất (openGapYaw) để vòng cung gom toàn bộ quái về 1 phía trước mặt.
 */
function computeThreatAngularSpread(pos, threats) {
  if (!pos || !Array.isArray(threats) || threats.length < 2) {
    return { spreadRad: 0, openGapYaw: 0, isSurrounded: false };
  }
  const angles = [];
  for (let i = 0; i < threats.length; i++) {
    const tp = threats[i]?.entity?.position || threats[i]?.position;
    if (!tp) continue;
    const dx = tp.x - pos.x;
    const dz = tp.z - pos.z;
    if (Math.hypot(dx, dz) < 0.05) continue;
    angles.push(Math.atan2(-dx, -dz));
  }
  if (angles.length < 2) {
    return { spreadRad: 0, openGapYaw: 0, isSurrounded: false };
  }
  angles.sort((a, b) => a - b);

  const TWO_PI = Math.PI * 2;
  let maxGap = -1;
  let openGapYaw = 0;
  for (let i = 0; i < angles.length; i++) {
    const cur = angles[i];
    const next = i + 1 < angles.length ? angles[i + 1] : angles[0] + TWO_PI;
    const gap = next - cur;
    if (gap > maxGap) {
      maxGap = gap;
      let mid = cur + gap / 2;
      while (mid > Math.PI) mid -= TWO_PI;
      while (mid < -Math.PI) mid += TWO_PI;
      openGapYaw = mid;
    }
  }

  const spreadRad = Math.max(0, TWO_PI - maxGap);
  // Bị kẹp sườn / bọc hậu khi bầy quái trải rộng hơn ~123 độ (2.15 rad)
  return {
    spreadRad,
    openGapYaw,
    isSurrounded: spreadRad > 2.15,
  };
}

/**
 * Tính chiều strafe (-1 trái, +1 phải, 0 giữ nguyên, null khi bị kẹp 2 đầu) để dùng quái cận chiến làm "lá chắn thịt"
 * chắn giữa bot và xạ thủ (Skeleton/Pillager) -> đỡ tên tự nhiên và kích hoạt quái tự bắn nhau!
 */
function computeMeatShieldStrafeDir(pos, meleeTarget, shooter, normalizeAngleFn) {
  const mp = meleeTarget?.entity?.position || meleeTarget?.position;
  const sp = shooter?.entity?.position || shooter?.position;
  if (!pos || !mp || !sp) return null;

  const yawM = Math.atan2(-(mp.x - pos.x), -(mp.z - pos.z));
  const yawS = Math.atan2(-(sp.x - pos.x), -(sp.z - pos.z));
  const rel = normalizeAngleFn(yawS - yawM);
  const absRel = Math.abs(rel);

  // Xạ thủ nằm ngược phía sau lưng -> đang bị kẹp 2 đầu, cần lách thoát khe mở thay vì đứng chắn
  if (absRel > 2.15) return null;
  // Quái cận chiến đã nằm gần như thẳng hàng giữa bot và xạ thủ -> giữ góc!
  if (absRel < 0.16) return 0;
  // Minecraft yaw: +yaw là bên trái -> xạ thủ lệch trái so với quái cận chiến thì bot lách PHẢI (+1) để đưa quái chắn ngang!
  return rel > 0 ? 1 : -1;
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
    inspectUnderwaterCeiling,
    findUnderwaterAirEscape,
    findBestShoreDirection,
    isDirectionSafeStep,
    checkDirectGroundPath,
    isWaypointReached,
    evaluateStepUpSteering,
    findPath3D,
    carveEscapeStep3D,
    equipBestToolForBlock,
    digBlockReliably,
    pathExecutor,
    blockPlacer,
    isDiggingBusy,
    isSuppressingItemPickup,
    getBlockSafe,
    isHazardBlock,
    isSolidBlock,
    isWaterBlock,
    isPassableBlock,
    triggerShortJump,
    setManualLookLock,
    setLookTarget,
    allowedChatOwners = [],
    onPvpHuntEnded,
  } = deps;

  function normalizeOwnerKey(name) {
    return String(name || '').trim().replace(/^\.+/, '').toLowerCase();
  }

  const adminOwnerSet = new Set(
    (Array.isArray(allowedChatOwners) ? allowedChatOwners : [])
      .map((s) => normalizeOwnerKey(s))
      .filter(Boolean)
  );
  let bodyguardOwnerName = null;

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

  // Trạng thái chiến thuật: lùi hồi máu, W-tap đẩy lùi, Creeper hit-and-run, khiên tay phụ, né tên zig-zag
  let retreatUntil = 0;
  let retreatProgressAt = 0;
  let retreatLastX = 0;
  let retreatLastZ = 0;
  let corneredFightUntil = 0;
  let creeperRetreatUntil = 0;
  const creeperCloseSince = new Map();
  let wTapUntil = 0;
  let sprintResetUntil = 0;
  let critJumpAirStartAt = 0;
  let postHitBackUntil = 0;
  let shieldBlockingUntil = 0;
  let shieldCooldownUntil = 0;
  let shieldDisabledUntil = 0;
  let shieldActive = false;
  let lastKnownHealth = typeof bot.health === 'number' ? bot.health : 20;
  let lastDamagedAt = 0;
  let rangedZigZagDir = Math.random() < 0.5 ? -1 : 1;
  let rangedZigZagUntil = 0;
  let lastProjectileFlipAt = 0;
  let lastMemoryPruneAt = 0;

  // Trạng thái PvP quản trị viên:
  // - pvpRetaliationEnabled: bật qua lệnh !pvp -> ai đánh bot đều bị quật lại (kể cả quản trị viên nếu đang Sinh tồn, trừ khi quản trị viên đang Sáng tạo!)
  // - pvpHuntTargetName / pvpHuntTargetList: mục tiêu bị chỉ định qua lệnh !danh <tên> / !pvp <tên> / !pvp team / !pvp ffa
  let pvpRetaliationEnabled = false;
  let pvpHuntTargetName = null;
  let pvpHuntTargetList = [];
  let pvpHuntMode = 'single'; // 'single' | 'team' | 'ffa'
  let pvpRetaliateTargetName = null;
  let pvpRetaliateUntil = 0;
  const lastPlayerSwingAt = new Map();

  function normalizeTargetKey(name) {
    return String(name || '').trim().replace(/^\.+/, '').toLowerCase();
  }

  function hasActivePvpHunt() {
    return Boolean(pvpHuntTargetName || pvpHuntTargetList.length > 0);
  }

  let lastFastWeaponEquipAt = 0;

  const pvpSkills = createPvpSkillsController(bot, {
    log,
    isAlive,
    isShuttingDown,
    getBlockSafe,
    isPassableBlock,
    isSolidBlock: typeof isSolidBlock === 'function' ? isSolidBlock : (b) => Boolean(b && !isPassableBlock(b)),
    isWaterBlock: typeof isWaterBlock === 'function' ? isWaterBlock : (b) => Boolean(b && (b.name === 'water' || b.name === 'flowing_water')),
    isOpenToSky,
    isDirectionSafeStep,
    normalizeAngle,
    triggerShortJump,
    setManualLookLock,
    setLookTarget,
    equipBestWeapon: (opts) => equipBestWeaponFast(opts),
  });

  function isAdminPlayer(name) {
    if (!name || adminOwnerSet.size === 0) return false;
    return adminOwnerSet.has(normalizeOwnerKey(name));
  }

  function addAdminOwner(name) {
    const clean = normalizeOwnerKey(name);
    if (!clean) return false;
    adminOwnerSet.add(clean);
    return true;
  }

  function removeAdminOwner(name) {
    const clean = normalizeOwnerKey(name);
    if (!clean) return false;
    return adminOwnerSet.delete(clean);
  }

  function setBodyguardTarget(playerName) {
    bodyguardOwnerName = playerName ? String(playerName).trim() : null;
    if (
      bodyguardOwnerName &&
      pvpRetaliateTargetName &&
      normalizeOwnerKey(pvpRetaliateTargetName) === normalizeOwnerKey(bodyguardOwnerName)
    ) {
      pvpRetaliateTargetName = null;
      pvpRetaliateUntil = 0;
    }
    return bodyguardOwnerName;
  }

  // Ghi nhớ quái trung lập (Enderman, Zombified Piglin, Iron Golem...) vừa tấn công bot để đánh trả tự vệ
  const aggroNeutralMobUntil = new Map();

  function isAggroNeutralMob(entity, now = Date.now()) {
    if (!entity || !entity.name || !NEUTRAL_RETALIATE_MOBS.has(entity.name)) return false;
    const exp = aggroNeutralMobUntil.get(entity.id) || 0;
    return exp > now;
  }

  function markClosestNeutralMobAttacker(pos, now = Date.now()) {
    if (!pos || !bot.entities) return null;
    let closest = null;
    let bestDist = 5.6;
    for (const id in bot.entities) {
      const e = bot.entities[id];
      if (!e || e === bot.entity || !e.position || !e.name) continue;
      if (!NEUTRAL_RETALIATE_MOBS.has(e.name)) continue;
      const d = Math.hypot(e.position.x - pos.x, e.position.z - pos.z);
      const dy = Math.abs(e.position.y - pos.y);
      const reachLimit = e.name === 'enderman' ? 5.6 : 4.8;
      if (d <= reachLimit && dy <= 3.8 && d < bestDist) {
        bestDist = d;
        closest = e;
      }
    }
    if (closest) {
      const wasActive = (aggroNeutralMobUntil.get(closest.id) || 0) > now;
      aggroNeutralMobUntil.set(closest.id, now + 22000);
      if (!wasActive) {
        log('COMBAT', `Bị ${closest.name} tấn công (cách ${bestDist.toFixed(1)} block) — kích hoạt đánh trả tự vệ!`);
      }
    }
    return closest;
  }

  function clearActiveMobTarget() {
    activeMobId = null;
    aggroNeutralMobUntil.clear();
    clearChasePath();
  }

  function findRecentPlayerAttacker(pos, now) {
    if (!pos || !bot.players) return null;
    // Ưu tiên 1: Người chơi vừa vung tay trong 1.2 giây gần nhất trong tầm cận chiến (tính theo vị trí HIỆN TẠI!)
    let bestSurvSwing = null;
    let bestSurvScore = -Infinity;
    let fallbackCreativeSwing = null;
    for (const [lower, info] of lastPlayerSwingAt.entries()) {
      if (now - info.at > 1200) {
        lastPlayerSwingAt.delete(lower);
        continue;
      }
      const pEntry = bot.players[info.name] || Object.values(bot.players).find((p) => p?.username?.toLowerCase() === lower);
      const livePos = pEntry?.entity?.position;
      const liveDist = livePos ? Math.hypot(livePos.x - pos.x, livePos.z - pos.z) : info.dist;
      if (liveDist > 6.8) continue;

      if (isPlayerCreativeOrSpectator(bot, info.name)) {
        if (!fallbackCreativeSwing) fallbackCreativeSwing = info.name;
        continue;
      }
      // Ưu tiên người vung tay gần nhất và mới nhất
      const score = (1200 - (now - info.at)) * 0.01 - liveDist;
      if (score > bestSurvScore) {
        bestSurvScore = score;
        bestSurvSwing = info.name;
      }
    }
    if (bestSurvSwing) return bestSurvSwing;
    // Nếu chỉ có người chơi Sáng tạo/Khán giả vừa vung tay -> trả về ngay để bỏ qua, KHÔNG đổ oan cho người Sinh tồn đứng gần!
    if (fallbackCreativeSwing) return fallbackCreativeSwing;

    // Ưu tiên 2: Người chơi Sinh tồn ở tầm gần/trung (<= 24 block) đang cầm cung/nỏ/đinh ba/vũ khí (khi không có ai vung tay cận chiến)
    let bestFallback = null;
    let bestFallbackDist = Infinity;
    for (const [name, p] of Object.entries(bot.players)) {
      if (!name || name === bot.username || !p?.entity?.position) continue;
      if (isPlayerCreativeOrSpectator(bot, name)) continue;
      const e = p.entity;
      const dist = Math.hypot(e.position.x - pos.x, e.position.z - pos.z);
      const dy = Math.abs(e.position.y - pos.y);
      if (dist > 24 || dy > 10) continue;
      const heldName = e.heldItem?.name || e.equipment?.[0]?.name || '';
      const hasRanged = heldName === 'bow' || heldName === 'crossbow' || heldName === 'trident' || heldName === 'wind_charge';
      if (dist <= 5.2 || (hasRanged && dist <= 24)) {
        if (dist < bestFallbackDist) {
          bestFallbackDist = dist;
          bestFallback = name;
        }
      }
    }
    return bestFallback || fallbackCreativeSwing;
  }

  function hasAxeThreatNear(pos, maxDist = 5.5) {
    if (!pos || !bot.entities) return false;
    for (const id of Object.keys(bot.entities)) {
      const e = bot.entities[id];
      if (!e || e === bot.entity || !e.position) continue;
      const dist = Math.hypot(e.position.x - pos.x, e.position.z - pos.z);
      const dy = Math.abs(e.position.y - pos.y);
      if (dist > maxDist || dy > 3.5) continue;
      if (e.name === 'vindicator') return true;
      if (e.type === 'player' || e.name === 'player') {
        const mainHandName = e.heldItem?.name || e.equipment?.[0]?.name || '';
        if (mainHandName.endsWith('_axe')) return true;
      }
    }
    return false;
  }

  if (bot && typeof bot.on === 'function') {
    bot.on('entitySwingArm', (entity) => {
      if (!isAlive() || isShuttingDown() || !entity || entity === bot.entity) return;
      if (entity.type !== 'player' || !entity.username || !entity.position || !bot.entity?.position) return;
      const dist = Math.hypot(
        entity.position.x - bot.entity.position.x,
        entity.position.z - bot.entity.position.z
      );
      if (dist <= 6.8) {
        lastPlayerSwingAt.set(entity.username.toLowerCase(), {
          name: entity.username,
          at: Date.now(),
          dist,
        });
      }
    });

    bot.on('health', () => {
      if (!isAlive() || isShuttingDown()) return;
      const now = Date.now();
      const h = typeof bot.health === 'number' ? bot.health : lastKnownHealth;
      if (h < lastKnownHealth - 0.1) {
        lastDamagedAt = now;
        // Đảo chiều né ngay khi trúng tên/đòn để cắt hướng ngắm của quái tầm xa & đổi nhịp strafe PvP
        rangedZigZagDir = -rangedZigZagDir;
        rangedZigZagUntil = lastDamagedAt + randomInt(420, 740);
        combatStrafeDir = -combatStrafeDir;
        combatStrafeUntil = lastDamagedAt + randomInt(320, 560);
        // Nếu vừa mất máu mạnh hoặc Totem vỡ -> kiểm tra bọc Totem mới ngay!
        pvpSkills.ensureTotemOffhandUrgent(now);

        // Nếu đang giơ khiên mà vẫn mất máu: kiểm tra ngay khiên có vừa vỡ hoặc bị rìu (player/Vindicator) phá không!
        if (shieldActive) {
          if (!hasHealthyShieldInOffhand()) {
            releaseShield();
            log('COMBAT', 'Khiên vừa vỡ hoặc không còn ở tay phụ — lập tức hạ thế đỡ, chuyển sang né di chuyển!');
            equipBestGearIfAvailable({ includeWeapon: false }).catch(() => {});
          } else if (bot.entity?.position && hasAxeThreatNear(bot.entity.position, 5.5)) {
            shieldDisabledUntil = now + 5200;
            releaseShield();
            log('COMBAT', 'Khiên bị đối thủ cầm rìu phá (vô hiệu hóa 5 giây) — không đỡ nữa, chuyển né di chuyển!');
          }
        }

        // Nếu vừa bị quái trung lập (Enderman, Zombified Piglin, Iron Golem...) đập trúng -> đánh trả tự vệ ngay!
        if (bot.entity?.position) {
          markClosestNeutralMobAttacker(bot.entity.position, now);
        }

        // Chế độ PvP phản công (!pvp): ai đụng bot là quật lại — trừ quản trị viên đang Sáng tạo và trừ chủ đang Hộ vệ!
        if (pvpRetaliationEnabled && bot.entity?.position) {
          const attacker = findRecentPlayerAttacker(bot.entity.position, now);
          if (attacker) {
            const isProtectedOwner =
              Boolean(bodyguardOwnerName) &&
              attacker.toLowerCase() === bodyguardOwnerName.toLowerCase();
            const attackerInCreative = isPlayerCreativeOrSpectator(bot, attacker);
            const attackerIsAdmin = isAdminPlayer(attacker);
            if (isProtectedOwner) {
              // Không bao giờ phản công lại chính chủ đang được hộ vệ
            } else if (attackerInCreative) {
              log(
                'PVP',
                attackerIsAdmin
                  ? `Quản trị viên ${attacker} đang ở chế độ Sáng tạo — bỏ qua, không đánh trả.`
                  : `Người chơi ${attacker} đang ở chế độ Sáng tạo — bỏ qua.`
              );
            } else {
              const isNewRetaliate = !pvpRetaliateTargetName || pvpRetaliateTargetName.toLowerCase() !== attacker.toLowerCase();
              pvpRetaliateTargetName = attacker;
              pvpRetaliateUntil = now + 30000;
              if (isNewRetaliate) {
                log(
                  'PVP',
                  `${attackerIsAdmin ? 'Quản trị viên' : 'Người chơi'} ${attacker} vừa tấn công — kích hoạt PvP quật lại toàn lực!`
                );
              }
            }
          }
        }
      }
      lastKnownHealth = h;
    });

    // Bắt tín hiệu chuẩn Minecraft Java (entity status 30 = SHIELD_DISABLE) khi player/Vindicator chặt rìu vô hiệu hóa khiên
    bot.on('entityStatus', (entity, status) => {
      if (!isAlive() || isShuttingDown()) return;
      if (entity === bot.entity && status === 30) {
        shieldDisabledUntil = Date.now() + 5200;
        releaseShield();
        log('COMBAT', 'Server báo khiên vừa bị vô hiệu hóa 5 giây — hủy đỡ khiên, chuyển hoàn toàn sang né di chuyển!');
      } else if (entity === bot.entity && status === 35) {
        // Status 35 = TOTEM_OF_UNDYING kích hoạt -> lập tức bọc Totem dự phòng vào tay phụ!
        pvpSkills.ensureTotemOffhandUrgent(Date.now());
      }
    });
  }

  if (bot?._client && typeof bot._client.on === 'function') {
    bot._client.on('set_cooldown', (packet) => {
      if (!isAlive() || isShuttingDown() || !packet) return;
      const ticks = Number(packet.cooldownTicks || 0);
      if (ticks <= 0) return;
      const shieldItemId = bot.registry?.itemsByName?.shield?.id;
      const isShieldPacket =
        (typeof shieldItemId === 'number' && packet.itemID === shieldItemId) ||
        (shieldActive && hasHealthyShieldInOffhand());
      if (isShieldPacket) {
        shieldDisabledUntil = Date.now() + ticks * 50 + 200;
        releaseShield();
        log('COMBAT', `Khiên đang trong thời gian hồi vô hiệu hóa (${(ticks / 20).toFixed(1)}s) — tạm tắt đỡ khiên.`);
      }
    });
  }

  // Bỏ qua tạm thời quái bị tường/hàng rào/vách đá chặn không tới được trong 14 giây
  const unreachableTargets = new Map();

  // Bộ nhớ đường đi Micro-A* 3D giữ đà mượt (không xóa đường gây khựng)
  let chasePath = [];
  let chasePathIdx = 0;
  let chasePathPlanAt = 0;
  let chaseGoalX = 0;
  let chaseGoalY = 0;
  let chaseGoalZ = 0;

  let steerProgressAt = 0;
  let steerLastX = 0;
  let steerLastZ = 0;
  let lastSteerCarveAt = 0;
  // Ghi nhớ hướng cua vòng khi gặp tường/góc để tránh lắc trái-phải liên tục tại chỗ
  let steerLastChosenYaw = null;
  let steerLastSide = 0;
  let steerLastTurnAt = 0;
  let steerWallHoldUntil = 0;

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

  function hasHealthyShieldInOffhand() {
    try {
      const offhandSlot = bot.inventory?.slots?.[45];
      return getShieldRemainingDurability(offhandSlot) > 0;
    } catch {
      return false;
    }
  }

  function isShieldUsable(now = Date.now()) {
    if (now < shieldDisabledUntil) return false;
    return hasHealthyShieldInOffhand();
  }

  function hasSpareHealthyShieldInInventory() {
    try {
      const items = bot.inventory?.items?.() || [];
      return items.some((it) => it && it.name === 'shield' && getShieldRemainingDurability(it) > 0);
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

  function isMainHandProtected() {
    return Boolean(
      isEating ||
      bot.targetDigBlock ||
      (typeof isDiggingBusy === 'function' && isDiggingBusy()) ||
      (pathExecutor && (pathExecutor.isBusy() || (typeof pathExecutor.isDigging === 'function' && pathExecutor.isDigging()))) ||
      (blockPlacer && blockPlacer.isBusy()) ||
      pvpSkills.isHandUtilityBusy()
    );
  }

  /**
   * Đổi sang vũ khí cận chiến mạnh nhất TỨC THÌ (0ms, không bị kẹt bởi equipBusy hay chờ mặc giáp):
   * - TUYỆT ĐỐI KHÔNG cướp đồ trên tay chính khi đang đào block, đặt Obsidian/Crystal, Ninja Bridge, ném Pearl, múc xô hay dùng kỹ năng PvP!
   */
  async function equipBestWeaponFast(opts = {}) {
    if (
      isEating ||
      !bot.inventory ||
      typeof bot.equip !== 'function' ||
      (!opts.force && isMainHandProtected())
    ) {
      return false;
    }
    try {
      const items = bot.inventory.items();
      if (!items || items.length === 0) return false;
      const heldScore = getCombatHandScore(bot.heldItem);
      let bestWeapon = null;
      let bestWeaponScore = heldScore;
      for (let i = 0; i < items.length; i++) {
        const sc = getCombatHandScore(items[i]);
        if (sc > bestWeaponScore) {
          bestWeaponScore = sc;
          bestWeapon = items[i];
        }
      }
      if (bestWeapon && bestWeapon.name !== bot.heldItem?.name) {
        if (!opts.force && isMainHandProtected()) return false;
        lastFastWeaponEquipAt = Date.now();
        await bot.equip(bestWeapon, 'hand');
        return true;
      }
    } catch {
      // ignore
    }
    return false;
  }

  function hasBetterWeaponThanHeld() {
    try {
      const items = bot.inventory?.items?.();
      if (!items || items.length === 0) return false;
      const heldScore = getCombatHandScore(bot.heldItem);
      for (let i = 0; i < items.length; i++) {
        if (getCombatHandScore(items[i]) > heldScore) return true;
      }
    } catch {
      // ignore
    }
    return false;
  }

  function getActivePvpEnemyEntry(pos) {
    if (!pos || !bot.players) return null;
    const now = Date.now();
    const selfKey = normalizeTargetKey(bot.username);
    const candidateSet = new Set();
    const candidates = [];
    const pushCand = (n) => {
      const k = normalizeTargetKey(n);
      if (!k || (selfKey && k === selfKey) || candidateSet.has(k)) return;
      candidateSet.add(k);
      candidates.push(k);
    };
    if (pvpHuntTargetList.length > 0) {
      for (let i = 0; i < pvpHuntTargetList.length; i++) pushCand(pvpHuntTargetList[i]);
    } else if (pvpHuntTargetName) {
      pushCand(pvpHuntTargetName);
    }
    if (pvpRetaliationEnabled && pvpRetaliateTargetName && now < pvpRetaliateUntil) {
      pushCand(pvpRetaliateTargetName);
    }
    let best = null;
    for (let i = 0; i < candidates.length; i++) {
      const targetKey = candidates[i];
      for (const [name, p] of Object.entries(bot.players)) {
        if (normalizeTargetKey(name) !== targetKey) continue;
        if (!p || !p.entity || !p.entity.position) continue;
        if (isPlayerCreativeOrSpectator(bot, name)) continue;
        const dist = Math.hypot(p.entity.position.x - pos.x, p.entity.position.z - pos.z);
        if (!best || dist < best.dist) {
          best = { entity: p.entity, name, dist, isPlayer: true };
        }
      }
    }
    return best;
  }

  async function equipBestGearIfAvailable(options = {}) {
    if (isEating || equipBusy || !bot.inventory || typeof bot.equip !== 'function') return;
    // KHÔNG bao giờ cướp khối xây dựng/công cụ/khiên/cung/crystal trên tay chính khi bot đang đào, đặt khối leo hoặc dùng kỹ năng PvP!
    const includeWeapon = options.includeWeapon !== false && !isMainHandProtected();
    equipBusy = true;
    try {
      await equipBestArmorIfAvailable();

      const stillBusyAfterArmor = isMainHandProtected();
      const items = bot.inventory.items();
      if (includeWeapon && !stillBusyAfterArmor && items && items.length > 0) {
        const heldScore = getCombatHandScore(bot.heldItem);
        let bestWeapon = null;
        let bestWeaponScore = heldScore;
        for (let i = 0; i < items.length; i++) {
          const sc = getCombatHandScore(items[i]);
          if (sc > bestWeaponScore) {
            bestWeaponScore = sc;
            bestWeapon = items[i];
          }
        }
        if (bestWeapon) {
          await bot.equip(bestWeapon, 'hand');
          log('GEAR', `Đã trang bị ${getWeaponTier(bestWeapon) >= 1 ? 'vũ khí' : 'công cụ tạm thay vũ khí'}: ${bestWeapon.name}.`);
        }
      }

      if (!hasTotemInOffhand() && !hasHealthyShieldInOffhand() && items && items.length > 0) {
        const totem = items.find((it) => it.name === 'totem_of_undying');
        let bestShield = null;
        let bestShieldDur = 0;
        for (let i = 0; i < items.length; i++) {
          const dur = getShieldRemainingDurability(items[i]);
          if (dur > bestShieldDur) {
            bestShieldDur = dur;
            bestShield = items[i];
          }
        }
        const offhandPick = totem || bestShield;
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
    if (
      isEating ||
      !isShieldUsable(now) ||
      shieldActive ||
      now < shieldCooldownUntil ||
      (bot.entity?.position && hasAxeThreatNear(bot.entity.position, 5.5))
    ) {
      return false;
    }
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
   * Kiểm tra tầm nhìn 3D nhanh từ 1 điểm bất kỳ tới 1 mục tiêu (4 điểm mẫu).
   * Bỏ qua cỏ cao/hoa/lá cây/tuyết mỏng để không bị chặn giả khi đang đánh nhau dưới tán cây!
   */
  function isOpaqueCombatBlocker(blk) {
    if (!blk || !blk.name) return false;
    if (isPassableBlock(blk)) return false;
    const n = blk.name;
    if (
      n.includes('leaves') ||
      n === 'vine' ||
      n === 'sweet_berry_bush' ||
      n === 'cobweb' ||
      n.includes('grass') ||
      n.includes('fern') ||
      n.includes('flower') ||
      n.includes('sapling') ||
      n === 'snow' ||
      n === 'sugar_cane'
    ) {
      return false;
    }
    return true;
  }

  function hasLineOfSightToPoint3D(fromPos, tgtX, tgtY, tgtZ) {
    if (!getBlockSafe || !isPassableBlock || !fromPos) return true;
    const eyeX = fromPos.x;
    const eyeY = fromPos.y + 1.62;
    const eyeZ = fromPos.z;
    const samples = [0.18, 0.34, 0.5, 0.66, 0.82, 0.92];
    for (let i = 0; i < samples.length; i++) {
      const t = samples[i];
      const sx = eyeX + (tgtX - eyeX) * t;
      const sy = eyeY + (tgtY - eyeY) * t;
      const sz = eyeZ + (tgtZ - eyeZ) * t;
      const blk = getBlockSafe(bot, sx, sy, sz);
      if (isOpaqueCombatBlocker(blk)) {
        return false;
      }
    }
    return true;
  }

  /**
   * Kiểm tra tầm nhìn 3D đa điểm (ngực 0.55 -> đầu 0.88 -> chân 0.22):
   * Khi bị giam trong hố/lồng mà đối thủ thò đầu hoặc chân qua mép/khe hở 1 block, bot vẫn nhìn thấy & đánh trả tức thì!
   */
  function findVisibleAimHeightRatio(fromPos, targetPos, targetHeight = 1.8) {
    if (!getBlockSafe || !isPassableBlock || !fromPos || !targetPos) return 0.55;
    const ratios = [0.55, 0.88, 0.22];
    for (let i = 0; i < ratios.length; i++) {
      const r = ratios[i];
      if (hasLineOfSightToPoint3D(fromPos, targetPos.x, targetPos.y + targetHeight * r, targetPos.z)) {
        return r;
      }
    }
    return null;
  }

  function hasLineOfSightFromPoint(fromPos, targetPos, targetHeight = 1.8) {
    return findVisibleAimHeightRatio(fromPos, targetPos, targetHeight) !== null;
  }

  /**
   * Kiểm tra tầm nhìn 3D đa điểm (ngực/đầu/chân) tránh đánh xuyên tường kín, nhưng luôn phản công qua khe/mép hố.
   */
  function hasLineOfSightToEntity(pos, target) {
    if (!target || !target.position) return true;
    const targetHeight = typeof target.height === 'number' && target.height > 0.3 ? target.height : 1.8;
    return hasLineOfSightFromPoint(pos, target.position, targetHeight);
  }

  /**
   * Kiểm tra Creeper có đang phồng lên chuẩn bị phát nổ hay không (tương thích đa phiên bản MC 1.16–1.21).
   */
  function isCreeperFusing(creeperEntity, dist, now) {
    if (!creeperEntity) return false;
    try {
      const meta = creeperEntity.metadata;
      if (Array.isArray(meta)) {
        // MC 1.17-1.21: index 16 = fuse state (1 = fusing, -1 = idle), index 18 = ignited
        if (meta[16] === 1 || meta[18] === true) return true;
      }
    } catch {
      // ignore
    }
    if (dist <= 3.35) {
      const firstClose = creeperCloseSince.get(creeperEntity.id) || now;
      if (!creeperCloseSince.has(creeperEntity.id)) {
        creeperCloseSince.set(creeperEntity.id, now);
      }
      // Nếu đứng dính quá sát Creeper lâu hơn 650ms -> coi như sắp nổ, phải giãn cách ngay!
      if (now - firstClose >= 650) return true;
    } else {
      creeperCloseSince.delete(creeperEntity.id);
    }
    return false;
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
      // Đang cua ngang 45°-123° -> lách ngang nếu thoáng; nếu vướng tường cầu thang hẹp thì tạm giảm tiến để xoay dứt khoát không đập tường lắc trái-phải!
      const goLeft = signedErr > 0;
      const sideYaw = normalizeAngle(bot.entity.yaw + (goLeft ? Math.PI / 2 : -Math.PI / 2));
      const sideSafe = isDirectionSafeStep(bot, pos, sideYaw, 0.9, requireOpenSky).safe;
      bot.setControlState('back', false);
      bot.setControlState('sprint', false);
      bot.setControlState('forward', sideSafe ? absErr < 1.35 : absErr < 0.95);
      bot.setControlState('left', sideSafe && goLeft);
      bot.setControlState('right', sideSafe && !goLeft);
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

    // Chỉ nhảy khi thực sự cần leo bậc cao 1 khối và đã xoay mặt đủ thẳng về tâm bậc
    if (firstKind === 'step_up' && bot.entity.onGround && absErr < 0.78) {
      bot.setControlState('sprint', false);
      triggerShortJump(320);
    }
  }

  let lastWaterWarnAt = 0;
  let waterDiggingBusy = false;
  let lastWaterDigAt = 0;
  let waterEscapeTrackAt = 0;
  let waterEscapeOriginX = 0;
  let waterEscapeOriginZ = 0;
  let lastWaterBucketAirAt = 0;

  const WATER_UNBREAKABLE_KEYWORDS = [
    'bedrock',
    'barrier',
    'command_block',
    'end_portal',
    'nether_portal',
    'reinforced_deepslate',
    'spawner',
    'structure_block',
    'jigsaw',
  ];

  const WATER_SOFT_CEILING_KEYWORDS = [
    'lily_pad',
    'ice',
    'frosted_ice',
    'packed_ice',
    'leaves',
    'dirt',
    'grass_block',
    'sand',
    'gravel',
    'clay',
    'mud',
    'snow',
    'moss',
    'wool',
    'glass',
    'planks',
    'slab',
    'trapdoor',
    'log',
    'stone',
    'cobblestone',
    'deepslate',
  ];

  function getWaterStatus(pos) {
    if (!pos) {
      return {
        inWater: false,
        headSubmerged: false,
        deepWater: false,
        immediateCeiling: false,
        immediateCeilingBlock: null,
        ceilingBlocked: false,
        overheadCeilingY: null,
        overheadCeilingBlock: null,
        surfaceAirY: null,
        oxygen: 20,
      };
    }
    const feetBlk = getBlockSafe(bot, pos.x, pos.y, pos.z);
    const headBlk = getBlockSafe(bot, pos.x, pos.y + 1, pos.z);
    const aboveBlk = getBlockSafe(bot, pos.x, pos.y + 2, pos.z);
    const headSubmerged = Boolean(isWaterBlock(headBlk));
    const inWater = Boolean(bot.entity?.isInWater || isWaterBlock(feetBlk) || headSubmerged);
    const deepWater = Boolean(headSubmerged && isWaterBlock(aboveBlk));

    let ceilInfo = null;
    if (inWater && typeof inspectUnderwaterCeiling === 'function') {
      ceilInfo = inspectUnderwaterCeiling(bot, pos);
    }
    const immediateCeiling = ceilInfo
      ? ceilInfo.immediateCeiling
      : Boolean(inWater && aboveBlk && !isPassableBlock(aboveBlk) && !isWaterBlock(aboveBlk));
    const ceilingBlocked = ceilInfo
      ? ceilInfo.overheadCeiling
      : immediateCeiling;

    const oxygen = typeof bot.oxygenLevel === 'number' ? bot.oxygenLevel : 20;
    return {
      inWater,
      headSubmerged,
      deepWater,
      immediateCeiling,
      immediateCeilingBlock: ceilInfo?.immediateCeilingBlock || (immediateCeiling ? aboveBlk : null),
      ceilingBlocked,
      overheadCeilingY: ceilInfo?.overheadCeilingY ?? null,
      overheadCeilingBlock: ceilInfo?.overheadCeilingBlock || (immediateCeiling ? aboveBlk : null),
      surfaceAirY: ceilInfo?.surfaceAirY ?? null,
      oxygen,
    };
  }

  function isBreakableWaterObstacle(block, allowPlayerBlocks = false) {
    if (!block || !block.position || !block.name) return false;
    if (isPassableBlock(block) || isWaterBlock(block)) return false;
    if (typeof isHazardBlock === 'function' && isHazardBlock(block)) return false;
    const name = String(block.name).toLowerCase();
    for (let i = 0; i < WATER_UNBREAKABLE_KEYWORDS.length; i++) {
      if (name.includes(WATER_UNBREAKABLE_KEYWORDS[i])) return false;
    }
    if (name.includes('obsidian') || name.includes('ancient_debris')) {
      const items = bot.inventory && typeof bot.inventory.items === 'function' ? bot.inventory.items() : [];
      const hasStrongPick = items.some((it) => it?.name === 'diamond_pickaxe' || it?.name === 'netherite_pickaxe');
      if (!hasStrongPick) return false;
    }
    // Không bao giờ đập khối trần nếu ngay phía trên nó là dung nham!
    const above = getBlockSafe(bot, block.position.x, block.position.y + 1, block.position.z);
    if (above && (above.name === 'lava' || above.name === 'flowing_lava')) {
      return false;
    }
    if (!allowPlayerBlocks) {
      if (
        name.includes('chest') ||
        name.includes('shulker') ||
        name.includes('furnace') ||
        name.includes('anvil') ||
        name.includes('beacon') ||
        name.includes('bed')
      ) {
        return false;
      }
    }
    return true;
  }

  function scoreWaterBreakBlock(block, pos, isDirectOverhead) {
    const name = String(block.name || '').toLowerCase();
    const centerX = block.position.x + 0.5;
    const centerY = block.position.y + 0.5;
    const centerZ = block.position.z + 0.5;
    const eyeY = pos.y + 1.62;
    const dist = Math.hypot(centerX - pos.x, centerY - eyeY, centerZ - pos.z);
    if (dist > 4.25) return -9999;

    let score = isDirectOverhead ? 90 : 40;
    score -= dist * 16;

    // Ưu tiên cực mạnh khối trần mà ngay trên nó đã là không khí thoáng!
    const above = getBlockSafe(bot, block.position.x, block.position.y + 1, block.position.z);
    if (above && !isWaterBlock(above) && isPassableBlock(above) && !(typeof isHazardBlock === 'function' && isHazardBlock(above))) {
      score += 85;
    }

    const softIdx = WATER_SOFT_CEILING_KEYWORDS.findIndex((kw) => name.includes(kw));
    if (softIdx !== -1) {
      score += Math.max(8, 52 - softIdx * 2);
    }
    if (typeof block.hardness === 'number' && Number.isFinite(block.hardness)) {
      score -= Math.min(45, block.hardness * 5);
    }
    return score;
  }

  function pickUnderwaterBreakCandidate(pos, ws, allowPlayerBlocks = false) {
    const bx = Math.floor(pos.x);
    const by = Math.floor(pos.y);
    const bz = Math.floor(pos.z);

    const seen = new Set();
    const candidates = [];
    const addCandidate = (blk, isDirectOverhead) => {
      if (!blk || !blk.position) return;
      const key = `${blk.position.x},${blk.position.y},${blk.position.z}`;
      if (seen.has(key)) return;
      seen.add(key);
      if (!isBreakableWaterObstacle(blk, allowPlayerBlocks)) return;
      const score = scoreWaterBreakBlock(blk, pos, isDirectOverhead);
      if (score > -500) {
        candidates.push({ block: blk, score, isDirectOverhead });
      }
    };

    // 1. Ưu tiên tuyệt đối khối chắn trực tiếp ngay đỉnh đầu / góc hitbox / cột nước phía trên
    addCandidate(ws.immediateCeilingBlock, true);
    addCandidate(ws.overheadCeilingBlock, true);
    addCandidate(getBlockSafe(bot, bx, by + 2, bz), true);
    addCandidate(getBlockSafe(bot, bx, by + 3, bz), true);

    // 2. Các khối trần kế bên ở độ cao y+2 (trường hợp trần trực tiếp không đập được hoặc có chỗ mỏng hơn sát bên)
    const sideOffsets = [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ];
    for (let i = 0; i < sideOffsets.length; i++) {
      const [dx, dz] = sideOffsets[i];
      addCandidate(getBlockSafe(bot, bx + dx, by + 2, bz + dz), true);
    }

    if (candidates.length > 0) {
      candidates.sort((a, b) => b.score - a.score);
      return candidates[0].block;
    }

    // 3. Dự phòng khi trần trên đầu là bedrock/không thể đập: đập vách ngang ở tầm đầu để khoét lối thoát bên hông!
    for (let i = 0; i < sideOffsets.length; i++) {
      const [dx, dz] = sideOffsets[i];
      addCandidate(getBlockSafe(bot, bx + dx, by + 1, bz + dz), false);
      addCandidate(getBlockSafe(bot, bx + dx, by, bz + dz), false);
    }
    if (candidates.length > 0) {
      candidates.sort((a, b) => b.score - a.score);
      return candidates[0].block;
    }
    return null;
  }

  async function tryEmergencyBucketAir(pos) {
    const now = Date.now();
    if (now - lastWaterBucketAirAt < 2400) return false;
    if (!bot.inventory || typeof bot.inventory.items !== 'function') return false;
    const emptyBucket = bot.inventory.items().find((it) => it && it.name === 'bucket');
    if (!emptyBucket) return false;

    const headBlk = getBlockSafe(bot, pos.x, pos.y + 1, pos.z);
    if (!headBlk || headBlk.name !== 'water') return false;

    lastWaterBucketAirAt = now;
    try {
      await bot.equip(emptyBucket, 'hand');
      await bot.look(bot.entity.yaw, 0.25, true).catch(() => {});
      bot.activateItem();
      setTimeout(() => {
        try {
          bot.deactivateItem();
        } catch {
          // ignore
        }
      }, 120);
      log('SURVIVAL', 'Hơi thở dưới nước nguy cấp — vừa múc nhanh túi khí bằng xô rỗng để hồi hơi thở!');
      return true;
    } catch {
      return false;
    }
  }

  async function tryBreakUnderwaterCeiling(pos, ws, allowPlayerBlocks = false) {
    if (waterDiggingBusy || !isAlive() || isShuttingDown()) return false;
    if (typeof digBlockReliably !== 'function') return false;
    const now = Date.now();
    if (now - lastWaterDigAt < 650) return false;

    const targetBlock = pickUnderwaterBreakCandidate(pos, ws, allowPlayerBlocks);
    if (!targetBlock) return false;

    waterDiggingBusy = true;
    lastWaterDigAt = now;
    setManualLookLock(true);

    try {
      if (typeof bot.stopDigging === 'function' && bot.targetDigBlock) {
        try {
          bot.stopDigging();
        } catch {
          // ignore
        }
      }

      if (typeof equipBestToolForBlock === 'function') {
        await equipBestToolForBlock(bot, targetBlock).catch(() => {});
      }

      // Giữ thân ổn định gần khối trần để không trôi khỏi tầm đập trong lúc khoan lên mặt thoáng
      try {
        bot.setControlState('forward', false);
        bot.setControlState('back', false);
        bot.setControlState('left', false);
        bot.setControlState('right', false);
        bot.setControlState('sprint', false);
        bot.setControlState('sneak', false);
        bot.setControlState('jump', false);
      } catch {
        // ignore
      }

      log(
        'SURVIVAL',
        `Bị vật cản "${targetBlock.name}" chặn trên đầu dưới nước (hơi thở ${ws.oxygen}/20) — đang đập phá mở lối lên thở!`
      );

      const digRes = await digBlockReliably(bot, targetBlock, {
        log,
        equipBestTool: equipBestToolForBlock,
        isAlive,
        isShuttingDown,
        maxWaitMs: 3600,
      });

      if (digRes?.ok) {
        // Sau khi phá thủng trần -> lập tức đẩy nhịp nổi lên để hít không khí!
        waterEscapeTrackAt = 0;
        try {
          bot.setControlState('jump', true);
        } catch {
          // ignore
        }
        return true;
      }
      return false;
    } catch {
      return false;
    } finally {
      setManualLookLock(false);
      waterDiggingBusy = false;
      lastWaterDigAt = Date.now();
    }
  }

  function swimTowardYaw(pos, desiredYaw, allowSprint = false, overrideLook = true, escapePlan = null) {
    const ws = getWaterStatus(pos);
    let plan = escapePlan;
    if (ws.ceilingBlocked && !plan && typeof findUnderwaterAirEscape === 'function') {
      plan = findUnderwaterAirEscape(bot, pos, desiredYaw);
    }

    let swimYaw = desiredYaw;
    if (ws.ceilingBlocked) {
      if (plan && plan.found) {
        swimYaw = plan.targetYaw;
      } else if (typeof findBestShoreDirection === 'function') {
        swimYaw = findBestShoreDirection(bot, pos, desiredYaw);
      }
    }

    const needDive = Boolean(plan && plan.found && plan.needDive);
    const needRise = Boolean(plan && plan.found && plan.needRise && !ws.immediateCeiling);
    // Chỉ giữ phím nhảy để nổi lên khi KHÔNG bị trần đè ngay trên đầu và KHÔNG cần lặn luồn dưới mái thấp!
    const shouldJump = needDive ? false : ws.ceilingBlocked ? needRise : true;

    if (overrideLook) {
      let pitch = 0.06;
      if (needDive) {
        pitch = -0.38;
      } else if (ws.ceilingBlocked) {
        pitch = needRise ? 0.28 : 0.0;
      } else if (ws.headSubmerged) {
        pitch = 0.34;
      }
      setLookTarget(swimYaw, pitch);
    }

    try {
      bot.setControlState('sneak', false);
      bot.setControlState('back', false);
      bot.setControlState('left', false);
      bot.setControlState('right', false);
      bot.setControlState('forward', true);
      // Không bật sprint khi đang chìm dưới nước (tránh tư thế bơi lặn chúi xuống đáy ngoài ý muốn)
      bot.setControlState('sprint', Boolean(allowSprint && !ws.headSubmerged && !ws.ceilingBlocked));
      bot.setControlState('jump', shouldJump);
    } catch {
      // ignore
    }
    return true;
  }

  /**
   * Phản xạ sinh tồn CHỐNG CHẾT ĐUỐI (ưu tiên ngay sau MLG & Khiên Crystal, chạy ở 20 TPS kể cả lúc PvP/ăn/lệnh):
   * - Nếu có vật cản trên đầu khi ngập nước: dùng BFS 3D tìm lối lách/lặn luồn ra mặt thoáng;
   *   nếu bị bít kín hoặc kẹt > 1.2s hoặc hơi thở thấp <= 10 -> tự động đập vỡ khối trần trên đầu mở lối lên thở!
   */
  function tickWaterSurvival(now = Date.now()) {
    if (!isAlive() || isShuttingDown() || !bot.entity?.position) return false;
    if (waterDiggingBusy) return true;

    const pos = bot.entity.position;
    const ws = getWaterStatus(pos);
    if (!ws.inWater) {
      waterEscapeTrackAt = 0;
      return false;
    }

    const urgentAir =
      ws.oxygen <= 10 ||
      (ws.headSubmerged && ws.oxygen <= 14) ||
      ws.deepWater ||
      (ws.headSubmerged && ws.ceilingBlocked) ||
      ws.immediateCeiling;

    if (!urgentAir) {
      waterEscapeTrackAt = 0;
      return false;
    }

    clearChasePath();

    // Khi có vật cản chặn trên đầu dưới nước: kết hợp tìm đường 3D BFS (có lặn luồn) + phát hiện đứng kẹt + đập trần thoát ngạt!
    if (ws.ceilingBlocked) {
      const escapePlan =
        typeof findUnderwaterAirEscape === 'function'
          ? findUnderwaterAirEscape(bot, pos, bot.entity.yaw)
          : { found: false, targetYaw: bot.entity.yaw, needDive: false, needRise: false, distance: Infinity };

      if (waterEscapeTrackAt === 0) {
        waterEscapeTrackAt = now;
        waterEscapeOriginX = pos.x;
        waterEscapeOriginZ = pos.z;
      }

      const elapsed = now - waterEscapeTrackAt;
      const movedHoriz = Math.hypot(pos.x - waterEscapeOriginX, pos.z - waterEscapeOriginZ);
      let stuckUnderCeiling = false;
      if (elapsed >= 1200) {
        if (movedHoriz < 0.45) {
          stuckUnderCeiling = true;
        } else {
          waterEscapeTrackAt = now;
          waterEscapeOriginX = pos.x;
          waterEscapeOriginZ = pos.z;
        }
      }

      // Hơi thở cực kỳ nguy kịch (<= 5/20) -> thử múc nhanh túi khí bằng xô rỗng nếu có!
      if (ws.oxygen <= 5 && ws.headSubmerged) {
        void tryEmergencyBucketAir(pos);
      }

      // Không có lối bơi ra mặt thoáng trong tầm 10 ô, HOẶC đang bị kẹt đứng yên dưới trần, HOẶC sắp ngạt mà lối ra còn xa -> ĐẬP TRẦN MỞ LỐI!
      const shouldBreakCeiling =
        !escapePlan.found ||
        stuckUnderCeiling ||
        (ws.headSubmerged && ws.oxygen <= 10 && escapePlan.distance >= 4);

      if (shouldBreakCeiling && now - lastWaterDigAt >= 650) {
        const allowPlayerBlocks = !escapePlan.found || ws.oxygen <= 10 || stuckUnderCeiling;
        void tryBreakUnderwaterCeiling(pos, ws, allowPlayerBlocks);
        return true;
      }

      const fallbackYaw =
        escapePlan.found
          ? escapePlan.targetYaw
          : typeof findBestShoreDirection === 'function'
            ? findBestShoreDirection(bot, pos, bot.entity.yaw)
            : bot.entity.yaw;

      swimTowardYaw(pos, fallbackYaw, false, true, escapePlan);

      if (now - lastWaterWarnAt >= 3200) {
        lastWaterWarnAt = now;
        log(
          'SURVIVAL',
          escapePlan.needDive
            ? `Có vật cản thấp trên đầu dưới nước (hơi thở ${ws.oxygen}/20) — đang lặn luồn qua mái ra mặt thoáng!`
            : `Bị vật cản trên đầu dưới nước (hơi thở ${ws.oxygen}/20) — đang bơi thoát ngang ra mặt thoáng!`
        );
      }
      return true;
    }

    waterEscapeTrackAt = 0;
    const shoreYaw =
      typeof findBestShoreDirection === 'function'
        ? findBestShoreDirection(bot, pos, bot.entity.yaw)
        : bot.entity.yaw;

    swimTowardYaw(pos, shoreYaw, false, true);

    if (now - lastWaterWarnAt >= 3500) {
      lastWaterWarnAt = now;
      log(
        'SURVIVAL',
        `Hơi thở dưới nước sâu còn ${ws.oxygen}/20 — đang nổi gấp lên mặt nước & bơi vào bờ!`
      );
    }
    return true;
  }

  function isUnderwaterEscaping() {
    if (waterDiggingBusy) return true;
    if (!isAlive() || isShuttingDown() || !bot.entity?.position) return false;
    const ws = getWaterStatus(bot.entity.position);
    if (!ws.inWater) return false;
    return Boolean(
      ws.oxygen <= 10 ||
        (ws.headSubmerged && ws.oxygen <= 14) ||
        ws.deepWater ||
        (ws.headSubmerged && ws.ceilingBlocked) ||
        ws.immediateCeiling
    );
  }

  // ---------------------------------------------------------------------------
  // Lái địa hình 3D toàn vòng 360° trong chiến đấu (KHÔNG đâm cây/kẹt góc, KHÔNG ép openSky!)
  // ---------------------------------------------------------------------------
  function steerTowardYaw3D(desiredYaw, allowSprint = false, overrideLook = true, allowCarve = false, opts = null) {
    if (!bot.entity || !bot.entity.position) return false;
    const pos = bot.entity.position;
    const now = Date.now();
    const avoidPos = opts && opts.avoidPos ? opts.avoidPos : null;
    const zigzagOffset = opts && typeof opts.zigzagOffset === 'number' ? opts.zigzagOffset : 0;

    // Khi đang dưới nước: KHÔNG dùng kiểm tra đi bộ trên cạn (vì mọi hướng nước đều bị chặn khiến bot đứng im chết đuối!)
    if (getWaterStatus(pos).inWater) {
      return swimTowardYaw(pos, normalizeAngle(desiredYaw + zigzagOffset), allowSprint, overrideLook);
    }

    if (steerProgressAt === 0) {
      steerProgressAt = now;
      steerLastX = pos.x;
      steerLastZ = pos.z;
    } else if (now - steerProgressAt >= 1800) {
      const moved = Math.hypot(pos.x - steerLastX, pos.z - steerLastZ);
      steerProgressAt = now;
      steerLastX = pos.x;
      steerLastZ = pos.z;
      if (allowCarve && !isEating && moved < 0.25 && now - lastSteerCarveAt >= 1800) {
        lastSteerCarveAt = now;
        clearChasePath();
        void carveEscapeStep3D(desiredYaw, 'đập khối vượt vật cản');
        return true;
      }
    }

    // Quét ĐỦ 360°; thoáng đường thì cắt sớm ở 0° (0 chi phí thêm), gặp tường/góc mới mở rộng bước dò thứ 4 & giữ hướng cua vòng
    const offsetsDeg = [0, 24, -24, 50, -50, 82, -82, 115, -115, 148, -148, 180];
    const hasMomentum = steerLastChosenYaw !== null && now - steerLastTurnAt < 1400;
    const avoidBonusMax = avoidPos ? 40 : 0;
    const maxBonus = (hasMomentum ? 36 : 0) + avoidBonusMax;
    let curAvoidDist = 0;
    if (avoidPos) {
      curAvoidDist = Math.hypot(pos.x - avoidPos.x, pos.z - avoidPos.z);
    }

    let straightClear = false;
    let best = null;

    for (let i = 0; i < offsetsDeg.length; i++) {
      const off = offsetsDeg[i];
      const absOff = Math.abs(off);
      const maxPossibleScore = 90 + maxBonus - absOff * 0.42;
      if (i > 0 && best && maxPossibleScore <= best.score) break;

      const yaw = normalizeAngle(desiredYaw + (off * Math.PI) / 180);
      const fx = -Math.sin(yaw);
      const fz = -Math.cos(yaw);
      let simY = Math.floor(pos.y + 0.15);
      let score = -absOff * 0.42;
      let firstKind = 'flat';
      let steps = 0;
      const maxSteps = i === 0 || !straightClear ? 4 : 3;

      for (let s = 0; s < maxSteps; s++) {
        const dist = s === 0 ? 0.9 : s === 1 ? 1.85 : s === 2 ? 2.8 : 3.9;
        const tx = pos.x + fx * dist;
        const tz = pos.z + fz * dist;
        const col = probeColumn3D(bot, tx, simY, tz);
        if (s === 0) firstKind = col.kind;

        // Kiểm tra bề rộng vai hitbox (±0.28) ở bước đầu để không kẹt vai vào góc tường/cột 1x1
        if (
          s === 0 &&
          col.kind !== 'hazard' &&
          col.kind !== 'blocked' &&
          col.kind !== 'deep_drop' &&
          col.kind !== 'water' &&
          typeof getBlockSafe === 'function'
        ) {
          const perpX = -fz;
          const perpZ = fx;
          const shDist = 0.52;
          const baseY = Math.floor(pos.y + 0.15);
          let shoulderHit = false;
          for (const sideSign of [-1, 1]) {
            const sx = pos.x + fx * shDist + perpX * 0.28 * sideSign;
            const sz = pos.z + fz * shDist + perpZ * 0.28 * sideSign;
            const bHead = getBlockSafe(bot, sx, baseY + 1, sz);
            const bFeet = getBlockSafe(bot, sx, baseY, sz);
            if (isSolidBlock(bHead) || (col.kind === 'flat' && isSolidBlock(bFeet))) {
              shoulderHit = true;
              break;
            }
          }
          if (shoulderHit) {
            firstKind = 'blocked';
            score = -220;
            steps = 0;
            break;
          }
        }

        if (col.kind === 'hazard') {
          if (s < 3) {
            score = -1000;
            steps = 0;
          } else {
            score -= 30;
          }
          break;
        }
        if (col.kind === 'blocked' || col.kind === 'deep_drop' || col.kind === 'water') {
          if (s === 0) {
            score = -500;
            steps = 0;
          } else if (s < 3) {
            score -= (3 - s) * 18;
          } else {
            score -= 8;
          }
          break;
        }
        steps++;
        score += s < 3 ? 24 : 18;

        if (col.kind === 'step_up') score -= 3;
        if (col.kind === 'step_down') score -= 6;

        simY = col.nextY;
      }

      if (i === 0) {
        straightClear = avoidPos ? steps >= 4 : steps >= 3;
        if (straightClear && now >= steerWallHoldUntil) {
          steerLastSide = 0;
          // Chỉ lắc zig-zag khi đường thẳng thật sự thoáng và không đang ôm cua quanh tường
          if (zigzagOffset !== 0) {
            const zigYaw = normalizeAngle(desiredYaw + zigzagOffset);
            const zfx = -Math.sin(zigYaw);
            const zfz = -Math.cos(zigYaw);
            let zSimY = Math.floor(pos.y + 0.15);
            let zigOk = true;
            for (let s = 0; s < 2; s++) {
              const zd = s === 0 ? 0.95 : 1.95;
              const zCol = probeColumn3D(bot, pos.x + zfx * zd, zSimY, pos.z + zfz * zd);
              if (
                zCol.kind === 'hazard' ||
                zCol.kind === 'blocked' ||
                zCol.kind === 'deep_drop' ||
                zCol.kind === 'water'
              ) {
                zigOk = false;
                break;
              }
              zSimY = zCol.nextY;
            }
            if (zigOk) {
              steerLastChosenYaw = zigYaw;
              steerLastTurnAt = now;
              const zFirst = probeColumn3D(bot, pos.x + zfx * 0.9, Math.floor(pos.y + 0.15), pos.z + zfz * 0.9).kind;
              if (overrideLook) setLookTarget(zigYaw, zFirst === 'step_up' ? -0.18 : 0.02);
              applyNonStopMovement(pos, zigYaw, zFirst, allowSprint, false);
              return true;
            }
          }
          steerLastChosenYaw = yaw;
          steerLastTurnAt = now;
          if (overrideLook) setLookTarget(yaw, firstKind === 'step_up' ? -0.18 : 0.02);
          applyNonStopMovement(pos, yaw, firstKind, allowSprint, false);
          return true;
        }
        if (!straightClear) {
          steerWallHoldUntil = now + 750;
        }
      }

      if (steps > 0) {
        let rushingThreat = false;
        if (avoidPos && curAvoidDist > 0.2 && curAvoidDist < 14) {
          const lookDist = Math.min(3.0, steps * 0.9);
          const nextDist = Math.hypot(pos.x + fx * lookDist - avoidPos.x, pos.z + fz * lookDist - avoidPos.z);
          const delta = nextDist - curAvoidDist;
          rushingThreat = delta < -1.1 || (curAvoidDist < 2.6 && delta < -0.15);
          if (delta < 0) score += delta * 26;
          else score += Math.min(20, delta * 8);
        }
        if (hasMomentum && !rushingThreat) {
          const yawDiff = Math.abs(normalizeAngle(yaw - steerLastChosenYaw));
          if (yawDiff < 0.78) score += 22 * (1 - yawDiff / 0.78);
          else if (yawDiff > 1.85) score -= 28;
          if (!straightClear && steerLastSide !== 0 && off !== 0) {
            score += Math.sign(off) === steerLastSide ? 14 : -14;
          }
        }
      }

      if (!best || score > best.score) {
        best = { yaw, score, firstKind, steps, off };
      }
    }

    if (!best || best.steps === 0) {
      if (allowCarve && !isEating && now - lastSteerCarveAt >= 1600) {
        lastSteerCarveAt = now;
        clearChasePath();
        void carveEscapeStep3D(desiredYaw, 'mở đường bậc thang 3D');
        return true;
      }
      return false;
    }

    steerLastChosenYaw = best.yaw;
    steerLastTurnAt = now;
    if (best.off !== 0) {
      steerLastSide = Math.sign(best.off);
    }

    if (overrideLook) {
      setLookTarget(best.yaw, best.firstKind === 'step_up' ? -0.18 : 0.02);
    }

    applyNonStopMovement(
      pos,
      best.yaw,
      best.firstKind,
      allowSprint && best.steps >= 1,
      false
    );
    return true;
  }

  /**
   * Di chuyển thông minh tới mục tiêu với PHÂN BỔ TÀI NGUYÊN CHUẨN GIỮA PvP VÀ TÌM ĐƯỜNG:
   * - Cận chiến có tầm nhìn (dist <= 5.5 & keepAimAtTarget): KHÔNG chạy A* nặng (ưu tiên ~100% CPU cho PvP combo),
   *   chỉ chạy bước siêu nhẹ <= 3ms để giữ nhịp nhảy/đánh 20 TPS!
   * - Truy đuổi tầm xa hoặc bị chắn tường/vách cao (!keepAimAtTarget || dist > 5.5 || |dy| > 1.2):
   *   dùng Ngân Sách Truy Đuổi PvP Nhanh (maxNodes: 240, maxMs: 6ms, replan >= 450ms) có đủ nhảy parkour,
   *   leo cột khối (pillar_up), bắc cầu (bridge), đập khối tự nhiên & MLG xô nước để đuổi không bao giờ kẹt!
   */
  function steerTowardPointSmart(targetPos, allowSprint = false, keepAimAtTarget = false) {
    if (!bot.entity || !bot.entity.position || !targetPos) return false;
    const pos = bot.entity.position;
    const now = Date.now();

    // Đang ở dưới nước: bơi nổi chủ động về phía mục tiêu (hoặc bờ gần nhất nếu có tường chắn) thay vì để A* cạn trả rỗng rồi đứng chìm!
    const ws = getWaterStatus(pos);
    if (ws.inWater) {
      clearChasePath();
      const targetYaw = Math.atan2(-(targetPos.x - pos.x), -(targetPos.z - pos.z));
      const desiredSwimYaw =
        ws.ceilingBlocked && typeof findBestShoreDirection === 'function'
          ? findBestShoreDirection(bot, pos, targetYaw)
          : targetYaw;
      return swimTowardYaw(pos, desiredSwimYaw, allowSprint, !keepAimAtTarget);
    }

    const distToGoal = Math.hypot(targetPos.x - pos.x, targetPos.z - pos.z);
    const dyToGoal = Math.abs((targetPos.y ?? pos.y) - pos.y);
    const isDiggingPath = Boolean(pathExecutor && typeof pathExecutor.isDigging === 'function' && pathExecutor.isDigging());
    const isCloseMeleeLos = keepAimAtTarget && distToGoal <= (isDiggingPath ? 3.5 : 5.5) && dyToGoal <= 1.2;

    if (isCloseMeleeLos && pathExecutor && pathExecutor.isBusy()) {
      pathExecutor.abortCurrentAction();
    }

    // Nếu PathExecutor đang hoàn tất bước leo/bắc cầu/đào khi truy đuổi mục tiêu xa/trên cao/bị chắn
    if (!isCloseMeleeLos && pathExecutor && pathExecutor.isBusy()) {
      return true;
    }

    // Fast-path 0-A* cho truy đuổi cận chiến PvP khi đường thẳng mặt đất hoàn toàn thông thoáng:
    // KHÔNG cấp phát Map/Set/Heap của A*, giữ 20 TPS mượt tuyệt đối trên host yếu 0.1 vCPU!
    const currentWpAct =
      chasePath.length > 0 && chasePathIdx < chasePath.length
        ? chasePath[chasePathIdx].action || 'walk'
        : 'walk';
    const hasSpecialMeleeWp =
      currentWpAct === 'open_door' || currentWpAct === 'climb_up' || currentWpAct === 'climb_down';
    if (isCloseMeleeLos && !hasSpecialMeleeWp && typeof checkDirectGroundPath === 'function') {
      const direct = checkDirectGroundPath(bot, pos, targetPos, {
        maxDist: 5.8,
        stepSize: 0.65,
        allowSingleStep: true,
      });
      if (direct.clear) {
        clearChasePath();
        const directYaw = Math.atan2(-(targetPos.x - pos.x), -(targetPos.z - pos.z));
        const directStepUp = direct.firstKind === 'step_up';
        if (!keepAimAtTarget || Math.abs(normalizeAngle(directYaw - bot.entity.yaw)) > 0.85) {
          setLookTarget(directYaw, directStepUp ? 0.16 : 0);
        }
        applyNonStopMovement(
          pos,
          directYaw,
          direct.firstKind,
          allowSprint && direct.firstKind === 'flat',
          false
        );
        return true;
      }
    }

    const isVerticalOrFarChase = !isCloseMeleeLos && (dyToGoal > 1.35 || distToGoal > 7.5);
    const hasActivePath = chasePath.length > 0 && chasePathIdx < chasePath.length;
    const goalMoved =
      Math.hypot(targetPos.x - chaseGoalX, targetPos.z - chaseGoalZ) > 1.85 ||
      Math.abs((targetPos.y ?? pos.y) - chaseGoalY) > 1.5;
    const replanThrottle = isCloseMeleeLos ? 500 : isVerticalOrFarChase ? 700 : 500;
    const staleRefreshMs = isVerticalOrFarChase ? 2400 : 1500;
    const needReplan =
      !hasActivePath ||
      (now - chasePathPlanAt >= replanThrottle && goalMoved) ||
      now - chasePathPlanAt >= staleRefreshMs;

    if (needReplan) {
      chasePathPlanAt = now;
      chaseGoalX = targetPos.x;
      chaseGoalY = targetPos.y ?? pos.y;
      chaseGoalZ = targetPos.z;
      const caps =
        !isCloseMeleeLos && pathExecutor
          ? pathExecutor.getMovementCapabilities()
          : { hasBlocks: false, hasMlgWater: false, hasPickaxe: false };

      const hostSpec = config?.hostSpec || {};
      const chaseMaxNodes = hostSpec.chaseMaxNodes ?? 520;
      const chaseMaxMs = hostSpec.chaseMaxMs ?? 11;
      const chaseMaxRange = hostSpec.chaseMaxRange ?? 34;
      const smoothLookAhead = hostSpec.smoothLookAhead ?? 10;

      const plan = findPath3D(bot, pos, targetPos, {
        avoidCaves: false,
        maxNodes: isCloseMeleeLos ? 80 : isVerticalOrFarChase ? chaseMaxNodes : Math.round(chaseMaxNodes * 0.6),
        maxMs: isCloseMeleeLos ? 3 : isVerticalOrFarChase ? chaseMaxMs : Math.max(7, Math.round(chaseMaxMs * 0.7)),
        maxRange: isCloseMeleeLos ? 12 : isVerticalOrFarChase ? chaseMaxRange : Math.min(chaseMaxRange, 28),
        smoothLookAhead,
        goalRadius: 1.5,
        checkAdjacentHazards: false,
        allowActions: !isCloseMeleeLos,
        hasBlocks: caps.hasBlocks,
        hasMlgWater: caps.hasMlgWater,
        hasPickaxe: caps.hasPickaxe,
        toolCaps: caps,
        isCoordBlocked: pathExecutor ? pathExecutor.isCoordBlocked : null,
      });
      if (plan.waypoints.length > 0) {
        chasePath = plan.waypoints;
        chasePathIdx = 0;

        // CHỈ bỏ qua đốt 'walk' mà bot ĐÃ ĐỨNG SÁT NGAY TRÊN ĐÓ (< 0.72 block) —
        // TUYỆT ĐỐI KHÔNG bỏ qua đốt chỉ vì nó rẽ ngang/ngược hướng mục tiêu (phá vỡ cầu thang chữ U / cua gấp)!
        while (chasePathIdx < chasePath.length - 1) {
          const wp = chasePath[chasePathIdx];
          if (wp.action && wp.action !== 'walk') break;
          const distWp = Math.hypot(wp.x - pos.x, wp.z - pos.z);
          const dyWp = Math.abs(wp.y - pos.y);
          if (distWp < 0.72 && dyWp <= 0.65) {
            chasePathIdx++;
          } else {
            break;
          }
        }
      }
    }

    while (chasePathIdx < chasePath.length) {
      const wp = chasePath[chasePathIdx];
      const nextWp = chasePath[chasePathIdx + 1] || null;
      const act = wp.action || 'walk';
      const distWp = Math.hypot(wp.x - pos.x, wp.z - pos.z);
      const dyWp = Math.abs(wp.y - pos.y);

      // Nếu ngay sau đốt này là góc cua gấp (> 38°) hoặc đổi cao độ/bước đặc biệt -> yêu cầu bước gọn vào tâm ô góc (<= 0.68 block)
      let sharpTurnAhead = false;
      if (nextWp && (act === 'walk' || act === 'step_up')) {
        const nextAct = nextWp.action || 'walk';
        if (nextAct !== 'walk' || Math.abs(nextWp.y - wp.y) >= 0.8) {
          sharpTurnAhead = true;
        } else if (distWp > 0.2) {
          const yawIn = Math.atan2(-(wp.x - pos.x), -(wp.z - pos.z));
          const yawOut = Math.atan2(-(nextWp.x - wp.x), -(nextWp.z - wp.z));
          if (Math.abs(normalizeAngle(yawOut - yawIn)) > 0.65) {
            sharpTurnAhead = true;
          }
        }
      }

      const nextForReach = chasePath[chasePathIdx + 1] || null;
      const elevChangeAdjacent = Boolean(
        nextForReach &&
          (nextForReach.action === 'step_up' || Math.abs(nextForReach.y - wp.y) >= 0.55)
      );
      const reached =
        typeof isWaypointReached === 'function'
          ? isWaypointReached(wp, pos, {
              onGround: Boolean(bot.entity.onGround),
              isLast: chasePathIdx === chasePath.length - 1,
              sharpTurnAhead,
              elevChangeAdjacent,
            })
          : act === 'step_up'
            ? distWp <= 0.62 && pos.y >= wp.y - 0.12 && Boolean(bot.entity.onGround)
            : distWp <= 0.85 && dyWp <= 0.85;
      if (reached) {
        if (act === 'climb_up') {
          try { bot.setControlState('jump', false); } catch { /* ignore */ }
        } else if (act === 'climb_down') {
          try { bot.setControlState('sneak', false); } catch { /* ignore */ }
        }
        chasePathIdx++;
      } else {
        break;
      }
    }

    if (chasePathIdx < chasePath.length) {
      const wp = chasePath[chasePathIdx];
      const act = wp.action || 'walk';

      // Thực thi đốt hành động 3D (mở cửa, trèo thang, leo cao, bắc cầu, parkour, đập khối mở lối, nhảy MLG) khi truy đuổi
      const allowSpecialHere =
        !isCloseMeleeLos || act === 'open_door' || act === 'climb_up' || act === 'climb_down';
      if (allowSpecialHere && pathExecutor && act !== 'walk' && act !== 'step_up') {
        const st = pathExecutor.tickSpecialWaypoint(wp, pos, now, {
          onAdvance: () => {
            chasePathIdx++;
          },
          onFailed: () => {
            clearChasePath();
            chasePathPlanAt = 0;
          },
        });
        if (st === 'busy' || st === 'steering') {
          return true;
        }
      }

      const nextWp = chasePath[chasePathIdx + 1] || null;
      const distWp = Math.hypot(wp.x - pos.x, wp.z - pos.z);
      const stepCtrl =
        typeof evaluateStepUpSteering === 'function'
          ? evaluateStepUpSteering(pos, wp, nextWp, Boolean(bot.entity.onGround), bot.entity.yaw)
          : {
              climbingThisWp: act === 'step_up' || wp.y > pos.y + 0.42,
              approachingElevation: Boolean(nextWp && (nextWp.action === 'step_up' || Math.abs(nextWp.y - wp.y) >= 0.55)),
              disableLookAhead: act === 'step_up' || Boolean(nextWp && nextWp.action === 'step_up'),
              disableSprint: act === 'step_up',
              shouldJump: act === 'step_up' && Boolean(bot.entity.onGround) && distWp <= 1.12,
              allowAirborneCarry: act === 'step_up' && !bot.entity.onGround && distWp <= 1.35,
            };

      // Pha trộn mềm (look-ahead) CHỈ khi cùng cao độ, KHÔNG gần bậc +1, góc cua nhẹ (< 37°) VÀ hướng pha trộn an toàn
      let steerX = wp.x;
      let steerZ = wp.z;
      if (
        !stepCtrl.disableLookAhead &&
        nextWp &&
        act === 'walk' &&
        (!nextWp.action || nextWp.action === 'walk') &&
        distWp < 1.35 &&
        distWp > 0.25 &&
        Math.abs(nextWp.y - wp.y) <= 0.5
      ) {
        const yawIn = Math.atan2(-(wp.x - pos.x), -(wp.z - pos.z));
        const yawOut = Math.atan2(-(nextWp.x - wp.x), -(nextWp.z - wp.z));
        if (Math.abs(normalizeAngle(yawOut - yawIn)) < 0.65) {
          const blend = Math.max(0, Math.min(0.45, (1.35 - distWp) / 1.35));
          const candX = wp.x + (nextWp.x - wp.x) * blend;
          const candZ = wp.z + (nextWp.z - wp.z) * blend;
          const candYaw = Math.atan2(-(candX - pos.x), -(candZ - pos.z));
          if (isDirectionSafeStep(bot, pos, candYaw, 0.82, false).safe) {
            steerX = candX;
            steerZ = candZ;
          }
        }
      }

      const dx = steerX - pos.x;
      const dz = steerZ - pos.z;
      const moveYaw = Math.atan2(-dx, -dz);

      const nearSafe = isDirectionSafeStep(bot, pos, moveYaw, 0.78, false);
      const tightSafe = nearSafe.safe ? nearSafe : isDirectionSafeStep(bot, pos, moveYaw, 0.48, false);
      const midSafe = isDirectionSafeStep(bot, pos, moveYaw, 1.15, false);

      // Trên cầu thang hẹp 1 block, nếu hướng tới đốt A* vẫn là ô hợp lệ (flat/step_up/step_down) thì giữ nguyên đường A*, KHÔNG xóa đường gây lắc trái-phải!
      let wpColumnValid = false;
      let wpColKind = 'flat';
      if (!tightSafe.safe && distWp <= 1.55) {
        const colWp = probeColumn3D(bot, wp.x, Math.floor(pos.y + 0.15), wp.z);
        if (colWp.kind === 'flat' || colWp.kind === 'step_up' || colWp.kind === 'step_down') {
          wpColumnValid = true;
          wpColKind = colWp.kind;
        }
      }

      if (nearSafe.safe || tightSafe.safe || wpColumnValid || stepCtrl.allowAirborneCarry) {
        const activeKind = nearSafe.safe ? nearSafe.kind : tightSafe.safe ? tightSafe.kind : wpColKind;
        const isStepUp = stepCtrl.climbingThisWp || (activeKind === 'step_up' && distWp <= 1.12);
        if (!keepAimAtTarget) {
          setLookTarget(moveYaw, isStepUp ? 0.18 : 0.0);
        } else if (Math.abs(normalizeAngle(moveYaw - bot.entity.yaw)) > 0.85) {
          setLookTarget(moveYaw, isStepUp ? 0.16 : 0);
        }

        // Chỉ phát lệnh step_up vào applyNonStopMovement khi đã vào cửa sổ nhảy hợp lý (tránh nhảy non từ xa!)
        const firstKind =
          stepCtrl.shouldJump || (activeKind === 'step_up' && distWp <= 1.12 && !stepCtrl.approachingElevation)
            ? 'step_up'
            : activeKind === 'step_up'
              ? 'flat'
              : activeKind;

        applyNonStopMovement(
          pos,
          moveYaw,
          firstKind,
          allowSprint && !stepCtrl.disableSprint && midSafe.safe && midSafe.kind === 'flat' && !isStepUp,
          false
        );
        return true;
      }

      clearChasePath();
    }

    const dx = targetPos.x - pos.x;
    const dz = targetPos.z - pos.z;
    return steerTowardYaw3D(Math.atan2(-dx, -dz), allowSprint, !keepAimAtTarget, false);
  }

  // ---------------------------------------------------------------------------
  // 1. Nhận diện ĐỘNG MỌI LOẠI THỨC ĂN người chơi đưa (kể cả Táo Vàng, khoai, súp, tảo, quả mọng...)
  // ---------------------------------------------------------------------------
  function getFoodItemScore(item) {
    if (!item || !item.name) return -1;
    const name = item.name;
    if (HARMFUL_FOOD_NAMES.has(name)) return -1;
    if (LAST_RESORT_FOOD_NAMES.has(name)) return 5;
    if (FALLBACK_SAFE_FOOD_PRIORITY[name] !== undefined) {
      return FALLBACK_SAFE_FOOD_PRIORITY[name];
    }
    const foodDef = bot.registry?.foodsByName?.[name];
    if (foodDef) {
      const pts = Number(foodDef.foodPoints || 2);
      const sat = Number(foodDef.saturation || 1);
      return Math.min(89, Math.max(20, Math.round(pts * 6 + sat * 2)));
    }
    return -1;
  }

  function isInActivePvp(now = Date.now()) {
    return Boolean(
      hasActivePvpHunt() ||
      (pvpRetaliationEnabled && pvpRetaliateTargetName && now < pvpRetaliateUntil)
    );
  }

  function findEdibleFood(force = false) {
    try {
      const items = bot.inventory.items();
      if (!items || items.length === 0) return null;
      const foodLevel = typeof bot.food === 'number' ? bot.food : 20;
      const healthLevel = typeof bot.health === 'number' ? bot.health : 20;

      // Ưu tiên 1: Nếu chủ ra lệnh !an (force) hoặc máu thấp và có Táo Vàng -> ăn NGAY kể cả khi đói đầy 20/20!
      // Khi máu <= 11.5 ưu tiên Táo Vàng Enchanted trước để lấy Absorption IV + Regen II + Resistance I!
      const inPvpFight = isInActivePvp(Date.now());
      const isDefensiveStyle = pvpSkills.getPvpConfig().style === 'defensive';
      const gappleHpThreshold = inPvpFight ? (isDefensiveStyle ? 15.5 : 14.5) : 13.5;
      if (force || healthLevel <= gappleHpThreshold) {
        const gapple =
          healthLevel <= 11.5
            ? items.find((i) => i.name === 'enchanted_golden_apple') || items.find((i) => i.name === 'golden_apple')
            : items.find((i) => i.name === 'golden_apple') || items.find((i) => i.name === 'enchanted_golden_apple');
        if (gapple) return gapple;
      }

      const needFood = force ? foodLevel < 20 : foodLevel <= 17 || (healthLevel <= 15 && foodLevel < 20);
      if (!needFood) return null;

      let bestGood = null;
      let bestGoodScore = 10;
      let lastResort = null;

      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        const sc = getFoodItemScore(it);
        if (sc < 0) continue;
        // Không tiêu tốn Táo Vàng chỉ vì hơi đói nhẹ khi máu còn khỏe (> 13)
        if (!force && EMERGENCY_HEAL_FOODS.has(it.name) && healthLevel > 13 && foodLevel > 10) continue;
        if (sc <= 10) {
          if (!lastResort) lastResort = it;
        } else if (sc > bestGoodScore) {
          bestGoodScore = sc;
          bestGood = it;
        }
      }

      if (bestGood) return bestGood;
      if (lastResort && (force || foodLevel <= 15 || (healthLevel <= 14 && foodLevel < 19))) {
        return lastResort;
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

  function findClosestImmediateThreat(maxMeleeDist = 8.5, maxRangedDist = 16.5) {
    if (!bot.entity || !bot.entity.position) return null;
    const pos = bot.entity.position;
    const now = Date.now();
    let closest = null;
    let bestEffectiveDist = Infinity;
    for (const id in bot.entities) {
      const e = bot.entities[id];
      if (!e || e === bot.entity || !e.position || !e.name) continue;
      const isCreeper = e.name === 'creeper';
      const isExtreme = EXTREME_AVOID_MOBS.has(e.name);
      const isHazardEnt = HAZARD_ENTITIES.has(e.name);
      const isRanged = RANGED_HOSTILES.has(e.name);
      const isAggroNeutral = isAggroNeutralMob(e, now);
      const isMelee = MELEE_HOSTILES.has(e.name) || isAggroNeutral;
      if (!isCreeper && !isExtreme && !isHazardEnt && !isRanged && !isMelee) continue;

      const d = Math.hypot(e.position.x - pos.x, e.position.z - pos.z);
      const dy = Math.abs(e.position.y - pos.y);
      const meleeLimit = isAggroNeutral && e.name === 'enderman' ? Math.max(maxMeleeDist, 14.0) : maxMeleeDist;
      const limit = isExtreme ? 16.5 : isHazardEnt ? 5.2 : isRanged ? maxRangedDist : meleeLimit;
      const maxDy = isRanged || isExtreme || (isAggroNeutral && e.name === 'enderman') ? 6.5 : 3.5;
      if (d > limit || dy > maxDy) continue;
      if (isRanged && d > 11.5 && !hasLineOfSightToEntity(pos, e)) continue;

      const effDist = isExtreme || isHazardEnt ? d * 0.75 : isRanged ? d * 1.05 : d;
      if (effDist < bestEffectiveDist) {
        bestEffectiveDist = effDist;
        closest = { entity: e, dist: d, isRanged, isCreeper, isExtreme, isHazardEnt };
      }
    }
    return closest;
  }

  /**
   * Chạy mỗi nhịp TRONG KHI ĐANG ĂN (bot.consume()):
   * - Di chuyển né quái theo địa hình 360° (không bị kẹt cây/mái hiên).
   */
  function moveWhileEatingTick(pos) {
    const now = Date.now();
    bot.setControlState('sprint', false);
    if (getWaterStatus(pos).inWater) {
      const shoreYaw =
        typeof findBestShoreDirection === 'function'
          ? findBestShoreDirection(bot, pos, bot.entity.yaw)
          : bot.entity.yaw;
      swimTowardYaw(pos, shoreYaw, false, true);
      return;
    }
    if (now > rangedZigZagUntil) {
      rangedZigZagDir = -rangedZigZagDir;
      rangedZigZagUntil = now + randomInt(420, 720);
    }

    const threats = collectCombatThreats(now, true);
    const pvpEnemy = getActivePvpEnemyEntry(pos);
    const allNear = [...threats.creepers, ...threats.meleeClose, ...threats.rangedActive];
    if (pvpEnemy && pvpEnemy.dist <= 14.0) {
      allNear.push(pvpEnemy);
    }
    if (pvpSkills.tickBoxWaterSwimOut(pos, now, { steerLook: true })) {
      return;
    }
    if (allNear.length > 0) {
      let escapeYaw = computeMultiThreatAwayYaw(pos, allNear);
      if (threats.rangedActive.length > 0 || threats.incomingProjectile || pvpEnemy) {
        escapeYaw = normalizeAngle(escapeYaw + rangedZigZagDir * 0.72);
      }
      steerTowardYaw3D(escapeYaw, false, true, false);
      return;
    }

    const forwardYaw = bot.entity.yaw;
    if (isDirectionSafeStep(bot, pos, forwardYaw, 0.95, false).safe) {
      bot.setControlState('back', false);
      bot.setControlState('left', false);
      bot.setControlState('right', false);
      bot.setControlState('forward', true);
    } else {
      steerTowardYaw3D(normalizeAngle(forwardYaw + 0.9), false, true, false);
    }
  }

  async function tryAutoEat(force = false) {
    const foodItem = findEdibleFood(force);
    if (!foodItem || isEating) return false;
    if (!force && Date.now() < nextEatRetryAt) return false;

    isEating = true;
    eatKiteStartedAt = 0;
    releaseShield();
    clearChasePath();

    try {
      bot.setControlState('sprint', false);
      await bot.equip(foodItem, 'hand');
      log('FOOD', `Đang vừa di chuyển vừa ăn ${foodItem.name} (đói ${bot.food}/20, máu ${Math.round(bot.health ?? 20)}/20)...`);
      // Kẹp timeout tối đa 3.2s để isEating không bao giờ bị treo nếu server hủy nhịp ăn
      await Promise.race([
        bot.consume(),
        new Promise((_, reject) => setTimeout(() => reject(new Error('eat_timeout')), 3200)),
      ]);
      log('FOOD', `Đã ăn xong ${foodItem.name} (độ no: ${bot.food}/20, máu: ${Math.round(bot.health ?? 20)}/20).`);
      const hpAfterEat = typeof bot.health === 'number' ? bot.health : 20;
      nextEatRetryAt = Date.now() + (isInActivePvp() && hpAfterEat <= 12 ? 650 : 1800);
      return true;
    } catch {
      try {
        if (typeof bot.deactivateItem === 'function') bot.deactivateItem();
      } catch {
        // ignore
      }
      const hpOnFail = typeof bot.health === 'number' ? bot.health : 20;
      nextEatRetryAt = Date.now() + (isInActivePvp() && hpOnFail <= 12 ? 1100 : 2600);
      return false;
    } finally {
      isEating = false;
      equipBestWeaponFast().catch(() => {});
      equipBestGearIfAvailable().catch(() => {});
    }
  }

  function forceEatNow() {
    if (isEating) {
      return { ok: false, reason: 'Bot đang ăn sẵn rồi.' };
    }
    const item = findEdibleFood(true);
    if (!item) {
      const foodLevel = typeof bot.food === 'number' ? bot.food : 20;
      return {
        ok: false,
        reason:
          foodLevel >= 20
            ? 'Không có Táo Vàng trong túi và thanh đói đã đầy (20/20).'
            : 'Không tìm thấy thức ăn ăn được trong túi đồ.',
      };
    }
    void tryAutoEat(true);
    return { ok: true, itemName: item.name };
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
        if (dist <= 9.5 && dyAbs <= 4.5) {
          const fusing = isCreeperFusing(e, dist, now);
          const entry = {
            entity: e,
            dist,
            dy: dyAbs,
            isRanged: false,
            isCreeper: true,
            fusing,
            unreachable: unreachableTargets.has(e.id),
          };
          creepers.push(entry);
          allActiveThreats.push(entry);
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
        const maxRanged = recentlyDamaged || incomingProjectile ? 19.5 : 16.5;
        if (dist > maxRanged || dyAbs > 6.5) continue;
        const los = hasLineOfSightToEntity(pos, e);
        if (!los && dist > 11.5 && !recentlyDamaged) continue;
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
          score: 58 - dist * 2.1 + (los ? 12 : -10) + (isToxic ? 6 : 0),
        };
        rangedActive.push(entry);
        allActiveThreats.push(entry);
        continue;
      }

      const isAggroNeutral = isAggroNeutralMob(e, now);
      if (MELEE_HOSTILES.has(e.name) || isAggroNeutral) {
        const isBaby = Boolean(e.isBaby || (typeof e.height === 'number' && e.height < 1.2));
        const isDangerousMelee =
          e.name === 'vindicator' ||
          e.name === 'wither_skeleton' ||
          e.name === 'cave_spider' ||
          e.name === 'vex' ||
          e.name === 'enderman' ||
          e.name === 'iron_golem';
        // Quái tốc độ cao bám chân (Zombie con, Nhện, Nhện hang, Vex, Enderman dịch chuyển) cần xử lý trước!
        const isFastDisruptor =
          isBaby || e.name === 'spider' || e.name === 'cave_spider' || e.name === 'vex' || e.name === 'enderman';
        const detectRadius = isAggroNeutral && e.name === 'enderman' ? 14.0 : isDangerousMelee ? 9.5 : 8.0;
        const detectDy = isAggroNeutral && e.name === 'enderman' ? 6.0 : 3.8;
        if (dist <= detectRadius && dyAbs <= detectDy) {
          const los = dist <= 7.0 ? hasLineOfSightToEntity(pos, e) : true;
          const entry = {
            entity: e,
            dist,
            dy: dyAbs,
            isBaby,
            isFastDisruptor,
            isRanged: false,
            isDangerousMelee,
            isAggroNeutral,
            los,
            unreachable: unreachableTargets.has(e.id),
            score:
              62 -
              dist * 4.4 +
              (dist <= 3.4 ? 22 : 0) +
              (isFastDisruptor ? (dist <= 5.0 ? 13 : 7) : 0) +
              (isDangerousMelee ? 10 : 0) +
              (isAggroNeutral ? 14 : 0) +
              (los ? 4 : -14),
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
   * Lùi / lách ngang PvP (KHÔNG ép openSky để không bao giờ bị tán cây khóa chân!)
   */
  function performSafeBackpedalOrStrafe(pos, awayYaw, preferredStrafeDir = null) {
    const strafePref = preferredStrafeDir !== null ? preferredStrafeDir : combatStrafeDir;
    const backYaw = normalizeAngle(bot.entity.yaw + Math.PI);
    const backSafe = isDirectionSafeStep(bot, pos, backYaw, 0.92, false).safe;
    if (backSafe) {
      bot.setControlState('forward', false);
      bot.setControlState('sprint', false);
      bot.setControlState('back', true);
      const sideYaw = normalizeAngle(bot.entity.yaw + (strafePref < 0 ? Math.PI / 2 : -Math.PI / 2));
      const sideSafe = isDirectionSafeStep(bot, pos, sideYaw, 0.9, false).safe;
      bot.setControlState('left', sideSafe && strafePref < 0);
      bot.setControlState('right', sideSafe && strafePref > 0);
      return true;
    }

    bot.setControlState('back', false);
    const leftYaw = normalizeAngle(bot.entity.yaw + Math.PI / 2);
    const rightYaw = normalizeAngle(bot.entity.yaw - Math.PI / 2);
    const leftSafe = isDirectionSafeStep(bot, pos, leftYaw, 0.95, false).safe;
    const rightSafe = isDirectionSafeStep(bot, pos, rightYaw, 0.95, false).safe;

    if (leftSafe || rightSafe) {
      bot.setControlState('forward', false);
      bot.setControlState('sprint', false);
      const goLeft = leftSafe && (!rightSafe || strafePref <= 0);
      bot.setControlState('left', goLeft);
      bot.setControlState('right', !goLeft);
      return true;
    }

    return steerTowardYaw3D(awayYaw, false, false, false);
  }

  /**
   * Đòn đẩy lùi phòng thủ tức thì vào BẤT KỲ quái nào đang áp sát <= 3.05 block (xoay mặt thẳng để đánh trúng thật!).
   */
  function tryEmergencyPeelHit(pos, candidate, now) {
    if (!candidate || !candidate.entity?.position) return false;
    const mob = candidate.entity;
    const aim = computeOptimalHitboxAim(pos, mob, Boolean(candidate.isBaby), bot.player?.ping);
    if (aim.surfaceDist3D > 3.05 || !hasLineOfSightToEntity(pos, mob)) return false;

    const cooldownReady = now - lastAttackAt >= nextAttackCooldownMs;
    if (!cooldownReady) return false;

    setLookTarget(aim.aimYaw, aim.aimPitch);
    const yawErr = Math.abs(normalizeAngle(aim.aimYaw - bot.entity.yaw));
    const pitchErr = Math.abs(aim.aimPitch - bot.entity.pitch);
    if (yawErr < 0.62 && pitchErr < 0.65) {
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
    // Trả về 'aiming' để không bị overrideLook ghi đè quay đầu đi nơi khác trên cùng tick!
    return 'aiming';
  }

  function handleZombieCombatTick(emergencyOnly = false, selfDefenseOnly = false) {
    if (!bot.entity || !bot.entity.position) return false;
    const pos = bot.entity.position;
    const now = Date.now();
    const health = typeof bot.health === 'number' ? bot.health : 20;

    const loadout = assessCombatLoadout(bot, now, shieldDisabledUntil);
    const axeThreatNear = hasAxeThreatNear(pos, 5.5);

    // Tuyệt đối không bao giờ giữ thế đỡ khiên nếu không cầm khiên, khiên vỡ, bị rìu phá, hoặc đang gặp đối thủ cầm rìu!
    if (shieldActive && (!loadout.hasUsableShield || axeThreatNear || now >= shieldBlockingUntil)) {
      releaseShield();
    }

    // Nếu vừa vỡ/mất khiên ở tay phụ mà trong túi vẫn còn khiên dự phòng lành -> tự đeo lên (không thay Totem)
    if (
      !loadout.hasTotem &&
      !loadout.hasUsableShield &&
      !loadout.shieldDisabled &&
      hasSpareHealthyShieldInInventory()
    ) {
      equipBestGearIfAvailable({ includeWeapon: false }).catch(() => {});
    }

    if (now > rangedZigZagUntil) {
      rangedZigZagDir = -rangedZigZagDir;
      rangedZigZagUntil = now + randomInt(360, 620);
    }

    const threats = collectCombatThreats(now, selfDefenseOnly);

    // Đảo chiều né ngay khi phát hiện mũi tên bay tới
    if (threats.incomingProjectile && now - lastProjectileFlipAt >= 320) {
      lastProjectileFlipAt = now;
      rangedZigZagDir = -rangedZigZagDir;
      rangedZigZagUntil = now + randomInt(360, 600);
    }

    const hasWeapon = loadout.hasWeapon;
    const hasEdibleFoodNow = Boolean(findEdibleFood());

    // 1. Ưu tiên TỐI THƯỢNG: Tránh vùng thuốc độc/răng Evoker/cá nóc & quái SIÊU NGUY HIỂM (Warden, Ravager, Evoker, Piglin Brute...)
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
      steerTowardYaw3D(awayHazYaw, true, true, false, {
        avoidPos: threats.hazardEntities[0].entity?.position || null,
      });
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
      steerTowardYaw3D(awayExtYaw, true, true, false, {
        avoidPos: threats.extremeThreats[0].entity?.position || null,
        zigzagOffset: rangedZigZagDir * 0.4,
      });
      return true;
    }

    // 1b. Xử lý CREEPER kiểu PvP THẬT (Đánh đẩy lùi W-tap + Lùi ngắt ngòi nổ; trong bầy hỗn hợp không bao giờ đứng gần Creeper!)
    const closestCreeper = threats.creepers[0] || null;
    if (closestCreeper) {
      const creeperSwelling = closestCreeper.fusing || closestCreeper.dist < 2.35;
      const creeperInResetRetreat = now < creeperRetreatUntil && closestCreeper.dist < 6.4;
      const creeperInMixedPack = threats.meleeClose.length >= 1 || threats.rangedActive.length >= 1;
      const unsafeToDuelCreeper =
        emergencyOnly ||
        !config.enableMobCombat ||
        !hasWeapon ||
        (health <= 9 && !loadout.hasTotem) ||
        threats.creepers.length >= 2 ||
        (loadout.tier === 'fragile' && creeperInMixedPack) ||
        threats.meleeClose.length >= 2;

      if (
        creeperSwelling ||
        creeperInResetRetreat ||
        (creeperInMixedPack && closestCreeper.dist <= 4.4) ||
        (unsafeToDuelCreeper && closestCreeper.dist <= 6.8)
      ) {
        releaseShield();
        clearChasePath();
        const creeperGroup = [...threats.creepers, ...threats.meleeClose];
        const spread = computeThreatAngularSpread(pos, creeperGroup);
        const awayYaw = spread.isSurrounded
          ? spread.openGapYaw
          : computeMultiThreatAwayYaw(pos, creeperGroup);
        logStageOnce(
          'KITE_CREEPER',
          creeperInResetRetreat
            ? 'Vừa hất văng Creeper — lùi giãn cách ngắt ngòi nổ rồi phản công tiếp!'
            : creeperInMixedPack
              ? 'Có Creeper lẫn trong bầy quái — kéo giãn tách Creeper khỏi tầm nổ trước khi phản công!'
              : 'Creeper đang phồng/áp sát — chạy giãn cách an toàn ngắt ngòi nổ!'
        );
        steerTowardYaw3D(awayYaw, true, true, false, {
          avoidPos: closestCreeper.entity?.position || null,
        });
        return true;
      }
    }

    const meleeReachable = threats.meleeClose.filter((m) => !m.unreachable);
    const rangedReachable = threats.rangedActive.filter((r) => !r.unreachable && r.dy <= 3.5);
    const rangedDangerous = threats.rangedActive.filter((r) => r.los || r.dist <= 13.5);
    const activePackCount =
      threats.meleeClose.length +
      rangedDangerous.length +
      (closestCreeper && closestCreeper.dist <= 6.8 ? 1 : 0);
    const packThreatWeight = computePackThreatWeight(threats, rangedDangerous, closestCreeper, loadout);

    // 1.5. Chiến thuật thích ứng THỰC TẾ theo sức mạnh trang bị đang mặc/cầm (tính trọng số quái, KHÔNG đánh đồng Zombie với Vindicator!):
    //  - Đồ yếu (fragile): 1v1 đánh tốt, gặp >= 2 quái hỗn hợp -> lập tức tách đàn kéo lẻ!
    //  - Đồ trung bình (standard): cân tốt ~4-5 Zombie hoặc 2-3 quái hỗn hợp.
    //  - Đồ mạnh (tank: Kim cương/Netherite): càn quét ~14-24 Zombie bằng chém quét!
    //  - Đồ Boss (juggernaut: Full Netherite/KC + Phù phép / Totem / Táo Vàng Enchanted): càn quét 30-50+ Zombie không bỏ chạy!
    const dangerousLethalMelee = threats.meleeClose.filter((m) => m.isDangerousMelee);
    const shouldFleeLethalMelee =
      dangerousLethalMelee.some(
        (m) =>
          (m.entity.name === 'vindicator' &&
            ((loadout.tier !== 'tank' && loadout.tier !== 'juggernaut') || (health < 11 && !loadout.hasTotem))) ||
          (m.entity.name === 'wither_skeleton' &&
            (loadout.tier === 'fragile' ||
              (loadout.tier !== 'juggernaut' && dangerousLethalMelee.length >= 2) ||
              (health < 10 && !loadout.hasTotem))) ||
          ((m.entity.name === 'cave_spider' || m.entity.name === 'vex') &&
            loadout.tier === 'fragile' &&
            activePackCount >= 2)
      );

    const shouldAvoidWitchInPack =
      loadout.tier === 'fragile' &&
      rangedDangerous.some((r) => r.entity.name === 'witch' && r.dist <= 10.5) &&
      (activePackCount >= 2 || health <= 14);

    const isOverwhelmedPack =
      packThreatWeight > loadout.maxThreatWeight ||
      (loadout.tier === 'standard' && threats.meleeClose.length >= 3 && rangedDangerous.length >= 2);

    const eatRetreatThreshold =
      loadout.tier === 'juggernaut'
        ? loadout.hasTotem
          ? 7.0
          : 9.5
        : loadout.tier === 'tank'
          ? 8.5
          : loadout.tier === 'fragile'
            ? 11.5
            : 9.5;
    const needSpaceToEat =
      health <= eatRetreatThreshold &&
      hasEdibleFoodNow &&
      threats.allActiveThreats.length > 0;

    const unreachableShooter =
      threats.meleeClose.length === 0 &&
      threats.rangedActive.length > 0 &&
      rangedReachable.length === 0 &&
      (threats.rangedActive[0].los || threats.recentlyDamaged);

    // PHÁT HIỆN BỊ KẸT GÓC/CÂY KHI ĐANG RÚT: Nếu kẹt không di chuyển được >= 0.42 block trong 700ms -> HỦY CHẠY, QUAY LẠI ĐÁNH PHÁ VÒNG VÂY!
    if (now < retreatUntil) {
      if (retreatProgressAt === 0) {
        retreatProgressAt = now;
        retreatLastX = pos.x;
        retreatLastZ = pos.z;
      } else if (now - retreatProgressAt >= 700) {
        const moved = Math.hypot(pos.x - retreatLastX, pos.z - retreatLastZ);
        retreatProgressAt = now;
        retreatLastX = pos.x;
        retreatLastZ = pos.z;
        if (moved < 0.42 && threats.allActiveThreats.length > 0) {
          retreatUntil = 0;
          corneredFightUntil = now + 3500;
          log('COMBAT', 'Bị kẹt góc/vướng cây khi rút — hủy chạy, quay lại phản công phá vòng vây ngay!');
        }
      }
    } else {
      retreatProgressAt = 0;
    }

    const activePvpEnemyNow = getActivePvpEnemyEntry(pos);
    const enemyGearNow = activePvpEnemyNow ? assessEnemyThreatLevel(activePvpEnemyNow.entity) : { known: false, armorCount: 0, armed: false, tier: 0 };

    // Thiếu đồ nghiêm trọng khi gặp quái hoặc người chơi có vũ khí: chủ động câu giờ/rút lui né đòn thay vì lao vô thí mạng!
    const unarmedDisadvantagedMob =
      !loadout.hasAnyOffense &&
      !activePvpEnemyNow &&
      (threats.rangedActive.length > 0 ||
        threats.meleeClose.length >= 2 ||
        (threats.meleeClose.length >= 1 && (health <= 14 || !loadout.hasArmor)));

    const unarmedDisadvantagedPvp = Boolean(
      activePvpEnemyNow &&
      !loadout.hasAnyOffense &&
      !loadout.hasTotem &&
      !loadout.hasArmor &&
      (health <= 14 || enemyGearNow.armed || !hasActivePvpHunt())
    );

    const lowHpNoSustainRetreat = Boolean(
      !hasEdibleFoodNow &&
      !loadout.hasTotem &&
      health <= 8.5 &&
      (activePackCount >= 1 || (activePvpEnemyNow && enemyGearNow.tier >= 2 && !loadout.hasUsableShield))
    );

    const canTriggerRetreat =
      now >= corneredFightUntil &&
      (shouldFleeLethalMelee ||
        shouldAvoidWitchInPack ||
        isOverwhelmedPack ||
        needSpaceToEat ||
        unreachableShooter ||
        unarmedDisadvantagedMob ||
        unarmedDisadvantagedPvp ||
        lowHpNoSustainRetreat);

    if (canTriggerRetreat) {
      if (now >= retreatUntil) {
        retreatUntil = now + (needSpaceToEat ? 1400 : loadout.tier === 'fragile' ? 2300 : 1700);
        if (needSpaceToEat) {
          logStageOnce('RETREAT_EAT', `Máu thấp (${Math.round(health)}/20) — tách khoảng trống ăn hồi máu.`);
        } else if (unarmedDisadvantagedPvp) {
          logStageOnce(
            'EVADE_UNARMED_PVP',
            `Thiếu vũ khí & giáp${loadout.missingKey.length ? ` (${loadout.missingKey.join(', ')})` : ''} — né đòn câu giờ, chỉ đánh đẩy lùi khi bị áp sát!`
          );
        } else if (unarmedDisadvantagedMob) {
          logStageOnce(
            'EVADE_UNARMED_MOB',
            `Không có vũ khí${loadout.hasImprovisedTool ? ' (chỉ có công cụ tạm)' : ''} — giữ khoảng cách né quái, không lao vào đánh tay không!`
          );
        } else if (lowHpNoSustainRetreat) {
          logStageOnce(
            'RETREAT_NO_FOOD',
            `Máu nguy hiểm (${Math.round(health)}/20) nhưng hết đồ ăn & Totem — rút lui giữ mạng, chỉ phản công khi bị dồn góc!`
          );
        } else if (shouldFleeLethalMelee) {
          logStageOnce(
            'FLEE_LETHAL',
            `Gặp quái sát thương mạnh (${dangerousLethalMelee[0].entity.name}) không cân kèo đồ (${loadout.tier}) — giữ khoảng cách an toàn.`
          );
        } else if (shouldAvoidWitchInPack) {
          logStageOnce('FLEE_WITCH', `Đồ còn yếu (${loadout.tier}) gặp Witch ném độc — tách khỏi tầm thuốc.`);
        } else if (unreachableShooter) {
          logStageOnce('DODGE_HIGH_RANGED', `Quái tầm xa (${threats.rangedActive[0].entity.name}) đứng chỗ không với tới — chạy thoát tầm bắn.`);
        } else {
          logStageOnce(
            'DISENGAGE_PACK',
            `Bị vây ${activePackCount} quái (trọng số ${packThreatWeight} > ngưỡng ${Math.round(loadout.maxThreatWeight)} của ${loadout.tier}) — tách đàn kéo lẻ!`
          );
        }
      }
    }

    if (now < retreatUntil && threats.allActiveThreats.length > 0) {
      clearChasePath();
      const closestMelee = threats.meleeClose[0] || null;
      const closestRanged = threats.rangedActive[0] || null;
      const urgentThreat = closestMelee || threats.allActiveThreats[0] || null;

      // CHỈ ném Ender Pearl thoát nạn khi đang PvP người chơi thực sự và kỹ năng pearl đang BẬT!
      if (
        urgentThreat?.isPlayer &&
        isInActivePvp(now) &&
        pvpSkills.getPvpConfig().skills.pearl &&
        urgentThreat?.entity?.position &&
        urgentThreat.dist <= 6.5 &&
        ((!loadout.hasTotem && health <= 8.5 && health > 4.5) || health <= 6.5)
      ) {
        void pvpSkills.tryPearlEscapeAsync(urgentThreat.entity.position, now, {
          reason: `rút lui PvP khẩn cấp (${Math.round(health)}/20 HP)`,
        });
      }

      // Nếu có đồ ăn và đã đủ khoảng trống -> vừa đi vừa ăn hồi máu ngay!
      if ((!closestMelee || closestMelee.dist >= 3.8) && findEdibleFood() && now >= nextEatRetryAt) {
        void tryAutoEat();
        moveWhileEatingTick(pos);
        return true;
      }

      // Nếu có quái áp sát lưng <= 3.05 block -> XOAY ĐẦU ĐẨY LÙI THẬT (không bị overrideLook ghi đè!)
      let peelState = false;
      if (config.enableMobCombat && closestMelee && closestMelee.dist <= 3.05) {
        peelState = tryEmergencyPeelHit(pos, closestMelee, now);
      }

      if (
        !peelState &&
        closestRanged &&
        closestRanged.entity.name !== 'witch' &&
        !axeThreatNear &&
        loadout.hasUsableShield &&
        threats.incomingProjectile &&
        (!closestMelee || closestMelee.dist > 3.2)
      ) {
        if (raiseShieldBriefly(randomInt(240, 360), now)) {
          setLookTarget(
            Math.atan2(-(closestRanged.entity.position.x - pos.x), -(closestRanged.entity.position.z - pos.z)),
            0
          );
        }
      }

      const retreatThreats = [...threats.allActiveThreats, ...threats.creepers];
      const retreatSpread = computeThreatAngularSpread(pos, retreatThreats);
      let awayAllYaw = retreatSpread.isSurrounded
        ? retreatSpread.openGapYaw
        : computeMultiThreatAwayYaw(pos, retreatThreats);
      if (threats.rangedActive.length > 0 || threats.incomingProjectile) {
        awayAllYaw = normalizeAngle(awayAllYaw + rangedZigZagDir * 0.65);
      }

      const boxedWhileRetreat = pvpSkills.detectEnclosedBoxTrap(pos).isBoxedIn;
      const steered = boxedWhileRetreat ? false : steerTowardYaw3D(awayAllYaw, true, !shieldActive && !peelState, false);
      if (!steered) {
        // Đường rút bị bịt kín hoặc bị giam block -> hủy rút ngay lập tức, quay lại đánh phản công & phá lồng thoát ra!
        retreatUntil = 0;
        corneredFightUntil = now + 3500;
      } else {
        return true;
      }
    }

    // 2.5. Giải quyết mục tiêu PvP Người chơi (từ lệnh !danh/!pvp đơn, !pvp team/ffa đa mục tiêu, HOẶC phản công !pvp)
    function resolveActivePvpPlayerTarget() {
      const selfKey = normalizeTargetKey(bot.username);
      const checkCandidate = (nameHint, isHunt) => {
        if (!nameHint || !bot.players) return null;
        const hintKey = normalizeTargetKey(nameHint);
        if (!hintKey || (selfKey && hintKey === selfKey)) {
          return null;
        }
        let matchedName = null;
        let matchedPlayer = null;
        for (const [n, p] of Object.entries(bot.players)) {
          if (normalizeTargetKey(n) === hintKey) {
            matchedName = n;
            matchedPlayer = p;
            break;
          }
        }
        if (!matchedPlayer) {
          if (isHunt) {
            return { dropped: true, reason: 'đã thoát khỏi máy chủ', name: nameHint };
          }
          pvpRetaliateTargetName = null;
          pvpRetaliateUntil = 0;
          return null;
        }
        // Tuyệt đối KHÔNG đánh người chơi đang ở chế độ Sáng tạo / Khán giả (đặc biệt là quản trị viên!)
        if (isPlayerCreativeOrSpectator(bot, matchedName)) {
          if (isHunt) {
            return { dropped: true, reason: 'đang ở chế độ Sáng tạo', name: matchedName };
          }
          pvpRetaliateTargetName = null;
          pvpRetaliateUntil = 0;
          log('PVP', `${matchedName} chuyển sang chế độ Sáng tạo — dừng đánh trả.`);
          return null;
        }
        const ent = matchedPlayer.entity;
        if (!ent || !ent.position) return null;
        const d = Math.hypot(ent.position.x - pos.x, ent.position.z - pos.z);
        if (!isHunt && d > 36) {
          pvpRetaliateTargetName = null;
          pvpRetaliateUntil = 0;
          return null;
        }
        return {
          entity: ent,
          name: matchedName,
          dist: d,
          dy: Math.abs(ent.position.y - pos.y),
          isPlayer: true,
          isRanged: false,
          isCreeper: false,
          isBaby: false,
          los: d <= 3.0 ? true : hasLineOfSightToEntity(pos, ent),
        };
      };

      const huntList = pvpHuntTargetList.length > 0
        ? pvpHuntTargetList
        : (pvpHuntTargetName ? [pvpHuntTargetName] : []);

      if (huntList.length > 0) {
        let bestHunt = null;
        const kept = [];
        const droppedEntries = [];
        for (let i = 0; i < huntList.length; i++) {
          const hint = huntList[i];
          const res = checkCandidate(hint, true);
          if (res && res.dropped) {
            droppedEntries.push(res);
            continue;
          }
          kept.push(hint);
          if (res && (!bestHunt || res.dist < bestHunt.dist)) {
            bestHunt = res;
          }
        }
        if (droppedEntries.length > 0) {
          pvpHuntTargetList = kept;
          pvpHuntTargetName = bestHunt ? bestHunt.name : (kept[0] || null);
          if (kept.length === 0) {
            const lastDrop = droppedEntries[droppedEntries.length - 1];
            pvpHuntMode = 'single';
            log('PVP', `Tất cả mục tiêu đã rời/chuyển Sáng tạo (cuối: ${lastDrop.name}) — kết thúc lệnh PvP.`);
            if (typeof onPvpHuntEnded === 'function') onPvpHuntEnded(lastDrop.name, lastDrop.reason);
          } else {
            for (const d of droppedEntries) {
              log('PVP', `Loại ${d.name} khỏi danh sách PvP (${d.reason}), còn ${kept.length} mục tiêu.`);
            }
          }
        } else if (bestHunt) {
          pvpHuntTargetName = bestHunt.name;
        }
        if (bestHunt) return bestHunt;
      }

      if (pvpRetaliationEnabled && pvpRetaliateTargetName && now < pvpRetaliateUntil) {
        const ret = checkCandidate(pvpRetaliateTargetName, false);
        if (ret && !ret.dropped) return ret;
      } else if (pvpRetaliateTargetName && now >= pvpRetaliateUntil) {
        pvpRetaliateTargetName = null;
      }
      return null;
    }

    const pvpTarget = resolveActivePvpPlayerTarget();

    // Trong chế độ emergencyOnly (đang làm lệnh người dùng như !stop/!dao/!den):
    // VẪN TỰ VỆ PHẢN CÔNG nếu có mục tiêu PvP đang hoạt động, bị quái áp sát <= 4.5 block hoặc vừa bị bắn/đánh trúng!
    const attackedUrgently =
      Boolean(pvpTarget) ||
      threats.recentlyDamaged ||
      (meleeReachable.length > 0 && meleeReachable[0].dist <= 4.5) ||
      (rangedReachable.length > 0 && rangedReachable[0].dist <= 8.5);
    if (!pvpTarget && !config.enableMobCombat) return false;
    if (emergencyOnly && !attackedUrgently) return false;

    // 3. CHỌN MỤC TIÊU PvP CHỦ ĐỘNG (PHẢN CÔNG MẠNH MẼ — KHÔNG CHẠY TRỐN NHÁT GAN!):
    let primary = null;
    let combatMode = 'melee'; // 'pvp_duel' | 'melee' | 'mixed_peel' | 'ranged_rush' | 'creeper_kite'
    let activeShooterToDodge = null;

    if (pvpTarget) {
      primary = pvpTarget;
      combatMode = 'pvp_duel';
      activeShooterToDodge = rangedDangerous[0] || null;
    } else if (meleeReachable.length > 0 && meleeReachable[0].dist <= 4.2) {
      primary = meleeReachable[0];
      combatMode = rangedDangerous.length > 0 ? 'mixed_peel' : 'melee';
      activeShooterToDodge = rangedDangerous[0] || null;
    } else if (rangedReachable.length > 0) {
      const shooter = rangedReachable[0];
      // Witch hồi máu & ném thuốc: chỉ áp sát hạ nhanh khi có vũ khí & không ở thế đồ yếu bị vây
      if (
        shooter.entity.name !== 'witch' ||
        (shooter.dist <= 11.5 && hasWeapon && (loadout.tier !== 'fragile' || activePackCount === 1))
      ) {
        primary = shooter;
        combatMode = 'ranged_rush';
        activeShooterToDodge = shooter;
      }
    } else if (meleeReachable.length > 0) {
      primary = meleeReachable[0];
      combatMode = 'melee';
    } else if (
      closestCreeper &&
      !closestCreeper.unreachable &&
      closestCreeper.dist <= 7.5 &&
      hasWeapon &&
      (health > 10 || loadout.hasTotem) &&
      threats.meleeClose.length === 0 &&
      now >= creeperRetreatUntil
    ) {
      primary = closestCreeper;
      combatMode = 'creeper_kite';
    } else if (!selfDefenseOnly && !emergencyOnly && threats.huntZombies.length > 0) {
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

      const suppressPickup =
        typeof isSuppressingItemPickup === 'function' && isSuppressingItemPickup(now);
      if (!selfDefenseOnly && !emergencyOnly && !suppressPickup && now < postCombatLootUntil) {
        const drop = findNearbySurfaceDrop(6.8);
        if (drop && drop.position) {
          logStageOnce('LOOT_FLESH', 'Đang nhặt vật phẩm rơi trên mặt đất...');
          steerTowardPointSmart(drop.position, false, false);
          return true;
        }
      }
      return false;
    }

    // 4. Đổi mục tiêu tức thì (Dynamic Peel) nếu đang đuổi quái xa mà có con cận chiến khác áp sát mặt <= 3.15 block!
    if (!primary.isPlayer && meleeReachable.length > 0 && primary.entity.id !== meleeReachable[0].entity.id) {
      const urgentFlanker = meleeReachable[0];
      if (urgentFlanker.dist <= 3.15 && urgentFlanker.dist < primary.dist - 0.3) {
        primary = urgentFlanker;
        combatMode = rangedDangerous.length > 0 ? 'mixed_peel' : 'melee';
      }
    }

    const target = primary.entity;
    const dist = primary.dist;
    const isBaby = Boolean(primary.isBaby);
    const isPlayerTarget = Boolean(primary.isPlayer);
    const isRangedTarget = Boolean(primary.isRanged);
    const isCreeperTarget = Boolean(primary.isCreeper);
    const targetDisplayName = isPlayerTarget ? (primary.name || target.username || 'Player') : (isBaby ? 'Zombie con' : target.name);

    // 5. Khóa mục tiêu & tự cầm vũ khí tốt nhất ngay lập tức
    if (activeMobId !== target.id) {
      activeMobId = target.id;
      targetAcquiredAt = now;
      targetFirstSwingAt = isPlayerTarget ? now : now + randomInt(15, 40);
      targetBestDist = dist;
      clearChasePath();
      nextAttackCooldownMs = computeNextCooldownMs();
      const modeDesc =
        combatMode === 'pvp_duel'
          ? !loadout.hasAnyOffense
            ? loadout.hasImprovisedTool
              ? 'PvP thiếu vũ khí (dùng tạm công cụ + strafe/W-tap giữ mạng)'
              : 'PvP tay không (strafe/W-tap né đòn linh hoạt)'
            : loadout.missingKey.length > 0
              ? `PvP thích ứng (đang thiếu: ${loadout.missingKey.slice(0, 4).join(', ')})`
              : 'PvP toàn diện (Mace / Elytra / Riptide / phá khiên Rìu / W-tap)'
          : combatMode === 'ranged_rush'
            ? 'sprint chéo áp sát tiêu diệt xạ thủ'
            : combatMode === 'creeper_kite'
              ? 'đánh W-tap đẩy lùi ngắt ngòi nổ Creeper'
              : combatMode === 'mixed_peel'
                ? 'hạ quái cận chiến trước trong khi đi ngang né tên'
                : !loadout.hasWeapon
                  ? loadout.hasImprovisedTool
                    ? 'đánh tạm bằng công cụ + W-tap giữ khoảng cách'
                    : 'đánh tay không W-tap né đòn'
                  : 'combo W-tap đẩy lùi chuẩn PvP';
      log(
        'COMBAT',
        `Khóa mục tiêu ${targetDisplayName} (cách ${dist.toFixed(1)} block) — ${modeDesc}.`
      );
      equipBestGearIfAvailable().catch(() => {});
    } else {
      if (dist < targetBestDist - 0.45) {
        targetBestDist = dist;
        targetAcquiredAt = now;
      } else if (!isPlayerTarget && dist > 3.6 && now - targetAcquiredAt > 5000) {
        unreachableTargets.set(target.id, now + 12000);
        log('COMBAT', `Không tiếp cận được ${targetDisplayName} sau 5 giây (vướng tường/vách đá) — tạm bỏ qua.`);
        activeMobId = null;
        clearChasePath();
        return false;
      }
    }

    const nearbyMeleePack = meleeReachable.filter((c) => c.dist <= 5.4);
    const nearbyCombatPack = [...nearbyMeleePack, ...threats.creepers.filter((c) => c.dist <= 5.5)];
    const isPackFight = !isPlayerTarget && nearbyMeleePack.length >= 2;
    const packSpread = computeThreatAngularSpread(pos, nearbyCombatPack);

    // PHÁ VÒNG VÂY (Arc-Strafe Funneling): Nếu đang đánh bầy mà bị kẹp từ 2 phía (> 123°), KHÔNG đứng giữa chịu đánh sau lưng!
    // Chạy vòng ra khe hở rộng nhất để gom toàn bộ bầy về 1 phía trước mặt, đồng thời vẫn phản đòn con áp sát <= 3.05 block!
    if (isPackFight && packSpread.isSurrounded) {
      clearChasePath();
      let unwrapPeel = false;
      if (nearbyMeleePack[0] && nearbyMeleePack[0].dist <= 3.05) {
        unwrapPeel = tryEmergencyPeelHit(pos, nearbyMeleePack[0], now);
      }
      logStageOnce(
        'UNWRAP_PACK',
        `Bị kẹp sườn (${nearbyCombatPack.length} quái) — lách vòng cung gom đàn về 1 hướng trước mặt!`
      );
      if (steerTowardYaw3D(packSpread.openGapYaw, true, !unwrapPeel, false)) {
        return true;
      }
    }

    // Giơ khiên chớp nhoáng 220-340ms CHỈ khi THỰC SỰ cầm khiên còn bền, KHÔNG bị rìu vô hiệu hóa, không có đối thủ cầm rìu cạnh bên!
    if (
      activeShooterToDodge &&
      activeShooterToDodge.entity.name !== 'witch' &&
      dist > 3.8 &&
      !axeThreatNear &&
      loadout.hasUsableShield &&
      threats.incomingProjectile &&
      threats.incomingProjectile.dist <= 6.8 &&
      (!meleeReachable[0] || meleeReachable[0].dist > 3.3)
    ) {
      if (raiseShieldBriefly(randomInt(220, 340), now)) {
        const sdx = activeShooterToDodge.entity.position.x - pos.x;
        const sdz = activeShooterToDodge.entity.position.z - pos.z;
        setLookTarget(Math.atan2(-sdx, -sdz), 0);
        bot.setControlState('forward', false);
        bot.setControlState('sprint', false);
        return true;
      }
    }

    // 6. Ngắm chính xác vào bề mặt AABB mục tiêu kèm dự đoán vận tốc 3D (X, Y, Z) & tầm nhìn đa điểm (ngực/đầu/chân)
    const aim = computeOptimalHitboxAim(pos, target, isBaby, bot.player?.ping);
    const targetHeightForLos = isBaby ? 0.92 : (typeof target.height === 'number' && target.height > 0.3 ? target.height : 1.8);
    const targetDyAbsPre = Math.abs(target.position.y - pos.y);
    const visibleAimRatio =
      dist <= 1.35 && targetDyAbsPre <= 0.9 ? 0.55 : findVisibleAimHeightRatio(pos, target.position, targetHeightForLos);
    const los = visibleAimRatio !== null;
    let resolvedAimPitch = aim.aimPitch;
    if (visibleAimRatio !== null && visibleAimRatio !== 0.55) {
      // Nếu phần ngực bị tường/mép hố che, chỉnh tâm ngắm thẳng vào phần đầu (0.88) hoặc chân (0.22) đang lộ qua khe!
      const visDy = target.position.y + targetHeightForLos * visibleAimRatio - (pos.y + 1.62);
      const visHoriz = Math.max(0.08, Math.hypot(target.position.x - pos.x, target.position.z - pos.z));
      resolvedAimPitch = Math.atan2(visDy, visHoriz);
    }
    const aimYaw = normalizeAngle(aim.aimYaw + randomBetween(-0.015, 0.015));
    const aimPitch = Math.max(-1.52, Math.min(1.52, resolvedAimPitch + randomBetween(-0.012, 0.012)));

    // 6b. Kích hoạt kỹ năng PvP nâng cao khi đủ đồ:
    //  - Giơ Khiên đỡ End Crystal nguy hiểm của đối thủ!
    //  - Đập Chùy Mace, Phá khiên Rìu, Hit-Crystal phá Totem, Respawn Anchor, Bắn Cung/Nỏ đón hướng, Pearl/Cobweb!
    const trickState = pvpSkills.evaluateAndRunPvpTricks(
      target,
      aim,
      dist,
      isPlayerTarget,
      isPackFight,
      now,
      los
    );
    if (trickState.handledMovement) {
      return true;
    }

    // KHÓA VŨ KHÍ LIÊN TỤC TRONG GIAO TRANH:
    // KHÔNG ĐƯỢC giật kiếm hoặc giật góc nhìn khi pathExecutor/blockPlacer đang leo cột khối (pillar_up), bắc cầu (bridge), đập khối hay mở cửa!
    const activeChaseWp = chasePath[chasePathIdx] || null;
    const isActiveBuildChain = Boolean(
      activeChaseWp &&
      (activeChaseWp.action === 'pillar_up' || activeChaseWp.action === 'bridge') &&
      target.position.y - pos.y > 1.15
    );
    const navActionBusy = Boolean((pathExecutor && pathExecutor.isBusy()) || (blockPlacer && blockPlacer.isBusy()));
    const handUtilityBusy = Boolean(
      trickState.handUtilityBusy || isMainHandProtected() || navActionBusy || isActiveBuildChain
    );
    if (
      !handUtilityBusy &&
      !trickState.wantMaceSmash &&
      !trickState.wantAxeBreak &&
      !isEating &&
      now - lastFastWeaponEquipAt >= 140 &&
      hasBetterWeaponThanHeld()
    ) {
      void equipBestWeaponFast();
    }

    // Chỉ xoay góc nhìn vào mục tiêu cận chiến khi không đang khóa góc nhìn cho Khiên Crystal, ngắm Cung hoặc đặt khối leo lên!
    if (!handUtilityBusy) {
      setLookTarget(aimYaw, aimPitch);
    }

    const minSafeDist = isRangedTarget ? 1.55 : isCreeperTarget ? 2.55 : isBaby ? 2.55 : 2.48;
    const maxLegalSurfaceReach = 2.98;

    if (now > combatStrafeUntil) {
      combatStrafeDir = Math.random() < 0.5 ? -1 : 1;
      combatStrafeUntil = now + (isRangedTarget ? randomInt(280, 480) : randomInt(380, 700));
    }

    // Lá chắn thịt (Meat-Shield): Khi đánh quái cận chiến giữa lúc có Skeleton/Pillager bắn -> lách để đưa quái cận chiến chắn ngang tia tên!
    let antiArrowStrafeDir = combatStrafeDir;
    if (combatMode === 'mixed_peel' && activeShooterToDodge?.entity?.position) {
      const meatDir = computeMeatShieldStrafeDir(pos, primary, activeShooterToDodge, normalizeAngle);
      antiArrowStrafeDir = meatDir === null ? rangedZigZagDir : meatDir;
    }

    const targetDyAbs = Math.abs(target.position.y - pos.y);

    // CHỈ hủy pha leo/bắc cầu/đào khi đối thủ thực sự đã vào tầm chém CÙNG CAO ĐỘ (không hủy khi đối thủ đứng trên đầu!)
    if (los && aim.surfaceDist3D <= 3.15 && targetDyAbs <= 1.5 && pathExecutor && pathExecutor.isBusy()) {
      pathExecutor.abortCurrentAction();
    }

    // 7. Điều khiển chân chuẩn PvP + Phát hiện bị giam block / bơi thoát hố chủ động (KHÔNG BAO GIỜ đứng đơ!)
    const targetAboveDy = target.position.y - pos.y;
    const needVerticalClimb = targetAboveDy > 1.15 || (!bot.entity.onGround && targetAboveDy > 0.75);
    const botVy = typeof bot.entity?.velocity?.y === 'number' ? bot.entity.velocity.y : 0;
    const inFluid = Boolean(bot.entity?.isInWater || bot.entity?.isInLava);
    if (bot.entity.onGround || inFluid) {
      critJumpAirStartAt = 0;
    }
    const boxTrap = pvpSkills.detectEnclosedBoxTrap(pos);
    const swimmingOutBox = pvpSkills.tickBoxWaterSwimOut(pos, now, {
      steerLook: !los || aim.surfaceDist3D > 3.35,
    });
    let movementBlockedInCombat = false;
    if (swimmingOutBox) {
      // Đang bơi vọt lên khỏi hố nước bị giam: giữ nguyên phím jump+forward để thoát hố, đồng thời VẪN chạy tiếp mục 8 để chém phản công!
      clearChasePath();
    } else if (!los || aim.surfaceDist3D > 3.05 || needVerticalClimb) {
      clearShieldIfAttackReady(now);
      if ((isRangedTarget || isPlayerTarget) && los && targetDyAbs <= 1.35 && !needVerticalClimb) {
        // SPRINT-STRAFE PvP THẬT (cùng mặt phẳng): Nhìn thẳng vào mục tiêu + giữ W + Sprint + lách A/D liên tục!
        const directYaw = Math.atan2(-(target.position.x - pos.x), -(target.position.z - pos.z));
        const forwardSafe = isDirectionSafeStep(bot, pos, directYaw, 1.0, false);
        if (forwardSafe.safe) {
          clearChasePath();
          const sideYaw = normalizeAngle(directYaw + (rangedZigZagDir < 0 ? Math.PI / 2 : -Math.PI / 2));
          const sideSafe = isDirectionSafeStep(bot, pos, sideYaw, 0.9, false).safe;
          bot.setControlState('sneak', false);
          bot.setControlState('back', false);
          bot.setControlState('forward', true);
          bot.setControlState('sprint', !shieldActive && forwardSafe.kind === 'flat');
          bot.setControlState('left', sideSafe && rangedZigZagDir < 0);
          bot.setControlState('right', sideSafe && rangedZigZagDir > 0);
          if (forwardSafe.kind === 'step_up' && bot.entity.onGround) {
            triggerShortJump(230);
          }
        } else {
          // Bị cây/đá/vách cao chắn trước mặt -> Truy đuổi 3D (cầu thang/nhảy/leo/bắc cầu/đập khối)
          const movedOk = steerTowardPointSmart(target.position, true, false);
          if (!movedOk) movementBlockedInCombat = true;
        }
      } else {
        const shouldSprintApproach = dist > 3.2 && !isPackFight && targetDyAbs <= 1.35;
        const movedOk = steerTowardPointSmart(target.position, shouldSprintApproach, los && targetDyAbs <= 1.35);
        if (!movedOk) movementBlockedInCombat = true;
      }
    } else if (isRangedTarget) {
      // ĐÃ ÁP SÁT XẠ THỦ (<= 3.05 block): Quấn vòng tròn gắt quanh xạ thủ + W-tap dứt điểm nhanh!
      clearChasePath();
      const leftYaw = normalizeAngle(bot.entity.yaw + Math.PI / 2);
      const rightYaw = normalizeAngle(bot.entity.yaw - Math.PI / 2);
      const leftSafe = isDirectionSafeStep(bot, pos, leftYaw, 0.9, false).safe;
      const rightSafe = isDirectionSafeStep(bot, pos, rightYaw, 0.9, false).safe;
      const goLeft = leftSafe && (!rightSafe || rangedZigZagDir < 0);
      const wantBackRanged = dist < minSafeDist;
      const backSafeRanged = wantBackRanged
        ? isDirectionSafeStep(bot, pos, normalizeAngle(bot.entity.yaw + Math.PI), 0.9, false).safe
        : false;
      bot.setControlState('back', wantBackRanged && backSafeRanged);
      bot.setControlState('forward', dist > 2.15);
      bot.setControlState('sprint', now < wTapUntil && dist > 1.9);
      bot.setControlState('left', goLeft && leftSafe);
      bot.setControlState('right', !goLeft && rightSafe);
    } else if (isCreeperTarget) {
      // ĐÃ VÀO TẦM CHÉM CREEPER (<= 3.05 block): Đứng mép tầm với, chuẩn bị tung đòn W-tap hất văng!
      clearChasePath();
      const wantBackCreeper = dist < 2.5;
      const backSafeCreeper = wantBackCreeper
        ? isDirectionSafeStep(bot, pos, normalizeAngle(bot.entity.yaw + Math.PI), 0.9, false).safe
        : false;
      bot.setControlState('back', wantBackCreeper && backSafeCreeper);
      bot.setControlState('forward', dist > 2.8);
      bot.setControlState('sprint', true);
      bot.setControlState('left', false);
      bot.setControlState('right', false);
    } else if (isPackFight) {
      // Đánh bầy 2-5 quái đã gom gọn trước mặt: giữ chân trên mặt đất để kích hoạt chém quét (Sweeping Edge), vừa lùi vừa đưa quái chắn tên!
      const awayPackYaw = computeMultiThreatAwayYaw(pos, nearbyMeleePack);
      clearChasePath();
      if (dist < 2.95) {
        performSafeBackpedalOrStrafe(pos, awayPackYaw, antiArrowStrafeDir);
      } else {
        bot.setControlState('forward', false);
        bot.setControlState('sprint', false);
        bot.setControlState('back', false);
        if (antiArrowStrafeDir === 0) {
          bot.setControlState('left', false);
          bot.setControlState('right', false);
        } else {
          const sideYaw = normalizeAngle(bot.entity.yaw + (antiArrowStrafeDir < 0 ? Math.PI / 2 : -Math.PI / 2));
          if (isDirectionSafeStep(bot, pos, sideYaw, 0.9, false).safe) {
            bot.setControlState('left', antiArrowStrafeDir < 0);
            bot.setControlState('right', antiArrowStrafeDir > 0);
          }
        }
      }
    } else if (isPlayerTarget) {
      // CHÂN PvP NGƯỜI CHƠI CHỦ ĐỘNG 100% — KHÔNG BAO GIỜ ĐỨNG YÊN 1 TICK NÀO!
      // Liên tục strafe vòng cung quanh đối thủ + W-tap sprint-reset chuẩn (nhả sprint ~75ms sau đòn) + Crit Jump chuẩn 1.9+!
      clearChasePath();
      const leftYaw = normalizeAngle(bot.entity.yaw + Math.PI / 2);
      const rightYaw = normalizeAngle(bot.entity.yaw - Math.PI / 2);
      const leftSafe = isDirectionSafeStep(bot, pos, leftYaw, 0.95, false).safe;
      const rightSafe = isDirectionSafeStep(bot, pos, rightYaw, 0.95, false).safe;
      if (combatStrafeDir === -1 && !leftSafe && rightSafe) {
        combatStrafeDir = 1;
      } else if (combatStrafeDir === 1 && !rightSafe && leftSafe) {
        combatStrafeDir = -1;
      }
      const goLeft = combatStrafeDir < 0 && leftSafe;
      const goRight = combatStrafeDir > 0 && rightSafe;

      const inSprintReset = now < sprintResetUntil;
      const wTapping = !inSprintReset && now < wTapUntil;
      const preparingCritDescent =
        !bot.entity.onGround &&
        !inFluid &&
        botVy < -0.05 &&
        now - lastAttackAt >= nextAttackCooldownMs * 0.8;
      const steepElevationFight = Math.abs(targetAboveDy) >= 1.25;

      let wantBackPlayer = false;
      if (steepElevationFight) {
        // Đánh lệch trục Y (đối thủ đứng cao hơn hoặc thấp hơn >= 1.25 block):
        // TUYỆT ĐỐI không lùi theo khoảng cách ngang 2D < 1.95 (sẽ tụt khỏi mép/mất tầm với dọc)!
        bot.setControlState('forward', dist > 1.25 && isDirectionSafeStep(bot, pos, bot.entity.yaw, 0.9, false).safe);
        bot.setControlState('sprint', false);
      } else if (inSprintReset) {
        // W-tap sprint-reset chuẩn Java: nhả sprint ~1.5 tick sau cú chém để cú chém tiếp theo tiếp tục đẩy lùi tối đa!
        bot.setControlState('sprint', false);
        bot.setControlState('forward', dist > 2.55);
        wantBackPlayer = now < postHitBackUntil && dist < 2.05;
      } else if (dist < 1.95) {
        // Quá sát dính người -> lùi nhẹ (chỉ khi sau lưng an toàn) + lách vòng để giữ góc chém và tránh rơi vực/kẹt góc
        bot.setControlState('forward', false);
        bot.setControlState('sprint', false);
        wantBackPlayer = true;
      } else if (dist > 2.45) {
        // Hơi giãn cự ly -> LUÔN tiến áp sát + sprint-strafe, không bao giờ đứng đực chờ wTap!
        bot.setControlState('forward', true);
        bot.setControlState('sprint', !shieldActive && !preparingCritDescent);
      } else {
        // Vùng combo vàng 1.95–2.45 block: W-tap nhịp nhàng + tiến nhẹ nếu không lách ngang được
        wantBackPlayer = now < postHitBackUntil && dist < 2.2;
        bot.setControlState('forward', wTapping || (!goLeft && !goRight) || dist > 2.25);
        bot.setControlState('sprint', !shieldActive && !preparingCritDescent && (wTapping || dist > 2.28));
      }
      const backSafePlayer = wantBackPlayer
        ? isDirectionSafeStep(bot, pos, normalizeAngle(bot.entity.yaw + Math.PI), 0.92, false).safe
        : false;
      bot.setControlState('back', wantBackPlayer && backSafePlayer);
      // Nếu muốn lùi nhưng sau lưng nguy hiểm/tường -> chuyển mượt sang lách ngang an toàn thay vì kẹt lưng
      const pivotSideSafe = wantBackPlayer && !backSafePlayer && !goLeft && !goRight;
      bot.setControlState('left', !steepElevationFight && (goLeft || (pivotSideSafe && leftSafe)));
      bot.setControlState('right', !steepElevationFight && (goRight || (pivotSideSafe && !leftSafe && rightSafe)));

      if (trickState.wantCritJump && !steepElevationFight && now - lastAttackAt >= nextAttackCooldownMs * 0.65) {
        critJumpAirStartAt = now;
        triggerShortJump(210);
      } else if (targetAboveDy > 1.2 && aim.surfaceDist3D > 2.55 && aim.surfaceDist3D <= 3.3 && bot.entity.onGround) {
        // Nhảy chém với lên đối thủ đứng trên bậc cao!
        triggerShortJump(210);
      }
    } else if (dist < minSafeDist || now < postHitBackUntil) {
      clearChasePath();
      const awayYaw = Math.atan2(-(pos.x - target.position.x), -(pos.z - target.position.z));
      performSafeBackpedalOrStrafe(pos, awayYaw, antiArrowStrafeDir);
    } else {
      // Vùng combo vàng cho mob: W-tap đẩy lùi + strafe mượt + chủ động tiến nhẹ khi > 2.68 (không bao giờ đứng chết trân!)
      clearChasePath();
      const wTapping = now < wTapUntil;
      bot.setControlState('back', false);
      bot.setControlState('forward', (wTapping && dist > 2.52) || dist > 2.68);
      bot.setControlState('sprint', (wTapping && dist > 2.56 && !shieldActive) || (dist > 2.82 && !shieldActive));

      let finalStrafe = antiArrowStrafeDir;
      if (finalStrafe === -1) {
        const leftYaw = normalizeAngle(bot.entity.yaw + Math.PI / 2);
        if (!isDirectionSafeStep(bot, pos, leftYaw, 0.95, false).safe) finalStrafe = 0;
      } else if (finalStrafe === 1) {
        const rightYaw = normalizeAngle(bot.entity.yaw - Math.PI / 2);
        if (!isDirectionSafeStep(bot, pos, rightYaw, 0.95, false).safe) finalStrafe = 0;
      }
      bot.setControlState('left', finalStrafe === -1);
      bot.setControlState('right', finalStrafe === 1);
    }

    // 8. Tung đòn chuẩn xác tuyệt đối (Mace Smash, Rìu phá khiên không bị race, Crit 1.5x đúng pha rơi, Sweeping Cleave, W-tap!)
    const yawErr = Math.abs(normalizeAngle(aimYaw - bot.entity.yaw));
    const pitchErr = Math.abs(aimPitch - bot.entity.pitch);
    const macePriorityStrike = Boolean(trickState.wantMaceSmash);
    const axeBreakStrike = Boolean(trickState.wantAxeBreak);
    const holdingAxe = Boolean(bot.heldItem?.name && bot.heldItem.name.endsWith('_axe'));
    const waitingForAxeEquip = axeBreakStrike && !holdingAxe;

    const effectiveCooldownMs = Math.min(nextAttackCooldownMs, getWeaponBaseCooldownMs(bot.heldItem?.name) + 28);
    const cooldownReady = macePriorityStrike
      ? now - lastAttackAt >= 320
      : axeBreakStrike
        ? now - lastAttackAt >= 280
        : now - lastAttackAt >= effectiveCooldownMs && now >= targetFirstSwingAt;
    const steepPitchFight = Math.abs(targetAboveDy) >= 1.25;
    const maxYawAllowed = macePriorityStrike ? 0.82 : isPlayerTarget ? (steepPitchFight ? 1.1 : 0.75) : 0.62;
    const maxPitchAllowed = macePriorityStrike ? 0.95 : isPlayerTarget ? (steepPitchFight ? 1.05 : 0.85) : 0.68;
    const legalReach = maxLegalSurfaceReach;

    // Đang nhảy Crit Jump mà vẫn đang bay LÊN (vy >= -0.05) -> nén lại ~2-4 tick đợi rơi xuống để kích hoạt Crit 1.5x thật!
    const isDescendingForCrit = Boolean(
      isPlayerTarget &&
      !bot.entity.onGround &&
      !inFluid &&
      botVy < -0.05 &&
      !macePriorityStrike &&
      !axeBreakStrike
    );
    const holdForCritApex = Boolean(
      isPlayerTarget &&
      !macePriorityStrike &&
      !axeBreakStrike &&
      !bot.entity.onGround &&
      !inFluid &&
      critJumpAirStartAt > 0 &&
      now - critJumpAirStartAt < 340 &&
      botVy >= -0.05 &&
      aim.surfaceDist3D <= 2.88
    );

    // CHỐT CHẶN AN TOÀN VŨ KHÍ:
    // Tuyệt đối không vung cục Obsidian / End Crystal / Cobweb / Block / Táo đánh người khi trong túi đang có Kiếm/Rìu!
    const heldWeaponScore = getWeaponScore(bot.heldItem);
    const holdingWrongItemWithBetterWeapon =
      !macePriorityStrike &&
      !axeBreakStrike &&
      heldWeaponScore === 0 &&
      hasBetterWeaponThanHeld();

    if (holdingWrongItemWithBetterWeapon && !handUtilityBusy) {
      void equipBestWeaponFast();
    }

    if (
      !handUtilityBusy &&
      !waitingForAxeEquip &&
      !holdForCritApex &&
      !holdingWrongItemWithBetterWeapon &&
      los &&
      aim.surfaceDist3D <= legalReach &&
      yawErr < maxYawAllowed &&
      pitchErr < maxPitchAllowed &&
      cooldownReady
    ) {
      releaseShield();
      lastAttackAt = now;
      nextAttackCooldownMs = computeNextCooldownMs();

      // - Đánh bầy cầm KIẾM: tắt sprint để kích hoạt Sweeping Attack
      // - Đang rơi Crit Hit trong PvP: BẮT BUỘC tắt sprint trước khi đánh để Minecraft Java tính Critical Hit 1.5x!
      // - Đánh mặt đất 1v1: bật sprint lúc chạm để kích hoạt Sprint-Knockback, rồi nhả sprint 75ms ngay sau đòn (W-tap thật)!
      let triggerGroundSprintReset = false;
      if (isPackFight && loadout.isSword) {
        try {
          bot.setControlState('sprint', false);
        } catch {
          // ignore
        }
      } else if (isDescendingForCrit) {
        critJumpAirStartAt = 0;
        try {
          bot.setControlState('sprint', false);
        } catch {
          // ignore
        }
      } else if (
        !macePriorityStrike &&
        !axeBreakStrike &&
        !steepPitchFight &&
        dist >= (isRangedTarget ? 1.6 : 1.95)
      ) {
        const forwardSafeToLunge = isDirectionSafeStep(bot, pos, bot.entity.yaw, 0.9, false).safe;
        if (forwardSafeToLunge) {
          wTapUntil = now + 185;
          triggerGroundSprintReset = isPlayerTarget && Boolean(bot.entity.onGround);
          try {
            bot.setControlState('back', false);
            bot.setControlState('forward', true);
            bot.setControlState('sprint', true);
          } catch {
            // ignore
          }
        }
      }

      try {
        bot.attack(target);
        if (triggerGroundSprintReset) {
          // Chờ qua 1 nhịp vật lý (~50ms) để đòn chạm đăng ký đầy đủ Sprint-Knockback rồi mới nhả sprint reset (W-tap thật).
          sprintResetUntil = now + 125;
          setTimeout(() => {
            if (!isAlive() || isShuttingDown()) return;
            try {
              bot.setControlState('sprint', false);
            } catch {
              // ignore
            }
          }, 50);
        }
        pvpSkills.onMeleeHitTarget(target, now);
        if (macePriorityStrike) {
          log('PVP', `Tung đòn đập Chùy MACE SMASH vào ${targetDisplayName} từ trên không!`);
        } else if (axeBreakStrike) {
          pvpSkills.onAxeHitTarget(target, now);
        }
      } catch {
        // ignore
      }

      if (isPlayerTarget && pvpRetaliateTargetName && targetDisplayName.toLowerCase() === pvpRetaliateTargetName.toLowerCase()) {
        pvpRetaliateUntil = now + 30000;
      } else if (aggroNeutralMobUntil.has(target.id)) {
        aggroNeutralMobUntil.set(target.id, now + 22000);
      }

      if (isCreeperTarget) {
        creeperRetreatUntil = now + 850;
        creeperCloseSince.delete(target.id);
      } else if (!isRangedTarget && !isPlayerTarget && !macePriorityStrike && dist < 2.85) {
        postHitBackUntil = now + randomInt(160, 230);
      } else if (isPlayerTarget && !macePriorityStrike && dist < 2.05) {
        postHitBackUntil = now + randomInt(90, 140);
      }
    }

    // 9. Thoát lồng/hố block CHỦ ĐỘNG ngay sau khi kiểm tra phản công:
    // Nếu bị giam 4 phía hoặc kẹt cứng không còn hướng đi -> nhảy đặt block leo lên / đổ nước bơi ra (kèm tự múc) / đập phá vách!
    if ((boxTrap.isBoxedIn || movementBlockedInCombat) && !swimmingOutBox && !handUtilityBusy) {
      void pvpSkills.tryEscapeBoxTrapAsync(target, now, {
        inPvp: isInActivePvp(now),
        forceWhenStuck: movementBlockedInCombat,
      });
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

    // Dọn rác RAM định kỳ mỗi 20 giây để không phình bộ nhớ trên Render 512MB
    if (now - lastMemoryPruneAt >= 20000) {
      lastMemoryPruneAt = now;
      for (const [k, exp] of unreachableTargets.entries()) {
        if (now >= exp) unreachableTargets.delete(k);
      }
      if (creeperCloseSince.size > 16) {
        for (const [k, ts] of creeperCloseSince.entries()) {
          if (now - ts > 10000) creeperCloseSince.delete(k);
        }
      }
      if (aggroNeutralMobUntil.size > 0) {
        for (const [k, exp] of aggroNeutralMobUntil.entries()) {
          if (now >= exp) aggroNeutralMobUntil.delete(k);
        }
      }
      pvpSkills.pruneCaches(now);
    }

    const inActivePvpNow = isInActivePvp(now);

    // Ưu tiên 0 (MỌI LÚC): MLG đáp đất giảm/triệt tiêu sát thương rơi (Ngọc Ender chỉ dùng khi đang PvP!)
    if (pvpSkills.tickSafeLanding(now, { inPvp: inActivePvpNow })) {
      return true;
    }

    // Ưu tiên 0.5: Giơ Khiên xoay mặt đỡ End Crystal nguy hiểm (kể cả khi đang ăn hoặc đang lùi!)
    if (pvpSkills.tickReactiveCrystalShield(now)) {
      return true;
    }

    // Ưu tiên 0.6: Chống chết đuối khẩn cấp khi chìm sâu dưới nước
    if (tickWaterSurvival(now)) {
      return true;
    }

    // Ưu tiên 0.7: Thoát Lava / Vực sâu bằng Ender Pearl — CHỈ kích hoạt khi đang PvP & kỹ năng pearl BẬT!
    if (inActivePvpNow && pvpSkills.getPvpConfig().skills.pearl && !pvpSkills.isHandUtilityBusy()) {
      const feetBlkNow = getBlockSafe(bot, Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z));
      const headBlkNow = getBlockSafe(bot, Math.floor(pos.x), Math.floor(pos.y + 1), Math.floor(pos.z));
      const inLavaNow =
        feetBlkNow?.name === 'lava' ||
        feetBlkNow?.name === 'flowing_lava' ||
        headBlkNow?.name === 'lava' ||
        headBlkNow?.name === 'flowing_lava';
      const dimNow = String(bot.game?.dimension || 'overworld').toLowerCase();
      const fallingIntoVoid =
        (dimNow.includes('end') ? pos.y < 2 : pos.y < -56) &&
        typeof bot.entity.velocity?.y === 'number' &&
        bot.entity.velocity.y < -0.2;
      if (inLavaNow || fallingIntoVoid) {
        void pvpSkills.tryPearlEscapeAsync(null, now, {
          urgentLavaOrVoid: true,
          reason: inLavaNow ? 'thoát hồ lava khi PvP' : 'thoát rơi vực khi PvP',
        });
      }
    }

    // Đang ăn -> LUÔN tiếp tục di chuyển né quái trong lúc nhai (không bao giờ đứng yên cho quái đấm!)
    if (isEating) {
      moveWhileEatingTick(pos);
      return true;
    }

    // Ưu tiên 1: Tự ăn thông minh — nếu đang có quái gần mà máu còn khỏe (> 13) & thanh đói > 9 thì ĐÁNH XONG MỚI ĂN!
    const edibleNow = findEdibleFood();
    if (edibleNow && now >= nextEatRetryAt) {
      const hpNow = typeof bot.health === 'number' ? bot.health : 20;
      const foodNow = typeof bot.food === 'number' ? bot.food : 20;
      const pvpEnemy = getActivePvpEnemyEntry(pos);
      const nearbyFight = findClosestImmediateThreat(8.5, 14.5) || Boolean(pvpEnemy);
      const isGappleFood = EMERGENCY_HEAL_FOODS.has(edibleNow.name);
      const isDefensiveStyle = pvpSkills.getPvpConfig().style === 'defensive';
      const urgentHpCut = pvpEnemy && isGappleFood ? (isDefensiveStyle ? 15.5 : 14.5) : 13;
      const urgentEat = hpNow <= urgentHpCut || foodNow <= 9 || !nearbyFight;

      if (urgentEat) {
        const mobThreat = findClosestImmediateThreat(3.8, 0);
        const closeThreat =
          pvpEnemy && pvpEnemy.dist <= 4.2 && (!mobThreat || pvpEnemy.dist < mobThreat.dist)
            ? pvpEnemy
            : mobThreat;
        if (closeThreat && closeThreat.entity?.position) {
          if (eatKiteStartedAt === 0) eatKiteStartedAt = now;
          const kiteMs = closeThreat.isPlayer ? 620 : 900;
          if (now - eatKiteStartedAt < kiteMs) {
            const awayYaw = Math.atan2(
              -(pos.x - closeThreat.entity.position.x),
              -(pos.z - closeThreat.entity.position.z)
            );
            steerTowardYaw3D(awayYaw, true, true, false);
            return true;
          }
        }
        void tryAutoEat();
        moveWhileEatingTick(pos);
        return true;
      }
      eatKiteStartedAt = 0;
    } else {
      eatKiteStartedAt = 0;
    }

    // Ưu tiên 2: Phản công PvP (người chơi & quái: Mace, Elytra, Riptide, phá khiên, xạ thủ, Creeper, đánh đông)
    if (handleZombieCombatTick(Boolean(options.emergencyOnly), Boolean(options.selfDefenseOnly))) {
      return true;
    }

    return false;
  }

  function setPvpMode(enabled) {
    pvpRetaliationEnabled = Boolean(enabled);
    if (!pvpRetaliationEnabled) {
      pvpHuntTargetName = null;
      pvpHuntTargetList = [];
      pvpHuntMode = 'single';
      pvpRetaliateTargetName = null;
      pvpRetaliateUntil = 0;
      lastPlayerSwingAt.clear();
      releaseShield();
      pvpSkills.reset({ preserveBucketScoop: true });
      clearChasePath();
    }
    log(
      'PVP',
      pvpRetaliationEnabled
        ? 'Đã BẬT chế độ PvP phản công (ai tấn công bot sẽ bị quật lại, trừ quản trị viên đang Sáng tạo).'
        : 'Đã TẮT chế độ PvP phản công và xóa sạch mục tiêu đang khóa.'
    );
    return pvpRetaliationEnabled;
  }

  function setPvpHuntTargets(names, mode = 'team') {
    const selfKey = normalizeTargetKey(bot.username);
    const seen = new Set();
    const cleaned = [];
    const arr = Array.isArray(names) ? names : [];
    for (let i = 0; i < arr.length; i++) {
      const n = String(arr[i] || '').trim();
      const k = normalizeTargetKey(n);
      if (!k || (selfKey && k === selfKey) || seen.has(k)) continue;
      seen.add(k);
      cleaned.push(n);
      if (cleaned.length >= 16) break;
    }
    pvpHuntTargetList = cleaned;
    pvpHuntMode = mode === 'ffa' ? 'ffa' : mode === 'team' ? 'team' : 'single';
    pvpHuntTargetName = cleaned[0] || null;
    if (cleaned.length > 0) {
      activeMobId = null;
      clearChasePath();
      log('PVP', `Khóa ${cleaned.length} mục tiêu PvP (${pvpHuntMode.toUpperCase()}): ${cleaned.join(', ')}`);
    }
    return [...pvpHuntTargetList];
  }

  function setPvpHuntTarget(playerName) {
    const clean = playerName ? String(playerName).trim() : null;
    if (!clean) {
      pvpHuntTargetName = null;
      pvpHuntTargetList = [];
      pvpHuntMode = 'single';
      return null;
    }
    const selfKey = normalizeTargetKey(bot.username);
    if (selfKey && normalizeTargetKey(clean) === selfKey) {
      log('PVP', `Từ chối tự khóa mục tiêu vào chính bot (${bot.username}).`);
      return null;
    }
    const list = setPvpHuntTargets([clean], 'single');
    return list[0] || null;
  }

  function clearPvpTargets(reason = '') {
    const had = Boolean(hasActivePvpHunt() || pvpRetaliateTargetName || activeMobId !== null);
    pvpHuntTargetName = null;
    pvpHuntTargetList = [];
    pvpHuntMode = 'single';
    pvpRetaliateTargetName = null;
    pvpRetaliateUntil = 0;
    activeMobId = null;
    lastPlayerSwingAt.clear();
    releaseShield();
    pvpSkills.reset({ preserveBucketScoop: true });
    clearChasePath();
    if (had && reason) {
      log('PVP', reason);
    }
  }

  function resetOnSpawn() {
    releaseShield();
    shieldDisabledUntil = 0;
    pvpSkills.reset();
    pvpHuntTargetName = null;
    pvpHuntTargetList = [];
    pvpHuntMode = 'single';
    pvpRetaliateTargetName = null;
    pvpRetaliateUntil = 0;
    lastPlayerSwingAt.clear();
    isEating = false;
    eatKiteStartedAt = 0;
    activeMobId = null;
    targetAcquiredAt = 0;
    targetBestDist = Infinity;
    retreatUntil = 0;
    retreatProgressAt = 0;
    corneredFightUntil = 0;
    creeperRetreatUntil = 0;
    creeperCloseSince.clear();
    aggroNeutralMobUntil.clear();
    wTapUntil = 0;
    sprintResetUntil = 0;
    critJumpAirStartAt = 0;
    postHitBackUntil = 0;
    lastKnownHealth = typeof bot.health === 'number' ? bot.health : 20;
    lastDamagedAt = 0;
    lastProjectileFlipAt = 0;
    lastStageLogged = '';
    steerProgressAt = 0;
    steerLastChosenYaw = null;
    steerLastSide = 0;
    steerLastTurnAt = 0;
    steerWallHoldUntil = 0;
    waterDiggingBusy = false;
    waterEscapeTrackAt = 0;
    unreachableTargets.clear();
    clearChasePath();
  }

  function stop() {
    releaseShield();
    shieldDisabledUntil = 0;
    pvpSkills.reset();
    pvpHuntTargetName = null;
    pvpHuntTargetList = [];
    pvpHuntMode = 'single';
    pvpRetaliateTargetName = null;
    pvpRetaliateUntil = 0;
    isEating = false;
    eatKiteStartedAt = 0;
    activeMobId = null;
    retreatUntil = 0;
    retreatProgressAt = 0;
    corneredFightUntil = 0;
    creeperRetreatUntil = 0;
    creeperCloseSince.clear();
    aggroNeutralMobUntil.clear();
    wTapUntil = 0;
    sprintResetUntil = 0;
    critJumpAirStartAt = 0;
    postHitBackUntil = 0;
    waterDiggingBusy = false;
    waterEscapeTrackAt = 0;
    steerLastChosenYaw = null;
    steerLastSide = 0;
    steerLastTurnAt = 0;
    steerWallHoldUntil = 0;
    clearChasePath();
  }

  function hasNearbyThreat() {
    if (!isAlive() || isShuttingDown() || !bot.entity?.position) return false;
    const now = Date.now();
    if (
      isEating ||
      activeMobId !== null ||
      hasActivePvpHunt() ||
      (pvpRetaliationEnabled && Boolean(pvpRetaliateTargetName) && now < pvpRetaliateUntil) ||
      pvpSkills.isBusy() ||
      now < retreatUntil ||
      now < creeperRetreatUntil ||
      now - lastDamagedAt <= 6500
    ) {
      return true;
    }
    return Boolean(findClosestImmediateThreat(9.5, 16.5));
  }

  return {
    tick,
    tickSafeLanding: () => pvpSkills.tickSafeLanding(Date.now(), { inPvp: isInActivePvp(Date.now()) }),
    tickReactiveCrystalShield: () => pvpSkills.tickReactiveCrystalShield(Date.now()),
    tickWaterSurvival: () => tickWaterSurvival(Date.now()),
    isUnderwaterEscaping,
    detectEnclosedBoxTrap: () =>
      bot.entity?.position
        ? pvpSkills.detectEnclosedBoxTrap(bot.entity.position)
        : { isBoxedIn: false, blockedSides: 0, canClimbUp: true, roofedIn: false },
    tickBoxWaterSwimOut: (opts = {}) =>
      bot.entity?.position ? pvpSkills.tickBoxWaterSwimOut(bot.entity.position, Date.now(), opts) : false,
    tryEscapeBoxTrap: (now = Date.now(), opts = {}) => pvpSkills.tryEscapeBoxTrapAsync(null, now, opts),
    resetOnSpawn,
    stop,
    setPvpMode,
    isPvpModeEnabled: () => pvpRetaliationEnabled,
    isInActivePvp,
    setPvpStyle: (styleName) => pvpSkills.setPvpStyle(styleName),
    setPvpSkillFlag: (skillKey, enabled) => pvpSkills.setPvpSkillFlag(skillKey, enabled),
    getPvpConfig: () => pvpSkills.getPvpConfig(),
    forceEatNow,
    setPvpHuntTarget,
    setPvpHuntTargets,
    clearPvpTargets,
    addAdminOwner,
    removeAdminOwner,
    setBodyguardTarget,
    getBodyguardTarget: () => bodyguardOwnerName,
    clearActiveMobTarget,
    getPvpState: () => ({
      pvpMode: pvpRetaliationEnabled,
      huntTarget: pvpHuntTargetName,
      huntTargets: [...pvpHuntTargetList],
      huntMode: pvpHuntMode,
      retaliateTarget: pvpRetaliateTargetName,
      pvpStyle: pvpSkills.getPvpConfig().style,
    }),
    equipBestArmorAndGear: (opts) => equipBestGearIfAvailable(opts),
    equipBestWeaponFast,
    isHandUtilityBusy: () => pvpSkills.isHandUtilityBusy(),
    isBusy: () =>
      isEating ||
      activeMobId !== null ||
      hasActivePvpHunt() ||
      pvpSkills.isBusy() ||
      Date.now() < retreatUntil,
    isCombatUrgent: () =>
      isEating ||
      activeMobId !== null ||
      hasActivePvpHunt() ||
      Boolean(pvpRetaliateTargetName) ||
      pvpSkills.isBusy() ||
      Date.now() < retreatUntil,
    hasNearbyThreat,
  };
}

module.exports = {
  createSurvivalController,
  getWeaponBaseCooldownMs,
  getWeaponTier,
  getShieldRemainingDurability,
  assessCombatLoadout,
  computePackThreatWeight,
  computeOptimalHitboxAim,
  computeMultiThreatAwayYaw,
  computeThreatAngularSpread,
  computeMeatShieldStrafeDir,
  EXTREME_AVOID_MOBS,
  HAZARD_ENTITIES,
  RANGED_HOSTILES,
  MELEE_HOSTILES,
  TOXIC_OR_LETHAL_MOBS,
};
