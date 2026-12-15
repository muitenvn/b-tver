'use strict';

const { Vec3 } = require('vec3');

const FACE_VECTORS = [
  { id: 0, dx: 0, dy: -1, dz: 0 }, // BOTTOM
  { id: 1, dx: 0, dy: 1, dz: 0 },  // TOP
  { id: 2, dx: 0, dy: 0, dz: -1 }, // NORTH
  { id: 3, dx: 0, dy: 0, dz: 1 },  // SOUTH
  { id: 4, dx: -1, dy: 0, dz: 0 }, // WEST
  { id: 5, dx: 1, dy: 0, dz: 0 },  // EAST
];

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getEyePosition(bot) {
  const pos = bot?.entity?.position;
  if (!pos) return null;
  const eyeH = typeof bot.entity.eyeHeight === 'number' ? bot.entity.eyeHeight : 1.62;
  return new Vec3(pos.x, pos.y + eyeH, pos.z);
}

/**
 * Chọn đúng mặt khối đang quay về phía mắt bot (thay vì luôn gửi cứng face=1 TOP như mặc định Mineflayer).
 * Giúp máy chủ Paper/Spigot/Vanilla và anti-cheat chấp nhận gói block_dig ổn định, không bị hủy giữa chừng.
 */
function computeVisibleDigFace(bot, block) {
  const bp = block.position;
  const cx = bp.x + 0.5;
  const cy = bp.y + 0.5;
  const cz = bp.z + 0.5;
  const eye = getEyePosition(bot);
  if (!eye) {
    return { faceId: 1, aimPos: new Vec3(cx, cy + 0.45, cz) };
  }

  const vx = eye.x - cx;
  const vy = eye.y - cy;
  const vz = eye.z - cz;
  const ax = Math.abs(vx);
  const ay = Math.abs(vy);
  const az = Math.abs(vz);

  let faceId = 1;
  if (ay >= ax && ay >= az) {
    faceId = vy >= 0 ? 1 : 0; // TOP or BOTTOM
  } else if (ax >= az) {
    faceId = vx >= 0 ? 5 : 4; // EAST or WEST
  } else {
    faceId = vz >= 0 ? 3 : 2; // SOUTH or NORTH
  }

  const fv = FACE_VECTORS[faceId] || FACE_VECTORS[1];
  const aimPos = new Vec3(
    cx + fv.dx * 0.48,
    cy + fv.dy * 0.48,
    cz + fv.dz * 0.48
  );
  return { faceId, aimPos };
}

/**
 * Kiểm tra bot có đang đứng/lơ lửng trong mạng nhện hay nước không.
 * Khi dính mạng nhện, server thường tính onGround=false (phạt tốc độ đào x5),
 * trong khi Mineflayer có thể báo onGround=true -> khiến gửi gói kết thúc sớm khi mới được 20-40%!
 */
function isBotInCobwebOrUnstable(bot, block, getBlockSafe) {
  const pos = bot?.entity?.position;
  if (!pos) return false;
  if (!bot.entity.onGround) return true;
  if (typeof bot.entity.velocity?.y === 'number' && Math.abs(bot.entity.velocity.y) > 0.08) {
    return true;
  }
  if (typeof getBlockSafe === 'function') {
    const feet = getBlockSafe(bot, pos.x, pos.y + 0.1, pos.z);
    const head = getBlockSafe(bot, pos.x, pos.y + 1.1, pos.z);
    if (feet?.name === 'cobweb' || head?.name === 'cobweb') return true;
  }
  if (block?.name === 'cobweb' && block.position) {
    const d = Math.hypot(
      block.position.x + 0.5 - pos.x,
      block.position.y + 0.5 - (pos.y + 0.8),
      block.position.z + 0.5 - pos.z
    );
    if (d <= 1.65) return true;
  }
  return false;
}

/**
 * Tính thời gian giữ đào thực tế có tính đến:
 * - Công cụ đang cầm + phù phép Efficiency + Aqua Affinity + hiệu ứng Haste/Mining Fatigue
 * - Trạng thái lơ lửng / kẹt trong mạng nhện (phạt x5 tốc độ đào của Minecraft)
 * - Biên độ trễ server / TPS thực tế (16-20 TPS + ping), tránh tuyệt đối lỗi gửi status=2 quá sớm làm reset tiến trình đập!
 */
