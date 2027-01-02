'use strict';

const JAVA_NAME_REGEX = /^[A-Za-z0-9_]{3,16}$/;
const BEDROCK_NAME_REGEX = /^\.?[A-Za-z0-9_]{3,16}$/;
const RECONNECT_BACKOFF_STEPS_SEC = Object.freeze([15, 30, 60, 120]);
const MAX_EXCLUDE_USERNAMES = 200;

const USERNAME_STEMS = Object.freeze([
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
]);

const USERNAME_SUFFIXES = Object.freeze([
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
]);

function normalizeInstanceSlug(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (!s) return '';
  if (s === 'ai-studio' || s === 'ai_studio' || s === 'studio' || s === 'aistudio') return 'aistudio';
  if (s === 'render-web' || s === 'render_web' || s === 'render') return 'render';
  return s.replace(/[^a-z0-9_.-]/g, '').slice(0, 32);
}

function normalizePlayerKey(name) {
  return String(name || '').trim().replace(/^\.+/, '').toLowerCase();
}

function sanitizeUsername(name) {
  const cleaned = String(name || '')
    .replace(/[^A-Za-z0-9_]/g, '')
    .slice(0, 16);
  return cleaned.length >= 3 ? cleaned : 'MinhKhoi_09';
}

function parseExcludeUsernames(raw, limit = MAX_EXCLUDE_USERNAMES) {
  const max = Math.max(1, Math.min(MAX_EXCLUDE_USERNAMES, Number(limit) || MAX_EXCLUDE_USERNAMES));
  const tokens = Array.isArray(raw)
    ? raw.map((v) => String(v ?? '').trim())
    : String(raw || '').split(/[,\s]+/);
  const result = new Set();
  for (let i = 0; i < tokens.length; i++) {
    const cleaned = tokens[i].trim().replace(/^\.+/, '').toLowerCase();
    if (!cleaned || !/^[a-z0-9_]{3,16}$/.test(cleaned)) continue;
    result.add(cleaned);
    if (result.size >= max) break;
  }
  return result;
}

function safeRandom(randomFn) {
  const v = typeof randomFn === 'function' ? Number(randomFn()) : Math.random();
  if (!Number.isFinite(v)) return 0.5;
  return Math.max(0, Math.min(0.999999999, v));
}

function randomIntFrom(min, max, randomFn) {
  const lo = Math.ceil(min);
  const hi = Math.floor(max);
  return Math.floor(safeRandom(randomFn) * (hi - lo + 1)) + lo;
}

function generateUniqueUsername(excludeInput, preferredName = null, randomFn = Math.random) {
  const excluded = excludeInput instanceof Set
    ? parseExcludeUsernames(Array.from(excludeInput))
    : parseExcludeUsernames(excludeInput);

  const isExcluded = (name) => {
    const key = normalizePlayerKey(name);
    return Boolean(key) && excluded.has(key);
  };

  let collidedWithExcluded = false;
  if (preferredName && String(preferredName).trim()) {
    const sanitizedPreferred = sanitizeUsername(preferredName);
    if (!isExcluded(sanitizedPreferred)) {
      return { username: sanitizedPreferred, collidedWithExcluded: false, generated: false };
    }
    collidedWithExcluded = true;
  }

  for (let attempt = 0; attempt < 120; attempt++) {
    const stem = USERNAME_STEMS[randomIntFrom(0, USERNAME_STEMS.length - 1, randomFn)];
    const suffix = USERNAME_SUFFIXES[randomIntFrom(0, USERNAME_SUFFIXES.length - 1, randomFn)];
    const candidate = `${stem}${suffix}`.replace(/[^A-Za-z0-9_]/g, '');
    if (candidate.length >= 8 && candidate.length <= 16 && !isExcluded(candidate)) {
      return { username: candidate, collidedWithExcluded, generated: true };
    }
  }

  for (let attempt = 0; attempt < 120; attempt++) {
    const stem = USERNAME_STEMS[randomIntFrom(0, USERNAME_STEMS.length - 1, randomFn)].slice(0, 11);
    const num = randomIntFrom(100, 9999, randomFn);
    const candidate = `${stem}_${num}`.slice(0, 16);
    if (JAVA_NAME_REGEX.test(candidate) && !isExcluded(candidate)) {
      return { username: candidate, collidedWithExcluded, generated: true };
    }
  }

  // Deterministic scan guarantees zero collision even when 200 names are excluded
  for (let i = 100; i <= 9999; i++) {
    const candidate = `Player_${i}`.slice(0, 16);
    if (!isExcluded(candidate)) {
      return { username: candidate, collidedWithExcluded, generated: true };
    }
  }

  for (let i = 1; i <= 99999; i++) {
    const candidate = `B_${i}`.slice(0, 16);
    if (JAVA_NAME_REGEX.test(candidate) && !isExcluded(candidate)) {
      return { username: candidate, collidedWithExcluded, generated: true };
    }
  }

  throw new Error('Không thể tạo tên bot không trùng với danh sách exclude_usernames.');
}

