'use strict';

const { Vec3 } = require('vec3');

// =============================================================================
// Bộ định vị & tìm đường không gian 3D siêu nhẹ (Micro-A* 3D + String Pulling)
// Thiết kế tối ưu cho Render Free Tier (512MB RAM / 0.1 vCPU, 0 thư viện ngoài)
// =============================================================================

const HAZARD_NAMES = new Set([
  'lava',
  'flowing_lava',
  'fire',
  'soul_fire',
  'cactus',
  'magma_block',
  'campfire',
  'soul_campfire',
  'sweet_berry_bush',
  'wither_rose',
  'powder_snow',
  'cobweb',
  'pointed_dripstone',
]);

const WATER_NAMES = new Set([
  'water',
  'flowing_water',
  'bubble_column',
  'kelp',
  'kelp_plant',
  'seagrass',
  'tall_seagrass',
]);

const SOFT_DIG_KEYWORDS = [
  'dirt',
  'grass_block',
  'coarse_dirt',
  'rooted_dirt',
  'podzol',
  'mycelium',
  'mud',
  'sand',
  'red_sand',
  'gravel',
  'clay',
  'snow',
  'leaves',
  'moss',
];

const NATURAL_DIG_KEYWORDS = [
  'dirt',
  'grass_block',
  'coarse_dirt',
  'rooted_dirt',
  'podzol',
  'mycelium',
  'mud',
  'sand',
  'red_sand',
  'gravel',
  'clay',
  'snow',
  'ice',
  'stone',
  'cobblestone',
  'deepslate',
  'andesite',
  'diorite',
  'granite',
  'tuff',
  'calcite',
  'dripstone',
  'netherrack',
  'soul_sand',
  'soul_soil',
  'basalt',
  'blackstone',
  'sandstone',
  'end_stone',
  'leaves',
  'log',
  'moss',
  'terracotta',
  'bamboo',
];

const UNSAFE_OR_PROTECTED_DIG_KEYWORDS = [
  'bedrock',
  'obsidian',
  'crying_obsidian',
  'respawn_anchor',
  'barrier',
  'command_block',
  'spawner',
  'portal',
  'chest',
  'barrel',
  'shulker',
  'furnace',
  'smoker',
  'blast_furnace',
  'crafting_table',
  'enchanting_table',
  'anvil',
  'bed',
  'door',
  'trapdoor',
  'gate',
  'fence',
  'sign',
  'banner',
  'beacon',
  'reinforced_deepslate',
  'ancient_debris',
  'brewing_stand',
  'hopper',
  'dispenser',
  'dropper',
  'jukebox',
  'glass',
  'pane',
  'planks',
  'bricks',
  'slab',
  'stairs',
  'wool',
  'concrete',
  'piston',
  'observer',
  'redstone',
  'torch',
  'lantern',
  'rail',
];

function normalizeAngle(angle) {
  let a = angle;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

const _scratchBlockVec = new Vec3(0, 0, 0);
const _scratchLocalVec = new Vec3(0, 0, 0);
const _botStateTraitCaches = new WeakMap();

function getBotStateTraitCache(bot) {
  let cache = _botStateTraitCaches.get(bot);
  if (!cache) {
    cache = new Array(32768);
    _botStateTraitCaches.set(bot, cache);
  }
  return cache;
}

/**
 * Đọc block đầy đủ nhưng KHÔNG cấp phát new Vec3 mỗi lần và bỏ tra cứu tranh vẽ (extraInfos=false).
 * An toàn cho mọi nơi cần đối tượng Block chuẩn (dig/place/activateBlock).
 */
function getBlockSafe(bot, x, y, z) {
  try {
    _scratchBlockVec.set(Math.floor(x), Math.floor(y), Math.floor(z));
    return bot.blockAt(_scratchBlockVec, false);
  } catch {
    return null;
  }
}

/**
 * Đọc nhanh đặc tính block không cấp phát Vec3 hay đối tượng Block mới:
 * đọc thẳng stateId từ chunk column và tra bộ đệm theo stateId.
 * Chỉ quay về getBlockSafe khi gặp cửa/cổng rào (cần đọc thuộc tính open thật).
 */
function getBlockFast(bot, x, y, z) {
  try {
    if (!bot || !bot.world || !bot.registry || !bot.registry.blocksByStateId) {
      return getBlockSafe(bot, x, y, z);
    }
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    const iz = Math.floor(z);
    const minY = typeof bot.game?.minY === 'number' ? bot.game.minY : -64;
    const height = typeof bot.game?.height === 'number' ? bot.game.height : 384;
    if (iy < minY || iy >= minY + height) return null;
    const col = bot.world.getColumn(ix >> 4, iz >> 4);
    if (!col) return null;
    _scratchLocalVec.set(ix & 15, iy, iz & 15);
    const stateId = col.getBlockStateId(_scratchLocalVec);
    const cache = getBotStateTraitCache(bot);
    let trait = cache[stateId];
    if (trait === undefined) {
      const raw = bot.registry.blocksByStateId[stateId];
      if (!raw) {
        trait = null;
      } else {
        const name = raw.name || 'air';
        const needsProps = name.includes('door') || name.includes('fence_gate');
        trait = needsProps
          ? 'PROPS'
          : { name, type: raw.id, boundingBox: raw.boundingBox };
      }
      cache[stateId] = trait;
    }
    if (trait === 'PROPS') {
      return getBlockSafe(bot, ix, iy, iz);
    }
    return trait;
  } catch {
    return getBlockSafe(bot, x, y, z);
  }
}

function isHazardBlock(block) {
  if (!block || !block.name) return false;
  return HAZARD_NAMES.has(block.name) || block.name.includes('lava');
}

function isWaterBlock(block) {
  if (!block || !block.name) return false;
  return WATER_NAMES.has(block.name);
}

function isFoliageBlock(block) {
  if (!block || !block.name) return false;
  const n = block.name;
  return (
    n.includes('leaves') ||
    n === 'vine' ||
    n === 'snow' ||
    n === 'moss_carpet' ||
    n.includes('azalea') ||
    n.includes('carpet') ||
    n.includes('flower') ||
    n.includes('tulip') ||
    n.includes('sapling') ||
    n === 'short_grass' ||
    n === 'grass' ||
    n === 'tall_grass' ||
    n === 'fern' ||
    n === 'large_fern' ||
    n === 'dead_bush' ||
    n === 'sugar_cane'
  );
}

function isPartialHeightSolid(block) {
  if (!block || !block.name) return false;
  const n = block.name;
  return (
    n.includes('slab') ||
    n.includes('stairs') ||
    n === 'dirt_path' ||
    n === 'farmland' ||
    n === 'soul_sand' ||
    n === 'mud' ||
    n === 'honey_block'
  );
}

const CLIMBABLE_NAMES = new Set([
  'ladder',
  'vine',
  'twisting_vines',
  'twisting_vines_plant',
  'weeping_vines',
  'weeping_vines_plant',
  'scaffolding',
]);

function isClimbableBlock(block) {
  if (!block || !block.name) return false;
  return CLIMBABLE_NAMES.has(block.name);
}

function isOpenGateOrDoor(block) {
  if (!block || !block.name) return false;
  const n = block.name;
  if (!n.includes('door') && !n.includes('fence_gate')) return false;
  try {
    const props = typeof block.getProperties === 'function' ? block.getProperties() : null;
    if (props && props.open === true) return true;
  } catch {
    // ignore
  }
  return false;
}

/**
 * Kiểm tra cửa gỗ/cửa đồng hoặc cổng hàng rào ĐANG ĐÓNG có thể mở bằng tay (không cần redstone).
 * Tự động loại trừ iron_door và trapdoor.
 */
function isHandOpenableDoorOrGate(block) {
  if (!block || !block.name) return false;
  const n = block.name;
  if (n.includes('trapdoor')) return false;
  if (n === 'iron_door' || n.includes('iron_door')) return false;
  if (!n.includes('_door') && !n.includes('_fence_gate')) return false;
  if (isOpenGateOrDoor(block)) return false;
  return true;
}

function isTallObstacle(block) {
  if (!block || !block.name) return false;
  if (isOpenGateOrDoor(block)) return false;
  const n = block.name;
  return (
    n.includes('fence') ||
    n.includes('_wall') ||
    n.includes('iron_bars') ||
    n.includes('glass_pane') ||
    n.includes('bamboo') ||
    n.includes('anvil')
  );
}

function isPassableBlock(block) {
  if (!block) return true;
  if (isHazardBlock(block) || isWaterBlock(block)) return false;
  if (isOpenGateOrDoor(block) || isClimbableBlock(block)) return true;
  if (block.boundingBox === 'empty') return true;
  const n = block.name || '';
  return (
    n === 'air' ||
    n === 'cave_air' ||
    n === 'void_air' ||
    n === 'snow' ||
    n.includes('carpet') ||
    n === 'moss_carpet' ||
    n.includes('pressure_plate') ||
    n.includes('rail')
  );
}

function isSolidBlock(block) {
  if (!block) return false;
  if (isWaterBlock(block) || isHazardBlock(block) || isOpenGateOrDoor(block) || isClimbableBlock(block)) {
    return false;
  }
  if (isPassableBlock(block)) return false;
  return block.boundingBox === 'block' || isPartialHeightSolid(block);
}

// Bộ đệm cột trời/trần cố định (tối đa 192 cột mỗi bot, TTL 1.2s) giúp quét tới 48 tầng
// mà gần như không tốn thêm RAM/CPU trên Render Free (0.1 vCPU / 512MB) hoặc Raspberry Pi.
const MAX_SKY_COL_CACHE = 192;
const SKY_COL_CACHE_TTL_MS = 1200;
const DEFAULT_SKY_MAX_CHECK = 48;
const _botSkyColCaches = new WeakMap();
const _skyCacheStats = { hits: 0, misses: 0, blockReads: 0 };

function getBotSkyCache(bot) {
  if (!bot || (typeof bot !== 'object' && typeof bot !== 'function')) return null;
  let cache = _botSkyColCaches.get(bot);
  if (!cache) {
    cache = new Map();
    _botSkyColCaches.set(bot, cache);
  }
  return cache;
}

function clearVerticalScanCache(bot) {
  if (bot) {
    const cache = _botSkyColCaches.get(bot);
    if (cache) cache.clear();
  }
  _skyCacheStats.hits = 0;
  _skyCacheStats.misses = 0;
  _skyCacheStats.blockReads = 0;
}

function getVerticalScanStats(bot) {
  const cache = bot ? _botSkyColCaches.get(bot) : null;
  return {
    hits: _skyCacheStats.hits,
    misses: _skyCacheStats.misses,
    blockReads: _skyCacheStats.blockReads,
    entries: cache ? cache.size : 0,
    maxEntries: MAX_SKY_COL_CACHE,
  };
}

function pruneAndSetSkyCol(cache, key, entry) {
  if (cache.has(key)) {
    cache.delete(key);
  } else if (cache.size >= MAX_SKY_COL_CACHE) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) cache.delete(oldestKey);
  }
  cache.set(key, entry);
}

/**
 * Quét tia dọc lên trời (mở rộng mặc định 48 block, bỏ qua lá cây/tuyết mỏng)
 * kết hợp bộ nhớ cột (ceilingY / openUpToY) để phân biệt mặt đất thoáng trời và mái đá/hang
 * với chi phí CPU & RAM tối thiểu.
 */
