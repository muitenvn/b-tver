import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const rootDir = process.cwd();

const guards = require(path.join(rootDir, 'bot/runtimeGuards.js'));
const { parseCommandText, createCommandEngine } = require(path.join(rootDir, 'bot/commandEngine.js'));
const { createSurvivalController } = require(path.join(rootDir, 'bot/survival.js'));

const results = [];
async function runCase(name, fn) {
  const t0 = performance.now();
  try {
    const detail = await fn();
    const ms = (performance.now() - t0).toFixed(1);
    results.push({ name, pass: true, ms, detail: detail || '' });
    console.log(`PASS  [${ms}ms] ${name}${detail ? ` — ${detail}` : ''}`);
  } catch (err) {
    const ms = (performance.now() - t0).toFixed(1);
    results.push({ name, pass: false, ms, detail: err?.message || String(err) });
    console.error(`FAIL  [${ms}ms] ${name} — ${err?.message || err}`);
  }
}

async function waitForHealth(url, timeoutMs = 12000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(url);
      if (r.ok) return true;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  return false;
}

// ---------------------------------------------------------------------------
// 1. exclude_usernames (200 tên Java + Bedrock .Ngocmuiten)
// ---------------------------------------------------------------------------
await runCase('exclude_usernames: parse 200 Java + Bedrock (.Ngocmuiten)', () => {
  const rawList = ['.Ngocmuiten', 'MinhKhoi_09', 'Bad!Name', 'ab', 'TooLongUsername123456'];
  for (let i = 0; i < 250; i++) {
    rawList.push(i % 2 === 0 ? `.Bedrock_${i}` : `JavaUser_${i}`);
  }
  const set = guards.parseExcludeUsernames(rawList);
  assert.equal(set.size, 200, `expected cap 200, got ${set.size}`);
  assert.equal(set.has('ngocmuiten'), true, 'should normalize .Ngocmuiten -> ngocmuiten');
  assert.equal(set.has('minhkhoi_09'), true, 'should normalize MinhKhoi_09');
  assert.equal(set.has('ab'), false, 'should reject <3 chars');

  // Preferred colliding with excluded must safely pick another unique name
  const collided = guards.generateUniqueUsername(set, 'MinhKhoi_09');
  assert.equal(collided.collidedWithExcluded, true);
  assert.equal(set.has(collided.username.toLowerCase()), false);

  const collidedBedrock = guards.generateUniqueUsername(set, '.Ngocmuiten');
  assert.equal(collidedBedrock.collidedWithExcluded, true);
  assert.equal(set.has(collidedBedrock.username.toLowerCase()), false);

  for (let i = 0; i < 100; i++) {
    const g = guards.generateUniqueUsername(set, null);
    assert.equal(set.has(g.username.toLowerCase()), false, `collision on ${g.username}`);
    assert.match(g.username, /^[A-Za-z0-9_]{3,16}$/);
  }
  return `size=${set.size}, fallback=${collided.username}`;
});

// ---------------------------------------------------------------------------
// 2. Reconnect backoff 15 -> 30 -> 60 -> 120 + jitter 10-30%
// ---------------------------------------------------------------------------
await runCase('reconnect backoff: 15->30->60->120 + jitter 10-30% + floatingKick', () => {
  const b1 = guards.computeReconnectDelaySec(1, {}, () => 0);
  const b2 = guards.computeReconnectDelaySec(2, {}, () => 0.5);
  const b3 = guards.computeReconnectDelaySec(3, {}, () => 0.999);
  const b4 = guards.computeReconnectDelaySec(4, {}, () => 0);
  const b8 = guards.computeReconnectDelaySec(8, {}, () => 0.999);

  assert.equal(b1.baseSec, 15);
  assert.equal(b2.baseSec, 30);
  assert.equal(b3.baseSec, 60);
  assert.equal(b4.baseSec, 120);
  assert.equal(b8.baseSec, 120);

  for (const [label, b] of [['1', b1], ['2', b2], ['3', b3], ['4', b4], ['8', b8]]) {
    assert.ok(b.delaySec >= b.baseSec * 1.1 - 0.11, `attempt ${label} jitter below 10%: ${b.delaySec}`);
    assert.ok(b.delaySec <= b.baseSec * 1.3 + 0.11, `attempt ${label} jitter above 30%: ${b.delaySec}`);
  }

  const fk = guards.computeReconnectDelaySec(1, { floatingKick: true }, () => 0.5);
  assert.equal(fk.baseSec, 45, 'floatingKick should enforce min 45s base');

  assert.equal(guards.shouldResetBackoff({ spawnedOnce: true, durationMs: 31000 }), false);
  assert.equal(guards.shouldResetBackoff({ spawnedOnce: true, durationMs: 45000 }), false);
  assert.equal(guards.shouldResetBackoff({ spawnedOnce: false, durationMs: 180000 }), false);
  assert.equal(guards.shouldResetBackoff({ spawnedOnce: true, durationMs: 120000 }), true);
  return `bases=[${b1.baseSec},${b2.baseSec},${b3.baseSec},${b4.baseSec}], fk=${fk.delaySec}s`;
});

