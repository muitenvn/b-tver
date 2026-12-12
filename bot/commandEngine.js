'use strict';

/**
 * Bộ xử lý lệnh tường minh (Deterministic Command Engine — KHÔNG dùng AI)
 * Hỗ trợ ra lệnh từ Web Console lẫn Chat Minecraft:
 *  1. Di chuyển:
 *     - !di <bac|nam|dong|tay|north|south|east|west> [so_block]
 *     - !den [ten_nguoi_choi]   (đi về phía người yêu cầu hoặc người chơi chỉ định)
 *     - !goto <x> <z> | !goto <x> <y> <z>   (đi tới tọa độ chính xác)
 *  2. Tìm & đào bất kỳ khối hợp lệ nào theo đúng ID gạch dưới (VD: oak_log, stone, coal_ore, sand...):
 *     - !dao <ten_block> [so_luong]
 *       + Có số lượng: đào đủ rồi tự động quay về giao tận nơi cho người yêu cầu.
 *       + Không có số lượng: đào liên tục tới khi nhận lệnh !ve / !tra hoặc !dung.
 *  3. Xử lý khi người yêu cầu thoát server:
 *     - Không bao giờ vứt đồ ra đất khi người yêu cầu offline!
 *     - Tự quay về điểm an toàn gần vị trí cuối của người yêu cầu (hoặc home), giữ kín đồ trong kho đồ,
 *       chuyển trạng thái chờ và tự động giao ngay khi người yêu cầu vào lại server (hoặc giao cho người khác qua !tra <tên>).
 *  4. Dừng / Trạng thái:
 *     - !ve [ten_nguoi_choi] / !tra [ten_nguoi_choi]: dừng đào ngay và mang đồ về giao
 *     - !dung / !stop: hủy lệnh hiện tại, quay về chế độ bình thường
 *     - !trangthai / !status: báo cáo tiến độ lệnh đang chạy
 */

const {
  normalizeAngle,
  getBlockSafe,
  isHazardBlock,
  isWaterBlock,
  isPassableBlock,
  isSolidBlock,
  hasFluidOrHazardAdjacent,
  findPath3D,
  isDirectionSafeStep,
} = require('./navigation3d');

const BLOCK_NAME_REGEX = /^[a-z0-9_]{1,48}$/;
const PLAYER_NAME_REGEX = /^[A-Za-z0-9_]{3,16}$/;

const KNOWN_COMMAND_VERBS = new Set([
  'dung',
  'stop',
  'dungyen',
  'hold',
  'stay',
  'huy',
  'cancel',
  'tiep',
  'tieptuc',
  'resume',
  'chay',
  'free',
  'tudo',
  'trangthai',
  'status',
  'info',
  've',
  'tra',
  'giao',
  'deliver',
  'return',
  'den',
  'come',
  'vephia',
  'follow',
  'theotoi',
  'goto',
  'toado',
  'tp',
  'di',
  'go',
  'walk',
  'move',
  'dao',
  'mine',
  'chat',
  'lay',
  'farm',
]);

const UNBREAKABLE_OR_INVALID_BLOCKS = new Set([
  'air',
  'cave_air',
  'void_air',
  'water',
  'lava',
  'bedrock',
  'barrier',
  'command_block',
  'chain_command_block',
  'repeating_command_block',
  'structure_block',
  'structure_void',
  'jigsaw',
  'light',
  'end_portal',
  'end_portal_frame',
  'end_gateway',
  'nether_portal',
  'reinforced_deepslate',
  'moving_piston',
  'spawner',
  'trial_spawner',
  'vault',
  'fire',
  'soul_fire',
  'bubble_column',
]);

const DIRECTION_MAP = {
  bac: { label: 'Bắc (-Z)', dx: 0, dz: -1 },
  b: { label: 'Bắc (-Z)', dx: 0, dz: -1 },
  north: { label: 'Bắc (-Z)', dx: 0, dz: -1 },
  n: { label: 'Bắc (-Z)', dx: 0, dz: -1 },
  nam: { label: 'Nam (+Z)', dx: 0, dz: 1 },
  south: { label: 'Nam (+Z)', dx: 0, dz: 1 },
  s: { label: 'Nam (+Z)', dx: 0, dz: 1 },
  dong: { label: 'Đông (+X)', dx: 1, dz: 0 },
  d: { label: 'Đông (+X)', dx: 1, dz: 0 },
  east: { label: 'Đông (+X)', dx: 1, dz: 0 },
  e: { label: 'Đông (+X)', dx: 1, dz: 0 },
  tay: { label: 'Tây (-X)', dx: -1, dz: 0 },
  t: { label: 'Tây (-X)', dx: -1, dz: 0 },
  west: { label: 'Tây (-X)', dx: -1, dz: 0 },
  w: { label: 'Tây (-X)', dx: -1, dz: 0 },
};

function stripDiacriticsLower(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'd')
    .toLowerCase()
    .trim();
}

function normalizeBlockId(raw) {
  const cleaned = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/^minecraft:/, '');
  return cleaned;
}

function parseIntStrict(token, min, max) {
  if (token === undefined || token === null || token === '') return null;
  if (!/^-?\d+$/.test(String(token).trim())) return null;
  const n = Number(token);
  if (!Number.isSafeInteger(n) || n < min || n > max) return null;
  return n;
}

/**
 * Bộ phân tích cú pháp lệnh tường minh, dùng chung cho Web Console và Chat Minecraft.
 */
