const assert = require('node:assert/strict');
const { test } = require('node:test');
const { loadSource, fakeClock } = require('./sourceHarness');

function setup() {
  const clock = fakeClock(); const requests = []; const sent = []; let blocked = '', pending = 0;
  const Editor = { assetdb: { urlToUuid: () => 'target' }, Ipc: { sendToMain(...args) { sent.push(args); }, sendToAll(...args) { sent.push(args); } },
    Scene: { callSceneScript(pkg, method, args, callback) { requests.push(callback); } } };
  const Q = { callSceneScriptWithTimeout(pkg, method, args, cb) { cb(null, method === 'get-edit-state' ? { sceneInstanceId: 'before' } : { uuid: args.uuid }); }, trackEditorOperation() { pending++; let done = false; return () => { if (!done) pending--; done = true; }; }, blockPending(reason) { blocked = reason; } };
  const { EditorSceneTools } = loadSource('tools/EditorSceneTools.ts', { ...clock, Editor }, { '../core/CommandQueue': { CommandQueue: Q } });
  return { clock, requests, sent, Editor, open: EditorSceneTools.open,
    observe(state, delay = 200) { requests.at(-1)(null, state); clock.tick(delay); requests.at(-1)(null, state); },
    get blocked() { return blocked; }, get pending() { return pending; } };
}

test('打开超过两秒仍等待目标资源身份，匹配后才完成', () => {
  for (const prefab of [false, true]) {
    const s = setup(); const replies = []; let settled = false;
    s.open('db://assets/test', prefab, (...args) => replies.push(args), () => { settled = true; });
    assert.equal(s.sent.length, 0);
    s.requests.shift()(null, { mode: prefab ? 'prefab' : 'scene', sceneUuid: 'old', prefabUuid: 'old', sceneContext: 'session:0' });
    assert.equal(s.sent.length, 1);
    s.clock.tick(2500); assert.equal(replies.length, 0); assert.equal(settled, false);
    s.observe({ mode: prefab ? 'prefab' : 'scene', sceneUuid: 'target', prefabUuid: 'target', rootNodeId: 'live-root', sceneContext: 'session:1' });
    assert.equal(replies.length, 1); assert.equal(replies[0][0], null); assert.equal(replies[0][1].ready, true);
    assert.equal(settled, true); assert.equal(s.pending, 0);
  }
});

test('预制体加载失败不发送切换消息、不锁队列，下一次打开仍可成功', async () => {
  const clock = fakeClock(); const sent = []; let fail = true;
  const Editor = { assetdb: { urlToUuid: () => 'target' }, Ipc: { sendToAll: (...args) => sent.push(args) },
    Scene: { callSceneScript(pkg, method, args, cb) {
      if (method === 'prepare-prefab-open') cb(fail ? new Error('download failed') : null, { uuid: 'target' });
      else cb(null, sent.length ? { mode: 'prefab', prefabUuid: 'target', rootNodeId: 'root', sceneContext: 'after' } : { mode: 'scene', sceneUuid: 'old', sceneContext: 'before' });
    } } };
  const { CommandQueue: Q } = loadSource('core/CommandQueue.ts', { ...clock, Editor }, { './Logger': { Logger: { warn() {}, error() {} } } });
  const { EditorSceneTools } = loadSource('tools/EditorSceneTools.ts', { ...clock, Editor }, { '../core/CommandQueue': { CommandQueue: Q } });
  const replies = [];
  await Q.enqueue(done => EditorSceneTools.open('db://assets/test.prefab', true, (...args) => { replies.push(args); done(); }, () => {}));
  assert.match(String(replies[0][0]), /download failed/);
  assert.equal(sent.length, 0); assert.equal(Q.snapshot().pending, 0); assert.equal(Q.snapshot().processing, false);
  assert.equal(Q.getBlockedReason(), '');
  fail = false;
  const next = Q.enqueue(done => EditorSceneTools.open('db://assets/test.prefab', true, (...args) => { replies.push(args); done(); }, () => {}));
  clock.tick(400); await next;
  assert.equal(sent.length, 1); assert.equal(replies[1][1].ready, true);
  clock.tick(60000); assert.equal(Q.getBlockedReason(), '');
});

test('场景预检返回真实加载错误，拒绝非预制体资源', () => {
  let load; class Prefab {}
  const { ['prepare-prefab-open']: prepare } = loadSource('scene-script.ts', { cc: { Prefab, assetManager: { loadAny(uuid, cb) { load = cb; } } } });
  const replies = []; const event = { reply: (...args) => replies.push(args) };
  prepare(event, { uuid: 'target' }); assert.equal(replies.length, 0);
  load(new Error('download failed')); assert.match(String(replies[0][0]), /download failed/);
  prepare(event, { uuid: 'target' }); load(null, {}); assert.match(String(replies[1][0]), /预制体/);
  prepare(event, { uuid: 'target' }); load(null, new Prefab()); assert.equal(replies[2][0], null);
});