function shouldResetBackoff(outcome) {
  return Boolean(outcome && outcome.spawnedOnce && Number(outcome.durationMs) >= 120000);
}

/**
 * Backoff tăng dần: 15s -> 30s -> 60s -> 120s (+ jitter ngẫu nhiên 10–30%).
 * Nếu bị kick "floating too long", nâng base tối thiểu lên 45s để tránh lặp storm.
 */
function computeReconnectDelaySec(attempt, outcome = null, randomFn = Math.random) {
  const idx = Math.min(
    RECONNECT_BACKOFF_STEPS_SEC.length - 1,
    Math.max(0, Math.floor(Number(attempt) || 1) - 1)
  );
  let baseSec = RECONNECT_BACKOFF_STEPS_SEC[idx];
  if (outcome && outcome.floatingKick && baseSec < 45) {
    baseSec = 45;
  }
  // Jitter 10% – 30%
  const jitterRatio = 0.1 + 0.2 * safeRandom(randomFn);
  const jitterPct = Math.round(jitterRatio * 1000) / 10;
  const delaySec = Math.round(baseSec * (1 + jitterRatio) * 10) / 10;
  return {
    baseSec,
    jitterPct,
    delaySec,
    delayMs: Math.round(delaySec * 1000),
  };
}

function parseDirectedCommand(rawInput) {
  const trimmed = String(rawInput || '').replace(/[\r\n\0-\x1f\x7f]/g, ' ').trim();
  if (!trimmed) {
    return { selector: null, command: '', hasPrefix: false };
  }
  const match = trimmed.match(/^@([A-Za-z0-9_.-]{2,32})(?:\s+([\s\S]*))?$/);
  if (!match) {
    return { selector: null, command: trimmed, hasPrefix: false };
  }
  return {
    selector: String(match[1] || '').trim(),
    command: String(match[2] || '').trim(),
    hasPrefix: true,
  };
}

function matchesInstanceOrBot(selector, ctx = {}) {
  const rawSel = String(selector || '').trim();
  if (!rawSel) {
    return { ok: true, wrongBot: false, reason: null };
  }
  const currentInstanceId = normalizeInstanceSlug(ctx.instanceId || '');
  const selSlug = normalizeInstanceSlug(rawSel);
  if (selSlug && currentInstanceId && selSlug === currentInstanceId) {
    return { ok: true, wrongBot: false, reason: null };
  }

  const selKey = normalizePlayerKey(rawSel);
  const candidateNames = [ctx.botName, ctx.lockedBotName, ctx.preferredBotName]
    .filter((v) => typeof v === 'string' && v.trim())
    .map((v) => normalizePlayerKey(v));

  if (selKey && candidateNames.includes(selKey)) {
    return { ok: true, wrongBot: false, reason: null };
  }

  const activeLabel = ctx.botName || ctx.lockedBotName || 'chưa rõ';
  return {
    ok: false,
    wrongBot: true,
    reason: `Lệnh gắn "@${rawSel}" nhưng luồng này là "${currentInstanceId || 'unknown'}" (bot: ${activeLabel}).`,
  };
}

function parsePlayerTargetList(rawInput, maxTargets = 16) {
  const text = Array.isArray(rawInput) ? rawInput.join(' ') : String(rawInput || '');
  const tokens = text
    .split(/[,\s;]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const seen = new Set();
  const valid = [];
  const invalid = [];
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (!BEDROCK_NAME_REGEX.test(tok)) {
      invalid.push(tok);
      continue;
    }
    const key = normalizePlayerKey(tok);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    valid.push(tok);
    if (valid.length >= maxTargets) break;
  }
  return { valid, invalid };
}

