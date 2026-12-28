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
 * Đặt khối trực tiếp tốc độ cao, không treo 5 giây như bot.placeBlock mặc định của Mineflayer.
 * Ưu tiên bot._genericPlace (tự xử lý sequence number 1.19+/1.21.4+, cursor, swingArm).
 */
async function placeFaceFastNoHang(bot, refBlock, faceVec, timeoutMs = 300, forceLook = true) {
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
      if (typeof bot.swingArm === 'function') {
        try { bot.swingArm('right'); } catch { /* ignore */ }
      }
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

/**
 * Quay đầu mượt theo đường cong giảm tốc (ease-out) qua nhiều khung ngắn thay vì giật 180° trong 1 tick.
 */
async function smoothLookAngles(bot, targetYaw, targetPitch, opts = {}) {
  if (!bot || !bot.entity || typeof bot.look !== 'function') return;
  const startYaw = typeof bot.entity.yaw === 'number' ? bot.entity.yaw : targetYaw;
  const startPitch = typeof bot.entity.pitch === 'number' ? bot.entity.pitch : targetPitch;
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
    if (!bot.entity) break;
    const rawT = s / steps;
    const easeT = 1 - (1 - rawT) * (1 - rawT);
    const curY = normalizeAngle(startYaw + dYaw * easeT);
    const curP = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, startPitch + dPitch * easeT));
    await bot.look(curY, curP, s === steps).catch(() => {});
    if (typeof opts.onLookStep === 'function') {
      opts.onLookStep(curY, curP);
    }
    if (s < steps) {
      await sleep(stepMs);
    }
  }
}

async function smoothLookAtPoint(bot, point, opts = {}) {
  if (!bot || !bot.entity?.position || !point) return;
  const pos = bot.entity.position;
  const eyeOffset = opts.sneaking ? 1.27 : 1.62;
  const jitterYaw = opts.jitter ? (Math.random() - 0.5) * 0.044 : 0;
  const jitterPitch = opts.jitter ? (Math.random() - 0.5) * 0.032 : 0;
  const dx = point.x - pos.x;
  const dy = point.y - (pos.y + eyeOffset);
  const dz = point.z - pos.z;
  const horiz = Math.max(0.05, Math.hypot(dx, dz));
  const yaw = normalizeAngle(Math.atan2(-dx, -dz) + jitterYaw);
  const pitch = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, Math.atan2(dy, horiz) + jitterPitch));
  await smoothLookAngles(bot, yaw, pitch, opts);
}

/**
 * Chờ qua 1 nhịp vật lý thực tế (physicsTick) với timeout ngắn để gói position đi trước gói block_place mà không bị khựng.
 */
function waitAfterPhysicsTick(bot, fallbackMs = 20) {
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
        setTimeout(resolve, 2);
      };
      const onTick = () => finish();
      const timer = setTimeout(finish, Math.max(15, fallbackMs));
      bot.once('physicsTick', onTick);
    });
  }
  return sleep(fallbackMs);
}

/**
 * Chờ khối đặc thật sự xuất hiện từ server: kết hợp lắng nghe blockUpdate (phản hồi tức thì) và poll 15ms dự phòng.
 */
async function waitForSolidBlockAt(bot, x, y, z, maxWaitMs = 180) {
  const tx = Math.floor(x);
  const ty = Math.floor(y);
  const tz = Math.floor(z);

  const initial = getBlockSafe(bot, tx, ty, tz);
  if (initial && isSolidBlock(initial)) return true;
  if (maxWaitMs <= 0) return false;

  return new Promise((resolve) => {
    let settled = false;
    let pollTimer = null;
    let endTimer = null;

    const cleanup = () => {
      if (pollTimer) clearInterval(pollTimer);
      if (endTimer) clearTimeout(endTimer);
      if (bot && typeof bot.removeListener === 'function') {
        bot.removeListener('blockUpdate', onBlockUpdate);
      }
    };

    const done = (val) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(val);
    };

    const onBlockUpdate = (_oldBlk, newBlk) => {
      if (!newBlk || !newBlk.position) return;
      if (
        Math.floor(newBlk.position.x) === tx &&
        Math.floor(newBlk.position.y) === ty &&
        Math.floor(newBlk.position.z) === tz &&
        isSolidBlock(newBlk)
      ) {
        done(true);
      }
    };

    if (bot && typeof bot.on === 'function') {
      bot.on('blockUpdate', onBlockUpdate);
    }

    pollTimer = setInterval(() => {
      const blk = getBlockSafe(bot, tx, ty, tz);
      if (blk && isSolidBlock(blk)) done(true);
    }, 15);

    endTimer = setTimeout(() => {
      const blk = getBlockSafe(bot, tx, ty, tz);
      done(Boolean(blk && isSolidBlock(blk)));
    }, maxWaitMs);
  });
}

