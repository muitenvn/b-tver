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
// Bộ đặt khối an toàn từ kho đồ:
// 1. Leo thoát hố (Pillar-Up) khi bị kẹt hố sâu / hang không có lối đi bộ
// 2. Bắc cầu ngắn (1-2 khối) qua khe hở / rãnh nước hẹp trên mặt đất
// 3. Tạo bậc đệm vượt vách cao 2 khối khi có mặt đất thoáng phía trên
// =============================================================================

// Chỉ dùng các khối xây dựng đặc thông dụng, tuyệt đối không đặt rương/lò/bàn chế tạo/đuốc/TNT
const SAFE_SOLID_BLOCK_NAMES = new Set([
  'dirt',
  'coarse_dirt',
  'rooted_dirt',
  'podzol',
  'mud',
  'cobblestone',
  'cobbled_deepslate',
  'stone',
  'deepslate',
  'andesite',
  'diorite',
  'granite',
  'tuff',
  'netherrack',
  'blackstone',
  'basalt',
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
  'bricks',
  'stone_bricks',
  'moss_block',
  'clay',
  'terracotta',
  'oak_log',
  'spruce_log',
  'birch_log',
  'jungle_log',
  'acacia_log',
  'dark_oak_log',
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
    const items = bot.inventory.items();
    if (!items || items.length === 0) return null;

    // Ưu tiên khối rẻ/phổ biến trước (đất, đá cuội...)
    for (let i = 0; i < BLOCK_PRIORITY.length; i++) {
      const found = items.find((it) => it && it.name === BLOCK_PRIORITY[i] && it.count > 0);
      if (found) return found;
    }

    // Các khối đặc an toàn khác
    const safeMatch = items.find((it) => it && SAFE_SOLID_BLOCK_NAMES.has(it.name) && it.count > 0);
    if (safeMatch) return safeMatch;

    if (allowGravity) {
      const gravMatch = items.find((it) => it && GRAVITY_FALLING_BLOCKS.has(it.name) && it.count > 0);
      if (gravMatch) return gravMatch;
    }
  } catch {
    // ignore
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
 * Phát hiện cơ hội bắc cầu ngắn (1-2 khối) qua khe hở hoặc rãnh nước hẹp phía trước,
 * với điều kiện phía bên kia có nền đất thoáng trời an toàn để bước lên.
 */
function detectBridgeOpportunity(bot, pos, yaw) {
  if (!pos) return null;
  const dir = snapToCardinal(yaw);
  const bx = Math.floor(pos.x);
  const by = Math.floor(pos.y + 0.15);
  const bz = Math.floor(pos.z);

  // Nền hiện tại dưới chân phải vững chắc (không đứng trên không/nước)
  const underSelf = getBlockSafe(bot, bx, by - 1, bz);
  if (!isSolidBlock(underSelf)) return null;

  // Kiểm tra khoảng trống ở vị trí by - 1 cho 1 hoặc 2 khối liên tiếp phía trước
  const gapCells = [];
  for (let step = 1; step <= 2; step++) {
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

  if (gapCells.length === 0 || gapCells.length > 2) return null;

  // Bờ bên kia (ngay sau khe 1-2 khối) phải là mặt đất thoáng trời đi được
  const landDist = gapCells.length + 1;
  const lx = bx + dir.dx * landDist;
  const lz = bz + dir.dz * landDist;
  const landCol = probeColumn3D(bot, lx, by, lz);
  if (landCol.kind !== 'flat' && landCol.kind !== 'step_up') {
    return null;
  }
  if (!isOpenToSky(bot, lx, landCol.nextY, lz, 18)) {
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
 * khi trên đỉnh vách là mặt đất thoáng trời an toàn.
 */
function detectTwoBlockStepOpportunity(bot, pos, yaw) {
  if (!pos) return null;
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

    // Đúng hình thái vách cao 2 khối, phía trên vách thoáng 2 tầng và thoáng trời
    if (
      isSolidBlock(wLow) &&
      isSolidBlock(wHigh) &&
      !isHazardBlock(wHigh) &&
      isPassableBlock(wTopFeet) &&
      isPassableBlock(wTopHead) &&
      isOpenToSky(bot, wx, by + 2, wz, 18)
    ) {
      // Vị trí đặt bậc đệm là ngay trước chân vách (wallDist - 1)
      const stepX = wx - dir.dx;
      const stepZ = wz - dir.dz;

      // Nếu vách cách 2 bước (step ở khoảng cách 1 trước mặt): đặt trực tiếp trước chân vách
      // Nếu vách cách 1 bước (step trùng ô đang đứng): nhảy đặt dưới chân để leo lên!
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

  function isAvailable(options = {}) {
    if (placingBusy || !isAlive() || isShuttingDown()) return false;
    const now = Date.now();
    if (now < placeDisabledUntil) return false;
    if (now - lastPlaceAt < 480) return false;
    return Boolean(findPlaceableBlock(bot, options));
  }

  function recordFailure(reason) {
    consecutiveFailures++;
    lastPlaceAt = Date.now();
    if (consecutiveFailures >= 2) {
      placeDisabledUntil = Date.now() + 45000;
      consecutiveFailures = 0;
      log(
        'BUILD',
        `Máy chủ chặn đặt khối hoặc lỗi lặp (${reason}) — tạm tắt đặt khối 45 giây để chuyển sang tìm đường vòng/đào thoát.`
      );
    }
  }

  function recordSuccess() {
    consecutiveFailures = 0;
    lastPlaceAt = Date.now();
  }

  /**
   * 1. Leo thoát hố (Pillar-Up): nhảy và đặt 1 khối an toàn ngay dưới chân.
   */
  async function tryPillarUp(reasonLabel = 'leo thoát hố') {
    if (!isAvailable({ allowGravity: true })) return false;
    if (!bot.entity || !bot.entity.position || !bot.entity.onGround) return false;

    const item = findPlaceableBlock(bot, { allowGravity: true });
    if (!item) return false;

    const pos = bot.entity.position;
    const bx = Math.floor(pos.x);
    const by = Math.floor(pos.y + 0.15);
    const bz = Math.floor(pos.z);

    const floorBlk = getBlockSafe(bot, bx, by - 1, bz);
    const head1 = getBlockSafe(bot, bx, by + 2, bz);
    const head2 = getBlockSafe(bot, bx, by + 3, bz);

    // Cần nền cứng dưới chân và khoảng trống phía trên để nhảy lên không cụng đầu
    if (!isSolidBlock(floorBlk) || !isPassableBlock(head1) || !isPassableBlock(head2)) {
      return false;
    }

    placingBusy = true;
    setManualLookLock(true);

    try {
      bot.clearControlStates();
      await bot.equip(item, 'hand');

      // Căn nhẹ về tâm khối hiện tại để không hụt chân khi nhảy đặt khối
      const centerYaw = Math.atan2(-(bx + 0.5 - pos.x), -(bz + 0.5 - pos.z));
      if (Math.hypot(bx + 0.5 - pos.x, bz + 0.5 - pos.z) > 0.24) {
        await bot.look(centerYaw, 0.35, false).catch(() => {});
        bot.setControlState('forward', true);
        await sleep(160);
        bot.setControlState('forward', false);
      }

      // Nhìn mượt xuống chân rồi nhảy đặt khối lên mặt trên của khối nền
      const downPitch = Math.PI / 2 - 0.08;
      await bot.look(bot.entity.yaw, downPitch, false).catch(() => {});
      await sleep(randomInt(90, 150));

      if (!isAlive() || isShuttingDown()) return false;

      const startY = bot.entity.position.y;
      bot.setControlState('jump', true);

      // Chờ bot bật lên đủ khoảng trống để đặt khối dưới chân
      let placed = false;
      const jumpStart = Date.now();
      while (Date.now() - jumpStart < 480) {
        await sleep(55);
        if (!bot.entity || !bot.entity.position) break;
        if (bot.entity.position.y >= startY + 0.85) {
          const refBlock = getBlockSafe(bot, bx, by - 1, bz);
          if (refBlock && isSolidBlock(refBlock)) {
            await bot.placeBlock(refBlock, new Vec3(0, 1, 0));
            placed = true;
          }
          break;
        }
      }

      bot.setControlState('jump', false);
      await sleep(randomInt(160, 260));

      if (placed) {
        log('BUILD', `Đã đặt 1 khối ${item.name} dưới chân (${reasonLabel}).`);
        recordSuccess();
        setLookTarget(bot.entity.yaw, -0.1);
        return true;
      }

      recordFailure('không đủ độ cao nhảy');
      return false;
    } catch (err) {
      bot.setControlState('jump', false);
      recordFailure(err?.message || 'pillar error');
      return false;
    } finally {
      setManualLookLock(false);
      placingBusy = false;
    }
  }

  /**
   * 2. Bắc cầu ngắn (1-2 khối) qua khe nứt hoặc rãnh nước hẹp với chế độ sneak chống rơi.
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
      log('BUILD', `Dùng ${item.name} bắc cầu ngắn ${gapCells.length} khối vượt khe hở...`);

      for (let i = 0; i < gapCells.length; i++) {
        if (!isAlive() || isShuttingDown()) return false;

        // Đảm bảo vẫn cầm khối không rơi
        const curItem = findPlaceableBlock(bot, { allowGravity: false });
        if (!curItem) break;
        if (!bot.heldItem || bot.heldItem.name !== curItem.name) {
          await bot.equip(curItem, 'hand');
        }

        const cell = gapCells[i];
        const refBlock = getBlockSafe(bot, anchorPos.x, anchorPos.y, anchorPos.z);
        if (!refBlock || !isSolidBlock(refBlock)) {
          recordFailure('mất khối neo cầu');
          return false;
        }

        // Tiến nhẹ sát mép khối hiện tại (đang giữ sneak nên không rơi được)
        const edgeX = anchorPos.x + 0.5 + dir.dx * 0.42;
        const edgeZ = anchorPos.z + 0.5 + dir.dz * 0.42;
        const distEdge = Math.hypot(edgeX - bot.entity.position.x, edgeZ - bot.entity.position.z);
        if (distEdge > 0.22) {
          const walkYaw = Math.atan2(-(edgeX - bot.entity.position.x), -(edgeZ - bot.entity.position.z));
          await bot.look(walkYaw, 0.55, false).catch(() => {});
          bot.setControlState('forward', true);
          await sleep(Math.min(480, Math.max(180, Math.round(distEdge * 520))));
          bot.setControlState('forward', false);
        }

        // Xoay đầu mượt nhìn mặt bên của khối neo rồi đặt khối nối cầu
        const faceTarget = new Vec3(
          anchorPos.x + 0.5 + dir.dx * 0.5,
          anchorPos.y + 0.5,
          anchorPos.z + 0.5 + dir.dz * 0.5
        );
        await bot.lookAt(faceTarget, false).catch(() => {});
        await sleep(randomInt(120, 210));

        await bot.placeBlock(refBlock, new Vec3(dir.dx, 0, dir.dz));
        recordSuccess();
        await sleep(randomInt(420, 620));

        // Bước nhẹ lên khối vừa đặt (vẫn giữ sneak)
        anchorPos = { x: cell.x, y: cell.y, z: cell.z };
        await bot.look(dir.yaw, 0.15, false).catch(() => {});
        bot.setControlState('forward', true);
        await sleep(340);
        bot.setControlState('forward', false);
      }

      // Bước hẳn sang bờ bên kia rồi bỏ sneak
      await bot.look(dir.yaw, 0, false).catch(() => {});
      bot.setControlState('sneak', false);
      bot.setControlState('forward', true);
      await sleep(380);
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

    // Nếu đang đứng ngay sát chân vách (wallDist === 1) -> dùng pillar-up rồi nhảy tiến lên đỉnh vách!
    if (opportunity.mode === 'pillar_step') {
      const climbed = await tryPillarUp('tạo bậc vượt vách cao 2 khối');
      if (!climbed || !isAlive() || isShuttingDown()) return false;

      placingBusy = true;
      setManualLookLock(true);
      try {
        await bot.look(opportunity.dir.yaw, -0.18, false).catch(() => {});
        bot.setControlState('forward', true);
        bot.setControlState('jump', true);
        await sleep(460);
        bot.setControlState('jump', false);
        bot.setControlState('forward', false);
        setLookTarget(opportunity.dir.yaw, 0);
        return true;
      } finally {
        setManualLookLock(false);
        placingBusy = false;
      }
    }

    // Vách cách 2 bước -> đặt 1 khối làm bậc đệm ở ô cách 1 bước phía trước rồi nhảy leo 2 bậc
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
      await bot.lookAt(topCenter, false).catch(() => {});
      await sleep(randomInt(120, 200));

      await bot.placeBlock(floorBlk, new Vec3(0, 1, 0));
      recordSuccess();
      log('BUILD', `Đã đặt 1 khối ${item.name} làm bậc đệm vượt vách cao 2 khối.`);

      await sleep(randomInt(220, 340));
      await bot.look(opportunity.dir.yaw, -0.16, false).catch(() => {});
      bot.setControlState('forward', true);
      bot.setControlState('jump', true);
      await sleep(440);
      bot.setControlState('jump', false);
      bot.setControlState('forward', false);

      setLookTarget(opportunity.dir.yaw, -0.08);
      return true;
    } catch (err) {
      bot.setControlState('forward', false);
      bot.setControlState('jump', false);
      recordFailure(err?.message || 'step error');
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
  }

  return {
    isBusy: () => placingBusy,
    isAvailable,
    tryPillarUp,
    tryBridgeGap,
    tryPlaceStepBlock,
    reset,
  };
}

module.exports = {
  SAFE_SOLID_BLOCK_NAMES,
  GRAVITY_FALLING_BLOCKS,
  findPlaceableBlock,
  detectBridgeOpportunity,
  detectTwoBlockStepOpportunity,
  createBlockPlacer,
};
