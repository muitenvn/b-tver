'use strict';

const dns = require('node:dns');
const os = require('node:os');
try {
  if (typeof dns.setDefaultResultOrder === 'function') {
    dns.setDefaultResultOrder('ipv4first');
  }
} catch {
  // ignore
}

const mineflayer = require('mineflayer');
const mc = require('minecraft-protocol');
const { createSurvivalController } = require('./survival');
const { createHumanizer } = require('./humanizer');
const { createVanillaSessionProfile, attachProtocolStealth } = require('./protocolStealth');
const { attachZeroDecodeFilter } = require('./zeroDecodeFilter');
const { createCommandEngine, parseIncomingWhisperLine } = require('./commandEngine');
const {
  parseExcludeUsernames,
  generateUniqueUsername,
  computeReconnectDelaySec,
  shouldResetBackoff,
  createBotInstanceRegistry,
  createEventLoopLagMonitor,
} = require('./runtimeGuards');
const { createSpawnChestRefiller } = require('./spawnChest');
const {
  createBlockPlacer,
  detectBridgeOpportunity,
  detectTwoBlockStepOpportunity,
} = require('./blockPlacer');
const { createPathExecutor } = require('./pathExecutor');
const { createGoalEngine, isPoiBlockName, FRIENDLY_ANIMALS } = require('./goalEngine');
const { createAreaSensor } = require('./areaSensor');
const { digBlockReliably } = require('./digHelper');
const {
  normalizeAngle,
  getBlockSafe,
  getBlockFast,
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
  checkDirectGroundPath,
  isWaypointReached,
  evaluateStepUpSteering,
  findPath3D,
  pickSmartSurfaceWaypoint,
  inspectUnderwaterCeiling,
  findUnderwaterAirEscape,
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

// parseExcludeUsernames được nạp từ ./runtimeGuards (hỗ trợ cả Java + Bedrock dấu chấm, tối đa 200 tên).

function resolveHostProfile() {
  const explicit = String(process.env.HOST_PROFILE || '').trim().toLowerCase();
  if (explicit === 'render' || explicit === 'render-web' || explicit === 'render_web') return 'render';
  if (explicit === 'aistudio' || explicit === 'ai-studio' || explicit === 'ai_studio' || explicit === 'studio') return 'aistudio';
  if (explicit === 'standard' || explicit === 'vps' || explicit === 'local' || explicit === 'full') return 'standard';

  const instanceEnv = String(process.env.BOT_INSTANCE_ID || process.env.BOT_CHANNEL || '').trim().toLowerCase();
  if (
    parseBool(process.env.RENDER, false) ||
    Boolean(process.env.RENDER_SERVICE_ID) ||
    instanceEnv === 'render'
  ) {
    return 'render';
  }
  const appUrl = String(process.env.APP_URL || '').toLowerCase();
  if (
    Boolean(process.env.K_SERVICE) ||
    appUrl.includes('run.app') ||
    appUrl.includes('ai.studio') ||
    instanceEnv === 'aistudio' ||
    instanceEnv === 'ai-studio' ||
    instanceEnv === 'ai_studio'
  ) {
    return 'aistudio';
  }
  if (parseBool(process.env.LOW_CPU_MODE, false)) {
    return 'render';
  }
  return 'standard';
}

function buildProfileSpec(profile) {
  const cpuCount = Math.max(1, (typeof os.cpus === 'function' ? os.cpus().length : 1) || 1);
  const totalMemMb = Math.max(0, Math.round((typeof os.totalmem === 'function' ? os.totalmem() : 0) / 1048576));
  const scaledHeapMb = totalMemMb >= 2048 ? 512 : totalMemMb >= 1024 ? 384 : 256;

  if (profile === 'render') {
    return {
      hostProfile: 'render',
      label: 'Render (siêu nhẹ)',
      cpuCount,
      totalMemMb,
      botHeapMb: 200,
      viewDistanceRange: '4-6',
      chunkBatchMax: 4.0,
      wanderMs: 145,
      lookMs: 65,
      combatMs: 60,
      mapMs: 8000,
      mapCacheMs: 7000,
      mapGridRadius: 10,
      mapEntitiesMax: 18,
      modTelemetryMs: 1500,
      mapInitDelayMs: 2500,
      escapeMaxNodes: 200,
      escapeMaxMs: 8,
      escapeMaxRange: 22,
      goalMaxNodes: 200,
      goalMaxMs: 12,
      goalMaxRange: 26,
      wanderMaxNodes: 190,
      wanderMaxMs: 12,
      wanderMaxRange: 24,
      cmdMaxNodes: 380,
      cmdMaxMs: 12,
      cmdMaxRange: 30,
      chaseMaxNodes: 520,
      chaseMaxMs: 11,
      chaseMaxRange: 34,
      smoothLookAhead: 10,
      shoreScanRadius: 16,
      underwaterEscapeRadius: 10,
      underwaterEscapeVisited: 160,
      checkTimeoutInterval: 60000,
      keepAliveDelayMs: 10000,
    };
  }
  if (profile === 'aistudio') {
    const aiStudioHeapMb = totalMemMb >= 2048 ? 768 : scaledHeapMb;
    return {
      hostProfile: 'aistudio',
      label: 'AI Studio (cân bằng đa bot ≤6 chunk)',
      cpuCount,
      totalMemMb,
      botHeapMb: aiStudioHeapMb,
      viewDistanceRange: '6',
      chunkBatchMax: 16.0,
      wanderMs: 100,
      lookMs: 50,
      combatMs: 50,
      mapMs: 2500,
      mapCacheMs: 2000,
      mapGridRadius: 20,
      mapEntitiesMax: 48,
      modTelemetryMs: 700,
      mapInitDelayMs: 2500,
      escapeMaxNodes: 700,
      escapeMaxMs: 20,
      escapeMaxRange: 30,
      goalMaxNodes: 700,
      goalMaxMs: 18,
      goalMaxRange: 32,
      wanderMaxNodes: 560,
      wanderMaxMs: 16,
      wanderMaxRange: 30,
      cmdMaxNodes: 1500,
      cmdMaxMs: 28,
      cmdMaxRange: 36,
      chaseMaxNodes: 850,
      chaseMaxMs: 14,
      chaseMaxRange: 36,
      smoothLookAhead: 16,
      shoreScanRadius: 20,
      underwaterEscapeRadius: 12,
      underwaterEscapeVisited: 220,
      checkTimeoutInterval: 60000,
      keepAliveDelayMs: 10000,
    };
  }
  return {
    hostProfile: 'standard',
    label: 'VPS / Tiêu chuẩn (≤6 chunk)',
    cpuCount,
    totalMemMb,
    botHeapMb: scaledHeapMb,
    viewDistanceRange: '6',
    chunkBatchMax: 64.0,
    wanderMs: 80,
    lookMs: 35,
    combatMs: 35,
    mapMs: 2000,
    mapCacheMs: 2000,
    mapGridRadius: 20,
    mapEntitiesMax: 48,
    modTelemetryMs: 500,
    mapInitDelayMs: 0,
    escapeMaxNodes: 520,
    escapeMaxMs: 22,
    escapeMaxRange: 28,
    goalMaxNodes: 520,
    goalMaxMs: 18,
    goalMaxRange: 32,
    wanderMaxNodes: 440,
    wanderMaxMs: 16,
    wanderMaxRange: 28,
    cmdMaxNodes: 1100,
    cmdMaxMs: 32,
    cmdMaxRange: 36,
    chaseMaxNodes: 760,
    chaseMaxMs: 16,
    chaseMaxRange: 38,
    smoothLookAhead: 14,
    shoreScanRadius: 20,
    underwaterEscapeRadius: 12,
    underwaterEscapeVisited: 220,
    checkTimeoutInterval: 60000,
    keepAliveDelayMs: 12000,
  };
}

const HOST_PROFILE = resolveHostProfile();
const HOST_SPEC = buildProfileSpec(HOST_PROFILE);

const CONFIG = {
  host: (process.env.HOST || 'crossplayvn.seedloaf.gg').trim(),
  port: Math.round(parseNumber(process.env.PORT, 25565, 1, 65535)),
  version: (process.env.MC_VERSION || process.env.VERSION || '1.20.4').trim(),
  playMinutes: parseNumber(process.env.PLAY_MINUTES, 60, 1, 21600),
  randomUsername: parseBool(process.env.RANDOM_USERNAME, true),
  customUsername: (process.env.CUSTOM_USERNAME || 'MinhKhoi_09').trim(),
  excludeUsernames: parseExcludeUsernames(process.env.EXCLUDE_USERNAMES || ''),
  enableAttack: parseBool(process.env.ENABLE_ATTACK, true),
  minAttackSec: parseNumber(process.env.MIN_ATTACK_SEC, 0.5, 0.2, 300),
  maxAttackSec: parseNumber(process.env.MAX_ATTACK_SEC, 30, 0.2, 600),
  enableWander: parseBool(process.env.ENABLE_WANDER, true),
  enableRespawn: parseBool(process.env.ENABLE_RESPAWN, true),
  enableMobCombat: parseBool(process.env.ENABLE_MOB_COMBAT, true),
  enableChatCommands: parseBool(process.env.ENABLE_CHAT_COMMANDS, true),
  commandOwners: parseOwnerList(process.env.COMMAND_OWNERS || ''),
  enableSpawnChest: parseBool(process.env.ENABLE_SPAWN_CHEST, true),
  hostProfile: HOST_PROFILE,
  hostSpec: HOST_SPEC,
  lowResourceMode: HOST_PROFILE === 'render',
  engineMode: String(process.env.ENGINE_MODE || 'mineflayer_lean').trim().toLowerCase() === 'mineflayer_full'
    ? 'mineflayer_full'
    : 'mineflayer_lean',
};

// 14 plugin nội bộ Mineflayer không sử dụng tới (đã đối chiếu toàn bộ mã bot/),
// giữ nguyên resource_pack (protocolStealth), rain (bed), experience, spawn_point, vật lý, túi đồ, PvP.
const LEAN_DISABLED_PLUGINS = {
  scoreboard: false,
  boss_bar: false,
  particle: false,
  sound: false,
  title: false,
  book: false,
  command_block: false,
  enchantment_table: false,
  anvil: false,
  villager: false,
  creative: false,
  block_actions: false,
  tablist: false,
  team: false,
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

function generateRealisticUsername(excludeSet = CONFIG.excludeUsernames) {
  return generateUniqueUsername(excludeSet, null).username;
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

function isDuplicateLoginReason(reasonText) {
  const normalized = String(reasonText || '').toLowerCase();
  if (!normalized) return false;
  return (
    normalized.includes('logged in from another location') ||
    normalized.includes('logged in from another') ||
    normalized.includes('already online') ||
    normalized.includes('already connected') ||
    normalized.includes('duplicate login') ||
    normalized.includes('session is already active') ||
    normalized.includes('đăng nhập từ nơi khác') ||
    normalized.includes('tài khoản đang đăng nhập')
  );
}

function isFlyingKickReason(reasonText) {
  const normalized = String(reasonText || '').toLowerCase();
  if (!normalized) return false;
  return (
    normalized.includes('flying is not enabled') ||
    normalized.includes('floating too long')
  );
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
let sessionInProgress = false;
const botInstanceRegistry = createBotInstanceRegistry();
let lastSocketClosedAt = 0;
const MIN_RECONNECT_GAP_MS = 4500;
let sessionStartTime = null;
let sessionLimitTimer = null;

function teardownBotInstance(bot, reason = 'cleanup') {
  return new Promise((resolve) => {
    if (!bot) {
      resolve();
      return;
    }

    const client = bot._client || null;
    const sock = client?.socket || null;
    let done = false;

    const finish = () => {
      if (done) return;
      done = true;
      lastSocketClosedAt = Date.now();
      if (activeBot === bot) activeBot = null;
      resolve();
    };

    try {
      bot._protocolStealth?.cleanup?.();
    } catch {
      // ignore
    }

    try {
      if (typeof bot.clearControlStates === 'function') bot.clearControlStates();
    } catch {
      // ignore
    }

    // Gỡ toàn bộ listener cũ (gắn handler rỗng cho 'error' để đóng socket không văng uncaught error)
    try {
      if (typeof bot.removeAllListeners === 'function') {
        bot.removeAllListeners();
        bot.on('error', () => {});
      }
    } catch {
      // ignore
    }

    try {
      if (client && typeof client.removeAllListeners === 'function') {
        client.removeAllListeners();
        client.on('error', () => {});
      }
    } catch {
      // ignore
    }

    const waitTimer = setTimeout(() => {
      try {
        if (sock && !sock.destroyed && typeof sock.destroy === 'function') {
          sock.destroy();
        }
      } catch {
        // ignore
      }
      finish();
    }, 1800);

    if (sock && !sock.destroyed && typeof sock.once === 'function') {
      sock.once('close', () => {
        clearTimeout(waitTimer);
        finish();
      });
    }

    try {
      if (typeof bot.quit === 'function') {
        bot.quit(reason);
      } else if (typeof bot.end === 'function') {
        bot.end(reason);
      }
    } catch {
      try {
        if (typeof bot.end === 'function') bot.end(reason);
      } catch {
        // ignore
      }
    }

    try {
      if (sock && !sock.destroyed && typeof sock.end === 'function') {
        sock.end();
      }
    } catch {
      // ignore
    }

    if (!sock || sock.destroyed) {
      clearTimeout(waitTimer);
      finish();
    }
  });
}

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

  if (typeof globalThis.__emitBotBenchStats === 'function') {
    try { globalThis.__emitBotBenchStats(); } catch { /* ignore */ }
  }

  const botToClose = activeBot;
  activeBot = null;
  teardownBotInstance(botToClose, reason).finally(() => {
    setTimeout(() => {
      process.exit(exitCode);
    }, 200);
  });

  setTimeout(() => {
    process.exit(exitCode);
  }, 2400);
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

// Kênh nhận lệnh trực tiếp từ Web Console & Mod Bridge qua stdin (__CMD__:<JSON>) và trả kết quả tức thì (__CMD_RES__:<JSON>)
const CMD_STDIN_PREFIX = '__CMD__:';
const CMD_RES_PREFIX = '__CMD_RES__:';
const MOD_STATE_PREFIX = '__MOD_STATE__:';
let activeCommandDispatcher = null;
let activeModStateEmitter = null;
let activeModStateGetter = null;
let stdinRemainder = '';

function writeCommandResultFrame(reqId, resultObj) {
  if (!reqId) return;
  try {
    process.stdout.write(`${CMD_RES_PREFIX}${JSON.stringify({ reqId, ...resultObj })}\n`);
  } catch {
    // ignore stdout write error
  }
}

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
          const reqId = typeof payload?.reqId === 'string' ? payload.reqId : null;
          const cmdText = typeof payload?.command === 'string' ? payload.command : '';
          const sender = typeof payload?.sender === 'string' ? payload.sender : null;
          const source = typeof payload?.source === 'string' ? payload.source : 'web';
          if (!cmdText) {
            writeCommandResultFrame(reqId, { ok: false, error: 'Lệnh rỗng.' });
            continue;
          }
          if (typeof activeCommandDispatcher === 'function') {
            const res = activeCommandDispatcher(cmdText, { source, fromChat: false, sender });
            const stateNow = typeof activeModStateGetter === 'function' ? activeModStateGetter() : null;
            writeCommandResultFrame(reqId, {
              ok: Boolean(res?.ok),
              command: cmdText,
              message: res?.message || null,
              error: res?.error || null,
              items: Array.isArray(res?.items) ? res.items : undefined,
              lines: Array.isArray(res?.lines) ? res.lines : undefined,
              data: res?.data ?? undefined,
              state: stateNow,
            });
            if (typeof activeModStateEmitter === 'function') {
              activeModStateEmitter(true);
            }
          } else {
            const waitMsg = 'Bot chưa vào thế giới game — vui lòng đợi bot kết nối xong rồi gửi lại lệnh.';
            log('CMD', waitMsg);
            writeCommandResultFrame(reqId, { ok: false, command: cmdText, error: waitMsg });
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
function getToolEfficiencyLevel(item) {
  if (!item) return 0;
  try {
    if (Array.isArray(item.enchants)) {
      for (let i = 0; i < item.enchants.length; i++) {
        const e = item.enchants[i];
        const n = String(e?.name || e?.id || '').toLowerCase().replace(/^minecraft:/, '');
        if (n === 'efficiency') return Number(e.lvl || e.level || 1);
      }
    }
    const nbtEnch = item.nbt?.value?.Enchantments?.value?.value;
    if (Array.isArray(nbtEnch)) {
      for (let i = 0; i < nbtEnch.length; i++) {
        const idRaw = String(nbtEnch[i]?.id?.value || '').toLowerCase().replace(/^minecraft:/, '');
        if (idRaw === 'efficiency') return Number(nbtEnch[i]?.lvl?.value || 1);
      }
    }
  } catch {
    // ignore
  }
  return 0;
}

function getPreferredToolCategoryForBlock(block) {
  if (!block || !block.name) return null;
  const n = String(block.name).toLowerCase();
  const mat = String(block.material || '').toLowerCase();

  if (n === 'cobweb' || n === 'bamboo') return 'sword';
  if (mat.includes('pickaxe')) return 'pickaxe';
  if (mat.includes('shovel')) return 'shovel';
  if (mat.includes('axe')) return 'axe';
  if (mat.includes('hoe')) return 'hoe';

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
    n.includes('brick') ||
    n.includes('terracotta') ||
    n.includes('tuff') ||
    n.includes('calcite') ||
    n.includes('end_stone') ||
    n.includes('sandstone') ||
    n.includes('basalt') ||
    n.includes('blackstone') ||
    n.includes('netherrack') ||
    n.includes('obsidian') ||
    n.includes('dripstone') ||
    n.includes('prismarine') ||
    n.includes('quartz') ||
    n.includes('amethyst') ||
    n.includes('magma') ||
    n.includes('concrete') && !n.includes('powder') ||
    n.includes('copper') ||
    n.includes('iron_block') ||
    n.includes('gold_block') ||
    n.includes('diamond_block') ||
    n.includes('emerald_block') ||
    n.includes('netherite_block') ||
    n.includes('anvil') ||
    n.includes('furnace') ||
    n.includes('rail') ||
    n.includes('lantern') ||
    n.includes('chain') ||
    n.includes('ice')
  ) {
    return 'pickaxe';
  }
  if (
    n.includes('dirt') ||
    n.includes('grass') ||
    n.includes('sand') ||
    n.includes('gravel') ||
    n.includes('clay') ||
    n.includes('snow') ||
    n.includes('mud') ||
    n.includes('podzol') ||
    n.includes('mycelium') ||
    n.includes('soul_soil') ||
    n.includes('farmland') ||
    n.includes('concrete_powder')
  ) {
    return 'shovel';
  }
  if (
    n.includes('log') ||
    n.includes('wood') ||
    n.includes('plank') ||
    n.includes('stem') ||
    n.includes('hyphae') ||
    n.includes('bamboo') ||
    n.includes('pumpkin') ||
    n.includes('melon') ||
    n.includes('barrel') ||
    n.includes('chest') ||
    n.includes('fence') ||
    n.includes('door') ||
    n.includes('sign') ||
    n.includes('crafting_table') ||
    n.includes('bookshelf')
  ) {
    return 'axe';
  }
  if (
    n.includes('leaves') ||
    n.includes('hay_block') ||
    n.includes('sponge') ||
    n.includes('sculk') ||
    n.includes('wart_block') ||
    n.includes('moss') ||
    n.includes('shroomlight') ||
    n.includes('target') ||
    n.includes('dried_kelp_block')
  ) {
    return 'hoe';
  }
  if (n.includes('wool')) {
    return 'shears';
  }
  return null;
}

const TOOL_MATERIAL_RANK = {
  netherite: 6,
  diamond: 5,
  golden: 4.5, // Vàng đào cực nhanh nhưng độ bền thấp hơn kim cương
  iron: 4,
  stone: 3,
  wooden: 2,
};

async function equipBestToolForBlock(bot, block) {
  if (!block || !block.name || !bot?.inventory) return { equipped: false, hasProperTool: false };
  const category = getPreferredToolCategoryForBlock(block);
  const invItems = typeof bot.inventory.items === 'function' ? bot.inventory.items() : [];
  const items = bot.heldItem ? [bot.heldItem, ...invItems] : invItems;

  let bestTool = null;
  let bestScore = -1;

  // 1. Ưu tiên công cụ khớp đúng loại vật liệu (pickaxe/shovel/axe/hoe/shears/sword) + điểm Efficiency
  if (category === 'shears') {
    const shears = items.find((it) => it && it.name === 'shears');
    if (shears) {
      bestTool = shears;
      bestScore = 50;
    }
  } else if (category) {
    // Với lá cây: kéo (shears) cắt tức thì 1 tick -> ưu tiên hơn cuốc nếu có!
    if (block.name.includes('leaves')) {
      const shears = items.find((it) => it && it.name === 'shears');
      if (shears) {
        bestTool = shears;
        bestScore = 65;
      }
    }
    const suffix = `_${category}`;
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (!it || !it.name) continue;
      if (it.name.endsWith(suffix)) {
        const prefix = it.name.slice(0, -suffix.length);
        const baseRank = TOOL_MATERIAL_RANK[prefix] || 1;
        const effBonus = getToolEfficiencyLevel(it) * 1.4;
        const sc = baseRank * 10 + effBonus;
        if (sc > bestScore) {
          bestScore = sc;
          bestTool = it;
        }
      }
    }
    // Với mạng nhện (cobweb): ưu tiên Kiếm trước, nếu không có Kiếm mới dùng Kéo (shears) dự phòng!
    if (!bestTool && block.name === 'cobweb') {
      const shears = items.find((it) => it && it.name === 'shears');
      if (shears) {
        bestTool = shears;
        bestScore = 40;
      }
    }
  }

  // 2. Nếu block khai báo harvestTools trong registry Mineflayer mà bước 1 chưa khớp -> dò trực tiếp theo ID công cụ
  if (!bestTool && block.harvestTools && typeof block.harvestTools === 'object') {
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (!it || !it.name || it.name.endsWith('_sword')) continue;
      if (block.harvestTools[it.type]) {
        const effBonus = getToolEfficiencyLevel(it) * 1.4;
        const sc = 20 + effBonus;
        if (sc > bestScore) {
          bestScore = sc;
          bestTool = it;
        }
      }
    }
  }

  // 3. Dự phòng thông minh bằng bot.digTime nếu chưa xác định loại (tuyệt đối KHÔNG chọn kiếm trừ cobweb/bamboo!)
  if (!bestTool && category !== 'sword' && typeof bot.digTime === 'function') {
    let baseTime = Infinity;
    try {
      baseTime = bot.digTime(block);
    } catch {
      baseTime = Infinity;
    }
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (!it || !it.name || it.name.endsWith('_sword')) continue;
      if (
        it.name.endsWith('_pickaxe') ||
        it.name.endsWith('_shovel') ||
        it.name.endsWith('_axe') ||
        it.name.endsWith('_hoe') ||
        it.name === 'shears'
      ) {
        if (
          (category === 'pickaxe' && it.name.endsWith('_pickaxe')) ||
          (category === 'shovel' && it.name.endsWith('_shovel')) ||
          (category === 'axe' && it.name.endsWith('_axe')) ||
          (category === 'hoe' && it.name.endsWith('_hoe')) ||
          (!category && baseTime > 600)
        ) {
          bestTool = it;
          break;
        }
      }
    }
  }

  if (bestTool) {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (bot.heldItem && bot.heldItem.name === bestTool.name) {
        return { equipped: true, hasProperTool: true, toolName: bestTool.name };
      }
      try {
        await bot.equip(bestTool, 'hand');
      } catch {
        // retry once after short yield if inventory busy
      }
      if (bot.heldItem && bot.heldItem.name === bestTool.name) {
        return { equipped: true, hasProperTool: true, toolName: bestTool.name };
      }
      await sleep(55);
    }
    return {
      equipped: Boolean(bot.heldItem && bot.heldItem.name === bestTool.name),
      hasProperTool: true,
      toolName: bestTool.name,
    };
  }

  // 4. TUYỆT ĐỐI KHÔNG CẦM KIẾM ĐỂ ĐÀO BLOCK (kiếm làm hỏng tốc độ đào/mất độ bền kép và không phá được ở nhiều chế độ)!
  if (category !== 'sword' && bot.heldItem && bot.heldItem.name && bot.heldItem.name.endsWith('_sword')) {
    try {
      if (typeof bot.unequip === 'function') {
        await bot.unequip('hand');
      } else {
        const nonWeapon = items.find(
          (it) =>
            it &&
            it.name &&
            !it.name.endsWith('_sword') &&
            it.name !== 'mace' &&
            it.name !== 'bow' &&
            it.name !== 'crossbow'
        );
        if (nonWeapon) await bot.equip(nonWeapon, 'hand');
      }
    } catch {
      // ignore
    }
  }

  return { equipped: false, hasProperTool: category !== 'pickaxe', toolName: null };
}