// ---------------------------------------------------------------------------
// 3. Anti-zombie single-instance registry per botName
// ---------------------------------------------------------------------------
await runCase('botInstanceRegistry: strictly 1 instance per botName', async () => {
  const reg = guards.createBotInstanceRegistry();
  const destroyed = [];
  const oldInst = { id: 'old' };
  const newInst = { id: 'new' };

  await reg.acquire('MinhKhoi_09', oldInst, async (r) => {
    destroyed.push(`old:${r}`);
  });
  assert.equal(reg.count(), 1);

  await reg.acquire('.minhkhoi_09', newInst, async (r) => {
    destroyed.push(`new:${r}`);
  });
  assert.equal(reg.count(), 1, 'must keep only 1 active instance for same normalized botName');
  assert.deepEqual(destroyed, ['old:zombie_replaced']);
  assert.equal(reg.release('MinhKhoi_09', oldInst), false, 'stale release must not drop active instance');
  assert.equal(reg.count(), 1);
  assert.equal(reg.release('MinhKhoi_09', newInst), true);
  assert.equal(reg.count(), 0);
  return 'old zombie destroyed, stale release ignored';
});

// ---------------------------------------------------------------------------
// 4. 100ms eventLoopLagMs monitor + real idle container drift measurement
// ---------------------------------------------------------------------------
await runCase('eventLoopLagMonitor: detects >250ms stall + measures real idle drift', async () => {
  const lagEvents = [];
  const mon = guards.createEventLoopLagMonitor({
    intervalMs: 100,
    warnThresholdMs: 250,
    logCooldownMs: 250,
    onLag: (ev) => lagEvents.push(ev),
  });

  // 1s idle measurement first
  await new Promise((r) => setTimeout(r, 1000));
  const idleStats = mon.getStats();

  // Synthetic 320ms synchronous stall to verify detector fires accurately
  const blockUntil = Date.now() + 320;
  while (Date.now() < blockUntil) {
    // intentional busy-wait for detector test
  }
  await new Promise((r) => setTimeout(r, 180));
  const afterStats = mon.getStats();
  mon.stop();

  assert.ok(afterStats.spikeCount >= 1, `expected spikeCount >= 1, got ${afterStats.spikeCount}`);
  assert.ok(afterStats.maxLagMs > 250, `expected maxLagMs > 250, got ${afterStats.maxLagMs}`);
  assert.ok(lagEvents.length >= 1, 'expected onLag callback to fire');
  return `idleMax=${idleStats.maxLagMs}ms, idleSpikes=${idleStats.spikeCount}, stallMax=${afterStats.maxLagMs}ms`;
});

