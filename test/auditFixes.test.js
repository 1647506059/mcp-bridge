const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { loadSource, fakeClock } = require('./sourceHarness');

function temporary(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-bridge-audit-'));
  t.after(() => { assert.equal(path.dirname(root), os.tmpdir()); fs.rmSync(root, { recursive: true, force: true }); });
  return root;
}
function prefab() {
  return [{ __type__: 'cc.Prefab', data: { __id__: 1 } },
    { __type__: 'cc.Node', _name: 'Root', _parent: null, _children: [], _components: [] }];
}
const quiet = { Logger: { warn() {}, error() {}, success() {}, info() {} } };

test('HTTP拒绝外部Origin、null Origin及DNS重绑定Host，保留本机stdio与同源调用', async t => {
  const { HttpServer: server } = loadSource('core/HttpServer.ts', { Editor: {} }, { './Logger': quiet });
  let dispatched = 0;
  const port = await new Promise(resolve => server.start(0, (req, res) => { dispatched++; res.end('{}'); }, resolve));
  t.after(() => server.stop());
  const request = headers => new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, method: 'POST', headers: { 'Content-Type': 'text/plain', Connection: 'close', ...headers } }, res => {
      res.resume(); res.on('end', () => resolve({ status: res.statusCode, cors: res.headers['access-control-allow-origin'] }));
    }); req.on('error', reject); req.end('{}');
  });
  assert.equal((await request({})).status, 200);
  for (const Origin of ['http://localhost:9999', 'https://untrusted.example', 'null']) assert.equal((await request({ Origin })).status, 403);
  assert.equal((await request({ Host: 'untrusted.example:' + port })).status, 403);
  const origin = 'http://127.0.0.1:' + port;
  assert.equal((await request({ Origin: origin })).cors, origin);
  assert.equal(dispatched, 2);
});

test('离线资源入口拒绝目录链接越界，允许assets内普通新路径和内部链接', async t => {
  const root = temporary(t), project = path.join(root, 'project'), assets = path.join(project, 'assets'), outside = path.join(root, 'outside');
  fs.mkdirSync(assets, { recursive: true }); fs.mkdirSync(outside);
  const file = path.join(outside, 'view.prefab'), original = JSON.stringify(prefab()); fs.writeFileSync(file, original);
  fs.symlinkSync(outside, path.join(assets, 'external'), 'junction');
  const { assertInsideDirectory } = loadSource('utils/ProjectPath.ts');
  assert.throws(() => assertInsideDirectory(assets, path.join(assets, 'external', 'view.prefab')), /工程外/);
  assert.throws(() => assertInsideDirectory(assets, path.join(assets, 'external', 'new', 'view.prefab')), /工程外/);
  assert.equal(assertInsideDirectory(assets, path.join(assets, 'new', 'view.prefab')), path.join(assets, 'new', 'view.prefab'));
  fs.mkdirSync(path.join(assets, 'internal'));
  fs.symlinkSync(path.join(assets, 'internal'), path.join(assets, 'linked'), 'junction');
  assert.doesNotThrow(() => assertInsideDirectory(assets, path.join(assets, 'linked', 'new.prefab')));
  const { ToolDispatcher: T } = loadSource('tools/ToolDispatcher.ts', { Editor: { Project: { path: project }, assetdb: {
    urlToFspath: url => url === 'db://assets' ? assets : path.join(assets, url.slice('db://assets/'.length)),
  } } });
  const error = await new Promise(resolve => T.handleMcpCall('modify_prefab_offline', {
    prefabUrl: 'db://assets/external/view.prefab', operations: [{ action: 'update_property', properties: { name: 'wrong' } }],
  }, resolve));
  assert.match(String(error), /工程外/); assert.equal(fs.readFileSync(file, 'utf8'), original);
});

