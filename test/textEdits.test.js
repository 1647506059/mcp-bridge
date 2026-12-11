const assert = require('node:assert/strict');
const { test } = require('node:test');
const { loadSource, fakeClock } = require('./sourceHarness');
const crypto = require('node:crypto');

const commandQueue = { CommandQueue: { trackEditorOperation: () => () => {}, blockPending() {}, getBlockedReason: () => '' } };
const ProjectCompiler = { compiler: { _scriptsToCompile: [], _compileScripts: { flush() {} } } };

function watchedAssetDb(refresh) {
  let state = 'watch-on';
  return {
    urlToFspath: () => '/memory.txt',
    getWatchState: () => state,
    watchOFF() { state = 'watch-off'; },
    watchON() { state = 'watch-on'; },
    refresh(path, reply) {
      assert.equal(state, 'watch-off');
      refresh(path, reply);
    },
  };
}

function editFixture(source = 'abcdef') {
  const writes = [], refreshes = [], replies = [];
  const { ToolDispatcher } = loadSource('tools/ToolDispatcher.ts', {
    Editor: { assetdb: watchedAssetDb((p, cb) => { refreshes.push(p); cb(null); }) },
  }, {
    fs: { existsSync: () => true },
    '../utils/AtomicFile': { readBounded: async () => Buffer.from(source), atomicWrite: (p, text) => writes.push(text) },
    '../core/Logger': {}, '../utils/AssetPatcher': {}, '../utils/OfflinePrefabEditor': {},
    '../core/CommandQueue': commandQueue, '../core/McpWrappers': {}, './EditorSceneTools': {},
  });
  return { writes, refreshes, replies, async apply(edits, extra = {}) {
    await ToolDispatcher.applyTextEdits({ filePath: 'db://assets/probe.txt', edits, ...extra }, (...r) => replies.push(r));
  } };
}

test('无效偏移、范围、类型及重叠编辑整批拒绝，不落盘也不刷新', async () => {
  for (const edits of [[], [{ type: 'insert', position: -1, text: 'x' }],
    [{ type: 'replace', start: 0, end: 7, text: 'x' }], [{ type: 'delete', start: 4, end: 2 }],
    [{ type: 'insert', position: 1.5, text: 'x' }], [{ type: 'insert', position: 2 }],
    [{ type: 'unknown' }], [{ type: 'delete', start: 0, end: 3 }, { type: 'insert', position: 1, text: 'x' }],
    [{ type: 'replace', start: 0, end: 3, text: 'x' }, { type: 'delete', start: 2, end: 5 }],
    [{ type: 'insert', position: 1, text: 'x' }, { type: 'insert', position: 1, text: 'y' }],
  ]) {
    const s = editFixture(); await s.apply(edits); assert.ok(s.replies[0][0], JSON.stringify(edits));
    assert.deepEqual(s.writes, []); assert.deepEqual(s.refreshes, []);
  }
});

test('SHA 不一致或格式错误拒绝写入；匹配时按原始偏移同时编辑', async () => {
  const sha = crypto.createHash('sha256').update('abcdef').digest('hex');
  for (const expectedSha of ['0'.repeat(64), 'invalid']) {
    const s = editFixture(); await s.apply([{ type: 'insert', position: 6, text: '!' }], { expectedSha });
    assert.ok(s.replies[0][0]); assert.deepEqual(s.writes, []);
  }
  const s = editFixture(); await s.apply([{ type: 'delete', start: 0, end: 1 }, { type: 'replace', start: 1, end: 2, text: 'B' },
    { type: 'insert', position: 6, text: '!' }], { expectedSha: sha });
  assert.equal(s.replies[0][0], null); assert.deepEqual(s.writes, ['Bcdef!']);
});

test('不能在 emoji 代理对中间切开，也不能以文本工具编辑预制体/场景', async () => {
  const s = editFixture('a🧶b'); await s.apply([{ type: 'insert', position: 2, text: 'x' }]);
  assert.ok(s.replies[0][0]); assert.deepEqual(s.writes, []);
  for (const filePath of ['db://assets/a.prefab', 'db://assets/a.fire', 'db://assets/a.prefab.meta']) {
    const f = editFixture(); await f.apply([{ type: 'insert', position: 0, text: 'x' }], { filePath });
    assert.ok(f.replies[0][0]); assert.deepEqual(f.writes, []);
  }
});

