'use strict';

/**
 * Lớp chuẩn hóa giao thức Vanilla Minecraft Java (Protocol Stealth & Packet Hygiene)
 * Tối ưu siêu nhẹ cho Render Free Tier (0 phụ thuộc ngoài, gần 0MB RAM, O(1) mỗi gói tin).
 *
 * Khắc phục toàn bộ dấu hiệu đặc trưng cấp gói tin khiến server nhận diện Mineflayer là bot:
 *  1. Hồ sơ Client đồng nhất 100% xuyên suốt pha Configuration (1.20.2+) và Play:
 *     - Gửi `minecraft:brand` ("vanilla") đúng thứ tự ngay trong pha Configuration (1.20.2+),
 *       không lặp lại thừa trong pha Play.
 *     - Chuẩn hóa `locale` chữ thường đúng chuẩn Java client (`vi_vn`, `en_us`, `en_gb`),
 *       cố định `viewDistance`, `skinParts`, `mainHand` cho cả phiên và chặn gửi trùng `settings`.
 *     - Phản hồi `select_known_packs` (1.20.5+) với gói `minecraft:core` giống Vanilla thật.
 *  2. Bộ chuẩn hóa góc xoay mức dây mạng (Wire-Level Rotation Sanitizer + Single-GCD):
 *     - Áp đúng 1 mức độ nhạy chuột `mouseSensitivity` duy nhất (GCD `f^3 * 8 * 0.15`) dạng float32
 *       cho MỌI gói `look` và `position_look`, kể cả từ `bot.look(..., true)` hay kỹ năng PvP.
 *     - Kẹp cứng `pitch` trong `[-90, 90]`, chặn NaN/Infinity, đồng bộ góc khi server teleport.
 *     - Lọc bỏ hoàn toàn gói `look` trùng lặp (`BadPacketsA / DuplicateLook`) và giữ trần 20 TPS
 *       cho gói `look` phụ phát sinh ngoài nhịp vật lý (`Timer / MorePackets`).
 *  3. Khử gói tin bất hợp lệ theo trạng thái Vanilla:
 *     - Chặn gửi trùng `held_item_slot` vào đúng ô đang cầm (`BadPacketsC`).
 *     - Chặn gửi trùng hoặc xung đột `entity_action` (sprint khi đang sneak, lặp start/stop sprint/sneak,
 *       bật cánh Elytra khi đang đứng trên đất).
 *     - Kẹp `chunk_batch_received.chunksPerTick` trong `[0.01, 64.0]` tránh NaN/Infinity trên 1.20.2+.
 *     - Tự nhiên hóa nhẹ tọa độ con trỏ mặt khối `block_place` (tránh 100% cứng nhắc `0.500000`).
 *  4. Bắt tay Resource Pack tự nhiên:
 *     - Tránh gửi `ACCEPTED` và `SUCCESSFULLY_LOADED` cách nhau 0ms trong pha Configuration.
 *     - Tự động chấp nhận & báo tải xong Resource Pack có độ trễ tự nhiên trong pha Play.
 */

const DEG_TO_RAD = Math.PI / 180;

const REALISTIC_LOCALES = [
  { value: 'vi_vn', weight: 55 },
  { value: 'en_us', weight: 35 },
  { value: 'en_gb', weight: 10 },
];

// Server giới hạn tối đa 6 chunk -> không xin vượt mức để tránh gửi thông số thừa
const REALISTIC_VIEW_DISTANCES = [
  { value: 6, weight: 100 },
];

// Trên AI Studio / Cloud Run (tối đa 6 chunk theo server, ưu tiên nhận batch nhanh hơn Render)
const AISTUDIO_VIEW_DISTANCES = [
  { value: 6, weight: 100 },
];

// Trên máy chủ giới hạn tài nguyên (như Render Free 0.1 vCPU / 512MB RAM):
// hạ tầm nhìn xuống 4-6 chunk để tránh bão chunk làm đơ vòng lặp và rớt keep_alive (ECONNRESET)
const LOW_RESOURCE_VIEW_DISTANCES = [
  { value: 4, weight: 40 },
  { value: 5, weight: 40 },
  { value: 6, weight: 20 },
];