function isOpenToSky(bot, x, baseY, z, maxCheck = DEFAULT_SKY_MAX_CHECK, blockFn = null) {
  const bx = Math.floor(x);
  const by = Math.floor(baseY);
  const bz = Math.floor(z);
  const startY = by + 2;
  const topY = by + maxCheck;

  const useGlobalCache = !blockFn;
  const cache = useGlobalCache ? getBotSkyCache(bot) : null;
  const colKey = useGlobalCache ? `${bx},${bz}` : null;
  const now = useGlobalCache ? Date.now() : 0;
  let cached = null;

  if (cache) {
    const raw = cache.get(colKey);
    if (raw && now - raw.at <= SKY_COL_CACHE_TTL_MS) {
      cached = raw;
      // Đã biết chắc có trần đặc nằm trong khoảng [startY, topY] -> trả false ngay O(1)
      if (raw.ceilingY !== null && raw.ceilingY >= startY && raw.ceilingY <= topY) {
        _skyCacheStats.hits++;
        return false;
      }
      // Đã biết chắc thông thoáng vượt qua topY (và bắt đầu <= startY) -> trả true ngay O(1)
      if (raw.minCheckedY <= startY && raw.openUpToY >= topY) {
        _skyCacheStats.hits++;
        return true;
      }
    } else if (raw) {
      cache.delete(colKey);
    }
    _skyCacheStats.misses++;
  }

  let scanFromY = startY;
  // Nếu đoạn [startY .. cached.openUpToY] đã quét trống, nhảy thẳng lên trên để không quét lặp
  if (cached && cached.minCheckedY <= startY && cached.openUpToY >= startY) {
    scanFromY = cached.openUpToY + 1;
  }

  let foundCeilingY = null;
  for (let y = scanFromY; y <= topY; y++) {
    const b = blockFn ? blockFn(bx, y, bz) : getBlockFast(bot, bx, y, bz);
    if (useGlobalCache) _skyCacheStats.blockReads++;
    if (!b) continue;
    if (isPassableBlock(b) || isFoliageBlock(b) || isWaterBlock(b)) continue;
    if (isSolidBlock(b)) {
      foundCeilingY = y;
      break;
    }
  }

  if (cache) {
    if (foundCeilingY !== null) {
      // Giữ lại ceilingY thấp hơn (gần chân hơn) nếu đang nằm trên vùng đã biết
      const nextCeilingY =
        cached && cached.ceilingY !== null && cached.ceilingY < foundCeilingY && cached.ceilingY >= startY
          ? cached.ceilingY
          : foundCeilingY;
      const nextMinY = cached ? Math.min(cached.minCheckedY, startY) : startY;
      const nextOpenUpToY = Math.max(
        cached ? cached.openUpToY : startY - 1,
        foundCeilingY - 1
      );
      pruneAndSetSkyCol(cache, colKey, {
        ceilingY: nextCeilingY,
        minCheckedY: nextMinY,
        openUpToY: nextOpenUpToY,
        at: now,
      });
    } else {
      const mergedMinY = cached ? Math.min(cached.minCheckedY, startY) : startY;
      const mergedOpenUpToY = cached ? Math.max(cached.openUpToY, topY) : topY;
      const mergedCeilingY =
        cached && cached.ceilingY !== null && cached.ceilingY > mergedOpenUpToY
          ? cached.ceilingY
          : null;
      pruneAndSetSkyCol(cache, colKey, {
        ceilingY: mergedCeilingY,
        minCheckedY: mergedMinY,
        openUpToY: mergedOpenUpToY,
        at: now,
      });
    }
  }

  return foundCeilingY === null;
}

/**
 * Quét sâu có chủ đích theo yêu cầu (mặc định 24 block, dừng sớm ngay khi chạm nền/nước/nguy hiểm).
 * Chỉ gọi khi gặp mép vực sâu hoặc tìm đường MLG, không chạy trong vòng lặp đi phẳng.
 */
function probeDropDepth(bot, x, startY, z, maxDrop = 24, blockFn = null) {
  const bx = Math.floor(x);
  const by = Math.floor(startY);
  const bz = Math.floor(z);
  for (let d = 1; d <= maxDrop; d++) {
    const y = by - d;
    const b = blockFn ? blockFn(bx, y, bz) : getBlockSafe(bot, bx, y, bz);
    if (!b || isPassableBlock(b)) continue;
    if (isHazardBlock(b)) {
      return { depth: d, kind: 'hazard', landY: y + 1 };
    }
    if (isWaterBlock(b)) {
      return { depth: d, kind: 'water', landY: y + 1 };
    }
    if (isSolidBlock(b)) {
      return { depth: d, kind: 'solid', landY: y + 1 };
    }
  }
  return { depth: maxDrop, kind: 'open', landY: by - maxDrop };
}

/**
 * Đếm độ dày lớp mái che phía trên (dùng để chọn hướng đào thoát hang mỏng nhất).
 */
function estimateRoofThickness(bot, x, baseY, z, maxCheck = 24) {
  const bx = Math.floor(x);
  const by = Math.floor(baseY);
  const bz = Math.floor(z);
  let solidCount = 0;
  for (let dy = 2; dy <= maxCheck; dy++) {
    const b = getBlockSafe(bot, bx, by + dy, bz);
    if (!b) continue;
    if (isSolidBlock(b) && !isFoliageBlock(b)) {
      solidCount++;
    }
  }
  return solidCount;
}

/**
 * Phát hiện miệng hang dốc xuống: nếu cột đất thấp hơn nhưng ngay sát nó có mái đá che.
 */
function isCaveMouthTrap(bot, bx, by, bz) {
  if (!isOpenToSky(bot, bx, by, bz, 32)) return true;
  // Kiểm tra 4 ô kề ở tầng đầu/trên: nếu 3+ phía bị mái đá che kín thì rất dễ là cửa hang
  const dirs = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ];
  let coveredNeighbors = 0;
  for (let i = 0; i < dirs.length; i++) {
    if (!isOpenToSky(bot, bx + dirs[i][0], by, bz + dirs[i][1], 28)) {
      coveredNeighbors++;
    }
  }
  return coveredNeighbors >= 3;
}

function isSafeToDigTerrain(bot, block) {
  if (!block || !block.name || isPassableBlock(block) || isWaterBlock(block) || isHazardBlock(block)) {
    return false;
  }
  const n = block.name;
  for (let i = 0; i < UNSAFE_OR_PROTECTED_DIG_KEYWORDS.length; i++) {
    if (n.includes(UNSAFE_OR_PROTECTED_DIG_KEYWORDS[i])) return false;
  }
  try {
    return bot.canDigBlock(block);
  } catch {
    return false;
  }
}

function hasFluidOrHazardAdjacent(bot, pos) {
  const offsets = [
    [0, 1, 0],
    [1, 0, 0],
    [-1, 0, 0],
    [0, 0, 1],
    [0, 0, -1],
  ];
  for (let i = 0; i < offsets.length; i++) {
    const [ox, oy, oz] = offsets[i];
    const nb = getBlockSafe(bot, pos.x + ox, pos.y + oy, pos.z + oz);
    if (isHazardBlock(nb) || isWaterBlock(nb)) return true;
  }
  return false;
}

function isSoftDigBlock(block) {
  if (!block || !block.name) return false;
  const n = block.name;
  for (let i = 0; i < SOFT_DIG_KEYWORDS.length; i++) {
    if (n.includes(SOFT_DIG_KEYWORDS[i])) return true;
  }
  return false;
}

/**
 * Quét một cột 3D từ (baseY - 3) tới (baseY + 2) để phân loại địa hình có thể bước tới.
 */
function probeColumn3D(bot, x, baseY, z, blockFn = null) {
  const bx = Math.floor(x);
  const by = Math.floor(baseY);
  const bz = Math.floor(z);

  const bBelow3 = blockFn ? blockFn(bx, by - 3, bz) : getBlockFast(bot, bx, by - 3, bz);
  const bBelow2 = blockFn ? blockFn(bx, by - 2, bz) : getBlockFast(bot, bx, by - 2, bz);
  const bBelow1 = blockFn ? blockFn(bx, by - 1, bz) : getBlockFast(bot, bx, by - 1, bz);
  const bFeet = blockFn ? blockFn(bx, by, bz) : getBlockFast(bot, bx, by, bz);
  const bHead = blockFn ? blockFn(bx, by + 1, bz) : getBlockFast(bot, bx, by + 1, bz);
  const bAbove = blockFn ? blockFn(bx, by + 2, bz) : getBlockFast(bot, bx, by + 2, bz);

  // Nguy hiểm ở bất kỳ tầng nào quanh thân/chân
  if (
    isHazardBlock(bBelow2) ||
    isHazardBlock(bBelow1) ||
    isHazardBlock(bFeet) ||
    isHazardBlock(bHead)
  ) {
    return { kind: 'hazard', nextY: by, dropDepth: 0 };
  }

  // Nước
  if (isWaterBlock(bFeet) || isWaterBlock(bHead)) {
    return { kind: 'water', nextY: by, dropDepth: 0 };
  }

  // Trần thấp hoặc tường/hàng rào cao >= 1.5 block
  if (isSolidBlock(bHead) || isTallObstacle(bFeet) || isTallObstacle(bHead)) {
    return { kind: 'blocked', nextY: by, dropDepth: 0 };
  }

  // Bậc 1 block có thể nhảy lên (phía trên phải thoáng 2 tầng và không có nguy hiểm)
  if (isSolidBlock(bFeet)) {
    if (isPassableBlock(bHead) && isPassableBlock(bAbove) && !isHazardBlock(bAbove)) {
      return { kind: 'step_up', nextY: by + 1, dropDepth: 0 };
    }
    return { kind: 'blocked', nextY: by, dropDepth: 0 };
  }

  // Nước ngay dưới chân
  if (isWaterBlock(bBelow1)) {
    return { kind: 'water', nextY: by - 1, dropDepth: 1 };
  }

  // Mặt phẳng đi bộ chuẩn
  if (isSolidBlock(bBelow1)) {
    return { kind: 'flat', nextY: by, dropDepth: 0 };
  }

  // Bậc đi xuống 1 block an toàn
  if (isPassableBlock(bBelow1) && isSolidBlock(bBelow2) && !isWaterBlock(bBelow2)) {
    return { kind: 'step_down', nextY: by - 1, dropDepth: 1 };
  }

  // Bậc đi xuống 2 block an toàn (kiểm tra thêm dưới bBelow2 không phải lava)
  if (
    isPassableBlock(bBelow1) &&
    isPassableBlock(bBelow2) &&
    isSolidBlock(bBelow3) &&
    !isWaterBlock(bBelow3) &&
    !isHazardBlock(bBelow3)
  ) {
    return { kind: 'step_down', nextY: by - 2, dropDepth: 2 };
  }

  // Hố sâu >= 3 block -> tránh xa
  return { kind: 'deep_drop', nextY: by, dropDepth: 3 };
}

/**
 * Kiểm tra bước chuyển hợp lệ từ ô (fromX, fromY, fromZ) sang ô kề (toX, toZ).
 * - Chặn đi chéo cạ góc tường/cây (kiểm tra cả 2 ô góc phụ).
 * - Khi leo bậc +1, kiểm tra trần ngay trên đầu bot (fromY + 2) để không bị cụng đầu.
 */