for (const method of ['applyTextEdits', 'manageScript']) {
  for (const failure of ['none', 'callback', 'asset']) {
    test(`${method} 等待刷新并处理 ${failure} 回执`, async () => {
      let refreshReply; const writes = [], replies = [];
      let refreshCount = 0;
      const assetdb = watchedAssetDb((url, cb) => { refreshCount++; refreshReply = cb; });
      const mocks = {
        fs: { existsSync: () => true },
        '../utils/AtomicFile': { readBounded: async () => Buffer.from('abc'), atomicWrite: (...args) => {
          assert.equal(assetdb.getWatchState(), 'watch-off');
          writes.push(args);
        } },
        '../core/Logger': {}, '../utils/AssetPatcher': {}, '../utils/OfflinePrefabEditor': {},
        '../core/CommandQueue': commandQueue, '../core/McpWrappers': {}, './EditorSceneTools': {},
      };
      const { ToolDispatcher } = loadSource('tools/ToolDispatcher.ts', {
        Editor: { assetdb, ProjectCompiler },
      }, mocks);
      const args = method === 'applyTextEdits'
        ? { filePath: 'db://assets/probe.txt', edits: [{ type: 'insert', position: 3, text: 'd' }] }
        : { action: 'write', path: 'db://assets/probe.js', content: 'abcd' };
      await ToolDispatcher[method](args, (...args) => replies.push(args));
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(writes.length, 1); assert.equal(writes[0][1], 'abcd');
      assert.equal(refreshCount, 1); assert.equal(replies.length, 0);
      refreshReply(failure === 'callback' ? new Error('refresh unavailable') : null,
        failure === 'asset' ? [{ url: args.filePath || args.path, error: 'EPERM: operation not permitted' }] : []);
      refreshReply(null, []);
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(replies.length, 1);
      assert.equal(assetdb.getWatchState(), 'watch-on');
      if (failure === 'none') {
        assert.equal(replies[0][0], null);
      } else {
        assert.match(String(replies[0][0]), /文件已落盘.*(refresh unavailable|EPERM)/);
        assert.equal(replies[0][1].written, true);
        assert.equal(replies[0][1].imported, false);
        assert.equal(replies[0][1].retrySafe, false);
      }
    });
  }
}

test('长 Unicode 文本按字符偏移执行多处编辑，完整写入后等待刷新', async () => {
  const source = '开头🧶\n' + '需要完整保留的长文本。'.repeat(32) + '\nEND';
  const expected = '前缀：' + source.slice(0, -3) + '结束';
  let written, refreshReply, replyCount = 0;
  const { ToolDispatcher } = loadSource('tools/ToolDispatcher.ts', {
    Editor: { assetdb: watchedAssetDb((url, cb) => { refreshReply = cb; }) },
  }, {
    fs: { existsSync: () => true },
    '../utils/AtomicFile': { readBounded: async () => Buffer.from(source), atomicWrite: (p, text) => { written = text; } },
    '../core/Logger': {}, '../utils/AssetPatcher': {}, '../utils/OfflinePrefabEditor': {},
    '../core/CommandQueue': commandQueue, '../core/McpWrappers': {}, './EditorSceneTools': {},
  });
  await ToolDispatcher.applyTextEdits({ filePath: 'db://assets/probe.txt', edits: [
    { type: 'insert', position: 0, text: '前缀：' },
    { type: 'replace', start: source.length - 3, end: source.length, text: '结束' },
  ] }, err => { assert.equal(err, null); replyCount++; });
  assert.equal(written, expected); assert.equal(replyCount, 0);
  refreshReply(null); assert.equal(replyCount, 1);
});

test('暂停监听超时且迟到恢复时，脚本写入与刷新均不执行', async () => {
  const clock = fakeClock(), replies = [];
  let state = 'watch-on', writes = 0, refreshes = 0;
  const { EditorWriteTools } = loadSource('tools/EditorWriteTools.ts', {
    ...clock,
    Editor: { ProjectCompiler, assetdb: {
      getWatchState: () => state,
      watchOFF() { state = 'watch-stopping'; },
      watchON() { state = 'watch-on'; },
      refresh() { refreshes++; },
    } },
  }, { '../core/CommandQueue': commandQueue, '../utils/AssetPatcher': {} });
  EditorWriteTools.writeAndRefreshAsset('db://assets/probe.ts', () => writes++, 'ok', (...args) => replies.push(args));
  await new Promise(resolve => setImmediate(resolve));
  clock.tick(30000);
  assert.equal(replies.length, 1);
  assert.equal(replies[0][1].written, false);
  assert.equal(replies[0][1].imported, null);
  state = 'watch-off';
  clock.tick(500);
  assert.equal(state, 'watch-on');
  assert.equal(writes, 0);
  assert.equal(refreshes, 0);
  assert.equal(replies.length, 1);
});
