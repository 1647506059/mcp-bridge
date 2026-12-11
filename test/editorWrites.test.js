const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { loadSource, fakeClock } = require('./sourceHarness');

function atlasHarness(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-refresh-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const assets = 'db://assets', calls = [], urls = new Set();
  const file = url => path.join(root, url.slice(assets.length));
  const put = (url, text) => {
    fs.mkdirSync(path.dirname(file(url)), { recursive: true });
    fs.writeFileSync(file(url), text);
  };
  const makeAtlas = (url, texture) => put(url, `<plist><dict><key>frames</key><dict><key>metadata</key><dict/></dict><key>metadata</key><dict>
      <key>extra</key><dict><key>realTextureFileName</key><string>nested.png</string></dict>
      <key>textureFileName</key><string>unused.png</string><key>realTextureFileName</key><string>${texture}</string>
      </dict></dict></plist>`);
  const options = { watch: 'watch-on', entryError: null, badBinding: false };
  const png = url => url.slice(0, url.lastIndexOf('/')) + '/art&balls.png';
  const uuid = url => urls.has(url) ? url : undefined;
  function add(url) {
    urls.add(url);
    if (fs.statSync(file(url)).isDirectory()) {
      for (const name of fs.readdirSync(file(url)).sort()) add(`${url}/${name}`);
    } else if (path.basename(url) === 'balls.plist') {
      put(url + '.meta', JSON.stringify({ uuid: url, rawTextureUuid: options.badBinding ? 'wrong' : uuid(png(url)) }));
    }
  }
  const assetdb = {
    urlToFspath: file, urlToUuid: uuid, uuidToUrl: uuid,
    fspathToUuid: f => uuid(`${assets}/${path.relative(root, f).split(path.sep).join('/')}`),
    refresh(url, callback) {
      assert.equal(options.watch, 'watch-off');
      calls.push(url);
      if (options.entryError) return callback(null, [{ url, error: options.entryError }]);
      add(url);
      callback(null, []);
    },
    getWatchState: () => options.watch,
    watchOFF: () => { options.watch = 'watch-off'; },
    watchON: () => { options.watch = 'watch-on'; },
  };
  const { EditorWriteTools } = loadSource('tools/EditorWriteTools.ts', { Editor: { assetdb } });
  const refresh = url => new Promise((resolve, reject) => EditorWriteTools.refreshAsset(url, (err, value) => err ? reject(err) : resolve(value)));
  return { calls, put, makeAtlas, options, refresh, urls, png, file };
}

test('新目录下刷新图集会让 Creator 从首个未注册父目录发布整棵资源树', async t => {
  const h = atlasHarness(t);
  const base = 'db://assets/Existing', nested = base + '/Art/Nested';
  const atlas = nested + '/balls.plist';
  h.urls.add(base);
  h.put(h.png(atlas), 'texture');
  h.makeAtlas(atlas, 'art&amp;balls.png');
  await h.refresh(atlas);
  assert.deepEqual(h.calls, [base + '/Art']);
  assert.ok(h.urls.has(nested));
  assert.equal(h.options.watch, 'watch-on');
});

test('已注册目录中先刷新配套纹理再刷新图集，并拒绝错误的导入回执', async t => {
  const h = atlasHarness(t);
  const atlas = 'db://assets/balls.plist', texture = h.png(atlas);
  h.put(texture, 'texture');
  h.makeAtlas(atlas, 'art&amp;balls.png');
  await h.refresh(atlas);
  assert.deepEqual(h.calls, [texture, atlas]);
  h.options.badBinding = true;
  await assert.rejects(h.refresh(atlas), /图集纹理绑定未同步/);
  h.options.entryError = 'native import failed';
  await assert.rejects(h.refresh(atlas), /native import failed/);
  assert.equal(h.options.watch, 'watch-on');
});

test('刷新粒子 plist 保持单文件导入，缺少纹理或有孤立 UUID 时阻止不完整导入', async t => {
  const h = atlasHarness(t);
  const atlas = 'db://assets/Imported/balls.plist', particle = 'db://assets/particles.plist';
  h.put(particle, '<plist><dict><key>particleLifespan</key><real>1</real></dict></plist>');
  await h.refresh(particle);
  fs.unlinkSync(h.file(particle));
  await assert.rejects(h.refresh(particle), /找不到要刷新的资源/);
  h.makeAtlas(atlas, 'art&amp;balls.png');
  await assert.rejects(h.refresh(atlas), /找不到要刷新的资源/);
  h.put(h.png(atlas), 'texture');
  h.urls.add(h.png(atlas));
  await assert.rejects(h.refresh(atlas), /已注册资源/);
  await assert.rejects(h.refresh(atlas + '.meta'), /具体资源文件/);
  assert.deepEqual(h.calls, [particle]);
});

