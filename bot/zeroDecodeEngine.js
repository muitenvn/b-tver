'use strict';

const dns = require('node:dns');
const os = require('node:os');
const readline = require('node:readline');
try {
  if (typeof dns.setDefaultResultOrder === 'function') {
    dns.setDefaultResultOrder('ipv4first');
  }
} catch {
  // ignore
}

const mc = require('minecraft-protocol');
const { createVanillaSessionProfile } = require('./protocolStealth');
const { attachZeroDecodeFilter } = require('./zeroDecodeFilter');
const { createLeanWorld } = require('./leanWorld');

function parseBool(value, defaultValue) {
  if (value === undefined || value === null || value === '') return defaultValue;
  return String(value).trim().toLowerCase() === 'true';
}

function parseNumber(value, defaultValue, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return defaultValue;
  return Math.min(max, Math.max(min, n));
}

function parseExcludeUsernames(raw) {
  const list = String(raw || '')
    .split(/[,\s]+/)
    .map((s) => s.trim().replace(/^\.+/, '').toLowerCase())
    .filter((s) => /^[a-z0-9_]{3,16}$/.test(s))
    .slice(0, 200);
  return new Set(list);
}

function resolveHostProfile() {
  const explicit = String(process.env.HOST_PROFILE || '').trim().toLowerCase();
  if (explicit === 'render' || explicit === 'render-web' || explicit === 'render_web') return 'render';
  if (explicit === 'aistudio' || explicit === 'ai-studio' || explicit === 'ai_studio' || explicit === 'studio') return 'aistudio';
  if (explicit === 'standard' || explicit === 'vps' || explicit === 'local' || explicit === 'full') return 'standard';
  const instanceEnv = String(process.env.BOT_INSTANCE_ID || process.env.BOT_CHANNEL || '').trim().toLowerCase();
  if (parseBool(process.env.RENDER, false) || Boolean(process.env.RENDER_SERVICE_ID) || instanceEnv === 'render') return 'render';
  const appUrl = String(process.env.APP_URL || '').toLowerCase();
  if (Boolean(process.env.K_SERVICE) || appUrl.includes('run.app') || appUrl.includes('ai.studio') || instanceEnv === 'aistudio') {
    return 'aistudio';
  }
  return 'standard';
}

const HOST_PROFILE = resolveHostProfile();
const LOAD_MAP = parseBool(process.env.ZERODECODE_LOAD_MAP, false);
const ENGINE_LABEL = LOAD_MAP ? 'corezero_world' : 'experimental_zerodecode';

const CONFIG = {
  host: (process.env.HOST || 'crossplayvn.seedloaf.gg').trim(),
  port: Math.round(parseNumber(process.env.PORT, 25565, 1, 65535)),
  version: (process.env.MC_VERSION || process.env.VERSION || '1.20.4').trim(),
  playMinutes: parseNumber(process.env.PLAY_MINUTES, 60, 1, 21600),
  randomUsername: parseBool(process.env.RANDOM_USERNAME, true),
  customUsername: (process.env.CUSTOM_USERNAME || 'MinhKhoi_09').trim(),
  excludeUsernames: parseExcludeUsernames(process.env.EXCLUDE_USERNAMES || ''),
  enableAttack: parseBool(process.env.ENABLE_ATTACK, true),
  minAttackSec: parseNumber(process.env.MIN_ATTACK_SEC, 1.5, 0.5, 300),
  maxAttackSec: parseNumber(process.env.MAX_ATTACK_SEC, 25, 0.5, 600),
  enableWander: parseBool(process.env.ENABLE_WANDER, true),
  enableRespawn: parseBool(process.env.ENABLE_RESPAWN, true),
  commandOwners: String(process.env.COMMAND_OWNERS || '')
    .split(/[,\s]+/)
    .map((s) => s.trim())
    .filter((s) => /^\.?[A-Za-z0-9_]{3,16}$/.test(s))
    .slice(0, 12),
  hostProfile: HOST_PROFILE,
  chunkBatchMax: HOST_PROFILE === 'render' ? 4.0 : HOST_PROFILE === 'aistudio' ? 16.0 : 64.0,
  maxChunkRadius: HOST_PROFILE === 'render' ? 4 : 6,
  mapGridRadius: HOST_PROFILE === 'render' ? 10 : HOST_PROFILE === 'aistudio' ? 16 : 18,
  loadMap: LOAD_MAP,
  engineMode: ENGINE_LABEL,
};

if (CONFIG.maxAttackSec < CONFIG.minAttackSec) {
  CONFIG.maxAttackSec = CONFIG.minAttackSec;
}

const ZOMBIE_NAMES = new Set(['zombie', 'husk', 'drowned', 'zombie_villager']);
const HOSTILE_NAMES = new Set([
  'skeleton', 'stray', 'wither_skeleton', 'spider', 'cave_spider',
  'enderman', 'witch', 'slime', 'magma_cube', 'pillager', 'vindicator',
  'evoker', 'phantom', 'blaze', 'breeze', 'guardian', 'ghast', 'warden',
]);
const ANIMAL_NAMES = new Set([
  'cow', 'pig', 'sheep', 'chicken', 'rabbit', 'horse', 'donkey',
  'wolf', 'cat', 'fox', 'bee', 'goat', 'villager', 'iron_golem', 'turtle',
]);

function classifyEntityName(name) {
  if (!name) return null;
  if (name === 'player') return 'player';
  if (name === 'creeper') return 'creeper';
  if (ZOMBIE_NAMES.has(name)) return 'zombie';
  if (HOSTILE_NAMES.has(name)) return 'hostile';
  if (ANIMAL_NAMES.has(name)) return 'animal';
  return null;
}

