const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Store } = require('../src/store');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'sensei-'));

test('同じ日の試合は連番になり、同じログは二重登録しない', () => {
  const s = new Store(tmp());
  const a = s.add({ log: 'a\nb', date: '2026-01-01' });
  assert.strictEqual(a, '2026-01-01-1');
  assert.strictEqual(s.add({ log: 'c', date: '2026-01-01' }), '2026-01-01-2');
  assert.strictEqual(s.add({ log: ' a \n b \n', date: '2026-02-01' }), a);
});

test('一覧は新しい順（10試合目は2試合目より後）', () => {
  const s = new Store(tmp());
  for (let i = 0; i < 10; i++) s.add({ log: `g${i}`, date: '2026-01-01' });
  assert.strictEqual(s.ids()[0], '2026-01-01-10');
});

test('不正な試合IDは拒む', () => {
  assert.throws(() => new Store(tmp()).dir('../x'));
});

test('通算は自分が参加して分析できた試合だけを数える', () => {
  const s = new Store(tmp());
  const id = s.add({ log: 'x', date: '2026-01-01' });
  s.add({ log: 'y', date: '2026-01-01' });
  s.setMe(id, 'Alice');
  fs.writeFileSync(path.join(s.dir(id), 'stats.json'), JSON.stringify({
    players: ['Alice', 'Bob'], rank: ['Alice', 'Bob'], winner: 'Alice', visible: { Alice: 10 }, income_total: { Alice: 20 },
  }));
  assert.deepStrictEqual(s.summary().total, { count: 1, wins: 1, rank: 1, vp: 10, income: 20 });
});
