import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type NextFunction, type Request, type Response } from 'express';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const requireFromEsm = createRequire(import.meta.url);

type EngineMode = 'mineflayer_lean' | 'corezero_world' | 'experimental_zerodecode' | 'mineflayer_full';

interface BotConfigPayload {
  host: string;
  port: string;
  version: string;
  play_minutes: string;
  random_username: boolean;
  custom_username: string;
  enable_attack: boolean;
  min_attack_sec: string;
  max_attack_sec: string;
  enable_wander: boolean;
  enable_respawn: boolean;
  enable_mob_combat: boolean;
  enable_chat_commands: boolean;
  command_owners: string;
  enable_spawn_chest: boolean;
  engine_mode?: EngineMode;
  exclude_usernames?: string[];
}

interface BotLogEntry {
  id: number;
  timestamp: string;
  stream: 'stdout' | 'stderr' | 'system';
  message: string;
}

interface BotSessionRecord {
  id: number;
  host: string;
  port: string;
  version: string;
  play_minutes: string;
  status: 'initializing' | 'running' | 'completed' | 'stopped' | 'error';
  started_at: string;
  ended_at: string | null;
  exit_code: number | null;
}

interface BotMapEntity {
  kind: 'zombie' | 'creeper' | 'player' | 'animal' | 'hostile';
  name: string;
  x: number;
  y: number;
  z: number;
}

interface BotMapGoal {
  type: string;
  label: string;
  state: string;
  x: number;
  y: number;
  z: number;
}

interface BotMapTerrain {
  cx: number;
  cz: number;
  radius: number;
  cells: string;
}

interface BotActiveTask {
  id: number;
  type: string;
  state: string;
  summary: string;
  blockName: string | null;
  collected: number;
  targetCount: number | null;
  requester: string | null;
  waitingOffline: boolean;
  targetPos: { x: number; y: number; z: number } | null;
  startedAt: number;
}

interface BotMapSnapshot {
  username: string;
  x: number;
  y: number;
  z: number;
  yaw: number;
  health: number;
  food: number;
  openSky: boolean;
  inWater: boolean;
  area?: {
    kind: string;
    label: string;
    dominantMaterial: string;
    dwellScore: number;
  } | null;
  home: { x: number; y: number; z: number } | null;
  goal: BotMapGoal | null;
  task: BotActiveTask | null;
  path: Array<[number, number]>;
  entities: BotMapEntity[];
  terrain: BotMapTerrain | null;
  trail: Array<[number, number]>;
  updatedAt: number;
}

interface ModBotArmorState {
  helmet: string | null;
  chestplate: string | null;
  leggings: string | null;
  boots: string | null;
  offhand: string | null;
}

interface ModBotState {
  username: string;
  bot_username?: string;
  alive: boolean;
  hp: number;
  maxHp: number;
  food: number;
  oxygen: number;
  totemCount: number;
  gappleCount: number;
  waterBuckets: number;
  pearls: number;
  crystals: number;
  obsidian: number;
  blocks: number;
  emptySlots: number;
  usedSlots?: number;
  totalSlots?: number;
  heldItem: string | null;
  armorCount: number;
  armor?: ModBotArmorState;
  dimension: string;
  x: number | null;
  y: number | null;
  z: number | null;
  pingMs: number | null;
  pvpMode: boolean;
  pvpStyle: string;
  pvpSkills: Record<string, boolean>;
  huntTarget: string | null;
  bodyguardTarget: string | null;
  assistTarget?: string | null;
  afkMode?: boolean;
  activeTask: BotActiveTask | null;
  owners: string[];
  whisperCommand: string;
  updatedAt: number;
}

interface ModCommandDescriptor {
  name: string;
  aliases: string[];
  category: string;
  syntax: string;
  description: string;
  apiSupported: boolean;
  adminOnly: boolean;
}

interface ModClientRecord {
  id: string;
  modName: string;
  modVersion: string;
  playerName: string | null;
  channel: string;
  connectedAt: number;
  lastSeenAt: number;
}

interface ModSseClientEntry {
  res: Response;
  instanceId: string;
  channel: string;
  botFilter: string | null;
}

interface CommandDispatchResult {
  ok: boolean;
  status?: RuntimeStatus;
  command: string;
  message: string | null;
  error: string | null;
  duration_ms: number;
  bot_name?: string | null;
  items?: Array<{ name: string; count: number }>;
  lines?: string[];
  data?: unknown;
  state: ModBotState | null;
}

type RuntimeStatus = 'stopped' | 'initializing' | 'running';

const MAX_LOGS = 250;
const MAX_HISTORY = 10;
const MAX_MAP_TRAIL = 75;
const MAP_TELEMETRY_PREFIX = '__MAP2D__:';
const MOD_STATE_PREFIX = '__MOD_STATE__:';
const CMD_RES_PREFIX = '__CMD_RES__:';
const MOD_BRIDGE_PROTOCOL_VERSION = 2;
const MAX_MOD_SSE_CLIENTS = 12;
const MOD_CLIENT_IDLE_MS = 5 * 60 * 1000;

let activeChild: ChildProcessWithoutNullStreams | null = null;
let isSpawningBot = false;
let lastChildExitedAt = 0;
const MIN_SESSION_RESTART_GAP_MS = 3500;
let runtimeStatus: RuntimeStatus = 'stopped';
let currentStartedAt: string | null = null;
let activeConfig: BotConfigPayload | null = null;
let activeSessionId: number | null = null;
let lastError: string | null = null;
let lastDiagSummary: string | null = null;
let lastZeroDecodeSummary: string | null = null;
let lastExitCode: number | null = null;
let stopRequested = false;
let forceKillTimer: ReturnType<typeof setTimeout> | null = null;

interface SystemMetricsSnapshot {
  server_cpu_pct: number;
  server_rss_mb: number;
  host_used_mb: number;
  host_total_mb: number;
  host_cpu_count: number;
  bot_cpu_pct: number | null;
  bot_rss_mb: number | null;
  bot_heap_mb: number | null;
  bot_metrics_at: number | null;
}

interface BotLogMetricSample {
  cpuPct: number;
  rssMb: number;
  heapMb: number;
  updatedAt: number;
}

let lastBotLogMetrics: BotLogMetricSample | null = null;
let lastServerCpuSample: { usage: NodeJS.CpuUsage; hr: bigint; pct: number } | null = null;
let lastBotProcSample: {
  pid: number;
  cpuTicks: number;
  hr: bigint;
  cpuPct: number | null;
  rssMb: number | null;
  updatedAt: number;
} | null = null;

const LINUX_CLK_TCK = 100;
const LINUX_PAGE_BYTES = 4096;

function parseBotMetricsLine(line: string): void {
  const m = line.match(/cpu=([\d.]+)%\s+rss=([\d.]+)M\s+heap=([\d.]+)M/);
  if (!m) return;
  const cpuPct = Number(m[1]);
  const rssMb = Number(m[2]);
  const heapMb = Number(m[3]);
  if (!Number.isFinite(cpuPct) || !Number.isFinite(rssMb) || !Number.isFinite(heapMb)) return;
  lastBotLogMetrics = {
    cpuPct,
    rssMb,
    heapMb,
    updatedAt: Date.now(),
  };
}

function readLinuxProcSample(pid: number): { cpuTicks: number; rssMb: number } | null {
  try {
    const statRaw = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    const closeParen = statRaw.lastIndexOf(')');
    if (closeParen < 0) return null;
    const fields = statRaw.slice(closeParen + 2).trim().split(/\s+/);
    // utime = field[11], stime = field[12] after ') <state>'
    const utime = Number(fields[11]);
    const stime = Number(fields[12]);
    if (!Number.isFinite(utime) || !Number.isFinite(stime)) return null;

    const statmRaw = fs.readFileSync(`/proc/${pid}/statm`, 'utf8');
    const rssPages = Number(statmRaw.trim().split(/\s+/)[1]);
    if (!Number.isFinite(rssPages) || rssPages < 0) return null;

    return {
      cpuTicks: utime + stime,
      rssMb: Math.round(((rssPages * LINUX_PAGE_BYTES) / 1048576) * 10) / 10,
    };
  } catch {
    return null;
  }
}

function collectSystemMetrics(): SystemMetricsSnapshot {
  const nowHr = process.hrtime.bigint();
  const cpuCount = Math.max(1, os.cpus().length || 1);
  const totalMemMb = Math.max(0, Math.round(os.totalmem() / 1048576));
  const freeMemMb = Math.max(0, Math.round(os.freemem() / 1048576));
  const hostUsedMb = Math.max(0, totalMemMb - freeMemMb);
  const serverRssMb = Math.round((process.memoryUsage().rss / 1048576) * 10) / 10;

  // CPU% thực của tiến trình server (làm mới tối đa 1 lần / giây để tránh nhiễu)
  let serverCpuPct = lastServerCpuSample?.pct ?? 0;
  if (!lastServerCpuSample) {
    lastServerCpuSample = { usage: process.cpuUsage(), hr: nowHr, pct: 0 };
  } else {
    const elapsedSec = Number(nowHr - lastServerCpuSample.hr) / 1e9;
    if (elapsedSec >= 0.8) {
      const delta = process.cpuUsage(lastServerCpuSample.usage);
      const usedSec = (delta.user + delta.system) / 1e6;
      const pct = Math.min(100 * cpuCount, Math.max(0, (usedSec / elapsedSec) * 100));
      serverCpuPct = Math.round(pct * 10) / 10;
      lastServerCpuSample = { usage: process.cpuUsage(), hr: nowHr, pct: serverCpuPct };
    }
  }

  let botCpuPct: number | null = null;
  let botRssMb: number | null = null;
  let botHeapMb: number | null = null;
  let botMetricsAt: number | null = null;

  const botPid = activeChild?.pid;
  if (botPid && runtimeStatus !== 'stopped') {
    const procNow = readLinuxProcSample(botPid);
    if (procNow) {
      if (!lastBotProcSample || lastBotProcSample.pid !== botPid) {
        lastBotProcSample = {
          pid: botPid,
          cpuTicks: procNow.cpuTicks,
          hr: nowHr,
          cpuPct: lastBotLogMetrics?.cpuPct ?? null,
          rssMb: procNow.rssMb,
          updatedAt: Date.now(),
        };
      } else {
        const elapsedSec = Number(nowHr - lastBotProcSample.hr) / 1e9;
        let nextCpuPct = lastBotProcSample.cpuPct;
        if (elapsedSec >= 0.8) {
          const deltaTicks = Math.max(0, procNow.cpuTicks - lastBotProcSample.cpuTicks);
          const cpuSec = deltaTicks / LINUX_CLK_TCK;
          nextCpuPct = Math.round(Math.min(100 * cpuCount, (cpuSec / elapsedSec) * 100) * 10) / 10;
          lastBotProcSample = {
            pid: botPid,
            cpuTicks: procNow.cpuTicks,
            hr: nowHr,
            cpuPct: nextCpuPct,
            rssMb: procNow.rssMb,
            updatedAt: Date.now(),
          };
        } else {
          lastBotProcSample.rssMb = procNow.rssMb;
          lastBotProcSample.updatedAt = Date.now();
        }
      }
      botCpuPct = lastBotProcSample.cpuPct;
      botRssMb = lastBotProcSample.rssMb;
      botMetricsAt = lastBotProcSample.updatedAt;
    }

    if (lastBotLogMetrics) {
      botHeapMb = lastBotLogMetrics.heapMb;
      if (botCpuPct === null) botCpuPct = lastBotLogMetrics.cpuPct;
      if (botRssMb === null) botRssMb = lastBotLogMetrics.rssMb;
      if (botMetricsAt === null) botMetricsAt = lastBotLogMetrics.updatedAt;
    }
  }

  return {
    server_cpu_pct: serverCpuPct,
    server_rss_mb: serverRssMb,
    host_used_mb: hostUsedMb,
    host_total_mb: totalMemMb,
    host_cpu_count: cpuCount,
    bot_cpu_pct: botCpuPct,
    bot_rss_mb: botRssMb,
    bot_heap_mb: botHeapMb,
    bot_metrics_at: botMetricsAt,
  };
}

let nextLogId = 1;
let nextSessionId = 1;
const logBuffer: BotLogEntry[] = [];
const sessionHistory: BotSessionRecord[] = [];
let latestMapSnapshot: BotMapSnapshot | null = null;
let latestModState: ModBotState | null = null;
const mapTrail: Array<[number, number]> = [];

// Hàng đợi ánh xạ phản hồi lệnh hai chiều (__CMD__ -> __CMD_RES__)
interface PendingCmdEntry {
  command: string;
  startedAt: number;
  resolve: (res: CommandDispatchResult) => void;
  timer: ReturnType<typeof setTimeout>;
}
const pendingCmdRequests = new Map<string, PendingCmdEntry>();
// Hàng đợi tuần tự chống rơi/chồng lệnh khi Plugin/App gọi dồn dập hoặc batch
let commandDispatchChain: Promise<void> = Promise.resolve();
let queuedCommandCount = 0;

// Quản lý Mod client kết nối trực tiếp & luồng SSE thời gian thực
const modSseClients = new Set<ModSseClientEntry>();
const connectedModClients = new Map<string, ModClientRecord>();
const modRequestChannelMap = new WeakMap<Request, string>();
let lastModPingAt: number | null = null;
let lastSseStateBroadcastAt = 0;

// Rate limiter trượt gọn nhẹ theo IP cho /api/mod/*
const modRateLimitMap = new Map<string, number[]>();

const INSTANCE_TAG_REGEX = /^[A-Za-z0-9_.-]{1,32}$/;

function normalizeInstanceSlug(raw: string): string {
  const lower = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_.-]/g, '');
  if (lower === 'ai-studio' || lower === 'ai_studio' || lower === 'studio') return 'aistudio';
  if (lower === 'render-web' || lower === 'render_web') return 'render';
  return lower.slice(0, 32);
}

type HostProfileId = 'render' | 'aistudio' | 'standard';

