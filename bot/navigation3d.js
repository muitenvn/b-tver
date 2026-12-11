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

const UNSAFE_OR_PROTECTED_DIG_KEYWORDS = [
  'bedrock',
  'obsidian',
  'crying_obsidian',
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
];

function normalizeAngle(angle) {
  let a = angle;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function getBlockSafe(bot, x, y, z) {
  try {
    return bot.blockAt(new Vec3(Math.floor(x), Math.floor(y), Math.floor(z)));
  } catch {
    return null;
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
  if (isOpenGateOrDoor(block)) return true;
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
  if (isWaterBlock(block) || isHazardBlock(block) || isOpenGateOrDoor(block)) return false;
  if (isPassableBlock(block)) return false;
  return block.boundingBox === 'block' || isPartialHeightSolid(block);
}

/**
 * Quét tia dọc lên trời (mặc định 22 block, bỏ qua lá cây/tuyết mỏng)
 * để phân biệt chính xác mặt đất thoáng trời và hang động/mái đá che kín.
 */
function isOpenToSky(bot, x, baseY, z, maxCheck = 22) {
  const bx = Math.floor(x);
  const by = Math.floor(baseY);
  const bz = Math.floor(z);
  for (let dy = 2; dy <= maxCheck; dy++) {
    const b = getBlockSafe(bot, bx, by + dy, bz);
    if (!b) continue;
    if (isPassableBlock(b) || isFoliageBlock(b) || isWaterBlock(b)) continue;
    if (isSolidBlock(b)) {
      return false;
    }
  }
  return true;
}

/**
 * Đếm độ dày lớp mái che phía trên (dùng để chọn hướng đào thoát hang mỏng nhất).
 */
function estimateRoofThickness(bot, x, baseY, z, maxCheck = 18) {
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
  if (!isOpenToSky(bot, bx, by, bz, 18)) return true;
  // Kiểm tra 4 ô kề ở tầng đầu/trên: nếu 2+ phía bị mái đá che kín thì rất dễ là cửa hang
  const dirs = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ];
  let coveredNeighbors = 0;
  for (let i = 0; i < dirs.length; i++) {
    if (!isOpenToSky(bot, bx + dirs[i][0], by, bz + dirs[i][1], 14)) {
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
function probeColumn3D(bot, x, baseY, z) {
  const bx = Math.floor(x);
  const by = Math.floor(baseY);
  const bz = Math.floor(z);

  const bBelow3 = getBlockSafe(bot, bx, by - 3, bz);
  const bBelow2 = getBlockSafe(bot, bx, by - 2, bz);
  const bBelow1 = getBlockSafe(bot, bx, by - 1, bz);
  const bFeet = getBlockSafe(bot, bx, by, bz);
  const bHead = getBlockSafe(bot, bx, by + 1, bz);
  const bAbove = getBlockSafe(bot, bx, by + 2, bz);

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
    const selfHeadroom = getBlockSafe(bot, fromX, fromY + 2, fromZ);
    if (!isPassableBlock(selfHeadroom)) {
      return { ok: false, kind: 'blocked', nextY: fromY, cost: Infinity, openSky: false };
    }
  }

  // Chống kẹt góc khi đi chéo: cả 2 ô kề góc phải thông thoáng và không chứa nguy hiểm
  if (isDiag) {
    const checkY = Math.max(fromY, col.nextY);
    const side1Feet = getBlockSafe(bot, fromX + dx, checkY, fromZ);
    const side1Head = getBlockSafe(bot, fromX + dx, checkY + 1, fromZ);
    const side2Feet = getBlockSafe(bot, fromX, checkY, fromZ + dz);
    const side2Head = getBlockSafe(bot, fromX, checkY + 1, fromZ + dz);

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
    const leftCheck = getBlockSafe(bot, toX + 1, col.nextY - 1, toZ);
    const rightCheck = getBlockSafe(bot, toX - 1, col.nextY - 1, toZ);
    const fwdCheck = getBlockSafe(bot, toX, col.nextY - 1, toZ + 1);
    const backCheck = getBlockSafe(bot, toX, col.nextY - 1, toZ - 1);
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

  const openSky = isOpenToSky(bot, tx, col.nextY, tz, 18);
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

/**
 * Kiểm tra đường thẳng nối giữa 2 điểm trên mặt phẳng có an toàn để cắt góc (String Pulling) không.
 */
function hasSafeStraightWalk(bot, p1, p2, requireOpenSky, probeFn = probeColumn3D, skyFn = isOpenToSky) {
  const dx = p2.x - p1.x;
  const dz = p2.z - p1.z;
  const dist = Math.hypot(dx, dz);
  if (dist < 0.8 || dist > 8.2) return false;
  if (Math.abs(p2.y - p1.y) > 1) return false;

  const steps = Math.ceil(dist / 0.6);
  let simY = Math.floor(p1.y);

  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const sx = p1.x + dx * t;
    const sz = p1.z + dz * t;
    const col = probeFn(bot, Math.floor(sx), simY, Math.floor(sz));
    if (
      col.kind === 'hazard' ||
      col.kind === 'blocked' ||
      col.kind === 'deep_drop' ||
      col.kind === 'water'
    ) {
      return false;
    }
    if (col.kind === 'step_up') {
      const prevX = p1.x + dx * ((i - 1) / steps);
      const prevZ = p1.z + dz * ((i - 1) / steps);
      if (!isPassableBlock(getBlockSafe(bot, prevX, simY + 2, prevZ))) {
        return false;
      }
    }
    if (requireOpenSky && !skyFn(bot, Math.floor(sx), col.nextY, Math.floor(sz), 18)) {
      return false;
    }
    simY = col.nextY;
  }

  return Math.abs(simY - Math.floor(p2.y)) <= 1;
}

/**
 * Làm mượt quỹ đạo dạng lưới thành đường thẳng/chéo tối ưu (String Pulling mở rộng tới 6 đốt).
 */
function smoothPath3D(bot, rawWaypoints, requireOpenSky, probeFn = probeColumn3D, skyFn = isOpenToSky) {
  if (!rawWaypoints || rawWaypoints.length <= 2) return rawWaypoints || [];
  const smoothed = [rawWaypoints[0]];
  let anchor = 0;

  while (anchor < rawWaypoints.length - 1) {
    let furthest = anchor + 1;
    const maxLookAhead = Math.min(rawWaypoints.length - 1, anchor + 6);
    for (let test = maxLookAhead; test > anchor + 1; test--) {
      if (hasSafeStraightWalk(bot, rawWaypoints[anchor], rawWaypoints[test], requireOpenSky, probeFn, skyFn)) {
        furthest = test;
        break;
      }
    }
    smoothed.push(rawWaypoints[furthest]);
    anchor = furthest;
  }

  return smoothed;
}

/**
 * Bộ tìm đường Fast Micro-A* 3D nâng cấp:
 * - Cache cục bộ cột địa hình & tia bầu trời trong suốt 1 lượt tìm đường (giảm ~75% lời gọi blockAt -> nhanh gấp 4-6 lần!)
 * - Dùng heuristic 3D Octile kèm tie-breaking nhẹ giúp đi thẳng mục tiêu cực chính xác, ít giãn nở nút thừa.
 * - Mở rộng tầm tìm đường mặc định lên 22 block / 200 nút mà vẫn siêu nhẹ CPU.
 */
function findPath3D(bot, startPos, goalPos, options = {}) {
  const maxNodes = options.maxNodes ?? 200;
  const maxRange = options.maxRange ?? 22;
  const goalRadius = options.goalRadius ?? 1.25;
  const escapeMode = Boolean(options.escapeMode);
  const avoidCaves = options.avoidCaves !== false;
  const humanJitter = options.humanJitter === true;

  const sx = Math.floor(startPos.x);
  const sy = Math.floor(startPos.y + 0.15);
  const sz = Math.floor(startPos.z);

  const gx = goalPos ? Math.floor(goalPos.x) : sx;
  const gy = goalPos ? Math.floor(goalPos.y + 0.15) : sy + 12;
  const gz = goalPos ? Math.floor(goalPos.z) : sz;

  // Bộ đệm cục bộ cho mỗi lần tìm đường — tái sử dụng kết quả probe & sky giữa các nút kề nhau
  const probeCache = new Map();
  const skyCache = new Map();

  // Mã hóa tọa độ tương đối thành số nguyên nhỏ để tránh tạo chuỗi rác GC trong vòng lặp A*
  const STRIDE_Y = 64;
  const STRIDE_Z = 64;
  function packRelKey(x, y, z) {
    const rx = x - sx + 32;
    const ry = y - sy + 32;
    const rz = z - sz + 32;
    return (rx * STRIDE_Y + ry) * STRIDE_Z + rz;
  }

  function probeCached(b, x, y, z) {
    const k = packRelKey(x, y, z);
    let res = probeCache.get(k);
    if (res === undefined) {
      res = probeColumn3D(b, x, y, z);
      probeCache.set(k, res);
    }
    return res;
  }

  function skyCached(b, x, y, z, maxCheck = 20) {
    const k = packRelKey(x, y, z);
    let res = skyCache.get(k);
    if (res === undefined) {
      res = isOpenToSky(b, x, y, z, maxCheck);
      skyCache.set(k, res);
    }
    return res;
  }

  const startUnderSky = !escapeMode && skyCached(bot, sx, sy, sz, 20);

  const open = new MinHeap();
  const gScore = new Map();
  const closed = new Set();

  // Heuristic 3D Octile chính xác kèm trọng số 1.05 giúp hội tụ hướng đích cực nhanh
  function heuristic(x, y, z) {
    if (escapeMode) {
      const climbRem = Math.max(0, sy + 10 - y) * 1.45;
      const horiz = goalPos ? (Math.abs(gx - x) + Math.abs(gz - z)) * 0.22 : 0;
      return climbRem + horiz;
    }
    const adx = Math.abs(gx - x);
    const adz = Math.abs(gz - z);
    const octile = adx > adz ? adx + 0.4142 * adz : adz + 0.4142 * adx;
    return (octile + Math.abs(gy - y) * 1.15) * 1.05;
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
  };
  open.push(startNode);
  gScore.set(startKey, 0);

  let bestPartial = startNode;
  let bestPartialScore = escapeMode ? sy * 10 : -Math.hypot(gx - sx, gz - sz);
  let goalNode = null;
  let reachedSky = false;
  let nodesExpanded = 0;

  const stepOpts = {
    startUnderSky,
    avoidCaves,
    escapeMode,
    visitedPenaltyFn: options.visitedPenaltyFn,
    checkAdjacentHazards: options.checkAdjacentHazards,
    probeCached,
    skyCached,
  };

  while (open.size > 0 && nodesExpanded < maxNodes) {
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
      if (distGoal <= goalRadius && dyGoal <= 2) {
        goalNode = cur;
        break;
      }
      const pScore = -distGoal - dyGoal * 0.85;
      if (nodesExpanded > 1 && pScore > bestPartialScore) {
        bestPartialScore = pScore;
        bestPartial = cur;
      }
    }

    for (let i = 0; i < NEIGHBORS_8.length; i++) {
      const nx = cur.x + NEIGHBORS_8[i][0];
      const nz = cur.z + NEIGHBORS_8[i][1];

      if (Math.abs(nx - sx) > maxRange || Math.abs(nz - sz) > maxRange) continue;

      const step = canStepBetween(bot, cur.x, cur.y, cur.z, nx, nz, stepOpts);
      if (!step.ok) continue;

      const nKey = packRelKey(nx, step.nextY, nz);
      if (closed.has(nKey)) continue;

      const tentativeG = cur.g + step.cost;
      const prevG = gScore.get(nKey);
      if (prevG !== undefined && tentativeG >= prevG) continue;

      gScore.set(nKey, tentativeG);
      open.push({
        x: nx,
        y: step.nextY,
        z: nz,
        g: tentativeG,
        f: tentativeG + heuristic(nx, step.nextY, nz),
        parent: cur,
        openSky: step.openSky,
      });
    }
  }

  const endNode = goalNode || (bestPartial !== startNode ? bestPartial : null);
  if (!endNode) {
    return { found: false, partial: false, reachedSky: false, waypoints: [], nodesExpanded };
  }

  const raw = [];
  let cursor = endNode;
  while (cursor && cursor.parent) {
    raw.push({
      x: cursor.x + 0.5,
      y: cursor.y,
      z: cursor.z + 0.5,
      openSky: cursor.openSky,
    });
    cursor = cursor.parent;
  }
  raw.reverse();

  const smoothed = smoothPath3D(bot, raw, startUnderSky && avoidCaves, probeCached, skyCached);

  // Chỉ thêm độ lệch nhỏ ở chế độ đi dạo tự nhiên; các chế độ chính xác (chiến đấu/lệnh/shipper) đi chuẩn tâm!
  const waypoints = humanJitter
    ? smoothed.map((pt, idx) => {
        if (idx === smoothed.length - 1) return pt;
        return {
          x: pt.x + (Math.random() - 0.5) * 0.2,
          y: pt.y,
          z: pt.z + (Math.random() - 0.5) * 0.2,
          openSky: pt.openSky,
        };
      })
    : smoothed;

  return {
    found: Boolean(goalNode),
    partial: !goalNode && waypoints.length > 0,
    reachedSky,
    waypoints,
    nodesExpanded,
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
 * Quét 12 hướng tới 7 block khi rơi xuống nước để chọn bờ cạn thoáng trời gần nhất.
 */
function findBestShoreDirection(bot, pos, currentYaw) {
  let bestYaw = currentYaw;
  let bestScore = -9999;

  for (let deg = 0; deg < 360; deg += 30) {
    const yaw = normalizeAngle((deg * Math.PI) / 180);
    const fx = -Math.sin(yaw);
    const fz = -Math.cos(yaw);
    let score = -Math.abs(normalizeAngle(yaw - currentYaw)) * 3;

    for (let d = 1; d <= 7; d++) {
      const tx = pos.x + fx * d;
      const tz = pos.z + fz * d;
      const feet = getBlockSafe(bot, tx, pos.y, tz);
      const head = getBlockSafe(bot, tx, pos.y + 1, tz);
      const above = getBlockSafe(bot, tx, pos.y + 2, tz);

      if (isHazardBlock(feet) || isHazardBlock(head)) {
        score -= 220;
        break;
      }
      // Bờ đất có thể leo lên (ưu tiên mạnh bờ thoáng trời)
      if (isSolidBlock(feet) && isPassableBlock(head) && isPassableBlock(above)) {
        const skyBonus = isOpenToSky(bot, tx, pos.y + 1, tz, 18) ? 45 : -25;
        score += 95 - d * 9 + skyBonus;
        break;
      }
      // Tường chắn cao
      if (isSolidBlock(head)) {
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
  isHazardBlock,
  isWaterBlock,
  isFoliageBlock,
  isPartialHeightSolid,
  isTallObstacle,
  isPassableBlock,
  isSolidBlock,
  isOpenToSky,
  isCaveMouthTrap,
  isSafeToDigTerrain,
  hasFluidOrHazardAdjacent,
  probeColumn3D,
  canStepBetween,
  isDirectionSafeStep,
  findPath3D,
  pickSmartSurfaceWaypoint,
  findBestShoreDirection,
  rankSmartCarveDirections,
};