// ---------------------------------------------------------------------------
// 5. Multi-bot command parser (@aistudio, @render, !pvp team/ffa, !dung)
// ---------------------------------------------------------------------------
await runCase('commandEngine parser: @selector, !pvp team/ffa, !dung', () => {
  const p1 = parseCommandText('@aistudio !pvp Steve', { botName: 'MinhKhoi_09', instanceId: 'aistudio' });
  assert.equal(p1.ok, true);
  assert.equal(p1.action, 'pvp_attack');
  assert.equal(p1.targetPlayer, 'Steve');
  assert.equal(p1.targetSelector, 'aistudio');

  const pWrong = parseCommandText('@render !dung', { botName: 'MinhKhoi_09', instanceId: 'aistudio' });
  assert.equal(pWrong.ok, false);
  assert.equal(pWrong.wrongBot, true);

  const pChatIgnore = parseCommandText('@render !dung', {
    fromChat: true,
    botName: 'MinhKhoi_09',
    instanceId: 'aistudio',
  });
  assert.equal(pChatIgnore.ok, false);
  assert.equal(pChatIgnore.ignore, true);

  const pTeam = parseCommandText('!pvp team Steve, Alex, .Ngocmuiten', { botName: 'MinhKhoi_09', instanceId: 'aistudio' });
  assert.equal(pTeam.ok, true);
  assert.equal(pTeam.action, 'pvp_team');
  assert.deepEqual(pTeam.targets, ['Steve', 'Alex', '.Ngocmuiten']);

  const pFfa = parseCommandText('!pvp ffa BotA,BotB,BotC,BotD', { botName: 'MinhKhoi_09', instanceId: 'aistudio' });
  assert.equal(pFfa.ok, true);
  assert.equal(pFfa.action, 'pvp_ffa');
  assert.deepEqual(pFfa.targets, ['BotA', 'BotB', 'BotC', 'BotD']);

  const pBadTeam = parseCommandText('!pvp team !! @@', {});
  assert.equal(pBadTeam.ok, false);

  const pStop = parseCommandText('!dung', {});
  assert.equal(pStop.ok, true);
  assert.equal(pStop.action, 'stop');

  const pPvpOff = parseCommandText('!pvp off', {});
  assert.equal(pPvpOff.ok, true);
  assert.equal(pPvpOff.action, 'pvp_mode');
  assert.equal(pPvpOff.enabled, false);
  return 'all multi-bot & selector parses valid';
});

// ---------------------------------------------------------------------------
// 6. Spam !pvp / !pvp ffa / !pvp team / !dung + self-attack guard + <200ms stop
// ---------------------------------------------------------------------------
await runCase('PvP spam & !dung <200ms stop + no self-attack', async () => {
  const mkEntity = (name, x, y, z) => ({
    id: Math.floor(Math.random() * 100000),
    type: 'player',
    username: name,
    position: {
      x, y, z,
      clone() { return mkEntity(name, x, y, z).position; },
      distanceTo(o) { return Math.hypot(x - o.x, y - o.y, z - o.z); },
      offset(dx, dy, dz) { return mkEntity(name, x + dx, y + dy, z + dz).position; },
    },
    velocity: { x: 0, y: 0, z: 0, set(vx, vy, vz) { this.x = vx; this.y = vy; this.z = vz; } },
    yaw: 0,
    pitch: 0,
    onGround: true,
    isInWater: false,
    isInLava: false,
    height: 1.8,
  });

  const controls = new Map();
  const bot = {
    username: 'MinhKhoi_09',
    health: 20,
    food: 20,
    entity: mkEntity('MinhKhoi_09', 0, 64, 0),
    entities: {},
    players: {
      MinhKhoi_09: { username: 'MinhKhoi_09', gamemode: 0, entity: mkEntity('MinhKhoi_09', 0, 64, 0) },
      BotA: { username: 'BotA', gamemode: 0, entity: mkEntity('BotA', 12, 64, 0) },
      BotB: { username: 'BotB', gamemode: 0, entity: mkEntity('BotB', 4, 64, 0) },
      BotC: { username: 'BotC', gamemode: 1, entity: mkEntity('BotC', 2, 64, 0) }, // creative - must skip
      BotD: { username: 'BotD', gamemode: 0, entity: mkEntity('BotD', 8, 64, 0) },
    },
    inventory: { items: () => [], slots: new Array(46).fill(null) },
    blockAt: () => ({ name: 'grass_block', boundingBox: 'block' }),
    setControlState: (k, v) => controls.set(k, v),
    clearControlStates: () => controls.clear(),
    deactivateItem: () => {},
    look: async () => {},
    attack: () => {},
    chat: () => {},
    whisper: () => {},
    on: () => {},
    once: () => {},
    removeListener: () => {},
  };

  const surv = createSurvivalController(bot, {
    log: () => {},
    isAlive: () => true,
    isShuttingDown: () => false,
  });

  // Self-attack MUST be rejected directly on survival controller
  assert.equal(surv.setPvpHuntTarget('MinhKhoi_09'), null);
  assert.equal(surv.setPvpHuntTarget('minhkhoi_09'), null);

  // Team/FFA list MUST strip self
  const ffaTargets = surv.setPvpHuntTargets(['MinhKhoi_09', 'BotA', 'BotB', 'BotD', 'BotB'], 'ffa');
  assert.deepEqual(ffaTargets, ['BotA', 'BotB', 'BotD']);
  assert.equal(surv.getPvpState().huntMode, 'ffa');

  const cmdEngine = createCommandEngine(bot, {
    log: () => {},
    isAlive: () => true,
    isShuttingDown: () => false,
    owners: ['OwnerVN'],
    getSurvivalController: () => surv,
  });

  // Spam sequence
  const rSelf = await cmdEngine.executeCommand('!pvp MinhKhoi_09', 'OwnerVN', { fromChat: false, source: 'mod_bridge' });
  assert.equal(rSelf.ok, false, 'commandEngine must reject self-attack');

  const rFfa = await cmdEngine.executeCommand('!pvp ffa BotA,BotB,BotC,BotD,MinhKhoi_09', 'OwnerVN', { fromChat: false, source: 'mod_bridge' });
  assert.equal(rFfa.ok, true);
  assert.deepEqual(surv.getPvpState().huntTargets, ['BotA', 'BotB', 'BotD']);

  const rTeam = await cmdEngine.executeCommand('!pvp team BotA,BotD,MinhKhoi_09', 'OwnerVN', { fromChat: false, source: 'mod_bridge' });
  assert.equal(rTeam.ok, true);
  assert.equal(surv.getPvpState().huntMode, 'team');
  assert.deepEqual(surv.getPvpState().huntTargets, ['BotA', 'BotD']);

  bot.setControlState('forward', true);
  bot.setControlState('sprint', true);
  const stopT0 = performance.now();
  const rStop = await cmdEngine.executeCommand('!dung', 'OwnerVN', { fromChat: false, source: 'mod_bridge' });
  const stopElapsedMs = performance.now() - stopT0;

  assert.equal(rStop.ok, true);
  assert.ok(stopElapsedMs < 200, `!dung took ${stopElapsedMs.toFixed(1)}ms (>= 200ms)`);
  assert.equal(surv.getPvpState().huntTarget, null);
  assert.deepEqual(surv.getPvpState().huntTargets, []);
  assert.equal(surv.isCombatUrgent(), false);
  assert.equal(controls.get('forward'), false);
  assert.equal(controls.get('sprint'), false);
  return `stop=${stopElapsedMs.toFixed(2)}ms, self blocked, creative BotC skipped`;
});