test('预加载未回执时保留保护，超时后的迟到成功不再切换编辑模式', async () => {
  const clock = fakeClock(); const sent = []; let reply;
  const Editor = { assetdb: { urlToUuid: () => 'target' }, Ipc: { sendToAll: (...args) => sent.push(args) },
    Scene: { callSceneScript(pkg, method, args, cb) { reply = cb; } } };
  const { CommandQueue: Q } = loadSource('core/CommandQueue.ts', { ...clock, Editor }, { './Logger': { Logger: { warn() {}, error() {} } } });
  const { EditorSceneTools } = loadSource('tools/EditorSceneTools.ts', { ...clock, Editor }, { '../core/CommandQueue': { CommandQueue: Q } });
  const replies = [];
  const active = Q.enqueue(done => EditorSceneTools.open('db://assets/test.prefab', true, err => { replies.push(err); done(); }, () => {}));
  assert.equal(sent.length, 0); clock.tick(15000); await active;
  assert.match(String(replies[0]), /超时/); await assert.rejects(Q.enqueue(done => done()), /超时/);
  reply(null, { uuid: 'target' }); assert.equal(sent.length, 0); assert.equal(replies.length, 1);
  await Q.enqueue(done => done()); assert.equal(Q.snapshot().pending, 0);
});

test('打开超时不报成功、不放行写入，迟到完成后释放等待', () => {
  const s = setup(); const replies = []; let settled = false;
  s.open('db://assets/test', true, (...args) => replies.push(args), () => { settled = true; });
  s.requests.shift()(null, { mode: 'scene', sceneUuid: 'old', sceneContext: 'session:0' });
  s.clock.tick(30000); assert.equal(replies.length, 1); assert.match(replies[0][0], /超时/);
  assert.match(s.blocked, /超时/); assert.equal(settled, false); assert.equal(s.pending, 1);
  s.clock.tick(1900); s.observe({ mode: 'prefab', prefabUuid: 'target', rootNodeId: 'live-root', sceneContext: 'session:1' }, 1000);
  assert.equal(settled, true); assert.equal(s.pending, 0); assert.equal(replies.length, 1);
  assert.equal(s.sent.length, 1);
});

test('读取不到打开前的实例时不发送请求、不锁定队列', () => {
  const s = setup(); const replies = [];
  s.open('db://assets/test.prefab', true, (...args) => replies.push(args), () => {});
  s.clock.tick(30000);
  assert.match(replies[0][0], /未发送/);
  assert.equal(s.sent.length, 0); assert.equal(s.pending, 0); assert.equal(s.blocked, '');
});

test('当前目标明确返回 alreadyOpen，实际切换要等新的场景凭证', () => {
  for (const prefab of [false, true]) {
    const ready = { mode: prefab ? 'prefab' : 'scene', sceneUuid: 'target', prefabUuid: 'target', rootNodeId: 'root', sceneContext: 'old' };
    const existing = setup(), switching = setup();
    existing.open('db://assets/test', prefab, (err, value) => assert.equal(value.alreadyOpen, true), () => {});
    existing.observe(ready);
    assert.equal(existing.sent.length, 0);
    let result;
    switching.open('db://assets/test', prefab, (err, value) => { result = value; }, () => {});
    switching.requests.shift()(null, { mode: 'scene', sceneUuid: 'different', sceneContext: 'old' });
    switching.clock.tick(200);
    switching.requests.shift()(null, ready);
    assert.equal(result, undefined);
    switching.clock.tick(200);
    switching.requests.shift()(null, { ...ready, sceneContext: 'temporary' });
    assert.equal(result, undefined);
    switching.clock.tick(200);
    switching.observe({ ...ready, sceneContext: 'new' });
    assert.equal(result.alreadyOpen, false); assert.equal(result.sceneContext, 'new'); assert.equal(switching.sent.length, 1);
  }
});

test('资源查询失败时返回错误并清除 busy，不创建悬挂操作', () => {
  const s = setup(); let settled = false; let error;
  s.Editor.assetdb.urlToUuid = () => { throw new Error('invalid URL'); };
  s.open('invalid', false, err => { error = err; }, () => { settled = true; });
  assert.match(error.message, /invalid URL/); assert.equal(settled, true); assert.equal(s.pending, 0);
});

test('打开回执提供当前节点和编辑会话，资源 UUID 不冒充节点 ID', () => {
  const s = setup(); let result;
  s.open('db://assets/test.prefab', true, (err, value) => { assert.equal(err, null); result = value; }, () => {});
  s.observe({ mode: 'prefab', prefabUuid: 'target', sceneUuid: 'scene', rootNodeId: 'live-root', sceneContext: 'session:2' });
  assert.equal(result.uuid, 'target'); assert.equal(result.rootNodeId, 'live-root');
  assert.equal(result.sceneContext, 'session:2'); assert.equal(result.sceneUuid, 'scene');
});