function log(tag, message) {
  const ts = new Date().toISOString().slice(11, 19);
  console.log(`[${ts}] [${tag}] ${message}`);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sanitizeUsername(name) {
  const clean = String(name || '')
    .replace(/[^A-Za-z0-9_]/g, '')
    .slice(0, 16);
  return clean.length >= 3 ? clean : `CoreZero_${Math.floor(100 + Math.random() * 899)}`;
}

function generateRealisticUsername() {
  const prefixes = ['MinhKhoi', 'GiaHuy', 'QuocAnh', 'DucAnh', 'TuanKiet', 'BaoNam', 'HoangLong', 'KhanhVy'];
  for (let i = 0; i < 40; i++) {
    const base = prefixes[Math.floor(Math.random() * prefixes.length)];
    const suffix = String(Math.floor(10 + Math.random() * 989));
    const candidate = `${base}_${suffix}`.slice(0, 16);
    if (!CONFIG.excludeUsernames.has(candidate.toLowerCase())) {
      return candidate;
    }
  }
  return `Zero_${Math.floor(1000 + Math.random() * 8999)}`;
}

function isVersion121Plus(ver) {
  return /^1\.(?:2[1-9]|[3-9]\d)(?:\.\d+)?$/.test(String(ver || '').trim());
}

function isDuplicateLoginReason(reasonText) {
  const low = String(reasonText || '').toLowerCase();
  return (
    low.includes('another location') ||
    low.includes('already online') ||
    low.includes('duplicate login') ||
    low.includes('logged in from')
  );
}

function extractPlainText(val) {
  if (val === null || val === undefined) return '';
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      try { return extractPlainText(JSON.parse(trimmed)); } catch { return val; }
    }
    return val;
  }
  if (typeof val === 'number' || typeof val === 'boolean') return String(val);
  if (Array.isArray(val)) return val.map(extractPlainText).join('');
  if (typeof val === 'object') {
    if (val.type === 'compound' && val.value) return extractPlainText(val.value);
    if (val.type === 'string' && typeof val.value === 'string') return val.value;
    if (val.type === 'list' && val.value && Array.isArray(val.value.value)) {
      return val.value.value.map(extractPlainText).join('');
    }
    let out = '';
    if (val.text !== undefined) out += extractPlainText(val.text);
    if (val.translate !== undefined && !out) out += String(val.translate);
    if (Array.isArray(val.with)) out += ' ' + val.with.map(extractPlainText).join(' ');
    if (Array.isArray(val.extra)) out += val.extra.map(extractPlainText).join('');
    if (val.value !== undefined && typeof val.value === 'object') {
      out += extractPlainText(val.value);
    }
    return out;
  }
  return '';
}

function wrapDegDelta(delta) {
  let d = delta % 360;
  if (d > 180) d -= 360;
  if (d <= -180) d += 360;
  return d;
}

let shuttingDown = false;
let activeClient = null;
let activeFilter = null;
let activeWorld = null;
let sessionInProgress = false;
let lastSocketClosedAt = 0;
let sessionStartTime = Date.now();

const state = {
  username: '',
  alive: false,
  hp: 20,
  food: 20,
  x: 0,
  y: 64,
  z: 0,
  yaw: 0,
  pitch: 0,
  onGround: true,
  hasPosition: false,
  dimension: 'overworld',
  players: new Map(), // uuid -> name
  entities: new Map(), // entityId -> { kind, name, x, y, z }
  goalTarget: null, // { x, y, z, label }
  lastAreaLabel: '',
  lastAreaLoggedAt: 0,
  lastChunkX: null,
  lastChunkZ: null,
  homePos: null,
  nextAttackAt: 0,
  lastStableY: 64,
  jumpTicksLeft: 0,
  jumpTargetY: 64,
  jumpStepX: null,
  jumpStepZ: null,
  goalStartedAt: 0,
  goalBestDist: 1e9,
  goalProgressAt: 0,
  lastGoalLogAt: 0,
  syncPauseUntil: 0,
  lastSyncLogAt: 0,
  syncCount: 0,
};

function getRemainingSessionMs() {
  return Math.max(0, CONFIG.playMinutes * 60 * 1000 - (Date.now() - sessionStartTime));
}

function sendChatMessageOrCommand(client, version, rawText) {
  const text = String(rawText || '').trim().slice(0, 250);
  if (!client || client.state !== 'play' || !text) return false;
  try {
    if (text.startsWith('/')) {
      const command = text.slice(1).trim();
      if (!command) return false;
      if (isVersion121Plus(version)) {
        client.write('chat_command', { command });
      } else {
        client.write('chat_command', {
          command,
          timestamp: BigInt(Date.now()),
          salt: 0n,
          argumentSignatures: [],
          messageCount: 0,
          acknowledged: Buffer.alloc(3),
        });
      }
    } else {
      client.write('chat_message', {
        message: text,
        timestamp: BigInt(Date.now()),
        salt: 0n,
        signature: undefined,
        offset: 0,
        acknowledged: Buffer.alloc(3),
      });
    }
    return true;
  } catch (err) {
    log('WARN', `Không thể gửi chat/lệnh: ${err?.message || err}`);
    return false;
  }
}

function sendPositionLook(client, version) {
  if (!client || client.state !== 'play' || !state.hasPosition) return;
  try {
    if (isVersion121Plus(version)) {
      client.write('position_look', {
        x: state.x,
        y: state.y,
        z: state.z,
        yaw: state.yaw,
        pitch: state.pitch,
        flags: { onGround: state.onGround, hasHorizontalCollision: false },
      });
    } else {
      client.write('position_look', {
        x: state.x,
        y: state.y,
        z: state.z,
        yaw: state.yaw,
        pitch: state.pitch,
        onGround: state.onGround,
      });
    }
  } catch {
    // ignore
  }
}

function pickSafeWanderTarget(world) {
  const originX = Math.floor(state.x);
  const originZ = Math.floor(state.z);
  let best = null;
  let bestScore = -1e9;

  for (let i = 0; i < 12; i++) {
    const angle = (Math.PI * 2 * i) / 12 + (Math.random() - 0.5) * 0.35;
    const dist = 5 + Math.random() * 9;
    const tx = Math.floor(originX + Math.cos(angle) * dist);
    const tz = Math.floor(originZ + Math.sin(angle) * dist);
    if (!world.hasChunkAt(tx, tz)) continue;
    const ty = world.findStandableY(tx, tz, state.y, 2);
    if (ty === null) continue;

    // Tránh đi xa khỏi điểm spawn ban đầu quá 26 block để dễ kiểm tra
    const homeDist = state.homePos ? Math.hypot(tx - state.homePos.x, tz - state.homePos.z) : 0;
    const openSky = world.isOpenToSky(tx, ty, tz, 12) ? 6 : -3;
    const score = openSky + (ty - state.y) * 1.1 - Math.max(0, homeDist - 22) * 0.8 + Math.random() * 3;
    if (score > bestScore) {
      bestScore = score;
      best = { x: tx + 0.5, y: ty, z: tz + 0.5, label: ty > state.y ? `điểm cao (Y=${ty})` : `điểm thoáng (Y=${ty})` };
    }
  }
  return best;
}

