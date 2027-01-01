'use strict';

/**
 * Hệ thống nhận diện khu vực 3D (Area & Material Classifier) + Chống kẹt hố + Hạn chế lặp vùng mềm
 * - Quét vật liệu nền 3x3 & tường 5x5 quanh bot (đá cuội/đá/gỗ/cát/công trình/khoáng sản)
 * - Quét mái che 3x3 phía trên đầu (phân biệt trời thoáng, tán cây, mái nhà/hang kín)
 * - Phát hiện HỐ KÍN (pit_trap): kể cả khi trời phía trên thoáng nhưng bị vách cao >= 2 block bao vây ->
 *   không bao giờ đi vòng vòng trong hố lộ là bot, lập tức kích hoạt thoát hố 3D!
 * - Bộ nhớ mật độ ghé thăm theo ô vùng 8x8 có suy giảm dần theo thời gian (soft dwell limiter):
 *   hạn chế ở lại 1 khu vực quá nhiều lần nhưng không cấm tuyệt đối khi quay lại sau.
 */

const {
  getBlockSafe,
  isPassableBlock,
  isSolidBlock,
  isFoliageBlock,
  isOpenToSky,
  probeColumn3D,
} = require('./navigation3d');

const STONE_CAVE_KEYWORDS = [
  'stone',
  'deepslate',
  'cobblestone',
  'granite',
  'diorite',
  'andesite',
  'tuff',
  'gravel',
  'coal_ore',
  'iron_ore',
  'copper_ore',
  'gold_ore',
  'diamond_ore',
  'redstone_ore',
  'lapis_ore',
  'dripstone',
  'calcite',
];

const MANMADE_KEYWORDS = [
  'planks',
  'stone_brick',
  'bricks',
  'torch',
  'lantern',
  'chest',
  'barrel',
  'furnace',
  'crafting_table',
  'door',
  'fence',
  'glass',
  'wool',
  'bed',
  'slab',
  'stairs',
  'concrete',
  'bookshelf',
  'anvil',
];

const FOREST_KEYWORDS = ['grass_block', 'dirt', 'podzol', 'mycelium', 'log', 'leaves', 'moss'];
const SAND_KEYWORDS = ['sand', 'sandstone', 'terracotta', 'red_sand'];
const SNOW_KEYWORDS = ['snow', 'ice', 'packed_ice', 'blue_ice'];
const WATER_KEYWORDS = ['water', 'clay', 'sugar_cane', 'kelp', 'seagrass'];

function matchesAny(name, list) {
  if (!name) return false;
  for (let i = 0; i < list.length; i++) {
    if (name.includes(list[i])) return true;
  }
  return false;
}

const COMPASS_8 = [
  [0, -1],
  [1, -1],
  [1, 0],
  [1, 1],
  [0, 1],
  [-1, 1],
  [-1, 0],
  [-1, -1],
];

/**
 * Quét mái 3x3 phía trên đầu bot để biết chính xác độ thoáng trời & chiều cao trần nhà/hang.
 */
function scanOverhead3x3(bot, bx, by, bz) {
  let openCols = 0;
  let nearestCeiling = null;
  let solidRoofHits = 0;
  let leafCanopyHits = 0;

  for (let dx = -1; dx <= 1; dx++) {
    for (let dz = -1; dz <= 1; dz++) {
      let blocked = false;
      for (let dy = 2; dy <= 32; dy++) {
        const blk = getBlockSafe(bot, bx + dx, by + dy, bz + dz);
        if (!blk || isPassableBlock(blk)) continue;
        if (isFoliageBlock(blk)) {
          leafCanopyHits++;
          continue;
        }
        if (isSolidBlock(blk)) {
          blocked = true;
          solidRoofHits++;
          if (nearestCeiling === null || dy < nearestCeiling) {
            nearestCeiling = dy;
          }
          break;
        }
      }
      if (!blocked) openCols++;
    }
  }

  return {
    skyOpenRatio: openCols / 9,
    nearestCeiling,
    solidRoofHits,
    leafCanopyHits,
  };
}

/**
 * Kiểm tra xem bot có đang bị nhốt trong một cái hố / rãnh kín hay không (kể cả khi trên đầu thấy trời!):
 * Dò 8 hướng tới 4 block — nếu đa số hướng đều đụng vách cao không thể bước lên (blocked) hoặc hố sâu/lava,
 * và chỉ còn <= 1 hướng thoát được quá 3 block thì xác định là HỐ KÍN (pit_trap).
 */