test('TypeScript 刷新发现缓存不可访问时中止并恢复监听，成功回执标注 AssetDB 范围', async t => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-script-import-'));
  t.after(() => fs.rmSync(project, { recursive: true, force: true }));
  const assets = path.join(project, 'assets');
  const importPath = path.join(project, 'library', 'imports');
  const url = 'db://assets/Probe.ts';
  const uuid = '4b05f439-c080-42a1-a565-7ca216f886fc';
  const cache = path.join(importPath, uuid.slice(0, 2), `${uuid}.js`);
  fs.mkdirSync(assets);
  fs.writeFileSync(path.join(assets, 'Probe.ts'), 'export const probe = true;');

  let watch = 'watch-on', registered = true, imports = 0, cacheError = 'EACCES';
  let afterImport = () => {};
  const assetdb = {
    getWatchState: () => watch,
    watchOFF: () => { watch = 'watch-off'; },
    watchON: () => { watch = 'watch-on'; },
    urlToFspath: value => path.join(assets, value.slice('db://assets'.length)),
    urlToUuid: () => registered ? uuid : undefined,
    uuidToUrl: () => url,
    refresh(target, callback) {
      assert.equal(target, url);
      assert.equal(watch, 'watch-off');
      imports++;
      registered = true;
      callback(afterImport());
    },
  };
  const compiler = { _scriptsToCompile: [], _compileScripts: { flush() {} } };
  const { EditorWriteTools } = loadSource('tools/EditorWriteTools.ts', { Editor: { assetdb, importPath, ProjectCompiler: { compiler } } }, {
    fs: { ...fs, openSync(file, flags) {
      assert.equal(file, cache);
      assert.equal(flags, 'r');
      if (cacheError) throw Object.assign(new Error(cacheError), { code: cacheError });
      return fs.openSync(file, flags);
    } },
  });
  const refresh = () => new Promise((resolve, reject) =>
    EditorWriteTools.refreshAsset(url, (error, value) => error ? reject(error) : resolve(value)));

  await assert.rejects(refresh(), error => error.message.includes('EACCES') && error.message.includes(cache));
  assert.equal(imports, 0);
  assert.equal(watch, 'watch-on');

  cacheError = 'ENOENT';
  afterImport = () => { cacheError = 'EPERM'; };
  await assert.rejects(refresh(), /脚本导入缓存无法访问 \(EPERM\)/);
  assert.equal(imports, 1);
  assert.equal(watch, 'watch-on');

  cacheError = 'ENOENT';
  afterImport = () => { cacheError = 'EPERM'; return new Error('原生导入失败'); };
  await assert.rejects(refresh(), /脚本导入缓存无法访问 \(EPERM\)/);
  assert.equal(imports, 2);
  assert.equal(watch, 'watch-on');

  registered = false;
  afterImport = () => { cacheError = 'ENOENT'; };
  assert.match(await refresh(), /Creator 脚本编译批次已结束，运行预览需单独验证/);
  assert.equal(imports, 3);
  assert.equal(watch, 'watch-on');
});