/**
 * Hãm đà trượt ngang nhanh khi tốc độ còn lớn, bỏ qua ngay nếu bot gần như đã đứng yên.
 */
async function waitUntilHorizontallySteady(bot, maxWaitMs = 55) {
  const vel0 = bot.entity?.velocity;
  if (!vel0 || Math.hypot(vel0.x || 0, vel0.z || 0) <= 0.08) return;
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    await sleep(15);
    const vel = bot.entity?.velocity;
    if (!vel || Math.hypot(vel.x || 0, vel.z || 0) <= 0.065) return;
  }
}

/**
 * Cầm khối xây dựng nhanh: nếu tay đã cầm đúng khối thì dùng ngay, chỉ chờ 20ms khi vừa đổi slot.
 */
async function equipBlockFast(bot, item) {
  if (!item) return false;
  if (bot.heldItem?.name !== item.name) {
    await bot.equip(item, 'hand');
    await sleep(20);
  }
  return true;
}

/**
 * Trả về TẤT CẢ các mặt khối nền đặc liền kề xung quanh (x, y, z), xếp theo thứ tự ưu tiên:
 * khối neo chỉ định -> mặt dưới -> 4 mặt bên -> mặt trên.
 */
function findSolidNeighborSupports(bot, x, y, z, preferAnchor = null) {
  const offsets = [
    { dx: 0, dy: -1, dz: 0, face: new Vec3(0, 1, 0) },
    { dx: 1, dy: 0, dz: 0, face: new Vec3(-1, 0, 0) },
    { dx: -1, dy: 0, dz: 0, face: new Vec3(1, 0, 0) },
    { dx: 0, dy: 0, dz: 1, face: new Vec3(0, 0, -1) },
    { dx: 0, dy: 0, dz: -1, face: new Vec3(0, 0, 1) },
    { dx: 0, dy: 1, dz: 0, face: new Vec3(0, -1, 0) },
  ];

  // Nếu có khối neo đứng (bắc cầu / bậc đệm), ưu tiên bám mặt của khối neo trước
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

  const results = [];
  for (let i = 0; i < offsets.length; i++) {
    const o = offsets[i];
    const rx = x + o.dx;
    const ry = y + o.dy;
    const rz = z + o.dz;
    const refBlock = getBlockSafe(bot, rx, ry, rz);
    if (refBlock && isSolidBlock(refBlock) && !isHazardBlock(refBlock)) {
      const isSideFace = o.face.y === 0;
      results.push({
        refBlock,
        faceVec: o.face,
        faceCenter: new Vec3(
          rx + 0.5 + o.face.x * 0.5,
          ry + (isSideFace ? 0.68 : 0.5 + o.face.y * 0.5),
          rz + 0.5 + o.face.z * 0.5
        ),
      });
    }
  }
  return results;
}

/**
 * Giữ tương thích ngược: trả về mặt tựa ưu tiên đầu tiên.
 */
