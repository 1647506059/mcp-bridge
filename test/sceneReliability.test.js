const assert = require('node:assert/strict');
const { test } = require('node:test');
const { loadSource, fakeClock } = require('./sourceHarness');

function fixture() {
  let seq = 0;
  class Component {}
  class Asset {}
  class SpriteFrame extends Asset {}
  class Texture2D extends Asset {}
  class ParticleAsset extends Asset {}
  class Sprite extends Component { constructor() { super(); this.spriteFrame = null; } }
  Sprite.SizeMode = { CUSTOM: 1 };
  class ParticleSystem extends Component { resetSystem() {} }
  class Node {
    constructor(name) { this.name = name; this.uuid = 'fake-' + ++seq; this._components = []; this.children = []; }
    destroy() { clock.setTimeout(() => { this.destroyed = true; }, 20); }
    addComponent(C) { const c = new C(); this._components.push(c); return c; }
    get childrenCount() { return this.children.length; }
    getComponent(C) { return this._components.find(c => c instanceof C) || null; }
  }
  const scene = new Node('Scene'), node = new Node('Target'), comp = new Component();
  comp.target = null; comp.string = ''; comp.uuid = 'component'; node._components.push(comp);
  const particle = node.addComponent(ParticleSystem); particle.texture = null; particle.file = null;
  const loads = [], replies = [], clock = fakeClock();
  const cc = { Node, Component, Asset, Sprite, SpriteFrame, Texture2D, ParticleAsset, ParticleSystem, Canvas: class {}, String: 'String',
    Class: { Attr: { getClassAttrs: () => ({ 'target$_$ctor': Node }) } },
    isValid: value => !value.destroyed, director: { getScene: () => scene }, engine: { getInstanceById: id => id === 'parent' || id === scene.uuid ? scene : id === 'target' || id === node.uuid ? node : null },
    assetManager: { loadAny(id, callback) { loads.push(callback); } }, js: { getClassByName: () => Component, getClassName: () => "cc.Component" } };
  const mode = { name: "prefab" };
  const editMode = { curMode: () => mode, pop() { clock.setTimeout(() => { mode.name = "scene"; }, 100); } };
  const Editor = { require: () => editMode, Utils: { UuidUtils: { isUuid: s => typeof s === 'string' && s.length > 20, decompressUuid: s => s } },
    Ipc: { sendToMain() {}, sendToAll() {} }, warn() {}, log() {}, error() {} };
  return { scene, api: loadSource('scene-script.ts', { cc, Editor, ...clock }), cc, node, comp, particle, loads, replies, clock,
    event: { reply: (...args) => replies.push(args) } };
}

test('创建默认精灵等待加载，失败只报告一次且无提前成功', async () => {
  const s = fixture();
  s.api['create-node'](s.event, { type: 'sprite', name: 'Probe', parentId: 'parent', defaultSpriteUuid: 'uuid', returnDetails: true });
  assert.equal(s.replies.length, 0); assert.equal(s.loads.length, 1);
  s.loads[0](new Error('load failed')); await new Promise(setImmediate);
  assert.equal(s.replies.length, 1); assert.match(s.replies[0][0].message, /load failed/);
  s.loads[0](null, new s.cc.SpriteFrame()); await new Promise(setImmediate); assert.equal(s.replies.length, 1);
});

test('特效资源成功加载后才返回完成，失败不覆盖原资源', async () => {
  const s = fixture(), original = new s.cc.ParticleAsset(); s.particle.file = original;
  s.api['manage-vfx'](s.event, { action: 'update', nodeId: 'target', properties: { file: 'uuid' } });
  assert.equal(s.replies.length, 0);
  s.loads[0](new Error('vfx failed')); await new Promise(setImmediate);
  assert.equal(s.particle.file, original); assert.match(s.replies[0][0].message, /vfx failed/);
});

test('拼错字段与无法解析的节点引用明确失败，保留原值', async () => {
  for (const properties of [{ missingProperty: 123 }, { target: '00000000-0000-0000-0000-000000000099' }]) {
    const s = fixture();
    await s.api['manage-components'](s.event, { nodeId: 'target', action: 'update', componentId: 'component', properties });
    assert.ok(s.replies[0][0]); assert.equal(s.comp.target, null); assert.equal(s.comp.missingProperty, undefined);
  }
});

