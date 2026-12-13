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

    // Ưu tiên khối rẻ/phổ biến trước (đất, đá cuội...)
    for (let i = 0; i < BLOCK_PRIORITY.length; i++) {
      const found = all.find((it) => it && it.name === BLOCK_PRIORITY[i] && it.count > 0);
      if (found) return found;
    }

    // Các khối đặc an toàn khác
    const safeMatch = all.find((it) => it && SAFE_SOLID_BLOCK_NAMES.has(it.name) && it.count > 0);
    if (safeMatch) return safeMatch;

    if (allowGravity) {
      const gravMatch = all.find((it) => it && GRAVITY_FALLING_BLOCKS.has(it.name) && it.count > 0);
      if (gravMatch) return gravMatch;
    }
  } catch {
    // ignore
  }

  return null;
}

function hasPlaceableBlock(bot, options = {}) {
  return Boolean(findPlaceableBlock(bot, options));
}

/**
 * Đặt khối tốc độ cao KHÔNG BAO GIỜ treo 5 giây như bot.placeBlock mặc định của Mineflayer.
 */
async function placeFaceFastNoHang(bot, refBlock, faceVec, timeoutMs = 200) {
  if (!bot || !refBlock) return false;
  const vec =
    faceVec && typeof faceVec.plus === 'function'
      ? faceVec
      : new Vec3(Number(faceVec?.x) || 0, Number(faceVec?.y) || 0, Number(faceVec?.z) || 0);
  try {
    if (typeof bot._genericPlace === 'function') {
      await Promise.race([
        bot._genericPlace(refBlock, vec, { forceLook: true, swingArm: 'right' }),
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
 * Tìm một khối nền đặc liền kề xung quanh (x, y, z) để bám mặt đặt khối vào vị trí (x, y, z).
 * Ưu tiên: mặt dưới -> 4 mặt bên -> mặt trên.
 */
function findSolidNeighborSupport(bot, x, y, z) {
  const offsets = [
    { dx: 0, dy: -1, dz: 0, face: new Vec3(0, 1, 0) },
    { dx: 1, dy: 0, dz: 0, face: new Vec3(-1, 0, 0) },
    { dx: -1, dy: 0, dz: 0, face: new Vec3(1, 0, 0) },
    { dx: 0, dy: 0, dz: 1, face: new Vec3(0, 0, -1) },
    { dx: 0, dy: 0, dz: -1, face: new Vec3(0, 0, 1) },
    { dx: 0, dy: 1, dz: 0, face: new Vec3(0, -1, 0) },
  ];
  for (let i = 0; i < offsets.length; i++) {
    const o = offsets[i];
    const rx = x + o.dx;
    const ry = y + o.dy;
    const rz = z + o.dz;
    const refBlock = getBlockSafe(bot, rx, ry, rz);
    if (refBlock && isSolidBlock(refBlock) && !isHazardBlock(refBlock)) {
      return {
        refBlock,
        faceVec: o.face,
        faceCenter: new Vec3(
          rx + 0.5 + o.face.x * 0.5,
          ry + 0.5 + o.face.y * 0.5,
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
  const failedCoordCache = new Map(); // key "x,y,z" -> expiresAt (15s)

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

  function markCoordBlocked(x, y, z, ttlMs = 15000) {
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
      markCoordBlocked(coord.x, coord.y, coord.z, 15000);
    }
    if (consecutiveFailures >= 4) {
      placeDisabledUntil = Date.now() + 6000;
      consecutiveFailures = 0;
      log(
        'BUILD',
        `Tạm nghỉ đặt khối 6 giây do lỗi liên tiếp (${reason}) — tiếp tục tìm đường vòng hoặc đào.`
      );
    }
  }

  function recordSuccess() {
    consecutiveFailures = 0;
    lastPlaceAt = Date.now();
  }

  /**
   * 1. Leo cao nhanh (Pillar-Up Fast): nhìn THẲNG XUỐNG (-PI/2), nhảy và đặt khối dưới chân
   * bằng _genericPlace không treo 5s. Hoạt động tốt cả ngoài trời lẫn trong hang động!
   */
  async function tryPillarUpFast(reasonLabel = 'leo cao') {
    if (!isAvailable({ allowGravity: true, minIntervalMs: 120 })) return false;
    if (!bot.entity || !bot.entity.position || !bot.entity.onGround) return false;

    const item = findPlaceableBlock(bot, { allowGravity: true });
    if (!item) return false;

    const pos = bot.entity.position;
    const bx = Math.floor(pos.x);
    const by = Math.floor(pos.y + 0.15);
    const bz = Math.floor(pos.z);

    if (isCoordBlocked(bx, by, bz)) return false;

    const floorBlk = getBlockSafe(bot, bx, by - 1, bz);
    const head1 = getBlockSafe(bot, bx, by + 2, bz);
    // Cần nền cứng dưới chân và tối thiểu 1 ô thoáng ngay trên đầu (by + 2) để nâng chân lên by + 1
    if (!isSolidBlock(floorBlk) || !isPassableBlock(head1)) {
      return false;
    }

    placingBusy = true;
    setManualLookLock(true);

    try {
      bot.clearControlStates();
      if (bot.heldItem?.name !== item.name) {
        await bot.equip(item, 'hand');
      }

      // Căn nhẹ về tâm khối hiện tại để không hụt chân khi nhảy đặt khối
      const offX = bx + 0.5 - bot.entity.position.x;
      const offZ = bz + 0.5 - bot.entity.position.z;
      if (Math.hypot(offX, offZ) > 0.28) {
        const centerYaw = Math.atan2(-offX, -offZ);
        await bot.look(centerYaw, -0.35, true).catch(() => {});
        bot.setControlState('forward', true);
        await sleep(110);
        bot.setControlState('forward', false);
      }

      // QUAN TRỌNG: Trong Mineflayer, -Math.PI / 2 là nhìn THẲNG XUỐNG CHÂN (+Math.PI / 2 là nhìn lên trời!)
      const downPitch = -Math.PI / 2 + 0.03;
      const curYaw = bot.entity ? bot.entity.yaw : 0;
      setLookTarget(curYaw, downPitch);
      await bot.look(curYaw, downPitch, true).catch(() => {});
      await sleep(35);

      if (!isAlive() || isShuttingDown() || !bot.entity?.position) return false;

      const startY = bot.entity.position.y;
      bot.setControlState('jump', true);

      // Polling tốc độ cao 25ms để đặt khối ngay khoảnh khắc chân rời khỏi khối (y >= startY + 0.76)
      let placed = false;
      const jumpStart = Date.now();
      while (Date.now() - jumpStart < 460) {
        await sleep(25);
        if (!bot.entity || !bot.entity.position) break;
        if (bot.entity.position.y >= startY + 0.76) {
          const refBlock = getBlockSafe(bot, bx, by - 1, bz);
          if (refBlock && isSolidBlock(refBlock)) {
            placed = await placeFaceFastNoHang(bot, refBlock, new Vec3(0, 1, 0), 200);
          }
          break;
        }
      }

      bot.setControlState('jump', false);
      await sleep(110);

      // Xác minh kết quả thực tế (khối mới đã xuất hiện tại by hoặc chân bot đã lên cao hơn >= 0.7 block)
      const placedBlk = getBlockSafe(bot, bx, by, bz);
      const actuallyClimbed =
        (placedBlk && isSolidBlock(placedBlk)) ||
        (bot.entity?.position && bot.entity.position.y >= startY + 0.72);

      if (placed && actuallyClimbed) {
        log('BUILD', `Đã nhảy đặt 1 khối ${item.name} dưới chân (${reasonLabel}).`);
        recordSuccess();
        setLookTarget(curYaw, 0);
        return true;
      }

      recordFailure(placed ? 'máy chủ hoàn tác khối' : 'không đủ độ cao nhảy', { x: bx, y: by, z: bz });
      return false;
    } catch (err) {
      bot.setControlState('jump', false);
      recordFailure(err?.message || 'pillar error', { x: bx, y: by, z: bz });
      return false;
    } finally {
      try {
        bot.setControlState('jump', false);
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
   */
  async function tryPlaceBlockAt(targetPos, options = {}) {
    if (!targetPos) return false;
    const allowGravity = Boolean(options.allowGravity);
    const useSneak = options.sneak !== false;
    if (!isAvailable({ allowGravity, minIntervalMs: 100 })) return false;
    if (!bot.entity || !bot.entity.position) return false;

    const tx = Math.floor(targetPos.x);
    const ty = Math.floor(targetPos.y);
    const tz = Math.floor(targetPos.z);

    if (isCoordBlocked(tx, ty, tz)) return false;

    const existing = getBlockSafe(bot, tx, ty, tz);
    if (existing && isSolidBlock(existing)) {
      return true;
    }

    const support = findSolidNeighborSupport(bot, tx, ty, tz);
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
      if (useSneak) bot.setControlState('sneak', true);
      if (bot.heldItem?.name !== item.name) {
        await bot.equip(item, 'hand');
      }
      if (typeof bot.lookAt === 'function') {
        await bot.lookAt(support.faceCenter, true).catch(() => {});
      }
      await sleep(30);

      const ok = await placeFaceFastNoHang(bot, support.refBlock, support.faceVec, 200);
      await sleep(55);

      const after = getBlockSafe(bot, tx, ty, tz);
      if (ok && (!after || isSolidBlock(after))) {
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
   * 2. Bắc cầu ngắn (1-3 khối) qua khe nứt hoặc rãnh nước hẹp với chế độ sneak chống rơi.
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
      await bot.equip(item, 'hand');

      const { dir, gapCells } = opportunity;
      let anchorPos = { ...opportunity.anchor };

      bot.setControlState('sneak', true);
      log('BUILD', `Dùng ${item.name} bắc cầu ${gapCells.length} khối vượt khe hở...`);

      for (let i = 0; i < gapCells.length; i++) {
        if (!isAlive() || isShuttingDown()) return false;

        const curItem = findPlaceableBlock(bot, { allowGravity: false });
        if (!curItem) break;
        if (!bot.heldItem || bot.heldItem.name !== curItem.name) {
          await bot.equip(curItem, 'hand');
        }

        const cell = gapCells[i];
        const refBlock = getBlockSafe(bot, anchorPos.x, anchorPos.y, anchorPos.z);
        if (!refBlock || !isSolidBlock(refBlock)) {
          recordFailure('mất khối neo cầu', cell);
          return false;
        }

        // Tiến nhẹ sát mép khối hiện tại (đang giữ sneak nên không rơi được)
        const edgeX = anchorPos.x + 0.5 + dir.dx * 0.42;
        const edgeZ = anchorPos.z + 0.5 + dir.dz * 0.42;
        const distEdge = Math.hypot(edgeX - bot.entity.position.x, edgeZ - bot.entity.position.z);
        if (distEdge > 0.22) {
          const walkYaw = Math.atan2(-(edgeX - bot.entity.position.x), -(edgeZ - bot.entity.position.z));
          await bot.look(walkYaw, -0.55, true).catch(() => {});
          bot.setControlState('forward', true);
          await sleep(Math.min(340, Math.max(120, Math.round(distEdge * 400))));
          bot.setControlState('forward', false);
        }

        const faceTarget = new Vec3(
          anchorPos.x + 0.5 + dir.dx * 0.5,
          anchorPos.y + 0.5,
          anchorPos.z + 0.5 + dir.dz * 0.5
        );
        await bot.lookAt(faceTarget, true).catch(() => {});
        await sleep(randomInt(45, 85));

        const ok = await placeFaceFastNoHang(bot, refBlock, new Vec3(dir.dx, 0, dir.dz), 200);
        if (!ok) {
          recordFailure('đặt cầu thất bại', cell);
          return false;
        }
        recordSuccess();
        await sleep(randomInt(120, 190));

        // Bước nhẹ lên khối vừa đặt (vẫn giữ sneak)
        anchorPos = { x: cell.x, y: cell.y, z: cell.z };
        await bot.look(dir.yaw, -0.12, true).catch(() => {});
        bot.setControlState('forward', true);
        await sleep(240);
        bot.setControlState('forward', false);
      }

      // Bước hẳn sang bờ bên kia rồi bỏ sneak
      await bot.look(dir.yaw, 0, true).catch(() => {});
      bot.setControlState('sneak', false);
      bot.setControlState('forward', true);
      await sleep(280);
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
        bot.setControlState('forward', true);
        bot.setControlState('jump', true);
        await sleep(360);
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
      await bot.equip(item, 'hand');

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
      await sleep(randomInt(50, 95));

      const ok = await placeFaceFastNoHang(bot, floorBlk, new Vec3(0, 1, 0), 200);
      if (!ok) {
        recordFailure('đặt bậc đệm thất bại', opportunity.stepPos);
        return false;
      }
      recordSuccess();
      log('BUILD', `Đã đặt 1 khối ${item.name} làm bậc đệm vượt vách cao 2 khối.`);

      await sleep(randomInt(110, 170));
      await bot.look(opportunity.dir.yaw, -0.1, true).catch(() => {});
      bot.setControlState('forward', true);
      bot.setControlState('jump', true);
      await sleep(360);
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