function canStepBetween(bot, fromX, fromY, fromZ, toX, toZ, options = {}) {
  const dx = toX - fromX;
  const dz = toZ - fromZ;
  const isDiag = dx !== 0 && dz !== 0;

  const probeFn = options.probeCached || probeColumn3D;
  const skyFn = options.skyCached || isOpenToSky;
  const blockFn = options.blockCached || null;

  const col = probeFn(bot, toX, fromY, toZ);
  if (
    col.kind === 'hazard' ||
    col.kind === 'blocked' ||
    col.kind === 'deep_drop' ||
    col.kind === 'water'
  ) {
    return { ok: false, kind: col.kind, nextY: fromY, cost: Infinity, openSky: false };
  }

  // Khi leo bậc +1, cần khoảng trống trên đầu tại ô xuất phát (fromY + 2)
  if (col.kind === 'step_up') {
    const selfHeadroom = blockFn
      ? blockFn(fromX, fromY + 2, fromZ)
      : getBlockSafe(bot, fromX, fromY + 2, fromZ);
    if (!isPassableBlock(selfHeadroom)) {
      return { ok: false, kind: 'blocked', nextY: fromY, cost: Infinity, openSky: false };
    }
  }

  // Chống kẹt góc khi đi chéo: cả 2 ô kề góc phải thông thoáng và không chứa nguy hiểm
  if (isDiag) {
    const checkY = Math.max(fromY, col.nextY);
    const side1Feet = blockFn
      ? blockFn(fromX + dx, checkY, fromZ)
      : getBlockSafe(bot, fromX + dx, checkY, fromZ);
    const side1Head = blockFn
      ? blockFn(fromX + dx, checkY + 1, fromZ)
      : getBlockSafe(bot, fromX + dx, checkY + 1, fromZ);
    const side2Feet = blockFn
      ? blockFn(fromX, checkY, fromZ + dz)
      : getBlockSafe(bot, fromX, checkY, fromZ + dz);
    const side2Head = blockFn
      ? blockFn(fromX, checkY + 1, fromZ + dz)
      : getBlockSafe(bot, fromX, checkY + 1, fromZ + dz);

    if (
      !isPassableBlock(side1Feet) ||
      !isPassableBlock(side1Head) ||
      !isPassableBlock(side2Feet) ||
      !isPassableBlock(side2Head)
    ) {
      return { ok: false, kind: 'blocked', nextY: fromY, cost: Infinity, openSky: false };
    }

    // Tránh đi chéo qua mép bậc xuống sâu 2 block (dễ trượt chân)
    if (col.dropDepth >= 2) {
      return { ok: false, kind: 'deep_drop', nextY: fromY, cost: Infinity, openSky: false };
    }
  }

  const startUnderSky = options.startUnderSky !== false;
  const avoidCaves = options.avoidCaves !== false;
  const escapeMode = Boolean(options.escapeMode);

  // Chỉ quét tia trời khi thực sự cần (tránh 20 lần blockAt thừa khi avoidCaves=false và escapeMode=false!)
  const needSkyCheck = escapeMode || (avoidCaves && startUnderSky);
  const openSky = needSkyCheck ? skyFn(bot, toX, col.nextY, toZ, 20) : true;
  let cost = isDiag ? 1.414 : 1.0;

  if (col.kind === 'step_up') {
    cost += escapeMode ? 0.3 : 0.65;
  } else if (col.kind === 'step_down') {
    cost += escapeMode ? 2.8 * col.dropDepth : 0.45 * col.dropDepth;
  }

  // Chống đi vào hang khi đang ở ngoài trời
  if (avoidCaves && startUnderSky) {
    if (!openSky) {
      cost += 22;
    } else if (col.kind === 'step_down' && isCaveMouthTrap(bot, toX, col.nextY, toZ)) {
      cost += 9;
    }
  }

  // Đang trong hang: ưu tiên mạnh ô thoáng trời hoặc đi lên cao
  if (escapeMode) {
    if (openSky) {
      cost = Math.max(0.2, cost - 0.65);
    }
  }

  // Phạt nhẹ ô sát lava/lửa để bot đi giữa đường an toàn hơn
  if (options.checkAdjacentHazards !== false) {
    const leftCheck = blockFn
      ? blockFn(toX + 1, col.nextY - 1, toZ)
      : getBlockSafe(bot, toX + 1, col.nextY - 1, toZ);
    const rightCheck = blockFn
      ? blockFn(toX - 1, col.nextY - 1, toZ)
      : getBlockSafe(bot, toX - 1, col.nextY - 1, toZ);
    const fwdCheck = blockFn
      ? blockFn(toX, col.nextY - 1, toZ + 1)
      : getBlockSafe(bot, toX, col.nextY - 1, toZ + 1);
    const backCheck = blockFn
      ? blockFn(toX, col.nextY - 1, toZ - 1)
      : getBlockSafe(bot, toX, col.nextY - 1, toZ - 1);
    if (
      isHazardBlock(leftCheck) ||
      isHazardBlock(rightCheck) ||
      isHazardBlock(fwdCheck) ||
      isHazardBlock(backCheck)
    ) {
      cost += 8;
    }
  }

  if (typeof options.visitedPenaltyFn === 'function') {
    cost += options.visitedPenaltyFn(toX, toZ);
  }

  return {
    ok: true,
    kind: col.kind,
    nextY: col.nextY,
    cost,
    openSky,
  };
}

/**
 * Kiểm tra nhanh O(1) theo một hướng yaw bất kỳ (dùng cho phanh khẩn cấp, lùi và lách ngang khi đánh Zombie).
 */
function isDirectionSafeStep(bot, pos, yaw, dist = 0.95, requireOpenSky = true) {
  if (!pos) return { safe: false, kind: 'blocked', nextY: 0, openSky: false };
  const fx = -Math.sin(yaw);
  const fz = -Math.cos(yaw);
  const baseY = Math.floor(pos.y + 0.15);

  const tx = pos.x + fx * dist;
  const tz = pos.z + fz * dist;
  const col = probeColumn3D(bot, tx, baseY, tz);

  if (
    col.kind === 'hazard' ||
    col.kind === 'blocked' ||
    col.kind === 'deep_drop' ||
    col.kind === 'water'
  ) {
    return { safe: false, kind: col.kind, nextY: col.nextY, openSky: false };
  }

  if (col.kind === 'step_up') {
    const headroom = getBlockSafe(bot, pos.x, baseY + 2, pos.z);
    if (!isPassableBlock(headroom)) {
      return { safe: false, kind: 'blocked', nextY: baseY, openSky: false };
    }
  }

  // Chỉ quét tia trời khi requireOpenSky=true (tránh quét thừa hàng chục blockAt mỗi nhịp PvP/lệnh!)
  const openSky = requireOpenSky ? isOpenToSky(bot, tx, col.nextY, tz, DEFAULT_SKY_MAX_CHECK) : true;
  if (requireOpenSky && !openSky) {
    return { safe: false, kind: 'cave', nextY: col.nextY, openSky: false };
  }

  return { safe: true, kind: col.kind, nextY: col.nextY, openSky };
}

// -----------------------------------------------------------------------------
// Binary Min-Heap siêu nhẹ cho Micro-A* 3D (không tạo rác bộ nhớ)
// -----------------------------------------------------------------------------
class MinHeap {
  constructor() {
    this.items = [];
  }
  get size() {
    return this.items.length;
  }
  push(node) {
    this.items.push(node);
    this._bubbleUp(this.items.length - 1);
  }
  pop() {
    if (this.items.length === 0) return null;
    const top = this.items[0];
    const last = this.items.pop();
    if (this.items.length > 0) {
      this.items[0] = last;
      this._sinkDown(0);
    }
    return top;
  }
  _bubbleUp(idx) {
    const items = this.items;
    while (idx > 0) {
      const parent = (idx - 1) >> 1;
      if (items[idx].f >= items[parent].f) break;
      const tmp = items[idx];
      items[idx] = items[parent];
      items[parent] = tmp;
      idx = parent;
    }
  }
  _sinkDown(idx) {
    const items = this.items;
    const len = items.length;
    while (true) {
      const left = idx * 2 + 1;
      const right = left + 1;
      let smallest = idx;
      if (left < len && items[left].f < items[smallest].f) smallest = left;
      if (right < len && items[right].f < items[smallest].f) smallest = right;
      if (smallest === idx) break;
      const tmp = items[idx];
      items[idx] = items[smallest];
      items[smallest] = tmp;
      idx = smallest;
    }
  }
}

const NEIGHBORS_8 = [
  [0, -1],
  [0, 1],
  [-1, 0],
  [1, 0],
  [-1, -1],
  [1, -1],
  [-1, 1],
  [1, 1],
];

const CARDINAL_4 = [
  [0, -1],
  [0, 1],
  [-1, 0],
  [1, 0],
];

/**
 * Kiểm tra một khối có phải địa hình TỰ NHIÊN an toàn để đập mở đường hay không:
 * - Cấm tuyệt đối khối công trình/nhà người chơi (rương, giường, lò, cửa, kính, ván gỗ, gạch, bedrock, obsidian...)
 * - Cấm đập khối tiếp giáp lava hoặc nước (tránh xả nham thạch / ngập nước)
 */
function isSafeNaturalDigBlock(bot, block, x, y, z) {
  if (!block || !block.name) return false;
  if (!isSolidBlock(block) || isHazardBlock(block) || isWaterBlock(block)) return false;
  const n = block.name;
  for (let i = 0; i < UNSAFE_OR_PROTECTED_DIG_KEYWORDS.length; i++) {
    if (n.includes(UNSAFE_OR_PROTECTED_DIG_KEYWORDS[i])) return false;
  }
  let isNatural = false;
  for (let i = 0; i < NATURAL_DIG_KEYWORDS.length; i++) {
    if (n.includes(NATURAL_DIG_KEYWORDS[i])) {
      isNatural = true;
      break;
    }
  }
  if (!isNatural) return false;
  if (hasFluidOrHazardAdjacent(bot, x, y, z)) return false;
  return true;
}

function normalizeToolCaps(toolCaps) {
  if (typeof toolCaps === 'boolean') {
    return {
      hasPickaxe: toolCaps,
      hasShovel: false,
      hasAxe: false,
      hasHoe: false,
      hasShears: false,
    };
  }
  const tc = toolCaps && typeof toolCaps === 'object' ? toolCaps : {};
  return {
    hasPickaxe: Boolean(tc.hasPickaxe),
    hasShovel: Boolean(tc.hasShovel),
    hasAxe: Boolean(tc.hasAxe),
    hasHoe: Boolean(tc.hasHoe),
    hasShears: Boolean(tc.hasShears),
  };
}

/**
 * Ước lượng chi phí thời gian đập 1 khối tự nhiên dựa trên đầy đủ công cụ bot đang có (cúp/xẻng/rìu/cuốc/kéo):
 * - Lá/rêu/tơ nhện: cực nhanh nếu có kéo hoặc cuốc (~1.15)
 * - Đất/cát/sỏi/tuyết/bùn: rất nhanh nếu có xẻng (~1.35), tay không (~2.4)
 * - Gỗ/tre: nhanh nếu có rìu (~1.85), tay không (~3.4)
 * - Đá/đá cuội/netherrack/sa thạch: ~2.5 khi có cúp; Infinity khi KHÔNG có cúp (không đấm đá bằng tay không!)
 * - Deepslate: ~4.4 khi có cúp; Infinity khi không có cúp
 */
function estimateDigCost(block, toolCaps = false) {
  if (!block || !block.name) return Infinity;
  const caps = normalizeToolCaps(toolCaps);
  const n = block.name;

  if (n.includes('leaves') || n === 'vine' || n.includes('wool') || n === 'cobweb') {
    return caps.hasShears || caps.hasHoe ? 1.15 : 2.3;
  }
  if (
    n.includes('moss') ||
    n === 'hay_block' ||
    n.includes('sculk') ||
    n.includes('sponge') ||
    n.includes('wart_block') ||
    n === 'shroomlight' ||
    n === 'target' ||
    n === 'dried_kelp_block'
  ) {
    return caps.hasHoe ? 1.25 : 2.4;
  }
  if (
    n.includes('dirt') ||
    n === 'grass_block' ||
    n.includes('sand') ||
    n === 'gravel' ||
    n.includes('snow') ||
    n === 'clay' ||
    n.includes('mud') ||
    n === 'podzol' ||
    n === 'mycelium' ||
    n === 'soul_sand' ||
    n === 'soul_soil' ||
    n === 'farmland' ||
    n === 'dirt_path' ||
    n.includes('concrete_powder')
  ) {
    return caps.hasShovel ? 1.35 : 2.4;
  }
  if (
    n.includes('log') ||
    n.includes('wood') ||
    n.includes('bamboo') ||
    n.includes('stem') ||
    n.includes('hyphae') ||
    n.includes('pumpkin') ||
    n === 'melon'
  ) {
    return caps.hasAxe ? 1.85 : 3.4;
  }
  if (n.includes('deepslate')) {
    return caps.hasPickaxe ? 4.4 : Infinity;
  }
  if (
    n.includes('stone') ||
    n === 'andesite' ||
    n === 'diorite' ||
    n === 'granite' ||
    n === 'tuff' ||
    n === 'calcite' ||
    n.includes('dripstone') ||
    n === 'netherrack' ||
    n === 'basalt' ||
    n === 'blackstone' ||
    n.includes('terracotta') ||
    n.includes('ice')
  ) {
    return caps.hasPickaxe ? 2.5 : Infinity;
  }
  return 3.6;
}

function isPlainWalkWaypoint(wp) {
  return !wp || !wp.action || wp.action === 'walk';
}

/**
 * Chuẩn hóa kiểm tra "đã chạm tới đốt đường" dùng chung cho đi dạo, lệnh và PvP:
 * - step_up BẮT BUỘC chân đã đặt vững lên mặt bậc trên (onGround && pos.y >= wp.y - 0.12),
 *   KHÔNG cho phép lướt qua khi đang bay giữa không trung gây hụt/nhảy vọt qua bậc!
 * - walk sát cạnh chỗ đổi cao độ siết chặt dung sai đứng để tránh bỏ qua đốt tiếp cận bậc.
 */
