'use strict';

/**
 * Mô-đun giao hàng công khai kiểu Shipper (miễn phí giao dịch, mở cho mọi người chơi)
 * Quy trình:
 *  1. Người gửi gõ `!ship <tên_người_nhận>` (hoặc `!giaohang`, `!gui`)
 *  2. Bot chạy tới người gửi -> chụp ảnh kho đồ gốc (baselineCounts) -> nhắc người gửi ném đồ cần giao
 *  3. Bot liên tục tính chính xác phần chênh lệch (delta = current - baseline) cho từng loại vật phẩm:
 *     - VD: bot có sẵn 3 thịt thối, người gửi ném thêm 3 thịt thối -> sổ ghi đúng 3 miếng của người gửi!
 *     - Nếu người gửi gõ `!thuhoi` -> bot trả lại ĐÚNG 3 miếng vừa nhận, tuyệt đối giữ nguyên 3 miếng của bot.
 *  4. Khi người gửi gõ `!xacnhan` -> khóa sổ hàng (cargoManifest) và chạy tới người nhận thả đúng số hàng đó.
 *  5. Nếu người nhận thoát server giữa chừng -> giữ hàng an toàn trong kho đồ (không vứt ra đất), chờ quay lại
 *     hoặc trả lại người gửi nếu người gửi yêu cầu `!thuhoi`.
 */

const {
  normalizeAngle,
  findPath3D,
  isDirectionSafeStep,
} = require('./navigation3d');

const PLAYER_NAME_REGEX = /^[A-Za-z0-9_]{3,16}$/;
const COLLECT_TIMEOUT_MS = 95 * 1000;

function stripDiacriticsLower(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'd')
    .toLowerCase()
    .trim();
}

/**
 * Phân tích lệnh shipper công khai từ chat Minecraft (bắt buộc có dấu ! ở đầu).
 */
function parseShipperChatCommand(rawInput) {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed || !trimmed.startsWith('!') || trimmed.length > 120) {
    return null;
  }

  const tokens = trimmed.slice(1).trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return null;

  const verb = stripDiacriticsLower(tokens[0]);

  if (verb === 'ship' || verb === 'giaohang' || verb === 'gui' || verb === 'chuyenhang') {
    const recipient = tokens[1] ? String(tokens[1]).trim() : '';
    if (!recipient || !PLAYER_NAME_REGEX.test(recipient)) {
      return {
        action: 'ship_invalid',
        error: 'Cú pháp: !ship <ten_nguoi_nhan> (tên hợp lệ 3-16 ký tự).',
      };
    }
    return { action: 'ship', recipient };
  }

  if (verb === 'xacnhan' || verb === 'confirm' || verb === 'ok' || verb === 'guihang') {
    return { action: 'confirm' };
  }

  if (verb === 'thuhoi' || verb === 'hoantra' || verb === 'huyship' || verb === 'cancelship') {
    return { action: 'recall' };
  }

  return null;
}

/**
 * Chụp bản đồ số lượng từng loại vật phẩm hiện có trong kho đồ bot.
 * Key = `${type}:${name}` để đối chiếu chính xác từng món.
 */
function snapshotInventoryMap(bot) {
  const map = new Map();
  if (!bot.inventory || typeof bot.inventory.items !== 'function') return map;
  const items = bot.inventory.items();
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (!it || typeof it.count !== 'number' || it.count <= 0) continue;
    const key = `${it.type}:${it.name}`;
    const prev = map.get(key);
    if (prev) {
      prev.count += it.count;
    } else {
      map.set(key, { type: it.type, name: it.name, count: it.count });
    }
  }
  return map;
}

/**
 * Tính chính xác danh sách vật phẩm CHÊNH LỆCH (chỉ những gì tăng thêm so với baseline ban đầu).
 */
function computeInventoryDelta(baselineMap, currentMap) {
  const delta = [];
  for (const [key, cur] of currentMap.entries()) {
    const baseCount = baselineMap.get(key)?.count || 0;
    const diff = cur.count - baseCount;
    if (diff > 0) {
      delta.push({ type: cur.type, name: cur.name, count: diff });
    }
  }
  return delta;
}

function summarizeCargo(items) {
  if (!items || items.length === 0) return '0 món';
  const totalCount = items.reduce((acc, it) => acc + it.count, 0);
  const preview = items
    .slice(0, 3)
    .map((it) => `${it.count} ${it.name}`)
    .join(', ');
  return items.length > 3 ? `${preview} (+${items.length - 3} loại, tổng ${totalCount})` : preview;
}

