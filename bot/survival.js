'use strict';

const { Vec3 } = require('vec3');

const LOG_NAMES = new Set([
  'oak_log',
  'birch_log',
  'spruce_log',
  'jungle_log',
  'acacia_log',
  'dark_oak_log',
  'mangrove_log',
  'cherry_log',
]);

const STONE_MINE_NAMES = new Set([
  'stone',
  'cobblestone',
  'deepslate',
  'cobbled_deepslate',
  'andesite',
  'diorite',
  'granite',
]);

const SOFT_SURFACE_NAMES = new Set([
  'grass_block',
  'dirt',
  'coarse_dirt',
  'podzol',
  'rooted_dirt',
  'sand',
  'gravel',
  'clay',
]);

const HOSTILE_MOB_NAMES = new Set([
  'zombie',
  'husk',
  'drowned',
  'zombie_villager',
  'skeleton',
  'stray',
  'spider',
  'cave_spider',
  'pillager',
  'vindicator',
  'silverfish',
  'slime',
  'witch',
  'phantom',
  'bogged',
  'breeze',
]);

const ROTTEN_FLESH_SOURCES = new Set([
  'zombie',
  'husk',
  'drowned',
  'zombie_villager',
]);

const GOOD_FOOD_NAMES = new Set([
  'cooked_beef',
  'cooked_porkchop',
  'cooked_mutton',
  'cooked_chicken',
  'cooked_rabbit',
  'cooked_cod',
  'cooked_salmon',
  'bread',
  'baked_potato',
  'golden_carrot',
  'apple',
  'carrot',
  'melon_slice',
  'sweet_berries',
  'cookie',
  'pumpkin_pie',
  'beef',
  'porkchop',
  'mutton',
  'chicken',
]);

const WEAPON_PRIORITY = [
  'netherite_sword',
  'diamond_sword',
  'iron_sword',
  'stone_sword',
  'golden_sword',
  'wooden_sword',
  'stone_axe',
  'wooden_axe',
];

const PICKAXE_PRIORITY = [
  'netherite_pickaxe',
  'diamond_pickaxe',
  'iron_pickaxe',
  'stone_pickaxe',
  'wooden_pickaxe',
];

const AXE_PRIORITY = [
  'netherite_axe',
  'diamond_axe',
  'iron_axe',
  'stone_axe',
  'wooden_axe',
];

const SHOVEL_PRIORITY = [
  'netherite_shovel',
  'diamond_shovel',
  'iron_shovel',
  'stone_shovel',
  'wooden_shovel',
];

function randomBetween(min, max) {
  return min + Math.random() * (max - min);
}

