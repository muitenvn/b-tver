'use strict';

const { Vec3 } = require('vec3');
const {
  normalizeAngle,
  getBlockSafe,
  isPassableBlock,
  isSolidBlock,
  isSafeNaturalDigBlock,
  isClimbableBlock,
  isOpenGateOrDoor,
  isHandOpenableDoorOrGate,
} = require('./navigation3d');
const { hasPlaceableBlock } = require('./blockPlacer');
const { selectBestClutchItem, hasZeroDamageMlgItem } = require('./pvpSkills');
const { digBlockReliably } = require('./digHelper');

// =============================================================================
// Bộ thực thi lộ trình 3D hợp nhất (Unified 3D Path Executor):
// Thực thi mượt mọi đốt hành động của A* 3D:
//   walk | step_up | parkour | pillar_up | bridge | dig_move | dig_step_up | mlg_drop | open_door | climb_up | climb_down
// Dùng chung cho cả Lệnh (!den, !goto, !dao, !ve, !vutdo) lẫn Truy đuổi PvP (với cơ chế hủy tức thì khi áp sát)!
// =============================================================================

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getAllInventoryItems(bot) {
  if (!bot?.inventory) return [];
  try {
    const items = typeof bot.inventory.items === 'function' ? bot.inventory.items() : [];
    return bot.heldItem ? [bot.heldItem, ...items] : items;
  } catch {
    return [];
  }
}

function hasToolByKeyword(bot, keyword) {
  const all = getAllInventoryItems(bot);
  return all.some((it) => it && typeof it.name === 'string' && it.name.includes(keyword));
}

function hasPickaxeInInventory(bot) {
  return hasToolByKeyword(bot, 'pickaxe');
}