function instantiateFixture() {
  let load, calls = 0;
  class Node {
    constructor(uuid) { this.uuid = uuid; this.parent = null; this.children = []; }
    removeFromParent() { this.parent = null; }
    destroy() { this.destroyed = true; }
  }
  class Prefab {}
  const scene = new Node('scene'), parent = new Node('parent'); parent.parent = scene;
  const state = { scene, throws: false };
  const cc = { Node, Prefab, isValid: n => !n.destroyed, director: { getScene: () => state.scene },
    engine: { getInstanceById: id => id === 'parent' ? parent : null },
    assetManager: { loadAny(id, cb) { load = cb; } },
    instantiate() { calls++; if (state.throws) throw new Error('bad prefab'); return new Node('instance'); } };
  const api = loadSource('scene-script.ts', { cc, Editor: { Ipc: { sendToMain() {}, sendToAll() {} } } });
  return { state, parent, Prefab, Node, api, get calls() { return calls; }, load: (err, asset) => load(err, asset) };
}
test('实例化异步异常准确返回一次，加载错误与错误资源类型均不留下无回执操作', async () => {
  for (const kind of ['instantiate', 'load', 'type', 'success']) {
    const s = instantiateFixture(), replies = []; s.state.throws = kind === 'instantiate';
    const pending = s.api['instantiate-prefab']({ reply: (...args) => replies.push(args) }, { prefabUuid: 'asset', parentId: 'parent' });
    s.load(kind === 'load' ? new Error('download failed') : null, kind === 'type' ? {} : new s.Prefab());
    await pending; assert.equal(replies.length, 1);
    if (kind === 'success') assert.equal(replies[0][0], null);
    else assert.match(String(replies[0][0]), kind === 'instantiate' ? /bad prefab/ : kind === 'load' ? /download failed/ : /不是预制体/);
  }
});
test('预制体加载期间切换场景或删除父节点时拒绝挂载', async () => {
  for (const change of ['scene', 'parent']) {
    const s = instantiateFixture(), replies = [];
    const pending = s.api['instantiate-prefab']({ reply: (...args) => replies.push(args) }, { prefabUuid: 'asset', parentId: 'parent' });
    if (change === 'scene') s.state.scene = new s.Node('different'); else s.parent.destroy();
    s.load(null, new s.Prefab()); await pending;
    assert.equal(s.calls, 0); assert.match(String(replies[0][0]), /已变化/);
  }
});

test('已打开资源返回当前凭证，不重新投递原生切换', () => {
  for (const prefab of [true, false]) {
    const clock = fakeClock(), replies = [];
    let pending = 0, sent = 0;
    const state = { mode: prefab ? 'prefab' : 'scene', sceneUuid: 'target', prefabUuid: 'target', rootNodeId: 'root', sceneContext: 'current' };
    const Q = { callSceneScriptWithTimeout(p, method, args, cb) { cb(null, { uuid: 'target' }); },
      trackEditorOperation() { pending++; return () => pending--; }, blockPending() {} };
    const send = () => sent++;
    const Editor = { assetdb: { urlToUuid: () => 'target' }, Ipc: { sendToMain: send, sendToAll: send },
      Scene: { callSceneScript(p, m, a, cb) { cb(null, state); } } };
    const { EditorSceneTools: T } = loadSource('tools/EditorSceneTools.ts', { ...clock, Editor }, { '../core/CommandQueue': { CommandQueue: Q } });
    T.open('db://assets/view.prefab', prefab, (...args) => replies.push(args), () => {});
    assert.equal(replies.length, 0);
    clock.tick(200);
    assert.equal(replies.length, 1); assert.equal(replies[0][1].alreadyOpen, true);
    assert.equal(replies[0][1].sceneContext, 'current');
    assert.equal(pending, 0); assert.equal(sent, 0);
  }
});
test('场景UUID相同而对象更换时，编辑实例标识仍变化', () => {
  let scene = { uuid: 'same', children: [] }; const replies = [];
  const api = loadSource('scene-script.ts', { process, cc: { director: { getScene: () => scene } }, Editor: { require: () => ({ curMode: () => ({ name: 'scene' }) }) } });
  const read = () => api['get-edit-state']({ reply: (err, state) => { assert.equal(err, null); replies.push(state.sceneInstanceId); } });
  read(); read(); assert.equal(replies[0], replies[1]);
  scene = { uuid: 'same', children: [] }; read(); assert.notEqual(replies[0], replies[2]);
});