function emitModState() {
  const stats = activeFilter ? activeFilter.getStats() : null;
  const worldStats = activeWorld ? activeWorld.getStats() : null;
  const mem = process.memoryUsage();
  const payload = {
    username: state.username,
    bot_username: state.username,
    alive: state.alive,
    hp: Math.round(state.hp * 10) / 10,
    maxHp: 20,
    food: Math.round(state.food * 10) / 10,
    oxygen: 20,
    totemCount: 0,
    gappleCount: 0,
    waterBuckets: 0,
    pearls: 0,
    crystals: 0,
    obsidian: 0,
    blocks: 0,
    emptySlots: 36,
    usedSlots: 0,
    totalSlots: 36,
    heldItem: null,
    armorCount: 0,
    armor: { helmet: null, chestplate: null, leggings: null, boots: null, offhand: null },
    dimension: state.dimension,
    x: state.hasPosition ? Math.round(state.x * 10) / 10 : null,
    y: state.hasPosition ? Math.round(state.y * 10) / 10 : null,
    z: state.hasPosition ? Math.round(state.z * 10) / 10 : null,
    pingMs: activeClient && typeof activeClient.latency === 'number' ? activeClient.latency : null,
    pvpMode: false,
    pvpStyle: 'none',
    pvpSkills: {},
    bodyguardTarget: null,
    owners: CONFIG.commandOwners,
    whisperCommand: '/msg',
    activeTask: state.goalTarget
      ? {
          id: 1,
          type: 'wander',
          state: 'moving',
          summary: `CoreZero v2 → ${state.goalTarget.label}`,
          blockName: null,
          collected: 0,
          targetCount: null,
          requester: null,
          waitingOffline: false,
          targetPos: { x: Math.round(state.goalTarget.x), y: Math.round(state.goalTarget.y), z: Math.round(state.goalTarget.z) },
          startedAt: Date.now(),
        }
      : null,
    engineMode: CONFIG.engineMode,
    zeroDecodeStats: stats,
    worldStats,
    rssMb: Math.round((mem.rss / 1048576) * 10) / 10,
    heapUsedMb: Math.round((mem.heapUsed / 1048576) * 10) / 10,
    updatedAt: Date.now(),
  };
  process.stdout.write(`__MOD_STATE__:${JSON.stringify(payload)}\n`);
}

function emitMapSnapshot() {
  if (!state.alive || !state.hasPosition) return;
  const round1 = (n) => Math.round(n * 10) / 10;

  let terrain = null;
  let area = {
    kind: 'zerodecode',
    label: 'Chế độ AFK Zero-Decode (chỉ giữ kết nối)',
    dominantMaterial: 'air',
    dwellScore: 0,
  };
  let openSky = true;
  let inWater = false;
  const compactEntities = [];

  if (activeWorld) {
    const mapY = Number.isFinite(state.lastStableY) ? state.lastStableY : state.y;
    terrain = activeWorld.sampleTerrainGrid(state.x, mapY, state.z, CONFIG.mapGridRadius);
    const sum = activeWorld.summarizeArea(state.x, mapY, state.z);
    area = {
      kind: sum.kind,
      label: sum.label,
      dominantMaterial: sum.dominantMaterial,
      dwellScore: sum.dwellScore,
    };
    openSky = sum.skyPct >= 50;
    inWater = activeWorld.isWaterAt(state.x, state.y, state.z);

    for (const ent of state.entities.values()) {
      const dist = Math.hypot(ent.x - state.x, ent.z - state.z);
      if (dist > 28) continue;
      compactEntities.push({
        kind: ent.kind,
        name: ent.name,
        x: round1(ent.x),
        y: round1(ent.y),
        z: round1(ent.z),
        dist,
      });
    }
    compactEntities.sort((a, b) => a.dist - b.dist);
  }

  const snapshot = {
    username: state.username,
    x: round1(state.x),
    y: round1(state.y),
    z: round1(state.z),
    // BotMap2D dùng radian kiểu Mineflayer
    yaw: Math.round((-state.yaw * (Math.PI / 180)) * 100) / 100,
    health: Math.round(state.hp * 10) / 10,
    food: Math.round(state.food * 10) / 10,
    openSky,
    inWater,
    area,
    home: state.homePos ? { x: round1(state.homePos.x), y: round1(state.homePos.y), z: round1(state.homePos.z) } : null,
    goal: state.goalTarget
      ? {
          type: 'explore',
          label: state.goalTarget.label,
          state: 'moving',
          x: round1(state.goalTarget.x),
          y: round1(state.goalTarget.y),
          z: round1(state.goalTarget.z),
        }
      : null,
    task: null,
    path: state.goalTarget ? [[round1(state.goalTarget.x), round1(state.goalTarget.z)]] : [],
    entities: compactEntities.slice(0, 32).map(({ kind, name, x, y, z }) => ({ kind, name, x, y, z })),
    terrain,
    updatedAt: Date.now(),
  };
  process.stdout.write(`__MAP2D__:${JSON.stringify(snapshot)}\n`);
}

function emitStatsLog() {
  if (!activeFilter) return;
  const s = activeFilter.getStats();
  const extra = activeWorld
    ? ` ch=${activeWorld.getStats().loadedChunks} ent=${state.entities.size}`
    : '';
  log(
    'ZERODECODE',
    `${CONFIG.engineMode}:${s.mode} cpu=${s.cpuPct}% rss=${s.rssMb}M heap=${s.heapUsedMb}M${extra} drop=${s.packetsDropped}/${s.packetsSeen}(${s.dropPct}%) ${(s.bytesDropped / 1024).toFixed(1)}KB(${s.byteDropPct}%)`
  );
}

