'use strict';

const mineflayer = require('mineflayer');
const mc = require('minecraft-protocol');
const { Vec3 } = require('vec3');

// =============================================================================
// 1. Cấu hình từ biến môi trường (GitHub Actions workflow_dispatch inputs)
// =============================================================================
function parseBool(value, defaultValue) {
  if (value === undefined || value === null || value === '') return defaultValue;
  return String(value).trim().toLowerCase() === 'true';
}

function parseNumber(value, defaultValue, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return defaultValue;
  return Math.min(max, Math.max(min, n));
}

const CONFIG = {
  host: (process.env.HOST || 'crossplayvn.seedloaf.gg').trim(),
  port: Math.round(parseNumber(process.env.PORT, 25565, 1, 65535)),
  version: (process.env.MC_VERSION || process.env.VERSION || '1.20.4').trim(),
  playMinutes: parseNumber(process.env.PLAY_MINUTES, 60, 1, 65),
  randomUsername: parseBool(process.env.RANDOM_USERNAME, true),
  customUsername: (process.env.CUSTOM_USERNAME || 'MinhKhoi_09').trim(),
  enableAttack: parseBool(process.env.ENABLE_ATTACK, true),
  minAttackSec: parseNumber(process.env.MIN_ATTACK_SEC, 0.5, 0.2, 300),
  maxAttackSec: parseNumber(process.env.MAX_ATTACK_SEC, 30, 0.2, 600),
  enableWander: parseBool(process.env.ENABLE_WANDER, true),
  enableRespawn: parseBool(process.env.ENABLE_RESPAWN, true),
};

if (CONFIG.maxAttackSec < CONFIG.minAttackSec) {
  CONFIG.maxAttackSec = CONFIG.minAttackSec;
}

// =============================================================================
// 2. Tiện ích log, random, tạo tên người chơi & giải mã JSON/NBT
// =============================================================================
function log(tag, message) {
  const ts = new Date().toISOString().slice(11, 19);
  console.log(`[${ts}] [${tag}] ${message}`);
}

function randomBetween(min, max) {
  return min + Math.random() * (max - min);
}