function isWaypointReached(wp, pos, options = {}) {
  if (!wp || !pos) return true;
  const act = wp.action || 'walk';
  const distXZ = Math.hypot(wp.x - pos.x, wp.z - pos.z);
  const dy = Math.abs(wp.y - pos.y);
  const onGround = Boolean(options.onGround);
  const isLast = Boolean(options.isLast);
  const sharpTurnAhead = Boolean(options.sharpTurnAhead);
  const elevChangeAdjacent = Boolean(options.elevChangeAdjacent);

  if (act === 'pillar_up') {
    return distXZ <= 0.95 && pos.y >= wp.y - 0.35;
  }
  if (act === 'climb_up') {
    return distXZ <= 0.95 && pos.y >= wp.y - 0.2;
  }
  if (act === 'climb_down') {
    return distXZ <= 0.95 && pos.y <= wp.y + 0.35;
  }
  if (act === 'step_up') {
    // Tuyệt đối không chốt đốt step_up khi còn lơ lửng dưới mép bậc!
    if (onGround && pos.y >= wp.y - 0.12 && distXZ <= 0.62) return true;
    // Trường hợp biên: chân đã vượt hẳn lên mặt bậc trên (slab/jitter nhẹ) và ở sát tâm ô
    return pos.y >= wp.y + 0.05 && distXZ <= 0.42;
  }
  if (act === 'walk') {
    if (elevChangeAdjacent) {
      return distXZ <= (isLast ? 0.66 : 0.6) && dy <= 0.58 && (onGround || dy <= 0.32);
    }
    const maxFlat = sharpTurnAhead ? 0.56 : isLast ? 0.86 : 0.86;
    const maxDy = sharpTurnAhead ? 0.78 : 0.85;
    return distXZ <= maxFlat && dy <= maxDy;
  }
  return distXZ <= 0.85 && dy <= 0.92;
}

/**
 * Tính toán điều khiển bám tâm bậc +1 block dùng chung cho đi dạo, lệnh và PvP:
 * - Tắt pha trộn look-ahead & tắt sprint khi tiếp cận hoặc đang leo bậc +1 để tránh bay lố mép.
 * - Chỉ nhảy đúng cửa sổ cự ly tối ưu (0.22..1.12 block) và khi đã xoay mặt tương đối thẳng vào tâm bậc.
 * - Giữ thời lượng nhấn nhảy 320ms để ổn định qua dao động ping/TPS trên host yếu (Render/RPi).
 */
function evaluateStepUpSteering(pos, wp, nextWp, onGround, currentYaw) {
  const act = (wp && wp.action) || 'walk';
  const distXZ = Math.hypot(wp.x - pos.x, wp.z - pos.z);
  const moveYaw = Math.atan2(-(wp.x - pos.x), -(wp.z - pos.z));
  const yawErr = Math.abs(normalizeAngle(moveYaw - (currentYaw || 0)));

  const climbingThisWp = act === 'step_up' || wp.y > pos.y + 0.42;
  const approachingElevation = Boolean(
    nextWp &&
      ((nextWp.action && nextWp.action === 'step_up') ||
        Math.abs(nextWp.y - wp.y) >= 0.55)
  );
  const isStepUpContext = climbingThisWp || approachingElevation;
  const nearApproach = approachingElevation && distXZ <= 1.75;

  const shouldJump = Boolean(
    climbingThisWp &&
      onGround &&
      distXZ >= 0.22 &&
      distXZ <= 1.12 &&
      yawErr <= 0.78
  );

  return {
    climbingThisWp,
    approachingElevation,
    isStepUpContext,
    disableLookAhead: climbingThisWp || approachingElevation,
    disableSprint: climbingThisWp || nearApproach,
    distXZ,
    moveYaw,
    yawErr,
    shouldJump,
    jumpHoldMs: 320,
    allowAirborneCarry: climbingThisWp && !onGround && distXZ <= 1.35,
  };
}

/**
 * Kiểm tra đường thẳng nối giữa 2 điểm trên mặt phẳng có an toàn để cắt góc (String Pulling) không.
 * TUYỆT ĐỐI không gộp ngang qua điểm đổi cao độ (step_up / step_down) để giữ nguyên tâm bậc +1!
 */
function hasSafeStraightWalk(bot, p1, p2, requireOpenSky, probeFn = probeColumn3D, skyFn = isOpenToSky, blockFn = null) {
  const dx = p2.x - p1.x;
  const dz = p2.z - p1.z;
  const dist = Math.hypot(dx, dz);
  if (dist < 0.8 || dist > 12.0) return false;
  if (Math.abs(p2.y - p1.y) > 0) return false;

  const nx = -dz / dist;
  const nz = dx / dist;
  const SHOULDER_HALF_W = 0.32;
  const steps = Math.ceil(dist / 0.35);
  const baseY = Math.floor(p1.y);
  let prevBx = Math.floor(p1.x);
  let prevBz = Math.floor(p1.z);
  const readBlk = (x, y, z) => (blockFn ? blockFn(x, y, z) : getBlockSafe(bot, x, y, z));

  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const sx = p1.x + dx * t;
    const sz = p1.z + dz * t;
    const curBx = Math.floor(sx);
    const curBz = Math.floor(sz);

    // Chặn cắt chéo qua góc tường hoặc sát mép dung nham khi cả X và Z cùng đổi ô trong 1 bước
    if (curBx !== prevBx && curBz !== prevBz) {
      const side1Feet = readBlk(curBx, baseY, prevBz);
      const side1Head = readBlk(curBx, baseY + 1, prevBz);
      const side1Floor = readBlk(curBx, baseY - 1, prevBz);
      const side2Feet = readBlk(prevBx, baseY, curBz);
      const side2Head = readBlk(prevBx, baseY + 1, curBz);
      const side2Floor = readBlk(prevBx, baseY - 1, curBz);
      if (
        !isPassableBlock(side1Feet) ||
        !isPassableBlock(side1Head) ||
        !isPassableBlock(side2Feet) ||
        !isPassableBlock(side2Head) ||
        isHazardBlock(side1Floor) ||
        isHazardBlock(side2Floor)
      ) {
        return false;
      }
    }

    const col = probeFn(bot, curBx, baseY, curBz);
    if (col.kind !== 'flat') {
      return false;
    }

    // Kiểm tra bề ngang vai nhân vật (±0.32 ô) để tránh sượt thân cây, góc tường hoặc mép dung nham
    for (const sign of [-1, 1]) {
      const shBx = Math.floor(sx + nx * SHOULDER_HALF_W * sign);
      const shBz = Math.floor(sz + nz * SHOULDER_HALF_W * sign);
      if (shBx === curBx && shBz === curBz) continue;
      const shFeet = readBlk(shBx, baseY, shBz);
      const shHead = readBlk(shBx, baseY + 1, shBz);
      const shFloor = readBlk(shBx, baseY - 1, shBz);
      if (
        !isPassableBlock(shFeet) ||
        !isPassableBlock(shHead) ||
        isHazardBlock(shFeet) ||
        isHazardBlock(shHead) ||
        isHazardBlock(shFloor)
      ) {
        return false;
      }
    }

    if (requireOpenSky && !skyFn(bot, curBx, col.nextY, curBz, DEFAULT_SKY_MAX_CHECK)) {
      return false;
    }
    prevBx = curBx;
    prevBz = curBz;
  }

  return baseY === Math.floor(p2.y);
}

/**
 * Kiểm tra cực nhẹ đường thẳng trực tiếp trên mặt đất (KHÔNG tạo Map/Heap A*).
 * Dùng cho truy đuổi cận chiến PvP và đoạn ngắn thông thoáng để tiết kiệm CPU/RAM tối đa.
 * Trả về { clear: boolean, firstKind: string, steps: number }.
 */
function checkDirectGroundPath(bot, fromPos, toPos, options = {}) {
  if (!fromPos || !toPos) return { clear: false, firstKind: 'blocked', steps: 0 };
  const dx = toPos.x - fromPos.x;
  const dz = toPos.z - fromPos.z;
  const dist = Math.hypot(dx, dz);
  const maxDist = options.maxDist ?? 6.0;
  if (dist < 0.35) return { clear: true, firstKind: 'flat', steps: 1 };
  if (dist > maxDist) return { clear: false, firstKind: 'blocked', steps: 0 };

  const stepSize = options.stepSize ?? 0.65;
  const allowSingleStep = options.allowSingleStep !== false;
  const steps = Math.max(1, Math.min(10, Math.ceil(dist / stepSize)));
  let simY = Math.floor(fromPos.y + 0.15);
  let prevBx = Math.floor(fromPos.x);
  let prevBz = Math.floor(fromPos.z);
  let firstKind = 'flat';
  let elevChanges = 0;

  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const sx = fromPos.x + dx * t;
    const sz = fromPos.z + dz * t;
    const curBx = Math.floor(sx);
    const curBz = Math.floor(sz);

    // Chặn lách chéo kẹt góc khi cả X và Z cùng đổi ô
    if (curBx !== prevBx && curBz !== prevBz) {
      const s1f = getBlockSafe(bot, curBx, simY, prevBz);
      const s1h = getBlockSafe(bot, curBx, simY + 1, prevBz);
      const s2f = getBlockSafe(bot, prevBx, simY, curBz);
      const s2h = getBlockSafe(bot, prevBx, simY + 1, curBz);
      if (
        !isPassableBlock(s1f) ||
        !isPassableBlock(s1h) ||
        !isPassableBlock(s2f) ||
        !isPassableBlock(s2h)
      ) {
        return { clear: false, firstKind: 'blocked', steps: i - 1 };
      }
    }

    const col = probeColumn3D(bot, sx, simY, sz);
    if (i === 1) firstKind = col.kind;

    if (col.kind === 'flat') {
      simY = col.nextY;
    } else if (
      allowSingleStep &&
      (col.kind === 'step_up' || col.kind === 'step_down') &&
      elevChanges === 0
    ) {
      elevChanges++;
      simY = col.nextY;
    } else {
      return { clear: false, firstKind: col.kind, steps: i - 1 };
    }

    prevBx = curBx;
    prevBz = curBz;
  }

  const targetFloorY = Math.floor((toPos.y ?? fromPos.y) + 0.15);
  if (Math.abs(simY - targetFloorY) > 1.25) {
    return { clear: false, firstKind: 'blocked', steps };
  }
  return { clear: true, firstKind, steps };
}

/**
 * Làm mượt quỹ đạo dạng lưới thành đường thẳng/chéo tối ưu (String Pulling mở rộng tới 10 đốt).
 * TUYỆT ĐỐI KHÔNG cắt bỏ các đốt hành động đặc biệt (step_up, pillar_up, bridge, dig_move, dig_step_up, parkour, mlg_drop)!
 */
function smoothPath3D(bot, rawWaypoints, requireOpenSky, probeFn = probeColumn3D, skyFn = isOpenToSky, blockFn = null, smoothLookAhead = 10) {
  if (!rawWaypoints || rawWaypoints.length <= 2) return rawWaypoints || [];
  const smoothed = [rawWaypoints[0]];
  const lookAheadLimit = Math.max(4, Math.min(28, Math.floor(smoothLookAhead) || 10));
  let anchor = 0;

  while (anchor < rawWaypoints.length - 1) {
    let furthest = anchor + 1;
    if (isPlainWalkWaypoint(rawWaypoints[anchor])) {
      const maxLookAhead = Math.min(rawWaypoints.length - 1, anchor + lookAheadLimit);
      // Không được nhảy qua bất kỳ đốt hành động đặc biệt nào (kể cả step_up) nằm giữa anchor và test
      let safeUpper = anchor + 1;
      for (let k = anchor + 1; k <= maxLookAhead; k++) {
        if (!isPlainWalkWaypoint(rawWaypoints[k])) break;
        if (Math.abs(rawWaypoints[k].y - rawWaypoints[anchor].y) > 0) break;
        safeUpper = k;
      }
      for (let test = safeUpper; test > anchor + 1; test--) {
        if (hasSafeStraightWalk(bot, rawWaypoints[anchor], rawWaypoints[test], requireOpenSky, probeFn, skyFn, blockFn)) {
          furthest = test;
          break;
        }
      }
    }
    smoothed.push(rawWaypoints[furthest]);
    anchor = furthest;
  }

  return smoothed;
}

/**
 * Bộ tìm đường Action-Weighted 3D A* thế hệ mới:
 * - Giữ nguyên tốc độ siêu nhẹ trên Render 0.1 vCPU nhờ cache cục bộ + giới hạn ngân sách thời gian maxMs.
 * - Khi bật options.allowActions: tự động so sánh chi phí giữa đi vòng, nhảy parkour 1-2 block,
 *   leo cột khối (pillar_up), bắc cầu (bridge), đập khối tự nhiên mở lối (dig_move / dig_step_up),
 *   và nhảy rơi MLG xô nước (mlg_drop) để chọn CON ĐƯỜNG TỐT NHẤT & NHANH NHẤT trong không gian 3D!
 */