interface HostProfileSpec {
  hostProfile: HostProfileId;
  label: string;
  cpuCount: number;
  totalMemMb: number;
  botHeapMb: number;
  viewDistanceRange: string;
  chunkBatchMax: number;
  pathMaxNodes: number;
  mapGridRadius: number;
  combatTickMs: number;
  maxLogs: number;
  maxMapTrail: number;
  modBroadcastMinMs: number;
}

function getInstanceId(): string {
  const envId = normalizeInstanceSlug(process.env.BOT_INSTANCE_ID || process.env.BOT_CHANNEL || '');
  if (envId) return envId;
  if (process.env.RENDER === 'true' || Boolean(process.env.RENDER_SERVICE_ID)) return 'render';
  const appUrl = String(process.env.APP_URL || '').toLowerCase();
  if (process.env.K_SERVICE || appUrl.includes('run.app') || appUrl.includes('ai.studio')) return 'aistudio';
  return 'default';
}

function getInstanceLabel(): string {
  const custom = String(process.env.BOT_INSTANCE_LABEL || '').trim().slice(0, 32);
  if (custom) return custom;
  const id = getInstanceId();
  if (id === 'render') return 'Render';
  if (id === 'aistudio') return 'AI Studio';
  return id;
}

function getHostProfile(): HostProfileId {
  const explicit = String(process.env.HOST_PROFILE || '').trim().toLowerCase();
  if (explicit === 'render' || explicit === 'render-web' || explicit === 'render_web') return 'render';
  if (explicit === 'aistudio' || explicit === 'ai-studio' || explicit === 'ai_studio' || explicit === 'studio') {
    return 'aistudio';
  }
  if (explicit === 'standard' || explicit === 'vps' || explicit === 'local' || explicit === 'full') {
    return 'standard';
  }

  const instanceId = getInstanceId();
  if (process.env.RENDER === 'true' || Boolean(process.env.RENDER_SERVICE_ID) || instanceId === 'render') {
    return 'render';
  }
  const appUrl = String(process.env.APP_URL || '').toLowerCase();
  if (
    Boolean(process.env.K_SERVICE) ||
    appUrl.includes('run.app') ||
    appUrl.includes('ai.studio') ||
    instanceId === 'aistudio'
  ) {
    return 'aistudio';
  }
  return 'standard';
}

function getHostProfileSpec(): HostProfileSpec {
  const hostProfile = getHostProfile();
  const cpuCount = Math.max(1, os.cpus().length || 1);
  const totalMemMb = Math.max(0, Math.round(os.totalmem() / 1048576));
  const scaledHeapMb = totalMemMb >= 2048 ? 512 : totalMemMb >= 1024 ? 384 : 256;

  if (hostProfile === 'render') {
    return {
      hostProfile,
      label: 'Render (siêu nhẹ)',
      cpuCount,
      totalMemMb,
      botHeapMb: 200,
      viewDistanceRange: '4-6',
      chunkBatchMax: 4.0,
      pathMaxNodes: 380,
      mapGridRadius: 10,
      combatTickMs: 60,
      maxLogs: 180,
      maxMapTrail: 60,
      modBroadcastMinMs: 450,
    };
  }
  if (hostProfile === 'aistudio') {
    const aiStudioHeapMb = totalMemMb >= 2048 ? 768 : scaledHeapMb;
    return {
      hostProfile,
      label: 'AI Studio (nâng cao ≤6 chunk)',
      cpuCount,
      totalMemMb,
      botHeapMb: aiStudioHeapMb,
      viewDistanceRange: '6',
      chunkBatchMax: 32.0,
      pathMaxNodes: 2400,
      mapGridRadius: 25,
      combatTickMs: 25,
      maxLogs: 800,
      maxMapTrail: 260,
      modBroadcastMinMs: 150,
    };
  }
  return {
    hostProfile,
    label: 'VPS / Tiêu chuẩn (≤6 chunk)',
    cpuCount,
    totalMemMb,
    botHeapMb: scaledHeapMb,
    viewDistanceRange: '6',
    chunkBatchMax: 64.0,
    pathMaxNodes: 1100,
    mapGridRadius: 20,
    combatTickMs: 35,
    maxLogs: 800,
    maxMapTrail: 240,
    modBroadcastMinMs: 150,
  };
}

function getLockedBotName(): string | null {
  const raw = String(process.env.BOT_LOCKED_NAME || process.env.BOT_ALLOWED_NAME || '').trim();
  if (!raw) return null;
  return BEDROCK_PLAYER_NAME_REGEX.test(raw) ? raw : null;
}

function getConfiguredModApiKey(): string {
  return String(process.env.MOD_API_KEY || '').trim();
}

