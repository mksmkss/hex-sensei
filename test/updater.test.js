const test = require('node:test');
const assert = require('node:assert');
const { isNewer, pickUpdate } = require('../src/updater');

test('版の比較は数として行う', () => {
  assert.ok(isNewer('0.10.0', '0.9.9'));
  assert.ok(!isNewer('0.3.0', '0.3.0'));
  assert.ok(!isNewer('0.2.0', '0.3.0'));
});

test('この端末用の配布物がある新しい版だけを返す', () => {
  const release = { tag_name: 'v0.4.0', assets: [{ name: 'HexSensei-mac-arm64.zip', browser_download_url: 'u' }] };
  assert.deepStrictEqual(pickUpdate(release, '0.3.0', 'darwin', 'arm64'), { version: '0.4.0', url: 'u', digest: null });
  assert.strictEqual(pickUpdate(release, '0.4.0', 'darwin', 'arm64'), null);
  assert.strictEqual(pickUpdate(release, '0.3.0', 'win32', 'x64'), null);
});
