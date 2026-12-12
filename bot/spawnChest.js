'use strict';

/**
 * Mô-đun lấy thức ăn từ Rương Khởi Đầu tại khu vực Spawn (Spawn Food Chest)
 * - Khi bot còn ít thức ăn trong kho đồ (< 6 món) và đang rảnh, bot tự tìm rương/thùng (chest, barrel, trapped_chest)
 *   trong bán kính 16 block quanh điểm spawn.
 * - Nếu chủ server đã đặt rương có thịt/thức ăn: bot tới mở rương, rút tối đa 16 món (để phần cho bot/người khác)
 *   rồi đóng rương sạch sẽ -> đủ đồ ăn thì bot không cần chủ động đi săn Zombie lấy thịt thối!
 * - Nếu chưa đặt rương hoặc rương hết thức ăn: đánh dấu chưa có nguồn rương (chờ 90s mới kiểm tra lại) để bot
 *   tự chuyển sang săn Zombie lấy thịt thối như bình thường.
 */

const {
  normalizeAngle,
  getBlockSafe,
  findPath3D,
  isDirectionSafeStep,
} = require('./navigation3d');

const CHEST_BLOCK_NAMES = new Set(['chest', 'trapped_chest', 'barrel']);

const HARMFUL_SPAWN_FOODS = new Set([
  'spider_eye',
  'pufferfish',
  'poisonous_potato',
  'chorus_fruit',
  'suspicious_stew',
]);

const SPAWN_FOOD_PRIORITY = [
  'golden_carrot',
  'cooked_beef',
  'cooked_porkchop',
  'cooked_mutton',
  'cooked_salmon',
  'rabbit_stew',
  'cooked_chicken',
  'cooked_cod',
  'cooked_rabbit',
  'baked_potato',
  'pumpkin_pie',
  'bread',
  'mushroom_stew',
  'beetroot_soup',
  'golden_apple',
  'enchanted_golden_apple',
  'honey_bottle',
  'apple',
  'carrot',
  'beef',
  'porkchop',
  'mutton',
  'rabbit',
  'cod',
  'salmon',
  'melon_slice',
  'sweet_berries',
  'glow_berries',
  'cookie',
  'potato',
  'beetroot',
  'dried_kelp',
  'tropical_fish',
  'chicken',
  'rotten_flesh',
];

const SPAWN_FOOD_SET = new Set(SPAWN_FOOD_PRIORITY);

function isSafeEdibleFood(bot, itemName) {
  if (!itemName || HARMFUL_SPAWN_FOODS.has(itemName)) return false;
  if (SPAWN_FOOD_SET.has(itemName)) return true;
  return Boolean(bot.registry?.foodsByName?.[itemName]);
}

function countInventoryFood(bot) {
  if (!bot.inventory || typeof bot.inventory.items !== 'function') return 0;
  let total = 0;
  const items = bot.inventory.items();
  for (let i = 0; i < items.length; i++) {
    if (isSafeEdibleFood(bot, items[i].name)) {
      total += items[i].count;
    }
  }
  return total;
}

