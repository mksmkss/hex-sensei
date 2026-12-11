// 内蔵 Python（Pyodide）で、架空の試合ログからレポートが作れることを確かめる
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Worker } = require('worker_threads');
const { Store } = require('../src/store');

const root = path.join(__dirname, '..');

function run(store, id, me) {
  const worker = new Worker(path.join(root, 'src/analyzer-worker.js'), {
    workerData: { pyDir: path.join(root, 'py'), wheelsDir: path.join(root, 'wheels'), gamesDir: store.root },
  });
  return new Promise((resolve, reject) => {
    worker.on('message', resolve);
    worker.on('error', reject);
    worker.postMessage({ seq: 1, id, me });
  }).finally(() => worker.terminate());
}

const fresh = () => new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'sensei-')));

test('ログからレポートと通算を作る', async () => {
  const store = fresh();
  const id = store.add({ log: fs.readFileSync(path.join(__dirname, 'fixtures/2026-01-01-1/game.log'), 'utf8'), date: '2026-01-01' });
  store.setMe(id, 'Alice');
  assert.strictEqual((await run(store, id, 'Alice')).error, undefined);
  assert.match(store.report(id), /試合分析レポート/);
  assert.match(store.report(id), /Alice（自分）/);
  assert.strictEqual(store.summary().total.wins, 1);
});

test('試合ではないログはエラーを返し、落ちない', async () => {
  const store = fresh();
  const id = store.add({ log: 'rolled nothing', date: '2026-01-01' });
  assert.match((await run(store, id, '')).error, /プレイヤーが見つかりません/);
});
