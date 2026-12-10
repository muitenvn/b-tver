'use strict';

const mineflayer = require('mineflayer');
const mc = require('minecraft-protocol');
const { createSurvivalController } = require('./survival');
const {
  normalizeAngle,
  getBlockSafe,
  isHazardBlock,
  isWaterBlock,
  isTallObstacle,
  isPassableBlock,
  isSolidBlock,
  isOpenToSky,
  isCaveMouthTrap,
  isSafeToDigTerrain,
  hasFluidOrHazardAdjacent,
  probeColumn3D,
  isDirectionSafeStep,
  findPath3D,
  pickSmartSurfaceWaypoint,
  findBestShoreDirection,
  rankSmartCarveDirections,
} = require('./navigation3d');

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
  enableMobCombat: parseBool(process.env.ENABLE_MOB_COMBAT, true),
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
// 5. Cảm biến không gian 3D Micro-A* & hành vi di chuyển tự nhiên (512MB / 0.1 vCPU)
// =============================================================================
async function equipBestToolForBlock(bot, block) {
  if (!block || !block.name) return;
  const n = block.name;
  let priority = null;
  if (
    n.includes('stone') ||
    n.includes('deepslate') ||
    n.includes('cobble') ||
    n.includes('ore') ||
    n.includes('granite') ||
    n.includes('diorite') ||
    n.includes('andesite') ||
    n.includes('tuff') ||
    n.includes('terracotta') ||
    n.includes('calcite') ||
    n.includes('coal') ||
    n.includes('brick')
  ) {
    priority = ['netherite_pickaxe', 'diamond_pickaxe', 'iron_pickaxe', 'stone_pickaxe', 'wooden_pickaxe'];
  } else if (
    n.includes('dirt') ||
    n.includes('grass') ||
    n.includes('sand') ||
    n.includes('gravel') ||
    n.includes('clay') ||
    n.includes('snow') ||
    n.includes('mud') ||
    n.includes('podzol')
  ) {
    priority = ['netherite_shovel', 'diamond_shovel', 'iron_shovel', 'stone_shovel', 'wooden_shovel'];
  } else if (n.includes('log') || n.includes('wood') || n.includes('plank')) {
    priority = ['netherite_axe', 'diamond_axe', 'iron_axe', 'stone_axe', 'wooden_axe'];
  }

  if (!priority) return;
  try {
    const items = bot.inventory.items();
    for (let i = 0; i < priority.length; i++) {
      const found = items.find((it) => it.name === priority[i]);
      if (found) {
        if (!bot.heldItem || bot.heldItem.name !== found.name) {
          await bot.equip(found, 'hand');
        }
        return;
      }
    }
  } catch {
    // ignore
  }
}