function createPathExecutor(bot, deps) {
  const {
    log,
    isAlive,
    isShuttingDown,
    blockPlacer,
    equipBestToolForBlock,
    setManualLookLock,
    setLookTarget,
    triggerShortJump,
  } = deps;

  let actionBusy = false;
  let diggingNow = false;
  let actionToken = 0;
  let lastActionResult = null; // null | { ok: boolean, at: number, action: string }
  let lastParkourJumpAt = 0;
  const failedDigCoords = new Map(); // key "x,y,z" -> expiresAt

  function coordKey(x, y, z) {
    return `${Math.floor(x)},${Math.floor(y)},${Math.floor(z)}`;
  }

  function isCoordBlocked(x, y, z, now = Date.now()) {
    if (blockPlacer && typeof blockPlacer.isCoordBlocked === 'function' && blockPlacer.isCoordBlocked(x, y, z, now)) {
      return true;
    }
    const key = coordKey(x, y, z);
    const exp = failedDigCoords.get(key);
    if (!exp) return false;
    if (now >= exp) {
      failedDigCoords.delete(key);
      return false;
    }
    return true;
  }

  function markDigBlocked(x, y, z, ttlMs = 15000) {
    const now = Date.now();
    if (failedDigCoords.size > 64) {
      for (const [k, exp] of failedDigCoords.entries()) {
        if (now >= exp) failedDigCoords.delete(k);
      }
    }
    failedDigCoords.set(coordKey(x, y, z), now + ttlMs);
  }

  /**
   * Lấy khả năng di chuyển thực tế theo kho đồ hiện tại (chạy < 0.05ms).
   */
  function getMovementCapabilities() {
    const all = getAllInventoryItems(bot);
    let hasPickaxe = false;
    let hasShovel = false;
    let hasAxe = false;
    let hasHoe = false;
    let hasShears = false;

    for (let i = 0; i < all.length; i++) {
      const n = all[i]?.name;
      if (typeof n !== 'string') continue;
      if (n.includes('pickaxe')) hasPickaxe = true;
      else if (n.includes('shovel')) hasShovel = true;
      else if (n.includes('_axe') || n === 'axe') hasAxe = true;
      else if (n.includes('_hoe') || n === 'hoe') hasHoe = true;
      else if (n === 'shears') hasShears = true;
    }

    return {
      hasBlocks: hasPlaceableBlock(bot, { allowGravity: false }),
      hasAnyBlocks: hasPlaceableBlock(bot, { allowGravity: true }),
      hasMlgWater: hasZeroDamageMlgItem(bot),
      hasPickaxe,
      hasShovel,
      hasAxe,
      hasHoe,
      hasShears,
    };
  }

  /**
   * Hủy tức thì hành động di chuyển đang chạy (ví dụ: khi kẻ địch PvP bất ngờ lọt vào tầm chém trực diện <= 4.5 block!).
   */
  function abortCurrentAction() {
    actionToken++;
    if (diggingNow && typeof bot.stopDigging === 'function') {
      try {
        bot.stopDigging();
      } catch {
        // ignore
      }
    }
    diggingNow = false;
    actionBusy = false;
    try {
      bot.setControlState('sneak', false);
      bot.setControlState('jump', false);
    } catch {
      // ignore
    }
    setManualLookLock(false);
  }

  async function runPillarUpAsync(wp, myToken, onComplete) {
    actionBusy = true;
    try {
      if (!blockPlacer || typeof blockPlacer.tryPillarUpFast !== 'function') {
        onComplete?.(false);
        return;
      }
      const ok = await blockPlacer.tryPillarUpFast('leo cao theo lộ trình 3D');
      if (myToken !== actionToken) return;
      lastActionResult = { ok, at: Date.now(), action: 'pillar_up' };
      onComplete?.(ok);
    } catch {
      if (myToken === actionToken) {
        lastActionResult = { ok: false, at: Date.now(), action: 'pillar_up' };
        onComplete?.(false);
      }
    } finally {
      if (myToken === actionToken) {
        actionBusy = false;
      }
    }
  }

  async function runBridgeStepAsync(wp, myToken, onComplete) {
    actionBusy = true;
    setManualLookLock(true);
    try {
      if (!wp.placePos || !blockPlacer || typeof blockPlacer.tryPlaceBlockAt !== 'function') {
        onComplete?.(false);
        return;
      }
      if (!bot.entity?.position) {
        onComplete?.(false);
        return;
      }

      const targetX = wp.placePos.x + 0.5;
      const targetZ = wp.placePos.z + 0.5;
      const pos = bot.entity.position;
      const anchorX = Math.floor(pos.x);
      const anchorY = Math.floor(wp.placePos.y);
      const anchorZ = Math.floor(pos.z);
      const dirX = Math.sign(wp.placePos.x - anchorX);
      const dirZ = Math.sign(wp.placePos.z - anchorZ);
      const hasCardDir = dirX !== 0 || dirZ !== 0;

      // Mục tiêu mép nhô khi giữ sneak (+0.68 từ tâm khối đang đứng) để lộ rõ mặt bên của khối tựa
      const rimX = hasCardDir ? anchorX + 0.5 + dirX * 0.68 : targetX;
      const rimZ = hasCardDir ? anchorZ + 0.5 + dirZ * 0.68 : targetZ;
      const preferAnchor = hasCardDir ? { x: anchorX, y: anchorY, z: anchorZ } : null;

      const rimYaw = Math.atan2(-(rimX - pos.x), -(rimZ - pos.z));
      bot.clearControlStates();
      bot.setControlState('sneak', true);
      setLookTarget(rimYaw, -0.55);
      await bot.look(rimYaw, -0.55, true).catch(() => {});

      // Tiến nhanh sát mép khối (sneak khóa rơi, giới hạn 380ms / 2 tick kìm là đặt khối ngay)
      const approachStart = Date.now();
      let prevX = pos.x;
      let prevZ = pos.z;
      let stalledTicks = 0;
      const initialRimDist = Math.hypot(rimX - pos.x, rimZ - pos.z);
      if (initialRimDist > 0.26) {
        bot.setControlState('forward', true);
        let lastAimYaw = rimYaw;
        while (Date.now() - approachStart < 380) {
          if (myToken !== actionToken || !isAlive() || isShuttingDown() || !bot.entity?.position) break;
          await sleep(15);
          const cur = bot.entity?.position;
          if (!cur) break;
          const rimDist = Math.hypot(rimX - cur.x, rimZ - cur.z);
          if (rimDist <= 0.26) break;
          const moved = Math.hypot(cur.x - prevX, cur.z - prevZ);
          if (moved < 0.012) {
            stalledTicks++;
            if (stalledTicks >= 2) break;
          } else {
            stalledTicks = 0;
          }
          prevX = cur.x;
          prevZ = cur.z;
          const stepYaw = Math.atan2(-(rimX - cur.x), -(rimZ - cur.z));
          if (Math.abs(normalizeAngle(stepYaw - lastAimYaw)) > 0.18) {
            lastAimYaw = stepYaw;
            await bot.look(stepYaw, -0.55, true).catch(() => {});
          }
        }
        bot.setControlState('forward', false);
      }

      // Chờ tắt quán tính cực ngắn trước khi đặt trực tiếp
      await sleep(20);
      if (myToken !== actionToken || !isAlive() || isShuttingDown()) return;

      const placed = await blockPlacer.tryPlaceBlockAt(wp.placePos, {
        allowGravity: false,
        sneak: true,
        keepSneak: true,
        preferAnchor,
        confirmTimeoutMs: 180,
      });
      if (myToken !== actionToken) return;

      // Chỉ bước tiếp lên cầu khi server đã xác nhận khối cứng thật sự tồn tại
      const placedBlock = getBlockSafe(bot, wp.placePos.x, wp.placePos.y, wp.placePos.z);
      const confirmedSolid = Boolean(placed && placedBlock && isSolidBlock(placedBlock));

      if (confirmedSolid) {
        setManualLookLock(true);
        const curPos = bot.entity?.position || pos;
        const stepYaw = Math.atan2(-(targetX - curPos.x), -(targetZ - curPos.z));
        setLookTarget(stepYaw, -0.12);
        await bot.look(stepYaw, -0.12, true).catch(() => {});
        bot.setControlState('sneak', true);
        bot.setControlState('forward', true);

        const walkStart = Date.now();
        while (Date.now() - walkStart < 320) {
          if (myToken !== actionToken || !isAlive() || isShuttingDown() || !bot.entity?.position) break;
          await sleep(15);
          const cur = bot.entity?.position;
          if (!cur) break;
          if (Math.hypot(targetX - cur.x, targetZ - cur.z) <= 0.36) break;
        }
        bot.setControlState('forward', false);
        bot.setControlState('sneak', false);
        lastActionResult = { ok: true, at: Date.now(), action: 'bridge' };
        onComplete?.(true);
      } else {
        bot.setControlState('forward', false);
        bot.setControlState('sneak', false);
        lastActionResult = { ok: false, at: Date.now(), action: 'bridge' };
        onComplete?.(false);
      }
    } catch {
      if (myToken === actionToken) {
        try {
          bot.setControlState('sneak', false);
          bot.setControlState('forward', false);
        } catch {
          // ignore
        }
        lastActionResult = { ok: false, at: Date.now(), action: 'bridge' };
        onComplete?.(false);
      }
    } finally {
      if (myToken === actionToken) {
        try {
          bot.setControlState('sneak', false);
          bot.setControlState('forward', false);
        } catch {
          // ignore
        }
        setManualLookLock(false);
        actionBusy = false;
      }
    }
  }

  async function runDigStepAsync(wp, myToken, onComplete) {
    actionBusy = true;
    diggingNow = true;
    setManualLookLock(true);
    try {
      const blocksToDig = Array.isArray(wp.digBlocks) ? wp.digBlocks : [];
      if (blocksToDig.length === 0) {
        onComplete?.(true);
        return;
      }

      bot.clearControlStates();

      for (let i = 0; i < blocksToDig.length; i++) {
        if (myToken !== actionToken || !isAlive() || isShuttingDown()) return;
        const bc = blocksToDig[i];
        const blk = getBlockSafe(bot, bc.x, bc.y, bc.z);
        if (!blk || isPassableBlock(blk)) continue;

        if (!isSafeNaturalDigBlock(bot, blk, bc.x, bc.y, bc.z)) {
          markDigBlocked(bc.x, bc.y, bc.z, 15000);
          lastActionResult = { ok: false, at: Date.now(), action: wp.action };
          onComplete?.(false);
          return;
        }

        if (typeof equipBestToolForBlock === 'function') {
          await Promise.resolve(equipBestToolForBlock(bot, blk)).catch(() => {});
        }
        if (myToken !== actionToken || !isAlive() || isShuttingDown()) return;

        // Đào liên tục đúng thời gian thực của công cụ + biên độ TPS server (không cắt ngang nửa chừng!)
        const digRes = await digBlockReliably(bot, blk, {
          isAlive,
          isShuttingDown,
          getBlockSafe,
          isPassableBlock,
          setManualLookLock,
          shouldAbort: () => myToken !== actionToken || !isAlive() || isShuttingDown(),
          hardMaxMs: 28000,
          maxAttempts: 2,
        });

        if (myToken !== actionToken) return;

        const afterBlk = getBlockSafe(bot, bc.x, bc.y, bc.z);
        if (!digRes.broken && afterBlk && !isPassableBlock(afterBlk)) {
          if (!digRes.aborted) {
            markDigBlocked(bc.x, bc.y, bc.z, 15000);
          }
          lastActionResult = { ok: false, at: Date.now(), action: wp.action };
          onComplete?.(false);
          return;
        }
      }

      // Đập xong: bước thẳng vào ô vừa mở (kèm nhảy nếu là dig_step_up!)
      if (myToken === actionToken && bot.entity?.position) {
        const pos = bot.entity.position;
        const moveYaw = Math.atan2(-(wp.x - pos.x), -(wp.z - pos.z));
        setLookTarget(moveYaw, wp.action === 'dig_step_up' ? -0.18 : 0);
        await bot.look(moveYaw, wp.action === 'dig_step_up' ? -0.18 : 0, true).catch(() => {});
        bot.setControlState('forward', true);
        if (wp.action === 'dig_step_up') {
          bot.setControlState('jump', true);
        }
        await sleep(wp.action === 'dig_step_up' ? 320 : 220);
        bot.setControlState('jump', false);
        bot.setControlState('forward', false);
      }

      if (myToken === actionToken) {
        lastActionResult = { ok: true, at: Date.now(), action: wp.action };
        onComplete?.(true);
      }
    } catch (err) {
      log('NAV', `Lỗi khi đập khối mở đường: ${err?.message || err}`);
      if (myToken === actionToken) {
        lastActionResult = { ok: false, at: Date.now(), action: wp.action };
        onComplete?.(false);
      }
    } finally {
      if (myToken === actionToken) {
        try {
          bot.setControlState('forward', false);
          bot.setControlState('jump', false);
        } catch {
          // ignore
        }
        diggingNow = false;
        setManualLookLock(false);
        actionBusy = false;
      }
    }
  }

  async function runMlgDropPrepareAsync(wp, myToken, onComplete) {
    actionBusy = true;
    try {
      const pick = selectBestClutchItem(bot, Math.max(8, wp.dropHeight || 10), { hasAdjacentWall: false });
      if (pick && pick.item && typeof bot.equip === 'function' && bot.heldItem?.name !== pick.item.name) {
        await bot.equip(pick.item, 'hand').catch(() => {});
      }
      if (myToken !== actionToken || !bot.entity?.position) return;

      const pos = bot.entity.position;
      const moveYaw = Math.atan2(-(wp.x - pos.x), -(wp.z - pos.z));
      setLookTarget(moveYaw, -0.35);
      await bot.look(moveYaw, -0.35, true).catch(() => {});

      // Bước thẳng ra khỏi mép vách — ngay khi rơi, tickSafeLanding (20 TPS tối thượng) sẽ đỡ bằng xô nước!
      bot.setControlState('sneak', false);
      bot.setControlState('forward', true);
      bot.setControlState('sprint', false);
      await sleep(280);
      bot.setControlState('forward', false);

      if (myToken === actionToken) {
        lastActionResult = { ok: true, at: Date.now(), action: 'mlg_drop' };
        onComplete?.(true);
      }
    } catch {
      if (myToken === actionToken) {
        lastActionResult = { ok: false, at: Date.now(), action: 'mlg_drop' };
        onComplete?.(false);
      }
    } finally {
      if (myToken === actionToken) {
        try {
          bot.setControlState('forward', false);
        } catch {
          // ignore
        }
        actionBusy = false;
      }
    }
  }

  async function runOpenDoorAsync(wp, myToken, onComplete) {
    actionBusy = true;
    setManualLookLock(true);
    try {
      const dp = wp.doorPos || { x: Math.floor(wp.x), y: Math.floor(wp.y), z: Math.floor(wp.z) };
      const blk = getBlockSafe(bot, dp.x, dp.y, dp.z);

      bot.clearControlStates();

      if (blk && isHandOpenableDoorOrGate(blk)) {
        const center = new Vec3(dp.x + 0.5, dp.y + 0.5, dp.z + 0.5);
        await bot.lookAt(center, true).catch(() => {});
        if (myToken !== actionToken || !isAlive() || isShuttingDown()) return;

        let activated = false;
        if (typeof bot.activateBlock === 'function') {
          try {
            await Promise.race([
              bot.activateBlock(blk),
              new Promise((_, reject) => setTimeout(() => reject(new Error('door_timeout')), 450)),
            ]);
            activated = true;
          } catch {
            activated = false;
          }
        }
        await sleep(90);
        if (myToken !== actionToken) return;

        const afterBlk = getBlockSafe(bot, dp.x, dp.y, dp.z);
        if (!activated && afterBlk && !isOpenGateOrDoor(afterBlk) && !isPassableBlock(afterBlk)) {
          markDigBlocked(dp.x, dp.y, dp.z, 12000);
          lastActionResult = { ok: false, at: Date.now(), action: 'open_door' };
          onComplete?.(false);
          return;
        }
      }

      // Bước thẳng qua khung cửa/cổng vừa mở
      if (myToken === actionToken && bot.entity?.position) {
        const pos = bot.entity.position;
        const moveYaw = Math.atan2(-(wp.x - pos.x), -(wp.z - pos.z));
        setLookTarget(moveYaw, 0);
        await bot.look(moveYaw, 0, true).catch(() => {});
        bot.setControlState('sneak', false);
        bot.setControlState('forward', true);
        await sleep(230);
        bot.setControlState('forward', false);
      }

      if (myToken === actionToken) {
        lastActionResult = { ok: true, at: Date.now(), action: 'open_door' };
        onComplete?.(true);
      }
    } catch {
      if (myToken === actionToken) {
        lastActionResult = { ok: false, at: Date.now(), action: 'open_door' };
        onComplete?.(false);
      }
    } finally {
      if (myToken === actionToken) {
        try {
          bot.setControlState('forward', false);
        } catch {
          // ignore
        }
        setManualLookLock(false);
        actionBusy = false;
      }
    }
  }

  /**
   * Thực thi 1 đốt hành động đặc biệt từ lộ trình A* 3D.
   * Trả về:
   * - 'busy': đang thực hiện thao tác bất đồng bộ (pillar/bridge/dig/mlg/open_door)
   * - 'steering': đang chạy đà nhảy parkour hoặc leo/xuống thang mượt từng tick
   * - 'not_special': đốt đi bộ/bước bậc thường (để caller điều khiển mượt như bình thường)
   */
  function tickSpecialWaypoint(wp, pos, now, callbacks = {}) {
    if (!wp || !pos) return 'not_special';
    if (actionBusy) return 'busy';

    const act = wp.action || 'walk';
    if (act === 'walk' || act === 'step_up') {
      return 'not_special';
    }

    if (act === 'open_door') {
      const distXZ = Math.hypot(wp.x - pos.x, wp.z - pos.z);
      if (distXZ > 2.35) {
        // Tiến lại gần tầm tay mở cửa trước
        const moveYaw = Math.atan2(-(wp.x - pos.x), -(wp.z - pos.z));
        setLookTarget(moveYaw, 0);
        bot.setControlState('sneak', false);
        bot.setControlState('sprint', false);
        bot.setControlState('forward', true);
        return 'steering';
      }
      const myToken = ++actionToken;
      void runOpenDoorAsync(wp, myToken, (ok) => {
        if (ok) callbacks.onAdvance?.();
        else callbacks.onFailed?.('open_door');
      });
      return 'busy';
    }

    if (act === 'climb_up') {
      const distXZ = Math.hypot(wp.x - pos.x, wp.z - pos.z);
      const moveYaw = distXZ > 0.08 ? Math.atan2(-(wp.x - pos.x), -(wp.z - pos.z)) : bot.entity.yaw;
      setLookTarget(moveYaw, 0.35);
      bot.setControlState('sneak', false);
      bot.setControlState('sprint', false);
      bot.setControlState('back', false);
      bot.setControlState('left', false);
      bot.setControlState('right', false);
      bot.setControlState('forward', distXZ > 0.14);
      bot.setControlState('jump', true);
      return 'steering';
    }

    if (act === 'climb_down') {
      const distXZ = Math.hypot(wp.x - pos.x, wp.z - pos.z);
      const moveYaw = distXZ > 0.08 ? Math.atan2(-(wp.x - pos.x), -(wp.z - pos.z)) : bot.entity.yaw;
      setLookTarget(moveYaw, -0.35);
      bot.setControlState('sprint', false);
      bot.setControlState('jump', false);
      bot.setControlState('back', false);
      bot.setControlState('left', false);
      bot.setControlState('right', false);

      const lp = wp.ladderPos || { x: Math.floor(wp.x), y: Math.floor(wp.y), z: Math.floor(wp.z) };
      const climbBlk = getBlockSafe(bot, lp.x, lp.y, lp.z);
      const isScaffolding = Boolean(isClimbableBlock(climbBlk) && climbBlk.name === 'scaffolding');

      if (distXZ > 0.28) {
        bot.setControlState('sneak', false);
        bot.setControlState('forward', true);
      } else {
        // Đã nằm gọn trong trục thang: nhả sneak để trượt xuống thang/dây leo, hoặc giữ sneak để tụt giàn giáo
        bot.setControlState('forward', false);
        bot.setControlState('sneak', isScaffolding);
      }
      return 'steering';
    }

    if (act === 'pillar_up') {
      const distXZ = Math.hypot(wp.x - pos.x, wp.z - pos.z);
      if (distXZ > 0.42) {
        // Tiến từ tốn về sát tâm khối cần leo trước khi nhảy đặt khối dưới chân
        const moveYaw = Math.atan2(-(wp.x - pos.x), -(wp.z - pos.z));
        setLookTarget(moveYaw, 0);
        bot.setControlState('sneak', distXZ < 0.32);
        bot.setControlState('sprint', false);
        bot.setControlState('forward', true);
        return 'steering';
      }
      bot.setControlState('forward', false);
      bot.setControlState('sprint', false);
      if (!bot.entity?.onGround) return 'busy';
      const myToken = ++actionToken;
      void runPillarUpAsync(wp, myToken, (ok) => {
        if (ok) callbacks.onAdvance?.();
        else callbacks.onFailed?.('pillar_up');
      });
      return 'busy';
    }

    if (act === 'bridge') {
      const myToken = ++actionToken;
      void runBridgeStepAsync(wp, myToken, (ok) => {
        if (ok) callbacks.onAdvance?.();
        else callbacks.onFailed?.('bridge');
      });
      return 'busy';
    }

    if (act === 'dig_move' || act === 'dig_step_up') {
      const myToken = ++actionToken;
      void runDigStepAsync(wp, myToken, (ok) => {
        if (ok) callbacks.onAdvance?.();
        else callbacks.onFailed?.(act);
      });
      return 'busy';
    }

    if (act === 'mlg_drop') {
      const myToken = ++actionToken;
      void runMlgDropPrepareAsync(wp, myToken, (ok) => {
        if (ok) callbacks.onAdvance?.();
        else callbacks.onFailed?.('mlg_drop');
      });
      return 'busy';
    }

    if (act === 'parkour') {
      const moveYaw = Math.atan2(-(wp.x - pos.x), -(wp.z - pos.z));
      setLookTarget(moveYaw, -0.05);
      bot.setControlState('sneak', false);
      bot.setControlState('back', false);
      bot.setControlState('left', false);
      bot.setControlState('right', false);
      bot.setControlState('forward', true);
      bot.setControlState('sprint', true);

      // Phát hiện mép khe hở phía trước chân (cách 0.52 block không có đất nền) -> bật nhảy parkour đúng nhịp!
      const fx = -Math.sin(moveYaw);
      const fz = -Math.cos(moveYaw);
      const aheadFloor = getBlockSafe(bot, pos.x + fx * 0.58, Math.floor(pos.y + 0.15) - 1, pos.z + fz * 0.58);
      const nearLedge = !isSolidBlock(aheadFloor);
      if (nearLedge && bot.entity?.onGround && now - lastParkourJumpAt >= 320) {
        lastParkourJumpAt = now;
        if (typeof triggerShortJump === 'function') {
          triggerShortJump(280);
        } else {
          bot.setControlState('jump', true);
          setTimeout(() => {
            try {
              bot.setControlState('jump', false);
            } catch {
              // ignore
            }
          }, 280);
        }
      }
      return 'steering';
    }

    return 'not_special';
  }

  function reset() {
    abortCurrentAction();
    failedDigCoords.clear();
    lastActionResult = null;
  }

  return {
    getMovementCapabilities,
    isCoordBlocked,
    tickSpecialWaypoint,
    abortCurrentAction,
    isBusy: () => actionBusy,
    isDigging: () => diggingNow,
    getLastActionResult: () => lastActionResult,
    reset,
  };
}

module.exports = {
  createPathExecutor,
  hasPickaxeInInventory,
};
