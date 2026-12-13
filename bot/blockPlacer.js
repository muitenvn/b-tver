'use strict';

const { Vec3 } = require('vec3');
const {
  normalizeAngle,
  getBlockSafe,
  isHazardBlock,
  isWaterBlock,
  isPassableBlock,
  isSolidBlock,
  isOpenToSky,
  probeColumn3D,
} = require('./navigation3d');

// =============================================================================
// Bộ đặt khối 3D tốc độ cao & an toàn từ kho đồ:
// 1. Leo cao / Pillar-Up (đã sửa lỗi ngược pitch + dùng _genericPlace chống treo 5s)
// 2. Bắc cầu (Bridge) qua khe hở / rãnh nước / hang động (không khóa cứng openSky)
// 3. Đặt khối tại tọa độ bất kỳ (tryPlaceBlockAt) phục vụ A* 3D & PathExecutor
// 4. Bộ nhớ vùng bị chặn đặt khối theo từng tọa độ (15s) thay vì khóa chết toàn cục 45s
// =============================================================================

// Chỉ dùng các khối xây dựng đặc thông dụng, tuyệt đối không đặt rương/lò/bàn chế tạo/đuốc/TNT
const SAFE_SOLID_BLOCK_NAMES = new Set([
  'dirt',
  'coarse_dirt',
  'rooted_dirt',
  'podzol',
  'mud',
  'packed_mud',
  'cobblestone',
  'cobbled_deepslate',
  'stone',
  'deepslate',
  'andesite',
  'diorite',
  'granite',
  'tuff',
  'calcite',
  'dripstone_block',
  'netherrack',
  'blackstone',
  'basalt',
  'smooth_basalt',
  'soul_soil',
  'end_stone',
  'sandstone',
  'red_sandstone',
  'oak_planks',
  'spruce_planks',
  'birch_planks',
  'jungle_planks',
  'acacia_planks',
  'dark_oak_planks',
  'mangrove_planks',
  'cherry_planks',
  'bamboo_planks',
  'crimson_planks',
  'warped_planks',
  'bricks',
  'stone_bricks',
  'deepslate_bricks',
  'mud_bricks',
  'moss_block',
  'clay',
  'terracotta',
  'white_terracotta',
  'orange_terracotta',
  'yellow_terracotta',
  'red_terracotta',
  'brown_terracotta',
  'light_gray_terracotta',
  'snow_block',
  'oak_log',
  'spruce_log',
  'birch_log',
  'jungle_log',
  'acacia_log',
  'dark_oak_log',
  'mangrove_log',
  'cherry_log',
]);

// Khối chịu trọng lực: chỉ dùng khi đặt lên nền cứng bên dưới (pillar-up/bậc), KHÔNG dùng bắc cầu lơ lửng
const GRAVITY_FALLING_BLOCKS = new Set(['sand', 'red_sand', 'gravel']);

const BLOCK_PRIORITY = [
  'dirt',
  'cobblestone',
  'cobbled_deepslate',
  'coarse_dirt',
  'netherrack',
  'stone',
  'deepslate',
  'andesite',
  'diorite',
  'granite',
  'tuff',
  'sandstone',
  'oak_planks',
  'spruce_planks',
  'birch_planks',
  'jungle_planks',
  'acacia_planks',
  'dark_oak_planks',
];

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function randomInt(min, max) {
  return Math.floor(min + Math.random() * (max - min + 1));
}

const DISALLOWED_PLACE_KEYWORDS = [
  'chest',
  'shulker',
  'barrel',
  'furnace',
  'smoker',
  'crafting',
  'enchant',
  'anvil',
  'beacon',
  'spawner',
  'bed',
  'door',
  'trapdoor',
  'gate',
  'fence',
  'wall',
  'slab',
  'stairs',
  'carpet',
  'pane',
  'bars',
  'sign',
  'banner',
  'torch',
  'lantern',
  'button',
  'pressure_plate',
  'lever',
  'rail',
  'piston',
  'dispenser',
  'dropper',
  'hopper',
  'observer',
  'comparator',
  'repeater',
  'redstone',
  'tnt',
  'respawn_anchor',
  'end_crystal',
  'cobweb',
  'slime',
  'honey',
  'ice',
  'magma',
  'cactus',
  'campfire',
  'leaves',
  'sapling',
  'flower',
  'seed',
  'bucket',
  'sword',
  'pickaxe',
  'axe',
  'shovel',
  'hoe',
  'bow',
  'shield',
  'totem',
  'apple',
  'pearl',
  'potion',
  'arrow',
  'armor',
  'helmet',
  'chestplate',
  'leggings',
  'boots',
  'elytra',
  'firework',
  'sand',
  'gravel',
  'concrete_powder',
  'scaffolding',
  'ladder',
  'vine',
  'glass',
  'ore',
  'raw_',
  'ingot',
  'nugget',
  'diamond',
  'emerald',
  'gold_',
  'iron_',
  'netherite_',
  'lapis',
  'coal',
  'glowstone',
];

const EXTRA_SAFE_BUILDING_PATTERNS = [
  '_planks',
  '_wool',
  '_concrete',
  '_terracotta',
  '_bricks',
  '_log',
  '_wood',
  '_stem',
  '_hyphae',
  'polished_',
  'smooth_',
  'chiseled_',
  'cut_',
  'quartz',
  'prismarine',
  'purpur',
  'sandstone',
  'blackstone',
  'deepslate',
  'stone',
  'copper',
  'hay_block',
];

