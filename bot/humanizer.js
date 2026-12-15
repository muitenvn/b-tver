'use strict';

/**
 * Lớp giả lập hành vi người chơi thật (Anti-Bot / Anti-AFK Humanizer)
 * Thiết kế siêu nhẹ cho Render Free Tier (0 phụ thuộc ngoài, gần 0MB RAM):
 *  - Lượng tử hóa góc quay chuột theo đúng bước GCD độ nhạy chuột của Minecraft thật
 *    (tránh lỗi AimA / AimB / GCD trên GrimAC, Vulcan, Matrix, Paper anti-bot)
 *  - Giữ độ trễ phản xạ tự nhiên sau khi vào server (spawn warmup) và khi nhận lệnh
 *  - Tạo nhịp nhiễu Gaussian nhẹ cho hướng nhìn và các hành vi vi mô tự nhiên
 *    (đổi ô hotbar thoáng qua, cúi người ngắn, liếc nhìn xung quanh) thay cho vung tay vào không khí lặp máy móc
 */

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

function randomBetween(min, max) {
  return min + Math.random() * (max - min);
}

function randomInt(min, max) {
  return Math.floor(randomBetween(min, max + 1));
}

/**
 * Xấp xỉ phân phối chuẩn (Irwin-Hall 3 biến) trong khoảng [-1, 1]
 * cho cảm giác dao động tay/chuột tự nhiên hơn Math.random() đều.
 */
function gaussianApprox() {
  return (Math.random() + Math.random() + Math.random() - 1.5) / 1.5;
}

/**
 * Tính bước lượng tử chuột Minecraft (tính bằng radian) từ độ nhạy chuột sensitivity ∈ [0, 1].
 * Công thức gốc trong client Minecraft Java:
 *   f = sensitivity * 0.6 + 0.2
 *   gcdDeg = f^3 * 8.0 * 0.15
 */
function computeMinecraftMouseGcdRad(sensitivity) {
  const s = Math.max(0.15, Math.min(0.85, sensitivity));
  const f = s * 0.6 + 0.2;
  const gcdDeg = f * f * f * 8.0 * 0.15;
  return gcdDeg * DEG_TO_RAD;
}

