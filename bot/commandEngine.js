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
  parseDirectedCommand,
  matchesInstanceOrBot,
  parsePlayerTargetList,
} = require('./runtimeGuards');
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

function sanitizePlayerNameToken(raw) {
  const clean = String(raw || '').trim();
  return PLAYER_NAME_REGEX.test(clean) ? clean : '';
}

// Danh mục lệnh nguồn duy nhất (Single Source of Truth) cho Bot, !help và GET /api/mod/commands
const COMMAND_REGISTRY = [
  // --- DI CHUYỂN & DỊCH CHUYỂN (movement) ---
  { name: 'di', aliases: ['go', 'walk', 'move'], category: 'movement', syntax: '!di <bac|nam|dong|tay> [số_block]', description: 'Đi theo hướng la bàn hoặc tọa độ X [Y] Z.', apiSupported: true, adminOnly: false },
  { name: 'goto', aliases: ['toado', 'tp'], category: 'movement', syntax: '!goto <x> [y] <z>', description: 'Đi tới tọa độ chính xác bằng A* 3D.', apiSupported: true, adminOnly: false },
  { name: 'den', aliases: ['come', 'vephia'], category: 'movement', syntax: '!den [tên_người_chơi]', description: 'Đi tới chỗ người chơi (xa ≥100 block tự gửi /tpa).', apiSupported: true, adminOnly: false },
  { name: 'follow', aliases: ['theotoi', 'bamduoi'], category: 'movement', syntax: '!follow [tên|off]', description: 'Theo sát người chơi liên tục (không tự đánh nhau).', apiSupported: true, adminOnly: false },
  { name: 'sethome', aliases: ['datnha', 'luunha'], category: 'movement', syntax: '!sethome', description: 'Lưu vị trí hiện tại làm tọa độ nhà (home).', apiSupported: true, adminOnly: false },
  { name: 'home', aliases: ['nha', 'venha'], category: 'movement', syntax: '!home [tên_home]', description: 'Đi bộ về tọa độ nhà đã lưu (xa >85 block hoặc có tên phụ sẽ gửi /home).', apiSupported: true, adminOnly: false },
  { name: 'patrol', aliases: ['tuantra', 'tuan'], category: 'movement', syntax: '!patrol [bán_kính|off]', description: 'Tuần tra vòng quanh vị trí neo (mặc định 12 block, tối đa 48).', apiSupported: true, adminOnly: false },
  { name: 'unstuck', aliases: ['goket', 'thoatket'], category: 'movement', syntax: '!unstuck', description: 'Gỡ kẹt tức thì: xóa đường cũ, nhảy và lách sang ô thoáng.', apiSupported: true, adminOnly: false },
  { name: 'tpa', aliases: ['dichtuyen'], category: 'movement', syntax: '!tpa [tên_người_chơi]', description: 'Gửi yêu cầu /tpa tới người chơi và đứng yên chờ warm-up.', apiSupported: true, adminOnly: false },
  { name: 'tpaccept', aliases: ['dongy'], category: 'movement', syntax: '!tpaccept', description: 'Chấp nhận /tpaccept và đứng yên tránh hủy dịch chuyển.', apiSupported: true, adminOnly: false },
  { name: 'tpdeny', aliases: ['tuchoi'], category: 'movement', syntax: '!tpdeny', description: 'Từ chối yêu cầu dịch chuyển (/tpdeny).', apiSupported: true, adminOnly: false },
  { name: 'tpcancel', aliases: ['huytpa'], category: 'movement', syntax: '!tpcancel', description: 'Hủy yêu cầu /tpa đang chờ (/tpacancel).', apiSupported: true, adminOnly: false },
  { name: 'ngoi', aliases: ['crouch'], category: 'movement', syntax: '!ngoi', description: 'Bật/tắt tư thế ngồi (Shift).', apiSupported: true, adminOnly: false },
  { name: 'nhay', aliases: ['jump'], category: 'movement', syntax: '!nhay', description: 'Nhảy lên 1 nhịp.', apiSupported: true, adminOnly: false },
  { name: 'pos', aliases: ['toadohientai', 'loc', 'where'], category: 'movement', syntax: '!pos', description: 'Xem tọa độ X Y Z, chiều không gian, góc nhìn và trả JSON qua API.', apiSupported: true, adminOnly: false },
  { name: 'look', aliases: ['nhin', 'face'], category: 'movement', syntax: '!look <bac|nam|dong|tay|tên_người|x y z>', description: 'Xoay mặt nhìn theo hướng la bàn, người chơi hoặc tọa độ.', apiSupported: true, adminOnly: false },
  { name: 'circle', aliases: ['quayvong', 'orbit'], category: 'movement', syntax: '!circle [tên|bán_kính|off]', description: 'Đi vòng tròn quanh mục tiêu hoặc vị trí neo.', apiSupported: true, adminOnly: false },
  { name: 'back', aliases: ['quaylai', 'prevpos'], category: 'movement', syntax: '!back', description: 'Quay lại tọa độ gần nhất trước khi di chuyển/dịch chuyển.', apiSupported: true, adminOnly: false },
  { name: 'sprint', aliases: ['chaynhanh'], category: 'movement', syntax: '!sprint [on|off]', description: 'Bật/tắt trạng thái chạy nhanh (sprint) thủ công.', apiSupported: true, adminOnly: false },
  { name: 'spawn', aliases: ['vespawn'], category: 'movement', syntax: '!spawn', description: 'Gửi lệnh /spawn lên server và đứng yên chờ dịch chuyển.', apiSupported: true, adminOnly: false },
  { name: 'warp', aliases: ['dichchuyen'], category: 'movement', syntax: '!warp <tên_warp>', description: 'Gửi lệnh /warp <tên_warp> lên server (chỉ admin/chủ).', apiSupported: true, adminOnly: true },
  { name: 'waypoint', aliases: ['moc', 'wp', 'diadiem'], category: 'movement', syntax: '!waypoint <add|list|del|go> [tên] [x y z]', description: 'Lưu, xem, xóa hoặc đi tới điểm mốc tọa độ đặt tên (kèm JSON).', apiSupported: true, adminOnly: false },
  { name: 'yaw', aliases: ['gocnhin', 'rotate'], category: 'movement', syntax: '!yaw <độ_yaw> [độ_pitch]', description: 'Xoay đầu chính xác tới góc yaw/pitch theo độ.', apiSupported: true, adminOnly: false },
  { name: 'swim', aliases: ['boi', 'dive'], category: 'movement', syntax: '!swim [on|off|up]', description: 'Bật/tắt chế độ bơi hoặc nổi lên khi đang dưới nước.', apiSupported: true, adminOnly: false },
  { name: 'dodge', aliases: ['ne', 'tranh'], category: 'movement', syntax: '!dodge [left|right]', description: 'Lách nhanh sang trái hoặc phải để né đòn/đạn.', apiSupported: true, adminOnly: false },

  // --- THU THẬP, FARM & SINH TỒN (survival) ---
  { name: 'dao', aliases: ['mine', 'lay'], category: 'survival', syntax: '!dao <block> [số_lượng] [người_nhận]', description: 'Tìm (kèm radar 32 tia xa 96 block) và đào block, đủ số tự giao.', apiSupported: true, adminOnly: false },
  { name: 'chop', aliases: ['chatgo', 'dongcay', 'tree'], category: 'survival', syntax: '!chop [loại_gỗ] [số_lượng]', description: 'Tự chọn loại gỗ gần nhất (hoặc chỉ định) và đi chặt cây.', apiSupported: true, adminOnly: false },
  { name: 'farm', aliases: ['trong', 'thuhoach', 'harvest'], category: 'survival', syntax: '!farm [crop|block] [số_lượng]', description: 'Thu hoạch nông sản chín và trồng lại (hoặc đào block nếu truyền ID block).', apiSupported: true, adminOnly: false },
  { name: 'hunt', aliases: ['san', 'sanquai', 'killmob'], category: 'survival', syntax: '!hunt [tên_mob|hostile|off]', description: 'Săn quái hoặc động vật quanh đây (bỏ trống sẽ săn hostile).', apiSupported: true, adminOnly: false },
  { name: 'fish', aliases: ['cau', 'cauca'], category: 'survival', syntax: '!fish [off]', description: 'Tự cầm cần câu, quay về phía mặt nước và câu cá tự động.', apiSupported: true, adminOnly: false },
  { name: 'pickup', aliases: ['nhat', 'nhatdo', 'collect'], category: 'survival', syntax: '!pickup [bán_kính]', description: 'Chạy đi nhặt hết vật phẩm rơi quanh bot (mặc định 16 block).', apiSupported: true, adminOnly: false },
  { name: 'smelt', aliases: ['nung', 'nuong'], category: 'survival', syntax: '!smelt <vật_phẩm> [số_lượng]', description: 'Tìm lò nung gần nhất để nung quặng/thịt bằng nhiên liệu trong túi.', apiSupported: true, adminOnly: false },
  { name: 'craft', aliases: ['chetao', 'che'], category: 'survival', syntax: '!craft <vật_phẩm> [số_lượng]', description: 'Chế tạo vật phẩm từ nguyên liệu trong túi (tự tìm bàn chế tạo gần).', apiSupported: true, adminOnly: false },
  { name: 'sleep', aliases: ['ngu', 'bed'], category: 'survival', syntax: '!sleep', description: 'Tìm giường gần nhất và đi ngủ khi trời tối hoặc mưa giông.', apiSupported: true, adminOnly: false },
  { name: 'respawn', aliases: ['hoisinh'], category: 'survival', syntax: '!respawn', description: 'Gửi yêu cầu hồi sinh lại nếu nhân vật đang chết.', apiSupported: true, adminOnly: false },
  { name: 'afk', aliases: ['treo'], category: 'survival', syntax: '!afk [on|off]', description: 'Bật/tắt chế độ AFK an toàn (giữ chỗ, cử động nhẹ chống kick).', apiSupported: true, adminOnly: false },
  { name: 'tunnel', aliases: ['daoham', 'duongham'], category: 'survival', syntax: '!tunnel [bac|nam|dong|tay] [dài]', description: 'Đào hầm thẳng 1x2 theo hướng chỉ định hoặc hướng đang nhìn.', apiSupported: true, adminOnly: false },
  { name: 'pillar', aliases: ['len', 'xaycot'], category: 'survival', syntax: '!pillar [số_block]', description: 'Nhảy lên và đặt block dưới chân để leo cao (mặc định 3, tối đa 16).', apiSupported: true, adminOnly: false },
  { name: 'scan', aliases: ['quet', 'find', 'radar'], category: 'survival', syntax: '!scan <tên_block> [bán_kính]', description: 'Quét vị trí block gần nhất và trả danh sách tọa độ qua API.', apiSupported: true, adminOnly: false },
  { name: 'plant', aliases: ['gieo', 'gieohat'], category: 'survival', syntax: '!plant [loại_hạt|số_lượng]', description: 'Gieo hạt giống/mầm cây lên đất trồng quanh bot.', apiSupported: true, adminOnly: false },
  { name: 'use', aliases: ['bam', 'interact', 'rightclick'], category: 'survival', syntax: '!use [x y z]', description: 'Dùng/nhấp phải vật phẩm trên tay hoặc tương tác block phía trước/tọa độ.', apiSupported: true, adminOnly: false },
  { name: 'attack_mob', aliases: ['danhquai'], category: 'survival', syntax: '!attack_mob [on|off]', description: 'Bật/tắt chế độ tự động đánh quái (enableMobCombat).', apiSupported: true, adminOnly: true },
  { name: 'wander', aliases: ['langthang'], category: 'survival', syntax: '!wander [on|off]', description: 'Bật/tắt chế độ tự đi lang thang (enableWander).', apiSupported: true, adminOnly: true },
  { name: 'bridge', aliases: ['baccau', 'xaycau'], category: 'survival', syntax: '!bridge [số_block]', description: 'Bắc cầu ngắn bằng block xây trong túi về hướng đang nhìn (tối đa 16).', apiSupported: true, adminOnly: false },
  { name: 'digdown', aliases: ['daoxuong'], category: 'survival', syntax: '!digdown [số_block]', description: 'Đào thẳng xuống có kiểm tra an toàn lava/nước/khoảng trống (1–12).', apiSupported: true, adminOnly: false },
  { name: 'torch', aliases: ['duoc', 'camduoc'], category: 'survival', syntax: '!torch', description: 'Đặt một ngọn đuốc từ túi đồ ngay tại vị trí đứng.', apiSupported: true, adminOnly: false },
  { name: 'weather', aliases: ['thoitiet', 'time'], category: 'survival', syntax: '!weather', description: 'Xem thời gian ngày/đêm và thời tiết hiện tại (kèm JSON).', apiSupported: true, adminOnly: false },

  // --- TÚI ĐỒ & GIAO NHẬN (inventory) ---
  { name: 'tui', aliases: ['inv', 'do', 'inventory'], category: 'inventory', syntax: '!tui', description: 'Báo cáo túi đồ qua chat và trả JSON chi tiết (items, armor, ô đã dùng).', apiSupported: true, adminOnly: false },
  { name: 've', aliases: ['tra', 'giao', 'deliver', 'return'], category: 'inventory', syntax: '!ve [tên_người_nhận]', description: 'Dừng đào ngay và mang đồ về giao tận tay người nhận.', apiSupported: true, adminOnly: false },
  { name: 'vutdo', aliases: ['vut', 'drop', 'dump', 'donrac', 'trado', 'xado'], category: 'inventory', syntax: '!vutdo [vật_phẩm|all|tên_người] [số_lượng]', description: 'Vứt đồ dư cho người nhận, hoặc vứt đúng vật phẩm/all tại chỗ.', apiSupported: true, adminOnly: false },
  { name: 'catdo', aliases: ['cattu', 'store', 'chest'], category: 'inventory', syntax: '!catdo [all]', description: 'Tìm rương/thùng gần nhất (24 block) và cất đồ dư (hoặc all).', apiSupported: true, adminOnly: false },
  { name: 'an', aliases: ['eat', 'hoimau', 'heal'], category: 'inventory', syntax: '!an', description: 'Ăn thức ăn hoặc Táo vàng để hồi máu và độ đói ngay.', apiSupported: true, adminOnly: false },
  { name: 'macdo', aliases: ['equip', 'gear'], category: 'inventory', syntax: '!macdo', description: 'Tự động mặc giáp, vũ khí và đồ tay phụ mạnh nhất.', apiSupported: true, adminOnly: false },
  { name: 'totem', aliases: ['tayphu', 'offhand'], category: 'inventory', syntax: '!totem', description: 'Ưu tiên cầm ngay Totem of Undying lên tay phụ.', apiSupported: true, adminOnly: false },
  { name: 'cam', aliases: ['holditem', 'tay', 'equipitem'], category: 'inventory', syntax: '!cam <tên_vật_phẩm>', description: 'Cầm đúng vật phẩm chỉ định trong túi lên tay chính.', apiSupported: true, adminOnly: false },
  { name: 'hotbar', aliases: ['thanhphim'], category: 'inventory', syntax: '!hotbar <1-9>', description: 'Chuyển ô thanh phím tắt (hotbar slot 1 đến 9).', apiSupported: true, adminOnly: false },
  { name: 'give', aliases: ['dua', 'nemp'], category: 'inventory', syntax: '!give <tên_người> <vật_phẩm> [số_lượng]', description: 'Đi tới người chơi (hỗ trợ tên Bedrock dấu .) và ném đúng vật phẩm.', apiSupported: true, adminOnly: false },
  { name: 'take', aliases: ['laydo', 'ruttu'], category: 'inventory', syntax: '!take <vật_phẩm|all> [số_lượng]', description: 'Mở rương/thùng gần nhất và rút vật phẩm vào túi đồ.', apiSupported: true, adminOnly: false },
  { name: 'sort', aliases: ['sapxep', 'gopdo'], category: 'inventory', syntax: '!sort', description: 'Gộp các chồng vật phẩm rời cùng loại trong túi đồ.', apiSupported: true, adminOnly: false },
  { name: 'swap', aliases: ['doitay', 'swapoffhand'], category: 'inventory', syntax: '!swap', description: 'Đổi chỗ vật phẩm giữa tay chính và tay phụ.', apiSupported: true, adminOnly: false },
  { name: 'armor', aliases: ['giap', 'giapmac'], category: 'inventory', syntax: '!armor', description: 'Xem chi tiết giáp đang mặc (mũ, áo, quần, giày, tay phụ) kèm JSON.', apiSupported: true, adminOnly: false },
  { name: 'count', aliases: ['dem', 'soluong'], category: 'inventory', syntax: '!count <tên_vật_phẩm>', description: 'Đếm chính xác tổng số lượng một vật phẩm trong túi đồ.', apiSupported: true, adminOnly: false },
  { name: 'open', aliases: ['moruong', 'peek'], category: 'inventory', syntax: '!open', description: 'Mở xem danh sách vật phẩm trong rương/thùng gần nhất (kèm JSON).', apiSupported: true, adminOnly: false },
  { name: 'trash', aliases: ['xoarac', 'tossgarbage'], category: 'inventory', syntax: '!trash [tên_vật_phẩm]', description: 'Vứt bớt đồ rác phổ biến (hoặc đúng vật phẩm chỉ định) tại chỗ.', apiSupported: true, adminOnly: false },

  // --- CHIẾN ĐẤU & HỖ TRỢ (combat) ---
  { name: 'pvp', aliases: [], category: 'combat', syntax: '!pvp [on|off|<tên>]', description: 'Bật/tắt chế độ PvP phản công hoặc khóa mục tiêu tấn công.', apiSupported: true, adminOnly: true },
  { name: 'danh', aliases: ['attack', 'tancong'], category: 'combat', syntax: '!danh <tên_người_chơi>', description: 'Tấn công toàn lực một người chơi chỉ định.', apiSupported: true, adminOnly: true },
  { name: 'kieupvp', aliases: ['pvpstyle', 'style'], category: 'combat', syntax: '!kieupvp <full|kiem|crystal|cung|thu>', description: 'Đổi phong cách chiến đấu PvP.', apiSupported: true, adminOnly: true },
  { name: 'hove', aliases: ['baove', 'guard', 'bodyguard'], category: 'combat', syntax: '!hove [on|off|<tên>]', description: 'Chế độ hộ vệ: theo sát và tự đánh kẻ thù đụng tới chủ.', apiSupported: true, adminOnly: false },
  { name: 'assist', aliases: ['hotro', 'phu', 'giup'], category: 'combat', syntax: '!assist [tên|off]', description: 'Hỗ trợ đánh chung mục tiêu gần đồng minh/chủ (không đánh nhầm chủ).', apiSupported: true, adminOnly: false },
  { name: 'retreat', aliases: ['lui', 'rut', 'flee'], category: 'combat', syntax: '!retreat [số_block]', description: 'Rút lui khẩn cấp về hướng nhà hoặc ra xa kẻ thù.', apiSupported: true, adminOnly: false },
  { name: 'shield', aliases: ['khien'], category: 'combat', syntax: '!shield [on|off]', description: 'Bật/tắt giơ khiên đỡ đòn (tự trang bị khiên nếu có).', apiSupported: true, adminOnly: false },
  { name: 'target', aliases: ['muctieu', 'locktarget'], category: 'combat', syntax: '!target [player|mob]', description: 'Tìm mục tiêu gần nhất và trả tọa độ/khoảng cách/loại (kèm JSON).', apiSupported: true, adminOnly: false },
  { name: 'bow', aliases: ['bancung', 'shoot'], category: 'combat', syntax: '!bow [tên_người_chơi]', description: 'Ngắm bắn cung vào quái gần nhất (hoặc người chơi nếu admin).', apiSupported: true, adminOnly: false },

  // --- ĐIỀU KHIỂN, GIAO TIẾP & HỆ THỐNG (system) ---
  { name: 'dung', aliases: ['stop', 'dungyen', 'hold', 'stay', 'huy', 'cancel', 'clear_task', 'cleartask'], category: 'system', syntax: '!dung', description: 'Hủy tác vụ hiện tại và đứng yên tại chỗ (nhặt đồ dễ).', apiSupported: true, adminOnly: false },
  { name: 'tiep', aliases: ['tieptuc', 'resume', 'chay', 'free', 'tudo'], category: 'system', syntax: '!tiep', description: 'Tắt đứng yên/AFK, cho bot đi lại tự do.', apiSupported: true, adminOnly: false },
  { name: 'chat', aliases: ['noi', 'say'], category: 'system', syntax: '!chat <nội_dung_hoặc_/lệnh>', description: 'Bot gửi tin nhắn chat hoặc chạy lệnh server (/tpa, /spawn, /home...).', apiSupported: true, adminOnly: true },
  { name: 'trangthai', aliases: ['status', 'info'], category: 'system', syntax: '!trangthai', description: 'Báo cáo HP, Totem, PvP, tọa độ và tác vụ hiện tại.', apiSupported: true, adminOnly: false },
  { name: 'ping', aliases: ['ketnoi', 'connect'], category: 'system', syntax: '!ping', description: 'Kiểm tra kết nối và độ trễ ping của bot.', apiSupported: true, adminOnly: false },
  { name: 'hud', aliases: ['dongbo', 'sync'], category: 'system', syntax: '!hud', description: 'Xuất chuỗi đồng bộ HUD gọn cho Mod/Plugin.', apiSupported: true, adminOnly: false },
  { name: 'caidat', aliases: ['config', 'setting', 'settings'], category: 'system', syntax: '!caidat [mục] [on|off]', description: 'Xem hoặc bật/tắt cài đặt (langthang, danhquai, ruongspawn, 6 kỹ năng PvP).', apiSupported: true, adminOnly: true },
  { name: 'themchu', aliases: ['addowner'], category: 'system', syntax: '!themchu <tên>', description: 'Thêm chủ bot (chấp nhận cả tên Bedrock có dấu .).', apiSupported: true, adminOnly: true },
  { name: 'xoachu', aliases: ['delowner', 'removeowner'], category: 'system', syntax: '!xoachu <tên>', description: 'Xóa chủ bot khỏi danh sách được phép ra lệnh.', apiSupported: true, adminOnly: true },
  { name: 'thoat', aliases: ['quit', 'tatbot', 'disconnect'], category: 'system', syntax: '!thoat', description: 'Ngắt kết nối bot an toàn.', apiSupported: true, adminOnly: true },
  { name: 'auth', aliases: [], category: 'system', syntax: '!auth TouchSMP [version]', description: 'Nhận diện Mod/Plugin qua tin nhắn riêng (/msg).', apiSupported: true, adminOnly: false },
  { name: 'players', aliases: ['nguoichoi', 'online', 'list'], category: 'system', syntax: '!players', description: 'Liệt kê người chơi đang online quanh/trên server (kèm JSON).', apiSupported: true, adminOnly: false },
  { name: 'msg', aliases: ['pm', 'whisper', 'nhan'], category: 'system', syntax: '!msg <tên_người> <nội_dung>', description: 'Gửi tin nhắn riêng (/msg) tới người chơi (hỗ trợ Bedrock .).', apiSupported: true, adminOnly: true },
  { name: 'server', aliases: ['lenhserver', 'cmdserver', 'raw'], category: 'system', syntax: '!server </lệnh_server>', description: 'Chạy trực tiếp lệnh slash trên server (chỉ admin/chủ).', apiSupported: true, adminOnly: true },
  { name: 'health', aliases: ['mau', 'vitals'], category: 'system', syntax: '!health', description: 'Xem nhanh máu, độ đói, oxy, cấp kinh nghiệm (kèm JSON).', apiSupported: true, adminOnly: false },
  { name: 'near', aliases: ['ganday', 'entities'], category: 'system', syntax: '!near [bán_kính]', description: 'Quét người chơi, quái và vật phẩm rơi quanh bot (kèm JSON).', apiSupported: true, adminOnly: false },
  { name: 'help', aliases: ['hap', 'trogiup', 'huongdan', 'lenh', 'menu', 'cmd', 'commands'], category: 'system', syntax: '!help [nhóm]', description: 'Xem toàn bộ danh sách lệnh theo nhóm.', apiSupported: true, adminOnly: false },
];