function detectEnclosureAndSpace(bot, bx, by, bz) {
  let walledDirections = 0;
  let openDirections = 0;
  let totalWalkableReach = 0;

  for (let i = 0; i < COMPASS_8.length; i++) {
    const [dx, dz] = COMPASS_8[i];
    let simY = by;
    let reach = 0;
    let hitWall = false;

    for (let step = 1; step <= 4; step++) {
      const tx = bx + dx * step;
      const tz = bz + dz * step;
      const col = probeColumn3D(bot, tx, simY, tz);
      if (col.kind === 'blocked' || col.kind === 'hazard' || col.kind === 'deep_drop') {
        hitWall = true;
        break;
      }
      if (col.kind === 'water') {
        break;
      }
      reach++;
      simY = col.nextY;
    }

    totalWalkableReach += reach;
    if (hitWall && reach <= 2) {
      walledDirections++;
    }
    if (reach >= 3) {
      openDirections++;
    }
  }

  const avgReach = totalWalkableReach / 8;
  // Hố kín: >= 6/8 hướng đụng vách trong 2 block VÀ không quá 1 hướng thoát dài >= 3 block
  const isPitTrap = walledDirections >= 6 && openDirections <= 1;
  // Không gian mở rộng lớn (VD: hang lớn hoặc bãi trống)
  const isLargeSpace = openDirections >= 4 && avgReach >= 2.6;

  return {
    walledDirections,
    openDirections,
    avgReach,
    isPitTrap,
    isLargeSpace,
  };
}

/**
 * Quét vật liệu nền 3x3 (9 ô dưới chân) + vành tường 5x5 quanh bot để phân loại khu vực thực tế.
 */
