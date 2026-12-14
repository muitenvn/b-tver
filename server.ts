import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type Request, type Response } from 'express';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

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

type RuntimeStatus = 'stopped' | 'initializing' | 'running';

const MAX_LOGS = 250;
const MAX_HISTORY = 10;
const MAX_MAP_TRAIL = 75;
const MAP_TELEMETRY_PREFIX = '__MAP2D__:';

let activeChild: ChildProcessWithoutNullStreams | null = null;
let runtimeStatus: RuntimeStatus = 'stopped';
let currentStartedAt: string | null = null;
let activeConfig: BotConfigPayload | null = null;
let activeSessionId: number | null = null;
let stopRequested = false;
let forceKillTimer: ReturnType<typeof setTimeout> | null = null;

let nextLogId = 1;
let nextSessionId = 1;
const logBuffer: BotLogEntry[] = [];
const sessionHistory: BotSessionRecord[] = [];
let latestMapSnapshot: BotMapSnapshot | null = null;
const mapTrail: Array<[number, number]> = [];

function resetMapTelemetry(): void {
  latestMapSnapshot = null;
  mapTrail.length = 0;
}

function ingestMapTelemetryLine(line: string): boolean {
  if (!line.startsWith(MAP_TELEMETRY_PREFIX)) return false;
  try {
    const raw = JSON.parse(line.slice(MAP_TELEMETRY_PREFIX.length)) as Omit<BotMapSnapshot, 'trail'>;
    if (typeof raw?.x !== 'number' || typeof raw?.z !== 'number') return true;

    const lastPt = mapTrail[mapTrail.length - 1];
    if (!lastPt || Math.hypot(raw.x - lastPt[0], raw.z - lastPt[1]) >= 0.7) {
      mapTrail.push([raw.x, raw.z]);
      if (mapTrail.length > MAX_MAP_TRAIL) {
        mapTrail.splice(0, mapTrail.length - MAX_MAP_TRAIL);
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

function pushLog(stream: 'stdout' | 'stderr' | 'system', message: string): void {
  const cleaned = message.replace(/\r/g, '').trimEnd();
  if (!cleaned) return;
  logBuffer.push({
    id: nextLogId++,
    timestamp: new Date().toISOString(),
    stream,
    message: cleaned,
  });
  if (logBuffer.length > MAX_LOGS) {
    logBuffer.splice(0, logBuffer.length - MAX_LOGS);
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

  const rawOwners = String(raw.command_owners ?? '').trim();
  const parsedOwners = rawOwners
    ? rawOwners
        .split(/[,\s]+/)
        .map((s) => s.trim())
        .filter(Boolean)
    : [];
  for (const owner of parsedOwners) {
    if (!/^[A-Za-z0-9_]{3,16}$/.test(owner)) {
      return {
        ok: false,
        error: `Tên người được phép ra lệnh "${owner}" không hợp lệ (3–16 ký tự chữ, số hoặc _).`,
      };
    }
  }
  const commandOwners = parsedOwners.slice(0, 12).join(', ');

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
  app.use(express.json({ limit: '64kb' }));

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({
      ok: true,
      status: runtimeStatus,
      uptime_sec: Math.floor(process.uptime()),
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
    });
  });

  app.post('/api/bot/start', (req: Request, res: Response) => {
    if (activeChild) {
      res.status(409).json({
        error: 'Bot đang chạy hoặc đang khởi tạo. Hãy tắt phiên hiện tại trước khi bật phiên mới.',
      });
      return;
    }

    const validated = validateConfig(req.body);
    if (!validated.ok) {
      res.status(400).json({ error: validated.error });
      return;
    }

    const botScriptPath = path.resolve(__dirname, 'bot', 'bot.js');
    if (!fs.existsSync(botScriptPath)) {
      res.status(500).json({ error: 'Không tìm thấy tệp mã nguồn bot/bot.js trên máy chủ.' });
      return;
    }

    const cfg = validated.data;
    const sessionId = nextSessionId++;
    const startedAt = new Date().toISOString();

    stopRequested = false;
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

    const child = spawn(process.execPath, ['--max-old-space-size=256', botScriptPath], {
      cwd: path.resolve(__dirname, 'bot'),
      shell: false,
      env: {
        ...process.env,
        NODE_OPTIONS: '',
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
      },
    });

    activeChild = child;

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
        if (ingestMapTelemetryLine(cleanedLine)) {
          if (runtimeStatus === 'initializing') {
            runtimeStatus = 'running';
            updateSessionRecord(sessionId, { status: 'running' });
          }
          continue;
        }
        pushLog('stdout', cleanedLine);
        if (
          runtimeStatus === 'initializing' &&
          (cleanedLine.includes('[BOT] Đã vào game') || cleanedLine.includes('[CONNECT]'))
        ) {
          runtimeStatus = 'running';
          updateSessionRecord(sessionId, { status: 'running' });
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
      pushLog('stderr', `Lỗi khởi chạy tiến trình bot: ${err.message}`);
    });

    child.on('close', (code) => {
      if (stdoutRemainder) {
        const cleanedRem = stdoutRemainder.replace(/\r/g, '');
        if (!ingestMapTelemetryLine(cleanedRem)) {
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

      if (activeChild === child) {
        activeChild = null;
        runtimeStatus = 'stopped';
        currentStartedAt = null;
        activeSessionId = null;
        stopRequested = false;
        resetMapTelemetry();
      }
    });

    res.status(202).json({
      ok: true,
      session_id: sessionId,
      status: runtimeStatus,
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

  app.post('/api/bot/command', (req: Request, res: Response) => {
    if (!activeChild || !activeChild.stdin || !activeChild.stdin.writable) {
      res.status(409).json({
        error: 'Bot hiện chưa chạy. Hãy bấm BẬT BOT trước khi gửi lệnh.',
      });
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const rawCommand = typeof body.command === 'string' ? body.command : '';
    // Loại bỏ mọi ký tự xuống dòng/điều khiển để chống chèn khung stdin, tự thêm dấu ! nếu thiếu và cắt giới hạn 160 ký tự
    let cleanedCommand = rawCommand.replace(/[\r\n\0-\x1f\x7f]/g, ' ').trim();
    if (cleanedCommand && !cleanedCommand.startsWith('!') && !cleanedCommand.startsWith('/')) {
      cleanedCommand = `!${cleanedCommand}`;
    }
    if (cleanedCommand.length > 160) {
      cleanedCommand = cleanedCommand.slice(0, 160).trimEnd();
    }
    if (!cleanedCommand) {
      res.status(400).json({
        error: 'Lệnh không hợp lệ hoặc đang để trống.',
      });
      return;
    }

    const rawSender = typeof body.sender === 'string' ? body.sender.trim() : '';
    if (rawSender && !/^[A-Za-z0-9_]{3,16}$/.test(rawSender)) {
      res.status(400).json({
        error: 'Tên người yêu cầu không hợp lệ (chỉ gồm 3–16 ký tự chữ, số, dấu gạch dưới).',
      });
      return;
    }

    try {
      const frame = `__CMD__:${JSON.stringify({
        command: cleanedCommand,
        sender: rawSender || null,
      })}\n`;
      activeChild.stdin.write(frame);
      pushLog('system', `Đã gửi lệnh từ bảng web: ${cleanedCommand}${rawSender ? ` (người yêu cầu: ${rawSender})` : ''}`);
      res.json({ ok: true, command: cleanedCommand });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Không thể chuyển lệnh tới tiến trình bot.',
      });
    }
  });

  app.post('/api/bot/logs/clear', (_req: Request, res: Response) => {
    logBuffer.length = 0;
    res.json({ ok: true });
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
