'use strict';

const pChunk = require('prismarine-chunk');
const pReg = require('prismarine-registry');
const Vec3 = require('vec3');

const NON_SOLID_EXACT = new Set([
  'air', 'cave_air', 'void_air',
  'water', 'flowing_water', 'lava', 'flowing_lava', 'bubble_column',
  'grass', 'short_grass', 'tall_grass', 'fern', 'large_fern',
  'dead_bush', 'seagrass', 'tall_seagrass', 'kelp', 'kelp_plant',
  'torch', 'wall_torch', 'soul_torch', 'soul_wall_torch', 'redstone_torch', 'redstone_wall_torch',
  'snow', 'sugar_cane', 'vine', 'glow_lichen', 'cobweb', 'fire', 'soul_fire',
  'rail', 'powered_rail', 'detector_rail', 'activator_rail',
  'redstone_wire', 'lever', 'tripwire', 'tripwire_hook',
  'dandelion', 'poppy', 'blue_orchid', 'allium', 'azure_bluet',
  'oxeye_daisy', 'cornflower', 'lily_of_the_valley', 'wither_rose',
  'sunflower', 'lilac', 'rose_bush', 'peony', 'pink_petals',
  'brown_mushroom', 'red_mushroom', 'crimson_fungus', 'warped_fungus',
  'wheat', 'carrots', 'potatoes', 'beetroots', 'nether_wart',
  'sweet_berry_bush', 'lily_pad', 'moss_carpet', 'sculk_vein',
]);

const HAZARD_NAMES = new Set([
  'lava', 'flowing_lava', 'fire', 'soul_fire', 'magma_block',
  'cactus', 'sweet_berry_bush', 'wither_rose', 'campfire', 'soul_campfire',
  'powder_snow', 'pointed_dripstone',
]);

const POI_KEYWORDS = [
  'chest', 'barrel', 'furnace', 'smoker', 'crafting_table',
  'bed', 'anvil', 'enchanting_table', 'torch', 'lantern', 'shulker',
];

function classifyBlockRecord(rawBlock) {
  if (!rawBlock) {
    return {
      name: 'air',
      isAir: true,
      isWater: false,
      isLava: false,
      isHazard: false,
      isSolid: false,
      isPassable: true,
      isPoi: false,
    };
  }
  const name = String(rawBlock.name || 'air');
  const isAir = name === 'air' || name === 'cave_air' || name === 'void_air';
  const isWater = name === 'water' || name === 'flowing_water' || name === 'bubble_column';
  const isLava = name === 'lava' || name === 'flowing_lava';
  const isHazard = isLava || HAZARD_NAMES.has(name);
  const isOpenable =
    name.includes('sign') ||
    name.includes('carpet') ||
    name.includes('button') ||
    name.includes('pressure_plate') ||
    name.includes('sapling') ||
    name.includes('tulip') ||
    name.includes('coral') ||
    name.includes('banner') ||
    name.includes('candle');
  const boundingBox = rawBlock.boundingBox;
  const isSolid =
    !isAir &&
    !isWater &&
    !isLava &&
    !NON_SOLID_EXACT.has(name) &&
    !isOpenable &&
    (boundingBox === undefined || boundingBox === 'block');
  const isPassable = !isSolid;
  let isPoi = false;
  for (let i = 0; i < POI_KEYWORDS.length; i++) {
    if (name.includes(POI_KEYWORDS[i])) {
      isPoi = true;
      break;
    }
  }
  return { name, isAir, isWater, isLava, isHazard, isSolid, isPassable, isPoi };
}

function chunkKey(cx, cz) {
  return `${cx},${cz}`;
}

/**
 * Kho lưu chunk cột siêu gọn cho lõi CoreZero v2 (KHÔNG dùng Mineflayer / prismarine-world):
 * - Bỏ hoàn toàn ánh sáng (skyLight/blockLight), blockEntities, heightmaps và giải phóng mảng biome ngay sau khi đọc.
 * - Tự động loại bỏ chunk nằm ngoài bán kính `maxRadius` khi bot di chuyển để RAM luôn phẳng.
 * - Tra cứu block không cấp phát bộ nhớ (dùng 1 Vec3 tái sử dụng + bộ đệm đặc tính theo stateId).
 */