function randomInt(min, max) {
  return Math.floor(randomBetween(min, max + 1));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sanitizeUsername(name) {
  const cleaned = String(name || '')
    .replace(/[^A-Za-z0-9_]/g, '')
    .slice(0, 16);
  return cleaned.length >= 3 ? cleaned : 'MinhKhoi_09';
}

function generateRealisticUsername() {
  const stems = [
    'MinhKhoi',
    'HuuPhuc',
    'TienDat',
    'GiaBao',
    'DucAnh',
    'HoangNam',
    'QuocBao',
    'TrungKien',
    'ThanhDat',
    'KhanhDuy',
    'AnhQuan',
    'NhatMinh',
    'TuanKiet',
    'BaoLong',
    'HuyHoang',
    'DangKhoa',
    'ThienAn',
    'VinhKhang',
    'LamPhong',
    'NgocSon',
    'QuangHuy',
    'MinhQuan',
    'PhuocLoc',
    'TanPhat',
  ];

  const suffixes = [
    '_09',
    '_08',
    '_07',
    '_10',
    '_12',
    '_24',
    '_99',
    'VN',
    'MC',
    '_VN',
    '_MC',
    '_2k8',
    '_2k9',
    'Play',
    'Pro',
    '79',
    '88',
    '05',
  ];

  for (let attempt = 0; attempt < 20; attempt++) {
    const stem = stems[randomInt(0, stems.length - 1)];
    const suffix = suffixes[randomInt(0, suffixes.length - 1)];
    const candidate = `${stem}${suffix}`.replace(/[^A-Za-z0-9_]/g, '');
    if (candidate.length >= 8 && candidate.length <= 16) {
      return candidate;
    }
  }

  return `MinhKhoi_${randomInt(10, 99)}`;
}

function stripColorCodes(text) {
  return String(text || '')
    .replace(/§[0-9a-fk-orx]/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Giải mã lý do kick / MOTD từ chuỗi thường, Chat JSON, hoặc prismarine-nbt (MC 1.20.3+).
 */
function extractText(input, depth = 0) {
  if (input === null || input === undefined || depth > 12) return '';

  if (typeof input === 'string') {
    const trimmed = input.trim();
    if (
      (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
      (trimmed.startsWith('[') && trimmed.endsWith(']')) ||
      (trimmed.startsWith('"') && trimmed.endsWith('"'))
    ) {
      try {
        const parsed = JSON.parse(trimmed);
        return extractText(parsed, depth + 1);
      } catch {
        return stripColorCodes(trimmed);
      }
    }
    return stripColorCodes(trimmed);
  }

  if (typeof input === 'number' || typeof input === 'boolean') {
    return String(input);
  }

  if (Array.isArray(input)) {
    return stripColorCodes(input.map((item) => extractText(item, depth + 1)).filter(Boolean).join(' '));
  }

  if (typeof input === 'object') {
    // Prismarine NBT primitive / list / compound wrapper
    if (typeof input.type === 'string' && 'value' in input) {
      if (input.type === 'string') {
        return extractText(input.value, depth + 1);
      }
      if (input.type === 'list' && input.value && Array.isArray(input.value.value)) {
        return extractText(input.value.value, depth + 1);
      }
      if (input.type === 'compound' && input.value && typeof input.value === 'object') {
        return extractText(input.value, depth + 1);
      }
      return extractText(input.value, depth + 1);
    }

    const parts = [];

    if (input.text !== undefined) {
      parts.push(extractText(input.text, depth + 1));
    }
    if (input.translate !== undefined) {
      parts.push(extractText(input.translate, depth + 1));
    }
    if (input.with !== undefined) {
      parts.push(extractText(input.with, depth + 1));
    }
    if (input.extra !== undefined) {
      parts.push(extractText(input.extra, depth + 1));
    }
    if (input.reason !== undefined) {
      parts.push(extractText(input.reason, depth + 1));
    }
    if (input.message !== undefined && parts.length === 0) {
      parts.push(extractText(input.message, depth + 1));
    }
    if (input.value !== undefined && parts.length === 0) {
      parts.push(extractText(input.value, depth + 1));
    }

    // Dự phòng nếu là object NBT/JSON không có các key tiêu chuẩn
    if (parts.length === 0) {
      for (const val of Object.values(input)) {
        const extracted = extractText(val, depth + 1);
        if (extracted) parts.push(extracted);
      }
    }

    return stripColorCodes(parts.filter(Boolean).join(' '));
  }

  return '';
}

function containsBanKeyword(reasonText) {
  const normalized = String(reasonText || '').toLowerCase();
  if (!normalized) return false;

  const englishBanRegex = /\b(ban|banned|ip-?ban|blacklist|blacklisted|suspended|permanently)\b/i;
  const vietnameseBanRegex = /(?:^|[\s.,:;!?()[\]/\\-])(cấm|khóa|khoá|bị cấm|bị khóa|bị khoá)(?:$|[\s.,:;!?()[\]/\\-])/i;

  return englishBanRegex.test(normalized) || vietnameseBanRegex.test(normalized);
}

// =============================================================================
// 3. Dò trạng thái server bằng mc.ping trước khi vào game
// =============================================================================
function pingServerOnce(host, port, version, timeoutMs = 12000) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        reject(new Error(`Ping timeout after ${timeoutMs}ms`));
      }
    }, timeoutMs);

    mc.ping({ host, port, version }, (err, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) {
        reject(err);
      } else {
        resolve(result);
      }
    });
  });
}