function constantTimeSecretMatch(provided: string, expected: string): boolean {
  const hashA = crypto.createHash('sha256').update(provided, 'utf8').digest();
  const hashB = crypto.createHash('sha256').update(expected, 'utf8').digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

function extractModApiKeyFromHeaders(req: Request): string {
  const authHeader = req.header('authorization') || '';
  if (authHeader.toLowerCase().startsWith('bearer ')) {
    return authHeader.slice(7).trim();
  }
  const directHeader = req.header('x-mod-key') || '';
  return directHeader.trim();
}

function splitKeyAndInlineTag(rawProvided: string): { secret: string; tag: string | null } {
  const hashIdx = rawProvided.lastIndexOf('#');
  const atIdx = rawProvided.lastIndexOf('@');
  const idx = Math.max(hashIdx, atIdx);
  if (idx > 0 && idx < rawProvided.length - 1) {
    const tag = rawProvided.slice(idx + 1).trim();
    if (INSTANCE_TAG_REGEX.test(tag)) {
      return { secret: rawProvided.slice(0, idx), tag };
    }
  }
  return { secret: rawProvided, tag: null };
}

function extractRequestedInstance(
  body: Record<string, unknown> | null,
  query?: Record<string, unknown>,
  req?: Request
): string {
  const hInst = req
    ? req.header('x-bot-instance') || req.header('x-bot-channel') || req.header('x-instance-id') || ''
    : '';
  const qInst =
    typeof query?.instance === 'string'
      ? query.instance
      : typeof query?.instance_id === 'string'
        ? query.instance_id
        : typeof query?.channel === 'string'
          ? query.channel
          : typeof query?.node === 'string'
            ? query.node
            : '';
  const bInst =
    typeof body?.instance_id === 'string'
      ? body.instance_id
      : typeof body?.instance === 'string'
        ? body.instance
        : typeof body?.channel === 'string'
          ? body.channel
          : typeof body?.node === 'string'
            ? body.node
            : '';
  return String(hInst || bInst || qInst || '').trim();
}

// Chấp nhận cả tên Java và tên Bedrock/Geyser có dấu "." ở đầu (VD: Ngocmuiten hoặc .Ngocmuiten)
const BEDROCK_PLAYER_NAME_REGEX = /^\.?[A-Za-z0-9_]{3,16}$/;

function normalizePlayerKey(name: string): string {
  return String(name || '').trim().replace(/^\.+/, '').toLowerCase();
}

function getActiveBotName(): string | null {
  return latestModState?.bot_username || latestModState?.username || null;
}

function getActiveBotsList(): string[] {
  const name = getActiveBotName();
  return name && runtimeStatus !== 'stopped' ? [name] : [];
}

function getActiveBotsDetail(): Array<{
  bot_name: string;
  status: RuntimeStatus;
  session_id: number | null;
  alive: boolean;
  hp: number | null;
  dimension: string | null;
  pingMs: number | null;
}> {
  const name = getActiveBotName();
  if (!name || runtimeStatus === 'stopped') return [];
  return [
    {
      bot_name: name,
      status: runtimeStatus,
      session_id: activeSessionId,
      alive: Boolean(latestModState?.alive),
      hp: latestModState ? latestModState.hp : null,
      dimension: latestModState?.dimension ?? null,
      pingMs: latestModState?.pingMs ?? null,
    },
  ];
}

function extractRequestedBotName(body: Record<string, unknown> | null, query?: Record<string, unknown>): string {
  const qBot =
    typeof query?.bot === 'string'
      ? query.bot
      : typeof query?.bot_name === 'string'
        ? query.bot_name
        : typeof query?.expected_bot === 'string'
          ? query.expected_bot
          : '';
  const bBot =
    typeof body?.bot_name === 'string'
      ? body.bot_name
      : typeof body?.botName === 'string'
        ? body.botName
        : typeof body?.expected_bot === 'string'
          ? body.expected_bot
          : typeof body?.bot === 'string'
            ? body.bot
            : '';
  return (bBot || qBot || '').trim();
}

function getPreferredBotName(): string | null {
  return getLockedBotName() || getActiveBotName() || (activeConfig && !activeConfig.random_username ? activeConfig.custom_username : null);
}

function matchesInlineTag(tag: string): boolean {
  const normalizedTag = normalizeInstanceSlug(tag);
  const currentId = getInstanceId();
  if (normalizedTag && normalizedTag === currentId) return true;
  if (BEDROCK_PLAYER_NAME_REGEX.test(tag)) {
    const tagKey = normalizePlayerKey(tag);
    const locked = getLockedBotName();
    if (locked && normalizePlayerKey(locked) === tagKey) return true;
    const active = getActiveBotName();
    if (active && runtimeStatus !== 'stopped' && normalizePlayerKey(active) === tagKey) return true;
    const pref = getPreferredBotName();
    if (pref && normalizePlayerKey(pref) === tagKey) return true;
  }
  return false;
}

function getRequestChannel(req: Request): string {
  return modRequestChannelMap.get(req) || getInstanceId();
}

let cachedCommandRegistry: ModCommandDescriptor[] | null = null;
function getCommandRegistryCatalog(): ModCommandDescriptor[] {
  if (cachedCommandRegistry) return cachedCommandRegistry;
  try {
    const engineMod = requireFromEsm('./bot/commandEngine.js') as {
      COMMAND_REGISTRY?: ModCommandDescriptor[];
    };
    if (Array.isArray(engineMod?.COMMAND_REGISTRY)) {
      cachedCommandRegistry = engineMod.COMMAND_REGISTRY;
      return cachedCommandRegistry;
    }
  } catch {
    // fallback empty if module unavailable
  }
  return [];
}

function checkBotSelectorMatch(
  requestedBot: unknown,
  options?: { allowWhenStopped?: boolean }
): { ok: true } | { ok: false; error: string; wrongBot?: boolean } {
  if (typeof requestedBot !== 'string' || !requestedBot.trim()) {
    return { ok: true };
  }
  const clean = requestedBot.trim();
  if (!BEDROCK_PLAYER_NAME_REGEX.test(clean)) {
    return { ok: false, error: 'Tên bot_name không hợp lệ (3–16 ký tự chữ, số, _ hoặc dấu . ở đầu).' };
  }
  const reqKey = normalizePlayerKey(clean);
  const lockedName = getLockedBotName();
  const activeName = getActiveBotName();

  if (activeName && runtimeStatus !== 'stopped') {
    if (normalizePlayerKey(activeName) !== reqKey) {
      return {
        ok: false,
        wrongBot: true,
        error: `Không tìm thấy bot "${clean}" trên luồng "${getInstanceId()}". Bot đang chạy hiện tại: ${activeName}.`,
      };
    }
    return { ok: true };
  }

  if (lockedName) {
    if (normalizePlayerKey(lockedName) !== reqKey) {
      return {
        ok: false,
        wrongBot: true,
        error: `Luồng "${getInstanceId()}" (${getInstanceLabel()}) đang khóa riêng cho bot "${lockedName}", không nhận "${clean}".`,
      };
    }
    // Tên bot khớp với khóa luồng nhưng bot đang tắt -> để endpoint xử lý trả 409 "Bot chưa chạy" (wrong_bot: false)
    return { ok: true };
  }

  if (options?.allowWhenStopped) {
    return { ok: true };
  }

  return { ok: false, error: `Hiện không có bot "${clean}" đang chạy trên luồng "${getInstanceId()}".` };
}

function sendBotMismatch(
  res: Response,
  botCheck: { ok: false; error: string; wrongBot?: boolean },
  extra?: Record<string, unknown>
): void {
  res.status(botCheck.wrongBot ? 409 : 404).json({
    ok: false,
    wrong_bot: Boolean(botCheck.wrongBot),
    instance_id: getInstanceId(),
    instance_label: getInstanceLabel(),
    active_bot_name: getActiveBotName(),
    locked_bot_name: getLockedBotName(),
    status: runtimeStatus,
    error: botCheck.error,
    bots: getActiveBotsList(),
    state: null,
    ...(extra || {}),
  });
}

let cachedRuntimeGuards: {
  parseDirectedCommand: (raw: string) => { selector: string | null; command: string; hasPrefix: boolean };
  matchesInstanceOrBot: (
    selector: string,
    ctx: { instanceId?: string; botName?: string | null; lockedBotName?: string | null; preferredBotName?: string | null }
  ) => { ok: boolean; wrongBot: boolean; reason: string | null };
} | null = null;

function getRuntimeGuards() {
  if (!cachedRuntimeGuards) {
    cachedRuntimeGuards = requireFromEsm('./bot/runtimeGuards.js');
  }
  return cachedRuntimeGuards!;
}

function normalizeModState(raw: ModBotState | null): ModBotState | null {
  if (!raw || typeof raw !== 'object') return null;
  const botName = String(raw.bot_username || raw.username || '');
  const emptySlots = Number(raw.emptySlots ?? 0);
  const totalSlots = Number(raw.totalSlots ?? 36);
  const usedSlots = Number(raw.usedSlots ?? Math.max(0, Math.min(totalSlots, totalSlots - emptySlots)));
  return {
    ...raw,
    username: botName,
    bot_username: botName,
    usedSlots,
    totalSlots,
    armor: raw.armor ?? {
      helmet: null,
      chestplate: null,
      leggings: null,
      boots: null,
      offhand: null,
    },
    assistTarget: raw.assistTarget ?? null,
    afkMode: Boolean(raw.afkMode),
  };
}

let cachedSupportedVersions: { list: string[]; max: string; mineflayerVersion: string } | null = null;
function getSupportedMineflayerVersions(): { list: string[]; max: string; mineflayerVersion: string } {
  if (cachedSupportedVersions) return cachedSupportedVersions;
  try {
    const mf = requireFromEsm('mineflayer') as { testedVersions?: string[] };
    const mfPkg = requireFromEsm('mineflayer/package.json') as { version?: string };
    const list = Array.isArray(mf?.testedVersions) ? mf.testedVersions.map(String) : ['1.20.4'];
    const semverLike = list.filter((v) => /^\d+\.\d+(?:\.\d+)?$/.test(v));
    const max = semverLike[semverLike.length - 1] || '1.20.4';
    cachedSupportedVersions = {
      list,
      max,
      mineflayerVersion: String(mfPkg?.version || 'unknown'),
    };
  } catch {
    cachedSupportedVersions = { list: ['1.20.4'], max: '1.20.4', mineflayerVersion: 'unknown' };
  }
  return cachedSupportedVersions;
}

function isVersionSupportedByMineflayer(version: string): { ok: boolean; max: string; mineflayerVersion: string } {
  const info = getSupportedMineflayerVersions();
  const clean = version.trim();
  if (info.list.includes(clean)) {
    return { ok: true, max: info.max, mineflayerVersion: info.mineflayerVersion };
  }
  try {
    const mcData = requireFromEsm('minecraft-data') as (ver: string) => unknown;
    if (mcData(clean)) {
      return { ok: true, max: info.max, mineflayerVersion: info.mineflayerVersion };
    }
  } catch {
    // unsupported version
  }
  return { ok: false, max: info.max, mineflayerVersion: info.mineflayerVersion };
}

function requireModAuth(req: Request, res: Response, next: NextFunction): void {
  const expectedKey = getConfiguredModApiKey();
  const provided = extractModApiKeyFromHeaders(req);
  let keyTag: string | null = null;

  if (expectedKey) {
    if (!provided) {
      res.status(401).json({
        ok: false,
        status: runtimeStatus,
        error: 'Thiếu hoặc sai khóa kết nối Mod (gửi qua header Authorization: Bearer <key> hoặc X-Mod-Key).',
      });
      return;
    }
    if (!constantTimeSecretMatch(provided, expectedKey)) {
      const split = splitKeyAndInlineTag(provided);
      if (!split.tag || !constantTimeSecretMatch(split.secret, expectedKey)) {
        res.status(401).json({
          ok: false,
          status: runtimeStatus,
          error: 'Thiếu hoặc sai khóa kết nối Mod (gửi qua header Authorization: Bearer <key> hoặc X-Mod-Key).',
        });
        return;
      }
      keyTag = split.tag;
    }
  } else if (provided) {
    const split = splitKeyAndInlineTag(provided);
    if (split.tag) {
      keyTag = split.tag;
    }
  }

  const currentInstanceId = getInstanceId();
  const currentLabel = getInstanceLabel();
  res.setHeader('X-Bot-Instance', currentInstanceId);
  res.setHeader('X-Bot-Channel', currentInstanceId);

  const bodyObj =
    req.body && typeof req.body === 'object' && !Array.isArray(req.body)
      ? (req.body as Record<string, unknown>)
      : null;
  const explicitInstance = extractRequestedInstance(bodyObj, req.query as Record<string, unknown>, req);

  if (explicitInstance) {
    if (!INSTANCE_TAG_REGEX.test(explicitInstance)) {
      res.status(400).json({
        ok: false,
        status: runtimeStatus,
        instance_id: currentInstanceId,
        error: 'Giá trị instance/channel không hợp lệ (1–32 ký tự chữ, số, _, -, .).',
      });
      return;
    }
    const requestedSlug = normalizeInstanceSlug(explicitInstance);
    if (requestedSlug !== currentInstanceId) {
      res.status(409).json({
        ok: false,
        wrong_instance: true,
        status: runtimeStatus,
        current_instance: currentInstanceId,
        current_label: currentLabel,
        requested_instance: explicitInstance,
        bot_name: getActiveBotName(),
        locked_bot_name: getLockedBotName(),
        bots: getActiveBotsList(),
        error: `Yêu cầu dành cho luồng "${explicitInstance}" nhưng máy chủ này là "${currentInstanceId}" (${currentLabel}).`,
      });
      return;
    }
    modRequestChannelMap.set(req, requestedSlug);
  } else if (keyTag) {
    if (!matchesInlineTag(keyTag)) {
      res.status(409).json({
        ok: false,
        wrong_instance: true,
        status: runtimeStatus,
        current_instance: currentInstanceId,
        current_label: currentLabel,
        requested_instance: keyTag,
        bot_name: getActiveBotName(),
        locked_bot_name: getLockedBotName(),
        bots: getActiveBotsList(),
        error: `Khóa có gắn luồng "${keyTag}" nhưng máy chủ này là "${currentInstanceId}" (${currentLabel})${getPreferredBotName() ? ` (bot: ${getPreferredBotName()})` : ''}.`,
      });
      return;
    }
    modRequestChannelMap.set(req, normalizeInstanceSlug(keyTag) || currentInstanceId);
  } else {
    modRequestChannelMap.set(req, currentInstanceId);
  }

  next();
}

function getClientIp(req: Request): string {
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

function checkModRateLimit(req: Request, res: Response, maxPerMinute = 90): boolean {
  const ip = getClientIp(req);
  const now = Date.now();
  const windowStart = now - 60000;
  let bucket = modRateLimitMap.get(ip);
  if (!bucket) {
    bucket = [];
    modRateLimitMap.set(ip, bucket);
  }
  while (bucket.length > 0 && bucket[0] < windowStart) {
    bucket.shift();
  }
  if (bucket.length >= maxPerMinute) {
    res.status(429).json({
      ok: false,
      error: 'Mod gửi yêu cầu quá nhanh — vui lòng giảm nhịp gọi API trong giây lát.',
    });
    return false;
  }
  bucket.push(now);
  if (modRateLimitMap.size > 128) {
    for (const [k, list] of modRateLimitMap.entries()) {
      if (list.length === 0 || list[list.length - 1] < windowStart) {
        modRateLimitMap.delete(k);
      }
    }
  }
  return true;
}

function pruneIdleModClients(now = Date.now()): void {
  for (const [id, rec] of connectedModClients.entries()) {
    if (now - rec.lastSeenAt > MOD_CLIENT_IDLE_MS) {
      connectedModClients.delete(id);
    }
  }
  while (connectedModClients.size > 20) {
    const oldest = connectedModClients.keys().next().value;
    if (!oldest) break;
    connectedModClients.delete(oldest);
  }
}

function registerOrTouchModClient(
  modName: string,
  modVersion: string,
  playerName: string | null,
  channel?: string
): ModClientRecord {
  const now = Date.now();
  pruneIdleModClients(now);
  const resolvedChannel = normalizeInstanceSlug(channel || getInstanceId()) || getInstanceId();
  const key = `${resolvedChannel}|${modName.toLowerCase()}|${(playerName || 'anon').toLowerCase()}`;
  const existing = connectedModClients.get(key);
  if (existing) {
    existing.modVersion = modVersion;
    existing.lastSeenAt = now;
    return existing;
  }
  const rec: ModClientRecord = {
    id: crypto.randomBytes(6).toString('hex'),
    modName,
    modVersion,
    playerName,
    channel: resolvedChannel,
    connectedAt: now,
    lastSeenAt: now,
  };
  connectedModClients.set(key, rec);
  return rec;
}

function broadcastModEvent(eventName: string, payload: unknown): void {
  if (modSseClients.size === 0) return;
  const instanceId = getInstanceId();
  const instanceLabel = getInstanceLabel();
  const enriched =
    payload && typeof payload === 'object' && !Array.isArray(payload)
      ? { instance_id: instanceId, instance_label: instanceLabel, ...(payload as Record<string, unknown>) }
      : payload;
  const payloadBotName =
    enriched && typeof enriched === 'object'
      ? String(
          (enriched as Record<string, unknown>).bot_name ||
            ((enriched as Record<string, unknown>).state as Record<string, unknown> | null)?.bot_username ||
            ((enriched as Record<string, unknown>).state as Record<string, unknown> | null)?.username ||
            ''
        ).trim()
      : '';
  const payloadBotKey = payloadBotName ? normalizePlayerKey(payloadBotName) : '';
  const shouldFilterByBot = eventName === 'state' || eventName === 'command_result';

  let defaultFrame = '';
  try {
    defaultFrame = `event: ${eventName}\ndata: ${JSON.stringify(enriched)}\n\n`;
  } catch {
    return;
  }
  for (const clientEntry of modSseClients) {
    if (shouldFilterByBot && clientEntry.botFilter && payloadBotKey && payloadBotKey !== clientEntry.botFilter) {
      continue;
    }
    try {
      clientEntry.res.write(defaultFrame);
    } catch {
      modSseClients.delete(clientEntry);
    }
  }
}

function buildModBridgePublicSummary() {
  pruneIdleModClients();
  const hostSpec = getHostProfileSpec();
  return {
    protocol_version: MOD_BRIDGE_PROTOCOL_VERSION,
    instance_id: getInstanceId(),
    instance_label: getInstanceLabel(),
    host_profile: hostSpec.hostProfile,
    cpu_count: hostSpec.cpuCount,
    total_mem_mb: hostSpec.totalMemMb,
    bot_heap_mb: hostSpec.botHeapMb,
    view_distance_range: hostSpec.viewDistanceRange,
    chunk_batch_max: hostSpec.chunkBatchMax,
    path_max_nodes: hostSpec.pathMaxNodes,
    map_grid_radius: hostSpec.mapGridRadius,
    combat_tick_ms: hostSpec.combatTickMs,
    max_logs: hostSpec.maxLogs,
    max_map_trail: hostSpec.maxMapTrail,
    engine_mode: activeConfig?.engine_mode || 'mineflayer_lean',
    last_zerodecode: lastZeroDecodeSummary,
    locked_bot_name: getLockedBotName(),
    auth_required: Boolean(getConfiguredModApiKey()),
    sse_clients: modSseClients.size,
    active_mods: Array.from(connectedModClients.values()).map((m) => ({
      modName: m.modName,
      modVersion: m.modVersion,
      playerName: m.playerName,
      channel: m.channel,
      lastSeenAt: m.lastSeenAt,
    })),
    last_mod_ping_at: lastModPingAt,
    bot_state: latestModState,
  };
}

function rejectAllPendingCommands(reason: string): void {
  for (const [reqId, entry] of pendingCmdRequests.entries()) {
    clearTimeout(entry.timer);
    pendingCmdRequests.delete(reqId);
    entry.resolve({
      ok: false,
      command: entry.command,
      message: null,
      error: reason,
      duration_ms: Math.max(0, Date.now() - entry.startedAt),
      state: latestModState,
    });
  }
}

function resetMapTelemetry(): void {
  latestMapSnapshot = null;
  latestModState = null;
  mapTrail.length = 0;
}

function ingestMapTelemetryLine(line: string): boolean {
  if (!line.startsWith(MAP_TELEMETRY_PREFIX)) return false;
  try {
    const raw = JSON.parse(line.slice(MAP_TELEMETRY_PREFIX.length)) as Omit<BotMapSnapshot, 'trail'>;
    if (typeof raw?.x !== 'number' || typeof raw?.z !== 'number') return true;

    const lastPt = mapTrail[mapTrail.length - 1];
    const maxMapTrail = getHostProfileSpec().maxMapTrail || MAX_MAP_TRAIL;
    if (!lastPt || Math.hypot(raw.x - lastPt[0], raw.z - lastPt[1]) >= 0.7) {
      mapTrail.push([raw.x, raw.z]);
      if (mapTrail.length > maxMapTrail) {
        mapTrail.splice(0, mapTrail.length - maxMapTrail);
      }
    }

    latestMapSnapshot = {
      ...raw,
      trail: mapTrail.slice(),
    };
  } catch {
    // ignore malformed telemetry frame
  }
  return true;
}

function ingestModStateLine(line: string): boolean {
  if (!line.startsWith(MOD_STATE_PREFIX)) return false;
  try {
    const parsed = JSON.parse(line.slice(MOD_STATE_PREFIX.length)) as ModBotState;
    if (!parsed || typeof parsed !== 'object') return true;
    latestModState = normalizeModState(parsed);
    const now = Date.now();
    const minBroadcastMs = getHostProfileSpec().modBroadcastMinMs || 320;
    if (now - lastSseStateBroadcastAt >= minBroadcastMs) {
      lastSseStateBroadcastAt = now;
      broadcastModEvent('state', {
        status: runtimeStatus,
        session_id: activeSessionId,
        server_time: now,
        bot_name: getActiveBotName(),
        state: latestModState,
      });
    }
  } catch {
    // ignore malformed mod telemetry frame
  }
  return true;
}

function ingestCommandResultLine(line: string): boolean {
  if (!line.startsWith(CMD_RES_PREFIX)) return false;
  try {
    const raw = JSON.parse(line.slice(CMD_RES_PREFIX.length)) as {
      reqId?: string;
      ok?: boolean;
      command?: string;
      message?: string | null;
      error?: string | null;
      items?: Array<{ name: string; count: number }>;
      lines?: string[];
      data?: unknown;
      state?: ModBotState | null;
    };
    if (raw.state && typeof raw.state === 'object') {
      latestModState = normalizeModState(raw.state);
    }
    const reqId = typeof raw.reqId === 'string' ? raw.reqId : '';
    const entry = reqId ? pendingCmdRequests.get(reqId) : undefined;
    if (entry) {
      clearTimeout(entry.timer);
      pendingCmdRequests.delete(reqId);
      const result: CommandDispatchResult = {
        ok: Boolean(raw.ok),
        status: runtimeStatus,
        command: raw.command || entry.command,
        message: typeof raw.message === 'string' ? raw.message : null,
        error: typeof raw.error === 'string' ? raw.error : null,
        duration_ms: Math.max(0, Date.now() - entry.startedAt),
        bot_name: getActiveBotName(),
        ...(Array.isArray(raw.items) ? { items: raw.items } : {}),
        ...(Array.isArray(raw.lines) ? { lines: raw.lines } : {}),
        ...(raw.data !== undefined ? { data: raw.data } : {}),
        state: latestModState,
      };
      entry.resolve(result);
      broadcastModEvent('command_result', result);
    }
  } catch {
    // ignore malformed command result frame
  }
  return true;
}

function sanitizeCommandInput(rawCommand: unknown): string {
  const str = typeof rawCommand === 'string' ? rawCommand : '';
  let cleaned = str.replace(/[\r\n\0-\x1f\x7f]/g, ' ').trim();
  if (cleaned && !cleaned.startsWith('!') && !cleaned.startsWith('/')) {
    cleaned = `!${cleaned}`;
  }
  if (cleaned.length > 256) {
    cleaned = cleaned.slice(0, 256).trimEnd();
  }
  return cleaned;
}

function dispatchCommandToBotNow(
  cleanedCommand: string,
  sender: string | null,
  source: 'web' | 'mod_bridge',
  timeoutMs = 2500
): Promise<CommandDispatchResult> {
  const startedAt = Date.now();
  if (!activeChild || !activeChild.stdin || !activeChild.stdin.writable) {
    return Promise.resolve({
      ok: false,
      status: runtimeStatus,
      command: cleanedCommand,
      message: null,
      error: 'Bot hiện chưa chạy. Hãy bấm BẬT BOT trước khi gửi lệnh.',
      duration_ms: 0,
      bot_name: getActiveBotName(),
      state: latestModState,
    });
  }

  if (pendingCmdRequests.size >= 64) {
    return Promise.resolve({
      ok: false,
      status: runtimeStatus,
      command: cleanedCommand,
      message: null,
      error: 'Hàng đợi lệnh tới bot đang đầy, vui lòng thử lại sau giây lát.',
      duration_ms: 0,
      bot_name: getActiveBotName(),
      state: latestModState,
    });
  }

  const reqId = `${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
  return new Promise<CommandDispatchResult>((resolve) => {
    const timer = setTimeout(() => {
      pendingCmdRequests.delete(reqId);
      resolve({
        ok: true,
        status: runtimeStatus,
        command: cleanedCommand,
        message: 'Đã chuyển lệnh tới tiến trình bot (đang xử lý).',
        error: null,
        duration_ms: Math.max(0, Date.now() - startedAt),
        bot_name: getActiveBotName(),
        state: latestModState,
      });
    }, timeoutMs);

    pendingCmdRequests.set(reqId, {
      command: cleanedCommand,
      startedAt,
      resolve,
      timer,
    });

    try {
      const frame = `__CMD__:${JSON.stringify({
        reqId,
        command: cleanedCommand,
        sender: sender || null,
        source,
      })}\n`;
      activeChild!.stdin.write(frame);
      const originLabel = source === 'mod_bridge' ? 'Mod Bridge' : 'bảng web';
      pushLog(
        'system',
        `Đã gửi lệnh từ ${originLabel}: ${cleanedCommand}${sender ? ` (người yêu cầu: ${sender})` : ''}`
      );
    } catch (err) {
      clearTimeout(timer);
      pendingCmdRequests.delete(reqId);
      resolve({
        ok: false,
        status: runtimeStatus,
        command: cleanedCommand,
        message: null,
        error: err instanceof Error ? err.message : 'Không thể chuyển lệnh tới tiến trình bot.',
        duration_ms: Math.max(0, Date.now() - startedAt),
        bot_name: getActiveBotName(),
        state: latestModState,
      });
    }
  });
}

function dispatchCommandToBot(
  cleanedCommand: string,
  sender: string | null,
  source: 'web' | 'mod_bridge',
  timeoutMs = 2500
): Promise<CommandDispatchResult> {
  if (queuedCommandCount >= 64) {
    return Promise.resolve({
      ok: false,
      status: runtimeStatus,
      command: cleanedCommand,
      message: null,
      error: 'Hàng đợi lệnh đang đầy (tối đa 64 lệnh chờ). Vui lòng thử lại sau giây lát.',
      duration_ms: 0,
      bot_name: getActiveBotName(),
      state: latestModState,
    });
  }
  queuedCommandCount += 1;
  const run = async (): Promise<CommandDispatchResult> => {
    try {
      return await dispatchCommandToBotNow(cleanedCommand, sender, source, timeoutMs);
    } finally {
      queuedCommandCount = Math.max(0, queuedCommandCount - 1);
    }
  };
  const nextPromise = commandDispatchChain.then(run, run);
  commandDispatchChain = nextPromise.then(
    () => undefined,
    () => undefined
  );
  return nextPromise;
}

function pushLog(stream: 'stdout' | 'stderr' | 'system', message: string): void {
  const cleaned = message.replace(/\r/g, '').trimEnd();
  if (!cleaned) return;
  logBuffer.push({
    id: nextLogId++,
    timestamp: new Date().toISOString(),
    stream,
    message: cleaned,
  });
  const maxLogs = getHostProfileSpec().maxLogs || MAX_LOGS;
  if (logBuffer.length > maxLogs) {
    logBuffer.splice(0, logBuffer.length - maxLogs);
  }
}

function updateSessionRecord(
  sessionId: number,
  patch: Partial<Pick<BotSessionRecord, 'status' | 'ended_at' | 'exit_code'>>
): void {
  const found = sessionHistory.find((s) => s.id === sessionId);
  if (found) {
    Object.assign(found, patch);
  }
}

function validateConfig(body: unknown): { ok: true; data: BotConfigPayload } | { ok: false; error: string } {
  if (!body || typeof body !== 'object') {
    return { ok: false, error: 'Dữ liệu cấu hình không hợp lệ.' };
  }

  const raw = body as Record<string, unknown>;
  const host = String(raw.host ?? 'crossplayvn.seedloaf.gg').trim();
  if (!host || host.length > 253 || !/^[a-zA-Z0-9.-]+$/.test(host)) {
    return { ok: false, error: 'Địa chỉ máy chủ (Host) không hợp lệ.' };
  }

  const portNum = Number(raw.port ?? 25565);
  if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
    return { ok: false, error: 'Cổng (Port) phải là số nguyên từ 1 đến 65535.' };
  }

  const version = String(raw.version ?? '1.20.4').trim();
  if (!version || version.length > 20 || !/^[0-9a-zA-Z._-]+$/.test(version)) {
    return { ok: false, error: 'Phiên bản Minecraft không hợp lệ.' };
  }

  const playMinutes = Number(raw.play_minutes ?? 60);
  if (!Number.isFinite(playMinutes) || playMinutes < 1 || playMinutes > 21600) {
    return { ok: false, error: 'Thời gian treo phải từ 1 phút đến 21.600 phút (360 giờ).' };
  }

  const randomUsername = Boolean(raw.random_username ?? true);
  const customUsername = String(raw.custom_username ?? 'MinhKhoi_09').trim();
  if (!randomUsername && !/^[A-Za-z0-9_]{3,16}$/.test(customUsername)) {
    return {
      ok: false,
      error: 'Tên tùy chỉnh chỉ gồm chữ cái, số, dấu gạch dưới (_) và dài 3–16 ký tự.',
    };
  }

  const enableAttack = Boolean(raw.enable_attack ?? true);
  const minAttackSec = Number(raw.min_attack_sec ?? 0.5);
  const maxAttackSec = Number(raw.max_attack_sec ?? 30);
  if (enableAttack) {
    if (!Number.isFinite(minAttackSec) || minAttackSec < 0.2 || minAttackSec > 300) {
      return { ok: false, error: 'Độ trễ vung tay tối thiểu phải từ 0.2 đến 300 giây.' };
    }
    if (!Number.isFinite(maxAttackSec) || maxAttackSec < minAttackSec || maxAttackSec > 600) {
      return { ok: false, error: 'Độ trễ vung tay tối đa phải lớn hơn hoặc bằng tối thiểu (tối đa 600 giây).' };
    }
  }

  const enableWander = Boolean(raw.enable_wander ?? true);
  const enableRespawn = Boolean(raw.enable_respawn ?? true);
  const enableMobCombat = Boolean(raw.enable_mob_combat ?? true);
  const enableChatCommands = Boolean(raw.enable_chat_commands ?? true);
  const enableSpawnChest = Boolean(raw.enable_spawn_chest ?? true);
  const engineMode: EngineMode = 'mineflayer_lean';

  const rawOwners = String(raw.command_owners ?? '').trim();
  const parsedOwners = rawOwners
    ? rawOwners
        .split(/[,\s]+/)
        .map((s) => s.trim())
        .filter(Boolean)
    : [];
  for (const owner of parsedOwners) {
    if (!BEDROCK_PLAYER_NAME_REGEX.test(owner)) {
      return {
        ok: false,
        error: `Tên người được phép ra lệnh "${owner}" không hợp lệ (3–16 ký tự chữ, số, _ hoặc dấu . ở đầu cho Bedrock).`,
      };
    }
  }
  const commandOwners = parsedOwners.slice(0, 12).join(', ');

  const rawExclude = raw.exclude_usernames;
  const excludeListRaw: string[] = Array.isArray(rawExclude)
    ? rawExclude.map((v) => String(v ?? '').trim())
    : typeof rawExclude === 'string' && rawExclude.trim()
      ? rawExclude
          .split(/[,\s]+/)
          .map((s) => s.trim())
      : [];
  const excludeSeen = new Set<string>();
  const excludeUsernames: string[] = [];
  for (const name of excludeListRaw) {
    if (!name || !BEDROCK_PLAYER_NAME_REGEX.test(name)) continue;
    const key = normalizePlayerKey(name);
    if (!key || excludeSeen.has(key)) continue;
    excludeSeen.add(key);
    excludeUsernames.push(name);
    if (excludeUsernames.length >= 200) break;
  }

  return {
    ok: true,
    data: {
      host,
      port: String(portNum),
      version,
      play_minutes: String(Math.round(playMinutes)),
      random_username: randomUsername,
      custom_username: customUsername || 'MinhKhoi_09',
      enable_attack: enableAttack,
      min_attack_sec: String(minAttackSec),
      max_attack_sec: String(maxAttackSec),
      enable_wander: enableWander,
      enable_respawn: enableRespawn,
      enable_mob_combat: enableMobCombat,
      enable_chat_commands: enableChatCommands,
      command_owners: commandOwners,
      enable_spawn_chest: enableSpawnChest,
      engine_mode: engineMode,
      ...(excludeUsernames.length > 0 ? { exclude_usernames: excludeUsernames } : {}),
    },
  };
}

function stopRunningBot(): boolean {
  if (!activeChild) return false;
  stopRequested = true;
  pushLog('system', 'Đang gửi tín hiệu dừng sạch tới tiến trình bot...');
  try {
    activeChild.kill('SIGTERM');
  } catch {
    // ignore
  }

  if (forceKillTimer) clearTimeout(forceKillTimer);
  const childRef = activeChild;
  forceKillTimer = setTimeout(() => {
    if (activeChild === childRef) {
      pushLog('system', 'Bot chưa thoát sau 4 giây, buộc kết thúc tiến trình.');
      try {
        childRef.kill('SIGKILL');
      } catch {
        // ignore
      }
    }
  }, 4000);

  return true;
}

async function createServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '64kb' }));
  app.use((err: unknown, _req: Request, res: Response, next: express.NextFunction) => {
    if (err instanceof SyntaxError && 'body' in (err as object)) {
      res.status(400).json({
        ok: false,
        status: runtimeStatus,
        error: 'JSON không hợp lệ hoặc bị lỗi cú pháp.',
      });
      return;
    }
    const errObj = err as { type?: string; status?: number };
    if (errObj?.type === 'entity.too.large' || errObj?.status === 413) {
      res.status(413).json({
        ok: false,
        status: runtimeStatus,
        error: 'Kích thước dữ liệu gửi lên vượt giới hạn (tối đa 64KB).',
      });
      return;
    }
    next(err);
  });

  function startBotSession(
    cfg: BotConfigPayload
  ):
    | { ok: true; session_id: number; status: RuntimeStatus }
    | { ok: false; statusCode: number; error: string; retry_after_ms?: number } {
    if (isSpawningBot || activeChild || runtimeStatus !== 'stopped') {
      return {
        ok: false,
        statusCode: 409,
        error: 'Bot đang chạy hoặc đang khởi tạo/kết nối. Hãy tắt phiên hiện tại trước khi bật phiên mới.',
      };
    }

    const sinceExitMs = lastChildExitedAt > 0 ? Date.now() - lastChildExitedAt : MIN_SESSION_RESTART_GAP_MS;
    if (sinceExitMs < MIN_SESSION_RESTART_GAP_MS) {
      const retryAfterMs = MIN_SESSION_RESTART_GAP_MS - sinceExitMs;
      return {
        ok: false,
        statusCode: 409,
        retry_after_ms: retryAfterMs,
        error: `Phiên bot cũ vừa thoát, vui lòng chờ ${(retryAfterMs / 1000).toFixed(1)}s để đóng sạch socket trước khi bật phiên mới.`,
      };
    }

    const engineMode: EngineMode = cfg.engine_mode || 'mineflayer_lean';
    const targetScriptName =
      engineMode === 'experimental_zerodecode' || engineMode === 'corezero_world'
        ? 'zeroDecodeEngine.js'
        : 'bot.js';
    const botScriptPath = path.resolve(__dirname, 'bot', targetScriptName);
    if (!fs.existsSync(botScriptPath)) {
      return {
        ok: false,
        statusCode: 500,
        error: `Không tìm thấy tệp mã nguồn bot/${targetScriptName} trên máy chủ.`,
      };
    }

    isSpawningBot = true;

    const sessionId = nextSessionId++;
    const startedAt = new Date().toISOString();

    stopRequested = false;
    lastError = null;
    lastExitCode = null;
    lastZeroDecodeSummary = null;
    lastBotLogMetrics = null;
    lastBotProcSample = null;
    resetMapTelemetry();
    runtimeStatus = 'initializing';
    currentStartedAt = startedAt;
    activeConfig = cfg;
    activeSessionId = sessionId;

    sessionHistory.unshift({
      id: sessionId,
      host: cfg.host,
      port: cfg.port,
      version: cfg.version,
      play_minutes: cfg.play_minutes,
      status: 'initializing',
      started_at: startedAt,
      ended_at: null,
      exit_code: null,
    });
    if (sessionHistory.length > MAX_HISTORY) {
      sessionHistory.length = MAX_HISTORY;
    }

    pushLog('system', `Khởi chạy phiên #${sessionId} tới ${cfg.host}:${cfg.port} (MC ${cfg.version})...`);
    broadcastModEvent('status', {
      status: runtimeStatus,
      session_id: sessionId,
      server_time: Date.now(),
      state: latestModState,
    });
    broadcastModEvent('bots', {
      bots: getActiveBotsList(),
      bots_detail: getActiveBotsDetail(),
      active_bot_name: getActiveBotName(),
      server_time: Date.now(),
    });

    const hostSpec = getHostProfileSpec();
    pushLog(
      'system',
      `Hồ sơ máy chủ: ${hostSpec.hostProfile} (${hostSpec.label}) · ${hostSpec.cpuCount} CPU · ${hostSpec.totalMemMb} MB RAM · heap ${hostSpec.botHeapMb} MB · view ${hostSpec.viewDistanceRange} · chunk/tick ≤${hostSpec.chunkBatchMax} · A* ${hostSpec.pathMaxNodes} node · radar r=${hostSpec.mapGridRadius} · phản xạ ${hostSpec.combatTickMs}ms.`
    );
    const child = spawn(process.execPath, [`--max-old-space-size=${hostSpec.botHeapMb}`, botScriptPath], {
      cwd: path.resolve(__dirname, 'bot'),
      shell: false,
      env: {
        ...process.env,
        MOD_API_KEY: '',
        NODE_OPTIONS: '',
        HOST_PROFILE: hostSpec.hostProfile,
        LOW_CPU_MODE: hostSpec.hostProfile === 'render' ? 'true' : 'false',
        ENGINE_MODE: engineMode,
        ZERODECODE_LOAD_MAP: engineMode === 'corezero_world' ? 'true' : 'false',
        HOST: cfg.host,
        PORT: cfg.port,
        MC_VERSION: cfg.version,
        PLAY_MINUTES: cfg.play_minutes,
        RANDOM_USERNAME: cfg.random_username ? 'true' : 'false',
        CUSTOM_USERNAME: cfg.custom_username,
        ENABLE_ATTACK: cfg.enable_attack ? 'true' : 'false',
        MIN_ATTACK_SEC: cfg.min_attack_sec,
        MAX_ATTACK_SEC: cfg.max_attack_sec,
        ENABLE_WANDER: cfg.enable_wander ? 'true' : 'false',
        ENABLE_RESPAWN: cfg.enable_respawn ? 'true' : 'false',
        ENABLE_MOB_COMBAT: cfg.enable_mob_combat ? 'true' : 'false',
        ENABLE_CHAT_COMMANDS: cfg.enable_chat_commands ? 'true' : 'false',
        COMMAND_OWNERS: cfg.command_owners,
        ENABLE_SPAWN_CHEST: cfg.enable_spawn_chest ? 'true' : 'false',
        EXCLUDE_USERNAMES: (cfg.exclude_usernames || []).join(','),
      },
    });

    activeChild = child;
    isSpawningBot = false;

    const MAX_STREAM_REMAINDER = 65536;
    let stdoutRemainder = '';
    child.stdout.on('data', (chunk: Buffer) => {
      stdoutRemainder += chunk.toString('utf8');
      if (stdoutRemainder.length > MAX_STREAM_REMAINDER && !stdoutRemainder.includes('\n')) {
        stdoutRemainder = stdoutRemainder.slice(-4096);
      }
      const lines = stdoutRemainder.split('\n');
      stdoutRemainder = lines.pop() ?? '';
      for (const line of lines) {
        const cleanedLine = line.replace(/\r/g, '');
        if (ingestCommandResultLine(cleanedLine)) {
          continue;
        }
        if (ingestModStateLine(cleanedLine)) {
          if (runtimeStatus === 'initializing') {
            runtimeStatus = 'running';
            updateSessionRecord(sessionId, { status: 'running' });
            broadcastModEvent('status', {
              status: runtimeStatus,
              session_id: sessionId,
              server_time: Date.now(),
              state: latestModState,
            });
          }
          continue;
        }
        if (ingestMapTelemetryLine(cleanedLine)) {
          if (runtimeStatus === 'initializing') {
            runtimeStatus = 'running';
            updateSessionRecord(sessionId, { status: 'running' });
            broadcastModEvent('status', {
              status: runtimeStatus,
              session_id: sessionId,
              server_time: Date.now(),
              state: latestModState,
            });
          }
          continue;
        }
        pushLog('stdout', cleanedLine);
        if (cleanedLine.includes('[ANTI-LOOP]') || cleanedLine.includes('[ANTI-BAN]')) {
          lastError = cleanedLine.replace(/^\[[^\]]+\]\s*/, '').slice(0, 260);
        }
        if (cleanedLine.includes('[DIAG]') || cleanedLine.includes('[PHYSICS]')) {
          lastDiagSummary = cleanedLine.replace(/^\[[^\]]+\]\s*/, '').slice(0, 320);
        }
        if (cleanedLine.includes('[ZERODECODE]')) {
          lastZeroDecodeSummary = cleanedLine.replace(/^\[[^\]]+\]\s*/, '').slice(0, 320);
          parseBotMetricsLine(cleanedLine);
        }
        if (runtimeStatus === 'initializing' && cleanedLine.includes('[BOT] Đã vào game')) {
          runtimeStatus = 'running';
          updateSessionRecord(sessionId, { status: 'running' });
          broadcastModEvent('status', {
            status: runtimeStatus,
            session_id: sessionId,
            server_time: Date.now(),
            state: latestModState,
          });
        }
      }
    });

    let stderrRemainder = '';
    child.stderr.on('data', (chunk: Buffer) => {
      stderrRemainder += chunk.toString('utf8');
      if (stderrRemainder.length > MAX_STREAM_REMAINDER && !stderrRemainder.includes('\n')) {
        stderrRemainder = stderrRemainder.slice(-4096);
      }
      const lines = stderrRemainder.split('\n');
      stderrRemainder = lines.pop() ?? '';
      for (const line of lines) {
        pushLog('stderr', line);
      }
    });

    child.on('error', (err) => {
      lastError = `Lỗi khởi chạy tiến trình bot: ${err.message}`;
      pushLog('stderr', lastError);
    });

    child.on('close', (code) => {
      if (stdoutRemainder) {
        const cleanedRem = stdoutRemainder.replace(/\r/g, '');
        if (
          !ingestCommandResultLine(cleanedRem) &&
          !ingestModStateLine(cleanedRem) &&
          !ingestMapTelemetryLine(cleanedRem)
        ) {
          pushLog('stdout', cleanedRem);
        }
      }
      if (stderrRemainder) pushLog('stderr', stderrRemainder);

      if (forceKillTimer) {
        clearTimeout(forceKillTimer);
        forceKillTimer = null;
      }

      const endedAt = new Date().toISOString();
      const finalStatus = stopRequested
        ? 'stopped'
        : code === 0
          ? 'completed'
          : 'error';

      updateSessionRecord(sessionId, {
        status: finalStatus,
        ended_at: endedAt,
        exit_code: code,
      });

      pushLog(
        'system',
        `Phiên #${sessionId} đã kết thúc (${finalStatus}, mã thoát: ${code ?? 'null'}).`
      );

      lastExitCode = code;
      lastChildExitedAt = Date.now();
      if (finalStatus === 'error') {
        lastError = `Tiến trình bot thoát bất thường (mã: ${code ?? 'null'}).`;
      }

      if (activeChild === child) {
        activeChild = null;
        isSpawningBot = false;
        runtimeStatus = 'stopped';
        currentStartedAt = null;
        activeSessionId = null;
        stopRequested = false;
        rejectAllPendingCommands('Tiến trình bot đã kết thúc.');
        lastBotLogMetrics = null;
        lastBotProcSample = null;
        resetMapTelemetry();
        broadcastModEvent('status', {
          status: runtimeStatus,
          session_id: null,
          server_time: Date.now(),
          last_error: lastError,
          last_exit_code: lastExitCode,
          state: null,
        });
        broadcastModEvent('bots', {
          bots: getActiveBotsList(),
          bots_detail: getActiveBotsDetail(),
          active_bot_name: null,
          server_time: Date.now(),
        });
      }
    });

    return { ok: true, session_id: sessionId, status: runtimeStatus };
  }

  app.get('/api/health', (_req: Request, res: Response) => {
    const activeName = getActiveBotName();
    const hostSpec = getHostProfileSpec();
    pruneIdleModClients();
    res.json({
      ok: true,
      instance_id: getInstanceId(),
      instance_label: getInstanceLabel(),
      host_profile: hostSpec.hostProfile,
      cpu_count: hostSpec.cpuCount,
      total_mem_mb: hostSpec.totalMemMb,
      bot_heap_mb: hostSpec.botHeapMb,
      view_distance_range: hostSpec.viewDistanceRange,
      chunk_batch_max: hostSpec.chunkBatchMax,
      path_max_nodes: hostSpec.pathMaxNodes,
      map_grid_radius: hostSpec.mapGridRadius,
      combat_tick_ms: hostSpec.combatTickMs,
      max_logs: hostSpec.maxLogs,
      max_map_trail: hostSpec.maxMapTrail,
      engine_mode: activeConfig?.engine_mode || 'mineflayer_lean',
      last_zerodecode: lastZeroDecodeSummary,
      locked_bot_name: getLockedBotName(),
      status: runtimeStatus,
      bot_running: runtimeStatus === 'running',
      bot_name: activeName,
      bots: getActiveBotsList(),
      active_clients: connectedModClients.size,
      queued_commands: queuedCommandCount,
      last_error: lastError,
      last_exit_code: lastExitCode,
      uptime_sec: Math.floor(process.uptime()),
      memory_mb: Math.round((process.memoryUsage().rss / (1024 * 1024)) * 10) / 10,
      mod_protocol: MOD_BRIDGE_PROTOCOL_VERSION,
      server_time: Date.now(),
    });
  });

  app.get('/api/bot/status', (_req: Request, res: Response) => {
    res.json({
      status: runtimeStatus,
      started_at: currentStartedAt,
      active_session_id: activeSessionId,
      active_config: activeConfig,
      logs: logBuffer,
      history: sessionHistory,
      map: latestMapSnapshot,
      mod_bridge: buildModBridgePublicSummary(),
      system_metrics: collectSystemMetrics(),
    });
  });

  app.post('/api/bot/start', (req: Request, res: Response) => {
    const validated = validateConfig(req.body);
    if (!validated.ok) {
      res.status(400).json({ error: validated.error });
      return;
    }

    const started = startBotSession(validated.data);
    if (!started.ok) {
      res.status(started.statusCode).json({ error: started.error });
      return;
    }

    res.status(202).json({
      ok: true,
      session_id: started.session_id,
      status: started.status,
    });
  });

  app.post('/api/bot/stop', (_req: Request, res: Response) => {
    if (!activeChild) {
      res.json({
        stopped: false,
        message: 'Hiện không có phiên bot nào đang chạy.',
      });
      return;
    }
    stopRunningBot();
    res.json({
      stopped: true,
      message: 'Đã gửi lệnh dừng bot. Bot sẽ thoát sạch trong vài giây.',
    });
  });

  app.post('/api/bot/command', async (req: Request, res: Response) => {
    if (!activeChild || !activeChild.stdin || !activeChild.stdin.writable) {
      res.status(409).json({
        error: 'Bot hiện chưa chạy. Hãy bấm BẬT BOT trước khi gửi lệnh.',
      });
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const cleanedCommand = sanitizeCommandInput(body.command);
    if (!cleanedCommand) {
      res.status(400).json({
        error: 'Lệnh không hợp lệ hoặc đang để trống.',
      });
      return;
    }

    const rawSender = typeof body.sender === 'string' ? body.sender.trim() : '';
    if (rawSender && !BEDROCK_PLAYER_NAME_REGEX.test(rawSender)) {
      res.status(400).json({
        error: 'Tên người yêu cầu không hợp lệ (3–16 ký tự chữ, số, _ hoặc dấu . ở đầu cho Bedrock).',
      });
      return;
    }

    const result = await dispatchCommandToBot(cleanedCommand, rawSender || null, 'web', 2000);
    res.json({
      ok: result.ok,
      command: result.command,
      message: result.message,
      error: result.error,
      duration_ms: result.duration_ms,
      ...(result.items ? { items: result.items } : {}),
      ...(result.data !== undefined ? { data: result.data } : {}),
    });
  });

  app.post('/api/bot/logs/clear', (_req: Request, res: Response) => {
    logBuffer.length = 0;
    res.json({ ok: true });
  });

  // =========================================================================
  // CẦU NỐI MOD TRỰC TIẾP THỜI GIAN THỰC (/api/mod/*) — Giao thức v2
  // Tối ưu cho TouchSMP Helper & Mod Minecraft kết nối trực tiếp tới Bot Server
  // =========================================================================

  // 1. Ping siêu nhẹ + đánh thức Render cold-start (không trả thông tin nhạy cảm)
  app.get('/api/mod/ping', (req: Request, res: Response) => {
    if (!checkModRateLimit(req, res, 180)) return;
    lastModPingAt = Date.now();
    const instanceId = getInstanceId();
    res.setHeader('X-Bot-Instance', instanceId);
    res.setHeader('X-Bot-Channel', instanceId);
    res.json({
      ok: true,
      protocol_version: MOD_BRIDGE_PROTOCOL_VERSION,
      instance_id: instanceId,
      instance_label: getInstanceLabel(),
      locked_bot_name: getLockedBotName(),
      server_time: lastModPingAt,
      status: runtimeStatus,
      session_id: activeSessionId,
      bot_username: latestModState?.username || null,
      auth_required: Boolean(getConfiguredModApiKey()),
    });
  });

  // 2. Bắt tay Mod Client (đăng ký phiên Mod, kiểm tra luồng instance/tên bot & năng lực máy chủ)
  app.post('/api/mod/handshake', requireModAuth, (req: Request, res: Response) => {
    if (!checkModRateLimit(req, res, 60)) return;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const modName = String(body.modName ?? 'TouchSMP')
      .replace(/[^\w.\- ]/g, '')
      .trim()
      .slice(0, 32) || 'TouchSMP';
    const modVersion = String(body.modVersion ?? '1.6.2')
      .replace(/[^\w.\-+]/g, '')
      .trim()
      .slice(0, 24) || '1.6.2';
    const rawPlayer = typeof body.playerName === 'string' ? body.playerName.trim() : '';
    if (rawPlayer && !BEDROCK_PLAYER_NAME_REGEX.test(rawPlayer)) {
      res.status(400).json({
        ok: false,
        status: runtimeStatus,
        instance_id: getInstanceId(),
        error: 'Tên người chơi Minecraft không hợp lệ (3–16 ký tự, chấp nhận dấu . ở đầu cho Bedrock).',
        state: latestModState,
      });
      return;
    }

    const requestedBot = extractRequestedBotName(body, req.query as Record<string, unknown>);
    const botCheck = checkBotSelectorMatch(requestedBot, { allowWhenStopped: true });
    if (!botCheck.ok) {
      res.status(botCheck.wrongBot ? 409 : 404).json({
        ok: false,
        wrong_bot: Boolean(botCheck.wrongBot),
        instance_id: getInstanceId(),
        instance_label: getInstanceLabel(),
        locked_bot_name: getLockedBotName(),
        status: runtimeStatus,
        error: botCheck.error,
        bots: getActiveBotsList(),
        state: null,
      });
      return;
    }

    const channel = getRequestChannel(req);
    const client = registerOrTouchModClient(modName, modVersion, rawPlayer || null, channel);
    const mfInfo = getSupportedMineflayerVersions();
    lastModPingAt = Date.now();
    pushLog(
      'system',
      `Mod ${client.modName} v${client.modVersion}${client.playerName ? ` (${client.playerName})` : ''} đã kết nối luồng "${client.channel}" (${getInstanceLabel()}, v${MOD_BRIDGE_PROTOCOL_VERSION}).`
    );

    const activeName = getActiveBotName();
    const hostSpec = getHostProfileSpec();
    res.json({
      ok: true,
      client_id: client.id,
      protocol_version: MOD_BRIDGE_PROTOCOL_VERSION,
      instance_id: getInstanceId(),
      instance_label: getInstanceLabel(),
      host_profile: hostSpec.hostProfile,
      cpu_count: hostSpec.cpuCount,
      total_mem_mb: hostSpec.totalMemMb,
      bot_heap_mb: hostSpec.botHeapMb,
      view_distance_range: hostSpec.viewDistanceRange,
      chunk_batch_max: hostSpec.chunkBatchMax,
      path_max_nodes: hostSpec.pathMaxNodes,
      map_grid_radius: hostSpec.mapGridRadius,
      combat_tick_ms: hostSpec.combatTickMs,
      max_logs: hostSpec.maxLogs,
      max_map_trail: hostSpec.maxMapTrail,
      channel: client.channel,
      locked_bot_name: getLockedBotName(),
      server_time: Date.now(),
      status: runtimeStatus,
      message:
        runtimeStatus === 'running'
          ? `Kết nối thành công luồng ${getInstanceLabel()}! Bot ${activeName || ''} đang hoạt động (mineflayer ${mfInfo.mineflayerVersion}, hỗ trợ tối đa MC ${mfInfo.max}).`.trim()
          : runtimeStatus === 'initializing'
            ? `Kết nối thành công luồng ${getInstanceLabel()}! Bot đang khởi tạo (mineflayer ${mfInfo.mineflayerVersion}, hỗ trợ tối đa MC ${mfInfo.max}).`
            : `Kết nối thành công luồng ${getInstanceLabel()}! Bot hiện đang dừng (mineflayer ${mfInfo.mineflayerVersion}, hỗ trợ tối đa MC ${mfInfo.max}).`,
      session_id: activeSessionId,
      bot_name: activeName,
      bots: getActiveBotsList(),
      bots_detail: getActiveBotsDetail(),
      active_clients: connectedModClients.size,
      queued_commands: queuedCommandCount,
      last_error: lastError,
      last_exit_code: lastExitCode,
      mineflayer_version: mfInfo.mineflayerVersion,
      max_mc_version: mfInfo.max,
      capabilities: [
        'state',
        'command_ack',
        'command_queue',
        'commands_catalog',
        'batch',
        'sse_events',
        'lifecycle',
        'restart',
        'bots_list',
        'logs',
        'inventory_endpoint',
        'players_endpoint',
        'pos_endpoint',
        'vitals_endpoint',
        'chat_endpoint',
        'typed_actions',
        'bedrock_dot_names',
        'bot_selector',
        'instance_routing',
        'inline_key_channel',
        'locked_bot_name',
        'whisper_fallback',
        'health_wakeup',
        'inventory_json',
      ],
      endpoints: {
        health: '/api/health',
        ping: '/api/mod/ping',
        handshake: '/api/mod/handshake',
        commands: '/api/mod/commands',
        bots: '/api/mod/bots',
        logs: '/api/mod/logs',
        state: '/api/mod/state',
        inventory: '/api/mod/inventory',
        players: '/api/mod/players',
        pos: '/api/mod/pos',
        vitals: '/api/mod/health',
        chat: '/api/mod/chat',
        action: '/api/mod/action',
        command: '/api/mod/command',
        batch: '/api/mod/batch',
        events: '/api/mod/events',
        start: '/api/mod/bot/start',
        stop: '/api/mod/bot/stop',
        restart: '/api/mod/bot/restart',
      },
      state: latestModState,
    });
  });

  // 2c. Danh sách bot & cấu hình đa bot cho App/Plugin
  app.get('/api/mod/bots', requireModAuth, (req: Request, res: Response) => {
    if (!checkModRateLimit(req, res, 120)) return;
    pruneIdleModClients();
    const hostSpec = getHostProfileSpec();
    res.json({
      ok: true,
      protocol_version: MOD_BRIDGE_PROTOCOL_VERSION,
      instance_id: getInstanceId(),
      instance_label: getInstanceLabel(),
      host_profile: hostSpec.hostProfile,
      cpu_count: hostSpec.cpuCount,
      total_mem_mb: hostSpec.totalMemMb,
      bot_heap_mb: hostSpec.botHeapMb,
      view_distance_range: hostSpec.viewDistanceRange,
      chunk_batch_max: hostSpec.chunkBatchMax,
      path_max_nodes: hostSpec.pathMaxNodes,
      map_grid_radius: hostSpec.mapGridRadius,
      combat_tick_ms: hostSpec.combatTickMs,
      max_logs: hostSpec.maxLogs,
      max_map_trail: hostSpec.maxMapTrail,
      channel: getRequestChannel(req),
      locked_bot_name: getLockedBotName(),
      server_time: Date.now(),
      status: runtimeStatus,
      host_mode: hostSpec.hostProfile,
      max_concurrent_bots: 1,
      active_bot_name: getActiveBotName(),
      bots: getActiveBotsList(),
      bots_detail: getActiveBotsDetail(),
      active_clients: connectedModClients.size,
      queued_commands: queuedCommandCount,
      last_error: lastError,
      last_exit_code: lastExitCode,
    });
  });

  // 2d. Lấy log gần nhất phục vụ chẩn đoán từ App/Plugin (giới hạn 1..100 dòng)
  app.get('/api/mod/logs', requireModAuth, (req: Request, res: Response) => {
    if (!checkModRateLimit(req, res, 60)) return;
    const rawLimit = Number(req.query.limit ?? 30);
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(100, Math.floor(rawLimit))) : 30;
    const logs = logBuffer.slice(-limit);
    res.json({
      ok: true,
      protocol_version: MOD_BRIDGE_PROTOCOL_VERSION,
      server_time: Date.now(),
      status: runtimeStatus,
      total: logs.length,
      logs,
    });
  });

  // 2b. Danh mục toàn bộ lệnh để App/Plugin (TouchSmpBotBridge) tự động đồng bộ
  app.get('/api/mod/commands', requireModAuth, (req: Request, res: Response) => {
    if (!checkModRateLimit(req, res, 120)) return;
    const requestedBot = extractRequestedBotName(null, req.query as Record<string, unknown>);
    const botCheck = checkBotSelectorMatch(requestedBot);
    if (requestedBot && !botCheck.ok) {
      sendBotMismatch(res, botCheck);
      return;
    }
    const commands = getCommandRegistryCatalog();
    const categories: Record<string, number> = {};
    const commandsMap: Record<
      string,
      {
        aliases: string[];
        category: string;
        syntax: string;
        description: string;
        apiSupported: boolean;
        adminOnly: boolean;
      }
    > = {};
    for (const cmd of commands) {
      categories[cmd.category] = (categories[cmd.category] || 0) + 1;
      commandsMap[`!${cmd.name}`] = {
        aliases: cmd.aliases.map((a) => `!${a}`),
        category: cmd.category,
        syntax: cmd.syntax,
        description: cmd.description,
        apiSupported: cmd.apiSupported,
        adminOnly: cmd.adminOnly,
      };
    }
    res.json({
      ok: true,
      protocol_version: MOD_BRIDGE_PROTOCOL_VERSION,
      server_time: Date.now(),
      status: runtimeStatus,
      bot_name: getActiveBotName(),
      bots: getActiveBotsList(),
      total: commands.length,
      categories,
      commands,
      commands_map: commandsMap,
    });
  });

  // 3. Lấy trạng thái HUD siêu nhẹ cho Mod (hỗ trợ lọc tùy chọn ?bot=<tên> hoặc ?bot_name=<tên>)
  app.get('/api/mod/state', requireModAuth, (req: Request, res: Response) => {
    if (!checkModRateLimit(req, res, 180)) return;
    const requestedBot = extractRequestedBotName(null, req.query as Record<string, unknown>);
    const botCheck = checkBotSelectorMatch(requestedBot);
    if (!botCheck.ok) {
      sendBotMismatch(res, botCheck, { bots_detail: getActiveBotsDetail() });
      return;
    }
    lastModPingAt = Date.now();
    const activeName = getActiveBotName();
    res.json({
      ok: true,
      protocol_version: MOD_BRIDGE_PROTOCOL_VERSION,
      instance_id: getInstanceId(),
      instance_label: getInstanceLabel(),
      channel: getRequestChannel(req),
      locked_bot_name: getLockedBotName(),
      server_time: lastModPingAt,
      status: runtimeStatus,
      message:
        runtimeStatus === 'running'
          ? `Bot ${activeName || ''} đang hoạt động (${getInstanceLabel()}).`
          : runtimeStatus === 'initializing'
            ? `Bot đang khởi tạo (${getInstanceLabel()}).`
            : `Bot đang dừng (${getInstanceLabel()}).`,
      error: lastError,
      last_error: lastError,
      last_exit_code: lastExitCode,
      active_clients: connectedModClients.size,
      queued_commands: queuedCommandCount,
      session_id: activeSessionId,
      bot_name: activeName,
      bots: getActiveBotsList(),
      bots_detail: getActiveBotsDetail(),
      state: latestModState,
    });
  });

  // 4. Gửi lệnh 2 chiều từ Mod -> Bot và nhận kết quả thực thi thật (status/ok/message/error/state)
  app.post('/api/mod/command', requireModAuth, async (req: Request, res: Response) => {
    if (!checkModRateLimit(req, res, 90)) return;
    const bodyObjRaw = req.body;
    if (!bodyObjRaw || typeof bodyObjRaw !== 'object' || Array.isArray(bodyObjRaw)) {
      res.status(400).json({
        ok: false,
        status: runtimeStatus,
        error: 'Body JSON phải là object hợp lệ.',
        state: latestModState,
      });
      return;
    }
    const body = bodyObjRaw as Record<string, unknown>;
    const rawCleanedCommand = sanitizeCommandInput(body.command);
    if (!rawCleanedCommand) {
      res.status(400).json({
        ok: false,
        status: runtimeStatus,
        error: 'Lệnh không hợp lệ hoặc đang để trống.',
        state: latestModState,
      });
      return;
    }

    const rawSender = typeof body.sender === 'string' ? body.sender.trim() : '';
    if (rawSender && !BEDROCK_PLAYER_NAME_REGEX.test(rawSender)) {
      res.status(400).json({
        ok: false,
        status: runtimeStatus,
        error: 'Tên người chơi không hợp lệ (3–16 ký tự chữ, số, _ hoặc dấu . ở đầu cho Bedrock).',
        state: latestModState,
      });
      return;
    }

    const botCheck = checkBotSelectorMatch(extractRequestedBotName(body, req.query as Record<string, unknown>));
    if (!botCheck.ok) {
      sendBotMismatch(res, botCheck);
      return;
    }

    const guards = getRuntimeGuards();
    const directed = guards.parseDirectedCommand(rawCleanedCommand);
    let cleanedCommand = rawCleanedCommand;
    if (directed.hasPrefix) {
      if (!directed.command) {
        res.status(400).json({
          ok: false,
          status: runtimeStatus,
          error: `Thiếu lệnh sau "${directed.selector ? `@${directed.selector}` : '@'}".`,
          state: latestModState,
        });
        return;
      }
      const targetMatch = guards.matchesInstanceOrBot(directed.selector || '', {
        instanceId: getInstanceId(),
        botName: getActiveBotName(),
        lockedBotName: getLockedBotName(),
        preferredBotName: getPreferredBotName(),
      });
      if (!targetMatch.ok) {
        sendBotMismatch(res, { ok: false, wrongBot: true, error: targetMatch.reason || 'Sai luồng/bot đích.' });
        return;
      }
      cleanedCommand = directed.command;
    }

    lastModPingAt = Date.now();
    const result = await dispatchCommandToBot(cleanedCommand, rawSender || null, 'mod_bridge', 2500);
    if (!activeChild) {
      res.status(409).json({ ...result, status: runtimeStatus, bots: getActiveBotsList() });
      return;
    }
    res.json({ ...result, status: runtimeStatus, bots: getActiveBotsList() });
  });

  // 4b. Endpoint chuyên biệt túi đồ JSON cho App/Plugin
  app.get('/api/mod/inventory', requireModAuth, async (req: Request, res: Response) => {
    if (!checkModRateLimit(req, res, 60)) return;
    const botCheck = checkBotSelectorMatch(extractRequestedBotName(null, req.query as Record<string, unknown>));
    if (!botCheck.ok) {
      sendBotMismatch(res, botCheck);
      return;
    }
    if (!activeChild) {
      res.status(409).json({ ok: false, status: runtimeStatus, error: 'Bot chưa chạy.', bots: getActiveBotsList() });
      return;
    }
    const result = await dispatchCommandToBot('!tui', null, 'mod_bridge', 2500);
    const dataObj = (result.data && typeof result.data === 'object' ? result.data : {}) as Record<string, unknown>;
    res.json({
      ok: result.ok,
      status: runtimeStatus,
      bot_name: getActiveBotName(),
      used_slots: dataObj.usedSlots ?? latestModState?.usedSlots ?? 0,
      total_slots: dataObj.totalSlots ?? latestModState?.totalSlots ?? 36,
      empty_slots: dataObj.emptySlots ?? 0,
      armor: dataObj.armor ?? latestModState?.armor ?? null,
      items: result.items ?? dataObj.items ?? [],
      message: result.message,
      error: result.error ?? null,
    });
  });

  // 4c. Endpoint chuyên biệt danh sách người chơi online (Java + Bedrock dấu chấm)
  app.get('/api/mod/players', requireModAuth, async (req: Request, res: Response) => {
    if (!checkModRateLimit(req, res, 60)) return;
    const botCheck = checkBotSelectorMatch(extractRequestedBotName(null, req.query as Record<string, unknown>));
    if (!botCheck.ok) {
      sendBotMismatch(res, botCheck);
      return;
    }
    if (!activeChild) {
      res.status(409).json({ ok: false, status: runtimeStatus, error: 'Bot chưa chạy.', bots: getActiveBotsList() });
      return;
    }
    const result = await dispatchCommandToBot('!players', null, 'mod_bridge', 2500);
    const dataObj = (result.data && typeof result.data === 'object' ? result.data : {}) as Record<string, unknown>;
    res.json({
      ok: result.ok,
      status: runtimeStatus,
      bot_name: getActiveBotName(),
      total: dataObj.total ?? 0,
      players: dataObj.players ?? [],
      message: result.message,
      error: result.error ?? null,
    });
  });

  // 4d. Endpoint lấy tọa độ chính xác hiện tại của bot
  app.get('/api/mod/pos', requireModAuth, async (req: Request, res: Response) => {
    if (!checkModRateLimit(req, res, 90)) return;
    const botCheck = checkBotSelectorMatch(extractRequestedBotName(null, req.query as Record<string, unknown>));
    if (!botCheck.ok) {
      sendBotMismatch(res, botCheck);
      return;
    }
    if (!activeChild) {
      res.status(409).json({ ok: false, status: runtimeStatus, error: 'Bot chưa chạy.', bots: getActiveBotsList() });
      return;
    }
    const result = await dispatchCommandToBot('!pos', null, 'mod_bridge', 2000);
    const dataObj = (result.data && typeof result.data === 'object' ? result.data : {}) as Record<string, unknown>;
    res.json({
      ok: result.ok,
      status: runtimeStatus,
      bot_name: getActiveBotName(),
      ...dataObj,
      message: result.message,
      error: result.error ?? null,
    });
  });

  // 4e. Endpoint chỉ số sinh tồn bot + tài nguyên server (có xác thực)
  app.get('/api/mod/health', requireModAuth, async (req: Request, res: Response) => {
    if (!checkModRateLimit(req, res, 60)) return;
    pruneIdleModClients();
    let vitals: Record<string, unknown> | null = null;
    if (activeChild) {
      const result = await dispatchCommandToBot('!health', null, 'mod_bridge', 2000);
      if (result.ok && result.data && typeof result.data === 'object') {
        vitals = result.data as Record<string, unknown>;
      }
    }
    const instanceId = getInstanceId();
    const hostSpec = getHostProfileSpec();
    res.json({
      ok: true,
      instance_id: instanceId,
      instance_label: getInstanceLabel(),
      host_mode: hostSpec.hostProfile,
      host_profile: hostSpec.hostProfile,
      cpu_count: hostSpec.cpuCount,
      total_mem_mb: hostSpec.totalMemMb,
      bot_heap_mb: hostSpec.botHeapMb,
      view_distance_range: hostSpec.viewDistanceRange,
      chunk_batch_max: hostSpec.chunkBatchMax,
      path_max_nodes: hostSpec.pathMaxNodes,
      map_grid_radius: hostSpec.mapGridRadius,
      combat_tick_ms: hostSpec.combatTickMs,
      max_logs: hostSpec.maxLogs,
      max_map_trail: hostSpec.maxMapTrail,
      engine_mode: activeConfig?.engine_mode || 'mineflayer_lean',
      last_zerodecode: lastZeroDecodeSummary,
      low_resource_mode: hostSpec.hostProfile === 'render',
      sse_clients: modSseClients.size,
      cpu_throttle_warning:
        hostSpec.hostProfile === 'aistudio' && modSseClients.size === 0 && runtimeStatus !== 'stopped',
      status: runtimeStatus,
      bot_name: getActiveBotName(),
      bots: getActiveBotsList(),
      vitals,
      active_clients: connectedModClients.size,
      queued_commands: queuedCommandCount,
      last_error: lastError,
      last_diag: lastDiagSummary,
      last_exit_code: lastExitCode,
      uptime_sec: Math.floor(process.uptime()),
      memory_mb: Math.round((process.memoryUsage().rss / (1024 * 1024)) * 10) / 10,
      server_time: Date.now(),
    });
  });

  // 4f. Gửi tin nhắn chat hoặc lệnh slash server gọn nhẹ cho App/Plugin
  app.post('/api/mod/chat', requireModAuth, async (req: Request, res: Response) => {
    if (!checkModRateLimit(req, res, 45)) return;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const rawMsg = typeof body.message === 'string' ? body.message.replace(/[\r\n\0-\x1f\x7f]/g, ' ').trim() : '';
    if (!rawMsg || rawMsg.length > 220) {
      res.status(400).json({ ok: false, status: runtimeStatus, error: 'Nội dung chat trống hoặc vượt quá 220 ký tự.' });
      return;
    }
    const botCheck = checkBotSelectorMatch(extractRequestedBotName(body, req.query as Record<string, unknown>));
    if (!botCheck.ok) {
      sendBotMismatch(res, botCheck);
      return;
    }
    if (!activeChild) {
      res.status(409).json({ ok: false, status: runtimeStatus, error: 'Bot chưa chạy.', bots: getActiveBotsList() });
      return;
    }
    const result = await dispatchCommandToBot(`!chat ${rawMsg}`, null, 'mod_bridge', 2500);
    res.json({ ...result, status: runtimeStatus, bots: getActiveBotsList() });
  });

  // 4g. Gọi tác vụ cấu trúc (JSON) an toàn không cần tự ghép chuỗi lệnh
  app.post('/api/mod/action', requireModAuth, async (req: Request, res: Response) => {
    if (!checkModRateLimit(req, res, 60)) return;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const action = typeof body.action === 'string' ? body.action.trim().toLowerCase() : '';
    const args = body.args && typeof body.args === 'object' && !Array.isArray(body.args)
      ? (body.args as Record<string, unknown>)
      : {};
    const rawSender = typeof body.sender === 'string' ? body.sender.trim() : '';
    if (rawSender && !BEDROCK_PLAYER_NAME_REGEX.test(rawSender)) {
      res.status(400).json({ ok: false, status: runtimeStatus, error: 'Tên sender không hợp lệ.' });
      return;
    }
    const botCheck = checkBotSelectorMatch(extractRequestedBotName(body, req.query as Record<string, unknown>));
    if (!botCheck.ok) {
      sendBotMismatch(res, botCheck);
      return;
    }

    const safeName = (val: unknown): string => {
      const s = typeof val === 'string' ? val.trim() : '';
      return BEDROCK_PLAYER_NAME_REGEX.test(s) ? s : '';
    };
    const safeId = (val: unknown): string => {
      const s = typeof val === 'string' ? val.trim().toLowerCase().replace(/^minecraft:/, '') : '';
      return /^[a-z0-9_]{2,48}$/.test(s) ? s : '';
    };
    const safeInt = (val: unknown, min: number, max: number): number | null => {
      const n = Number(val);
      return Number.isInteger(n) && n >= min && n <= max ? n : null;
    };

    let cmd = '';
    if (action === 'stop' || action === 'dung') {
      cmd = '!dung';
    } else if (action === 'resume' || action === 'tiep') {
      cmd = '!tiep';
    } else if (action === 'home') {
      const h = typeof args.name === 'string' && /^[a-z0-9_\-]{1,24}$/i.test(args.name) ? args.name : '';
      cmd = h ? `!home ${h}` : '!home';
    } else if (action === 'spawn') {
      cmd = '!spawn';
    } else if (action === 'warp') {
      const w = typeof args.name === 'string' && /^[a-z0-9_\-]{1,32}$/i.test(args.name) ? args.name : '';
      if (!w) { res.status(400).json({ ok: false, error: 'Thiếu tên warp hợp lệ.' }); return; }
      cmd = `!warp ${w}`;
    } else if (action === 'goto') {
      const x = safeInt(args.x, -30000000, 30000000);
      const z = safeInt(args.z, -30000000, 30000000);
      const y = args.y !== undefined ? safeInt(args.y, -64, 320) : null;
      if (x === null || z === null) { res.status(400).json({ ok: false, error: 'Tọa độ x, z không hợp lệ.' }); return; }
      cmd = y !== null ? `!goto ${x} ${y} ${z}` : `!goto ${x} ${z}`;
    } else if (action === 'mine' || action === 'dao') {
      const block = safeId(args.block);
      if (!block) { res.status(400).json({ ok: false, error: 'Tên block không hợp lệ.' }); return; }
      const count = args.count !== undefined ? safeInt(args.count, 1, 2304) : null;
      const recipient = safeName(args.recipient);
      cmd = `!dao ${block}${count ? ` ${count}` : ''}${recipient ? ` ${recipient}` : ''}`;
    } else if (action === 'follow' || action === 'tpa' || action === 'come') {
      if (args.mode === 'off' && action === 'follow') {
        cmd = '!follow off';
      } else {
        const target = safeName(args.player || rawSender);
        if (!target) { res.status(400).json({ ok: false, error: 'Thiếu tên người chơi hợp lệ.' }); return; }
        cmd = action === 'come' ? `!den ${target}` : `!${action} ${target}`;
      }
    } else if (action === 'give') {
      const target = safeName(args.player || rawSender);
      const item = safeId(args.item);
      const count = args.count !== undefined ? safeInt(args.count, 1, 2304) : null;
      if (!target || !item) { res.status(400).json({ ok: false, error: 'Thiếu player hoặc item hợp lệ.' }); return; }
      cmd = `!give ${target} ${item}${count ? ` ${count}` : ''}`;
    } else if (action === 'scan') {
      const block = safeId(args.block);
      const radius = args.radius !== undefined ? safeInt(args.radius, 4, 48) : 32;
      if (!block || radius === null) { res.status(400).json({ ok: false, error: 'Tham số scan không hợp lệ.' }); return; }
      cmd = `!scan ${block} ${radius}`;
    } else if (action === 'near') {
      const radius = args.radius !== undefined ? safeInt(args.radius, 4, 48) : 20;
      cmd = `!near ${radius ?? 20}`;
    } else {
      res.status(400).json({ ok: false, status: runtimeStatus, error: `Action "${action}" chưa được hỗ trợ.` });
      return;
    }

    if (!activeChild) {
      res.status(409).json({ ok: false, status: runtimeStatus, error: 'Bot chưa chạy.', bots: getActiveBotsList() });
      return;
    }
    const result = await dispatchCommandToBot(cmd, rawSender || null, 'mod_bridge', 2500);
    res.json({ ...result, dispatched_command: cmd, status: runtimeStatus, bots: getActiveBotsList() });
  });

  // 5. Gửi chuỗi tối đa 20 lệnh tuần tự trong 1 lần gọi (chống rơi/nuốt lệnh khi gửi dồn dập!)
  app.post('/api/mod/batch', requireModAuth, async (req: Request, res: Response) => {
    if (!checkModRateLimit(req, res, 45)) return;
    const body = (req.body ?? {}) as Record<string, unknown>;
    if (!Array.isArray(body.commands) || body.commands.length === 0 || body.commands.length > 20) {
      res.status(400).json({
        ok: false,
        status: runtimeStatus,
        error: 'Danh sách commands phải là mảng từ 1 đến 20 lệnh.',
        state: latestModState,
      });
      return;
    }

    const rawSender = typeof body.sender === 'string' ? body.sender.trim() : '';
    if (rawSender && !BEDROCK_PLAYER_NAME_REGEX.test(rawSender)) {
      res.status(400).json({
        ok: false,
        status: runtimeStatus,
        error: 'Tên người chơi không hợp lệ (3–16 ký tự chữ, số, _ hoặc dấu . ở đầu cho Bedrock).',
        state: latestModState,
      });
      return;
    }

    const botCheck = checkBotSelectorMatch(extractRequestedBotName(body, req.query as Record<string, unknown>));
    if (!botCheck.ok) {
      sendBotMismatch(res, botCheck);
      return;
    }

    const guards = getRuntimeGuards();
    const preparedCommands: string[] = [];
    for (const rawItem of body.commands) {
      const cleanedRaw = sanitizeCommandInput(rawItem);
      if (!cleanedRaw) {
        preparedCommands.push('');
        continue;
      }
      const directed = guards.parseDirectedCommand(cleanedRaw);
      if (directed.hasPrefix) {
        if (!directed.command) {
          res.status(400).json({
            ok: false,
            status: runtimeStatus,
            error: `Thiếu lệnh sau "${directed.selector ? `@${directed.selector}` : '@'}".`,
            state: latestModState,
          });
          return;
        }
        const targetMatch = guards.matchesInstanceOrBot(directed.selector || '', {
          instanceId: getInstanceId(),
          botName: getActiveBotName(),
          lockedBotName: getLockedBotName(),
          preferredBotName: getPreferredBotName(),
        });
        if (!targetMatch.ok) {
          sendBotMismatch(res, { ok: false, wrongBot: true, error: targetMatch.reason || 'Sai luồng/bot đích.' });
          return;
        }
        preparedCommands.push(directed.command);
      } else {
        preparedCommands.push(cleanedRaw);
      }
    }

    if (!activeChild || !activeChild.stdin || !activeChild.stdin.writable) {
      res.status(409).json({
        ok: false,
        status: runtimeStatus,
        error: 'Bot hiện chưa chạy. Hãy bật bot trước khi gửi lệnh hàng loạt.',
        results: [],
        state: latestModState,
      });
      return;
    }

    lastModPingAt = Date.now();
    const results: CommandDispatchResult[] = [];
    for (const cleaned of preparedCommands) {
      if (!cleaned) {
        results.push({
          ok: false,
          status: runtimeStatus,
          command: '',
          message: null,
          error: 'Lệnh rỗng.',
          duration_ms: 0,
          bot_name: getActiveBotName(),
          state: latestModState,
        });
        continue;
      }
      const r = await dispatchCommandToBot(cleaned, rawSender || null, 'mod_bridge', 2000);
      results.push(r);
    }

    const allOk = results.every((r) => r.ok);
    const okCount = results.filter((r) => r.ok).length;
    res.json({
      ok: allOk,
      status: runtimeStatus,
      message: allOk
        ? `Đã thực thi thành công ${okCount}/${results.length} lệnh.`
        : null,
      error: allOk
        ? null
        : `Chỉ thành công ${okCount}/${results.length} lệnh. Kiểm tra chi tiết trong results.`,
      bot_name: getActiveBotName(),
      bots: getActiveBotsList(),
      queued_remaining: queuedCommandCount,
      results,
      state: latestModState,
    });
  });

  // 6. Luồng đẩy thời gian thực SSE (Server-Sent Events) cho Mod — tự tách luồng theo instance/bot
  app.get('/api/mod/events', requireModAuth, (req: Request, res: Response) => {
    if (!checkModRateLimit(req, res, 30)) return;
    if (modSseClients.size >= MAX_MOD_SSE_CLIENTS) {
      res.status(503).json({
        ok: false,
        status: runtimeStatus,
        instance_id: getInstanceId(),
        error: 'Đã đạt giới hạn kết nối thời gian thực đồng thời tới máy chủ bot.',
        state: latestModState,
      });
      return;
    }

    const requestedBot = extractRequestedBotName(null, req.query as Record<string, unknown>);
    const botCheck = checkBotSelectorMatch(requestedBot, { allowWhenStopped: true });
    if (!botCheck.ok) {
      res.status(botCheck.wrongBot ? 409 : 404).json({
        ok: false,
        wrong_bot: Boolean(botCheck.wrongBot),
        instance_id: getInstanceId(),
        instance_label: getInstanceLabel(),
        status: runtimeStatus,
        error: botCheck.error,
        bots: getActiveBotsList(),
        state: null,
      });
      return;
    }

    const instanceId = getInstanceId();
    const channel = getRequestChannel(req);
    const botFilter = requestedBot ? normalizePlayerKey(requestedBot) : null;

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const clientEntry: ModSseClientEntry = {
      res,
      instanceId,
      channel,
      botFilter,
    };
    modSseClients.add(clientEntry);
    lastModPingAt = Date.now();

    const initialPayload = {
      protocol_version: MOD_BRIDGE_PROTOCOL_VERSION,
      instance_id: instanceId,
      instance_label: getInstanceLabel(),
      channel,
      locked_bot_name: getLockedBotName(),
      server_time: Date.now(),
      status: runtimeStatus,
      session_id: activeSessionId,
      bot_name: getActiveBotName(),
      state: latestModState,
    };
    res.write(`event: snapshot\ndata: ${JSON.stringify(initialPayload)}\n\n`);

    const heartbeatTimer = setInterval(() => {
      try {
        res.write(`: heartbeat ${Date.now()}\n\n`);
      } catch {
        clearInterval(heartbeatTimer);
        modSseClients.delete(clientEntry);
      }
    }, 15000);

    req.on('close', () => {
      clearInterval(heartbeatTimer);
      modSseClients.delete(clientEntry);
    });
  });

  // 7. Bật / Tắt bot trực tiếp từ Mod Minecraft (kiểm tra khóa tên bot & tách riêng từng luồng)
  app.post('/api/mod/bot/start', requireModAuth, (req: Request, res: Response) => {
    if (!checkModRateLimit(req, res, 15)) return;
    const bodyObj = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? (req.body as Record<string, unknown>) : null;
    const lockedName = getLockedBotName();
    const instanceId = getInstanceId();
    const instanceLabel = getInstanceLabel();

    if (bodyObj) {
      const requestedTarget = extractRequestedBotName(bodyObj, req.query as Record<string, unknown>);
      const explicitCustomName = typeof bodyObj.custom_username === 'string' ? bodyObj.custom_username.trim() : '';
      const wantsCustomName = bodyObj.random_username === false && Boolean(explicitCustomName);
      if (lockedName) {
        if (requestedTarget && normalizePlayerKey(requestedTarget) !== normalizePlayerKey(lockedName)) {
          res.status(409).json({
            ok: false,
            wrong_bot: true,
            instance_id: instanceId,
            instance_label: instanceLabel,
            locked_bot_name: lockedName,
            status: runtimeStatus,
            error: `Luồng "${instanceId}" (${instanceLabel}) chỉ cho phép bật bot "${lockedName}", không bật "${requestedTarget}".`,
          });
          return;
        }
        if (wantsCustomName && normalizePlayerKey(explicitCustomName) !== normalizePlayerKey(lockedName)) {
          res.status(409).json({
            ok: false,
            wrong_bot: true,
            instance_id: instanceId,
            instance_label: instanceLabel,
            locked_bot_name: lockedName,
            status: runtimeStatus,
            error: `Luồng "${instanceId}" (${instanceLabel}) đang khóa tên bot "${lockedName}", không nhận "${explicitCustomName}".`,
          });
          return;
        }
      }
    }

    const baseCfg = bodyObj && Object.keys(bodyObj).length > 0 ? { ...(activeConfig || {}), ...bodyObj } : { ...(activeConfig || {}) };
    if (lockedName) {
      baseCfg.random_username = false;
      baseCfg.custom_username = lockedName;
    }

    const validated = validateConfig(baseCfg);
    if (!validated.ok) {
      res.status(400).json({ ok: false, status: runtimeStatus, instance_id: instanceId, error: validated.error, state: latestModState });
      return;
    }

    const verCheck = isVersionSupportedByMineflayer(validated.data.version);
    if (!verCheck.ok) {
      res.status(400).json({
        ok: false,
        status: runtimeStatus,
        instance_id: instanceId,
        error: `Phiên bản Minecraft "${validated.data.version}" chưa được mineflayer ${verCheck.mineflayerVersion} hỗ trợ (hỗ trợ tối đa ${verCheck.max}).`,
        max_mc_version: verCheck.max,
        state: latestModState,
      });
      return;
    }

    const started = startBotSession(validated.data);
    if (!started.ok) {
      res.status(started.statusCode).json({
        ok: false,
        already_running: started.statusCode === 409,
        ...(started.retry_after_ms ? { retry_after_ms: started.retry_after_ms } : {}),
        instance_id: instanceId,
        instance_label: instanceLabel,
        bot_name: getActiveBotName(),
        locked_bot_name: lockedName,
        status: runtimeStatus,
        error: started.error,
        state: latestModState,
      });
      return;
    }
    res.status(202).json({
      ok: true,
      session_id: started.session_id,
      instance_id: instanceId,
      instance_label: instanceLabel,
      channel: getRequestChannel(req),
      locked_bot_name: lockedName,
      expected_bot_name: validated.data.random_username ? null : validated.data.custom_username,
      excluded_usernames_count: validated.data.exclude_usernames?.length ?? 0,
      status: started.status,
      message: `Đang khởi tạo bot trên luồng ${instanceLabel} tới ${validated.data.host}:${validated.data.port} (MC ${validated.data.version}, mineflayer ${verCheck.mineflayerVersion}).`,
      max_mc_version: verCheck.max,
      state: latestModState,
    });
  });

  app.post('/api/mod/bot/stop', requireModAuth, (req: Request, res: Response) => {
    if (!checkModRateLimit(req, res, 15)) return;
    const bodyObj = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    const botCheck = checkBotSelectorMatch(extractRequestedBotName(bodyObj, req.query as Record<string, unknown>));
    if (!botCheck.ok && (activeChild || botCheck.wrongBot)) {
      sendBotMismatch(res, botCheck);
      return;
    }
    if (!activeChild) {
      res.json({
        ok: true,
        status: 'stopped',
        stopped: false,
        message: 'Hiện không có phiên bot nào đang chạy.',
        state: null,
      });
      return;
    }
    stopRunningBot();
    res.json({
      ok: true,
      status: 'stopped',
      stopped: true,
      message: 'Đã gửi lệnh dừng bot sạch.',
      state: latestModState,
    });
  });

  // Khởi động lại bot an toàn (giữ cấu hình gần nhất hoặc nhận cấu hình mới)
  app.post('/api/mod/bot/restart', requireModAuth, async (req: Request, res: Response) => {
    if (!checkModRateLimit(req, res, 10)) return;
    const bodyObj = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    const botCheck = checkBotSelectorMatch(extractRequestedBotName(bodyObj, req.query as Record<string, unknown>));
    if (!botCheck.ok && (activeChild || botCheck.wrongBot)) {
      sendBotMismatch(res, botCheck);
      return;
    }

    let nextCfg: BotConfigPayload | null = activeConfig;
    const hasOverrideKeys = Object.keys(bodyObj).some(
      (k) => !['bot', 'bot_name', 'botName', 'expected_bot', 'instance', 'instance_id', 'channel', 'node'].includes(k)
    );
    const lockedName = getLockedBotName();
    if (hasOverrideKeys) {
      const merged: Record<string, unknown> = { ...(activeConfig || {}), ...bodyObj };
      const explicitCustomName = typeof bodyObj.custom_username === 'string' ? bodyObj.custom_username.trim() : '';
      if (lockedName && bodyObj.random_username === false && explicitCustomName && normalizePlayerKey(explicitCustomName) !== normalizePlayerKey(lockedName)) {
        res.status(409).json({
          ok: false,
          wrong_bot: true,
          instance_id: getInstanceId(),
          instance_label: getInstanceLabel(),
          locked_bot_name: lockedName,
          status: runtimeStatus,
          error: `Luồng "${getInstanceId()}" đang khóa tên bot "${lockedName}", không đổi sang "${explicitCustomName}".`,
        });
        return;
      }
      if (lockedName) {
        merged.random_username = false;
        merged.custom_username = lockedName;
      }
      const validated = validateConfig(merged);
      if (!validated.ok) {
        res.status(400).json({ ok: false, status: runtimeStatus, error: validated.error });
        return;
      }
      nextCfg = validated.data;
    }
    if (!nextCfg) {
      res.status(400).json({
        ok: false,
        status: runtimeStatus,
        error: 'Chưa có cấu hình bot trước đó để khởi động lại. Hãy truyền host/port hoặc gọi /api/mod/bot/start.',
      });
      return;
    }

    if (activeChild) {
      stopRunningBot();
      let waited = 0;
      while (activeChild && waited < 2800) {
        await new Promise((r) => setTimeout(r, 150));
        waited += 150;
      }
    }
    if (activeChild) {
      res.status(409).json({
        ok: false,
        status: runtimeStatus,
        error: 'Tiến trình bot cũ chưa thoát kịp. Vui lòng thử lại sau vài giây.',
      });
      return;
    }

    const started = startBotSession(nextCfg);
    if (!started.ok) {
      res.status(started.statusCode).json({
        ok: false,
        status: runtimeStatus,
        error: started.error,
      });
      return;
    }
    res.json({
      ok: true,
      restarted: true,
      session_id: started.session_id,
      status: started.status,
      bot_name: getActiveBotName(),
      message: `Đã khởi động lại bot (phiên #${started.session_id}).`,
    });
  });

  const isProduction =
    process.env.NODE_ENV === 'production' || process.env.RENDER === 'true';

  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.use((req: Request, res: Response, next) => {
      if (req.method === 'GET' && !req.path.startsWith('/api/')) {
        res.sendFile(path.join(distPath, 'index.html'));
        return;
      }
      next();
    });
  }

  const port = Number(process.env.PORT || 3000);
  const server = app.listen(port, '0.0.0.0', () => {
    console.log(`Minecraft AFK Bot Console server listening on http://0.0.0.0:${port}`);
  });
  // Tối ưu giữ kết nối ổn định phía sau reverse proxy của Render
  server.keepAliveTimeout = 65000;
  server.headersTimeout = 66000;

  const handleExit = () => {
    stopRunningBot();
    server.close(() => {
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 2000);
  };

  process.on('SIGINT', handleExit);
  process.on('SIGTERM', handleExit);
}

createServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