function findPath3D(bot, startPos, goalPos, options = {}) {
  const maxNodes = options.maxNodes ?? 200;
  const maxRange = options.maxRange ?? 22;
  const maxMs = options.maxMs ?? 12;
  const smoothLookAhead = options.smoothLookAhead ?? 10;
  const goalRadius = options.goalRadius ?? 1.25;
  const escapeMode = Boolean(options.escapeMode);
  const avoidCaves = options.avoidCaves !== false;
  const humanJitter = options.humanJitter === true;
  const blockedCoordsFn = typeof options.isCoordBlocked === 'function' ? options.isCoordBlocked : null;

  const allowActions = Boolean(options.allowActions);
  const allowDoors = options.allowDoors !== false;
  const allowClimb = options.allowClimb !== false;
  const allowPillar = allowActions && options.allowPillar !== false && Boolean(options.hasBlocks);
  const allowBridge = allowActions && options.allowBridge !== false && Boolean(options.hasBlocks);
  const allowDig = allowActions && options.allowDig !== false;
  const allowParkour = allowActions && options.allowParkour !== false;
  const allowMlgDrop = allowActions && options.allowMlgDrop !== false && Boolean(options.hasMlgWater);
  const toolCaps = options.toolCaps
    ? normalizeToolCaps(options.toolCaps)
    : {
        hasPickaxe: Boolean(options.hasPickaxe),
        hasShovel: Boolean(options.hasShovel),
        hasAxe: Boolean(options.hasAxe),
        hasHoe: Boolean(options.hasHoe),
        hasShears: Boolean(options.hasShears),
      };

  const sx = Math.floor(startPos.x);
  const sy = Math.floor(startPos.y + 0.15);
  const sz = Math.floor(startPos.z);

  const gx = goalPos ? Math.floor(goalPos.x) : sx;
  const gy = goalPos ? Math.floor(goalPos.y + 0.15) : sy + 12;
  const gz = goalPos ? Math.floor(goalPos.z) : sz;

  const probeCache = new Map();
  const skyCache = new Map();
  const blockCache = new Map();

  // Mở rộng STRIDE lên 96 (offset +48) để hỗ trợ maxRange tới 36 không bao giờ trùng khóa
  const STRIDE_Y = 96;
  const STRIDE_Z = 96;
  const KEY_OFFSET = 48;
  function packRelKey(x, y, z) {
    const rx = x - sx + KEY_OFFSET;
    const ry = y - sy + KEY_OFFSET;
    const rz = z - sz + KEY_OFFSET;
    return (rx * STRIDE_Y + ry) * STRIDE_Z + rz;
  }

  function blockCached(x, y, z) {
    if (
      Math.abs(x - sx) >= KEY_OFFSET ||
      Math.abs(y - sy) >= KEY_OFFSET ||
      Math.abs(z - sz) >= KEY_OFFSET
    ) {
      return getBlockFast(bot, x, y, z);
    }
    const k = packRelKey(x, y, z);
    let b = blockCache.get(k);
    if (b === undefined) {
      b = getBlockFast(bot, x, y, z);
      blockCache.set(k, b);
    }
    return b;
  }

  function probeCached(b, x, y, z) {
    const k = packRelKey(x, y, z);
    let res = probeCache.get(k);
    if (res === undefined) {
      res = probeColumn3D(b, x, y, z, blockCached);
      probeCache.set(k, res);
    }
    return res;
  }

  function skyCached(b, x, y, z, maxCheck = DEFAULT_SKY_MAX_CHECK) {
    // Lưu theo cột 2D (rx, rz) thay vì (x, y, z) để mọi độ cao trên cùng 1 cột tái dùng chung kết quả quét trần!
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    const colKey = (bx - sx + KEY_OFFSET) * STRIDE_Z + (bz - sz + KEY_OFFSET);
    const startY = by + 2;
    const topY = by + maxCheck;
    const entry = skyCache.get(colKey);
    if (entry) {
      if (entry.ceilingY !== null && entry.ceilingY >= startY && entry.ceilingY <= topY) {
        return false;
      }
      if (entry.minCheckedY <= startY && entry.openUpToY >= topY) {
        return true;
      }
    }
    const scanFromY =
      entry && entry.minCheckedY <= startY && entry.openUpToY >= startY
        ? entry.openUpToY + 1
        : startY;
    let foundCeilingY = null;
    for (let cy = scanFromY; cy <= topY; cy++) {
      const blk = blockCached(bx, cy, bz);
      if (!blk) continue;
      if (isPassableBlock(blk) || isFoliageBlock(blk) || isWaterBlock(blk)) continue;
      if (isSolidBlock(blk)) {
        foundCeilingY = cy;
        break;
      }
    }
    if (foundCeilingY !== null) {
      const nextCeilingY =
        entry && entry.ceilingY !== null && entry.ceilingY < foundCeilingY && entry.ceilingY >= startY
          ? entry.ceilingY
          : foundCeilingY;
      skyCache.set(colKey, {
        ceilingY: nextCeilingY,
        minCheckedY: entry ? Math.min(entry.minCheckedY, startY) : startY,
        openUpToY: Math.max(entry ? entry.openUpToY : startY - 1, foundCeilingY - 1),
      });
      return false;
    }
    const mergedOpen = entry ? Math.max(entry.openUpToY, topY) : topY;
    skyCache.set(colKey, {
      ceilingY: entry && entry.ceilingY !== null && entry.ceilingY > mergedOpen ? entry.ceilingY : null,
      minCheckedY: entry ? Math.min(entry.minCheckedY, startY) : startY,
      openUpToY: mergedOpen,
    });
    return true;
  }

  const startUnderSky = !escapeMode && skyCached(bot, sx, sy, sz, DEFAULT_SKY_MAX_CHECK);

  const open = new MinHeap();
  const gScore = new Map();
  const closed = new Set();

  function heuristic(x, y, z) {
    if (escapeMode) {
      const climbRem = Math.max(0, sy + 10 - y) * 1.45;
      const horiz = goalPos ? (Math.abs(gx - x) + Math.abs(gz - z)) * 0.22 : 0;
      return climbRem + horiz;
    }
    const adx = Math.abs(gx - x);
    const adz = Math.abs(gz - z);
    const octile = adx > adz ? adx + 0.4142 * adz : adz + 0.4142 * adx;
    const dy = gy - y;
    // Leo lên tốn công hơn đi ngang; hệ số 2.05 giúp A* bắn thẳng lên cột khối/cầu thang thay vì lan rộng dưới đất
    const vertCost = dy > 0 ? dy * 2.05 : Math.abs(dy) * 0.75;
    return (octile + vertCost) * 1.18;
  }

  const startKey = packRelKey(sx, sy, sz);
  const startNode = {
    x: sx,
    y: sy,
    z: sz,
    g: 0,
    f: heuristic(sx, sy, sz),
    parent: null,
    openSky: startUnderSky,
    action: 'walk',
  };
  open.push(startNode);
  gScore.set(startKey, 0);

  const partialDyWeight = gy - sy >= 2 ? 2.25 : 1.05;
  let bestPartial = startNode;
  let bestPartialScore = escapeMode ? sy * 10 : -Math.hypot(gx - sx, gz - sz) - Math.abs(gy - sy) * partialDyWeight;
  let goalNode = null;
  let reachedSky = false;
  let nodesExpanded = 0;
  const tStart = Date.now();
  let timedOut = false;

  const stepOpts = {
    startUnderSky,
    avoidCaves,
    escapeMode,
    visitedPenaltyFn: options.visitedPenaltyFn,
    checkAdjacentHazards: options.checkAdjacentHazards,
    probeCached,
    skyCached,
    blockCached,
  };

  function tryPushCandidate(cur, nx, ny, nz, stepCost, openSky, action, extra = null) {
    if (Math.abs(nx - sx) > maxRange || Math.abs(nz - sz) > maxRange || Math.abs(ny - sy) > 44) {
      return;
    }
    const nKey = packRelKey(nx, ny, nz);
    if (closed.has(nKey)) return;

    let turnPenalty = 0;
    if (
      action === 'walk' &&
      cur.parent &&
      cur.action === 'walk' &&
      cur.y === ny &&
      cur.parent.y === cur.y
    ) {
      const pdx = cur.x - cur.parent.x;
      const pdz = cur.z - cur.parent.z;
      const ndx = nx - cur.x;
      const ndz = nz - cur.z;
      if (pdx !== ndx || pdz !== ndz) {
        turnPenalty = 0.045;
      }
    }

    const tentativeG = cur.g + stepCost + turnPenalty;
    const prevG = gScore.get(nKey);
    if (prevG !== undefined && tentativeG >= prevG) return;

    gScore.set(nKey, tentativeG);
    const node = {
      x: nx,
      y: ny,
      z: nz,
      g: tentativeG,
      f: tentativeG + heuristic(nx, ny, nz),
      parent: cur,
      openSky,
      action,
    };
    if (extra) {
      Object.assign(node, extra);
    }
    open.push(node);
  }

  const timeCheckMask = maxMs <= 6 ? 7 : 15;
  while (open.size > 0 && nodesExpanded < maxNodes) {
    // Kiểm tra ngân sách CPU sát hơn khi maxMs thấp (PvP / host yếu 0.1 vCPU)
    if ((nodesExpanded & timeCheckMask) === timeCheckMask && Date.now() - tStart >= maxMs) {
      timedOut = true;
      break;
    }

    const cur = open.pop();
    const curKey = packRelKey(cur.x, cur.y, cur.z);
    if (closed.has(curKey)) continue;
    closed.add(curKey);
    nodesExpanded++;

    if (escapeMode) {
      if (nodesExpanded > 1 && cur.openSky) {
        goalNode = cur;
        reachedSky = true;
        break;
      }
      const pScore = cur.y * 12 + Math.hypot(cur.x - sx, cur.z - sz) * 0.4;
      if (nodesExpanded > 1 && pScore > bestPartialScore) {
        bestPartialScore = pScore;
        bestPartial = cur;
      }
    } else {
      const distGoal = Math.hypot(cur.x - gx, cur.z - gz);
      const dyGoal = Math.abs(cur.y - gy);
      if (distGoal <= goalRadius && dyGoal <= 1.5) {
        goalNode = cur;
        break;
      }
      const pScore = -distGoal - dyGoal * partialDyWeight;
      if (nodesExpanded > 1 && pScore > bestPartialScore) {
        bestPartialScore = pScore;
        bestPartial = cur;
      }
    }

    // 1. Cạnh đi bộ / bước bậc 1 block / rơi an toàn 1-3 block (8 hướng)
    for (let i = 0; i < NEIGHBORS_8.length; i++) {
      const nx = cur.x + NEIGHBORS_8[i][0];
      const nz = cur.z + NEIGHBORS_8[i][1];
      if (Math.abs(nx - sx) > maxRange || Math.abs(nz - sz) > maxRange) continue;

      const step = canStepBetween(bot, cur.x, cur.y, cur.z, nx, nz, stepOpts);
      if (!step.ok) continue;

      const act = step.kind === 'step_up' ? 'step_up' : 'walk';
      tryPushCandidate(cur, nx, step.nextY, nz, step.cost, step.openSky, act);
    }

    // 1b. Mở cửa gỗ/cửa đồng & cổng hàng rào đóng (luôn bật kể cả khi allowActions=false)
    if (allowDoors) {
      for (let d = 0; d < CARDINAL_4.length; d++) {
        const nx = cur.x + CARDINAL_4[d][0];
        const nz = cur.z + CARDINAL_4[d][1];
        if (Math.abs(nx - sx) > maxRange || Math.abs(nz - sz) > maxRange) continue;

        const nextFloor = blockCached(nx, cur.y - 1, nz);
        if (!isSolidBlock(nextFloor) || isHazardBlock(nextFloor) || isWaterBlock(nextFloor)) continue;

        const nextFeet = blockCached(nx, cur.y, nz);
        const nextHead = blockCached(nx, cur.y + 1, nz);
        const feetDoor = isHandOpenableDoorOrGate(nextFeet);
        const headDoor = isHandOpenableDoorOrGate(nextHead);
        if (!feetDoor && !headDoor) continue;
        if (!feetDoor && !isPassableBlock(nextFeet)) continue;
        if (!headDoor && !isPassableBlock(nextHead)) continue;

        const doorY = feetDoor ? cur.y : cur.y + 1;
        if (blockedCoordsFn && blockedCoordsFn(nx, doorY, nz)) continue;

        tryPushCandidate(cur, nx, cur.y, nz, 1.35, cur.openSky, 'open_door', {
          doorPos: { x: nx, y: doorY, z: nz },
        });
      }
    }

    // 1c. Trèo thang / dây leo / giàn giáo (lên, xuống, bước vào trục thang & bước lên bậc đỉnh thang)
    if (allowClimb) {
      const curFeetBlk = blockCached(cur.x, cur.y, cur.z);
      const curHeadBlk = blockCached(cur.x, cur.y + 1, cur.z);
      const curBelowBlk = blockCached(cur.x, cur.y - 1, cur.z);
      const onClimbable = isClimbableBlock(curFeetBlk) || isClimbableBlock(curHeadBlk);

      if (onClimbable) {
        const aboveHead = blockCached(cur.x, cur.y + 2, cur.z);
        if ((isPassableBlock(aboveHead) || isClimbableBlock(aboveHead)) && !isHazardBlock(aboveHead)) {
          const openSkyUp = escapeMode ? skyCached(bot, cur.x, cur.y + 1, cur.z, 20) : cur.openSky;
          tryPushCandidate(cur, cur.x, cur.y + 1, cur.z, 1.25, openSkyUp, 'climb_up', {
            ladderPos: { x: cur.x, y: cur.y, z: cur.z },
          });

          // Bước thoát đỉnh thang lên mặt sàn kề cao hơn 1 bậc (cur.y + 1)
          for (let d = 0; d < CARDINAL_4.length; d++) {
            const nx = cur.x + CARDINAL_4[d][0];
            const nz = cur.z + CARDINAL_4[d][1];
            if (Math.abs(nx - sx) > maxRange || Math.abs(nz - sz) > maxRange) continue;
            const ledgeFloor = blockCached(nx, cur.y, nz);
            const ledgeFeet = blockCached(nx, cur.y + 1, nz);
            const ledgeHead = blockCached(nx, cur.y + 2, nz);
            if (
              isSolidBlock(ledgeFloor) &&
              !isHazardBlock(ledgeFloor) &&
              !isWaterBlock(ledgeFloor) &&
              isPassableBlock(ledgeFeet) &&
              isPassableBlock(ledgeHead) &&
              !isTallObstacle(ledgeFeet)
            ) {
              tryPushCandidate(cur, nx, cur.y + 1, nz, 1.45, cur.openSky, 'step_up');
            }
          }
        }
      }

      if (isClimbableBlock(curBelowBlk) && !isHazardBlock(curBelowBlk)) {
        tryPushCandidate(cur, cur.x, cur.y - 1, cur.z, 1.25, cur.openSky, 'climb_down', {
          ladderPos: { x: cur.x, y: cur.y - 1, z: cur.z },
        });
      }

      // Bước ngang vào trục thang treo lơ lửng hoặc bước xuống đỉnh trục thang
      for (let d = 0; d < CARDINAL_4.length; d++) {
        const nx = cur.x + CARDINAL_4[d][0];
        const nz = cur.z + CARDINAL_4[d][1];
        if (Math.abs(nx - sx) > maxRange || Math.abs(nz - sz) > maxRange) continue;
        const nextFeet = blockCached(nx, cur.y, nz);
        const nextFloor = blockCached(nx, cur.y - 1, nz);
        const feetClimb = isClimbableBlock(nextFeet);
        const floorClimb = isClimbableBlock(nextFloor);
        if (!feetClimb && !floorClimb) continue;

        const nextHead = blockCached(nx, cur.y + 1, nz);
        if (
          feetClimb &&
          !isSolidBlock(nextFloor) &&
          (isPassableBlock(nextHead) || isClimbableBlock(nextHead)) &&
          !isHazardBlock(nextFeet)
        ) {
          tryPushCandidate(cur, nx, cur.y, nz, 1.3, cur.openSky, 'climb_down', {
            ladderPos: { x: nx, y: cur.y, z: nz },
          });
        } else if (
          !feetClimb &&
          isPassableBlock(nextFeet) &&
          isPassableBlock(nextHead) &&
          floorClimb &&
          !isHazardBlock(nextFloor)
        ) {
          tryPushCandidate(cur, nx, cur.y - 1, nz, 1.35, cur.openSky, 'climb_down', {
            ladderPos: { x: nx, y: cur.y - 1, z: nz },
          });
        }
      }
    }

    if (!allowActions) continue;

    // Kiểm tra nền dưới chân hiện tại (là nền đặc thực HOẶC khối ảo vừa đặt từ pillar_up/bridge)
    const curFloorReal = blockCached(cur.x, cur.y - 1, cur.z);
    const hasSolidFoot =
      (curFloorReal && isSolidBlock(curFloorReal) && !isHazardBlock(curFloorReal)) ||
      cur.action === 'pillar_up' ||
      cur.action === 'bridge';

    // 2. Leo cao bằng đặt khối dưới chân (Pillar-Up: cur.y -> cur.y + 1)
    // Chỉ leo khi đích ở cao hơn, thoát hang, HOẶC ngay sát vách tường cần trèo vượt qua (tránh nổ nhánh trên đất phẳng!)
    const needClimbHigher = cur.y < gy;
    const wallBesideToClimbOver =
      !needClimbHigher &&
      cur.y <= gy + 1 &&
      cur.action !== 'bridge' &&
      (isSolidBlock(blockCached(cur.x + 1, cur.y, cur.z)) ||
        isSolidBlock(blockCached(cur.x - 1, cur.y, cur.z)) ||
        isSolidBlock(blockCached(cur.x, cur.y, cur.z + 1)) ||
        isSolidBlock(blockCached(cur.x, cur.y, cur.z - 1)));
    if (allowPillar && hasSolidFoot && (escapeMode || needClimbHigher || wallBesideToClimbOver)) {
      const ny = cur.y + 1;
      const blockedHere = blockedCoordsFn ? blockedCoordsFn(cur.x, cur.y, cur.z) : false;
      if (!blockedHere) {
        const headAbove = blockCached(cur.x, cur.y + 2, cur.z);
        if (isPassableBlock(headAbove) && !isHazardBlock(headAbove)) {
          const openSkyUp = escapeMode ? skyCached(bot, cur.x, ny, cur.z, 20) : cur.openSky;
          const pillarCost = cur.action === 'pillar_up' ? 2.15 : 2.65;
          tryPushCandidate(cur, cur.x, ny, cur.z, pillarCost, openSkyUp, 'pillar_up', {
            placePos: { x: cur.x, y: cur.y, z: cur.z },
          });
        }
      }
    }

    // Các cạnh 4 hướng trục chính (parkour, bridge, dig_move, dig_step_up, mlg_drop)
    // Khi đang giữa cột pillar_up: chỉ cho phép bắc cầu ngang khi đã lên gần ngang độ cao mục tiêu (tránh nổ nhánh giữa không trung!)
    const canBridgeFromHere =
      allowBridge &&
      hasSolidFoot &&
      (cur.action !== 'pillar_up' || escapeMode || Math.abs(cur.y - gy) <= 1);

    for (let d = 0; d < CARDINAL_4.length; d++) {
      const dx = CARDINAL_4[d][0];
      const dz = CARDINAL_4[d][1];
      const nx = cur.x + dx;
      const nz = cur.z + dz;
      if (Math.abs(nx - sx) > maxRange || Math.abs(nz - sz) > maxRange) continue;

      const nextFeet = blockCached(nx, cur.y, nz);
      const nextHead = blockCached(nx, cur.y + 1, nz);
      const nextFloor = blockCached(nx, cur.y - 1, nz);

      // 3. Bắc cầu (Bridge) qua khoảng trống / nước / vực ở (nx, cur.y - 1, nz)
      if (
        canBridgeFromHere &&
        isPassableBlock(nextFeet) &&
        isPassableBlock(nextHead) &&
        !isHazardBlock(nextFeet) &&
        !isHazardBlock(nextHead) &&
        !isHazardBlock(nextFloor) &&
        !isSolidBlock(nextFloor) &&
        (isPassableBlock(nextFloor) || isWaterBlock(nextFloor))
      ) {
        const blockedBridge = blockedCoordsFn ? blockedCoordsFn(nx, cur.y - 1, nz) : false;
        if (!blockedBridge) {
          const bridgeCost = cur.action === 'bridge' ? 2.05 : 2.45;
          tryPushCandidate(cur, nx, cur.y, nz, bridgeCost, cur.openSky, 'bridge', {
            placePos: { x: nx, y: cur.y - 1, z: nz },
          });
        }
      }

      // 4. Nhảy Parkour qua khe 1 hoặc 2 block (hoặc rãnh nước) khi đầu cất cánh thoáng
      if (allowParkour && hasSolidFoot && !isSolidBlock(nextFloor) && isPassableBlock(nextFeet) && isPassableBlock(nextHead)) {
        const takeoffHead = blockCached(cur.x, cur.y + 2, cur.z);
        if (isPassableBlock(takeoffHead)) {
          for (let gap = 1; gap <= 2; gap++) {
            let gapClear = true;
            for (let k = 1; k <= gap; k++) {
              const gxCell = cur.x + dx * k;
              const gzCell = cur.z + dz * k;
              const gf = blockCached(gxCell, cur.y, gzCell);
              const gh = blockCached(gxCell, cur.y + 1, gzCell);
              const ga = blockCached(gxCell, cur.y + 2, gzCell);
              if (
                !isPassableBlock(gf) ||
                !isPassableBlock(gh) ||
                !isPassableBlock(ga) ||
                isHazardBlock(gf) ||
                isHazardBlock(gh)
              ) {
                gapClear = false;
                break;
              }
            }
            if (!gapClear) break;

            const lx = cur.x + dx * (gap + 1);
            const lz = cur.z + dz * (gap + 1);
            if (Math.abs(lx - sx) > maxRange || Math.abs(lz - sz) > maxRange) continue;

            // Đáp ngang bằng (cur.y) hoặc lên 1 bậc nếu khe 1 block
            const yOffsets = gap === 1 ? [0, 1, -1] : [0, -1];
            for (let yo = 0; yo < yOffsets.length; yo++) {
              const ly = cur.y + yOffsets[yo];
              const lFloor = blockCached(lx, ly - 1, lz);
              const lFeet = blockCached(lx, ly, lz);
              const lHead = blockCached(lx, ly + 1, lz);
              const lAbove = blockCached(lx, ly + 2, lz);
              if (
                isSolidBlock(lFloor) &&
                !isHazardBlock(lFloor) &&
                !isWaterBlock(lFloor) &&
                isPassableBlock(lFeet) &&
                isPassableBlock(lHead) &&
                isPassableBlock(lAbove) &&
                !isTallObstacle(lFeet)
              ) {
                const parkourCost = gap === 1 ? (yOffsets[yo] === 1 ? 2.35 : 1.95) : 2.55;
                tryPushCandidate(cur, lx, ly, lz, parkourCost, cur.openSky, 'parkour', {
                  jumpFrom: { x: cur.x + 0.5, y: cur.y, z: cur.z + 0.5 },
                  gapWidth: gap,
                });
              }
            }
          }
        }
      }

      // 5. Đập khối tự nhiên mở đường ngang (dig_move) & đào bậc thang lên (dig_step_up)
      if (allowDig) {
        // 5a. Đào ngang tới (nx, cur.y, nz)
        if (isSolidBlock(nextFloor) && !isHazardBlock(nextFloor) && !isWaterBlock(nextFloor)) {
          const needDigFeet = !isPassableBlock(nextFeet);
          const needDigHead = !isPassableBlock(nextHead);
          if (needDigFeet || needDigHead) {
            const digList = [];
            let digCostSum = 0;
            let digOk = true;
            if (needDigFeet) {
              if (!isSafeNaturalDigBlock(bot, nextFeet, nx, cur.y, nz)) {
                digOk = false;
              } else {
                const c = estimateDigCost(nextFeet, toolCaps);
                if (!Number.isFinite(c)) digOk = false;
                else {
                  digCostSum += c;
                  digList.push({ x: nx, y: cur.y, z: nz });
                }
              }
            }
            if (digOk && needDigHead) {
              if (!isSafeNaturalDigBlock(bot, nextHead, nx, cur.y + 1, nz)) {
                digOk = false;
              } else {
                const c = estimateDigCost(nextHead, toolCaps);
                if (!Number.isFinite(c)) digOk = false;
                else {
                  digCostSum += c;
                  digList.push({ x: nx, y: cur.y + 1, z: nz });
                }
              }
            }
            if (digOk && digList.length > 0) {
              tryPushCandidate(cur, nx, cur.y, nz, 1.8 + digCostSum, cur.openSky, 'dig_move', {
                digBlocks: digList,
              });
            }
          }
        }

        // 5b. Đào bậc thang đi lên tới (nx, cur.y + 1, nz)
        if (isSolidBlock(nextFeet) && !isHazardBlock(nextFeet) && !isWaterBlock(nextFeet)) {
          const curHead2 = blockCached(cur.x, cur.y + 2, cur.z);
          const nextUpFeet = blockCached(nx, cur.y + 1, nz);
          const nextUpHead = blockCached(nx, cur.y + 2, nz);
          const need1 = !isPassableBlock(curHead2);
          const need2 = !isPassableBlock(nextUpFeet);
          const need3 = !isPassableBlock(nextUpHead);
          if (need1 || need2 || need3) {
            const checks = [
              { need: need1, blk: curHead2, x: cur.x, y: cur.y + 2, z: cur.z },
              { need: need2, blk: nextUpFeet, x: nx, y: cur.y + 1, z: nz },
              { need: need3, blk: nextUpHead, x: nx, y: cur.y + 2, z: nz },
            ];
            const digList = [];
            let digCostSum = 0;
            let digOk = true;
            for (let ci = 0; ci < checks.length; ci++) {
              const ch = checks[ci];
              if (!ch.need) continue;
              if (!isSafeNaturalDigBlock(bot, ch.blk, ch.x, ch.y, ch.z)) {
                digOk = false;
                break;
              }
              const c = estimateDigCost(ch.blk, toolCaps);
              if (!Number.isFinite(c)) {
                digOk = false;
                break;
              }
              digCostSum += c;
              digList.push({ x: ch.x, y: ch.y, z: ch.z });
            }
            if (digOk && digList.length > 0) {
              tryPushCandidate(cur, nx, cur.y + 1, nz, 2.2 + digCostSum, cur.openSky, 'dig_step_up', {
                digBlocks: digList,
              });
            }
          }
        }
      }

      // 6. Nhảy rơi có chủ đích bằng MLG xô nước / vật phẩm 0% sát thương (rơi 4..24 block xuống vách sâu)
      if (allowMlgDrop && isPassableBlock(nextFeet) && isPassableBlock(nextHead) && !isSolidBlock(nextFloor)) {
        let landY = null;
        let safeDrop = true;
        for (let drop = 1; drop <= 24; drop++) {
          const checkY = cur.y - drop;
          const b = blockCached(nx, checkY, nz);
          if (isHazardBlock(b)) {
            safeDrop = false;
            break;
          }
          if (isWaterBlock(b)) {
            landY = checkY;
            break;
          }
          if (isSolidBlock(b)) {
            landY = checkY + 1;
            break;
          }
        }
        if (safeDrop && landY !== null) {
          const dropHeight = cur.y - landY;
          if (dropHeight >= 4 && dropHeight <= 24) {
            const lFeet = blockCached(nx, landY, nz);
            const lHead = blockCached(nx, landY + 1, nz);
            if ((isPassableBlock(lFeet) || isWaterBlock(lFeet)) && isPassableBlock(lHead)) {
              const mlgCost = 2.6 + dropHeight * 0.12;
              tryPushCandidate(cur, nx, landY, nz, mlgCost, cur.openSky, 'mlg_drop', {
                dropHeight,
                ledgeFrom: { x: cur.x + 0.5, y: cur.y, z: cur.z + 0.5 },
              });
            }
          }
        }
      }
    }
  }

  const endNode = goalNode || (bestPartial !== startNode ? bestPartial : null);
  if (!endNode) {
    return { found: false, partial: false, reachedSky: false, waypoints: [], nodesExpanded, timedOut };
  }

  const raw = [];
  let cursor = endNode;
  while (cursor && cursor.parent) {
    const wp = {
      x: cursor.x + 0.5,
      y: cursor.y,
      z: cursor.z + 0.5,
      openSky: cursor.openSky,
      action: cursor.action || 'walk',
    };
    if (cursor.placePos) wp.placePos = cursor.placePos;
    if (cursor.digBlocks) wp.digBlocks = cursor.digBlocks;
    if (cursor.jumpFrom) wp.jumpFrom = cursor.jumpFrom;
    if (cursor.gapWidth) wp.gapWidth = cursor.gapWidth;
    if (cursor.dropHeight) wp.dropHeight = cursor.dropHeight;
    if (cursor.ledgeFrom) wp.ledgeFrom = cursor.ledgeFrom;
    if (cursor.doorPos) wp.doorPos = cursor.doorPos;
    if (cursor.ladderPos) wp.ladderPos = cursor.ladderPos;
    raw.push(wp);
    cursor = cursor.parent;
  }
  raw.reverse();

  const smoothed = smoothPath3D(
    bot,
    raw,
    startUnderSky && avoidCaves,
    probeCached,
    skyCached,
    blockCached,
    smoothLookAhead
  );

  // Chỉ thêm độ lệch nhỏ cho đốt đi bộ thường ở chế độ đi dạo tự nhiên
  const waypoints = humanJitter
    ? smoothed.map((pt, idx) => {
        if (idx === smoothed.length - 1 || !isPlainWalkWaypoint(pt)) return pt;
        return {
          ...pt,
          x: pt.x + (Math.random() - 0.5) * 0.2,
          z: pt.z + (Math.random() - 0.5) * 0.2,
        };
      })
    : smoothed;

  return {
    found: Boolean(goalNode),
    partial: !goalNode && waypoints.length > 0,
    reachedSky,
    waypoints,
    nodesExpanded,
    timedOut,
  };
}