function attachSmartBehaviors(bot) {
  let alive = false;
  let wanderInterval = null;
  let lookInterval = null;
  let attackTimeout = null;
  let respawnTimeout = null;
  let jumpReleaseTimeout = null;
  let strafeTimeout = null;

  // Vòng đệm cố định 48 ô 2x2 đã đi qua (<2KB RAM) để bot đi vòng rộng, tránh lặp lối cũ
  const VISITED_LIMIT = 48;
  const visitedZones = [];

  // Neo vùng tuần tra an toàn quanh vị trí spawn
  let homePos = null;
  let orbitSign = Math.random() < 0.5 ? 1 : -1;

  // Bộ nhớ đường đi Micro-A* 3D đang bám theo
  let activePath = [];
  let pathIndex = 0;
  let pathMode = 'none'; // 'patrol' | 'cave_escape' | 'none'
  let lastPathPlanAt = 0;
  let waypointStartedAt = 0;

  // Máy trạng thái hành vi tự nhiên
  let phase = 'rest'; // 'walk' | 'rest' | 'unstuck'
  let phaseEndAt = Date.now() + randomInt(1500, 3200);
  let targetYaw = 0;
  let targetPitch = 0;
  let sprintUntil = 0;
  let nextGlanceAt = 0;
  let glanceOffsetYaw = 0;
  let glanceOffsetPitch = 0;
  let glanceUntil = 0;
  let unstuckUntil = 0;

  // Theo dõi chống kẹt vị trí 3D
  let lastProgressCheckAt = 0;
  let lastCheckX = 0;
  let lastCheckZ = 0;

  function clearActivePath() {
    activePath = [];
    pathIndex = 0;
    pathMode = 'none';
  }

  function recordVisitedZone(x, z) {
    const key = `${Math.floor(x / 2)},${Math.floor(z / 2)}`;
    if (visitedZones[visitedZones.length - 1] === key) return;
    visitedZones.push(key);
    if (visitedZones.length > VISITED_LIMIT) {
      visitedZones.shift();
    }
  }

  function countRecentVisits(x, z) {
    const key = `${Math.floor(x / 2)},${Math.floor(z / 2)}`;
    let count = 0;
    for (let i = 0; i < visitedZones.length; i++) {
      if (visitedZones[i] === key) count++;
    }
    return count;
  }

  function clearMovementControls() {
    try {
      bot.clearControlStates();
    } catch {
      // ignore
    }
  }

  function triggerShortJump(durationMs = 230) {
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

  function triggerBriefStrafe() {
    if (!alive || shuttingDown || phase !== 'walk' || !bot.entity || !bot.entity.position) return;
    const dir = Math.random() < 0.5 ? 'left' : 'right';
    const sideYaw = normalizeAngle(bot.entity.yaw + (dir === 'left' ? Math.PI / 2 : -Math.PI / 2));
    // Chỉ lách ngang nếu hướng đó an toàn và thoáng trời
    if (!isDirectionSafeStep(bot, bot.entity.position, sideYaw, 0.9, true).safe) {
      return;
    }
    try {
      bot.setControlState('left', dir === 'left');
      bot.setControlState('right', dir === 'right');
      if (strafeTimeout) clearTimeout(strafeTimeout);
      strafeTimeout = setTimeout(() => {
        try {
          bot.setControlState('left', false);
          bot.setControlState('right', false);
        } catch {
          // ignore
        }
      }, randomInt(320, 620));
    } catch {
      // ignore
    }
  }

  function stopAllBehaviors() {
    clearActivePath();
    if (survivalController) {
      survivalController.stop();
    }
    if (wanderInterval) {
      clearInterval(wanderInterval);
      wanderInterval = null;
    }
    if (lookInterval) {
      clearInterval(lookInterval);
      lookInterval = null;
    }
    if (attackTimeout) {
      clearTimeout(attackTimeout);
      attackTimeout = null;
    }
    if (jumpReleaseTimeout) {
      clearTimeout(jumpReleaseTimeout);
      jumpReleaseTimeout = null;
    }
    if (strafeTimeout) {
      clearTimeout(strafeTimeout);
      strafeTimeout = null;
    }
    clearMovementControls();
  }

  // Trạng thái theo dõi hang / hố và đào bậc thang 3D thoát lên mặt đất
  let undergroundSince = 0;
  let caveEscapeBestY = -999;
  let caveEscapeProgressAt = 0;
  let consecutiveStuckCount = 0;
  let carvingBusy = false;
  let lastCarveAt = 0;
  let caveEscapeYaw = null;

  /**
   * Tự đập khối tạo bậc thang 3D đi lên (chọn hướng thông minh: khối mềm nhất, mái mỏng nhất, gần trời sáng nhất)
   * khi bot lọt hang, hố sâu hoặc vướng địa hình cao không còn lối đi bộ nào.
   */
  async function carveEscapeStep3D(preferredYaw, reasonLabel = 'thoát vật cản') {
    if (carvingBusy || !alive || shuttingDown || !bot.entity || !bot.entity.position) return false;
    carvingBusy = true;
    clearActivePath();

    try {
      bot.clearControlStates();
      const pos = bot.entity.position;
      const bx = Math.floor(pos.x);
      const by = Math.floor(pos.y + 0.15);
      const bz = Math.floor(pos.z);

      const cardinals = rankSmartCarveDirections(bot, pos, preferredYaw, homePos);

      for (let i = 0; i < cardinals.length; i++) {
        const dir = cardinals[i];
        const nx = bx + dir.dx;
        const nz = bz + dir.dz;

        const baseStep = getBlockSafe(bot, nx, by, nz);
        const belowStep = getBlockSafe(bot, nx, by - 1, nz);
        const headAboveSelf = getBlockSafe(bot, bx, by + 2, bz);
        const frontMid = getBlockSafe(bot, nx, by + 1, nz);
        const frontHigh = getBlockSafe(bot, nx, by + 2, nz);
        const frontTop = getBlockSafe(bot, nx, by + 3, nz);

        // Chế độ leo bậc lên 1 tầng (baseStep là đất/đá chắc chắn)
        const canStepUp =
          baseStep &&
          isSolidBlock(baseStep) &&
          !isTallObstacle(baseStep) &&
          !isHazardBlock(baseStep);

        // Chế độ phá khối ngang qua (baseStep trống, dưới chân chắc chắn, chỉ vướng phần đầu/lá cây)
        const canPassFlat =
          isPassableBlock(baseStep) &&
          !isWaterBlock(baseStep) &&
          belowStep &&
          isSolidBlock(belowStep) &&
          !isHazardBlock(belowStep);

        if (!canStepUp && !canPassFlat) continue;

        const targetsToClear = canStepUp
          ? [headAboveSelf, frontMid, frontHigh, frontTop]
          : [frontMid, headAboveSelf];

        // Kiểm tra tất cả khối cần đập đều an toàn (không gặp bedrock/rương/lava/nước)
        let directionSafe = true;
        const digList = [];
        for (let k = 0; k < targetsToClear.length; k++) {
          const blk = targetsToClear[k];
          if (!blk || isPassableBlock(blk)) continue;
          if (!isSafeToDigTerrain(bot, blk) || hasFluidOrHazardAdjacent(bot, blk.position)) {
            directionSafe = false;
            break;
          }
          digList.push(blk);
        }

        if (!directionSafe) continue;

        if (digList.length > 0) {
          log('ESCAPE3D', `Đang đập ${digList.length} khối tạo đường 3D (${reasonLabel})...`);
        }

        let digFailed = false;
        for (let k = 0; k < digList.length; k++) {
          if (!alive || shuttingDown) return false;
          const b = getBlockSafe(bot, digList[k].position.x, digList[k].position.y, digList[k].position.z);
          if (!b || isPassableBlock(b)) continue;
          if (!isSafeToDigTerrain(bot, b)) {
            digFailed = true;
            break;
          }
          try {
            await equipBestToolForBlock(bot, b);
            targetYaw = dir.yaw;
            await bot.lookAt(b.position.offset(0.5, 0.5, 0.5), false);
            await bot.dig(b, true);
            await sleep(randomInt(110, 200));
          } catch {
            digFailed = true;
            break;
          }
        }

        if (digFailed) continue;

        // Bước lên bậc thang vừa đào
        caveEscapeYaw = dir.yaw;
        targetYaw = dir.yaw;
        targetPitch = canStepUp ? -0.18 : 0;
        await bot.look(dir.yaw, targetPitch, true).catch(() => {});

        bot.setControlState('sneak', false);
        bot.setControlState('back', false);
        bot.setControlState('forward', true);
        if (canStepUp) {
          bot.setControlState('jump', true);
        }

        await sleep(canStepUp ? 540 : 400);
        bot.setControlState('jump', false);
        bot.setControlState('forward', false);
        lastCarveAt = Date.now();
        consecutiveStuckCount = 0;
        return true;
      }

      lastCarveAt = Date.now();
      return false;
    } finally {
      carvingBusy = false;
    }
  }

  const survivalController = createSurvivalController(bot, {
    config: CONFIG,
    log,
    isAlive: () => alive,
    isShuttingDown: () => shuttingDown || fatalExit,
    normalizeAngle,
    probeColumn3D,
    isOpenToSky,
    isDirectionSafeStep,
    findPath3D,
    carveEscapeStep3D,
    getBlockSafe,
    isHazardBlock,
    isWaterBlock,
    isSolidBlock,
    isPassableBlock,
    triggerShortJump,
    setLookTarget: (yaw, pitch) => {
      targetYaw = normalizeAngle(yaw);
      targetPitch = Math.max(-1.1, Math.min(1.1, pitch));
      glanceUntil = 0;
    },
    setHomePos: (newHome) => {
      homePos = newHome;
    },
  });

  /**
   * Chấm điểm một tia 3D dự phòng khi chưa có đường Micro-A* (né hang, né miệng hang dốc, giữ vòng tròn).
   */
  function evaluateRay3D(pos, candidateYaw, currentYaw) {
    const fx = -Math.sin(candidateYaw);
    const fz = -Math.cos(candidateYaw);

    let simY = Math.floor(pos.y + 0.15);
    const currentlyUnderSky = isOpenToSky(bot, pos.x, simY, pos.z, 20);
    let score = 0;
    let firstStepKind = 'flat';
    let clearSteps = 0;
    let leadsToSky = false;

    const sideOffset = 0.34;
    const lx = pos.x + fx * 0.88 - fz * sideOffset;
    const lz = pos.z + fz * 0.88 + fx * sideOffset;
    const rx = pos.x + fx * 0.88 + fz * sideOffset;
    const rz = pos.z + fz * 0.88 - fx * sideOffset;
    const leftHead = getBlockSafe(bot, lx, simY + 1, lz);
    const rightHead = getBlockSafe(bot, rx, simY + 1, rz);
    if (isSolidBlock(leftHead) || isSolidBlock(rightHead)) {
      score -= 14;
    }

    const stepDistances = [0.9, 1.9, 2.9];
    for (let i = 0; i < stepDistances.length; i++) {
      const dist = stepDistances[i];
      const tx = pos.x + fx * dist;
      const tz = pos.z + fz * dist;
      const col = probeColumn3D(bot, tx, simY, tz);

      if (i === 0) firstStepKind = col.kind;

      if (col.kind === 'hazard') {
        return { walkable: false, score: -1000, firstStepKind, clearSteps, leadsToSky };
      }

      if (col.kind === 'blocked' || col.kind === 'deep_drop') {
        if (i === 0) {
          return { walkable: false, score: -500, firstStepKind, clearSteps, leadsToSky };
        }
        score -= (stepDistances.length - i) * 14;
        break;
      }

      if (col.kind === 'water') {
        if (i === 0) {
          return { walkable: false, score: -260, firstStepKind, clearSteps, leadsToSky };
        }
        score -= 28;
        break;
      }

      if (col.kind === 'step_up') {
        const headroom = getBlockSafe(bot, pos.x + fx * (i === 0 ? 0 : stepDistances[i - 1]), simY + 2, pos.z + fz * (i === 0 ? 0 : stepDistances[i - 1]));
        if (!isPassableBlock(headroom)) {
          if (i === 0) return { walkable: false, score: -420, firstStepKind: 'blocked', clearSteps, leadsToSky };
          break;
        }
      }

      clearSteps++;
      score += 24;

      const stepOpenSky = isOpenToSky(bot, tx, col.nextY, tz, 20);
      if (stepOpenSky) {
        leadsToSky = true;
      }

      if (currentlyUnderSky && !stepOpenSky) {
        score -= i === 0 ? 72 : i === 1 ? 50 : 32;
      } else if (currentlyUnderSky && col.kind === 'step_down' && isCaveMouthTrap(bot, Math.floor(tx), col.nextY, Math.floor(tz))) {
        score -= 34;
      } else if (!currentlyUnderSky && stepOpenSky) {
        score += 80;
      }

      if (!currentlyUnderSky) {
        if (col.kind === 'step_up') score += 26;
        if (col.kind === 'step_down') score -= 30;
      } else {
        if (col.kind === 'step_up') score -= 3;
        if (col.kind === 'step_down') score -= 8;
      }

      const visits = countRecentVisits(tx, tz);
      if (visits > 0) {
        score -= visits * 13;
      }

      simY = col.nextY;
    }

    const turnDiff = Math.abs(normalizeAngle(candidateYaw - currentYaw));
    score -= turnDiff * 8;

    if (homePos) {
      const targetX = pos.x + fx * 2.5;
      const targetZ = pos.z + fz * 2.5;
      const dxHome = homePos.x - pos.x;
      const dzHome = homePos.z - pos.z;
      const distHome = Math.hypot(dxHome, dzHome);

      if (distHome > 22) {
        const nextDistHome = Math.hypot(homePos.x - targetX, homePos.z - targetZ);
        score += (distHome - nextDistHome) * 14;
      } else if (distHome > 4) {
        const angleToHome = Math.atan2(-dxHome, -dzHome);
        const tangentYaw = normalizeAngle(angleToHome + orbitSign * (Math.PI / 2));
        const tangentDiff = Math.abs(normalizeAngle(candidateYaw - tangentYaw));
        score += (Math.PI - tangentDiff) * 3.2;
      }
    }

    score += randomBetween(-3, 3);

    return {
      walkable: clearSteps > 0,
      score,
      firstStepKind,
      clearSteps,
      leadsToSky,
    };
  }

  function findBestDirection3D(pos, baseYaw, fullCircle = false) {
    const offsetsDeg = fullCircle
      ? [0, 30, -30, 60, -60, 90, -90, 120, -120, 150, -150, 180]
      : [0, 22, -22, 48, -48, 78, -78];

    let best = null;
    for (let i = 0; i < offsetsDeg.length; i++) {
      const yaw = normalizeAngle(baseYaw + (offsetsDeg[i] * Math.PI) / 180);
      const res = evaluateRay3D(pos, yaw, baseYaw);
      if (!best || res.score > best.score) {
        best = { yaw, ...res };
      }
    }
    return best;
  }

  /**
   * Bám theo đường đi Micro-A* 3D mượt mà với phản xạ đón bậc nhảy + phanh mép vực/hang theo thời gian thực (160ms).
   * Trả về 'following' | 'arrived' | 'blocked'.
   */
  function followActivePathTick(pos, now, options = {}) {
    const requireOpenSky = options.requireOpenSky !== false;
    const allowSprint = options.allowSprint !== false;

    if (!activePath || pathIndex >= activePath.length) {
      return 'arrived';
    }

    // Tự động chuyển sang điểm tiếp theo khi lại gần điểm hiện tại
    while (pathIndex < activePath.length) {
      const wp = activePath[pathIndex];
      const distXZ = Math.hypot(wp.x - pos.x, wp.z - pos.z);
      const dy = Math.abs(wp.y - pos.y);
      const reachThreshold = pathIndex === activePath.length - 1 ? 0.85 : 0.92;
      if (distXZ <= reachThreshold && dy <= 1.3) {
        pathIndex++;
        waypointStartedAt = now;
      } else {
        break;
      }
    }

    if (pathIndex >= activePath.length) {
      clearActivePath();
      return 'arrived';
    }

    // Quá 4.5 giây chưa tới được 1 điểm -> đường bị cản động -> tính lại đường
    if (waypointStartedAt > 0 && now - waypointStartedAt > 4500) {
      clearActivePath();
      return 'blocked';
    }

    const wp = activePath[pathIndex];
    const dx = wp.x - pos.x;
    const dz = wp.z - pos.z;
    const moveYaw = Math.atan2(-dx, -dz);

    // Phanh phản xạ tức thời: kiểm tra bước sát chân (0.72 và 1.15 block) tránh trượt chân vào lava/hố sâu/cửa hang
    const nearCheck = isDirectionSafeStep(bot, pos, moveYaw, 0.72, requireOpenSky);
    const midCheck = isDirectionSafeStep(bot, pos, moveYaw, 1.15, requireOpenSky);

    if (!nearCheck.safe) {
      bot.setControlState('forward', false);
      bot.setControlState('sprint', false);
      clearActivePath();
      return 'blocked';
    }

    if (!midCheck.safe && (midCheck.kind === 'hazard' || midCheck.kind === 'deep_drop' || midCheck.kind === 'cave')) {
      bot.setControlState('sprint', false);
      clearActivePath();
      return 'blocked';
    }

    // Hướng nhìn tự nhiên: nhìn xa hơn 1 điểm phía trước thay vì cúi gằm nhìn mũi chân
    const lookPt = activePath[Math.min(activePath.length - 1, pathIndex + 1)] || wp;
    const ldx = lookPt.x - pos.x;
    const ldz = lookPt.z - pos.z;
    const ldy = lookPt.y - pos.y;
    const lookDist = Math.max(0.8, Math.hypot(ldx, ldz));

    // Khi cua gắt bám sát moveYaw, khi đi thẳng nhìn trước 1 nhịp mềm mại
    const yawToWp = moveYaw;
    const yawToLook = Math.atan2(-ldx, -ldz);
    const blendYaw = Math.abs(normalizeAngle(yawToLook - yawToWp)) < 0.65 ? yawToLook : yawToWp;

    // Thỉnh thoảng liếc ngang nhẹ tự nhiên khi đang đi trên đoạn đường phẳng thoáng
    if (now > glanceUntil && Math.random() < 0.018 && nearCheck.kind === 'flat') {
      glanceOffsetYaw = randomBetween(-0.42, 0.42);
      glanceOffsetPitch = randomBetween(-0.14, 0.1);
      glanceUntil = now + randomInt(450, 850);
    }

    const activeGlanceYaw = now < glanceUntil ? glanceOffsetYaw : 0;
    const activeGlancePitch = now < glanceUntil ? glanceOffsetPitch : 0;

    targetYaw = normalizeAngle(blendYaw + activeGlanceYaw);
    targetPitch = Math.max(
      -0.45,
      Math.min(0.42, Math.atan2(ldy * 0.55, lookDist) + activeGlancePitch)
    );

    // Chú ý: hướng di chuyển thực tế cần thân xoay gần với moveYaw để đi chuẩn lên điểm
    const yawErr = Math.abs(normalizeAngle(moveYaw - bot.entity.yaw));
    if (yawErr > 1.05) {
      targetYaw = moveYaw;
      glanceUntil = 0;
      bot.setControlState('forward', false);
      bot.setControlState('sprint', false);
      return 'following';
    }

    bot.setControlState('sneak', false);
    bot.setControlState('back', false);
    bot.setControlState('forward', true);

    // Nhảy đón bậc thông minh: kích hoạt ngay trước khi chạm gờ bậc 1 block (0.65 -> 1.05 block)
    const needJump =
      nearCheck.kind === 'step_up' ||
      (midCheck.kind === 'step_up' && Math.hypot(dx, dz) > 0.65) ||
      (wp.y > pos.y + 0.45 && Math.hypot(dx, dz) < 1.35);

    if (needJump && bot.entity.onGround) {
      triggerShortJump(240);
    }

    // Chạy nhanh ngắn tự nhiên khi còn ít nhất 2 điểm phẳng thẳng phía trước
    const remainingWaypoints = activePath.length - pathIndex;
    const canSprint =
      allowSprint &&
      remainingWaypoints >= 2 &&
      nearCheck.kind === 'flat' &&
      midCheck.kind === 'flat' &&
      !needJump &&
      yawErr < 0.35;

    if (canSprint && now > sprintUntil && Math.random() < 0.08) {
      sprintUntil = now + randomInt(1300, 2900);
    }
    bot.setControlState('sprint', canSprint && now < sprintUntil);

    if (yawErr > 0.4 && yawErr < 0.85 && nearCheck.kind === 'flat' && Math.random() < 0.06) {
      triggerBriefStrafe();
    }

    return 'following';
  }

  /**
   * Tìm người chơi hoặc sinh vật thân thiện gần đó để liếc nhìn tự nhiên khi nghỉ.
   */
  function findNearbyLookTarget() {
    if (!bot.entity) return null;
    try {
      const entity = bot.nearestEntity((e) => {
        if (!e || e === bot.entity || !e.position) return false;
        const dist = e.position.distanceTo(bot.entity.position);
        if (dist > 10 || dist < 1.2) return false;
        return e.type === 'player' || e.type === 'mob' || e.type === 'animal';
      });
      return entity || null;
    } catch {
      return null;
    }
  }

  /**
   * Xoay đầu mượt tự nhiên theo nhịp 100ms với tốc độ xoay biến thiên theo góc lệch (giống tay cầm chuột người thật).
   */
  function tickSmoothLook() {
    if (!alive || shuttingDown || !bot.entity) return;

    const currentYaw = bot.entity.yaw;
    const currentPitch = bot.entity.pitch;
    const dyaw = normalizeAngle(targetYaw - currentYaw);
    const dpitch = targetPitch - currentPitch;

    if (Math.abs(dyaw) < 0.012 && Math.abs(dpitch) < 0.012) return;

    const absYaw = Math.abs(dyaw);
    const baseFactor = phase === 'rest' ? 0.24 : absYaw > 0.9 ? 0.44 : 0.34;
    const jitterFactor = baseFactor * randomBetween(0.88, 1.12);
    const maxYawStep = phase === 'rest' ? 0.28 : 0.52;
    const yawDelta = Math.max(-maxYawStep, Math.min(maxYawStep, dyaw * jitterFactor));
    const pitchDelta = dpitch * (baseFactor * 0.9);

    const nextYaw = normalizeAngle(currentYaw + yawDelta);
    const nextPitch = Math.max(-1.1, Math.min(1.1, currentPitch + pitchDelta));

    bot.look(nextYaw, nextPitch, true).catch(() => {});
  }

  function tickWanderSensor() {
    if (!alive || shuttingDown || !bot.entity || !bot.entity.position) return;
    if (carvingBusy) return;

    const pos = bot.entity.position;
    const now = Date.now();
    recordVisitedZone(pos.x, pos.z);

    // 1. Tự bơi và tìm bờ thoáng trời gần nhất (quét xa 7 block 12 hướng) khi xuống nước
    const feetBlock = getBlockSafe(bot, pos.x, pos.y, pos.z);
    const headBlock = getBlockSafe(bot, pos.x, pos.y + 1, pos.z);
    const inWater = Boolean(bot.entity.isInWater || isWaterBlock(feetBlock) || isWaterBlock(headBlock));

    if (inWater) {
      clearActivePath();
      bot.setControlState('sneak', false);
      bot.setControlState('sprint', false);
      bot.setControlState('back', false);
      bot.setControlState('jump', true);
      bot.setControlState('forward', true);
      targetYaw = findBestShoreDirection(bot, pos, bot.entity.yaw);
      targetPitch = -0.14;
      return;
    }

    // 1.2. Phát hiện lọt vào hang / mái đá kín -> Tìm đường Micro-A* đi bộ ra trời sáng TRƯỚC, không có lối mới đập khối!
    const openSkyHere = isOpenToSky(bot, pos.x, Math.floor(pos.y + 0.15), pos.z, 22);
    if (!openSkyHere) {
      if (undergroundSince === 0) {
        undergroundSince = now;
        caveEscapeBestY = pos.y;
        caveEscapeProgressAt = now;
        clearActivePath();
      } else if (pos.y > caveEscapeBestY + 0.5) {
        caveEscapeBestY = pos.y;
        caveEscapeProgressAt = now;
      }

      if (now - undergroundSince >= 2400 && !survivalController.isBusy()) {
        // Nếu đã có đường thoát hang Micro-A* đang đi dở -> bám tiếp
        if (pathMode === 'cave_escape' && activePath.length > 0) {
          const st = followActivePathTick(pos, now, { requireOpenSky: false, allowSprint: false });
          if (st === 'following') return;
        }

        // Tìm đường đi bộ thoát lên mặt đất bằng Micro-A* 3D trước khi quyết định đập khối
        if (now - lastPathPlanAt >= 900) {
          lastPathPlanAt = now;
          const escPlan = findPath3D(bot, pos, homePos, {
            escapeMode: true,
            avoidCaves: false,
            maxNodes: 130,
            maxRange: 16,
          });
          if (
            escPlan.waypoints.length > 0 &&
            (escPlan.reachedSky || escPlan.waypoints[escPlan.waypoints.length - 1].y > Math.floor(pos.y) + 0.5)
          ) {
            activePath = escPlan.waypoints;
            pathIndex = 0;
            pathMode = 'cave_escape';
            waypointStartedAt = now;
            if (escPlan.reachedSky) {
              log('ESCAPE3D', `Tìm thấy lối đi bộ thoát hang ra trời sáng (${activePath.length} chặng) — không cần đập khối.`);
            }
            followActivePathTick(pos, now, { requireOpenSky: false, allowSprint: false });
            return;
          }
        }

        // Không còn đường đi bộ nào lên cao hơn hoặc đã kẹt độ cao quá 3.2 giây -> đập khối đào bậc thang 3D!
        if (now - lastCarveAt >= 450 && (now - caveEscapeProgressAt >= 2600 || activePath.length === 0)) {
          const escapeBearing =
            caveEscapeYaw ??
            (homePos
              ? Math.atan2(-(homePos.x - pos.x), -(homePos.z - pos.z))
              : bot.entity.yaw);
          void carveEscapeStep3D(escapeBearing, 'đào bậc thang thoát hang');
        }
        return;
      }
    } else {
      if (undergroundSince > 0 && now - undergroundSince >= 4000) {
        log('ESCAPE3D', `Đã thoát lên mặt đất thoáng trời tại Y=${Math.floor(pos.y)}!`);
      }
      if (pathMode === 'cave_escape') {
        clearActivePath();
      }
      undergroundSince = 0;
      caveEscapeYaw = null;
    }

    // 1.5. Bộ điều phối sinh tồn: tự ăn khi đói & săn Zombie trên mặt đất trong vùng 20 x 4 x 20
    if (survivalController.tick()) {
      clearActivePath();
      return;
    }

    if (!CONFIG.enableWander) {
      bot.setControlState('forward', false);
      bot.setControlState('sprint', false);
      return;
    }

    // 2. Xử lý pha thoát kẹt (unstuck) có kiểm tra an toàn phía sau
    if (phase === 'unstuck') {
      if (now < unstuckUntil) {
        const backYaw = normalizeAngle(bot.entity.yaw + Math.PI);
        const backSafe = isDirectionSafeStep(bot, pos, backYaw, 0.85, true).safe;
        bot.setControlState('forward', false);
        bot.setControlState('sprint', false);
        bot.setControlState('back', backSafe);
        return;
      }
      bot.setControlState('back', false);
      phase = 'walk';
      phaseEndAt = now + randomInt(4500, 9500);
      lastProgressCheckAt = now;
      lastCheckX = pos.x;
      lastCheckZ = pos.z;
    }

    // 3. Chuyển pha đi dạo <-> đứng nghỉ/quan sát tự nhiên
    if (now >= phaseEndAt) {
      if (phase === 'walk') {
        phase = 'rest';
        phaseEndAt = now + randomInt(2400, 6200);
        clearActivePath();
        bot.setControlState('forward', false);
        bot.setControlState('sprint', false);
        bot.setControlState('jump', false);
        bot.setControlState('left', false);
        bot.setControlState('right', false);

        const nearby = findNearbyLookTarget();
        const shouldSneak = nearby?.type === 'player' ? Math.random() < 0.55 : Math.random() < 0.3;
        bot.setControlState('sneak', shouldSneak);

        if (nearby && nearby.position) {
          const dx = nearby.position.x - pos.x;
          const dz = nearby.position.z - pos.z;
          const dy = nearby.position.y + (nearby.height || 1.5) * 0.7 - (pos.y + 1.62);
          targetYaw = Math.atan2(-dx, -dz);
          targetPitch = Math.atan2(dy, Math.hypot(dx, dz));
        } else {
          targetYaw = normalizeAngle(bot.entity.yaw + randomBetween(-1.25, 1.25));
          targetPitch = randomBetween(-0.3, 0.2);
        }
        nextGlanceAt = now + randomInt(1500, 3100);
      } else {
        phase = 'walk';
        phaseEndAt = now + randomInt(6000, 13000);
        bot.setControlState('sneak', false);
        if (Math.random() < 0.28) {
          orbitSign = -orbitSign;
        }
        lastProgressCheckAt = now;
        lastCheckX = pos.x;
        lastCheckZ = pos.z;
        clearActivePath();
      }
    }

    // Trong lúc nghỉ: liếc nhìn xung quanh hoặc dõi theo người chơi/sinh vật gần
    if (phase === 'rest') {
      bot.setControlState('forward', false);
      bot.setControlState('sprint', false);
      if (now >= nextGlanceAt) {
        const nearby = findNearbyLookTarget();
        if (nearby && nearby.position && Math.random() < 0.65) {
          const dx = nearby.position.x - pos.x;
          const dz = nearby.position.z - pos.z;
          const dy = nearby.position.y + (nearby.height || 1.5) * 0.7 - (pos.y + 1.62);
          targetYaw = Math.atan2(-dx, -dz);
          targetPitch = Math.atan2(dy, Math.hypot(dx, dz));
        } else {
          targetYaw = normalizeAngle(bot.entity.yaw + randomBetween(-0.95, 0.95));
          targetPitch = randomBetween(-0.26, 0.2);
        }
        nextGlanceAt = now + randomInt(1600, 3200);
      }
      return;
    }

    // 4. Phát hiện kẹt vị trí 3D khi đang đi bộ (ưu tiên tính lại đường Micro-A*, kẹt 2 nhịp mới đập khối)
    if (now - lastProgressCheckAt >= 1750) {
      const movedDist = Math.hypot(pos.x - lastCheckX, pos.z - lastCheckZ);
      lastProgressCheckAt = now;
      lastCheckX = pos.x;
      lastCheckZ = pos.z;

      if (movedDist < 0.3) {
        consecutiveStuckCount++;
        clearActivePath();

        if (consecutiveStuckCount >= 2 && now - lastCarveAt >= 1100) {
          void carveEscapeStep3D(bot.entity.yaw, 'đập khối thoát hố/vật cản');
          return;
        }

        const escape = findBestDirection3D(pos, normalizeAngle(bot.entity.yaw + Math.PI), true);
        targetYaw = escape ? escape.yaw : normalizeAngle(bot.entity.yaw + randomBetween(1.8, 3.6));
        targetPitch = randomBetween(-0.1, 0.08);
        phase = 'unstuck';
        unstuckUntil = now + 620;
        bot.setControlState('forward', false);
        bot.setControlState('sprint', false);
        if (bot.entity.onGround) {
          triggerShortJump(220);
        }
        return;
      } else {
        consecutiveStuckCount = 0;
      }
    }

    // 5. Tuần tra mặt đất thông minh bằng Micro-A* 3D (đi vòng qua cây/hàng rào/vách đá/nước/cửa hang)
    if (pathMode === 'patrol' && activePath.length > 0) {
      const status = followActivePathTick(pos, now, { requireOpenSky: true, allowSprint: true });
      if (status === 'following') return;
      if (status === 'arrived') {
        // Đã đến điểm ngắm cảnh -> có 40% nghỉ ngắm một chút cho tự nhiên
        if (Math.random() < 0.4) {
          phaseEndAt = now;
          return;
        }
      }
    }

    // Lập kế hoạch tuyến đường mới tới một điểm thoáng trời đẹp cách 6-14 block
    if (now - lastPathPlanAt >= 900) {
      lastPathPlanAt = now;
      const wpTarget = pickSmartSurfaceWaypoint(bot, pos, homePos, orbitSign, countRecentVisits);
      if (wpTarget) {
        const plan = findPath3D(bot, pos, wpTarget, {
          avoidCaves: true,
          maxNodes: 105,
          maxRange: 16,
          goalRadius: 1.4,
          visitedPenaltyFn: (x, z) => countRecentVisits(x, z) * 0.75,
        });
        if (plan.waypoints.length > 0) {
          activePath = plan.waypoints;
          pathIndex = 0;
          pathMode = 'patrol';
          waypointStartedAt = now;
          const st = followActivePathTick(pos, now, { requireOpenSky: true, allowSprint: true });
          if (st === 'following') return;
        }
      }
    }

    // 6. Dự phòng bằng cảm biến quạt 3D nếu khu vực xung quanh quá hẹp không tìm được đích xa
    const forwardBest = findBestDirection3D(pos, bot.entity.yaw, false);
    if (!forwardBest || !forwardBest.walkable) {
      bot.setControlState('forward', false);
      bot.setControlState('sprint', false);
      const escapeBest = findBestDirection3D(pos, bot.entity.yaw, true);
      if (escapeBest && escapeBest.walkable) {
        targetYaw = escapeBest.yaw;
      } else if (now - lastCarveAt >= 1200) {
        void carveEscapeStep3D(bot.entity.yaw, 'lọt hố kín 360 độ');
      } else {
        targetYaw = normalizeAngle(bot.entity.yaw + (randomBetween(110, 210) * Math.PI) / 180);
      }
      targetPitch = randomBetween(-0.14, 0.08);
      return;
    }

    targetYaw = forwardBest.yaw;
    targetPitch =
      forwardBest.firstStepKind === 'step_up'
        ? -0.18
        : forwardBest.firstStepKind === 'step_down'
          ? 0.14
          : randomBetween(-0.08, 0.06);

    const yawError = Math.abs(normalizeAngle(targetYaw - bot.entity.yaw));
    if (yawError > 1.1) {
      bot.setControlState('forward', false);
      bot.setControlState('sprint', false);
      return;
    }

    bot.setControlState('sneak', false);
    bot.setControlState('forward', true);
    bot.setControlState('sprint', false);
    if (forwardBest.firstStepKind === 'step_up' && bot.entity.onGround) {
      triggerShortJump(240);
    }
  }

  function scheduleNextAttack() {
    if (!CONFIG.enableAttack || !alive || shuttingDown) return;

    const delayMs = Math.round(randomBetween(CONFIG.minAttackSec, CONFIG.maxAttackSec) * 1000);
    attackTimeout = setTimeout(() => {
      if (!alive || shuttingDown) return;

      try {
        if (!survivalController.isBusy()) {
          bot.swingArm('right');
          if (
            bot.entity &&
            bot.entity.onGround &&
            !bot.entity.isInWater &&
            phase !== 'rest' &&
            Math.random() < 0.35
          ) {
            triggerShortJump(220);
          }
        }
      } catch {
        // ignore
      }

      scheduleNextAttack();
    }, delayMs);
  }

  function startBehaviors() {
    stopAllBehaviors();

    if (bot.entity && bot.entity.position) {
      homePos = bot.entity.position.clone();
      targetYaw = bot.entity.yaw;
      targetPitch = 0;
      lastCheckX = bot.entity.position.x;
      lastCheckZ = bot.entity.position.z;
      lastProgressCheckAt = Date.now();
    }

    survivalController.resetOnSpawn();

    if (CONFIG.enableWander || CONFIG.enableMobCombat) {
      phase = 'walk';
      phaseEndAt = Date.now() + randomInt(5000, 10500);
      // Nhịp phản xạ 160ms nhẹ CPU (~5 blockAt/nhịp) giúp đón bậc nhảy và phanh mép vực/hang chính xác
      wanderInterval = setInterval(tickWanderSensor, 160);
      lookInterval = setInterval(tickSmoothLook, 100);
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
      `Đã vào game với tên "${bot.username}" tại vị trí (${Math.floor(bot.entity.position.x)}, ${Math.floor(bot.entity.position.y)}, ${Math.floor(bot.entity.position.z)}) — bật cảm biến không gian 3D.`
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
    `Username: ${sessionUsername} (${CONFIG.randomUsername ? 'ngẫu nhiên' : 'tùy chỉnh'}) | Attack: ${CONFIG.enableAttack} (${CONFIG.minAttackSec}s-${CONFIG.maxAttackSec}s) | Wander3D+Escape: ${CONFIG.enableWander} | Zombie20x4x20: ${CONFIG.enableMobCombat} | Respawn: ${CONFIG.enableRespawn}`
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