function parseCommandText(rawInput, context = {}) {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed || trimmed.length > 160) {
    return { ok: false, error: 'Lệnh trống hoặc quá dài (tối đa 160 ký tự).' };
  }

  // Nếu từ chat Minecraft thì bắt buộc có dấu ! ở đầu để không bắt nhầm hội thoại bình thường
  if (context.fromChat && !trimmed.startsWith('!')) {
    return { ok: false, ignore: true };
  }

  const withoutPrefix = trimmed.replace(/^[!/]+/, '').trim();
  if (!withoutPrefix) {
    return { ok: false, error: 'Chưa nhập tên lệnh.' };
  }

  const tokens = withoutPrefix.split(/\s+/).filter(Boolean);
  const verb = stripDiacriticsLower(tokens[0]);

  // 1. Dừng & Đứng yên tại chỗ (để người chơi dễ ném đồ / trang bị)
  if (
    verb === 'dung' ||
    verb === 'stop' ||
    verb === 'dungyen' ||
    verb === 'hold' ||
    verb === 'stay' ||
    verb === 'huy' ||
    verb === 'cancel'
  ) {
    return { ok: true, action: 'stop' };
  }

  // 1b. Cho bot đi lại bình thường sau khi đứng yên (!tiep / !resume)
  if (
    verb === 'tiep' ||
    verb === 'tieptuc' ||
    verb === 'resume' ||
    verb === 'chay' ||
    verb === 'free' ||
    verb === 'tudo'
  ) {
    return { ok: true, action: 'resume' };
  }

  // 2. Xem trạng thái
  if (verb === 'trangthai' || verb === 'status' || verb === 'info') {
    return { ok: true, action: 'status' };
  }

  // 3. Dừng đào & về giao đồ
  if (verb === 've' || verb === 'tra' || verb === 'giao' || verb === 'deliver' || verb === 'return') {
    const targetPlayer = tokens[1] ? String(tokens[1]).trim() : '';
    if (targetPlayer && !PLAYER_NAME_REGEX.test(targetPlayer)) {
      return { ok: false, error: 'Tên người nhận đồ không hợp lệ (chỉ gồm chữ, số, dấu gạch dưới).' };
    }
    return {
      ok: true,
      action: 'deliver',
      targetPlayer: targetPlayer || null,
    };
  }

  // 4. Đi về phía người chơi (!den [ten], !come [ten], !vephia [ten])
  if (verb === 'den' || verb === 'come' || verb === 'vephia' || verb === 'follow' || verb === 'theotoi') {
    const targetPlayer = tokens[1] ? String(tokens[1]).trim() : '';
    if (targetPlayer && !PLAYER_NAME_REGEX.test(targetPlayer)) {
      return { ok: false, error: 'Tên người chơi không hợp lệ (3–16 ký tự chữ, số hoặc _).' };
    }
    return {
      ok: true,
      action: 'come',
      targetPlayer: targetPlayer || null,
    };
  }

  // 5. Đi tới tọa độ (!goto x z | !goto x y z | !toado x [y] z)
  if (verb === 'goto' || verb === 'toado' || verb === 'tp') {
    if (tokens.length === 3) {
      const x = parseIntStrict(tokens[1], -30000000, 30000000);
      const z = parseIntStrict(tokens[2], -30000000, 30000000);
      if (x === null || z === null) {
        return { ok: false, error: 'Tọa độ phải là số nguyên. Ví dụ: !goto 120 -45 hoặc !goto 120 64 -45' };
      }
      return { ok: true, action: 'goto', x, y: null, z };
    }
    if (tokens.length >= 4) {
      const x = parseIntStrict(tokens[1], -30000000, 30000000);
      const y = parseIntStrict(tokens[2], -64, 320);
      const z = parseIntStrict(tokens[3], -30000000, 30000000);
      if (x === null || y === null || z === null) {
        return { ok: false, error: 'Tọa độ không hợp lệ (Y từ -64 đến 320). Ví dụ: !goto 120 64 -45' };
      }
      return { ok: true, action: 'goto', x, y, z };
    }
    return { ok: false, error: 'Thiếu tọa độ. Nhập: !goto <x> <z> hoặc !goto <x> <y> <z>' };
  }

  // 6. Đi theo hướng (!di bac 30 | !di 120 -45 | !di 120 64 -45 | !go north 25)
  if (verb === 'di' || verb === 'go' || verb === 'walk' || verb === 'move') {
    if (tokens.length < 2) {
      return {
        ok: false,
        error: 'Thiếu đích đến. Dùng: !di <bac|nam|dong|tay> [số_block] hoặc !di <x> [y] <z>',
      };
    }

    const arg1Norm = stripDiacriticsLower(tokens[1]);
    if (DIRECTION_MAP[arg1Norm]) {
      const dirInfo = DIRECTION_MAP[arg1Norm];
      let distance = 24;
      if (tokens[2] !== undefined) {
        const parsedDist = parseIntStrict(tokens[2], 2, 256);
        if (parsedDist === null) {
          return { ok: false, error: 'Khoảng cách phải là số nguyên từ 2 đến 256 block.' };
        }
        distance = parsedDist;
      }
      return {
        ok: true,
        action: 'direction',
        directionKey: arg1Norm,
        directionLabel: dirInfo.label,
        dx: dirInfo.dx,
        dz: dirInfo.dz,
        distance,
      };
    }

    // Cho phép !di <x> <z> hoặc !di <x> <y> <z>
    if (tokens.length === 3) {
      const x = parseIntStrict(tokens[1], -30000000, 30000000);
      const z = parseIntStrict(tokens[2], -30000000, 30000000);
      if (x !== null && z !== null) {
        return { ok: true, action: 'goto', x, y: null, z };
      }
    }
    if (tokens.length >= 4) {
      const x = parseIntStrict(tokens[1], -30000000, 30000000);
      const y = parseIntStrict(tokens[2], -64, 320);
      const z = parseIntStrict(tokens[3], -30000000, 30000000);
      if (x !== null && y !== null && z !== null) {
        return { ok: true, action: 'goto', x, y, z };
      }
    }

    // Cho phép !di <ten_nguoi_choi> nếu không khớp hướng hay số
    if (PLAYER_NAME_REGEX.test(tokens[1])) {
      return { ok: true, action: 'come', targetPlayer: tokens[1] };
    }

    return {
      ok: false,
      error: 'Hướng không hợp lệ. Dùng: bac, nam, dong, tay (hoặc north, south, east, west), hoặc nhập tọa độ X Z.',
    };
  }

  // 7. Tìm & đào block theo đúng tên gạch dưới (!dao oak_log 32 | !dao oak_log | !mine stone 16)
  if (verb === 'dao' || verb === 'mine' || verb === 'chat' || verb === 'lay' || verb === 'farm') {
    if (tokens.length < 2) {
      return {
        ok: false,
        error: 'Thiếu tên block. Nhập đúng tên gạch dưới, ví dụ: !dao oak_log 32 hoặc !dao stone',
      };
    }
    const blockName = normalizeBlockId(tokens[1]);
    if (!BLOCK_NAME_REGEX.test(blockName)) {
      return {
        ok: false,
        error: `Tên block "${tokens[1]}" không hợp lệ. Hãy nhập chữ thường và dấu gạch dưới, ví dụ: oak_log, cobblestone, coal_ore.`,
      };
    }

    let count = null; // null = đào liên tục cho tới khi người dùng gọi !ve hoặc !dung
    if (tokens[2] !== undefined) {
      const parsedCount = parseIntStrict(tokens[2], 1, 256);
      if (parsedCount === null) {
        return { ok: false, error: 'Số lượng cần đào phải là số nguyên từ 1 đến 256 (hoặc bỏ trống để đào tới khi gọi dừng).' };
      }
      count = parsedCount;
    }

    // Tùy chọn tham số thứ 4: tên người nhận (chủ yếu khi gọi từ Web Console)
    let receiver = null;
    if (tokens[3] !== undefined) {
      if (!PLAYER_NAME_REGEX.test(tokens[3])) {
        return { ok: false, error: 'Tên người nhận không hợp lệ (3–16 ký tự chữ, số, _).' };
      }
      receiver = tokens[3];
    }

    return {
      ok: true,
      action: 'mine',
      blockName,
      targetCount: count,
      receiver,
    };
  }

  return {
    ok: false,
    error: `Không nhận diện được lệnh "${tokens[0]}". Các lệnh hợp lệ: !di, !den, !goto, !dao <block> [số], !ve, !dung, !trangthai.`,
  };
}

