// 本物のサイトには触れずに、アプリ全体を通しで確かめる。
// 偽のゲームサイト（ログ欄・WebSocket・リプレイAPI）を差し込み、試合終了 → 自動分析 → 先生タブ表示まで進める。
// 使い方: npx electron test/e2e.js [試合フォルダ（game.log と replay.json）] [画面の保存先]
const { app, session, webContents, BaseWindow } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { WebSocketServer } = require('ws');

const [fixture = path.join(__dirname, 'fixtures/2026-01-01-1'), shots] = process.argv.slice(2).filter((a) => !a.startsWith('-'));
process.env.SENSEI_USER_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'sensei-e2e-'));
const log = fs.readFileSync(path.join(fixture, 'game.log'), 'utf8').trim().split('\n');
const replayFile = path.join(fixture, 'replay.json');
const replay = fs.existsSync(replayFile) ? fs.readFileSync(replayFile, 'utf8') : null;

// MessagePack: {id:'130', data:{type, payload:{...}}}（小さな値だけ）
function pack(v) {
  if (typeof v === 'number') return v < 128 ? Buffer.from([v]) : Buffer.from([0xce, v >>> 24, (v >> 16) & 255, (v >> 8) & 255, v & 255]);
  if (typeof v === 'string') return Buffer.concat([Buffer.from([0xa0 | v.length]), Buffer.from(v)]);
  const keys = Object.keys(v);
  return Buffer.concat([Buffer.from([0x80 | keys.length]), ...keys.flatMap((k) => [pack(k), pack(v[k])])]);
}

const server = new WebSocketServer({ port: 0, host: '127.0.0.1' });

const page = () => `<!DOCTYPE html><meta charset="utf-8"><body>
<div id="in_game_ad_right" style="height:50px">AD</div>
<div class="virtualContainer" style="height:200px;overflow:auto"><div id="list"></div></div>
<script>
const lines = ${JSON.stringify(log).replace(/</g, '\\u003c')};
const list = document.getElementById('list');
lines.forEach((line, i) => {
  const row = document.createElement('div');
  row.className = 'scrollItemContainer'; row.dataset.index = i;
  const msg = document.createElement('div'); msg.className = 'feedMessage';
  const part = document.createElement('span'); part.className = 'messagePart'; part.textContent = line;
  msg.append(part); row.append(msg); list.append(row);
});
setTimeout(() => { window.ws = new WebSocket('ws://127.0.0.1:${server.address().port}/?colonist.io'); window.ws.binaryType = 'arraybuffer'; }, 1500);
</script>`;

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(what, fn, ms = 90000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn().catch(() => null);
    if (v) return v;
    await wait(300);
  }
  throw new Error('時間切れ: ' + what);
}

server.on('connection', async (ws) => {
  await wait(300);
  ws.send(pack({ id: '130', data: { type: 1, payload: { databaseGameId: 1 } } }));
  ws.send(pack({ id: '130', data: { type: 4, payload: { playerColor: 1 } } }));
  await wait(2500);
  ws.send(pack({ id: '130', data: { type: 45, payload: {} } }));
});

app.whenReady().then(() => {
  session.fromPartition('persist:game').protocol.handle('https', (req) => {
    const url = new URL(req.url);
    if (url.pathname.startsWith('/api/replay/')) {
      return replay ? new Response(replay, { headers: { 'content-type': 'application/json' } }) : new Response('', { status: 404 });
    }
    if (url.hostname === 'colonist.io' && url.pathname === '/') return new Response(page(), { headers: { 'content-type': 'text/html' } });
    return new Response('', { status: 404 });
  });
});

require('../src/main.js');

app.whenReady().then(async () => {
  try {
    const find = (part) => until(part, async () => webContents.getAllWebContents().find((w) => w.getURL().includes(part)));
    const side = await find('side.html');
    const game = await find('colonist.io');
    const js = (w, code) => w.executeJavaScript(code);
    const shot = async (name) => {
      if (!shots) return;
      await wait(500);
      fs.writeFileSync(path.join(shots, name), (await side.capturePage()).toPNG());
    };

    await until('出目タブ', () => js(side, `!document.getElementById('dice').hidden && document.getElementById('rollcount').textContent.includes('回')`));
    await shot('dice.png');
    console.log('PASS 出目:', await js(side, `document.getElementById('rollcount').textContent`));

    await until('先生タブの分析', () => js(side, `!document.getElementById('teacher').hidden && document.getElementById('report').srcdoc.includes('試合分析レポート')`), 180000);
    await shot('teacher.png');
    console.log('PASS 試合終了で自動分析し、先生タブが開いた');
    if (replay) {
      if (!(await js(side, `document.getElementById('report').srcdoc.includes('初期配置')`))) throw new Error('リプレイの分析がありません');
      console.log('PASS リプレイ（盤面・初期配置）も反映');
    }

    await js(side, `document.getElementById('tab-history').click()`);
    await until('成績', () => js(side, `document.querySelectorAll('#games > *').length === 1`));
    await shot('history.png');
    console.log('PASS 成績に1試合');

    await js(side, `document.querySelector('#games > *').click()`);
    await until('レポートを開く', () => js(side, `!document.getElementById('teacher').hidden && !document.getElementById('report-back').hidden`));
    await js(side, `document.getElementById('report-back').click()`);
    await until('試合一覧に戻る', () => js(side, `!document.getElementById('history').hidden`));
    console.log('PASS レポートから試合一覧に戻る');

    const display = () => js(game, `getComputedStyle(document.getElementById('in_game_ad_right')).display`);
    if ((await display()) === 'none') throw new Error('広告は初期状態で隠さないはず');
    await js(side, `document.getElementById('tab-settings').click(); document.getElementById('hideAds').click()`);
    await until('広告を隠す', async () => (await display()) === 'none');
    await shot('settings.png');
    console.log('PASS 広告の切り替え');

    // 画面ロック中はページ内の幅が更新されないので、実際の配置を見る
    const sideWidth = () => require('electron').BaseWindow.getAllWindows()[0].contentView.children[1].getBounds().width;
    await js(side, `document.getElementById('close').click()`);
    await until('たたむ', async () => sideWidth() < 60);
    await js(side, `document.getElementById('open').click()`);
    await until('開く', async () => sideWidth() > 200);
    console.log('PASS サイドバーの開閉');

    await game.executeJavaScript(`location.href = '/login'`, true); // 操作なしの移動は「戻る」の対象にならない
    await until('戻るボタンが有効', () => js(side, `!document.getElementById('nav-back').disabled`));
    await shot('nav.png');
    await js(side, `document.getElementById('nav-back').click()`);
    await until('戻る', async () => new URL(game.getURL()).pathname === '/');
    console.log('PASS 戻るボタンで前の画面へ');

    if (await js(game, `typeof window.sensei !== 'undefined' || typeof require !== 'undefined'`)) throw new Error('ゲーム画面にアプリの機能が漏れています');
    console.log('PASS ゲーム画面からアプリの機能は使えない');
    app.exit(0);
  } catch (e) {
    console.error('FAIL', e);
    app.exit(1);
  }
});