function evaluateServerPing(result) {
  const motd = extractText(result?.description || '');
  const versionName = extractText(result?.version?.name || '');
  const combined = `${motd} ${versionName}`.toLowerCase();
  const maxPlayers = typeof result?.players?.max === 'number' ? result.players.max : null;
  const onlinePlayers = typeof result?.players?.online === 'number' ? result.players.online : null;

  const notReadyKeywords = [
    'sleeping',
    'starting',
    'offline',
    'loading',
    'preparing',
    'stopped',
    'hibernating',
    'waking',
    'restarting',
    'server not found',
    'đang ngủ',
    'đang khởi động',
    'bảo trì',
  ];

  const matchedKeyword = notReadyKeywords.find((kw) => combined.includes(kw));
  if (matchedKeyword) {
    return {
      ready: false,
      reason: `Server chưa sẵn sàng (phát hiện "${matchedKeyword}" | MOTD: "${motd || 'N/A'}")`,
    };
  }

  if (maxPlayers === 0) {
    return {
      ready: false,
      reason: `Server đang đóng/ngủ (players.max = 0 | MOTD: "${motd || 'N/A'}")`,
    };
  }

  return {
    ready: true,
    motd,
    players: `${onlinePlayers ?? '?'}/${maxPlayers ?? '?'}`,
  };
}

// =============================================================================
// 4. Quản lý vòng đời tiến trình & giới hạn thời gian chơi
// =============================================================================
let shuttingDown = false;
let fatalExit = false;
let activeBot = null;
let sessionStartTime = null;
let sessionLimitTimer = null;

function getRemainingSessionMs() {
  if (!sessionStartTime) {
    return CONFIG.playMinutes * 60 * 1000;
  }
  const elapsed = Date.now() - sessionStartTime;
  return Math.max(0, CONFIG.playMinutes * 60 * 1000 - elapsed);
}

function startSessionCountdownIfNeeded() {
  if (sessionStartTime !== null) return;
  sessionStartTime = Date.now();
  const totalMs = CONFIG.playMinutes * 60 * 1000;
  log('SESSION', `Bắt đầu tính giờ phiên chơi: tối đa ${CONFIG.playMinutes} phút.`);

  sessionLimitTimer = setTimeout(() => {
    log('SESSION', `Đã hết ${CONFIG.playMinutes} phút treo máy. Đang thoát sạch...`);
    gracefulShutdown(0, 'Session time limit reached');
  }, totalMs);
}

function gracefulShutdown(exitCode = 0, reason = 'Shutdown requested') {
  if (shuttingDown) return;
  shuttingDown = true;

  if (sessionLimitTimer) {
    clearTimeout(sessionLimitTimer);
    sessionLimitTimer = null;
  }

  if (activeBot) {
    try {
      activeBot.clearControlStates();
    } catch {
      // ignore
    }
    try {
      activeBot.quit(reason);
    } catch {
      try {
        activeBot.end();
      } catch {
        // ignore
      }
    }
    activeBot = null;
  }

  setTimeout(() => {
    process.exit(exitCode);
  }, 400);
}

process.on('SIGINT', () => {
  log('SYSTEM', 'Nhận tín hiệu SIGINT, đang dừng bot...');
  gracefulShutdown(0, 'SIGINT');
});

process.on('SIGTERM', () => {
  log('SYSTEM', 'Nhận tín hiệu SIGTERM (GitHub Actions cancel), đang dừng bot...');
  gracefulShutdown(0, 'SIGTERM');
});

process.on('uncaughtException', (err) => {
  log('ERROR', `Uncaught exception: ${err?.message || err}`);
});

process.on('unhandledRejection', (err) => {
  log('ERROR', `Unhandled rejection: ${err?.message || err}`);
});

// =============================================================================
// 5. Cảm biến block & hành vi thông minh siêu nhẹ (KHÔNG dùng pathfinder)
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
]);

const WATER_NAMES = new Set(['water', 'flowing_water', 'bubble_column']);

function isHazardBlock(block) {
  if (!block || !block.name) return false;
  return HAZARD_NAMES.has(block.name) || block.name.includes('lava');
}