test('不同客户端的脚本刷新依次等待 Creator 增量编译和监听恢复', async t => {
  const assets = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-compiler-queue-'));
  t.after(() => fs.rmSync(assets, { recursive: true, force: true }));
  for (const name of ['First.ts', 'Second.ts']) fs.writeFileSync(path.join(assets, name), 'export {};');
  const operations = [];
  let watch = 'watch-on', finishCompilation, resolvePrevious;
  let pending = new Promise(resolve => { resolvePrevious = resolve; });
  const compiler = { _scriptsToCompile: ['previous'], _compileScripts: { flush: () => pending } };
  const assetdb = {
    getWatchState: () => watch,
    watchOFF: () => { operations.push('pause'); watch = 'watch-off'; },
    watchON: () => { operations.push('resume'); watch = 'watch-on'; },
    urlToFspath: url => path.join(assets, url.slice('db://assets'.length)),
    urlToUuid: url => url,
    uuidToUrl: uuid => uuid,
    refresh(url, callback) {
      const name = path.basename(url);
      operations.push('import ' + name);
      assert.equal(watch, 'watch-off');
      compiler._scriptsToCompile.push(name);
      pending = new Promise(resolve => { finishCompilation = () => {
        operations.push('compiled ' + name);
        compiler._scriptsToCompile.length = 0;
        resolve();
      }; });
      callback(null, []);
    },
  };
  const { CommandQueue } = loadSource('core/CommandQueue.ts');
  const { EditorWriteTools } = loadSource('tools/EditorWriteTools.ts', {
    Editor: { assetdb, ProjectCompiler: { compiler } },
  }, { '../core/CommandQueue': { CommandQueue } });
  const enqueue = name => CommandQueue.enqueue(done => EditorWriteTools.refreshAsset('db://assets/' + name, error => {
    assert.equal(error, null);
    operations.push('reply ' + name);
    done();
  }));
  const first = enqueue('First.ts'), second = enqueue('Second.ts');
  const tick = () => new Promise(resolve => setImmediate(resolve));
  await tick();
  assert.deepEqual(operations, []);
  compiler._scriptsToCompile.length = 0;
  resolvePrevious();
  await tick();
  assert.deepEqual(operations, ['pause', 'import First.ts', 'resume']);
  assert.equal(CommandQueue.snapshot().waiting, 1);
  finishCompilation();
  await first;
  await tick();
  assert.deepEqual(operations, ['pause', 'import First.ts', 'resume', 'compiled First.ts', 'reply First.ts',
    'pause', 'import Second.ts', 'resume']);
  finishCompilation();
  await second;
  assert.deepEqual(operations.slice(-2), ['compiled Second.ts', 'reply Second.ts']);
  assert.equal(CommandQueue.snapshot().processing, false);
});

test('等已有脚本编译超时后，迟到的批次回执不会再启动资源刷新', async () => {
  const clock = fakeClock();
  let finishCompilation, pauses = 0, releases = 0;
  const pending = new Promise(resolve => { finishCompilation = resolve; });
  const compiler = { _scriptsToCompile: [], _compileScripts: { flush: () => pending } };
  const { EditorWriteTools } = loadSource('tools/EditorWriteTools.ts', {
    ...clock,
    Editor: { ProjectCompiler: { compiler }, assetdb: {
      getWatchState: () => 'watch-on', watchOFF() { pauses++; }, watchON() {},
    } },
  }, { '../core/CommandQueue': { CommandQueue: {
    trackEditorOperation: () => () => releases++, getBlockedReason: () => '',
  } } });
  const finished = new Promise(resolve => EditorWriteTools.refreshAsset('db://assets/Probe.ts', resolve));
  clock.tick(30000);
  assert.match(String(await finished), /尚未提交资源导入.*超时/);
  assert.equal(releases, 1);
  finishCompilation();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(pauses, 0);
});

test('独立重命名也等待存在确认与名称读回，保留Undo消息并传播失败', () => {
  let readReply, pending = 0, blocked = ''; const sent = [], replies = [], clock = fakeClock();
  const { EditorWriteTools } = loadSource('tools/EditorWriteTools.ts', {
    ...clock, Editor: { Ipc: { sendToPanel: (...args) => sent.push(args) } },
  }, { '../core/CommandQueue': { CommandQueue: { getBlockedReason: () => blocked,
    blockPending: reason => blocked = reason, trackEditorOperation: () => { pending++; return () => pending--; },
    callSceneScriptWithTimeout(pkg, method, args, cb) { assert.equal(method, 'get-node-name'); readReply = cb; } } } });
  const rename = id => EditorWriteTools.rename({ id, newName: 'confirmed' }, (...r) => replies.push(r));
  rename('node'); assert.equal(sent.length, 0); assert.equal(replies.length, 0);
  readReply(null, { name: 'before' }); assert.equal(sent[0][1], 'scene:set-property'); assert.equal(replies.length, 0);
  readReply(null, { name: 'confirmed' }); assert.equal(replies[0][0], null);
  rename('missing'); readReply(new Error('node missing')); assert.match(String(replies[1][0]), /node missing/); assert.equal(sent.length, 1);
  rename('node'); readReply(null, { name: 'before' }); readReply(null, { name: 'unchanged' });
  assert.equal(replies.length, 2); clock.tick(100); readReply(null, { name: 'confirmed' });
  assert.equal(replies[2][0], null); assert.equal(pending, 0);
  rename('slow'); readReply(null, { name: 'before' }); clock.tick(15000);
  assert.match(String(replies[3][0]), /尚未确认/); assert.ok(blocked); assert.equal(pending, 1);
  readReply(null, { name: 'confirmed' }); assert.equal(replies.length, 4); assert.equal(pending, 0);
});

