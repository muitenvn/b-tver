'use strict';

const { Transform } = require('node:stream');
const minecraftData = require('minecraft-data');

// Gói tin thuần hiển thị / âm thanh / bảng điểm không ảnh hưởng tới sinh tồn, di chuyển hay PvP.
// An toàn tuyệt đối để bỏ qua giải mã trên Mineflayer rút gọn (mineflayer_lean).
const SAFE_DROP_PACKET_NAMES = [
  'world_particles',
  'sound_effect',
  'entity_sound_effect',
  'named_sound_effect',
  'stop_sound',
  'scoreboard_display_objective',
  'scoreboard_objective',
  'scoreboard_score',
  'reset_score',
  'teams',
  'boss_bar',
  'title',
  'set_title_text',
  'set_title_subtitle',
  'set_title_time',
  'clear_titles',
  'playerlist_header',
  'block_action',
  'block_break_animation',
  'open_book',
  'select_advancement_tab',
  // Các gói nặng đã đối chiếu không được dùng trong bot/ hay plugin hoạt động của Mineflayer:
  'update_light',
  'chunk_biomes',
  'hurt_animation',
  'spawn_entity_experience_orb',
  'declare_recipes',
  'recipe_book_add',
  'recipe_book_settings',
  'recipe_book_remove',
  'craft_recipe_response',
  'advancements',
  'statistics',
  'trade_list',
];

// Chế độ thử nghiệm Zero-Decode (experimental_zerodecode):
// Bỏ qua thêm các gói địa hình / ánh sáng / hoạt ảnh / chuyển động thực thể lớn ngay ở tầng byte thô
// trước khi protodef kịp giải mã NBT/JSON. KHÔNG BAO GIỜ chặn keep_alive, ping, position, login,
// respawn, chunk_batch_finished, system_chat, player_chat, resource_pack, kick/disconnect.
const AGGRESSIVE_EXTRA_DROP_NAMES = [
  'map_chunk',
  'update_light',
  'unload_chunk',
  'chunk_biomes',
  'chunk_batch_start',
  'spawn_entity',
  'spawn_entity_experience_orb',
  'entity_update_attributes',
  'entity_velocity',
  'rel_entity_move',
  'entity_move_look',
  'entity_look',
  'entity_head_rotation',
  'animation',
  'hurt_animation',
  'entity_status',
  'entity_effect',
  'remove_entity_effect',
  'block_change',
  'multi_block_change',
  'acknowledge_player_digging',
  'statistics',
  'declare_recipes',
  'recipe_book_add',
  'recipe_book_settings',
  'recipe_book_remove',
  'advancements',
  'craft_recipe_response',
  'tab_complete',
  'trade_list',
];

const NEVER_DROP_NAMES = new Set([
  'keep_alive',
  'ping',
  'position',
  'login',
  'respawn',
  'update_health',
  'system_chat',
  'player_chat',
  'disguised_chat',
  'profileless_chat',
  'chunk_batch_finished',
  'bundle_delimiter',
  'kick_disconnect',
  'disconnect',
  'start_configuration',
  'finish_configuration',
  'resource_pack_send',
  'add_resource_pack',
  'remove_resource_pack',
  'player_info_update',
  'player_info_remove',
  'transfer',
  'server_links',
  'store_cookie',
  'cookie_request',
]);

// Chế độ CoreZero v2 có tải map (hybrid):
// Vẫn chặn mọi gói rác hiển thị/âm thanh/bảng điểm/ánh sáng/công thức/hoạt ảnh trước khi giải mã,
// nhưng GIỮ LẠI map_chunk, unload_chunk, block_change, multi_block_change và gói di chuyển thực thể.
const HYBRID_EXTRA_DROP_NAMES = [
  'update_light',
  'chunk_biomes',
  'chunk_batch_start',
  'spawn_entity_experience_orb',
  'entity_update_attributes',
  'animation',
  'hurt_animation',
  'entity_status',
  'entity_effect',
  'remove_entity_effect',
  'acknowledge_player_digging',
  'statistics',
  'declare_recipes',
  'recipe_book_add',
  'recipe_book_settings',
  'recipe_book_remove',
  'advancements',
  'craft_recipe_response',
  'tab_complete',
  'trade_list',
];