function analyzeCurrentArea(bot, pos) {
  if (!bot || !pos) {
    return {
      kind: 'unknown',
      label: 'Chưa xác định',
      dominantMaterial: 'unknown',
      skyOpenRatio: 1,
      isPitTrap: false,
      isLargeSpace: true,
      cobbleOrStoneCount3x3: 0,
      nearestCeiling: null,
    };
  }

  const bx = Math.floor(pos.x);
  const by = Math.floor(pos.y + 0.15);
  const bz = Math.floor(pos.z);

  const counts = {
    stone: 0,
    manmade: 0,
    forest: 0,
    sand: 0,
    snow: 0,
    water: 0,
    ore: 0,
    cobble3x3: 0,
  };
  const materialFreq = new Map();

  // 1. Quét nền 3x3 ngay dưới chân (by - 1) & 2 tầng thân (by, by + 1)
  for (let dx = -1; dx <= 1; dx++) {
    for (let dz = -1; dz <= 1; dz++) {
      const floorBlk = getBlockSafe(bot, bx + dx, by - 1, bz + dz);
      if (floorBlk && floorBlk.name && !isPassableBlock(floorBlk)) {
        const n = floorBlk.name;
        materialFreq.set(n, (materialFreq.get(n) || 0) + 2);
        if (n.includes('cobblestone') || n.includes('stone') || n.includes('deepslate')) {
          counts.cobble3x3++;
        }
        if (n.includes('_ore')) counts.ore++;
        if (matchesAny(n, STONE_CAVE_KEYWORDS)) counts.stone += 2;
        if (matchesAny(n, MANMADE_KEYWORDS)) counts.manmade += 2;
        if (matchesAny(n, FOREST_KEYWORDS)) counts.forest += 2;
        if (matchesAny(n, SAND_KEYWORDS)) counts.sand += 2;
        if (matchesAny(n, SNOW_KEYWORDS)) counts.snow += 2;
        if (matchesAny(n, WATER_KEYWORDS)) counts.water += 2;
      }
    }
  }

  // 2. Quét vành tường 5x5 ở cao độ chân & đầu (by, by + 1) — chỉ lấy 16 ô viền để cực nhẹ CPU
  for (let dx = -2; dx <= 2; dx++) {
    for (let dz = -2; dz <= 2; dz++) {
      if (Math.abs(dx) !== 2 && Math.abs(dz) !== 2) continue;
      for (let dy = 0; dy <= 1; dy++) {
        const blk = getBlockSafe(bot, bx + dx, by + dy, bz + dz);
        if (!blk || !blk.name || isPassableBlock(blk)) continue;
        const n = blk.name;
        materialFreq.set(n, (materialFreq.get(n) || 0) + 1);
        if (n.includes('_ore')) counts.ore += 2;
        if (matchesAny(n, STONE_CAVE_KEYWORDS)) counts.stone++;
        if (matchesAny(n, MANMADE_KEYWORDS)) counts.manmade += 2;
        if (matchesAny(n, FOREST_KEYWORDS)) counts.forest++;
        if (matchesAny(n, SAND_KEYWORDS)) counts.sand++;
        if (matchesAny(n, SNOW_KEYWORDS)) counts.snow++;
      }
    }
  }

  let dominantMaterial = 'air';
  let bestFreq = 0;
  for (const [mat, freq] of materialFreq.entries()) {
    if (freq > bestFreq) {
      bestFreq = freq;
      dominantMaterial = mat;
    }
  }

  const overhead = scanOverhead3x3(bot, bx, by, bz);
  const space = detectEnclosureAndSpace(bot, bx, by, bz);

  let kind = 'open_surface';
  let label = 'Mặt đất thoáng';

  if (bestFreq === 0) {
    kind = 'unknown';
    label = 'Đang nạp địa hình';
  } else if (space.isPitTrap && !dominantMaterial.includes('leaves')) {
    kind = 'pit_trap';
    label = overhead.skyOpenRatio >= 0.45 ? 'Hố kín (thấy trời)' : 'Hố sâu bị vây kín';
  } else if (overhead.skyOpenRatio <= 0.25) {
    // Dưới mái che kín: phân biệt công trình nhân tạo vs hang động/mỏ đá
    if (counts.manmade >= counts.stone && counts.manmade >= 5) {
      kind = 'indoor_base';
      label = 'Trong nhà / công trình';
    } else if (space.isLargeSpace && (counts.stone >= 6 || counts.cobble3x3 >= 4 || counts.ore > 0)) {
      kind = 'cave_chamber';
      label = counts.ore > 0 ? 'Hang động có quặng' : 'Hang đá lớn';
    } else {
      kind = 'cave_tunnel';
      label = 'Đường hầm / hang kín';
    }
  } else if (counts.manmade >= 8 && counts.manmade > counts.forest) {
    kind = 'village_or_base';
    label = 'Khu vực có công trình';
  } else if (counts.sand >= 8) {
    kind = 'desert_beach';
    label = 'Sa mạc / bãi cát';
  } else if (counts.snow >= 8) {
    kind = 'snow_biome';
    label = 'Vùng tuyết / băng';
  } else if (counts.stone >= 10 && counts.cobble3x3 >= 5) {
    kind = 'rocky_surface';
    label = 'Bãi đá / sườn núi đá';
  } else if (counts.forest >= 6 || overhead.leafCanopyHits >= 4) {
    kind = 'forest_surface';
    label = overhead.leafCanopyHits >= 4 ? 'Rừng cây' : 'Đồng cỏ thoáng';
  }

  return {
    kind,
    label,
    dominantMaterial,
    skyOpenRatio: Math.round(overhead.skyOpenRatio * 100) / 100,
    nearestCeiling: overhead.nearestCeiling,
    isPitTrap: space.isPitTrap,
    isLargeSpace: space.isLargeSpace,
    walledDirections: space.walledDirections,
    openDirections: space.openDirections,
    cobbleOrStoneCount3x3: counts.cobble3x3,
  };
}

/**
 * Bộ theo dõi khu vực & hạn chế ở lại 1 chỗ quá nhiều lần (mềm, có suy giảm theo thời gian).
 */