function isDynamicSafeBuildingBlock(name) {
  if (!name || typeof name !== 'string') return false;
  if (SAFE_SOLID_BLOCK_NAMES.has(name)) return true;
  if (name === 'obsidian' || name === 'crying_obsidian') return false; // xử lý riêng làm dự phòng cuối
  for (let i = 0; i < DISALLOWED_PLACE_KEYWORDS.length; i++) {
    if (name.includes(DISALLOWED_PLACE_KEYWORDS[i])) return false;
  }
  for (let i = 0; i < EXTRA_SAFE_BUILDING_PATTERNS.length; i++) {
    if (name.includes(EXTRA_SAFE_BUILDING_PATTERNS[i])) return true;
  }
  return false;
}

/**
 * Tìm một khối xây dựng an toàn trong kho đồ của bot.
 */
function findPlaceableBlock(bot, options = {}) {
  const allowGravity = Boolean(options.allowGravity);
  if (!bot || !bot.inventory) return null;

  try {
    const items = typeof bot.inventory.items === 'function' ? bot.inventory.items() : [];
    const all = bot.heldItem ? [bot.heldItem, ...items] : items;
    if (!all || all.length === 0) return null;

    // Ưu tiên 1: khối rẻ/phổ biến trước (đất, đá cuội, ván gỗ...)
    for (let i = 0; i < BLOCK_PRIORITY.length; i++) {
      const found = all.find((it) => it && it.name === BLOCK_PRIORITY[i] && it.count > 0);
      if (found) return found;
    }

    // Ưu tiên 2: các khối đặc an toàn trong danh sách chuẩn
    const safeMatch = all.find((it) => it && SAFE_SOLID_BLOCK_NAMES.has(it.name) && it.count > 0);
    if (safeMatch) return safeMatch;

    // Ưu tiên 3: các khối xây dựng phổ biến khác người chơi hay đưa (len, bê tông, đá mài, gạch, thạch anh...)
    const dynamicMatch = all.find((it) => it && isDynamicSafeBuildingBlock(it.name) && it.count > 0);
    if (dynamicMatch) return dynamicMatch;

    // Ưu tiên 4: khối chịu trọng lực (cát/sỏi) chỉ khi đặt lên nền cứng
    if (allowGravity) {
      const gravMatch = all.find((it) => it && GRAVITY_FALLING_BLOCKS.has(it.name) && it.count > 0);
      if (gravMatch) return gravMatch;
    }

    // Ưu tiên cuối cùng: Obsidian (khi người chơi chỉ đưa mỗi obsidian để leo/bắc cầu)
    const obsMatch = all.find((it) => it && it.name === 'obsidian' && it.count > 0);
    if (obsMatch) return obsMatch;
  } catch {
    // ignore
  }

  return null;
}

function hasPlaceableBlock(bot, options = {}) {
  return Boolean(findPlaceableBlock(bot, options));
}

/**
 * Đặt khối an toàn không treo 5 giây như bot.placeBlock mặc định của Mineflayer.
 * Dùng cho di chuyển (leo cột, bắc cầu, bậc đệm): chờ đủ nhịp phản hồi server (mặc định 450ms) để không cắt sớm khi ping cao.
 */
async function placeFaceFastNoHang(bot, refBlock, faceVec, timeoutMs = 450, forceLook = true) {
  if (!bot || !refBlock) return false;
  const vec =
    faceVec && typeof faceVec.plus === 'function'
      ? faceVec
      : new Vec3(Number(faceVec?.x) || 0, Number(faceVec?.y) || 0, Number(faceVec?.z) || 0);
  try {
    if (typeof bot._genericPlace === 'function') {
      await Promise.race([
        bot._genericPlace(refBlock, vec, { forceLook, swingArm: 'right' }),
        new Promise((_, reject) => setTimeout(() => reject(new Error('place_timeout')), timeoutMs)),
      ]);
      return true;
    }
    if (typeof bot.placeBlock === 'function') {
      await Promise.race([
        bot.placeBlock(refBlock, vec),
        new Promise((_, reject) => setTimeout(() => reject(new Error('place_timeout')), timeoutMs)),
      ]);
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

/**
 * Chờ qua 1 nhịp vật lý thực tế (physicsTick + 5ms) để gói position mới nhất chắc chắn đã gửi lên server trước khi đặt khối.
 */
function waitAfterPhysicsTick(bot, fallbackMs = 25) {
  if (bot && bot._client && typeof bot.once === 'function') {
    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (typeof bot.removeListener === 'function') {
          bot.removeListener('physicsTick', onTick);
        }
        setTimeout(resolve, 5);
      };
      const onTick = () => finish();
      const timer = setTimeout(finish, 60);
      bot.once('physicsTick', onTick);
    });
  }
  return sleep(fallbackMs);
}

/**
 * Chờ khối đặc thật sự xuất hiện từ gói blockUpdate của server (tránh kết luận lỗi sớm khi mạng trễ 80-250ms).
 */
async function waitForSolidBlockAt(bot, x, y, z, maxWaitMs = 260) {
  const tx = Math.floor(x);
  const ty = Math.floor(y);
  const tz = Math.floor(z);
  const deadline = Date.now() + maxWaitMs;
  while (true) {
    const blk = getBlockSafe(bot, tx, ty, tz);
    if (blk && isSolidBlock(blk)) return true;
    if (Date.now() >= deadline) return false;
    await sleep(35);
  }
}

/**
 * Hãm đà trượt ngang trước khi nhảy leo cột để không bị lệch tâm ô khối khi đang bay lên.
 */
async function waitUntilHorizontallySteady(bot, maxWaitMs = 150) {
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    const vel = bot.entity?.velocity;
    if (!vel) return;
    if (Math.hypot(vel.x || 0, vel.z || 0) <= 0.045) return;
    await sleep(25);
  }
}

/**
 * Cầm khối xây dựng vào tay chính và chờ đủ 1-2 tick server (~75ms) để đồng bộ slot tay cầm.
 */
