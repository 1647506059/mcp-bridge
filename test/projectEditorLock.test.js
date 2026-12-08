const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { EventEmitter, once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { loadSource } = require('./sourceHarness');
const { projectFromCommandLine } = require('../scripts/open-cocos-creator.cjs');

test('启动器识别 Creator 主进程的工程路径，并忽略渲染子进程', () => {
    assert.equal(projectFromCommandLine('"C:\\Creator\\CocosCreator.exe" --path "E:\\工程 副本"'), 'E:\\工程 副本');
    assert.equal(projectFromCommandLine('Creator.exe --project="E:\\工程 副本"'), 'E:\\工程 副本');
    assert.equal(projectFromCommandLine('Creator.exe "--path=E:\\工程 副本"'), 'E:\\工程 副本');
    assert.equal(projectFromCommandLine('Creator.exe --type=renderer --path E:\\工程'), undefined);
    assert.equal(projectFromCommandLine('Creator.exe --another-path E:\\工程'), undefined);
});

test('重复实例跳过自动启动，手动启动和修改 Host 也无法绕过', async () => {
  const starts = [], replies = [], warnings = [];
  const duplicate = '同一工程已由另一个 Creator 实例占用';
  const http = { config: { port: 8200 }, start(...args) { starts.push(args); } };
  const main = loadSource('main.ts', { Editor: {
    Project: { path: '/fixture' }, warn(message) { warnings.push(message); },
    Profile: { load() { assert.fail('重复实例不应读取或保存桥接配置'); } },
  } }, {
    './core/ProjectEditorLock': { claimProjectEditor: async () => { throw new Error(duplicate); } },
    './core/HttpServer': { HttpServer: http },
    electron: { ipcMain: new EventEmitter() },
  });

  await main.load();
  await main.messages['restart-server'].call(main, { reply: error => replies.push(error) });
  await main.messages['apply-host'].call(main, { reply: error => replies.push(error) }, '127.0.0.1');
  assert.equal(starts.length, 0);
  assert.deepEqual(replies, [duplicate, duplicate]);
  assert.equal(http.config.startError, duplicate);
  assert.equal(warnings.length, 2);
});

test('Windows 同一工程跨进程互斥，扩展重载和不同工程可用，所有者退出后可接手', { skip: process.platform !== 'win32', timeout: 30000 }, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-editor-lock-'));
  const project = fs.mkdtempSync(path.join(root, 'project-'));
  const other = fs.mkdtempSync(path.join(root, 'other-'));
  const junction = path.join(root, 'alias');
  fs.symlinkSync(project, junction, 'junction');
  const source = `const { loadSource } = require(${JSON.stringify(require.resolve('./sourceHarness'))});
    process.once('disconnect', () => {});
    const claim = () => loadSource('core/ProjectEditorLock.ts', { process }).claimProjectEditor(process.argv[1]);
    (async () => { await claim(); await claim(); process.send({ acquired: true }); })()
      .catch(error => process.send({ error: error.message }));`;
  const workers = [];
  t.after(() => {
    for (const worker of workers) if (worker.connected) worker.disconnect();
    fs.rmSync(root, { recursive: true, force: true });
  });

  async function claim(directory) {
    const child = spawn(process.execPath, ['-e', source, directory], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
    workers.push(child);
    const [result] = await once(child, 'message');
    return { child, result };
  }

  const owner = await claim(project);
  assert.equal(owner.result.acquired, true);
  const blocked = await claim(junction);
  assert.match(blocked.result.error, /同一工程已由另一个 Creator 实例占用/);
  const independent = await claim(other);
  assert.equal(independent.result.acquired, true);
  owner.child.disconnect();
  await once(owner.child, 'exit');
  const successor = await claim(project);
  assert.equal(successor.result.acquired, true);
});