function computeReliableDigTimeMs(bot, block, options = {}) {
  const { getBlockSafe, marginScale = 1.18, extraPadMs = 140 } = options;
  let baseMs = 0;

  try {
    if (typeof bot.digTime === 'function') {
      baseMs = Number(bot.digTime(block));
    }
  } catch {
    baseMs = NaN;
  }

  if (!Number.isFinite(baseMs) || baseMs < 0) {
    baseMs = 1200;
  }

  if (baseMs === Infinity) {
    return { rawMs: Infinity, holdMs: Infinity, instant: false };
  }

  // Nếu bot đang kẹt trong mạng nhện / không chạm đất chắc chắn -> tính cả trường hợp notOnGround=true
  // để không bao giờ ngắt giữa chừng khi server đang áp hệ số chậm 5 lần!
  const unstableOrWeb = isBotInCobwebOrUnstable(bot, block, getBlockSafe);
  if (unstableOrWeb && baseMs > 0 && typeof block.digTime === 'function') {
    try {
      const heldItem = bot.heldItem || null;
      const heldType = heldItem ? heldItem.type : null;
      let enchants = Array.isArray(heldItem?.enchants) ? heldItem.enchants : [];
      if (typeof bot.getEquipmentDestSlot === 'function' && bot.inventory?.slots) {
        const headSlot = bot.getEquipmentDestSlot('head');
        const helmet = bot.inventory.slots[headSlot];
        if (helmet && Array.isArray(helmet.enchants)) {
          enchants = enchants.concat(helmet.enchants);
        }
      }
      const creative = bot.game?.gameMode === 'creative';
      const eyeBlk =
        typeof bot._getBlockAtEyeLevel === 'function'
          ? bot._getBlockAtEyeLevel()
          : typeof getBlockSafe === 'function' && bot.entity?.position
            ? getBlockSafe(bot, bot.entity.position.x, bot.entity.position.y + 1.62, bot.entity.position.z)
            : null;
      const inWater = eyeBlk?.name === 'water' || eyeBlk?.name === 'flowing_water';
      const airMs = Number(
        block.digTime(heldType, creative, inWater, true, enchants, bot.entity?.effects || {})
      );
      if (Number.isFinite(airMs) && airMs > baseMs) {
        baseMs = airMs;
      }
    } catch {
      // Nếu thiếu thông số nội bộ, giữ fallback x5 tối thiểu cho trường hợp dính mạng nhện
      if (block?.name === 'cobweb' && baseMs <= 500) {
        baseMs = 2000;
      }
    }
  }

  if (baseMs <= 50) {
    return { rawMs: baseMs, holdMs: Math.max(0, baseMs), instant: true };
  }

  const holdMs = Math.ceil(baseMs * marginScale) + extraPadMs;
  return { rawMs: baseMs, holdMs, instant: false };
}

function isBlockStillPresent(bot, pos, originalType, getBlockSafe, isPassableBlock) {
  const cur =
    typeof getBlockSafe === 'function'
      ? getBlockSafe(bot, pos.x, pos.y, pos.z)
      : typeof bot.blockAt === 'function'
        ? bot.blockAt(pos)
        : null;
  if (!cur) return false;
  if (cur.type === 0 || cur.name === 'air' || cur.name === 'cave_air' || cur.name === 'void_air') {
    return false;
  }
  if (typeof isPassableBlock === 'function' && isPassableBlock(cur) && cur.name !== 'cobweb') {
    return false;
  }
  if (typeof originalType === 'number' && cur.type !== originalType) {
    return false;
  }
  return true;
}

/**
 * Đào một khối liên tục cho tới khi máy chủ xác nhận vỡ hẳn (không dừng giữa chừng ở 0.5s hay giả lập vỡ sớm).
 * - Chờ 1 tick sau khi đổi công cụ & nhìn đúng mặt khối trước khi gửi gói bắt đầu đào.
 * - Giữ đào đủ thời gian thực tế (kể cả công cụ yếu, tay không, hay kẹt trong mạng nhện) + biên độ TPS server.
 * - Nghe sự kiện blockUpdate thật từ máy chủ: khối vỡ sớm thì dừng ngay không phí thời gian;
 *   nếu máy chủ lag từ chối gói kết thúc lần 1, tự giữ dài hơn ở lần thử 2 thay vì bỏ ngang.
 */