function normalizeAngle(angle) {
  let a = angle;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

/**
 * Khởi tạo bộ giả lập người chơi thật riêng cho từng phiên bot.
 */
function createHumanizer(bot, options = {}) {
  // Dùng chung đúng 1 độ nhạy chuột với lớp protocolStealth để MỌI gói xoay đầu cùng chung 1 lưới GCD duy nhất
  const mouseSensitivity =
    typeof options.mouseSensitivity === 'number' && Number.isFinite(options.mouseSensitivity)
      ? Math.max(0.15, Math.min(0.85, options.mouseSensitivity))
      : randomBetween(0.42, 0.6);
  const gcdRad = computeMinecraftMouseGcdRad(mouseSensitivity);
  const skipSpawnSettings = Boolean(options.skipSpawnSettings);

  let spawnWarmupUntil = 0;
  let lastMicroActionAt = 0;
  let sneakReleaseTimer = null;
  let hotbarRestoreTimer = null;
  let pitchDriftTarget = randomBetween(-0.045, 0.045);
  let nextDriftChangeAt = 0;

  function applyRealisticClientSettings() {
    if (skipSpawnSettings) return;
    try {
      if (typeof bot.setSettings === 'function') {
        bot.setSettings({
          chat: 'enabled',
          colorsEnabled: true,
          viewDistance: 'short',
          difficulty: 2,
          skinParts: {
            showCape: true,
            showJacket: true,
            showLeftSleeve: true,
            showRightSleeve: true,
            showLeftPants: true,
            showRightPants: true,
            showHat: true,
          },
          mainHand: 'right',
        });
      }
    } catch {
      // Bỏ qua nếu server/phiên bản không hỗ trợ gói settings đầy đủ
    }
  }

  function onSpawn() {
    applyRealisticClientSettings();
    const now = Date.now();
    // Người chơi thật luôn đứng nhìn xung quanh 1.8 - 3.6 giây khi mới vào server thay vì chạy ngay tick 0
    spawnWarmupUntil = now + randomInt(1800, 3600);
    lastMicroActionAt = now + randomInt(4000, 9000);
    pitchDriftTarget = randomBetween(-0.06, 0.05);
    nextDriftChangeAt = now + randomInt(2500, 5500);
  }

  function isInWarmup(now = Date.now()) {
    return now < spawnWarmupUntil;
  }

  /**
   * Lượng tử hóa deltaYaw/deltaPitch theo đúng lưới GCD chuột Minecraft.
   * Đảm bảo gói tin xoay đầu luôn hợp lệ với thuật toán kiểm tra chuột của anti-cheat.
   */
  function quantizeDelta(deltaRad) {
    if (Math.abs(deltaRad) < gcdRad * 0.5) return 0;
    const pixels = Math.round(deltaRad / gcdRad);
    return pixels * gcdRad;
  }

  /**
   * Áp dụng bước xoay đã lượng tử hóa + micro-noise nhẹ khi đang xoay nhanh,
   * tránh góc pitch bị đóng băng ở chính xác 0.000000.
   */
  function stepLookQuantized(currentYaw, currentPitch, rawYawStep, rawPitchStep, now = Date.now()) {
    if (now >= nextDriftChangeAt) {
      pitchDriftTarget = randomBetween(-0.055, 0.055);
      nextDriftChangeAt = now + randomInt(2600, 6200);
    }

    let yawStep = rawYawStep;
    let pitchStep = rawPitchStep;

    // Thêm nhiễu tay rất nhỏ tỷ lệ với tốc độ quay ngang (tay người khó rê chuột tuyệt đối nằm ngang 0 độ)
    if (Math.abs(yawStep) > 0.03) {
      pitchStep += gaussianApprox() * Math.min(0.012, Math.abs(yawStep) * 0.08);
    }

    // Nếu pitch gần như bằng 0 tuyệt đối, kéo nhẹ về mức drift tự nhiên
    if (Math.abs(currentPitch) < 0.002 && Math.abs(pitchStep) < gcdRad) {
      pitchStep += (pitchDriftTarget - currentPitch) * 0.25;
    }

    const qYaw = quantizeDelta(yawStep);
    const qPitch = quantizeDelta(pitchStep);

    const nextYaw = normalizeAngle(currentYaw + qYaw);
    const nextPitch = Math.max(-1.45, Math.min(1.45, currentPitch + qPitch));

    return {
      moved: qYaw !== 0 || qPitch !== 0,
      yaw: nextYaw,
      pitch: nextPitch,
    };
  }

  /**
   * Thực hiện 1 cử chỉ vi mô giống người chơi thật (đổi ô hotbar thoáng qua, cúi ngắn,
   * hoặc vung tay tự nhiên khi nhìn vào khối gần mặt) thay vì vung tay vào khoảng không máy móc.
   */
  function performNaturalIdleMicroAction(context = {}) {
    const now = Date.now();
    if (now < spawnWarmupUntil || now - lastMicroActionAt < 3500) return false;
    if (context.busy) return false;
    if (!bot.entity || !bot.entity.position) return false;

    lastMicroActionAt = now;
    const roll = Math.random();

    try {
      // 1. Chuyển nhanh qua ô hotbar kế bên rồi quay lại (hành vi cực phổ biến ở người thật)
      if (roll < 0.36 && typeof bot.setQuickBarSlot === 'function') {
        const currentSlot = typeof bot.quickBarSlot === 'number' ? bot.quickBarSlot : 0;
        const delta = Math.random() < 0.5 ? 1 : -1;
        const altSlot = (currentSlot + delta + 9) % 9;
        bot.setQuickBarSlot(altSlot);

        if (hotbarRestoreTimer) clearTimeout(hotbarRestoreTimer);
        hotbarRestoreTimer = setTimeout(() => {
          hotbarRestoreTimer = null;
          try {
            if (typeof bot.setQuickBarSlot === 'function' && !context.isBusyNow?.()) {
              bot.setQuickBarSlot(currentSlot);
            }
          } catch {
            // ignore
          }
        }, randomInt(550, 1450));
        return true;
      }

      // 2. Nhấp phím Shift (cúi người ngắn 180-380ms) khi đang trên mặt đất và không chạy nhanh
      if (roll < 0.64 && bot.entity.onGround && !bot.entity.isInWater) {
        bot.setControlState('sprint', false);
        bot.setControlState('sneak', true);
        if (sneakReleaseTimer) clearTimeout(sneakReleaseTimer);
        sneakReleaseTimer = setTimeout(() => {
          sneakReleaseTimer = null;
          try {
            bot.setControlState('sneak', false);
          } catch {
            // ignore
          }
        }, randomInt(190, 390));
        return true;
      }

      // 3. Nhảy nhẹ tự nhiên khi đang đi trên mặt đất thoáng
      if (roll < 0.82 && bot.entity.onGround && !bot.entity.isInWater && context.triggerShortJump) {
        context.triggerShortJump(randomInt(200, 260));
        return true;
      }

      // 4. Vung tay rất ít lần và chỉ khi có khối/thực thể trước mặt (tránh spam vung tay vào hư không)
      if (typeof bot.blockAtCursor === 'function') {
        const targetBlock = bot.blockAtCursor(3.5);
        if (targetBlock && targetBlock.name && targetBlock.name !== 'air') {
          bot.swingArm('right');
          return true;
        }
      }
    } catch {
      // ignore
    }

    return false;
  }

  /**
   * Đảm bảo trạng thái phím điều khiển luôn hợp lý vật lý (không vừa chạy vừa lùi/ngồi).
   */
  function enforcePhysicsSanity() {
    try {
      const state = bot.controlState || {};
      if (state.sneak && state.sprint) {
        bot.setControlState('sprint', false);
      }
      if (state.back && state.sprint) {
        bot.setControlState('sprint', false);
      }
      if (state.forward && state.back) {
        bot.setControlState('back', false);
      }
    } catch {
      // ignore
    }
  }

  function cleanup() {
    if (sneakReleaseTimer) {
      clearTimeout(sneakReleaseTimer);
      sneakReleaseTimer = null;
    }
    if (hotbarRestoreTimer) {
      clearTimeout(hotbarRestoreTimer);
      hotbarRestoreTimer = null;
    }
  }

  return {
    mouseSensitivity,
    gcdDeg: gcdRad * RAD_TO_DEG,
    onSpawn,
    isInWarmup,
    quantizeDelta,
    stepLookQuantized,
    performNaturalIdleMicroAction,
    enforcePhysicsSanity,
    cleanup,
  };
}

module.exports = {
  createHumanizer,
  computeMinecraftMouseGcdRad,
  gaussianApprox,
};