test('重命名预查期间队列超时后不再发出写入消息', () => {
  let readReply, blocked = '', wrote = false, error;
  const { EditorWriteTools } = loadSource('tools/EditorWriteTools.ts', {
    Editor: { Ipc: { sendToPanel() { wrote = true; } } },
  }, { '../core/CommandQueue': { CommandQueue: { getBlockedReason: () => blocked,
    callSceneScriptWithTimeout(pkg, method, args, cb) { readReply = cb; } } } });
  EditorWriteTools.rename({ id: 'node', newName: 'x' }, err => error = err);
  blocked = 'operation timed out'; readReply(null, { name: 'before' });
  assert.equal(wrote, false); assert.equal(error, blocked);
});

test('离线落盘后的刷新等待真实回执，失败不报同步成功，重复回执只完成一次', () => {
  for (const fail of [false, true]) {
    let refreshReply, finished = 0; const replies = [];
    const { EditorWriteTools } = loadSource('tools/EditorWriteTools.ts', {
      Editor: { assetdb: { refresh(url, cb) { refreshReply = cb; } } },
    }, { '../core/CommandQueue': { CommandQueue: { trackEditorOperation: () => () => finished++ } } });
    EditorWriteTools.refreshAfterWrite('db://assets/test.prefab', (...r) => replies.push(r));
    assert.equal(replies.length, 0); assert.equal(finished, 0);
    refreshReply(fail ? new Error('refresh failed') : null); refreshReply(null);
    assert.equal(replies.length, 1); assert.equal(finished, 1);
    if (fail) assert.match(replies[0][0], /已落盘.*同步失败.*refresh failed/);
    else { assert.equal(replies[0][0], null); assert.match(replies[0][1], /AssetDB 已同步/); }
  }
});

test('AssetDB迟到回执前保持队列锁，60秒超时不让后续写操作越过', async () => {
  const clock = fakeClock(); let refreshReply, completed = false;
  const { CommandQueue } = loadSource('core/CommandQueue.ts', clock, { './Logger': { Logger: { error() {}, warn() {} } } });
  const { EditorWriteTools } = loadSource('tools/EditorWriteTools.ts', {
    ...clock, Editor: { assetdb: { refresh(url, cb) { refreshReply = cb; } } },
  }, { '../core/CommandQueue': { CommandQueue } });
  const active = CommandQueue.enqueue(done => EditorWriteTools.refreshAfterWrite('db://assets/test.prefab', () => { completed = true; done(); }));
  const waiting = CommandQueue.enqueue(() => assert.fail('must not run')).catch(err => err);
  clock.tick(60000); await active; assert.equal(completed, false); assert.ok(await waiting);
  await assert.rejects(CommandQueue.enqueue(() => assert.fail()), /超时/);
  refreshReply(null); assert.equal(completed, true);
  await CommandQueue.enqueue(done => done());
});

function prefabHarness(mode = 'scene') {
  const clock = fakeClock(), calls = [], replies = [];
  let sceneReply, refreshReply, content = '[{"__type__":"cc.Prefab"}]', stamp = 1, pending = 0, blocked = '';
  const queue = {
    getBlockedReason: () => blocked,
    blockPending(reason) { blocked = reason; },
    trackEditorOperation() { pending++; return () => pending--; },
    callSceneScriptWithTimeout(pkg, method, args, cb) { calls.push(method); sceneReply = cb; },
  };
  const { EditorWriteTools } = loadSource('tools/EditorWriteTools.ts', {
    ...clock, Editor: {
      Ipc: { sendToPanel: (...args) => calls.push(args) },
      assetdb: { urlToUuid: () => 'asset', urlToFspath: () => 'test.prefab', refresh(url, cb) { refreshReply = cb; } },
    },
  }, {
    '../core/CommandQueue': { CommandQueue: queue },
    fs: { readFileSync: () => content, statSync: () => ({ mtimeMs: stamp, size: content.length }) },
  });
  return {
    clock, calls, replies, queue, pending: () => pending,
    start: () => EditorWriteTools.updatePrefab({ path: 'db://assets/test.prefab', nodeId: 'root' }, (...r) => replies.push(r)),
    state: (overrides = {}) => sceneReply(null, { rootId: 'root', assetUuid: 'asset', mode, activePrefabUuid: 'asset', ...overrides }),
    sceneDone: err => sceneReply(err), refresh: err => refreshReply(err),
    write(value) { content = value; stamp++; },
  };
}