const HOST_PROFILE_DEFAULTS = {
  render: { viewDistances: LOW_RESOURCE_VIEW_DISTANCES, chunkBatchMax: 4.0 },
  aistudio: { viewDistances: AISTUDIO_VIEW_DISTANCES, chunkBatchMax: 32.0 },
  standard: { viewDistances: REALISTIC_VIEW_DISTANCES, chunkBatchMax: 64.0 },
};

function normalizeStealthHostProfile(raw, lowResourceFallback) {
  const lower = String(raw || '').trim().toLowerCase();
  if (lower === 'render' || lower === 'render-web' || lower === 'render_web') return 'render';
  if (lower === 'aistudio' || lower === 'ai-studio' || lower === 'ai_studio' || lower === 'studio') return 'aistudio';
  if (lower === 'standard' || lower === 'vps' || lower === 'local' || lower === 'full') return 'standard';
  return lowResourceFallback ? 'render' : 'standard';
}

const TEXTURE_PACK_RESULTS = {
  SUCCESSFULLY_LOADED: 0,
  DECLINED: 1,
  FAILED_DOWNLOAD: 2,
  ACCEPTED: 3,
  DOWNLOADED: 4,
};

function randomBetween(min, max) {
  return min + Math.random() * (max - min);
}

function randomInt(min, max) {
  return Math.floor(randomBetween(min, max + 1));
}

function pickWeighted(items) {
  let total = 0;
  for (let i = 0; i < items.length; i++) total += items[i].weight;
  let roll = Math.random() * total;
  for (let i = 0; i < items.length; i++) {
    roll -= items[i].weight;
    if (roll <= 0) return items[i].value;
  }
  return items[0].value;
}

function gaussianUnit() {
  return (Math.random() + Math.random() + Math.random() - 1.5) / 1.5;
}

/**
 * Công thức gốc của client Minecraft Java (Entity.turn / MouseHandler):
 *   f = sensitivity * 0.6 + 0.2
 *   gcdDeg = f^3 * 8.0 * 0.15
 */
function computeMinecraftMouseGcdDeg(sensitivity) {
  const s = Math.max(0.15, Math.min(0.85, Number(sensitivity) || 0.5));
  const f = s * 0.6 + 0.2;
  return f * f * f * 8.0 * 0.15;
}

function encodeVarIntStringBuffer(str) {
  const utf8 = Buffer.from(String(str || 'vanilla'), 'utf8');
  const lenBytes = [];
  let len = utf8.length;
  do {
    let byte = len & 0x7f;
    len >>>= 7;
    if (len !== 0) byte |= 0x80;
    lenBytes.push(byte);
  } while (len !== 0);
  return Buffer.concat([Buffer.from(lenBytes), utf8]);
}

function normalizeDegDelta180(deltaDeg) {
  let d = deltaDeg % 360;
  if (d > 180) d -= 360;
  if (d <= -180) d += 360;
  return d;
}

function normalizeEntityActionKind(actionId) {
  if (actionId === 0 || actionId === 'start_sneaking') return 'start_sneaking';
  if (actionId === 1 || actionId === 'stop_sneaking') return 'stop_sneaking';
  if (actionId === 3 || actionId === 'start_sprinting') return 'start_sprinting';
  if (actionId === 4 || actionId === 'stop_sprinting') return 'stop_sprinting';
  if (actionId === 8 || actionId === 'start_fall_flying') return 'start_fall_flying';
  return null;
}

/**
 * Tạo hồ sơ client Vanilla nhất quán duy nhất cho toàn bộ 1 phiên kết nối bot.
 */
