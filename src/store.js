// 試合の保存と集計。1試合 = games/<日付>-<その日の何試合目>/（hex-analysis と同じ形）
const fs = require('fs');
const path = require('path');

const ID = /^(\d{4}-\d{2}-\d{2})-(\d+)$/;
const norm = (t) => t.trim().split('\n').map((l) => l.trim()).join('\n');
const readJson = (p) => {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (_) { return null; }
};

// 試合フォルダ（<日付>-<n>）1つを読む。game.log がなければ、拡張が保存したままのファイルを使う
function readGame(dir) {
  const m = path.basename(dir).match(ID);
  if (!m) return null;
  const files = fs.readdirSync(dir);
  const raw = files.filter((f) => /^(?:hex|colonist)-.*\.txt$/.test(f)).sort().pop();
  const logName = files.includes('game.log') ? 'game.log' : raw;
  if (!logName) return null;
  const replayName = ['replay.json', raw && raw.replace(/txt$/, 'json')].find((f) => f && files.includes(f));
  const read = (f) => fs.readFileSync(path.join(dir, f), 'utf8');
  return { date: m[1], n: Number(m[2]), log: read(logName), replay: replayName ? read(replayName) : null };
}

// 取り込む試合を古い順に返す。試合フォルダそのものでも、2つ上までのフォルダでも選べる
function findGames(folders) {
  const found = [];
  const visit = (dir, depth) => {
    const game = readGame(dir);
    if (game) return found.push(game);
    if (!depth) return;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory() && !e.name.startsWith('.')) visit(path.join(dir, e.name), depth - 1);
    }
  };
  for (const f of folders) visit(f, 2);
  return found.sort((a, b) => a.date.localeCompare(b.date) || a.n - b.n);
}

class Store {
  constructor(root) {
    this.root = root;
    fs.mkdirSync(root, { recursive: true });
  }

  ids() {
    const key = (id) => { const m = id.match(ID); return m[1] + String(m[2]).padStart(4, '0'); };
    return fs.readdirSync(this.root).filter((d) => ID.test(d)).sort((a, b) => key(b).localeCompare(key(a)));
  }

  dir(id) {
    if (!ID.test(id)) throw new Error('不正な試合ID');
    return path.join(this.root, id);
  }

  // 戻り値は試合ID。同じログが登録済みなら、その試合のIDを返す
  add({ log, replay, date }) {
    const same = this.ids().find((id) => {
      try { return norm(fs.readFileSync(path.join(this.dir(id), 'game.log'), 'utf8')) === norm(log); } catch (_) { return false; }
    });
    if (same) return same;
    const d = date || new Date().toLocaleDateString('sv-SE');
    const n = Math.max(0, ...this.ids().filter((i) => i.startsWith(d)).map((i) => Number(i.match(ID)[2])));
    const id = `${d}-${n + 1}`;
    fs.mkdirSync(this.dir(id));
    fs.writeFileSync(path.join(this.dir(id), 'game.log'), log.trim() + '\n');
    if (replay) fs.writeFileSync(path.join(this.dir(id), 'replay.json'), replay);
    return id;
  }

  // 自分の名前はリプレイの視点から分かる
  nameFromReplay(id) {
    const d = readJson(path.join(this.dir(id), 'replay.json'))?.data;
    return d?.playerUserStates?.find((p) => p.selectedColor === d.playerPerspective)?.username || null;
  }

  meta(id) {
    return readJson(path.join(this.dir(id), 'meta.json')) || {};
  }

  setMe(id, me) {
    fs.writeFileSync(path.join(this.dir(id), 'meta.json'), JSON.stringify({ ...this.meta(id), me }));
  }

  report(id) {
    try { return fs.readFileSync(path.join(this.dir(id), 'report.html'), 'utf8'); } catch (_) { return null; }
  }

  summary() {
    const games = this.ids().map((id) => {
      const s = readJson(path.join(this.dir(id), 'stats.json'));
      if (!s) return { id, analyzed: false };
      const { me } = this.meta(id);
      const played = s.players.includes(me);
      return {
        id, analyzed: true, winner: s.winner, players: s.players.length,
        rank: played ? s.rank.indexOf(me) + 1 : null,
        vp: played ? s.visible[me] : null,
        income: played ? s.income_total[me] : null,
        won: played && s.winner === me,
      };
    });
    const mine = games.filter((g) => g.rank);
    const avg = (k) => (mine.length ? mine.reduce((a, g) => a + g[k], 0) / mine.length : null);
    return {
      games,
      total: {
        count: mine.length,
        wins: mine.filter((g) => g.won).length,
        rank: avg('rank'), vp: avg('vp'), income: avg('income'),
      },
    };
  }
}

module.exports = { Store, findGames };
