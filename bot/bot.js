'use strict';

const mineflayer = require('mineflayer');
const mc = require('minecraft-protocol');
const { Vec3 } = require('vec3');
const { createSurvivalController } = require('./survival');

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
// 5. Cảm biến không gian 3D siêu nhẹ & hành vi di chuyển tự nhiên (512MB / 0.1 vCPU)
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
  'cobweb',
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

function isTallObstacle(block) {
  if (!block || !block.name) return false;
  const n = block.name;
  return (
    n.includes('fence') ||
    n.includes('_wall') ||
    n.includes('iron_bars') ||
    n.includes('glass_pane') ||
    n.includes('bamboo')
  );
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

function normalizeAngle(angle) {
  let a = angle;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

/**
 * Quét một cột 3D từ (baseY - 3) tới (baseY + 2) để phân loại địa hình có thể bước tới.
 */
function probeColumn3D(bot, x, baseY, z) {
  const bBelow3 = getBlockSafe(bot, x, baseY - 3, z);
  const bBelow2 = getBlockSafe(bot, x, baseY - 2, z);
  const bBelow1 = getBlockSafe(bot, x, baseY - 1, z);
  const bFeet = getBlockSafe(bot, x, baseY, z);
  const bHead = getBlockSafe(bot, x, baseY + 1, z);
  const bAbove = getBlockSafe(bot, x, baseY + 2, z);

  // Nguy hiểm ở bất kỳ tầng nào quanh thân/chân
  if (
    isHazardBlock(bBelow2) ||
    isHazardBlock(bBelow1) ||
    isHazardBlock(bFeet) ||
    isHazardBlock(bHead)
  ) {
    return { kind: 'hazard', nextY: baseY };
  }

  // Nước
  if (isWaterBlock(bFeet) || isWaterBlock(bHead)) {
    return { kind: 'water', nextY: baseY };
  }

  // Trần thấp hoặc tường cao >= 2 block
  if (isSolidBlock(bHead) || isTallObstacle(bFeet)) {
    return { kind: 'blocked', nextY: baseY };
  }

  // Bậc 1 block có thể nhảy lên (phía trên phải thoáng 2 tầng)
  if (isSolidBlock(bFeet)) {
    if (isPassableBlock(bHead) && isPassableBlock(bAbove)) {
      return { kind: 'step_up', nextY: baseY + 1 };
    }
    return { kind: 'blocked', nextY: baseY };
  }

  // Nước ngay dưới chân
  if (isWaterBlock(bBelow1)) {
    return { kind: 'water', nextY: baseY - 1 };
  }

  // Mặt phẳng đi bộ chuẩn
  if (isSolidBlock(bBelow1)) {
    return { kind: 'flat', nextY: baseY };
  }

  // Bậc đi xuống 1 block an toàn
  if (isPassableBlock(bBelow1) && isSolidBlock(bBelow2)) {
    return { kind: 'step_down', nextY: baseY - 1 };
  }

  // Bậc đi xuống 2 block an toàn
  if (isPassableBlock(bBelow1) && isPassableBlock(bBelow2) && isSolidBlock(bBelow3)) {
    return { kind: 'step_down', nextY: baseY - 2 };
  }

  // Hố sâu >= 3 block -> tránh xa
  return { kind: 'deep_drop', nextY: baseY };
}

function isFoliageBlock(block) {
  if (!block || !block.name) return false;
  const n = block.name;
  return (
    n.includes('leaves') ||
    n === 'vine' ||
    n === 'snow' ||
    n === 'moss_carpet' ||
    n.includes('azalea')
  );
}

/**
 * Quét tia dọc lên trời (tối đa maxCheck block):
 * Trả về true nếu phía trên thoáng trời (bỏ qua lá cây), false nếu có mái hang/đá/đất che kín.
 */
function isOpenToSky(bot, x, baseY, z, maxCheck = 14) {
  const bx = Math.floor(x);
  const by = Math.floor(baseY);
  const bz = Math.floor(z);
  for (let dy = 2; dy <= maxCheck; dy++) {
    const b = getBlockSafe(bot, bx, by + dy, bz);
    if (!b) continue;
    if (isPassableBlock(b) || isFoliageBlock(b) || isWaterBlock(b)) continue;
    if (isSolidBlock(b)) {
      return false;
    }
  }
  return true;
}

const UNSAFE_OR_PROTECTED_DIG_KEYWORDS = [
  'bedrock',
  'obsidian',
  'barrier',
  'command_block',
  'spawner',
  'portal',
  'chest',
  'barrel',
  'shulker',
  'furnace',
  'smoker',
  'crafting_table',
  'enchanting_table',
  'anvil',
  'bed',
  'door',
  'sign',
  'banner',
  'beacon',
  'reinforced_deepslate',
];

function isSafeToDigTerrain(bot, block) {
  if (!block || !block.name || isPassableBlock(block) || isWaterBlock(block) || isHazardBlock(block)) {
    return false;
  }
  const n = block.name;
  for (let i = 0; i < UNSAFE_OR_PROTECTED_DIG_KEYWORDS.length; i++) {
    if (n.includes(UNSAFE_OR_PROTECTED_DIG_KEYWORDS[i])) return false;
  }
  try {
    return bot.canDigBlock(block);
  } catch {
    return false;
  }
}

function hasFluidOrHazardAdjacent(bot, pos) {
  const offsets = [
    [0, 1, 0],
    [1, 0, 0],
    [-1, 0, 0],
    [0, 0, 1],
    [0, 0, -1],
  ];
  for (let i = 0; i < offsets.length; i++) {
    const [ox, oy, oz] = offsets[i];
    const nb = getBlockSafe(bot, pos.x + ox, pos.y + oy, pos.z + oz);
    if (isHazardBlock(nb) || isWaterBlock(nb)) return true;
  }
  return false;
}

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

  // Vòng đệm cố định 28 ô 2x2 đã đi qua (<1KB RAM) để bot tự đi vòng tròn khám phá
  const VISITED_LIMIT = 28;
  const visitedZones = [];

  // Neo vùng tuần tra an toàn quanh vị trí spawn
  let homePos = null;
  let orbitSign = Math.random() < 0.5 ? 1 : -1;

  // Máy trạng thái hành vi tự nhiên
  let phase = 'rest'; // 'walk' | 'rest' | 'unstuck'
  let phaseEndAt = Date.now() + randomInt(1500, 3200);
  let targetYaw = 0;
  let targetPitch = 0;
  let sprintUntil = 0;
  let nextGlanceAt = 0;
  let unstuckUntil = 0;

  // Theo dõi chống kẹt vị trí 3D
  let lastProgressCheckAt = 0;
  let lastCheckX = 0;
  let lastCheckZ = 0;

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

  function triggerBriefStrafe() {
    if (!alive || shuttingDown || phase !== 'walk') return;
    const dir = Math.random() < 0.5 ? 'left' : 'right';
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
      }, randomInt(380, 780));
    } catch {
      // ignore
    }
  }

  function stopAllBehaviors() {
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
   * Tự đập khối tạo bậc thang 3D đi lên (hướng 4 trục chính N/S/E/W để không bị cạ góc)
   * khi bot lọt hang, hố sâu hoặc vướng địa hình cao không leo chân được.
   */
  async function carveEscapeStep3D(preferredYaw, reasonLabel = 'thoát vật cản') {
    if (carvingBusy || !alive || shuttingDown || !bot.entity || !bot.entity.position) return false;
    carvingBusy = true;

    try {
      bot.clearControlStates();
      const pos = bot.entity.position;
      const bx = Math.floor(pos.x);
      const by = Math.floor(pos.y);
      const bz = Math.floor(pos.z);

      // 4 hướng trục chính (dx, dz, yaw) được sắp xếp gần với preferredYaw nhất
      const cardinals = [
        { dx: 0, dz: -1, yaw: 0 },
        { dx: 0, dz: 1, yaw: Math.PI },
        { dx: -1, dz: 0, yaw: Math.PI / 2 },
        { dx: 1, dz: 0, yaw: -Math.PI / 2 },
      ].sort(
        (a, b) =>
          Math.abs(normalizeAngle(a.yaw - preferredYaw)) -
          Math.abs(normalizeAngle(b.yaw - preferredYaw))
      );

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
            await sleep(randomInt(120, 220));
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

        await sleep(canStepUp ? 560 : 420);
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
    },
    setHomePos: (newHome) => {
      homePos = newHome;
    },
  });

  /**
   * Chấm điểm một tia 3D theo nhiều bước (1.0 -> 2.0 -> 3.0 block),
   * tự bám theo độ cao Y khi leo dốc/xuống dốc, né ô vừa đi và giữ quỹ đạo vòng tròn tự nhiên.
   */
  function evaluateRay3D(pos, candidateYaw, currentYaw) {
    const fx = -Math.sin(candidateYaw);
    const fz = -Math.cos(candidateYaw);

    let simY = Math.floor(pos.y);
    const currentlyUnderSky = isOpenToSky(bot, pos.x, simY, pos.z, 12);
    let score = 0;
    let firstStepKind = 'flat';
    let clearSteps = 0;
    let leadsToSky = false;

    // Kiểm tra vai trái/phải ở bước đầu để không cạ góc cửa/cột
    const sideOffset = 0.34;
    const lx = pos.x + fx * 0.9 - fz * sideOffset;
    const lz = pos.z + fz * 0.9 + fx * sideOffset;
    const rx = pos.x + fx * 0.9 + fz * sideOffset;
    const rz = pos.z + fz * 0.9 - fx * sideOffset;
    const leftHead = getBlockSafe(bot, lx, simY + 1, lz);
    const rightHead = getBlockSafe(bot, rx, simY + 1, rz);
    if (isSolidBlock(leftHead) || isSolidBlock(rightHead)) {
      score -= 12;
    }

    const stepDistances = [0.95, 1.95, 2.95];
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

      clearSteps++;
      score += 24;

      // Cảm biến bầu trời 3D: tránh tuyệt đối việc tự đi chui vào hang/mái đá, và ưu tiên leo ngược ra trời sáng
      const stepOpenSky = isOpenToSky(bot, tx, col.nextY, tz, 12);
      if (stepOpenSky) {
        leadsToSky = true;
      }

      if (currentlyUnderSky && !stepOpenSky) {
        // Đang ngoài trời mà bước tới bị che mái hang -> phạt cực nặng để quay đầu né hang
        score -= i === 0 ? 64 : i === 1 ? 46 : 30;
      } else if (!currentlyUnderSky && stepOpenSky) {
        // Đang trong hang mà thấy ánh sáng trời -> thưởng cực lớn để đi thẳng ra cửa hang
        score += 75;
      }

      if (!currentlyUnderSky) {
        // Trong hang: ưu tiên leo dốc đi lên, phạt mạnh việc đi tụt sâu xuống hang
        if (col.kind === 'step_up') score += 24;
        if (col.kind === 'step_down') score -= 28;
      } else {
        if (col.kind === 'step_up') score -= 3;
        if (col.kind === 'step_down') score -= 8;
      }

      // Phạt ô vừa đi qua để tạo đường đi vòng vòng tự nhiên
      const visits = countRecentVisits(tx, tz);
      if (visits > 0) {
        score -= visits * 13;
      }

      simY = col.nextY;
    }

    // Ưu tiên đổi hướng mượt (không giật ngược đột ngột khi phía trước vẫn thoáng)
    const turnDiff = Math.abs(normalizeAngle(candidateYaw - currentYaw));
    score -= turnDiff * 9;

    // Giữ quỹ đạo vòng tròn mềm quanh điểm spawn (homePos)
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
        // Hướng tiếp tuyến nhẹ tạo quỹ đạo đi vòng vòng tự nhiên
        const angleToHome = Math.atan2(-dxHome, -dzHome);
        const tangentYaw = normalizeAngle(angleToHome + orbitSign * (Math.PI / 2));
        const tangentDiff = Math.abs(normalizeAngle(candidateYaw - tangentYaw));
        score += (Math.PI - tangentDiff) * 3.2;
      }
    }

    // Nhiễu nhỏ tự nhiên giống người chơi
    score += randomBetween(-3.5, 3.5);

    return {
      walkable: clearSteps > 0,
      score,
      firstStepKind,
      clearSteps,
      leadsToSky,
    };
  }

  /**
   * Quét quạt 3D (7 tia phía trước hoặc 12 tia 360 độ khi cần tìm lối thoát).
   */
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
   * Khi rơi xuống nước: quét 8 hướng tìm bờ cạn hoặc lối lên gần nhất.
   */
  function findShoreDirection(pos, currentYaw) {
    let bestYaw = currentYaw;
    let bestScore = -999;

    for (let deg = 0; deg < 360; deg += 45) {
      const yaw = normalizeAngle((deg * Math.PI) / 180);
      const fx = -Math.sin(yaw);
      const fz = -Math.cos(yaw);
      let score = -Math.abs(normalizeAngle(yaw - currentYaw)) * 3;

      for (let d = 1; d <= 3; d++) {
        const tx = pos.x + fx * d;
        const tz = pos.z + fz * d;
        const feet = getBlockSafe(bot, tx, pos.y, tz);
        const head = getBlockSafe(bot, tx, pos.y + 1, tz);
        const above = getBlockSafe(bot, tx, pos.y + 2, tz);

        if (isHazardBlock(feet) || isHazardBlock(head)) {
          score -= 200;
          break;
        }
        // Bờ đất có thể leo lên
        if (isSolidBlock(feet) && isPassableBlock(head) && isPassableBlock(above)) {
          score += 65 - d * 10;
          break;
        }
        // Tường chắn cao
        if (isSolidBlock(head)) {
          score -= 40;
          break;
        }
        if (!isWaterBlock(feet) && isPassableBlock(feet)) {
          score += 20;
        }
      }

      if (score > bestScore) {
        bestScore = score;
        bestYaw = yaw;
      }
    }

    return bestYaw;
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
   * Xoay đầu mượt theo từng nhịp 120ms (chỉ tính lượng giác, không gọi blockAt -> siêu nhẹ CPU).
   */
  function tickSmoothLook() {
    if (!alive || shuttingDown || !bot.entity) return;

    const currentYaw = bot.entity.yaw;
    const currentPitch = bot.entity.pitch;
    const dyaw = normalizeAngle(targetYaw - currentYaw);
    const dpitch = targetPitch - currentPitch;

    if (Math.abs(dyaw) < 0.015 && Math.abs(dpitch) < 0.015) return;

    const stepFactor = phase === 'rest' ? 0.28 : 0.42;
    const nextYaw = normalizeAngle(currentYaw + dyaw * stepFactor);
    const nextPitch = Math.max(-1.1, Math.min(1.1, currentPitch + dpitch * stepFactor));

    bot.look(nextYaw, nextPitch, true).catch(() => {});
  }

  function tickWanderSensor() {
    if (!alive || shuttingDown || !bot.entity || !bot.entity.position) return;
    if (carvingBusy) return;

    const pos = bot.entity.position;
    const now = Date.now();
    recordVisitedZone(pos.x, pos.z);

    // 1. Tự bơi và tìm bờ an toàn khi xuống nước
    const feetBlock = getBlockSafe(bot, pos.x, pos.y, pos.z);
    const headBlock = getBlockSafe(bot, pos.x, pos.y + 1, pos.z);
    const inWater = Boolean(bot.entity.isInWater || isWaterBlock(feetBlock) || isWaterBlock(headBlock));

    if (inWater) {
      bot.setControlState('sneak', false);
      bot.setControlState('sprint', false);
      bot.setControlState('back', false);
      bot.setControlState('jump', true);
      bot.setControlState('forward', true);
      targetYaw = findShoreDirection(pos, bot.entity.yaw);
      targetPitch = -0.15;
      return;
    }

    // 1.2. Phát hiện lọt vào hang / mái đá kín -> tự đi ra cửa sáng hoặc đập khối đào bậc thang 3D lên mặt đất!
    const openSkyHere = isOpenToSky(bot, pos.x, Math.floor(pos.y), pos.z, 14);
    if (!openSkyHere) {
      if (undergroundSince === 0) {
        undergroundSince = now;
        caveEscapeBestY = pos.y;
        caveEscapeProgressAt = now;
      } else if (pos.y > caveEscapeBestY + 0.5) {
        caveEscapeBestY = pos.y;
        caveEscapeProgressAt = now;
      }

      // Ở trong hang/mái kín quá 3.5 giây -> kích hoạt thoát hang chủ động
      if (now - undergroundSince >= 3500 && !survivalController.isBusy()) {
        const bestExit = findBestDirection3D(pos, caveEscapeYaw ?? bot.entity.yaw, true);
        if (bestExit && bestExit.walkable && (bestExit.leadsToSky || bestExit.firstStepKind === 'step_up') && now - caveEscapeProgressAt < 3500) {
          targetYaw = bestExit.yaw;
          targetPitch = bestExit.firstStepKind === 'step_up' ? -0.18 : 0;
          bot.setControlState('sneak', false);
          bot.setControlState('forward', true);
          if (bestExit.firstStepKind === 'step_up' && bot.entity.onGround) {
            triggerShortJump(260);
          }
          return;
        }

        // Không tự leo chân ra được -> đập khối đào bậc thang 3D thẳng lên mặt đất!
        if (now - lastCarveAt >= 400) {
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
      if (undergroundSince > 0 && now - undergroundSince >= 5000) {
        log('ESCAPE3D', `Đã thoát lên mặt đất thoáng trời tại Y=${Math.floor(pos.y)}!`);
      }
      undergroundSince = 0;
      caveEscapeYaw = null;
    }

    // 1.5. Bộ điều phối sinh tồn (tự ăn thịt thối/thức ăn, đánh quái tự nhiên, chạy xa 100 block, chặt gỗ, đào đá, chế tạo bộ đá)
    if (survivalController.tick()) {
      return;
    }

    if (!CONFIG.enableWander) {
      bot.setControlState('forward', false);
      bot.setControlState('sprint', false);
      return;
    }

    // 2. Xử lý pha thoát kẹt (unstuck)
    if (phase === 'unstuck') {
      if (now < unstuckUntil) {
        bot.setControlState('forward', false);
        bot.setControlState('sprint', false);
        bot.setControlState('back', true);
        return;
      }
      bot.setControlState('back', false);
      phase = 'walk';
      phaseEndAt = now + randomInt(4000, 8500);
      lastProgressCheckAt = now;
      lastCheckX = pos.x;
      lastCheckZ = pos.z;
    }

    // 3. Chuyển pha đi dạo <-> đứng nghỉ/quan sát tự nhiên
    if (now >= phaseEndAt) {
      if (phase === 'walk') {
        phase = 'rest';
        phaseEndAt = now + randomInt(2600, 6800);
        bot.setControlState('forward', false);
        bot.setControlState('sprint', false);
        bot.setControlState('jump', false);
        bot.setControlState('left', false);
        bot.setControlState('right', false);

        // Ngồi nhẹ ngẫu nhiên hoặc chào sneak nếu có người chơi gần
        const nearby = findNearbyLookTarget();
        const shouldSneak = nearby?.type === 'player' ? Math.random() < 0.55 : Math.random() < 0.35;
        bot.setControlState('sneak', shouldSneak);

        if (nearby && nearby.position) {
          const dx = nearby.position.x - pos.x;
          const dz = nearby.position.z - pos.z;
          const dy = nearby.position.y + (nearby.height || 1.5) * 0.7 - (pos.y + 1.62);
          targetYaw = Math.atan2(-dx, -dz);
          targetPitch = Math.atan2(dy, Math.hypot(dx, dz));
        } else {
          targetYaw = normalizeAngle(bot.entity.yaw + randomBetween(-1.2, 1.2));
          targetPitch = randomBetween(-0.32, 0.22);
        }
        nextGlanceAt = now + randomInt(1600, 3200);
      } else {
        phase = 'walk';
        phaseEndAt = now + randomInt(4500, 10500);
        bot.setControlState('sneak', false);
        if (Math.random() < 0.25) {
          orbitSign = -orbitSign;
        }
        lastProgressCheckAt = now;
        lastCheckX = pos.x;
        lastCheckZ = pos.z;

        const bestStart = findBestDirection3D(pos, bot.entity.yaw, true);
        if (bestStart && bestStart.walkable) {
          targetYaw = bestStart.yaw;
          targetPitch = randomBetween(-0.12, 0.08);
        }
      }
    }

    // Trong lúc nghỉ: thỉnh thoảng liếc nhìn xung quanh hoặc theo dõi người chơi gần đó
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
          targetPitch = randomBetween(-0.28, 0.22);
        }
        nextGlanceAt = now + randomInt(1700, 3400);
      }
      return;
    }

    // 4. Phát hiện kẹt vị trí 3D khi đang đi bộ (kẹt hố / vách cao -> đập khối mở đường)
    if (now - lastProgressCheckAt >= 1750) {
      const movedDist = Math.hypot(pos.x - lastCheckX, pos.z - lastCheckZ);
      lastProgressCheckAt = now;
      lastCheckX = pos.x;
      lastCheckZ = pos.z;

      if (movedDist < 0.28) {
        consecutiveStuckCount++;
        if (consecutiveStuckCount >= 2 && now - lastCarveAt >= 1000) {
          void carveEscapeStep3D(bot.entity.yaw, 'đập khối thoát hố/vật cản');
          return;
        }
        const escape = findBestDirection3D(pos, normalizeAngle(bot.entity.yaw + Math.PI), true);
        targetYaw = escape ? escape.yaw : normalizeAngle(bot.entity.yaw + randomBetween(1.8, 3.6));
        targetPitch = randomBetween(-0.12, 0.08);
        phase = 'unstuck';
        unstuckUntil = now + 750;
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

    // 5. Quét quạt 3D phía trước và lái hướng mượt
    const forwardBest = findBestDirection3D(pos, bot.entity.yaw, false);

    if (!forwardBest || !forwardBest.walkable) {
      // Phía trước bị chặn toàn bộ -> quét đủ 360 độ 12 tia tìm lối thoáng nhất
      bot.setControlState('forward', false);
      bot.setControlState('sprint', false);
      const escapeBest = findBestDirection3D(pos, bot.entity.yaw, true);
      if (escapeBest && escapeBest.walkable) {
        targetYaw = escapeBest.yaw;
      } else if (now - lastCarveAt >= 1200) {
        // Bị vây kín 360 độ (lọt hố sâu >= 2 block) -> tự đập khối đào bậc thang leo lên!
        void carveEscapeStep3D(bot.entity.yaw, 'lọt hố kín 360 độ');
      } else {
        targetYaw = normalizeAngle(bot.entity.yaw + (randomBetween(110, 210) * Math.PI) / 180);
      }
      targetPitch = randomBetween(-0.15, 0.1);
      return;
    }

    targetYaw = forwardBest.yaw;
    targetPitch =
      forwardBest.firstStepKind === 'step_up'
        ? -0.18
        : forwardBest.firstStepKind === 'step_down'
          ? 0.16
          : randomBetween(-0.1, 0.08);

    const yawError = Math.abs(normalizeAngle(targetYaw - bot.entity.yaw));

    // Nếu góc cua lớn, giảm tốc 1 nhịp để xoay tự nhiên rồi đi tiếp
    if (yawError > 1.15) {
      bot.setControlState('forward', false);
      bot.setControlState('sprint', false);
      return;
    }

    bot.setControlState('sneak', false);
    bot.setControlState('forward', true);

    // Chạy nhanh ngắn (sprint) tự nhiên khi đường phía trước thẳng và thoáng cả 3 block
    const canSprint =
      forwardBest.clearSteps >= 3 &&
      forwardBest.firstStepKind === 'flat' &&
      yawError < 0.35;

    if (canSprint && now > sprintUntil && Math.random() < 0.12) {
      sprintUntil = now + randomInt(1400, 3200);
    }
    bot.setControlState('sprint', canSprint && now < sprintUntil);

    // Thỉnh thoảng lách ngang nhẹ khi ôm cua
    if (yawError > 0.35 && yawError < 0.95 && Math.random() < 0.14) {
      triggerBriefStrafe();
    }

    // Tự nhảy bậc 1 block mượt mà
    if (forwardBest.firstStepKind === 'step_up' && bot.entity.onGround) {
      triggerShortJump(260);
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
      phaseEndAt = Date.now() + randomInt(4000, 8500);
      wanderInterval = setInterval(tickWanderSensor, 350);
      lookInterval = setInterval(tickSmoothLook, 120);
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