function findSolidNeighborSupport(bot, x, y, z, preferAnchor = null) {
  const all = findSolidNeighborSupports(bot, x, y, z, preferAnchor);
  return all.length > 0 ? all[0] : null;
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

  function markCoordBlocked(x, y, z, ttlMs = 3000) {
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
    const minInterval = typeof options.minIntervalMs === 'number' ? options.minIntervalMs : 55;
    if (now - lastPlaceAt < minInterval) return false;
    return Boolean(findPlaceableBlock(bot, options));
  }

  function recordFailure(reason, coord = null) {
    consecutiveFailures++;
    lastPlaceAt = Date.now();
    if (coord) {
      markCoordBlocked(coord.x, coord.y, coord.z, 3000);
    }
    if (consecutiveFailures >= 6) {
      placeDisabledUntil = Date.now() + 1800;
      consecutiveFailures = 0;
      log(
        'BUILD',
        `Tạm nghỉ đặt khối 1.8 giây do lỗi liên tiếp (${reason}) — tiếp tục tìm đường vòng hoặc đào.`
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
      // Giãn cách tối thiểu ~1 tick (50ms) giữa hai khối liên tiếp
      const cdRemain = 50 - (Date.now() - lastPlaceAt);
      if (cdRemain > 0) {
        await sleep(cdRemain);
      }
      if (!isAlive() || isShuttingDown() || !bot.entity?.position) return false;

      // 1. Dừng di chuyển & chỉ hãm quán tính ngang khi tốc độ còn cao
      bot.clearControlStates();
      await waitUntilHorizontallySteady(bot, 55);
      if (!isAlive() || isShuttingDown() || !bot.entity?.position) return false;

      // Cập nhật lại tọa độ ô đứng
      bx = Math.floor(bot.entity.position.x);
      by = Math.floor(bot.entity.position.y + 0.15);
      bz = Math.floor(bot.entity.position.z);
      floorBlk = getBlockSafe(bot, bx, by - 1, bz);
      head1 = getBlockSafe(bot, bx, by + 2, bz);
      if (!isSolidBlock(floorBlk) || !isPassableBlock(head1) || isCoordBlocked(bx, by, bz)) {
        return false;
      }

      // 2. Chỉ chỉnh lại tâm khi lệch xa (> 0.26 block), đi thẳng nhanh không kéo sneak
      const offX = bx + 0.5 - bot.entity.position.x;
      const offZ = bz + 0.5 - bot.entity.position.z;
      if (Math.hypot(offX, offZ) > 0.26) {
        const centerYaw = Math.atan2(-offX, -offZ);
        await bot.look(centerYaw, -0.35, true).catch(() => {});
        bot.setControlState('forward', true);
        const centerDeadline = Date.now() + 110;
        while (Date.now() < centerDeadline && bot.entity?.position) {
          await sleep(15);
          const rem = Math.hypot(bx + 0.5 - bot.entity.position.x, bz + 0.5 - bot.entity.position.z);
          if (rem <= 0.2) break;
        }
        bot.setControlState('forward', false);
      }

      if (!isAlive() || isShuttingDown() || !bot.entity?.position) return false;

      // 3. Cầm khối nhanh & xoay xuống ngay (bỏ sleep 95ms thừa trước khi nhảy)
      await equipBlockFast(bot, item);

      const refBlock = getBlockSafe(bot, bx, by - 1, bz);
      if (!refBlock || !isSolidBlock(refBlock)) return false;

      const topCenter = new Vec3(bx + 0.5, by, bz + 0.5);
      const curYaw = bot.entity ? bot.entity.yaw : 0;
      const downPitch = -Math.PI / 2 + 0.02;
      setLookTarget(curYaw, downPitch);
      if (typeof bot.lookAt === 'function') {
        await bot.lookAt(topCenter, true).catch(() => {});
      } else {
        await bot.look(curYaw, downPitch, true).catch(() => {});
      }

      if (!isAlive() || isShuttingDown() || !bot.entity?.position) return false;

      if (bot.heldItem?.name !== item.name) {
        const reItem = findPlaceableBlock(bot, { allowGravity: true });
        if (!reItem) return false;
        await equipBlockFast(bot, reItem);
      }

      if (!bot.entity.onGround) {
        await sleep(30);
        if (!bot.entity?.onGround) return false;
      }

      const startY = bot.entity.position.y;
      const targetTopY = by + 1.0;

      // 4. Bật nhảy ngay và bắn gói đặt khối trực tiếp (forceLook: true) ngay khi chân vượt qua mặt khối
      bot.setControlState('jump', true);

      let placed = false;
      let attempts = 0;
      let releasedJump = false;
      let maxObservedY = startY;
      const jumpStart = Date.now();
      while (Date.now() - jumpStart < 560 && attempts < 3) {
        await waitAfterPhysicsTick(bot, 20);
        if (!isAlive() || isShuttingDown() || !bot.entity?.position) break;

        const curY = bot.entity.position.y;
        if (curY > maxObservedY) maxObservedY = curY;

        if (!releasedJump && curY - startY > 0.22) {
          bot.setControlState('jump', false);
          releasedJump = true;
        }

        const liveBlk = getBlockSafe(bot, bx, by, bz);
        if (liveBlk && isSolidBlock(liveBlk)) {
          placed = true;
          break;
        }

        const feetAboveTop = curY - targetTopY;
        const minClearance = attempts === 0 ? 0.03 : 0.01;
        if (feetAboveTop >= minClearance) {
          if (bot.heldItem?.name !== item.name) {
            const fixItem = findPlaceableBlock(bot, { allowGravity: true });
            if (fixItem && typeof bot.equip === 'function') {
              await bot.equip(fixItem, 'hand').catch(() => {});
            }
          }
          attempts++;
          // Dùng forceLook: true để góc nhìn thẳng xuống luôn khớp chính xác tại tick gửi block_place
          const ok = await placeFaceFastNoHang(bot, refBlock, new Vec3(0, 1, 0), 280, true);
          if (ok) {
            placed = true;
            const confirmedNow = getBlockSafe(bot, bx, by, bz);
            if (confirmedNow && isSolidBlock(confirmedNow)) {
              break;
            }
          }
          await sleep(35);
        }
      }

      bot.setControlState('jump', false);

      // 5. Chờ blockUpdate xác nhận nhanh (giải phóng tức thì ngay khi server phản hồi, tối đa 180ms)
      const blockConfirmed = await waitForSolidBlockAt(bot, bx, by, bz, 180);
      const actuallyClimbed =
        blockConfirmed ||
        Boolean(bot.entity?.position && bot.entity.position.y >= targetTopY - 0.12 && bot.entity.onGround);

      if ((placed || blockConfirmed) && actuallyClimbed) {
        const landWait = Date.now();
        while (!bot.entity?.onGround && Date.now() - landWait < 110) {
          if (!isAlive() || isShuttingDown()) break;
          await sleep(15);
        }
        log('BUILD', `Đã nhảy đặt nhanh 1 khối ${item.name} dưới chân (${reasonLabel}).`);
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
   * Đặt 1 khối trực tiếp tốc độ cao tại tọa độ nguyên (targetPos.x, targetPos.y, targetPos.z).
   * Tự động xoay qua nhiều mặt bám thật liền kề nếu mặt đầu tiên bị lệch góc hoặc bị từ chối.
   */
  async function tryPlaceBlockAt(targetPos, options = {}) {
    if (!targetPos) return false;
    const allowGravity = Boolean(options.allowGravity);
    const useSneak = options.sneak === true;
    const confirmTimeoutMs = typeof options.confirmTimeoutMs === 'number' ? options.confirmTimeoutMs : 180;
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

    const eyeX = bot.entity.position.x;
    const eyeY = bot.entity.position.y + 1.62;
    const eyeZ = bot.entity.position.z;
    const supports = findSolidNeighborSupports(bot, tx, ty, tz, options.preferAnchor || null).filter((s) => {
      const d = Math.hypot(s.faceCenter.x - eyeX, s.faceCenter.y - eyeY, s.faceCenter.z - eyeZ);
      return d <= 4.6;
    });
    if (supports.length === 0) return false;

    const item = findPlaceableBlock(bot, { allowGravity });
    if (!item) return false;

    placingBusy = true;
    setManualLookLock(true);

    try {
      const cdRemain = 45 - (Date.now() - lastPlaceAt);
      if (cdRemain > 0) {
        await sleep(cdRemain);
      }
      if (!isAlive() || isShuttingDown() || !bot.entity?.position) return false;

      if (useSneak) bot.setControlState('sneak', true);
      await equipBlockFast(bot, item);

      let confirmed = false;
      const maxAttempts = Math.max(2, Math.min(3, supports.length));
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        if (!isAlive() || isShuttingDown()) break;
        const sup = supports[attempt % supports.length];
        await smoothLookAtPoint(bot, sup.faceCenter, {
          sneaking: useSneak,
          jitter: true,
          stepMs: 18,
          minSteps: 2,
          maxSteps: 4,
          onLookStep: setLookTarget,
        });
        await waitAfterPhysicsTick(bot, 24);
        const ok = await placeFaceFastNoHang(bot, sup.refBlock, sup.faceVec, 300, 'ignore');
        confirmed = await waitForSolidBlockAt(bot, tx, ty, tz, confirmTimeoutMs);
        if (confirmed) break;
        if (ok) {
          const check = getBlockSafe(bot, tx, ty, tz);
          if (check && isSolidBlock(check)) {
            confirmed = true;
            break;
          }
        }
        if (attempt + 1 < maxAttempts) {
          await sleep(25);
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
   * 2. Bắc cầu nhanh qua khe nứt hoặc rãnh nước hẹp với đa mặt bám & xác nhận blockUpdate tức thì.
   */
  async function tryBridgeGap(opportunity) {
    if (!opportunity || !opportunity.canBridge) return false;
    if (!isAvailable({ allowGravity: false, minIntervalMs: 55 })) return false;
    if (!bot.entity || !bot.entity.position || !bot.entity.onGround) return false;

    const item = findPlaceableBlock(bot, { allowGravity: false });
    if (!item || item.count < opportunity.gapCells.length) return false;

    placingBusy = true;
    setManualLookLock(true);

    try {
      bot.clearControlStates();
      await equipBlockFast(bot, item);

      const { dir, gapCells } = opportunity;
      const forwardYaw = normalizeAngle(dir.yaw);
      const backYaw = normalizeAngle(Math.atan2(dir.dx, dir.dz));
      const dirSign = dir.dx !== 0 ? dir.dx : dir.dz;
      let anchorPos = { ...opportunity.anchor };

      log('BUILD', `Dùng ${item.name} bắc cầu ${gapCells.length} khối (chạy tới mép, quay người đặt thật)...`);

      for (let i = 0; i < gapCells.length; i++) {
        if (!isAlive() || isShuttingDown()) return false;

        const curItem = findPlaceableBlock(bot, { allowGravity: false });
        if (!curItem) break;
        await equipBlockFast(bot, curItem);

        const cell = gapCells[i];
        const supports = findSolidNeighborSupports(bot, cell.x, cell.y, cell.z, anchorPos);
        if (supports.length === 0) {
          recordFailure('mất khối neo cầu', cell);
          return false;
        }

        const anchorCenter = dir.dx !== 0 ? anchorPos.x + 0.5 : anchorPos.z + 0.5;
        const edgeCoord = anchorCenter + dirSign * 0.5;

        // Ở khối đầu tiên: đứng chạy thẳng ra gần mép khe hở rồi MỚI quay người 180° cúi nhìn xuống mặt tựa!
        if (i === 0) {
          const curC = dir.dx !== 0 ? bot.entity.position.x : bot.entity.position.z;
          const distFront = (edgeCoord - curC) * dirSign;
          if (distFront > 0.34) {
            bot.setControlState('sneak', false);
            await smoothLookAngles(bot, forwardYaw, -0.22, { stepMs: 18, minSteps: 2, maxSteps: 3, onLookStep: setLookTarget });
            bot.setControlState('forward', true);
            const runDeadline = Date.now() + 300;
            while (Date.now() < runDeadline && bot.entity?.position) {
              await sleep(14);
              const c = dir.dx !== 0 ? bot.entity.position.x : bot.entity.position.z;
              if ((edgeCoord - c) * dirSign <= 0.32) break;
            }
            bot.setControlState('forward', false);
          }
          await smoothLookAngles(bot, backYaw, -1.28, { stepMs: 22, minSteps: 3, maxSteps: 5, onLookStep: setLookTarget });
        }

        // Lùi ra sát mép (đứng lùi đoạn đầu, sau đó nháy ngồi đúng mép như người chơi bắc cầu Ninja!)
        const startBackC = dir.dx !== 0 ? bot.entity.position.x : bot.entity.position.z;
        if ((edgeCoord - startBackC) * dirSign > 0.22) {
          bot.setControlState('sneak', false);
          bot.setControlState('back', true);
          const standDeadline = Date.now() + 240;
          while (Date.now() < standDeadline && bot.entity?.position) {
            await sleep(14);
            const c = dir.dx !== 0 ? bot.entity.position.x : bot.entity.position.z;
            if ((edgeCoord - c) * dirSign <= 0.22) break;
          }
        }

        bot.setControlState('sneak', true);
        bot.setControlState('back', true);
        let prevBackC = dir.dx !== 0 ? bot.entity.position.x : bot.entity.position.z;
        let stalledTicks = 0;
        const edgeDeadline = Date.now() + 280;
        while (Date.now() < edgeDeadline && bot.entity?.position) {
          await sleep(14);
          const c = dir.dx !== 0 ? bot.entity.position.x : bot.entity.position.z;
          const overhang = (c - edgeCoord) * dirSign;
          if (overhang >= 0.11) break;
          if (Math.abs(c - prevBackC) < 0.008 && overhang >= 0.02) {
            stalledTicks++;
            if (stalledTicks >= 2) break;
          } else {
            stalledTicks = 0;
          }
          prevBackC = c;
        }
        bot.setControlState('back', false);
        await waitAfterPhysicsTick(bot, 32);

        let confirmed = false;
        const maxAttempts = Math.max(2, Math.min(3, supports.length));
        for (let attempt = 0; attempt < maxAttempts; attempt++) {
          const sup = supports[attempt % supports.length];
          await smoothLookAtPoint(bot, sup.faceCenter, {
            sneaking: true,
            jitter: true,
            stepMs: 18,
            minSteps: 2,
            maxSteps: 3,
            onLookStep: setLookTarget,
          });
          await waitAfterPhysicsTick(bot, 22);
          await placeFaceFastNoHang(bot, sup.refBlock, sup.faceVec, 280, 'ignore');
          confirmed = await waitForSolidBlockAt(bot, cell.x, cell.y, cell.z, 165);
          if (confirmed) break;
          if (attempt + 1 < maxAttempts) {
            await sleep(22);
          }
        }
        if (!confirmed) {
          // Chưa đặt được -> giữ ngồi kéo nhẹ về khối tựa an toàn rồi dừng!
          bot.setControlState('forward', true);
          await sleep(95);
          bot.setControlState('forward', false);
          recordFailure('đặt cầu thất bại', cell);
          return false;
        }
        recordSuccess();

        // Giữ ngồi ~1 nhịp cực ngắn cho tự nhiên rồi đứng dậy lùi sang khối mới (giữ nguyên tư thế quay lưng khi còn bắc tiếp!)
        await sleep(26);
        bot.setControlState('sneak', false);
        anchorPos = { x: cell.x, y: cell.y, z: cell.z };
        if (i + 1 < gapCells.length) {
          await smoothLookAngles(bot, backYaw, -1.28, { stepMs: 16, minSteps: 1, maxSteps: 2, onLookStep: setLookTarget });
          const nextCenter = dir.dx !== 0 ? cell.x + 0.5 : cell.z + 0.5;
          bot.setControlState('back', true);
          const stepDeadline = Date.now() + 210;
          while (Date.now() < stepDeadline && bot.entity?.position) {
            await sleep(14);
            const c = dir.dx !== 0 ? bot.entity.position.x : bot.entity.position.z;
            if ((c - nextCenter) * dirSign >= -0.08) break;
          }
          bot.setControlState('back', false);
        }
      }

      // Bắc xong hết -> quay đầu mượt về phía trước rồi bước thẳng sang bờ bên kia!
      await smoothLookAngles(bot, forwardYaw, -0.1, { stepMs: 20, minSteps: 2, maxSteps: 4, onLookStep: setLookTarget });
      bot.setControlState('sneak', false);
      bot.setControlState('forward', true);
      await sleep(170);
      bot.setControlState('forward', false);

      setLookTarget(forwardYaw, 0);
      return true;
    } catch (err) {
      bot.setControlState('forward', false);
      bot.setControlState('back', false);
      bot.setControlState('sneak', false);
      recordFailure(err?.message || 'bridge error');
      return false;
    } finally {
      try {
        bot.setControlState('sneak', false);
        bot.setControlState('forward', false);
        bot.setControlState('back', false);
      } catch {
        // ignore
      }
      setManualLookLock(false);
      placingBusy = false;
    }
  }

  /**
   * 3. Tạo bậc đệm nhanh vượt vách cao 2 khối.
   */
  async function tryPlaceStepBlock(opportunity) {
    if (!opportunity || !opportunity.canStep) return false;
    if (!isAvailable({ allowGravity: true, minIntervalMs: 55 })) return false;
    if (!bot.entity || !bot.entity.position || !bot.entity.onGround) return false;

    if (opportunity.mode === 'pillar_step') {
      const climbed = await tryPillarUpFast('tạo bậc vượt vách cao 2 khối');
      if (!climbed || !isAlive() || isShuttingDown()) return false;

      placingBusy = true;
      setManualLookLock(true);
      try {
        await bot.look(opportunity.dir.yaw, -0.1, true).catch(() => {});
        await sleep(20);
        bot.setControlState('forward', true);
        bot.setControlState('jump', true);
        await sleep(300);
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
      await waitUntilHorizontallySteady(bot, 50);
      await equipBlockFast(bot, item);

      const supports = findSolidNeighborSupports(
        bot,
        opportunity.stepPos.x,
        opportunity.stepPos.y,
        opportunity.stepPos.z,
        opportunity.floorPos
      );
      if (supports.length === 0) {
        return false;
      }

      let confirmed = false;
      const maxAttempts = Math.max(2, Math.min(3, supports.length));
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        const sup = supports[attempt % supports.length];
        await smoothLookAtPoint(bot, sup.faceCenter, {
          sneaking: false,
          jitter: true,
          stepMs: 18,
          minSteps: 2,
          maxSteps: 3,
          onLookStep: setLookTarget,
        });
        await waitAfterPhysicsTick(bot, 22);
        await placeFaceFastNoHang(bot, sup.refBlock, sup.faceVec, 300, 'ignore');
        confirmed = await waitForSolidBlockAt(bot, opportunity.stepPos.x, opportunity.stepPos.y, opportunity.stepPos.z, 180);
        if (confirmed) break;
        if (attempt + 1 < maxAttempts) {
          await sleep(25);
        }
      }

      if (!confirmed) {
        recordFailure('đặt bậc đệm thất bại', opportunity.stepPos);
        return false;
      }
      recordSuccess();
      log('BUILD', `Đã đặt nhanh 1 khối ${item.name} làm bậc đệm vượt vách cao 2 khối.`);

      await smoothLookAngles(bot, opportunity.dir.yaw, -0.1, { stepMs: 18, minSteps: 2, maxSteps: 3, onLookStep: setLookTarget });
      bot.setControlState('forward', true);
      bot.setControlState('jump', true);
      await sleep(300);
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
  equipBlockFast,
  placeFaceFastNoHang,
  findSolidNeighborSupports,
  findSolidNeighborSupport,
  detectBridgeOpportunity,
  detectTwoBlockStepOpportunity,
  createBlockPlacer,
};
