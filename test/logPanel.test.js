const assert = require('node:assert/strict');
const { test } = require('node:test');
const { loadSource, fakeClock } = require('./sourceHarness');

function fixture() {
  class Element {
    constructor() { this.children = []; this.events = {}; this.value = ''; this.checked = false; this.scrollHeight = 600; this.clientHeight = 200; this.scrollTop = 0; }
    set textContent(value) { this.text = value; this.children = []; }
    get textContent() { return this.text || ''; }
    appendChild(child) { this.children.push(child); child.parent = this; }
    remove() { this.parent.children = this.parent.children.filter(child => child !== this); }
    addEventListener(name, fn) { this.events[name] = fn; }
  }
  const elements = new Map(), requests = [], copied = [], clock = fakeClock();
  const element = selector => {
    if (selector === '.empty') return element('#logConsole').children.find(child => child.className === 'empty');
    if (!elements.has(selector)) elements.set(selector, new Element());
    return elements.get(selector);
  };
  let panel;
  loadSource('panel/logs.ts', {
    Editor: { url: value => value, Panel: { extend: value => { panel = value; } }, Ipc: { sendToMain: (...args) => requests.push(args) } },
    document: { createElement: () => new Element() },
    setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout,
  }, { fs: { readFileSync: () => '' }, electron: { clipboard: { writeText: value => copied.push(value) } } });
  panel.shadowRoot = { querySelector: element };
  element('#logFollow').checked = true;
  panel.ready();
  const receive = log => panel.messages['mcp-bridge:on-log'].call(panel, {}, log);
  const cleared = () => panel.messages['mcp-bridge:on-logs-cleared'].call(panel);
  return { panel, element, requests, copied, clock, receive, cleared, reply: entries => requests[0][1](null, entries) };
}
const log = (sequence, type = 'info', content = '消息 ' + sequence) => ({ sequence, type, content, time: '2026-11-09 14:00:00.123 +08:00' });

test('打开窗口合并历史与并发实时日志，重复回执不重复显示', async () => {
  const f = fixture();
  assert.equal(f.requests[0][0], 'mcp-bridge:get-logs');
  f.receive(log(2)); f.reply([log(1), log(2)]); f.receive(log(2));
  assert.equal(await f.panel.logsReady, true);
  assert.deepEqual(Array.from(f.panel.logs, entry => entry.sequence), [1, 2]);
  assert.equal(f.panel.rows.size, 2);
  assert.match(f.element('#logCount').textContent, /^2 \/ 2 条/);
  assert.equal(f.element('#logConsole').children[0].children[0].textContent, '14:00:00.123');
});

test('级别与关键词共同筛选，复制仅包含匹配记录，内容按纯文本显示', () => {
  const f = fixture();
  f.reply([log(1), log(2, 'error', '<img src=x onerror=alert(1)> 请求失败')]);
  f.element('#logLevel').value = 'error'; f.element('#logSearch').value = '失败';
  f.element('#logSearch').events.input();
  assert.equal(f.panel.rows.size, 1);
  const content = f.element('#logConsole').children[0].children[2];
  assert.equal(content.textContent, '<img src=x onerror=alert(1)> 请求失败');
  assert.equal(content.children.length, 0);
  f.element('#btnCopy').events.click();
  assert.match(f.copied[0], /\[error\].*请求失败/);
  assert.doesNotMatch(f.copied[0], /消息 1/);
});

test('清空和关闭使旧历史回执失效，实时日志只在窗口存活时追加', async () => {
  const f = fixture();
  f.receive(log(2)); f.element('#btnClear').events.click();
  assert.equal(f.requests[1][0], 'mcp-bridge:clear-logs');
  f.cleared(); f.receive(log(3, 'info', '日志已清理')); f.reply([log(1)]);
  assert.equal(await f.panel.logsReady, true);
  assert.deepEqual(Array.from(f.panel.logs, entry => entry.sequence), [3]);
  f.panel.close(); f.receive(log(4)); f.clock.tick(5000);
  assert.equal(f.panel.logs.length, 1);
});

test('窗口内存和DOM保持最近2000条，上滚后新日志不抢走阅读位置', () => {
  const f = fixture(); f.reply([]);
  f.element('#logConsole').scrollTop = 100;
  f.element('#logConsole').events.scroll();
  assert.equal(f.element('#logFollow').checked, false);
  for (let i = 1; i <= 2005; i++) f.receive(log(i));
  assert.equal(f.panel.logs.length, 2000); assert.equal(f.panel.rows.size, 2000);
  assert.equal(f.panel.logs[0].sequence, 6);
  assert.equal(f.element('#logConsole').children.length, 2000);
  assert.equal(f.element('#logConsole').scrollTop, 100);
});

test('历史读取超时仍能使用实时日志，关闭后不再更新旧界面', async () => {
  const f = fixture(); f.clock.tick(5000);
  assert.equal(await f.panel.logsReady, true);
  assert.match(f.element('#logNotice').textContent, /超时/);
  f.receive(log(1)); assert.equal(f.panel.logs.length, 1);
  f.panel.close(); f.reply([log(2)]);
  assert.equal(f.panel.logs[0].sequence, 1);
});