function createVanillaSessionProfile(overrides = {}) {
  const locale = typeof overrides.locale === 'string' && overrides.locale.trim()
    ? overrides.locale.trim().toLowerCase()
    : pickWeighted(REALISTIC_LOCALES);

  const hostProfile = normalizeStealthHostProfile(overrides.hostProfile, Boolean(overrides.lowResource));
  const profileDefaults = HOST_PROFILE_DEFAULTS[hostProfile] || HOST_PROFILE_DEFAULTS.standard;
  const lowResource = hostProfile === 'render';
  const chunkBatchMax =
    typeof overrides.chunkBatchMax === 'number' && Number.isFinite(overrides.chunkBatchMax)
      ? Math.max(0.5, Math.min(64.0, overrides.chunkBatchMax))
      : profileDefaults.chunkBatchMax;
  const viewDistance = Number.isInteger(overrides.viewDistance) && overrides.viewDistance >= 2 && overrides.viewDistance <= 32
    ? overrides.viewDistance
    : pickWeighted(profileDefaults.viewDistances);

  // Người chơi thật chỉnh thanh chuột theo từng nấc 1% (0.38 -> 0.62 tương đương 76% -> 124%)
  const mouseSensitivity = typeof overrides.mouseSensitivity === 'number' && Number.isFinite(overrides.mouseSensitivity)
    ? Math.max(0.15, Math.min(0.85, overrides.mouseSensitivity))
    : randomInt(38, 62) / 100;

  const gcdDeg = computeMinecraftMouseGcdDeg(mouseSensitivity);
  const gcdRad = gcdDeg * DEG_TO_RAD;

  const showCape = typeof overrides.showCape === 'boolean' ? overrides.showCape : Math.random() < 0.72;
  const skinParts = {
    showCape,
    showJacket: true,
    showLeftSleeve: true,
    showRightSleeve: true,
    showLeftPants: true,
    showRightPants: true,
    showHat: true,
  };
  const skinPartsMask =
    (skinParts.showCape ? 1 : 0) |
    (skinParts.showJacket ? 2 : 0) |
    (skinParts.showLeftSleeve ? 4 : 0) |
    (skinParts.showRightSleeve ? 8 : 0) |
    (skinParts.showLeftPants ? 16 : 0) |
    (skinParts.showRightPants ? 32 : 0) |
    (skinParts.showHat ? 64 : 0);

  const brand = typeof overrides.brand === 'string' && overrides.brand.trim()
    ? overrides.brand.trim()
    : 'vanilla';

  const profile = {
    brand,
    locale,
    viewDistance,
    hostProfile,
    chunkBatchMax,
    lowResource,
    chat: 'enabled',
    chatFlags: 0,
    colorsEnabled: true,
    chatColors: true,
    skinParts,
    skinPartsMask,
    mainHand: 'right',
    mainHandBits: 1,
    enableTextFiltering: false,
    enableServerListing: true,
    particleStatus: 'all',
    mouseSensitivity,
    gcdDeg,
    gcdRad,
    toCreateBotOptions() {
      return {
        brand: profile.brand,
        viewDistance: profile.viewDistance,
        chat: profile.chat,
        colorsEnabled: profile.colorsEnabled,
        skinParts: { ...profile.skinParts },
        mainHand: profile.mainHand,
        enableTextFiltering: profile.enableTextFiltering,
        enableServerListing: profile.enableServerListing,
        // Truyền trực tiếp xuống minecraft-protocol để pha Configuration gửi khớp 100% với pha Play!
        clientSettings: {
          locale: profile.locale,
          viewDistance: profile.viewDistance,
          chatFlags: profile.chatFlags,
          chatColors: profile.chatColors,
          skinParts: profile.skinPartsMask,
          mainHand: profile.mainHandBits,
          enableTextFiltering: profile.enableTextFiltering,
          enableServerListing: profile.enableServerListing,
        },
      };
    },
  };

  return profile;
}

/**
 * Gắn lớp chuẩn hóa gói tin Vanilla trực tiếp lên `bot._client` ngay sau khi tạo bot
 * (trước khi hoàn tất bắt tay Configuration / Login).
 */