test('离线SpriteFrame引用写入实际序列化字段，并支持绑定根节点和拒绝空引用', t => {
  const root = temporary(t), file = path.join(root, 'view.prefab'), data = prefab(); data[1]._components.push({ __id__: 2 });
  data.push({ __type__: 'cc.Sprite', node: { __id__: 1 }, _spriteFrame: null, target: null }); fs.writeFileSync(file, JSON.stringify(data));
  const { OfflinePrefabEditor: O } = loadSource('utils/OfflinePrefabEditor.ts', {}, { '../core/Logger': quiet });
  assert.equal(O.modify(file, [
    { action: 'set_reference', componentType: 'cc.Sprite', propertyName: 'spriteFrame', referenceValue: { uuid: 'image' } },
    { action: 'set_reference', componentType: 'cc.Sprite', propertyName: 'target', referenceValue: { path: '' } },
  ]).success, true);
  const sprite = JSON.parse(fs.readFileSync(file, 'utf8'))[2]; assert.equal(sprite._spriteFrame.__uuid__, 'image'); assert.equal(sprite.target.__id__, 1);
  const before = fs.readFileSync(file, 'utf8');
  assert.equal(O.modify(file, [{ action: 'set_reference', propertyName: 'bad', referenceValue: {} }]).success, false);
  assert.equal(fs.readFileSync(file, 'utf8'), before);
});
test('自定义脚本的同名 spriteFrame 引用仍保存到原字段', t => {
  const root = temporary(t), file = path.join(root, 'view.prefab'), data = prefab();
  data[1]._components = [{ __id__: 2 }];
  data.push({ __type__: 'CustomPanel', node: { __id__: 1 }, spriteFrame: null });
  fs.writeFileSync(file, JSON.stringify(data));
  const { OfflinePrefabEditor: O } = loadSource('utils/OfflinePrefabEditor.ts', {}, { '../core/Logger': quiet });
  const result = O.modify(file, [
    { action: 'set_reference', componentType: 'CustomPanel', propertyName: 'spriteFrame', referenceValue: { uuid: 'image' } },
  ]);
  assert.equal(result.success, true, result.error);
  const saved = JSON.parse(fs.readFileSync(file))[2];
  assert.deepEqual(saved.spriteFrame, { __uuid__: 'image' });
  assert.equal(Object.hasOwn(saved, '_spriteFrame'), false);
});
test('克隆按钮深拷贝事件对象和嵌套引用，外部引用保留且原对象不受影响', t => {
  const root = temporary(t), file = path.join(root, 'view.prefab'), data = prefab(); data[1]._children = [{ __id__: 2 }];
  data.push({ __type__: 'cc.Node', _name: 'Button', _id: 'old-node-id', _parent: { __id__: 1 }, _children: [], _components: [{ __id__: 3 }] },
    { __type__: 'cc.Button', _id: 'old-component-id', node: { __id__: 2 }, clickEvents: [{ __id__: 4 }], targets: [{ __id__: 2 }, { __id__: 1 }], config: { __id__: 5 } },
    { __type__: 'cc.ClickEvent', target: { __id__: 2 }, handler: 'onClick' }, { __type__: 'Config', nested: { rows: [{ __id__: 2 }] } });
  fs.writeFileSync(file, JSON.stringify(data));
  const { OfflinePrefabEditor: O } = loadSource('utils/OfflinePrefabEditor.ts', {}, { '../core/Logger': quiet });
  const result = O.modify(file, [{ action: 'clone_node', targetPath: 'Button', nodeName: 'Clone' }]); assert.equal(result.success, true, result.error);
  const d = JSON.parse(fs.readFileSync(file, 'utf8')), cloneId = d[1]._children[1].__id__, node = d[cloneId], comp = d[node._components[0].__id__];
  assert.notEqual(comp.clickEvents[0].__id__, 4); assert.equal(d[comp.clickEvents[0].__id__].target.__id__, cloneId);
  assert.equal(comp.targets[0].__id__, cloneId); assert.equal(comp.targets[1].__id__, 1);
  assert.equal(d[comp.config.__id__].nested.rows[0].__id__, cloneId);
  assert.equal(d[4].target.__id__, 2); assert.equal(node._id, ''); assert.equal(comp._id, '');
});
test('克隆预制体根到自身下面时保持本资源PrefabInfo.root指向资源根', t => {
  const root = temporary(t), file = path.join(root, 'root.prefab'), data = prefab();
  data[1]._prefab = { __id__: 2 }; data.push({ __type__: 'cc.PrefabInfo', root: { __id__: 1 }, asset: { __id__: 0 }, fileId: 'original' });
  fs.writeFileSync(file, JSON.stringify(data));
  const { OfflinePrefabEditor: O } = loadSource('utils/OfflinePrefabEditor.ts', {}, { '../core/Logger': quiet });
  const result = O.modify(file, [{ action: 'clone_node', targetPath: '', newParentPath: '/', nodeName: 'Clone' }]); assert.equal(result.success, true, result.error);
});