async function equipBlockCalmly(bot, item) {
  if (!item) return false;
  if (bot.heldItem?.name !== item.name) {
    await bot.equip(item, 'hand');
    await sleep(75);
  }
  return true;
}

/**
 * Tìm một khối nền đặc liền kề xung quanh (x, y, z) để bám mặt đặt khối vào vị trí (x, y, z).
 * Ưu tiên: khối neo chỉ định (khi bắc cầu) -> mặt dưới -> 4 mặt bên -> mặt trên.
 */
function findSolidNeighborSupport(bot, x, y, z, preferAnchor = null) {
  const offsets = [
    { dx: 0, dy: -1, dz: 0, face: new Vec3(0, 1, 0) },
    { dx: 1, dy: 0, dz: 0, face: new Vec3(-1, 0, 0) },
    { dx: -1, dy: 0, dz: 0, face: new Vec3(1, 0, 0) },
    { dx: 0, dy: 0, dz: 1, face: new Vec3(0, 0, -1) },
    { dx: 0, dy: 0, dz: -1, face: new Vec3(0, 0, 1) },
    { dx: 0, dy: 1, dz: 0, face: new Vec3(0, -1, 0) },
  ];

  // Nếu có khối neo đứng (bắc cầu), ưu tiên bám mặt bên của chính khối đang đứng trước
  if (preferAnchor) {
    const pdx = Math.floor(preferAnchor.x) - x;
    const pdy = Math.floor(preferAnchor.y) - y;
    const pdz = Math.floor(preferAnchor.z) - z;
    const idx = offsets.findIndex((o) => o.dx === pdx && o.dy === pdy && o.dz === pdz);
    if (idx > 0) {
      const [pref] = offsets.splice(idx, 1);
      offsets.unshift(pref);
    }
  }

  for (let i = 0; i < offsets.length; i++) {
    const o = offsets[i];
    const rx = x + o.dx;
    const ry = y + o.dy;
    const rz = z + o.dz;
    const refBlock = getBlockSafe(bot, rx, ry, rz);
    if (refBlock && isSolidBlock(refBlock) && !isHazardBlock(refBlock)) {
      const isSideFace = o.face.y === 0;
      return {
        refBlock,
        faceVec: o.face,
        faceCenter: new Vec3(
          rx + 0.5 + o.face.x * 0.5,
          ry + (isSideFace ? 0.68 : 0.5 + o.face.y * 0.5),
          rz + 0.5 + o.face.z * 0.5
        ),
      };
    }
  }
  return null;
}

/**
 * Quy đổi góc yaw gần nhất sang 1 trong 4 hướng trục chính (N/S/E/W) để đặt khối chuẩn mặt phẳng.
 */
function snapToCardinal(yaw) {
  const cardinals = [
    { dx: 0, dz: -1, yaw: 0 },
    { dx: 0, dz: 1, yaw: Math.PI },
    { dx: -1, dz: 0, yaw: Math.PI / 2 },
    { dx: 1, dz: 0, yaw: -Math.PI / 2 },
  ];
  let best = cardinals[0];
  let bestDiff = Infinity;
  for (let i = 0; i < cardinals.length; i++) {
    const diff = Math.abs(normalizeAngle(cardinals[i].yaw - yaw));
    if (diff < bestDiff) {
      bestDiff = diff;
      best = cardinals[i];
    }
  }
  return best;
}

/**
 * Phát hiện cơ hội bắc cầu ngắn (1-3 khối) qua khe hở hoặc rãnh nước hẹp phía trước.
 * Hoạt động cả ngoài trời lẫn trong hang động/rừng rậm (chỉ khóa openSky khi options.requireOpenSky === true).
 */
function detectBridgeOpportunity(bot, pos, yaw, options = {}) {
  if (!pos) return null;
  const requireOpenSky = Boolean(options.requireOpenSky);
  const maxGap = Math.max(1, Math.min(4, Number(options.maxGap) || 3));
  const dir = snapToCardinal(yaw);
  const bx = Math.floor(pos.x);
  const by = Math.floor(pos.y + 0.15);
  const bz = Math.floor(pos.z);

  // Nền hiện tại dưới chân phải vững chắc (không đứng trên không/nước)
  const underSelf = getBlockSafe(bot, bx, by - 1, bz);
  if (!isSolidBlock(underSelf)) return null;

  // Kiểm tra khoảng trống ở vị trí by - 1 cho 1..maxGap khối liên tiếp phía trước
  const gapCells = [];
  for (let step = 1; step <= maxGap; step++) {
    const gx = bx + dir.dx * step;
    const gz = bz + dir.dz * step;
    const gFloor = getBlockSafe(bot, gx, by - 1, gz);
    const gFeet = getBlockSafe(bot, gx, by, gz);
    const gHead = getBlockSafe(bot, gx, by + 1, gz);

    if (isHazardBlock(gFloor) || isHazardBlock(gFeet) || isHazardBlock(gHead)) {
      return null;
    }

    // Nếu đã chạm đất liền ở bước 1 -> không cần bắc cầu
    if (isSolidBlock(gFloor)) {
      break;
    }

    // Khoảng trống/nước cần bắc cầu, thân và đầu phía trên phải thoáng
    const isGap = isPassableBlock(gFloor) || isWaterBlock(gFloor);
    if (!isGap || !isPassableBlock(gFeet) || !isPassableBlock(gHead)) {
      return null;
    }

    gapCells.push({ x: gx, y: by - 1, z: gz });
  }

  if (gapCells.length === 0 || gapCells.length > maxGap) return null;

  // Bờ bên kia phải là mặt đất đi được
  const landDist = gapCells.length + 1;
  const lx = bx + dir.dx * landDist;
  const lz = bz + dir.dz * landDist;
  const landCol = probeColumn3D(bot, lx, by, lz);
  if (landCol.kind !== 'flat' && landCol.kind !== 'step_up') {
    return null;
  }
  if (requireOpenSky && !isOpenToSky(bot, lx, landCol.nextY, lz, 18)) {
    return null;
  }

  return {
    canBridge: true,
    dir,
    anchor: { x: bx, y: by - 1, z: bz },
    gapCells,
    landing: { x: lx + 0.5, y: landCol.nextY, z: lz + 0.5 },
  };
}