test('离线删除只清理层级集合，保留普通数组空槽、删除引用的占位及其顺序', () => {
  const { OfflinePrefabEditor: O } = loadSource('utils/OfflinePrefabEditor.ts');
  const graph = [{ __type__: 'cc.Prefab', data: { __id__: 1 } },
    { __type__: 'cc.Node', _children: [{ __id__: 2 }, { __id__: 3 }], _components: [] },
    { __type__: 'cc.Node', _children: [], _components: [] },
    { __type__: 'cc.Node', _children: [], _components: [{ __id__: 4 }] },
    { __type__: 'CustomComponent', slots: [{ __uuid__: 'A' }, null, { __uuid__: 'B' }, { __id__: 2 }] }];
  O.physicalEraseAndRealign(graph, [2, 2]);
  assert.equal(graph.length, 4); assert.equal(graph[1]._children.length, 1);
  assert.equal(graph[1]._children[0].__id__, 2); assert.equal(graph[2]._components[0].__id__, 3);
  assert.equal(graph[3].slots.length, 4); assert.equal(graph[3].slots[1], null); assert.equal(graph[3].slots[3], null);
});


test('删除节点与退出预制体等待实际状态变化后才回复', () => {
  const a = fixture(); a.api['delete-node'](a.event, { uuid: 'target' });
  assert.equal(a.replies.length, 0); a.clock.tick(16); assert.equal(a.replies.length, 0);
  a.clock.tick(32); assert.equal(a.replies.length, 1); assert.equal(a.replies[0][0], null);
  const b = fixture(); b.api['close-prefab'](b.event, {});
  b.clock.tick(50); assert.equal(b.replies.length, 0); b.clock.tick(50);
  assert.equal(b.replies.length, 1); assert.equal(b.replies[0][0], null);
});

test('整组字段预检在无效引用前不提前改写文本', async () => {
  const s = fixture(); s.comp.string = 'before';
  await s.api['manage-components'](s.event, { action: 'update', nodeId: 'target', componentId: 'component', properties: { string: 'after', target: 'missing' } });
  assert.ok(s.replies[0][0]); assert.equal(s.comp.string, 'before');
});


test('引用搜索实际出口分页不重漏，预算耗尽返回错误，旧响应 wrapper 保持兼容', () => {
  const s = fixture(), asset = new s.cc.Asset(); asset._uuid = 'asset'; s.scene.children.push(s.node);
  s.comp.first = asset; s.comp.second = asset; s.comp.third = asset;
  const query = args => { let reply; s.api['find-references']({ reply: (...r) => reply = r }, { targetId: 'asset', targetType: 'asset', ...args }); return reply; };
  const legacy = query({}); assert.equal(legacy[0], null); assert.equal(legacy[1].referenceCount, 3); assert.equal(legacy[1].references.length, 3);
  const first = query({ pageSize: 1 }); assert.equal(first[1].references.length, 1); assert.equal(first[1].truncated, true);
  const second = query({ pageSize: 2, cursor: first[1].nextCursor });
  assert.equal(second[1].references.length, 2); assert.equal(second[1].nextCursor, null);
  assert.equal(new Set([...first[1].references, ...second[1].references].map(r => r.propertyName)).size, 3);
  assert.ok(query({ maxVisited: 1 })[0]); s.comp.second = null;
  assert.match(query({ pageSize: 1, cursor: first[1].nextCursor })[0].message, /变化/);
});

test('层级截断提供可继续的 child query，子节点变化后拒绝旧版本', () => {
  const s = fixture(); s.scene.children.push(new s.cc.Node('A'), new s.cc.Node('B'), new s.cc.Node('C'));
  const get = args => { let reply; s.api['get-hierarchy']({ reply: (...r) => reply = r }, { nodeId: 'parent', depth: 1, childPageSize: 1, ...args }); return reply; };
  const first = get({}); assert.equal(first[1].children[0].name, 'A');
  const next = get(first[1].nextChildrenQuery); assert.equal(next[1].children[0].name, 'B');
  s.scene.children.pop(); assert.match(get(first[1].nextChildrenQuery)[0].message, /变化/);
});