/**
 * Chọn mục tiêu tuần tra thông minh trên mặt đất (cách 6–14 block):
 * ưu tiên bãi thoáng trời, mặt phẳng/dốc nhẹ, ít ghé gần đây và lượn vòng tự nhiên quanh homePos.
 */
function pickSmartSurfaceWaypoint(bot, pos, homePos, orbitSign, countRecentVisits) {
  const baseY = Math.floor(pos.y + 0.15);
  let best = null;

  for (let i = 0; i < 14; i++) {
    const baseAngle = (i * (Math.PI * 2)) / 14 + (Math.random() - 0.5) * 0.35;
    const dist = 6 + Math.random() * 8;
    const tx = Math.floor(pos.x - Math.sin(baseAngle) * dist);
    const tz = Math.floor(pos.z - Math.cos(baseAngle) * dist);

    // Dò cao độ mặt đất thực tế quanh baseY (-3 .. +4)
    let surfaceY = null;
    for (let dy = 4; dy >= -3; dy--) {
      const y = baseY + dy;
      const below = getBlockSafe(bot, tx, y - 1, tz);
      const feet = getBlockSafe(bot, tx, y, tz);
      const head = getBlockSafe(bot, tx, y + 1, tz);
      if (
        isSolidBlock(below) &&
        !isHazardBlock(below) &&
        !isWaterBlock(below) &&
        isPassableBlock(feet) &&
        isPassableBlock(head) &&
        !isTallObstacle(feet)
      ) {
        surfaceY = y;
        break;
      }
    }

    if (surfaceY === null) continue;
    if (!isOpenToSky(bot, tx, surfaceY, tz, 20)) continue;
    if (isCaveMouthTrap(bot, tx, surfaceY, tz)) continue;

    // Kiểm tra nhanh không nằm sát lava hoặc vực sâu
    let safeArea = true;
    const around = [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ];
    for (let k = 0; k < around.length; k++) {
      const nbCol = probeColumn3D(bot, tx + around[k][0], surfaceY, tz + around[k][1]);
      if (nbCol.kind === 'hazard' || nbCol.kind === 'deep_drop') {
        safeArea = false;
        break;
      }
    }
    if (!safeArea) continue;

    let score = 30 - Math.abs(surfaceY - baseY) * 4.5;

    // Ưu tiên điểm chưa ghé gần đây để đi vòng rộng tự nhiên
    const visits = typeof countRecentVisits === 'function' ? countRecentVisits(tx, tz) : 0;
    score -= visits * 16;

    // Giữ quỹ đạo lượn mềm quanh vị trí spawn (homePos)
    if (homePos) {
      const curDistHome = Math.hypot(homePos.x - pos.x, homePos.z - pos.z);
      const nextDistHome = Math.hypot(homePos.x - tx, homePos.z - tz);

      if (curDistHome > 22) {
        score += (curDistHome - nextDistHome) * 4.5;
      } else if (nextDistHome > 26) {
        score -= (nextDistHome - 24) * 5;
      } else if (curDistHome > 4) {
        const angleToHome = Math.atan2(-(homePos.x - pos.x), -(homePos.z - pos.z));
        const tangentYaw = normalizeAngle(angleToHome + orbitSign * (Math.PI / 2));
        const candYaw = Math.atan2(-(tx - pos.x), -(tz - pos.z));
        const diff = Math.abs(normalizeAngle(candYaw - tangentYaw));
        score += (Math.PI - diff) * 4;
      }
    }

    // Ưu tiên hướng gần góc nhìn hiện tại một chút để chuyển hướng mềm mại
    const candYaw = Math.atan2(-(tx - pos.x), -(tz - pos.z));
    const yawDiff = Math.abs(normalizeAngle(candYaw - bot.entity.yaw));
    score -= yawDiff * 3.5;

    score += (Math.random() - 0.5) * 6;

    if (!best || score > best.score) {
      best = { x: tx + 0.5, y: surfaceY, z: tz + 0.5, score };
    }
  }

  return best;
}