/**
 * Đảm bảo chỉ tồn tại duy nhất 1 instance mineflayer đang hoạt động cho mỗi botName.
 */
function createBotInstanceRegistry() {
  const activeByKey = new Map();

  function keyOf(botName) {
    return normalizePlayerKey(botName) || '__default__';
  }

  async function acquire(botName, instance, destroyPrevFn) {
    const key = keyOf(botName);
    const prev = activeByKey.get(key);
    if (prev && prev.instance !== instance) {
      if (typeof prev.destroyFn === 'function') {
        try {
          await prev.destroyFn('zombie_replaced');
        } catch {
          // ignore cleanup failure on zombie socket
        }
      } else if (typeof destroyPrevFn === 'function') {
        try {
          await destroyPrevFn(prev.instance, 'zombie_replaced');
        } catch {
          // ignore
        }
      }
      activeByKey.delete(key);
    }
    activeByKey.set(key, {
      botName: String(botName || ''),
      instance,
      destroyFn: typeof destroyPrevFn === 'function' ? destroyPrevFn : null,
      acquiredAt: Date.now(),
    });
    return true;
  }

  function release(botName, instance) {
    const key = keyOf(botName);
    const cur = activeByKey.get(key);
    if (!cur) return false;
    if (instance && cur.instance !== instance) return false;
    activeByKey.delete(key);
    return true;
  }

  function get(botName) {
    return activeByKey.get(keyOf(botName)) || null;
  }

  function has(botName) {
    return activeByKey.has(keyOf(botName));
  }

  function count() {
    return activeByKey.size;
  }

  function list() {
    return Array.from(activeByKey.values()).map((entry) => ({
      botName: entry.botName,
      acquiredAt: entry.acquiredAt,
    }));
  }

  return { acquire, release, get, has, count, list };
}

/**
 * Giám sát event-loop lag bằng timer 100ms, đo độ lệch thực tế (now - expected).
 */
function createEventLoopLagMonitor(options = {}) {
  const intervalMs = Math.max(25, Math.min(1000, Number(options.intervalMs) || 100));
  const warnThresholdMs = Math.max(50, Number(options.warnThresholdMs) || 250);
  const logCooldownMs = Math.max(250, Number(options.logCooldownMs) || 1000);
  const onLag = typeof options.onLag === 'function' ? options.onLag : null;

  const startedAt = Date.now();
  let expectedAt = startedAt + intervalMs;
  let maxLagMs = 0;
  let lastLagMs = 0;
  let spikeCount = 0;
  let lastWarnAt = 0;
  let stopped = false;

  const timer = setInterval(() => {
    if (stopped) return;
    const now = Date.now();
    const lagMs = Math.max(0, now - expectedAt);
    expectedAt = now + intervalMs;
    lastLagMs = lagMs;
    if (lagMs > maxLagMs) maxLagMs = lagMs;
    if (lagMs > warnThresholdMs) {
      spikeCount += 1;
      if (onLag && now - lastWarnAt >= logCooldownMs) {
        lastWarnAt = now;
        onLag({
          lagMs,
          maxLagMs,
          spikeCount,
          uptimeMs: Math.max(0, now - startedAt),
          timestamp: now,
        });
      }
    }
  }, intervalMs);

  if (typeof timer.unref === 'function') {
    timer.unref();
  }

  return {
    stop() {
      if (stopped) return;
      stopped = true;
      clearInterval(timer);
    },
    getStats() {
      return {
        intervalMs,
        warnThresholdMs,
        lastLagMs,
        maxLagMs,
        spikeCount,
        uptimeMs: Math.max(0, Date.now() - startedAt),
      };
    },
  };
}

module.exports = {
  JAVA_NAME_REGEX,
  BEDROCK_NAME_REGEX,
  RECONNECT_BACKOFF_STEPS_SEC,
  MAX_EXCLUDE_USERNAMES,
  normalizeInstanceSlug,
  normalizePlayerKey,
  sanitizeUsername,
  parseExcludeUsernames,
  generateUniqueUsername,
  shouldResetBackoff,
  computeReconnectDelaySec,
  parseDirectedCommand,
  matchesInstanceOrBot,
  parsePlayerTargetList,
  createBotInstanceRegistry,
  createEventLoopLagMonitor,
};