async function digBlockReliably(bot, block, options = {}) {
  const {
    isAlive = () => true,
    isShuttingDown = () => false,
    getBlockSafe = null,
    isPassableBlock = null,
    setManualLookLock = null,
    shouldAbort = () => false,
    hardMaxMs = 28000,
    maxAttempts = 2,
    waitForConfirmMs = 420,
    preSyncDelayMs = 55,
  } = options;

  if (!bot || !block || !block.position) {
    return { ok: false, broken: false, reason: 'invalid_block' };
  }

  const pos = new Vec3(
    Math.floor(block.position.x),
    Math.floor(block.position.y),
    Math.floor(block.position.z)
  );
  const originalType = typeof block.type === 'number' ? block.type : null;

  if (!isBlockStillPresent(bot, pos, originalType, getBlockSafe, isPassableBlock)) {
    return { ok: true, broken: true, reason: 'already_broken' };
  }

  const eye0 = getEyePosition(bot);
  if (eye0) {
    const dist0 = eye0.distanceTo(new Vec3(pos.x + 0.5, pos.y + 0.5, pos.z + 0.5));
    if (dist0 > 5.05) {
      return { ok: false, broken: false, reason: 'out_of_reach' };
    }
  }

  const canUseProtocol = Boolean(bot._client && typeof bot._client.write === 'function');

  // Fallback tương thích cho môi trường test/mock chỉ có bot.dig (không có bot._client.write)
  if (!canUseProtocol) {
    if (typeof bot.dig !== 'function') {
      return { ok: false, broken: false, reason: 'no_dig_api' };
    }
    const timing = computeReliableDigTimeMs(bot, block, { getBlockSafe });
    if (timing.rawMs === Infinity || timing.holdMs > hardMaxMs) {
      return { ok: false, broken: false, reason: 'too_slow_or_unbreakable' };
    }
    if (typeof setManualLookLock === 'function') setManualLookLock(true);
    try {
      const { aimPos } = computeVisibleDigFace(bot, block);
      if (typeof bot.lookAt === 'function') {
        await bot.lookAt(aimPos, true).catch(() => {});
      }
      if (preSyncDelayMs > 0) await sleep(preSyncDelayMs);
      if (!isAlive() || isShuttingDown() || shouldAbort()) {
        return { ok: false, broken: false, aborted: true };
      }
      const timeoutMs = Math.min(hardMaxMs, Math.max(2500, timing.holdMs + 1500));
      let fallbackAbortTimer = null;
      let fallbackAborted = false;
      try {
        await Promise.race([
          bot.dig(block, true),
          new Promise((_, reject) => setTimeout(() => reject(new Error('dig_timeout')), timeoutMs)),
          new Promise((_, reject) => {
            fallbackAbortTimer = setInterval(() => {
              if (!isAlive() || isShuttingDown() || shouldAbort()) {
                fallbackAborted = true;
                if (typeof bot.stopDigging === 'function') {
                  try {
                    bot.stopDigging();
                  } catch {
                    // ignore
                  }
                }
                reject(new Error('dig_aborted'));
              }
            }, 45);
          }),
        ]);
      } finally {
        if (fallbackAbortTimer) clearInterval(fallbackAbortTimer);
      }
      if (fallbackAborted) {
        return { ok: false, broken: false, aborted: true, reason: 'aborted' };
      }
      const stillThere = isBlockStillPresent(bot, pos, originalType, getBlockSafe, isPassableBlock);
      return { ok: !stillThere, broken: !stillThere, reason: stillThere ? 'not_broken' : 'broken' };
    } catch (err) {
      if (typeof bot.stopDigging === 'function') {
        try {
          bot.stopDigging();
        } catch {
          // ignore
        }
      }
      if (err?.message === 'dig_aborted') {
        return { ok: false, broken: false, aborted: true, reason: 'aborted' };
      }
      return { ok: false, broken: false, reason: err?.message || 'dig_error' };
    } finally {
      if (typeof setManualLookLock === 'function') setManualLookLock(false);
    }
  }

  // Luồng chuẩn giao thức Minecraft: giữ gói đào liên tục tới khi đủ thời gian thực + chờ xác nhận thật từ server
  if (typeof setManualLookLock === 'function') setManualLookLock(true);

  const prevStopDigging = typeof bot.stopDigging === 'function' ? bot.stopDigging : () => {};

  try {
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      if (!isAlive() || isShuttingDown() || shouldAbort()) {
        return { ok: false, broken: false, aborted: true };
      }

      const liveBlk =
        typeof getBlockSafe === 'function'
          ? getBlockSafe(bot, pos.x, pos.y, pos.z)
          : typeof bot.blockAt === 'function'
            ? bot.blockAt(pos)
            : block;

      if (!liveBlk || !isBlockStillPresent(bot, pos, originalType, getBlockSafe, isPassableBlock)) {
        return { ok: true, broken: true, reason: 'broken' };
      }

      const eyeNow = getEyePosition(bot);
      if (eyeNow && eyeNow.distanceTo(new Vec3(pos.x + 0.5, pos.y + 0.5, pos.z + 0.5)) > 5.05) {
        return { ok: false, broken: false, reason: 'out_of_reach' };
      }

      // Lần 1 dùng biên độ 1.18x + 140ms; nếu server lag từ chối -> lần 2 tăng lên 1.48x + 280ms
      const marginScale = attempt === 0 ? 1.18 : 1.48;
      const extraPadMs = attempt === 0 ? 140 : 280;
      const timing = computeReliableDigTimeMs(bot, liveBlk, {
        getBlockSafe,
        marginScale,
        extraPadMs,
      });

      if (timing.rawMs === Infinity || timing.rawMs > hardMaxMs) {
        return { ok: false, broken: false, reason: 'too_slow_or_unbreakable' };
      }

      const holdMs = Math.min(hardMaxMs, timing.holdMs);
      const { faceId, aimPos } = computeVisibleDigFace(bot, liveBlk);

      if (typeof bot.lookAt === 'function') {
        await bot.lookAt(aimPos, true).catch(() => {});
      }
      // Chờ 1 tick ngắn để gói đổi công cụ (held_item_slot) và góc nhìn đồng bộ xong trên server trước khi bắt đầu đập!
      if (preSyncDelayMs > 0) {
        await sleep(preSyncDelayMs);
      }

      if (!isAlive() || isShuttingDown() || shouldAbort()) {
        return { ok: false, broken: false, aborted: true };
      }

      // Nếu còn phiên đào cũ trên khối khác thì hủy sạch trước
      if (bot.targetDigBlock && bot.targetDigBlock.position && !bot.targetDigBlock.position.equals(pos)) {
        try {
          prevStopDigging();
        } catch {
          // ignore
        }
      }

      const attemptResult = await new Promise((resolve) => {
        let settled = false;
        let finishSent = false;
        let swingTimer = null;
        let finishTimer = null;
        let confirmTimer = null;
        let guardTimer = null;
        const eventName = `blockUpdate:${pos}`;

        const cleanup = () => {
          if (swingTimer) clearInterval(swingTimer);
          if (finishTimer) clearTimeout(finishTimer);
          if (confirmTimer) clearTimeout(confirmTimer);
          if (guardTimer) clearInterval(guardTimer);
          swingTimer = null;
          finishTimer = null;
          confirmTimer = null;
          guardTimer = null;
          if (typeof bot.removeListener === 'function') {
            bot.removeListener(eventName, onBlockUpdate);
          }
          if (bot.targetDigBlock && bot.targetDigBlock.position && bot.targetDigBlock.position.equals(pos)) {
            bot.targetDigBlock = null;
            bot.targetDigFace = null;
          }
          bot.stopDigging = prevStopDigging;
        };

        const done = (res) => {
          if (settled) return;
          settled = true;
          cleanup();
          resolve(res);
        };

        const cancelOnServer = (reason) => {
          if (settled) return;
          if (!finishSent) {
            try {
              bot._client.write('block_dig', {
                status: 1, // CANCEL_DESTROY_BLOCK
                location: pos,
                face: faceId,
                sequence: 0,
              });
            } catch {
              // ignore
            }
          }
          done({ broken: false, aborted: true, reason });
        };

        const onBlockUpdate = (_oldBlk, newBlk) => {
          if (settled) return;
          const isNowGone =
            !newBlk ||
            newBlk.type === 0 ||
            newBlk.name === 'air' ||
            newBlk.name === 'cave_air' ||
            newBlk.name === 'void_air' ||
            (typeof originalType === 'number' && newBlk.type !== originalType);
          if (isNowGone) {
            done({ broken: true, aborted: false, reason: 'server_confirmed' });
          }
        };

        bot.stopDigging = () => {
          cancelOnServer('external_stop');
        };

        if (typeof bot.on === 'function') {
          bot.on(eventName, onBlockUpdate);
        }

        bot.targetDigBlock = liveBlk;
        bot.targetDigFace = faceId;

        // Gửi START_DESTROY_BLOCK (status = 0)
        try {
          bot._client.write('block_dig', {
            status: 0,
            location: pos,
            face: faceId,
            sequence: 0,
          });
        } catch (err) {
          done({ broken: false, aborted: false, reason: err?.message || 'write_start_failed' });
          return;
        }

        if (typeof bot.swingArm === 'function') {
          try {
            bot.swingArm();
          } catch {
            // ignore
          }
        }

        // Vung tay đều mỗi 250ms giống người chơi giữ chuột trái liên tục
        swingTimer = setInterval(() => {
          if (settled) return;
          if (typeof bot.swingArm === 'function') {
            try {
              bot.swingArm();
            } catch {
              // ignore
            }
          }
        }, 250);

        // Giám sát định kỳ 60ms: kiểm tra chết/hủy/quá tầm hoặc khối đã biến mất
        guardTimer = setInterval(() => {
          if (settled) return;
          if (!isAlive() || isShuttingDown() || shouldAbort()) {
            cancelOnServer('aborted');
            return;
          }
          if (!isBlockStillPresent(bot, pos, originalType, getBlockSafe, isPassableBlock)) {
            done({ broken: true, aborted: false, reason: 'block_gone' });
            return;
          }
          const curEye = getEyePosition(bot);
          if (curEye && curEye.distanceTo(new Vec3(pos.x + 0.5, pos.y + 0.5, pos.z + 0.5)) > 5.35) {
            cancelOnServer('moved_out_of_reach');
          }
        }, 45);

        const sendFinish = () => {
          if (settled) return;
          finishSent = true;
          if (swingTimer) {
            clearInterval(swingTimer);
            swingTimer = null;
          }
          if (!timing.instant) {
            try {
              bot._client.write('block_dig', {
                status: 2, // STOP_DESTROY_BLOCK (hoàn thành đập khối)
                location: pos,
                face: faceId,
                sequence: 0,
              });
            } catch {
              // ignore
            }
          }
          // KHÔNG giả lập đổi thành air ngay như Mineflayer mặc định — chờ phản hồi blockUpdate thật từ server!
          confirmTimer = setTimeout(() => {
            const stillPresent = isBlockStillPresent(bot, pos, originalType, getBlockSafe, isPassableBlock);
            done({
              broken: !stillPresent,
              aborted: false,
              reason: stillPresent ? 'server_did_not_break' : 'confirmed_poll',
            });
          }, waitForConfirmMs);
        };

        if (timing.instant || holdMs <= 0) {
          sendFinish();
        } else {
          finishTimer = setTimeout(sendFinish, holdMs);
        }
      });

      if (attemptResult.broken) {
        return { ok: true, broken: true, reason: attemptResult.reason, attempts: attempt + 1 };
      }
      if (attemptResult.aborted) {
        return { ok: false, broken: false, aborted: true, reason: attemptResult.reason };
      }
      // Nếu lần 1 server chưa kịp phá (lag TPS nặng), nghỉ 60ms rồi thử lại với biên độ lớn hơn
      if (attempt + 1 < maxAttempts) {
        await sleep(60);
      }
    }

    return { ok: false, broken: false, reason: 'server_rejected_break' };
  } finally {
    if (typeof setManualLookLock === 'function') setManualLookLock(false);
  }
}

module.exports = {
  digBlockReliably,
  computeReliableDigTimeMs,
  computeVisibleDigFace,
};
