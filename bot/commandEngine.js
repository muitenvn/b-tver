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

const { digBlockReliably } = require('./digHelper');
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
  isWaypointReached,
  evaluateStepUpSteering,
} = require('./navigation3d');

const { isPlayerCreativeOrSpectator } = require('./pvpSkills');

const BLOCK_NAME_REGEX = /^[a-z0-9_]{1,48}$/;
// Hỗ trợ cả tên Java và Bedrock/Geyser có dấu "." ở đầu (VD: Ngocmuiten hoặc .Ngocmuiten)
const PLAYER_NAME_REGEX = /^\.?[A-Za-z0-9_]{3,16}$/;

function normalizePlayerNameKey(name) {
  return String(name || '').trim().replace(/^\.+/, '').toLowerCase();
}

function isSamePlayerName(a, b) {
  const ka = normalizePlayerNameKey(a);
  const kb = normalizePlayerNameKey(b);
  return Boolean(ka && kb && ka === kb);
}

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
  'chatgo',
  'lay',
  'farm',
  'chat',
  'noi',
  'say',
  'tpa',
  'dichtuyen',
  'tpaccept',
  'dongy',
  'tpdeny',
  'tuchoi',
  'tpcancel',
  'huytpa',
  'pvp',
  'danh',
  'attack',
  'tancong',
  'help',
  'hap',
  'trogiup',
  'huongdan',
  'lenh',
  'menu',
  'cmd',
  'commands',
  'vutdo',
  'vut',
  'drop',
  'dump',
  'donrac',
  'trado',
  'xado',
  'catdo',
  'cattu',
  'store',
  'chest',
  'auth',
  'hove',
  'baove',
  'guard',
  'bodyguard',
  'caidat',
  'config',
  'setting',
  'settings',
  'themchu',
  'addowner',
  'xoachu',
  'delowner',
  'removeowner',
  'thoat',
  'quit',
  'tatbot',
  'disconnect',
  'kieupvp',
  'pvpstyle',
  'style',
  'tui',
  'inv',
  'do',
  'an',
  'eat',
  'hoimau',
  'macdo',
  'equip',
  'ngoi',
  'crouch',
  'nhay',
  'jump',
  'ping',
  'ketnoi',
  'connect',
  'hud',
  'dongbo',
  'sync',
]);

// Danh mục lệnh nguồn duy nhất (Single Source of Truth) cho !help / !hap — luôn tự đồng bộ mọi lệnh của bot!
const COMMAND_HELP_CATALOG = [
  {
    key: 'move',
    adminOnly: false,
    line: '[Lệnh 1/4] Di chuyển & TPA: !di <bac/nam/dong/tay> [số] | !den [tên] | !hove (hộ vệ) | !goto <x> [y] <z> | !tpa [tên]',
  },
  {
    key: 'items',
    adminOnly: false,
    line: '[Lệnh 2/4] Túi & Đào: !tui | !an | !macdo | !dao <block> [số] | !ve | !vutdo | !catdo',
  },
  {
    key: 'core',
    adminOnly: false,
    line: '[Lệnh 3/4] Điều khiển: !stop | !tiep | !chat <nội_dung> | !ping | !hud | !ngoi | !nhay | !trangthai | !help',
  },
  {
    key: 'pvp',
    adminOnly: true,
    line: '[Lệnh 4/4] PvP & Cài đặt: !pvp [on|off] | !danh <tên> | !kieupvp <full|kiem|crystal|cung|thu> | !caidat <mục> <on|off> | !thoat',
  },
];

/**
 * Bộ phân tích tin nhắn riêng (/msg, /tell, /w) đa plugin (EssentialsX, CMI, HuskChat, VentureChat, Velocity, Purpur, Việt hóa).
 * Chống sót lệnh từ Mod khi server có tag rank [VIP], mã màu hex §x..., hoặc ký hiệu mũi tên khác nhau.
 */