/**
 * Kiểm tra chi tiết vật cản trên đầu khi bot đang ở dưới nước:
 * - Quét đủ 4 góc hitbox (0.6x0.6) ở độ cao đỉnh đầu (y+1.82 và y+2.15) để bắt cả lỗi cạ mép trần/slab/cầu tàu!
 * - Quét thẳng cột nước lên trên (tối đa 18 block) để biết có thông thẳng lên mặt thoáng hay bị mái che chắn phía trên.
 */
function inspectUnderwaterCeiling(bot, pos) {
  if (!pos) {
    return {
      immediateCeiling: false,
      immediateCeilingBlock: null,
      overheadCeiling: false,
      overheadCeilingY: null,
      overheadCeilingBlock: null,
      surfaceAirY: null,
    };
  }

  const corners = [
    [0, 0],
    [0.31, 0.31],
    [-0.31, 0.31],
    [0.31, -0.31],
    [-0.31, -0.31],
  ];

  let immediateCeilingBlock = null;
  const checkHeights = [pos.y + 1.82, pos.y + 2.15];
  outerImmediate: for (let hi = 0; hi < checkHeights.length; hi++) {
    const cy = checkHeights[hi];
    for (let ci = 0; ci < corners.length; ci++) {
      const b = getBlockSafe(bot, pos.x + corners[ci][0], cy, pos.z + corners[ci][1]);
      if (b && !isPassableBlock(b) && !isWaterBlock(b)) {
        immediateCeilingBlock = b;
        break outerImmediate;
      }
    }
  }

  const bx = Math.floor(pos.x);
  const by = Math.floor(pos.y);
  const bz = Math.floor(pos.z);

  let surfaceAirY = null;
  let overheadCeilingY = null;
  let overheadCeilingBlock = null;

  for (let dy = 1; dy <= 18; dy++) {
    const b = getBlockSafe(bot, bx, by + dy, bz);
    if (!b) break;
    if (isWaterBlock(b)) continue;
    if (isPassableBlock(b) && !isHazardBlock(b)) {
      surfaceAirY = by + dy;
      break;
    }
    overheadCeilingY = by + dy;
    overheadCeilingBlock = b;
    break;
  }

  // Nếu cột tâm thông thoáng nhưng góc hitbox lại vướng ngay mái che -> vẫn coi là có vật cản trên đầu
  const immediateCeiling = Boolean(immediateCeilingBlock);
  const overheadCeiling = Boolean(immediateCeiling || overheadCeilingBlock);

  return {
    immediateCeiling,
    immediateCeilingBlock,
    overheadCeiling,
    overheadCeilingY: overheadCeilingY ?? (immediateCeilingBlock ? Math.floor(immediateCeilingBlock.position?.y ?? by + 2) : null),
    overheadCeilingBlock: immediateCeilingBlock || overheadCeilingBlock,
    surfaceAirY,
  };
}

/**
 * Tìm đường bơi 3D (BFS siêu nhẹ, tối đa 160 ô, có thể lặn xuống 1-2 block để chui qua mái/cầu tàu thấp)
 * dẫn tới cột nước thông thẳng lên mặt thoáng hoặc túi khí gần nhất.
 */