function attachSmartBehaviors(bot) {
  let alive = false;
  let wanderInterval = null;
  let lookInterval = null;
  let combatFastInterval = null;
  let mapTelemetryInterval = null;
  let mapInitTimeout = null;
  let attackTimeout = null;
  let respawnTimeout = null;
  let jumpReleaseTimeout = null;
  let strafeTimeout = null;
  let airborneStuckSince = 0;
  let lastAirborneWarnAt = 0;
  let physicsPausedForChunk = false;
  let lastForcedMoveLogAt = 0;
  let lastObservedPos = null;
  let stationarySince = 0;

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
    targetPitch = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, pitch));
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

  const humanizer = createHumanizer(bot, {
    mouseSensitivity: bot._protocolStealth?.profile?.mouseSensitivity,
    skipSpawnSettings: Boolean(bot._protocolStealth),
  });
  const areaSensor = createAreaSensor(bot, { log });

  const goalEngine = createGoalEngine(bot, {
    log,
    countRecentVisits,
    getZonePenalty: (x, z, now) => areaSensor.getZonePenalty(x, z, now),
    shouldMigrateAway: (x, z, now) => areaSensor.shouldMigrateAway(x, z, now),
    setLookTarget: setLookTargetSafe,
  });

  const setManualLookLockSafe = (locked) => {
    manualLookLock = Boolean(locked);
    if (manualLookLock) {
      yawVelocity = 0;
      pitchVelocity = 0;
    }
  };

  const pathExecutor = createPathExecutor(bot, {
    log,
    isAlive: () => alive,
    isShuttingDown: () => shuttingDown || fatalExit,
    blockPlacer,
    equipBestToolForBlock,
    setManualLookLock: setManualLookLockSafe,
    setLookTarget: setLookTargetSafe,
    triggerShortJump,
  });

  const spawnChestRefiller = createSpawnChestRefiller(bot, {
    log,
    isAlive: () => alive,
    isShuttingDown: () => shuttingDown || fatalExit,
    setManualLookLock: setManualLookLockSafe,
    setLookTarget: setLookTargetSafe,
    triggerShortJump,
    getHomePos: () => homePos,
  });

  const commandEngine = createCommandEngine(bot, {
    log,
    isAlive: () => alive,
    isShuttingDown: () => shuttingDown || fatalExit,
    equipBestToolForBlock,
    blockPlacer,
    pathExecutor,
    setManualLookLock: setManualLookLockSafe,
    setLookTarget: setLookTargetSafe,
    triggerShortJump,
    getHomePos: () => homePos,
    setHomePos: (newHome) => {
      homePos = newHome;
    },
    allowedChatOwners: CONFIG.commandOwners,
    pathMaxNodes: CONFIG.hostSpec.cmdMaxNodes,
    pathMaxMs: CONFIG.hostSpec.cmdMaxMs,
    pathMaxRange: CONFIG.hostSpec.cmdMaxRange,
    smoothLookAhead: CONFIG.hostSpec.smoothLookAhead,
    getSurvivalController: () => survivalController,
    getRuntimeConfig: () => ({
      enableWander: CONFIG.enableWander,
      enableMobCombat: CONFIG.enableMobCombat,
      enableSpawnChest: CONFIG.enableSpawnChest,
    }),
    setRuntimeSetting: (settingKey, enabled) => {
      if (
        settingKey === 'enableWander' ||
        settingKey === 'enableMobCombat' ||
        settingKey === 'enableSpawnChest'
      ) {
        CONFIG[settingKey] = Boolean(enabled);
      }
    },
    onOwnerListChanged: (updatedOwners) => {
      if (Array.isArray(updatedOwners)) {
        CONFIG.commandOwners = [...updatedOwners];
      }
    },
    requestShutdown: (reason) => {
      gracefulShutdown(0, reason || 'Remote !thoat command');
    },
    onCommandStateChanged: () => {
      emitMapSnapshot2D();
      emitModStateTelemetry(true);
    },
  });

  activeCommandDispatcher = (cmdText, meta) => commandEngine.executeCommand(cmdText, meta);
  activeModStateGetter = () => commandEngine.getModTelemetrySnapshot();
  activeModStateEmitter = (force) => emitModStateTelemetry(force);

  let lastArmorAutoEquipAt = 0;
  let gearEquipTimer = null;

  function scheduleArmorAutoEquip(delayMs = 180) {
    if (gearEquipTimer) clearTimeout(gearEquipTimer);
    gearEquipTimer = setTimeout(() => {
      gearEquipTimer = null;
      if (!alive || shuttingDown) return;
      if (survivalController && typeof survivalController.equipBestArmorAndGear === 'function') {
        // KHÔNG bao giờ cướp mất cúp/xẻng/rìu/crystal/block khỏi tay chính lúc bot đang đào, xây hoặc dùng kỹ năng PvP!
        const handBusyNow = Boolean(
          carvingBusy ||
            pathExecutor.isDigging() ||
            pathExecutor.isBusy() ||
            blockPlacer.isBusy() ||
            commandEngine.isDigging?.() ||
            bot.targetDigBlock ||
            survivalController.isHandUtilityBusy?.()
        );
        survivalController.equipBestArmorAndGear({ includeWeapon: !handBusyNow }).catch(() => {});
      }
    }, delayMs);
  }

  bot.on('playerCollect', (collector) => {
    if (!alive || shuttingDown || !bot.entity) return;
    if (collector && collector.id === bot.entity.id) {
      // Ngay khi nhặt bất kỳ món đồ nào (giáp, kiếm, khiên, totem...), tự kiểm tra và mặc đồ tốt nhất sau 180ms
      scheduleArmorAutoEquip(180);
    }
  });

  function handleIncomingPlayerMessage(username, message, fromWhisper = false) {
    if (!alive || shuttingDown) return;
    if (!username || username === bot.username) return;

    // 1. Lệnh điều khiển bot (!di, !den, !tpa, !goto, !dao, !ve, !dung/!stop, !tiep) — luôn nhắn riêng qua /msg
    if (CONFIG.enableChatCommands) {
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

    // 2. Trả lời xã giao rất nhẹ nhàng QUA NHẮN RIÊNG (/msg) dù người chơi nhắn công khai hay nhắn riêng
    if (!commandEngine.isBusy() && !survivalController.isBusy()) {
      goalEngine.handleCasualChatReply(username, message, fromWhisper);
    }
  }

  let lastWhisperHandledKey = '';
  let lastWhisperHandledAt = 0;

  bot.on('chat', (username, message) => {
    handleIncomingPlayerMessage(username, message, false);
  });

  bot.on('whisper', (username, message) => {
    lastWhisperHandledKey = `${String(username || '').toLowerCase()}|${String(message || '').trim()}`;
    lastWhisperHandledAt = Date.now();
    handleIncomingPlayerMessage(username, message, true);
  });

  bot.on('messagestr', (message) => {
    if (!alive || shuttingDown) return;
    commandEngine.onServerMessage(message);

    // Fallback đa plugin cho /msg (EssentialsX, CMI, HuskChat, VentureChat, Velocity, Purpur, Việt hóa, tag rank/hex)
    const parsedWhisper = parseIncomingWhisperLine(message, bot.username || '');
    if (parsedWhisper) {
      const wSender = parsedWhisper.sender;
      const wText = parsedWhisper.text;
      const senderLower = wSender.toLowerCase();
      const isOnlinePlayer = Boolean(
        bot.players &&
          Object.keys(bot.players).some((n) => n.toLowerCase() === senderLower)
      );
      const isConfiguredOwner = Boolean(
        Array.isArray(CONFIG.commandOwners) &&
          CONFIG.commandOwners.some((o) => String(o).toLowerCase() === senderLower)
      );
      const dedupKey = `${senderLower}|${wText}`;
      if (
        (isOnlinePlayer || isConfiguredOwner) &&
        senderLower !== String(bot.username || '').toLowerCase() &&
        !(dedupKey === lastWhisperHandledKey && Date.now() - lastWhisperHandledAt < 650)
      ) {
        lastWhisperHandledKey = dedupKey;
        lastWhisperHandledAt = Date.now();
        handleIncomingPlayerMessage(wSender, wText, true);
      }
    }
  });

  bot.on('playerJoined', (player) => {
    commandEngine.onPlayerJoined(player);
  });

  bot.on('playerLeft', (player) => {
    commandEngine.onPlayerLeft(player);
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
    if (mapInitTimeout) {
      clearTimeout(mapInitTimeout);
      mapInitTimeout = null;
    }
    if (modTelemetryInterval) {
      clearInterval(modTelemetryInterval);
      modTelemetryInterval = null;
    }
    if (modSpawnSyncTimer) {
      clearTimeout(modSpawnSyncTimer);
      modSpawnSyncTimer = null;
    }
    if (attackTimeout) {
      clearTimeout(attackTimeout);
      attackTimeout = null;
    }
    if (jumpReleaseTimeout) {
      clearTimeout(jumpReleaseTimeout);
      jumpReleaseTimeout = null;
    }
    if (gearEquipTimer) {
      clearTimeout(gearEquipTimer);
      gearEquipTimer = null;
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
            const toolInfo = await equipBestToolForBlock(bot, b);
            // Nếu là đá cứng mà trong túi không có cúp (hoặc tay vẫn đang cầm kiếm) -> bỏ qua hướng đá này để không đứng đập vô ích!
            if (getPreferredToolCategoryForBlock(b) === 'pickaxe' && !toolInfo.hasProperTool) {
              digFailed = true;
              break;
            }
            targetYaw = dir.yaw;
            await bot.lookAt(b.position.offset(0.5, 0.5, 0.5), false);
            // Xác nhận lần cuối tay không bị đổi về kiếm trước khi vung cúp đào
            if (toolInfo.toolName && bot.heldItem?.name !== toolInfo.toolName) {
              await equipBestToolForBlock(bot, b);
            }
            const digRes = await digBlockReliably(bot, b, {
              isAlive: () => alive,
              isShuttingDown: () => shuttingDown,
              getBlockSafe,
              isPassableBlock,
              setManualLookLock: (v) => { manualLookLock = Boolean(v); },
              shouldAbort: () => !alive || shuttingDown,
              hardMaxMs: 28000,
              maxAttempts: 2,
            });
            if (!digRes.broken) {
              digFailed = true;
              break;
            }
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
    inspectUnderwaterCeiling,
    findUnderwaterAirEscape,
    findBestShoreDirection,
    isDirectionSafeStep,
    checkDirectGroundPath,
    isWaypointReached,
    evaluateStepUpSteering,
    findPath3D,
    carveEscapeStep3D,
    equipBestToolForBlock,
    digBlockReliably,
    pathExecutor,
    blockPlacer,
    isDiggingBusy: () =>
      Boolean(carvingBusy || pathExecutor.isDigging() || commandEngine.isDigging?.() || bot.targetDigBlock),
    isSuppressingItemPickup: (now) => commandEngine.isSuppressingItemPickup(now),
    getBlockSafe,
    isHazardBlock,
    isWaterBlock,
    isSolidBlock,
    isPassableBlock,
    triggerShortJump,
    setManualLookLock: setManualLookLockSafe,
    setLookTarget: setLookTargetSafe,
    setHomePos: (newHome) => {
      homePos = newHome;
    },
    allowedChatOwners: CONFIG.commandOwners,
    onPvpHuntEnded: (name, reason) => {
      commandEngine.onPvpHuntEnded(name, reason);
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

    // Tự động tiến qua các điểm đã đi tới (chuẩn hóa chống lướt qua đốt step_up khi còn lơ lửng)
    while (pathIndex < activePath.length) {
      const wp = activePath[pathIndex];
      const act = wp.action || 'walk';
      const nextForReach = activePath[pathIndex + 1] || null;
      const distWpNow = Math.hypot(wp.x - pos.x, wp.z - pos.z);
      let sharpTurnAhead = false;
      if (nextForReach && (act === 'walk' || act === 'step_up')) {
        const nextAct = nextForReach.action || 'walk';
        if (nextAct !== 'walk' || Math.abs(nextForReach.y - wp.y) >= 0.8) {
          sharpTurnAhead = true;
        } else if (distWpNow > 0.2) {
          const yawIn = Math.atan2(-(wp.x - pos.x), -(wp.z - pos.z));
          const yawOut = Math.atan2(-(nextForReach.x - wp.x), -(nextForReach.z - wp.z));
          if (Math.abs(normalizeAngle(yawOut - yawIn)) > 0.65) {
            sharpTurnAhead = true;
          }
        }
      }
      const elevChangeAdjacent = Boolean(
        nextForReach &&
          (nextForReach.action === 'step_up' || Math.abs(nextForReach.y - wp.y) >= 0.55)
      );
      const reached = isWaypointReached(wp, pos, {
        onGround: Boolean(bot.entity.onGround),
        isLast: pathIndex === activePath.length - 1,
        sharpTurnAhead,
        elevChangeAdjacent,
      });
      if (reached) {
        if (act === 'climb_up') {
          try { bot.setControlState('jump', false); } catch { /* ignore */ }
        } else if (act === 'climb_down') {
          try { bot.setControlState('sneak', false); } catch { /* ignore */ }
        }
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

    const wp = activePath[pathIndex];
    const act = wp.action || 'walk';
    const wpTimeout = act === 'dig_move' || act === 'dig_step_up' ? 9000 : 4800;

    if (waypointStartedAt > 0 && now - waypointStartedAt > wpTimeout) {
      clearActivePath();
      return 'blocked';
    }

    // Thực thi đốt hành động đặc biệt (leo cột khối, đập khối mở lối, bắc cầu, parkour) khi thoát hang/hố!
    if (act !== 'walk' && act !== 'step_up') {
      const st = pathExecutor.tickSpecialWaypoint(wp, pos, now, {
        onAdvance: () => {
          pathIndex++;
          waypointStartedAt = Date.now();
        },
        onFailed: () => {
          clearActivePath();
        },
      });
      if (st === 'busy' || st === 'steering') {
        return 'following';
      }
    }

    const nextWp = activePath[pathIndex + 1] || null;
    const distToWp = Math.hypot(wp.x - pos.x, wp.z - pos.z);
    const stepCtrl = evaluateStepUpSteering(
      pos,
      wp,
      nextWp,
      Boolean(bot.entity.onGround),
      bot.entity.yaw
    );

    // Pure Pursuit Look-Ahead: CHỈ pha trộn khi cùng cao độ, góc cua nhẹ (< 37°) và KHÔNG tiếp cận/đang leo bậc +1
    let steerX = wp.x;
    let steerZ = wp.z;
    let usedLookAhead = false;
    if (
      !stepCtrl.disableLookAhead &&
      nextWp &&
      act === 'walk' &&
      (!nextWp.action || nextWp.action === 'walk') &&
      distToWp < 1.5 &&
      distToWp > 0.2 &&
      Math.abs(nextWp.y - wp.y) < 0.55
    ) {
      const yawIn = Math.atan2(-(wp.x - pos.x), -(wp.z - pos.z));
      const yawOut = Math.atan2(-(nextWp.x - wp.x), -(nextWp.z - wp.z));
      if (Math.abs(normalizeAngle(yawOut - yawIn)) < 0.65) {
        const blend = Math.max(0, Math.min(0.55, (1.5 - distToWp) / 1.5));
        const candX = wp.x + (nextWp.x - wp.x) * blend;
        const candZ = wp.z + (nextWp.z - wp.z) * blend;
        const candYaw = Math.atan2(-(candX - pos.x), -(candZ - pos.z));
        if (isDirectionSafeStep(bot, pos, candYaw, 0.9, requireOpenSky).safe) {
          steerX = candX;
          steerZ = candZ;
          usedLookAhead = true;
        }
      }
    }

    let dx = steerX - pos.x;
    let dz = steerZ - pos.z;
    let moveYaw = Math.atan2(-dx, -dz);

    // Phanh phản xạ tức thời: nếu pha trộn look-ahead cọ nhẹ góc tường thì lùi về tâm ô wp trước khi hủy đường A*!
    let nearCheck = isDirectionSafeStep(bot, pos, moveYaw, 0.72, requireOpenSky);
    if (!nearCheck.safe && usedLookAhead) {
      steerX = wp.x;
      steerZ = wp.z;
      dx = steerX - pos.x;
      dz = steerZ - pos.z;
      moveYaw = Math.atan2(-dx, -dz);
      nearCheck = isDirectionSafeStep(bot, pos, moveYaw, 0.72, requireOpenSky);
    }

    // Trên cầu thang/lối hẹp 1 block: chỉ giữ nguyên đường khi KHÔNG phải lava/vực sâu sát chân và ô đốt A* vẫn hợp lệ!
    if (
      !nearCheck.safe &&
      nearCheck.kind !== 'hazard' &&
      nearCheck.kind !== 'deep_drop' &&
      !stepCtrl.allowAirborneCarry &&
      distToWp <= 1.55
    ) {
      const colWp = probeColumn3D(bot, wp.x, Math.floor(pos.y + 0.15), wp.z);
      if (
        (colWp.kind === 'flat' || colWp.kind === 'step_up' || colWp.kind === 'step_down') &&
        (!requireOpenSky || isOpenToSky(bot, Math.floor(wp.x), colWp.nextY, Math.floor(wp.z)))
      ) {
        nearCheck = { safe: true, kind: colWp.kind };
      }
    }

    // Đang bay giữa không trung thực hiện bước leo bậc +1: không tự hủy đường vì cao độ tạm thời lệch mặt đất
    if (!nearCheck.safe && !stepCtrl.allowAirborneCarry) {
      bot.setControlState('forward', false);
      bot.setControlState('sprint', false);
      clearActivePath();
      return 'blocked';
    }

    // Chỉ kiểm tra midCheck sau khi nearCheck đã vượt qua (tránh tốn probe thừa khi bị chặn)
    const midCheck = isDirectionSafeStep(bot, pos, moveYaw, 1.15, requireOpenSky);
    if (!midCheck.safe && !stepCtrl.allowAirborneCarry && (midCheck.kind === 'hazard' || midCheck.kind === 'deep_drop' || midCheck.kind === 'cave')) {
      bot.setControlState('sprint', false);
      clearActivePath();
      return 'blocked';
    }

    // Hướng nhìn dẫn trước: khi leo bậc +1 thì khóa ánh mắt vào tâm bậc, đi phẳng mới nhìn xa
    const lookPt = stepCtrl.climbingThisWp
      ? wp
      : activePath[Math.min(activePath.length - 1, pathIndex + 1)] || wp;
    const ldx = lookPt.x - pos.x;
    const ldz = lookPt.z - pos.z;
    const ldy = lookPt.y - pos.y;
    const lookDist = Math.max(0.8, Math.hypot(ldx, ldz));

    const yawToLook = Math.atan2(-ldx, -ldz);
    const blendYaw = !stepCtrl.climbingThisWp && Math.abs(normalizeAngle(yawToLook - moveYaw)) < 0.55 ? yawToLook : moveYaw;

    // Nhìn thẳng về điểm tiếp theo của đường đi (không giật đầu ngó ngang ngẫu nhiên như ngơ ngáo!)
    targetYaw = blendYaw;
    targetPitch = Math.max(
      -0.42,
      Math.min(0.4, Math.atan2(ldy * 0.5, lookDist))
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

    // Nhảy đúng cửa sổ tiếp cận bậc +1 (KHÔNG nhảy sớm từ 1.15 block gây đập tường/vọt mép!)
    const dynamicNearStep = nearCheck.safe && nearCheck.kind === 'step_up' && distToWp <= 1.12 && yawErr <= 0.78;
    const needJump = stepCtrl.shouldJump || (dynamicNearStep && !stepCtrl.approachingElevation);

    if (needJump && bot.entity.onGround) {
      bot.setControlState('sprint', false);
      triggerShortJump(stepCtrl.jumpHoldMs);
    }

    // Giữ nhịp chạy nhanh ổn định trên đoạn phẳng thẳng thoáng, tự tắt sprint khi sắp/đang leo bậc +1 hoặc cua gắt
    const remainingWaypoints = activePath.length - pathIndex;
    const canSprint =
      allowSprint &&
      !stepCtrl.disableSprint &&
      (remainingWaypoints >= 2 || distToWp > 1.8) &&
      nearCheck.kind === 'flat' &&
      midCheck.kind === 'flat' &&
      !needJump &&
      yawErr < 0.34;

    if (canSprint && (remainingWaypoints >= 3 || distToWp > 2.2) && now > sprintUntil) {
      sprintUntil = now + randomInt(1800, 3200);
    } else if (canSprint && now > sprintUntil && Math.random() < 0.14) {
      sprintUntil = now + randomInt(1400, 2600);
    }
    bot.setControlState('sprint', canSprint && now < sprintUntil);

    if (!stepCtrl.isStepUpContext && yawErr > 0.42 && yawErr < 0.85 && nearCheck.kind === 'flat' && Math.random() < 0.05) {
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
    const maxYawVel = combatUrgent ? 1.28 : inspecting ? 0.14 : 0.28;
    const maxPitchVel = combatUrgent ? 0.68 : inspecting ? 0.09 : 0.16;
    const stiffness = combatUrgent ? 0.78 : inspecting ? 0.16 : 0.25;
    const damping = combatUrgent ? 0.16 : inspecting ? 0.56 : 0.5;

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
    if (!alive || shuttingDown || !bot.entity || !bot.entity.position) return;

    // Ưu tiên TỐI THƯỢNG 20 TPS mọi lúc (CHẠY TRƯỚC CẢ carvingBusy, blockPlacer, pathExecutor và warmup):
    // 1. MLG xô nước / vật phẩm đáp đất 2 pha (Pre-Arm + Burst) để cứu sống bot khi rơi từ mọi độ cao!
    if (survivalController.tickSafeLanding()) {
      clearActivePath();
      return;
    }

    // 2. Khiên phản xạ xoay mặt đỡ End Crystal nguy hiểm của đối thủ ở 20 TPS!
    if (survivalController.tickReactiveCrystalShield()) {
      clearActivePath();
      return;
    }

    // 3. Phản xạ chống chết đuối khẩn cấp ở 20 TPS (luôn nổi lên thở ngay cả khi đang chiến đấu/ăn/thực thi lệnh!)
    if (survivalController.tickWaterSurvival()) {
      clearActivePath();
      return;
    }

    if (carvingBusy || blockPlacer.isBusy()) return;
    if (humanizer.isInWarmup(Date.now())) return;

    if (!survivalController.hasNearbyThreat()) {
      if (survivalController.tickBoxWaterSwimOut({ steerLook: true })) {
        clearActivePath();
      }
      return;
    }

    humanizer.enforcePhysicsSanity();
    const activeCmd = commandEngine.getPublicState();
    const emergencyOnly = commandEngine.isBusy() && activeCmd?.type !== 'pvp' && activeCmd?.type !== 'bodyguard';
    const selfDefenseOnly = CONFIG.enableSpawnChest && spawnChestRefiller.hasStableSpawnFood();
    if (survivalController.tick({ emergencyOnly, selfDefenseOnly })) {
      clearActivePath();
      goalEngine.clearGoal();
    }
  }

  function findDroppedItemNearPlayer(pos) {
    if (!bot.entities || !bot.inventory) return null;
    if (typeof bot.inventory.emptySlotCount === 'function' && bot.inventory.emptySlotCount() <= 0) {
      return null;
    }
    // Kiểm tra có người chơi (ưu tiên chủ bot) đang đứng gần (< 7 block) không
    let playerNearby = false;
    const ownerLowerSet = new Set((CONFIG.commandOwners || []).map((o) => o.toLowerCase()));
    if (bot.players) {
      for (const [name, p] of Object.entries(bot.players)) {
        if (!name || name === bot.username || !p?.entity?.position) continue;
        if (ownerLowerSet.size > 0 && !ownerLowerSet.has(name.toLowerCase())) continue;
        const pd = Math.hypot(p.entity.position.x - pos.x, p.entity.position.z - pos.z);
        if (pd <= 7.0 && Math.abs(p.entity.position.y - pos.y) <= 3.0) {
          playerNearby = true;
          break;
        }
      }
    }
    if (!playerNearby) return null;

    let best = null;
    let bestDist = 4.2;
    for (const ent of Object.values(bot.entities)) {
      if (!ent || !ent.position) continue;
      const isItem = ent.name === 'item' || ent.type === 'object' || ent.displayName === 'Item';
      if (!isItem) continue;
      const d = Math.hypot(ent.position.x - pos.x, ent.position.z - pos.z);
      const dy = Math.abs(ent.position.y - pos.y);
      if (d > 0.55 && d < bestDist && dy <= 2.0) {
        bestDist = d;
        best = ent;
      }
    }
    return best;
  }

  function tickWanderSensor() {
    if (!alive || shuttingDown || !bot.entity || !bot.entity.position) return;
    humanizer.enforcePhysicsSanity();
    if (carvingBusy || blockPlacer.isBusy() || pathExecutor.isBusy()) return;

    const pos = bot.entity.position;
    const now = Date.now();
    const combatUrgentNow = Boolean(survivalController && survivalController.isCombatUrgent());

    // Bảo vệ vật lý: CHẠY TRƯỚC combatUrgentNow để không bị Paper kick "floating too long!" / "moved wrongly!"
    const zeroBotVelocity = () => {
      try {
        if (bot.entity?.velocity && typeof bot.entity.velocity.set === 'function') {
          bot.entity.velocity.set(0, 0, 0);
        }
      } catch {
        // ignore
      }
    };
    const releaseAllMoveKeys = () => {
      for (const key of ['forward', 'back', 'left', 'right', 'sprint', 'jump']) {
        try {
          bot.setControlState(key, false);
        } catch {
          // ignore
        }
      }
    };

    const belowBlock = getBlockSafe(bot, Math.floor(pos.x), Math.floor(pos.y - 0.5), Math.floor(pos.z));
    if (physicsPausedForChunk) {
      if (belowBlock && belowBlock.boundingBox === 'block') {
        physicsPausedForChunk = false;
        bot.physicsEnabled = true;
        airborneStuckSince = 0;
        log('PHYSICS', `Chunk dưới chân đã tải (${belowBlock.name}) — bật lại vật lý an toàn.`);
      } else {
        zeroBotVelocity();
        releaseAllMoveKeys();
        return;
      }
    }

    if (lastObservedPos) {
      const movedDist = Math.hypot(pos.x - lastObservedPos.x, pos.y - lastObservedPos.y, pos.z - lastObservedPos.z);
      if (movedDist < 0.03) {
        if (stationarySince === 0) stationarySince = now;
      } else {
        stationarySince = 0;
        lastObservedPos = { x: pos.x, y: pos.y, z: pos.z };
      }
    } else {
      lastObservedPos = { x: pos.x, y: pos.y, z: pos.z };
    }

    if (bot.entity.onGround === false && !bot.entity.isInWater && !bot.entity.isInLava) {
      const vyAbs = Math.abs(Number(bot.entity.velocity?.y || 0));
      const belowUnloaded = !belowBlock;
      const belowNotSolid = !belowBlock || belowBlock.boundingBox !== 'block';
      if (belowNotSolid && vyAbs < 0.02) {
        if (airborneStuckSince === 0) {
          airborneStuckSince = now;
        } else {
          const stuckMs = now - airborneStuckSince;
          // Chunk chưa tải >= 1.8s: tạm dừng physics để tránh rơi ảo / kick "floating too long!"
          if (belowUnloaded && stuckMs >= 1800) {
            clearActivePath();
            commandEngine.clearCmdPath?.(true);
            releaseAllMoveKeys();
            zeroBotVelocity();
            physicsPausedForChunk = true;
            bot.physicsEnabled = false;
            if (now - lastAirborneWarnAt >= 10000) {
              lastAirborneWarnAt = now;
              log(
                'PHYSICS',
                `Treo trên chunk chưa tải (${(stuckMs / 1000).toFixed(1)}s, y=${pos.y.toFixed(1)}) — tạm tắt vật lý và nhả phím tới khi chunk tải xong.`
              );
            }
            return;
          }
          // Đứng lơ lửng không di chuyển > 5s: hủy pathfinder/controlState kẹt và đồng bộ lại an toàn
          if (stuckMs > 5000) {
            clearActivePath();
            commandEngine.clearCmdPath?.(true);
            releaseAllMoveKeys();
            zeroBotVelocity();
            bot.physicsEnabled = true;
            airborneStuckSince = 0;
            if (now - lastAirborneWarnAt >= 8000) {
              lastAirborneWarnAt = now;
              log(
                'PHYSICS',
                `Phát hiện treo lơ lửng ${(stuckMs / 1000).toFixed(1)}s (block dưới=${belowBlock ? belowBlock.name : 'chưa tải chunk'}, y=${pos.y.toFixed(1)}) — hủy pathfinder, nhả phím và đồng bộ lại vận tốc.`
              );
            }
            return;
          }
        }
      } else {
        airborneStuckSince = 0;
      }
    } else {
      airborneStuckSince = 0;
    }

    // PHÂN BỔ CPU/RAM THÔNG MINH: Khi đang giao tranh PvP khẩn cấp, bỏ qua toàn bộ cảm biến đi dạo/vùng đất
    // để nhường tài nguyên cho vòng lặp chiến đấu!
    if (combatUrgentNow) {
      return;
    }

    recordVisitedZone(pos.x, pos.z);
    areaSensor.update(pos, now);

    // Định kỳ kiểm tra & tự mặc giáp/vũ khí tốt nhất trong túi (KHÔNG đổi tay chính lúc đang đào/đặt block/dùng kỹ năng!)
    if (now - lastArmorAutoEquipAt >= 4500 && !survivalController.isBusy()) {
      lastArmorAutoEquipAt = now;
      const handBusyNow = Boolean(
        carvingBusy ||
          pathExecutor.isDigging() ||
          pathExecutor.isBusy() ||
          blockPlacer.isBusy() ||
          commandEngine.isDigging?.() ||
          bot.targetDigBlock ||
          survivalController.isHandUtilityBusy?.()
      );
      survivalController.equipBestArmorAndGear({ includeWeapon: !handBusyNow }).catch(() => {});
    }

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

    // 0.5. Nếu đang bơi vọt ra khỏi hố bị giam block bằng xô nước hoặc đang bị nhốt kín 4 vách 1x1 -> thoát ngay lập tức!
    if (survivalController.tickBoxWaterSwimOut({ steerLook: true })) {
      return;
    }
    if (!survivalController.isHandUtilityBusy() && survivalController.detectEnclosedBoxTrap().isBoxedIn) {
      clearActivePath();
      void survivalController.tryEscapeBoxTrap(now, { inPvp: false });
      return;
    }

    // 1. Tự bơi và tìm bờ thoáng trời gần nhất (kể cả khi chìm sâu hoặc có vật cản trên đầu)
    // Nếu phản xạ thoát ngạt / đập trần dưới nước của survivalController đang xử lý -> nhường quyền tuyệt đối, không ghi đè!
    if (survivalController.isUnderwaterEscaping?.()) {
      clearActivePath();
      return;
    }

    const feetBlock = getBlockSafe(bot, pos.x, pos.y, pos.z);
    const headBlock = getBlockSafe(bot, pos.x, pos.y + 1, pos.z);
    const headSubmerged = isWaterBlock(headBlock);
    const inWater = Boolean(bot.entity.isInWater || isWaterBlock(feetBlock) || headSubmerged);

    if (inWater) {
      const ceilInfo = inspectUnderwaterCeiling(bot, pos);
      const escapePlan = ceilInfo.overheadCeiling
        ? findUnderwaterAirEscape(bot, pos, bot.entity.yaw, {
            maxRadius: CONFIG.hostSpec.underwaterEscapeRadius,
            maxVisited: CONFIG.hostSpec.underwaterEscapeVisited,
          })
        : null;
      const needDive = Boolean(escapePlan && escapePlan.found && escapePlan.needDive);
      const needRise = Boolean(escapePlan && escapePlan.found && escapePlan.needRise && !ceilInfo.immediateCeiling);
      const shouldJump = needDive ? false : ceilInfo.overheadCeiling ? needRise : true;

      clearActivePath();
      bot.setControlState('sneak', false);
      bot.setControlState('sprint', false);
      bot.setControlState('back', false);
      bot.setControlState('left', false);
      bot.setControlState('right', false);
      bot.setControlState('jump', shouldJump);
      bot.setControlState('forward', true);
      targetYaw =
        escapePlan && escapePlan.found
          ? escapePlan.targetYaw
          : findBestShoreDirection(bot, pos, bot.entity.yaw, {
              scanDist: CONFIG.hostSpec.shoreScanRadius,
              maxEscapeRadius: CONFIG.hostSpec.underwaterEscapeRadius,
              maxEscapeVisited: CONFIG.hostSpec.underwaterEscapeVisited,
            });
      targetPitch = needDive
        ? -0.38
        : ceilInfo.overheadCeiling
          ? needRise
            ? 0.28
            : 0.0
          : headSubmerged
            ? 0.34
            : 0.06;
      return;
    }

    // 1.1. Ưu tiên thực thi lệnh tường minh từ người dùng (bao gồm !stop đứng yên nhận đồ và !danh PvP)
    if (commandEngine.isBusy()) {
      const activeCmd = commandEngine.getPublicState();
      const emergencyOnly = activeCmd?.type !== 'pvp' && activeCmd?.type !== 'bodyguard';
      if (survivalController.tick({ emergencyOnly })) {
        return;
      }
      commandEngine.tick(pos, now);
      return;
    }

    // 1.15. Nếu chủ/người chơi đang đứng gần và vừa ném vật phẩm trong tầm 4.2 block (chưa kịp gõ !stop), chủ động bước lại nhặt!
    // QUAN TRỌNG: Bỏ qua hoàn toàn trong 9 giây sau khi bot vừa dùng !vutdo / giao đồ để KHÔNG BAO GIỜ tự nhặt lại đồ mình vừa vứt!
    if (!survivalController.hasNearbyThreat() && !commandEngine.isSuppressingItemPickup(now)) {
      const giftedDrop = findDroppedItemNearPlayer(pos);
      if (giftedDrop && giftedDrop.position) {
        const dropYaw = Math.atan2(-(giftedDrop.position.x - pos.x), -(giftedDrop.position.z - pos.z));
        const stepCheck = isDirectionSafeStep(bot, pos, dropYaw, 0.75, false);
        if (stepCheck.safe) {
          targetYaw = dropYaw;
          targetPitch = 0.25;
          bot.setControlState('sprint', false);
          bot.setControlState('back', false);
          bot.setControlState('left', false);
          bot.setControlState('right', false);
          bot.setControlState('forward', true);
          if (stepCheck.needJump) triggerShortJump();
          return;
        }
      }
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
          const caps = pathExecutor.getMovementCapabilities();
          const escPlan = findPath3D(bot, pos, homePos, {
            escapeMode: true,
            avoidCaves: false,
            maxNodes: CONFIG.hostSpec.escapeMaxNodes,
            maxMs: CONFIG.hostSpec.escapeMaxMs,
            maxRange: CONFIG.hostSpec.escapeMaxRange,
            smoothLookAhead: CONFIG.hostSpec.smoothLookAhead,
            allowActions: true,
            allowMlgDrop: false,
            hasBlocks: caps.hasBlocks,
            hasPickaxe: caps.hasPickaxe,
            toolCaps: caps,
            isCoordBlocked: pathExecutor.isCoordBlocked,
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

    // 1.5. Bộ điều phối sinh tồn: tự ăn khi đói, PvP phản công quái (luôn ưu tiên cao hơn đi mở rương spawn!)
    const stableSpawnFood = CONFIG.enableSpawnChest && spawnChestRefiller.hasStableSpawnFood();
    if (survivalController.tick({ emergencyOnly: false, selfDefenseOnly: stableSpawnFood })) {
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
        const backSafe = isDirectionSafeStep(bot, pos, backYaw, 0.85, false).safe;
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
        unstuckUntil = now + 320;
        if (goal) {
          goalEngine.markGoalUnreachable(goal, now);
          goal = null;
        }
        bot.setControlState('forward', false);
        bot.setControlState('sprint', false);
        if (bot.entity.onGround) {
          triggerShortJump(240);
        }
        return;
      } else {
        consecutiveStuckCount = 0;
      }
    }

    // 6. Thực thi hành trình tới mục tiêu hiện tại bằng Micro-A* 3D tốc độ cao + bắc cầu ngắn / đặt bậc đệm
    if (goal && goal.targetPos) {
      // Bám theo tọa độ thật của người chơi / động vật khi chúng di chuyển (không đi tới chỗ trống cũ!)
      if (
        (goal.type === 'visit_player' || goal.type === 'observe_entity') &&
        goal.entityId !== null &&
        bot.entities?.[goal.entityId]?.position
      ) {
        const ePos = bot.entities[goal.entityId].position;
        const distEnt = Math.hypot(ePos.x - pos.x, ePos.z - pos.z);
        const stopAt = goal.type === 'visit_player' ? 5.2 : 3.8;
        if (distEnt <= stopAt && Math.abs(ePos.y - pos.y) <= 3.5) {
          clearActivePath();
          goalEngine.beginInspection(pos, now);
          return;
        }
        // Cập nhật điểm đến mới nếu thực thể đã bước đi xa hơn 2 block khỏi target cũ
        if (Math.hypot(ePos.x - goal.targetPos.x, ePos.z - goal.targetPos.z) > 2.0) {
          goal.targetPos = { x: ePos.x, y: ePos.y, z: ePos.z };
          goal.focusPos = { x: ePos.x, y: ePos.y + 1.45, z: ePos.z };
          clearActivePath();
          lastPathPlanAt = 0;
        }
      }

      const distGoal = Math.hypot(goal.targetPos.x - pos.x, goal.targetPos.z - pos.z);
      const dyGoal = Math.abs(goal.targetPos.y - pos.y);
      if (distGoal <= 1.5 && dyGoal <= 1.6) {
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
        const status = followActivePathTick(pos, now, { requireOpenSky: false, allowSprint: true });
        if (status === 'following') return;
        if (status === 'arrived') {
          goalEngine.beginInspection(pos, now);
          return;
        }
      }

      if (now - lastPathPlanAt >= 420) {
        lastPathPlanAt = now;
        const plan = findPath3D(bot, pos, goal.targetPos, {
          avoidCaves: false,
          maxNodes: CONFIG.hostSpec.goalMaxNodes,
          maxMs: CONFIG.hostSpec.goalMaxMs,
          maxRange: CONFIG.hostSpec.goalMaxRange,
          smoothLookAhead: CONFIG.hostSpec.smoothLookAhead,
          goalRadius: 1.5,
          humanJitter: true,
          visitedPenaltyFn: (x, z) =>
            countRecentVisits(x, z) * 0.55 + areaSensor.getZonePenalty(x, z, now) * 0.45,
        });
        if (plan.waypoints.length > 0) {
          activePath = plan.waypoints;
          pathIndex = 0;
          pathMode = 'goal';
          waypointStartedAt = now;
          const st = followActivePathTick(pos, now, { requireOpenSky: false, allowSprint: true });
          if (st === 'following') return;
        } else {
          // Không tìm thấy đường tới mục tiêu này -> thử xem có khe/vách đặt khối qua được không, nếu không khóa mục tiêu 60s để chọn điểm khác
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
          goalEngine.markGoalUnreachable(goal, now);
          lastPathPlanAt = 0;
        }
      }
    }

    // 7. Dự phòng nếu xung quanh không có điểm mốc/đồi phù hợp: chọn điểm thoáng mặt đất rồi tìm đường A* 3D
    if (now - lastPathPlanAt >= 500) {
      lastPathPlanAt = now;
      const wpTarget = pickSmartSurfaceWaypoint(bot, pos, homePos, orbitSign, countRecentVisits);
      if (wpTarget) {
        const plan = findPath3D(bot, pos, wpTarget, {
          avoidCaves: false,
          maxNodes: CONFIG.hostSpec.wanderMaxNodes,
          maxMs: CONFIG.hostSpec.wanderMaxMs,
          maxRange: CONFIG.hostSpec.wanderMaxRange,
          smoothLookAhead: CONFIG.hostSpec.smoothLookAhead,
          goalRadius: 1.5,
          humanJitter: true,
          visitedPenaltyFn: (x, z) =>
            countRecentVisits(x, z) * 0.65 + areaSensor.getZonePenalty(x, z, now) * 0.45,
        });
        if (plan.waypoints.length > 0) {
          activePath = plan.waypoints;
          pathIndex = 0;
          pathMode = 'goal';
          waypointStartedAt = now;
          const st = followActivePathTick(pos, now, { requireOpenSky: false, allowSprint: true });
          if (st === 'following') return;
        }
      }
    }

    // 8. Khi chưa lập được đường A* 3D: KHÔNG đi thẳng vô định; chỉ giữ an toàn, quay tìm hướng mới hoặc thoát hố kín 360 độ
    const forwardBest = findBestDirection3D(pos, bot.entity.yaw, false);
    if (!forwardBest || !forwardBest.walkable) {
      bot.setControlState('forward', false);
      bot.setControlState('sprint', false);
      const escapeBest = findBestDirection3D(pos, bot.entity.yaw, true);
      if (escapeBest && escapeBest.walkable) {
        targetYaw = escapeBest.yaw;
      } else if (!survivalController.isHandUtilityBusy()) {
        void survivalController.tryEscapeBoxTrap(now, { inPvp: false, forceWhenStuck: true });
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

    bot.setControlState('forward', false);
    bot.setControlState('sprint', false);
    if (forwardBest.firstStepKind === 'step_up' && bot.entity.onGround) {
      const yawError = Math.abs(normalizeAngle(targetYaw - bot.entity.yaw));
      if (yawError <= 0.75) {
        bot.setControlState('sneak', false);
        bot.setControlState('forward', true);
        triggerShortJump(260);
      }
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
    'stray',
    'bogged',
    'spider',
    'cave_spider',
    'enderman',
    'witch',
    'pillager',
    'vindicator',
    'evoker',
    'illusioner',
    'vex',
    'ravager',
    'warden',
    'wither_skeleton',
    'piglin_brute',
    'zoglin',
    'slime',
    'magma_cube',
    'phantom',
    'drowned',
    'blaze',
    'breeze',
    'guardian',
    'elder_guardian',
    'ghast',
    'shulker',
  ]);
  const MAP_GRID_RADIUS = CONFIG.hostSpec.mapGridRadius;
  let cachedGridStr = '';
  let cachedGridX = null;
  let cachedGridY = null;
  let cachedGridZ = null;
  let cachedGridAt = 0;

  function sampleTerrainGrid2D(pos, now) {
    const cx = Math.floor(pos.x);
    const cy = Math.floor(pos.y + 0.15);
    const cz = Math.floor(pos.z);
    const idleCacheMs =
      CONFIG.engineMode === 'mineflayer_lean'
        ? Math.max(CONFIG.hostSpec.mapCacheMs, 10000)
        : CONFIG.hostSpec.mapCacheMs;

    if (
      cachedGridStr &&
      cachedGridX === cx &&
      cachedGridY === cy &&
      cachedGridZ === cz &&
      now - cachedGridAt < idleCacheMs
    ) {
      return { cx: cachedGridX, cz: cachedGridZ, radius: MAP_GRID_RADIUS, cells: cachedGridStr };
    }

    const r = MAP_GRID_RADIUS;
    const chars = [];
    for (let dz = -r; dz <= r; dz++) {
      for (let dx = -r; dx <= r; dx++) {
        const wx = cx + dx;
        const wz = cz + dz;
        const feet = getBlockFast(bot, wx, cy, wz);
        const head = getBlockFast(bot, wx, cy + 1, wz);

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
    cachedGridY = cy;
    cachedGridZ = cz;
    cachedGridAt = now;
    return { cx, cz, radius: r, cells: cachedGridStr };
  }

  let lastCombatMapEmitAt = 0;

  function emitMapSnapshot2D() {
    if (!alive || shuttingDown || !bot.entity || !bot.entity.position) return;

    // PHÂN BỔ CPU/RAM: Trong giao tranh PvP khẩn cấp, giảm tần suất quét bản đồ 2D xuống 15s/lần
    // để tiết kiệm hàng trăm lệnh blockAt/giây trên máy chủ CPU yếu (Render Free 0.1 vCPU)!
    const nowCheck = Date.now();
    if (survivalController && survivalController.isCombatUrgent() && nowCheck - lastCombatMapEmitAt < 15000) {
      return;
    }
    lastCombatMapEmitAt = nowCheck;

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
      const compactEntities = entities.slice(0, CONFIG.hostSpec.mapEntitiesMax).map(({ kind, name, x, y, z }) => ({
        kind,
        name,
        x,
        y,
        z,
      }));

      const cmdGoal = commandEngine.getActiveGoalForMap();
      const goalObj = goalEngine.getActiveGoal();
      const goalPayload = cmdGoal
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

      const cmdPath = commandEngine.getActivePathForMap();
      const pathPayload = cmdPath.length > 0 ? cmdPath : [];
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

  let modTelemetryInterval = null;
  let modSpawnSyncTimer = null;
  let lastModStateFingerprint = '';
  let lastModStateSentAt = 0;

  function emitModStateTelemetry(force = false) {
    try {
      const snap = commandEngine.getModTelemetrySnapshot();
      const now = Date.now();
      const fp = `${snap.alive}|${snap.hp}|${snap.food}|${snap.totemCount}|${snap.pvpMode}|${snap.pvpStyle}|${snap.bodyguardTarget || ''}|${snap.activeTask?.summary || ''}|${snap.x !== null ? Math.round(snap.x) : ''},${snap.y !== null ? Math.round(snap.y) : ''},${snap.z !== null ? Math.round(snap.z) : ''}|${snap.heldItem || ''}|${snap.owners.join(',')}`;
      if (!force && fp === lastModStateFingerprint && now - lastModStateSentAt < 4500) {
        return;
      }
      lastModStateFingerprint = fp;
      lastModStateSentAt = now;
      process.stdout.write(`${MOD_STATE_PREFIX}${JSON.stringify(snap)}\n`);
    } catch {
      // ignore mod telemetry error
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
    pathExecutor.reset();
    goalEngine.reset();
    areaSensor.reset();
    cachedGridStr = '';
    cachedGridX = null;
    cachedGridY = null;
    cachedGridZ = null;

    phase = 'walk';
    // Nhịp lặp theo hồ sơ máy chủ (Render siêu nhẹ, AI Studio cân bằng mượt, Standard/VPS tối đa)
    const {
      wanderMs,
      lookMs,
      combatMs,
      mapMs,
      modTelemetryMs,
      mapInitDelayMs,
    } = CONFIG.hostSpec;

    wanderInterval = setInterval(tickWanderSensor, wanderMs);
    lookInterval = setInterval(tickSmoothLook, lookMs);
    combatFastInterval = setInterval(tickCombatFast, combatMs);

    if (CONFIG.enableAttack) {
      scheduleNextAttack();
    }

    // Phát bản đồ 2D (trì hoãn nhẹ sau spawn trên Render/AI Studio để tránh nghẽn CPU khi tải chunk đầu)
    if (mapInitDelayMs > 0) {
      if (mapInitTimeout) clearTimeout(mapInitTimeout);
      mapInitTimeout = setTimeout(() => {
        mapInitTimeout = null;
        if (alive && !shuttingDown) {
          emitMapSnapshot2D();
        }
      }, mapInitDelayMs);
    } else {
      emitMapSnapshot2D();
    }
    mapTelemetryInterval = setInterval(emitMapSnapshot2D, mapMs);

    // Hoãn nhẹ snapshot trạng thái sau spawn để tránh nghẽn CPU ngay tick đầu
    if (modSpawnSyncTimer) clearTimeout(modSpawnSyncTimer);
    modSpawnSyncTimer = setTimeout(() => {
      modSpawnSyncTimer = null;
      if (alive && !shuttingDown) {
        emitModStateTelemetry(true);
        commandEngine.notifyModOwnersOnSpawn();
      }
    }, 2200);
    modTelemetryInterval = setInterval(() => emitModStateTelemetry(false), modTelemetryMs);

    // Tự kiểm tra mặc giáp & trang bị tốt nhất ngay sau khi spawn
    scheduleArmorAutoEquip(1800);
  }

  const onChunkColumnLoad = (point) => {
    if (!physicsPausedForChunk || !bot.entity?.position) return;
    const bx = Math.floor(bot.entity.position.x) >> 4;
    const bz = Math.floor(bot.entity.position.z) >> 4;
    const cx = point ? Math.floor(point.x) >> 4 : bx;
    const cz = point ? Math.floor(point.z) >> 4 : bz;
    if (cx === bx && cz === bz) {
      physicsPausedForChunk = false;
      bot.physicsEnabled = true;
      airborneStuckSince = 0;
      log('PHYSICS', `chunkColumnLoad (${cx},${cz}) hoàn tất — khôi phục vật lý bot.`);
    }
  };

  const onForcedMove = () => {
    clearActivePath();
    commandEngine.clearCmdPath?.(true);
    for (const key of ['forward', 'back', 'left', 'right', 'sprint', 'jump']) {
      try {
        bot.setControlState(key, false);
      } catch {
        // ignore
      }
    }
    try {
      if (bot.entity?.velocity && typeof bot.entity.velocity.set === 'function') {
        bot.entity.velocity.set(0, 0, 0);
      }
    } catch {
      // ignore
    }
    physicsPausedForChunk = false;
    bot.physicsEnabled = true;
    airborneStuckSince = 0;
    stationarySince = 0;
    lastObservedPos = bot.entity?.position
      ? { x: bot.entity.position.x, y: bot.entity.position.y, z: bot.entity.position.z }
      : null;
    const now = Date.now();
    if (now - lastForcedMoveLogAt >= 4000) {
      lastForcedMoveLogAt = now;
      const p = bot.entity?.position;
      const posStr = p ? `(${p.x.toFixed(1)},${p.y.toFixed(1)},${p.z.toFixed(1)})` : 'unknown';
      log('PHYSICS', `forcedMove / đồng bộ vị trí từ server tại ${posStr} — đã reset đường đi và vận tốc.`);
    }
  };

  bot.on('chunkColumnLoad', onChunkColumnLoad);
  bot.on('forcedMove', onForcedMove);

  bot.on('spawn', () => {
    alive = true;
    physicsPausedForChunk = false;
    bot.physicsEnabled = true;
    airborneStuckSince = 0;
    stationarySince = 0;
    lastObservedPos = bot.entity?.position
      ? { x: bot.entity.position.x, y: bot.entity.position.y, z: bot.entity.position.z }
      : null;
    humanizer.onSpawn();
    startSessionCountdownIfNeeded();
    log(
      'BOT',
      `Đã vào game với tên "${bot.username}" tại (${Math.floor(bot.entity.position.x)}, ${Math.floor(bot.entity.position.y)}, ${Math.floor(bot.entity.position.z)}).`
    );
    startBehaviors();
  });

  bot.on('death', () => {
    alive = false;
    physicsPausedForChunk = false;
    bot.physicsEnabled = true;
    commandEngine.resetOnDeath();
    emitModStateTelemetry(true);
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
    physicsPausedForChunk = false;
    try {
      bot.physicsEnabled = true;
    } catch {
      // ignore
    }
    try {
      bot.removeListener('chunkColumnLoad', onChunkColumnLoad);
      bot.removeListener('forcedMove', onForcedMove);
    } catch {
      // ignore
    }
    activeCommandDispatcher = null;
    activeModStateEmitter = null;
    activeModStateGetter = null;
    if (gearEquipTimer) {
      clearTimeout(gearEquipTimer);
      gearEquipTimer = null;
    }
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
function isVersion121Plus(ver) {
  return /^1\.(?:2[1-9]|[3-9]\d)(?:\.\d+)?$/.test(String(ver || '').trim());
}

async function runBotSession(username, connectVersion = CONFIG.version) {
  // Singleton guard: tuyệt đối không cho phép 2 phiên mineflayer cùng mở socket
  if (sessionInProgress) {
    log('SINGLETON', 'Đã có một phiên kết nối đang hoạt động — bỏ qua lệnh mở chồng phiên thứ hai.');
    return {
      reason: 'singleton_busy',
      durationMs: 0,
      spawnedOnce: false,
      loginTimedOut: false,
      duplicateLogin: false,
      lastSocketErrorCode: null,
      lastKeepAliveAgoMs: null,
      versionUsed: connectVersion,
    };
  }

  sessionInProgress = true;

  try {
    if (activeBot) {
      log('SINGLETON', 'Đang đóng sạch phiên bot cũ trước khi tạo phiên mới...');
      await teardownBotInstance(activeBot, 'Replacing previous session');
    }
    const existingForName = botInstanceRegistry.get(username);
    if (existingForName && existingForName.instance) {
      log('SINGLETON', `Phát hiện zombie instance cho "${username}" — đóng sạch trước khi kết nối mới.`);
      if (typeof existingForName.destroyFn === 'function') {
        try { await existingForName.destroyFn('zombie_replaced'); } catch { /* ignore */ }
      } else {
        try { await teardownBotInstance(existingForName.instance, 'zombie_replaced'); } catch { /* ignore */ }
      }
      botInstanceRegistry.release(username, existingForName.instance);
    }

    const sinceCloseMs = lastSocketClosedAt > 0 ? Date.now() - lastSocketClosedAt : MIN_RECONNECT_GAP_MS;
    if (sinceCloseMs < MIN_RECONNECT_GAP_MS) {
      const waitMs = MIN_RECONNECT_GAP_MS - sinceCloseMs;
      log('SINGLETON', `Chờ ${(waitMs / 1000).toFixed(1)}s để socket cũ đóng hẳn trước khi đăng nhập lại...`);
      await sleep(waitMs);
    }

    if (shuttingDown || fatalExit) {
      return {
        reason: 'shutdown',
        durationMs: 0,
        spawnedOnce: false,
        loginTimedOut: false,
        duplicateLogin: false,
        lastSocketErrorCode: null,
        lastKeepAliveAgoMs: null,
        versionUsed: connectVersion,
      };
    }

    return await new Promise((resolve) => {
      log(
        'CONNECT',
        `Đang kết nối tới ${CONFIG.host}:${CONFIG.port} (v${connectVersion}) với tên "${username}" [Hồ sơ: ${CONFIG.hostSpec.label}, view ${CONFIG.hostSpec.viewDistanceRange}, chunk/tick ≤${CONFIG.hostSpec.chunkBatchMax}]...`
      );

      const sessionProfile = createVanillaSessionProfile({
        hostProfile: CONFIG.hostProfile,
        chunkBatchMax: CONFIG.hostSpec.chunkBatchMax,
      });
      const sessionStartedAt = Date.now();
      let spawnedOnce = false;
      let loginTimedOut = false;
      let duplicateLogin = false;
      let floatingKick = false;
      let lastKickReason = '';
      let lastKeepAliveAt = 0;
      let lastKeepAliveSentAt = 0;
      let lastKeepAliveGapMs = 0;
      let lastKeepAliveReplyLagMs = 0;
      let keepAliveRxCount = 0;
      let keepAliveTxCount = 0;
      let lastKeepAliveSummaryAt = 0;
      let lastSocketErrorCode = null;
      let loginWatchdogTimer = null;

      // Giám sát độ trễ event-loop bằng timer 100ms (đo độ lệch thực tế, cảnh báo mỗi khi lag > 250ms)
      const lagMonitor = createEventLoopLagMonitor({
        intervalMs: 100,
        warnThresholdMs: 250,
        logCooldownMs: 1000,
        onLag: ({ lagMs, maxLagMs, spikeCount, uptimeMs }) => {
          const now = Date.now();
          const kaRxAge = lastKeepAliveAt > 0 ? `${now - lastKeepAliveAt}ms` : 'none';
          const kaTxAge = lastKeepAliveSentAt > 0 ? `${now - lastKeepAliveSentAt}ms` : 'none';
          const pos = bot.entity?.position;
          const posText = pos ? `(${pos.x.toFixed(1)},${pos.y.toFixed(1)},${pos.z.toFixed(1)})` : 'chưa spawn';
          log(
            'DIAG',
            `eventLoopLagMs=${lagMs}ms (max=${maxLagMs}ms, spikes>250ms=${spikeCount}) | uptimeMs=${uptimeMs} | lastKeepAliveMs=${kaRxAge} | lastKeepAliveSentMs=${kaTxAge} | pos=${posText} onGround=${Boolean(bot.entity?.onGround)}`
          );
        },
      });

      const bot = mineflayer.createBot({
        host: CONFIG.host,
        port: CONFIG.port,
        username,
        version: connectVersion,
        auth: 'offline',
        keepAlive: true,
        ...sessionProfile.toCreateBotOptions(),
        plugins: CONFIG.engineMode === 'mineflayer_lean' ? LEAN_DISABLED_PLUGINS : {},
        respawn: false,
        // Nới ngưỡng timeout trên Render / AI Studio để không tự ngắt khi tải chunk nặng
        checkTimeoutInterval: CONFIG.hostSpec.checkTimeoutInterval,
      });

      // Gắn lớp chuẩn hóa gói tin Vanilla ngay trước bắt tay Configuration/Play để không lọt gói tin đặc trưng của Mineflayer
      const protocolStealth = attachProtocolStealth(bot, sessionProfile, { log });
      bot._protocolStealth = protocolStealth;

      // Chặn lỗi vật lý nghiêm trọng của prismarine-physics (mọi bản 1.19–1.21):
      // depth_strider bị gán cứng gia tốc 0.7 thay vì playerSpeed 0.1 -> vọt 8–14.5 block/s (tới 98 block/s nếu kèm Dolphin's Grace).
      let loggedDepthStriderFix = false;
      let waterDiagCount = 0;
      let lastWaterDiagAt = 0;
      const attachVanillaWaterPhysicsPatch = () => {
        if (!bot?.physics || typeof bot.physics.simulatePlayer !== 'function') return false;
        if (bot._vanillaWaterPhysicsPatched) return true;
        bot._vanillaWaterPhysicsPatched = true;
        const origSimulatePlayer = bot.physics.simulatePlayer.bind(bot.physics);
        bot.physics.simulatePlayer = (entity, world) => {
          const rawDepthStrider = Number(entity?.depthStrider) || 0;
          const prevX = entity?.pos?.x;
          const prevZ = entity?.pos?.z;
          const prevVx = Number(entity?.vel?.x) || 0;
          const prevVz = Number(entity?.vel?.z) || 0;
          let result;
          if (rawDepthStrider > 0) {
            entity.depthStrider = 0;
            try {
              result = origSimulatePlayer(entity, world);
              if (!loggedDepthStriderFix && result?.isInWater && !result?.isInLava) {
                loggedDepthStriderFix = true;
                log(
                  'PHYSICS',
                  `Đã chặn lỗi tăng tốc nước của thư viện vật lý (Depth Strider ${Math.min(3, rawDepthStrider)}) — giữ tốc độ bơi chuẩn.`
                );
              }
            } finally {
              entity.depthStrider = rawDepthStrider;
            }
          } else {
            result = origSimulatePlayer(entity, world);
          }
          if (
            waterDiagCount < 3 &&
            result?.isInWater &&
            !result?.isInLava &&
            Number.isFinite(prevX) &&
            Number.isFinite(prevZ) &&
            Math.hypot(prevVx, prevVz) < 0.25
          ) {
            const hz = Math.hypot(Number(result.vel?.x) || 0, Number(result.vel?.z) || 0);
            const now = Date.now();
            if (hz > 0.24 && now - lastWaterDiagAt >= 10000) {
              waterDiagCount += 1;
              lastWaterDiagAt = now;
              log(
                'PHYSICS',
                `Cảnh báo tốc độ nước cao: ${(hz * 20).toFixed(2)} b/s | DS=${rawDepthStrider} | DG=${Number(entity?.dolphinsGrace) || 0} | onGround=${Boolean(result.onGround)} | vy=${(Number(result.vel?.y) || 0).toFixed(3)}`
              );
            }
          }
          return result;
        };
        return true;
      };
      attachVanillaWaterPhysicsPatch();
      bot.once('inject_allowed', attachVanillaWaterPhysicsPatch);
      bot.once('spawn', attachVanillaWaterPhysicsPatch);

      // Chế độ an toàn (mineflayer_lean): gắn bộ lọc Zero-Decode tầng byte thô + bỏ nạp ánh sáng nhúng trong map_chunk
      const zeroDecodeFilter =
        CONFIG.engineMode === 'mineflayer_lean' && bot._client
          ? attachZeroDecodeFilter(bot._client, connectVersion, 'safe', { log })
          : null;
      if (CONFIG.engineMode === 'mineflayer_lean' && bot._client && typeof bot._client.prependListener === 'function') {
        bot._client.prependListener('map_chunk', (packet) => {
          if (packet) {
            packet.skyLight = undefined;
            packet.blockLight = undefined;
          }
        });
      }
      const sessionCpuStart = typeof process.cpuUsage === 'function' ? process.cpuUsage() : null;
      const sessionWallHr = typeof process.hrtime?.bigint === 'function' ? process.hrtime.bigint() : null;
      const emitZeroDecodeStats = () => {
        if (zeroDecodeFilter) {
          const s = zeroDecodeFilter.getStats();
          log(
            'ZERODECODE',
            `${CONFIG.engineMode}:${s.mode} cpu=${s.cpuPct}% rss=${s.rssMb}M heap=${s.heapUsedMb}M drop=${s.packetsDropped}/${s.packetsSeen}(${s.dropPct}%) ${(s.bytesDropped / 1024).toFixed(1)}KB(${s.byteDropPct}%)`
          );
          return;
        }
        const mem = process.memoryUsage();
        let cpuPct = 0;
        if (sessionCpuStart && sessionWallHr && typeof process.cpuUsage === 'function') {
          const used = process.cpuUsage(sessionCpuStart);
          const elapsedUs = Number(process.hrtime.bigint() - sessionWallHr) / 1000;
          if (elapsedUs > 0) cpuPct = Math.round(((used.user + used.system) / elapsedUs) * 1000) / 10;
        }
        const rssMb = Math.round((mem.rss / 1048576) * 10) / 10;
        const heapMb = Math.round((mem.heapUsed / 1048576) * 10) / 10;
        log('ZERODECODE', `${CONFIG.engineMode}:none cpu=${cpuPct}% rss=${rssMb}M heap=${heapMb}M drop=0/0(0%) 0.0KB(0%)`);
      };
      globalThis.__emitBotBenchStats = emitZeroDecodeStats;
      const zeroDecodeStatsInterval = setInterval(emitZeroDecodeStats, 15000);
      if (CONFIG.engineMode === 'mineflayer_lean') {
        log('ENGINE', `Chế độ An toàn (Mineflayer gọn): đã tắt ${Object.keys(LEAN_DISABLED_PLUGINS).length} plugin thừa.`);
      } else {
        log('ENGINE', 'Chế độ Gốc (Mineflayer đầy đủ 41 plugin, dùng để so sánh CPU/RAM).');
      }

      // Tối ưu hóa TCP độ trễ thấp & giữ kết nối NAT không bị cắt khi yên lặng
      const keepAliveDelayMs = CONFIG.hostSpec.keepAliveDelayMs;
      const tuneSocketLowLatency = (sock) => {
        if (!sock) return;
        try {
          if (typeof sock.setNoDelay === 'function') sock.setNoDelay(true);
          if (typeof sock.setKeepAlive === 'function') sock.setKeepAlive(true, keepAliveDelayMs);
        } catch {
          // ignore
        }
      };
      const origClientWrite = bot._client && typeof bot._client.write === 'function'
        ? bot._client.write.bind(bot._client)
        : null;
      if (bot._client) {
        tuneSocketLowLatency(bot._client.socket);
        bot._client.on('connect', () => {
          tuneSocketLowLatency(bot._client?.socket);
        });
        bot._client.on('keep_alive', (packet) => {
          const now = Date.now();
          keepAliveRxCount += 1;
          const prevRx = lastKeepAliveAt;
          lastKeepAliveAt = now;
          lastKeepAliveGapMs = prevRx > 0 ? Math.max(0, now - prevRx) : 0;
          const kaId = packet && packet.keepAliveId !== undefined ? String(packet.keepAliveId) : 'n/a';
          const uptimeMs = Math.max(0, now - sessionStartedAt);
          if (keepAliveRxCount <= 3 || lastKeepAliveGapMs >= 12000 || now - lastKeepAliveSummaryAt >= 60000) {
            lastKeepAliveSummaryAt = now;
            log(
              'KEEPALIVE',
              `RX #${keepAliveRxCount} id=${kaId} ts=${now} gapMs=${lastKeepAliveGapMs} uptimeMs=${uptimeMs}`
            );
          }
        });
        if (origClientWrite) {
          bot._client.write = (name, params) => {
            if (name === 'keep_alive') {
              const now = Date.now();
              keepAliveTxCount += 1;
              lastKeepAliveSentAt = now;
              lastKeepAliveReplyLagMs = lastKeepAliveAt > 0 ? Math.max(0, now - lastKeepAliveAt) : 0;
              const kaId = params && params.keepAliveId !== undefined ? String(params.keepAliveId) : 'n/a';
              if (keepAliveTxCount <= 3 || lastKeepAliveReplyLagMs >= 250) {
                log(
                  'KEEPALIVE',
                  `TX #${keepAliveTxCount} id=${kaId} ts=${now} replyLagMs=${lastKeepAliveReplyLagMs} uptimeMs=${Math.max(0, now - sessionStartedAt)}`
                );
              }
            }
            return origClientWrite(name, params);
          };
        }
      }

      // Chặn kẹt pha Login/Configuration (ví dụ Paper 1.21.4 timeout ở GameProfile ~15–22s)
      loginWatchdogTimer = setTimeout(() => {
        if (spawnedOnce || resolved) return;
        loginTimedOut = true;
        log('WARN', `Quá 22s chưa hoàn tất đăng nhập (v${connectVersion}, pha Login/Configuration). Đang đóng socket cũ để tránh treo GameProfile...`);
        finishSession('login_timeout');
      }, 22000);

      bot.once('spawn', () => {
        spawnedOnce = true;
        if (loginWatchdogTimer) {
          clearTimeout(loginWatchdogTimer);
          loginWatchdogTimer = null;
        }
      });

      // Chống zombie socket: đảm bảo chỉ có duy nhất 1 instance mineflayer cho mỗi botName
      void botInstanceRegistry.acquire(username, bot, async (reasonTag) => {
        await teardownBotInstance(bot, reasonTag || 'zombie_replaced');
      });
      activeBot = bot;
      const cleanupBehaviors = attachSmartBehaviors(bot);
      let handledKick = false;
      let resolved = false;

      function finishSession(reason) {
        if (resolved) return;
        resolved = true;
        if (loginWatchdogTimer) {
          clearTimeout(loginWatchdogTimer);
          loginWatchdogTimer = null;
        }
        const lagStats = lagMonitor.getStats();
        lagMonitor.stop();
        if (zeroDecodeStatsInterval) clearInterval(zeroDecodeStatsInterval);
        emitZeroDecodeStats();
        if (globalThis.__emitBotBenchStats === emitZeroDecodeStats) {
          globalThis.__emitBotBenchStats = null;
        }
        if (zeroDecodeFilter) {
          try { zeroDecodeFilter.detach(); } catch { /* ignore */ }
        }
        cleanupBehaviors();
        protocolStealth.cleanup();
        const now = Date.now();
        const durationMs = Math.max(0, now - sessionStartedAt);
        const lastKaRxMs = lastKeepAliveAt > 0 ? Math.max(0, now - lastKeepAliveAt) : null;
        const lastKaTxMs = lastKeepAliveSentAt > 0 ? Math.max(0, now - lastKeepAliveSentAt) : null;
        log(
          'DIAG',
          `Kết thúc phiên | uptimeMs=${durationMs} | spawned=${spawnedOnce} | lag_max=${lagStats.maxLagMs}ms (spikes>250ms=${lagStats.spikeCount}) | ka_rx=${keepAliveRxCount} lastKeepAliveMs=${lastKaRxMs ?? 'none'} | ka_tx=${keepAliveTxCount} lastKeepAliveSentMs=${lastKaTxMs ?? 'none'} replyLagMax=${lastKeepAliveReplyLagMs}ms | lý do: ${lastKickReason || reason || 'end'}`
        );
        botInstanceRegistry.release(username, bot);
        teardownBotInstance(bot, reason || 'end').finally(() => {
          resolve({
            reason,
            lastKickReason,
            durationMs,
            spawnedOnce,
            loginTimedOut,
            duplicateLogin,
            floatingKick,
            maxEventLoopLagMs: lagStats.maxLagMs,
            lagSpikeCount: lagStats.spikeCount,
            keepAliveRxCount,
            keepAliveTxCount,
            lastKeepAliveReplyLagMs,
            lastSocketErrorCode,
            lastKeepAliveAgoMs: lastKaRxMs,
            lastKeepAliveSentAgoMs: lastKaTxMs,
            versionUsed: connectVersion,
          });
        });
      }

      function handleKickReason(source, rawReason) {
        const decoded = extractText(rawReason) || 'Không rõ lý do';
        lastKickReason = decoded;
        const now = Date.now();
        const uptimeMs = Math.max(0, now - sessionStartedAt);
        const lastKaRxMs = lastKeepAliveAt > 0 ? Math.max(0, now - lastKeepAliveAt) : 'none';
        const lastKaTxMs = lastKeepAliveSentAt > 0 ? Math.max(0, now - lastKeepAliveSentAt) : 'none';
        try {
          bot.clearControlStates();
        } catch {
          // ignore
        }
        if (!handledKick) {
          handledKick = true;
          log(
            'KICK',
            `[${source}] uptimeMs=${uptimeMs} lastKeepAliveMs=${lastKaRxMs} lastKeepAliveSentMs=${lastKaTxMs} lý do: "${decoded}"`
          );
        }

        if (isFlyingKickReason(decoded)) {
          floatingKick = true;
        }

        if (isDuplicateLoginReason(decoded)) {
          duplicateLogin = true;
          fatalExit = true;
          log(
            'ANTI-LOOP',
            `Phát hiện trùng phiên đăng nhập ("${decoded}"). Dừng tự động kết nối lại để tránh vòng lặp tự đá chính mình!`
          );
          finishSession('duplicate_login');
          return;
        }

        if (containsBanKeyword(decoded)) {
          fatalExit = true;
          log('ANTI-BAN', `Phát hiện từ khóa cấm/khóa trong lý do kick ("${decoded}"). Thoát tiến trình ngay lập tức!`);
          finishSession('banned');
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
        if (err && typeof err.code === 'string') {
          lastSocketErrorCode = err.code;
        }
        const now = Date.now();
        const uptimeMs = Math.max(0, now - sessionStartedAt);
        const lastKaRxMs = lastKeepAliveAt > 0 ? Math.max(0, now - lastKeepAliveAt) : 'none';
        const lastKaTxMs = lastKeepAliveSentAt > 0 ? Math.max(0, now - lastKeepAliveSentAt) : 'none';
        log(
          'WARN',
          `Lỗi socket/bot | uptimeMs=${uptimeMs} | lastKeepAliveMs=${lastKaRxMs} | lastKeepAliveSentMs=${lastKaTxMs} | ${spawnedOnce ? 'đã spawn' : 'chưa spawn'}: ${err?.message || err}`
        );
      });

      bot.on('end', (reason) => {
        const now = Date.now();
        const uptimeMs = Math.max(0, now - sessionStartedAt);
        const lastKaRxMs = lastKeepAliveAt > 0 ? Math.max(0, now - lastKeepAliveAt) : 'none';
        const lastKaTxMs = lastKeepAliveSentAt > 0 ? Math.max(0, now - lastKeepAliveSentAt) : 'none';
        log(
          'DISCONNECT',
          `Đã rời máy chủ (${reason || 'end'}) | uptimeMs=${uptimeMs} | lastKeepAliveMs=${lastKaRxMs} | lastKeepAliveSentMs=${lastKaTxMs}.`
        );
        finishSession(reason || 'end');
      });
    });
  } finally {
    sessionInProgress = false;
  }
}

// =============================================================================
// 7. Vòng lặp chính: Dò server -> Vào game -> Backoff tăng dần / Fallback 1.20.4
// =============================================================================
async function main() {
  const picked = generateUniqueUsername(
    CONFIG.excludeUsernames,
    CONFIG.randomUsername ? null : sanitizeUsername(CONFIG.customUsername)
  );
  const sessionUsername = picked.username;
  if (picked.collidedWithExcluded) {
    log(
      'CONFIG',
      `Tên tùy chỉnh "${CONFIG.customUsername}" bị trùng với exclude_usernames — tự chuyển sang tên an toàn "${sessionUsername}".`
    );
  }

  let activeVersion = CONFIG.version;
  let fellBackTo1204 = false;
  let reconnectAttempt = 0;

  log(
    'CONFIG',
    `Host: ${CONFIG.host}:${CONFIG.port} | Version: ${activeVersion} | Thời gian: ${CONFIG.playMinutes} phút`
  );
  log(
    'CONFIG',
    `Hồ sơ máy chủ: ${CONFIG.hostProfile} (${CONFIG.hostSpec.label}) | CPU: ${CONFIG.hostSpec.cpuCount} | RAM: ${CONFIG.hostSpec.totalMemMb} MB | view: ${CONFIG.hostSpec.viewDistanceRange} | chunk/tick: ≤${CONFIG.hostSpec.chunkBatchMax} | A* lệnh: ${CONFIG.hostSpec.cmdMaxNodes} node/${CONFIG.hostSpec.cmdMaxMs}ms/r=${CONFIG.hostSpec.cmdMaxRange} (smooth ${CONFIG.hostSpec.smoothLookAhead}) | bản đồ: r=${CONFIG.hostSpec.mapGridRadius} (${CONFIG.hostSpec.mapMs}ms) | combat/look: ${CONFIG.hostSpec.combatMs}/${CONFIG.hostSpec.lookMs}ms`
  );
  log(
    'CONFIG',
    `Username: ${sessionUsername} (${CONFIG.randomUsername ? 'ngẫu nhiên' : 'tùy chỉnh'}) | Attack: ${CONFIG.enableAttack} (${CONFIG.minAttackSec}s-${CONFIG.maxAttackSec}s) | Wander3D+Escape: ${CONFIG.enableWander} | Zombie20x4x20: ${CONFIG.enableMobCombat} | Respawn: ${CONFIG.enableRespawn}`
  );

  let lastServerConfirmedOnlineAt = 0;
  let consecutiveQuickDrops = 0;

  while (!shuttingDown && !fatalExit) {
    if (getRemainingSessionMs() <= 5000) {
      log('SESSION', 'Đã hết thời gian phiên chơi. Kết thúc.');
      break;
    }

    // Bước 1: Dò server bằng mc.ping (bỏ qua ping lặp nếu vừa xác nhận server online trong 3 phút gần đây
    // và không bị ngắt liên tiếp >= 2 lần, tránh làm tường lửa server cắt kết nối vì mở 2 kết nối liền kề)
    const skipRedundantPing =
      lastServerConfirmedOnlineAt > 0 &&
      Date.now() - lastServerConfirmedOnlineAt < 180000 &&
      consecutiveQuickDrops < 2;

    if (!skipRedundantPing) {
      let serverReady = false;
      while (!serverReady && !shuttingDown && !fatalExit) {
        try {
          log('PING', `Đang kiểm tra trạng thái máy chủ ${CONFIG.host}:${CONFIG.port}...`);
          const pingRes = await pingServerOnce(CONFIG.host, CONFIG.port, activeVersion);
          const status = evaluateServerPing(pingRes);

          if (status.ready) {
            lastServerConfirmedOnlineAt = Date.now();
            log('PING', `Máy chủ đã trực tuyến (${status.players}) — MOTD: "${status.motd || 'OK'}".`);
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

      // Nghỉ 4.5–6.5 giây sau mc.ping để vượt ngưỡng connection-throttle (mặc định 4000ms của Paper/Spigot/Velocity)
      const postPingDelayMs = randomInt(4500, 6500);
      log('CONNECT', `Chờ ${(postPingDelayMs / 1000).toFixed(1)}s sau bước dò máy chủ để tránh bị giới hạn kết nối...`);
      await sleep(postPingDelayMs);
    }

    if (shuttingDown || fatalExit || getRemainingSessionMs() <= 5000) break;

    // Bước 2: Kết nối vào game (luôn đi qua singleton lock & cooldown đóng socket cũ)
    const outcome = await runBotSession(sessionUsername, activeVersion);

    if (outcome?.duplicateLogin) {
      log('ANTI-LOOP', 'Thoát tiến trình sạch sau khi bị trùng phiên đăng nhập — không tự reconnect để tránh lặp vô hạn.');
      gracefulShutdown(0, 'Duplicate login detected');
      return;
    }

    if (shuttingDown || fatalExit) break;

    if (getRemainingSessionMs() <= 5000) {
      log('SESSION', 'Đã hoàn thành thời gian treo máy.');
      break;
    }

    const isPreSpawnTimeout =
      outcome &&
      !outcome.spawnedOnce &&
      (outcome.loginTimedOut ||
        /timed\s*out|keepaliveerror|login_timeout/i.test(String(outcome.reason || '')));

    if (isPreSpawnTimeout && isVersion121Plus(activeVersion) && !fellBackTo1204) {
      fellBackTo1204 = true;
      const oldVer = activeVersion;
      activeVersion = '1.20.4';
      lastServerConfirmedOnlineAt = 0;
      log(
        'CONNECT',
        `Đăng nhập MC ${oldVer} bị timeout trước khi vào game (pha GameProfile/Configuration). Tự chuyển dự phòng sang MC 1.20.4 cho lần thử kế tiếp!`
      );
    }

    // Chỉ reset backoff khi bot thực sự ổn định >= 2 phút (tránh reset nhầm khi bị kick Timed out ở ~31–45s!)
    if (shouldResetBackoff(outcome)) {
      lastServerConfirmedOnlineAt = Date.now();
      consecutiveQuickDrops = 0;
      reconnectAttempt = 0;
    } else {
      reconnectAttempt += 1;
      if (outcome && outcome.durationMs < 60000) {
        consecutiveQuickDrops += 1;
      } else {
        consecutiveQuickDrops = 0;
      }
    }

    // Backoff tăng dần chuẩn: 15s -> 30s -> 60s -> 120s kèm jitter ngẫu nhiên 10–30%
    const backoff = computeReconnectDelaySec(reconnectAttempt, outcome);
    const reconnectSec = backoff.delaySec;

    if (
      reconnectAttempt >= 3 &&
      ((outcome?.maxEventLoopLagMs || 0) > 250 || (outcome?.durationMs >= 25000 && outcome?.durationMs <= 50000))
    ) {
      log(
        'DIAG',
        `Bot rụng liên tiếp ${reconnectAttempt} lần (uptimeMs=${outcome?.durationMs || 0}, lag_max=${outcome?.maxEventLoopLagMs || 0}ms, ka_rx=${outcome?.keepAliveRxCount ?? 0}, ka_tx=${outcome?.keepAliveTxCount ?? 0}). Kiểm tra giới hạn CPU AI Studio/Cloud Run khi idle HTTP hoặc giữ GET /api/mod/events.`
      );
    }

    log(
      'RECONNECT',
      `Mất kết nối (lần ${reconnectAttempt}, ${outcome?.lastKickReason || outcome?.lastSocketErrorCode || outcome?.reason || 'socketClosed'}, v${activeVersion}). Backoff ${backoff.baseSec}s + jitter ${backoff.jitterPct}% = ${reconnectSec}s...`
    );
    await sleep(backoff.delayMs);
  }

  gracefulShutdown(0, 'Completed');
}

if (require.main === module) {
  main().catch((err) => {
    log('FATAL', err?.message || String(err));
    process.exit(1);
  });
}

module.exports = {
  parseExcludeUsernames,
  generateRealisticUsername,
  computeReconnectDelaySec,
  shouldResetBackoff,
  botInstanceRegistry,
};