function createAreaSensor(bot, deps = {}) {
  const { log } = deps;
  const ZONE_SIZE = 8;
  const MAX_ZONES = 36;
  const HALF_LIFE_MS = 180 * 1000; // Điểm lặp vùng giảm một nửa sau 3 phút -> KHÔNG cấm vĩnh viễn!

  // Map<zoneKey, { score: number, updatedAt: number, visits: number }>
  const zoneHeat = new Map();
  let lastAreaSnapshot = null;
  let lastScanAt = 0;
  let lastZoneKey = null;
  let pitDetectedSince = 0;
  let lastAreaKindLogged = '';

  function zoneKeyOf(x, z) {
    return `${Math.floor(x / ZONE_SIZE)},${Math.floor(z / ZONE_SIZE)}`;
  }

  function decayedScore(entry, now) {
    if (!entry) return 0;
    const elapsed = Math.max(0, now - entry.updatedAt);
    if (elapsed <= 0) return entry.score;
    return entry.score * Math.pow(0.5, elapsed / HALF_LIFE_MS);
  }

  function pruneZones(now) {
    if (zoneHeat.size <= MAX_ZONES) return;
    for (const [k, entry] of zoneHeat.entries()) {
      if (decayedScore(entry, now) < 0.25) {
        zoneHeat.delete(k);
      }
    }
    while (zoneHeat.size > MAX_ZONES) {
      const oldestKey = zoneHeat.keys().next().value;
      if (oldestKey === undefined) break;
      zoneHeat.delete(oldestKey);
    }
  }

  /**
   * Ghi nhận vị trí hiện tại để tăng nhẹ điểm ở lại vùng 8x8 (hạn chế lặp đi lặp lại 1 khu vực).
   */
  function recordPresence(x, z, now = Date.now()) {
    const key = zoneKeyOf(x, z);
    const prev = zoneHeat.get(key);
    const curScore = decayedScore(prev, now);
    // Tăng nhanh hơn một chút nếu cứ đi qua đi lại vào cùng 1 vùng, tăng nhẹ khi đứng yên
    const isReEntry = lastZoneKey !== null && lastZoneKey !== key;
    const add = isReEntry ? 1.45 : 0.14;
    const nextScore = Math.min(24, curScore + add);

    zoneHeat.set(key, {
      score: nextScore,
      updatedAt: now,
      visits: (prev?.visits || 0) + (isReEntry ? 1 : 0),
    });
    lastZoneKey = key;
    pruneZones(now);
    return nextScore;
  }

  /**
   * Lấy điểm phạt mềm cho 1 tọa độ (dùng trong A* và chọn mục tiêu mới).
   * Không cấm tuyệt đối (trần tối đa ~10), chỉ khuyến khích bot đi khám phá vùng ít lặp hơn.
   */
  function getZonePenalty(x, z, now = Date.now()) {
    const entry = zoneHeat.get(zoneKeyOf(x, z));
    if (!entry) return 0;
    return Math.min(10, decayedScore(entry, now) * 0.55);
  }

  /**
   * Kiểm tra xem bot có đang ở lì / lặp đi lặp lại trong vùng hiện tại quá nhiều không.
   */
  function shouldMigrateAway(x, z, now = Date.now()) {
    const entry = zoneHeat.get(zoneKeyOf(x, z));
    if (!entry) return false;
    return decayedScore(entry, now) >= 7.5;
  }

  /**
   * Cập nhật cảm biến khu vực (quét tối đa 1 lần / 1.1 giây để giữ CPU cực thấp).
   */
  function update(pos, now = Date.now()) {
    if (!pos) return lastAreaSnapshot;
    const dwell = recordPresence(pos.x, pos.z, now);

    if (now - lastScanAt >= 1100 || !lastAreaSnapshot) {
      lastScanAt = now;
      const analysis = analyzeCurrentArea(bot, pos);
      lastAreaSnapshot = {
        ...analysis,
        dwellScore: Math.round(dwell * 10) / 10,
        shouldMigrate: dwell >= 7.5,
        scannedAt: now,
      };

      if (analysis.isPitTrap) {
        if (pitDetectedSince === 0) pitDetectedSince = now;
      } else {
        pitDetectedSince = 0;
      }

      if (typeof log === 'function' && analysis.kind !== lastAreaKindLogged) {
        lastAreaKindLogged = analysis.kind;
        log(
          'AREA',
          `Nhận diện khu vực: ${analysis.label} (vật liệu chính: ${analysis.dominantMaterial}, thoáng trời: ${Math.round(analysis.skyOpenRatio * 100)}%).`
        );
      }
    }

    return lastAreaSnapshot;
  }

  function isTrappedInPit(now = Date.now()) {
    return Boolean(lastAreaSnapshot?.isPitTrap && pitDetectedSince > 0 && now - pitDetectedSince >= 1100);
  }

  function reset() {
    lastAreaSnapshot = null;
    lastScanAt = 0;
    pitDetectedSince = 0;
    lastAreaKindLogged = '';
  }

  return {
    update,
    recordPresence,
    getZonePenalty,
    shouldMigrateAway,
    isTrappedInPit,
    getLastArea: () => lastAreaSnapshot,
    reset,
  };
}

module.exports = {
  analyzeCurrentArea,
  createAreaSensor,
};