test('预制体更新拒绝错误主体，预制体模式等待保存与AssetDB双回执', () => {
  for (const mismatch of [{ rootId: 'child' }, { assetUuid: 'other' }, { activePrefabUuid: 'other' }]) {
    const h = prefabHarness('prefab'); h.start(); h.state(mismatch);
    assert.equal(h.replies.length, 1); assert.ok(h.replies[0][0]); assert.equal(h.calls.length, 1);
  }
  const h = prefabHarness('prefab'); h.start(); h.state();
  assert.equal(h.calls[1], 'save-prefab'); assert.equal(h.replies.length, 0);
  h.sceneDone(null); assert.equal(h.replies.length, 0); assert.equal(h.pending(), 1);
  h.refresh(null); assert.equal(h.replies[0][0], null); assert.equal(h.pending(), 0);
});

test('场景实例使用标准apply消息，完整文件稳定且刷新完成后才返回', () => {
  const h = prefabHarness(); h.start(); h.state();
  assert.equal(JSON.stringify(h.calls[1]), JSON.stringify(['scene', 'scene:apply-prefab', 'root']));
  h.clock.tick(200); assert.equal(h.replies.length, 0);
  h.write('[{"__type__":'); h.clock.tick(200); assert.equal(h.replies.length, 0);
  h.write('[{"__type__":"cc.Prefab","value":2}]'); h.clock.tick(200);
  assert.equal(h.replies.length, 0); h.clock.tick(200);
  assert.equal(h.pending(), 2); assert.equal(h.replies.length, 0);
  h.refresh(null); assert.equal(h.replies.length, 1); assert.equal(h.replies[0][0], null); assert.equal(h.pending(), 0);
});

test('应用相同内容时也接受编辑器实际重写后的稳定回执，不要求内容哈希变化', () => {
  const h = prefabHarness(); h.start(); h.state();
  h.write('[{"__type__":"cc.Prefab"}]'); h.clock.tick(400); h.refresh(null);
  assert.equal(h.replies.length, 1); assert.equal(h.replies[0][0], null); assert.equal(h.pending(), 0);
});

test('预制体落盘超时不重放，保留锁直到迟到的真实完成且仅回复一次', () => {
  const h = prefabHarness(); h.start(); h.state(); h.clock.tick(30000);
  assert.match(h.replies[0][0], /超时.*未确认/); assert.ok(h.queue.getBlockedReason()); assert.equal(h.pending(), 1);
  h.write('[{"__type__":"cc.Prefab","late":true}]'); h.clock.tick(2000); h.refresh(null);
  assert.equal(h.replies.length, 1); assert.equal(h.pending(), 0);
  assert.equal(h.calls.filter(Array.isArray).length, 1);
});


function assetDeletionFixture(initial = 'watch-on', requested = ['db://assets/probe.txt']) {
  const clock = fakeClock(), calls = [], replies = [], disk = new Set();
  const registered = new Set(requested);
  let state = initial, released = 0, blocked = '', deleteReply, autoReply = true, failed = null;
  const file = url => '/project/assets/' + url.slice('db://assets/'.length);
  for (const url of requested) { disk.add(file(url)); disk.add(file(url) + '.meta'); }
  const db = {
    exists: url => registered.has(url), urlToFspath: file,
    getWatchState: () => state,
    watchOFF() { calls.push('pause'); state = 'watch-stopping'; clock.setTimeout(() => state = 'watch-off', 40); },
    watchON() { calls.push('resume'); state = 'watch-starting'; clock.setTimeout(() => state = 'watch-on', 20); },
    delete(urls, callback) {
      calls.push({ urls: [...urls], state });
      deleteReply = error => {
        if (!error) for (const url of [...registered]) if (urls.some(root => url === root || url.startsWith(root + '/'))) registered.delete(url);
        callback(error);
      };
      if (autoReply) deleteReply(failed);
    },
  };
  const { EditorWriteTools } = loadSource('tools/EditorWriteTools.ts', { ...clock, process: { platform: 'win32' }, Editor: { assetdb: db } }, {
    fs: { existsSync: name => disk.has(name) },
    '../core/CommandQueue': { CommandQueue: { trackEditorOperation: () => () => released++, blockPending: reason => blocked = reason } },
  });
  return { clock, calls, replies, disk, file, db, requested, EditorWriteTools,
    start: () => EditorWriteTools.deleteAssets(requested, (...args) => replies.push(args)),
    single: () => EditorWriteTools.deleteAsset(requested[0], (...args) => replies.push(args)),
    removed: () => disk.clear(), released: () => released, blocked: () => blocked,
    holdReply: () => autoReply = false, reply: error => deleteReply(error), fail: error => failed = error,
    state: value => state = value,
  };
}