function isWaterBlock(block) {
  if (!block || !block.name) return false;
  return WATER_NAMES.has(block.name);
}

function isPassableBlock(block) {
  if (!block) return true;
  if (block.boundingBox === 'empty') return true;
  return block.name === 'air' || block.name === 'cave_air' || block.name === 'void_air';
}

function isSolidBlock(block) {
  if (!block) return false;
  return block.boundingBox === 'block' && !isWaterBlock(block);
}

function getBlockSafe(bot, x, y, z) {
  try {
    return bot.blockAt(new Vec3(Math.floor(x), Math.floor(y), Math.floor(z)));
  } catch {
    return null;
  }
}

function attachSmartBehaviors(bot) {
  let alive = false;
  let wanderInterval = null;
  let attackTimeout = null;
  let respawnTimeout = null;
  let jumpReleaseTimeout = null;

  // Trạng thái đi dạo xen kẽ nghỉ / ngồi (sneak)
  let phase = 'rest'; // 'walk' | 'rest'
  let phaseEndAt = Date.now() + randomInt(1500, 3000);
  let turnCooldownUntil = 0;

  function clearMovementControls() {
    try {
      bot.clearControlStates();
    } catch {
      // ignore
    }
  }

  function triggerShortJump(durationMs = 240) {
    if (!alive || shuttingDown) return;
    try {
      bot.setControlState('jump', true);
      if (jumpReleaseTimeout) clearTimeout(jumpReleaseTimeout);
      jumpReleaseTimeout = setTimeout(() => {
        try {
          if (bot.entity && !bot.entity.isInWater) {
            bot.setControlState('jump', false);
          }
        } catch {
          // ignore
        }
      }, durationMs);
    } catch {
      // ignore
    }
  }

  function stopAllBehaviors() {
    if (wanderInterval) {
      clearInterval(wanderInterval);
      wanderInterval = null;
    }
    if (attackTimeout) {
      clearTimeout(attackTimeout);
      attackTimeout = null;
    }
    if (jumpReleaseTimeout) {
      clearTimeout(jumpReleaseTimeout);
      jumpReleaseTimeout = null;
    }
    clearMovementControls();
  }

  function rotateAwayFromObstacle() {
    if (!bot.entity) return;
    const deg = randomBetween(90, 210);
    const direction = Math.random() < 0.5 ? 1 : -1;
    const newYaw = bot.entity.yaw + direction * ((deg * Math.PI) / 180);
    const newPitch = randomBetween(-0.18, 0.12);
    bot.look(newYaw, newPitch, false).catch(() => {});
    turnCooldownUntil = Date.now() + 550;
  }

  function tickWanderSensor() {
    if (!alive || shuttingDown || !bot.entity || !bot.entity.position) return;

    const pos = bot.entity.position;
    const feetBlock = getBlockSafe(bot, pos.x, pos.y, pos.z);
    const headBlock = getBlockSafe(bot, pos.x, pos.y + 1, pos.z);
    const inWater = Boolean(bot.entity.isInWater || isWaterBlock(feetBlock) || isWaterBlock(headBlock));

    // 1. Ưu tiên tự bơi khi xuống nước
    if (inWater) {
      bot.setControlState('sneak', false);
      bot.setControlState('jump', true);
      bot.setControlState('forward', true);

      const yaw = bot.entity.yaw;
      const fx = -Math.sin(yaw);
      const fz = -Math.cos(yaw);
      const wallAhead = getBlockSafe(bot, pos.x + fx * 1.1, pos.y + 1, pos.z + fz * 1.1);
      if (isSolidBlock(wallAhead) && Date.now() > turnCooldownUntil) {
        rotateAwayFromObstacle();
      }
      return;
    }

    // 2. Chuyển đổi pha đi bộ <-> đứng nghỉ/ngồi
    const now = Date.now();
    if (now >= phaseEndAt) {
      if (phase === 'walk') {
        phase = 'rest';
        phaseEndAt = now + randomInt(2500, 6500);
        bot.setControlState('forward', false);
        bot.setControlState('jump', false);

        const shouldSneak = Math.random() < 0.45;
        bot.setControlState('sneak', shouldSneak);

        // Xoay nhẹ tầm nhìn tự nhiên khi nghỉ
        const subtleYaw = bot.entity.yaw + randomBetween(-0.9, 0.9);
        const subtlePitch = randomBetween(-0.25, 0.2);
        bot.look(subtleYaw, subtlePitch, false).catch(() => {});
      } else {
        phase = 'walk';
        phaseEndAt = now + randomInt(3500, 8500);
        bot.setControlState('sneak', false);

        // Hơi đổi hướng tự nhiên khi bắt đầu đi
        const walkYaw = bot.entity.yaw + randomBetween(-0.6, 0.6);
        bot.look(walkYaw, randomBetween(-0.1, 0.1), false).catch(() => {});
      }
    }

    if (phase === 'rest') {
      bot.setControlState('forward', false);
      return;
    }

    if (now < turnCooldownUntil) {
      bot.setControlState('forward', false);
      return;
    }

    // 3. Quét block phía trước theo hướng yaw hiện tại
    const yaw = bot.entity.yaw;
    const fx = -Math.sin(yaw);
    const fz = -Math.cos(yaw);

    const probes = [0.85, 1.4];
    let mustTurn = false;
    let shouldStepJump = false;

    for (const dist of probes) {
      const tx = pos.x + fx * dist;
      const tz = pos.z + fz * dist;

      const blockBelow3 = getBlockSafe(bot, tx, pos.y - 3, tz);
      const blockBelow2 = getBlockSafe(bot, tx, pos.y - 2, tz);
      const blockBelow1 = getBlockSafe(bot, tx, pos.y - 1, tz);
      const blockFeet = getBlockSafe(bot, tx, pos.y, tz);
      const blockHead = getBlockSafe(bot, tx, pos.y + 1, tz);
      const blockAboveHead = getBlockSafe(bot, tx, pos.y + 2, tz);

      // Phát hiện lava / lửa / xương rồng / nguy hiểm
      if (
        isHazardBlock(blockBelow2) ||
        isHazardBlock(blockBelow1) ||
        isHazardBlock(blockFeet) ||
        isHazardBlock(blockHead)
      ) {
        mustTurn = true;
        break;
      }

      // Phát hiện tường cao >= 2 block hoặc trần thấp
      if (isSolidBlock(blockHead)) {
        mustTurn = true;
        break;
      }

      if (isSolidBlock(blockFeet)) {
        // Nếu phía trên bậc 1 block bị chắn -> tường/cản không thể nhảy qua
        if (!isPassableBlock(blockHead) || !isPassableBlock(blockAboveHead)) {
          mustTurn = true;
          break;
        }
        // Bậc 1 block hợp lệ -> nhảy lên
        if (dist <= 1.0) {
          shouldStepJump = true;
        }
      } else {
        // Phát hiện hố sâu (>= 3 block trống không phải nước)
        const isDeepDrop =
          isPassableBlock(blockBelow1) &&
          !isWaterBlock(blockBelow1) &&
          isPassableBlock(blockBelow2) &&
          !isWaterBlock(blockBelow2) &&
          isPassableBlock(blockBelow3) &&
          !isWaterBlock(blockBelow3);

        if (isDeepDrop) {
          mustTurn = true;
          break;
        }
      }
    }

    if (mustTurn) {
      bot.setControlState('forward', false);
      bot.setControlState('jump', false);
      rotateAwayFromObstacle();
      return;
    }

    bot.setControlState('sneak', false);
    bot.setControlState('forward', true);

    if (shouldStepJump && bot.entity.onGround) {
      triggerShortJump(260);
    }
  }

  function scheduleNextAttack() {
    if (!CONFIG.enableAttack || !alive || shuttingDown) return;

    const delayMs = Math.round(randomBetween(CONFIG.minAttackSec, CONFIG.maxAttackSec) * 1000);
    attackTimeout = setTimeout(() => {
      if (!alive || shuttingDown) return;

      try {
        bot.swingArm('right');
        // Thỉnh thoảng nhảy nhẹ khi vung tay (nếu đang đứng trên mặt đất và không đang ngồi)
        if (
          bot.entity &&
          bot.entity.onGround &&
          !bot.entity.isInWater &&
          phase !== 'rest' &&
          Math.random() < 0.35
        ) {
          triggerShortJump(220);
        }
      } catch {
        // ignore
      }

      scheduleNextAttack();
    }, delayMs);
  }

  function startBehaviors() {
    stopAllBehaviors();

    if (CONFIG.enableWander) {
      phase = 'walk';
      phaseEndAt = Date.now() + randomInt(3000, 7000);
      wanderInterval = setInterval(tickWanderSensor, 350);
    }

    if (CONFIG.enableAttack) {
      scheduleNextAttack();
    }
  }

  bot.on('spawn', () => {
    alive = true;
    startSessionCountdownIfNeeded();
    log(
      'BOT',
      `Đã vào game với tên "${bot.username}" tại vị trí (${Math.floor(bot.entity.position.x)}, ${Math.floor(bot.entity.position.y)}, ${Math.floor(bot.entity.position.z)}).`
    );
    startBehaviors();
  });

  bot.on('death', () => {
    alive = false;
    log('BOT', 'Nhân vật đã chết — dừng toàn bộ phím điều khiển để giữ kết nối ổn định.');
    stopAllBehaviors();

    if (CONFIG.enableRespawn && !shuttingDown) {
      if (respawnTimeout) clearTimeout(respawnTimeout);
      respawnTimeout = setTimeout(() => {
        if (shuttingDown || fatalExit) return;
        try {
          log('BOT', 'Đang gọi bot.respawn() sau 2.5 giây...');
          bot.respawn();
        } catch (err) {
          log('WARN', `Không thể respawn: ${err?.message || err}`);
        }
      }, 2500);
    }
  });

  return () => {
    alive = false;
    if (respawnTimeout) {
      clearTimeout(respawnTimeout);
      respawnTimeout = null;
    }
    stopAllBehaviors();
  };
}