/**
 * Đọc VarInt đầu tiên (mã gói tin) trong khung gói Play chưa nén mà không giải mã payload.
 */
function readLeadingVarInt(buf) {
  let numRead = 0;
  let result = 0;
  const maxLen = Math.min(buf.length, 5);
  while (numRead < maxLen) {
    const byte = buf[numRead];
    result |= (byte & 0x7f) << (7 * numRead);
    numRead += 1;
    if ((byte & 0x80) === 0) {
      return result;
    }
  }
  return -1;
}

/**
 * Tự động ánh xạ tên gói tin -> mã VarInt theo đúng phiên bản Minecraft từ minecraft-data.
 */
function buildDropPacketIdSet(version, mode = 'safe') {
  const safeMode = mode === 'aggressive' ? 'aggressive' : mode === 'hybrid' ? 'hybrid' : 'safe';
  const dropNames = new Set(SAFE_DROP_PACKET_NAMES);
  if (safeMode === 'hybrid') {
    for (const n of HYBRID_EXTRA_DROP_NAMES) dropNames.add(n);
  } else if (safeMode === 'aggressive') {
    for (const n of AGGRESSIVE_EXTRA_DROP_NAMES) dropNames.add(n);
  }
  for (const keep of NEVER_DROP_NAMES) dropNames.delete(keep);

  const dropIds = new Set();
  const droppedNamesResolved = [];
  try {
    const mcData = minecraftData(version);
    const pktNode = mcData?.protocol?.play?.toClient?.types?.packet;
    const mappings = pktNode?.[1]?.[0]?.type?.[1]?.mappings || null;
    if (mappings && typeof mappings === 'object') {
      for (const [idKey, name] of Object.entries(mappings)) {
        if (!dropNames.has(name)) continue;
        const parsedId = Number.parseInt(idKey, idKey.startsWith('0x') ? 16 : 10);
        if (Number.isInteger(parsedId) && parsedId >= 0) {
          dropIds.add(parsedId);
          droppedNamesResolved.push(name);
        }
      }
    }
  } catch {
    // Fallback rỗng: không chặn nhầm gói nào nếu phiên bản không đọc được mapping
  }
  return {
    dropIds,
    droppedNamesCount: droppedNamesResolved.length,
    mode: safeMode,
  };
}

/**
 * Gắn bộ lọc Zero-Decode ngay trước `client.deserializer` ở trạng thái `play`.
 * Hoạt động sạch cả khi máy chủ bật nén zlib (qua `decompressor`) lẫn không nén (qua `splitter`).
 */
