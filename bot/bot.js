'use strict';

const mineflayer = require('mineflayer');
const mc = require('minecraft-protocol');
const { createSurvivalController } = require('./survival');
const { createHumanizer } = require('./humanizer');
const { createCommandEngine } = require('./commandEngine');
const { createShipperController } = require('./shipper');
const { createSpawnChestRefiller } = require('./spawnChest');
const {
  createBlockPlacer,
  detectBridgeOpportunity,
  detectTwoBlockStepOpportunity,
} = require('./blockPlacer');
const { createGoalEngine, isPoiBlockName, FRIENDLY_ANIMALS } = require('./goalEngine');
const { createAreaSensor } = require('./areaSensor');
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

function parseOwnerList(raw) {
  return String(raw || '')
    .split(/[,\s]+/)
    .map((s) => s.trim())
    .filter((s) => /^[A-Za-z0-9_]{3,16}$/.test(s))
    .slice(0, 12);
}

const CONFIG = {
  host: (process.env.HOST || 'crossplayvn.seedloaf.gg').trim(),
  port: Math.round(parseNumber(process.env.PORT, 25565, 1, 65535)),
  version: (process.env.MC_VERSION || process.env.VERSION || '1.20.4').trim(),
  playMinutes: parseNumber(process.env.PLAY_MINUTES, 60, 1, 21600),
  randomUsername: parseBool(process.env.RANDOM_USERNAME, true),
  customUsername: (process.env.CUSTOM_USERNAME || 'MinhKhoi_09').trim(),
  enableAttack: parseBool(process.env.ENABLE_ATTACK, true),
  minAttackSec: parseNumber(process.env.MIN_ATTACK_SEC, 0.5, 0.2, 300),
  maxAttackSec: parseNumber(process.env.MAX_ATTACK_SEC, 30, 0.2, 600),
  enableWander: parseBool(process.env.ENABLE_WANDER, true),
  enableRespawn: parseBool(process.env.ENABLE_RESPAWN, true),
  enableMobCombat: parseBool(process.env.ENABLE_MOB_COMBAT, true),
  enableChatCommands: parseBool(process.env.ENABLE_CHAT_COMMANDS, true),
  commandOwners: parseOwnerList(process.env.COMMAND_OWNERS || ''),
  enableShipper: parseBool(process.env.ENABLE_SHIPPER, true),
  enableSpawnChest: parseBool(process.env.ENABLE_SPAWN_CHEST, true),
  botRole: (process.env.BOT_ROLE || 'primary').trim().toLowerCase() === 'shipper' ? 'shipper' : 'primary',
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

function scheduleSessionLimitCheck() {
  if (shuttingDown || fatalExit) return;
  const remainingMs = getRemainingSessionMs();
  if (remainingMs <= 0) {
    log('SESSION', `Đã hết ${CONFIG.playMinutes} phút treo máy. Đang thoát sạch...`);
    gracefulShutdown(0, 'Session time limit reached');
    return;
  }
  // Chia nhỏ mỗi chặng tối đa 1 giờ để bộ hẹn giờ luôn ổn định ngay cả khi treo tới 360 giờ
  const nextChunkMs = Math.min(remainingMs, 3600 * 1000);
  sessionLimitTimer = setTimeout(scheduleSessionLimitCheck, nextChunkMs);
}

function startSessionCountdownIfNeeded() {
  if (sessionStartTime !== null) return;
  sessionStartTime = Date.now();
  const hoursLabel =
    CONFIG.playMinutes >= 60
      ? ` (~${(CONFIG.playMinutes / 60).toFixed(CONFIG.playMinutes % 60 === 0 ? 0 : 1)} giờ)`
      : '';
  log('SESSION', `Bắt đầu tính giờ phiên chơi: tối đa ${CONFIG.playMinutes} phút${hoursLabel}.`);
  scheduleSessionLimitCheck();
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

// Kênh nhận lệnh trực tiếp từ Web Console qua stdin (__CMD__:<JSON>) & phân công đơn shipper (__SHIP_ASSIGN__:<JSON>)
const CMD_STDIN_PREFIX = '__CMD__:';
const SHIP_ASSIGN_STDIN_PREFIX = '__SHIP_ASSIGN__:';
let activeCommandDispatcher = null;
let activeShipperAssigner = null;
const pendingShipperAssignments = [];
let stdinRemainder = '';

if (process.stdin) {
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    stdinRemainder += String(chunk || '');
    const lines = stdinRemainder.split('\n');
    stdinRemainder = lines.pop() ?? '';
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].replace(/\r/g, '').trim();
      if (line.startsWith(CMD_STDIN_PREFIX)) {
        try {
          const payload = JSON.parse(line.slice(CMD_STDIN_PREFIX.length));
          const cmdText = typeof payload?.command === 'string' ? payload.command : '';
          const sender = typeof payload?.sender === 'string' ? payload.sender : null;
          if (!cmdText) continue;
          if (typeof activeCommandDispatcher === 'function') {
            activeCommandDispatcher(cmdText, { source: 'web', fromChat: false, sender });
          } else {
            log('CMD', 'Bot chưa vào thế giới game — vui lòng đợi bot kết nối xong rồi gửi lại lệnh.');
          }
        } catch {
          // Bỏ qua khung JSON lỗi
        }
        continue;
      }

      if (line.startsWith(SHIP_ASSIGN_STDIN_PREFIX)) {
        try {
          const order = JSON.parse(line.slice(SHIP_ASSIGN_STDIN_PREFIX.length));
          if (!order || typeof order.sender !== 'string' || typeof order.recipient !== 'string') continue;
          if (typeof activeShipperAssigner === 'function') {
            activeShipperAssigner(order);
          } else if (pendingShipperAssignments.length < 4) {
            pendingShipperAssignments.push(order);
          }
        } catch {
          // Bỏ qua khung JSON lỗi
        }
      }
    }
  });
  process.stdin.resume();
}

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
  let combatFastInterval = null;
  let mapTelemetryInterval = null;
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
  let pathMode = 'none'; // 'goal' | 'cave_escape' | 'none'
  let lastPathPlanAt = 0;
  let waypointStartedAt = 0;

  // Động học xoay nhìn mượt S-Curve (60ms thuần lượng giác) & khóa xoay khi đặt/đập khối
  let phase = 'walk'; // 'walk' | 'unstuck'
  let targetYaw = 0;
  let targetPitch = 0;
  let yawVelocity = 0;
  let pitchVelocity = 0;
  let manualLookLock = false;
  let sprintUntil = 0;
  let glanceOffsetYaw = 0;
  let glanceOffsetPitch = 0;
  let glanceUntil = 0;
  let unstuckUntil = 0;
  let lastBridgeAttemptAt = 0;

  // Theo dõi chống kẹt vị trí 3D
  let lastProgressCheckAt = 0;
  let lastCheckX = 0;
  let lastCheckZ = 0;

  function setLookTargetSafe(yaw, pitch) {
    targetYaw = normalizeAngle(yaw);
    targetPitch = Math.max(-1.1, Math.min(1.1, pitch));
    glanceUntil = 0;
  }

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

  const blockPlacer = createBlockPlacer(bot, {
    log,
    isAlive: () => alive,
    isShuttingDown: () => shuttingDown || fatalExit,
    setManualLookLock: (locked) => {
      manualLookLock = Boolean(locked);
      if (manualLookLock) {
        yawVelocity = 0;
        pitchVelocity = 0;
      }
    },
    setLookTarget: setLookTargetSafe,
  });

  const humanizer = createHumanizer(bot);
  const areaSensor = createAreaSensor(bot, { log });

  const goalEngine = createGoalEngine(bot, {
    log,
    countRecentVisits,
    getZonePenalty: (x, z, now) => areaSensor.getZonePenalty(x, z, now),
    shouldMigrateAway: (x, z, now) => areaSensor.shouldMigrateAway(x, z, now),
    setLookTarget: setLookTargetSafe,
  });

  const isHelperBot = CONFIG.botRole === 'shipper';

  const setManualLookLockSafe = (locked) => {
    manualLookLock = Boolean(locked);
    if (manualLookLock) {
      yawVelocity = 0;
      pitchVelocity = 0;
    }
  };

  const spawnChestRefiller = createSpawnChestRefiller(bot, {
    log,
    isAlive: () => alive,
    isShuttingDown: () => shuttingDown || fatalExit,
    setManualLookLock: setManualLookLockSafe,
    setLookTarget: setLookTargetSafe,
    triggerShortJump,
    getHomePos: () => homePos,
  });

  function emitShipperStateFrame(orderState) {
    try {
      const frame = {
        role: CONFIG.botRole,
        username: bot.username || '',
        busy: Boolean(orderState),
        order: orderState || null,
      };
      process.stdout.write(`__SHIP_STATE__:${JSON.stringify(frame)}\n`);
    } catch {
      // ignore
    }
  }

  const shipperController = createShipperController(bot, {
    log,
    isAlive: () => alive,
    isShuttingDown: () => shuttingDown || fatalExit,
    setManualLookLock: setManualLookLockSafe,
    setLookTarget: setLookTargetSafe,
    triggerShortJump,
    getHomePos: () => homePos,
    isHelperBot,
    onForwardOverflowOrder: (order) => {
      try {
        process.stdout.write(`__SHIP_OVERFLOW__:${JSON.stringify(order)}\n`);
      } catch {
        // ignore
      }
    },
    onOrderStatusUpdate: (orderState) => {
      emitShipperStateFrame(orderState);
      if (!isHelperBot) {
        emitMapSnapshot2D();
      }
    },
  });

  const commandEngine = createCommandEngine(bot, {
    log,
    isAlive: () => alive,
    isShuttingDown: () => shuttingDown || fatalExit,
    equipBestToolForBlock,
    blockPlacer,
    setManualLookLock: setManualLookLockSafe,
    setLookTarget: setLookTargetSafe,
    triggerShortJump,
    getHomePos: () => homePos,
    allowedChatOwners: CONFIG.commandOwners,
    onCommandStateChanged: () => {
      if (!isHelperBot) {
        emitMapSnapshot2D();
      }
    },
  });

  activeCommandDispatcher = isHelperBot
    ? null
    : (cmdText, meta) => commandEngine.executeCommand(cmdText, meta);
  activeShipperAssigner = (order) => shipperController.acceptOrder(order);

  function handleIncomingPlayerMessage(username, message, fromWhisper = false) {
    if (!alive || shuttingDown) return;
    if (!username || username === bot.username) return;

    // 1. Chế độ Shipper giao hàng miễn phí (công khai cho mọi người chơi, phản hồi riêng qua /msg)
    if (CONFIG.enableShipper && shipperController.handlePublicChat(username, message)) {
      return;
    }

    // 2. Lệnh điều khiển bot (!di, !den, !goto, !dao, !ve, !dung) — nhắn riêng báo Đã nhận / Từ chối cho người yêu cầu
    if (!isHelperBot && CONFIG.enableChatCommands) {
      const cmdRes = commandEngine.executeCommand(message, {
        source: fromWhisper ? 'whisper' : 'chat',
        fromChat: true,
        fromWhisper,
        sender: username,
      });
      if (cmdRes && !cmdRes.ignore) {
        return;
      }
    }

    // 3. Trả lời xã giao rất nhẹ nhàng QUA NHẮN RIÊNG (/msg) dù người chơi nhắn công khai hay nhắn riêng
    if (
      !isHelperBot &&
      !shipperController.isBusy() &&
      !commandEngine.isBusy() &&
      !survivalController.isBusy()
    ) {
      goalEngine.handleCasualChatReply(username, message, fromWhisper);
    }
  }

  bot.on('chat', (username, message) => {
    handleIncomingPlayerMessage(username, message, false);
  });

  bot.on('whisper', (username, message) => {
    handleIncomingPlayerMessage(username, message, true);
  });

  bot.on('playerJoined', (player) => {
    if (!isHelperBot) {
      commandEngine.onPlayerJoined(player);
    }
    shipperController.onPlayerJoined(player);
  });

  bot.on('playerLeft', (player) => {
    if (!isHelperBot) {
      commandEngine.onPlayerLeft(player);
    }
    shipperController.onPlayerLeft(player);
  });

  function stopAllBehaviors() {
    clearActivePath();
    goalEngine.clearGoal();
    humanizer.cleanup();
    manualLookLock = false;
    yawVelocity = 0;
    pitchVelocity = 0;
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
    if (combatFastInterval) {
      clearInterval(combatFastInterval);
      combatFastInterval = null;
    }
    if (mapTelemetryInterval) {
      clearInterval(mapTelemetryInterval);
      mapTelemetryInterval = null;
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
   * khi bot lọt hang, hố sâu hoặc vướng địa hình cao không còn lối đi bộ và không thể đặt khối leo lên.
   */
  async function carveEscapeStep3D(preferredYaw, reasonLabel = 'thoát vật cản') {
    if (carvingBusy || blockPlacer.isBusy() || !alive || shuttingDown || !bot.entity || !bot.entity.position) {
      return false;
    }
    carvingBusy = true;
    manualLookLock = true;
    yawVelocity = 0;
    pitchVelocity = 0;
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

        const canStepUp =
          baseStep &&
          isSolidBlock(baseStep) &&
          !isTallObstacle(baseStep) &&
          !isHazardBlock(baseStep);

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
      manualLookLock = false;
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
    setLookTarget: setLookTargetSafe,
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
   * Bám theo đường đi Micro-A* 3D bằng dẫn hướng Pure Pursuit Look-Ahead mượt mà:
   * ôm cua trơn tru không dừng khựng ở từng ô, đón bậc nhảy sớm và phanh mép vực/hang theo thời gian thực.
   * Trả về 'following' | 'arrived' | 'blocked'.
   */
  function followActivePathTick(pos, now, options = {}) {
    const requireOpenSky = options.requireOpenSky !== false;
    const allowSprint = options.allowSprint !== false;

    if (!activePath || pathIndex >= activePath.length) {
      return 'arrived';
    }

    // Tự động tiến qua các điểm đã đi tới
    while (pathIndex < activePath.length) {
      const wp = activePath[pathIndex];
      const distXZ = Math.hypot(wp.x - pos.x, wp.z - pos.z);
      const dy = Math.abs(wp.y - pos.y);
      const reachThreshold = pathIndex === activePath.length - 1 ? 0.9 : 1.02;
      if (distXZ <= reachThreshold && dy <= 1.35) {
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

    if (waypointStartedAt > 0 && now - waypointStartedAt > 4500) {
      clearActivePath();
      return 'blocked';
    }

    const wp = activePath[pathIndex];
    const nextWp = activePath[pathIndex + 1] || null;
    const distToWp = Math.hypot(wp.x - pos.x, wp.z - pos.z);

    // Pure Pursuit Look-Ahead: pha trộn mềm về điểm kế tiếp khi sắp vào cua để đi thành đường cong tự nhiên
    let steerX = wp.x;
    let steerY = wp.y;
    let steerZ = wp.z;
    if (nextWp && distToWp < 1.5 && Math.abs(nextWp.y - wp.y) <= 1) {
      const blend = Math.max(0, Math.min(0.6, (1.5 - distToWp) / 1.5));
      const candX = wp.x + (nextWp.x - wp.x) * blend;
      const candZ = wp.z + (nextWp.z - wp.z) * blend;
      const candYaw = Math.atan2(-(candX - pos.x), -(candZ - pos.z));
      if (isDirectionSafeStep(bot, pos, candYaw, 0.9, requireOpenSky).safe) {
        steerX = candX;
        steerY = wp.y + (nextWp.y - wp.y) * blend;
        steerZ = candZ;
      }
    }

    const dx = steerX - pos.x;
    const dz = steerZ - pos.z;
    const moveYaw = Math.atan2(-dx, -dz);

    // Phanh phản xạ tức thời: kiểm tra bước sát chân (0.72 và 1.15 block)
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

    // Hướng nhìn dẫn trước: nhìn tới điểm phía trước 1-2 nhịp cho ánh mắt tự nhiên
    const lookPt = activePath[Math.min(activePath.length - 1, pathIndex + 1)] || wp;
    const ldx = lookPt.x - pos.x;
    const ldz = lookPt.z - pos.z;
    const ldy = lookPt.y - pos.y;
    const lookDist = Math.max(0.8, Math.hypot(ldx, ldz));

    const yawToLook = Math.atan2(-ldx, -ldz);
    const blendYaw = Math.abs(normalizeAngle(yawToLook - moveYaw)) < 0.55 ? yawToLook : moveYaw;

    // Thỉnh thoảng liếc ngang nhẹ khi đang đi trên đoạn phẳng thoáng
    if (now > glanceUntil && Math.random() < 0.015 && nearCheck.kind === 'flat') {
      glanceOffsetYaw = randomBetween(-0.36, 0.36);
      glanceOffsetPitch = randomBetween(-0.12, 0.08);
      glanceUntil = now + randomInt(420, 780);
    }

    const activeGlanceYaw = now < glanceUntil ? glanceOffsetYaw : 0;
    const activeGlancePitch = now < glanceUntil ? glanceOffsetPitch : 0;

    targetYaw = normalizeAngle(blendYaw + activeGlanceYaw);
    targetPitch = Math.max(
      -0.42,
      Math.min(0.4, Math.atan2(ldy * 0.5, lookDist) + activeGlancePitch)
    );

    const signedYawErr = normalizeAngle(moveYaw - bot.entity.yaw);
    const yawErr = Math.abs(signedYawErr);
    // Khi cua gắt vẫn lách ngang theo hướng cua thay vì dừng chết dí giữa đường
    if (yawErr > 1.25) {
      targetYaw = moveYaw;
      glanceUntil = 0;
      const goLeft = signedYawErr > 0;
      const sideYaw = normalizeAngle(bot.entity.yaw + (goLeft ? Math.PI / 2 : -Math.PI / 2));
      const sideSafe = isDirectionSafeStep(bot, pos, sideYaw, 0.85, requireOpenSky).safe;
      bot.setControlState('sprint', false);
      bot.setControlState('back', false);
      bot.setControlState('forward', yawErr < 1.6);
      bot.setControlState('left', sideSafe && goLeft);
      bot.setControlState('right', sideSafe && !goLeft);
      return 'following';
    }

    bot.setControlState('sneak', false);
    bot.setControlState('back', false);
    bot.setControlState('left', false);
    bot.setControlState('right', false);
    bot.setControlState('forward', true);

    const needJump =
      nearCheck.kind === 'step_up' ||
      (midCheck.kind === 'step_up' && Math.hypot(dx, dz) > 0.6) ||
      (steerY > pos.y + 0.45 && Math.hypot(dx, dz) < 1.35);

    if (needJump && bot.entity.onGround) {
      triggerShortJump(240);
    }

    // Phong cách Cân bằng: đi bộ chủ đạo, thỉnh thoảng chạy ngắn tự nhiên trên đoạn thẳng thoáng
    const remainingWaypoints = activePath.length - pathIndex;
    const canSprint =
      allowSprint &&
      remainingWaypoints >= 2 &&
      nearCheck.kind === 'flat' &&
      midCheck.kind === 'flat' &&
      !needJump &&
      yawErr < 0.3;

    if (canSprint && now > sprintUntil && Math.random() < 0.065) {
      sprintUntil = now + randomInt(1200, 2600);
    }
    bot.setControlState('sprint', canSprint && now < sprintUntil);

    if (yawErr > 0.42 && yawErr < 0.85 && nearCheck.kind === 'flat' && Math.random() < 0.05) {
      triggerBriefStrafe();
    }

    return 'following';
  }

  /**
   * Động học xoay đầu mượt S-Curve (50ms chuẩn 20 TPS thuần lượng giác, 0 blockAt):
   * - Khi chiến đấu khẩn cấp: xoay nhanh sắc nét (360 độ trong ~3-4 tick) vẫn bám đúng lưới GCD chuột thật.
   * - Khi đi dạo / quan sát: xoay êm tự nhiên như người chơi bình thường.
   */
  function tickSmoothLook() {
    if (!alive || shuttingDown || !bot.entity || manualLookLock) return;

    const currentYaw = bot.entity.yaw;
    const currentPitch = bot.entity.pitch;
    const dyaw = normalizeAngle(targetYaw - currentYaw);
    const dpitch = targetPitch - currentPitch;

    if (Math.abs(dyaw) < 0.008 && Math.abs(dpitch) < 0.008 && Math.abs(yawVelocity) < 0.005) {
      yawVelocity = 0;
      pitchVelocity = 0;
      return;
    }

    const inspecting = goalEngine.getActiveGoal()?.state === 'inspecting';
    const combatUrgent = Boolean(survivalController && survivalController.isCombatUrgent());
    const maxYawVel = combatUrgent ? 0.85 : inspecting ? 0.14 : 0.28;
    const maxPitchVel = combatUrgent ? 0.45 : inspecting ? 0.09 : 0.16;
    const stiffness = combatUrgent ? 0.62 : inspecting ? 0.16 : 0.25;
    const damping = combatUrgent ? 0.25 : inspecting ? 0.56 : 0.5;

    const desiredYawVel = Math.max(-maxYawVel, Math.min(maxYawVel, dyaw * stiffness));
    const desiredPitchVel = Math.max(-maxPitchVel, Math.min(maxPitchVel, dpitch * stiffness));

    yawVelocity = yawVelocity * damping + desiredYawVel * (1 - damping);
    pitchVelocity = pitchVelocity * damping + desiredPitchVel * (1 - damping);

    // Chặn vượt quá góc đích để đầu dừng êm ái
    let yawStep = yawVelocity * randomBetween(0.94, 1.06);
    if (Math.abs(yawStep) > Math.abs(dyaw)) yawStep = dyaw;
    let pitchStep = pitchVelocity;
    if (Math.abs(pitchStep) > Math.abs(dpitch)) pitchStep = dpitch;

    // Lượng tử hóa góc quay theo đúng lưới GCD chuột Minecraft thật để chống phát hiện Aim/GCD
    const quantized = humanizer.stepLookQuantized(currentYaw, currentPitch, yawStep, pitchStep);
    if (!quantized.moved) return;

    bot.look(quantized.yaw, quantized.pitch, false).catch(() => {});
  }

  /**
   * Vòng lặp phản xạ chiến đấu nhanh 50ms (đồng bộ chính xác 20 TPS của Minecraft):
   * Chỉ kích hoạt khi có quái/mối đe dọa gần để CPU gần như bằng 0 lúc yên bình,
   * giúp xoay khóa mục tiêu 360°, né Creeper, combo đẩy lùi & ăn khi đang di chuyển không bị trễ nhịp.
   */
  function tickCombatFast() {
    if (!alive || shuttingDown || isHelperBot || carvingBusy || blockPlacer.isBusy()) return;
    if (!bot.entity || !bot.entity.position) return;
    if (humanizer.isInWarmup(Date.now())) return;
    if (!survivalController.hasNearbyThreat()) return;

    humanizer.enforcePhysicsSanity();
    const chestBusy = CONFIG.enableSpawnChest && spawnChestRefiller.isBusy();
    const emergencyOnly = shipperController.isBusy() || commandEngine.isBusy() || chestBusy;
    const selfDefenseOnly = CONFIG.enableSpawnChest && spawnChestRefiller.hasStableSpawnFood();
    if (survivalController.tick({ emergencyOnly, selfDefenseOnly })) {
      clearActivePath();
      goalEngine.clearGoal();
    }
  }

  function tickWanderSensor() {
    if (!alive || shuttingDown || !bot.entity || !bot.entity.position) return;
    humanizer.enforcePhysicsSanity();
    if (carvingBusy || blockPlacer.isBusy()) return;

    const pos = bot.entity.position;
    const now = Date.now();
    recordVisitedZone(pos.x, pos.z);
    areaSensor.update(pos, now);

    // 0. Thời gian làm quen tự nhiên sau khi vào server (đứng nhìn xung quanh 1.8 - 3.6 giây thay vì chạy ngay tick 0)
    if (humanizer.isInWarmup(now)) {
      if (Math.random() < 0.12) {
        targetYaw = normalizeAngle(bot.entity.yaw + randomBetween(-0.55, 0.55));
        targetPitch = randomBetween(-0.14, 0.12);
      }
      bot.setControlState('forward', false);
      bot.setControlState('sprint', false);
      return;
    }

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

    // 1.05. Ưu tiên giao hàng Shipper miễn phí nếu đang nhận đơn (vẫn tự ăn & né Creeper khẩn cấp!)
    if (shipperController.isBusy()) {
      if (survivalController.tick({ emergencyOnly: true })) {
        return;
      }
      shipperController.tick(pos, now);
      return;
    }

    // Nếu là bot phụ chuyên Shipper khi đã rảnh -> chờ đơn mới tối đa 60 giây rồi tự thoát để tiết kiệm RAM
    if (isHelperBot) {
      if (survivalController.tick({ emergencyOnly: true })) {
        return;
      }
      if (CONFIG.enableSpawnChest && spawnChestRefiller.tick(pos, now)) {
        return;
      }
      if (shipperController.getIdleDurationMs() >= 60000) {
        log('SHIPPER', 'Bot giao hàng phụ đã rảnh quá 60 giây — tự thoát sạch để giải phóng RAM.');
        gracefulShutdown(0, 'Helper shipper idle');
        return;
      }
      bot.setControlState('forward', false);
      bot.setControlState('sprint', false);
      return;
    }

    // 1.1. Ưu tiên thực thi lệnh tường minh từ người dùng (vẫn tự ăn khi đói & né Creeper khẩn cấp!)
    if (commandEngine.isBusy()) {
      if (survivalController.tick({ emergencyOnly: true })) {
        return;
      }
      commandEngine.tick(pos, now);
      return;
    }

    // 1.2. Phát hiện lọt vào hang HOẶC hố kín (kể cả hố hở trời không có mái!):
    // Ưu tiên 1: đi bộ thoát hang/hố bằng Micro-A* -> Ưu tiên 2: đặt khối dưới chân leo lên (pillar-up) -> Ưu tiên 3: đào bậc thang 3D
    const openSkyHere = isOpenToSky(bot, pos.x, Math.floor(pos.y + 0.15), pos.z, 22);
    const pitTrapped = areaSensor.isTrappedInPit(now);
    const needEscapeTerrain = !openSkyHere || pitTrapped;
    if (needEscapeTerrain) {
      if (undergroundSince === 0) {
        undergroundSince = now;
        caveEscapeBestY = pos.y;
        caveEscapeProgressAt = now;
        clearActivePath();
        goalEngine.clearGoal();
      } else if (pos.y > caveEscapeBestY + 0.5) {
        caveEscapeBestY = pos.y;
        caveEscapeProgressAt = now;
      }

      const escapeTriggerDelayMs = pitTrapped ? 1100 : 2100;
      if (now - undergroundSince >= escapeTriggerDelayMs && !survivalController.isBusy()) {
        if (pathMode === 'cave_escape' && activePath.length > 0) {
          const st = followActivePathTick(pos, now, { requireOpenSky: false, allowSprint: false });
          if (st === 'following') return;
        }

        if (now - lastPathPlanAt >= 550) {
          lastPathPlanAt = now;
          const escPlan = findPath3D(bot, pos, homePos, {
            escapeMode: true,
            avoidCaves: false,
            maxNodes: 180,
            maxRange: 20,
          });
          const climbsOut =
            escPlan.waypoints.length > 0 &&
            (escPlan.waypoints[escPlan.waypoints.length - 1].y > Math.floor(pos.y) + 0.5 ||
              (!pitTrapped && escPlan.reachedSky));
          if (climbsOut) {
            activePath = escPlan.waypoints;
            pathIndex = 0;
            pathMode = 'cave_escape';
            waypointStartedAt = now;
            log(
              'ESCAPE3D',
              pitTrapped
                ? `Phát hiện lọt hố kín — tìm thấy lối đi bộ leo thoát (${activePath.length} chặng).`
                : `Tìm thấy lối đi bộ thoát hang ra trời sáng (${activePath.length} chặng) — không cần đập/đặt khối.`
            );
            followActivePathTick(pos, now, { requireOpenSky: false, allowSprint: false });
            return;
          }
        }

        // Nếu không có lối đi bộ -> thử nhảy đặt khối dưới chân (pillar-up) nếu kho đồ có khối và trên đầu thoáng
        if (
          (now - caveEscapeProgressAt >= 1800 || activePath.length === 0) &&
          blockPlacer.isAvailable({ allowGravity: true })
        ) {
          const bx = Math.floor(pos.x);
          const by = Math.floor(pos.y + 0.15);
          const bz = Math.floor(pos.z);
          if (
            isPassableBlock(getBlockSafe(bot, bx, by + 2, bz)) &&
            isPassableBlock(getBlockSafe(bot, bx, by + 3, bz))
          ) {
            void blockPlacer.tryPillarUp(
              pitTrapped ? 'leo thoát hố kín bằng khối có sẵn' : 'leo thoát hố/hang bằng khối có sẵn'
            );
            return;
          }
        }

        // Dự phòng cuối: đập khối tạo bậc thang 3D lên mặt đất
        if (now - lastCarveAt >= 420 && (now - caveEscapeProgressAt >= 2100 || activePath.length === 0)) {
          const escapeBearing =
            caveEscapeYaw ??
            (homePos
              ? Math.atan2(-(homePos.x - pos.x), -(homePos.z - pos.z))
              : bot.entity.yaw);
          void carveEscapeStep3D(
            escapeBearing,
            pitTrapped ? 'đào bậc thang thoát hố kín' : 'đào bậc thang thoát hang'
          );
        }
        return;
      }
    } else {
      if (undergroundSince > 0 && now - undergroundSince >= 3000) {
        log('ESCAPE3D', `Đã thoát lên mặt đất thoáng tại Y=${Math.floor(pos.y)}!`);
      }
      if (pathMode === 'cave_escape') {
        clearActivePath();
      }
      undergroundSince = 0;
      caveEscapeYaw = null;
    }

    // 1.5. Bộ điều phối sinh tồn: tự ăn khi đói, né Creeper, săn Zombie (hoặc chỉ tự vệ nếu đã có thịt từ rương spawn)
    const chestBusy = CONFIG.enableSpawnChest && spawnChestRefiller.isBusy();
    const stableSpawnFood = CONFIG.enableSpawnChest && spawnChestRefiller.hasStableSpawnFood();
    if (survivalController.tick({ emergencyOnly: chestBusy, selfDefenseOnly: stableSpawnFood })) {
      clearActivePath();
      goalEngine.clearGoal();
      return;
    }

    // 1.6. Tự kiểm tra & lấy thức ăn từ rương khởi đầu tại spawn nếu trong túi còn ít thức ăn
    if (CONFIG.enableSpawnChest && spawnChestRefiller.tick(pos, now)) {
      clearActivePath();
      goalEngine.clearGoal();
      return;
    }

    if (!CONFIG.enableWander) {
      bot.setControlState('forward', false);
      bot.setControlState('sprint', false);
      return;
    }

    // 2. Xử lý pha thoát kẹt ngắn (unstuck) có kiểm tra an toàn phía sau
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
      lastProgressCheckAt = now;
      lastCheckX = pos.x;
      lastCheckZ = pos.z;
    }

    // 3. Nếu đang dừng quan sát có chủ đích tại điểm cao / điểm mốc / người chơi-động vật
    if (goalEngine.tickInspection(pos, now)) {
      lastProgressCheckAt = now;
      lastCheckX = pos.x;
      lastCheckZ = pos.z;
      return;
    }

    // 4. Chọn mục tiêu có mục đích mới nếu chưa có (điểm cao / điểm mốc đuốc-nhà-rương / quan sát người chơi-động vật)
    let goal = goalEngine.getActiveGoal();
    if (goal && now > goal.travelDeadline) {
      goalEngine.clearGoal();
      clearActivePath();
      goal = null;
    }

    if (!goal) {
      if (Math.random() < 0.25) orbitSign = -orbitSign;
      goal = goalEngine.selectNextGoal(pos, homePos, orbitSign, now);
      clearActivePath();
      lastPathPlanAt = 0;
    }

    // 5. Phát hiện kẹt vị trí 3D khi đang di chuyển tới mục tiêu
    if (now - lastProgressCheckAt >= 1800) {
      const movedDist = Math.hypot(pos.x - lastCheckX, pos.z - lastCheckZ);
      lastProgressCheckAt = now;
      lastCheckX = pos.x;
      lastCheckZ = pos.z;

      if (movedDist < 0.3) {
        consecutiveStuckCount++;
        clearActivePath();

        // Nếu bị kẹt trong hố trên mặt đất & có khối -> nhảy đặt khối thoát lên ngay!
        if (consecutiveStuckCount >= 2) {
          if (blockPlacer.isAvailable({ allowGravity: true })) {
            const stepOpp = detectTwoBlockStepOpportunity(bot, pos, bot.entity.yaw);
            if (stepOpp) {
              void blockPlacer.tryPlaceStepBlock(stepOpp);
              consecutiveStuckCount = 0;
              return;
            }
            const bx = Math.floor(pos.x);
            const by = Math.floor(pos.y + 0.15);
            const bz = Math.floor(pos.z);
            if (
              isPassableBlock(getBlockSafe(bot, bx, by + 2, bz)) &&
              isPassableBlock(getBlockSafe(bot, bx, by + 3, bz))
            ) {
              void blockPlacer.tryPillarUp('leo thoát hố khi bị kẹt');
              consecutiveStuckCount = 0;
              return;
            }
          }
          if (now - lastCarveAt >= 1100) {
            void carveEscapeStep3D(bot.entity.yaw, 'đập khối thoát hố/vật cản');
            return;
          }
        }

        const escape = findBestDirection3D(pos, normalizeAngle(bot.entity.yaw + Math.PI), true);
        targetYaw = escape ? escape.yaw : normalizeAngle(bot.entity.yaw + randomBetween(1.8, 3.6));
        targetPitch = randomBetween(-0.08, 0.06);
        phase = 'unstuck';
        unstuckUntil = now + 560;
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

    // 6. Thực thi hành trình tới mục tiêu hiện tại bằng Micro-A* 3D tốc độ cao + bắc cầu ngắn / đặt bậc đệm
    if (goal && goal.targetPos) {
      // Nếu là mục tiêu ghé thăm người chơi hiếm hoi -> luôn dừng ở khoảng cách lịch sự (~4.8-5.2 block), KHÔNG nhào vào sát mặt!
      if (goal.type === 'visit_player' && goal.entityId !== null && bot.entities?.[goal.entityId]?.position) {
        const pPos = bot.entities[goal.entityId].position;
        const distPlayer = Math.hypot(pPos.x - pos.x, pPos.z - pos.z);
        if (distPlayer <= 5.2 && Math.abs(pPos.y - pos.y) <= 3.5) {
          clearActivePath();
          goalEngine.beginInspection(pos, now);
          return;
        }
      }

      const distGoal = Math.hypot(goal.targetPos.x - pos.x, goal.targetPos.z - pos.z);
      const dyGoal = Math.abs(goal.targetPos.y - pos.y);
      if (distGoal <= 1.4 && dyGoal <= 1.5) {
        clearActivePath();
        goalEngine.beginInspection(pos, now);
        return;
      }

      const desiredGoalYaw = Math.atan2(-(goal.targetPos.x - pos.x), -(goal.targetPos.z - pos.z));

      // Chủ động tận dụng khối trong kho đồ để bắc cầu ngắn (1-2 khối) hoặc tạo bậc đệm vượt vách 2 khối hướng về mục tiêu
      if (now - lastBridgeAttemptAt >= 2600 && blockPlacer.isAvailable()) {
        const bridgeOpp = detectBridgeOpportunity(bot, pos, desiredGoalYaw);
        if (bridgeOpp) {
          lastBridgeAttemptAt = now;
          clearActivePath();
          void blockPlacer.tryBridgeGap(bridgeOpp);
          return;
        }
        const stepOpp = detectTwoBlockStepOpportunity(bot, pos, desiredGoalYaw);
        if (stepOpp && distGoal > 2.2) {
          lastBridgeAttemptAt = now;
          clearActivePath();
          void blockPlacer.tryPlaceStepBlock(stepOpp);
          return;
        }
      }

      if (pathMode === 'goal' && activePath.length > 0) {
        const status = followActivePathTick(pos, now, { requireOpenSky: true, allowSprint: true });
        if (status === 'following') return;
        if (status === 'arrived') {
          goalEngine.beginInspection(pos, now);
          return;
        }
      }

      if (now - lastPathPlanAt >= 500) {
        lastPathPlanAt = now;
        const plan = findPath3D(bot, pos, goal.targetPos, {
          avoidCaves: true,
          maxNodes: 200,
          maxRange: 22,
          goalRadius: 1.4,
          humanJitter: true,
          visitedPenaltyFn: (x, z) =>
            countRecentVisits(x, z) * 0.55 + areaSensor.getZonePenalty(x, z, now) * 0.45,
        });
        if (plan.waypoints.length > 0) {
          activePath = plan.waypoints;
          pathIndex = 0;
          pathMode = 'goal';
          waypointStartedAt = now;
          const st = followActivePathTick(pos, now, { requireOpenSky: true, allowSprint: true });
          if (st === 'following') return;
        } else {
          // Không tìm thấy đường tới mục tiêu này -> thử xem có khe/vách đặt khối qua được không, nếu không đổi mục tiêu khác
          if (blockPlacer.isAvailable()) {
            const bridgeOpp = detectBridgeOpportunity(bot, pos, desiredGoalYaw);
            if (bridgeOpp) {
              lastBridgeAttemptAt = now;
              void blockPlacer.tryBridgeGap(bridgeOpp);
              return;
            }
            const stepOpp = detectTwoBlockStepOpportunity(bot, pos, desiredGoalYaw);
            if (stepOpp) {
              lastBridgeAttemptAt = now;
              void blockPlacer.tryPlaceStepBlock(stepOpp);
              return;
            }
          }
          goalEngine.clearGoal();
        }
      }
    }

    // 7. Dự phòng nếu xung quanh không có điểm mốc/đồi phù hợp: chọn điểm thoáng mặt đất rồi tìm đường Micro-A*
    if (now - lastPathPlanAt >= 550) {
      lastPathPlanAt = now;
      const wpTarget = pickSmartSurfaceWaypoint(bot, pos, homePos, orbitSign, countRecentVisits);
      if (wpTarget) {
        const plan = findPath3D(bot, pos, wpTarget, {
          avoidCaves: true,
          maxNodes: 180,
          maxRange: 20,
          goalRadius: 1.4,
          humanJitter: true,
          visitedPenaltyFn: (x, z) =>
            countRecentVisits(x, z) * 0.65 + areaSensor.getZonePenalty(x, z, now) * 0.45,
        });
        if (plan.waypoints.length > 0) {
          activePath = plan.waypoints;
          pathIndex = 0;
          pathMode = 'goal';
          waypointStartedAt = now;
          const st = followActivePathTick(pos, now, { requireOpenSky: true, allowSprint: true });
          if (st === 'following') return;
        }
      }
    }

    // 8. Cảm biến quạt 3D dự phòng cuối cùng (hoặc leo/đào thoát nếu bị vây kín 360 độ)
    const forwardBest = findBestDirection3D(pos, bot.entity.yaw, false);
    if (!forwardBest || !forwardBest.walkable) {
      bot.setControlState('forward', false);
      bot.setControlState('sprint', false);
      const escapeBest = findBestDirection3D(pos, bot.entity.yaw, true);
      if (escapeBest && escapeBest.walkable) {
        targetYaw = escapeBest.yaw;
      } else if (blockPlacer.isAvailable({ allowGravity: true })) {
        void blockPlacer.tryPillarUp('leo thoát hố kín 360 độ');
      } else if (now - lastCarveAt >= 1200) {
        void carveEscapeStep3D(bot.entity.yaw, 'lọt hố kín 360 độ');
      } else {
        targetYaw = normalizeAngle(bot.entity.yaw + (randomBetween(110, 210) * Math.PI) / 180);
      }
      targetPitch = randomBetween(-0.12, 0.08);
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

    // Dùng khoảng thời gian bất quy tắc tự nhiên hơn thay vì nhịp đều dễ bị anti-AFK đánh dấu
    const minMs = Math.max(2500, CONFIG.minAttackSec * 1000);
    const maxMs = Math.max(minMs + 2500, CONFIG.maxAttackSec * 1000);
    const delayMs = Math.round(randomBetween(minMs, maxMs));
    attackTimeout = setTimeout(() => {
      if (!alive || shuttingDown) return;

      const isCurrentlyBusy = () =>
        survivalController.isBusy() ||
        blockPlacer.isBusy() ||
        carvingBusy ||
        commandEngine.isBusy() ||
        shipperController.isBusy() ||
        spawnChestRefiller.isBusy() ||
        goalEngine.getActiveGoal()?.state === 'inspecting';

      humanizer.performNaturalIdleMicroAction({
        busy: isCurrentlyBusy(),
        isBusyNow: isCurrentlyBusy,
        triggerShortJump,
      });

      scheduleNextAttack();
    }, delayMs);
  }

  // ---------------------------------------------------------------------------
  // Phát dữ liệu bản đồ 2D siêu nhẹ (1 lần/giây) qua stdout để bảng web hiển thị vị trí bot
  // ---------------------------------------------------------------------------
  const MAP_ZOMBIE_NAMES = new Set(['zombie', 'husk', 'drowned', 'zombie_villager']);
  const MAP_HOSTILE_NAMES = new Set([
    'skeleton',
    'spider',
    'cave_spider',
    'enderman',
    'witch',
    'pillager',
    'slime',
    'phantom',
    'drowned',
    'stray',
    'blaze',
  ]);
  const MAP_GRID_RADIUS = 12;
  let cachedGridStr = '';
  let cachedGridX = null;
  let cachedGridZ = null;
  let cachedGridAt = 0;

  function sampleTerrainGrid2D(pos, now) {
    const cx = Math.floor(pos.x);
    const cy = Math.floor(pos.y + 0.15);
    const cz = Math.floor(pos.z);

    if (
      cachedGridStr &&
      cachedGridX === cx &&
      cachedGridZ === cz &&
      now - cachedGridAt < 6000
    ) {
      return { cx: cachedGridX, cz: cachedGridZ, radius: MAP_GRID_RADIUS, cells: cachedGridStr };
    }

    const r = MAP_GRID_RADIUS;
    const chars = [];
    for (let dz = -r; dz <= r; dz++) {
      for (let dx = -r; dx <= r; dx++) {
        const wx = cx + dx;
        const wz = cz + dz;
        const feet = getBlockSafe(bot, wx, cy, wz);
        const head = getBlockSafe(bot, wx, cy + 1, wz);

        if (isPoiBlockName(feet?.name) || isPoiBlockName(head?.name)) {
          chars.push('p');
          continue;
        }

        const col = probeColumn3D(bot, wx, cy, wz);
        if (col.kind === 'hazard') {
          chars.push('!');
        } else if (col.kind === 'water') {
          chars.push('~');
        } else if (col.kind === 'deep_drop') {
          chars.push('v');
        } else if (col.kind === 'blocked') {
          chars.push('^');
        } else {
          const openSky = isOpenToSky(bot, wx, col.nextY, wz, 14);
          if (!openSky) {
            chars.push('c');
          } else if (col.kind === 'step_up') {
            chars.push('+');
          } else if (col.kind === 'step_down') {
            chars.push('-');
          } else {
            chars.push('.');
          }
        }
      }
    }

    cachedGridStr = chars.join('');
    cachedGridX = cx;
    cachedGridZ = cz;
    cachedGridAt = now;
    return { cx, cz, radius: r, cells: cachedGridStr };
  }

  function emitMapSnapshot2D() {
    if (isHelperBot || !alive || shuttingDown || !bot.entity || !bot.entity.position) return;

    try {
      const pos = bot.entity.position;
      const now = Date.now();
      const round1 = (n) => Math.round(n * 10) / 10;

      const feetBlk = getBlockSafe(bot, pos.x, pos.y, pos.z);
      const headBlk = getBlockSafe(bot, pos.x, pos.y + 1, pos.z);
      const inWater = Boolean(bot.entity.isInWater || isWaterBlock(feetBlk) || isWaterBlock(headBlk));
      const openSky = isOpenToSky(bot, pos.x, Math.floor(pos.y + 0.15), pos.z, 20);

      // Thực thể xung quanh trong bán kính 22 block (tối đa 24 thực thể để JSON gọn nhẹ)
      const entities = [];
      if (bot.entities) {
        const ids = Object.keys(bot.entities);
        for (let i = 0; i < ids.length; i++) {
          const e = bot.entities[ids[i]];
          if (!e || e === bot.entity || !e.position) continue;
          const dx = e.position.x - pos.x;
          const dz = e.position.z - pos.z;
          const dist = Math.hypot(dx, dz);
          if (dist > 22) continue;

          let kind = null;
          if (e.type === 'player') {
            kind = 'player';
          } else if (e.name === 'creeper') {
            kind = 'creeper';
          } else if (MAP_ZOMBIE_NAMES.has(e.name)) {
            kind = 'zombie';
          } else if (FRIENDLY_ANIMALS.has(e.name)) {
            kind = 'animal';
          } else if (MAP_HOSTILE_NAMES.has(e.name)) {
            kind = 'hostile';
          }
          if (!kind) continue;

          entities.push({
            kind,
            name: e.type === 'player' ? (e.username || 'Player') : (e.name || 'mob'),
            x: round1(e.position.x),
            y: round1(e.position.y),
            z: round1(e.position.z),
            dist,
          });
        }
      }
      entities.sort((a, b) => a.dist - b.dist);
      const compactEntities = entities.slice(0, 24).map(({ kind, name, x, y, z }) => ({
        kind,
        name,
        x,
        y,
        z,
      }));

      const shipGoal = shipperController.getActiveGoalForMap();
      const cmdGoal = commandEngine.getActiveGoalForMap();
      const goalObj = goalEngine.getActiveGoal();
      const goalPayload = shipGoal
        ? shipGoal
        : cmdGoal
          ? cmdGoal
          : goalObj && goalObj.targetPos
            ? {
                type: goalObj.type,
                label: goalObj.label,
                state: goalObj.state,
                x: round1(goalObj.targetPos.x),
                y: round1(goalObj.targetPos.y),
                z: round1(goalObj.targetPos.z),
              }
            : null;

      const shipPath = shipperController.getActivePathForMap();
      const cmdPath = commandEngine.getActivePathForMap();
      const pathPayload = shipPath.length > 0 ? shipPath : cmdPath.length > 0 ? cmdPath : [];
      if (pathPayload.length === 0 && activePath && pathIndex < activePath.length) {
        const maxPts = Math.min(activePath.length, pathIndex + 14);
        for (let i = pathIndex; i < maxPts; i++) {
          pathPayload.push([round1(activePath[i].x), round1(activePath[i].z)]);
        }
      }

      const lastArea = areaSensor.getLastArea();
      const areaPayload = lastArea
        ? {
            kind: lastArea.kind,
            label: lastArea.label,
            dominantMaterial: lastArea.dominantMaterial,
            dwellScore: lastArea.dwellScore,
          }
        : null;

      const snapshot = {
        username: bot.username || '',
        x: round1(pos.x),
        y: round1(pos.y),
        z: round1(pos.z),
        yaw: Math.round(bot.entity.yaw * 100) / 100,
        health: typeof bot.health === 'number' ? Math.round(bot.health * 10) / 10 : 20,
        food: typeof bot.food === 'number' ? Math.round(bot.food * 10) / 10 : 20,
        openSky,
        inWater,
        area: areaPayload,
        home: homePos
          ? { x: round1(homePos.x), y: round1(homePos.y), z: round1(homePos.z) }
          : null,
        goal: goalPayload,
        task: commandEngine.getPublicState(),
        shipper: shipperController.getPublicState(),
        path: pathPayload,
        entities: compactEntities,
        terrain: sampleTerrainGrid2D(pos, now),
        updatedAt: now,
      };

      process.stdout.write(`__MAP2D__:${JSON.stringify(snapshot)}\n`);
    } catch {
      // ignore telemetry formatting errors
    }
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
    spawnChestRefiller.resetOnSpawn();
    blockPlacer.reset();
    goalEngine.reset();
    areaSensor.reset();
    cachedGridStr = '';
    cachedGridX = null;
    cachedGridZ = null;

    phase = 'walk';
    // Đồng bộ chính xác 20 TPS (50ms) cho xoay nhìn & phản xạ chiến đấu, 100ms cho dò đường/di chuyển
    wanderInterval = setInterval(tickWanderSensor, 100);
    lookInterval = setInterval(tickSmoothLook, 50);
    if (!isHelperBot) {
      combatFastInterval = setInterval(tickCombatFast, 50);
    }

    if (CONFIG.enableAttack && !isHelperBot) {
      scheduleNextAttack();
    }

    if (!isHelperBot) {
      // Phát bản đồ 2D siêu nhẹ ở mức 0.2 lần/giây (mỗi 5 giây 1 lần) để tiết kiệm CPU tối đa
      emitMapSnapshot2D();
      mapTelemetryInterval = setInterval(emitMapSnapshot2D, 5000);
    }

    // Nhận ngay đơn hàng chờ sẵn (nếu có) hoặc báo trạng thái sẵn sàng cho máy chủ điều phối
    if (pendingShipperAssignments.length > 0 && !shipperController.isBusy()) {
      const nextOrder = pendingShipperAssignments.shift();
      if (nextOrder) {
        shipperController.acceptOrder(nextOrder);
      }
    } else {
      emitShipperStateFrame(shipperController.getPublicState());
    }
  }

  bot.on('spawn', () => {
    alive = true;
    humanizer.onSpawn();
    startSessionCountdownIfNeeded();
    log(
      'BOT',
      `Đã vào game (${isHelperBot ? 'Bot Shipper phụ' : 'Bot chính'}) với tên "${bot.username}" tại (${Math.floor(bot.entity.position.x)}, ${Math.floor(bot.entity.position.y)}, ${Math.floor(bot.entity.position.z)}).`
    );
    startBehaviors();
  });

  bot.on('death', () => {
    alive = false;
    if (!isHelperBot) {
      commandEngine.resetOnDeath();
    }
    shipperController.resetOnDeath();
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
    activeCommandDispatcher = null;
    activeShipperAssigner = null;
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
      brand: 'vanilla',
      viewDistance: CONFIG.botRole === 'shipper' ? 'tiny' : 'short',
      respawn: false,
      checkTimeoutInterval: 30000,
    });

    // Tối ưu hóa TCP độ trễ thấp: tắt thuật toán Nagle (TCP_NODELAY) & bật KeepAlive để đẩy gói tin tức thì
    const tuneSocketLowLatency = (sock) => {
      if (!sock) return;
      try {
        if (typeof sock.setNoDelay === 'function') sock.setNoDelay(true);
        if (typeof sock.setKeepAlive === 'function') sock.setKeepAlive(true, 15000);
      } catch {
        // ignore
      }
    };
    if (bot._client) {
      tuneSocketLowLatency(bot._client.socket);
      bot._client.on('connect', () => {
        tuneSocketLowLatency(bot._client?.socket);
      });
    }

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