// =============================================================================
// 6. Kết nối một phiên Bot & xử lý Kick/Ban
// =============================================================================
function runBotSession(username) {
  return new Promise((resolve) => {
    log('CONNECT', `Đang kết nối tới ${CONFIG.host}:${CONFIG.port} (v${CONFIG.version}) với tên "${username}"...`);

    const bot = mineflayer.createBot({
      host: CONFIG.host,
      port: CONFIG.port,
      username,
      version: CONFIG.version,
      auth: 'offline',
      viewDistance: 'tiny',
      respawn: false,
      checkTimeoutInterval: 30000,
    });

    activeBot = bot;
    const cleanupBehaviors = attachSmartBehaviors(bot);
    let handledKick = false;
    let resolved = false;

    function finishSession(reason) {
      if (resolved) return;
      resolved = true;
      cleanupBehaviors();
      if (activeBot === bot) activeBot = null;
      resolve(reason);
    }

    function handleKickReason(source, rawReason) {
      const decoded = extractText(rawReason) || 'Không rõ lý do';
      if (!handledKick) {
        handledKick = true;
        log('KICK', `[${source}] Bị ngắt kết nối với lý do: "${decoded}"`);
      }

      if (containsBanKeyword(decoded)) {
        fatalExit = true;
        log('ANTI-BAN', `Phát hiện từ khóa cấm/khóa trong lý do kick ("${decoded}"). Thoát tiến trình ngay lập tức!`);
        cleanupBehaviors();
        try {
          bot.end();
        } catch {
          // ignore
        }
        process.exit(0);
      }
    }

    bot.on('kicked', (reason) => {
      handleKickReason('kicked', reason);
    });

    if (bot._client) {
      bot._client.on('kick_disconnect', (packet) => {
        handleKickReason('kick_disconnect', packet?.reason ?? packet);
      });
      bot._client.on('disconnect', (packet) => {
        handleKickReason('disconnect', packet?.reason ?? packet);
      });
    }

    bot.on('error', (err) => {
      log('WARN', `Lỗi socket/bot: ${err?.message || err}`);
    });

    bot.on('end', (reason) => {
      log('DISCONNECT', `Đã rời máy chủ (${reason || 'end'}).`);
      finishSession(reason || 'end');
    });
  });
}