test('后台监听先暂停再删除，磁盘和meta完成后恢复快照，最后才释放执行锁', () => {
  const f = assetDeletionFixture(); f.single();
  assert.deepEqual(f.calls, ['pause']); // 旧实现会在 watch-on 时立即删除，留下过期快照。
  f.clock.tick(60);
  assert.deepEqual(f.calls[1], { urls: f.requested, state: 'watch-off' });
  assert.equal(f.replies.length, 0); assert.equal(f.released(), 0);
  f.disk.delete(f.file(f.requested[0])); f.clock.tick(30);
  assert.equal(f.calls.includes('resume'), false); // .meta 尚未移出。
  f.removed(); f.clock.tick(30);
  assert.equal(f.calls.at(-1), 'resume'); assert.equal(f.replies.length, 0);
  f.clock.tick(30);
  assert.equal(f.replies.length, 1); assert.equal(f.replies[0][0], null); assert.equal(f.released(), 1);
});

test('批量路径去重并合并父子目录，只进行一次原生删除与监听切换', () => {
  const f = assetDeletionFixture('watch-on', ['db://assets/folder/child.txt', 'db://assets/folder', 'db://assets/other.txt', 'db://assets/other.txt']);
  f.start(); f.clock.tick(60); f.removed(); f.clock.tick(100);
  const native = f.calls.filter(x => typeof x === 'object');
  assert.equal(native.length, 1);
  assert.deepEqual(native[0].urls, ['db://assets/folder', 'db://assets/other.txt']);
  assert.equal(f.calls.filter(x => x === 'pause').length, 1);
  assert.equal(f.calls.filter(x => x === 'resume').length, 1);
});

test('原监听已关闭时维持关闭，原生失败也恢复原先开启的监听', () => {
  const off = assetDeletionFixture('watch-off'); off.start(); off.removed(); off.clock.tick(30);
  assert.equal(off.calls.filter(x => typeof x === 'string').length, 0);
  assert.equal(off.replies[0][0], null);
  const on = assetDeletionFixture(); on.fail(new Error('delete failed')); on.start(); on.clock.tick(100);
  assert.equal(on.replies.length, 1); assert.match(String(on.replies[0][0]), /delete failed/);
  assert.equal(on.calls.at(-1), 'resume'); assert.equal(on.released(), 1);
});

test('暂停监听期间超时，迟到的暂停回执不能继续执行删除', () => {
  const f = assetDeletionFixture(); f.db.watchOFF = () => f.state('watch-stopping'); f.start(); f.clock.tick(30000);
  assert.equal(f.replies.length, 1); assert.ok(f.blocked()); assert.equal(f.released(), 0);
  f.state('watch-off'); f.clock.tick(1000);
  assert.equal(f.calls.filter(x => typeof x === 'object').length, 0);
  assert.equal(f.replies.length, 1); assert.equal(f.released(), 1);
});

test('删除回执迟到时保留锁，真实完成和监听恢复后释放且不重复回复', () => {
  const f = assetDeletionFixture(); f.holdReply(); f.start(); f.clock.tick(30000);
  assert.equal(f.replies.length, 1); assert.equal(f.released(), 0);
  f.removed(); f.reply(null); f.clock.tick(1000);
  assert.equal(f.replies.length, 1); assert.equal(f.released(), 1); assert.equal(f.calls.at(-1), 'resume');
});

test('整个批次预检失败时不暂停监听，也不部分删除', () => {
  for (const bad of ['db://assets', 'db://assets/../secret', 'db://assets/missing.txt']) {
    const f = assetDeletionFixture('watch-on', ['db://assets/probe.txt']);
    f.EditorWriteTools.deleteAssets([f.requested[0], bad], error => f.replies.push([error]));
    assert.equal(f.calls.length, 0); assert.ok(f.replies[0][0]); assert.equal(f.released(), 0);
  }
});