test('打开预制体身份匹配但根节点未就绪时继续等待', () => {
  const s = setup(); let result;
  s.open('db://assets/test.prefab', true, (err, value) => { result = value; }, () => {});
  s.requests.shift()(null, { mode: 'prefab', prefabUuid: 'target' });
  assert.equal(result, undefined);
  s.clock.tick(200);
  s.observe({ mode: 'prefab', prefabUuid: 'target', rootNodeId: 'live-root', sceneContext: 'session:2' });
  assert.equal(result.rootNodeId, 'live-root');
});

test('场景保存等待真实完成回调，错误原样返回且拒绝错误编辑模式', () => {
  let saveReply; let mode = 'scene'; const replies = [];
  const scene = loadSource('scene-script.ts', { Editor: { require: () => ({ curMode: () => ({ name: mode }), save: cb => { saveReply = cb; } }) } });
  scene['save-scene']({ reply: (...args) => replies.push(args) }, {});
  assert.equal(replies.length, 0); saveReply(null); assert.equal(replies.length, 1); assert.equal(replies[0][0], null);
  scene['save-scene']({ reply: (...args) => replies.push(args) }, {}); saveReply(new Error('disk failed'));
  assert.match(replies[1][0].message, /disk failed/);
  mode = 'prefab'; scene['save-scene']({ reply: (...args) => replies.push(args) }, {});
  assert.match(replies[2][0].message, /save_prefab/);
});

test('save_scene 分发不再发出保存消息后立即报告成功', () => {
  let ipcReply; const replies = []; const sent = [];
  const mocks = {
    '../core/Logger': {}, '../utils/AssetPatcher': {}, '../utils/OfflinePrefabEditor': {}, '../core/McpWrappers': {}, './EditorSceneTools': {},
    '../core/CommandQueue': { CommandQueue: { getBlockedReason: () => '', callSceneScriptWithTimeout(pkg, method, args, cb) { assert.equal(method, 'save-scene'); ipcReply = cb; } } },
  };
  const { ToolDispatcher } = loadSource('tools/ToolDispatcher.ts', { Editor: { Ipc: { sendToPanel: (...args) => sent.push(args) } } }, mocks);
  ToolDispatcher.handleMcpCall('save_scene', {}, (...args) => replies.push(args));
  assert.equal(replies.length, 0); assert.equal(ToolDispatcher.isSceneBusy, true); assert.equal(sent.length, 0);
  ipcReply(null, 'saved'); assert.equal(replies.length, 1); assert.equal(ToolDispatcher.isSceneBusy, false);
});

test('场景保存/关闭与变换分发保留会话凭证及未执行的恢复信息', () => {
  const packet = { code: 'SCENE_CONTEXT_CHANGED', executed: false, recovery: { tool: 'get_scene_hierarchy' } };
  const mocks = {
    '../core/CommandQueue': { CommandQueue: { getBlockedReason: () => '', callSceneScriptWithTimeout(pkg, method, args, cb) {
      assert.equal(args.expected_scene_context, 'stale'); cb('SCENE_CONTEXT_CHANGED', packet);
    } } },
  };
  const { ToolDispatcher } = loadSource('tools/ToolDispatcher.ts', { Editor: {} }, mocks);
  for (const name of ['save_scene', 'save_prefab', 'close_prefab', 'update_node_transform']) {
    let called = false;
    ToolDispatcher.handleMcpCall(name, { id: 'target', expected_scene_context: 'stale' }, (err, result) => {
      called = true; assert.equal(err, 'SCENE_CONTEXT_CHANGED'); assert.equal(result, packet);
    });
    assert.equal(called, true);
  }
});

test('路径别名把定位的场景凭证送到写入 IPC', () => {
  const calls = [];
  const mocks = {
    '../core/CommandQueue': { CommandQueue: { getBlockedReason: () => '', callSceneScriptWithTimeout(pkg, method, args, cb) {
      calls.push({ method, args });
      if (method === 'execute-capability') return cb(null, { uuid: 'same-id', editState: { sceneContext: 'previous' } });
      cb('SCENE_CONTEXT_CHANGED', { executed: false });
    } } },
  };
  const { ToolDispatcher } = loadSource('tools/ToolDispatcher.ts', { Editor: {} }, mocks);
  ToolDispatcher.handleMcpCall('set_component_properties', { path: 'Canvas/Target', componentType: 'cc.Label', properties: { string: 'x' } },
    (err, data) => { assert.equal(err, 'SCENE_CONTEXT_CHANGED'); assert.equal(data.executed, false); });
  assert.equal(calls[1].args.nodeId, 'same-id');
  assert.equal(calls[1].args.expected_scene_context, 'previous');
});