// ---------------------------------------------------------------------------
// 7. Live HTTP Chaos Test: 20 concurrent requests against real server.ts
// ---------------------------------------------------------------------------
await runCase('HTTP Chaos Test (20 concurrent reqs: 401/409/400/@selector/malformed JSON)', async () => {
  const testPort = 31997;
  const apiKey = 'chaos_key_verify_98765';
  const baseUrl = `http://127.0.0.1:${testPort}`;
  const child = spawn(process.execPath, ['--import', 'tsx', 'server.ts'], {
    cwd: rootDir,
    env: {
      ...process.env,
      PORT: String(testPort),
      NODE_ENV: 'production',
      BOT_INSTANCE_ID: 'aistudio',
      BOT_LOCKED_NAME: 'MinhKhoi_09',
      MOD_API_KEY: apiKey,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stderrBuf = '';
  child.stderr.on('data', (d) => {
    stderrBuf += d.toString();
  });

  try {
    const ready = await waitForHealth(`${baseUrl}/api/mod/ping`, 15000);
    assert.equal(ready, true, `server did not start on :${testPort}. stderr=${stderrBuf.slice(0, 300)}`);

    const memBefore = process.memoryUsage().rss;
    const reqs = [
      // 4x wrong API key -> 401
      ...Array.from({ length: 4 }, (_, i) => ({
        label: `bad_key_${i}`,
        url: `${baseUrl}/api/mod/command`,
        opts: {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer WRONG_KEY' },
          body: JSON.stringify({ command: '!dung' }),
        },
        expectStatus: 401,
      })),
      // 4x wrong X-Bot-Instance -> 409
      ...Array.from({ length: 4 }, (_, i) => ({
        label: `wrong_inst_${i}`,
        url: `${baseUrl}/api/mod/${i % 2 === 0 ? 'command' : 'batch'}`,
        opts: {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
            'X-Bot-Instance': 'render',
          },
          body: JSON.stringify(i % 2 === 0 ? { command: '!dung' } : { commands: ['!dung'] }),
        },
        expectStatus: 409,
      })),
      // 4x wrong @render prefix -> 409
      ...Array.from({ length: 4 }, (_, i) => ({
        label: `wrong_at_render_${i}`,
        url: `${baseUrl}/api/mod/${i % 2 === 0 ? 'command' : 'batch'}`,
        opts: {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
          body: JSON.stringify(i % 2 === 0 ? { command: '@render !dung' } : { commands: ['@render !pvp Steve'] }),
        },
        expectStatus: 409,
      })),
      // 2x wrong bot_name on /api/mod/bot/stop -> 409
      {
        label: 'stop_wrong_bot',
        url: `${baseUrl}/api/mod/bot/stop`,
        opts: {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
          body: JSON.stringify({ bot_name: 'OtherBot_99' }),
        },
        expectStatus: 409,
      },
      {
        label: 'cmd_wrong_bot',
        url: `${baseUrl}/api/mod/command`,
        opts: {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
          body: JSON.stringify({ bot_name: 'NonExistentBot', command: '!dung' }),
        },
        expectStatus: 409,
      },
      // 3x malformed JSON / empty body -> 400
      {
        label: 'malformed_json',
        url: `${baseUrl}/api/mod/command`,
        opts: {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
          body: '{"command": broken',
        },
        expectStatus: 400,
      },
      {
        label: 'empty_body_cmd',
        url: `${baseUrl}/api/mod/command`,
        opts: {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
          body: JSON.stringify({}),
        },
        expectStatus: 400,
      },
      {
        label: 'empty_body_batch',
        url: `${baseUrl}/api/mod/batch`,
        opts: {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
          body: JSON.stringify({ commands: [] }),
        },
        expectStatus: 400,
      },
      // 1x matching @aistudio !dung (bot stopped -> 409 "not running", NOT wrong_bot!)
      {
        label: 'matching_aistudio_stopped',
        url: `${baseUrl}/api/mod/command`,
        opts: {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
            'X-Bot-Instance': 'aistudio',
          },
          body: JSON.stringify({ command: '@aistudio !dung', bot_name: 'MinhKhoi_09' }),
        },
        expectStatus: 409,
        checkJson: (j) => assert.equal(Boolean(j.wrong_bot), false, 'matching @aistudio should not flag wrong_bot'),
      },
      // 1x invalid sender name -> 400
      {
        label: 'invalid_sender_400',
        url: `${baseUrl}/api/mod/command`,
        opts: {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
          body: JSON.stringify({ command: '!dung', sender: 'bad!sender' }),
        },
        expectStatus: 400,
      },
      // 1x matching @MinhKhoi_09 on /api/mod/batch (bot stopped -> 409, wrong_bot: false)
      {
        label: 'matching_botname_batch_stopped',
        url: `${baseUrl}/api/mod/batch`,
        opts: {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
          body: JSON.stringify({ commands: ['@MinhKhoi_09 !dung'], bot_name: 'MinhKhoi_09' }),
        },
        expectStatus: 409,
        checkJson: (j) => assert.equal(Boolean(j.wrong_bot), false, 'matching @MinhKhoi_09 should not flag wrong_bot'),
      },
    ];

    assert.equal(reqs.length, 20, `expected 20 chaos requests, got ${reqs.length}`);
    const responses = await Promise.all(
      reqs.map(async (r) => {
        const res = await fetch(r.url, r.opts);
        const json = await res.json().catch(() => ({}));
        return { label: r.label, status: res.status, expected: r.expectStatus, json, checkJson: r.checkJson };
      })
    );

    const mismatches = [];
    for (const resp of responses) {
      if (resp.status !== resp.expected) {
        mismatches.push(`${resp.label}: got ${resp.status} expected ${resp.expected} (${JSON.stringify(resp.json)})`);
      } else if (resp.checkJson) {
        resp.checkJson(resp.json);
      }
    }
    assert.equal(mismatches.length, 0, mismatches.join('; '));

    // Confirm server is still alive and fast after burst
    const pingRes = await fetch(`${baseUrl}/api/mod/ping`);
    assert.equal(pingRes.ok, true);
    const memDeltaMb = ((process.memoryUsage().rss - memBefore) / 1048576).toFixed(1);
    return `20/20 matched (401/409/400), server alive, clientRssDelta=${memDeltaMb}MB`;
  } finally {
    child.kill('SIGTERM');
    await new Promise((r) => {
      const t = setTimeout(r, 1500);
      child.once('exit', () => {
        clearTimeout(t);
        r();
      });
    });
  }
});

const passed = results.filter((r) => r.pass).length;
const failed = results.length - passed;
console.log(`\nSUMMARY: ${passed}/${results.length} PASS, ${failed} FAIL`);
if (failed > 0) process.exit(1);