// =============================================================================
// 7. Vòng lặp chính: Dò server -> Vào game -> Tự thoát khi hết giờ / bị ban
// =============================================================================
async function main() {
  const sessionUsername = CONFIG.randomUsername
    ? generateRealisticUsername()
    : sanitizeUsername(CONFIG.customUsername);

  log('CONFIG', `Host: ${CONFIG.host}:${CONFIG.port} | Version: ${CONFIG.version} | Thời gian: ${CONFIG.playMinutes} phút`);
  log(
    'CONFIG',
    `Username: ${sessionUsername} (${CONFIG.randomUsername ? 'ngẫu nhiên' : 'tùy chỉnh'}) | Attack: ${CONFIG.enableAttack} (${CONFIG.minAttackSec}s-${CONFIG.maxAttackSec}s) | Wander: ${CONFIG.enableWander} | Respawn: ${CONFIG.enableRespawn}`
  );

  while (!shuttingDown && !fatalExit) {
    if (getRemainingSessionMs() <= 5000) {
      log('SESSION', 'Đã hết thời gian phiên chơi. Kết thúc.');
      break;
    }

    // Bước 1: Dò server bằng mc.ping mỗi 30–60 giây
    let serverReady = false;
    while (!serverReady && !shuttingDown && !fatalExit) {
      try {
        log('PING', `Đang kiểm tra trạng thái máy chủ ${CONFIG.host}:${CONFIG.port}...`);
        const pingRes = await pingServerOnce(CONFIG.host, CONFIG.port, CONFIG.version);
        const status = evaluateServerPing(pingRes);

        if (status.ready) {
          log('PING', `Máy chủ đã trực tuyến (${status.players}) — MOTD: "${status.motd || 'OK'}". Chuẩn bị vào game!`);
          serverReady = true;
          break;
        } else {
          log('PING', status.reason);
        }
      } catch (err) {
        log('PING', `Chưa kết nối được tới máy chủ (${err?.message || 'offline'}).`);
      }

      if (shuttingDown || fatalExit) break;
      if (getRemainingSessionMs() <= 5000) break;

      const waitSec = randomInt(30, 60);
      log('PING', `Chờ ${waitSec} giây rồi kiểm tra lại...`);
      await sleep(waitSec * 1000);
    }

    if (shuttingDown || fatalExit || getRemainingSessionMs() <= 5000) break;

    // Bước 2: Kết nối vào game
    await runBotSession(sessionUsername);

    if (shuttingDown || fatalExit) break;

    if (getRemainingSessionMs() <= 5000) {
      log('SESSION', 'Đã hoàn thành thời gian treo máy.');
      break;
    }

    const reconnectSec = randomInt(15, 30);
    log('RECONNECT', `Mất kết nối ngoài ý muốn. Sẽ kiểm tra lại server sau ${reconnectSec} giây...`);
    await sleep(reconnectSec * 1000);
  }

  gracefulShutdown(0, 'Completed');
}

main().catch((err) => {
  log('FATAL', err?.message || String(err));
  process.exit(1);
});