function executeEngineCommand(rawCommand, activeVersion) {
  const trimmed = String(rawCommand || '').trim();
  if (!trimmed) return { ok: false, error: 'Lệnh rỗng.' };

  if (trimmed.startsWith('/')) {
    const ok = sendChatMessageOrCommand(activeClient, activeVersion, trimmed);
    return ok
      ? { ok: true, message: `Đã gửi lệnh server: ${trimmed}` }
      : { ok: false, error: 'Bot chưa vào game để gửi lệnh.' };
  }

  const normalized = trimmed.startsWith('!') ? trimmed.slice(1).trim() : trimmed;
  const parts = normalized.split(/\s+/);
  const verb = (parts[0] || '').toLowerCase();
  const rest = normalized.slice((parts[0] || '').length).trim();

  if (verb === 'ping') {
    const pingMs = activeClient && typeof activeClient.latency === 'number' ? activeClient.latency : null;
    return {
      ok: true,
      message: pingMs !== null ? `Pong! ${pingMs}ms (${CONFIG.engineMode})` : `Bot online (${CONFIG.engineMode}).`,
      data: { pingMs, engineMode: CONFIG.engineMode },
    };
  }
  if (verb === 'health' || verb === 'trangthai' || verb === 'status') {
    const s = activeFilter ? activeFilter.getStats() : null;
    const ws = activeWorld ? activeWorld.getStats() : null;
    return {
      ok: true,
      message: `HP ${Math.round(state.hp)}/20 · Đói ${Math.round(state.food)}/20 · RAM ${s ? s.rssMb : '?'}M${ws ? ` · ${ws.loadedChunks} chunk` : ''}`,
      data: { hp: state.hp, food: state.food, alive: state.alive, engineMode: CONFIG.engineMode, zeroDecodeStats: s, worldStats: ws },
    };
  }
  if (verb === 'pos' || verb === 'vitri') {
    return {
      ok: true,
      message: state.hasPosition
        ? `Vị trí: (${Math.round(state.x)}, ${Math.round(state.y)}, ${Math.round(state.z)}) [${state.dimension}]`
        : 'Chưa nhận tọa độ từ máy chủ.',
      data: { x: state.x, y: state.y, z: state.z, dimension: state.dimension },
    };
  }
  if (verb === 'area' || verb === 'khuvuc') {
    if (!activeWorld || !state.hasPosition) {
      return { ok: false, error: 'Chế độ này không tải bản đồ. Chọn "CoreZero v2 · Có map" để xem địa hình.' };
    }
    const sum = activeWorld.summarizeArea(state.x, state.y, state.z);
    return { ok: true, message: `${sum.label} (${sum.dominantMaterial}, thoáng trời ${sum.skyPct}%)`, data: sum };
  }
  if (verb === 'chunks') {
    if (!activeWorld) return { ok: false, error: 'Chế độ này không tải bản đồ.' };
    const ws = activeWorld.getStats();
    return { ok: true, message: `Chunk đang giữ: ${ws.loadedChunks} (tổng tải ${ws.chunksLoadedTotal}, đã giải phóng ${ws.chunksEvictedTotal}, sửa block ${ws.blockChangesApplied})`, data: ws };
  }
  if (verb === 'near') {
    const ents = Array.from(state.entities.values()).filter((e) => Math.hypot(e.x - state.x, e.z - state.z) <= 24);
    return { ok: true, message: `Gần 24m: ${ents.length} thực thể, ${state.players.size} người online.`, data: { count: ents.length, entities: ents.slice(0, 20) } };
  }
  if (verb === 'stat' || verb === 'zerodecode' || verb === 'benchmark') {
    const s = activeFilter ? activeFilter.getStats() : null;
    if (!s) return { ok: false, error: 'Chưa có dữ liệu bộ lọc Zero-Decode.' };
    const ws = activeWorld ? activeWorld.getStats() : null;
    return {
      ok: true,
      message: `${CONFIG.engineMode}: CPU ${s.cpuPct}% · RAM ${s.rssMb}M (heap ${s.heapUsedMb}M)${ws ? ` · ${ws.loadedChunks} chunk` : ''} · bỏ ${s.packetsDropped}/${s.packetsSeen} (${s.dropPct}%)`,
      data: { ...s, worldStats: ws },
    };
  }
  if (verb === 'players' || verb === 'online') {
    const list = Array.from(state.players.values());
    return {
      ok: true,
      message: `Online (${list.length}): ${list.slice(0, 15).join(', ') || 'chưa rõ'}`,
      data: { count: list.length, players: list },
    };
  }
  if (verb === 'chat' || verb === 'say' || verb === 'noi') {
    if (!rest) return { ok: false, error: 'Cú pháp: !chat <nội dung hoặc /lệnh>' };
    const ok = sendChatMessageOrCommand(activeClient, activeVersion, rest);
    return ok ? { ok: true, message: `Đã gửi: ${rest}` } : { ok: false, error: 'Bot chưa sẵn sàng gửi chat.' };
  }
  if (verb === 'respawn' || verb === 'hoisinh') {
    try {
      if (activeClient && activeClient.state === 'play') {
        activeClient.write('client_command', { actionId: 0 });
        return { ok: true, message: 'Đã gửi yêu cầu hồi sinh.' };
      }
    } catch { /* ignore */ }
    return { ok: false, error: 'Không thể gửi hồi sinh lúc này.' };
  }
  if (verb === 'stop' || verb === 'exit' || verb === 'tat') {
    shuttingDown = true;
    if (activeClient) {
      try { activeClient.end('User requested stop'); } catch { /* ignore */ }
    }
    return { ok: true, message: `Đang dừng ${CONFIG.engineMode}...` };
  }
  if (verb === 'help' || verb === 'lenh') {
    return {
      ok: true,
      message: `${CONFIG.engineMode}: !ping, !health, !pos, !stat, !area, !chunks, !near, !players, !chat <text|/cmd>, !respawn, !stop.`,
    };
  }
  return {
    ok: false,
    error: `Lệnh "!${verb}" chưa có trong ${CONFIG.engineMode}. Chuyển về "An toàn · Gọn" để dùng đủ 90 lệnh & PvP.`,
  };
}

let activeVersionRef = CONFIG.version;
const stdinRl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
stdinRl.on('line', (line) => {
  const trimmed = String(line || '').trim();
  if (!trimmed.startsWith('__CMD__:')) return;
  let payload;
  try { payload = JSON.parse(trimmed.slice('__CMD__:'.length)); } catch { return; }
  const reqId = payload?.reqId;
  const cmd = String(payload?.command || '');
  const startedAt = Date.now();
  const result = executeEngineCommand(cmd, activeVersionRef);
  if (reqId) {
    process.stdout.write(
      `__CMD_RES__:${JSON.stringify({
        reqId,
        ok: Boolean(result.ok),
        command: cmd,
        message: result.message || null,
        error: result.error || null,
        data: result.data,
        duration_ms: Math.max(0, Date.now() - startedAt),
      })}\n`
    );
  }
});