const KNOWN_COMMAND_VERBS = new Set();
for (const entry of COMMAND_REGISTRY) {
  KNOWN_COMMAND_VERBS.add(entry.name);
  for (const al of entry.aliases) {
    KNOWN_COMMAND_VERBS.add(al);
  }
}

const COMMAND_HELP_CATALOG = [
  {
    key: 'move',
    adminOnly: false,
    line: '[Lệnh 1/5] Di chuyển: !di | !goto | !den | !follow | !sethome | !home | !waypoint | !patrol | !unstuck | !pos | !look | !yaw | !circle | !back | !sprint | !swim | !dodge | !spawn | !tpa | !tpaccept',
  },
  {
    key: 'survival',
    adminOnly: false,
    line: '[Lệnh 2/5] Farm & Đào: !dao | !chop | !farm | !tunnel | !digdown | !bridge | !pillar | !torch | !scan | !plant | !use | !hunt | !fish | !pickup | !smelt | !craft | !sleep | !weather | !respawn | !afk',
  },
  {
    key: 'items',
    adminOnly: false,
    line: '[Lệnh 3/5] Túi & Đồ: !tui | !armor | !count | !open | !trash | !ve | !vutdo | !catdo | !take | !give | !cam | !hotbar | !sort | !swap | !an | !macdo | !totem',
  },
  {
    key: 'core',
    adminOnly: false,
    line: '[Lệnh 4/5] Điều khiển: !dung | !tiep | !hove | !assist | !retreat | !shield | !target | !bow | !players | !near | !health | !ping | !hud | !trangthai | !help',
  },
  {
    key: 'pvp',
    adminOnly: true,
    line: '[Lệnh 5/5] PvP & Quản trị: !chat | !msg | !server | !warp | !attack_mob | !wander | !pvp | !danh | !kieupvp | !caidat | !themchu | !xoachu | !thoat',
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
  const initialTrimmed = String(rawInput || '').replace(/[\r\n\0-\x1f\x7f]/g, ' ').trim();
  if (!initialTrimmed || initialTrimmed.length > 256) {
    return { ok: false, error: 'Lệnh trống hoặc quá dài (tối đa 256 ký tự).' };
  }

  const directed = parseDirectedCommand(initialTrimmed);
  const targetSelector = directed.selector;
  const trimmed = directed.hasPrefix ? directed.command : initialTrimmed;
  if (directed.hasPrefix && !trimmed) {
    return { ok: false, error: `Thiếu lệnh sau "${targetSelector ? `@${targetSelector}` : '@'}".` };
  }

  if (targetSelector && context.botName) {
    const selMatch = matchesInstanceOrBot(targetSelector, {
      instanceId: context.instanceId || '',
      botName: context.botName,
    });
    if (!selMatch.ok) {
      return context.fromChat
        ? { ok: false, ignore: true }
        : { ok: false, wrongBot: true, targetSelector, error: selMatch.reason };
    }
  }

  // Nếu từ chat Minecraft thì bắt buộc có dấu ! ở đầu để không bắt nhầm hội thoại bình thường
  if (context.fromChat && !trimmed.startsWith('!')) {
    return { ok: false, ignore: true };
  }

  const withSelector = (res) => (targetSelector && res && res.ok ? { ...res, targetSelector } : res);

  // Cho phép gửi thẳng lệnh chat / slash command thông qua !chat <nội_dung> (giữ nguyên khoảng trắng & dấu "/" đầu)
  const rawChatMatch = trimmed.match(/^[!/]?(?:chat|noi|say)(?:\s+([\s\S]*))?$/i);
  if (rawChatMatch && /^!?(?:chat|noi|say)(?:\s|$)/i.test(trimmed)) {
    const text = String(rawChatMatch[1] || '').trim();
    if (!text) {
      return { ok: false, error: 'Thiếu nội dung chat. Dùng: !chat <nội_dung> hoặc !chat /tpa <tên>' };
    }
    return { ok: true, action: 'raw_chat', text: text.slice(0, 256) };
  }

  // Gửi tin nhắn riêng (!msg <tên_người_chơi> <nội_dung>) — hỗ trợ tên Bedrock có dấu chấm
  const rawMsgMatch = trimmed.match(/^[!/]?(?:msg|pm|whisper|nhan)(?:\s+(\S+)(?:\s+([\s\S]*))?)?$/i);
  if (rawMsgMatch && /^[!/]?(?:msg|pm|whisper|nhan)(?:\s|$)/i.test(trimmed)) {
    const targetPlayer = sanitizePlayerNameToken(rawMsgMatch[1] || '');
    const text = String(rawMsgMatch[2] || '').trim();
    if (!targetPlayer || !text) {
      return { ok: false, error: 'Cú pháp: !msg <tên_người_chơi> <nội_dung>' };
    }
    return { ok: true, action: 'msg', targetPlayer, text: text.slice(0, 200) };
  }

  // Chạy trực tiếp lệnh slash server (!server </lệnh>)
  const rawServerMatch = trimmed.match(/^[!/]?(?:server|lenhserver|cmdserver|raw)(?:\s+([\s\S]*))?$/i);
  if (rawServerMatch && /^[!/]?(?:server|lenhserver|cmdserver|raw)(?:\s|$)/i.test(trimmed)) {
    const rawCmd = String(rawServerMatch[1] || '').trim();
    if (!rawCmd) {
      return { ok: false, error: 'Cú pháp: !server /<lệnh_server> (ví dụ: !server /spawn)' };
    }
    const normalized = rawCmd.startsWith('/') ? rawCmd : `/${rawCmd}`;
    return { ok: true, action: 'server_cmd', command: normalized.slice(0, 220) };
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
    verb === 'cancel' ||
    verb === 'clear_task' ||
    verb === 'cleartask'
  ) {
    return withSelector({ ok: true, action: 'stop' });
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

  // 2c. Vứt đồ: !vutdo [vật_phẩm|all|tên_người] [số_lượng]
  if (
    verb === 'vutdo' ||
    verb === 'vut' ||
    verb === 'drop' ||
    verb === 'dump' ||
    verb === 'donrac' ||
    verb === 'trado' ||
    verb === 'xado'
  ) {
    if (tokens.length === 1) {
      return { ok: true, action: 'dump_unused', targetPlayer: null };
    }
    const arg1Raw = String(tokens[1]).trim();
    const arg1Norm = stripDiacriticsLower(arg1Raw);
    if (arg1Norm === 'all' || arg1Norm === 'tatca') {
      return { ok: true, action: 'drop_specific', itemName: 'all', count: null };
    }
    if (tokens.length >= 3) {
      const normalizedItem = normalizeBlockId(arg1Raw);
      const parsedCount = parseIntStrict(tokens[2], 1, 2304);
      if (!BLOCK_NAME_REGEX.test(normalizedItem) || parsedCount === null) {
        return {
          ok: false,
          error: 'Cú pháp: !vutdo [vật_phẩm|all|tên_người] [số_lượng (1..2304)].',
        };
      }
      return { ok: true, action: 'drop_specific', itemName: normalizedItem, count: parsedCount };
    }
    if (arg1Raw.startsWith('minecraft:')) {
      const normalizedItem = normalizeBlockId(arg1Raw);
      if (!BLOCK_NAME_REGEX.test(normalizedItem)) {
        return { ok: false, error: `Tên vật phẩm "${arg1Raw}" không hợp lệ.` };
      }
      return { ok: true, action: 'drop_specific', itemName: normalizedItem, count: null };
    }
    if (!PLAYER_NAME_REGEX.test(arg1Raw) && !BLOCK_NAME_REGEX.test(normalizeBlockId(arg1Raw))) {
      return { ok: false, error: 'Tên người nhận hoặc vật phẩm không hợp lệ.' };
    }
    return {
      ok: true,
      action: 'dump_unused',
      targetPlayer: arg1Raw,
      maybeItemName: normalizeBlockId(arg1Raw),
    };
  }

  // 2d. Cất đồ dư/không dùng vào rương gần nhất (!catdo [all], !cattu, !store, !chest)
  if (verb === 'catdo' || verb === 'cattu' || verb === 'store' || verb === 'chest') {
    const arg1Norm = tokens[1] ? stripDiacriticsLower(tokens[1]) : '';
    const storeAll = arg1Norm === 'all' || arg1Norm === 'tatca';
    return {
      ok: true,
      action: 'store_chest',
      storeAll,
    };
  }

  // 3. Dừng đào & về giao đồ
  if (verb === 've' || verb === 'tra' || verb === 'giao' || verb === 'deliver' || verb === 'return') {
    const targetPlayer = tokens[1] ? String(tokens[1]).trim() : '';
    if (targetPlayer && !PLAYER_NAME_REGEX.test(targetPlayer)) {
      return { ok: false, error: 'Tên người nhận đồ không hợp lệ (chỉ gồm chữ, số, dấu gạch dưới hoặc dấu . đầu).' };
    }
    return {
      ok: true,
      action: 'deliver',
      targetPlayer: targetPlayer || null,
    };
  }

  // 4. Đi về phía người chơi (!den [ten], !come [ten], !vephia [ten])
  if (verb === 'den' || verb === 'come' || verb === 'vephia') {
    const targetPlayer = tokens[1] ? String(tokens[1]).trim() : '';
    if (targetPlayer && !PLAYER_NAME_REGEX.test(targetPlayer)) {
      return { ok: false, error: 'Tên người chơi không hợp lệ (3–16 ký tự chữ, số, _ hoặc dấu . đầu).' };
    }
    return {
      ok: true,
      action: 'come',
      targetPlayer: targetPlayer || null,
    };
  }

  // 4a. Theo sát người chơi liên tục (!follow [tên|off])
  if (verb === 'follow' || verb === 'theotoi' || verb === 'bamduoi') {
    const arg1 = tokens[1] ? String(tokens[1]).trim() : '';
    const arg1Norm = stripDiacriticsLower(arg1);
    if (arg1Norm === 'off' || arg1Norm === 'tat' || arg1Norm === 'stop' || arg1Norm === 'dung') {
      return { ok: true, action: 'follow', mode: 'off', targetPlayer: null };
    }
    if (arg1 && !PLAYER_NAME_REGEX.test(arg1)) {
      return { ok: false, error: 'Tên người chơi cần theo sát không hợp lệ.' };
    }
    return { ok: true, action: 'follow', mode: 'on', targetPlayer: arg1 || null };
  }

  // 4a2. Đặt nhà & về nhà (!sethome, !home [tên_home])
  if (verb === 'sethome' || verb === 'datnha' || verb === 'luunha') {
    return { ok: true, action: 'sethome' };
  }
  if (verb === 'home' || verb === 'nha' || verb === 'venha') {
    const serverHomeName = tokens[1] ? String(tokens[1]).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 24) : '';
    return { ok: true, action: 'home', serverHomeName: serverHomeName || null };
  }

  // 4a3. Tuần tra & gỡ kẹt (!patrol [bán_kính|off], !unstuck)
  if (verb === 'patrol' || verb === 'tuantra' || verb === 'tuan') {
    if (tokens[1]) {
      const arg1Norm = stripDiacriticsLower(tokens[1]);
      if (arg1Norm === 'off' || arg1Norm === 'tat' || arg1Norm === 'stop' || arg1Norm === 'dung') {
        return { ok: true, action: 'patrol', mode: 'off', radius: 12 };
      }
      const r = parseIntStrict(tokens[1], 4, 48);
      if (r === null) {
        return { ok: false, error: 'Bán kính tuần tra phải từ 4 đến 48 block (hoặc off để tắt).' };
      }
      return { ok: true, action: 'patrol', mode: 'on', radius: r };
    }
    return { ok: true, action: 'patrol', mode: 'on', radius: 12 };
  }
  if (verb === 'unstuck' || verb === 'goket' || verb === 'thoatket') {
    return { ok: true, action: 'unstuck' };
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

  // 4c. Lệnh PvP (CHỈ QUẢN TRỊ VIÊN): !pvp [on|off|team <ds>|ffa <ds>|<ten>], !danh <ten>, !attack <ten>
  if (verb === 'pvp') {
    if (tokens.length === 1) {
      return withSelector({ ok: true, action: 'pvp_toggle' });
    }
    const arg1Norm = stripDiacriticsLower(tokens[1]);
    if (arg1Norm === 'on' || arg1Norm === 'bat' || arg1Norm === 'mo' || arg1Norm === 'enable' || arg1Norm === '1') {
      return withSelector({ ok: true, action: 'pvp_mode', enabled: true });
    }
    if (arg1Norm === 'off' || arg1Norm === 'tat' || arg1Norm === 'dung' || arg1Norm === 'disable' || arg1Norm === '0') {
      return withSelector({ ok: true, action: 'pvp_mode', enabled: false });
    }
    if (arg1Norm === 'team' || arg1Norm === 'nhom' || arg1Norm === 'doi') {
      const rest = tokens.slice(2).join(' ');
      const parsedList = parsePlayerTargetList(rest, 16);
      if (parsedList.valid.length === 0) {
        return {
          ok: false,
          error: 'Cú pháp: !pvp team <tên1,tên2,...> (ít nhất 1 mục tiêu hợp lệ 3–16 ký tự).',
        };
      }
      return withSelector({
        ok: true,
        action: 'pvp_team',
        mode: 'team',
        targets: parsedList.valid,
        invalidTargets: parsedList.invalid,
      });
    }
    if (arg1Norm === 'ffa' || arg1Norm === 'loanchien') {
      const rest = tokens.slice(2).join(' ');
      const parsedList = parsePlayerTargetList(rest, 16);
      if (parsedList.valid.length === 0) {
        return {
          ok: false,
          error: 'Cú pháp: !pvp ffa <bot1,bot2,...> (ít nhất 1 tên hợp lệ 3–16 ký tự).',
        };
      }
      return withSelector({
        ok: true,
        action: 'pvp_ffa',
        mode: 'ffa',
        targets: parsedList.valid,
        invalidTargets: parsedList.invalid,
      });
    }
    if (PLAYER_NAME_REGEX.test(tokens[1])) {
      return withSelector({ ok: true, action: 'pvp_attack', targetPlayer: tokens[1] });
    }
    return {
      ok: false,
      error: 'Cú pháp PvP: !pvp [on|off|team <ds>|ffa <ds>|<tên>] hoặc !danh <tên_người_chơi>.',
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

  // 4d. Chọn kiểu đánh PvP, hỗ trợ, rút lui & tiện ích (!kieupvp, !tui, !an/!heal, !macdo, !totem, !assist, !retreat, !ngoi, !nhay)
  if (verb === 'kieupvp' || verb === 'pvpstyle' || verb === 'style') {
    const styleArg = tokens[1] ? stripDiacriticsLower(tokens[1]) : null;
    return { ok: true, action: 'pvp_style', styleName: styleArg };
  }
  if (verb === 'tui' || verb === 'inv' || verb === 'do' || verb === 'inventory') {
    return { ok: true, action: 'inventory_summary' };
  }
  if (verb === 'an' || verb === 'eat' || verb === 'hoimau' || verb === 'heal') {
    return { ok: true, action: 'force_eat' };
  }
  if (verb === 'macdo' || verb === 'equip' || verb === 'gear') {
    return { ok: true, action: 'force_equip' };
  }
  if (verb === 'totem' || verb === 'tayphu' || verb === 'offhand') {
    return { ok: true, action: 'equip_totem' };
  }
  if (verb === 'assist' || verb === 'hotro' || verb === 'phu' || verb === 'giup') {
    const arg1 = tokens[1] ? String(tokens[1]).trim() : '';
    const arg1Norm = stripDiacriticsLower(arg1);
    if (arg1Norm === 'off' || arg1Norm === 'tat' || arg1Norm === 'stop' || arg1Norm === 'dung') {
      return { ok: true, action: 'assist', mode: 'off', targetPlayer: null };
    }
    if (arg1 && !PLAYER_NAME_REGEX.test(arg1)) {
      return { ok: false, error: 'Tên đồng minh cần hỗ trợ không hợp lệ.' };
    }
    return { ok: true, action: 'assist', mode: 'on', targetPlayer: arg1 || null };
  }
  if (verb === 'retreat' || verb === 'lui' || verb === 'rut' || verb === 'flee') {
    let dist = 18;
    if (tokens[1] !== undefined) {
      const parsedDist = parseIntStrict(tokens[1], 6, 80);
      if (parsedDist === null) {
        return { ok: false, error: 'Khoảng cách rút lui phải từ 6 đến 80 block.' };
      }
      dist = parsedDist;
    }
    return { ok: true, action: 'retreat', distance: dist };
  }
  if (verb === 'ngoi' || verb === 'crouch') {
    return { ok: true, action: 'toggle_sneak' };
  }
  if (verb === 'nhay' || verb === 'jump') {
    return { ok: true, action: 'quick_jump' };
  }

  // 4e. Nhóm farm & sinh tồn mở rộng (!chop, !hunt, !fish, !pickup, !smelt, !craft, !sleep, !respawn, !afk)
  if (verb === 'chop' || verb === 'chatgo' || verb === 'dongcay' || verb === 'tree') {
    let woodName = null;
    let count = null;
    if (tokens[1] !== undefined) {
      const asInt = parseIntStrict(tokens[1], 1, 256);
      if (asInt !== null) {
        count = asInt;
      } else {
        const cleaned = normalizeBlockId(tokens[1]);
        if (!BLOCK_NAME_REGEX.test(cleaned)) {
          return { ok: false, error: 'Loại gỗ không hợp lệ (ví dụ: oak_log, spruce_log, birch_log).' };
        }
        woodName = cleaned;
        if (tokens[2] !== undefined) {
          const parsedCount = parseIntStrict(tokens[2], 1, 256);
          if (parsedCount === null) {
            return { ok: false, error: 'Số lượng cần chặt phải từ 1 đến 256.' };
          }
          count = parsedCount;
        }
      }
    }
    return { ok: true, action: 'chop', blockName: woodName, targetCount: count };
  }
  if (verb === 'hunt' || verb === 'san' || verb === 'sanquai' || verb === 'killmob') {
    const arg1 = tokens[1] ? stripDiacriticsLower(tokens[1]) : 'hostile';
    if (arg1 === 'off' || arg1 === 'tat' || arg1 === 'stop' || arg1 === 'dung') {
      return { ok: true, action: 'hunt', mode: 'off', mobType: null };
    }
    const mobName = normalizeBlockId(arg1);
    if (!BLOCK_NAME_REGEX.test(mobName)) {
      return { ok: false, error: 'Tên mob không hợp lệ (ví dụ: zombie, skeleton, cow, pig, hostile).' };
    }
    return { ok: true, action: 'hunt', mode: 'on', mobType: mobName };
  }
  if (verb === 'fish' || verb === 'cau' || verb === 'cauca') {
    const arg1Norm = tokens[1] ? stripDiacriticsLower(tokens[1]) : '';
    if (arg1Norm === 'off' || arg1Norm === 'tat' || arg1Norm === 'stop' || arg1Norm === 'dung') {
      return { ok: true, action: 'fish', mode: 'off' };
    }
    return { ok: true, action: 'fish', mode: 'on' };
  }
  if (verb === 'pickup' || verb === 'nhat' || verb === 'nhatdo' || verb === 'collect') {
    let radius = 16;
    if (tokens[1] !== undefined) {
      const parsedR = parseIntStrict(tokens[1], 3, 32);
      if (parsedR === null) {
        return { ok: false, error: 'Bán kính nhặt đồ phải từ 3 đến 32 block.' };
      }
      radius = parsedR;
    }
    return { ok: true, action: 'pickup', radius };
  }
  if (verb === 'smelt' || verb === 'nung' || verb === 'nuong') {
    if (tokens.length < 2) {
      return { ok: false, error: 'Thiếu vật phẩm cần nung. Ví dụ: !smelt raw_iron 8' };
    }
    const itemName = normalizeBlockId(tokens[1]);
    if (!BLOCK_NAME_REGEX.test(itemName)) {
      return { ok: false, error: `Tên vật phẩm "${tokens[1]}" không hợp lệ.` };
    }
    let count = null;
    if (tokens[2] !== undefined) {
      const parsedCount = parseIntStrict(tokens[2], 1, 64);
      if (parsedCount === null) {
        return { ok: false, error: 'Số lượng nung phải từ 1 đến 64.' };
      }
      count = parsedCount;
    }
    return { ok: true, action: 'smelt', itemName, count };
  }
  if (verb === 'craft' || verb === 'chetao' || verb === 'che') {
    if (tokens.length < 2) {
      return { ok: false, error: 'Thiếu vật phẩm cần chế tạo. Ví dụ: !craft torch 4 hoặc !craft crafting_table' };
    }
    const itemName = normalizeBlockId(tokens[1]);
    if (!BLOCK_NAME_REGEX.test(itemName)) {
      return { ok: false, error: `Tên vật phẩm "${tokens[1]}" không hợp lệ.` };
    }
    let count = 1;
    if (tokens[2] !== undefined) {
      const parsedCount = parseIntStrict(tokens[2], 1, 64);
      if (parsedCount === null) {
        return { ok: false, error: 'Số lượng chế tạo phải từ 1 đến 64.' };
      }
      count = parsedCount;
    }
    return { ok: true, action: 'craft', itemName, count };
  }
  if (verb === 'sleep' || verb === 'ngu' || verb === 'bed') {
    return { ok: true, action: 'sleep' };
  }
  if (verb === 'respawn' || verb === 'hoisinh') {
    return { ok: true, action: 'respawn' };
  }
  if (verb === 'afk' || verb === 'treo') {
    const arg1Norm = tokens[1] ? stripDiacriticsLower(tokens[1]) : 'toggle';
    if (arg1Norm === 'on' || arg1Norm === 'bat' || arg1Norm === '1') {
      return { ok: true, action: 'afk', mode: 'on' };
    }
    if (arg1Norm === 'off' || arg1Norm === 'tat' || arg1Norm === '0' || arg1Norm === 'stop' || arg1Norm === 'dung') {
      return { ok: true, action: 'afk', mode: 'off' };
    }
    return { ok: true, action: 'afk', mode: 'toggle' };
  }

  // 4f. Nhóm lệnh đợt 2: Di chuyển, đào, farm, túi đồ, khiên, người chơi
  if (verb === 'pos' || verb === 'toadohientai' || verb === 'loc' || verb === 'where') {
    return { ok: true, action: 'pos' };
  }
  if (verb === 'players' || verb === 'nguoichoi' || verb === 'online' || verb === 'list') {
    return { ok: true, action: 'players' };
  }
  if (verb === 'back' || verb === 'quaylai' || verb === 'prevpos') {
    return { ok: true, action: 'back' };
  }
  if (verb === 'spawn' || verb === 'vespawn') {
    return { ok: true, action: 'spawn' };
  }
  if (verb === 'warp' || verb === 'dichchuyen') {
    const warpName = String(tokens[1] || '').trim().toLowerCase();
    if (!warpName || !/^[a-z0-9_\-]{1,32}$/.test(warpName)) {
      return { ok: false, error: 'Cú pháp: !warp <tên_warp> (chữ, số, _ hoặc -).' };
    }
    return { ok: true, action: 'warp', warpName };
  }
  if (verb === 'sprint' || verb === 'chaynhanh') {
    const arg = tokens[1] ? stripDiacriticsLower(tokens[1]) : 'toggle';
    if (arg === 'on' || arg === 'bat' || arg === '1') return { ok: true, action: 'sprint', mode: 'on' };
    if (arg === 'off' || arg === 'tat' || arg === '0') return { ok: true, action: 'sprint', mode: 'off' };
    return { ok: true, action: 'sprint', mode: 'toggle' };
  }
  if (verb === 'shield' || verb === 'khien') {
    const arg = tokens[1] ? stripDiacriticsLower(tokens[1]) : 'toggle';
    if (arg === 'on' || arg === 'bat' || arg === '1') return { ok: true, action: 'shield', mode: 'on' };
    if (arg === 'off' || arg === 'tat' || arg === '0' || arg === 'stop') return { ok: true, action: 'shield', mode: 'off' };
    return { ok: true, action: 'shield', mode: 'toggle' };
  }
  if (verb === 'sort' || verb === 'sapxep' || verb === 'gopdo') {
    return { ok: true, action: 'sort' };
  }
  if (verb === 'swap' || verb === 'doitay' || verb === 'swapoffhand') {
    return { ok: true, action: 'swap' };
  }
  if (verb === 'hotbar' || verb === 'thanhphim') {
    const slot = parseIntStrict(tokens[1], 1, 9);
    if (slot === null) {
      return { ok: false, error: 'Cú pháp: !hotbar <1-9>.' };
    }
    return { ok: true, action: 'hotbar', slot };
  }
  if (verb === 'cam' || verb === 'holditem' || verb === 'tay' || verb === 'equipitem') {
    const rawItem = normalizeBlockId(tokens[1] || '');
    if (!rawItem || !/^[a-z0-9_]{2,48}$/.test(rawItem)) {
      return { ok: false, error: 'Cú pháp: !cam <tên_vật_phẩm>.' };
    }
    return { ok: true, action: 'hold_item', itemName: rawItem };
  }
  if (verb === 'look' || verb === 'nhin' || verb === 'face') {
    if (!tokens[1]) {
      return { ok: false, error: 'Cú pháp: !look <bac|nam|dong|tay|tên_người|x y z>.' };
    }
    if (tokens.length >= 4) {
      const x = parseIntStrict(tokens[1], -30000000, 30000000);
      const y = parseIntStrict(tokens[2], -64, 320);
      const z = parseIntStrict(tokens[3], -30000000, 30000000);
      if (x !== null && y !== null && z !== null) {
        return { ok: true, action: 'look', mode: 'coords', x, y, z };
      }
    }
    const dirNorm = stripDiacriticsLower(tokens[1]);
    if (DIRECTION_MAP[dirNorm]) {
      return { ok: true, action: 'look', mode: 'direction', dir: DIRECTION_MAP[dirNorm] };
    }
    const targetPlayer = sanitizePlayerNameToken(tokens[1]);
    if (!targetPlayer) {
      return { ok: false, error: 'Hướng hoặc tên người chơi không hợp lệ.' };
    }
    return { ok: true, action: 'look', mode: 'player', targetPlayer };
  }
  if (verb === 'circle' || verb === 'quayvong' || verb === 'orbit') {
    if (!tokens[1]) {
      return { ok: true, action: 'circle', mode: 'on', targetPlayer: null, radius: 5 };
    }
    const arg1Norm = stripDiacriticsLower(tokens[1]);
    if (arg1Norm === 'off' || arg1Norm === 'tat' || arg1Norm === 'stop' || arg1Norm === 'dung') {
      return { ok: true, action: 'circle', mode: 'off' };
    }
    const maybeRadius = parseIntStrict(tokens[1], 2, 16);
    if (maybeRadius !== null) {
      return { ok: true, action: 'circle', mode: 'on', targetPlayer: null, radius: maybeRadius };
    }
    const targetPlayer = sanitizePlayerNameToken(tokens[1]);
    const radius = tokens[2] !== undefined ? (parseIntStrict(tokens[2], 2, 16) ?? 5) : 5;
    if (!targetPlayer) {
      return { ok: false, error: 'Cú pháp: !circle [tên_người|bán_kính|off].' };
    }
    return { ok: true, action: 'circle', mode: 'on', targetPlayer, radius };
  }
  if (verb === 'tunnel' || verb === 'daoham' || verb === 'duongham') {
    let dir = null;
    let length = 8;
    if (tokens[1]) {
      const maybeLen = parseIntStrict(tokens[1], 1, 64);
      if (maybeLen !== null) {
        length = maybeLen;
      } else {
        const dirKey = stripDiacriticsLower(tokens[1]);
        if (!DIRECTION_MAP[dirKey]) {
          return { ok: false, error: 'Cú pháp: !tunnel [bac|nam|dong|tay] [số_block 1-64].' };
        }
        dir = DIRECTION_MAP[dirKey];
        if (tokens[2] !== undefined) {
          const parsedLen = parseIntStrict(tokens[2], 1, 64);
          if (parsedLen === null) {
            return { ok: false, error: 'Chiều dài hầm phải từ 1 đến 64 block.' };
          }
          length = parsedLen;
        }
      }
    }
    return { ok: true, action: 'tunnel', dir, length };
  }
  if (verb === 'pillar' || verb === 'len' || verb === 'xaycot') {
    const height = tokens[1] !== undefined ? parseIntStrict(tokens[1], 1, 16) : 3;
    if (height === null) {
      return { ok: false, error: 'Số block xây cột phải từ 1 đến 16.' };
    }
    return { ok: true, action: 'pillar', height };
  }
  if (verb === 'scan' || verb === 'quet' || verb === 'find' || verb === 'radar') {
    if (!tokens[1]) {
      return { ok: false, error: 'Cú pháp: !scan <tên_block> [bán_kính 4-48].' };
    }
    const blockName = normalizeBlockId(tokens[1]);
    if (!blockName || !/^[a-z0-9_]{2,48}$/.test(blockName)) {
      return { ok: false, error: `Tên block "${tokens[1]}" không hợp lệ.` };
    }
    const radius = tokens[2] !== undefined ? parseIntStrict(tokens[2], 4, 48) : 32;
    if (radius === null) {
      return { ok: false, error: 'Bán kính quét phải từ 4 đến 48 block.' };
    }
    return { ok: true, action: 'scan', blockName, radius };
  }
  if (verb === 'plant' || verb === 'gieo' || verb === 'gieohat') {
    let seedName = null;
    let count = 12;
    if (tokens[1]) {
      const maybeCount = parseIntStrict(tokens[1], 1, 64);
      if (maybeCount !== null) {
        count = maybeCount;
      } else {
        seedName = normalizeBlockId(tokens[1]);
        if (!seedName || !/^[a-z0-9_]{2,48}$/.test(seedName)) {
          return { ok: false, error: `Tên hạt giống "${tokens[1]}" không hợp lệ.` };
        }
        if (tokens[2] !== undefined) {
          const parsedCount = parseIntStrict(tokens[2], 1, 64);
          if (parsedCount === null) {
            return { ok: false, error: 'Số lượng gieo phải từ 1 đến 64.' };
          }
          count = parsedCount;
        }
      }
    }
    return { ok: true, action: 'plant', seedName, count };
  }
  if (verb === 'use' || verb === 'bam' || verb === 'interact' || verb === 'rightclick') {
    if (tokens.length >= 4) {
      const x = parseIntStrict(tokens[1], -30000000, 30000000);
      const y = parseIntStrict(tokens[2], -64, 320);
      const z = parseIntStrict(tokens[3], -30000000, 30000000);
      if (x === null || y === null || z === null) {
        return { ok: false, error: 'Tọa độ không hợp lệ. Cú pháp: !use [x y z].' };
      }
      return { ok: true, action: 'use', x, y, z };
    }
    return { ok: true, action: 'use', x: null, y: null, z: null };
  }
  if (verb === 'attack_mob' || verb === 'danhquai') {
    const arg = tokens[1] ? stripDiacriticsLower(tokens[1]) : 'on';
    const enabled = !(arg === 'off' || arg === 'tat' || arg === '0');
    return { ok: true, action: 'setting', settingKey: 'enableMobCombat', settingLabel: 'danhquai', isPvpSkill: false, enabled };
  }
  if (verb === 'wander' || verb === 'langthang') {
    const arg = tokens[1] ? stripDiacriticsLower(tokens[1]) : 'on';
    const enabled = !(arg === 'off' || arg === 'tat' || arg === '0');
    return { ok: true, action: 'setting', settingKey: 'enableWander', settingLabel: 'langthang', isPvpSkill: false, enabled };
  }
  if (verb === 'give' || verb === 'dua' || verb === 'nemp') {
    const targetPlayer = sanitizePlayerNameToken(tokens[1] || '');
    const rawItem = normalizeBlockId(tokens[2] || '');
    if (!targetPlayer || !rawItem || !/^[a-z0-9_]{2,48}$/.test(rawItem)) {
      return { ok: false, error: 'Cú pháp: !give <tên_người> <vật_phẩm> [số_lượng].' };
    }
    let count = null;
    if (tokens[3] !== undefined) {
      count = parseIntStrict(tokens[3], 1, 2304);
      if (count === null) {
        return { ok: false, error: 'Số lượng giao phải từ 1 đến 2304.' };
      }
    }
    return { ok: true, action: 'give', targetPlayer, itemName: rawItem, count };
  }
  if (verb === 'take' || verb === 'laydo' || verb === 'ruttu') {
    if (!tokens[1]) {
      return { ok: false, error: 'Cú pháp: !take <vật_phẩm|all> [số_lượng].' };
    }
    const rawArg = stripDiacriticsLower(tokens[1]);
    const isAll = rawArg === 'all' || rawArg === 'het' || rawArg === 'tatca';
    const itemName = isAll ? null : normalizeBlockId(tokens[1]);
    if (!isAll && (!itemName || !/^[a-z0-9_]{2,48}$/.test(itemName))) {
      return { ok: false, error: `Tên vật phẩm "${tokens[1]}" không hợp lệ.` };
    }
    let count = null;
    if (tokens[2] !== undefined) {
      count = parseIntStrict(tokens[2], 1, 2304);
      if (count === null) {
        return { ok: false, error: 'Số lượng rút phải từ 1 đến 2304.' };
      }
    }
    return { ok: true, action: 'take', isAll, itemName, count };
  }

  // 4g. Nhóm lệnh đợt 3: Waypoint, yaw, swim, dodge, bridge, digdown, torch, weather, armor, count, open, trash, target, bow, health, near
  if (verb === 'waypoint' || verb === 'moc' || verb === 'wp' || verb === 'diadiem') {
    const sub = tokens[1] ? stripDiacriticsLower(tokens[1]) : 'list';
    if (sub === 'list' || sub === 'xem' || sub === 'ds') {
      return { ok: true, action: 'waypoint', sub: 'list' };
    }
    const wpName = String(tokens[2] || '').trim().toLowerCase();
    if (!wpName || !/^[a-z0-9_\-]{1,24}$/.test(wpName)) {
      return { ok: false, error: 'Cú pháp: !waypoint <add|list|del|go> [tên_mốc] [x y z].' };
    }
    if (sub === 'add' || sub === 'save' || sub === 'them' || sub === 'luu') {
      if (tokens.length >= 6) {
        const x = parseIntStrict(tokens[3], -30000000, 30000000);
        const y = parseIntStrict(tokens[4], -64, 320);
        const z = parseIntStrict(tokens[5], -30000000, 30000000);
        if (x === null || y === null || z === null) {
          return { ok: false, error: 'Tọa độ mốc không hợp lệ.' };
        }
        return { ok: true, action: 'waypoint', sub: 'add', name: wpName, x, y, z };
      }
      return { ok: true, action: 'waypoint', sub: 'add', name: wpName, x: null, y: null, z: null };
    }
    if (sub === 'del' || sub === 'rm' || sub === 'xoa' || sub === 'remove') {
      return { ok: true, action: 'waypoint', sub: 'del', name: wpName };
    }
    if (sub === 'go' || sub === 'di' || sub === 'goto') {
      return { ok: true, action: 'waypoint', sub: 'go', name: wpName };
    }
    return { ok: false, error: 'Cú pháp: !waypoint <add|list|del|go> [tên_mốc] [x y z].' };
  }
  if (verb === 'yaw' || verb === 'gocnhin' || verb === 'rotate') {
    const yawDeg = Number(tokens[1]);
    if (!tokens[1] || !Number.isFinite(yawDeg) || yawDeg < -360 || yawDeg > 360) {
      return { ok: false, error: 'Cú pháp: !yaw <-360..360> [-90..90].' };
    }
    let pitchDeg = 0;
    if (tokens[2] !== undefined) {
      const p = Number(tokens[2]);
      if (!Number.isFinite(p) || p < -90 || p > 90) {
        return { ok: false, error: 'Góc pitch phải từ -90 đến 90.' };
      }
      pitchDeg = p;
    }
    return { ok: true, action: 'yaw', yawDeg, pitchDeg };
  }
  if (verb === 'swim' || verb === 'boi' || verb === 'dive') {
    const arg = tokens[1] ? stripDiacriticsLower(tokens[1]) : 'on';
    const mode = arg === 'off' || arg === 'tat' || arg === '0' ? 'off' : arg === 'up' || arg === 'len' ? 'up' : 'on';
    return { ok: true, action: 'swim', mode };
  }
  if (verb === 'dodge' || verb === 'ne' || verb === 'tranh') {
    const arg = tokens[1] ? stripDiacriticsLower(tokens[1]) : '';
    const side = arg === 'left' || arg === 'trai' ? 'left' : arg === 'right' || arg === 'phai' ? 'right' : Math.random() < 0.5 ? 'left' : 'right';
    return { ok: true, action: 'dodge', side };
  }
  if (verb === 'bridge' || verb === 'baccau' || verb === 'xaycau') {
    const length = tokens[1] !== undefined ? parseIntStrict(tokens[1], 1, 16) : 4;
    if (length === null) {
      return { ok: false, error: 'Số block bắc cầu phải từ 1 đến 16.' };
    }
    return { ok: true, action: 'bridge', length };
  }
  if (verb === 'digdown' || verb === 'daoxuong') {
    const depth = tokens[1] !== undefined ? parseIntStrict(tokens[1], 1, 12) : 3;
    if (depth === null) {
      return { ok: false, error: 'Độ sâu đào xuống phải từ 1 đến 12.' };
    }
    return { ok: true, action: 'digdown', depth };
  }
  if (verb === 'torch' || verb === 'duoc' || verb === 'camduoc') {
    return { ok: true, action: 'torch' };
  }
  if (verb === 'weather' || verb === 'thoitiet' || verb === 'time') {
    return { ok: true, action: 'weather' };
  }
  if (verb === 'armor' || verb === 'giap' || verb === 'giapmac') {
    return { ok: true, action: 'armor' };
  }
  if (verb === 'count' || verb === 'dem' || verb === 'soluong') {
    const rawItem = normalizeBlockId(tokens[1] || '');
    if (!rawItem || !/^[a-z0-9_]{2,48}$/.test(rawItem)) {
      return { ok: false, error: 'Cú pháp: !count <tên_vật_phẩm>.' };
    }
    return { ok: true, action: 'count', itemName: rawItem };
  }
  if (verb === 'open' || verb === 'moruong' || verb === 'peek') {
    return { ok: true, action: 'open_chest' };
  }
  if (verb === 'trash' || verb === 'xoarac' || verb === 'tossgarbage') {
    const itemName = tokens[1] ? normalizeBlockId(tokens[1]) : null;
    if (itemName && !/^[a-z0-9_]{2,48}$/.test(itemName)) {
      return { ok: false, error: `Tên vật phẩm "${tokens[1]}" không hợp lệ.` };
    }
    return { ok: true, action: 'trash', itemName };
  }
  if (verb === 'target' || verb === 'muctieu' || verb === 'locktarget') {
    const filter = tokens[1] ? stripDiacriticsLower(tokens[1]) : 'any';
    return { ok: true, action: 'target', filter };
  }
  if (verb === 'bow' || verb === 'bancung' || verb === 'shoot') {
    const targetPlayer = tokens[1] ? sanitizePlayerNameToken(tokens[1]) : null;
    if (tokens[1] && !targetPlayer) {
      return { ok: false, error: 'Tên người chơi mục tiêu không hợp lệ.' };
    }
    return { ok: true, action: 'bow', targetPlayer };
  }
  if (verb === 'health' || verb === 'mau' || verb === 'vitals') {
    return { ok: true, action: 'health' };
  }
  if (verb === 'near' || verb === 'ganday' || verb === 'entities') {
    const radius = tokens[1] !== undefined ? parseIntStrict(tokens[1], 4, 48) : 20;
    if (radius === null) {
      return { ok: false, error: 'Bán kính quét phải từ 4 đến 48 block.' };
    }
    return { ok: true, action: 'near', radius };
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

  // 7. Thu hoạch nông sản (!farm [crop|số]) hoặc Tìm & đào block (!dao <block> [số] [người_nhận])
  if (verb === 'farm' || verb === 'trong' || verb === 'thuhoach' || verb === 'harvest') {
    const CROP_NAMES = new Set([
      'wheat', 'carrots', 'carrot', 'potatoes', 'potato',
      'beetroots', 'beetroot', 'nether_wart', 'sugar_cane', 'melon', 'pumpkin', 'all',
    ]);
    if (tokens.length === 1) {
      return { ok: true, action: 'farm_crops', cropName: 'all', targetCount: null };
    }
    const arg1Norm = normalizeBlockId(tokens[1]);
    const asInt = parseIntStrict(tokens[1], 1, 256);
    if (asInt !== null) {
      return { ok: true, action: 'farm_crops', cropName: 'all', targetCount: asInt };
    }
    if (arg1Norm === 'off' || arg1Norm === 'stop' || arg1Norm === 'dung') {
      return { ok: true, action: 'stop' };
    }
    if (CROP_NAMES.has(arg1Norm)) {
      let targetCount = null;
      if (tokens[2] !== undefined) {
        targetCount = parseIntStrict(tokens[2], 1, 256);
        if (targetCount === null) {
          return { ok: false, error: 'Số lượng thu hoạch phải từ 1 đến 256.' };
        }
      }
      return { ok: true, action: 'farm_crops', cropName: arg1Norm, targetCount };
    }
    // Nếu không phải nông sản, chuyển sang đào block như cũ
    if (!BLOCK_NAME_REGEX.test(arg1Norm)) {
      return { ok: false, error: `Tên nông sản hoặc block "${tokens[1]}" không hợp lệ.` };
    }
    let count = null;
    if (tokens[2] !== undefined) {
      const parsedCount = parseIntStrict(tokens[2], 1, 256);
      if (parsedCount === null) {
        return { ok: false, error: 'Số lượng phải là số nguyên từ 1 đến 256.' };
      }
      count = parsedCount;
    }
    return { ok: true, action: 'mine', blockName: arg1Norm, targetCount: count, receiver: null };
  }

  if (verb === 'dao' || verb === 'mine' || verb === 'lay') {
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
        return { ok: false, error: 'Tên người nhận không hợp lệ (3–16 ký tự chữ, số, _ hoặc dấu . đầu).' };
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
    pathMaxNodes = 550,
    pathMaxMs = 14,
    pathMaxRange = 30,
    smoothLookAhead = 10,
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
  let consecutiveNavFallback = 0;
  let lastNavTargetKey = '';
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
  let lastSavedBackPos = null;
  let manualSprintEnabled = false;
  let manualShieldActive = false;
  const savedWaypoints = new Map();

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
    const totalSlots = 36;
    const usedSlots = Math.max(0, Math.min(totalSlots, totalSlots - emptySlots));
    const slotsArr = bot.inventory?.slots || [];
    const armor = {
      helmet: slotsArr[5]?.name || null,
      chestplate: slotsArr[6]?.name || null,
      leggings: slotsArr[7]?.name || null,
      boots: slotsArr[8]?.name || null,
      offhand: slotsArr[45]?.name || null,
    };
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
      usedSlots,
      totalSlots,
      heldItem: bot.heldItem?.name || null,
      armorCount,
      armor,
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
      assistTarget: activeTask?.type === 'assist' ? activeTask.targetPlayer || null : null,
      afkMode: Boolean(activeTask?.type === 'afk'),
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
    if (abortAction) {
      consecutiveNavFallback = 0;
      lastNavTargetKey = '';
      if (pathExecutor && typeof pathExecutor.abortCurrentAction === 'function') {
        pathExecutor.abortCurrentAction();
      }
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

    const parsed = parseCommandText(rawText, {
      fromChat,
      botName: bot.username || '',
      instanceId: process.env.BOT_INSTANCE_ID || process.env.BOT_CHANNEL || '',
    });
    if (!parsed.ok) {
      if (!parsed.ignore) {
        log('CMD', `Lệnh không hợp lệ (${meta.source || 'web'}): ${parsed.error}`);
      }
      return parsed;
    }

    // Lệnh !respawn luôn cho phép chạy kể cả khi bot đang chết!
    if (parsed.action === 'respawn') {
      if (typeof bot.respawn !== 'function') {
        return { ok: false, error: 'Phiên bản bot hiện tại không hỗ trợ respawn thủ công.' };
      }
      try {
        bot.respawn();
        log('CMD', `Đã gửi lệnh hồi sinh (!respawn) theo yêu cầu của ${sender || 'Web/API'}.`);
        return { ok: true, rawWhisper: true, bypassWhisperThrottle: true, message: 'Đã gửi yêu cầu hồi sinh lại!' };
      } catch (err) {
        return { ok: false, error: `Không thể hồi sinh: ${err?.message || err}` };
      }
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

    // Lệnh !vutdo all / !vutdo <item> [số_lượng]
    if (parsed.action === 'drop_specific') {
      if (parsed.itemName === 'all') {
        const auth = isAdminAuthorizedForPvp(fromChat, sender, meta.source);
        if (!auth.ok) {
          return { ok: false, error: auth.error };
        }
      }
      const resDrop = startDropSpecificItemsAsync(parsed.itemName, parsed.count, sender);
      return resDrop;
    }

    // Lệnh !vutdo [tên_người_chơi] hoặc tự phân biệt !vutdo <tên_vật_phẩm> nếu không trùng người chơi online
    if (parsed.action === 'dump_unused') {
      if (
        parsed.targetPlayer &&
        !findOnlinePlayerEntry(parsed.targetPlayer) &&
        parsed.maybeItemName &&
        bot.registry?.itemsByName?.[parsed.maybeItemName]
      ) {
        return startDropSpecificItemsAsync(parsed.maybeItemName, null, sender);
      }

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

    // Lệnh !catdo [all] / !store / !chest: tìm rương gần nhất và cất đồ dư (hoặc tất cả trừ giáp & totem)
    if (parsed.action === 'store_chest') {
      const storeAll = Boolean(parsed.storeAll);
      const listToStore = storeAll ? collectAllStorableItems(bot) : collectUnusedItemsToDump(bot);
      if (listToStore.length === 0) {
        const emptyMsg = storeAll
          ? 'Túi đồ hiện không có món nào để cất vào rương.'
          : 'Không có đồ dư/không dùng nào để cất vào rương (giữ nguyên trang bị, thức ăn và đồ PvP).';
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
      const totalCount = listToStore.reduce((acc, it) => acc + (it.count || 1), 0);
      activeTask = {
        id: nextTaskId++,
        type: 'store_chest',
        state: 'moving_to_chest',
        storeAll,
        summary: `Đang tới rương (${chestPos.x}, ${chestPos.y}, ${chestPos.z}) để cất ${totalCount} món${storeAll ? ' (all)' : ' đồ dư'}`,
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
        message: `Đang đi tới rương (${chestPos.x}, ${chestPos.y}, ${chestPos.z}) để cất ${totalCount} món${storeAll ? ' (all)' : ' đồ dư'}.`,
      };
    }

    // Lệnh PvP: CHỈ QUẢN TRỊ VIÊN (Web Console, /api/mod/command đã xác thực hoặc COMMAND_OWNERS)
    if (
      parsed.action === 'pvp_toggle' ||
      parsed.action === 'pvp_mode' ||
      parsed.action === 'pvp_attack' ||
      parsed.action === 'pvp_team' ||
      parsed.action === 'pvp_ffa' ||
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
        if (bot.username && isSamePlayerName(requestedTarget, bot.username)) {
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

      if (parsed.action === 'pvp_team' || parsed.action === 'pvp_ffa') {
        const mode = parsed.action === 'pvp_ffa' ? 'ffa' : 'team';
        const rawTargets = Array.isArray(parsed.targets) ? parsed.targets : [];
        const liveTargets = [];
        const skippedSelf = [];
        const skippedOffline = [];
        const skippedCreative = [];
        for (const t of rawTargets) {
          if (bot.username && isSamePlayerName(t, bot.username)) {
            skippedSelf.push(t);
            continue;
          }
          const found = findOnlinePlayerEntry(t);
          if (!found) {
            skippedOffline.push(t);
            continue;
          }
          if (isPlayerCreativeOrSpectator(bot, found.name)) {
            skippedCreative.push(found.name);
            continue;
          }
          if (!liveTargets.some((n) => isSamePlayerName(n, found.name))) {
            liveTargets.push(found.name);
          }
        }
        if (liveTargets.length === 0) {
          const reasons = [];
          if (skippedSelf.length) reasons.push(`bỏ qua chính bot (${skippedSelf.join(',')})`);
          if (skippedOffline.length) reasons.push(`offline (${skippedOffline.join(',')})`);
          if (skippedCreative.length) reasons.push(`Sáng tạo (${skippedCreative.join(',')})`);
          return {
            ok: false,
            error: `Không có mục tiêu ${mode.toUpperCase()} hợp lệ đang online${reasons.length ? `: ${reasons.join('; ')}` : '.'}`,
          };
        }
        clearCmdPath();
        const appliedList = typeof surv.setPvpHuntTargets === 'function'
          ? surv.setPvpHuntTargets(liveTargets, mode)
          : (surv.setPvpHuntTarget(liveTargets[0]) ? [liveTargets[0]] : []);
        activeTask = {
          id: nextTaskId++,
          type: 'pvp',
          state: 'fighting',
          summary: `Đang PvP ${mode.toUpperCase()} (${appliedList.length} mục tiêu: ${appliedList.join(', ')})`,
          targetPlayer: appliedList[0] || null,
          targetPlayers: appliedList,
          pvpMode: mode,
          requester: sender || primaryOwnerName || null,
          goalPos: null,
          startedAt: now,
          lastProgressAt: now,
          lastProgressPos: { x: pos.x, z: pos.z },
        };
        notifyChanged();
        return {
          ok: true,
          message: `Đã bật PvP ${mode.toUpperCase()} với ${appliedList.length} mục tiêu: ${appliedList.join(', ')}. Gõ !dung để dừng ngay.`,
        };
      }
    }

    // Các lệnh tiện ích nhanh hỗ trợ Mod TouchSMP (!tui, !an/!heal, !macdo, !totem, !ngoi, !nhay)
    if (parsed.action === 'inventory_summary') {
      const items = collectInventoryListForMod();
      const snap = getModTelemetrySnapshot();
      const msg = summarizeInventoryForMod();
      log('CMD', msg);
      return {
        ok: true,
        rawWhisper: true,
        bypassWhisperThrottle: true,
        items,
        data: {
          usedSlots: snap.usedSlots,
          totalSlots: snap.totalSlots,
          emptySlots: snap.emptySlots,
          armor: snap.armor,
          totals: {
            totemCount: snap.totemCount,
            gappleCount: snap.gappleCount,
            pearls: snap.pearls,
            crystals: snap.crystals,
            obsidian: snap.obsidian,
            blocks: snap.blocks,
            waterBuckets: snap.waterBuckets,
          },
          items,
        },
        message: msg,
      };
    }

    if (parsed.action === 'equip_totem') {
      const invItems = bot.inventory && typeof bot.inventory.items === 'function' ? bot.inventory.items() : [];
      const offhandSlot = bot.inventory?.slots?.[45] || null;
      const totemCount = countTotemsInInventory();
      if (offhandSlot?.name === 'totem_of_undying') {
        return {
          ok: true,
          rawWhisper: true,
          bypassWhisperThrottle: true,
          message: `Đã cầm sẵn Totem trên tay phụ (tổng cộng ${totemCount} Totem).`,
        };
      }
      const totemItem = invItems.find((it) => it && it.name === 'totem_of_undying');
      if (!totemItem) {
        const shieldItem = invItems.find((it) => it && it.name === 'shield');
        if (shieldItem && typeof bot.equip === 'function') {
          void bot.equip(shieldItem, 'off-hand').catch(() => {});
          return {
            ok: false,
            bypassWhisperThrottle: true,
            error: 'Đã hết Totem trong túi! Đã cầm tạm Khiên lên tay phụ.',
          };
        }
        return { ok: false, bypassWhisperThrottle: true, error: 'Không có Totem of Undying trong túi đồ.' };
      }
      if (typeof bot.equip === 'function') {
        void bot.equip(totemItem, 'off-hand').catch(() => {});
      }
      return {
        ok: true,
        rawWhisper: true,
        bypassWhisperThrottle: true,
        message: `Đã cầm Totem of Undying lên tay phụ (còn tổng cộng ${totemCount} Totem).`,
      };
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

    // Nhóm lệnh mới: !follow, !sethome, !home, !patrol, !unstuck, !assist, !retreat, !chop, !farm, !hunt, !fish, !pickup, !smelt, !craft, !sleep, !afk
    if (parsed.action === 'follow') {
      if (parsed.mode === 'off') {
        if (activeTask?.type === 'follow') cancelTask('Đã dừng theo sát (!follow off)');
        return { ok: true, rawWhisper: true, bypassWhisperThrottle: true, message: 'Đã dừng theo sát người chơi.' };
      }
      const reqTarget = parsed.targetPlayer || sender || primaryOwnerName || null;
      const found = findOnlinePlayerEntry(reqTarget);
      if (!found) {
        return {
          ok: false,
          error: reqTarget
            ? `Không thấy người chơi "${reqTarget}" đang trực tuyến để theo sát.`
            : 'Không rõ cần theo sát ai. Dùng: !follow <tên>.',
        };
      }
      const tp = found.player?.entity?.position || pos;
      clearCmdPath();
      activeTask = {
        id: nextTaskId++,
        type: 'follow',
        state: 'following',
        summary: `Đang theo sát ${found.name} (chỉ đi theo, không tự đánh)`,
        targetPlayer: found.name,
        requester: sender || found.name,
        goalPos: { x: tp.x, y: tp.y, z: tp.z },
        startedAt: now,
        lastProgressAt: now,
        lastProgressPos: { x: pos.x, z: pos.z },
      };
      log('CMD', activeTask.summary);
      notifyChanged();
      return { ok: true, rawWhisper: true, bypassWhisperThrottle: true, message: `${activeTask.summary} (gõ !follow off để dừng).` };
    }

    if (parsed.action === 'sethome') {
      const saved = { x: Math.floor(pos.x) + 0.5, y: Math.floor(pos.y), z: Math.floor(pos.z) + 0.5 };
      if (typeof setHomePos === 'function') {
        setHomePos(saved);
      }
      const msg = `Đã lưu nhà tại (${Math.floor(saved.x)}, ${Math.floor(saved.y)}, ${Math.floor(saved.z)}).`;
      log('CMD', msg);
      return { ok: true, rawWhisper: true, bypassWhisperThrottle: true, message: msg };
    }

    if (parsed.action === 'home') {
      if (parsed.serverHomeName) {
        lastSavedBackPos = { x: pos.x, y: pos.y, z: pos.z };
        safeServerSlashCommand(`/home ${parsed.serverHomeName}`);
        return { ok: true, rawWhisper: true, bypassWhisperThrottle: true, message: `Đã gửi lệnh /home ${parsed.serverHomeName}.` };
      }
      const home = typeof getHomePos === 'function' ? getHomePos() : null;
      if (!home) {
        lastSavedBackPos = { x: pos.x, y: pos.y, z: pos.z };
        safeServerSlashCommand('/home');
        return { ok: true, rawWhisper: true, bypassWhisperThrottle: true, message: 'Chưa lưu tọa độ nhà cục bộ — đã gửi lệnh /home lên server.' };
      }
      const dHome = Math.hypot(home.x - pos.x, home.z - pos.z);
      if (dHome > 85) {
        lastSavedBackPos = { x: pos.x, y: pos.y, z: pos.z };
        safeServerSlashCommand('/home');
        return { ok: true, rawWhisper: true, bypassWhisperThrottle: true, message: `Nhà cách ${Math.round(dHome)} block — đã gửi lệnh /home lên server.` };
      }
      lastSavedBackPos = { x: pos.x, y: pos.y, z: pos.z };
      clearCmdPath();
      activeTask = {
        id: nextTaskId++,
        type: 'goto',
        state: 'moving',
        summary: `Đang đi bộ về nhà (${Math.floor(home.x)}, ${Math.floor(home.y)}, ${Math.floor(home.z)})`,
        goalPos: { x: home.x, y: home.y, z: home.z },
        hasExactY: false,
        requester: sender || primaryOwnerName || null,
        startedAt: now,
        lastProgressAt: now,
        lastProgressPos: { x: pos.x, z: pos.z },
      };
      log('CMD', activeTask.summary);
      notifyChanged();
      return { ok: true, message: activeTask.summary };
    }

    if (parsed.action === 'patrol') {
      if (parsed.mode === 'off') {
        if (activeTask?.type === 'patrol') cancelTask('Đã dừng tuần tra (!patrol off)');
        return { ok: true, rawWhisper: true, bypassWhisperThrottle: true, message: 'Đã dừng chế độ tuần tra.' };
      }
      const r = parsed.radius || 12;
      const anchor = { x: Math.floor(pos.x) + 0.5, y: Math.floor(pos.y), z: Math.floor(pos.z) + 0.5 };
      const waypoints = [
        { x: anchor.x + r, y: anchor.y, z: anchor.z },
        { x: anchor.x, y: anchor.y, z: anchor.z + r },
        { x: anchor.x - r, y: anchor.y, z: anchor.z },
        { x: anchor.x, y: anchor.y, z: anchor.z - r },
      ];
      clearCmdPath();
      activeTask = {
        id: nextTaskId++,
        type: 'patrol',
        state: 'patrolling',
        summary: `Đang tuần tra bán kính ${r} block quanh (${Math.floor(anchor.x)}, ${Math.floor(anchor.z)})`,
        waypoints,
        patrolIndex: 0,
        goalPos: waypoints[0],
        requester: sender || primaryOwnerName || null,
        startedAt: now,
        lastProgressAt: now,
        lastProgressPos: { x: pos.x, z: pos.z },
      };
      log('CMD', activeTask.summary);
      notifyChanged();
      return { ok: true, message: `${activeTask.summary} (gõ !patrol off để dừng).` };
    }

    if (parsed.action === 'unstuck') {
      clearCmdPath(true);
      try {
        bot.clearControlStates();
        const escapeYaw = normalizeAngle((bot.entity.yaw || 0) + (Math.random() > 0.5 ? 1.2 : -1.2));
        setLookTarget(escapeYaw, -0.15);
        bot.setControlState('jump', true);
        bot.setControlState('back', true);
        setTimeout(() => {
          try {
            bot.setControlState('back', false);
            bot.setControlState('jump', false);
            bot.setControlState('forward', true);
            setTimeout(() => {
              try {
                bot.setControlState('forward', false);
              } catch {
                // ignore
              }
            }, 350);
          } catch {
            // ignore
          }
        }, 280);
      } catch {
        // ignore
      }
      log('CMD', 'Đã kích hoạt gỡ kẹt (!unstuck): xóa đường cũ, nhảy và lùi/lách sang ô thoáng.');
      return { ok: true, rawWhisper: true, bypassWhisperThrottle: true, message: 'Đã kích hoạt gỡ kẹt (nhảy & lách sang ô thoáng)!' };
    }

    if (parsed.action === 'assist') {
      if (parsed.mode === 'off') {
        if (activeTask?.type === 'assist') cancelTask('Đã dừng hỗ trợ chiến đấu (!assist off)');
        return { ok: true, rawWhisper: true, bypassWhisperThrottle: true, message: 'Đã dừng chế độ hỗ trợ chiến đấu.' };
      }
      const reqTarget = parsed.targetPlayer || sender || primaryOwnerName || null;
      const found = findOnlinePlayerEntry(reqTarget);
      if (!found) {
        return {
          ok: false,
          error: reqTarget
            ? `Không thấy "${reqTarget}" trực tuyến để hỗ trợ.`
            : 'Không rõ cần hỗ trợ ai. Dùng: !assist <tên>.',
        };
      }
      clearCmdPath();
      activeTask = {
        id: nextTaskId++,
        type: 'assist',
        state: 'assisting',
        summary: `Hỗ trợ chiến đấu cùng ${found.name}`,
        targetPlayer: found.name,
        requester: sender || found.name,
        goalPos: found.player?.entity?.position
          ? { x: found.player.entity.position.x, y: found.player.entity.position.y, z: found.player.entity.position.z }
          : { x: pos.x, y: pos.y, z: pos.z },
        lastHitAt: 0,
        startedAt: now,
      };
      log('CMD', activeTask.summary);
      notifyChanged();
      return { ok: true, rawWhisper: true, bypassWhisperThrottle: true, message: `${activeTask.summary} (gõ !assist off để dừng).` };
    }

    if (parsed.action === 'retreat') {
      const dist = parsed.distance || 18;
      const home = typeof getHomePos === 'function' ? getHomePos() : null;
      let targetGoal = null;
      if (home && Math.hypot(home.x - pos.x, home.z - pos.z) >= 6 && Math.hypot(home.x - pos.x, home.z - pos.z) <= 85) {
        targetGoal = { x: home.x, y: home.y, z: home.z };
      } else {
        const threat = findNearestThreatEntity(pos, 24);
        const awayAngle = threat
          ? Math.atan2(pos.z - threat.position.z, pos.x - threat.position.x)
          : (bot.entity.yaw || 0) + Math.PI;
        targetGoal = {
          x: Math.floor(pos.x + Math.cos(awayAngle) * dist) + 0.5,
          y: Math.floor(pos.y),
          z: Math.floor(pos.z + Math.sin(awayAngle) * dist) + 0.5,
        };
      }
      const surv = typeof getSurvivalController === 'function' ? getSurvivalController() : null;
      surv?.clearPvpTargets?.('Đang rút lui (!retreat)');
      clearCmdPath();
      activeTask = {
        id: nextTaskId++,
        type: 'goto',
        state: 'retreating',
        summary: `Đang rút lui nhanh tới (${Math.floor(targetGoal.x)}, ${Math.floor(targetGoal.z)})`,
        goalPos: targetGoal,
        hasExactY: false,
        requester: sender || primaryOwnerName || null,
        startedAt: now,
        lastProgressAt: now,
        lastProgressPos: { x: pos.x, z: pos.z },
      };
      log('CMD', activeTask.summary);
      notifyChanged();
      return { ok: true, rawWhisper: true, bypassWhisperThrottle: true, message: activeTask.summary };
    }

    if (parsed.action === 'chop') {
      const woodName = parsed.blockName || findNearestWoodLogType(pos) || 'oak_log';
      return executeCommandCore(
        `!dao ${woodName}${parsed.targetCount ? ` ${parsed.targetCount}` : ''}`,
        { ...meta, fromChat: false }
      );
    }

    if (parsed.action === 'farm_crops') {
      clearCmdPath();
      activeTask = {
        id: nextTaskId++,
        type: 'farm_crops',
        state: 'farming',
        summary: `Thu hoạch nông sản (${parsed.cropName || 'all'})${parsed.targetCount ? ` x${parsed.targetCount}` : ''}`,
        cropName: parsed.cropName || 'all',
        collected: 0,
        targetCount: parsed.targetCount || null,
        requester: sender || primaryOwnerName || null,
        goalPos: null,
        currentCropPos: null,
        lastScanAt: 0,
        startedAt: now,
      };
      log('CMD', `Bắt đầu: ${activeTask.summary}.`);
      notifyChanged();
      return { ok: true, message: `${activeTask.summary} (gõ !dung để dừng).` };
    }

    if (parsed.action === 'hunt') {
      if (parsed.mode === 'off') {
        if (activeTask?.type === 'hunt') cancelTask('Đã dừng săn mob (!hunt off)');
        return { ok: true, rawWhisper: true, bypassWhisperThrottle: true, message: 'Đã dừng chế độ săn mob.' };
      }
      clearCmdPath();
      activeTask = {
        id: nextTaskId++,
        type: 'hunt',
        state: 'hunting',
        summary: `Đang săn mục tiêu: ${parsed.mobType || 'hostile'}`,
        mobType: parsed.mobType || 'hostile',
        collected: 0,
        goalPos: null,
        requester: sender || primaryOwnerName || null,
        lastHitAt: 0,
        startedAt: now,
      };
      log('CMD', activeTask.summary);
      notifyChanged();
      return { ok: true, message: `${activeTask.summary} (gõ !hunt off để dừng).` };
    }

    if (parsed.action === 'fish') {
      if (parsed.mode === 'off') {
        if (activeTask?.type === 'fish') cancelTask('Đã dừng câu cá (!fish off)');
        return { ok: true, rawWhisper: true, bypassWhisperThrottle: true, message: 'Đã dừng câu cá.' };
      }
      const invItems = bot.inventory && typeof bot.inventory.items === 'function' ? bot.inventory.items() : [];
      const rod = invItems.find((it) => it && it.name === 'fishing_rod');
      if (!rod) {
        return { ok: false, error: 'Không có cần câu (fishing_rod) trong túi đồ.' };
      }
      if (typeof bot.fish !== 'function') {
        return { ok: false, error: 'Phiên bản bot hiện tại không hỗ trợ câu cá tự động.' };
      }
      clearCmdPath();
      activeTask = {
        id: nextTaskId++,
        type: 'fish',
        state: 'fishing',
        summary: 'Đang câu cá tự động',
        collected: 0,
        goalPos: { x: pos.x, y: pos.y, z: pos.z },
        requester: sender || primaryOwnerName || null,
        fishBusy: false,
        startedAt: now,
      };
      log('CMD', 'Bắt đầu câu cá tự động (!fish).');
      notifyChanged();
      return { ok: true, message: 'Đã bắt đầu câu cá tự động (gõ !fish off để dừng).' };
    }

    if (parsed.action === 'pickup') {
      const r = parsed.radius || 16;
      clearCmdPath();
      activeTask = {
        id: nextTaskId++,
        type: 'pickup',
        state: 'collecting',
        summary: `Đang quét & nhặt đồ rơi quanh ${r} block`,
        radius: r,
        collected: 0,
        goalPos: null,
        requester: sender || primaryOwnerName || null,
        startedAt: now,
      };
      log('CMD', activeTask.summary);
      notifyChanged();
      return { ok: true, message: activeTask.summary };
    }

    if (parsed.action === 'craft') {
      void performCraftItemAsync(parsed.itemName, parsed.count || 1, sender);
      return {
        ok: true,
        rawWhisper: true,
        bypassWhisperThrottle: true,
        message: `Đang tiến hành chế tạo ${parsed.count || 1}x ${parsed.itemName}...`,
      };
    }

    if (parsed.action === 'smelt') {
      void performSmeltItemAsync(parsed.itemName, parsed.count, sender);
      return {
        ok: true,
        rawWhisper: true,
        bypassWhisperThrottle: true,
        message: `Đang tìm lò nung để nung ${parsed.count || 'toàn bộ'} ${parsed.itemName}...`,
      };
    }

    if (parsed.action === 'sleep') {
      void performSleepInNearestBedAsync(sender);
      return {
        ok: true,
        rawWhisper: true,
        bypassWhisperThrottle: true,
        message: 'Đang tìm giường gần nhất để đi ngủ...',
      };
    }

    if (parsed.action === 'afk') {
      const isAfk = activeTask?.type === 'afk';
      const shouldTurnOff = parsed.mode === 'off' || (parsed.mode === 'toggle' && isAfk);
      if (shouldTurnOff) {
        if (isAfk) cancelTask('Đã tắt chế độ AFK');
        return { ok: true, rawWhisper: true, bypassWhisperThrottle: true, message: 'Đã tắt chế độ AFK an toàn.' };
      }
      clearCmdPath(true);
      try {
        bot.clearControlStates();
      } catch {
        // ignore
      }
      activeTask = {
        id: nextTaskId++,
        type: 'afk',
        state: 'afk',
        summary: 'Đang treo AFK an toàn (giữ chỗ, cử động nhẹ chống kick)',
        goalPos: { x: pos.x, y: pos.y, z: pos.z },
        requester: sender || primaryOwnerName || null,
        lastAfkMoveAt: now,
        startedAt: now,
      };
      log('CMD', activeTask.summary);
      notifyChanged();
      return { ok: true, rawWhisper: true, bypassWhisperThrottle: true, message: 'Đã BẬT chế độ AFK an toàn (gõ !afk off hoặc !tiep để tắt).' };
    }

    // --- Xử lý nhóm lệnh đợt 3 ---
    if (parsed.action === 'waypoint') {
      if (parsed.sub === 'list') {
        const list = Array.from(savedWaypoints.values());
        const msg = list.length
          ? `Mốc đã lưu (${list.length}): ${list.map((w) => `${w.name}(${Math.floor(w.x)},${Math.floor(w.y)},${Math.floor(w.z)})`).join(', ')}`
          : 'Chưa có điểm mốc nào. Dùng: !waypoint add <tên>.';
        return { ok: true, rawWhisper: true, bypassWhisperThrottle: true, message: msg, data: { total: list.length, waypoints: list } };
      }
      if (parsed.sub === 'add') {
        if (savedWaypoints.size >= 24 && !savedWaypoints.has(parsed.name)) {
          return { ok: false, error: 'Đã đạt giới hạn 24 điểm mốc. Hãy xóa bớt bằng !waypoint del <tên>.' };
        }
        const wp = {
          name: parsed.name,
          x: parsed.x !== null ? parsed.x : Math.floor(pos.x),
          y: parsed.y !== null ? parsed.y : Math.floor(pos.y),
          z: parsed.z !== null ? parsed.z : Math.floor(pos.z),
          dimension: String(bot.game?.dimension || 'overworld').replace(/^minecraft:/, ''),
        };
        savedWaypoints.set(parsed.name, wp);
        return { ok: true, rawWhisper: true, bypassWhisperThrottle: true, message: `Đã lưu mốc "${wp.name}" tại (${wp.x}, ${wp.y}, ${wp.z}).`, data: wp };
      }
      if (parsed.sub === 'del') {
        const existed = savedWaypoints.delete(parsed.name);
        return existed
          ? { ok: true, rawWhisper: true, bypassWhisperThrottle: true, message: `Đã xóa mốc "${parsed.name}".` }
          : { ok: false, error: `Không tìm thấy mốc "${parsed.name}".` };
      }
      const wp = savedWaypoints.get(parsed.name);
      if (!wp) return { ok: false, error: `Không tìm thấy mốc "${parsed.name}".` };
      lastSavedBackPos = { x: pos.x, y: pos.y, z: pos.z };
      clearCmdPath();
      activeTask = {
        id: nextTaskId++,
        type: 'goto',
        state: 'moving',
        summary: `Đang đi tới mốc "${wp.name}" (${wp.x}, ${wp.y}, ${wp.z})`,
        goalPos: { x: wp.x + 0.5, y: wp.y, z: wp.z + 0.5 },
        hasExactY: true,
        requester: sender || primaryOwnerName || null,
        startedAt: now,
        lastProgressAt: now,
        lastProgressPos: { x: pos.x, z: pos.z },
      };
      notifyChanged();
      return { ok: true, message: activeTask.summary, data: wp };
    }

    if (parsed.action === 'yaw') {
      const yawRad = (parsed.yawDeg * Math.PI) / 180;
      const pitchRad = (parsed.pitchDeg * Math.PI) / 180;
      setLookTarget(yawRad, pitchRad);
      if (typeof bot.look === 'function') {
        try { void bot.look(yawRad, pitchRad, true); } catch { /* ignore */ }
      }
      return { ok: true, rawWhisper: true, bypassWhisperThrottle: true, message: `Đã xoay tới yaw=${parsed.yawDeg}°, pitch=${parsed.pitchDeg}°.`, data: { yaw: parsed.yawDeg, pitch: parsed.pitchDeg } };
    }

    if (parsed.action === 'swim') {
      try {
        bot.setControlState('jump', parsed.mode === 'on' || parsed.mode === 'up');
        bot.setControlState('sprint', parsed.mode === 'on');
      } catch { /* ignore */ }
      const msg = parsed.mode === 'off' ? 'Đã tắt bơi/nổi.' : parsed.mode === 'up' ? 'Đang nổi lên mặt nước.' : 'Đã bật chế độ bơi.';
      return { ok: true, rawWhisper: true, bypassWhisperThrottle: true, message: msg, data: { mode: parsed.mode } };
    }

    if (parsed.action === 'dodge') {
      const key = parsed.side === 'left' ? 'left' : 'right';
      const opp = key === 'left' ? 'right' : 'left';
      try {
        bot.setControlState(opp, false);
        bot.setControlState(key, true);
        bot.setControlState('jump', true);
        setTimeout(() => {
          try {
            bot.setControlState(key, false);
            bot.setControlState('jump', false);
          } catch { /* ignore */ }
        }, 280);
      } catch { /* ignore */ }
      return { ok: true, rawWhisper: true, bypassWhisperThrottle: true, message: `Đã lách né sang ${key === 'left' ? 'trái' : 'phải'}!`, data: { side: key } };
    }

    if (parsed.action === 'weather') {
      const timeOfDay = bot.time?.timeOfDay ?? 0;
      const isDay = timeOfDay < 12500 || timeOfDay > 23500;
      const raining = Boolean(bot.isRaining);
      const thunder = (bot.thunderState ?? 0) > 0;
      const weatherText = thunder ? 'bão sấm sét' : raining ? 'mưa' : 'quang đãng';
      return {
        ok: true,
        rawWhisper: true,
        bypassWhisperThrottle: true,
        message: `Thời gian: ${isDay ? 'Ban ngày' : 'Ban đêm'} (${timeOfDay} ticks), thời tiết: ${weatherText}.`,
        data: { timeOfDay, isDay, raining, thunder, weather: weatherText },
      };
    }

    if (parsed.action === 'health') {
      const hp = Math.round((bot.health ?? 0) * 10) / 10;
      const food = Math.round((bot.food ?? 0) * 10) / 10;
      const sat = Math.round((bot.foodSaturation ?? 0) * 10) / 10;
      const oxygen = bot.oxygenLevel ?? 20;
      const xpLevel = bot.experience?.level ?? 0;
      const xpProgress = Math.round((bot.experience?.progress ?? 0) * 100);
      return {
        ok: true,
        rawWhisper: true,
        bypassWhisperThrottle: true,
        message: `HP: ${hp}/20 | Đói: ${food}/20 | Oxy: ${oxygen}/20 | XP: Lv.${xpLevel} (${xpProgress}%).`,
        data: { hp, maxHp: 20, food, saturation: sat, oxygen, xpLevel, xpProgress },
      };
    }

    if (parsed.action === 'armor') {
      const slots = bot.inventory?.slots || [];
      const armor = {
        head: slots[5] ? { name: slots[5].name, count: slots[5].count, durabilityUsed: slots[5].durabilityUsed ?? null } : null,
        torso: slots[6] ? { name: slots[6].name, count: slots[6].count, durabilityUsed: slots[6].durabilityUsed ?? null } : null,
        legs: slots[7] ? { name: slots[7].name, count: slots[7].count, durabilityUsed: slots[7].durabilityUsed ?? null } : null,
        feet: slots[8] ? { name: slots[8].name, count: slots[8].count, durabilityUsed: slots[8].durabilityUsed ?? null } : null,
        offhand: slots[45] ? { name: slots[45].name, count: slots[45].count } : null,
      };
      const summary = [
        armor.head ? `Mũ:${armor.head.name}` : 'Mũ:trống',
        armor.torso ? `Áo:${armor.torso.name}` : 'Áo:trống',
        armor.legs ? `Quần:${armor.legs.name}` : 'Quần:trống',
        armor.feet ? `Giày:${armor.feet.name}` : 'Giày:trống',
        armor.offhand ? `Phụ:${armor.offhand.name}` : 'Phụ:trống',
      ].join(' | ');
      return { ok: true, rawWhisper: true, bypassWhisperThrottle: true, message: summary, data: armor };
    }

    if (parsed.action === 'count') {
      const q = parsed.itemName.toLowerCase();
      const allItems = [...(bot.inventory?.items?.() || [])];
      const off = bot.inventory?.slots?.[45];
      if (off && !allItems.includes(off)) allItems.push(off);
      let total = 0;
      const matched = {};
      for (const it of allItems) {
        if (!it || !it.name) continue;
        if (it.name === q || it.name.includes(q)) {
          total += it.count || 0;
          matched[it.name] = (matched[it.name] || 0) + (it.count || 0);
        }
      }
      return {
        ok: true,
        rawWhisper: true,
        bypassWhisperThrottle: true,
        message: total > 0 ? `Bot đang có ${total} "${parsed.itemName}".` : `Bot không có "${parsed.itemName}" trong túi.`,
        data: { query: parsed.itemName, total, matched },
      };
    }

    if (parsed.action === 'near') {
      const scan = collectNearbyEntitiesSummary(pos, parsed.radius);
      const msg = `Quanh ${parsed.radius}m: ${scan.players.length} người chơi, ${scan.mobs.length} quái/mob, ${scan.items.length} vật phẩm rơi.`;
      return { ok: true, rawWhisper: true, bypassWhisperThrottle: true, message: msg, data: scan };
    }

    if (parsed.action === 'target') {
      const scan = collectNearbyEntitiesSummary(pos, 32);
      let pick = null;
      if (parsed.filter === 'player' || parsed.filter === 'nguoi') {
        pick = scan.players[0] || null;
      } else if (parsed.filter === 'mob' || parsed.filter === 'quai') {
        pick = scan.mobs[0] || null;
      } else {
        pick = scan.mobs[0] || scan.players[0] || null;
      }
      if (!pick) {
        return { ok: true, rawWhisper: true, bypassWhisperThrottle: true, message: 'Không thấy mục tiêu nào trong bán kính 32 block.', data: { target: null } };
      }
      return {
        ok: true,
        rawWhisper: true,
        bypassWhisperThrottle: true,
        message: `Mục tiêu gần nhất: ${pick.name} cách ${pick.distance}m tại (${pick.x}, ${pick.y}, ${pick.z}).`,
        data: { target: pick },
      };
    }

    if (parsed.action === 'bridge') {
      void performBridgeAheadAsync(parsed.length, sender);
      return { ok: true, rawWhisper: true, bypassWhisperThrottle: true, message: `Đang thử bắc cầu về phía trước tối đa ${parsed.length} block...` };
    }

    if (parsed.action === 'digdown') {
      void performDigDownAsync(parsed.depth, sender);
      return { ok: true, rawWhisper: true, bypassWhisperThrottle: true, message: `Đang đào thẳng xuống tối đa ${parsed.depth} block (tự dừng nếu gặp lava/nước)...` };
    }

    if (parsed.action === 'torch') {
      void performPlaceTorchAsync(sender);
      return { ok: true, rawWhisper: true, bypassWhisperThrottle: true, message: 'Đang đặt đuốc tại vị trí đứng...' };
    }

    if (parsed.action === 'open_chest') {
      void performPeekChestAsync(sender);
      return { ok: true, rawWhisper: true, bypassWhisperThrottle: true, message: 'Đang mở xem rương/thùng gần nhất...' };
    }

    if (parsed.action === 'trash') {
      void performTrashItemsAsync(parsed.itemName, sender);
      return {
        ok: true,
        rawWhisper: true,
        bypassWhisperThrottle: true,
        message: parsed.itemName ? `Đang vứt bỏ ${parsed.itemName}...` : 'Đang dọn vứt các vật phẩm rác phổ biến...',
      };
    }

    if (parsed.action === 'bow') {
      if (parsed.targetPlayer) {
        const auth = isAdminAuthorizedForPvp(fromChat, sender, meta.source);
        if (!auth.ok) return { ok: false, error: auth.reason };
      }
      void performShootBowAsync(parsed.targetPlayer, sender);
      return {
        ok: true,
        rawWhisper: true,
        bypassWhisperThrottle: true,
        message: parsed.targetPlayer ? `Đang ngắm bắn ${parsed.targetPlayer}...` : 'Đang ngắm bắn mục tiêu gần nhất...',
      };
    }

    // --- Xử lý nhóm lệnh đợt 2 ---
    if (parsed.action === 'msg') {
      const auth = isAdminAuthorizedForPvp(fromChat, sender, meta.source);
      if (!auth.ok) return { ok: false, error: auth.reason };
      const sent = safeServerSlashCommand(`/msg ${parsed.targetPlayer} ${parsed.text}`);
      if (!sent) return { ok: false, error: 'Chưa thể gửi /msg lúc này.' };
      log('CMD', `Đã gửi /msg tới ${parsed.targetPlayer}`);
      return { ok: true, rawWhisper: true, bypassWhisperThrottle: true, message: `Đã gửi tin nhắn riêng tới ${parsed.targetPlayer}.` };
    }

    if (parsed.action === 'server_cmd') {
      const auth = isAdminAuthorizedForPvp(fromChat, sender, meta.source);
      if (!auth.ok) return { ok: false, error: auth.reason };
      const sent = safeServerSlashCommand(parsed.command);
      if (!sent) return { ok: false, error: 'Chưa thể chạy lệnh server lúc này.' };
      log('CMD', `Đã chạy lệnh server: ${parsed.command.split(' ')[0]}`);
      return { ok: true, rawWhisper: true, bypassWhisperThrottle: true, message: `Đã gửi lệnh server: ${parsed.command}` };
    }

    if (parsed.action === 'warp') {
      const auth = isAdminAuthorizedForPvp(fromChat, sender, meta.source);
      if (!auth.ok) return { ok: false, error: auth.reason };
      lastSavedBackPos = { x: pos.x, y: pos.y, z: pos.z };
      clearCmdPath(true);
      try {
        bot.clearControlStates();
      } catch {
        // ignore
      }
      safeServerSlashCommand(`/warp ${parsed.warpName}`);
      activeTask = {
        id: nextTaskId++,
        type: 'tpa_wait',
        state: 'waiting_tpa',
        summary: `Đang đứng yên chờ dịch chuyển /warp ${parsed.warpName}`,
        targetPlayer: null,
        requester: sender || primaryOwnerName || null,
        goalPos: { x: pos.x, y: pos.y, z: pos.z },
        tpaOriginPos: { x: pos.x, y: pos.y, z: pos.z },
        tpaSentAt: now,
        tpaExpiresAt: now + 8000,
        isIncomingAccept: true,
        startedAt: now,
      };
      notifyChanged();
      return { ok: true, rawWhisper: true, bypassWhisperThrottle: true, message: `Đã gửi /warp ${parsed.warpName} và đứng yên chờ warm-up.` };
    }

    if (parsed.action === 'spawn') {
      lastSavedBackPos = { x: pos.x, y: pos.y, z: pos.z };
      clearCmdPath(true);
      try {
        bot.clearControlStates();
      } catch {
        // ignore
      }
      safeServerSlashCommand('/spawn');
      activeTask = {
        id: nextTaskId++,
        type: 'tpa_wait',
        state: 'waiting_tpa',
        summary: 'Đang đứng yên chờ dịch chuyển /spawn',
        targetPlayer: null,
        requester: sender || primaryOwnerName || null,
        goalPos: { x: pos.x, y: pos.y, z: pos.z },
        tpaOriginPos: { x: pos.x, y: pos.y, z: pos.z },
        tpaSentAt: now,
        tpaExpiresAt: now + 8000,
        isIncomingAccept: true,
        startedAt: now,
      };
      notifyChanged();
      return { ok: true, rawWhisper: true, bypassWhisperThrottle: true, message: 'Đã gửi /spawn và đứng yên chờ dịch chuyển.' };
    }

    if (parsed.action === 'pos') {
      const dim = String(bot.game?.dimension || 'overworld').replace(/^minecraft:/, '');
      const x = Math.round(pos.x * 10) / 10;
      const y = Math.round(pos.y * 10) / 10;
      const z = Math.round(pos.z * 10) / 10;
      const yawDeg = Math.round(((bot.entity?.yaw || 0) * 180) / Math.PI);
      const pitchDeg = Math.round(((bot.entity?.pitch || 0) * 180) / Math.PI);
      return {
        ok: true,
        rawWhisper: true,
        bypassWhisperThrottle: true,
        message: `Vị trí hiện tại: X=${Math.floor(pos.x)} Y=${Math.floor(pos.y)} Z=${Math.floor(pos.z)} (${dim}, yaw=${yawDeg}°).`,
        data: { x, y, z, dimension: dim, yaw: yawDeg, pitch: pitchDeg },
      };
    }

    if (parsed.action === 'players') {
      const list = collectPlayersList();
      const preview = list.slice(0, 12).map((p) => p.name).join(', ');
      return {
        ok: true,
        rawWhisper: true,
        bypassWhisperThrottle: true,
        message: list.length > 0
          ? `Online (${list.length}): ${preview}${list.length > 12 ? '...' : ''}`
          : 'Không thấy người chơi nào khác đang online.',
        data: { total: list.length, players: list },
      };
    }

    if (parsed.action === 'back') {
      if (!lastSavedBackPos) {
        return { ok: false, error: 'Chưa có tọa độ trước đó để quay lại (!back).' };
      }
      const target = { ...lastSavedBackPos };
      lastSavedBackPos = { x: pos.x, y: pos.y, z: pos.z };
      clearCmdPath();
      activeTask = {
        id: nextTaskId++,
        type: 'goto',
        state: 'moving',
        summary: `Đang quay lại vị trí cũ (${Math.floor(target.x)}, ${Math.floor(target.y)}, ${Math.floor(target.z)})`,
        goalPos: { x: target.x, y: target.y, z: target.z },
        hasExactY: false,
        requester: sender || primaryOwnerName || null,
        startedAt: now,
        lastProgressAt: now,
        lastProgressPos: { x: pos.x, z: pos.z },
      };
      log('CMD', activeTask.summary);
      notifyChanged();
      return { ok: true, message: activeTask.summary };
    }

    if (parsed.action === 'sprint') {
      manualSprintEnabled =
        parsed.mode === 'on' ? true : parsed.mode === 'off' ? false : !manualSprintEnabled;
      try {
        bot.setControlState('sprint', manualSprintEnabled);
      } catch {
        // ignore
      }
      return {
        ok: true,
        rawWhisper: true,
        bypassWhisperThrottle: true,
        message: manualSprintEnabled ? 'Đã BẬT chạy nhanh (sprint).' : 'Đã TẮT chạy nhanh (sprint).',
        data: { sprint: manualSprintEnabled },
      };
    }

    if (parsed.action === 'shield') {
      const wantOn =
        parsed.mode === 'on' ? true : parsed.mode === 'off' ? false : !manualShieldActive;
      manualShieldActive = wantOn;
      if (wantOn) {
        void (async () => {
          const shieldItem = bot.inventory?.items?.().find((it) => it && it.name === 'shield');
          if (shieldItem && typeof bot.equip === 'function') {
            try {
              await bot.equip(shieldItem, 'off-hand');
            } catch {
              // ignore
            }
          }
          try {
            if (typeof bot.activateItem === 'function') bot.activateItem(true);
          } catch {
            // ignore
          }
        })();
        return { ok: true, rawWhisper: true, bypassWhisperThrottle: true, message: 'Đã giơ khiên đỡ đòn.' };
      }
      try {
        if (typeof bot.deactivateItem === 'function') bot.deactivateItem();
      } catch {
        // ignore
      }
      return { ok: true, rawWhisper: true, bypassWhisperThrottle: true, message: 'Đã hạ khiên.' };
    }

    if (parsed.action === 'look') {
      let targetVec = null;
      let label = '';
      if (parsed.mode === 'coords') {
        targetVec = { x: parsed.x + 0.5, y: parsed.y + 0.5, z: parsed.z + 0.5 };
        label = `(${parsed.x}, ${parsed.y}, ${parsed.z})`;
      } else if (parsed.mode === 'direction') {
        targetVec = { x: pos.x + parsed.dir.dx * 8, y: pos.y + 1.5, z: pos.z + parsed.dir.dz * 8 };
        label = `hướng ${parsed.dir.label}`;
      } else if (parsed.mode === 'player') {
        const found = findOnlinePlayerEntry(parsed.targetPlayer);
        if (!found || !found.player?.entity?.position) {
          return { ok: false, error: `Không thấy người chơi "${parsed.targetPlayer}" ở gần để nhìn.` };
        }
        const ep = found.player.entity.position;
        targetVec = { x: ep.x, y: ep.y + 1.5, z: ep.z };
        label = found.name;
      }
      if (targetVec) {
        const dx = targetVec.x - pos.x;
        const dy = targetVec.y - (pos.y + 1.6);
        const dz = targetVec.z - pos.z;
        const yaw = Math.atan2(-dx, -dz);
        const pitch = Math.atan2(dy, Math.max(0.001, Math.hypot(dx, dz)));
        setLookTarget(yaw, pitch);
        if (typeof bot.look === 'function') {
          try {
            void bot.look(yaw, pitch, true);
          } catch {
            // ignore
          }
        }
        return { ok: true, rawWhisper: true, bypassWhisperThrottle: true, message: `Đã xoay mặt nhìn về ${label}.` };
      }
    }

    if (parsed.action === 'circle') {
      if (parsed.mode === 'off') {
        if (activeTask?.type === 'circle') cancelTask('Đã dừng đi vòng tròn (!circle off)');
        return { ok: true, rawWhisper: true, bypassWhisperThrottle: true, message: 'Đã dừng chế độ đi vòng tròn.' };
      }
      const targetName = parsed.targetPlayer || null;
      if (targetName && !findOnlinePlayerEntry(targetName)) {
        return { ok: false, error: `Không thấy người chơi "${targetName}" để quay vòng quanh.` };
      }
      clearCmdPath();
      activeTask = {
        id: nextTaskId++,
        type: 'circle',
        state: 'orbiting',
        targetPlayer: targetName,
        center: { x: pos.x, y: pos.y, z: pos.z },
        radius: parsed.radius || 5,
        angle: 0,
        lastStepAt: 0,
        summary: targetName
          ? `Đang đi vòng tròn quanh ${targetName} (bán kính ${parsed.radius || 5})`
          : `Đang đi vòng tròn tại chỗ (bán kính ${parsed.radius || 5})`,
        requester: sender || primaryOwnerName || null,
        startedAt: now,
      };
      notifyChanged();
      return { ok: true, message: activeTask.summary };
    }

    if (parsed.action === 'hotbar') {
      if (typeof bot.setQuickBarSlot !== 'function') {
        return { ok: false, error: 'Phiên bản bot không hỗ trợ đổi thanh phím tắt.' };
      }
      try {
        bot.setQuickBarSlot(parsed.slot - 1);
      } catch (err) {
        return { ok: false, error: `Không đổi được hotbar: ${err?.message || err}` };
      }
      const held = bot.heldItem ? `${bot.heldItem.name} x${bot.heldItem.count}` : 'tay trống';
      return {
        ok: true,
        rawWhisper: true,
        bypassWhisperThrottle: true,
        message: `Đã chuyển sang ô hotbar #${parsed.slot} (${held}).`,
        data: { slot: parsed.slot, heldItem: bot.heldItem?.name || null, count: bot.heldItem?.count || 0 },
      };
    }

    if (parsed.action === 'hold_item') {
      const items = bot.inventory?.items?.() || [];
      const match = findBestInventoryItemByQuery(items, parsed.itemName);
      if (!match) {
        return { ok: false, error: `Không tìm thấy vật phẩm "${parsed.itemName}" trong túi đồ.` };
      }
      void (async () => {
        try {
          await bot.equip(match, 'hand');
          if (sender) safeWhisper(sender, `Đã cầm ${match.name} x${match.count} trên tay.`, true);
        } catch (err) {
          if (sender) safeWhisper(sender, `Không cầm được ${match.name}: ${err?.message || err}`, true);
        }
      })();
      return { ok: true, rawWhisper: true, bypassWhisperThrottle: true, message: `Đang cầm ${match.name} x${match.count} lên tay chính...` };
    }

    if (parsed.action === 'swap') {
      const mainItem = bot.heldItem || null;
      const offItem = bot.inventory?.slots?.[45] || null;
      void (async () => {
        try {
          if (offItem) {
            await bot.equip(offItem, 'hand');
          }
          if (mainItem) {
            await bot.equip(mainItem, 'off-hand');
          }
          const msg = `Đã đổi tay: chính=${offItem?.name || 'trống'}, phụ=${mainItem?.name || 'trống'}.`;
          log('CMD', msg);
          if (sender) safeWhisper(sender, msg, true);
        } catch (err) {
          if (sender) safeWhisper(sender, `Không đổi tay được: ${err?.message || err}`, true);
        }
      })();
      return { ok: true, rawWhisper: true, bypassWhisperThrottle: true, message: 'Đang đổi vật phẩm giữa tay chính và tay phụ...' };
    }

    if (parsed.action === 'sort') {
      void performSortInventoryAsync(sender);
      return { ok: true, rawWhisper: true, bypassWhisperThrottle: true, message: 'Đang gộp các chồng vật phẩm cùng loại trong túi...' };
    }

    if (parsed.action === 'scan') {
      const foundList = performScanBlocks(parsed.blockName, parsed.radius, pos);
      if (foundList.length === 0) {
        return {
          ok: true,
          rawWhisper: true,
          bypassWhisperThrottle: true,
          message: `Không tìm thấy block "${parsed.blockName}" trong bán kính ${parsed.radius} block.`,
          data: { blockName: parsed.blockName, radius: parsed.radius, total: 0, positions: [] },
        };
      }
      const nearest = foundList[0];
      return {
        ok: true,
        rawWhisper: true,
        bypassWhisperThrottle: true,
        message: `Tìm thấy ${foundList.length} ${parsed.blockName}. Gần nhất: (${nearest.x}, ${nearest.y}, ${nearest.z}), cách ${nearest.distance}m.`,
        data: { blockName: parsed.blockName, radius: parsed.radius, total: foundList.length, positions: foundList },
      };
    }

    if (parsed.action === 'tunnel') {
      let dir = parsed.dir;
      if (!dir) {
        const yaw = bot.entity?.yaw || 0;
        const fx = -Math.sin(yaw);
        const fz = -Math.cos(yaw);
        if (Math.abs(fx) >= Math.abs(fz)) {
          dir = fx >= 0 ? { dx: 1, dz: 0, label: 'Đông (+X)' } : { dx: -1, dz: 0, label: 'Tây (-X)' };
        } else {
          dir = fz >= 0 ? { dx: 0, dz: 1, label: 'Nam (+Z)' } : { dx: 0, dz: -1, label: 'Bắc (-Z)' };
        }
      }
      clearCmdPath();
      activeTask = {
        id: nextTaskId++,
        type: 'tunnel',
        state: 'tunneling',
        dx: dir.dx,
        dz: dir.dz,
        dirLabel: dir.label,
        totalLength: parsed.length,
        dugSteps: 0,
        stepBusy: false,
        summary: `Đang đào hầm 1x2 hướng ${dir.label} (0/${parsed.length})`,
        requester: sender || primaryOwnerName || null,
        startedAt: now,
      };
      log('CMD', activeTask.summary);
      notifyChanged();
      return { ok: true, message: activeTask.summary };
    }

    if (parsed.action === 'pillar') {
      void performPillarAsync(parsed.height, sender);
      return { ok: true, rawWhisper: true, bypassWhisperThrottle: true, message: `Đang xây cột leo lên ${parsed.height} block...` };
    }

    if (parsed.action === 'plant') {
      void performPlantAsync(parsed.seedName, parsed.count, sender);
      return { ok: true, rawWhisper: true, bypassWhisperThrottle: true, message: `Đang tìm đất trống để gieo tối đa ${parsed.count} hạt...` };
    }

    if (parsed.action === 'use') {
      void performUseInteractAsync(parsed, sender);
      return {
        ok: true,
        rawWhisper: true,
        bypassWhisperThrottle: true,
        message: parsed.x !== null
          ? `Đang tương tác block tại (${parsed.x}, ${parsed.y}, ${parsed.z})...`
          : 'Đang sử dụng/nhấp phải vật phẩm trên tay...',
      };
    }

    if (parsed.action === 'take') {
      void performTakeFromChestAsync(parsed.isAll, parsed.itemName, parsed.count, sender);
      return {
        ok: true,
        rawWhisper: true,
        bypassWhisperThrottle: true,
        message: parsed.isAll
          ? 'Đang mở rương gần nhất để rút tất cả đồ...'
          : `Đang mở rương gần nhất để lấy ${parsed.itemName}...`,
      };
    }

    if (parsed.action === 'give') {
      const found = findOnlinePlayerEntry(parsed.targetPlayer);
      if (!found) {
        return { ok: false, error: `Không thấy người chơi "${parsed.targetPlayer}" đang online để giao đồ.` };
      }
      const items = bot.inventory?.items?.() || [];
      const match = findBestInventoryItemByQuery(items, parsed.itemName);
      if (!match) {
        return { ok: false, error: `Bot không có "${parsed.itemName}" trong túi đồ.` };
      }
      clearCmdPath();
      activeTask = {
        id: nextTaskId++,
        type: 'give_item',
        state: 'moving',
        targetPlayer: found.name,
        itemQuery: parsed.itemName,
        requestedCount: parsed.count,
        giveBusy: false,
        summary: `Đang mang ${match.name}${parsed.count ? ` x${parsed.count}` : ''} giao cho ${found.name}`,
        requester: sender || found.name,
        startedAt: now,
        lastProgressAt: now,
        lastProgressPos: { x: pos.x, z: pos.z },
      };
      log('CMD', activeTask.summary);
      notifyChanged();
      return { ok: true, message: activeTask.summary };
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

      lastSavedBackPos = { x: pos.x, y: pos.y, z: pos.z };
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
        surv.clearPvpTargets('Đã hủy khóa mục tiêu PvP theo lệnh !dung/!stop');
      }
      if (surv && typeof surv.clearActiveMobTarget === 'function') {
        surv.clearActiveMobTarget();
      }
      suppressDroppedPickupUntil = 0;
      clearCmdPath(true);
      try {
        bot.clearControlStates();
      } catch {
        // ignore
      }
      for (const key of ['forward', 'back', 'left', 'right', 'jump', 'sprint', 'sneak']) {
        try {
          bot.setControlState(key, false);
        } catch {
          // ignore
        }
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
      lastSavedBackPos = { x: pos.x, y: pos.y, z: pos.z };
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
      lastSavedBackPos = { x: pos.x, y: pos.y, z: pos.z };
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
            bot.setControlState('forward', false);
            bot.setControlState('sprint', false);
            clearCmdPath(false);
            lastPathPlanAt = 0;
          } else {
            setLookTarget(
              moveYaw,
              Math.max(-0.4, Math.min(0.4, (wp.y - pos.y) * 0.28))
            );
            const yawErr = stepCtrl.yawErr;
            if (yawErr > 1.15) {
              const signedErr = normalizeAngle(moveYaw - bot.entity.yaw);
              const goLeft = signedErr > 0;
              const sideYaw = normalizeAngle(bot.entity.yaw + (goLeft ? Math.PI / 2 : -Math.PI / 2));
              const sideSafe = isDirectionSafeStep(bot, pos, sideYaw, 0.85, false).safe;
              bot.setControlState('sprint', false);
              bot.setControlState('back', false);
              bot.setControlState('forward', yawErr < 1.55 && nearCheck.safe);
              bot.setControlState('left', sideSafe && goLeft);
              bot.setControlState('right', sideSafe && !goLeft);
              return 'moving';
            }
            bot.setControlState('left', false);
            bot.setControlState('right', false);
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
        bot.setControlState('forward', false);
        bot.setControlState('sprint', false);
        clearCmdPath(false);
        lastPathPlanAt = 0;
      }
    }

    const navTargetKey = `${Math.floor(targetPos.x)},${Math.floor(targetPos.y ?? pos.y)},${Math.floor(targetPos.z)}`;
    if (navTargetKey !== lastNavTargetKey) {
      lastNavTargetKey = navTargetKey;
      consecutiveNavFallback = 0;
    }

    // Lập kế hoạch chặng mới bằng Action-Weighted A* 3D (theo ngân sách hồ sơ máy chủ)
    if (now - lastPathPlanAt >= 260) {
      lastPathPlanAt = now;
      const safeMaxRange = Math.max(22, Math.min(44, Math.floor(pathMaxRange) || 30));
      const hopDist = Math.min(distXZ, Math.max(20, safeMaxRange - 4));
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
        maxNodes: pathMaxNodes,
        maxMs: pathMaxMs,
        maxRange: safeMaxRange,
        smoothLookAhead,
        goalRadius: Math.min(stopRadius, 1.5),
        allowActions: true,
        hasBlocks: caps.hasBlocks,
        hasMlgWater: caps.hasMlgWater,
        hasPickaxe: caps.hasPickaxe,
        toolCaps: caps,
        isCoordBlocked: pathExecutor ? pathExecutor.isCoordBlocked : null,
      });

      if (plan.waypoints.length > 0) {
        consecutiveNavFallback = 0;
        activePath = plan.waypoints;
        pathIndex = 0;
        waypointStartedAt = now;
        return 'moving';
      }

      // Chặn triệt để tình trạng đi thẳng vô định khi A* thất bại liên tiếp
      consecutiveNavFallback++;
      if (consecutiveNavFallback <= 2) {
        const directYaw = Math.atan2(-dx, -dz);
        const angles = [0, 0.45, -0.45, 0.9, -0.9, 1.35, -1.35];
        for (let i = 0; i < angles.length; i++) {
          const candYaw = normalizeAngle(directYaw + angles[i]);
          const nearChk = isDirectionSafeStep(bot, pos, candYaw, 0.62, false);
          const farChk = isDirectionSafeStep(bot, pos, candYaw, 1.05, false);
          if (nearChk.safe && (nearChk.kind === 'step_up' || (farChk.safe && farChk.kind === 'step_up'))) {
            setLookTarget(candYaw, -0.18);
            bot.setControlState('sneak', false);
            bot.setControlState('back', false);
            bot.setControlState('left', false);
            bot.setControlState('right', false);
            bot.setControlState('forward', true);
            bot.setControlState('sprint', false);
            if (bot.entity.onGround) {
              triggerShortJump(320);
            }
            return 'moving';
          }
        }
      }

      bot.setControlState('forward', false);
      bot.setControlState('sprint', false);
      return 'blocked';
    }

    // Đang chờ lượt tính A* kế tiếp -> tuyệt đối không giữ forward trôi thẳng vô định
    bot.setControlState('forward', false);
    bot.setControlState('sprint', false);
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

  function isWoodLikeBlockName(name) {
    if (!name) return false;
    return (
      name.endsWith('_log') ||
      name.endsWith('_wood') ||
      name.endsWith('_stem') ||
      name.endsWith('_hyphae')
    );
  }

  function findSurfaceYNear(x, refY, z) {
    const bx = Math.floor(x);
    const bz = Math.floor(z);
    const baseY = Math.floor(refY);
    for (let dy = 8; dy >= -6; dy--) {
      const y = baseY + dy;
      const below = getBlockSafe(bot, bx, y - 1, bz);
      if (!below) return null; // chunk chưa load
      if (!isSolidBlock(below) || isHazardBlock(below) || isWaterBlock(below)) continue;
      const feet = getBlockSafe(bot, bx, y, bz);
      const head = getBlockSafe(bot, bx, y + 1, bz);
      if (isPassableBlock(feet) && isPassableBlock(head)) {
        return y;
      }
    }
    return null;
  }

  function getCompassLabel(dx, dz) {
    const angle = Math.atan2(dz, dx);
    const deg = (angle * 180) / Math.PI;
    if (deg >= -22.5 && deg < 22.5) return 'Đông';
    if (deg >= 22.5 && deg < 67.5) return 'Đông Nam';
    if (deg >= 67.5 && deg < 112.5) return 'Nam';
    if (deg >= 112.5 && deg < 157.5) return 'Tây Nam';
    if (deg >= 157.5 || deg < -157.5) return 'Tây';
    if (deg >= -157.5 && deg < -112.5) return 'Tây Bắc';
    if (deg >= -112.5 && deg < -67.5) return 'Bắc';
    return 'Đông Bắc';
  }

  /**
   * Radar bắn tia quét xa tốc độ cao (32 tia × mỗi 4 block từ 16..96 block):
   * - Duyệt theo vòng tròn nở dần từ gần ra xa, trả về NGAY tọa độ mục tiêu đầu tiên tìm thấy.
   * - Tự ngắt từng tia ngay khi chạm chunk chưa nạp (aliveRays) để cực nhẹ CPU.
   * - Không lắc đầu nhìn quanh, bỏ qua tọa độ đã từng bị chặn (unreachableBlocks).
   */
  function findDistantTargetHint(pos, blockId, blockName) {
    const baseY = Math.floor(pos.y);
    const isWood = isWoodLikeBlockName(blockName) || Boolean(blockName && blockName.endsWith('_leaves'));
    const yOffsets = isWood ? [0, 2, 4, 6, -2, 9, -4] : [0, -2, 2, -4, 4, 6, -6];
    const rayCount = 32;
    const dirs = [];
    const aliveRays = new Uint8Array(rayCount);
    for (let i = 0; i < rayCount; i++) {
      const angle = (i * Math.PI * 2) / rayCount;
      dirs.push({ angle, dx: Math.cos(angle), dz: Math.sin(angle) });
      aliveRays[i] = 1;
    }

    let aliveCount = rayCount;
    for (let dist = 16; dist <= 96 && aliveCount > 0; dist += 4) {
      for (let i = 0; i < rayCount; i++) {
        if (!aliveRays[i]) continue;
        const { angle, dx, dz } = dirs[i];
        const rx = Math.floor(pos.x + dx * dist);
        const rz = Math.floor(pos.z + dz * dist);

        // Chạm chunk chưa nạp -> tắt hẳn tia này ngay lập tức
        const anchorBlk = getBlockSafe(bot, rx, baseY, rz);
        if (!anchorBlk) {
          aliveRays[i] = 0;
          aliveCount--;
          continue;
        }

        for (let yi = 0; yi < yOffsets.length; yi++) {
          const ry = baseY + yOffsets[yi];
          const blk = yOffsets[yi] === 0 ? anchorBlk : getBlockSafe(bot, rx, ry, rz);
          if (!blk || blk.type !== blockId) continue;
          if (unreachableBlocks.has(`${rx},${ry},${rz}`)) continue;
          if (unreachableBlocks.has(`${rx},${Math.floor(baseY)},${rz}`)) continue;
          const surfY = findSurfaceYNear(rx, ry, rz);
          const targetY = surfY !== null ? surfY : ry;
          if (unreachableBlocks.has(`${rx},${Math.floor(targetY)},${rz}`)) continue;
          return {
            x: rx + 0.5,
            y: targetY,
            z: rz + 0.5,
            blockPos: { x: rx, y: ry, z: rz },
            dist,
            angle,
            compass: getCompassLabel(dx, dz),
          };
        }
      }
    }
    return null;
  }

  function findBestTargetBlock(pos, blockId, now, blockName = '') {
    // Dọn cache các khối quá hạn 25s
    for (const [key, expiresAt] of unreachableBlocks.entries()) {
      if (now >= expiresAt) unreachableBlocks.delete(key);
    }

    if (typeof bot.findBlocks !== 'function') return null;
    const positions = bot.findBlocks({
      matching: blockId,
      maxDistance: 32,
      count: 48,
    });
    if (!positions || positions.length === 0) return null;

    const isWood = isWoodLikeBlockName(blockName);
    const maxDyUp = isWood ? 9 : 6;
    const maxDyDown = isWood ? -6 : -5;
    const dyWeight = isWood ? 2.0 : 1.6;

    let bestBlock = null;
    let bestScore = Infinity;

    for (let i = 0; i < positions.length; i++) {
      const bp = positions[i];
      const key = `${bp.x},${bp.y},${bp.z}`;
      if (unreachableBlocks.has(key)) continue;

      const dy = bp.y - pos.y;
      if (dy > maxDyUp || dy < maxDyDown) continue; // giữ trong vùng leo/với tới khả thi (nới rộng cho thân cây cao)

      const blk = getBlockSafe(bot, bp.x, bp.y, bp.z);
      if (!blk || blk.type !== blockId) continue;
      if (!isSafeCandidateBlock(blk)) continue;

      const dist = Math.hypot(bp.x + 0.5 - pos.x, bp.z + 0.5 - pos.z);
      const score = dist + Math.abs(dy) * dyWeight;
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

      const unusedList = activeTask.storeAll ? collectAllStorableItems(bot) : collectUnusedItemsToDump(bot);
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

  function collectAllStorableItems(targetBot) {
    if (!targetBot?.inventory || typeof targetBot.inventory.items !== 'function') return [];
    const items = targetBot.inventory.items();
    const slots = targetBot.inventory.slots || [];
    const protectedSet = new Set();
    for (const s of [5, 6, 7, 8]) {
      if (slots[s]) protectedSet.add(slots[s]);
    }
    if (slots[45]?.name === 'totem_of_undying') {
      protectedSet.add(slots[45]);
    }
    return items.filter((it) => it && it.name && !protectedSet.has(it));
  }

  function startDropSpecificItemsAsync(itemName, requestedCount, requester) {
    const items = bot.inventory && typeof bot.inventory.items === 'function' ? bot.inventory.items() : [];
    const slots = bot.inventory?.slots || [];
    const wornSet = new Set([slots[5], slots[6], slots[7], slots[8]].filter(Boolean));
    const matches =
      itemName === 'all'
        ? items.filter((it) => it && it.name && !wornSet.has(it))
        : items.filter((it) => it && it.name === itemName);
    if (matches.length === 0) {
      return {
        ok: false,
        error: itemName === 'all' ? 'Túi đồ trống (không có món nào ngoài giáp đang mặc).' : `Không có "${itemName}" trong túi đồ.`,
      };
    }
    const maxAvail = matches.reduce((s, it) => s + (it.count || 1), 0);
    const toDropTarget = requestedCount ? Math.min(requestedCount, maxAvail) : maxAvail;
    suppressDroppedPickupUntil = Date.now() + 9000;
    void (async () => {
      let dropped = 0;
      let remaining = toDropTarget;
      for (const it of matches) {
        if (remaining <= 0 || !isAlive() || isShuttingDown()) break;
        const qty = Math.min(remaining, it.count || 1);
        try {
          if (typeof bot.toss === 'function') {
            await bot.toss(it.type, it.metadata ?? null, qty);
          } else if (typeof bot.tossStack === 'function') {
            await bot.tossStack(it);
          }
          dropped += qty;
          remaining -= qty;
        } catch {
          // ignore single stack toss error
        }
      }
      const msg =
        itemName === 'all'
          ? `Đã vứt toàn bộ ${dropped} món trong túi (giữ lại giáp đang mặc).`
          : `Đã vứt ${dropped}x ${itemName}.`;
      log('CMD', msg);
      if (requester) safeWhisper(requester, msg, true);
      notifyChanged();
    })();
    return {
      ok: true,
      rawWhisper: true,
      bypassWhisperThrottle: true,
      message:
        itemName === 'all'
          ? `Đang vứt toàn bộ ${toDropTarget} món trong túi (giữ lại giáp đang mặc)...`
          : `Đang vứt ${toDropTarget}x ${itemName}...`,
    };
  }

  function findNearestWoodLogType(pos) {
    const woodNames = [
      'oak_log', 'birch_log', 'spruce_log', 'jungle_log',
      'acacia_log', 'dark_oak_log', 'cherry_log', 'mangrove_log',
      'crimson_stem', 'warped_stem',
    ];
    const reg = bot.registry?.blocksByName || {};
    const ids = woodNames.map((n) => reg[n]?.id).filter((id) => typeof id === 'number');
    if (ids.length === 0 || typeof bot.findBlocks !== 'function') return 'oak_log';
    const found = bot.findBlocks({ matching: ids, maxDistance: 40, count: 1 });
    if (found && found.length > 0) {
      const blk = getBlockSafe(bot, found[0].x, found[0].y, found[0].z);
      if (blk?.name) return blk.name;
    }
    return 'oak_log';
  }

  function findNearestThreatEntity(pos, maxDist = 24) {
    if (!bot.entities) return null;
    let best = null;
    let bestDist = maxDist;
    for (const ent of Object.values(bot.entities)) {
      if (!ent || !ent.position || ent === bot.entity) continue;
      const isHostile = ent.type === 'hostile' || ent.kind === 'Hostile mobs';
      const isOtherPlayer = ent.type === 'player' && ent.username && !hasOwnerMatch(ent.username);
      if (!isHostile && !isOtherPlayer) continue;
      const d = Math.hypot(ent.position.x - pos.x, ent.position.z - pos.z);
      if (d < bestDist) {
        bestDist = d;
        best = ent;
      }
    }
    return best;
  }

  const MATURE_CROP_MAX_AGE = {
    wheat: 7,
    carrots: 7,
    potatoes: 7,
    beetroots: 3,
    nether_wart: 3,
  };
  const CROP_REPLANT_SEED = {
    wheat: 'wheat_seeds',
    carrots: 'carrot',
    potatoes: 'potato',
    beetroots: 'beetroot_seeds',
    nether_wart: 'nether_wart',
  };

  function findMatureCropNear(pos, cropFilter = 'all', maxDist = 20) {
    if (!pos || typeof bot.findBlocks !== 'function') return null;
    const reg = bot.registry?.blocksByName || {};
    const aliasMap = {
      carrot: 'carrots',
      potato: 'potatoes',
      beetroot: 'beetroots',
    };
    const normalizedFilter = aliasMap[cropFilter] || cropFilter;
    const targetNames =
      normalizedFilter === 'all'
        ? ['wheat', 'carrots', 'potatoes', 'beetroots', 'nether_wart', 'sugar_cane', 'melon', 'pumpkin']
        : [normalizedFilter];
    const ids = targetNames.map((n) => reg[n]?.id).filter((id) => typeof id === 'number');
    if (ids.length === 0) return null;
    const positions = bot.findBlocks({ matching: ids, maxDistance: maxDist, count: 48 });
    if (!positions || positions.length === 0) return null;

    let best = null;
    let bestDist = Infinity;
    for (let i = 0; i < positions.length; i++) {
      const bp = positions[i];
      const blk = getBlockSafe(bot, bp.x, bp.y, bp.z);
      if (!blk) continue;
      const nm = blk.name;
      if (Object.prototype.hasOwnProperty.call(MATURE_CROP_MAX_AGE, nm)) {
        const props = typeof blk.getProperties === 'function' ? blk.getProperties() : {};
        const age = Number(props.age ?? blk.metadata ?? 0);
        if (age < MATURE_CROP_MAX_AGE[nm]) continue;
      } else if (nm === 'sugar_cane') {
        const below = getBlockSafe(bot, bp.x, bp.y - 1, bp.z);
        if (!below || below.name !== 'sugar_cane') continue; // chỉ chặt đốt trên để tự mọc lại
      }
      const d = Math.hypot(bp.x + 0.5 - pos.x, bp.z + 0.5 - pos.z) + Math.abs(bp.y - pos.y) * 1.4;
      if (d < bestDist) {
        bestDist = d;
        best = blk;
      }
    }
    return best;
  }

  function findHuntableMobNear(pos, mobType = 'hostile', maxDist = 28) {
    if (!bot.entities) return null;
    const HOSTILE_NAMES = new Set([
      'zombie', 'zombie_villager', 'husk', 'drowned', 'skeleton', 'stray', 'bogged',
      'creeper', 'spider', 'cave_spider', 'enderman', 'witch', 'pillager', 'vindicator',
      'slime', 'phantom', 'blaze', 'wither_skeleton', 'zombified_piglin', 'piglin_brute',
    ]);
    let best = null;
    let bestDist = maxDist;
    for (const ent of Object.values(bot.entities)) {
      if (!ent || !ent.position || ent === bot.entity || ent.type === 'player') continue;
      const name = String(ent.name || '').toLowerCase();
      if (mobType === 'hostile') {
        const isHostile = ent.type === 'hostile' || ent.kind === 'Hostile mobs' || HOSTILE_NAMES.has(name);
        if (!isHostile) continue;
      } else if (name !== mobType) {
        continue;
      }
      const d = Math.hypot(ent.position.x - pos.x, ent.position.z - pos.z);
      if (d < bestDist && Math.abs(ent.position.y - pos.y) <= 8) {
        bestDist = d;
        best = ent;
      }
    }
    return best;
  }

  async function performCraftItemAsync(itemName, count, requester) {
    const itemDef = bot.registry?.itemsByName?.[itemName];
    if (!itemDef) {
      const msg = `Không tìm thấy vật phẩm "${itemName}" trong phiên bản này.`;
      log('CMD', msg);
      if (requester) safeWhisper(requester, msg, true);
      return;
    }
    if (typeof bot.recipesFor !== 'function' || typeof bot.craft !== 'function') {
      const msg = 'Phiên bản bot hiện tại không hỗ trợ chế tạo tự động.';
      log('CMD', msg);
      if (requester) safeWhisper(requester, msg, true);
      return;
    }
    try {
      let recipes = bot.recipesFor(itemDef.id, null, 1, null) || [];
      let craftingTable = null;
      if (recipes.length === 0 && typeof bot.findBlock === 'function' && bot.registry?.blocksByName?.crafting_table) {
        craftingTable = bot.findBlock({
          matching: bot.registry.blocksByName.crafting_table.id,
          maxDistance: 6,
        });
        if (craftingTable) {
          recipes = bot.recipesFor(itemDef.id, null, 1, craftingTable) || [];
        }
      }
      if (recipes.length === 0) {
        const msg = `Không đủ nguyên liệu (hoặc cần đứng gần crafting_table trong 6 block) để chế tạo ${itemName}.`;
        log('CMD', msg);
        if (requester) safeWhisper(requester, msg, true);
        return;
      }
      await bot.craft(recipes[0], Math.max(1, count), craftingTable || null);
      const msg = `Đã chế tạo thành công ${count}x ${itemName}!`;
      log('CMD', msg);
      if (requester) safeWhisper(requester, msg, true);
      notifyChanged();
    } catch (err) {
      const msg = `Chế tạo ${itemName} thất bại: ${err?.message || err}`;
      log('CMD', msg);
      if (requester) safeWhisper(requester, msg, true);
    }
  }

  async function performSmeltItemAsync(itemName, count, requester) {
    const reg = bot.registry?.blocksByName || {};
    const furnaceIds = ['furnace', 'blast_furnace', 'smoker']
      .map((n) => reg[n]?.id)
      .filter((id) => typeof id === 'number');
    if (furnaceIds.length === 0 || typeof bot.findBlock !== 'function' || typeof bot.openFurnace !== 'function') {
      const msg = 'Không hỗ trợ hoặc không tìm thấy lò nung.';
      log('CMD', msg);
      if (requester) safeWhisper(requester, msg, true);
      return;
    }
    const items = bot.inventory && typeof bot.inventory.items === 'function' ? bot.inventory.items() : [];
    const inputItem = items.find((it) => it && it.name === itemName);
    if (!inputItem) {
      const msg = `Không có "${itemName}" trong túi đồ để nung.`;
      log('CMD', msg);
      if (requester) safeWhisper(requester, msg, true);
      return;
    }
    const fuelNames = ['coal', 'charcoal', 'coal_block', 'blaze_rod', 'oak_planks', 'birch_planks', 'spruce_planks', 'oak_log'];
    const fuelItem = items.find((it) => it && fuelNames.includes(it.name));
    const furnaceBlock = bot.findBlock({ matching: furnaceIds, maxDistance: 6 });
    if (!furnaceBlock) {
      const msg = 'Cần đứng gần lò nung (furnace/blast_furnace/smoker trong 6 block).';
      log('CMD', msg);
      if (requester) safeWhisper(requester, msg, true);
      return;
    }
    let furnace = null;
    try {
      furnace = await bot.openFurnace(furnaceBlock);
      if (fuelItem && (!furnace.fuelItem() || furnace.fuelItem().name === fuelItem.name)) {
        await furnace.putFuel(fuelItem.type, null, Math.min(fuelItem.count, 8));
      }
      const putCount = count ? Math.min(count, inputItem.count) : inputItem.count;
      await furnace.putInput(inputItem.type, null, putCount);
      const msg = `Đã bỏ ${putCount}x ${itemName}${fuelItem ? ` (+ nhiên liệu ${fuelItem.name})` : ''} vào lò nung!`;
      log('CMD', msg);
      if (requester) safeWhisper(requester, msg, true);
    } catch (err) {
      const msg = `Không thao tác được với lò nung: ${err?.message || err}`;
      log('CMD', msg);
      if (requester) safeWhisper(requester, msg, true);
    } finally {
      try {
        furnace?.close?.();
      } catch {
        // ignore
      }
    }
  }

  async function performSleepInNearestBedAsync(requester) {
    if (typeof bot.sleep !== 'function' || typeof bot.isABed !== 'function' || typeof bot.findBlock !== 'function') {
      const msg = 'Phiên bản bot hiện tại không hỗ trợ đi ngủ.';
      log('CMD', msg);
      if (requester) safeWhisper(requester, msg, true);
      return;
    }
    const bed = bot.findBlock({ matching: (b) => b && bot.isABed(b), maxDistance: 12 });
    if (!bed) {
      const msg = 'Không tìm thấy giường nào trong bán kính 12 block.';
      log('CMD', msg);
      if (requester) safeWhisper(requester, msg, true);
      return;
    }
    try {
      await bot.sleep(bed);
      const msg = 'Đã đi ngủ trên giường gần nhất!';
      log('CMD', msg);
      if (requester) safeWhisper(requester, msg, true);
    } catch (err) {
      const msg = `Chưa thể ngủ lúc này: ${err?.message || err}`;
      log('CMD', msg);
      if (requester) safeWhisper(requester, msg, true);
    }
  }

  function collectPlayersList() {
    const out = [];
    const seen = new Set();
    const botNameKey = normalizePlayerNameKey(bot.username);
    const botPos = bot.entity?.position || null;
    for (const [name, p] of Object.entries(bot.players || {})) {
      if (!name) continue;
      const key = normalizePlayerNameKey(name);
      if (seen.has(key)) continue;
      seen.add(key);
      const ep = p?.entity?.position || null;
      const dist = botPos && ep ? Math.round(botPos.distanceTo(ep) * 10) / 10 : null;
      out.push({
        name,
        isSelf: Boolean(botNameKey && key === botNameKey),
        isBedrock: name.startsWith('.'),
        ping: typeof p?.ping === 'number' ? p.ping : null,
        distance: dist,
        x: ep ? Math.floor(ep.x) : null,
        y: ep ? Math.floor(ep.y) : null,
        z: ep ? Math.floor(ep.z) : null,
      });
    }
    out.sort((a, b) => (a.distance ?? 99999) - (b.distance ?? 99999));
    return out;
  }

  function findBestInventoryItemByQuery(items, query) {
    const q = String(query || '').toLowerCase().replace(/^minecraft:/, '').trim();
    if (!q) return null;
    const exact = items.find((it) => it && it.name && it.name.toLowerCase() === q);
    if (exact) return exact;
    return items.find((it) => it && it.name && it.name.toLowerCase().includes(q)) || null;
  }

  function performScanBlocks(blockName, radius, originPos) {
    if (typeof bot.findBlocks !== 'function') return [];
    const q = String(blockName || '').toLowerCase().replace(/^minecraft:/, '').trim();
    const ids = [];
    if (bot.registry?.blocksByName) {
      for (const [name, def] of Object.entries(bot.registry.blocksByName)) {
        if (name === q || name.includes(q)) {
          ids.push(def.id);
        }
      }
    }
    if (ids.length === 0) return [];
    let positions = [];
    try {
      positions = bot.findBlocks({ matching: ids, maxDistance: radius, count: 16 }) || [];
    } catch {
      positions = [];
    }
    return positions
      .map((p) => ({
        x: p.x,
        y: p.y,
        z: p.z,
        distance: originPos ? Math.round(Math.hypot(p.x + 0.5 - originPos.x, p.y - originPos.y, p.z + 0.5 - originPos.z) * 10) / 10 : 0,
      }))
      .sort((a, b) => a.distance - b.distance);
  }

  async function performSortInventoryAsync(requester) {
    const inv = bot.inventory;
    if (!inv || typeof bot.clickWindow !== 'function') {
      if (requester) safeWhisper(requester, 'Phiên bản bot không hỗ trợ sắp xếp túi đồ.', true);
      return;
    }
    let merges = 0;
    try {
      const slots = inv.slots || [];
      for (let i = 9; i <= 44; i++) {
        const a = slots[i];
        if (!a || !a.name || a.count >= (a.stackSize || 64)) continue;
        for (let j = i + 1; j <= 44; j++) {
          const b = slots[j];
          if (!b || b.name !== a.name || b.count <= 0) continue;
          if (a.count >= (a.stackSize || 64)) break;
          await bot.clickWindow(j, 0, 0);
          await bot.clickWindow(i, 0, 0);
          if (inv.selectedItem) {
            await bot.clickWindow(j, 0, 0);
          }
          merges++;
          if (merges >= 24) break;
        }
        if (merges >= 24) break;
      }
      const msg = merges > 0 ? `Đã gộp gọn ${merges} chồng vật phẩm trong túi!` : 'Túi đồ đã gọn, không có chồng lẻ cần gộp.';
      log('CMD', msg);
      if (requester) safeWhisper(requester, msg, true);
    } catch (err) {
      const msg = `Chưa sắp xếp xong túi đồ: ${err?.message || err}`;
      log('CMD', msg);
      if (requester) safeWhisper(requester, msg, true);
    }
  }

  async function performPillarAsync(height, requester) {
    const items = bot.inventory?.items?.() || [];
    const blockItem = items.find((it) =>
      it && /^(cobblestone|dirt|netherrack|stone|cobbled_deepslate|oak_planks|spruce_planks|birch_planks|andesite|diorite|granite)$/.test(it.name)
    );
    if (!blockItem) {
      const msg = 'Không có block xây (đá/đất/gỗ) trong túi để xây cột!';
      log('CMD', msg);
      if (requester) safeWhisper(requester, msg, true);
      return;
    }
    let placed = 0;
    try {
      await bot.equip(blockItem, 'hand');
      for (let i = 0; i < height; i++) {
        if (!isAlive() || isShuttingDown()) break;
        const p = bot.entity?.position;
        if (!p) break;
        const below = bot.blockAt(p.offset(0, -0.5, 0));
        if (!below || below.name === 'air') break;
        const startY = p.y;
        bot.setControlState('jump', true);
        let waited = 0;
        while (waited < 450 && isAlive() && bot.entity.position.y - startY < 1.02) {
          await new Promise((r) => setTimeout(r, 40));
          waited += 40;
        }
        try {
          await bot.placeBlock(below, { x: 0, y: 1, z: 0 });
          placed++;
        } catch {
          bot.setControlState('jump', false);
          break;
        }
        bot.setControlState('jump', false);
        await new Promise((r) => setTimeout(r, 120));
      }
      const msg = `Đã xây cột lên ${placed}/${height} block.`;
      log('CMD', msg);
      if (requester) safeWhisper(requester, msg, true);
    } catch (err) {
      try {
        bot.setControlState('jump', false);
      } catch {
        // ignore
      }
      const msg = `Lỗi khi xây cột: ${err?.message || err}`;
      log('CMD', msg);
      if (requester) safeWhisper(requester, msg, true);
    }
  }

  async function performPlantAsync(seedName, maxCount, requester) {
    if (typeof bot.findBlocks !== 'function' || typeof bot.placeBlock !== 'function') {
      if (requester) safeWhisper(requester, 'Phiên bản bot không hỗ trợ gieo hạt.', true);
      return;
    }
    const items = bot.inventory?.items?.() || [];
    const seedItem = seedName
      ? findBestInventoryItemByQuery(items, seedName)
      : items.find((it) => it && /seeds|carrot|potato|beetroot_seeds|nether_wart|sapling/.test(it.name));
    if (!seedItem) {
      const msg = seedName
        ? `Không có hạt "${seedName}" trong túi đồ.`
        : 'Không có hạt giống/củ/mầm cây nào trong túi đồ.';
      log('CMD', msg);
      if (requester) safeWhisper(requester, msg, true);
      return;
    }
    const soilNames = seedItem.name.includes('sapling')
      ? ['dirt', 'grass_block', 'podzol']
      : seedItem.name.includes('nether_wart')
        ? ['soul_sand']
        : ['farmland'];
    const soilIds = soilNames
      .map((n) => bot.registry?.blocksByName?.[n]?.id)
      .filter((id) => typeof id === 'number');
    if (soilIds.length === 0) return;

    let planted = 0;
    try {
      await bot.equip(seedItem, 'hand');
      const spots = bot.findBlocks({ matching: soilIds, maxDistance: 6, count: Math.min(32, maxCount * 2) }) || [];
      for (const spot of spots) {
        if (planted >= maxCount || !isAlive() || isShuttingDown()) break;
        const soil = bot.blockAt(spot);
        const above = bot.blockAt(spot.offset(0, 1, 0));
        if (!soil || !above || above.name !== 'air') continue;
        try {
          await bot.placeBlock(soil, { x: 0, y: 1, z: 0 });
          planted++;
          await new Promise((r) => setTimeout(r, 90));
        } catch {
          // skip
        }
      }
      const msg = `Đã gieo ${planted} ${seedItem.name} lên đất trống gần bot.`;
      log('CMD', msg);
      if (requester) safeWhisper(requester, msg, true);
    } catch (err) {
      const msg = `Chưa gieo được hạt: ${err?.message || err}`;
      log('CMD', msg);
      if (requester) safeWhisper(requester, msg, true);
    }
  }

  async function performUseInteractAsync(parsed, requester) {
    try {
      if (parsed.x !== null && typeof bot.activateBlock === 'function') {
        const block = bot.blockAt({ x: parsed.x, y: parsed.y, z: parsed.z });
        if (!block || block.name === 'air') {
          if (requester) safeWhisper(requester, `Không có block tại (${parsed.x}, ${parsed.y}, ${parsed.z}).`, true);
          return;
        }
        await bot.activateBlock(block);
        if (requester) safeWhisper(requester, `Đã tương tác ${block.name} tại (${parsed.x}, ${parsed.y}, ${parsed.z}).`, true);
        return;
      }
      if (typeof bot.blockAtCursor === 'function' && typeof bot.activateBlock === 'function') {
        const cursorBlock = bot.blockAtCursor(4.5);
        if (cursorBlock && cursorBlock.name !== 'air') {
          await bot.activateBlock(cursorBlock);
          if (requester) safeWhisper(requester, `Đã tương tác ${cursorBlock.name} phía trước.`, true);
          return;
        }
      }
      if (typeof bot.activateItem === 'function') {
        bot.activateItem();
        if (requester) safeWhisper(requester, 'Đã sử dụng vật phẩm trên tay chính.', true);
      }
    } catch (err) {
      if (requester) safeWhisper(requester, `Không tương tác được: ${err?.message || err}`, true);
    }
  }

  async function performTakeFromChestAsync(isAll, itemName, count, requester) {
    if (typeof bot.findBlock !== 'function' || typeof bot.openContainer !== 'function') {
      if (requester) safeWhisper(requester, 'Phiên bản bot không hỗ trợ mở rương.', true);
      return;
    }
    const containerIds = ['chest', 'trapped_chest', 'barrel']
      .map((n) => bot.registry?.blocksByName?.[n]?.id)
      .filter((id) => typeof id === 'number');
    const chestBlock = containerIds.length
      ? bot.findBlock({ matching: containerIds, maxDistance: 6 })
      : null;
    if (!chestBlock) {
      const msg = 'Không tìm thấy rương/thùng trong tầm với 6 block để rút đồ.';
      log('CMD', msg);
      if (requester) safeWhisper(requester, msg, true);
      return;
    }
    let container = null;
    try {
      container = await bot.openContainer(chestBlock);
      const items = container.containerItems ? container.containerItems() : [];
      let remaining = count ?? 2304;
      let taken = 0;
      const q = String(itemName || '').toLowerCase();
      for (const it of items) {
        if (!it || it.count <= 0 || remaining <= 0) continue;
        if (!isAll && it.name !== q && !it.name.includes(q)) continue;
        const amt = Math.min(it.count, remaining);
        await container.withdraw(it.type, null, amt);
        taken += amt;
        remaining -= amt;
      }
      const msg = taken > 0
        ? `Đã rút ${taken} ${isAll ? 'vật phẩm' : itemName} từ rương!`
        : `Không thấy ${isAll ? 'đồ nào' : itemName} trong rương gần nhất.`;
      log('CMD', msg);
      if (requester) safeWhisper(requester, msg, true);
    } catch (err) {
      const msg = `Lỗi khi rút đồ từ rương: ${err?.message || err}`;
      log('CMD', msg);
      if (requester) safeWhisper(requester, msg, true);
    } finally {
      try {
        if (container) container.close();
      } catch {
        // ignore
      }
    }
  }

  async function performGiveItemToPlayerAsync(targetEntity, itemQuery, requestedCount, requester) {
    if (!targetEntity || !targetEntity.position || !activeTask) return;
    suppressDroppedPickupUntil = Date.now() + 8000;
    try {
      bot.clearControlStates();
      setManualLookLock(true);
      await bot.lookAt(targetEntity.position.offset(0, 1.38, 0), true);
      let remaining = requestedCount ?? 2304;
      let dropped = 0;
      const q = String(itemQuery || '').toLowerCase();
      const items = (bot.inventory?.items?.() || []).filter((it) => it && (it.name === q || it.name.includes(q)));
      for (const it of items) {
        if (remaining <= 0 || !isAlive() || isShuttingDown()) break;
        const amt = Math.min(it.count, remaining);
        await bot.toss(it.type, null, amt);
        dropped += amt;
        remaining -= amt;
        await new Promise((r) => setTimeout(r, 110));
      }
      const msg = dropped > 0
        ? `Đã giao ${dropped} ${itemQuery} cho ${activeTask.targetPlayer}!`
        : `Không còn ${itemQuery} trong túi để giao.`;
      log('CMD', msg);
      if (requester) safeWhisper(requester, msg, true);
      clearCmdPath(true);
    } catch (err) {
      if (requester) safeWhisper(requester, `Lỗi khi giao đồ: ${err?.message || err}`, true);
      clearCmdPath(true);
    } finally {
      setManualLookLock(false);
    }
  }

  function collectNearbyEntitiesSummary(originPos, radius) {
    const players = [];
    const mobs = [];
    const items = [];
    for (const ent of Object.values(bot.entities || {})) {
      if (!ent || ent === bot.entity || !ent.position) continue;
      const d = Math.hypot(ent.position.x - originPos.x, ent.position.y - originPos.y, ent.position.z - originPos.z);
      if (d > radius) continue;
      const entry = {
        name: ent.username || ent.name || ent.displayName || 'entity',
        type: ent.type || 'unknown',
        distance: Math.round(d * 10) / 10,
        x: Math.floor(ent.position.x),
        y: Math.floor(ent.position.y),
        z: Math.floor(ent.position.z),
      };
      if (ent.type === 'player') players.push(entry);
      else if (ent.name === 'item' || ent.type === 'object') items.push(entry);
      else if (ent.type === 'mob' || ent.type === 'hostile' || ent.type === 'animal') mobs.push(entry);
    }
    players.sort((a, b) => a.distance - b.distance);
    mobs.sort((a, b) => a.distance - b.distance);
    items.sort((a, b) => a.distance - b.distance);
    return {
      radius,
      players: players.slice(0, 16),
      mobs: mobs.slice(0, 16),
      items: items.slice(0, 16),
    };
  }

  async function performBridgeAheadAsync(length, requester) {
    const items = bot.inventory?.items?.() || [];
    const blkItem = items.find((it) => it && /^(cobblestone|dirt|netherrack|stone|cobbled_deepslate|oak_planks|spruce_planks|birch_planks)$/.test(it.name));
    if (!blkItem || typeof bot.placeBlock !== 'function') {
      if (requester) safeWhisper(requester, 'Không có block xây phù hợp để bắc cầu.', true);
      return;
    }
    const yaw = bot.entity?.yaw || 0;
    const fx = -Math.sin(yaw);
    const fz = -Math.cos(yaw);
    const dx = Math.abs(fx) >= Math.abs(fz) ? Math.sign(fx) : 0;
    const dz = dx === 0 ? Math.sign(fz) : 0;
    let placed = 0;
    try {
      await bot.equip(blkItem, 'hand');
      for (let i = 1; i <= length; i++) {
        if (!isAlive() || isShuttingDown()) break;
        const p = bot.entity?.position;
        if (!p) break;
        const tx = Math.floor(p.x) + dx * i;
        const ty = Math.floor(p.y) - 1;
        const tz = Math.floor(p.z) + dz * i;
        const target = bot.blockAt({ x: tx, y: ty, z: tz });
        const ref = bot.blockAt({ x: tx - dx, y: ty, z: tz - dz });
        if (target && target.name === 'air' && ref && ref.name !== 'air') {
          await bot.placeBlock(ref, { x: dx, y: 0, z: dz });
          placed++;
          await new Promise((r) => setTimeout(r, 110));
        } else {
          break;
        }
      }
      const msg = `Đã bắc cầu được ${placed}/${length} block.`;
      log('CMD', msg);
      if (requester) safeWhisper(requester, msg, true);
    } catch (err) {
      if (requester) safeWhisper(requester, `Dừng bắc cầu: ${err?.message || err}`, true);
    }
  }

  async function performDigDownAsync(depth, requester) {
    if (typeof bot.dig !== 'function') {
      if (requester) safeWhisper(requester, 'Phiên bản bot không hỗ trợ đào.', true);
      return;
    }
    let dug = 0;
    try {
      for (let i = 0; i < depth; i++) {
        if (!isAlive() || isShuttingDown()) break;
        const p = bot.entity?.position;
        if (!p) break;
        const bx = Math.floor(p.x);
        const by = Math.floor(p.y) - 1;
        const bz = Math.floor(p.z);
        const below = bot.blockAt({ x: bx, y: by, z: bz });
        const below2 = bot.blockAt({ x: bx, y: by - 1, z: bz });
        if (!below || below.name === 'bedrock' || below.diggable === false) break;
        if (below2 && /^(lava|flowing_lava|water|flowing_water|air|void_air)$/.test(below2.name)) {
          log('CMD', `Dừng đào xuống vì phát hiện ${below2.name} bên dưới!`);
          break;
        }
        if (typeof equipBestToolForBlock === 'function') await equipBestToolForBlock(below);
        await bot.dig(below);
        dug++;
        await new Promise((r) => setTimeout(r, 160));
      }
      const msg = `Đã đào xuống an toàn ${dug}/${depth} block.`;
      log('CMD', msg);
      if (requester) safeWhisper(requester, msg, true);
    } catch (err) {
      if (requester) safeWhisper(requester, `Dừng đào xuống: ${err?.message || err}`, true);
    }
  }

  async function performPlaceTorchAsync(requester) {
    const torch = (bot.inventory?.items?.() || []).find((it) => it && (it.name === 'torch' || it.name === 'soul_torch'));
    if (!torch || typeof bot.placeBlock !== 'function') {
      if (requester) safeWhisper(requester, 'Không có đuốc trong túi đồ.', true);
      return;
    }
    try {
      const p = bot.entity?.position;
      const below = p ? bot.blockAt(p.offset(0, -0.5, 0)) : null;
      if (!below || below.name === 'air') {
        if (requester) safeWhisper(requester, 'Không có mặt đất vững để đặt đuốc.', true);
        return;
      }
      await bot.equip(torch, 'hand');
      await bot.placeBlock(below, { x: 0, y: 1, z: 0 });
      if (requester) safeWhisper(requester, 'Đã đặt đuốc tại vị trí đứng!', true);
    } catch (err) {
      if (requester) safeWhisper(requester, `Không đặt được đuốc: ${err?.message || err}`, true);
    }
  }

  async function performPeekChestAsync(requester) {
    if (typeof bot.findBlock !== 'function' || typeof bot.openContainer !== 'function') {
      if (requester) safeWhisper(requester, 'Phiên bản bot không hỗ trợ mở rương.', true);
      return;
    }
    const ids = ['chest', 'trapped_chest', 'barrel', 'ender_chest']
      .map((n) => bot.registry?.blocksByName?.[n]?.id)
      .filter((id) => typeof id === 'number');
    const block = ids.length ? bot.findBlock({ matching: ids, maxDistance: 6 }) : null;
    if (!block) {
      if (requester) safeWhisper(requester, 'Không thấy rương/thùng nào trong tầm 6 block.', true);
      return;
    }
    let container = null;
    try {
      container = await bot.openContainer(block);
      const items = container.containerItems ? container.containerItems() : [];
      const preview = items.slice(0, 10).map((it) => `${it.name} x${it.count}`).join(', ');
      const msg = items.length ? `Trong rương (${items.length} ô): ${preview}` : 'Rương hiện đang trống.';
      log('CMD', msg);
      if (requester) safeWhisper(requester, msg, true);
    } catch (err) {
      if (requester) safeWhisper(requester, `Không mở được rương: ${err?.message || err}`, true);
    } finally {
      try { if (container) container.close(); } catch { /* ignore */ }
    }
  }

  async function performTrashItemsAsync(specificName, requester) {
    const junkSet = new Set(['rotten_flesh', 'poisonous_potato', 'spider_eye', 'gravel', 'dirt', 'netherrack', 'andesite', 'diorite', 'granite']);
    const items = (bot.inventory?.items?.() || []).filter((it) => {
      if (!it || !it.name) return false;
      if (specificName) return it.name === specificName || it.name.includes(specificName);
      return junkSet.has(it.name);
    });
    if (items.length === 0) {
      if (requester) safeWhisper(requester, 'Không có vật phẩm rác cần vứt.', true);
      return;
    }
    suppressDroppedPickupUntil = Date.now() + 6000;
    let tossed = 0;
    try {
      for (const it of items) {
        await bot.toss(it.type, null, it.count);
        tossed += it.count;
        await new Promise((r) => setTimeout(r, 90));
      }
      const msg = `Đã vứt bỏ ${tossed} vật phẩm rác.`;
      log('CMD', msg);
      if (requester) safeWhisper(requester, msg, true);
    } catch (err) {
      if (requester) safeWhisper(requester, `Lỗi khi vứt rác: ${err?.message || err}`, true);
    }
  }

  async function performShootBowAsync(targetPlayer, requester) {
    const items = bot.inventory?.items?.() || [];
    const bow = items.find((it) => it && it.name === 'bow');
    const arrow = items.find((it) => it && (it.name === 'arrow' || it.name === 'spectral_arrow' || it.name === 'tipped_arrow'));
    if (!bow || !arrow) {
      if (requester) safeWhisper(requester, 'Thiếu cung hoặc mũi tên trong túi đồ.', true);
      return;
    }
    let targetEnt = null;
    if (targetPlayer) {
      targetEnt = findOnlinePlayerEntry(targetPlayer)?.player?.entity || null;
    } else if (bot.entity?.position) {
      let bestD = 28;
      for (const e of Object.values(bot.entities || {})) {
        if (!e || e === bot.entity || e.type !== 'hostile' || !e.position) continue;
        const d = Math.hypot(e.position.x - bot.entity.position.x, e.position.z - bot.entity.position.z);
        if (d < bestD) { bestD = d; targetEnt = e; }
      }
    }
    if (!targetEnt || !targetEnt.position) {
      if (requester) safeWhisper(requester, 'Không tìm thấy mục tiêu để bắn cung.', true);
      return;
    }
    try {
      await bot.equip(bow, 'hand');
      await bot.lookAt(targetEnt.position.offset(0, 1.35, 0), true);
      if (typeof bot.activateItem === 'function') bot.activateItem();
      await new Promise((r) => setTimeout(r, 900));
      if (typeof bot.deactivateItem === 'function') bot.deactivateItem();
      if (requester) safeWhisper(requester, `Đã bắn cung về phía ${targetEnt.username || targetEnt.name || 'mục tiêu'}!`, true);
    } catch (err) {
      if (requester) safeWhisper(requester, `Lỗi khi bắn cung: ${err?.message || err}`, true);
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
    // 0c3. Nhóm tác vụ mở rộng (!follow, !patrol, !assist, !pickup, !hunt, !farm_crops, !fish, !afk)
    // -------------------------------------------------------------------------
    if (activeTask.type === 'follow') {
      const found = findOnlinePlayerEntry(activeTask.targetPlayer);
      if (!found || !found.player?.entity?.position) {
        bot.setControlState('forward', false);
        bot.setControlState('sprint', false);
        return true;
      }
      const tp = found.player.entity.position;
      activeTask.goalPos = { x: tp.x, y: tp.y, z: tp.z };
      const dist = Math.hypot(tp.x - pos.x, tp.z - pos.z);
      if (dist > 3.2 || Math.abs(tp.y - pos.y) > 2.2) {
        navigateTowardTarget(pos, activeTask.goalPos, now, 2.4);
      } else {
        bot.setControlState('forward', false);
        bot.setControlState('sprint', false);
        clearCmdPath();
        const lookYaw = Math.atan2(-(tp.x - pos.x), -(tp.z - pos.z));
        setLookTarget(lookYaw, -0.05);
      }
      return true;
    }

    if (activeTask.type === 'patrol') {
      const wps = activeTask.waypoints || [];
      if (wps.length === 0) return false;
      const wp = wps[activeTask.patrolIndex % wps.length];
      activeTask.goalPos = wp;
      const navSt = navigateTowardTarget(pos, wp, now, 2.2);
      if (navSt === 'arrived' || navSt === 'blocked') {
        activeTask.patrolIndex = (activeTask.patrolIndex + 1) % wps.length;
        clearCmdPath();
      }
      return true;
    }

    if (activeTask.type === 'assist') {
      const ally = findOnlinePlayerEntry(activeTask.targetPlayer);
      const allyPos = ally?.player?.entity?.position || pos;
      activeTask.goalPos = { x: allyPos.x, y: allyPos.y, z: allyPos.z };
      const threat = findHuntableMobNear(allyPos, 'hostile', 12);
      if (threat && threat.position) {
        const dThreat = Math.hypot(threat.position.x - pos.x, threat.position.z - pos.z);
        if (dThreat <= 3.6 && now - (activeTask.lastHitAt || 0) >= 620) {
          activeTask.lastHitAt = now;
          const surv = typeof getSurvivalController === 'function' ? getSurvivalController() : null;
          void surv?.equipBestWeaponFast?.();
          try {
            if (typeof bot.lookAt === 'function' && threat.position.offset) {
              bot.lookAt(threat.position.offset(0, (threat.height || 1.6) * 0.65, 0), true);
            }
            if (typeof bot.attack === 'function') bot.attack(threat);
          } catch {
            // ignore
          }
        } else if (dThreat > 3.2) {
          navigateTowardTarget(pos, threat.position, now, 2.6);
        }
        return true;
      }
      const dAlly = Math.hypot(allyPos.x - pos.x, allyPos.z - pos.z);
      if (dAlly > 4.2) {
        navigateTowardTarget(pos, allyPos, now, 2.8);
      } else {
        bot.setControlState('forward', false);
        bot.setControlState('sprint', false);
      }
      return true;
    }

    if (activeTask.type === 'pickup') {
      const drop = findAnyNearbyDroppedItem(pos, activeTask.radius || 16);
      if (!drop || !drop.position) {
        const msg = 'Đã nhặt xong toàn bộ vật phẩm rơi quanh đây.';
        log('CMD', msg);
        if (activeTask.requester) safeWhisper(activeTask.requester, msg, true);
        activeTask = null;
        clearCmdPath();
        notifyChanged();
        return true;
      }
      activeTask.goalPos = { x: drop.position.x, y: drop.position.y, z: drop.position.z };
      navigateTowardTarget(pos, drop.position, now, 0.7);
      return true;
    }

    if (activeTask.type === 'hunt') {
      const mob = findHuntableMobNear(pos, activeTask.mobType || 'hostile', 28);
      if (!mob || !mob.position) {
        bot.setControlState('forward', false);
        bot.setControlState('sprint', false);
        return true;
      }
      activeTask.goalPos = { x: mob.position.x, y: mob.position.y, z: mob.position.z };
      const dMob = Math.hypot(mob.position.x - pos.x, mob.position.z - pos.z);
      if (dMob <= 3.6 && now - (activeTask.lastHitAt || 0) >= 620) {
        activeTask.lastHitAt = now;
        const surv = typeof getSurvivalController === 'function' ? getSurvivalController() : null;
        void surv?.equipBestWeaponFast?.();
        try {
          if (typeof bot.lookAt === 'function' && mob.position.offset) {
            bot.lookAt(mob.position.offset(0, (mob.height || 1.5) * 0.6, 0), true);
          }
          if (typeof bot.attack === 'function') bot.attack(mob);
        } catch {
          // ignore
        }
      } else if (dMob > 3.1) {
        navigateTowardTarget(pos, mob.position, now, 2.5);
      }
      return true;
    }

    if (activeTask.type === 'farm_crops') {
      if (activeTask.targetCount && activeTask.collected >= activeTask.targetCount) {
        const msg = `Đã thu hoạch đủ ${activeTask.collected}/${activeTask.targetCount} nông sản!`;
        log('CMD', msg);
        if (activeTask.requester) safeWhisper(activeTask.requester, msg, true);
        activeTask = null;
        clearCmdPath();
        notifyChanged();
        return true;
      }
      if (!activeTask.currentCropPos && now - (activeTask.lastScanAt || 0) >= 900) {
        activeTask.lastScanAt = now;
        const crop = findMatureCropNear(pos, activeTask.cropName || 'all', 22);
        if (crop && crop.position) {
          activeTask.currentCropPos = crop.position.clone();
          activeTask.goalPos = { x: crop.position.x + 0.5, y: crop.position.y, z: crop.position.z + 0.5 };
        }
      }
      if (activeTask.currentCropPos) {
        const cp = activeTask.currentCropPos;
        const distCrop = Math.hypot(cp.x + 0.5 - pos.x, cp.z + 0.5 - pos.z);
        if (distCrop <= 3.6) {
          const blk = getBlockSafe(bot, cp.x, cp.y, cp.z);
          activeTask.currentCropPos = null;
          if (blk && blk.name !== 'air') {
            const cropName = blk.name;
            const taskRef = activeTask;
            digBusy = true;
            void (async () => {
              try {
                await bot.dig(blk);
                if (taskRef) taskRef.collected = (taskRef.collected || 0) + 1;
                const seedName = CROP_REPLANT_SEED[cropName];
                if (seedName && typeof bot.placeBlock === 'function') {
                  const inv = bot.inventory?.items?.() || [];
                  const seed = inv.find((it) => it && it.name === seedName);
                  const farmland = getBlockSafe(bot, cp.x, cp.y - 1, cp.z);
                  if (seed && farmland && farmland.name === 'farmland') {
                    await bot.equip(seed, 'hand').catch(() => {});
                    await bot.placeBlock(farmland, { x: 0, y: 1, z: 0 }).catch(() => {});
                  }
                }
              } catch {
                // ignore
              } finally {
                digBusy = false;
              }
            })();
          }
          return true;
        }
        const navSt = navigateTowardTarget(pos, activeTask.goalPos, now, 2.5);
        if (navSt === 'blocked') {
          activeTask.currentCropPos = null;
        }
      }
      return true;
    }

    if (activeTask.type === 'fish') {
      if (activeTask.fishBusy) return true;
      const rod = (bot.inventory?.items?.() || []).find((it) => it && it.name === 'fishing_rod');
      if (!rod) {
        cancelTask('Hết cần câu — dừng lệnh !fish');
        return true;
      }
      activeTask.fishBusy = true;
      const taskId = activeTask.id;
      void (async () => {
        try {
          if (typeof bot.equip === 'function') await bot.equip(rod, 'hand').catch(() => {});
          await bot.fish();
          if (activeTask && activeTask.id === taskId) {
            activeTask.collected = (activeTask.collected || 0) + 1;
          }
        } catch {
          // wait briefly before retry
        } finally {
          if (activeTask && activeTask.id === taskId) {
            setTimeout(() => {
              if (activeTask && activeTask.id === taskId) activeTask.fishBusy = false;
            }, 600);
          }
        }
      })();
      return true;
    }

    if (activeTask.type === 'afk') {
      bot.setControlState('forward', false);
      bot.setControlState('sprint', false);
      bot.setControlState('back', false);
      bot.setControlState('left', false);
      bot.setControlState('right', false);
      bot.setControlState('jump', false);
      if (now - (activeTask.lastAfkMoveAt || 0) >= 9500) {
        activeTask.lastAfkMoveAt = now;
        const gentleYaw = normalizeAngle((bot.entity.yaw || 0) + (Math.random() - 0.5) * 0.4);
        setLookTarget(gentleYaw, (Math.random() - 0.5) * 0.14);
        if (typeof bot.swingArm === 'function') {
          try {
            bot.swingArm('right');
          } catch {
            // ignore
          }
        }
      }
      return true;
    }

    if (activeTask.type === 'circle') {
      const targetEntity = activeTask.targetPlayer ? findOnlinePlayerEntry(activeTask.targetPlayer)?.player?.entity : null;
      const cx = targetEntity?.position?.x ?? activeTask.center.x;
      const cz = targetEntity?.position?.z ?? activeTask.center.z;
      const cy = targetEntity?.position?.y ?? activeTask.center.y;
      if (now - (activeTask.lastStepAt || 0) >= 650) {
        activeTask.lastStepAt = now;
        activeTask.angle = (activeTask.angle + 0.65) % (Math.PI * 2);
      }
      const r = activeTask.radius || 5;
      const gx = cx + Math.cos(activeTask.angle) * r;
      const gz = cz + Math.sin(activeTask.angle) * r;
      const dx = gx - pos.x;
      const dz = gz - pos.z;
      const yaw = Math.atan2(-dx, -dz);
      setLookTarget(yaw, 0);
      bot.setControlState('forward', Math.hypot(dx, dz) > 0.6);
      bot.setControlState('sprint', false);
      if (cy - pos.y > 0.9) bot.setControlState('jump', true);
      else bot.setControlState('jump', false);
      return true;
    }

    if (activeTask.type === 'tunnel') {
      if (activeTask.dugSteps >= activeTask.totalLength) {
        const doneMsg = `Đã đào xong hầm 1x2 dài ${activeTask.totalLength} block hướng ${activeTask.dirLabel}!`;
        log('CMD', doneMsg);
        if (activeTask.requester) safeWhisper(activeTask.requester, doneMsg, true);
        clearCmdPath(true);
        return true;
      }
      if (!activeTask.stepBusy) {
        activeTask.stepBusy = true;
        const taskId = activeTask.id;
        void (async () => {
          try {
            const baseX = Math.floor(pos.x) + activeTask.dx;
            const baseY = Math.floor(pos.y);
            const baseZ = Math.floor(pos.z) + activeTask.dz;
            for (const oy of [1, 0]) {
              if (!isAlive() || isShuttingDown() || !activeTask || activeTask.id !== taskId) break;
              const blk = bot.blockAt({ x: baseX, y: baseY + oy, z: baseZ });
              if (blk && blk.name !== 'air' && blk.name !== 'bedrock' && blk.diggable !== false) {
                if (typeof equipBestToolForBlock === 'function') {
                  await equipBestToolForBlock(blk);
                }
                if (typeof bot.dig === 'function') {
                  await bot.dig(blk);
                }
              }
            }
            if (activeTask && activeTask.id === taskId) {
              activeTask.dugSteps++;
              activeTask.summary = `Đang đào hầm 1x2 hướng ${activeTask.dirLabel} (${activeTask.dugSteps}/${activeTask.totalLength})`;
              // Tiến nhẹ 1 bước vào ô vừa đào
              const yaw = Math.atan2(-activeTask.dx, -activeTask.dz);
              setLookTarget(yaw, 0);
              bot.setControlState('forward', true);
              await new Promise((r) => setTimeout(r, 260));
              bot.setControlState('forward', false);
            }
          } catch (err) {
            if (activeTask && activeTask.id === taskId) {
              log('CMD', `Tạm dừng đào hầm: ${err?.message || err}`);
              clearCmdPath(true);
            }
          } finally {
            if (activeTask && activeTask.id === taskId) activeTask.stepBusy = false;
          }
        })();
      }
      return true;
    }

    if (activeTask.type === 'give_item') {
      const found = findOnlinePlayerEntry(activeTask.targetPlayer);
      if (!found || !found.player?.entity?.position) {
        cancelTask(`Không còn thấy ${activeTask.targetPlayer} gần để giao đồ.`);
        return true;
      }
      const tp = found.player.entity.position;
      const dist = Math.hypot(tp.x - pos.x, tp.z - pos.z);
      if (dist <= 3.2 && !activeTask.giveBusy) {
        activeTask.giveBusy = true;
        void performGiveItemToPlayerAsync(found.player.entity, activeTask.itemQuery, activeTask.requestedCount, activeTask.requester);
        return true;
      }
      navigateTowardTarget(pos, tp, now, 3.0);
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

        // Quét tìm khối mới quanh bot: thấy trong 32 block thì đi thẳng bằng A* 3D ngay
      const searchIntervalMs = activeTask.goalPos ? 600 : 700;
      if (now - lastSearchAt >= searchIntervalMs) {
        lastSearchAt = now;
        const foundBlock = findBestTargetBlock(pos, activeTask.blockId, now, activeTask.blockName);
        if (foundBlock) {
          activeTask.currentMineBlock = foundBlock.position.clone();
          activeTask.distantTargetHint = false;
          activeTask.rayScanMisses = 0;
          activeTask.rayGoalBlockKey = null;
          activeTask.goalPos = {
            x: foundBlock.position.x + 0.5,
            y: foundBlock.position.y,
            z: foundBlock.position.z + 0.5,
          };
          activeTask.lastProgressAt = now;
          activeTask.lastProgressPos = { x: pos.x, z: pos.z };
          clearCmdPath();
          return true;
        }

        // Chưa thấy trong 32 block -> bắn ngay 32 tia radar dày đặc (16..96 block, dừng sớm khi gặp chunk chưa tải)
        if (!activeTask.goalPos) {
          const hint = findDistantTargetHint(pos, activeTask.blockId, activeTask.blockName);
          if (hint) {
            activeTask.distantTargetHint = true;
            activeTask.rayScanMisses = 0;
            activeTask.rayGoalBlockKey = hint.blockPos
              ? `${hint.blockPos.x},${hint.blockPos.y},${hint.blockPos.z}`
              : `${Math.floor(hint.x)},${Math.floor(hint.y)},${Math.floor(hint.z)}`;
            activeTask.goalPos = { x: hint.x, y: hint.y, z: hint.z };
            activeTask.lastProgressAt = now;
            activeTask.lastProgressPos = { x: pos.x, z: pos.z };
            clearCmdPath();
            log(
              'CMD',
              `Tia quét xa bắt được ${activeTask.blockName} hướng ${hint.compass} (${Math.floor(hint.x)}, ${Math.floor(hint.y)}, ${Math.floor(hint.z)}, cách ~${hint.dist} block) — đi thẳng tới bằng A* 3D.`
            );
            return true;
          }

          // Không thấy ở cả 32 block lẫn 32 tia xa 96 block -> DỪNG HẲN, TUYỆT ĐỐI KHÔNG đi hướng vô định!
          bot.setControlState('forward', false);
          bot.setControlState('sprint', false);
          activeTask.rayScanMisses = (activeTask.rayScanMisses || 0) + 1;
          if (activeTask.rayScanMisses === 1) {
            log(
              'CMD',
              `Không thấy ${activeTask.blockName} trong phạm vi quét 96 block — bot đứng chờ quét lại, không đi lang thang vô định.`
            );
          }
          if (activeTask.rayScanMisses >= 4) {
            if (activeTask.collected > 0 && activeTask.requester) {
              activeTask.state = 'delivering';
              activeTask.summary = `Hết ${activeTask.blockName} quanh đây — mang ${activeTask.collected} đã đào về giao cho ${activeTask.requester}`;
              log('CMD', activeTask.summary);
              notifyChanged();
            } else {
              const req = activeTask.requester;
              const name = activeTask.blockName;
              const msg = `Không tìm thấy ${name} trong phạm vi quét tia 96 block (các chunk đã nạp). Đã dừng lệnh để tránh đi vô định.`;
              log('CMD', msg);
              if (req) safeWhisper(req, msg, true);
              cancelTask(msg);
            }
            return true;
          }
          lastSearchAt = now + 1100; // Nghỉ nhẹ rồi bắn lại tia để chờ chunk mới nạp
          return true;
        }
      }

      if (activeTask.goalPos) {
        const navSt = navigateTowardTarget(pos, activeTask.goalPos, now, 2.6);
        const stuckTooLong =
          now - (activeTask.lastProgressAt || now) > 6000 &&
          Math.hypot(
            pos.x - (activeTask.lastProgressPos?.x ?? pos.x),
            pos.z - (activeTask.lastProgressPos?.z ?? pos.z)
          ) < 0.8;

        if (navSt === 'blocked' || stuckTooLong) {
          const gx = Math.floor(activeTask.goalPos.x);
          const gy = Math.floor(activeTask.goalPos.y);
          const gz = Math.floor(activeTask.goalPos.z);
          unreachableBlocks.set(`${gx},${gy},${gz}`, now + 30000);
          if (activeTask.rayGoalBlockKey) {
            unreachableBlocks.set(activeTask.rayGoalBlockKey, now + 30000);
          }
          activeTask.goalPos = null;
          activeTask.rayGoalBlockKey = null;
          activeTask.distantTargetHint = false;
          lastSearchAt = 0; // Quét ngay mục tiêu khác ở tick kế tiếp
          bot.setControlState('forward', false);
          bot.setControlState('sprint', false);
        } else if (navSt === 'arrived') {
          activeTask.goalPos = null;
          activeTask.rayGoalBlockKey = null;
          activeTask.distantTargetHint = false;
          lastSearchAt = 0;
        } else if (
          Math.hypot(
            pos.x - (activeTask.lastProgressPos?.x ?? pos.x),
            pos.z - (activeTask.lastProgressPos?.z ?? pos.z)
          ) >= 0.8
        ) {
          activeTask.lastProgressAt = now;
          activeTask.lastProgressPos = { x: pos.x, z: pos.z };
        }
      } else {
        bot.setControlState('forward', false);
        bot.setControlState('sprint', false);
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
  COMMAND_REGISTRY,
  COMMAND_HELP_CATALOG,
  UNBREAKABLE_OR_INVALID_BLOCKS,
};