function attachProtocolStealth(bot, profile, deps = {}) {
  const log = typeof deps.log === 'function' ? deps.log : () => {};
  const client = bot?._client;
  if (!client || typeof client.write !== 'function') {
    return {
      profile,
      getStats: () => ({}),
      cleanup: () => {},
    };
  }

  // Đồng bộ sẵn locale vào bot.settings của Mineflayer để tránh fallback 'en_US' viết hoa
  if (bot.settings && typeof bot.settings === 'object') {
    bot.settings.locale = profile.locale;
    bot.settings.viewDistance = profile.viewDistance;
    bot.settings.skinParts = { ...profile.skinParts };
    bot.settings.mainHand = profile.mainHand;
    bot.settings.enableTextFiltering = profile.enableTextFiltering;
    bot.settings.enableServerListing = profile.enableServerListing;
  }

  const rawWrite = client.write.bind(client);
  const brandBuffer = encodeVarIntStringBuffer(profile.brand);
  const pendingTimers = new Set();

  let cleanedUp = false;
  let brandSentInConfig = false;
  let settingsSentInConfig = false;
  let settingsSentInPlay = false;
  let lastSettingsSig = null;

  // Trạng thái dây mạng cho góc nhìn & trần 20 TPS
  let hasWireLook = false;
  let lastWireYaw = 0;
  let lastWirePitch = 0;
  let lastWireOnGround = true;
  let lastMovePacketAt = 0;
  const moveTimestamps = [];

  // Trạng thái dây mạng cho hotbar & entity_action
  let lastServerSlot = null;
  let serverSprinting = false;
  let serverSneaking = false;

  // Trạng thái gói tài nguyên & known packs (1.20.5+)
  let offeredCorePacks = null;
  const lastResourceAcceptedAt = new Map();

  const stats = {
    brandSentInConfig: 0,
    brandDedupedInPlay: 0,
    settingsNormalized: 0,
    settingsDeduped: 0,
    lookQuantized: 0,
    duplicateLookDropped: 0,
    burstLookThrottled: 0,
    duplicateSlotDropped: 0,
    duplicateActionDropped: 0,
    invalidActionDropped: 0,
    chunkBatchClamped: 0,
    blockPlaceNaturalized: 0,
    resourcePacksHandled: 0,
    knownPacksMatched: 0,
  };

  function scheduleTimer(fn, delayMs) {
    if (cleanedUp) return null;
    const t = setTimeout(() => {
      pendingTimers.delete(t);
      if (cleanedUp) return;
      try {
        fn();
      } catch {
        // ignore closed socket errors
      }
    }, delayMs);
    pendingTimers.add(t);
    return t;
  }

  function pruneMoveWindow(now) {
    const cutoff = now - 1000;
    while (moveTimestamps.length > 0 && moveTimestamps[0] < cutoff) {
      moveTimestamps.shift();
    }
  }

  function sanitizeWireRotation(rawYaw, rawPitch) {
    const validYaw = Number.isFinite(rawYaw) ? rawYaw : lastWireYaw;
    const validPitch = Number.isFinite(rawPitch) ? rawPitch : lastWirePitch;
    const clampedPitch = Math.max(-90, Math.min(90, validPitch));

    if (!hasWireLook) {
      return {
        yaw: Math.fround(validYaw),
        pitch: Math.fround(clampedPitch),
      };
    }

    const gcd = profile.gcdDeg;
    const dYaw = normalizeDegDelta180(validYaw - lastWireYaw);
    const dPitch = clampedPitch - lastWirePitch;

    const snappedDYaw = Math.round(dYaw / gcd) * gcd;
    const snappedDPitch = Math.round(dPitch / gcd) * gcd;

    // Giữ yaw liên tục (kiểu float32 của client Vanilla), chỉ rút gọn khi trị tuyệt đối quá lớn
    let baseYaw = lastWireYaw;
    if (Math.abs(baseYaw) > 360000) {
      baseYaw = baseYaw % 360;
    }
    const nextYaw = Math.fround(baseYaw + snappedDYaw);

    // Client Vanilla cho phép chạm cứng ±90.0° sau bước clamp (ví dụ cúi thẳng xuống đất MLG)
    let nextPitch;
    if (Math.abs(clampedPitch) >= 89.98) {
      nextPitch = clampedPitch > 0 ? 90 : -90;
    } else {
      nextPitch = Math.fround(Math.max(-90, Math.min(90, lastWirePitch + snappedDPitch)));
    }

    return { yaw: nextYaw, pitch: nextPitch };
  }

  function naturalizeBlockPlace(params) {
    if (!params || typeof params !== 'object') return params;
    const dir = Number(params.direction);
    let cx = Number(params.cursorX);
    let cy = Number(params.cursorY);
    let cz = Number(params.cursorZ);

    if (!Number.isFinite(cx)) cx = 0.5;
    if (!Number.isFinite(cy)) cy = 0.5;
    if (!Number.isFinite(cz)) cz = 0.5;

    const jitterAroundCenter = (val) => {
      if (Math.abs(val - 0.5) < 0.001) {
        return Math.fround(Math.max(0.32, Math.min(0.68, 0.5 + gaussianUnit() * 0.14)));
      }
      return Math.fround(Math.max(0, Math.min(1, val)));
    };

    // Chỉ thêm lệch tự nhiên trên 2 trục tiếp tuyến của mặt khối được nhấp; giữ nguyên tuyệt đối trục pháp tuyến (0.0 hoặc 1.0)
    if (dir === 0 || dir === 1) {
      cx = jitterAroundCenter(cx);
      cz = jitterAroundCenter(cz);
      cy = Math.fround(Math.max(0, Math.min(1, cy)));
    } else if (dir === 2 || dir === 3) {
      cx = jitterAroundCenter(cx);
      cy = jitterAroundCenter(cy);
      cz = Math.fround(Math.max(0, Math.min(1, cz)));
    } else if (dir === 4 || dir === 5) {
      cy = jitterAroundCenter(cy);
      cz = jitterAroundCenter(cz);
      cx = Math.fround(Math.max(0, Math.min(1, cx)));
    } else {
      cx = Math.fround(Math.max(0, Math.min(1, cx)));
      cy = Math.fround(Math.max(0, Math.min(1, cy)));
      cz = Math.fround(Math.max(0, Math.min(1, cz)));
    }

    stats.blockPlaceNaturalized += 1;
    return {
      ...params,
      cursorX: cx,
      cursorY: cy,
      cursorZ: cz,
    };
  }

  function resetPlayEntityStates() {
    serverSprinting = false;
    serverSneaking = false;
  }

  // Đồng bộ trạng thái server gửi xuống (S2C) để không bao giờ lệch góc hoặc lệch ô hotbar
  client.on('start_configuration', () => {
    brandSentInConfig = false;
    settingsSentInConfig = false;
    lastSettingsSig = null;
    resetPlayEntityStates();
  });

  client.on('login', () => {
    resetPlayEntityStates();
  });

  client.on('respawn', () => {
    resetPlayEntityStates();
    hasWireLook = false;
  });

  client.on('held_item_slot', (pkt) => {
    if (pkt && Number.isInteger(pkt.slot) && pkt.slot >= 0 && pkt.slot <= 8) {
      lastServerSlot = pkt.slot;
    }
  });

  client.on('position', (pkt) => {
    if (!pkt) return;
    const flags = typeof pkt.flags === 'number' ? pkt.flags : 0;
    const relYaw = (flags & 0x08) !== 0;
    const relPitch = (flags & 0x10) !== 0;
    if (Number.isFinite(pkt.yaw)) {
      lastWireYaw = Math.fround(relYaw && hasWireLook ? lastWireYaw + pkt.yaw : pkt.yaw);
      hasWireLook = true;
    }
    if (Number.isFinite(pkt.pitch)) {
      const nextP = relPitch && hasWireLook ? lastWirePitch + pkt.pitch : pkt.pitch;
      lastWirePitch = Math.fround(Math.max(-90, Math.min(90, nextP)));
      hasWireLook = true;
    }
  });

  client.on('select_known_packs', (pkt) => {
    if (pkt && Array.isArray(pkt.packs)) {
      const core = pkt.packs.filter((p) => p && p.namespace === 'minecraft' && p.id === 'core');
      if (core.length > 0) {
        offeredCorePacks = core;
      }
    }
  });

  // Tự động phản hồi gói Resource Pack trong pha Play giống client Vanilla thật (tránh bị anti-bot kick vì làm ngơ)
  const onResourcePackPlay = (arg1, arg2) => {
    if (cleanedUp || client.state !== 'play') return;
    const usesUuid = typeof bot.supportFeature === 'function' && bot.supportFeature('resourcePackUsesUUID');
    const usesHash = typeof bot.supportFeature === 'function' && bot.supportFeature('resourcePackUsesHash');

    let packUuid = null;
    let packHash = '';
    if (usesUuid) {
      packUuid = typeof arg1 === 'string' && arg1.startsWith('http') ? arg2 : arg1;
    } else if (usesHash) {
      packHash = typeof arg2 === 'string' ? arg2 : '';
    }

    const buildPayload = (result) => {
      if (usesUuid && packUuid) return { uuid: packUuid, result };
      if (usesHash) return { hash: packHash, result };
      return { result };
    };

    const acceptDelay = randomInt(420, 920);
    scheduleTimer(() => {
      if (client.state !== 'play') return;
      rawWrite('resource_pack_receive', buildPayload(TEXTURE_PACK_RESULTS.ACCEPTED));
      stats.resourcePacksHandled += 1;

      const loadDelay = randomInt(380, 820);
      if (usesUuid) {
        scheduleTimer(() => {
          if (client.state !== 'play') return;
          rawWrite('resource_pack_receive', buildPayload(TEXTURE_PACK_RESULTS.DOWNLOADED));
        }, Math.floor(loadDelay * 0.55));
      }
      scheduleTimer(() => {
        if (client.state !== 'play') return;
        rawWrite('resource_pack_receive', buildPayload(TEXTURE_PACK_RESULTS.SUCCESSFULLY_LOADED));
      }, loadDelay);
    }, acceptDelay);
  };

  if (typeof bot.on === 'function') {
    bot.on('resourcePack', onResourcePackPlay);
    bot.on('death', resetPlayEntityStates);
  }

  // Ghi đè client.write bằng lớp lọc & chuẩn hóa gói tin siêu nhẹ O(1)
  client.write = function stealthWrite(name, params) {
    if (cleanedUp) {
      return rawWrite(name, params);
    }

    const state = client.state || 'play';

    // 1. Pha Configuration: gửi `minecraft:brand` ("vanilla") ngay trước gói `settings` đúng chuẩn 1.20.2+
    if (name === 'settings') {
      if (state === 'configuration' && !brandSentInConfig) {
        brandSentInConfig = true;
        stats.brandSentInConfig += 1;
        rawWrite('custom_payload', {
          channel: 'minecraft:brand',
          data: brandBuffer,
        });
      }

      const normalized = {
        ...(params || {}),
        locale: profile.locale,
        viewDistance: profile.viewDistance,
        chatFlags: profile.chatFlags,
        chatColors: profile.chatColors,
        skinParts: profile.skinPartsMask,
        mainHand: profile.mainHandBits,
        enableTextFiltering: profile.enableTextFiltering,
        enableServerListing: profile.enableServerListing,
      };
      const needsParticleStatus =
        /^1\.21\.(?:[2-9]|\d{2,})/.test(String(bot.version || client.version || '')) ||
        /^1\.(?:2[2-9]|[3-9]\d)/.test(String(bot.version || client.version || ''));
      if ((params && 'particleStatus' in params) || needsParticleStatus) {
        normalized.particleStatus = (params && params.particleStatus) || profile.particleStatus;
      }

      const sig = `${normalized.locale}|${normalized.viewDistance}|${normalized.chatFlags}|${normalized.chatColors}|${normalized.skinParts}|${normalized.mainHand}|${normalized.enableTextFiltering}|${normalized.enableServerListing}`;
      if (lastSettingsSig === sig && (settingsSentInConfig || settingsSentInPlay)) {
        stats.settingsDeduped += 1;
        return;
      }

      lastSettingsSig = sig;
      if (state === 'configuration') settingsSentInConfig = true;
      else settingsSentInPlay = true;
      stats.settingsNormalized += 1;
      return rawWrite(name, normalized);
    }

    // 2. Chặn gửi lặp `minecraft:brand` ở pha Play nếu đã gửi chuẩn ở pha Configuration (1.20.2+)
    if (name === 'custom_payload' && params && typeof params.channel === 'string') {
      const ch = params.channel;
      if (state === 'play' && brandSentInConfig && (ch === 'minecraft:brand' || ch === 'MC|Brand')) {
        stats.brandDedupedInPlay += 1;
        return;
      }
    }

    // 3. Phản hồi `select_known_packs` (1.20.5+) giống Vanilla thật (chứa `minecraft:core` nếu server cung cấp)
    if (name === 'select_known_packs' && params && Array.isArray(params.packs) && params.packs.length === 0 && offeredCorePacks) {
      stats.knownPacksMatched += 1;
      const packsToReply = offeredCorePacks;
      offeredCorePacks = null;
      return rawWrite(name, { packs: packsToReply });
    }

    // 4. Làm mượt bắt tay Resource Pack trong pha Configuration (không gửi ACCEPTED & LOADED cách nhau 0ms!)
    if (name === 'resource_pack_receive' && params && typeof params.result === 'number') {
      const key = String(params.uuid || params.hash || 'default');
      const now = Date.now();
      if (params.result === TEXTURE_PACK_RESULTS.ACCEPTED) {
        lastResourceAcceptedAt.set(key, now);
        stats.resourcePacksHandled += 1;
        return rawWrite(name, params);
      }
      if (params.result === TEXTURE_PACK_RESULTS.SUCCESSFULLY_LOADED) {
        const acceptedAt = lastResourceAcceptedAt.get(key) || 0;
        if (acceptedAt > 0 && now - acceptedAt < 80) {
          lastResourceAcceptedAt.delete(key);
          const delayMs = randomInt(280, 620);
          const copy = { ...params };
          if (copy.uuid) {
            scheduleTimer(() => {
              rawWrite(name, { ...copy, result: TEXTURE_PACK_RESULTS.DOWNLOADED });
            }, Math.floor(delayMs * 0.5));
          }
          scheduleTimer(() => {
            rawWrite(name, copy);
          }, delayMs);
          return;
        }
      }
    }

    // 5. Chuẩn hóa góc nhìn mức dây mạng (Single-GCD + kẹp [-90, 90] + lọc DuplicateLook + trần 20 TPS)
    if (name === 'look' || name === 'position_look' || name === 'position' || name === 'flying') {
      const now = Date.now();
      pruneMoveWindow(now);

      if (name === 'position' || name === 'position_look') {
        if (!params || !Number.isFinite(params.x) || !Number.isFinite(params.y) || !Number.isFinite(params.z)) {
          return;
        }
      }

      if (name === 'look' || name === 'position_look') {
        const rot = sanitizeWireRotation(params?.yaw, params?.pitch);
        const onGround = Boolean(params?.onGround);

        if (name === 'look') {
          // Chặn tuyệt đối gói `look` trùng y hệt gói ngay trước (BadPacketsA / DuplicateLook)
          if (
            hasWireLook &&
            rot.yaw === lastWireYaw &&
            rot.pitch === lastWirePitch &&
            onGround === lastWireOnGround
          ) {
            stats.duplicateLookDropped += 1;
            return;
          }

          // Giữ nghiêm ngặt trần 20 TPS của Vanilla đối với gói `look` bổ sung ngoài nhịp physicsTick
          if (now - lastMovePacketAt < 38 || moveTimestamps.length >= 20) {
            stats.burstLookThrottled += 1;
            return;
          }
        }

        hasWireLook = true;
        lastWireYaw = rot.yaw;
        lastWirePitch = rot.pitch;
        lastWireOnGround = onGround;
        lastMovePacketAt = now;
        moveTimestamps.push(now);
        stats.lookQuantized += 1;

        return rawWrite(name, {
          ...params,
          yaw: rot.yaw,
          pitch: rot.pitch,
          onGround,
        });
      }

      // Gói `position` hoặc `flying`
      lastWireOnGround = Boolean(params?.onGround);
      lastMovePacketAt = now;
      moveTimestamps.push(now);
      return rawWrite(name, params);
    }

    // 6. Chặn gửi trùng hoặc sai phạm vi `held_item_slot` (`BadPacketsC / InvalidSlot`)
    if (name === 'held_item_slot' && params) {
      const slotId = Number(params.slotId);
      if (!Number.isInteger(slotId) || slotId < 0 || slotId > 8) {
        stats.duplicateSlotDropped += 1;
        return;
      }
      if (lastServerSlot === slotId) {
        stats.duplicateSlotDropped += 1;
        return;
      }
      lastServerSlot = slotId;
      return rawWrite(name, { ...params, slotId });
    }

    // 7. Bộ kiểm soát trạng thái `entity_action` (không gửi lặp hoặc xung đột vật lý Vanilla)
    if (name === 'entity_action' && params) {
      const kind = normalizeEntityActionKind(params.actionId);
      if (kind === 'start_sprinting') {
        if (serverSprinting) {
          stats.duplicateActionDropped += 1;
          return;
        }
        if (serverSneaking) {
          stats.invalidActionDropped += 1;
          return;
        }
        serverSprinting = true;
      } else if (kind === 'stop_sprinting') {
        if (!serverSprinting) {
          stats.duplicateActionDropped += 1;
          return;
        }
        serverSprinting = false;
      } else if (kind === 'start_sneaking') {
        if (serverSneaking) {
          stats.duplicateActionDropped += 1;
          return;
        }
        serverSneaking = true;
      } else if (kind === 'stop_sneaking') {
        if (!serverSneaking) {
          stats.duplicateActionDropped += 1;
          return;
        }
        serverSneaking = false;
      } else if (kind === 'start_fall_flying') {
        if (bot.entity?.onGround) {
          stats.invalidActionDropped += 1;
          return;
        }
      }
      return rawWrite(name, params);
    }

    // 8. Kẹp an toàn `chunk_batch_received.chunksPerTick` trong biên chuẩn Vanilla `[0.01, 64.0]`
    // Giới hạn theo hồ sơ máy chủ: Render 4.0, AI Studio 12.0, Standard/VPS 64.0 chunk/tick
    if (name === 'chunk_batch_received' && params) {
      const rawRate = Number(params.chunksPerTick);
      const maxRate =
        typeof profile.chunkBatchMax === 'number' && Number.isFinite(profile.chunkBatchMax)
          ? profile.chunkBatchMax
          : profile.lowResource
            ? 4.0
            : 64.0;
      const safeRate = Number.isFinite(rawRate) ? Math.max(0.01, Math.min(maxRate, rawRate)) : 2.0;
      if (safeRate !== rawRate) {
        stats.chunkBatchClamped += 1;
      }
      return rawWrite(name, {
        ...params,
        chunksPerTick: Math.fround(safeRate),
      });
    }

    // 9. Tự nhiên hóa nhẹ tọa độ mặt khối `block_place` (tránh gửi cố định 0.500000 mọi lần đặt)
    if (name === 'block_place' && params) {
      return rawWrite(name, naturalizeBlockPlace(params));
    }

    return rawWrite(name, params);
  };

  log(
    'STEALTH',
    `Đã kích hoạt lớp giao thức Vanilla (brand=${profile.brand}, locale=${profile.locale}, view=${profile.viewDistance}, skin=${profile.skinPartsMask}, sens=${Math.round(profile.mouseSensitivity * 100)}%, GCD=${profile.gcdDeg.toFixed(4)}°).`
  );

  function cleanup() {
    if (cleanedUp) return;
    cleanedUp = true;
    for (const t of pendingTimers) {
      clearTimeout(t);
    }
    pendingTimers.clear();
    if (typeof bot.removeListener === 'function') {
      bot.removeListener('resourcePack', onResourcePackPlay);
      bot.removeListener('death', resetPlayEntityStates);
    }
    try {
      client.write = rawWrite;
    } catch {
      // ignore
    }
  }

  function isLookSyncedOnWire(yawDeg, pitchDeg, tolDeg = 2.0) {
    if (!hasWireLook) return false;
    const dYaw = Math.abs(normalizeDegDelta180(yawDeg - lastWireYaw));
    const dPitch = Math.abs(Math.max(-90, Math.min(90, pitchDeg)) - lastWirePitch);
    return dYaw <= tolDeg && dPitch <= tolDeg;
  }

  return {
    profile,
    isLookSyncedOnWire,
    getStats: () => ({ ...stats }),
    cleanup,
  };
}

module.exports = {
  createVanillaSessionProfile,
  attachProtocolStealth,
  computeMinecraftMouseGcdDeg,
  encodeVarIntStringBuffer,
};