test('编辑会话在同一场景内稳定，同 UUID 的场景重建后失效并阻止旧会话写入', async () => {
  const s = fixture(); let first;
  s.api['get-edit-state']({ reply: (err, value) => { assert.equal(err, null); first = value; } });
  assert.equal(typeof first.sceneContext, 'string');
  s.api['get-edit-state']({ reply: (err, value) => assert.equal(value.sceneContext, first.sceneContext) });
  const replacement = new s.cc.Node('Scene'); replacement.uuid = s.scene.uuid;
  s.cc.director.getScene = () => replacement;
  await s.api['manage-components'](s.event, { action: 'update', nodeId: 'target', componentId: 'component',
    properties: { string: 'should-not-write' }, expected_scene_context: first.sceneContext });
  assert.equal(s.comp.string, ''); assert.match(s.replies[0][0].message, /SCENE_CONTEXT_CHANGED/);
  assert.equal(s.replies[0][1].code, 'SCENE_CONTEXT_CHANGED'); assert.equal(s.replies[0][1].executed, false);
  assert.notEqual(s.replies[0][1].editState.sceneContext, first.sceneContext);
});

test('重新打开相同预制体时，即使 UUID 相同也生成新会话并返回真实根节点', () => {
  const s = fixture();
  const root = new s.cc.Node('Prefab'); root._prefab = { asset: { _uuid: 'prefab-asset' } }; s.scene.children.push(root);
  const read = () => { let state; s.api['get-edit-state']({ reply: (err, value) => state = value }); return state; };
  const first = read(); assert.equal(first.rootNodeId, root.uuid); assert.equal(first.prefabUuid, 'prefab-asset');
  const next = new s.cc.Node('Prefab'); next.uuid = root.uuid; next._prefab = root._prefab; s.scene.children[0] = next;
  assert.notEqual(read().sceneContext, first.sceneContext);
});

test('失效节点返回可执行的重新定位提示，查询失败不回退成整个场景', async () => {
  const s = fixture();
  s.api['get-hierarchy'](s.event, { nodeId: 'expired', depth: 1 });
  await s.api['manage-components'](s.event, { action: 'get', nodeId: 'expired' });
  for (const [err, result] of s.replies) {
    assert.match(err.message, /NODE_NOT_FOUND/); assert.equal(result.code, 'NODE_NOT_FOUND');
    assert.equal(result.executed, false); assert.equal(result.recovery.tool, 'get_scene_hierarchy');
    assert.equal(result.recovery.arguments.nodeId, undefined); assert.ok(result.editState.sceneContext);
  }
});

test('当前会话允许查询并回传同一凭证，批处理找不到节点后停止依赖写入', async () => {
  const s = fixture(); let state, hierarchy;
  s.api['get-edit-state']({ reply: (err, value) => state = value });
  s.api['get-hierarchy']({ reply: (err, value) => { assert.equal(err, null); hierarchy = value; } }, { depth: 1, expected_scene_context: state.sceneContext });
  assert.equal(hierarchy.editState.sceneContext, state.sceneContext);
  s.api['execute-scene-batch'](s.event, { expected_scene_context: state.sceneContext, operations: [
    { tool: 'get_scene_hierarchy', params: { nodeId: 'expired', depth: 1 } },
    { tool: 'manage_components', params: { action: 'update', nodeId: 'target', componentId: 'component', properties: { string: 'should-not-write' } } },
  ] });
  await new Promise(setImmediate);
  assert.equal(s.comp.string, ''); assert.match(String(s.replies[0][0]), /后续未执行/);
  assert.equal(s.replies[0][1].length, 1); assert.equal(s.replies[0][1][0].result.code, 'NODE_NOT_FOUND');
});

test('节点按路径解析时也校验会话，普通脚本错误不误报成未执行', async () => {
  const s = fixture();
  await s.api['execute-capability'](s.event, { tool: 'resolve_node', args: { path: 'Target', expected_scene_context: 'stale' } });
  assert.equal(s.replies[0][1].code, 'SCENE_CONTEXT_CHANGED');
  await s.api['execute-javascript'](s.event, { code: 'throw new Error("NODE_NOT_FOUND");' });
  assert.equal(s.replies[1][1].executed, undefined);
});