function findUnderwaterAirEscape(bot, pos, currentYaw, options = {}) {
  if (!pos) {
    return { found: false, targetYaw: currentYaw, needDive: false, needRise: false, distance: Infinity, goalPos: null };
  }

  const sx = Math.floor(pos.x);
  const sy = Math.floor(pos.y);
  const sz = Math.floor(pos.z);

  const maxRadius = Math.max(8, Math.min(20, Math.floor(options.maxRadius) || 10));
  const minY = sy - 2;
  const maxY = sy + 4;
  const maxVisited = Math.max(120, Math.min(520, Math.floor(options.maxVisited) || 160));

  const keyOf = (x, y, z) => `${x},${y},${z}`;
  const isSwimPassable = (b) => Boolean(b && (isWaterBlock(b) || (isPassableBlock(b) && !isHazardBlock(b))));
  const isBreathableAir = (b) => Boolean(b && !isWaterBlock(b) && isPassableBlock(b) && !isHazardBlock(b));

  const hasOpenSkyColumn = (x, y, z) => {
    for (let dy = 2; dy <= 16; dy++) {
      const ub = getBlockSafe(bot, x, y + dy, z);
      if (!ub) return false;
      if (isWaterBlock(ub)) continue;
      if (isBreathableAir(ub)) return true;
      return false;
    }
    return false;
  };

  // Kiểm tra ô (x, y, z) có đứng/bơi vừa thân bot 2 block không
  const canOccupy = (x, y, z) => {
    const f = getBlockSafe(bot, x, y, z);
    const h = getBlockSafe(bot, x, y + 1, z);
    return isSwimPassable(f) && isSwimPassable(h);
  };

  const visited = new Set();
  const parent = new Map();
  const queue = [];
  const startKey = keyOf(sx, sy, sz);
  visited.add(startKey);
  queue.push({ x: sx, y: sy, z: sz, dist: 0 });

  // Ưu tiên 4 hướng ngang trước, sau đó lên 1 ô và lặn xuống 1 ô (để chui qua mái/cầu tàu thấp!)
  const dirs = [
    [1, 0, 0],
    [-1, 0, 0],
    [0, 0, 1],
    [0, 0, -1],
    [0, 1, 0],
    [0, -1, 0],
  ];

  let goalNode = null;
  let headIdx = 0;

  while (headIdx < queue.length && visited.size < maxVisited) {
    const cur = queue[headIdx++];

    if (cur.dist > 0) {
      const headB = getBlockSafe(bot, cur.x, cur.y + 1, cur.z);
      if (isBreathableAir(headB) || hasOpenSkyColumn(cur.x, cur.y, cur.z)) {
        goalNode = cur;
        break;
      }
    }

    for (let i = 0; i < dirs.length; i++) {
      const nx = cur.x + dirs[i][0];
      const ny = cur.y + dirs[i][1];
      const nz = cur.z + dirs[i][2];

      if (Math.abs(nx - sx) > maxRadius || Math.abs(nz - sz) > maxRadius) continue;
      if (ny < minY || ny > maxY) continue;

      const nk = keyOf(nx, ny, nz);
      if (visited.has(nk)) continue;
      if (!canOccupy(nx, ny, nz)) continue;

      visited.add(nk);
      parent.set(nk, cur);
      queue.push({ x: nx, y: ny, z: nz, dist: cur.dist + 1 });
    }
  }

  if (!goalNode) {
    return { found: false, targetYaw: currentYaw, needDive: false, needRise: false, distance: Infinity, goalPos: null };
  }

  // Truy ngược đường đi lấy bước kế tiếp (hoặc bước thứ 2 nếu cùng độ cao để bơi chéo mượt hơn)
  const path = [];
  let node = goalNode;
  while (node && !(node.x === sx && node.y === sy && node.z === sz)) {
    path.push(node);
    node = parent.get(keyOf(node.x, node.y, node.z)) || null;
  }
  path.reverse();

  const step1 = path[0] || goalNode;
  const step2 = path.length >= 2 && path[1].y === step1.y ? path[1] : step1;
  const aimX = step2.x + 0.5;
  const aimZ = step2.z + 0.5;
  const dx = aimX - pos.x;
  const dz = aimZ - pos.z;
  const targetYaw = Math.hypot(dx, dz) > 0.08 ? Math.atan2(-dx, -dz) : currentYaw;

  return {
    found: true,
    targetYaw,
    needDive: step1.y < sy,
    needRise: step1.y > sy,
    distance: goalNode.dist,
    goalPos: { x: goalNode.x, y: goalNode.y, z: goalNode.z },
  };
}

/**
 * Quét 12 hướng tới 10 block khi ở dưới nước (kể cả nước sâu hoặc kẹt dưới mái vòm/hang ngầm)
 * để tìm hướng thoát mái che lên mặt nước hoặc bờ cạn thoáng trời gần nhất.
 */
function findBestShoreDirection(bot, pos, currentYaw, options = {}) {
  let bestYaw = currentYaw;
  let bestScore = -9999;
  const by = Math.floor(pos.y);
  const scanDist = Math.max(10, Math.min(28, Math.floor(options.scanDist) || 16));
  const angleStepDeg = options.angleStepDeg ? Math.max(15, Math.min(45, Number(options.angleStepDeg))) : scanDist >= 24 ? 22.5 : 30;

  // Kiểm tra đầy đủ cả 4 góc hitbox & cột nước trên đầu
  const ceilInfo = inspectUnderwaterCeiling(bot, pos);
  const surfaceAirY = ceilInfo.surfaceAirY;
  const ceilingBlocked = ceilInfo.overheadCeiling;

  // Khi có mái che trên đầu: ưu tiên dùng tìm đường 3D BFS để lách góc hoặc lặn luồn qua mái thấp!
  if (ceilingBlocked) {
    const bfsEscape = findUnderwaterAirEscape(bot, pos, currentYaw, {
      maxRadius: options.maxEscapeRadius || 10,
      maxVisited: options.maxEscapeVisited || 160,
    });
    if (bfsEscape.found) {
      return bfsEscape.targetYaw;
    }
  }

  // Nếu đang chìm sâu trong hồ/biển: quét bờ ở độ cao mặt nước (surfaceAirY - 1), không quét đáy hồ!
  const scanY = surfaceAirY !== null ? surfaceAirY - 1 : by;

  for (let deg = 0; deg < 360; deg += angleStepDeg) {
    const yaw = normalizeAngle((deg * Math.PI) / 180);
    const fx = -Math.sin(yaw);
    const fz = -Math.cos(yaw);
    let score = -Math.abs(normalizeAngle(yaw - currentYaw)) * 2.5;

    for (let d = 1; d <= scanDist; d++) {
      const tx = pos.x + fx * d;
      const tz = pos.z + fz * d;

      // Nếu đang bị mái che đè trên đầu dưới nước (dự phòng khi BFS vượt tầm): ưu tiên hướng có khoảng trống/cột nước mở
      if (ceilingBlocked) {
        const curFeet = getBlockSafe(bot, tx, by, tz);
        const curHead = getBlockSafe(bot, tx, by + 1, tz);
        const duckFeet = getBlockSafe(bot, tx, by - 1, tz);
        if (isHazardBlock(curFeet) || isHazardBlock(curHead)) {
          score -= 220;
          break;
        }
        const canStraight =
          (isWaterBlock(curFeet) || isPassableBlock(curFeet)) &&
          (isWaterBlock(curHead) || isPassableBlock(curHead));
        const canDuck =
          (isWaterBlock(duckFeet) || isPassableBlock(duckFeet)) &&
          (isWaterBlock(curFeet) || isPassableBlock(curFeet));
        if (!canStraight && !canDuck) {
          score -= 60;
          break;
        }
        let colHasAirAbove = false;
        for (let up = 2; up <= 16; up++) {
          const ub = getBlockSafe(bot, tx, by + up, tz);
          if (!ub) break;
          if (isWaterBlock(ub)) continue;
          if (isPassableBlock(ub) && !isHazardBlock(ub)) {
            colHasAirAbove = true;
          }
          break;
        }
        if (colHasAirAbove) {
          score += 140 - d * 6;
          break;
        }
        score += canStraight ? 10 : 5;
        continue;
      }

      const feet = getBlockSafe(bot, tx, scanY, tz);
      const head = getBlockSafe(bot, tx, scanY + 1, tz);
      const above = getBlockSafe(bot, tx, scanY + 2, tz);
      const above2 = getBlockSafe(bot, tx, scanY + 3, tz);

      if (isHazardBlock(feet) || isHazardBlock(head)) {
        score -= 220;
        break;
      }
      // Bờ đất bằng mặt nước (ưu tiên mạnh bờ thoáng trời)
      if (isSolidBlock(feet) && isPassableBlock(head) && isPassableBlock(above)) {
        const skyBonus = isOpenToSky(bot, tx, scanY + 1, tz, 18) ? 45 : -20;
        score += 145 - d * 4 + skyBonus;
        break;
      }
      // Bờ đất cao hơn mặt nước 1 ô (nhảy từ mặt nước lên được ngay — dạng bờ sông/hồ phổ biến nhất!)
      if (isSolidBlock(head) && isPassableBlock(above) && isPassableBlock(above2)) {
        const skyBonus = isOpenToSky(bot, tx, scanY + 2, tz, 18) ? 45 : -20;
        score += 130 - d * 4 + skyBonus;
        break;
      }
      // Vách tường cao từ 2 ô trở lên chắn bờ
      if (isSolidBlock(head) && isSolidBlock(above)) {
        score -= 45;
        break;
      }
      if (!isWaterBlock(feet) && isPassableBlock(feet)) {
        score += 18;
      }
    }

    if (score > bestScore) {
      bestScore = score;
      bestYaw = yaw;
    }
  }

  return bestYaw;
}

/**
 * Chọn thứ tự 4 hướng trục chính tối ưu nhất khi buộc phải đập khối tạo bậc thang 3D:
 * ưu tiên hướng có khối mềm (đất/cát/sỏi), lớp mái mỏng hơn/gần trời sáng và gần hướng mong muốn.
 */
function rankSmartCarveDirections(bot, pos, preferredYaw, homePos) {
  const bx = Math.floor(pos.x);
  const by = Math.floor(pos.y + 0.15);
  const bz = Math.floor(pos.z);

  const cardinals = [
    { dx: 0, dz: -1, yaw: 0 },
    { dx: 0, dz: 1, yaw: Math.PI },
    { dx: -1, dz: 0, yaw: Math.PI / 2 },
    { dx: 1, dz: 0, yaw: -Math.PI / 2 },
  ];

  const homeYaw = homePos
    ? Math.atan2(-(homePos.x - pos.x), -(homePos.z - pos.z))
    : preferredYaw;

  return cardinals
    .map((dir) => {
      const nx = bx + dir.dx;
      const nz = bz + dir.dz;
      const frontMid = getBlockSafe(bot, nx, by + 1, nz);
      const frontHigh = getBlockSafe(bot, nx, by + 2, nz);

      let score = -Math.abs(normalizeAngle(dir.yaw - preferredYaw)) * 12;
      score -= Math.abs(normalizeAngle(dir.yaw - homeYaw)) * 5;

      // Ưu tiên khối mềm (đất/cát/sỏi) vì đào cực nhanh ngay cả bằng tay không
      if (isSoftDigBlock(frontMid)) score += 16;
      if (isSoftDigBlock(frontHigh)) score += 12;

      // Ưu tiên hướng có mái hang mỏng hơn hoặc sớm gặp trời sáng sau 2-3 bước
      const roofAhead = estimateRoofThickness(bot, bx + dir.dx * 2, by + 2, bz + dir.dz * 2, 16);
      score -= roofAhead * 2.5;
      if (isOpenToSky(bot, bx + dir.dx * 2, by + 1, bz + dir.dz * 2, 18)) {
        score += 35;
      }

      return { ...dir, score };
    })
    .sort((a, b) => b.score - a.score);
}

module.exports = {
  normalizeAngle,
  getBlockSafe,
  getBlockFast,
  isHazardBlock,
  isWaterBlock,
  isFoliageBlock,
  isPartialHeightSolid,
  isClimbableBlock,
  isOpenGateOrDoor,
  isHandOpenableDoorOrGate,
  isTallObstacle,
  isPassableBlock,
  isSolidBlock,
  isOpenToSky,
  probeDropDepth,
  clearVerticalScanCache,
  getVerticalScanStats,
  isCaveMouthTrap,
  isSafeToDigTerrain,
  isSafeNaturalDigBlock,
  estimateDigCost,
  hasFluidOrHazardAdjacent,
  probeColumn3D,
  canStepBetween,
  isDirectionSafeStep,
  checkDirectGroundPath,
  isWaypointReached,
  evaluateStepUpSteering,
  findPath3D,
  smoothPath3D,
  pickSmartSurfaceWaypoint,
  inspectUnderwaterCeiling,
  findUnderwaterAirEscape,
  findBestShoreDirection,
  rankSmartCarveDirections,
};