function createCommandEngine(bot, deps) {
  const {
    log,
    isAlive,
    isShuttingDown,
    equipBestToolForBlock,
    blockPlacer,
    setManualLookLock,
    setLookTarget,
    triggerShortJump,
    getHomePos,
    allowedChatOwners = [],
    onCommandStateChanged,
  } = deps;

  const ownerSet = new Set(
    allowedChatOwners
      .map((s) => String(s || '').trim().toLowerCase())
      .filter(Boolean)
  );
  const primaryOwnerName = allowedChatOwners[0] || null;

  let nextTaskId = 1;
  let activeTask = null;
  let activePath = [];
  let pathIndex = 0;
  let lastPathPlanAt = 0;
  let waypointStartedAt = 0;
  let digBusy = false;
  let deliverBusy = false;
  let lastSearchAt = 0;
  let lastChatCmdBySender = new Map();
  let lastWhisperBySender = new Map();
  let lastUnauthRejectBySender = new Map();
  let reactionDelayUntil = 0;
  let lastOfflineNoticeAt = 0;

  function safeWhisper(playerName, text, bypassThrottle = false) {
    if (!playerName || !PLAYER_NAME_REGEX.test(playerName)) return false;
    if (!bot || typeof bot.chat !== 'function') return false;
    if (bot.username && playerName.toLowerCase() === String(bot.username).toLowerCase()) return false;
    const now = Date.now();
    const key = playerName.toLowerCase();
    const prevAt = lastWhisperBySender.get(key) || 0;
    if (!bypassThrottle && now - prevAt < 900) return false;
    const cleanText = String(text || '')
      .replace(/[\r\n\t]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 140);
    if (!cleanText) return false;
    lastWhisperBySender.set(key, now);
    try {
      bot.chat(`/msg ${playerName} ${cleanText}`);
      return true;
    } catch {
      return false;
    }
  }

  function extractCommandVerbIfPrefixed(rawText) {
    const trimmed = String(rawText || '').trim();
    if (!trimmed.startsWith('!')) return null;
    const body = trimmed.slice(1).trim();
    if (!body) return null;
    const first = body.split(/\s+/)[0];
    return stripDiacriticsLower(first);
  }

  // Bộ nhớ tránh lặp vào khối không đào được trong 25 giây
  const unreachableBlocks = new Map();

  // Ghi nhớ vị trí cuối nhìn thấy của từng người chơi để xử lý khi họ đi xa hoặc thoát server
  const lastKnownPlayerPositions = new Map();

  function clearCmdPath() {
    activePath = [];
    pathIndex = 0;
  }

  function updateKnownPlayers() {
    if (!bot.players) return;
    for (const [name, p] of Object.entries(bot.players)) {
      if (!name || name === bot.username) continue;
      if (p && p.entity && p.entity.position) {
        lastKnownPlayerPositions.set(name.toLowerCase(), {
          name,
          x: p.entity.position.x,
          y: p.entity.position.y,
          z: p.entity.position.z,
          seenAt: Date.now(),
        });
      }
    }
  }

  function findOnlinePlayerEntry(nameHint) {
    if (!bot.players) return null;
    if (nameHint) {
      const lower = nameHint.toLowerCase();
      for (const [name, p] of Object.entries(bot.players)) {
        if (name.toLowerCase() === lower) {
          return { name, player: p };
        }
      }
      return null;
    }

    // Nếu không ghi tên (gọi từ Web): ưu tiên chủ bot trong whitelist, sau đó người chơi gần nhất
    if (primaryOwnerName) {
      const foundPrimary = findOnlinePlayerEntry(primaryOwnerName);
      if (foundPrimary) return foundPrimary;
    }

    let nearest = null;
    let bestDist = Infinity;
    const myPos = bot.entity?.position;
    for (const [name, p] of Object.entries(bot.players)) {
      if (!name || name === bot.username) continue;
      if (p && p.entity && p.entity.position && myPos) {
        const d = myPos.distanceTo(p.entity.position);
        if (d < bestDist) {
          bestDist = d;
          nearest = { name, player: p };
        }
      } else if (!nearest) {
        nearest = { name, player: p };
      }
    }
    return nearest;
  }

  function getDropItemNamesForBlock(blockDef) {
    const names = new Set();
    if (!blockDef) return names;
    names.add(blockDef.name);

    const itemsById = bot.registry?.items;
    if (Array.isArray(blockDef.drops) && itemsById) {
      for (const drop of blockDef.drops) {
        const dropId = typeof drop === 'number' ? drop : drop?.drop?.id ?? drop?.id;
        if (dropId !== undefined && itemsById[dropId]?.name) {
          names.add(itemsById[dropId].name);
        }
      }
    }

    // Một vài trường hợp phổ biến khi registry không điền đầy đủ bảng drops
    if (blockDef.name === 'stone') names.add('cobblestone');
    if (blockDef.name === 'deepslate') names.add('cobbled_deepslate');
    if (blockDef.name === 'grass_block' || blockDef.name === 'mycelium' || blockDef.name === 'podzol') {
      names.add('dirt');
    }
    if (blockDef.name.endsWith('_coal_ore') || blockDef.name === 'coal_ore') names.add('coal');
    if (blockDef.name.endsWith('_iron_ore') || blockDef.name === 'iron_ore') names.add('raw_iron');
    if (blockDef.name.endsWith('_copper_ore') || blockDef.name === 'copper_ore') names.add('raw_copper');
    if (blockDef.name.endsWith('_gold_ore') || blockDef.name === 'gold_ore') names.add('raw_gold');
    if (blockDef.name.endsWith('_diamond_ore') || blockDef.name === 'diamond_ore') names.add('diamond');
    if (blockDef.name.endsWith('_emerald_ore') || blockDef.name === 'emerald_ore') names.add('emerald');
    if (blockDef.name.endsWith('_redstone_ore') || blockDef.name === 'redstone_ore') names.add('redstone');
    if (blockDef.name.endsWith('_lapis_ore') || blockDef.name === 'lapis_ore') names.add('lapis_lazuli');
    if (blockDef.name === 'clay') names.add('clay_ball');
    if (blockDef.name === 'snow_block' || blockDef.name === 'snow') names.add('snowball');
    if (blockDef.name === 'gravel') names.add('flint');

    return names;
  }

  function countMatchingInventoryItems(itemNameSet) {
    if (!bot.inventory || !itemNameSet || itemNameSet.size === 0) return 0;
    let total = 0;
    const items = bot.inventory.items();
    for (let i = 0; i < items.length; i++) {
      if (itemNameSet.has(items[i].name)) {
        total += items[i].count;
      }
    }
    return total;
  }

  function notifyChanged() {
    if (typeof onCommandStateChanged === 'function') {
      onCommandStateChanged(getPublicState());
    }
  }

  function getPublicState() {
    if (!activeTask) return null;
    return {
      id: activeTask.id,
      type: activeTask.type,
      state: activeTask.state,
      summary: activeTask.summary,
      blockName: activeTask.blockName || null,
      collected: activeTask.collected ?? 0,
      targetCount: activeTask.targetCount ?? null,
      requester: activeTask.requester || null,
      waitingOffline: Boolean(activeTask.waitingOffline),
      targetPos: activeTask.goalPos
        ? {
            x: Math.round(activeTask.goalPos.x * 10) / 10,
            y: Math.round(activeTask.goalPos.y * 10) / 10,
            z: Math.round(activeTask.goalPos.z * 10) / 10,
          }
        : null,
      startedAt: activeTask.startedAt,
    };
  }

  function getActiveGoalForMap() {
    if (!activeTask || !activeTask.goalPos) return null;
    return {
      type: `cmd_${activeTask.type}`,
      label: activeTask.summary,
      state: activeTask.waitingOffline ? 'waiting_requester' : activeTask.state,
      x: Math.round(activeTask.goalPos.x * 10) / 10,
      y: Math.round(activeTask.goalPos.y * 10) / 10,
      z: Math.round(activeTask.goalPos.z * 10) / 10,
    };
  }

  function getActivePathForMap() {
    if (!activeTask || activePath.length === 0) return [];
    const out = [];
    for (let i = pathIndex; i < activePath.length && out.length < 14; i++) {
      out.push([
        Math.round(activePath[i].x * 10) / 10,
        Math.round(activePath[i].z * 10) / 10,
      ]);
    }
    return out;
  }

  function cancelTask(reason) {
    if (!activeTask) {
      if (reason) log('CMD', reason);
      return;
    }
    const prevSummary = activeTask.summary;
    activeTask = null;
    clearCmdPath();
    try {
      bot.clearControlStates();
    } catch {
      // ignore
    }
    if (reason) {
      log('CMD', `${reason} (đã dừng: ${prevSummary}).`);
    }
    notifyChanged();
  }

  function beginDelivery(receiverOverride = null) {
    if (!activeTask) {
      return { ok: false, message: 'Hiện không có nhiệm vụ đào khối nào đang giữ đồ để mang về.' };
    }

    const receiver = receiverOverride || activeTask.requester || primaryOwnerName || null;
    activeTask.requester = receiver;
    activeTask.type = 'mine';
    activeTask.state = 'delivering';
    activeTask.waitingOffline = false;
    activeTask.currentMineBlock = null;
    clearCmdPath();

    // Cập nhật số lượng thực tế đang có trong kho đồ
    if (activeTask.dropItemNames) {
      const currentTotal = countMatchingInventoryItems(activeTask.dropItemNames);
      const gained = Math.max(0, currentTotal - (activeTask.baselineInventoryCount || 0));
      activeTask.collected = Math.max(activeTask.collected || 0, gained);
    }

    const who = receiver || 'người chơi gần nhất';
    activeTask.summary = `Mang ${activeTask.collected} ${activeTask.blockName} về giao cho ${who}`;
    log('CMD', `Chuyển sang chế độ giao đồ: ${activeTask.summary}.`);
    notifyChanged();
    return { ok: true, message: activeTask.summary };
  }

  /**
   * Nhận và khởi chạy một lệnh đã xác thực (từ Web Console, Chat hoặc Tin nhắn riêng Minecraft).
   * Khi người chơi gửi yêu cầu trong game, bot sẽ nhắn riêng (/msg) báo rõ Đã nhận hoặc Từ chối!
   */
  function executeCommand(rawText, meta = {}) {
    const fromChat = Boolean(meta.fromChat);
    const fromWhisper = Boolean(meta.fromWhisper);
    const sender = meta.sender ? String(meta.sender).trim() : null;
    const res = executeCommandCore(rawText, meta);

    if (fromChat && sender && sender !== bot.username && res && !res.ignore) {
      if (res.ok) {
        safeWhisper(sender, `Đã nhận: ${res.message || 'Đang thực hiện yêu cầu.'}`);
      } else {
        // Chỉ nhắn từ chối khi là lệnh của bot hoặc gửi trực tiếp qua tin nhắn riêng (tránh bắt nhầm plugin !home/!kit)
        const verb = extractCommandVerbIfPrefixed(rawText);
        if (fromWhisper || (verb && KNOWN_COMMAND_VERBS.has(verb))) {
          safeWhisper(sender, `Từ chối: ${res.error || 'Yêu cầu không hợp lệ.'}`);
        }
      }
    }
    return res;
  }

  function executeCommandCore(rawText, meta = {}) {
    const fromChat = Boolean(meta.fromChat);
    const fromWhisper = Boolean(meta.fromWhisper);
    const sender = meta.sender ? String(meta.sender).trim() : null;

    if (fromChat) {
      if (!sender || sender === bot.username) {
        return { ok: false, ignore: true };
      }

      const verb = extractCommandVerbIfPrefixed(rawText);
      const isKnownBotCommand = Boolean(verb && KNOWN_COMMAND_VERBS.has(verb));

      // Nếu cấu hình có danh sách chủ sở hữu, chỉ cho phép người trong danh sách ra lệnh qua chat/nhắn riêng
      if (ownerSet.size > 0 && !ownerSet.has(sender.toLowerCase())) {
        if (isKnownBotCommand || (fromWhisper && String(rawText || '').trim().startsWith('!'))) {
          const nowUnauth = Date.now();
          const prevReject = lastUnauthRejectBySender.get(sender.toLowerCase()) || 0;
          if (nowUnauth - prevReject >= 4000) {
            lastUnauthRejectBySender.set(sender.toLowerCase(), nowUnauth);
            log('CMD', `Từ chối lệnh từ ${sender} (không nằm trong danh sách chủ bot).`);
            return {
              ok: false,
              error: 'Chỉ tài khoản chủ bot mới được dùng lệnh điều khiển này.',
            };
          }
        }
        return { ok: false, ignore: true };
      }

      // Chống spam lệnh từ chat (giãn cách tối thiểu 1.2 giây mỗi người)
      const now = Date.now();
      const prevAt = lastChatCmdBySender.get(sender.toLowerCase()) || 0;
      if (now - prevAt < 1200) {
        return { ok: false, ignore: true };
      }
      lastChatCmdBySender.set(sender.toLowerCase(), now);
    }

    const parsed = parseCommandText(rawText, { fromChat });
    if (!parsed.ok) {
      if (!parsed.ignore) {
        log('CMD', `Lệnh không hợp lệ (${meta.source || 'web'}): ${parsed.error}`);
      }
      return parsed;
    }

    if (!isAlive() || !bot.entity || !bot.entity.position) {
      const msg = 'Bot chưa vào trong thế giới game nên chưa thể thực hiện lệnh.';
      log('CMD', msg);
      return { ok: false, error: msg };
    }

    updateKnownPlayers();
    const pos = bot.entity.position;
    const now = Date.now();

    if (parsed.action === 'stop') {
      const hadTask = Boolean(activeTask && activeTask.type !== 'hold');
      clearCmdPath();
      try {
        bot.clearControlStates();
      } catch {
        // ignore
      }
      activeTask = {
        id: nextTaskId++,
        type: 'hold',
        state: 'holding',
        summary: 'Đang đứng yên tại chỗ (sẵn sàng nhặt đồ, gõ !tiep để đi lại)',
        goalPos: { x: pos.x, y: pos.y, z: pos.z },
        requester: sender || primaryOwnerName || null,
        startedAt: now,
        lastFullWarnAt: 0,
      };
      log(
        'CMD',
        hadTask
          ? 'Đã hủy nhiệm vụ cũ và đứng yên tại chỗ (sẵn sàng nhận đồ — gõ !tiep để đi lại).'
          : 'Bot đã đứng yên tại chỗ (sẵn sàng nhận đồ — gõ !tiep để đi lại).'
      );
      notifyChanged();
      return {
        ok: true,
        message: 'Đã dừng và đứng yên tại chỗ để bạn ném đồ. Gõ !tiep khi muốn tôi đi lại bình thường.',
      };
    }

    if (parsed.action === 'resume') {
      if (!activeTask) {
        log('CMD', 'Bot đang tự do di chuyển sẵn rồi.');
        return { ok: true, message: 'Tôi đang đi lại bình thường sẵn rồi.' };
      }
      cancelTask('Nhận lệnh !tiep — quay lại chế độ đi lại bình thường');
      return { ok: true, message: 'Đã tắt đứng yên, tiếp tục đi lại bình thường.' };
    }

    if (parsed.action === 'status') {
      if (!activeTask) {
        const msg = `Bot đang ở chế độ tự do tại (${Math.floor(pos.x)}, ${Math.floor(pos.y)}, ${Math.floor(pos.z)}).`;
        log('CMD', msg);
        return { ok: true, message: msg };
      }
      const progressText = activeTask.blockName
        ? ` | Tiến độ: ${activeTask.collected}${activeTask.targetCount ? `/${activeTask.targetCount}` : ''} ${activeTask.blockName}`
        : '';
      const offlineText = activeTask.waitingOffline ? ' | Đang chờ người yêu cầu vào lại server' : '';
      const msg = `Lệnh #${activeTask.id}: ${activeTask.summary}${progressText}${offlineText}.`;
      log('CMD', msg);
      return { ok: true, message: msg };
    }

    if (parsed.action === 'deliver') {
      const targetName = parsed.targetPlayer || sender || activeTask?.requester || primaryOwnerName || null;
      if (activeTask && activeTask.blockName) {
        return beginDelivery(targetName);
      }
      // Nếu không đang đào khối -> hiểu như lệnh đi về phía người chơi đó
      parsed.action = 'come';
      parsed.targetPlayer = targetName;
    }

    // Độ trễ phản xạ siêu gọn trước khi quay đầu thực thi lệnh mới (80 - 180ms)
    reactionDelayUntil = now + Math.floor(80 + Math.random() * 100);
    clearCmdPath();
    unreachableBlocks.clear();

    if (parsed.action === 'direction') {
      const targetX = Math.floor(pos.x) + parsed.dx * parsed.distance + 0.5;
      const targetZ = Math.floor(pos.z) + parsed.dz * parsed.distance + 0.5;
      activeTask = {
        id: nextTaskId++,
        type: 'goto',
        state: 'moving',
        summary: `Đi hướng ${parsed.directionLabel} ${parsed.distance} block tới (${Math.floor(targetX)}, ${Math.floor(targetZ)})`,
        goalPos: { x: targetX, y: Math.floor(pos.y), z: targetZ },
        hasExactY: false,
        requester: sender || primaryOwnerName || null,
        startedAt: now,
        lastProgressAt: now,
        lastProgressPos: { x: pos.x, z: pos.z },
      };
      log('CMD', `Nhận lệnh: ${activeTask.summary}.`);
      notifyChanged();
      return { ok: true, message: activeTask.summary };
    }

    if (parsed.action === 'goto') {
      const targetY = parsed.y !== null ? parsed.y : Math.floor(pos.y);
      activeTask = {
        id: nextTaskId++,
        type: 'goto',
        state: 'moving',
        summary:
          parsed.y !== null
            ? `Đi tới tọa độ (${parsed.x}, ${parsed.y}, ${parsed.z})`
            : `Đi tới tọa độ (${parsed.x}, ${parsed.z})`,
        goalPos: { x: parsed.x + 0.5, y: targetY, z: parsed.z + 0.5 },
        hasExactY: parsed.y !== null,
        requester: sender || primaryOwnerName || null,
        startedAt: now,
        lastProgressAt: now,
        lastProgressPos: { x: pos.x, z: pos.z },
      };
      log('CMD', `Nhận lệnh: ${activeTask.summary}.`);
      notifyChanged();
      return { ok: true, message: activeTask.summary };
    }

    if (parsed.action === 'come') {
      const requestedName = parsed.targetPlayer || sender || primaryOwnerName || null;
      const found = findOnlinePlayerEntry(requestedName);

      if (!found) {
        const known = requestedName ? lastKnownPlayerPositions.get(requestedName.toLowerCase()) : null;
        if (known) {
          activeTask = {
            id: nextTaskId++,
            type: 'come',
            state: 'moving',
            summary: `Đi tới vị trí cuối của ${known.name} (${Math.floor(known.x)}, ${Math.floor(known.z)})`,
            targetPlayer: known.name,
            goalPos: { x: known.x, y: known.y, z: known.z },
            requester: known.name,
            startedAt: now,
            lastProgressAt: now,
            lastProgressPos: { x: pos.x, z: pos.z },
          };
          log('CMD', `${known.name} đang không trực tuyến — bot đi tới vị trí cuối cùng đã biết.`);
          notifyChanged();
          return { ok: true, message: activeTask.summary };
        }
        const errMsg = requestedName
          ? `Không thấy người chơi "${requestedName}" trên máy chủ.`
          : 'Không thấy người chơi nào quanh đây. Hãy nhập rõ tên, ví dụ: !den TenCuaBan';
        log('CMD', errMsg);
        return { ok: false, error: errMsg };
      }

      const targetEnt = found.player?.entity;
      const knownPos = targetEnt?.position
        ? { x: targetEnt.position.x, y: targetEnt.position.y, z: targetEnt.position.z }
        : lastKnownPlayerPositions.get(found.name.toLowerCase()) || null;

      if (!knownPos) {
        const errMsg = `Thấy "${found.name}" đang online nhưng ở quá xa tầm tải chunk của bot. Hãy lại gần hơn hoặc dùng lệnh !goto <x> <z>.`;
        log('CMD', errMsg);
        return { ok: false, error: errMsg };
      }

      activeTask = {
        id: nextTaskId++,
        type: 'come',
        state: 'moving',
        summary: `Đi về phía ${found.name}`,
        targetPlayer: found.name,
        goalPos: { x: knownPos.x, y: knownPos.y, z: knownPos.z },
        requester: found.name,
        startedAt: now,
        lastProgressAt: now,
        lastProgressPos: { x: pos.x, z: pos.z },
      };
      log('CMD', `Nhận lệnh: ${activeTask.summary} (${Math.floor(knownPos.x)}, ${Math.floor(knownPos.y)}, ${Math.floor(knownPos.z)}).`);
      notifyChanged();
      return { ok: true, message: activeTask.summary };
    }

    if (parsed.action === 'mine') {
      const blockName = parsed.blockName;
      if (UNBREAKABLE_OR_INVALID_BLOCKS.has(blockName)) {
        const errMsg = `Block "${blockName}" không thể đào trong chế độ sinh tồn (khối bất hoại hoặc chất lỏng).`;
        log('CMD', errMsg);
        return { ok: false, error: errMsg };
      }

      const blockDef = bot.registry?.blocksByName?.[blockName];
      if (!blockDef) {
        const errMsg = `Không tìm thấy block "${blockName}" trong phiên bản Minecraft này. Hãy nhập đúng ID gạch dưới (VD: oak_log, spruce_log, stone, dirt, sand, coal_ore).`;
        log('CMD', errMsg);
        return { ok: false, error: errMsg };
      }

      if (blockDef.diggable === false) {
        const errMsg = `Block "${blockName}" không thể đào được bằng tay hoặc công cụ thường.`;
        log('CMD', errMsg);
        return { ok: false, error: errMsg };
      }

      const dropItemNames = getDropItemNamesForBlock(blockDef);
      const baselineInventoryCount = countMatchingInventoryItems(dropItemNames);

      // Xác định người yêu cầu (ưu tiên: tham số truyền vào -> người chat -> chủ bot trong whitelist -> người chơi gần nhất)
      let requester = parsed.receiver || sender || primaryOwnerName || null;
      if (!requester) {
        const nearest = findOnlinePlayerEntry(null);
        if (nearest) requester = nearest.name;
      }

      let requesterLastPos = null;
      if (requester) {
        const onlineEntry = findOnlinePlayerEntry(requester);
        if (onlineEntry?.player?.entity?.position) {
          const rp = onlineEntry.player.entity.position;
          requesterLastPos = { x: rp.x, y: rp.y, z: rp.z };
        } else {
          const prevKnown = lastKnownPlayerPositions.get(requester.toLowerCase());
          if (prevKnown) {
            requesterLastPos = { x: prevKnown.x, y: prevKnown.y, z: prevKnown.z };
          }
        }
      }

      const qtyText = parsed.targetCount ? `${parsed.targetCount} ` : 'liên tục ';
      const whoText = requester ? ` cho ${requester}` : '';
      activeTask = {
        id: nextTaskId++,
        type: 'mine',
        state: 'searching',
        summary: `Tìm & đào ${qtyText}${blockName}${whoText}`,
        blockName,
        blockId: blockDef.id,
        dropItemNames,
        baselineInventoryCount,
        collected: 0,
        brokenCount: 0,
        targetCount: parsed.targetCount,
        requester,
        requesterLastPos,
        waitingOffline: false,
        goalPos: null,
        currentMineBlock: null,
        roamAngle: Math.random() * Math.PI * 2,
        roamOrigin: { x: pos.x, y: pos.y, z: pos.z },
        roamRadius: 12,
        startedAt: now,
        lastProgressAt: now,
        lastProgressPos: { x: pos.x, z: pos.z },
      };

      log(
        'CMD',
        `Bắt đầu: ${activeTask.summary}${parsed.targetCount ? '' : ' (gọi !ve để mang về giao hoặc !dung để hủy)'}.`
      );
      notifyChanged();
      return { ok: true, message: activeTask.summary };
    }

    return { ok: false, error: 'Lệnh không được hỗ trợ.' };
  }

  /**
   * Tự động phát hiện khi người yêu cầu vào lại server để tiếp tục mang đồ đi giao!
   */
  function onPlayerJoined(player) {
    if (!player || !player.username || !activeTask) return;
    if (
      activeTask.waitingOffline &&
      activeTask.requester &&
      player.username.toLowerCase() === activeTask.requester.toLowerCase()
    ) {
      activeTask.waitingOffline = false;
      activeTask.state = 'delivering';
      activeTask.summary = `${activeTask.requester} đã vào lại! Đang mang ${activeTask.collected} ${activeTask.blockName} tới giao`;
      log('CMD', `Phát hiện ${activeTask.requester} đã vào lại server — tiếp tục quay lại giao ${activeTask.collected} ${activeTask.blockName}!`);
      clearCmdPath();
      notifyChanged();
    }
  }

  function onPlayerLeft(player) {
    if (!player || !player.username || !activeTask) return;
    if (
      activeTask.requester &&
      player.username.toLowerCase() === activeTask.requester.toLowerCase()
    ) {
      if (activeTask.state === 'delivering') {
        enterWaitingForOfflineRequester('thoát khỏi server giữa lúc đang giao đồ');
      } else if (activeTask.type === 'mine') {
        log(
          'CMD',
          `Lưu ý: ${activeTask.requester} vừa thoát server. Bot vẫn tiếp tục đào và sẽ giữ an toàn vật phẩm trong kho đồ chờ quay lại.`
        );
      }
    }
  }

  function enterWaitingForOfflineRequester(reasonText) {
    if (!activeTask) return;
    const now = Date.now();
    activeTask.waitingOffline = true;
    activeTask.state = 'waiting_requester';
    clearCmdPath();

    const safeAnchor =
      activeTask.requesterLastPos ||
      (activeTask.requester ? lastKnownPlayerPositions.get(activeTask.requester.toLowerCase()) : null) ||
      getHomePos?.() ||
      (bot.entity?.position
        ? { x: bot.entity.position.x, y: bot.entity.position.y, z: bot.entity.position.z }
        : null);

    if (safeAnchor) {
      activeTask.goalPos = { x: safeAnchor.x, y: safeAnchor.y, z: safeAnchor.z };
    }

    activeTask.summary = `Giữ ${activeTask.collected} ${activeTask.blockName} chờ ${activeTask.requester || 'người yêu cầu'} quay lại`;
    if (now - lastOfflineNoticeAt >= 8000) {
      lastOfflineNoticeAt = now;
      log(
        'CMD',
        `${activeTask.requester || 'Người yêu cầu'} đã ${reasonText} — bot KHÔNG vứt đồ ra đất, đang giữ an toàn ${activeTask.collected} ${activeTask.blockName} trong kho đồ chờ quay lại (hoặc nhập !tra <tên_khác> / !dung).`
      );
    }
    notifyChanged();
  }

  /**
   * Di chuyển từng bước mượt bằng Micro-A* 3D hướng về đích (hỗ trợ đi xa hàng trăm block bằng cách chia chặng 14 block).
   */
  function navigateTowardTarget(pos, targetPos, now, stopRadius = 1.6) {
    const dx = targetPos.x - pos.x;
    const dz = targetPos.z - pos.z;
    const distXZ = Math.hypot(dx, dz);

    if (distXZ <= stopRadius) {
      bot.setControlState('forward', false);
      bot.setControlState('sprint', false);
      clearCmdPath();
      return 'arrived';
    }

    // Nếu đang bám đường Micro-A* hiện tại
    if (activePath.length > 0 && pathIndex < activePath.length) {
      while (pathIndex < activePath.length) {
        const wp = activePath[pathIndex];
        const d = Math.hypot(wp.x - pos.x, wp.z - pos.z);
        const dy = Math.abs(wp.y - pos.y);
        if (d <= 0.98 && dy <= 1.4) {
          pathIndex++;
          waypointStartedAt = now;
        } else {
          break;
        }
      }

      if (pathIndex < activePath.length) {
        if (waypointStartedAt > 0 && now - waypointStartedAt > 4200) {
          clearCmdPath();
        } else {
          const wp = activePath[pathIndex];
          const wdx = wp.x - pos.x;
          const wdz = wp.z - pos.z;
          const moveYaw = Math.atan2(-wdx, -wdz);
          const nearCheck = isDirectionSafeStep(bot, pos, moveYaw, 0.72, false);

          if (!nearCheck.safe) {
            clearCmdPath();
          } else {
            setLookTarget(moveYaw, Math.max(-0.4, Math.min(0.4, (wp.y - pos.y) * 0.28)));
            const yawErr = Math.abs(normalizeAngle(moveYaw - bot.entity.yaw));
            if (yawErr > 1.15) {
              bot.setControlState('forward', false);
              bot.setControlState('sprint', false);
              return 'moving';
            }
            bot.setControlState('sneak', false);
            bot.setControlState('back', false);
            bot.setControlState('forward', true);
            bot.setControlState('sprint', distXZ > 6 && nearCheck.kind === 'flat' && yawErr < 0.35);

            if (
              (nearCheck.kind === 'step_up' || wp.y > pos.y + 0.45) &&
              bot.entity.onGround
            ) {
              triggerShortJump(240);
            }
            return 'moving';
          }
        }
      } else {
        clearCmdPath();
      }
    }

    // Lập kế hoạch chặng mới tối đa 18 block hướng về đích bằng A* có cache nhanh
    if (now - lastPathPlanAt >= 450) {
      lastPathPlanAt = now;
      const hopDist = Math.min(distXZ, 18);
      const ratio = hopDist / Math.max(0.001, distXZ);
      const subTarget = {
        x: pos.x + dx * ratio,
        y: targetPos.y ?? pos.y,
        z: pos.z + dz * ratio,
      };

      const plan = findPath3D(bot, pos, subTarget, {
        avoidCaves: false,
        maxNodes: 200,
        maxRange: 22,
        goalRadius: Math.min(stopRadius, 1.5),
      });

      if (plan.waypoints.length > 0) {
        activePath = plan.waypoints;
        pathIndex = 0;
        waypointStartedAt = now;
        return 'moving';
      }

      // Nếu A* không qua được -> thử bước trực tiếp an toàn theo hướng đích
      const directYaw = Math.atan2(-dx, -dz);
      const angles = [0, 0.45, -0.45, 0.9, -0.9, 1.35, -1.35];
      for (let i = 0; i < angles.length; i++) {
        const candYaw = normalizeAngle(directYaw + angles[i]);
        const check = isDirectionSafeStep(bot, pos, candYaw, 0.85, false);
        if (check.safe) {
          setLookTarget(candYaw, check.kind === 'step_up' ? -0.18 : 0.02);
          bot.setControlState('sneak', false);
          bot.setControlState('back', false);
          bot.setControlState('forward', true);
          bot.setControlState('sprint', false);
          if (check.kind === 'step_up' && bot.entity.onGround) {
            triggerShortJump(240);
          }
          return 'moving';
        }
      }

      bot.setControlState('forward', false);
      bot.setControlState('sprint', false);
      return 'blocked';
    }

    return 'moving';
  }

  function isSafeCandidateBlock(block) {
    if (!block || !block.position) return false;
    const p = block.position;
    if (isHazardBlock(block) || isWaterBlock(block)) return false;
    if (hasFluidOrHazardAdjacent(bot, p.x, p.y, p.z)) return false;
    // Không đào đúng khối ngay dưới chân mình nếu phía dưới là hố sâu
    const myPos = bot.entity?.position;
    if (myPos) {
      const mx = Math.floor(myPos.x);
      const my = Math.floor(myPos.y);
      const mz = Math.floor(myPos.z);
      if (p.x === mx && p.z === mz && p.y === my - 1) {
        const below2 = getBlockSafe(bot, p.x, p.y - 1, p.z);
        if (isPassableBlock(below2) || isHazardBlock(below2)) return false;
      }
    }
    return true;
  }

  function findBestTargetBlock(pos, blockId, now) {
    // Dọn cache các khối quá hạn 25s
    for (const [key, expiresAt] of unreachableBlocks.entries()) {
      if (now >= expiresAt) unreachableBlocks.delete(key);
    }

    if (typeof bot.findBlocks !== 'function') return null;
    const positions = bot.findBlocks({
      matching: blockId,
      maxDistance: 32,
      count: 24,
    });
    if (!positions || positions.length === 0) return null;

    let bestBlock = null;
    let bestScore = Infinity;

    for (let i = 0; i < positions.length; i++) {
      const bp = positions[i];
      const key = `${bp.x},${bp.y},${bp.z}`;
      if (unreachableBlocks.has(key)) continue;

      const dy = bp.y - pos.y;
      if (dy > 5 || dy < -4) continue; // giữ trong vùng leo/với tới khả thi

      const blk = getBlockSafe(bot, bp.x, bp.y, bp.z);
      if (!blk || blk.type !== blockId) continue;
      if (!isSafeCandidateBlock(blk)) continue;

      const dist = Math.hypot(bp.x + 0.5 - pos.x, bp.z + 0.5 - pos.z);
      const score = dist + Math.abs(dy) * 1.6;
      if (score < bestScore) {
        bestScore = score;
        bestBlock = blk;
      }
    }

    return bestBlock;
  }

  function findAnyNearbyDroppedItem(pos, maxDist = 5.0) {
    if (!bot.entities) return null;
    let best = null;
    let bestDist = maxDist;
    for (const ent of Object.values(bot.entities)) {
      if (!ent || !ent.position) continue;
      const isItem = ent.name === 'item' || ent.type === 'object' || ent.displayName === 'Item';
      if (!isItem) continue;
      const d = Math.hypot(ent.position.x - pos.x, ent.position.z - pos.z);
      const dy = Math.abs(ent.position.y - pos.y);
      if (d < bestDist && dy <= 2.4) {
        bestDist = d;
        best = ent;
      }
    }
    return best;
  }

  function findNearbyDroppedItem(pos, dropItemNames) {
    if (!bot.entities || !dropItemNames) return null;
    let best = null;
    let bestDist = 4.8;
    for (const ent of Object.values(bot.entities)) {
      if (!ent || !ent.position) continue;
      const isItem = ent.name === 'item' || ent.type === 'object' || ent.displayName === 'Item';
      if (!isItem) continue;
      const d = Math.hypot(ent.position.x - pos.x, ent.position.z - pos.z);
      const dy = Math.abs(ent.position.y - pos.y);
      if (d < bestDist && dy <= 2.2) {
        bestDist = d;
        best = ent;
      }
    }
    return best;
  }

  async function digTargetBlockAsync(block) {
    if (digBusy || !activeTask || !block || !block.position) return;
    digBusy = true;
    const taskId = activeTask.id;
    const bp = block.position.clone();
    const key = `${bp.x},${bp.y},${bp.z}`;

    try {
      bot.clearControlStates();
      setManualLookLock(true);

      const fresh = getBlockSafe(bot, bp.x, bp.y, bp.z);
      if (!fresh || fresh.type !== activeTask.blockId) {
        return;
      }

      await equipBestToolForBlock(bot, fresh);
      const center = bp.offset(0.5, 0.5, 0.5);
      await bot.lookAt(center, false);
      await new Promise((r) => setTimeout(r, 90 + Math.floor(Math.random() * 110)));

      if (!isAlive() || isShuttingDown() || !activeTask || activeTask.id !== taskId) return;

      const checkAgain = getBlockSafe(bot, bp.x, bp.y, bp.z);
      if (!checkAgain || checkAgain.type !== activeTask.blockId) return;

      await bot.dig(checkAgain, true);

      if (activeTask && activeTask.id === taskId) {
        activeTask.brokenCount = (activeTask.brokenCount || 0) + 1;
        activeTask.lastProgressAt = Date.now();
        // Đợi ngắn để vật phẩm rơi xuống và hút vào kho đồ
        await new Promise((r) => setTimeout(r, 320));
        syncMineProgress();
      }
    } catch (err) {
      unreachableBlocks.set(key, Date.now() + 25000);
      log('CMD', `Không đào được ${activeTask?.blockName || 'block'} tại (${bp.x}, ${bp.y}, ${bp.z}): ${err?.message || 'bị cản'}. Đang tìm khối khác...`);
    } finally {
      setManualLookLock(false);
      if (activeTask && activeTask.id === taskId) {
        activeTask.currentMineBlock = null;
      }
      digBusy = false;
    }
  }

  function syncMineProgress() {
    if (!activeTask || activeTask.type !== 'mine') return;
    const invTotal = countMatchingInventoryItems(activeTask.dropItemNames);
    const gained = Math.max(0, invTotal - (activeTask.baselineInventoryCount || 0));
    const prev = activeTask.collected || 0;
    activeTask.collected = Math.max(gained, activeTask.brokenCount > 0 ? gained : 0);

    if (activeTask.collected !== prev) {
      const targetStr = activeTask.targetCount ? `/${activeTask.targetCount}` : '';
      log('CMD', `Đã thu được ${activeTask.collected}${targetStr} ${activeTask.blockName}.`);
      notifyChanged();
    }

    if (activeTask.targetCount && activeTask.collected >= activeTask.targetCount && activeTask.state !== 'delivering') {
      log('CMD', `Đã đủ ${activeTask.collected}/${activeTask.targetCount} ${activeTask.blockName}! Bắt đầu quay về giao đồ.`);
      if (activeTask.requester) {
        safeWhisper(
          activeTask.requester,
          `Đã đào đủ ${activeTask.collected}/${activeTask.targetCount} ${activeTask.blockName}, đang quay về giao cho bạn.`,
          true
        );
      }
      beginDelivery(activeTask.requester);
    }
  }

  async function tossCollectedItemsToPlayer(targetPlayerEntity) {
    if (deliverBusy || !activeTask || !targetPlayerEntity || !targetPlayerEntity.position) return;
    deliverBusy = true;
    const taskId = activeTask.id;

    try {
      bot.clearControlStates();
      setManualLookLock(true);

      const tp = targetPlayerEntity.position;
      await bot.lookAt(tp.offset(0, 1.15, 0), false);
      await new Promise((r) => setTimeout(r, 200 + Math.floor(Math.random() * 180)));

      if (!isAlive() || isShuttingDown() || !activeTask || activeTask.id !== taskId) return;

      let remainingToDrop = activeTask.targetCount
        ? Math.min(activeTask.targetCount, Math.max(activeTask.collected, 1))
        : Math.max(activeTask.collected, 64);

      // Nếu inventory có ít hơn remainingToDrop thì thả toàn bộ phần thu được
      const matchingItems = bot.inventory
        .items()
        .filter((it) => activeTask.dropItemNames?.has(it.name));

      let totalDropped = 0;
      for (let i = 0; i < matchingItems.length && remainingToDrop > 0; i++) {
        if (!isAlive() || isShuttingDown() || !activeTask || activeTask.id !== taskId) break;
        const item = matchingItems[i];
        const qty = Math.min(item.count, remainingToDrop);
        if (qty <= 0) continue;

        await bot.toss(item.type, null, qty);
        totalDropped += qty;
        remainingToDrop -= qty;
        await new Promise((r) => setTimeout(r, 240 + Math.floor(Math.random() * 180)));
      }

      const who = activeTask.requester || 'người chơi';
      if (totalDropped > 0) {
        log('CMD', `Đã giao thành công ${totalDropped} ${activeTask.blockName} cho ${who}!`);
        if (activeTask.requester) {
          safeWhisper(activeTask.requester, `Đã giao xong ${totalDropped} ${activeTask.blockName} cho bạn!`, true);
        }
      } else {
        log('CMD', `Đã quay về gặp ${who}, nhưng kho đồ không còn ${activeTask.blockName} nào để thả.`);
        if (activeTask.requester) {
          safeWhisper(activeTask.requester, `Đã quay về nhưng túi đồ không còn ${activeTask.blockName} nào để thả.`, true);
        }
      }

      if (activeTask && activeTask.id === taskId) {
        activeTask = null;
        clearCmdPath();
        notifyChanged();
      }
    } catch (err) {
      log('CMD', `Lỗi khi thả đồ giao cho người chơi: ${err?.message || err}. Sẽ thử lại.`);
    } finally {
      setManualLookLock(false);
      deliverBusy = false;
    }
  }

  /**
   * Vòng lặp điều khiển chính của Command Engine (gọi trong tickWanderSensor).
   * Trả về true nếu Command Engine đang chiếm quyền điều khiển di chuyển của bot.
   */
  function tick(pos, now) {
    updateKnownPlayers();

    if (!activeTask) return false;
    if (digBusy || deliverBusy || blockPlacer.isBusy()) return true;

    // Giữ độ trễ phản xạ người thật ngay sau khi nhận lệnh
    if (now < reactionDelayUntil) {
      bot.setControlState('forward', false);
      bot.setControlState('sprint', false);
      return true;
    }

    // -------------------------------------------------------------------------
    // 0. Lệnh ĐỨNG YÊN TẠI CHỖ (!stop / !dung) — đứng yên cho chủ ném đồ, tự bước lại nhặt vật phẩm rơi gần
    // -------------------------------------------------------------------------
    if (activeTask.type === 'hold') {
      const nearbyDrop = findAnyNearbyDroppedItem(pos, 5.2);
      if (nearbyDrop && nearbyDrop.position) {
        const emptySlots =
          bot.inventory && typeof bot.inventory.emptySlotCount === 'function'
            ? bot.inventory.emptySlotCount()
            : 1;
        if (emptySlots <= 0) {
          bot.setControlState('forward', false);
          bot.setControlState('sprint', false);
          if (activeTask.requester && now - (activeTask.lastFullWarnAt || 0) >= 15000) {
            activeTask.lastFullWarnAt = now;
            safeWhisper(
              activeTask.requester,
              'Túi đồ tôi đang đầy (hết ô trống) nên không nhặt thêm được đồ!',
              true
            );
          }
          return true;
        }
        const dropDist = Math.hypot(nearbyDrop.position.x - pos.x, nearbyDrop.position.z - pos.z);
        if (dropDist > 0.6) {
          navigateTowardTarget(pos, nearbyDrop.position, now, 0.55);
          return true;
        }
      }

      bot.setControlState('forward', false);
      bot.setControlState('sprint', false);
      bot.setControlState('back', false);
      bot.setControlState('left', false);
      bot.setControlState('right', false);
      bot.setControlState('jump', false);
      clearCmdPath();

      // Quay mặt nhìn người yêu cầu nếu họ đứng gần (< 9 block)
      const ownerEntry = findOnlinePlayerEntry(activeTask.requester);
      if (ownerEntry?.player?.entity?.position) {
        const op = ownerEntry.player.entity.position;
        const od = Math.hypot(op.x - pos.x, op.z - pos.z);
        if (od <= 9.0) {
          const lookYaw = Math.atan2(-(op.x - pos.x), -(op.z - pos.z));
          const lookPitch = Math.max(-0.45, Math.min(0.45, Math.atan2((op.y + 1.55) - (pos.y + 1.62), Math.max(0.4, od))));
          setLookTarget(lookYaw, lookPitch);
        }
      }
      return true;
    }

    // -------------------------------------------------------------------------
    // A. Lệnh đi tới tọa độ / hướng (!goto, !di)
    // -------------------------------------------------------------------------
    if (activeTask.type === 'goto') {
      const navStatus = navigateTowardTarget(pos, activeTask.goalPos, now, 1.8);
      if (navStatus === 'arrived') {
        const req = activeTask.requester;
        log('CMD', `Đã tới đích: ${activeTask.summary} (vị trí hiện tại: ${Math.floor(pos.x)}, ${Math.floor(pos.y)}, ${Math.floor(pos.z)}).`);
        if (req) {
          safeWhisper(req, `Đã tới đích (${Math.floor(pos.x)}, ${Math.floor(pos.y)}, ${Math.floor(pos.z)}).`, true);
        }
        activeTask = null;
        clearCmdPath();
        notifyChanged();
        return true;
      }
      if (now - activeTask.lastProgressAt > 9000) {
        const moved = Math.hypot(
          pos.x - activeTask.lastProgressPos.x,
          pos.z - activeTask.lastProgressPos.z
        );
        if (moved < 0.8) {
          const req = activeTask.requester;
          log('CMD', `Đường đi tới (${Math.floor(activeTask.goalPos.x)}, ${Math.floor(activeTask.goalPos.z)}) bị chặn hoàn toàn — tạm dừng lệnh di chuyển.`);
          if (req) {
            safeWhisper(req, 'Đường đi bị chặn hoàn toàn, đã tạm dừng lệnh di chuyển.', true);
          }
          activeTask = null;
          clearCmdPath();
          notifyChanged();
          return true;
        }
        activeTask.lastProgressAt = now;
        activeTask.lastProgressPos = { x: pos.x, z: pos.z };
      }
      return true;
    }

    // -------------------------------------------------------------------------
    // B. Lệnh đi về phía người chơi (!den)
    // -------------------------------------------------------------------------
    if (activeTask.type === 'come') {
      const found = findOnlinePlayerEntry(activeTask.targetPlayer);
      if (found?.player?.entity?.position) {
        const tp = found.player.entity.position;
        activeTask.goalPos = { x: tp.x, y: tp.y, z: tp.z };
      } else if (!found && activeTask.targetPlayer) {
        log('CMD', `${activeTask.targetPlayer} đã thoát khỏi server — dừng lệnh đi tới người chơi.`);
        activeTask = null;
        clearCmdPath();
        notifyChanged();
        return true;
      }

      const navStatus = navigateTowardTarget(pos, activeTask.goalPos, now, 2.4);
      if (navStatus === 'arrived') {
        const lookYaw = Math.atan2(-(activeTask.goalPos.x - pos.x), -(activeTask.goalPos.z - pos.z));
        setLookTarget(lookYaw, -0.05);
        const req = activeTask.requester || activeTask.targetPlayer;
        log('CMD', `Đã đến cạnh ${activeTask.targetPlayer || 'người chơi'}!`);
        if (req) {
          safeWhisper(req, `Đã tới cạnh ${activeTask.targetPlayer || 'bạn'} rồi!`, true);
        }
        activeTask = null;
        clearCmdPath();
        notifyChanged();
        return true;
      }
      return true;
    }

    // -------------------------------------------------------------------------
    // C. Lệnh tìm & đào block + giao đồ + xử lý người yêu cầu thoát server
    // -------------------------------------------------------------------------
    if (activeTask.type === 'mine') {
      // C.1. Trạng thái CHỜ người yêu cầu quay lại server (giữ đồ an toàn tuyệt đối!)
      if (activeTask.state === 'waiting_requester') {
        const found = activeTask.requester ? findOnlinePlayerEntry(activeTask.requester) : null;
        if (found) {
          // Người yêu cầu đã trực tuyến trở lại!
          if (found.player?.entity?.position) {
            activeTask.waitingOffline = false;
            activeTask.state = 'delivering';
            activeTask.summary = `Đang mang ${activeTask.collected} ${activeTask.blockName} tới giao cho ${found.name}`;
            log('CMD', `Thấy ${found.name} đã có mặt trong tầm — tiếp tục đi tới giao đồ!`);
            notifyChanged();
            return true;
          }
          // Đang online nhưng ở xa tầm chunk -> giữ trạng thái chờ tới gần
          activeTask.waitingOffline = false;
        } else {
          activeTask.waitingOffline = true;
        }

        // Nếu đang ở xa điểm chờ an toàn thì đi về điểm chờ trước, rồi đứng giữ đồ an toàn
        if (activeTask.goalPos) {
          const distWait = Math.hypot(activeTask.goalPos.x - pos.x, activeTask.goalPos.z - pos.z);
          if (distWait > 3.0) {
            navigateTowardTarget(pos, activeTask.goalPos, now, 2.5);
            return true;
          }
        }
        bot.setControlState('forward', false);
        bot.setControlState('sprint', false);
        return true;
      }

      // C.2. Trạng thái ĐANG QUAY VỀ GIAO ĐỒ
      if (activeTask.state === 'delivering') {
        const found = findOnlinePlayerEntry(activeTask.requester);
        if (!found) {
          // Người yêu cầu đã thoát khỏi server!
          enterWaitingForOfflineRequester('thoát khỏi server');
          return true;
        }

        const targetEnt = found.player?.entity;
        if (targetEnt && targetEnt.position) {
          const tp = targetEnt.position;
          activeTask.requesterLastPos = { x: tp.x, y: tp.y, z: tp.z };
          activeTask.goalPos = { x: tp.x, y: tp.y, z: tp.z };

          const dist3D = Math.hypot(tp.x - pos.x, tp.y - pos.y, tp.z - pos.z);
          if (dist3D <= 2.9) {
            bot.setControlState('forward', false);
            bot.setControlState('sprint', false);
            void tossCollectedItemsToPlayer(targetEnt);
            return true;
          }

          navigateTowardTarget(pos, activeTask.goalPos, now, 2.3);
          return true;
        }

        // Người chơi online nhưng nằm ngoài tầm render chunk -> quay về vị trí cuối biết được của họ
        const fallbackPos =
          activeTask.requesterLastPos ||
          lastKnownPlayerPositions.get(found.name.toLowerCase()) ||
          getHomePos?.();

        if (fallbackPos) {
          activeTask.goalPos = { x: fallbackPos.x, y: fallbackPos.y, z: fallbackPos.z };
          const navSt = navigateTowardTarget(pos, activeTask.goalPos, now, 2.6);
          if (navSt === 'arrived') {
            enterWaitingForOfflineRequester('đang ở quá xa ngoài tầm nhìn của bot');
          }
          return true;
        }

        enterWaitingForOfflineRequester('chưa rõ vị trí');
        return true;
      }

      // C.3. Trạng thái ĐANG TÌM & ĐÀO KHỐI
      syncMineProgress();
      if (!activeTask || activeTask.state !== 'searching') return true;

      // Nhặt nhanh vật phẩm rơi ngay gần chân (trong 4.5 block) để đếm chính xác
      const dropEnt = findNearbyDroppedItem(pos, activeTask.dropItemNames);
      if (dropEnt && dropEnt.position) {
        const dd = Math.hypot(dropEnt.position.x - pos.x, dropEnt.position.z - pos.z);
        if (dd > 0.7 && dd < 4.5) {
          navigateTowardTarget(pos, dropEnt.position, now, 0.7);
          return true;
        }
      }

      // Kiểm tra khối đang nhắm còn tồn tại không
      if (activeTask.currentMineBlock) {
        const bp = activeTask.currentMineBlock;
        const fresh = getBlockSafe(bot, bp.x, bp.y, bp.z);
        if (!fresh || fresh.type !== activeTask.blockId) {
          activeTask.currentMineBlock = null;
        } else {
          const distToBlock = Math.hypot(
            bp.x + 0.5 - pos.x,
            bp.y + 0.5 - (pos.y + 1.2),
            bp.z + 0.5 - pos.z
          );
          if (distToBlock <= 3.9) {
            bot.setControlState('forward', false);
            bot.setControlState('sprint', false);
            void digTargetBlockAsync(fresh);
            return true;
          }
          activeTask.goalPos = { x: bp.x + 0.5, y: bp.y, z: bp.z + 0.5 };
          const navSt = navigateTowardTarget(pos, activeTask.goalPos, now, 2.8);
          if (navSt === 'blocked') {
            unreachableBlocks.set(`${bp.x},${bp.y},${bp.z}`, now + 25000);
            activeTask.currentMineBlock = null;
          }
          return true;
        }
      }

      // Quét tìm khối mới quanh bot (tối đa mỗi 1.1 giây để cực nhẹ CPU)
      if (now - lastSearchAt >= 1100) {
        lastSearchAt = now;
        const foundBlock = findBestTargetBlock(pos, activeTask.blockId, now);
        if (foundBlock) {
          activeTask.currentMineBlock = foundBlock.position.clone();
          activeTask.goalPos = {
            x: foundBlock.position.x + 0.5,
            y: foundBlock.position.y,
            z: foundBlock.position.z + 0.5,
          };
          clearCmdPath();
          return true;
        }

        // Chưa thấy block trong bán kính 32 -> tự đi tìm vòng rộng theo hình xoắn ốc an toàn
        if (!activeTask.goalPos || Math.hypot(activeTask.goalPos.x - pos.x, activeTask.goalPos.z - pos.z) < 3.5) {
          activeTask.roamAngle += 0.95;
          activeTask.roamRadius = Math.min(72, activeTask.roamRadius + 6);
          const rx = activeTask.roamOrigin.x + Math.cos(activeTask.roamAngle) * activeTask.roamRadius;
          const rz = activeTask.roamOrigin.z + Math.sin(activeTask.roamAngle) * activeTask.roamRadius;
          activeTask.goalPos = { x: Math.floor(rx) + 0.5, y: Math.floor(pos.y), z: Math.floor(rz) + 0.5 };
          clearCmdPath();
        }
      }

      if (activeTask.goalPos) {
        const navSt = navigateTowardTarget(pos, activeTask.goalPos, now, 2.6);
        if (navSt === 'blocked' || navSt === 'arrived') {
          activeTask.goalPos = null;
        }
      }
      return true;
    }

    return false;
  }

  function isBusy() {
    return Boolean(activeTask || digBusy || deliverBusy);
  }

  function resetOnDeath() {
    digBusy = false;
    deliverBusy = false;
    clearCmdPath();
    if (activeTask) {
      log('CMD', `Nhân vật vừa chết — tạm hủy lệnh "${activeTask.summary}".`);
      activeTask = null;
      notifyChanged();
    }
  }

  return {
    executeCommand,
    onPlayerJoined,
    onPlayerLeft,
    tick,
    isBusy,
    getPublicState,
    getActiveGoalForMap,
    getActivePathForMap,
    cancelTask,
    resetOnDeath,
  };
}

module.exports = {
  createCommandEngine,
  parseCommandText,
  UNBREAKABLE_OR_INVALID_BLOCKS,
};