test('批量删除入口保持项目凭证、路径校验和数量边界', () => {
  const { getToolsList } = loadSource('tools/ToolRegistry.ts');
  const { validateToolCall } = loadSource('tools/ToolValidation.ts');
  const { selectToolProfile } = loadSource('tools/ToolProfiles.ts');
  const tools = getToolsList(), tool = tools.find(item => item.name === 'delete_assets');
  assert.equal(tool.category, 'assets'); assert.equal(tool.annotations.readOnlyHint, false);
  assert.ok(tool.inputSchema.properties.expected_context);
  assert.equal(tool.aliasFor, 'manage_asset');
  assert.ok(!selectToolProfile(tools, { MCP_BRIDGE_TOOL_ACTIONS: JSON.stringify({ manage_asset: ['get_info'] }) }).some(item => item.name === 'delete_assets'));
  validateToolCall('delete_assets', { paths: ['db://assets/probe.txt'] }, tools);
  validateToolCall('manage_asset', { action: 'delete', paths: ['db://assets/probe.txt'] }, tools);
  assert.ok(tools.find(item => item.name === 'create_asset').inputSchema.required.includes('path'));
  assert.throws(() => validateToolCall('manage_asset', { action: 'create' }, tools));
  assert.throws(() => validateToolCall('manage_asset', { action: 'create', paths: ['db://assets/probe.txt'] }, tools));
  for (const paths of [[], ['db://assets'], ['db://assets/../secret'], Array(501).fill('db://assets/probe.txt')]) {
    assert.throws(() => validateToolCall('delete_assets', { paths }, tools));
  }
});

function assetMoveFixture(initial = 'watch-on') {
  const clock = fakeClock(), calls = [], replies = [], disk = new Set(), registered = new Map();
  const source = 'db://assets/source/folder', target = 'db://assets/target/folder';
  const file = url => '/project/assets/' + url.slice('db://assets/'.length);
  for (const url of [source, 'db://assets/target']) { registered.set(url, url === source ? 'original-uuid' : 'parent-uuid'); disk.add(file(url)); disk.add(file(url) + '.meta'); }
  let state = initial, moveReply, released = 0, blocked = '', autoReply = true, parentError = null;
  const db = {
    exists: url => registered.has(url), urlToFspath: file, urlToUuid: url => registered.get(url),
    getWatchState: () => state,
    watchOFF() { calls.push('pause'); state = 'watch-stopping'; clock.setTimeout(() => state = 'watch-off', 40); },
    watchON() { calls.push('resume'); state = 'watch-starting'; clock.setTimeout(() => state = 'watch-on', 20); },
    move(from, to, cb) {
      calls.push({ from, to, state });
      moveReply = err => {
        if (!err) {
          registered.set(to, registered.get(from)); registered.delete(from);
          disk.delete(file(from)); disk.delete(file(from) + '.meta'); disk.add(file(to)); disk.add(file(to) + '.meta');
        }
        cb(err);
      };
      if (autoReply) moveReply(null);
    },
  };
  const { EditorWriteTools } = loadSource('tools/EditorWriteTools.ts', { ...clock, process: { platform: 'win32' }, Editor: { assetdb: db } }, {
    fs: { existsSync: name => disk.has(name) },
    '../utils/AssetPatcher': { AssetPatcher: { safeCreateDirectory(url, cb) {
      calls.push({ parent: url }); if (parentError) return cb(parentError);
      registered.set(url, 'new-parent'); disk.add(file(url)); cb(null);
    } } },
    '../core/CommandQueue': { CommandQueue: { trackEditorOperation: () => () => released++, blockPending: reason => blocked = reason } },
  });
  return { clock, calls, replies, disk, registered, source, target, file, db, EditorWriteTools,
    start: () => EditorWriteTools.moveAsset(source, target, (...args) => replies.push(args)),
    released: () => released, blocked: () => blocked, state: value => state = value,
    holdReply: () => autoReply = false, reply: error => moveReply(error), failParent: error => parentError = error };
}