function createShipperController(bot, deps) {
  const {
    log,
    isAlive,
    isShuttingDown,
    setManualLookLock,
    setLookTarget,
    triggerShortJump,
    getHomePos,
    isHelperBot = false,
    onForwardOverflowOrder,
    onOrderStatusUpdate,
  } = deps;

  let activeOrder = null;
  let activePath = [];
  let pathIndex = 0;
  let lastPathPlanAt = 0;
  let waypointStartedAt = 0;
  let tossBusy = false;
  let lastIdleAt = Date.now();
  const lastKnownPos = new Map();
  const senderCooldown = new Map();

  function clearPath() {
    activePath = [];
    pathIndex = 0;
  }

  function emitStatus() {
    if (typeof onOrderStatusUpdate === 'function') {
      onOrderStatusUpdate(getPublicState());
    }
  }

  function safeWhisper(playerName, text) {
    if (!playerName || !PLAYER_NAME_REGEX.test(playerName)) return;
    const cleanText = String(text || '')
      .replace(/[\r\n\t]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 140);
    if (!cleanText) return;
    try {
      // Dùng /msg ngắn gọn để phản hồi riêng cho đúng người yêu cầu
      bot.chat(`/msg ${playerName} ${cleanText}`);
    } catch {
      // ignore if server disables /msg
    }
  }

  function doFriendlyNod() {
    try {
      bot.setControlState('sprint', false);
      bot.setControlState('sneak', true);
      setTimeout(() => {
        try {
          bot.setControlState('sneak', false);
        } catch {
          // ignore
        }
      }, 240);
    } catch {
      // ignore
    }
  }

  function updateKnownPlayers() {
    if (!bot.players) return;
    for (const [name, p] of Object.entries(bot.players)) {
      if (!name || name === bot.username) continue;
      if (p?.entity?.position) {
        lastKnownPos.set(name.toLowerCase(), {
          name,
          x: p.entity.position.x,
          y: p.entity.position.y,
          z: p.entity.position.z,
        });
      }
    }
  }

  function findOnlinePlayer(nameHint) {
    if (!bot.players || !nameHint) return null;
    const lower = nameHint.toLowerCase();
    for (const [name, p] of Object.entries(bot.players)) {
      if (name.toLowerCase() === lower) {
        return { name, player: p };
      }
    }
    return null;
  }

  function getPublicState() {
    if (!activeOrder) return null;
    return {
      orderId: activeOrder.orderId,
      sender: activeOrder.sender,
      recipient: activeOrder.recipient,
      stage: activeOrder.stage,
      cargoSummary: summarizeCargo(activeOrder.cargo),
      totalItems: activeOrder.cargo.reduce((s, it) => s + it.count, 0),
      waitingOffline: Boolean(activeOrder.waitingOffline),
      startedAt: activeOrder.startedAt,
      isHelperBot,
    };
  }

  function getActiveGoalForMap() {
    if (!activeOrder || !activeOrder.goalPos) return null;
    const stageLabel =
      activeOrder.stage === 'going_to_sender'
        ? `Shipper: đi lấy hàng từ ${activeOrder.sender}`
        : activeOrder.stage === 'collecting'
          ? `Shipper: đang nhận hàng (${summarizeCargo(activeOrder.cargo)}) — chờ !xacnhan`
          : activeOrder.stage === 'delivering'
            ? `Shipper: giao ${summarizeCargo(activeOrder.cargo)} cho ${activeOrder.recipient}`
            : activeOrder.stage === 'returning'
              ? `Shipper: hoàn trả ${summarizeCargo(activeOrder.cargo)} cho ${activeOrder.sender}`
              : `Shipper: giữ ${summarizeCargo(activeOrder.cargo)} chờ ${activeOrder.waitingFor || 'người chơi'} quay lại`;
    return {
      type: 'shipper',
      label: stageLabel,
      state: activeOrder.stage,
      x: Math.round(activeOrder.goalPos.x * 10) / 10,
      y: Math.round(activeOrder.goalPos.y * 10) / 10,
      z: Math.round(activeOrder.goalPos.z * 10) / 10,
    };
  }

  function getActivePathForMap() {
    if (!activeOrder || activePath.length === 0) return [];
    const out = [];
    for (let i = pathIndex; i < activePath.length && out.length < 14; i++) {
      out.push([
        Math.round(activePath[i].x * 10) / 10,
        Math.round(activePath[i].z * 10) / 10,
      ]);
    }
    return out;
  }

  /**
   * Nhận một đơn giao hàng đã được phân công (trực tiếp từ chat hoặc từ hàng đợi server.ts).
   */
  function acceptOrder(order) {
    if (!order || !order.sender || !order.recipient) return false;
    if (activeOrder) return false;

    updateKnownPlayers();
    const senderInfo = findOnlinePlayer(order.sender);
    const senderPos =
      senderInfo?.player?.entity?.position ||
      lastKnownPos.get(order.sender.toLowerCase()) ||
      null;

    activeOrder = {
      orderId: order.orderId || `S${Date.now().toString().slice(-4)}`,
      sender: senderInfo?.name || order.sender,
      recipient: order.recipient,
      stage: 'going_to_sender', // going_to_sender | collecting | delivering | returning | waiting_offline
      baselineMap: null,
      cargo: [],
      goalPos: senderPos ? { x: senderPos.x, y: senderPos.y, z: senderPos.z } : null,
      collectStartedAt: 0,
      waitingOffline: false,
      waitingFor: null,
      waitingAction: null, // 'delivering' | 'returning'
      startedAt: Date.now(),
    };
    clearPath();
    log(
      'SHIPPER',
      `Nhận đơn #${activeOrder.orderId}: lấy hàng từ ${activeOrder.sender} -> giao miễn phí cho ${activeOrder.recipient}.`
    );
    safeWhisper(
      activeOrder.sender,
      `Đã nhận đơn #${activeOrder.orderId}: đang chạy tới bạn lấy hàng giao miễn phí cho ${activeOrder.recipient}.`
    );
    emitStatus();
    return true;
  }

  /**
   * Xử lý tin nhắn chat công khai từ bất kỳ người chơi nào trên máy chủ.
   * Trả về true nếu tin nhắn là lệnh shipper (đã được xử lý).
   */
  function handlePublicChat(username, message) {
    if (!username || username === bot.username) return false;
    const parsed = parseShipperChatCommand(message);
    if (!parsed) return false;

    const now = Date.now();
    const prevAt = senderCooldown.get(username.toLowerCase()) || 0;
    if (now - prevAt < 1000) return true;
    senderCooldown.set(username.toLowerCase(), now);

    if (parsed.action === 'ship_invalid') {
      log('SHIPPER', `${username} nhập sai cú pháp giao hàng: ${parsed.error}`);
      if (!isHelperBot) {
        safeWhisper(username, 'Từ chối: sai cú pháp. Hãy dùng !ship <tên_người_nhận>.');
      }
      return true;
    }

    if (parsed.action === 'ship') {
      // Bot phụ (overflow shipper) CHỈ nhận đơn mới do máy chủ điều phối qua __SHIP_ASSIGN__ để tránh 2 bot tranh cùng 1 đơn!
      if (isHelperBot) {
        return true;
      }
      if (parsed.recipient.toLowerCase() === username.toLowerCase()) {
        log('SHIPPER', `Bỏ qua đơn của ${username} (không thể tự giao cho chính mình).`);
        safeWhisper(username, 'Từ chối: không thể tự giao hàng cho chính bạn.');
        return true;
      }
      if (parsed.recipient.toLowerCase() === String(bot.username || '').toLowerCase()) {
        log('SHIPPER', `Bỏ qua đơn của ${username} (người nhận trùng tên bot).`);
        safeWhisper(username, 'Từ chối: không thể chọn bot làm người nhận hàng.');
        return true;
      }

      // Nếu bot này đang rảnh -> nhận luôn đơn ngay!
      if (!activeOrder) {
        acceptOrder({
          orderId: `S${Date.now().toString().slice(-4)}`,
          sender: username,
          recipient: parsed.recipient,
        });
        return true;
      }

      // Nếu chính người đang có đơn gọi lại -> báo từ chối trùng lặp
      if (activeOrder.sender.toLowerCase() === username.toLowerCase()) {
        log('SHIPPER', `${username} đã có đơn #${activeOrder.orderId} đang xử lý.`);
        safeWhisper(username, `Từ chối: bạn đang có đơn #${activeOrder.orderId} chưa hoàn tất.`);
        return true;
      }

      // Bot này đang bận -> chuyển đơn sang hàng đợi trung tâm trên server để tự cử bot shipper thứ 2!
      if (!isHelperBot && typeof onForwardOverflowOrder === 'function') {
        log(
          'SHIPPER',
          `Bot chính đang bận đơn #${activeOrder.orderId} — chuyển đơn của ${username} -> ${parsed.recipient} lên hàng đợi cử thêm bot shipper!`
        );
        safeWhisper(
          username,
          `Đã nhận yêu cầu giao cho ${parsed.recipient} vào hàng đợi, đang cử thêm bot tới lấy hàng.`
        );
        onForwardOverflowOrder({ sender: username, recipient: parsed.recipient });
      } else {
        safeWhisper(username, 'Từ chối: bot đang bận đơn khác, vui lòng thử lại sau ít phút.');
      }
      return true;
    }

    if (parsed.action === 'confirm') {
      if (!activeOrder || activeOrder.sender.toLowerCase() !== username.toLowerCase()) {
        if (!isHelperBot) {
          safeWhisper(username, 'Từ chối: bạn chưa có đơn giao hàng nào đang chờ xác nhận.');
        }
        return true;
      }
      if (activeOrder.stage !== 'collecting') {
        safeWhisper(username, 'Từ chối: đơn của bạn hiện chưa ở bước chờ xác nhận.');
        return true;
      }

      // Chốt chính xác phần chênh lệch vật phẩm vừa nhận
      const curMap = snapshotInventoryMap(bot);
      activeOrder.cargo = computeInventoryDelta(activeOrder.baselineMap, curMap);

      if (activeOrder.cargo.length === 0) {
        log('SHIPPER', `${username} gọi !xacnhan nhưng chưa thấy vật phẩm nào được thả vào bot.`);
        safeWhisper(username, 'Từ chối: chưa thấy món hàng nào. Hãy ném đồ cho tôi rồi gõ !xacnhan (hoặc !thuhoi).');
        return true;
      }

      activeOrder.stage = 'delivering';
      activeOrder.waitingOffline = false;
      clearPath();
      log(
        'SHIPPER',
        `Đơn #${activeOrder.orderId} đã xác nhận miễn phí: đang mang ${summarizeCargo(activeOrder.cargo)} tới giao cho ${activeOrder.recipient}!`
      );
      safeWhisper(username, `Đã nhận xác nhận đơn #${activeOrder.orderId}: đang giao miễn phí tới ${activeOrder.recipient}.`);
      emitStatus();
      return true;
    }

    if (parsed.action === 'recall') {
      if (!activeOrder || activeOrder.sender.toLowerCase() !== username.toLowerCase()) {
        if (!isHelperBot) {
          safeWhisper(username, 'Từ chối: hiện không có đơn giao hàng nào của bạn để thu hồi.');
        }
        return true;
      }

      // Cho phép thu hồi khi đang gom hàng, đang đi giao hoặc đang chờ người nhận offline!
      if (activeOrder.stage === 'going_to_sender') {
        log('SHIPPER', `${username} đã hủy đơn #${activeOrder.orderId} trước khi giao hàng.`);
        safeWhisper(username, `Đã nhận yêu cầu hủy đơn #${activeOrder.orderId}.`);
        finishOrder('cancelled');
        return true;
      }

      if (activeOrder.stage === 'collecting' && activeOrder.baselineMap) {
        const curMap = snapshotInventoryMap(bot);
        activeOrder.cargo = computeInventoryDelta(activeOrder.baselineMap, curMap);
      }

      if (activeOrder.cargo.length === 0) {
        log('SHIPPER', `${username} gọi !thuhoi nhưng chưa đưa món nào — hủy đơn #${activeOrder.orderId}.`);
        safeWhisper(username, `Đã nhận yêu cầu hủy đơn #${activeOrder.orderId} (chưa nhận món nào).`);
        finishOrder('cancelled');
        return true;
      }

      activeOrder.stage = 'returning';
      activeOrder.waitingOffline = false;
      clearPath();
      log(
        'SHIPPER',
        `${username} yêu cầu !thuhoi — đang quay lại trả ĐÚNG ${summarizeCargo(activeOrder.cargo)} (không đụng đồ gốc của bot).`
      );
      safeWhisper(username, `Đã nhận yêu cầu thu hồi đơn #${activeOrder.orderId}: đang quay lại trả đúng đồ bạn đã gửi.`);
      emitStatus();
      return true;
    }

    return false;
  }

  function finishOrder(reason) {
    const finishedId = activeOrder?.orderId || null;
    activeOrder = null;
    clearPath();
    lastIdleAt = Date.now();
    try {
      bot.clearControlStates();
    } catch {
      // ignore
    }
    if (finishedId) {
      log('SHIPPER', `Hoàn tất đơn #${finishedId} (${reason}).`);
    }
    emitStatus();
  }

  function enterWaitingOffline(whoName, nextStage) {
    if (!activeOrder) return;
    activeOrder.waitingOffline = true;
    activeOrder.waitingFor = whoName;
    activeOrder.waitingAction = nextStage;
    activeOrder.stage = 'waiting_offline';
    clearPath();

    const anchor =
      lastKnownPos.get(whoName.toLowerCase()) ||
      getHomePos?.() ||
      (bot.entity?.position
        ? { x: bot.entity.position.x, y: bot.entity.position.y, z: bot.entity.position.z }
        : null);
    if (anchor) {
      activeOrder.goalPos = { x: anchor.x, y: anchor.y, z: anchor.z };
    }

    log(
      'SHIPPER',
      `${whoName} đang thoát server hoặc ở quá xa — giữ an toàn ${summarizeCargo(activeOrder.cargo)} trong kho đồ chờ quay lại!`
    );
    emitStatus();
  }

  function onPlayerJoined(player) {
    if (!player?.username || !activeOrder) return;
    if (
      activeOrder.stage === 'waiting_offline' &&
      activeOrder.waitingFor &&
      player.username.toLowerCase() === activeOrder.waitingFor.toLowerCase()
    ) {
      activeOrder.waitingOffline = false;
      activeOrder.stage = activeOrder.waitingAction || 'delivering';
      clearPath();
      log('SHIPPER', `${player.username} đã vào lại server — tiếp tục ${activeOrder.stage === 'returning' ? 'hoàn trả' : 'giao'} đơn #${activeOrder.orderId}!`);
      emitStatus();
    }
  }

  function onPlayerLeft(player) {
    if (!player?.username || !activeOrder) return;
    const leftLower = player.username.toLowerCase();
    if (
      activeOrder.stage === 'delivering' &&
      leftLower === activeOrder.recipient.toLowerCase()
    ) {
      enterWaitingOffline(activeOrder.recipient, 'delivering');
    } else if (
      activeOrder.stage === 'returning' &&
      leftLower === activeOrder.sender.toLowerCase()
    ) {
      enterWaitingOffline(activeOrder.sender, 'returning');
    } else if (
      activeOrder.stage === 'collecting' &&
      leftLower === activeOrder.sender.toLowerCase()
    ) {
      if (activeOrder.baselineMap) {
        activeOrder.cargo = computeInventoryDelta(activeOrder.baselineMap, snapshotInventoryMap(bot));
      }
      if (activeOrder.cargo.length > 0) {
        enterWaitingOffline(activeOrder.sender, 'returning');
      } else {
        finishOrder('sender_left_empty');
      }
    }
  }

  /**
   * Thả ĐÚNG các vật phẩm trong danh sách cargo (tuyệt đối không thả đồ gốc của bot!).
   */
  async function tossExactCargoToPlayer(targetEntity, targetName, isRefund) {
    if (tossBusy || !activeOrder || !targetEntity?.position) return;
    tossBusy = true;
    const orderId = activeOrder.orderId;
    const itemsToDrop = activeOrder.cargo.map((it) => ({ ...it }));

    try {
      bot.clearControlStates();
      setManualLookLock(true);

      await bot.lookAt(targetEntity.position.offset(0, 1.15, 0), false);
      await new Promise((r) => setTimeout(r, 180 + Math.floor(Math.random() * 140)));

      if (!isAlive() || isShuttingDown() || !activeOrder || activeOrder.orderId !== orderId) return;

      let totalTossed = 0;
      for (let i = 0; i < itemsToDrop.length; i++) {
        if (!isAlive() || isShuttingDown() || !activeOrder || activeOrder.orderId !== orderId) break;
        const entry = itemsToDrop[i];
        let remaining = entry.count;
        if (remaining <= 0) continue;

        const matchingStacks = bot.inventory
          .items()
          .filter((it) => it.type === entry.type && it.name === entry.name);

        for (let s = 0; s < matchingStacks.length && remaining > 0; s++) {
          const qty = Math.min(matchingStacks[s].count, remaining);
          if (qty <= 0) continue;
          await bot.toss(matchingStacks[s].type, null, qty);
          remaining -= qty;
          totalTossed += qty;
          await new Promise((r) => setTimeout(r, 220 + Math.floor(Math.random() * 140)));
        }
      }

      log(
        'SHIPPER',
        isRefund
          ? `Đã hoàn trả đúng ${totalTossed} vật phẩm cho ${targetName} (giữ nguyên đồ gốc của bot).`
          : `Đã giao thành công ${totalTossed} vật phẩm đơn #${orderId} cho ${targetName}!`
      );
      safeWhisper(
        targetName,
        isRefund
          ? 'Đã hoàn trả đúng số đồ bạn vừa đưa.'
          : `Đã giao hàng từ ${activeOrder.sender}. Chúc chơi vui!`
      );
      finishOrder(isRefund ? 'refunded' : 'delivered');
    } catch (err) {
      log('SHIPPER', `Lỗi khi thả hàng cho ${targetName}: ${err?.message || err}. Sẽ thử lại.`);
    } finally {
      setManualLookLock(false);
      tossBusy = false;
    }
  }

  function navigateToward(pos, targetPos, now, stopRadius = 2.2) {
    const dx = targetPos.x - pos.x;
    const dz = targetPos.z - pos.z;
    const distXZ = Math.hypot(dx, dz);

    if (distXZ <= stopRadius) {
      bot.setControlState('forward', false);
      bot.setControlState('sprint', false);
      clearPath();
      return 'arrived';
    }

    if (activePath.length > 0 && pathIndex < activePath.length) {
      while (pathIndex < activePath.length) {
        const wp = activePath[pathIndex];
        if (Math.hypot(wp.x - pos.x, wp.z - pos.z) <= 0.98 && Math.abs(wp.y - pos.y) <= 1.4) {
          pathIndex++;
          waypointStartedAt = now;
        } else {
          break;
        }
      }

      if (pathIndex < activePath.length) {
        if (waypointStartedAt > 0 && now - waypointStartedAt > 4200) {
          clearPath();
        } else {
          const wp = activePath[pathIndex];
          const moveYaw = Math.atan2(-(wp.x - pos.x), -(wp.z - pos.z));
          const nearCheck = isDirectionSafeStep(bot, pos, moveYaw, 0.75, false);
          if (!nearCheck.safe) {
            clearPath();
          } else {
            setLookTarget(moveYaw, Math.max(-0.4, Math.min(0.4, (wp.y - pos.y) * 0.25)));
            const signedErr = normalizeAngle(moveYaw - bot.entity.yaw);
            const absErr = Math.abs(signedErr);
            bot.setControlState('sneak', false);
            bot.setControlState('back', false);
            if (absErr > 1.2) {
              const goLeft = signedErr > 0;
              bot.setControlState('forward', false);
              bot.setControlState('sprint', false);
              bot.setControlState('left', goLeft);
              bot.setControlState('right', !goLeft);
            } else {
              bot.setControlState('left', false);
              bot.setControlState('right', false);
              bot.setControlState('forward', true);
              bot.setControlState('sprint', distXZ > 5 && nearCheck.kind === 'flat' && absErr < 0.4);
            }
            if ((nearCheck.kind === 'step_up' || wp.y > pos.y + 0.45) && bot.entity.onGround) {
              triggerShortJump(230);
            }
            return 'moving';
          }
        }
      } else {
        clearPath();
      }
    }

    if (now - lastPathPlanAt >= 750) {
      lastPathPlanAt = now;
      const hopDist = Math.min(distXZ, 14);
      const ratio = hopDist / Math.max(0.001, distXZ);
      const subTarget = {
        x: pos.x + dx * ratio,
        y: targetPos.y ?? pos.y,
        z: pos.z + dz * ratio,
      };
      const plan = findPath3D(bot, pos, subTarget, {
        avoidCaves: false,
        maxNodes: 120,
        maxRange: 16,
        goalRadius: Math.min(stopRadius, 1.5),
      });
      if (plan.waypoints.length > 0) {
        activePath = plan.waypoints;
        pathIndex = 0;
        waypointStartedAt = now;
        return 'moving';
      }

      const directYaw = Math.atan2(-dx, -dz);
      const angles = [0, 0.45, -0.45, 0.9, -0.9, 1.35, -1.35];
      for (let i = 0; i < angles.length; i++) {
        const candYaw = normalizeAngle(directYaw + angles[i]);
        const check = isDirectionSafeStep(bot, pos, candYaw, 0.85, false);
        if (check.safe) {
          setLookTarget(candYaw, check.kind === 'step_up' ? -0.18 : 0.02);
          bot.setControlState('sneak', false);
          bot.setControlState('back', false);
          bot.setControlState('left', false);
          bot.setControlState('right', false);
          bot.setControlState('forward', true);
          bot.setControlState('sprint', false);
          if (check.kind === 'step_up' && bot.entity.onGround) {
            triggerShortJump(230);
          }
          return 'moving';
        }
      }
    }
    return 'moving';
  }

  function findNearbyDroppedItem(pos) {
    if (!bot.entities) return null;
    let best = null;
    let bestDist = 4.5;
    for (const ent of Object.values(bot.entities)) {
      if (!ent?.position) continue;
      const isItem = ent.name === 'item' || ent.type === 'object' || ent.displayName === 'Item';
      if (!isItem || ent.name === 'experience_orb') continue;
      const d = Math.hypot(ent.position.x - pos.x, ent.position.z - pos.z);
      const dy = Math.abs(ent.position.y - pos.y);
      if (d < bestDist && dy <= 2.2) {
        bestDist = d;
        best = ent;
      }
    }
    return best;
  }

  /**
   * Vòng lặp điều khiển Shipper (trả về true khi đang xử lý đơn hàng).
   */
  function tick(pos, now) {
    updateKnownPlayers();
    if (!activeOrder) return false;
    if (tossBusy) return true;

    // 1. Đang chạy tới người gửi hàng
    if (activeOrder.stage === 'going_to_sender') {
      const found = findOnlinePlayer(activeOrder.sender);
      if (!found) {
        log('SHIPPER', `Người gửi ${activeOrder.sender} đã thoát server trước khi nhận hàng — hủy đơn.`);
        finishOrder('sender_offline');
        return true;
      }
      const ent = found.player?.entity;
      if (!ent?.position) {
        const known = lastKnownPos.get(activeOrder.sender.toLowerCase());
        if (!known) {
          log('SHIPPER', `Người gửi ${activeOrder.sender} ở ngoài tầm tải chunk — tạm hủy đơn #${activeOrder.orderId}.`);
          safeWhisper(activeOrder.sender, 'Từ chối: bạn đang ở quá xa tầm nhìn của tôi. Hãy lại gần hơn rồi gõ lại !ship.');
          finishOrder('sender_out_of_range');
          return true;
        }
        activeOrder.goalPos = known;
      } else {
        activeOrder.goalPos = { x: ent.position.x, y: ent.position.y, z: ent.position.z };
      }

      const navSt = navigateToward(pos, activeOrder.goalPos, now, 2.5);
      if (navSt === 'arrived') {
        activeOrder.stage = 'collecting';
        activeOrder.collectStartedAt = now;
        // Chụp chính xác kho đồ gốc của bot TRƯỚC KHI nhận hàng!
        activeOrder.baselineMap = snapshotInventoryMap(bot);
        activeOrder.cargo = [];
        doFriendlyNod();
        log(
          'SHIPPER',
          `Đã tới chỗ ${activeOrder.sender} — đã lưu sổ kho gốc, chờ nhận đồ rồi người gửi gõ !xacnhan (hoặc !thuhoi).`
        );
        safeWhisper(
          activeOrder.sender,
          `Tôi đã tới! Hãy ném đồ cần giao cho ${activeOrder.recipient}, xong gõ !xacnhan (miễn phí) hoặc !thuhoi.`
        );
        emitStatus();
      }
      return true;
    }

    // 2. Đang đứng nhận đồ từ người gửi & theo dõi chính xác phần chênh lệch (delta)
    if (activeOrder.stage === 'collecting') {
      const curMap = snapshotInventoryMap(bot);
      const nextDelta = computeInventoryDelta(activeOrder.baselineMap, curMap);
      const prevSummary = summarizeCargo(activeOrder.cargo);
      const nextSummary = summarizeCargo(nextDelta);
      activeOrder.cargo = nextDelta;
      if (prevSummary !== nextSummary && nextDelta.length > 0) {
        log('SHIPPER', `Đã nhặt vào đơn #${activeOrder.orderId}: ${nextSummary} (chờ ${activeOrder.sender} gõ !xacnhan hoặc !thuhoi).`);
        emitStatus();
      }

      // Nếu người gửi thả đồ hơi xa 1 chút (1-4 block), tự bước lại nhặt hộ!
      const drop = findNearbyDroppedItem(pos);
      if (drop && drop.position) {
        const dd = Math.hypot(drop.position.x - pos.x, drop.position.z - pos.z);
        if (dd > 0.7 && dd < 4.2) {
          navigateToward(pos, drop.position, now, 0.7);
          return true;
        }
      }

      // Nhìn về phía người gửi cho tự nhiên
      const senderFound = findOnlinePlayer(activeOrder.sender);
      if (senderFound?.player?.entity?.position) {
        const sp = senderFound.player.entity.position;
        setLookTarget(Math.atan2(-(sp.x - pos.x), -(sp.z - pos.z)), -0.05);
      }
      bot.setControlState('forward', false);
      bot.setControlState('sprint', false);

      // Quá 95 giây không xác nhận -> nếu có đồ thì trả lại người gửi (hoặc giữ chờ nếu offline), không thì hủy
      if (now - activeOrder.collectStartedAt >= COLLECT_TIMEOUT_MS) {
        if (activeOrder.cargo.length > 0) {
          activeOrder.stage = 'returning';
          log('SHIPPER', `Hết thời gian chờ !xacnhan cho đơn #${activeOrder.orderId} — tự hoàn trả đồ cho ${activeOrder.sender}.`);
          safeWhisper(activeOrder.sender, `Hết thời gian chờ !xacnhan đơn #${activeOrder.orderId}, tôi đang hoàn trả lại đồ cho bạn.`);
          emitStatus();
        } else {
          log('SHIPPER', `Hết thời gian chờ đồ đơn #${activeOrder.orderId} — hủy đơn.`);
          safeWhisper(activeOrder.sender, `Hết thời gian chờ nhận đồ đơn #${activeOrder.orderId}, đã tự hủy đơn.`);
          finishOrder('timeout_empty');
        }
      }
      return true;
    }

    // 3. Đang giao hàng tới người nhận HOẶC hoàn trả về người gửi
    if (activeOrder.stage === 'delivering' || activeOrder.stage === 'returning') {
      const isRefund = activeOrder.stage === 'returning';
      const targetName = isRefund ? activeOrder.sender : activeOrder.recipient;
      const found = findOnlinePlayer(targetName);

      if (!found) {
        enterWaitingOffline(targetName, activeOrder.stage);
        return true;
      }

      const ent = found.player?.entity;
      if (ent?.position) {
        activeOrder.goalPos = { x: ent.position.x, y: ent.position.y, z: ent.position.z };
        const dist3D = Math.hypot(ent.position.x - pos.x, ent.position.y - pos.y, ent.position.z - pos.z);
        if (dist3D <= 2.9) {
          void tossExactCargoToPlayer(ent, found.name, isRefund);
          return true;
        }
        navigateToward(pos, activeOrder.goalPos, now, 2.3);
        return true;
      }

      const known = lastKnownPos.get(targetName.toLowerCase());
      if (known) {
        activeOrder.goalPos = known;
        const st = navigateToward(pos, known, now, 2.6);
        if (st === 'arrived') {
          enterWaitingOffline(targetName, activeOrder.stage);
        }
        return true;
      }

      enterWaitingOffline(targetName, activeOrder.stage);
      return true;
    }

    // 4. Đang giữ hàng an toàn chờ người nhận/người gửi quay lại
    if (activeOrder.stage === 'waiting_offline') {
      const found = activeOrder.waitingFor ? findOnlinePlayer(activeOrder.waitingFor) : null;
      if (found?.player?.entity?.position) {
        activeOrder.waitingOffline = false;
        activeOrder.stage = activeOrder.waitingAction || 'delivering';
        clearPath();
        emitStatus();
        return true;
      }
      if (activeOrder.goalPos) {
        const dist = Math.hypot(activeOrder.goalPos.x - pos.x, activeOrder.goalPos.z - pos.z);
        if (dist > 3.2) {
          navigateToward(pos, activeOrder.goalPos, now, 2.5);
          return true;
        }
      }
      bot.setControlState('forward', false);
      bot.setControlState('sprint', false);
      return true;
    }

    return false;
  }

  function resetOnDeath() {
    tossBusy = false;
    clearPath();
    if (activeOrder) {
      const prevOrder = activeOrder;
      log('SHIPPER', `Nhân vật vừa chết — tạm hủy đơn #${prevOrder.orderId}.`);
      safeWhisper(prevOrder.sender, `Đơn #${prevOrder.orderId} bị hủy do bot vừa chết trên đường.`);
      activeOrder = null;
      emitStatus();
    }
  }

  return {
    acceptOrder,
    handlePublicChat,
    onPlayerJoined,
    onPlayerLeft,
    tick,
    isBusy: () => Boolean(activeOrder || tossBusy),
    getIdleDurationMs: () => (activeOrder ? 0 : Date.now() - lastIdleAt),
    getPublicState,
    getActiveGoalForMap,
    getActivePathForMap,
    resetOnDeath,
  };
}

module.exports = {
  createShipperController,
  parseShipperChatCommand,
  snapshotInventoryMap,
  computeInventoryDelta,
};
