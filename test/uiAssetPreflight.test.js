const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadSource } = require('./sourceHarness');
const { inspectUiAssets } = loadSource('tools/UiAssetPreflight.ts');

test('切图预检按路径隔离错误并检查真实 BGRA 留边、裁切、九宫格和 SpriteFrame 注册', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-ui-assets-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const url = 'db://assets/icon.png', file = path.join(root, 'icon.png');
  const png = Buffer.alloc(24);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(png);
  png.writeUInt32BE(6, 16);
  png.writeUInt32BE(5, 20);
  fs.writeFileSync(file, png);
  fs.writeFileSync(file + '.meta', JSON.stringify({ importer: 'texture', uuid: 'texture',
    subMetas: { icon: { importer: 'sprite-frame', uuid: 'frame', rawTextureUuid: 'texture',
      trimType: 'auto', trimThreshold: 1, trimX: 2, trimY: 1, width: 3, height: 3, rawWidth: 6, rawHeight: 5,
      borderTop: 1, borderBottom: 1, borderLeft: 1, borderRight: 1 } } }));
  const db = { urlToFspath: input => path.join(root, input.split('/').pop() === 'assets' ? '' : input.split('/').pop()),
    assetInfo: () => ({ type: 'texture', uuid: 'texture' }),
    assetInfoByUuid: () => ({ type: 'sprite-frame', uuid: 'frame', url: url + '/icon' }) };
  const bitmap = Buffer.alloc(6 * 5 * 4);
  bitmap[3] = 1;
  for (let y = 1; y < 4; y++) for (let x = 2; x < 5; x++) bitmap[(y * 6 + x) * 4 + 3] = 255;
  const nativeImage = { createFromBuffer: () => ({ getSize: () => ({ width: 6, height: 5 }), getBitmap: () => bitmap }) };
  const border = { top: 1, bottom: 1, left: 1, right: 1 }, padding = { ...border, left: 2 };
  const result = await inspectUiAssets({ entries: [{ path: url, border, padding }, { path: url, frameUuid: 'absent' },
    { path: 'db://assets/absent.png' }, { path: url, border: { ...border, left: 0 }, padding: { ...padding, left: 0 } }] }, db, nativeImage);
  assert.equal(result.failed, 3);
  assert.equal(result.entries[0].frame.imported, true);
  assert.equal(JSON.stringify(result.entries[0].alpha.padding), JSON.stringify(padding));
  assert.equal(result.entries[1].issues[0].code, 'SPRITE_FRAME_MISSING');
  assert.equal(result.entries[2].issues[0].code, 'ASSET_UNAVAILABLE');
  assert.equal(result.entries[3].issues.map(issue => issue.code).join(','), 'NINE_SLICE_MISMATCH,TRANSPARENT_PADDING_MISMATCH');
  db.assetInfoByUuid = () => ({ type: 'texture', uuid: 'frame', url });
  const broken = await inspectUiAssets({ entries: [{ path: url }] }, db, nativeImage);
  assert.equal(broken.entries[0].issues[0].code, 'SPRITE_FRAME_NOT_IMPORTED');
});