/**
 * Phát hiện cơ hội đặt 1 khối làm bậc đệm vượt vách cao đúng 2 khối
 * (hoạt động cả trong hang động, dưới tán cây, trong nhà hoặc ngoài trời).
 */
function detectTwoBlockStepOpportunity(bot, pos, yaw, options = {}) {
  if (!pos) return null;
  const requireOpenSky = Boolean(options.requireOpenSky);
  const dir = snapToCardinal(yaw);
  const bx = Math.floor(pos.x);
  const by = Math.floor(pos.y + 0.15);
  const bz = Math.floor(pos.z);

  const underSelf = getBlockSafe(bot, bx, by - 1, bz);
  if (!isSolidBlock(underSelf)) return null;

  // Kiểm tra vách cao đúng 2 khối ở khoảng cách 1 hoặc 2 bước phía trước
  for (let wallDist = 1; wallDist <= 2; wallDist++) {
    const wx = bx + dir.dx * wallDist;
    const wz = bz + dir.dz * wallDist;

    const wLow = getBlockSafe(bot, wx, by, wz);
    const wHigh = getBlockSafe(bot, wx, by + 1, wz);
    const wTopFeet = getBlockSafe(bot, wx, by + 2, wz);
    const wTopHead = getBlockSafe(bot, wx, by + 3, wz);

    // Đúng hình thái vách cao 2 khối, phía trên vách thoáng 2 tầng
    if (
      isSolidBlock(wLow) &&
      isSolidBlock(wHigh) &&
      !isHazardBlock(wHigh) &&
      isPassableBlock(wTopFeet) &&
      isPassableBlock(wTopHead) &&
      (!requireOpenSky || isOpenToSky(bot, wx, by + 2, wz, 18))
    ) {
      const stepX = wx - dir.dx;
      const stepZ = wz - dir.dz;

      const stepFloor = getBlockSafe(bot, stepX, by - 1, stepZ);
      const stepCell = getBlockSafe(bot, stepX, by, stepZ);
      const stepAbove1 = getBlockSafe(bot, stepX, by + 1, stepZ);
      const stepAbove2 = getBlockSafe(bot, stepX, by + 2, stepZ);

      if (
        isSolidBlock(stepFloor) &&
        isPassableBlock(stepCell) &&
        isPassableBlock(stepAbove1) &&
        isPassableBlock(stepAbove2)
      ) {
        return {
          canStep: true,
          mode: wallDist === 1 ? 'pillar_step' : 'front_step',
          dir,
          stepPos: { x: stepX, y: by, z: stepZ },
          floorPos: { x: stepX, y: by - 1, z: stepZ },
          topPos: { x: wx + 0.5, y: by + 2, z: wz + 0.5 },
        };
      }
    }
  }

  return null;
}