async function runZeroDecodeSession(username, connectVersion) {
  if (sessionInProgress) {
    return { reason: 'singleton_busy', durationMs: 0, spawnedOnce: false, duplicateLogin: false, versionUsed: connectVersion };
  }
  sessionInProgress = true;
  activeVersionRef = connectVersion;

  try {
    const sinceClose = lastSocketClosedAt > 0 ? Date.now() - lastSocketClosedAt : 5000;
    if (sinceClose < 4500) {
      await sleep(4500 - sinceClose);
    }
    if (shuttingDown) {
      return { reason: 'shutdown', durationMs: 0, spawnedOnce: false, duplicateLogin: false, versionUsed: connectVersion };
    }

    const sessionProfile = createVanillaSessionProfile({
      hostProfile: CONFIG.hostProfile,
      chunkBatchMax: CONFIG.chunkBatchMax,
    });

    const world = CONFIG.loadMap ? createLeanWorld(connectVersion, { maxRadius: CONFIG.maxChunkRadius }) : null;
    activeWorld = world;
    state.entities.clear();
    state.goalTarget = null;
    state.lastAreaLabel = '';
    state.lastChunkX = null;
    state.lastChunkZ = null;
    state.homePos = null;
    state.jumpTicksLeft = 0;
    state.jumpStepX = null;
    state.jumpStepZ = null;
    state.goalStartedAt = 0;
    state.goalProgressAt = 0;
    state.lastGoalLogAt = 0;
    state.syncPauseUntil = 0;
    state.syncCount = 0;

    log(
      'CONNECT',
      `[${CONFIG.loadMap ? 'CoreZero v2 · Có map' : 'Zero-Decode AFK'}] ${CONFIG.host}:${CONFIG.port} v${connectVersion} "${username}" [view=${sessionProfile.viewDistance}, chunk/tick ≤${sessionProfile.chunkBatchMax}${world ? `, giữ r≤${CONFIG.maxChunkRadius} chunk` : ''}]...`
    );

    return await new Promise((resolve) => {
      const startedAt = Date.now();
      let spawnedOnce = false;
      let duplicateLogin = false;
      let settled = false;
      let lastKickReason = '';
      let tickTimer = null;
      let stateTimer = null;
      let mapTimer = null;
      let statsTimer = null;

      const client = mc.createClient({
        host: CONFIG.host,
        port: CONFIG.port,
        username,
        version: connectVersion,
        auth: 'offline',
        keepAlive: true,
        checkTimeoutInterval: 60000,
      });
      activeClient = client;

      const filterMode = CONFIG.loadMap ? 'hybrid' : 'aggressive';
      const filter = attachZeroDecodeFilter(client, connectVersion, filterMode, { log });
      activeFilter = filter;

      const cleanupTimers = () => {
        if (tickTimer) { clearInterval(tickTimer); tickTimer = null; }
        if (stateTimer) { clearInterval(stateTimer); stateTimer = null; }
        if (mapTimer) { clearInterval(mapTimer); mapTimer = null; }
        if (statsTimer) { clearInterval(statsTimer); statsTimer = null; }
      };

      const finish = (reason) => {
        if (settled) return;
        settled = true;
        cleanupTimers();
        state.alive = false;
        emitModState();
        emitStatsLog();
        try { filter.detach(); } catch { /* ignore */ }
        try { client.removeAllListeners(); } catch { /* ignore */ }
        try { client.end('Closing session'); } catch { /* ignore */ }
        if (activeClient === client) activeClient = null;
        if (activeFilter === filter) activeFilter = null;
        if (activeWorld === world) activeWorld = null;
        if (world) world.clear();
        state.entities.clear();
        lastSocketClosedAt = Date.now();
        resolve({
          reason: lastKickReason || reason || 'disconnected',
          durationMs: Date.now() - startedAt,
          spawnedOnce,
          duplicateLogin,
          versionUsed: connectVersion,
        });
      };

      const sendSettings = () => {
        try {
          const payload = {
            locale: sessionProfile.locale,
            viewDistance: sessionProfile.viewDistance,
            chatFlags: 0,
            chatColors: true,
            skinParts: sessionProfile.skinPartsMask,
            mainHand: 1,
            enableTextFiltering: false,
            enableServerListing: true,
          };
          if (isVersion121Plus(connectVersion)) {
            payload.particleStatus = 'minimal';
          }
          client.write('settings', payload);
        } catch { /* ignore */ }
      };

      const stepCoreZeroTick = () => {
        if (!state.alive || !state.hasPosition || client.state !== 'play') return;
        const now = Date.now();

        // Không tải map: chỉ gửi đồng bộ đứng yên nhẹ định kỳ
        if (!world) {
          if (now % 5000 < 120) sendPositionLook(client, connectVersion);
          return;
        }

        // Chỉ xử lý vật lý/di chuyển khi chunk dưới chân đã nạp xong (tránh rơi xuyên đất / kick floating)
        if (!world.hasChunkAt(state.x, state.z)) return;

        // Tạm nghỉ sau khi server kéo vị trí về (rubberband)
        if (now < state.syncPauseUntil) return;

        // 1. Dọn chunk xa mỗi khi bot bước sang chunk mới
        const ccx = Math.floor(state.x) >> 4;
        const ccz = Math.floor(state.z) >> 4;
        if (state.lastChunkX !== ccx || state.lastChunkZ !== ccz) {
          state.lastChunkX = ccx;
          state.lastChunkZ = ccz;
          world.evictFarChunks(state.x, state.z);
        }

        // 1b. Hoàn tất cung nhảy lên bậc +1 block đúng vật lý: nhấc Y lên trên mặt bậc trước, rồi mới tiến ngang
        if (state.jumpTicksLeft > 0) {
          state.jumpTicksLeft -= 1;
          const remaining = state.jumpTicksLeft;
          if (remaining === 2) {
            state.y = state.jumpTargetY - 0.25;
            state.onGround = false;
          } else if (remaining === 1) {
            state.y = state.jumpTargetY + 0.08;
            state.onGround = false;
            if (state.jumpStepX !== null && state.jumpStepZ !== null) {
              if (world.hasFootprintHeadroom(state.jumpStepX, state.jumpTargetY, state.jumpStepZ)) {
                state.x = state.jumpStepX;
                state.z = state.jumpStepZ;
              }
            }
          } else {
            state.y = state.jumpTargetY;
            state.onGround = true;
            state.lastStableY = state.y;
            state.jumpStepX = null;
            state.jumpStepZ = null;
          }
          sendPositionLook(client, connectVersion);
          return;
        }

        // 2. Trọng lực gọn theo đúng mặt đế hitbox ±0.29 (không rơi xuyên góc block)
        const footSupport = world.hasFootprintSupport(state.x, state.y - 0.12, state.z);
        if (!footSupport) {
          const snapY = Math.floor(state.y - 0.35) + 1;
          if (world.hasFootprintSupport(state.x, state.y - 0.35, state.z) && snapY <= state.y) {
            state.y = snapY;
            state.onGround = true;
            state.lastStableY = state.y;
          } else {
            state.y -= 0.28;
            state.onGround = false;
          }
          sendPositionLook(client, connectVersion);
          return;
        }
        state.onGround = true;
        state.lastStableY = state.y;

        // 3. Ghi nhận khu vực định kỳ
        if (now - state.lastAreaLoggedAt >= 6000) {
          const sum = world.summarizeArea(state.x, state.y, state.z);
          if (sum.label !== state.lastAreaLabel) {
            state.lastAreaLabel = sum.label;
            state.lastAreaLoggedAt = now;
            log('AREA', `${sum.label} (${sum.dominantMaterial}, sky=${sum.skyPct}%)`);
          }
        }

        // 4. Vung tay ngẫu nhiên tự nhiên
        if (CONFIG.enableAttack && now >= state.nextAttackAt) {
          state.nextAttackAt = now + (CONFIG.minAttackSec + Math.random() * (CONFIG.maxAttackSec - CONFIG.minAttackSec)) * 1000;
          try { client.write('arm_animation', { hand: 0 }); } catch { /* ignore */ }
        }

        // 5. Di chuyển khám phá mặt đất an toàn (kiểm tra hitbox ±0.29 ở cả chân, thân và đầu)
        if (!CONFIG.enableWander) {
          if (now % 4000 < 120) sendPositionLook(client, connectVersion);
          return;
        }

        const goalDist = state.goalTarget
          ? Math.hypot(state.goalTarget.x - state.x, state.goalTarget.z - state.z)
          : 0;
        const goalStale =
          state.goalTarget &&
          (now - state.goalStartedAt > 12000 || now - state.goalProgressAt > 4000);

        if (!state.goalTarget || goalDist <= 1.1 || goalStale) {
          const next = pickSafeWanderTarget(world);
          if (next) {
            state.goalTarget = next;
            state.goalStartedAt = now;
            state.goalProgressAt = now;
            state.goalBestDist = Math.hypot(next.x - state.x, next.z - state.z);
            if (now - state.lastGoalLogAt >= 3000) {
              state.lastGoalLogAt = now;
              log('GOAL', next.label);
            }
          } else {
            state.goalTarget = null;
            if (now % 4000 < 120) sendPositionLook(client, connectVersion);
            return;
          }
        }

        const dx = state.goalTarget.x - state.x;
        const dz = state.goalTarget.z - state.z;
        const dist = Math.hypot(dx, dz);
        if (dist > 0.05) {
          const stepLen = Math.min(0.22, dist);
          const nx = state.x + (dx / dist) * stepLen;
          const nz = state.z + (dz / dist) * stepLen;
          const standY = world.findStandableY(nx, nz, state.y, 1);

          // Xoay đầu mượt lượng tử theo bước chuột GCD
          const desiredYawDeg = (-Math.atan2(dx, dz) * 180) / Math.PI;
          const deltaYaw = wrapDegDelta(desiredYawDeg - state.yaw);
          const turn = Math.max(-18, Math.min(18, deltaYaw));
          const gcd = Math.max(0.05, sessionProfile.gcdDeg || 0.12);
          state.yaw = wrapDegDelta(state.yaw + Math.round(turn / gcd) * gcd);
          state.pitch = Math.max(-12, Math.min(12, state.pitch * 0.85));

          // An toàn 1: nếu vị trí (nx, nz) có mặt phẳng đi được ngay ở độ cao hiện tại -> bước ngang (giữ nguyên Y nếu mép đế vẫn chạm block cũ)
          if (world.hasFootprintHeadroom(nx, state.y, nz)) {
            if (world.hasFootprintSupport(nx, state.y - 0.12, nz)) {
              state.x = nx;
              state.z = nz;
              state.onGround = true;
              state.lastStableY = state.y;
            } else if (standY !== null && state.y - standY <= 1.05) {
              // Toàn bộ 4 góc đế đã rời khỏi mép bậc cao -> thả rơi tự nhiên xuống bậc thấp
              state.x = nx;
              state.z = nz;
              state.y -= 0.25;
              state.onGround = false;
            } else {
              // Sắp bước vào hố sâu > 1 block -> đổi hướng
              state.goalTarget = null;
              sendPositionLook(client, connectVersion);
              return;
            }
            const newDist = Math.hypot(state.goalTarget.x - state.x, state.goalTarget.z - state.z);
            if (newDist < state.goalBestDist - 0.15) {
              state.goalBestDist = newDist;
              state.goalProgressAt = now;
            }
            sendPositionLook(client, connectVersion);
            return;
          }

          // An toàn 2: phía trước là bậc cao +1 block -> nhảy thẳng lên trước rồi mới bước vào
          const stepUpY = Math.floor(state.y) + 1;
          if (
            standY !== null &&
            Math.abs(standY - stepUpY) <= 0.1 &&
            world.hasFootprintHeadroom(state.x, stepUpY, state.z) &&
            world.hasFootprintHeadroom(nx, stepUpY, nz)
          ) {
            state.jumpTargetY = stepUpY;
            state.jumpStepX = nx;
            state.jumpStepZ = nz;
            state.jumpTicksLeft = 3;
            state.onGround = false;
            state.y += 0.42;
            sendPositionLook(client, connectVersion);
            return;
          }

          // Gặp tường/vách không leo được -> đổi mục tiêu ngay
          state.goalTarget = null;
          sendPositionLook(client, connectVersion);
        }
      };

      client.on('connect', () => {
        const sock = client.socket;
        if (sock) {
          try {
            sock.setNoDelay(true);
            sock.setKeepAlive(true, 10000);
          } catch { /* ignore */ }
        }
      });

      client.on('state', (newState) => {
        if (newState === 'configuration' || newState === 'play') {
          sendSettings();
        }
      });

      client.on('ping', (packet) => {
        try { client.write('pong', { id: packet.id }); } catch { /* ignore */ }
      });

      client.on('chunk_batch_finished', () => {
        try {
          client.write('chunk_batch_received', {
            chunksPerTick: Math.fround(sessionProfile.chunkBatchMax),
          });
        } catch { /* ignore */ }
      });

      client.on('add_resource_pack', (packet) => {
        try {
          if (packet?.uuid) {
            client.write('resource_pack_receive', { uuid: packet.uuid, result: 3 });
            setTimeout(() => {
              try { client.write('resource_pack_receive', { uuid: packet.uuid, result: 4 }); } catch { /* ignore */ }
              setTimeout(() => {
                try { client.write('resource_pack_receive', { uuid: packet.uuid, result: 0 }); } catch { /* ignore */ }
              }, 120);
            }, 80);
          }
        } catch { /* ignore */ }
      });

      if (world) {
        client.on('map_chunk', (packet) => {
          world.loadChunkPacket(packet);
        });
        client.on('unload_chunk', (packet) => {
          const cx = packet?.chunkX ?? packet?.x;
          const cz = packet?.chunkZ ?? packet?.z;
          if (Number.isInteger(cx) && Number.isInteger(cz)) {
            world.unloadChunk(cx, cz);
          }
        });
        client.on('block_change', (packet) => {
          world.applyBlockChangePacket(packet);
        });
        client.on('multi_block_change', (packet) => {
          world.applyMultiBlockChangePacket(packet);
        });

        client.on('spawn_entity', (packet) => {
          if (!packet || packet.entityId === undefined) return;
          const meta = world.registry.entities ? world.registry.entities[packet.type] : null;
          const kind = classifyEntityName(meta?.name);
          if (!kind) return;
          if (state.entities.size > 200) {
            const firstKey = state.entities.keys().next().value;
            if (firstKey !== undefined) state.entities.delete(firstKey);
          }
          state.entities.set(packet.entityId, {
            kind,
            name: meta?.name || 'entity',
            x: Number(packet.x) || 0,
            y: Number(packet.y) || 0,
            z: Number(packet.z) || 0,
          });
        });
        client.on('rel_entity_move', (packet) => {
          const ent = state.entities.get(packet?.entityId);
          if (!ent) return;
          ent.x += (Number(packet.dX) || 0) / 4096;
          ent.y += (Number(packet.dY) || 0) / 4096;
          ent.z += (Number(packet.dZ) || 0) / 4096;
        });
        client.on('entity_move_look', (packet) => {
          const ent = state.entities.get(packet?.entityId);
          if (!ent) return;
          ent.x += (Number(packet.dX) || 0) / 4096;
          ent.y += (Number(packet.dY) || 0) / 4096;
          ent.z += (Number(packet.dZ) || 0) / 4096;
        });
        client.on('entity_teleport', (packet) => {
          const ent = state.entities.get(packet?.entityId);
          if (!ent) return;
          if (typeof packet.x === 'number') ent.x = packet.x;
          if (typeof packet.y === 'number') ent.y = packet.y;
          if (typeof packet.z === 'number') ent.z = packet.z;
        });
        client.on('entity_destroy', (packet) => {
          if (!Array.isArray(packet?.entityIds)) return;
          for (const id of packet.entityIds) state.entities.delete(id);
        });
      }

      client.on('login', (packet) => {
        state.username = username;
        state.alive = true;
        if (packet?.worldState?.name) {
          state.dimension = String(packet.worldState.name).replace(/^minecraft:/, '');
        } else if (packet?.worldName) {
          state.dimension = String(packet.worldName).replace(/^minecraft:/, '');
        }
        if (world) {
          const isNether = state.dimension.includes('nether');
          world.setDimensionBounds(isNether ? 0 : -64, isNether ? 256 : 384);
        }
        if (!spawnedOnce) {
          spawnedOnce = true;
          state.nextAttackAt = Date.now() + 2500;
          log(
            'BOT',
            `Đã vào game với tên "${username}" (${CONFIG.loadMap ? 'CoreZero v2 có tải map' : 'Zero-Decode AFK'} v${connectVersion}).`
          );
          emitModState();
          tickTimer = setInterval(stepCoreZeroTick, world ? 100 : 1000);
          stateTimer = setInterval(emitModState, 1500);
          mapTimer = setInterval(emitMapSnapshot, world ? 2500 : 6000);
          statsTimer = setInterval(emitStatsLog, 15000);
        }
      });

      client.on('position', (packet) => {
        const flags = packet?.flags;
        const isRel = (bit, key) => {
          if (flags && typeof flags === 'object') return Boolean(flags[key]);
          if (typeof flags === 'number') return Boolean(flags & bit);
          return false;
        };
        const prevX = state.x;
        const prevY = state.y;
        const prevZ = state.z;
        const hadPos = state.hasPosition;
        state.x = isRel(0x01, 'x') ? state.x + (packet.x || 0) : (packet.x ?? state.x);
        state.y = isRel(0x02, 'y') ? state.y + (packet.y || 0) : (packet.y ?? state.y);
        state.z = isRel(0x04, 'z') ? state.z + (packet.z || 0) : (packet.z ?? state.z);
        state.yaw = isRel(0x08, 'yRot') ? state.yaw + (packet.yaw || 0) : (packet.yaw ?? state.yaw);
        state.pitch = isRel(0x10, 'xRot') ? state.pitch + (packet.pitch || 0) : (packet.pitch ?? state.pitch);
        state.hasPosition = true;
        state.onGround = true;
        state.lastStableY = state.y;
        state.jumpTicksLeft = 0;
        state.jumpStepX = null;
        state.jumpStepZ = null;

        if (hadPos) {
          const shift = Math.hypot(state.x - prevX, state.y - prevY, state.z - prevZ);
          if (shift >= 0.6) {
            state.syncCount += 1;
            state.goalTarget = null;
            state.syncPauseUntil = Date.now() + 1200;
            if (Date.now() - state.lastSyncLogAt >= 5000) {
              state.lastSyncLogAt = Date.now();
              const footBlock = world ? (world.getBlockTrait(state.x, state.y - 0.12, state.z)?.name || 'none') : 'nomap';
              const failInfo = world ? ` fail=${world.getStats().chunksFailedTotal}` : '';
              log(
                'SYNC',
                `Server chỉnh vị trí #${state.syncCount}: (${prevX.toFixed(1)},${prevY.toFixed(1)},${prevZ.toFixed(1)})→(${state.x.toFixed(1)},${state.y.toFixed(1)},${state.z.toFixed(1)}) foot=${footBlock}${failInfo}`
              );
            }
          }
        }

        if (!state.homePos) {
          state.homePos = { x: state.x, y: state.y, z: state.z };
        }
        try {
          if (packet?.teleportId !== undefined) {
            client.write('teleport_confirm', { teleportId: packet.teleportId });
          }
          sendPositionLook(client, connectVersion);
        } catch { /* ignore */ }
      });

      client.on('update_health', (packet) => {
        if (typeof packet?.health === 'number') state.hp = packet.health;
        if (typeof packet?.food === 'number') state.food = packet.food;
        if (state.hp <= 0 && CONFIG.enableRespawn && !shuttingDown) {
          state.alive = false;
          state.goalTarget = null;
          setTimeout(() => {
            try {
              if (client.state === 'play') client.write('client_command', { actionId: 0 });
            } catch { /* ignore */ }
          }, 2000);
        } else if (state.hp > 0) {
          state.alive = true;
        }
      });

      client.on('player_info_update', (packet) => {
        if (!Array.isArray(packet?.data)) return;
        for (const item of packet.data) {
          const uuid = item?.uuid;
          const name = item?.player?.name;
          if (uuid && name) state.players.set(uuid, name);
        }
      });

      client.on('player_info_remove', (packet) => {
        if (!Array.isArray(packet?.players)) return;
        for (const uuid of packet.players) state.players.delete(uuid);
      });

      client.on('system_chat', (packet) => {
        if (packet?.isActionBar) return;
        const text = extractPlainText(packet?.content).trim();
        if (text) log('CHAT', text.slice(0, 240));
      });

      client.on('player_chat', (packet) => {
        const text = String(packet?.plainMessage || '').trim();
        const sender = extractPlainText(packet?.networkName).trim();
        if (text) log('CHAT', sender ? `<${sender}> ${text.slice(0, 220)}` : text.slice(0, 240));
      });

      client.on('kick_disconnect', (packet) => {
        lastKickReason = extractPlainText(packet?.reason) || 'kicked';
        duplicateLogin = isDuplicateLoginReason(lastKickReason);
        log('KICK', lastKickReason);
        finish('kicked');
      });

      client.on('disconnect', (packet) => {
        lastKickReason = extractPlainText(packet?.reason) || 'disconnected';
        duplicateLogin = isDuplicateLoginReason(lastKickReason);
        log('DISCONNECT', lastKickReason);
        finish('disconnected');
      });

      client.on('error', (err) => {
        log('WARN', `Lỗi socket ${CONFIG.engineMode}: ${err?.message || err}`);
      });

      client.on('end', (reason) => {
        finish(reason || 'ended');
      });
    });
  } finally {
    sessionInProgress = false;
  }
}