function parseIncomingWhisperLine(rawMessage, botUsername = '') {
  const cleaned = String(rawMessage || '')
    .replace(/§x(?:§[0-9a-f]){6}/gi, '')
    .replace(/§[0-9a-fk-or]/gi, '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .trim();
  if (!cleaned || cleaned.startsWith('<') || !cleaned.includes('!')) return null;

  const botNameEscaped = String(botUsername || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const arrow = '(?:->|=>|→|»|›|➡|➜)';
  const optPrefix = '(?:[✉★•▪▸\\[\\(][^\\]!\\r\\n]{0,32}[\\]\\)]\\s*)*';

  const patterns = [
    new RegExp(`^\\[[^\\]]*?\\b(\\.?[A-Za-z0-9_]{3,16})\\s*${arrow}\\s*(?:me|you|tôi|bạn)\\]\\s*(![^\\r\\n]+)$`, 'i'),
    new RegExp(`^${optPrefix}(\\.?[A-Za-z0-9_]{3,16})\\s*${arrow}\\s*(?:me|you|tôi|bạn)\\s*[:\\]\\)]?\\s*(![^\\r\\n]+)$`, 'i'),
    new RegExp(`^${optPrefix}(\\.?[A-Za-z0-9_]{3,16})\\s+(?:whispers to you|whispers|nhắn cho bạn|nhắn riêng cho bạn|nhắn riêng|thì thầm với bạn)\\s*[:\\-]\\s*(![^\\r\\n]+)$`, 'i'),
    new RegExp(`^[\\[\\(](?:Từ|From|PM|MSG)\\s+(?:\\[[^\\]]+\\]\\s*)?(\\.?[A-Za-z0-9_]{3,16})[\\]\\)]\\s*:?\\s*(![^\\r\\n]+)$`, 'i'),
    new RegExp(`^\\[(?:PM|MSG|Whisper|Riêng)\\]\\s*(?:\\[[^\\]]+\\]\\s*)?(\\.?[A-Za-z0-9_]{3,16})\\s*:?\\s*(![^\\r\\n]+)$`, 'i'),
  ];
  if (botNameEscaped) {
    patterns.push(
      new RegExp(`^${optPrefix}(\\.?[A-Za-z0-9_]{3,16})\\s*${arrow}\\s*(?:\\[[^\\]]+\\]\\s*)?${botNameEscaped}\\s*[:\\]\\)]?\\s*(![^\\r\\n]+)$`, 'i')
    );
  }

  for (let i = 0; i < patterns.length; i++) {
    const m = cleaned.match(patterns[i]);
    if (m && m[1] && m[2]) {
      const sender = m[1].trim();
      const text = m[2].trim();
      if (PLAYER_NAME_REGEX.test(sender) && text.startsWith('!')) {
        return { sender, text };
      }
    }
  }
  return null;
}

const KEEP_ESSENTIAL_ITEM_NAMES = new Set([
  'mace',
  'trident',
  'bow',
  'crossbow',
  'arrow',
  'tipped_arrow',
  'spectral_arrow',
  'totem_of_undying',
  'elytra',
  'firework_rocket',
  'end_crystal',
  'obsidian',
  'respawn_anchor',
  'glowstone',
  'wind_charge',
  'ender_pearl',
  'cobweb',
  'enchanted_golden_apple',
  'golden_apple',
  'golden_carrot',
  'cooked_beef',
  'cooked_porkchop',
  'cooked_mutton',
  'cooked_salmon',
  'cooked_chicken',
  'cooked_rabbit',
  'cooked_cod',
  'baked_potato',
  'bread',
  'pumpkin_pie',
  'apple',
  'carrot',
  'melon_slice',
  'sweet_berries',
  'glow_berries',
  'dried_kelp',
  'cookie',
]);

const DUMP_TOOL_MATERIAL_RANK = {
  netherite: 6,
  diamond: 5,
  golden: 4.2,
  iron: 4,
  chainmail: 3.2,
  stone: 3,
  turtle: 3.1,
  leather: 2,
  wooden: 2,
};

function getGearRankForKeep(itemName, suffix) {
  if (!itemName || !itemName.endsWith(suffix)) return -1;
  const prefix = itemName.slice(0, -suffix.length);
  return DUMP_TOOL_MATERIAL_RANK[prefix] || 1;
}

/**
 * Lọc chính xác danh sách vật phẩm KHÔNG SỬ DỤNG / DƯ THỪA trong túi đồ để vứt vào người yêu cầu:
 * - LUÔN GIỮ LẠI: giáp tốt nhất từng vị trí, vũ khí tốt nhất (Kiếm/Rìu/Mace/Đinh ba/Cung+Tên),
 *   công cụ tốt nhất mỗi loại (1 Cúp, 1 Xẻng, 1 Rìu, 1 Cuốc), Totem, Khiên, Elytra+Pháo hoa,
 *   Crystal+Obsidian, Wind Charge, Ender Pearl, Cobweb, đồ đáp đất MLG (xô nước/tuyết bột/slime/...), và đồ ăn sạch!
 * - VỨT HẾT: đồ rác mob (thịt thối, xương, chỉ, thuốc súng, mắt nhện...), đất/đá/cuội/gỗ/quặng/hạt giống/hoa,
 *   và vũ khí/giáp/công cụ yếu hoặc trùng lặp không dùng tới!
 */
function collectUnusedItemsToDump(bot) {
  if (!bot?.inventory || typeof bot.inventory.items !== 'function') return [];
  const items = bot.inventory.items();
  if (!items || items.length === 0) return [];

  const slots = bot.inventory.slots || [];
  const wornOrOffhandSet = new Set();
  for (let s = 5; s <= 8; s++) {
    if (slots[s]) wornOrOffhandSet.add(slots[s]);
  }
  if (slots[45]) wornOrOffhandSet.add(slots[45]);

  const keepSet = new Set(wornOrOffhandSet);

  // Giữ 1 món tốt nhất cho mỗi nhóm công cụ/vũ khí/giáp dự phòng
  const bestByCategory = new Map();
  const categories = [
    '_sword',
    '_axe',
    '_pickaxe',
    '_shovel',
    '_hoe',
    '_spear',
    '_helmet',
    '_chestplate',
    '_leggings',
    '_boots',
  ];

  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (!it || !it.name) continue;
    if (wornOrOffhandSet.has(it)) continue;

    if (KEEP_ESSENTIAL_ITEM_NAMES.has(it.name)) {
      keepSet.add(it);
      continue;
    }

    for (let c = 0; c < categories.length; c++) {
      const suffix = categories[c];
      if (it.name.endsWith(suffix)) {
        const rank = getGearRankForKeep(it.name, suffix);
        const enchBonus = Array.isArray(it.enchants) ? it.enchants.length * 0.6 : 0;
        const score = rank * 10 + enchBonus;
        const prev = bestByCategory.get(suffix);
        if (!prev || score > prev.score) {
          bestByCategory.set(suffix, { item: it, score });
        }
        break;
      }
    }
  }

  for (const entry of bestByCategory.values()) {
    keepSet.add(entry.item);
  }

  // Giữ tối đa 1 khiên dự phòng và đồ MLG đáp đất thiết yếu (1 xô nước, 1 xô tuyết bột, 1 stack slime/scaffolding/ladder, hay_block chỉ giữ khi chưa có đồ MLG 0% sát thương)
  let keptShield = Boolean(slots[45]?.name === 'shield');
  let keptWater = false;
  let keptSnow = false;
  let keptTier1Mlg = false;
  let keptHay = false;

  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (!it || !it.name || keepSet.has(it)) continue;
    if (it.name === 'shield' && !keptShield) {
      keepSet.add(it);
      keptShield = true;
    } else if (it.name === 'water_bucket' && !keptWater) {
      keepSet.add(it);
      keptWater = true;
      keptTier1Mlg = true;
    } else if (it.name === 'powder_snow_bucket' && !keptSnow) {
      keepSet.add(it);
      keptSnow = true;
      keptTier1Mlg = true;
    } else if ((it.name === 'slime_block' || it.name === 'scaffolding' || it.name === 'twisting_vines' || it.name === 'ladder') && !keptTier1Mlg) {
      keepSet.add(it);
      keptTier1Mlg = true;
    }
  }

  if (!keptWater && !keptSnow) {
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (!it || !it.name || keepSet.has(it)) continue;
      if (it.name === 'bucket') {
        keepSet.add(it);
        break;
      }
    }
  }

  if (!keptTier1Mlg) {
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (!it || !it.name || keepSet.has(it)) continue;
      if (it.name === 'hay_block' && !keptHay) {
        keepSet.add(it);
        keptHay = true;
        break;
      }
    }
  }

  return items.filter((it) => it && it.name && !keepSet.has(it));
}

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
  const trimmed = String(rawInput || '').replace(/[\r\n\0-\x1f\x7f]/g, ' ').trim();
  if (!trimmed || trimmed.length > 256) {
    return { ok: false, error: 'Lệnh trống hoặc quá dài (tối đa 256 ký tự).' };
  }

  // Nếu từ chat Minecraft thì bắt buộc có dấu ! ở đầu để không bắt nhầm hội thoại bình thường
  if (context.fromChat && !trimmed.startsWith('!')) {
    return { ok: false, ignore: true };
  }

  // Cho phép gửi thẳng lệnh chat / slash command thông qua !chat <nội_dung> (giữ nguyên khoảng trắng & dấu "/" đầu)
  const rawChatMatch = trimmed.match(/^[!/]?(?:chat|noi|say)(?:\s+([\s\S]*))?$/i);
  if (rawChatMatch && /^!?(?:chat|noi|say)(?:\s|$)/i.test(trimmed)) {
    const text = String(rawChatMatch[1] || '').trim();
    if (!text) {
      return { ok: false, error: 'Thiếu nội dung chat. Dùng: !chat <nội_dung> hoặc !chat /tpa <tên>' };
    }
    return { ok: true, action: 'raw_chat', text: text.slice(0, 256) };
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

  // 2a. Nhận diện Mod Client qua tin nhắn riêng (/msg <tên_bot> !auth TouchSMP [version])
  if (verb === 'auth') {
    const modName = tokens[1] ? String(tokens[1]).trim() : '';
    const modVersion = tokens[2] ? String(tokens[2]).trim().slice(0, 24) : null;
    if (!modName || modName.toLowerCase() !== 'touchsmp' || tokens.length > 3) {
      return {
        ok: false,
        error: 'Tên mod nhận diện không hợp lệ. Cú pháp: /msg <tên_bot> !auth TouchSMP',
      };
    }
    return { ok: true, action: 'mod_auth', modName: 'TouchSMP', modVersion };
  }

  // 2a1. Kiểm tra kết nối / độ trễ & đồng bộ HUD cho Mod (!ping / !ketnoi / !hud / !dongbo / !sync)
  if (verb === 'ping' || verb === 'ketnoi' || verb === 'connect') {
    return { ok: true, action: 'mod_ping' };
  }
  if (verb === 'hud' || verb === 'dongbo' || verb === 'sync') {
    return { ok: true, action: 'mod_hud' };
  }

  // 2a2. Chế độ Hộ vệ (theo sát bảo vệ liên tục): !hove [on|off|<ten>]
  if (verb === 'hove' || verb === 'baove' || verb === 'guard' || verb === 'bodyguard') {
    if (tokens.length === 1) {
      return { ok: true, action: 'bodyguard', mode: 'toggle', targetPlayer: null };
    }
    const arg1Norm = stripDiacriticsLower(tokens[1]);
    if (arg1Norm === 'on' || arg1Norm === 'bat' || arg1Norm === 'mo' || arg1Norm === '1') {
      const targetPlayer = tokens[2] ? String(tokens[2]).trim() : '';
      if (targetPlayer && !PLAYER_NAME_REGEX.test(targetPlayer)) {
        return { ok: false, error: 'Tên người cần hộ vệ không hợp lệ (3–16 ký tự chữ, số hoặc _).' };
      }
      return { ok: true, action: 'bodyguard', mode: 'on', targetPlayer: targetPlayer || null };
    }
    if (arg1Norm === 'off' || arg1Norm === 'tat' || arg1Norm === 'dung' || arg1Norm === '0') {
      return { ok: true, action: 'bodyguard', mode: 'off', targetPlayer: null };
    }
    if (PLAYER_NAME_REGEX.test(tokens[1])) {
      return { ok: true, action: 'bodyguard', mode: 'on', targetPlayer: tokens[1] };
    }
    return { ok: false, error: 'Cú pháp: !hove (bật/tắt), !hove on [tên] hoặc !hove off.' };
  }

  // 2a3. Cài đặt từ xa (thay trang web — chỉ chủ bot): !caidat <langthang|danhquai|ruongspawn|crystal|pearl|ninja|cung|mace|cobweb> <on|off>
  if (verb === 'caidat' || verb === 'config' || verb === 'setting' || verb === 'settings') {
    if (tokens.length === 1) {
      return { ok: true, action: 'setting_status' };
    }
    const keyNorm = stripDiacriticsLower(tokens[1]);
    const keyMap = {
      langthang: 'enableWander',
      wander: 'enableWander',
      didạo: 'enableWander',
      didao: 'enableWander',
      danhquai: 'enableMobCombat',
      mobcombat: 'enableMobCombat',
      quai: 'enableMobCombat',
      ruongspawn: 'enableSpawnChest',
      spawnchest: 'enableSpawnChest',
      ruong: 'enableSpawnChest',
    };
    const pvpSkillMap = {
      crystal: 'crystal',
      endcrystal: 'crystal',
      phao: 'crystal',
      pearl: 'pearl',
      ngoc: 'pearl',
      enderpearl: 'pearl',
      ninja: 'ninja',
      ninjabridge: 'ninja',
      cau: 'ninja',
      cung: 'bow',
      bow: 'bow',
      mace: 'mace',
      chuy: 'mace',
      cobweb: 'cobweb',
      mangnhen: 'cobweb',
      tonhen: 'cobweb',
    };
    const settingKey = keyMap[keyNorm] || pvpSkillMap[keyNorm];
    const isPvpSkill = Boolean(!keyMap[keyNorm] && pvpSkillMap[keyNorm]);
    if (!settingKey) {
      return {
        ok: false,
        error: 'Mục cài đặt hợp lệ: langthang, danhquai, ruongspawn, crystal, pearl, ninja, cung, mace, cobweb.',
      };
    }
    if (tokens.length < 3) {
      return {
        ok: false,
        error: `Thiếu trạng thái on/off. Dùng: !caidat ${tokens[1]} on hoặc !caidat ${tokens[1]} off`,
      };
    }
    const valNorm = stripDiacriticsLower(tokens[2]);
    if (valNorm === 'on' || valNorm === 'bat' || valNorm === 'mo' || valNorm === 'true' || valNorm === '1') {
      return { ok: true, action: 'setting', settingKey, settingLabel: keyNorm, isPvpSkill, enabled: true };
    }
    if (valNorm === 'off' || valNorm === 'tat' || valNorm === 'false' || valNorm === '0') {
      return { ok: true, action: 'setting', settingKey, settingLabel: keyNorm, isPvpSkill, enabled: false };
    }
    return {
      ok: false,
      error: `Giá trị "${tokens[2]}" không hợp lệ. Hãy nhập on hoặc off.`,
    };
  }

  // 2a4. Thêm / xóa chủ bot từ xa (chỉ chủ bot): !themchu <tên>, !xoachu <tên>
  if (verb === 'themchu' || verb === 'addowner') {
    const targetPlayer = tokens[1] ? String(tokens[1]).trim() : '';
    if (!targetPlayer) {
      return { ok: false, error: 'Thiếu tên người chơi. Ví dụ: !themchu TenNguoiChoi' };
    }
    if (!PLAYER_NAME_REGEX.test(targetPlayer)) {
      return { ok: false, error: 'Tên người chơi không hợp lệ (3–16 ký tự chữ, số hoặc _).' };
    }
    return { ok: true, action: 'owner_add', targetPlayer };
  }

  if (verb === 'xoachu' || verb === 'delowner' || verb === 'removeowner') {
    const targetPlayer = tokens[1] ? String(tokens[1]).trim() : '';
    if (!targetPlayer) {
      return { ok: false, error: 'Thiếu tên người chơi. Ví dụ: !xoachu TenNguoiChoi' };
    }
    if (!PLAYER_NAME_REGEX.test(targetPlayer)) {
      return { ok: false, error: 'Tên người chơi không hợp lệ (3–16 ký tự chữ, số hoặc _).' };
    }
    return { ok: true, action: 'owner_remove', targetPlayer };
  }

  // 2a5. Tắt/thoát bot an toàn từ xa (chỉ chủ bot): !thoat
  if (verb === 'thoat' || verb === 'quit' || verb === 'tatbot' || verb === 'disconnect') {
    return { ok: true, action: 'shutdown' };
  }

  // 2b. Danh sách lệnh tự động cập nhật (!help / !hap / !trogiup / !lenh / !menu)
  if (
    verb === 'help' ||
    verb === 'hap' ||
    verb === 'trogiup' ||
    verb === 'huongdan' ||
    verb === 'lenh' ||
    verb === 'menu' ||
    verb === 'cmd' ||
    verb === 'commands'
  ) {
    const topic = tokens[1] ? stripDiacriticsLower(tokens[1]) : null;
    return { ok: true, action: 'help', topic };
  }

  // 2c. Vứt đồ không sử dụng/dư thừa vào người yêu cầu (!vutdo [ten], !drop [ten], !donrac [ten], !trado [ten])
  if (
    verb === 'vutdo' ||
    verb === 'vut' ||
    verb === 'drop' ||
    verb === 'dump' ||
    verb === 'donrac' ||
    verb === 'trado' ||
    verb === 'xado'
  ) {
    const targetPlayer = tokens[1] ? String(tokens[1]).trim() : '';
    if (targetPlayer && !PLAYER_NAME_REGEX.test(targetPlayer)) {
      return { ok: false, error: 'Tên người nhận đồ vứt không hợp lệ (3–16 ký tự chữ, số hoặc _).' };
    }
    return {
      ok: true,
      action: 'dump_unused',
      targetPlayer: targetPlayer || null,
    };
  }

  // 2d. Cất đồ dư/không dùng vào rương gần nhất (!catdo, !cattu, !store, !chest)
  if (verb === 'catdo' || verb === 'cattu' || verb === 'store' || verb === 'chest') {
    return {
      ok: true,
      action: 'store_chest',
    };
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

  // 4b. Dịch chuyển qua /tpa (!tpa [ten], !dichtuyen [ten], !tpaccept, !tpdeny, !huytpa)
  if (verb === 'tpa' || verb === 'dichtuyen') {
    const targetPlayer = tokens[1] ? String(tokens[1]).trim() : '';
    if (targetPlayer && !PLAYER_NAME_REGEX.test(targetPlayer)) {
      return { ok: false, error: 'Tên người chơi cần /tpa không hợp lệ (3–16 ký tự chữ, số hoặc _).' };
    }
    return {
      ok: true,
      action: 'tpa',
      targetPlayer: targetPlayer || null,
    };
  }

  if (verb === 'tpaccept' || verb === 'dongy') {
    return { ok: true, action: 'tpaccept' };
  }

  if (verb === 'tpdeny' || verb === 'tuchoi') {
    return { ok: true, action: 'tpdeny' };
  }

  if (verb === 'tpcancel' || verb === 'huytpa') {
    return { ok: true, action: 'tpcancel' };
  }

  // 4c. Lệnh PvP (CHỈ QUẢN TRỊ VIÊN): !pvp [on|off|bat|tat|<ten>], !danh <ten>, !attack <ten>
  if (verb === 'pvp') {
    if (tokens.length === 1) {
      return { ok: true, action: 'pvp_toggle' };
    }
    const arg1Norm = stripDiacriticsLower(tokens[1]);
    if (arg1Norm === 'on' || arg1Norm === 'bat' || arg1Norm === 'mo' || arg1Norm === 'enable' || arg1Norm === '1') {
      return { ok: true, action: 'pvp_mode', enabled: true };
    }
    if (arg1Norm === 'off' || arg1Norm === 'tat' || arg1Norm === 'dung' || arg1Norm === 'disable' || arg1Norm === '0') {
      return { ok: true, action: 'pvp_mode', enabled: false };
    }
    if (PLAYER_NAME_REGEX.test(tokens[1])) {
      return { ok: true, action: 'pvp_attack', targetPlayer: tokens[1] };
    }
    return {
      ok: false,
      error: 'Cú pháp PvP: !pvp (bật/tắt phản công), !pvp on, !pvp off hoặc !danh <tên_người_chơi>.',
    };
  }

  if (verb === 'danh' || verb === 'attack' || verb === 'tancong') {
    const targetPlayer = tokens[1] ? String(tokens[1]).trim() : '';
    if (!targetPlayer) {
      return { ok: false, error: 'Thiếu tên mục tiêu cần đánh. Ví dụ: !danh TenNguoiChoi' };
    }
    if (!PLAYER_NAME_REGEX.test(targetPlayer)) {
      return { ok: false, error: 'Tên mục tiêu không hợp lệ (3–16 ký tự chữ, số hoặc _).' };
    }
    return { ok: true, action: 'pvp_attack', targetPlayer };
  }

  // 4d. Chọn kiểu đánh PvP (!kieupvp <full|kiem|crystal|cung|thu>) & lệnh tiện ích Mod TouchSMP (!tui, !an, !macdo, !ngoi, !nhay)
  if (verb === 'kieupvp' || verb === 'pvpstyle' || verb === 'style') {
    const styleArg = tokens[1] ? stripDiacriticsLower(tokens[1]) : null;
    return { ok: true, action: 'pvp_style', styleName: styleArg };
  }
  if (verb === 'tui' || verb === 'inv' || verb === 'do') {
    return { ok: true, action: 'inventory_summary' };
  }
  if (verb === 'an' || verb === 'eat' || verb === 'hoimau') {
    return { ok: true, action: 'force_eat' };
  }
  if (verb === 'macdo' || verb === 'equip') {
    return { ok: true, action: 'force_equip' };
  }
  if (verb === 'ngoi' || verb === 'crouch') {
    return { ok: true, action: 'toggle_sneak' };
  }
  if (verb === 'nhay' || verb === 'jump') {
    return { ok: true, action: 'quick_jump' };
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

  // 7. Tìm & đào block theo đúng tên gạch dưới (!dao oak_log 32 | !dao oak_log | !mine stone 16 | !chatgo oak_log 16)
  if (verb === 'dao' || verb === 'mine' || verb === 'chatgo' || verb === 'lay' || verb === 'farm') {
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
    error: `Không nhận diện được lệnh "${tokens[0]}". Gõ !help để xem toàn bộ danh sách lệnh hiện có.`,
  };
}

function createCommandEngine(bot, deps) {
  const {
    log,
    isAlive,
    isShuttingDown,
    equipBestToolForBlock,
    blockPlacer,
    pathExecutor,
    setManualLookLock,
    setLookTarget,
    triggerShortJump,
    getHomePos,
    setHomePos,
    allowedChatOwners = [],
    onCommandStateChanged,
    getSurvivalController,
    getRuntimeConfig,
    setRuntimeSetting,
    onOwnerListChanged,
    requestShutdown,
  } = deps;

  const ownerSet = new Set(
    allowedChatOwners
      .map((s) => normalizePlayerNameKey(s))
      .filter(Boolean)
  );
  const ownerDisplayNames = new Map();
  for (const rawOwner of allowedChatOwners) {
    const clean = String(rawOwner || '').trim();
    if (clean) ownerDisplayNames.set(normalizePlayerNameKey(clean), clean);
  }
  let primaryOwnerName = allowedChatOwners[0] || null;

  function hasOwnerMatch(name) {
    const key = normalizePlayerNameKey(name);
    return Boolean(key && ownerSet.has(key));
  }

  function syncOwnerChange() {
    const list = Array.from(ownerDisplayNames.values());
    if (typeof onOwnerListChanged === 'function') {
      onOwnerListChanged(list);
    }
  }

  function addOwnerRuntime(name) {
    const clean = String(name || '').trim();
    if (!clean || !PLAYER_NAME_REGEX.test(clean)) return false;
    const key = normalizePlayerNameKey(clean);
    const existed = ownerSet.has(key);
    ownerSet.add(key);
    ownerDisplayNames.set(key, clean);
    if (!primaryOwnerName) primaryOwnerName = clean;
    const surv = typeof getSurvivalController === 'function' ? getSurvivalController() : null;
    surv?.addAdminOwner?.(clean);
    syncOwnerChange();
    return !existed;
  }

  function removeOwnerRuntime(name) {
    const clean = String(name || '').trim();
    if (!clean || !PLAYER_NAME_REGEX.test(clean)) return false;
    const key = normalizePlayerNameKey(clean);
    const removed = ownerSet.delete(key);
    ownerDisplayNames.delete(key);
    if (primaryOwnerName && isSamePlayerName(primaryOwnerName, clean)) {
      primaryOwnerName = ownerDisplayNames.values().next().value || null;
    }
    const surv = typeof getSurvivalController === 'function' ? getSurvivalController() : null;
    surv?.removeAdminOwner?.(clean);
    if (removed) syncOwnerChange();
    return removed;
  }

  function countTotemsInInventory() {
    if (!bot?.inventory) return 0;
    let total = 0;
    const offhand = bot.inventory.slots?.[45];
    if (offhand && offhand.name === 'totem_of_undying') {
      total += offhand.count || 1;
    }
    if (typeof bot.inventory.items === 'function') {
      const items = bot.inventory.items();
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        if (!it || it.name !== 'totem_of_undying') continue;
        if (it === offhand) continue;
        total += it.count || 1;
      }
    }
    return total;
  }

  let nextTaskId = 1;
  let activeTask = null;
  let activePath = [];
  let pathIndex = 0;
  let lastPathPlanAt = 0;
  let waypointStartedAt = 0;
  let digBusy = false;
  let deliverBusy = false;
  let suppressDroppedPickupUntil = 0;
  let lastSearchAt = 0;
  let lastChatCmdBySender = new Map();
  let lastWhisperBySender = new Map();
  let lastUnauthRejectBySender = new Map();
  let lastTpaSentByTarget = new Map();
  let lastIncomingTpaActionAt = 0;
  let lastTrustedRequester = null;
  let tpaServerUnsupported = false;
  let reactionDelayUntil = 0;
  let lastOfflineNoticeAt = 0;

  const TPA_WAIT_TIMEOUT_MS = 48000;
  const TPA_MANUAL_COOLDOWN_MS = 12000;
  const TPA_AUTO_DELIVERY_COOLDOWN_MS = 65000;
  const TPA_AUTO_DISTANCE_THRESHOLD = 100;

  function safeServerSlashCommand(cmdLine) {
    if (!bot || typeof bot.chat !== 'function') return false;
    const clean = String(cmdLine || '')
      .replace(/[\r\n\t]+/g, ' ')
      .trim();
    if (!clean.startsWith('/')) return false;
    try {
      bot.chat(clean);
      return true;
    } catch {
      return false;
    }
  }

  function isTrustedForTpa(playerName) {
    if (!playerName || !PLAYER_NAME_REGEX.test(playerName)) return false;
    // 1. Luôn tin cậy chủ bot được khai báo trong COMMAND_OWNERS (khớp linh hoạt tên Bedrock có/không dấu .)
    if (ownerSet.size > 0 && hasOwnerMatch(playerName)) return true;
    // 2. Tin cậy người đang có nhiệm vụ hoạt động với bot (VD: đang nhờ đào hoặc gọi đến)
    if (activeTask?.requester && isSamePlayerName(activeTask.requester, playerName)) return true;
    // 3. Tin cậy người vừa gửi lệnh hợp lệ gần nhất trong vòng 10 phút (kể cả khi COMMAND_OWNERS để trống)
    if (
      lastTrustedRequester &&
      isSamePlayerName(lastTrustedRequester.name, playerName) &&
      Date.now() - lastTrustedRequester.at <= 10 * 60 * 1000
    ) {
      return true;
    }
    return false;
  }

  function sendTpaRequestToPlayer(targetName, { autoMode = false } = {}) {
    if (!targetName || !PLAYER_NAME_REGEX.test(targetName)) {
      return { ok: false, error: 'Tên người chơi không hợp lệ để gửi /tpa.' };
    }
    if (bot.username && targetName.toLowerCase() === String(bot.username).toLowerCase()) {
      return { ok: false, error: 'Không thể tự gửi /tpa cho chính bot.' };
    }
    if (tpaServerUnsupported) {
      return { ok: false, error: 'Server hiện không hỗ trợ hoặc đã khóa quyền dùng /tpa.' };
    }

    const now = Date.now();
    const key = targetName.toLowerCase();
    const cooldown = autoMode ? TPA_AUTO_DELIVERY_COOLDOWN_MS : TPA_MANUAL_COOLDOWN_MS;
    const prevAt = lastTpaSentByTarget.get(key) || 0;
    if (now - prevAt < cooldown) {
      const waitSec = Math.max(1, Math.ceil((cooldown - (now - prevAt)) / 1000));
      return {
        ok: false,
        cooldown: true,
        error: `Vừa gửi /tpa cho ${targetName} rồi, vui lòng đợi ${waitSec} giây trước khi gửi lại.`,
      };
    }

    const sent = safeServerSlashCommand(`/tpa ${targetName}`);
    if (!sent) {
      return { ok: false, error: 'Không thể gửi lệnh /tpa lên máy chủ lúc này.' };
    }
    lastTpaSentByTarget.set(key, now);
    return { ok: true, sentAt: now };
  }

  function startStandaloneTpaWait(targetName, pos, now, reasonText = '') {
    clearCmdPath();
    try {
      bot.clearControlStates();
    } catch {
      // ignore
    }
    activeTask = {
      id: nextTaskId++,
      type: 'tpa_wait',
      state: 'waiting_tpa',
      summary: `Đang đứng yên chờ ${targetName} chấp nhận /tpa (/tpaccept)`,
      targetPlayer: targetName,
      requester: targetName,
      goalPos: { x: pos.x, y: pos.y, z: pos.z },
      tpaOriginPos: { x: pos.x, y: pos.y, z: pos.z },
      tpaSentAt: now,
      tpaExpiresAt: now + TPA_WAIT_TIMEOUT_MS,
      startedAt: now,
    };
    log('TPA', `Đã gửi /tpa ${targetName}${reasonText ? ` (${reasonText})` : ''} — đứng yên chờ chấp nhận tối đa ${Math.round(TPA_WAIT_TIMEOUT_MS / 1000)}s.`);
    notifyChanged();
  }

  function updateHomeToCurrentPos(pos) {
    if (!pos || typeof setHomePos !== 'function') return;
    setHomePos({
      x: Math.floor(pos.x) + 0.5,
      y: Math.floor(pos.y),
      z: Math.floor(pos.z) + 0.5,
    });
  }

  const WHISPER_COMMANDS = ['/msg', '/tell', '/w'];
  let whisperCommandIndex = 0;
  let lastWhisperSentAt = 0;
  let lastWhisperPayload = null;
  let whisperRetriedForCurrent = false;
  const whisperQueue = [];
  let whisperFlushTimer = null;
  const verifiedModOwners = new Set();

  function getActiveWhisperCommand() {
    return WHISPER_COMMANDS[whisperCommandIndex] || '/msg';
  }

  function dispatchWhisperRaw(playerName, cleanText) {
    if (!bot || typeof bot.chat !== 'function') return false;
    const cmd = getActiveWhisperCommand();
    const now = Date.now();
    lastWhisperBySender.set(playerName.toLowerCase(), now);
    lastWhisperSentAt = now;
    lastWhisperPayload = { playerName, cleanText, sentAt: now };
    whisperRetriedForCurrent = false;
    try {
      bot.chat(`${cmd} ${playerName} ${cleanText}`);
      return true;
    } catch {
      return false;
    }
  }

  function scheduleWhisperQueueFlush(delayMs = 280) {
    if (whisperFlushTimer || whisperQueue.length === 0) return;
    whisperFlushTimer = setTimeout(() => {
      whisperFlushTimer = null;
      if (!isAlive() || isShuttingDown() || whisperQueue.length === 0) {
        whisperQueue.length = 0;
        return;
      }
      const next = whisperQueue.shift();
      if (next) {
        dispatchWhisperRaw(next.playerName, next.cleanText);
      }
      if (whisperQueue.length > 0) {
        scheduleWhisperQueueFlush(280);
      }
    }, Math.max(80, delayMs));
  }

  function safeWhisper(playerName, text, bypassThrottle = false) {
    if (!playerName || !PLAYER_NAME_REGEX.test(playerName)) return false;
    if (!bot || typeof bot.chat !== 'function') return false;
    if (bot.username && playerName.toLowerCase() === String(bot.username).toLowerCase()) return false;
    const cleanText = String(text || '')
      .replace(/[\r\n\t]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 155);
    if (!cleanText) return false;

    const now = Date.now();
    const key = playerName.toLowerCase();
    const prevAt = lastWhisperBySender.get(key) || 0;
    const minGapMs = bypassThrottle ? 180 : 320;
    if (now - prevAt >= minGapMs && whisperQueue.length === 0) {
      return dispatchWhisperRaw(playerName, cleanText);
    }

    // Xếp hàng tuần tự thay vì vứt bỏ tin phản hồi Mod khi người dùng bấm liên tiếp!
    const dupIdx = whisperQueue.findIndex(
      (q) => q.playerName.toLowerCase() === key && q.cleanText === cleanText
    );
    if (dupIdx === -1) {
      if (whisperQueue.length >= 8) {
        whisperQueue.shift();
      }
      whisperQueue.push({ playerName, cleanText });
    }
    const waitMs = Math.max(180, minGapMs - (now - prevAt));
    scheduleWhisperQueueFlush(waitMs);
    return true;
  }

  function getBotPingMs() {
    try {
      const selfEntry = bot.username && bot.players ? bot.players[bot.username] : null;
      if (selfEntry && typeof selfEntry.ping === 'number' && Number.isFinite(selfEntry.ping)) {
        return Math.max(0, Math.round(selfEntry.ping));
      }
    } catch {
      // ignore
    }
    return null;
  }

  function getModTelemetrySnapshot() {
    const surv = typeof getSurvivalController === 'function' ? getSurvivalController() : null;
    const pos = bot.entity?.position || null;
    const hpVal = typeof bot.health === 'number' ? Math.round(bot.health * 10) / 10 : 20;
    const foodVal = typeof bot.food === 'number' ? Math.round(bot.food * 10) / 10 : 20;
    const oxygenVal = typeof bot.oxygenLevel === 'number' ? bot.oxygenLevel : 20;
    let totemCount = 0;
    let gappleCount = 0;
    let waterBuckets = 0;
    let pearls = 0;
    let crystals = 0;
    let obsidian = 0;
    let blocks = 0;
    let armorCount = 0;
    try {
      const slots = bot.inventory?.slots || [];
      for (const s of [5, 6, 7, 8]) {
        if (slots[s]?.name) armorCount++;
      }
      const items = bot.inventory && typeof bot.inventory.items === 'function' ? bot.inventory.items() : [];
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        if (!it || !it.name) continue;
        const c = Number(it.count || 0);
        if (it.name === 'totem_of_undying') totemCount += c;
        else if (it.name === 'golden_apple' || it.name === 'enchanted_golden_apple') gappleCount += c;
        else if (it.name === 'water_bucket') waterBuckets += c;
        else if (it.name === 'ender_pearl') pearls += c;
        else if (it.name === 'end_crystal') crystals += c;
        else if (it.name === 'obsidian') obsidian += c;
        else if (
          it.name === 'cobblestone' ||
          it.name === 'cobbled_deepslate' ||
          it.name === 'stone' ||
          it.name === 'dirt' ||
          it.name === 'netherrack' ||
          it.name.endsWith('_planks')
        ) {
          blocks += c;
        }
      }
    } catch {
      // ignore
    }
    const emptySlots =
      bot.inventory && typeof bot.inventory.emptySlotCount === 'function'
        ? bot.inventory.emptySlotCount()
        : 0;
    const pvpCfg = surv?.getPvpConfig?.() || { style: 'full', skills: {} };
    const pvpState = surv?.getPvpState?.() || {};
    const dimRaw = String(bot.game?.dimension || 'overworld').replace(/^minecraft:/, '');
    return {
      username: bot.username || '',
      bot_username: bot.username || '',
      alive: Boolean(isAlive()),
      hp: hpVal,
      maxHp: 20,
      food: foodVal,
      oxygen: oxygenVal,
      totemCount,
      gappleCount,
      waterBuckets,
      pearls,
      crystals,
      obsidian,
      blocks,
      emptySlots,
      heldItem: bot.heldItem?.name || null,
      armorCount,
      dimension: dimRaw,
      x: pos ? Math.round(pos.x * 10) / 10 : null,
      y: pos ? Math.round(pos.y * 10) / 10 : null,
      z: pos ? Math.round(pos.z * 10) / 10 : null,
      pingMs: getBotPingMs(),
      pvpMode: Boolean(surv?.isPvpModeEnabled?.()),
      pvpStyle: pvpCfg.style || 'full',
      pvpSkills: { ...(pvpCfg.skills || {}) },
      huntTarget: pvpState.huntTarget || null,
      bodyguardTarget: surv?.getBodyguardTarget?.() || null,
      activeTask: getPublicState(),
      owners: Array.from(ownerSet),
      whisperCommand: getActiveWhisperCommand(),
      updatedAt: Date.now(),
    };
  }

  function notifyModOwnersOnSpawn() {
    if (!isAlive() || isShuttingDown() || !bot.players) return;
    const targets = new Set([...verifiedModOwners]);
    if (targets.size === 0 && ownerSet.size > 0) {
      for (const o of ownerSet) targets.add(o);
    }
    if (targets.size === 0) return;

    const snap = getModTelemetrySnapshot();
    const msg = `[TouchSMP] Bot ${snap.username} đã trực tuyến | HP: ${Math.round(snap.hp)} | Totem: ${snap.totemCount} | PvP: ${snap.pvpMode ? 'ON' : 'OFF'}`;
    let sentCount = 0;
    for (const lowerName of targets) {
      if (sentCount >= 2) break;
      const found = findOnlinePlayerEntry(lowerName);
      if (found && found.name !== bot.username) {
        safeWhisper(found.name, msg, true);
        sentCount++;
      }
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

  function clearCmdPath(abortAction = false) {
    activePath = [];
    pathIndex = 0;
    if (abortAction && pathExecutor && typeof pathExecutor.abortCurrentAction === 'function') {
      pathExecutor.abortCurrentAction();
    }
  }

  let manualSneakActive = false;
  let lastKnownPlayersPruneAt = 0;

  function updateKnownPlayers() {
    if (!bot.players) return;
    const now = Date.now();
    for (const name in bot.players) {
      if (!name || name === bot.username) continue;
      const p = bot.players[name];
      if (p && p.entity && p.entity.position) {
        lastKnownPlayerPositions.set(normalizePlayerNameKey(name), {
          name,
          x: p.entity.position.x,
          y: p.entity.position.y,
          z: p.entity.position.z,
          seenAt: now,
        });
      }
    }
    // Giới hạn kích thước bản đồ vị trí người chơi để không phình RAM trên Render 512MB
    if (lastKnownPlayerPositions.size > 40 && now - lastKnownPlayersPruneAt >= 30000) {
      lastKnownPlayersPruneAt = now;
      for (const [key, entry] of lastKnownPlayerPositions.entries()) {
        if (now - (entry.seenAt || 0) > 300000) {
          lastKnownPlayerPositions.delete(key);
        }
      }
      while (lastKnownPlayerPositions.size > 40) {
        const oldestKey = lastKnownPlayerPositions.keys().next().value;
        if (!oldestKey) break;
        lastKnownPlayerPositions.delete(oldestKey);
      }
    }
  }

  function collectInventoryListForMod() {
    const counts = new Map();
    try {
      const items = bot.inventory && typeof bot.inventory.items === 'function' ? bot.inventory.items() : [];
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        if (!it || !it.name) continue;
        counts.set(it.name, (counts.get(it.name) || 0) + Number(it.count || 0));
      }
    } catch {
      // ignore
    }
    return Array.from(counts.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count);
  }

  function summarizeInventoryForMod() {
    const hpVal = typeof bot.health === 'number' ? Math.round(bot.health) : 20;
    let totem = 0;
    let gapple = 0;
    let pearl = 0;
    let crystal = 0;
    let obs = 0;
    let blocks = 0;
    const itemList = collectInventoryListForMod();
    for (let i = 0; i < itemList.length; i++) {
      const it = itemList[i];
      if (it.name === 'totem_of_undying') totem += it.count;
      else if (it.name === 'golden_apple' || it.name === 'enchanted_golden_apple') gapple += it.count;
      else if (it.name === 'ender_pearl') pearl += it.count;
      else if (it.name === 'end_crystal') crystal += it.count;
      else if (it.name === 'obsidian') obs += it.count;
      else if (
        it.name === 'cobblestone' ||
        it.name === 'cobbled_deepslate' ||
        it.name === 'stone' ||
        it.name === 'dirt' ||
        it.name === 'netherrack' ||
        it.name.endsWith('_planks')
      ) {
        blocks += it.count;
      }
    }
    const emptySlots =
      bot.inventory && typeof bot.inventory.emptySlotCount === 'function'
        ? bot.inventory.emptySlotCount()
        : 0;
    const preview =
      itemList.length > 0
        ? itemList.slice(0, 8).map((it) => `${it.name} x${it.count}`).join(', ') +
          (itemList.length > 8 ? ` (+${itemList.length - 8} loại)` : '')
        : 'Túi trống';
    return `HP:${hpVal} | Totem:${totem} Táo:${gapple} Ngọc:${pearl} Crys:${crystal} Obs:${obs} Block:${blocks} Trống:${emptySlots} | Đồ: ${preview}`;
  }

  function findOnlinePlayerEntry(nameHint) {
    if (!bot.players) return null;
    if (nameHint) {
      const lowerExact = String(nameHint).trim().toLowerCase();
      // Ưu tiên khớp chính xác (không phân biệt hoa/thường) trước
      for (const [name, p] of Object.entries(bot.players)) {
        if (name.toLowerCase() === lowerExact) {
          return { name, player: p };
        }
      }
      // Sau đó tự khớp linh hoạt tên Bedrock (có hoặc không có dấu . ở đầu)
      const targetKey = normalizePlayerNameKey(nameHint);
      for (const [name, p] of Object.entries(bot.players)) {
        if (normalizePlayerNameKey(name) === targetKey) {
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
    const surv = typeof getSurvivalController === 'function' ? getSurvivalController() : null;
    if (activeTask && activeTask.type === 'pvp' && surv && typeof surv.clearPvpTargets === 'function') {
      surv.clearPvpTargets(reason || 'Đã dừng mục tiêu PvP');
    }
    if (activeTask && activeTask.type === 'bodyguard' && surv && typeof surv.setBodyguardTarget === 'function') {
      surv.setBodyguardTarget(null);
    }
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

  function isAdminAuthorizedForPvp(fromChat, sender, source = '') {
    // Lệnh đi qua /api/mod/command (đã xác thực MOD_API_KEY) hoặc Web Console luôn được phép thực thi
    if (!fromChat || source === 'mod_bridge' || source === 'web') return { ok: true };
    if (ownerSet.size === 0) {
      return {
        ok: false,
        error: 'Chưa có tài khoản chủ bot (gửi /msg <tên_bot> !auth TouchSMP hoặc cấu hình COMMAND_OWNERS trên web).',
      };
    }
    if (!sender || !hasOwnerMatch(sender)) {
      return {
        ok: false,
        error: 'Chỉ chủ sở hữu / quản trị viên mới được phép sử dụng lệnh này.',
      };
    }
    return { ok: true };
  }

  function onPvpHuntEnded(targetName, reason) {
    if (!activeTask || activeTask.type !== 'pvp') return;
    if (targetName && activeTask.targetPlayer && !isSamePlayerName(targetName, activeTask.targetPlayer)) {
      return;
    }
    const req = activeTask.requester;
    const endedName = activeTask.targetPlayer || targetName || 'mục tiêu';
    activeTask = null;
    clearCmdPath();
    if (req) {
      safeWhisper(req, `Đã dừng PvP với ${endedName}: ${reason || 'mục tiêu không còn hợp lệ'}.`, true);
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
        if (!res.suppressDefaultAck) {
          const replyText = res.rawWhisper
            ? String(res.message || 'Đã thực hiện yêu cầu.')
            : `Đã nhận: ${res.message || 'Đang thực hiện yêu cầu.'}`;
          safeWhisper(sender, replyText, Boolean(res.bypassWhisperThrottle));
        }
      } else {
        // Chỉ nhắn từ chối khi là lệnh của bot hoặc gửi trực tiếp qua tin nhắn riêng (tránh bắt nhầm plugin !home/!kit)
        const verb = extractCommandVerbIfPrefixed(rawText);
        if (fromWhisper || (verb && KNOWN_COMMAND_VERBS.has(verb))) {
          safeWhisper(sender, `Từ chối: ${res.error || 'Yêu cầu không hợp lệ.'}`, Boolean(res.bypassWhisperThrottle));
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

      // Kiểm tra ngoại lệ duy nhất: nhận diện Mod TouchSMP CHỈ QUA TIN NHẮN RIÊNG (/msg <tên_bot> !auth TouchSMP [ver])
      const trimmedCmd = String(rawText || '').trim();
      const isModAuthWhisper =
        fromWhisper &&
        /^!auth\s+touchsmp(?:\s+\S+)?$/i.test(trimmedCmd) &&
        PLAYER_NAME_REGEX.test(sender);

      // Nếu cấu hình có danh sách chủ sở hữu, chỉ cho phép người trong danh sách ra lệnh qua chat/nhắn riêng
      if (!isModAuthWhisper && ownerSet.size > 0 && !hasOwnerMatch(sender)) {
        if (isKnownBotCommand || (fromWhisper && trimmedCmd.startsWith('!'))) {
          const nowUnauth = Date.now();
          const senderKey = normalizePlayerNameKey(sender);
          const prevReject = lastUnauthRejectBySender.get(senderKey) || 0;
          if (nowUnauth - prevReject >= 4000) {
            lastUnauthRejectBySender.set(senderKey, nowUnauth);
            log('CMD', `Từ chối lệnh từ ${sender} (không nằm trong danh sách chủ bot).`);
            return {
              ok: false,
              error: 'Chỉ tài khoản chủ bot mới được dùng lệnh điều khiển này.',
            };
          }
        }
        return { ok: false, ignore: true };
      }

      // Chống spam lệnh từ chat: Chủ bot / Mod qua tin nhắn riêng (/msg) được phản hồi siêu nhanh (260ms) để không rơi nút bấm!
      const now = Date.now();
      const senderKey = normalizePlayerNameKey(sender);
      const isTrustedModChannel =
        fromWhisper && (verifiedModOwners.has(senderKey) || hasOwnerMatch(sender) || isModAuthWhisper);
      const minCmdIntervalMs = isTrustedModChannel ? 260 : 1200;
      const prevAt = lastChatCmdBySender.get(senderKey) || 0;
      if (now - prevAt < minCmdIntervalMs) {
        return { ok: false, ignore: true };
      }
      lastChatCmdBySender.set(senderKey, now);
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
    if (sender && PLAYER_NAME_REGEX.test(sender)) {
      lastTrustedRequester = { name: sender, lower: normalizePlayerNameKey(sender), at: now };
    }

    // Lệnh !help / !hap: tự động liệt kê đầy đủ toàn bộ lệnh hiện có (gửi kín qua /msg, không spam chat chung!)
    if (parsed.action === 'help') {
      const isAdmin = !fromChat || meta.source === 'mod_bridge' || (ownerSet.size > 0 && sender && hasOwnerMatch(sender));
      const entries = COMMAND_HELP_CATALOG.filter((entry) => {
        if (entry.adminOnly && !isAdmin) return false;
        if (parsed.topic) {
          if (parsed.topic === 'pvp') return entry.key === 'pvp';
          if (parsed.topic === 'di' || parsed.topic === 'tpa' || parsed.topic === 'move') return entry.key === 'move';
          if (parsed.topic === 'dao' || parsed.topic === 'vutdo' || parsed.topic === 'drop') return entry.key === 'items';
        }
        return true;
      });
      const total = entries.length;
      const lines = entries.map((entry, idx) =>
        entry.line.replace(/\[Lệnh \d+\/\d+\]/, `[Lệnh ${idx + 1}/${total}]`)
      );

      if (fromChat && sender) {
        lines.forEach((line, idx) => {
          if (idx === 0) {
            safeWhisper(sender, line, true);
          } else {
            setTimeout(() => {
              if (isAlive() && !isShuttingDown()) {
                safeWhisper(sender, line, true);
              }
            }, idx * 220);
          }
        });
      }
      log('CMD', `Đã gửi danh sách ${lines.length} nhóm lệnh (!help) cho ${sender || 'Web Console'}.`);
      return {
        ok: true,
        suppressDefaultAck: true,
        lines,
        message: lines.join(' | '),
      };
    }

    // Lệnh nhận diện Mod TouchSMP (!auth TouchSMP): CHỈ chấp nhận qua tin nhắn riêng (/msg)
    if (parsed.action === 'mod_auth') {
      if (fromChat && !fromWhisper) {
        log('AUTH', `Từ chối !auth từ ${sender} trên chat công khai (chỉ chấp nhận qua tin nhắn riêng /msg).`);
        return {
          ok: false,
          error: 'Lệnh !auth TouchSMP chỉ chấp nhận qua tin nhắn riêng (/msg).',
        };
      }
      if (!sender || !PLAYER_NAME_REGEX.test(sender)) {
        return {
          ok: true,
          rawWhisper: true,
          bypassWhisperThrottle: true,
          message: `Đã nhận diện mod TouchSMP (Bot: ${bot.username}).`,
        };
      }
      const isNewOwner = addOwnerRuntime(sender);
      verifiedModOwners.add(normalizePlayerNameKey(sender));
      const verTag = parsed.modVersion ? ` v${parsed.modVersion}` : '';
      const confirmMsg = `Đã nhận diện mod TouchSMP${verTag}! Đã cấp quyền chủ sở hữu cho ${sender} (Bot: ${bot.username}).`;
      log(
        'AUTH',
        isNewOwner
          ? `Đã nhận diện mod TouchSMP${verTag} từ ${sender} qua /msg — đã cấp quyền chủ sở hữu mới!`
          : `Đã nhận diện lại mod TouchSMP${verTag} từ chủ bot ${sender} qua /msg.`
      );
      notifyChanged();
      return {
        ok: true,
        rawWhisper: true,
        bypassWhisperThrottle: true,
        message: confirmMsg,
      };
    }

    // Lệnh kiểm tra kết nối tức thì cho Mod (!ping / !ketnoi)
    if (parsed.action === 'mod_ping') {
      const snap = getModTelemetrySnapshot();
      const pingText = snap.pingMs !== null ? `${snap.pingMs}ms` : 'N/A';
      const guardText = snap.bodyguardTarget ? `ON(${snap.bodyguardTarget})` : 'OFF';
      const msg = `[TouchSMP] Pong! Bot: ${snap.username} | Ping: ${pingText} | HP: ${Math.round(snap.hp)} | Totem: ${snap.totemCount} | PvP: ${snap.pvpMode ? 'ON' : 'OFF'} | Hộ vệ: ${guardText}`;
      return { ok: true, rawWhisper: true, bypassWhisperThrottle: true, message: msg };
    }

    // Lệnh đồng bộ HUD gọn cho Mod (!hud / !dongbo / !sync)
    if (parsed.action === 'mod_hud') {
      const snap = getModTelemetrySnapshot();
      const pingText = snap.pingMs !== null ? `${snap.pingMs}ms` : 'N/A';
      const xyz = snap.x !== null ? `${Math.floor(snap.x)},${Math.floor(snap.y)},${Math.floor(snap.z)}` : '0,0,0';
      const guardText = snap.bodyguardTarget ? `ON(${snap.bodyguardTarget})` : 'OFF';
      const msg = `[HUD] HP:${Math.round(snap.hp)} Food:${Math.round(snap.food)} Totem:${snap.totemCount} PvP:${snap.pvpMode ? `ON(${snap.pvpStyle})` : 'OFF'} Guard:${guardText} Dim:${snap.dimension} XYZ:${xyz} Ping:${pingText}`;
      return { ok: true, rawWhisper: true, bypassWhisperThrottle: true, message: msg };
    }

    // Chế độ Hộ vệ (!hove [on|off|<tên>]): theo sát và bảo vệ liên tục
    if (parsed.action === 'bodyguard') {
      const surv = typeof getSurvivalController === 'function' ? getSurvivalController() : null;
      const isCurrentlyGuarding = Boolean(activeTask && activeTask.type === 'bodyguard');
      const requestedTarget = parsed.targetPlayer || sender || primaryOwnerName || null;

      const shouldTurnOff =
        parsed.mode === 'off' ||
        (parsed.mode === 'toggle' &&
          isCurrentlyGuarding &&
          (!parsed.targetPlayer ||
            (activeTask.targetPlayer && isSamePlayerName(activeTask.targetPlayer, parsed.targetPlayer))));

      if (shouldTurnOff) {
        if (isCurrentlyGuarding) {
          cancelTask('Tắt chế độ Hộ vệ theo lệnh !hove');
        } else {
          surv?.setBodyguardTarget?.(null);
        }
        return {
          ok: true,
          rawWhisper: true,
          bypassWhisperThrottle: true,
          message: 'Đã Tắt hộ vệ — quay lại chế độ bình thường.',
        };
      }

      if (!requestedTarget) {
        return { ok: false, error: 'Không rõ cần hộ vệ ai. Hãy gõ !hove <tên_người_chơi>.' };
      }

      const found = findOnlinePlayerEntry(requestedTarget);
      const targetName = found ? found.name : requestedTarget;
      const targetEntPos =
        found?.player?.entity?.position || lastKnownPlayerPositions.get(normalizePlayerNameKey(targetName)) || null;

      clearCmdPath();
      surv?.setBodyguardTarget?.(targetName);
      activeTask = {
        id: nextTaskId++,
        type: 'bodyguard',
        state: found ? 'guarding' : 'guarding_offline',
        summary: `Hộ vệ theo sát & bảo vệ ${targetName}`,
        targetPlayer: targetName,
        requester: sender || targetName,
        waitingOffline: !found,
        goalPos: targetEntPos ? { x: targetEntPos.x, y: targetEntPos.y, z: targetEntPos.z } : { x: pos.x, y: pos.y, z: pos.z },
        startedAt: now,
        lastProgressAt: now,
        lastProgressPos: { x: pos.x, z: pos.z },
      };
      log('CMD', `Đã Bật hộ vệ: luôn theo sát và bảo vệ ${targetName}.`);
      notifyChanged();
      return {
        ok: true,
        rawWhisper: true,
        bypassWhisperThrottle: true,
        message: `Đã Bật hộ vệ: luôn theo sát và bảo vệ ${targetName} (gõ !hove lần nữa để tắt).`,
      };
    }

    // Nhóm lệnh cài đặt & quản trị từ xa (chỉ Chủ bot / Web Console): !caidat, !themchu, !xoachu, !thoat
    if (
      parsed.action === 'setting_status' ||
      parsed.action === 'setting' ||
      parsed.action === 'owner_add' ||
      parsed.action === 'owner_remove' ||
      parsed.action === 'shutdown'
    ) {
      const auth = isAdminAuthorizedForPvp(fromChat, sender, meta.source);
      if (!auth.ok) {
        log('CMD', `Từ chối lệnh quản trị (${parsed.action}) từ ${sender || 'không rõ'}: ${auth.error}`);
        return { ok: false, error: auth.error, bypassWhisperThrottle: true };
      }

      if (parsed.action === 'setting_status') {
        const cfg = typeof getRuntimeConfig === 'function' ? getRuntimeConfig() : {};
        const surv = typeof getSurvivalController === 'function' ? getSurvivalController() : null;
        const pvpCfg = surv?.getPvpConfig?.();
        const sk = pvpCfg?.skills || {};
        const pvpSummary = pvpCfg
          ? ` | PvP(${pvpCfg.style}): crys=${sk.crystal ? 'ON' : 'OFF'} pearl=${sk.pearl ? 'ON' : 'OFF'} ninja=${sk.ninja ? 'ON' : 'OFF'} cung=${sk.bow ? 'ON' : 'OFF'} mace=${sk.mace ? 'ON' : 'OFF'}`
          : '';
        const msg = `langthang=${cfg.enableWander ? 'ON' : 'OFF'} danhquai=${cfg.enableMobCombat ? 'ON' : 'OFF'} ruong=${cfg.enableSpawnChest ? 'ON' : 'OFF'}${pvpSummary}`;
        log('CMD', msg);
        return { ok: true, rawWhisper: true, bypassWhisperThrottle: true, message: msg };
      }

      if (parsed.action === 'setting') {
        if (parsed.isPvpSkill) {
          const surv = typeof getSurvivalController === 'function' ? getSurvivalController() : null;
          if (!surv || typeof surv.setPvpSkillFlag !== 'function') {
            return { ok: false, error: 'Bộ kỹ năng PvP chưa sẵn sàng.' };
          }
          const okSet = surv.setPvpSkillFlag(parsed.settingKey, parsed.enabled);
          if (!okSet) {
            return { ok: false, error: `Không tìm thấy kỹ năng PvP "${parsed.settingLabel}".` };
          }
          const skillLabels = {
            crystal: 'Đặt/nổ Crystal & Anchor',
            pearl: 'Ném Ngọc Ender (chỉ khi PvP)',
            ninja: 'Đặt block Ninja Bridge',
            bow: 'Bắn Cung/Nỏ tầm xa',
            mace: 'Đập Chùy Mace',
            cobweb: 'Đặt mạng nhện/bẫy PvP',
          };
          const msg = `PvP: Đã ${parsed.enabled ? 'BẬT' : 'TẮT'} ${skillLabels[parsed.settingKey] || parsed.settingKey}.`;
          log('CONFIG', `${msg} (từ ${sender || 'Web Console'}).`);
          return { ok: true, rawWhisper: true, bypassWhisperThrottle: true, message: msg };
        }
        if (typeof setRuntimeSetting === 'function') {
          setRuntimeSetting(parsed.settingKey, parsed.enabled);
        }
        const labelMap = {
          enableWander: 'Tự đi lang thang (langthang)',
          enableMobCombat: 'Tự đánh quái (danhquai)',
          enableSpawnChest: 'Rương spawn (ruongspawn)',
        };
        const label = labelMap[parsed.settingKey] || parsed.settingLabel;
        if (parsed.settingKey === 'enableMobCombat' && !parsed.enabled) {
          const surv = typeof getSurvivalController === 'function' ? getSurvivalController() : null;
          surv?.clearActiveMobTarget?.();
        }
        const msg = `Đã ${parsed.enabled ? 'BẬT' : 'TẮT'} ${label}.`;
        log('CONFIG', `${msg} (từ ${sender || 'Web Console'}).`);
        return { ok: true, rawWhisper: true, bypassWhisperThrottle: true, message: msg };
      }

      if (parsed.action === 'owner_add') {
        const added = addOwnerRuntime(parsed.targetPlayer);
        const msg = added
          ? `Đã thêm "${parsed.targetPlayer}" vào danh sách chủ bot (hiện có ${ownerSet.size} chủ).`
          : `"${parsed.targetPlayer}" đã có sẵn trong danh sách chủ bot.`;
        log('AUTH', `${msg} (bởi ${sender || 'Web Console'}).`);
        return { ok: true, rawWhisper: true, bypassWhisperThrottle: true, message: msg };
      }

      if (parsed.action === 'owner_remove') {
        const removed = removeOwnerRuntime(parsed.targetPlayer);
        if (!removed) {
          return {
            ok: false,
            bypassWhisperThrottle: true,
            error: `"${parsed.targetPlayer}" không có trong danh sách chủ bot.`,
          };
        }
        const msg = `Đã xóa "${parsed.targetPlayer}" khỏi danh sách chủ bot (còn ${ownerSet.size} chủ).`;
        log('AUTH', `${msg} (bởi ${sender || 'Web Console'}).`);
        return { ok: true, rawWhisper: true, bypassWhisperThrottle: true, message: msg };
      }

      if (parsed.action === 'shutdown') {
        const msg = `Đã nhận lệnh !thoat từ ${sender || 'Web Console'} — bot đang ngắt kết nối an toàn...`;
        log('SESSION', msg);
        if (fromChat && sender) {
          safeWhisper(sender, 'Đã nhận lệnh !thoat — bot đang ngắt kết nối an toàn, tạm biệt!', true);
        }
        if (typeof requestShutdown === 'function') {
          setTimeout(() => {
            requestShutdown(`Lệnh !thoat từ ${sender || 'Web Console'}`);
          }, 380);
        }
        return { ok: true, suppressDefaultAck: true, message: msg };
      }
    }

    // Lệnh !vutdo / !drop / !donrac: kiểm tra đồ không dùng, tự /tpa nếu xa >= 100 block, tới tận nơi vứt vào người yêu cầu!
    if (parsed.action === 'dump_unused') {
      const unusedItems = collectUnusedItemsToDump(bot);
      if (unusedItems.length === 0) {
        const emptyMsg =
          'Túi đồ hiện không có món dư/không dùng nào để vứt (chỉ đang giữ trang bị, công cụ, thức ăn và đồ PvP/đáp đất).';
        log('CMD', emptyMsg);
        return { ok: true, message: emptyMsg };
      }

      const requestedName = parsed.targetPlayer || sender || primaryOwnerName || null;
      const found = findOnlinePlayerEntry(requestedName);
      if (!found) {
        const errMsg = requestedName
          ? `Không thấy "${requestedName}" đang trực tuyến — không vứt đồ ra đất để tránh mất đồ!`
          : 'Không rõ vứt đồ cho ai. Hãy gõ !vutdo <tên_người_chơi>.';
        log('CMD', errMsg);
        return { ok: false, error: errMsg };
      }

      const totalUnusedCount = unusedItems.reduce((acc, it) => acc + (it.count || 1), 0);
      const targetEnt = found.player?.entity;
      const targetPos = targetEnt?.position
        ? { x: targetEnt.position.x, y: targetEnt.position.y, z: targetEnt.position.z }
        : lastKnownPlayerPositions.get(normalizePlayerNameKey(found.name)) || null;
      const distToTarget = targetPos ? Math.hypot(targetPos.x - pos.x, targetPos.z - pos.z) : Infinity;

      clearCmdPath();

      // Nếu người yêu cầu nằm ngoài tầm chunk HOẶC cách từ 100 block trở lên -> tự gửi /tpa sang!
      if (!targetPos || distToTarget >= TPA_AUTO_DISTANCE_THRESHOLD) {
        if (!tpaServerUnsupported) {
          const sendRes = sendTpaRequestToPlayer(found.name, { autoMode: false });
          if (sendRes.ok) {
            try {
              bot.clearControlStates();
            } catch {
              // ignore
            }
            const distNote = Number.isFinite(distToTarget) ? `cách ${Math.round(distToTarget)} block` : 'ngoài tầm tải chunk';
            activeTask = {
              id: nextTaskId++,
              type: 'dump_unused',
              state: 'dump_tpa',
              summary: `Đã gửi /tpa sang ${found.name} để vứt ${totalUnusedCount} món đồ không dùng (chờ /tpaccept)`,
              targetPlayer: found.name,
              requester: found.name,
              goalPos: { x: pos.x, y: pos.y, z: pos.z },
              tpaOriginPos: { x: pos.x, y: pos.y, z: pos.z },
              tpaSentAt: now,
              tpaExpiresAt: now + TPA_WAIT_TIMEOUT_MS,
              startedAt: now,
              lastProgressAt: now,
              lastProgressPos: { x: pos.x, z: pos.z },
            };
            log('TPA', `Vứt đồ dư cho ${found.name} (${distNote}) — đã tự gửi /tpa và chờ /tpaccept.`);
            if (!fromChat || (sender && sender.toLowerCase() !== found.name.toLowerCase())) {
              safeWhisper(
                found.name,
                `Bạn đang ở xa (${distNote}), tôi đã gửi /tpa sang bạn — hãy gõ /tpaccept để tôi qua vứt ${totalUnusedCount} món đồ không dùng vào người bạn!`,
                true
              );
            }
            notifyChanged();
            return {
              ok: true,
              message: `Bạn đang ở xa (${distNote}) nên tôi đã gửi /tpa sang bạn. Hãy gõ /tpaccept để tôi qua vứt ${totalUnusedCount} món đồ dư vào người bạn!`,
            };
          }
        }
        if (!targetPos) {
          const errMsg = `Thấy "${found.name}" đang online nhưng ở quá xa tầm tải chunk và chưa gửi được /tpa. Hãy dùng !tpa ${found.name} trước.`;
          log('CMD', errMsg);
          return { ok: false, error: errMsg };
        }
      }

      activeTask = {
        id: nextTaskId++,
        type: 'dump_unused',
        state: 'dump_moving',
        summary: `Đang tới chỗ ${found.name} để vứt ${totalUnusedCount} món đồ không dùng`,
        targetPlayer: found.name,
        requester: found.name,
        goalPos: { x: targetPos.x, y: targetPos.y, z: targetPos.z },
        startedAt: now,
        lastProgressAt: now,
        lastProgressPos: { x: pos.x, z: pos.z },
      };
      log('CMD', `Bắt đầu: ${activeTask.summary}.`);
      notifyChanged();
      return {
        ok: true,
        message: `Đang tới chỗ ${found.name} để vứt ${totalUnusedCount} món đồ không dùng vào người bạn.`,
      };
    }

    // Lệnh !chat <nội_dung>: gọi thẳng bot.chat(...) — cho phép chuỗi bắt đầu bằng / (/tpa, /tpaccept, /spawn, /home...)
    if (parsed.action === 'raw_chat') {
      const auth = isAdminAuthorizedForPvp(fromChat, sender, meta.source);
      if (!auth.ok) {
        log('CMD', `Từ chối !chat từ ${sender || 'không rõ'}: ${auth.error}`);
        return { ok: false, error: auth.error };
      }
      if (!bot || typeof bot.chat !== 'function') {
        return { ok: false, error: 'Kết nối chat của bot chưa sẵn sàng.' };
      }
      const chatText = String(parsed.text || '').replace(/[\r\n\0-\x1f\x7f]/g, ' ').trim().slice(0, 256);
      if (!chatText) {
        return { ok: false, error: 'Nội dung chat trống.' };
      }
      try {
        bot.chat(chatText);
        log('CMD', `Đã gửi chat${chatText.startsWith('/') ? ' (lệnh server)' : ''}: ${chatText}`);
        return {
          ok: true,
          suppressDefaultAck: true,
          rawWhisper: true,
          bypassWhisperThrottle: true,
          message: `Đã gửi: ${chatText}`,
        };
      } catch (err) {
        return { ok: false, error: `Gửi chat thất bại: ${err?.message || err}` };
      }
    }

    // Lệnh !catdo / !store / !chest: tìm rương gần nhất và cất đồ dư/không dùng vào rương
    if (parsed.action === 'store_chest') {
      const unusedItems = collectUnusedItemsToDump(bot);
      if (unusedItems.length === 0) {
        const emptyMsg = 'Không có đồ dư/không dùng nào để cất vào rương (giữ nguyên trang bị, thức ăn và đồ PvP).';
        log('CMD', emptyMsg);
        return { ok: true, message: emptyMsg };
      }
      const chestPos = findNearestStorageContainer(pos, 24);
      if (!chestPos) {
        const errMsg = 'Không tìm thấy rương hoặc thùng (chest / barrel) nào trong bán kính 24 block.';
        log('CMD', errMsg);
        return { ok: false, error: errMsg };
      }
      clearCmdPath();
      const totalCount = unusedItems.reduce((acc, it) => acc + (it.count || 1), 0);
      activeTask = {
        id: nextTaskId++,
        type: 'store_chest',
        state: 'moving_to_chest',
        summary: `Đang tới rương (${chestPos.x}, ${chestPos.y}, ${chestPos.z}) để cất ${totalCount} món đồ dư`,
        requester: sender || primaryOwnerName || null,
        chestPos: { x: chestPos.x, y: chestPos.y, z: chestPos.z },
        goalPos: { x: chestPos.x + 0.5, y: chestPos.y, z: chestPos.z + 0.5 },
        startedAt: now,
        lastProgressAt: now,
        lastProgressPos: { x: pos.x, z: pos.z },
      };
      log('CMD', `Bắt đầu: ${activeTask.summary}.`);
      notifyChanged();
      return {
        ok: true,
        message: `Đang đi tới rương (${chestPos.x}, ${chestPos.y}, ${chestPos.z}) để cất ${totalCount} món đồ dư.`,
      };
    }

    // Lệnh PvP: CHỈ QUẢN TRỊ VIÊN (Web Console, /api/mod/command đã xác thực hoặc COMMAND_OWNERS)
    if (
      parsed.action === 'pvp_toggle' ||
      parsed.action === 'pvp_mode' ||
      parsed.action === 'pvp_attack' ||
      parsed.action === 'pvp_style'
    ) {
      const auth = isAdminAuthorizedForPvp(fromChat, sender, meta.source);
      if (!auth.ok) {
        log('PVP', `Từ chối lệnh PvP từ ${sender || 'không rõ'}: ${auth.error}`);
        return { ok: false, error: auth.error };
      }

      const surv = typeof getSurvivalController === 'function' ? getSurvivalController() : null;
      if (!surv) {
        return { ok: false, error: 'Bộ chiến đấu PvP chưa sẵn sàng.' };
      }

      if (parsed.action === 'pvp_style') {
        if (!parsed.styleName) {
          const cur = surv.getPvpConfig?.();
          return {
            ok: true,
            rawWhisper: true,
            bypassWhisperThrottle: true,
            message: `Kiểu PvP hiện tại: ${cur?.style || 'full'} (chọn: full | kiem | crystal | cung | thu)`,
          };
        }
        const applied = surv.setPvpStyle?.(parsed.styleName);
        if (!applied) {
          return {
            ok: false,
            bypassWhisperThrottle: true,
            error: `Kiểu "${parsed.styleName}" không hợp lệ. Chọn: full, kiem, crystal, cung hoặc thu.`,
          };
        }
        const styleDesc = {
          full: 'Full kỹ năng (Kiếm + Crystal + Ngọc + Cung + Mace + Ninja)',
          sword: 'Thuần Kiếm/Rìu (tắt Crystal & Ngọc)',
          crystal: 'Ưu tiên Crystal/Anchor (tăng tốc đặt nổ, đứng chắc chân)',
          bow: 'Ưu tiên Cung/Nỏ tầm xa + giữ khoảng cách',
          defensive: 'Phòng thủ chắc (ăn Táo & thoát sớm, giữ Totem)',
        };
        const msg = `Kiểu PvP: ${applied} — ${styleDesc[applied] || applied}.`;
        return { ok: true, rawWhisper: true, bypassWhisperThrottle: true, message: msg };
      }

      if (parsed.action === 'pvp_toggle' || parsed.action === 'pvp_mode') {
        const nextEnabled =
          parsed.action === 'pvp_toggle' ? !surv.isPvpModeEnabled() : Boolean(parsed.enabled);
        surv.setPvpMode(nextEnabled);
        if (!nextEnabled) {
          surv.clearPvpTargets('Đã tắt chế độ PvP và xóa sạch mục tiêu đang khóa');
          if (activeTask && activeTask.type === 'pvp') {
            cancelTask('Đã tắt chế độ PvP');
          }
        }
        return {
          ok: true,
          rawWhisper: true,
          bypassWhisperThrottle: true,
          message: nextEnabled
            ? 'PvP: ON — Đã BẬT chế độ PvP phản công (trừ quản trị viên đang Sáng tạo).'
            : 'PvP: OFF — Đã TẮT chế độ PvP và xóa sạch mục tiêu đang khóa.',
        };
      }

      if (parsed.action === 'pvp_attack') {
        const requestedTarget = parsed.targetPlayer;
        if (bot.username && requestedTarget.toLowerCase() === String(bot.username).toLowerCase()) {
          return { ok: false, error: 'Bot không thể tự tấn công chính mình.' };
        }
        const found = findOnlinePlayerEntry(requestedTarget);
        if (!found) {
          const errMsg = `Không thấy người chơi "${requestedTarget}" đang trực tuyến trên máy chủ.`;
          log('PVP', errMsg);
          return { ok: false, error: errMsg };
        }
        if (isPlayerCreativeOrSpectator(bot, found.name)) {
          const errMsg = `"${found.name}" đang ở chế độ Sáng tạo/Khán giả nên bot không tấn công.`;
          log('PVP', errMsg);
          return { ok: false, error: errMsg };
        }

        clearCmdPath();
        surv.setPvpHuntTarget(found.name);
        const targetEntPos = found.player?.entity?.position || lastKnownPlayerPositions.get(normalizePlayerNameKey(found.name)) || null;
        activeTask = {
          id: nextTaskId++,
          type: 'pvp',
          state: 'fighting',
          summary: `Đang PvP mục tiêu ${found.name} (toàn lực: Chùy/Cánh/Đinh ba/Phá khiên)`,
          targetPlayer: found.name,
          requester: sender || primaryOwnerName || null,
          goalPos: targetEntPos ? { x: targetEntPos.x, y: targetEntPos.y, z: targetEntPos.z } : null,
          startedAt: now,
          lastProgressAt: now,
          lastProgressPos: { x: pos.x, z: pos.z },
        };
        notifyChanged();
        return {
          ok: true,
          message: `Đã khóa mục tiêu PvP toàn lực vào ${found.name}! Gõ !stop để dừng.`,
        };
      }
    }

    // Các lệnh tiện ích nhanh hỗ trợ Mod TouchSMP (!tui, !an, !macdo, !ngoi, !nhay)
    if (parsed.action === 'inventory_summary') {
      const items = collectInventoryListForMod();
      const msg = summarizeInventoryForMod();
      log('CMD', msg);
      return { ok: true, rawWhisper: true, bypassWhisperThrottle: true, items, message: msg };
    }

    if (parsed.action === 'force_eat') {
      const surv = typeof getSurvivalController === 'function' ? getSurvivalController() : null;
      if (!surv || typeof surv.forceEatNow !== 'function') {
        return { ok: false, error: 'Bộ sinh tồn chưa sẵn sàng để ăn.' };
      }
      const res = surv.forceEatNow();
      if (!res.ok) {
        return { ok: false, bypassWhisperThrottle: true, error: res.reason };
      }
      return {
        ok: true,
        rawWhisper: true,
        bypassWhisperThrottle: true,
        message: `Đang ăn ${res.itemName} để hồi máu/đói ngay!`,
      };
    }

    if (parsed.action === 'force_equip') {
      const surv = typeof getSurvivalController === 'function' ? getSurvivalController() : null;
      if (!surv || typeof surv.equipBestArmorAndGear !== 'function') {
        return { ok: false, error: 'Bộ trang bị chưa sẵn sàng.' };
      }
      void surv.equipBestArmorAndGear({ includeWeapon: true });
      return {
        ok: true,
        rawWhisper: true,
        bypassWhisperThrottle: true,
        message: 'Đã tự động mặc giáp, vũ khí và Totem/Khiên mạnh nhất trong túi!',
      };
    }

    if (parsed.action === 'toggle_sneak') {
      manualSneakActive = !manualSneakActive;
      try {
        bot.setControlState('sneak', manualSneakActive);
      } catch {
        // ignore
      }
      return {
        ok: true,
        rawWhisper: true,
        bypassWhisperThrottle: true,
        message: manualSneakActive ? 'Đã BẬT ngồi (Shift).' : 'Đã TẮT ngồi (đứng thẳng).',
      };
    }

    if (parsed.action === 'quick_jump') {
      try {
        bot.setControlState('jump', true);
        setTimeout(() => {
          try {
            bot.setControlState('jump', false);
          } catch {
            // ignore
          }
        }, 240);
      } catch {
        // ignore
      }
      return {
        ok: true,
        rawWhisper: true,
        bypassWhisperThrottle: true,
        message: 'Đã nhảy lên 1 nhịp!',
      };
    }

    if (parsed.action === 'tpa') {
      const requestedName = parsed.targetPlayer || sender || primaryOwnerName || null;
      const found = findOnlinePlayerEntry(requestedName);
      if (!found) {
        const errMsg = requestedName
          ? `Không thấy người chơi "${requestedName}" đang online để gửi /tpa.`
          : 'Không rõ cần /tpa sang ai. Hãy gõ !tpa <tên_người_chơi>.';
        log('TPA', errMsg);
        return { ok: false, error: errMsg };
      }

      const sendRes = sendTpaRequestToPlayer(found.name, { autoMode: false });
      if (!sendRes.ok) {
        log('TPA', sendRes.error);
        return { ok: false, error: sendRes.error };
      }

      startStandaloneTpaWait(found.name, pos, now, 'yêu cầu trực tiếp !tpa');
      // Nếu người gọi từ Web hoặc gọi giùm cho người chơi khác -> nhắn riêng luôn cho người nhận biết để /tpaccept
      if (!fromChat || (sender && sender.toLowerCase() !== found.name.toLowerCase())) {
        safeWhisper(
          found.name,
          'Tôi đã gửi yêu cầu /tpa sang chỗ bạn, hãy gõ /tpaccept để đồng ý (hoặc /tpdeny để từ chối).',
          true
        );
      }
      return {
        ok: true,
        message: `Đã gửi /tpa sang ${found.name} và đứng yên chờ bạn gõ /tpaccept (hoặc /tpdeny để từ chối).`,
      };
    }

    if (parsed.action === 'tpaccept') {
      safeServerSlashCommand('/tpaccept');
      clearCmdPath();
      try {
        bot.clearControlStates();
      } catch {
        // ignore
      }
      // Đứng yên 7 giây tránh bị server hủy warm-up dịch chuyển
      activeTask = {
        id: nextTaskId++,
        type: 'tpa_wait',
        state: 'waiting_tpa',
        summary: 'Đã chấp nhận /tpaccept — đứng yên chờ dịch chuyển',
        targetPlayer: sender || primaryOwnerName || null,
        requester: sender || primaryOwnerName || null,
        goalPos: { x: pos.x, y: pos.y, z: pos.z },
        tpaOriginPos: { x: pos.x, y: pos.y, z: pos.z },
        tpaSentAt: now,
        tpaExpiresAt: now + 8000,
        isIncomingAccept: true,
        startedAt: now,
      };
      log('TPA', `Đã gửi /tpaccept theo lệnh của ${sender || 'Web Console'} — đứng yên chờ hoàn tất.`);
      notifyChanged();
      return { ok: true, message: 'Đã gõ /tpaccept và đứng yên chờ dịch chuyển.' };
    }

    if (parsed.action === 'tpdeny') {
      safeServerSlashCommand('/tpdeny');
      log('TPA', `Đã gửi /tpdeny theo lệnh của ${sender || 'Web Console'}.`);
      return { ok: true, message: 'Đã từ chối yêu cầu dịch chuyển (/tpdeny).' };
    }

    if (parsed.action === 'tpcancel') {
      safeServerSlashCommand('/tpacancel');
      if (activeTask && activeTask.type === 'tpa_wait') {
        cancelTask('Đã hủy yêu cầu /tpa theo lệnh');
      } else if (activeTask && activeTask.type === 'dump_unused' && activeTask.state === 'dump_tpa') {
        cancelTask('Đã hủy yêu cầu /tpa vứt đồ theo lệnh');
      } else if (activeTask && activeTask.type === 'mine' && activeTask.state === 'delivering_tpa') {
        activeTask.state = 'delivering';
        activeTask.tpaSentAt = 0;
        activeTask.summary = `Mang ${activeTask.collected} ${activeTask.blockName} về giao cho ${activeTask.requester || 'người chơi'}`;
        notifyChanged();
      }
      log('TPA', 'Đã gửi /tpacancel để hủy yêu cầu dịch chuyển.');
      return { ok: true, message: 'Đã hủy yêu cầu /tpa đang chờ.' };
    }

    if (parsed.action === 'stop') {
      const hadTask = Boolean(activeTask && activeTask.type !== 'hold');
      const surv = typeof getSurvivalController === 'function' ? getSurvivalController() : null;
      if (surv && typeof surv.clearPvpTargets === 'function') {
        surv.clearPvpTargets('Đã hủy khóa mục tiêu PvP theo lệnh !stop');
      }
      suppressDroppedPickupUntil = 0;
      clearCmdPath(true);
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
      const surv = typeof getSurvivalController === 'function' ? getSurvivalController() : null;
      const hpVal = typeof bot.health === 'number' ? Math.round(bot.health) : 20;
      const totemVal = countTotemsInInventory();
      const pvpOn = Boolean(surv?.isPvpModeEnabled?.());
      const pvpStyle = surv?.getPvpConfig?.()?.style || 'full';
      const styleTag = pvpOn ? ` | Kiểu: ${pvpStyle}` : '';
      const hudPrefix = `HP: ${hpVal} | Totem: ${totemVal} | PvP: ${pvpOn ? 'ON' : 'OFF'}${styleTag}`;
      if (!activeTask) {
        const msg = `${hudPrefix} | Tự do (${Math.floor(pos.x)}, ${Math.floor(pos.y)}, ${Math.floor(pos.z)})`;
        log('CMD', msg);
        return { ok: true, rawWhisper: true, bypassWhisperThrottle: true, message: msg };
      }
      if (activeTask.type === 'bodyguard') {
        const msg = `${hudPrefix} | Hộ vệ: BẬT (${activeTask.targetPlayer})`;
        log('CMD', msg);
        return { ok: true, rawWhisper: true, bypassWhisperThrottle: true, message: msg };
      }
      const progressText = activeTask.blockName
        ? ` (${activeTask.collected}${activeTask.targetCount ? `/${activeTask.targetCount}` : ''} ${activeTask.blockName})`
        : '';
      const offlineText = activeTask.waitingOffline ? ' [chờ online]' : '';
      const msg = `${hudPrefix} | ${activeTask.summary}${progressText}${offlineText}`;
      log('CMD', msg);
      return { ok: true, rawWhisper: true, bypassWhisperThrottle: true, message: msg };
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
        const known = requestedName ? lastKnownPlayerPositions.get(normalizePlayerNameKey(requestedName)) : null;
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

      const distToKnown = knownPos ? Math.hypot(knownPos.x - pos.x, knownPos.z - pos.z) : Infinity;

      // Nếu người yêu cầu đang online nhưng NGOÀI tầm tải chunk HOẶC quá xa (> 85 block) -> tự động gửi /tpa sang!
      if (!knownPos || distToKnown > TPA_AUTO_DISTANCE_THRESHOLD) {
        if (!tpaServerUnsupported) {
          const sendRes = sendTpaRequestToPlayer(found.name, { autoMode: false });
          if (sendRes.ok) {
            const distNote = Number.isFinite(distToKnown) ? `cách ${Math.round(distToKnown)} block` : 'ngoài tầm tải chunk';
            startStandaloneTpaWait(found.name, pos, now, `tự động nâng cấp !den (${distNote})`);
            if (!fromChat || (sender && sender.toLowerCase() !== found.name.toLowerCase())) {
              safeWhisper(
                found.name,
                'Bạn đang ở quá xa để đi bộ, tôi đã gửi /tpa sang chỗ bạn — hãy gõ /tpaccept để đồng ý nhé!',
                true
              );
            }
            return {
              ok: true,
              message: `Bạn đang ở quá xa (${distNote}) nên tôi đã gửi /tpa sang chỗ bạn. Hãy gõ /tpaccept để tôi dịch chuyển qua ngay!`,
            };
          }
        }
        if (!knownPos) {
          const errMsg = `Thấy "${found.name}" đang online nhưng ở quá xa tầm tải chunk và chưa gửi được /tpa. Hãy dùng !tpa ${found.name} hoặc !goto <x> <z>.`;
          log('CMD', errMsg);
          return { ok: false, error: errMsg };
        }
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
          const prevKnown = lastKnownPlayerPositions.get(normalizePlayerNameKey(requester));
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
      activeTask.type === 'bodyguard' &&
      activeTask.targetPlayer &&
      isSamePlayerName(player.username, activeTask.targetPlayer)
    ) {
      activeTask.waitingOffline = false;
      activeTask.state = 'guarding';
      activeTask.summary = `Hộ vệ theo sát & bảo vệ ${activeTask.targetPlayer}`;
      log('CMD', `${activeTask.targetPlayer} đã vào lại server — tiếp tục chế độ Hộ vệ!`);
      clearCmdPath();
      notifyChanged();
      return;
    }
    if (
      activeTask.waitingOffline &&
      activeTask.requester &&
      isSamePlayerName(player.username, activeTask.requester)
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
      activeTask.type === 'bodyguard' &&
      activeTask.targetPlayer &&
      isSamePlayerName(player.username, activeTask.targetPlayer)
    ) {
      activeTask.waitingOffline = true;
      activeTask.state = 'guarding_offline';
      activeTask.summary = `Hộ vệ: đang chờ ${activeTask.targetPlayer} vào lại server`;
      clearCmdPath();
      notifyChanged();
      log('CMD', `${activeTask.targetPlayer} vừa thoát server — bot giữ chế độ Hộ vệ chờ quay lại.`);
      return;
    }
    if (
      activeTask.type === 'pvp' &&
      activeTask.targetPlayer &&
      isSamePlayerName(player.username, activeTask.targetPlayer)
    ) {
      const surv = typeof getSurvivalController === 'function' ? getSurvivalController() : null;
      surv?.clearPvpTargets?.(`${activeTask.targetPlayer} đã thoát khỏi server`);
      onPvpHuntEnded(activeTask.targetPlayer, 'mục tiêu đã thoát khỏi server');
      return;
    }
    if (
      activeTask.requester &&
      isSamePlayerName(player.username, activeTask.requester)
    ) {
      if (activeTask.type === 'tpa_wait') {
        cancelTask(`${activeTask.requester} vừa thoát server — hủy chờ /tpa`);
        return;
      }
      if (activeTask.type === 'dump_unused') {
        cancelTask(`${activeTask.requester} vừa thoát server — hủy vứt đồ để tránh rơi mất đồ`);
        return;
      }
      if (activeTask.state === 'delivering' || activeTask.state === 'delivering_tpa') {
        enterWaitingForOfflineRequester('thoát khỏi server giữa lúc đang giao đồ');
      } else if (activeTask.type === 'mine') {
        log(
          'CMD',
          `Lưu ý: ${activeTask.requester} vừa thoát server. Bot vẫn tiếp tục đào và sẽ giữ an toàn vật phẩm trong kho đồ chờ quay lại.`
        );
      }
    }
  }

  /**
   * Lắng nghe thông báo hệ thống (messagestr) từ plugin TPA trên server (EssentialsX / CMI / bản Việt hóa):
   *  - Phát hiện yêu cầu /tpahere hoặc /tpa gửi TỚI bot -> CHỈ tự đồng ý cho chủ bot hoặc người đang giao nhiệm vụ (chống bẫy/grief!).
   *  - Phát hiện bị từ chối (/tpdeny), hết hạn, hoặc server không có lệnh /tpa để thoát trạng thái đứng chờ ngay.
   */
  function onServerMessage(rawMessage) {
    if (!isAlive() || isShuttingDown()) return;
    const raw = String(rawMessage || '').trim();
    if (!raw || raw.length > 260) return;

    // Bỏ mã màu Minecraft nếu có (§a, §f...)
    const cleaned = raw.replace(/§[0-9a-fk-or]/gi, '').trim();
    const norm = stripDiacriticsLower(cleaned);
    const now = Date.now();

    // 1. Kiểm tra nếu bot vừa gửi /tpa mà server báo không có lệnh / thiếu quyền
    const recentlySentTpa = Boolean(
      activeTask &&
        (activeTask.state === 'waiting_tpa' || activeTask.state === 'delivering_tpa' || activeTask.state === 'dump_tpa') &&
        activeTask.tpaSentAt &&
        now - activeTask.tpaSentAt <= 4500
    );
    if (
      recentlySentTpa &&
      (norm.includes('unknown command') ||
        norm.includes('khong co lenh') ||
        norm.includes('lenh khong ton tai') ||
        norm.includes('no permission') ||
        norm.includes('khong co quyen'))
    ) {
      tpaServerUnsupported = true;
      const req = activeTask.requester;
      log('TPA', `Server báo không hỗ trợ hoặc chưa mở quyền /tpa ("${cleaned}").`);
      if (req) {
        safeWhisper(req, 'Server không hỗ trợ hoặc khóa quyền /tpa cho tôi, tôi sẽ chuyển sang đi bộ bình thường.', true);
      }
      if (activeTask.type === 'tpa_wait') {
        cancelTask('Server không hỗ trợ /tpa');
      } else if (activeTask.type === 'dump_unused') {
        activeTask.state = 'dump_moving';
        activeTask.tpaSentAt = 0;
        notifyChanged();
      } else if (activeTask.type === 'mine') {
        activeTask.state = 'delivering';
        activeTask.tpaSentAt = 0;
        activeTask.summary = `Mang ${activeTask.collected} ${activeTask.blockName} về giao cho ${req || 'người chơi'}`;
        notifyChanged();
      }
      return;
    }

    // 1b. Tự chuyển lệnh nhắn riêng (/msg -> /tell -> /w) nếu server tắt /msg để Mod không bị mất phản hồi!
    if (
      !recentlySentTpa &&
      lastWhisperPayload &&
      !whisperRetriedForCurrent &&
      now - lastWhisperSentAt <= 2500 &&
      (norm.includes('unknown command') ||
        norm.includes('khong co lenh') ||
        norm.includes('lenh khong ton tai') ||
        norm.includes('no permission') ||
        norm.includes('khong co quyen'))
    ) {
      whisperRetriedForCurrent = true;
      const prevCmd = getActiveWhisperCommand();
      whisperCommandIndex = (whisperCommandIndex + 1) % WHISPER_COMMANDS.length;
      const nextCmd = getActiveWhisperCommand();
      log('MOD', `Server không hỗ trợ ${prevCmd} — tự động chuyển sang ${nextCmd} và gửi lại phản hồi cho ${lastWhisperPayload.playerName}.`);
      const retryPayload = lastWhisperPayload;
      setTimeout(() => {
        if (isAlive() && !isShuttingDown()) {
          dispatchWhisperRaw(retryPayload.playerName, retryPayload.cleanText);
        }
      }, 180);
      return;
    }

    // 2. Phát hiện yêu cầu /tpa bot gửi ĐI bị từ chối hoặc hết hạn
    if (
      activeTask &&
      (activeTask.state === 'waiting_tpa' || activeTask.state === 'delivering_tpa' || activeTask.state === 'dump_tpa') &&
      (norm.includes('denied your teleport') ||
        norm.includes('has denied your request') ||
        norm.includes('tu choi yeu cau dich chuyen') ||
        norm.includes('da tu choi tpa') ||
        norm.includes('teleport request timed out') ||
        norm.includes('yeu cau dich chuyen da het han'))
    ) {
      const req = activeTask.requester;
      const wasDenied = norm.includes('denied') || norm.includes('tu choi');
      log('TPA', wasDenied ? `${req || 'Người chơi'} đã từ chối yêu cầu /tpa.` : 'Yêu cầu /tpa đã hết hạn.');
      if (activeTask.type === 'tpa_wait' || activeTask.type === 'dump_unused') {
        if (req) {
          safeWhisper(
            req,
            wasDenied
              ? 'Đã nhận từ chối /tpa, tôi giữ nguyên đồ và quay lại chế độ bình thường.'
              : 'Yêu cầu /tpa đã hết hạn, tôi giữ nguyên đồ và quay lại chế độ bình thường.',
            true
          );
        }
        cancelTask(wasDenied ? 'Người chơi từ chối /tpa' : 'Hết hạn chờ /tpa');
      } else if (activeTask.type === 'mine') {
        activeTask.state = 'delivering';
        activeTask.tpaSentAt = 0;
        activeTask.tpaDeclinedUntil = now + TPA_AUTO_DELIVERY_COOLDOWN_MS;
        activeTask.summary = `Mang ${activeTask.collected} ${activeTask.blockName} về giao cho ${req || 'người chơi'}`;
        if (req) {
          safeWhisper(
            req,
            wasDenied
              ? `Bạn đã từ chối /tpa — tôi vẫn giữ an toàn ${activeTask.collected} ${activeTask.blockName} trong túi chờ bạn gọi !ve.`
              : `Hết hạn /tpa — tôi vẫn giữ an toàn ${activeTask.collected} ${activeTask.blockName} trong túi đồ.`,
            true
          );
        }
        notifyChanged();
      }
      return;
    }

    // 3. Phát hiện người chơi khác gửi /tpahere hoặc /tpa TỚI bot
    const looksLikeIncomingTpaHere =
      norm.includes('requested that you teleport to them') ||
      norm.includes('wants you to teleport to them') ||
      norm.includes('muon dich chuyen ban den') ||
      norm.includes('moi ban dich chuyen den');

    const looksLikeIncomingTpaToMe =
      !looksLikeIncomingTpaHere &&
      (norm.includes('has requested to teleport to you') ||
        norm.includes('wants to teleport to you') ||
        norm.includes('muon dich chuyen den ban') ||
        norm.includes('muon dich chuyen toi ban') ||
        norm.includes('muon tpa den ban'));

    if (!looksLikeIncomingTpaHere && !looksLikeIncomingTpaToMe) return;
    if (now - lastIncomingTpaActionAt < 2500) return;

    // Trích tên người chơi đang online xuất hiện trong dòng thông báo (ưu tiên khớp đúng tên trong bot.players)
    let senderName = null;
    if (bot.players) {
      const tokens = cleaned.match(/[A-Za-z0-9_]{3,16}/g) || [];
      for (const tok of tokens) {
        if (bot.username && tok.toLowerCase() === String(bot.username).toLowerCase()) continue;
        const found = findOnlinePlayerEntry(tok);
        if (found) {
          senderName = found.name;
          break;
        }
      }
    }

    if (!senderName) return;
    lastIncomingTpaActionAt = now;

    if (isTrustedForTpa(senderName)) {
      safeServerSlashCommand('/tpaccept');
      const pos = bot.entity?.position;
      log(
        'TPA',
        `Nhận ${looksLikeIncomingTpaHere ? '/tpahere' : '/tpa'} từ người tin cậy (${senderName}) — tự động /tpaccept!`
      );
      safeWhisper(
        senderName,
        looksLikeIncomingTpaHere
          ? 'Đã tự động đồng ý /tpahere của bạn, tôi đang đứng yên chờ dịch chuyển qua!'
          : 'Đã tự động đồng ý /tpa để bạn dịch chuyển tới chỗ tôi!',
        true
      );

      // Nếu là /tpahere (bot sắp bị dịch chuyển) -> đứng yên 7 giây chờ warm-up để không bị hủy TP!
      if (looksLikeIncomingTpaHere && pos) {
        if (activeTask && activeTask.type === 'mine' && (activeTask.state === 'delivering' || activeTask.state === 'waiting_requester')) {
          activeTask.state = 'delivering_tpa';
          activeTask.tpaOriginPos = { x: pos.x, y: pos.y, z: pos.z };
          activeTask.tpaSentAt = now;
          activeTask.tpaExpiresAt = now + 9000;
          activeTask.summary = `Đã nhận /tpahere của ${senderName} — đứng yên chờ sang giao ${activeTask.collected} ${activeTask.blockName}`;
          notifyChanged();
        } else if (!activeTask || activeTask.type === 'hold' || activeTask.type === 'tpa_wait') {
          clearCmdPath();
          try {
            bot.clearControlStates();
          } catch {
            // ignore
          }
          activeTask = {
            id: nextTaskId++,
            type: 'tpa_wait',
            state: 'waiting_tpa',
            summary: `Đã nhận /tpahere từ ${senderName} — đứng yên chờ dịch chuyển`,
            targetPlayer: senderName,
            requester: senderName,
            goalPos: { x: pos.x, y: pos.y, z: pos.z },
            tpaOriginPos: { x: pos.x, y: pos.y, z: pos.z },
            tpaSentAt: now,
            tpaExpiresAt: now + 9000,
            isIncomingAccept: true,
            startedAt: now,
          };
          notifyChanged();
        }
      }
    } else {
      // BẢO MẬT: KHÔNG BAO GIỜ tự đồng ý /tpahere hoặc /tpa từ người lạ (tránh bẫy lava / cướp đồ!)
      safeServerSlashCommand('/tpdeny');
      log(
        'TPA',
        `Từ chối ${looksLikeIncomingTpaHere ? '/tpahere' : '/tpa'} từ người lạ (${senderName}) để chống bẫy.`
      );
      safeWhisper(
        senderName,
        'Từ chối: Chỉ chủ bot hoặc người đang giao nhiệm vụ mới được dùng /tpa hay /tpahere với tôi.',
        true
      );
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
      (activeTask.requester ? lastKnownPlayerPositions.get(normalizePlayerNameKey(activeTask.requester)) : null) ||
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
   * Di chuyển thông minh bằng A* 3D Đa Hành Động (Ngân sách đầy đủ cho Lệnh):
   * Hỗ trợ đi vòng, nhảy parkour 1-2 block, leo cột khối (pillar_up), bắc cầu (bridge),
   * đập khối tự nhiên mở lối (dig_move / dig_step_up), và nhảy rơi MLG xô nước (mlg_drop)!
   */
  function navigateTowardTarget(pos, targetPos, now, stopRadius = 1.6) {
    const dx = targetPos.x - pos.x;
    const dz = targetPos.z - pos.z;
    const dyTarget = typeof targetPos.y === 'number' ? Math.abs(targetPos.y - pos.y) : 0;
    const distXZ = Math.hypot(dx, dz);

    if (distXZ <= stopRadius && dyTarget <= 2.2) {
      bot.setControlState('forward', false);
      bot.setControlState('sprint', false);
      clearCmdPath(true);
      return 'arrived';
    }

    // Nếu PathExecutor đang thực hiện thao tác bất đồng bộ (leo cột, bắc cầu, đập khối, chuẩn bị MLG) -> chờ hoàn tất
    if (pathExecutor && pathExecutor.isBusy()) {
      return 'moving';
    }

    // Nếu đang bám đường A* 3D hiện tại
    if (activePath.length > 0 && pathIndex < activePath.length) {
      while (pathIndex < activePath.length) {
        const wp = activePath[pathIndex];
        const act = wp.action || 'walk';
        const nextForReach = activePath[pathIndex + 1] || null;
        const elevChangeAdjacent = Boolean(
          nextForReach &&
            (nextForReach.action === 'step_up' || Math.abs(nextForReach.y - wp.y) >= 0.55)
        );
        const reached = isWaypointReached(wp, pos, {
          onGround: Boolean(bot.entity.onGround),
          isLast: pathIndex === activePath.length - 1,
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

      if (pathIndex < activePath.length) {
        const wp = activePath[pathIndex];
        const act = wp.action || 'walk';
        const wpTimeoutMs = act === 'dig_move' || act === 'dig_step_up' ? 9000 : 4800;

        if (waypointStartedAt > 0 && now - waypointStartedAt > wpTimeoutMs) {
          clearCmdPath(true);
        } else {
          // 1. Các đốt hành động đặc biệt (pillar_up, bridge, dig_move, dig_step_up, parkour, mlg_drop)
          if (pathExecutor && act !== 'walk' && act !== 'step_up') {
            const st = pathExecutor.tickSpecialWaypoint(wp, pos, now, {
              onAdvance: () => {
                pathIndex++;
                waypointStartedAt = Date.now();
              },
              onFailed: () => {
                clearCmdPath(false);
                lastPathPlanAt = 0; // Cho phép tìm đường mới ngay lập tức!
              },
            });
            if (st === 'busy' || st === 'steering') {
              return 'moving';
            }
          }

          // 2. Đốt đi bộ / bước bậc 1 block thường (tắt sprint, bám tâm bậc và giữ nhịp nhảy chuẩn)
          const nextWp = activePath[pathIndex + 1] || null;
          const stepCtrl = evaluateStepUpSteering(
            pos,
            wp,
            nextWp,
            Boolean(bot.entity.onGround),
            bot.entity.yaw
          );
          const moveYaw = stepCtrl.moveYaw;
          const nearCheck = isDirectionSafeStep(bot, pos, moveYaw, 0.72, false);

          if (!nearCheck.safe && !stepCtrl.allowAirborneCarry) {
            clearCmdPath(false);
          } else {
            setLookTarget(moveYaw, Math.max(-0.4, Math.min(0.4, (wp.y - pos.y) * 0.28)));
            const yawErr = stepCtrl.yawErr;
            if (yawErr > 1.15) {
              bot.setControlState('forward', false);
              bot.setControlState('sprint', false);
              return 'moving';
            }
            bot.setControlState('sneak', false);
            bot.setControlState('back', false);
            bot.setControlState('forward', true);
            const canSprintCmd =
              !stepCtrl.disableSprint &&
              distXZ > 5.5 &&
              nearCheck.safe &&
              nearCheck.kind === 'flat' &&
              yawErr < 0.35;
            bot.setControlState('sprint', canSprintCmd);

            const dynamicNearStep =
              nearCheck.safe &&
              nearCheck.kind === 'step_up' &&
              stepCtrl.distXZ <= 1.12 &&
              yawErr <= 0.78 &&
              !stepCtrl.approachingElevation;
            if ((stepCtrl.shouldJump || dynamicNearStep) && bot.entity.onGround) {
              bot.setControlState('sprint', false);
              triggerShortJump(stepCtrl.jumpHoldMs);
            }
            return 'moving';
          }
        }
      } else {
        clearCmdPath(false);
      }
    }

    // Lập kế hoạch chặng mới bằng Action-Weighted A* 3D (Full Command Budget: 550 nút / 14ms / tầm 30 block)
    if (now - lastPathPlanAt >= 420) {
      lastPathPlanAt = now;
      const hopDist = Math.min(distXZ, 26);
      const ratio = distXZ > 0.001 ? hopDist / distXZ : 1;
      const subTarget = {
        x: pos.x + dx * ratio,
        y: typeof targetPos.y === 'number' ? targetPos.y : pos.y,
        z: pos.z + dz * ratio,
      };

      const caps = pathExecutor
        ? pathExecutor.getMovementCapabilities()
        : { hasBlocks: false, hasMlgWater: false, hasPickaxe: false };

      const plan = findPath3D(bot, pos, subTarget, {
        avoidCaves: false,
        maxNodes: 550,
        maxMs: 14,
        maxRange: 30,
        goalRadius: Math.min(stopRadius, 1.5),
        allowActions: true,
        hasBlocks: caps.hasBlocks,
        hasMlgWater: caps.hasMlgWater,
        hasPickaxe: caps.hasPickaxe,
        toolCaps: caps,
        isCoordBlocked: pathExecutor ? pathExecutor.isCoordBlocked : null,
      });

      if (plan.waypoints.length > 0) {
        activePath = plan.waypoints;
        pathIndex = 0;
        waypointStartedAt = now;
        return 'moving';
      }

      // Dự phòng cuối: thử bước trực tiếp an toàn theo hướng đích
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

      const toolInfo = await equipBestToolForBlock(bot, fresh);
      const center = bp.offset(0.5, 0.5, 0.5);
      await bot.lookAt(center, false);

      if (!isAlive() || isShuttingDown() || !activeTask || activeTask.id !== taskId) return;

      const checkAgain = getBlockSafe(bot, bp.x, bp.y, bp.z);
      if (!checkAgain || checkAgain.type !== activeTask.blockId) return;

      // Xác nhận lần cuối tay chính vẫn đang cầm đúng công cụ (tránh mọi race-condition đổi về kiếm)
      if (toolInfo?.toolName && bot.heldItem?.name !== toolInfo.toolName) {
        await equipBestToolForBlock(bot, checkAgain);
      }

      const digRes = await digBlockReliably(bot, checkAgain, {
        isAlive,
        isShuttingDown,
        getBlockSafe,
        isPassableBlock,
        setManualLookLock,
        shouldAbort: () => !isAlive() || isShuttingDown() || !activeTask || activeTask.id !== taskId,
        hardMaxMs: 30000,
        maxAttempts: 2,
      });

      if (!digRes.broken) {
        if (!digRes.aborted) {
          unreachableBlocks.set(key, Date.now() + 25000);
          log('CMD', `Không đào được ${activeTask?.blockName || 'block'} tại (${bp.x}, ${bp.y}, ${bp.z}) (${digRes.reason || 'bị cản'}). Đang tìm khối khác...`);
        }
        return;
      }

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

  /**
   * Lùi nhẹ ra khoảng cách ném đẹp (~2.5-3.2 block) nếu đang đứng quá sát người nhận
   * để đồ vứt ra bay thẳng vào người họ chứ không rớt ngay chân bot rồi bị bot hút ngược lại!
   */
  async function stepBackToSafeThrowDistance(targetPos, minThrowDist = 2.25, durationMs = 340) {
    if (!bot.entity?.position || !targetPos) return;
    const pos = bot.entity.position;
    const curDist = Math.hypot(targetPos.x - pos.x, targetPos.z - pos.z);
    if (curDist >= minThrowDist) return;
    const awayYaw = Math.atan2(-(pos.x - targetPos.x), -(pos.z - targetPos.z));
    const backSafe = isDirectionSafeStep(bot, pos, awayYaw, 0.9, false).safe;
    if (!backSafe) return;
    try {
      await bot.lookAt(targetPos.offset(0, 1.35, 0), true).catch(() => {});
      bot.setControlState('back', true);
      await new Promise((r) => setTimeout(r, durationMs));
      bot.setControlState('back', false);
    } catch {
      try {
        bot.setControlState('back', false);
      } catch {
        // ignore
      }
    }
  }

  async function tossCollectedItemsToPlayer(targetPlayerEntity) {
    if (deliverBusy || !activeTask || !targetPlayerEntity || !targetPlayerEntity.position) return;
    deliverBusy = true;
    suppressDroppedPickupUntil = Date.now() + 9500;
    const taskId = activeTask.id;

    try {
      bot.clearControlStates();
      setManualLookLock(true);

      await stepBackToSafeThrowDistance(targetPlayerEntity.position, 2.2, 320);

      const tp = targetPlayerEntity.position;
      await bot.lookAt(tp.offset(0, 1.38, 0), true);
      await new Promise((r) => setTimeout(r, 150 + Math.floor(Math.random() * 120)));

      if (!isAlive() || isShuttingDown() || !activeTask || activeTask.id !== taskId) return;

      let remainingToDrop = activeTask.targetCount
        ? Math.min(activeTask.targetCount, Math.max(activeTask.collected, 1))
        : Math.max(activeTask.collected, 64);

      const matchingItems = bot.inventory
        .items()
        .filter((it) => activeTask.dropItemNames?.has(it.name));

      let totalDropped = 0;
      for (let i = 0; i < matchingItems.length && remainingToDrop > 0; i++) {
        if (!isAlive() || isShuttingDown() || !activeTask || activeTask.id !== taskId) break;
        const item = matchingItems[i];
        const qty = Math.min(item.count, remainingToDrop);
        if (qty <= 0) continue;

        if (targetPlayerEntity.position) {
          await bot.lookAt(targetPlayerEntity.position.offset(0, 1.38, 0), true).catch(() => {});
        }
        await bot.toss(item.type, null, qty);
        totalDropped += qty;
        remainingToDrop -= qty;
        suppressDroppedPickupUntil = Date.now() + 9000;
        await new Promise((r) => setTimeout(r, 200 + Math.floor(Math.random() * 120)));
      }

      if (totalDropped > 0 && targetPlayerEntity.position) {
        suppressDroppedPickupUntil = Date.now() + 9000;
        await stepBackToSafeThrowDistance(targetPlayerEntity.position, 3.3, 420);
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
      try {
        bot.setControlState('back', false);
      } catch {
        // ignore
      }
      setManualLookLock(false);
      deliverBusy = false;
    }
  }

  /**
   * Quay mặt thẳng về phía người yêu cầu và vứt toàn bộ đồ KHÔNG SỬ DỤNG / DƯ THỪA vào người họ!
   * Chống tự nhặt lại 2 lớp:
   *  1) Lùi ra khoảng cách ném an toàn (2.3-3.2 block) & ngắm cao vào ngực người nhận trước khi ném + lùi thêm sau khi ném.
   *  2) Kích hoạt cờ suppressDroppedPickupUntil (9 giây) khóa sạch auto-nhặt đồ rơi xung quanh!
   */
  function findNearestStorageContainer(pos, maxDist = 24) {
    if (!pos || typeof bot.findBlocks !== 'function') return null;
    const registry = bot.registry?.blocksByName || {};
    const ids = ['chest', 'trapped_chest', 'barrel']
      .map((name) => registry[name]?.id)
      .filter((id) => typeof id === 'number');
    if (ids.length === 0) return null;

    const positions = bot.findBlocks({
      matching: ids,
      maxDistance: maxDist,
      count: 16,
    });
    if (!positions || positions.length === 0) return null;

    let bestPos = null;
    let bestScore = Infinity;
    for (let i = 0; i < positions.length; i++) {
      const bp = positions[i];
      const dy = bp.y - pos.y;
      if (dy > 5 || dy < -4) continue;
      const dist = Math.hypot(bp.x + 0.5 - pos.x, bp.z + 0.5 - pos.z);
      const score = dist + Math.abs(dy) * 1.4;
      if (score < bestScore) {
        bestScore = score;
        bestPos = bp;
      }
    }
    return bestPos;
  }

  async function depositUnusedItemsIntoChest(chestPos, requester) {
    if (deliverBusy || !activeTask) return;
    deliverBusy = true;
    const taskId = activeTask.id;
    let container = null;

    try {
      bot.clearControlStates();
      setManualLookLock(true);
      const block = getBlockSafe(bot, chestPos.x, chestPos.y, chestPos.z);
      if (!block || !['chest', 'trapped_chest', 'barrel'].includes(String(block.name || ''))) {
        if (requester) safeWhisper(requester, 'Rương không còn ở vị trí đã chọn.', true);
        log('CMD', 'Không thể mở rương vì block đã thay đổi.');
        return;
      }

      if (typeof bot.openContainer !== 'function') {
        if (requester) safeWhisper(requester, 'Phiên bản bot hiện tại không hỗ trợ mở rương.', true);
        log('CMD', 'bot.openContainer không khả dụng.');
        return;
      }

      if (typeof bot.lookAt === 'function' && block.position && typeof block.position.offset === 'function') {
        await bot.lookAt(block.position.offset(0.5, 0.5, 0.5), true).catch(() => {});
      }
      container = await bot.openContainer(block);
      if (!isAlive() || isShuttingDown() || !activeTask || activeTask.id !== taskId) return;

      const unusedList = collectUnusedItemsToDump(bot);
      let depositedCount = 0;
      let depositedStacks = 0;
      let failedFull = 0;

      for (let i = 0; i < unusedList.length; i++) {
        if (!isAlive() || isShuttingDown() || !activeTask || activeTask.id !== taskId) break;
        const item = unusedList[i];
        if (!item || (item.count || 0) <= 0) continue;
        try {
          await container.deposit(item.type, item.metadata ?? null, item.count);
          depositedCount += item.count;
          depositedStacks += 1;
        } catch {
          failedFull += 1;
        }
      }

      if (depositedCount > 0) {
        const suffix = failedFull > 0 ? ` (còn ${failedFull} ô chưa cất được vì rương gần đầy)` : '';
        const msg = `Đã cất ${depositedCount} món (${depositedStacks} ô) đồ dư vào rương${suffix}.`;
        log('CMD', msg);
        if (requester) safeWhisper(requester, msg, true);
      } else {
        const msg =
          failedFull > 0
            ? 'Rương đã đầy nên không cất thêm được món đồ nào.'
            : 'Không có món đồ dư nào cần cất vào rương.';
        log('CMD', msg);
        if (requester) safeWhisper(requester, msg, true);
      }
    } catch (err) {
      const msg = `Không mở được rương để cất đồ: ${err?.message || err}`;
      log('CMD', msg);
      if (requester) safeWhisper(requester, msg, true);
    } finally {
      try {
        container?.close?.();
      } catch {
        // ignore
      }
      setManualLookLock(false);
      deliverBusy = false;
      if (activeTask && activeTask.id === taskId) {
        activeTask = null;
        clearCmdPath();
        notifyChanged();
      }
    }
  }

  async function tossUnusedItemsToPlayer(targetPlayerEntity) {
    if (deliverBusy || !activeTask || !targetPlayerEntity || !targetPlayerEntity.position) return;
    deliverBusy = true;
    suppressDroppedPickupUntil = Date.now() + 9500;
    const taskId = activeTask.id;

    try {
      bot.clearControlStates();
      setManualLookLock(true);

      // Lùi nhẹ ra khoảng cách ném chuẩn để đồ bay thẳng vào người nhận, không rớt xuống chân bot!
      await stepBackToSafeThrowDistance(targetPlayerEntity.position, 2.25, 340);

      const tp = targetPlayerEntity.position;
      await bot.lookAt(tp.offset(0, 1.38, 0), true);
      await new Promise((r) => setTimeout(r, 140 + Math.floor(Math.random() * 100)));

      if (!isAlive() || isShuttingDown() || !activeTask || activeTask.id !== taskId) return;

      const unusedList = collectUnusedItemsToDump(bot);
      let totalDropped = 0;
      let stacksDropped = 0;

      for (let i = 0; i < unusedList.length; i++) {
        if (!isAlive() || isShuttingDown() || !activeTask || activeTask.id !== taskId) break;
        const item = unusedList[i];
        if (!item || (item.count || 0) <= 0) continue;

        if (targetPlayerEntity.position) {
          await bot.lookAt(targetPlayerEntity.position.offset(0, 1.38, 0), true).catch(() => {});
        }
        try {
          if (typeof bot.tossStack === 'function') {
            await bot.tossStack(item);
          } else {
            await bot.toss(item.type, item.metadata ?? null, item.count);
          }
          totalDropped += item.count || 1;
          stacksDropped += 1;
          suppressDroppedPickupUntil = Date.now() + 9000;
        } catch {
          // ignore individual slot mismatch
        }
        await new Promise((r) => setTimeout(r, 150 + Math.floor(Math.random() * 90)));
      }

      // Lùi hẳn ra khỏi vùng nhặt vật phẩm sau khi ném xong để bot KHÔNG BAO GIỜ tự hút lại món vừa vứt!
      if (totalDropped > 0 && targetPlayerEntity.position) {
        suppressDroppedPickupUntil = Date.now() + 9000;
        await stepBackToSafeThrowDistance(targetPlayerEntity.position, 3.4, 440);
      }

      const who = activeTask.targetPlayer || activeTask.requester || 'bạn';
      if (totalDropped > 0) {
        log('CMD', `Đã vứt ${totalDropped} món (${stacksDropped} ô) đồ không dùng vào người ${who}!`);
        if (activeTask.requester) {
          safeWhisper(
            activeTask.requester,
            `Đã vứt xong ${totalDropped} món (${stacksDropped} ô) đồ dư vào người bạn! Trang bị, công cụ & đồ ăn chính vẫn giữ nguyên.`,
            true
          );
        }
      } else {
        log('CMD', `Đã tới chỗ ${who}, nhưng túi đồ không còn món dư nào để vứt.`);
        if (activeTask.requester) {
          safeWhisper(activeTask.requester, 'Túi đồ hiện không còn món dư/không dùng nào để vứt.', true);
        }
      }

      if (activeTask && activeTask.id === taskId) {
        activeTask = null;
        clearCmdPath();
        notifyChanged();
      }
    } catch (err) {
      log('CMD', `Lỗi khi vứt đồ dư cho người chơi: ${err?.message || err}.`);
    } finally {
      try {
        bot.setControlState('back', false);
      } catch {
        // ignore
      }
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
    // 0b. Lệnh ĐỨNG YÊN CHỜ /TPA (!tpa, !den ở xa, hoặc sau /tpaccept) — giữ yên chân chống hủy warm-up!
    // -------------------------------------------------------------------------
    if (activeTask.type === 'tpa_wait') {
      bot.setControlState('forward', false);
      bot.setControlState('sprint', false);
      bot.setControlState('back', false);
      bot.setControlState('left', false);
      bot.setControlState('right', false);
      bot.setControlState('jump', false);
      clearCmdPath();

      const origin = activeTask.tpaOriginPos;
      const jumpedDist = origin
        ? Math.hypot(pos.x - origin.x, pos.z - origin.z)
        : 0;
      const jumpedY = origin ? Math.abs(pos.y - origin.y) : 0;

      const targetEntry = activeTask.targetPlayer
        ? findOnlinePlayerEntry(activeTask.targetPlayer)
        : null;
      const targetPos = targetEntry?.player?.entity?.position || null;
      const nearTargetNow =
        Boolean(targetPos) &&
        Math.hypot(targetPos.x - pos.x, targetPos.z - pos.z) <= 4.2 &&
        now - (activeTask.tpaSentAt || 0) >= 1200;

      if (jumpedDist >= 10 || jumpedY >= 8 || nearTargetNow) {
        const who = activeTask.targetPlayer || activeTask.requester;
        updateHomeToCurrentPos(pos);
        log(
          'TPA',
          `Dịch chuyển /tpa thành công tới (${Math.floor(pos.x)}, ${Math.floor(pos.y)}, ${Math.floor(pos.z)}) — đã cập nhật điểm neo khu vực mới!`
        );
        if (who) {
          safeWhisper(
            who,
            'Đã dịch chuyển sang chỗ bạn thành công! Gõ !stop nếu muốn tôi đứng yên nhận đồ.',
            true
          );
        }
        activeTask = null;
        clearCmdPath();
        notifyChanged();
        return true;
      }

      if (now >= (activeTask.tpaExpiresAt || 0)) {
        const who = activeTask.targetPlayer || activeTask.requester;
        if (!activeTask.isIncomingAccept) {
          safeServerSlashCommand('/tpacancel');
          log('TPA', `Hết thời gian chờ ${who || 'người chơi'} chấp nhận /tpa — quay lại chế độ bình thường.`);
          if (who) {
            safeWhisper(
              who,
              'Hết thời gian chờ /tpaccept, tôi đã hủy yêu cầu /tpa và quay lại bình thường.',
              true
            );
          }
        } else {
          log('TPA', 'Hết thời gian chờ warm-up /tpaccept — tiếp tục hoạt động bình thường.');
        }
        activeTask = null;
        clearCmdPath();
        notifyChanged();
        return true;
      }

      return true;
    }

    // -------------------------------------------------------------------------
    // 0c. Lệnh PvP mục tiêu từ quản trị viên (!danh <tên> / !pvp <tên>)
    // -------------------------------------------------------------------------
    if (activeTask.type === 'pvp') {
      const surv = typeof getSurvivalController === 'function' ? getSurvivalController() : null;
      const pvpState = surv?.getPvpState?.();
      if (!pvpState || !pvpState.huntTarget) {
        activeTask = null;
        clearCmdPath();
        notifyChanged();
        return false;
      }

      const found = findOnlinePlayerEntry(activeTask.targetPlayer);
      if (!found) {
        surv.clearPvpTargets(`${activeTask.targetPlayer} đã thoát khỏi server`);
        onPvpHuntEnded(activeTask.targetPlayer, 'mục tiêu đã thoát khỏi server');
        return true;
      }

      if (isPlayerCreativeOrSpectator(bot, found.name)) {
        surv.clearPvpTargets(`${found.name} đang ở chế độ Sáng tạo/Khán giả`);
        onPvpHuntEnded(found.name, 'mục tiêu đang ở chế độ Sáng tạo/Khán giả');
        return true;
      }

      const targetEnt = found.player?.entity;
      if (targetEnt && targetEnt.position) {
        const tp = targetEnt.position;
        activeTask.goalPos = { x: tp.x, y: tp.y, z: tp.z };
        const dist = Math.hypot(tp.x - pos.x, tp.z - pos.z);
        // Nếu mục tiêu ở ngoài tầm đánh 32 block của survivalController -> chủ động chạy đuổi theo!
        if (dist > 30) {
          navigateTowardTarget(pos, activeTask.goalPos, now, 6.0);
        }
      } else if (activeTask.goalPos) {
        navigateTowardTarget(pos, activeTask.goalPos, now, 4.0);
      }
      return true;
    }

    // -------------------------------------------------------------------------
    // 0c2. Chế độ Hộ vệ liên tục (!hove) — luôn đi sát bảo vệ chủ, tự /tpa nếu bị bỏ xa >= 100 block
    // -------------------------------------------------------------------------
    if (activeTask.type === 'bodyguard') {
      const found = findOnlinePlayerEntry(activeTask.targetPlayer);
      if (!found) {
        activeTask.waitingOffline = true;
        activeTask.state = 'guarding_offline';
        bot.setControlState('forward', false);
        bot.setControlState('sprint', false);
        bot.setControlState('back', false);
        bot.setControlState('left', false);
        bot.setControlState('right', false);
        bot.setControlState('jump', false);
        clearCmdPath();
        return true;
      }

      activeTask.waitingOffline = false;

      // Đang chờ chủ /tpaccept khi hộ vệ từ xa
      if (activeTask.state === 'guarding_tpa') {
        bot.setControlState('forward', false);
        bot.setControlState('sprint', false);
        bot.setControlState('back', false);
        bot.setControlState('left', false);
        bot.setControlState('right', false);
        bot.setControlState('jump', false);
        clearCmdPath();

        const origin = activeTask.tpaOriginPos;
        const jumpedDist = origin ? Math.hypot(pos.x - origin.x, pos.z - origin.z) : 0;
        const jumpedY = origin ? Math.abs(pos.y - origin.y) : 0;
        const targetPos = found.player?.entity?.position || null;
        const nearNow = Boolean(targetPos) && Math.hypot(targetPos.x - pos.x, targetPos.z - pos.z) <= 12;

        if (jumpedDist >= 10 || jumpedY >= 8 || nearNow) {
          updateHomeToCurrentPos(pos);
          activeTask.state = 'guarding';
          activeTask.tpaSentAt = 0;
          activeTask.summary = `Hộ vệ theo sát & bảo vệ ${found.name}`;
          notifyChanged();
          return true;
        }
        if (now >= (activeTask.tpaExpiresAt || 0)) {
          safeServerSlashCommand('/tpacancel');
          activeTask.state = 'guarding';
          activeTask.tpaSentAt = 0;
          activeTask.summary = `Hộ vệ theo sát & bảo vệ ${found.name}`;
          notifyChanged();
          return true;
        }
        return true;
      }

      const targetEnt = found.player?.entity;
      if (targetEnt && targetEnt.position) {
        const tp = targetEnt.position;
        activeTask.goalPos = { x: tp.x, y: tp.y, z: tp.z };
        const distHoriz = Math.hypot(tp.x - pos.x, tp.z - pos.z);
        const distY = Math.abs(tp.y - pos.y);

        if (distHoriz >= TPA_AUTO_DISTANCE_THRESHOLD && !tpaServerUnsupported) {
          const sendRes = sendTpaRequestToPlayer(found.name, { autoMode: true });
          if (sendRes.ok) {
            activeTask.state = 'guarding_tpa';
            activeTask.tpaOriginPos = { x: pos.x, y: pos.y, z: pos.z };
            activeTask.tpaSentAt = now;
            activeTask.tpaExpiresAt = now + TPA_WAIT_TIMEOUT_MS;
            activeTask.summary = `Hộ vệ: đã gửi /tpa đuổi theo ${found.name}`;
            notifyChanged();
            return true;
          }
        }

        if (distHoriz > 3.6 || distY > 2.4) {
          navigateTowardTarget(pos, activeTask.goalPos, now, 2.6);
          return true;
        }

        // Đang đứng sát chủ -> giữ yên vị trí, quay nhìn theo chủ và sẵn sàng ứng chiến!
        bot.setControlState('forward', false);
        bot.setControlState('sprint', false);
        bot.setControlState('back', false);
        bot.setControlState('left', false);
        bot.setControlState('right', false);
        bot.setControlState('jump', false);
        clearCmdPath();
        const lookYaw = Math.atan2(-(tp.x - pos.x), -(tp.z - pos.z));
        const lookPitch = Math.max(-0.4, Math.min(0.4, Math.atan2((tp.y + 1.55) - (pos.y + 1.62), Math.max(0.5, distHoriz))));
        setLookTarget(lookYaw, lookPitch);
        return true;
      }

      // Chủ online nhưng ở ngoài tầm tải chunk -> tự gửi /tpa nếu được, không thì chạy tới vị trí cuối
      if (!tpaServerUnsupported) {
        const sendRes = sendTpaRequestToPlayer(found.name, { autoMode: true });
        if (sendRes.ok) {
          activeTask.state = 'guarding_tpa';
          activeTask.tpaOriginPos = { x: pos.x, y: pos.y, z: pos.z };
          activeTask.tpaSentAt = now;
          activeTask.tpaExpiresAt = now + TPA_WAIT_TIMEOUT_MS;
          activeTask.summary = `Hộ vệ: đã gửi /tpa đuổi theo ${found.name}`;
          notifyChanged();
          return true;
        }
      }
      const lastKnown = lastKnownPlayerPositions.get(found.name.toLowerCase());
      if (lastKnown) {
        const dLast = Math.hypot(lastKnown.x - pos.x, lastKnown.z - pos.z);
        if (dLast > 3.5) {
          navigateTowardTarget(pos, lastKnown, now, 2.8);
          return true;
        }
      }
      bot.setControlState('forward', false);
      bot.setControlState('sprint', false);
      return true;
    }

    // -------------------------------------------------------------------------
    // 0d. Lệnh vứt đồ không dùng vào người yêu cầu (!vutdo [tên]) — hỗ trợ tự /tpa khi cách >= 100 block!
    // -------------------------------------------------------------------------
    if (activeTask.type === 'dump_unused') {
      const found = findOnlinePlayerEntry(activeTask.targetPlayer || activeTask.requester);
      if (!found) {
        cancelTask(`${activeTask.targetPlayer || 'Người yêu cầu'} đã thoát server — hủy vứt đồ để tránh mất đồ`);
        return true;
      }

      // Đang đứng yên chờ người yêu cầu /tpaccept
      if (activeTask.state === 'dump_tpa') {
        bot.setControlState('forward', false);
        bot.setControlState('sprint', false);
        bot.setControlState('back', false);
        bot.setControlState('left', false);
        bot.setControlState('right', false);
        bot.setControlState('jump', false);
        clearCmdPath();

        const origin = activeTask.tpaOriginPos;
        const jumpedDist = origin ? Math.hypot(pos.x - origin.x, pos.z - origin.z) : 0;
        const jumpedY = origin ? Math.abs(pos.y - origin.y) : 0;
        const targetPos = found.player?.entity?.position || null;
        const nearTargetNow =
          Boolean(targetPos) && Math.hypot(targetPos.x - pos.x, targetPos.z - pos.z) <= 6.5;

        if (jumpedDist >= 10 || jumpedY >= 8 || nearTargetNow) {
          updateHomeToCurrentPos(pos);
          activeTask.state = 'dump_moving';
          activeTask.tpaSentAt = 0;
          activeTask.summary = `Đã /tpa sang ${found.name} — đang vứt đồ dư vào người bạn`;
          log('TPA', `Dịch chuyển /tpa sang ${found.name} thành công — tiến hành vứt đồ dư vào người nhận!`);
          notifyChanged();
          return true;
        }

        if (now >= (activeTask.tpaExpiresAt || 0)) {
          safeServerSlashCommand('/tpacancel');
          if (activeTask.requester) {
            safeWhisper(
              activeTask.requester,
              'Hết thời gian chờ /tpaccept — tôi đã hủy yêu cầu /tpa và giữ nguyên đồ trong túi.',
              true
            );
          }
          cancelTask(`Hết thời gian chờ ${found.name} chấp nhận /tpa vứt đồ`);
          return true;
        }
        return true;
      }

      // Trạng thái di chuyển lại gần & vứt đồ thẳng vào người yêu cầu
      const targetEnt = found.player?.entity;
      if (targetEnt && targetEnt.position) {
        const tp = targetEnt.position;
        activeTask.goalPos = { x: tp.x, y: tp.y, z: tp.z };
        const dist3D = Math.hypot(tp.x - pos.x, tp.y - pos.y, tp.z - pos.z);
        if (dist3D <= 2.8) {
          bot.setControlState('forward', false);
          bot.setControlState('sprint', false);
          void tossUnusedItemsToPlayer(targetEnt);
          return true;
        }
        // Nếu người nhận chạy đi quá xa >= 100 block giữa đường -> tự gửi /tpa sang!
        if (dist3D >= TPA_AUTO_DISTANCE_THRESHOLD && !tpaServerUnsupported) {
          const sendRes = sendTpaRequestToPlayer(found.name, { autoMode: false });
          if (sendRes.ok) {
            activeTask.state = 'dump_tpa';
            activeTask.tpaOriginPos = { x: pos.x, y: pos.y, z: pos.z };
            activeTask.tpaSentAt = now;
            activeTask.tpaExpiresAt = now + TPA_WAIT_TIMEOUT_MS;
            activeTask.summary = `Đã gửi /tpa sang ${found.name} để vứt đồ dư (chờ /tpaccept)`;
            safeWhisper(
              found.name,
              'Bạn đã đi xa hơn 100 block, tôi vừa gửi /tpa sang bạn — hãy gõ /tpaccept để tôi qua vứt đồ dư!',
              true
            );
            notifyChanged();
            return true;
          }
        }
        navigateTowardTarget(pos, activeTask.goalPos, now, 2.2);
        return true;
      }

      // Online nhưng ngoài tầm tải chunk -> gửi /tpa
      if (!tpaServerUnsupported) {
        const sendRes = sendTpaRequestToPlayer(found.name, { autoMode: false });
        if (sendRes.ok) {
          activeTask.state = 'dump_tpa';
          activeTask.tpaOriginPos = { x: pos.x, y: pos.y, z: pos.z };
          activeTask.tpaSentAt = now;
          activeTask.tpaExpiresAt = now + TPA_WAIT_TIMEOUT_MS;
          activeTask.summary = `Đã gửi /tpa sang ${found.name} để vứt đồ dư (chờ /tpaccept)`;
          safeWhisper(
            found.name,
            'Bạn đang ở ngoài tầm chunk, tôi vừa gửi /tpa sang bạn — hãy gõ /tpaccept để tôi qua vứt đồ dư!',
            true
          );
          notifyChanged();
          return true;
        }
      }
      cancelTask(`Không tới được chỗ ${found.name} để vứt đồ dư (ngoài tầm nhìn)`);
      return true;
    }

    // -------------------------------------------------------------------------
    // 0e. Lệnh cất đồ dư vào rương gần nhất (!catdo / !store / !chest)
    // -------------------------------------------------------------------------
    if (activeTask.type === 'store_chest') {
      if (activeTask.state === 'storing') {
        bot.setControlState('forward', false);
        bot.setControlState('sprint', false);
        return true;
      }
      const cp = activeTask.chestPos;
      if (!cp) {
        cancelTask('Không còn tọa độ rương hợp lệ');
        return true;
      }
      const distChest = Math.hypot(cp.x + 0.5 - pos.x, cp.y + 0.5 - pos.y, cp.z + 0.5 - pos.z);
      if (distChest <= 3.6) {
        bot.setControlState('forward', false);
        bot.setControlState('sprint', false);
        activeTask.state = 'storing';
        void depositUnusedItemsIntoChest(cp, activeTask.requester);
        return true;
      }
      if (now - (activeTask.lastProgressAt || now) > 10000) {
        const moved = Math.hypot(
          pos.x - (activeTask.lastProgressPos?.x ?? pos.x),
          pos.z - (activeTask.lastProgressPos?.z ?? pos.z)
        );
        if (moved < 0.7) {
          if (activeTask.requester) {
            safeWhisper(activeTask.requester, 'Đường tới rương bị chặn, đã dừng lệnh !catdo.', true);
          }
          cancelTask('Đường tới rương bị chặn');
          return true;
        }
        activeTask.lastProgressAt = now;
        activeTask.lastProgressPos = { x: pos.x, z: pos.z };
      }
      navigateTowardTarget(pos, activeTask.goalPos, now, 2.5);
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

      // C.2a. Trạng thái ĐANG ĐỨNG YÊN CHỜ /TPA ĐỂ GIAO ĐỒ NHANH KHI NGƯỜI YÊU CẦU Ở XA
      if (activeTask.state === 'delivering_tpa') {
        bot.setControlState('forward', false);
        bot.setControlState('sprint', false);
        bot.setControlState('back', false);
        bot.setControlState('left', false);
        bot.setControlState('right', false);
        bot.setControlState('jump', false);
        clearCmdPath();

        const found = findOnlinePlayerEntry(activeTask.requester);
        if (!found) {
          enterWaitingForOfflineRequester('thoát khỏi server');
          return true;
        }

        const origin = activeTask.tpaOriginPos;
        const jumpedDist = origin ? Math.hypot(pos.x - origin.x, pos.z - origin.z) : 0;
        const jumpedY = origin ? Math.abs(pos.y - origin.y) : 0;
        const targetPos = found.player?.entity?.position || null;
        const nearTargetNow =
          Boolean(targetPos) && Math.hypot(targetPos.x - pos.x, targetPos.z - pos.z) <= 6.0;

        if (jumpedDist >= 10 || jumpedY >= 8 || nearTargetNow) {
          updateHomeToCurrentPos(pos);
          activeTask.state = 'delivering';
          activeTask.tpaSentAt = 0;
          activeTask.summary = `Đã /tpa sang ${found.name} — đang giao ${activeTask.collected} ${activeTask.blockName}`;
          log('TPA', `Đã dịch chuyển sang gần ${found.name} — tiến hành giao ${activeTask.collected} ${activeTask.blockName}!`);
          notifyChanged();
          return true;
        }

        if (now >= (activeTask.tpaExpiresAt || 0)) {
          safeServerSlashCommand('/tpacancel');
          activeTask.state = 'delivering';
          activeTask.tpaSentAt = 0;
          activeTask.tpaDeclinedUntil = now + TPA_AUTO_DELIVERY_COOLDOWN_MS;
          activeTask.summary = `Mang ${activeTask.collected} ${activeTask.blockName} về giao cho ${found.name}`;
          log('TPA', `Hết thời gian chờ ${found.name} chấp nhận /tpa giao đồ — chuyển về đi bộ/giữ đồ an toàn.`);
          safeWhisper(
            found.name,
            `Hết thời gian chờ /tpaccept — tôi vẫn giữ an toàn ${activeTask.collected} ${activeTask.blockName} trong túi chờ bạn gọi !ve.`,
            true
          );
          notifyChanged();
          return true;
        }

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

          // Nếu người yêu cầu ở rất xa (> 85 block) -> tự động xin /tpa để giao nhanh an toàn!
          if (
            dist3D > TPA_AUTO_DISTANCE_THRESHOLD &&
            !tpaServerUnsupported &&
            now >= (activeTask.tpaDeclinedUntil || 0)
          ) {
            const sendRes = sendTpaRequestToPlayer(found.name, { autoMode: true });
            if (sendRes.ok) {
              activeTask.state = 'delivering_tpa';
              activeTask.tpaOriginPos = { x: pos.x, y: pos.y, z: pos.z };
              activeTask.tpaSentAt = now;
              activeTask.tpaExpiresAt = now + TPA_WAIT_TIMEOUT_MS;
              activeTask.summary = `Đã gửi /tpa sang ${found.name} để giao ${activeTask.collected} ${activeTask.blockName} (chờ /tpaccept)`;
              log('TPA', `Người nhận ${found.name} ở cách ${Math.round(dist3D)} block — tự động gửi /tpa giao đồ!`);
              safeWhisper(
                found.name,
                `Đã đào xong ${activeTask.collected} ${activeTask.blockName} nhưng bạn đang ở xa — tôi đã gửi /tpa sang bạn, gõ /tpaccept để nhận đồ!`,
                true
              );
              notifyChanged();
              return true;
            }
          }

          navigateTowardTarget(pos, activeTask.goalPos, now, 2.3);
          return true;
        }

        // Người chơi online nhưng nằm ngoài tầm render chunk -> tự động gửi /tpa sang để giao tận tay!
        if (!tpaServerUnsupported && now >= (activeTask.tpaDeclinedUntil || 0)) {
          const sendRes = sendTpaRequestToPlayer(found.name, { autoMode: true });
          if (sendRes.ok) {
            activeTask.state = 'delivering_tpa';
            activeTask.tpaOriginPos = { x: pos.x, y: pos.y, z: pos.z };
            activeTask.tpaSentAt = now;
            activeTask.tpaExpiresAt = now + TPA_WAIT_TIMEOUT_MS;
            activeTask.summary = `Đã gửi /tpa sang ${found.name} để giao ${activeTask.collected} ${activeTask.blockName} (chờ /tpaccept)`;
            log('TPA', `Người nhận ${found.name} ngoài tầm render chunk — tự động gửi /tpa giao đồ!`);
            safeWhisper(
              found.name,
              `Đã đào xong ${activeTask.collected} ${activeTask.blockName} nhưng bạn đang ở xa — tôi đã gửi /tpa sang bạn, gõ /tpaccept để nhận đồ!`,
              true
            );
            notifyChanged();
            return true;
          }
        }

        // Fallback nếu không gửi được /tpa -> quay về vị trí cuối biết được của họ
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

  function isDigging() {
    return Boolean(
      digBusy ||
      (pathExecutor && pathExecutor.isDigging()) ||
      (activeTask && activeTask.type === 'mine' && activeTask.state !== 'delivering')
    );
  }

  function isSuppressingItemPickup(now = Date.now()) {
    return now < suppressDroppedPickupUntil;
  }

  function resetOnDeath() {
    digBusy = false;
    deliverBusy = false;
    suppressDroppedPickupUntil = 0;
    whisperQueue.length = 0;
    if (whisperFlushTimer) {
      clearTimeout(whisperFlushTimer);
      whisperFlushTimer = null;
    }
    clearCmdPath(true);
    const surv = typeof getSurvivalController === 'function' ? getSurvivalController() : null;
    surv?.setBodyguardTarget?.(null);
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
    onServerMessage,
    onPvpHuntEnded,
    tick,
    isBusy,
    isDigging,
    isSuppressingItemPickup,
    getPublicState,
    getModTelemetrySnapshot,
    notifyModOwnersOnSpawn,
    getActiveGoalForMap,
    getActivePathForMap,
    cancelTask,
    resetOnDeath,
  };
}

module.exports = {
  createCommandEngine,
  parseCommandText,
  parseIncomingWhisperLine,
  collectUnusedItemsToDump,
  normalizePlayerNameKey,
  isSamePlayerName,
  PLAYER_NAME_REGEX,
  COMMAND_HELP_CATALOG,
  UNBREAKABLE_OR_INVALID_BLOCKS,
};