test('场景批处理尊重每项spriteFrameUuid及前序$ref，没有指定时才用默认图片', async () => {
  const scene = {}; const api = loadSource('scene-script.ts', { cc: { director: { getScene: () => scene } }, Editor: { Ipc: { sendToMain() {}, sendToAll() {} } } });
  api['create-node'] = (event, args) => event.reply(null, { selected: args.defaultSpriteUuid, uuid: 'from-first' });
  const result = await new Promise(resolve => api['execute-scene-batch']({ reply: (error, result) => resolve({ error, result }) }, {
    defaultSpriteUuid: 'default', operations: [
      { id: 'first', tool: 'create_node', params: { name: 'A', type: 'sprite', spriteFrameUuid: 'custom' } },
      { tool: 'create_node', params: { name: 'B', type: 'button', spriteFrameUuid: { $ref: 'first.uuid' } } },
      { tool: 'create_node', params: { name: 'C', type: 'sprite' } },
    ],
  }));
  assert.equal(result.error, null); assert.deepEqual(Array.from(result.result, x => x.result.selected), ['custom', 'from-first', 'default']);
});
test('材质Uniform更新落盘并保留未修改参数，刷新失败明确报错', async t => {
  const root = temporary(t), file = path.join(root, 'sample.mtl'); fs.writeFileSync(file, JSON.stringify({ _techniqueData: { '0': { props: { roughness: 0.2, keep: 7 }, defines: {} } } }));
  let refreshFailure = null;
  const { ToolDispatcher: T } = loadSource('tools/ToolDispatcher.ts', { Editor: { assetdb: { exists: () => true, urlToFspath: () => file, refresh: (url, cb) => cb(refreshFailure) } } });
  const update = () => new Promise(resolve => T.manageMaterial({ action: 'update', path: 'db://assets/sample.mtl', properties: { uniforms: { roughness: 0.9 } } }, error => resolve(error)));
  assert.equal(await update(), null); const values = JSON.parse(fs.readFileSync(file, 'utf8'))._techniqueData['0'].props;
  assert.deepEqual(values, { roughness: 0.9, keep: 7 });
  refreshFailure = new Error('refresh failed'); assert.match(String(await update()), /刷新失败/);
});
test('纹理创建共用Meta字段映射，保存失败不报告成功且说明已创建', async () => {
  for (const failure of [false, true, 'throw']) {
    const clock = fakeClock(); let reply, saved;
    const meta = { type: 'sprite', subMetas: { sprite: { borderTop: 0, borderBottom: 0, borderLeft: 0, borderRight: 0 } } };
    // 原生导入结束后资源已在AssetDB存在。
    const db = { exists: () => true, urlToUuid: () => 'uuid', loadMeta: () => meta, saveMeta(uuid, text, cb) { saved = JSON.parse(text); if (failure === 'throw') throw new Error('disk failed'); cb(failure ? new Error('disk failed') : null); } };
    const create = { action: 'create', path: 'db://assets/a.png', properties: { border: [10, 20, 30, 40] } };
    // 模拟import真正完成后，AssetDB从missing变为exists。
    let exists = false;
    const Editor = { assetdb: { ...db, exists: () => exists } };
    const { ToolDispatcher: U } = loadSource('tools/ToolDispatcher.ts', { ...clock, Editor }, { '../utils/AssetPatcher': { AssetPatcher: {
      safeCreateAsset(url, bytes, cb, post) { exists = true; post((error, result) => { reply = { error, result }; }); },
    } } });
    await U.manageTexture(create, () => {}); clock.tick(100);
    assert.equal(saved.subMetas.sprite.borderTop, 10); assert.equal(saved.subMetas.sprite.borderRight, 40);
    if (failure) assert.match(String(reply.error), /已创建.*disk failed/); else assert.equal(reply.error, null);
  }
});
test('纹理创建找不到唯一 SpriteFrame 时保留导入结果并报告九宫格失败', async () => {
  for (const subMetas of [{}, { first: { importer: 'sprite-frame' }, second: { importer: 'sprite-frame' } }]) {
    let exists = false, reply;
    const Editor = { assetdb: { exists: () => exists, urlToUuid: () => 'texture', loadMeta: () => ({ type: 'sprite', subMetas }),
      saveMeta() { assert.fail('不应保存含歧义的 Meta'); } } };
    const { ToolDispatcher: T } = loadSource('tools/ToolDispatcher.ts', { Editor }, { '../utils/AssetPatcher': { AssetPatcher: {
      safeCreateAsset(url, bytes, cb, post) { exists = true; post((error, result) => { reply = { error, result }; }); },
    } } });
    await T.manageTexture({ action: 'create', path: 'db://assets/a.png', properties: { border: [1, 2, 3, 4] } }, () => {});
    assert.match(reply.error, /已创建.*SpriteFrame.*a\.png/);
    assert.equal(reply.result, undefined);
  }
});