function attachZeroDecodeFilter(client, version, mode = 'safe', options = {}) {
  const logFn = typeof options.log === 'function' ? options.log : null;
  const { dropIds, droppedNamesCount, mode: resolvedMode } = buildDropPacketIdSet(version, mode);

  const stats = {
    mode: resolvedMode,
    version: String(version || ''),
    filteredPacketTypes: droppedNamesCount,
    packetsSeen: 0,
    packetsDropped: 0,
    packetsPassed: 0,
    bytesSeen: 0,
    bytesDropped: 0,
    lastPacketAt: 0,
    attachedAt: Date.now(),
  };

  let activeSource = null;
  let activeTransform = null;
  let activeDeserializer = null;
  let detached = false;

  function unpipeCurrent() {
    if (activeSource && activeTransform) {
      try { activeSource.unpipe(activeTransform); } catch { /* ignore */ }
    }
    if (activeTransform && activeDeserializer) {
      try { activeTransform.unpipe(activeDeserializer); } catch { /* ignore */ }
    }
    if (activeTransform) {
      try { activeTransform.removeAllListeners(); } catch { /* ignore */ }
    }
    activeSource = null;
    activeTransform = null;
    activeDeserializer = null;
  }

  function wirePlayFilter() {
    unpipeCurrent();
    if (detached || !client || client.state !== 'play' || dropIds.size === 0) return;

    const source = client.decompressor || client.splitter;
    const deserializer = client.deserializer;
    if (!source || !deserializer) return;

    const transform = new Transform({
      transform(chunk, _encoding, callback) {
        if (!Buffer.isBuffer(chunk) || chunk.length === 0) {
          callback(null, chunk);
          return;
        }
        stats.packetsSeen += 1;
        stats.bytesSeen += chunk.length;
        stats.lastPacketAt = Date.now();

        const packetId = readLeadingVarInt(chunk);
        if (packetId >= 0 && dropIds.has(packetId)) {
          stats.packetsDropped += 1;
          stats.bytesDropped += chunk.length;
          callback();
          return;
        }
        stats.packetsPassed += 1;
        callback(null, chunk);
      },
    });

    transform.on('error', () => {
      // Giữ an toàn nếu stream đóng đột ngột
    });

    try {
      source.unpipe(deserializer);
      source.pipe(transform).pipe(deserializer);
      activeSource = source;
      activeTransform = transform;
      activeDeserializer = deserializer;
    } catch {
      try { source.pipe(deserializer); } catch { /* ignore */ }
      unpipeCurrent();
    }
  }

  const onState = (newState) => {
    if (detached) return;
    if (newState === 'play') {
      wirePlayFilter();
    } else {
      unpipeCurrent();
    }
  };

  if (client && typeof client.on === 'function') {
    client.on('state', onState);
    if (client.state === 'play') {
      wirePlayFilter();
    }
  }

  if (logFn) {
    logFn(
      'ZERODECODE',
      `Đã bật bộ lọc Zero-Decode (${resolvedMode}, v${version}) — bỏ qua giải mã ${droppedNamesCount} loại gói tin thừa ở tầng byte thô.`
    );
  }

  const cpuStart = typeof process.cpuUsage === 'function' ? process.cpuUsage() : null;
  const wallStartHr = typeof process.hrtime?.bigint === 'function' ? process.hrtime.bigint() : null;

  function getStats() {
    const mem = process.memoryUsage();
    let cpuPct = 0;
    if (cpuStart && wallStartHr && typeof process.cpuUsage === 'function') {
      const used = process.cpuUsage(cpuStart);
      const elapsedUs = Number(process.hrtime.bigint() - wallStartHr) / 1000;
      if (elapsedUs > 0) {
        cpuPct = Math.round(((used.user + used.system) / elapsedUs) * 1000) / 10;
      }
    }
    const dropPct = stats.packetsSeen > 0
      ? Math.round((stats.packetsDropped / stats.packetsSeen) * 1000) / 10
      : 0;
    const byteDropPct = stats.bytesSeen > 0
      ? Math.round((stats.bytesDropped / stats.bytesSeen) * 1000) / 10
      : 0;
    return {
      mode: stats.mode,
      version: stats.version,
      filteredPacketTypes: stats.filteredPacketTypes,
      packetsSeen: stats.packetsSeen,
      packetsDropped: stats.packetsDropped,
      packetsPassed: stats.packetsPassed,
      bytesSeen: stats.bytesSeen,
      bytesDropped: stats.bytesDropped,
      dropPct,
      byteDropPct,
      cpuPct,
      rssMb: Math.round((mem.rss / 1048576) * 10) / 10,
      heapUsedMb: Math.round((mem.heapUsed / 1048576) * 10) / 10,
      uptimeSec: Math.max(0, Math.floor((Date.now() - stats.attachedAt) / 1000)),
    };
  }

  function detach() {
    if (detached) return;
    detached = true;
    if (client && typeof client.removeListener === 'function') {
      client.removeListener('state', onState);
    }
    const prevSource = activeSource;
    const prevDeser = activeDeserializer;
    unpipeCurrent();
    if (prevSource && prevDeser && client && !client.ended) {
      try { prevSource.pipe(prevDeser); } catch { /* ignore */ }
    }
  }

  return {
    getStats,
    detach,
    dropIds,
  };
}

module.exports = {
  SAFE_DROP_PACKET_NAMES,
  AGGRESSIVE_EXTRA_DROP_NAMES,
  NEVER_DROP_NAMES,
  readLeadingVarInt,
  buildDropPacketIdSet,
  attachZeroDecodeFilter,
};