function createSpawnChestRefiller(bot, deps) {
  const {
    log,
    isAlive,
    isShuttingDown,
    setManualLookLock,
    setLookTarget,
    triggerShortJump,
    getHomePos,
  } = deps;

  let activeChestPos = null;
  let activePath = [];
  let pathIndex = 0;
  let lastPathPlanAt = 0;
  let openingBusy = false;
  let nextCheckAllowedAt = 0;
  let hasAvailableChestFood = false;
  let missingLoggedOnce = false;

  function clearPath() {
    activePath = [];
    pathIndex = 0;
  }

  function findNearestSpawnChest(spawnPos) {
    if (!spawnPos || typeof bot.findBlocks !== 'function') return null;
    const blocksByName = bot.registry?.blocksByName;
    if (!blocksByName) return null;

    const chestIds = [];
    for (const name of CHEST_BLOCK_NAMES) {
      if (blocksByName[name]?.id !== undefined) {
        chestIds.push(blocksByName[name].id);
      }
    }
    if (chestIds.length === 0) return null;

    const candidates = bot.findBlocks({
      point: spawnPos,
      matching: chestIds,
      maxDistance: 16,
      count: 8,
    });
    if (!candidates || candidates.length === 0) return null;

    let best = null;
    let bestDist = Infinity;
    for (let i = 0; i < candidates.length; i++) {
      const c = candidates[i];
      const d = Math.hypot(c.x - spawnPos.x, c.y - spawnPos.y, c.z - spawnPos.z);
      if (d < bestDist) {
        bestDist = d;
        best = c;
      }
    }
    return best;
  }

  async function openAndWithdrawFood(chestPos) {
    if (openingBusy || !chestPos) return;
    openingBusy = true;

    try {
      bot.clearControlStates();
      setManualLookLock(true);

      const blk = getBlockSafe(bot, chestPos.x, chestPos.y, chestPos.z);
      if (!blk || !CHEST_BLOCK_NAMES.has(blk.name)) {
        activeChestPos = null;
        hasAvailableChestFood = false;
        nextCheckAllowedAt = Date.now() + 90000;
        return;
      }

      await bot.lookAt(blk.position.offset(0.5, 0.5, 0.5), false);
      await new Promise((r) => setTimeout(r, 140 + Math.floor(Math.random() * 120)));

      if (!isAlive() || isShuttingDown()) return;

      const container = await bot.openContainer(blk);
      let takenTotal = 0;
      const currentFood = countInventoryFood(bot);
      let needToTake = Math.max(0, 16 - currentFood);

      try {
        const chestItems = container.containerItems();
        // Rút theo thứ tự ưu tiên thức ăn ngon trước, thịt thối sau
        for (let p = 0; p < SPAWN_FOOD_PRIORITY.length && needToTake > 0; p++) {
          const foodName = SPAWN_FOOD_PRIORITY[p];
          for (let i = 0; i < chestItems.length && needToTake > 0; i++) {
            const it = chestItems[i];
            if (!it || it.name !== foodName || it.count <= 0) continue;
            const takeQty = Math.min(it.count, needToTake);
            await container.withdraw(it.type, null, takeQty);
            takenTotal += takeQty;
            needToTake -= takeQty;
            await new Promise((r) => setTimeout(r, 150 + Math.floor(Math.random() * 120)));
          }
        }
      } finally {
        try {
          container.close();
        } catch {
          // ignore
        }
      }

      if (takenTotal > 0) {
        hasAvailableChestFood = true;
        missingLoggedOnce = false;
        log(
          'FOOD',
          `Đã lấy ${takenTotal} thức ăn từ rương khởi đầu tại spawn (tổng trong túi: ${countInventoryFood(bot)}) — ưu tiên giữ sức, hạn chế đánh quái khi không cần.`
        );
        nextCheckAllowedAt = Date.now() + 45000;
      } else {
        hasAvailableChestFood = false;
        log('FOOD', 'Rương tại spawn hiện chưa có thịt/thức ăn — chuyển về chế độ săn Zombie lấy thịt thối khi cần.');
        nextCheckAllowedAt = Date.now() + 90000;
      }
    } catch (err) {
      hasAvailableChestFood = false;
      nextCheckAllowedAt = Date.now() + 75000;
      log('FOOD', `Không mở được rương thức ăn tại spawn (${err?.message || 'bị cản'}) — sẽ tự kiếm thịt thối khi đói.`);
    } finally {
      activeChestPos = null;
      clearPath();
      setManualLookLock(false);
      openingBusy = false;
    }
  }

  function tick(pos, now) {
    if (!isAlive() || isShuttingDown() || !pos) return false;
    if (openingBusy) return true;

    const foodCount = countInventoryFood(bot);

    // Nếu đã có đủ thức ăn (>= 6 món) thì không cần đi mở rương
    if (foodCount >= 6) {
      activeChestPos = null;
      clearPath();
      return false;
    }

    // Nếu đang trên đường tới rương tại spawn
    if (activeChestPos) {
      const dist3D = Math.hypot(
        activeChestPos.x + 0.5 - pos.x,
        activeChestPos.y + 0.5 - (pos.y + 1.2),
        activeChestPos.z + 0.5 - pos.z
      );
      if (dist3D <= 3.3) {
        void openAndWithdrawFood(activeChestPos);
        return true;
      }

      if (activePath.length > 0 && pathIndex < activePath.length) {
        while (pathIndex < activePath.length) {
          const wp = activePath[pathIndex];
          if (Math.hypot(wp.x - pos.x, wp.z - pos.z) <= 0.98 && Math.abs(wp.y - pos.y) <= 1.4) {
            pathIndex++;
          } else {
            break;
          }
        }
        if (pathIndex < activePath.length) {
          const wp = activePath[pathIndex];
          const moveYaw = Math.atan2(-(wp.x - pos.x), -(wp.z - pos.z));
          const nearCheck = isDirectionSafeStep(bot, pos, moveYaw, 0.75, false);
          if (nearCheck.safe) {
            setLookTarget(moveYaw, Math.max(-0.4, Math.min(0.4, (wp.y - pos.y) * 0.25)));
            bot.setControlState('sneak', false);
            bot.setControlState('back', false);
            bot.setControlState('left', false);
            bot.setControlState('right', false);
            bot.setControlState('forward', true);
            bot.setControlState('sprint', false);
            if ((nearCheck.kind === 'step_up' || wp.y > pos.y + 0.45) && bot.entity.onGround) {
              triggerShortJump(230);
            }
            return true;
          }
          clearPath();
        }
      }

      if (now - lastPathPlanAt >= 900) {
        lastPathPlanAt = now;
        const plan = findPath3D(bot, pos, {
          x: activeChestPos.x + 0.5,
          y: activeChestPos.y,
          z: activeChestPos.z + 0.5,
        }, {
          avoidCaves: false,
          maxNodes: 110,
          maxRange: 18,
          goalRadius: 2.4,
        });
        if (plan.waypoints.length > 0) {
          activePath = plan.waypoints;
          pathIndex = 0;
          return true;
        }
        // Không đi tới rương được -> bỏ qua tạm 90s
        activeChestPos = null;
        hasAvailableChestFood = false;
        nextCheckAllowedAt = now + 90000;
        return false;
      }
      return true;
    }

    // Chưa tới lúc quét lại rương
    if (now < nextCheckAllowedAt) return false;

    const spawnPos = getHomePos?.();
    if (!spawnPos) return false;

    // Chỉ đi lấy đồ ở rương spawn nếu đang ở trong phạm vi 45 block quanh spawn
    const distFromSpawn = Math.hypot(pos.x - spawnPos.x, pos.z - spawnPos.z);
    if (distFromSpawn > 45) {
      nextCheckAllowedAt = now + 45000;
      return false;
    }

    const chestPos = findNearestSpawnChest(spawnPos);
    if (!chestPos) {
      hasAvailableChestFood = false;
      nextCheckAllowedAt = now + 90000;
      if (!missingLoggedOnce) {
        missingLoggedOnce = true;
        log('FOOD', 'Chưa thấy rương thức ăn đặt quanh spawn — bot sẽ tự săn Zombie lấy thịt thối khi cần.');
      }
      return false;
    }

    activeChestPos = chestPos;
    lastPathPlanAt = 0;
    clearPath();
    log('FOOD', `Phát hiện rương khởi đầu tại (${chestPos.x}, ${chestPos.y}, ${chestPos.z}) — đang lại kiểm tra lấy thức ăn...`);
    return true;
  }

  function resetOnSpawn() {
    activeChestPos = null;
    openingBusy = false;
    nextCheckAllowedAt = Date.now() + 4500; // đợi 4.5s sau spawn rồi mới kiểm tra rương
    clearPath();
  }

  /**
   * Trả về true nếu bot đã có nguồn đồ ăn ổn định từ rương spawn (>= 6 món)
   * để bot không cần chủ động đi săn Zombie kiếm thịt thối (chỉ tự vệ khi Zombie tiến sát).
   */
  function hasStableSpawnFood() {
    return hasAvailableChestFood && countInventoryFood(bot) >= 6;
  }

  return {
    tick,
    resetOnSpawn,
    isBusy: () => Boolean(activeChestPos || openingBusy),
    hasStableSpawnFood,
    countInventoryFood: () => countInventoryFood(bot),
  };
}

module.exports = {
  createSpawnChestRefiller,
  countInventoryFood,
};