function createLeanWorld(version, options = {}) {
  const registry = pReg(version);
  const ChunkColumn = pChunk(registry);
  const maxRadius = Math.max(2, Math.min(8, Number(options.maxRadius) || 6));
  const minY = Number.isInteger(options.minY) ? options.minY : -64;
  const worldHeight = Number.isInteger(options.worldHeight) ? options.worldHeight : 384;

  const columns = new Map();
  const traitCache = new Array(32768);
  const scratchVec = new Vec3(0, 0, 0);
  const AIR_TRAIT = classifyBlockRecord(null);

  let currentMinY = minY;
  let currentWorldHeight = worldHeight;
  let chunksLoadedTotal = 0;
  let chunksEvictedTotal = 0;
  let chunksFailedTotal = 0;
  let blockChangesApplied = 0;

  function setDimensionBounds(nextMinY, nextHeight) {
    if (Number.isInteger(nextMinY) && Number.isInteger(nextHeight) && nextHeight > 0) {
      currentMinY = nextMinY;
      currentWorldHeight = nextHeight;
    }
  }

  function clear() {
    columns.clear();
  }

  function getTraitByStateId(stateId) {
    if (!Number.isInteger(stateId) || stateId <= 0) return AIR_TRAIT;
    let cached = traitCache[stateId];
    if (cached) return cached;
    const raw = registry.blocksByStateId ? registry.blocksByStateId[stateId] : null;
    cached = classifyBlockRecord(raw);
    traitCache[stateId] = cached;
    return cached;
  }

  function loadChunkPacket(packet) {
    if (!packet || !packet.chunkData || !Buffer.isBuffer(packet.chunkData)) return false;
    const cx = packet.x;
    const cz = packet.z;
    if (!Number.isInteger(cx) || !Number.isInteger(cz)) return false;
    try {
      const col = new ChunkColumn({ minY: currentMinY, worldHeight: currentWorldHeight });
      col.load(packet.chunkData);
      // Bỏ mảng biome sau khi giải mã xong để giảm bộ nhớ nền (chỉ giữ mảng block sections)
      if (Array.isArray(col.biomes)) {
        col.biomes = [];
      }
      columns.set(chunkKey(cx, cz), { cx, cz, col });
      chunksLoadedTotal += 1;
      // Giải phóng tham chiếu mảng nặng trong packet ngay sau khi đọc
      packet.skyLight = null;
      packet.blockLight = null;
      packet.blockEntities = null;
      packet.heightmaps = null;
      return true;
    } catch {
      chunksFailedTotal += 1;
      return false;
    }
  }

  function unloadChunk(cx, cz) {
    if (columns.delete(chunkKey(cx, cz))) {
      chunksEvictedTotal += 1;
    }
  }

  function evictFarChunks(centerX, centerZ) {
    const ccx = Math.floor(centerX) >> 4;
    const ccz = Math.floor(centerZ) >> 4;
    let removed = 0;
    for (const [k, entry] of columns.entries()) {
      if (Math.abs(entry.cx - ccx) > maxRadius || Math.abs(entry.cz - ccz) > maxRadius) {
        columns.delete(k);
        chunksEvictedTotal += 1;
        removed += 1;
      }
    }
    return removed;
  }

  function setBlockStateIdAt(wx, wy, wz, stateId) {
    if (wy < currentMinY || wy >= currentMinY + currentWorldHeight) return false;
    const cx = wx >> 4;
    const cz = wz >> 4;
    const entry = columns.get(chunkKey(cx, cz));
    if (!entry) return false;
    try {
      scratchVec.set(wx & 15, wy, wz & 15);
      entry.col.setBlockStateId(scratchVec, stateId);
      blockChangesApplied += 1;
      return true;
    } catch {
      return false;
    }
  }

  function applyBlockChangePacket(packet) {
    if (!packet || !packet.location) return;
    const loc = packet.location;
    setBlockStateIdAt(loc.x | 0, loc.y | 0, loc.z | 0, packet.type | 0);
  }

  function applyMultiBlockChangePacket(packet) {
    if (!packet || !packet.chunkCoordinates || !Array.isArray(packet.records)) return;
    const baseX = (packet.chunkCoordinates.x | 0) << 4;
    const baseY = (packet.chunkCoordinates.y | 0) << 4;
    const baseZ = (packet.chunkCoordinates.z | 0) << 4;
    for (let i = 0; i < packet.records.length; i++) {
      const rec = BigInt(packet.records[i]);
      const localY = Number(rec & 0xfn);
      const localZ = Number((rec >> 4n) & 0xfn);
      const localX = Number((rec >> 8n) & 0xfn);
      const stateId = Number(rec >> 12n);
      setBlockStateIdAt(baseX + localX, baseY + localY, baseZ + localZ, stateId);
    }
  }

  function hasChunkAt(wx, wz) {
    return columns.has(chunkKey(Math.floor(wx) >> 4, Math.floor(wz) >> 4));
  }

  function getBlockTrait(wx, wy, wz) {
    const ix = Math.floor(wx);
    const iy = Math.floor(wy);
    const iz = Math.floor(wz);
    if (iy < currentMinY || iy >= currentMinY + currentWorldHeight) return null;
    const entry = columns.get(chunkKey(ix >> 4, iz >> 4));
    if (!entry) return null;
    try {
      scratchVec.set(ix & 15, iy, iz & 15);
      const stateId = entry.col.getBlockStateId(scratchVec);
      return getTraitByStateId(stateId);
    } catch {
      return null;
    }
  }

  function isSolidAt(wx, wy, wz) {
    const t = getBlockTrait(wx, wy, wz);
    return Boolean(t && t.isSolid);
  }

  function isPassableAt(wx, wy, wz) {
    const t = getBlockTrait(wx, wy, wz);
    return t ? t.isPassable : false;
  }

  function isHazardAt(wx, wy, wz) {
    const t = getBlockTrait(wx, wy, wz);
    return Boolean(t && t.isHazard);
  }

  function isWaterAt(wx, wy, wz) {
    const t = getBlockTrait(wx, wy, wz);
    return Boolean(t && t.isWater);
  }

  /**
   * Kiểm tra mặt đế thật của người chơi (hộp 0.58 x 0.58, bán kính ±0.29):
   * Chỉ cần ÍT NHẤT 1 góc chạm block đặc ở tầng checkY là người chơi vẫn đứng trên bậc đó,
   * tránh tụt Y xuyên góc block khiến server kéo lùi (rubberband).
   */
  function hasFootprintSupport(wx, checkY, wz, halfW = 0.29) {
    return (
      isSolidAt(wx, checkY, wz) ||
      isSolidAt(wx - halfW, checkY, wz - halfW) ||
      isSolidAt(wx + halfW, checkY, wz - halfW) ||
      isSolidAt(wx - halfW, checkY, wz + halfW) ||
      isSolidAt(wx + halfW, checkY, wz + halfW)
    );
  }

  /**
   * Kiểm tra 4 góc hộp người chơi không bị cấn tường ở cả tầng chân và đầu.
   */
  function hasFootprintHeadroom(wx, feetY, wz, halfW = 0.29) {
    const y0 = feetY + 0.05;
    const y1 = feetY + 1.05;
    const y2 = feetY + 1.72;
    const xs = [wx - halfW, wx + halfW];
    const zs = [wz - halfW, wz + halfW];
    for (let i = 0; i < 2; i++) {
      for (let j = 0; j < 2; j++) {
        if (!isPassableAt(xs[i], y0, zs[j])) return false;
        if (!isPassableAt(xs[i], y1, zs[j])) return false;
        if (!isPassableAt(xs[i], y2, zs[j])) return false;
      }
    }
    return true;
  }

  /**
   * Dò mặt đất an toàn gần độ cao refY (ưu tiên đứng được, có 2 ô thoáng trên đầu).
   */
  function findStandableY(wx, wz, refY, maxDelta = 2) {
    const base = Math.floor(refY);
    for (let d = 0; d <= maxDelta; d++) {
      const checks = d === 0 ? [0] : [d, -d];
      for (let i = 0; i < checks.length; i++) {
        const y = base + checks[i];
        const ground = getBlockTrait(wx, y - 1, wz);
        const feet = getBlockTrait(wx, y, wz);
        const head = getBlockTrait(wx, y + 1, wz);
        if (!ground || !feet || !head) continue;
        if (ground.isSolid && !ground.isHazard && feet.isPassable && !feet.isHazard && head.isPassable && !head.isHazard) {
          return y;
        }
      }
    }
    return null;
  }

  function isOpenToSky(wx, wy, wz, maxCheck = 16) {
    const startY = Math.floor(wy) + 2;
    for (let i = 0; i < maxCheck; i++) {
      const t = getBlockTrait(wx, startY + i, wz);
      if (t && t.isSolid) return false;
    }
    return true;
  }

  function probeColumn(wx, baseY, wz) {
    const bBelow3 = getBlockTrait(wx, baseY - 3, wz);
    const bBelow2 = getBlockTrait(wx, baseY - 2, wz);
    const bBelow1 = getBlockTrait(wx, baseY - 1, wz);
    const bFeet = getBlockTrait(wx, baseY, wz);
    const bHead = getBlockTrait(wx, baseY + 1, wz);
    const bAbove = getBlockTrait(wx, baseY + 2, wz);

    if (!bBelow1 && !bFeet && !bHead) {
      return { kind: 'unloaded', nextY: baseY };
    }
    if (
      (bBelow2 && bBelow2.isHazard) ||
      (bBelow1 && bBelow1.isHazard) ||
      (bFeet && bFeet.isHazard) ||
      (bHead && bHead.isHazard)
    ) {
      return { kind: 'hazard', nextY: baseY };
    }
    if ((bFeet && bFeet.isWater) || (bHead && bHead.isWater)) {
      return { kind: 'water', nextY: baseY };
    }
    if (bHead && bHead.isSolid) {
      return { kind: 'blocked', nextY: baseY };
    }
    if (bFeet && bFeet.isSolid) {
      if (bHead && bHead.isPassable && bAbove && bAbove.isPassable && !bAbove.isHazard) {
        return { kind: 'step_up', nextY: baseY + 1 };
      }
      return { kind: 'blocked', nextY: baseY };
    }
    if (bBelow1 && bBelow1.isWater) {
      return { kind: 'water', nextY: baseY - 1 };
    }
    if (bBelow1 && bBelow1.isSolid) {
      return { kind: 'flat', nextY: baseY };
    }
    if (bBelow1 && bBelow1.isPassable && bBelow2 && bBelow2.isSolid && !bBelow2.isWater) {
      return { kind: 'step_down', nextY: baseY - 1 };
    }
    if (
      bBelow1 && bBelow1.isPassable &&
      bBelow2 && bBelow2.isPassable &&
      bBelow3 && bBelow3.isSolid &&
      !bBelow3.isWater && !bBelow3.isHazard
    ) {
      return { kind: 'step_down', nextY: baseY - 2 };
    }
    return { kind: 'deep_drop', nextY: baseY };
  }

  let cachedGridStr = '';
  let cachedGridCx = null;
  let cachedGridCy = null;
  let cachedGridCz = null;
  let cachedGridRadius = 0;
  let cachedGridAt = 0;

  function sampleTerrainGrid(centerX, centerY, centerZ, radius = 12) {
    const cx = Math.floor(centerX);
    const cy = Math.floor(centerY + 0.15);
    const cz = Math.floor(centerZ);
    const r = Math.max(4, Math.min(20, Math.floor(radius)));
    const now = Date.now();

    if (
      cachedGridStr &&
      cachedGridCx === cx &&
      cachedGridCy === cy &&
      cachedGridCz === cz &&
      cachedGridRadius === r &&
      now - cachedGridAt < 4000
    ) {
      return { cx, cz, radius: r, cells: cachedGridStr };
    }

    const chars = [];
    for (let dz = -r; dz <= r; dz++) {
      for (let dx = -r; dx <= r; dx++) {
        const wx = cx + dx;
        const wz = cz + dz;
        const feet = getBlockTrait(wx, cy, wz);
        const head = getBlockTrait(wx, cy + 1, wz);

        if ((feet && feet.isPoi) || (head && head.isPoi)) {
          chars.push('p');
          continue;
        }

        const col = probeColumn(wx, cy, wz);
        if (col.kind === 'unloaded') {
          chars.push(' ');
        } else if (col.kind === 'hazard') {
          chars.push('!');
        } else if (col.kind === 'water') {
          chars.push('~');
        } else if (col.kind === 'deep_drop') {
          chars.push('v');
        } else if (col.kind === 'blocked') {
          chars.push('^');
        } else if (!isOpenToSky(wx, col.nextY, wz, 14)) {
          chars.push('c');
        } else if (col.kind === 'step_up') {
          chars.push('+');
        } else if (col.kind === 'step_down') {
          chars.push('-');
        } else {
          chars.push('.');
        }
      }
    }

    cachedGridStr = chars.join('');
    cachedGridCx = cx;
    cachedGridCy = cy;
    cachedGridCz = cz;
    cachedGridRadius = r;
    cachedGridAt = now;
    return { cx, cz, radius: r, cells: cachedGridStr };
  }

  function summarizeArea(centerX, centerY, centerZ) {
    const counts = new Map();
    let skyOpen = 0;
    let totalSamples = 0;
    const cx = Math.floor(centerX);
    const cy = Math.floor(centerY);
    const cz = Math.floor(centerZ);
    for (let dz = -3; dz <= 3; dz += 2) {
      for (let dx = -3; dx <= 3; dx += 2) {
        const wx = cx + dx;
        const wz = cz + dz;
        const ground = getBlockTrait(wx, cy - 1, wz);
        if (ground && ground.name && ground.name !== 'air') {
          counts.set(ground.name, (counts.get(ground.name) || 0) + 1);
        }
        if (isOpenToSky(wx, cy, wz, 14)) skyOpen += 1;
        totalSamples += 1;
      }
    }
    let dominantMaterial = 'air';
    let bestCount = 0;
    for (const [mat, cnt] of counts.entries()) {
      if (cnt > bestCount) {
        bestCount = cnt;
        dominantMaterial = mat;
      }
    }
    const skyPct = totalSamples > 0 ? Math.round((skyOpen / totalSamples) * 100) : 0;
    let kind = 'open_ground';
    let label = 'Mặt đất thoáng';
    if (dominantMaterial.includes('grass')) {
      kind = 'meadow';
      label = 'Đồng cỏ thoáng';
    } else if (dominantMaterial.includes('stone') || dominantMaterial.includes('deepslate')) {
      kind = 'rock';
      label = 'Bãi đá / sườn núi đá';
    } else if (dominantMaterial.includes('sand')) {
      kind = 'sand';
      label = 'Bãi cát';
    } else if (dominantMaterial.includes('leaves') || dominantMaterial.includes('log')) {
      kind = 'forest';
      label = 'Rừng cây';
    } else if (dominantMaterial.includes('water')) {
      kind = 'water';
      label = 'Vùng nước';
    } else if (skyPct < 30) {
      kind = 'cave';
      label = 'Khu kín / hang';
    }
    return { kind, label, dominantMaterial, skyPct, dwellScore: 0 };
  }

  function getStats() {
    return {
      loadedChunks: columns.size,
      chunksLoadedTotal,
      chunksEvictedTotal,
      chunksFailedTotal,
      blockChangesApplied,
      maxRadius,
    };
  }

  return {
    registry,
    setDimensionBounds,
    clear,
    loadChunkPacket,
    unloadChunk,
    evictFarChunks,
    applyBlockChangePacket,
    applyMultiBlockChangePacket,
    hasChunkAt,
    getBlockTrait,
    isSolidAt,
    isPassableAt,
    isHazardAt,
    isWaterAt,
    hasFootprintSupport,
    hasFootprintHeadroom,
    findStandableY,
    isOpenToSky,
    sampleTerrainGrid,
    summarizeArea,
    getStats,
  };
}

module.exports = {
  createLeanWorld,
  classifyBlockRecord,
};