test('目录移动先等监听停止，仅移动到目标而不提前创建目标目录，保留UUID', () => {
  const f = assetMoveFixture(); f.start(); assert.deepEqual(f.calls, ['pause']);
  f.clock.tick(100);
  assert.equal(f.replies[0][0], null); assert.equal(f.registered.get(f.target), 'original-uuid');
  assert.deepEqual(f.calls[1], { from: f.source, to: f.target, state: 'watch-off' });
  assert.equal(f.calls.at(-1), 'resume'); assert.equal(f.released(), 1);
});

test('移动只创建缺失父目录，目标冲突在提交原生任务前返回且不覆盖', () => {
  const f = assetMoveFixture('watch-off'); f.registered.delete('db://assets/target'); f.disk.delete(f.file('db://assets/target'));
  f.start(); f.clock.tick(100);
  assert.deepEqual(f.calls[0], { parent: 'db://assets/target' }); assert.equal(f.replies[0][0], null);
  const conflict = assetMoveFixture(); conflict.disk.add(conflict.file(conflict.target)); conflict.start();
  assert.equal(conflict.calls.length, 0); assert.match(String(conflict.replies[0][0]), /ASSET_DESTINATION_EXISTS/);
  assert.equal(conflict.replies[0][1].executed, false); assert.equal(conflict.registered.get(conflict.source), 'original-uuid');
});

test('移动超时保留锁，迟到完成读回及监听恢复后释放，不重复提交或回复', () => {
  const f = assetMoveFixture(); f.holdReply(); f.start(); f.clock.tick(30000);
  assert.equal(f.replies.length, 1); assert.ok(f.blocked()); assert.equal(f.released(), 0);
  f.reply(null); f.clock.tick(1000);
  assert.equal(f.replies.length, 1); assert.equal(f.released(), 1);
  assert.equal(f.calls.filter(item => item?.from).length, 1); assert.equal(f.calls.at(-1), 'resume');
});

test('移动失败仍恢复原监听，暂停迟到或父目录导入失败不执行移动', () => {
  const f = assetMoveFixture(); f.holdReply(); f.start(); f.clock.tick(60); f.reply(new Error('move failed')); f.clock.tick(100);
  assert.match(String(f.replies[0][0]), /move failed/); assert.equal(f.calls.at(-1), 'resume'); assert.equal(f.released(), 1);
  const late = assetMoveFixture(); late.db.watchOFF = () => late.state('watch-stopping'); late.start(); late.clock.tick(30000);
  late.state('watch-off'); late.clock.tick(1000);
  assert.equal(late.calls.filter(item => item?.from).length, 0); assert.equal(late.replies.length, 1); assert.equal(late.released(), 1);
  const parent = assetMoveFixture(); parent.registered.delete('db://assets/target'); parent.failParent(new Error('import failed'));
  parent.start(); parent.clock.tick(100);
  assert.match(String(parent.replies[0][0]), /import failed/); assert.equal(parent.calls.filter(item => item?.from).length, 0);
  assert.equal(parent.calls.at(-1), 'resume'); assert.equal(parent.released(), 1);
});

test('移动回执先到时仍等源路径和meta消失、目标meta存在才报告成功', () => {
  const f = assetMoveFixture(); let callback;
  f.db.move = (source, target, cb) => { callback = cb; f.registered.set(target, 'original-uuid'); f.registered.delete(source); f.disk.add(f.file(target)); };
  f.start(); f.clock.tick(60); callback(null);
  assert.equal(f.replies.length, 0); assert.equal(f.calls.includes('resume'), false);
  f.disk.delete(f.file(f.source)); f.disk.delete(f.file(f.source) + '.meta'); f.clock.tick(30);
  assert.equal(f.replies.length, 0);
  f.disk.add(f.file(f.target) + '.meta'); f.clock.tick(100);
  assert.equal(f.replies[0][0], null); assert.equal(f.released(), 1);
});

test('暂停期间出现目标冲突时不移动，单独meta残留同样在预检时拦截', () => {
  const f = assetMoveFixture(); f.start(); f.disk.add(f.file(f.target)); f.clock.tick(100);
  assert.equal(f.calls.filter(item => item?.from).length, 0); assert.equal(f.replies[0][1].code, 'ASSET_DESTINATION_EXISTS');
  const meta = assetMoveFixture(); meta.disk.add(meta.file(meta.target) + '.meta'); meta.start();
  assert.equal(meta.calls.length, 0); assert.equal(meta.replies[0][1].code, 'ASSET_DESTINATION_EXISTS');
});