function randomInt(min, max) {
  return Math.floor(randomBetween(min, max + 1));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function createSurvivalController(bot, deps) {
  const {
    config,
    log,
    isAlive,
    isShuttingDown,
    normalizeAngle,
    probeColumn3D,
    getBlockSafe,
    isHazardBlock,
    isWaterBlock,
    isSolidBlock,
    isPassableBlock,
    triggerShortJump,
    setLookTarget,
    setHomePos,
  } = deps;

  let spawnOrigin = null;
  let roamBearing = randomBetween(-Math.PI, Math.PI);
  let roamStartedAt = 0;
  let lastRoamMilestone = 0;
  let roamCompleted = false;

  let craftingTablePos = null;
  let lastStageLogged = '';
  let asyncTaskBusy = false;
  let nextActionAt = 0;
  let nextEatRetryAt = 0;
  let lastAttackAt = 0;
  let nextAttackCooldownMs = 800;
  let combatStrafeDir = 0;
  let combatStrafeUntil = 0;
  let postCombatLootUntil = 0;
  let activeMobId = null;

  // Lưu block bị bảo vệ/lỗi đào để không thử lặp vô hạn (tối đa 48 phần tử)
  const ignoredBlockKeys = new Set();
  function markBlockIgnored(pos) {
    if (!pos) return;
    const key = `${Math.floor(pos.x)},${Math.floor(pos.y)},${Math.floor(pos.z)}`;
    ignoredBlockKeys.add(key);
    if (ignoredBlockKeys.size > 48) {
      const first = ignoredBlockKeys.values().next().value;
      if (first) ignoredBlockKeys.delete(first);
    }
  }
  function isBlockIgnored(pos) {
    if (!pos) return false;
    return ignoredBlockKeys.has(`${Math.floor(pos.x)},${Math.floor(pos.y)},${Math.floor(pos.z)}`);
  }

  function logStageOnce(stage, message) {
    if (lastStageLogged !== stage) {
      lastStageLogged = stage;
      log('SURVIVAL', message);
    }
  }

  // ---------------------------------------------------------------------------
  // Tiện ích túi đồ & chế tạo
  // ---------------------------------------------------------------------------
  function countItemsByPredicate(pred) {
    try {
      return bot.inventory
        .items()
        .filter(pred)
        .reduce((sum, item) => sum + item.count, 0);
    } catch {
      return 0;
    }
  }

  function countItem(name) {
    return countItemsByPredicate((i) => i.name === name);
  }

  function countLogs() {
    return countItemsByPredicate((i) => LOG_NAMES.has(i.name));
  }

  function countPlanks() {
    return countItemsByPredicate((i) => i.name.endsWith('_planks'));
  }

  function countCobblestone() {
    return countItemsByPredicate(
      (i) => i.name === 'cobblestone' || i.name === 'cobbled_deepslate' || i.name === 'blackstone'
    );
  }

  function hasItem(name) {
    return countItem(name) > 0;
  }

  function hasFullStoneToolset() {
    return (
      hasItem('stone_sword') &&
      hasItem('stone_pickaxe') &&
      hasItem('stone_axe') &&
      hasItem('stone_shovel')
    );
  }

  function hasAnyPickaxe() {
    return PICKAXE_PRIORITY.some((name) => hasItem(name));
  }

  function hasCombatWeapon() {
    return WEAPON_PRIORITY.some((name) => hasItem(name));
  }

  function isNightTime() {
    const t = bot.time?.timeOfDay;
    if (typeof t !== 'number') return false;
    return t >= 12500 && t <= 23500;
  }

  async function equipBestFromList(priorityList) {
    try {
      const items = bot.inventory.items();
      for (const name of priorityList) {
        const found = items.find((i) => i.name === name);
        if (found) {
          if (bot.heldItem && bot.heldItem.name === found.name) return true;
          await bot.equip(found, 'hand');
          return true;
        }
      }
    } catch {
      // ignore
    }
    return false;
  }

  function getItemId(name) {
    try {
      return bot.registry?.itemsByName?.[name]?.id ?? null;
    } catch {
      return null;
    }
  }

  async function craftItemByName(itemName, count = 1, craftingTableBlock = null) {
    const id = getItemId(itemName);
    if (!id) return false;
    try {
      const recipes = bot.recipesFor(id, null, 1, craftingTableBlock);
      if (!recipes || recipes.length === 0) return false;
      await bot.craft(recipes[0], count, craftingTableBlock);
      return true;
    } catch {
      return false;
    }
  }

  // ---------------------------------------------------------------------------
  // Lái địa hình 3D siêu nhẹ tới một tọa độ hoặc hướng mong muốn
  // ---------------------------------------------------------------------------
  function steerTowardYaw3D(desiredYaw, allowSprint = false) {
    if (!bot.entity || !bot.entity.position) return false;
    const pos = bot.entity.position;
    const offsetsDeg = [0, 22, -22, 48, -48, 78, -78, 115, -115];

    let best = null;
    for (let i = 0; i < offsetsDeg.length; i++) {
      const yaw = normalizeAngle(desiredYaw + (offsetsDeg[i] * Math.PI) / 180);
      const fx = -Math.sin(yaw);
      const fz = -Math.cos(yaw);
      let simY = Math.floor(pos.y);
      let score = -Math.abs(offsetsDeg[i]) * 0.45;
      let firstKind = 'flat';
      let steps = 0;

      for (let s = 0; s < 3; s++) {
        const dist = s === 0 ? 0.95 : s === 1 ? 1.9 : 2.85;
        const col = probeColumn3D(bot, pos.x + fx * dist, simY, pos.z + fz * dist);
        if (s === 0) firstKind = col.kind;

        if (col.kind === 'hazard') {
          score = -1000;
          steps = 0;
          break;
        }
        if (col.kind === 'blocked' || col.kind === 'deep_drop' || col.kind === 'water') {
          if (s === 0) {
            score = -500;
            steps = 0;
          } else {
            score -= (3 - s) * 16;
          }
          break;
        }
        steps++;
        score += 22;
        if (col.kind === 'step_up') score -= 3;
        if (col.kind === 'step_down') score -= 5;
        simY = col.nextY;
      }

      if (!best || score > best.score) {
        best = { yaw, score, firstKind, steps };
      }
    }

    if (!best || best.steps === 0) {
      bot.setControlState('forward', false);
      bot.setControlState('sprint', false);
      return false;
    }

    setLookTarget(best.yaw, best.firstKind === 'step_up' ? -0.18 : 0.02);
    const yawErr = Math.abs(normalizeAngle(best.yaw - bot.entity.yaw));

    bot.setControlState('sneak', false);
    bot.setControlState('back', false);
    bot.setControlState('left', false);
    bot.setControlState('right', false);

    if (yawErr > 1.15) {
      bot.setControlState('forward', false);
      bot.setControlState('sprint', false);
      return true;
    }

    bot.setControlState('forward', true);
    bot.setControlState('sprint', allowSprint && best.steps >= 3 && best.firstKind === 'flat' && yawErr < 0.35);

    if (best.firstKind === 'step_up' && bot.entity.onGround) {
      triggerShortJump(260);
    }
    return true;
  }

  function steerTowardPoint(targetPos, allowSprint = false) {
    if (!bot.entity || !bot.entity.position || !targetPos) return false;
    const dx = targetPos.x - bot.entity.position.x;
    const dz = targetPos.z - bot.entity.position.z;
    const desiredYaw = Math.atan2(-dx, -dz);
    return steerTowardYaw3D(desiredYaw, allowSprint);
  }

  // ---------------------------------------------------------------------------
  // 1. Tự động ăn khi đói (ưu tiên đồ ăn ngon, hết thì ăn thịt thối)
  // ---------------------------------------------------------------------------
  function findEdibleFood() {
    try {
      const items = bot.inventory.items();
      const foodLevel = typeof bot.food === 'number' ? bot.food : 20;
      const healthLevel = typeof bot.health === 'number' ? bot.health : 20;

      if (foodLevel <= 16) {
        const goodFood = items.find((i) => GOOD_FOOD_NAMES.has(i.name));
        if (goodFood) return goodFood;
      }

      if (foodLevel <= 14 || (healthLevel <= 14 && foodLevel < 18)) {
        const rotten = items.find((i) => i.name === 'rotten_flesh');
        if (rotten) return rotten;
      }
    } catch {
      // ignore
    }
    return null;
  }

  async function tryAutoEat() {
    const foodItem = findEdibleFood();
    if (!foodItem) return false;
    if (Date.now() < nextEatRetryAt) return false;

    asyncTaskBusy = true;
    try {
      bot.clearControlStates();
      await bot.equip(foodItem, 'hand');
      log('FOOD', `Đói (${bot.food}/20) — đang ăn ${foodItem.name}...`);
      await bot.consume();
      log('FOOD', `Đã ăn xong ${foodItem.name} (độ no hiện tại: ${bot.food}/20).`);
      nextEatRetryAt = Date.now() + 2500;
      return true;
    } catch {
      nextEatRetryAt = Date.now() + 4000;
      return false;
    } finally {
      asyncTaskBusy = false;
    }
  }

  // ---------------------------------------------------------------------------
  // 2. Nhặt vật phẩm rơi gần (thịt thối, gỗ, đá cuội...)
  // ---------------------------------------------------------------------------
  function findNearbyDroppedItem(maxDist = 6.5) {
    if (!bot.entity || !bot.entity.position) return null;
    try {
      return bot.nearestEntity((e) => {
        if (!e || !e.position) return false;
        const isItem = e.name === 'item' || e.type === 'object' || e.displayName === 'Item';
        if (!isItem || e.name === 'experience_orb') return false;
        const dist = e.position.distanceTo(bot.entity.position);
        const dy = Math.abs(e.position.y - bot.entity.position.y);
        return dist <= maxDist && dy <= 2.5;
      });
    } catch {
      return null;
    }
  }

  // ---------------------------------------------------------------------------
  // 3. Hệ thống đánh quái kiểu người chơi bình thường (chậm, tự nhiên, tránh Creeper)
  // ---------------------------------------------------------------------------
  function findNearbyCreeper(maxDist = 5.5) {
    if (!bot.entity || !bot.entity.position) return null;
    try {
      return bot.nearestEntity((e) => {
        if (!e || !e.position || e.name !== 'creeper') return false;
        return e.position.distanceTo(bot.entity.position) <= maxDist;
      });
    } catch {
      return null;
    }
  }

  function findCombatTarget() {
    if (!config.enableMobCombat || !bot.entity || !bot.entity.position) return null;

    const pos = bot.entity.position;
    const readyToHunt =
      hasCombatWeapon() &&
      (!config.enableSurvivalCraft || hasFullStoneToolset() || isNightTime());

    const hungryNeedsFlesh =
      (typeof bot.food === 'number' && bot.food <= 14) && countItem('rotten_flesh') < 4;

    // Tự vệ trong 7.5 block mọi lúc; chủ động đi săn xa tới 18 block vào buổi tối hoặc lúc rảnh/đói khi đã có đồ
    const searchRadius = readyToHunt && (isNightTime() || hungryNeedsFlesh || hasFullStoneToolset()) ? 18 : 7.5;

    let bestMob = null;
    let bestScore = -999;

    for (const id of Object.keys(bot.entities)) {
      const e = bot.entities[id];
      if (!e || e === bot.entity || !e.position || !e.name) continue;
      if (!HOSTILE_MOB_NAMES.has(e.name)) continue;

      const dist = e.position.distanceTo(pos);
      const dy = Math.abs(e.position.y - pos.y);
      if (dist > searchRadius || dy > 4.0) continue;

      let score = 40 - dist * 2.2;
      // Ưu tiên Zombie/Husk/Drowned để lấy thịt thối
      if (ROTTEN_FLESH_SOURCES.has(e.name)) {
        score += hungryNeedsFlesh || isNightTime() ? 14 : 6;
      }
      // Giữ mục tiêu đang đánh để không giật tâm qua lại giữa nhiều quái
      if (activeMobId !== null && e.id === activeMobId) {
        score += 12;
      }

      if (score > bestScore) {
        bestScore = score;
        bestMob = e;
      }
    }

    return bestMob;
  }

  function handleMobCombatTick() {
    if (!config.enableMobCombat || !bot.entity || !bot.entity.position) return false;
    const pos = bot.entity.position;
    const now = Date.now();

    // Ưu tiên lùi xa khỏi Creeper để tránh nổ
    const creeper = findNearbyCreeper(5.5);
    if (creeper && creeper.position) {
      const dx = pos.x - creeper.position.x;
      const dz = pos.z - creeper.position.z;
      const awayYaw = Math.atan2(-dx, -dz);
      logStageOnce('FLEE_CREEPER', 'Phát hiện Creeper gần — đang lùi ra khoảng cách an toàn.');
      steerTowardYaw3D(awayYaw, true);
      return true;
    }

    const mob = findCombatTarget();
    if (!mob || !mob.position) {
      if (activeMobId !== null) {
        // Vừa đánh xong quái -> dành 3.5 giây đi nhặt thịt thối rơi gần đó
        activeMobId = null;
        postCombatLootUntil = now + 3500;
        bot.setControlState('left', false);
        bot.setControlState('right', false);
        bot.setControlState('back', false);
      }

      // Nhặt thịt thối / vật phẩm rơi sau khi hạ quái
      if (now < postCombatLootUntil) {
        const drop = findNearbyDroppedItem(6.5);
        if (drop && drop.position) {
          logStageOnce('LOOT_MOB', 'Đang đi nhặt vật phẩm / thịt thối sau khi đánh quái...');
          steerTowardPoint(drop.position, false);
          return true;
        }
      }
      return false;
    }

    if (activeMobId !== mob.id) {
      activeMobId = mob.id;
      log('COMBAT', `Phát hiện ${mob.name} cách ${mob.position.distanceTo(pos).toFixed(1)} block — đang từ từ tiếp cận.`);
      // Cầm vũ khí với độ trễ tự nhiên
      equipBestFromList(WEAPON_PRIORITY).catch(() => {});
    }

    const dx = mob.position.x - pos.x;
    const dz = mob.position.z - pos.z;
    const dy = mob.position.y + (mob.height || 1.8) * 0.62 - (pos.y + 1.62);
    const dist = Math.hypot(dx, dz);

    // Ngắm hơi lệch nhẹ tự nhiên (không khóa tâm chết như KillAura)
    const aimYaw = normalizeAngle(Math.atan2(-dx, -dz) + randomBetween(-0.085, 0.085));
    const aimPitch = Math.max(-0.9, Math.min(0.9, Math.atan2(dy, Math.max(0.4, dist)) + randomBetween(-0.06, 0.06)));
    setLookTarget(aimYaw, aimPitch);

    // Điều chỉnh khoảng cách từ từ giống người chơi thật
    if (dist > 3.0) {
      bot.setControlState('back', false);
      bot.setControlState('left', false);
      bot.setControlState('right', false);
      steerTowardPoint(mob.position, false);
    } else if (dist < 1.65) {
      // Hơi sát quá -> lùi nhẹ 1 bước lấy tầm đánh
      bot.setControlState('forward', false);
      bot.setControlState('sprint', false);
      bot.setControlState('back', true);
    } else {
      bot.setControlState('forward', false);
      bot.setControlState('back', false);
      bot.setControlState('sprint', false);

      // Lách ngang nhẹ ngẫu nhiên (không quá đều đặn)
      if (now > combatStrafeUntil) {
        const roll = Math.random();
        combatStrafeDir = roll < 0.3 ? -1 : roll < 0.6 ? 1 : 0;
        combatStrafeUntil = now + randomInt(450, 950);
      }
      bot.setControlState('left', combatStrafeDir === -1);
      bot.setControlState('right', combatStrafeDir === 1);
    }

    // Đánh quái theo nhịp cooldown tự nhiên (680ms - 1080ms), có tỷ lệ khựng/trượt nhẹ như người
    const yawErr = Math.abs(normalizeAngle(aimYaw - bot.entity.yaw));
    if (dist <= 3.15 && yawErr < 0.45 && now - lastAttackAt >= nextAttackCooldownMs) {
      lastAttackAt = now;
      nextAttackCooldownMs = randomInt(680, 1080);

      if (Math.random() < 0.14) {
        // Thỉnh thoảng vung tay hụt nhẹ hoặc do dự 1 nhịp cho tự nhiên
        try {
          bot.swingArm('right');
        } catch {
          // ignore
        }
      } else {
        try {
          bot.attack(mob);
        } catch {
          // ignore
        }
        if (bot.entity.onGround && Math.random() < 0.12) {
          triggerShortJump(200);
        }
      }
    }

    return true;
  }

  // ---------------------------------------------------------------------------
  // 4. Quy trình sinh tồn: Chạy 100 block -> Chặt gỗ -> Bàn chế tạo -> Đào đá -> Bộ đá
  // ---------------------------------------------------------------------------
  function findNearestTreeBase() {
    if (!bot.entity || !bot.entity.position) return null;
    const pos = bot.entity.position;

    // Ưu tiên tìm gỗ sồi (oak_log) trước, nếu không có mới lấy gỗ khác
    const oakId = bot.registry?.blocksByName?.oak_log?.id;
    let candidates = [];

    if (oakId !== undefined) {
      candidates = bot.findBlocks({
        matching: oakId,
        maxDistance: 24,
        count: 16,
      });
    }

    if (candidates.length === 0) {
      const logIds = [];
      for (const name of LOG_NAMES) {
        const id = bot.registry?.blocksByName?.[name]?.id;
        if (id !== undefined) logIds.push(id);
      }
      if (logIds.length > 0) {
        candidates = bot.findBlocks({
          matching: logIds,
          maxDistance: 24,
          count: 16,
        });
      }
    }

    // Chọn khối thân cây gần mặt đất và chưa bị đánh dấu bỏ qua
    let best = null;
    let bestDist = Infinity;
    for (const vec of candidates) {
      if (isBlockIgnored(vec)) continue;
      if (Math.abs(vec.y - pos.y) > 5) continue;

      // Tìm gốc thấp nhất của thân cây đó
      let baseVec = vec.clone();
      for (let down = 0; down < 5; down++) {
        const below = getBlockSafe(bot, baseVec.x, baseVec.y - 1, baseVec.z);
        if (below && LOG_NAMES.has(below.name)) {
          baseVec = below.position.clone();
        } else {
          break;
        }
      }
      if (isBlockIgnored(baseVec)) continue;

      const d = baseVec.distanceTo(pos);
      if (d < bestDist) {
        bestDist = d;
        best = baseVec;
      }
    }
    return best;
  }

  async function chopTreeAt(basePos) {
    asyncTaskBusy = true;
    try {
      bot.clearControlStates();
      await equipBestFromList(AXE_PRIORITY);

      let chopped = 0;
      for (let dy = 0; dy <= 5; dy++) {
        if (!isAlive() || isShuttingDown()) break;
        const target = getBlockSafe(bot, basePos.x, basePos.y + dy, basePos.z);
        if (!target || !LOG_NAMES.has(target.name)) break;
        if (target.position.distanceTo(bot.entity.position) > 4.4) break;
        if (!bot.canDigBlock(target)) {
          markBlockIgnored(target.position);
          break;
        }

        try {
          await bot.lookAt(target.position.offset(0.5, 0.5, 0.5), false);
          await bot.dig(target, true);
          chopped++;
          await sleep(randomInt(180, 340));
        } catch {
          markBlockIgnored(target.position);
          break;
        }

        if (countLogs() >= 7) break;
      }

      if (chopped > 0) {
        log('WOOD', `Đã chặt ${chopped} khúc gỗ (tổng gỗ hiện có: ${countLogs()}).`);
        postCombatLootUntil = Date.now() + 2500;
      } else {
        markBlockIgnored(basePos);
      }
      nextActionAt = Date.now() + 550;
    } finally {
      asyncTaskBusy = false;
    }
  }

  function findNearbyCraftingTable(maxDist = 6) {
    const tableId = bot.registry?.blocksByName?.crafting_table?.id;
    if (tableId === undefined) return null;
    const found = bot.findBlock({ matching: tableId, maxDistance: maxDist });
    if (found) {
      craftingTablePos = found.position.clone();
    }
    return found || null;
  }

  async function ensureCraftingTablePlaced() {
    const existing = findNearbyCraftingTable(4.5);
    if (existing) return existing;

    if (!hasItem('crafting_table')) {
      const ok = await craftItemByName('crafting_table', 1, null);
      if (!ok) return null;
    }

    const tableItem = bot.inventory.items().find((i) => i.name === 'crafting_table');
    if (!tableItem || !bot.entity || !bot.entity.position) return null;

    const pos = bot.entity.position;
    const candidateOffsets = [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
      [1, 1],
      [-1, 1],
      [1, -1],
      [-1, -1],
      [2, 0],
      [0, 2],
    ];

    for (const [ox, oz] of candidateOffsets) {
      for (const oy of [0, -1, 1]) {
        const gx = Math.floor(pos.x) + ox;
        const gy = Math.floor(pos.y) + oy - 1;
        const gz = Math.floor(pos.z) + oz;

        const ground = getBlockSafe(bot, gx, gy, gz);
        const space = getBlockSafe(bot, gx, gy + 1, gz);
        if (!ground || !isSolidBlock(ground) || isHazardBlock(ground)) continue;
        if (!space || !isPassableBlock(space) || isWaterBlock(space)) continue;

        // Tránh đặt chồng đúng vị trí bot đang đứng
        const distFeet = Math.hypot(gx + 0.5 - pos.x, gz + 0.5 - pos.z);
        if (distFeet < 1.05 || distFeet > 3.6) continue;

        try {
          bot.clearControlStates();
          await bot.equip(tableItem, 'hand');
          await bot.lookAt(ground.position.offset(0.5, 1.0, 0.5), false);
          await bot.placeBlock(ground, new Vec3(0, 1, 0));
          await sleep(300);
          const placed = findNearbyCraftingTable(4.8);
          if (placed) {
            log('CRAFT', `Đã đặt bàn chế tạo tại (${placed.position.x}, ${placed.position.y}, ${placed.position.z}).`);
            return placed;
          }
        } catch {
          // Thử ô lân cận khác
        }
      }
    }

    return null;
  }

  async function craftPlanksFromAllLogs(targetPlanks = 20) {
    if (countPlanks() >= targetPlanks) return;
    const items = bot.inventory.items().filter((i) => LOG_NAMES.has(i.name));
    for (const logItem of items) {
      const plankName = logItem.name.replace('_log', '_planks');
      const neededBatches = Math.ceil(Math.max(0, targetPlanks - countPlanks()) / 4);
      if (neededBatches <= 0) break;
      const batches = Math.min(logItem.count, neededBatches);
      await craftItemByName(plankName, batches, null);
      await sleep(120);
    }
  }

  async function performWoodGearCrafting() {
    asyncTaskBusy = true;
    try {
      bot.clearControlStates();
      await craftPlanksFromAllLogs(20);

      if (countItem('stick') < 10 && countPlanks() >= 6) {
        const batches = Math.ceil((10 - countItem('stick')) / 4);
        await craftItemByName('stick', batches, null);
        await sleep(150);
      }

      const tableBlock = await ensureCraftingTablePlaced();
      if (!tableBlock) {
        log('CRAFT', 'Chưa tìm được ô đất phẳng để đặt bàn chế tạo, sẽ di chuyển nhẹ rồi thử lại.');
        nextActionAt = Date.now() + 2000;
        return;
      }

      if (!hasAnyPickaxe()) {
        const craftedPick = await craftItemByName('wooden_pickaxe', 1, tableBlock);
        if (craftedPick) {
          log('CRAFT', 'Đã chế tạo cúp gỗ (wooden_pickaxe) — chuyển sang tìm và đào đá!');
        }
      }

      nextActionAt = Date.now() + 600;
    } finally {
      asyncTaskBusy = false;
    }
  }

  function findNearestStoneBlock() {
    if (!bot.entity || !bot.entity.position) return null;
    const pos = bot.entity.position;
    const stoneIds = [];
    for (const name of STONE_MINE_NAMES) {
      const id = bot.registry?.blocksByName?.[name]?.id;
      if (id !== undefined) stoneIds.push(id);
    }
    if (stoneIds.length === 0) return null;

    const found = bot.findBlocks({
      matching: stoneIds,
      maxDistance: 18,
      count: 20,
    });

    let best = null;
    let bestScore = Infinity;
    for (const vec of found) {
      if (isBlockIgnored(vec)) continue;
      if (vec.y < pos.y - 4 || vec.y > pos.y + 3) continue;

      // Kiểm tra không có lava/nước ngay sát block đá
      const above = getBlockSafe(bot, vec.x, vec.y + 1, vec.z);
      if (isHazardBlock(above) || isWaterBlock(above)) continue;

      const dist = vec.distanceTo(pos);
      const yPenalty = Math.abs(vec.y - pos.y) * 1.4;
      const score = dist + yPenalty;
      if (score < bestScore) {
        bestScore = score;
        best = vec;
      }
    }
    return best;
  }

  async function mineStoneOrExposeGround(stonePos) {
    asyncTaskBusy = true;
    try {
      bot.clearControlStates();

      if (stonePos) {
        await equipBestFromList(PICKAXE_PRIORITY);
        const block = getBlockSafe(bot, stonePos.x, stonePos.y, stonePos.z);
        if (!block || !STONE_MINE_NAMES.has(block.name) || !bot.canDigBlock(block)) {
          markBlockIgnored(stonePos);
          nextActionAt = Date.now() + 400;
          return;
        }

        try {
          await bot.lookAt(block.position.offset(0.5, 0.5, 0.5), false);
          await bot.dig(block, true);
          log('MINE', `Đã đào ${block.name} (đá cuội hiện có: ${countCobblestone()}/12).`);
          postCombatLootUntil = Date.now() + 2000;
        } catch {
          markBlockIgnored(stonePos);
        }
        nextActionAt = Date.now() + 450;
        return;
      }

      // Chưa thấy đá lộ thiên -> đào bậc nông an toàn phía trước 1-2 block (không đào thẳng dưới chân)
      if (!bot.entity || !bot.entity.position) return;
      const pos = bot.entity.position;
      const fx = -Math.sin(bot.entity.yaw);
      const fz = -Math.cos(bot.entity.yaw);
      const tx = Math.floor(pos.x + fx * 1.3);
      const tz = Math.floor(pos.z + fz * 1.3);

      for (const ty of [Math.floor(pos.y), Math.floor(pos.y) - 1, Math.floor(pos.y) - 2]) {
        const candidate = getBlockSafe(bot, tx, ty, tz);
        if (!candidate || isBlockIgnored(candidate.position)) continue;
        if (isHazardBlock(candidate) || isWaterBlock(candidate)) break;

        if (STONE_MINE_NAMES.has(candidate.name)) {
          await equipBestFromList(PICKAXE_PRIORITY);
          try {
            await bot.lookAt(candidate.position.offset(0.5, 0.5, 0.5), false);
            await bot.dig(candidate, true);
            log('MINE', `Đào thấy đá dưới mặt đất (${countCobblestone()}/12).`);
          } catch {
            markBlockIgnored(candidate.position);
          }
          break;
        }

        if (SOFT_SURFACE_NAMES.has(candidate.name) && bot.canDigBlock(candidate)) {
          await equipBestFromList(SHOVEL_PRIORITY);
          try {
            await bot.lookAt(candidate.position.offset(0.5, 0.5, 0.5), false);
            await bot.dig(candidate, true);
          } catch {
            markBlockIgnored(candidate.position);
          }
          break;
        }
      }

      nextActionAt = Date.now() + 550;
    } finally {
      asyncTaskBusy = false;
    }
  }

  async function performStoneToolsetCrafting() {
    asyncTaskBusy = true;
    try {
      bot.clearControlStates();

      // Chế thêm ván và que nếu thiếu
      if (countItem('stick') < 7) {
        await craftPlanksFromAllLogs(8);
        if (countPlanks() >= 2) {
          const batches = Math.ceil((8 - countItem('stick')) / 4);
          await craftItemByName('stick', batches, null);
          await sleep(150);
        }
      }

      const tableBlock = await ensureCraftingTablePlaced();
      if (!tableBlock) {
        nextActionAt = Date.now() + 1800;
        return;
      }

      const toolsToCraft = [
        { name: 'stone_sword', label: 'kiếm đá' },
        { name: 'stone_pickaxe', label: 'cúp đá' },
        { name: 'stone_axe', label: 'rìu đá' },
        { name: 'stone_shovel', label: 'xẻng đá' },
      ];

      for (const tool of toolsToCraft) {
        if (hasItem(tool.name)) continue;
        const ok = await craftItemByName(tool.name, 1, tableBlock);
        if (ok) {
          log('CRAFT', `Đã chế tạo ${tool.label} (${tool.name})!`);
          await sleep(220);
        }
      }

      if (hasFullStoneToolset()) {
        await equipBestFromList(WEAPON_PRIORITY);
        log('SURVIVAL', 'Hoàn tất trọn bộ dụng cụ bằng đá (kiếm, cúp, rìu, xẻng)! Chuyển sang tuần tra 3D & đánh quái tự nhiên.');
      }

      nextActionAt = Date.now() + 800;
    } finally {
      asyncTaskBusy = false;
    }
  }

  // ---------------------------------------------------------------------------
  // 5. Tick điều phối chính (trả về true nếu Survival/Combat đang kiểm soát bot)
  // ---------------------------------------------------------------------------
  function tick() {
    if (!isAlive() || isShuttingDown() || !bot.entity || !bot.entity.position) return false;
    if (asyncTaskBusy) return true;

    const pos = bot.entity.position;
    const now = Date.now();

    if (!spawnOrigin) {
      spawnOrigin = pos.clone();
      roamStartedAt = now;
    }

    // Ưu tiên 1: Ăn ngay khi đói (ưu tiên thức ăn thường, hết thì ăn thịt thối)
    if (findEdibleFood() && now >= nextEatRetryAt) {
      void tryAutoEat();
      return true;
    }

    // Ưu tiên 2: Tự vệ / săn quái kiểu người chơi bình thường (chậm, tự nhiên)
    if (handleMobCombatTick()) {
      return true;
    }

    // Nếu tắt chế độ sinh tồn chế tạo -> nhường lại cho bộ đi dạo 3D
    if (!config.enableSurvivalCraft) return false;

    // Nếu đã có đủ bộ dụng cụ bằng đá -> nhường lại cho đi dạo 3D (chỉ nhặt đồ rơi khi đi ngang)
    if (hasFullStoneToolset()) {
      const nearbyDrop = findNearbyDroppedItem(4.5);
      if (nearbyDrop && nearbyDrop.position) {
        steerTowardPoint(nearbyDrop.position, false);
        return true;
      }
      return false;
    }

    if (now < nextActionAt) {
      bot.setControlState('forward', false);
      return true;
    }

    // Giai đoạn 1: Chạy xa khỏi spawn ~100 block (ra khỏi vùng bảo vệ spawn)
    if (!roamCompleted) {
      const distFromSpawn = Math.hypot(pos.x - spawnOrigin.x, pos.z - spawnOrigin.z);
      const milestone = Math.floor(distFromSpawn / 25) * 25;
      if (milestone >= 25 && milestone > lastRoamMilestone) {
        lastRoamMilestone = milestone;
        log('ROAM', `Đã di chuyển ra xa điểm spawn ${Math.round(distFromSpawn)}/${config.roamDistance} block...`);
      }

      const timedOut = now - roamStartedAt > 130000;
      if (distFromSpawn >= config.roamDistance || timedOut) {
        roamCompleted = true;
        setHomePos(pos.clone());
        log(
          'ROAM',
          timedOut
            ? `Đã đạt giới hạn thời gian chạy xa (${Math.round(distFromSpawn)} block) — bắt đầu tìm gỗ tại khu vực này.`
            : `Đã chạy xa đủ ${Math.round(distFromSpawn)} block khỏi spawn — bắt đầu chặt gỗ & chế tạo!`
        );
      } else {
        logStageOnce('ROAM_OUT', `Đang chạy xa ~${config.roamDistance} block khỏi vùng spawn để tìm tài nguyên...`);
        const steered = steerTowardYaw3D(roamBearing, true);
        if (!steered) {
          roamBearing = normalizeAngle(roamBearing + randomBetween(0.9, 2.0));
        }
        return true;
      }
    }

    // Giai đoạn 2: Chặt gỗ sồi (hoặc gỗ gần nhất) nếu chưa có cúp và chưa đủ gỗ
    const totalWoodEquivalent = countLogs() + Math.floor(countPlanks() / 4);
    if (!hasAnyPickaxe() && totalWoodEquivalent < 5) {
      // Nhặt khúc gỗ rơi gần đó trước
      const woodDrop = findNearbyDroppedItem(5.0);
      if (woodDrop && woodDrop.position) {
        steerTowardPoint(woodDrop.position, false);
        return true;
      }

      logStageOnce('CHOP_WOOD', 'Đang tìm cây gỗ sồi (hoặc cây gỗ gần nhất) để chặt nguyên cây...');
      const treePos = findNearestTreeBase();
      if (!treePos) {
        // Không thấy cây quanh đây -> đi xa thêm tìm rừng cây
        steerTowardYaw3D(roamBearing, false);
        if (Math.random() < 0.08) {
          roamBearing = normalizeAngle(roamBearing + randomBetween(-0.8, 0.8));
        }
        return true;
      }

      const distTree = Math.hypot(treePos.x + 0.5 - pos.x, treePos.z + 0.5 - pos.z);
      if (distTree > 3.1) {
        steerTowardPoint(treePos.offset(0.5, 0, 0.5), false);
      } else {
        void chopTreeAt(treePos);
      }
      return true;
    }

    // Giai đoạn 3: Chế tạo ván, que, đặt bàn chế tạo & làm cúp gỗ
    if (!hasAnyPickaxe()) {
      logStageOnce('CRAFT_WOOD_GEAR', 'Đủ gỗ — đang xẻ ván, đặt bàn chế tạo và làm cúp gỗ...');
      void performWoodGearCrafting();
      return true;
    }

    // Giai đoạn 4: Tìm đá & đào đủ 12 viên đá cuội (đủ làm kiếm, cúp, rìu, xẻng đá)
    if (countCobblestone() < 12) {
      const stoneDrop = findNearbyDroppedItem(5.0);
      if (stoneDrop && stoneDrop.position) {
        steerTowardPoint(stoneDrop.position, false);
        return true;
      }

      logStageOnce('MINE_STONE', 'Đã có cúp — đang tìm đá xung quanh để đào đủ 12 viên đá cuội...');
      const stonePos = findNearestStoneBlock();
      if (stonePos) {
        const distStone = stonePos.offset(0.5, 0.5, 0.5).distanceTo(pos);
        if (distStone > 3.4) {
          steerTowardPoint(stonePos.offset(0.5, 0, 0.5), false);
        } else {
          void mineStoneOrExposeGround(stonePos);
        }
      } else {
        void mineStoneOrExposeGround(null);
      }
      return true;
    }

    // Giai đoạn 5: Quay lại bàn chế tạo (hoặc đặt bàn mới) và làm đủ bộ dụng cụ bằng đá
    logStageOnce('CRAFT_STONE_TOOLS', 'Đã đủ đá cuội — đang chế tạo bộ dụng cụ bằng đá (kiếm, cúp, rìu, xẻng)...');
    const nearbyTable = findNearbyCraftingTable(4.6);
    if (!nearbyTable && craftingTablePos && craftingTablePos.distanceTo(pos) <= 22) {
      steerTowardPoint(craftingTablePos.offset(0.5, 0, 0.5), false);
      return true;
    }

    // Nếu thiếu gỗ/que để làm cán dụng cụ đá -> chặt thêm 1-2 khúc gỗ
    if (countItem('stick') < 7 && countPlanks() < 4 && countLogs() === 0) {
      const treePos = findNearestTreeBase();
      if (treePos) {
        const distTree = Math.hypot(treePos.x + 0.5 - pos.x, treePos.z + 0.5 - pos.z);
        if (distTree > 3.1) {
          steerTowardPoint(treePos.offset(0.5, 0, 0.5), false);
        } else {
          void chopTreeAt(treePos);
        }
        return true;
      }
    }

    void performStoneToolsetCrafting();
    return true;
  }

  function resetOnSpawn() {
    asyncTaskBusy = false;
    activeMobId = null;
    lastStageLogged = '';
    nextActionAt = Date.now() + 1200;
    if (bot.entity && bot.entity.position) {
      spawnOrigin = bot.entity.position.clone();
      roamStartedAt = Date.now();
      lastRoamMilestone = 0;
      roamCompleted = hasFullStoneToolset();
      roamBearing = randomBetween(-Math.PI, Math.PI);
    }
  }

  function stop() {
    asyncTaskBusy = false;
    activeMobId = null;
  }

  return {
    tick,
    resetOnSpawn,
    stop,
    isBusy: () => asyncTaskBusy || activeMobId !== null,
  };
}

module.exports = { createSurvivalController };