function createBlockPlacer(bot, deps) {
  const { log, isAlive, isShuttingDown, setManualLookLock, setLookTarget } = deps;

  let placingBusy = false;
  let consecutiveFailures = 0;
  let placeDisabledUntil = 0;
  let lastPlaceAt = 0;
  const failedCoordCache = new Map(); // key "x,y,z" -> expiresAt

  function coordKey(x, y, z) {
    return `${Math.floor(x)},${Math.floor(y)},${Math.floor(z)}`;
  }

  function isCoordBlocked(x, y, z, now = Date.now()) {
    const key = coordKey(x, y, z);
    const exp = failedCoordCache.get(key);
    if (!exp) return false;
    if (now >= exp) {
      failedCoordCache.delete(key);
      return false;
    }
    return true;
  }

  function markCoordBlocked(x, y, z, ttlMs = 8000) {
    const now = Date.now();
    if (failedCoordCache.size > 96) {
      for (const [k, exp] of failedCoordCache.entries()) {
        if (now >= exp) failedCoordCache.delete(k);
      }
    }
    failedCoordCache.set(coordKey(x, y, z), now + ttlMs);
  }

  function isAvailable(options = {}) {
    if (placingBusy || !isAlive() || isShuttingDown()) return false;
    const now = Date.now();
    if (now < placeDisabledUntil) return false;
    const minInterval = typeof options.minIntervalMs === 'number' ? options.minIntervalMs : 180;
    if (now - lastPlaceAt < minInterval) return false;
    return Boolean(findPlaceableBlock(bot, options));
  }

  function recordFailure(reason, coord = null) {
    consecutiveFailures++;
    lastPlaceAt = Date.now();
    if (coord) {
      markCoordBlocked(coord.x, coord.y, coord.z, 8000);
    }
    if (consecutiveFailures >= 4) {
      placeDisabledUntil = Date.now() + 5000;
      consecutiveFailures = 0;
      log(
        'BUILD',
        `Tạm nghỉ đặt khối 5 giây do lỗi liên tiếp (${reason}) — tiếp tục tìm đường vòng hoặc đào.`
      );
    }
  }

  function recordSuccess() {
    consecutiveFailures = 0;
    lastPlaceAt = Date.now();
  }

  /**
   * 1. Leo cao chuẩn nhịp server (Pillar-Up):
   * - Hãm đà ngang đứng gọn giữa tâm ô khối
   * - Cầm khối + nhìn thẳng xuống đủ nhịp đồng bộ server (~80ms)
   * - Đợi chân thoát hẳn khỏi ô khối (y >= startY + 1.01) mới đặt + thử lại tới 3 nhịp quanh đỉnh nhảy
   * - Chờ gói blockUpdate xác nhận khối thật sự xuất hiện
   */
  async function tryPillarUpFast(reasonLabel = 'leo cao') {
    if (!isAvailable({ allowGravity: true, minIntervalMs: 0 })) return false;
    if (!bot.entity || !bot.entity.position || !bot.entity.onGround) return false;

    const item = findPlaceableBlock(bot, { allowGravity: true });
    if (!item) return false;

    const initPos = bot.entity.position;
    let bx = Math.floor(initPos.x);
    let by = Math.floor(initPos.y + 0.15);
    let bz = Math.floor(initPos.z);

    if (isCoordBlocked(bx, by, bz)) return false;

    let floorBlk = getBlockSafe(bot, bx, by - 1, bz);
    let head1 = getBlockSafe(bot, bx, by + 2, bz);
    // Cần nền cứng dưới chân và tối thiểu 1 ô thoáng ngay trên đầu (by + 2) để nâng chân lên by + 1
    if (!isSolidBlock(floorBlk) || !isPassableBlock(head1)) {
      return false;
    }

    placingBusy = true;
    setManualLookLock(true);

    try {
      // Nếu vừa mới đặt khối liền trước đó, nghỉ thêm phần nhịp còn thiếu thay vì báo lỗi gãy lộ trình
      const cdRemain = 160 - (Date.now() - lastPlaceAt);
      if (cdRemain > 0) {
        await sleep(cdRemain);
      }
      if (!isAlive() || isShuttingDown() || !bot.entity?.position) return false;

      // 1. Dừng di chuyển & hãm quán tính trượt ngang trước khi nhảy
      bot.clearControlStates();
      await waitUntilHorizontallySteady(bot, 140);
      if (!isAlive() || isShuttingDown() || !bot.entity?.position) return false;

      // Cập nhật lại tọa độ ô đứng sau khi đã hãm đà
      bx = Math.floor(bot.entity.position.x);
      by = Math.floor(bot.entity.position.y + 0.15);
      bz = Math.floor(bot.entity.position.z);
      floorBlk = getBlockSafe(bot, bx, by - 1, bz);
      head1 = getBlockSafe(bot, bx, by + 2, bz);
      if (!isSolidBlock(floorBlk) || !isPassableBlock(head1) || isCoordBlocked(bx, by, bz)) {
        return false;
      }

      // 2. Căn gọn về tâm khối hiện tại (nhịp từ tốn, dừng ngay khi vào trong bán kính 0.17 block)
      const offX = bx + 0.5 - bot.entity.position.x;
      const offZ = bz + 0.5 - bot.entity.position.z;
      if (Math.hypot(offX, offZ) > 0.22) {
        const centerYaw = Math.atan2(-offX, -offZ);
        await bot.look(centerYaw, -0.35, true).catch(() => {});
        bot.setControlState('sneak', true);
        bot.setControlState('forward', true);
        const centerDeadline = Date.now() + 240;
        while (Date.now() < centerDeadline && bot.entity?.position) {
          await sleep(25);
          const rem = Math.hypot(bx + 0.5 - bot.entity.position.x, bz + 0.5 - bot.entity.position.z);
          if (rem <= 0.17) break;
        }
        bot.setControlState('forward', false);
        bot.setControlState('sneak', false);
        await waitUntilHorizontallySteady(bot, 110);
      }

      if (!isAlive() || isShuttingDown() || !bot.entity?.position) return false;

      // 3. Cầm khối vào tay & chờ server đồng bộ slot cầm tay + góc nhìn thẳng xuống mặt trên khối nền
      await equipBlockCalmly(bot, item);

      const refBlock = getBlockSafe(bot, bx, by - 1, bz);
      if (!refBlock || !isSolidBlock(refBlock)) return false;

      // Nhìn chuẩn thẳng vào tâm mặt trên khối nền trước khi nhảy (và chờ 2 tick để server nhận đúng góc nhìn)
      const topCenter = new Vec3(bx + 0.5, by, bz + 0.5);
      const curYaw = bot.entity ? bot.entity.yaw : 0;
      const downPitch = -Math.PI / 2 + 0.02;
      setLookTarget(curYaw, downPitch);
      if (typeof bot.lookAt === 'function') {
        await bot.lookAt(topCenter, true).catch(() => {});
      } else {
        await bot.look(curYaw, downPitch, true).catch(() => {});
      }
      await sleep(95);

      if (!isAlive() || isShuttingDown() || !bot.entity?.position) return false;

      // Bảo vệ chống cướp tay cầm: đảm bảo ngay trước lúc nhảy bot vẫn đang cầm đúng khối xây dựng
      if (bot.heldItem?.name !== item.name) {
        const reItem = findPlaceableBlock(bot, { allowGravity: true });
        if (!reItem) return false;
        await equipBlockCalmly(bot, reItem);
      }

      // Chờ chân chạm đất chắc chắn trước khi bật nhảy
      if (!bot.entity.onGround) {
        await sleep(80);
        if (!bot.entity?.onGround) return false;
      }

      const startY = bot.entity.position.y;
      const targetTopY = by + 1.0;

      // 4. Bật nhảy đúng 1 nhịp, đồng bộ theo physicsTick để gói position(y >= by + 1.08) đi trước gói block_place!
      bot.setControlState('jump', true);

      let placed = false;
      let attempts = 0;
      let releasedJump = false;
      let maxObservedY = startY;
      const jumpStart = Date.now();
      while (Date.now() - jumpStart < 620 && attempts < 2) {
        await waitAfterPhysicsTick(bot, 25);
        if (!isAlive() || isShuttingDown() || !bot.entity?.position) break;

        const curY = bot.entity.position.y;
        if (curY > maxObservedY) maxObservedY = curY;

        // Nhả phím nhảy ngay sau khi cất cánh để đi hết đúng 1 vòng cung nhảy (tránh tự bật nhảy đúp)
        if (!releasedJump && curY - startY > 0.25) {
          bot.setControlState('jump', false);
          releasedJump = true;
        }

        // Nếu khối đã kịp xuất hiện từ nhịp đặt trước -> hoàn tất ngay!
        const liveBlk = getBlockSafe(bot, bx, by, bz);
        if (liveBlk && isSolidBlock(liveBlk)) {
          placed = true;
          break;
        }

        // Chân phải thoát hẳn lên trên mặt đỉnh của khối cần đặt (>= by + 1.08 ở nhịp 1, >= by + 1.04 ở nhịp 2)
        const feetAboveTop = curY - targetTopY;
        const minClearance = attempts === 0 ? 0.08 : 0.04;
        if (feetAboveTop >= minClearance) {
          if (bot.heldItem?.name !== item.name) {
            const fixItem = findPlaceableBlock(bot, { allowGravity: true });
            if (fixItem && typeof bot.equip === 'function') {
              await bot.equip(fixItem, 'hand').catch(() => {});
            }
          }
          attempts++;
          // Truyền forceLook: 'ignore' vì góc nhìn thẳng xuống đã đồng bộ sẵn với server -> không bị giật yaw lệch tick!
          const ok = await placeFaceFastNoHang(bot, refBlock, new Vec3(0, 1, 0), 340, 'ignore');
          if (ok) {
            placed = true;
            const confirmedNow = getBlockSafe(bot, bx, by, bz);
            if (confirmedNow && isSolidBlock(confirmedNow)) {
              break;
            }
          }
          await sleep(85);
        }
      }

      bot.setControlState('jump', false);

      // 5. Chờ gói blockUpdate từ server xác nhận khối thật sự đã nằm dưới chân (tối đa 280ms)
      const blockConfirmed = await waitForSolidBlockAt(bot, bx, by, bz, 280);
      const actuallyClimbed =
        blockConfirmed ||
        Boolean(bot.entity?.position && bot.entity.position.y >= targetTopY - 0.12 && bot.entity.onGround);

      if ((placed || blockConfirmed) && actuallyClimbed) {
        // Đợi chân đáp gọn xuống mặt khối mới (tối đa 240ms) để nhịp leo kế tiếp ổn định
        const landWait = Date.now();
        while (!bot.entity?.onGround && Date.now() - landWait < 240) {
          if (!isAlive() || isShuttingDown()) break;
          await sleep(25);
        }
        log('BUILD', `Đã nhảy đặt 1 khối ${item.name} dưới chân (${reasonLabel}).`);
        recordSuccess();
        setLookTarget(curYaw, 0);
        return true;
      }

      const failReason =
        attempts === 0
          ? `nhảy chưa thoát khối (đỉnh +${(maxObservedY - startY).toFixed(2)})`
          : placed
            ? `máy chủ từ chối/hoàn tác khối ${item.name} tại (${bx},${by},${bz})`
            : 'gửi đặt khối thất bại';
      log('BUILD', `Leo cột thất bại: ${failReason} (tay cầm: ${bot.heldItem?.name || 'trống'}).`);
      recordFailure(failReason, { x: bx, y: by, z: bz });
      return false;
    } catch (err) {
      bot.setControlState('jump', false);
      recordFailure(err?.message || 'pillar error', { x: bx, y: by, z: bz });
      return false;
    } finally {
      try {
        bot.setControlState('jump', false);
        bot.setControlState('forward', false);
        bot.setControlState('sneak', false);
      } catch {
        // ignore
      }
      setManualLookLock(false);
      placingBusy = false;
    }
  }

  /**
   * Giữ tên hàm tương thích ngược tryPillarUp -> trỏ thẳng sang tryPillarUpFast.
   */
  async function tryPillarUp(reasonLabel = 'leo thoát hố') {
    return tryPillarUpFast(reasonLabel);
  }

  /**
   * Đặt 1 khối an toàn tại đúng tọa độ nguyên (targetPos.x, targetPos.y, targetPos.z)
   * dùng cho bắc cầu, tạo bậc hoặc lấp khe trong PathExecutor 3D.
   * Có đủ nhịp đồng bộ tay cầm + góc nhìn + thử lại 2 lần + xác nhận blockUpdate từ server.
   */
  async function tryPlaceBlockAt(targetPos, options = {}) {
    if (!targetPos) return false;
    const allowGravity = Boolean(options.allowGravity);
    const useSneak = options.sneak !== false;
    if (!isAvailable({ allowGravity, minIntervalMs: 0 })) return false;
    if (!bot.entity || !bot.entity.position) return false;

    const tx = Math.floor(targetPos.x);
    const ty = Math.floor(targetPos.y);
    const tz = Math.floor(targetPos.z);

    if (isCoordBlocked(tx, ty, tz)) return false;

    const existing = getBlockSafe(bot, tx, ty, tz);
    if (existing && isSolidBlock(existing)) {
      return true;
    }

    const support = findSolidNeighborSupport(bot, tx, ty, tz, options.preferAnchor || null);
    if (!support) return false;

    const item = findPlaceableBlock(bot, { allowGravity });
    if (!item) return false;

    const dist = Math.hypot(
      support.faceCenter.x - bot.entity.position.x,
      support.faceCenter.y - (bot.entity.position.y + 1.62),
      support.faceCenter.z - bot.entity.position.z
    );
    if (dist > 4.6) return false;

    placingBusy = true;
    setManualLookLock(true);

    try {
      const cdRemain = 140 - (Date.now() - lastPlaceAt);
      if (cdRemain > 0) {
        await sleep(cdRemain);
      }
      if (!isAlive() || isShuttingDown() || !bot.entity?.position) return false;

      if (useSneak) bot.setControlState('sneak', true);
      await equipBlockCalmly(bot, item);

      if (typeof bot.lookAt === 'function') {
        await bot.lookAt(support.faceCenter, true).catch(() => {});
      }
      // Chờ đủ 1.5-2 tick server để góc nhìn khớp hoàn toàn với mặt khối
      await sleep(85);

      let confirmed = false;
      for (let attempt = 0; attempt < 2; attempt++) {
        if (!isAlive() || isShuttingDown()) break;
        const ok = await placeFaceFastNoHang(bot, support.refBlock, support.faceVec, 420);
        confirmed = await waitForSolidBlockAt(bot, tx, ty, tz, 240);
        if (confirmed) break;
        if (ok) {
          const check = getBlockSafe(bot, tx, ty, tz);
          if (check && isSolidBlock(check)) {
            confirmed = true;
            break;
          }
        }
        // Thử nhìn lại mặt khối rồi đặt thêm 1 lần nữa nếu nhịp đầu hụt do ping
        if (attempt === 0 && typeof bot.lookAt === 'function') {
          await bot.lookAt(support.faceCenter, true).catch(() => {});
          await sleep(75);
        }
      }

      if (confirmed) {
        recordSuccess();
        return true;
      }

      recordFailure('đặt khối không thành công', { x: tx, y: ty, z: tz });
      return false;
    } catch (err) {
      recordFailure(err?.message || 'place_at error', { x: tx, y: ty, z: tz });
      return false;
    } finally {
      if (useSneak && !options.keepSneak) {
        try {
          bot.setControlState('sneak', false);
        } catch {
          // ignore
        }
      }
      setManualLookLock(false);
      placingBusy = false;
    }
  }

  /**
   * 2. Bắc cầu ngắn (1-3 khối) qua khe nứt hoặc rãnh nước hẹp với chế độ sneak sát mép & xác nhận khối xuất hiện.
   */
  async function tryBridgeGap(opportunity) {
    if (!opportunity || !opportunity.canBridge) return false;
    if (!isAvailable({ allowGravity: false })) return false;
    if (!bot.entity || !bot.entity.position || !bot.entity.onGround) return false;

    const item = findPlaceableBlock(bot, { allowGravity: false });
    if (!item || item.count < opportunity.gapCells.length) return false;

    placingBusy = true;
    setManualLookLock(true);

    try {
      bot.clearControlStates();
      await equipBlockCalmly(bot, item);

      const { dir, gapCells } = opportunity;
      let anchorPos = { ...opportunity.anchor };

      bot.setControlState('sneak', true);
      log('BUILD', `Dùng ${item.name} bắc cầu ${gapCells.length} khối vượt khe hở...`);

      for (let i = 0; i < gapCells.length; i++) {
        if (!isAlive() || isShuttingDown()) return false;

        const curItem = findPlaceableBlock(bot, { allowGravity: false });
        if (!curItem) break;
        await equipBlockCalmly(bot, curItem);

        const cell = gapCells[i];
        const refBlock = getBlockSafe(bot, anchorPos.x, anchorPos.y, anchorPos.z);
        if (!refBlock || !isSolidBlock(refBlock)) {
          recordFailure('mất khối neo cầu', cell);
          return false;
        }

        // Giữ sneak tiến tới SÁT MÉP khối (Minecraft sneak tự khóa không rơi, cho phép tâm người thò ra ~0.68 block để nhìn rõ mặt bên!)
        const edgeX = anchorPos.x + 0.5 + dir.dx * 0.68;
        const edgeZ = anchorPos.z + 0.5 + dir.dz * 0.68;
        const walkYaw = Math.atan2(-(edgeX - bot.entity.position.x), -(edgeZ - bot.entity.position.z));
        await bot.look(walkYaw, -0.65, true).catch(() => {});
        bot.setControlState('forward', true);
        let prevPosX = bot.entity.position.x;
        let prevPosZ = bot.entity.position.z;
        let stalledTicks = 0;
        const edgeDeadline = Date.now() + 1050;
        while (Date.now() < edgeDeadline && bot.entity?.position) {
          await sleep(35);
          const curP = bot.entity.position;
          const rem = Math.hypot(edgeX - curP.x, edgeZ - curP.z);
          if (rem <= 0.16) break;
          const moved = Math.hypot(curP.x - prevPosX, curP.z - prevPosZ);
          prevPosX = curP.x;
          prevPosZ = curP.z;
          if (moved < 0.012) {
            stalledTicks++;
            if (stalledTicks >= 3) break; // Sneak đã ghìm đúng sát mép vực!
          } else {
            stalledTicks = 0;
          }
        }
        bot.setControlState('forward', false);
        await sleep(70);

        const faceTarget = new Vec3(
          anchorPos.x + 0.5 + dir.dx * 0.5,
          anchorPos.y + 0.68,
          anchorPos.z + 0.5 + dir.dz * 0.5
        );
        await bot.lookAt(faceTarget, true).catch(() => {});
        await sleep(90);

        let confirmed = false;
        for (let attempt = 0; attempt < 2; attempt++) {
          await placeFaceFastNoHang(bot, refBlock, new Vec3(dir.dx, 0, dir.dz), 420);
          confirmed = await waitForSolidBlockAt(bot, cell.x, cell.y, cell.z, 260);
          if (confirmed) break;
          if (attempt === 0) {
            await bot.lookAt(faceTarget, true).catch(() => {});
            await sleep(80);
          }
        }
        if (!confirmed) {
          recordFailure('đặt cầu thất bại', cell);
          return false;
        }
        recordSuccess();
        await sleep(80);

        // Chỉ bước lên khối cầu SAU KHI server đã xác nhận khối tồn tại
        anchorPos = { x: cell.x, y: cell.y, z: cell.z };
        const nextCenterX = cell.x + 0.5;
        const nextCenterZ = cell.z + 0.5;
        await bot.look(dir.yaw, -0.15, true).catch(() => {});
        bot.setControlState('forward', true);
        const stepDeadline = Date.now() + 450;
        while (Date.now() < stepDeadline && bot.entity?.position) {
          await sleep(30);
          if (Math.hypot(nextCenterX - bot.entity.position.x, nextCenterZ - bot.entity.position.z) <= 0.32) {
            break;
          }
        }
        bot.setControlState('forward', false);
      }

      // Bước hẳn sang bờ bên kia rồi mới nhả sneak
      await bot.look(dir.yaw, 0, true).catch(() => {});
      bot.setControlState('sneak', false);
      bot.setControlState('forward', true);
      await sleep(300);
      bot.setControlState('forward', false);

      setLookTarget(dir.yaw, 0);
      return true;
    } catch (err) {
      bot.setControlState('forward', false);
      bot.setControlState('sneak', false);
      recordFailure(err?.message || 'bridge error');
      return false;
    } finally {
      try {
        bot.setControlState('sneak', false);
        bot.setControlState('forward', false);
      } catch {
        // ignore
      }
      setManualLookLock(false);
      placingBusy = false;
    }
  }

  /**
   * 3. Tạo bậc đệm vượt vách cao 2 khối: đặt 1 khối trước chân vách hoặc nhảy đặt dưới chân rồi leo lên đỉnh.
   */
  async function tryPlaceStepBlock(opportunity) {
    if (!opportunity || !opportunity.canStep) return false;
    if (!isAvailable({ allowGravity: true })) return false;
    if (!bot.entity || !bot.entity.position || !bot.entity.onGround) return false;

    if (opportunity.mode === 'pillar_step') {
      const climbed = await tryPillarUpFast('tạo bậc vượt vách cao 2 khối');
      if (!climbed || !isAlive() || isShuttingDown()) return false;

      placingBusy = true;
      setManualLookLock(true);
      try {
        await bot.look(opportunity.dir.yaw, -0.1, true).catch(() => {});
        await sleep(60);
        bot.setControlState('forward', true);
        bot.setControlState('jump', true);
        await sleep(380);
        bot.setControlState('jump', false);
        bot.setControlState('forward', false);
        setLookTarget(opportunity.dir.yaw, 0);
        return true;
      } finally {
        setManualLookLock(false);
        placingBusy = false;
      }
    }

    const item = findPlaceableBlock(bot, { allowGravity: true });
    if (!item) return false;

    placingBusy = true;
    setManualLookLock(true);

    try {
      bot.clearControlStates();
      await waitUntilHorizontallySteady(bot, 120);
      await equipBlockCalmly(bot, item);

      const floorBlk = getBlockSafe(bot, opportunity.floorPos.x, opportunity.floorPos.y, opportunity.floorPos.z);
      if (!floorBlk || !isSolidBlock(floorBlk)) {
        return false;
      }

      const topCenter = new Vec3(
        opportunity.floorPos.x + 0.5,
        opportunity.floorPos.y + 1.0,
        opportunity.floorPos.z + 0.5
      );
      await bot.lookAt(topCenter, true).catch(() => {});
      await sleep(90);

      let confirmed = false;
      for (let attempt = 0; attempt < 2; attempt++) {
        await placeFaceFastNoHang(bot, floorBlk, new Vec3(0, 1, 0), 420);
        confirmed = await waitForSolidBlockAt(bot, opportunity.stepPos.x, opportunity.stepPos.y, opportunity.stepPos.z, 260);
        if (confirmed) break;
        if (attempt === 0) {
          await bot.lookAt(topCenter, true).catch(() => {});
          await sleep(80);
        }
      }

      if (!confirmed) {
        recordFailure('đặt bậc đệm thất bại', opportunity.stepPos);
        return false;
      }
      recordSuccess();
      log('BUILD', `Đã đặt 1 khối ${item.name} làm bậc đệm vượt vách cao 2 khối.`);

      await sleep(90);
      await bot.look(opportunity.dir.yaw, -0.1, true).catch(() => {});
      bot.setControlState('forward', true);
      bot.setControlState('jump', true);
      await sleep(380);
      bot.setControlState('jump', false);
      bot.setControlState('forward', false);

      setLookTarget(opportunity.dir.yaw, 0);
      return true;
    } catch (err) {
      bot.setControlState('forward', false);
      bot.setControlState('jump', false);
      recordFailure(err?.message || 'step error', opportunity.stepPos);
      return false;
    } finally {
      setManualLookLock(false);
      placingBusy = false;
    }
  }

  function reset() {
    placingBusy = false;
    consecutiveFailures = 0;
    placeDisabledUntil = 0;
    lastPlaceAt = 0;
    failedCoordCache.clear();
  }

  return {
    isBusy: () => placingBusy,
    isAvailable,
    isCoordBlocked,
    markCoordBlocked,
    tryPillarUp,
    tryPillarUpFast,
    tryPlaceBlockAt,
    tryBridgeGap,
    tryPlaceStepBlock,
    reset,
  };
}

module.exports = {
  SAFE_SOLID_BLOCK_NAMES,
  GRAVITY_FALLING_BLOCKS,
  findPlaceableBlock,
  hasPlaceableBlock,
  placeFaceFastNoHang,
  findSolidNeighborSupport,
  detectBridgeOpportunity,
  detectTwoBlockStepOpportunity,
  createBlockPlacer,
};