async function main() {
  const cpuCount = Math.max(1, os.cpus().length || 1);
  const totalMemMb = Math.round(os.totalmem() / 1048576);
  const username = CONFIG.randomUsername ? generateRealisticUsername() : sanitizeUsername(CONFIG.customUsername);
  state.username = username;

  log(
    'CONFIG',
    `${CONFIG.loadMap ? 'CoreZero v2 (CÓ MAP, KHÔNG Mineflayer)' : 'Zero-Decode AFK'} | ${CONFIG.host}:${CONFIG.port} | v${CONFIG.version} | ${CONFIG.hostProfile} (${cpuCount}c/${totalMemMb}M)`
  );
  log(
    'CONFIG',
    `user=${username} | ${CONFIG.loadMap ? `giữ chunk r≤${CONFIG.maxChunkRadius}, bỏ ánh sáng/biome/tile-entity, đi bộ+nhảy+tránh hố+radar` : 'bỏ map, chỉ giữ mạng/chat'}`
  );

  let activeVersion = CONFIG.version;
  let fellBack = false;
  let attempt = 0;

  while (!shuttingDown && getRemainingSessionMs() > 5000) {
    const res = await runZeroDecodeSession(username, activeVersion);
    if (shuttingDown) break;
    if (res.duplicateLogin) {
      log('ANTI-LOOP', 'Phát hiện đăng nhập trùng tên — tạm dừng 35s trước khi thử lại.');
      await sleep(35000);
      continue;
    }
    if (!res.spawnedOnce && !fellBack && isVersion121Plus(activeVersion)) {
      fellBack = true;
      activeVersion = '1.20.4';
      log('FALLBACK', 'Không vào được ở v1.21.4 — tự hạ xuống v1.20.4 để thử lại.');
      await sleep(5000);
      continue;
    }
    if (res.durationMs >= 120000) attempt = 0;
    const steps = [10, 20, 40, 60, 90, 120];
    const delaySec = steps[Math.min(attempt, steps.length - 1)];
    attempt += 1;
    log('RECONNECT', `Phiên kết thúc (${res.reason}). Kết nối lại sau ${delaySec}s...`);
    await sleep(delaySec * 1000);
  }
}

if (require.main === module) {
  process.on('SIGINT', () => {
    shuttingDown = true;
    if (activeClient) {
      try { activeClient.end('SIGINT'); } catch { /* ignore */ }
    }
    setTimeout(() => process.exit(0), 500);
  });
  process.on('SIGTERM', () => {
    shuttingDown = true;
    if (activeClient) {
      try { activeClient.end('SIGTERM'); } catch { /* ignore */ }
    }
    setTimeout(() => process.exit(0), 500);
  });

  main().catch((err) => {
    log('FATAL', err?.stack || String(err));
    process.exit(1);
  });
}
