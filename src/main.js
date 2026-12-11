const { app, BaseWindow, WebContentsView, ipcMain, dialog, shell, session, Menu } = require('electron');
const fs = require('fs');
const path = require('path');
const { Worker } = require('worker_threads');
const { Store } = require('./store');

const SIDE = { closed: 36, narrow: 360, wide: 720 };
const HOME = 'https://colonist.io/';
const unpacked = (p) => path.join(__dirname, '..', p).replace('app.asar', 'app.asar.unpacked');

let win, game, side, store, worker;
let sideMode = 'narrow';
let seq = 0;
const jobs = new Map();

function analyzerWorker() {
  if (worker) return worker;
  worker = new Worker(path.join(__dirname, 'analyzer-worker.js'), {
    workerData: { pyDir: unpacked('py'), wheelsDir: unpacked('wheels'), gamesDir: store.root },
  });
  worker.on('message', ({ seq, error }) => {
    const job = jobs.get(seq);
    jobs.delete(seq);
    if (error) job.reject(new Error(error));
    else job.resolve();
  });
  worker.on('error', (e) => {
    for (const job of jobs.values()) job.reject(e);
    jobs.clear();
    worker = null;
  });
  return worker;
}

function runAnalysis(id, me) {
  return new Promise((resolve, reject) => {
    jobs.set(++seq, { resolve, reject });
    analyzerWorker().postMessage({ seq, id, me });
  });
}

const notify = (channel, data) => side.webContents.send(channel, data);

const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
function loadSettings() {
  const defaults = { tradeKeys: true, hideAds: false };
  try { return { ...defaults, ...JSON.parse(fs.readFileSync(settingsFile(), 'utf8')) }; } catch (_) { return defaults; }
}
function saveSettings(patch) {
  const s = loadSettings();
  for (const k of Object.keys(s)) if (typeof patch?.[k] === 'boolean') s[k] = patch[k];
  fs.writeFileSync(settingsFile(), JSON.stringify(s));
  game.webContents.send('settings', s);
  return s;
}

async function analyze(id) {
  const me = store.nameFromReplay(id) || store.meta(id).me || lastName();
  store.setMe(id, me);
  try {
    await runAnalysis(id, me);
  } catch (e) {
    // リプレイの形式が変わっていても、ログだけの分析は出せるようにする
    const replay = path.join(store.dir(id), 'replay.json');
    if (!fs.existsSync(replay)) throw e;
    console.error('リプレイなしでやり直します', e);
    fs.renameSync(replay, path.join(store.dir(id), 'replay.unreadable.json'));
    await runAnalysis(id, me);
  }
}

function lastName() {
  for (const id of store.ids()) {
    const me = store.meta(id).me;
    if (me) return me;
  }
  return '';
}

async function onGameData({ log, replay }) {
  if (!/rolled/.test(log)) {
    // 分析できなくても、試合の記録は捨てない
    const dir = path.join(app.getPath('userData'), 'unreadable');
    const stamp = String(Date.now());
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${stamp}.log`), log);
    if (replay) fs.writeFileSync(path.join(dir, `${stamp}.json`), replay);
    notify('status', { error: 'ログを読めませんでした。colonist.io の表示言語を English にしてください。' });
    return;
  }
  const id = store.add({ log, replay });
  notify('status', { busy: '先生が分析しています…' });
  try {
    await analyze(id);
    notify('analyzed', { id });
  } catch (e) {
    console.error(e);
    notify('status', { error: '分析に失敗しました。試合の記録は保存してあります。' });
  }
}

// catan-analysis の games/ のような、過去の試合フォルダを取り込む
async function importFolder() {
  const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'], title: '試合フォルダの入った場所を選ぶ' });
  if (r.canceled) return { count: 0 };
  const root = r.filePaths[0];
  let count = 0;
  for (const name of fs.readdirSync(root).sort()) {
    const m = name.match(/^(\d{4}-\d{2}-\d{2})-\d+$/);
    const logFile = path.join(root, name, 'game.log');
    if (!m || !fs.existsSync(logFile)) continue;
    const rp = path.join(root, name, 'replay.json');
    const id = store.add({
      log: fs.readFileSync(logFile, 'utf8'),
      replay: fs.existsSync(rp) ? fs.readFileSync(rp, 'utf8') : null,
      date: m[1],
    });
    if (store.report(id)) continue;
    notify('status', { busy: `${name} を分析しています…` });
    try {
      await analyze(id);
      count++;
    } catch (e) {
      console.error(name, e);
    }
  }
  return { count };
}

function layout() {
  const { width, height } = win.getContentBounds();
  const s = Math.min(SIDE[sideMode], Math.floor(width * 0.6));
  game.setBounds({ x: 0, y: 0, width: width - s, height });
  side.setBounds({ x: width - s, y: 0, width: s, height });
}

function setSide(mode) {
  if (!SIDE[mode]) return sideMode;
  sideMode = mode;
  layout();
  notify('side', mode);
  return mode;
}

function buildMenu() {
  const web = () => game.webContents;
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
    { role: 'editMenu' },
    {
      label: '表示',
      submenu: [
        { label: 'ゲーム画面を読み込み直す', accelerator: 'CmdOrCtrl+R', click: () => web().reload() },
        { label: 'colonist.io のトップへ', click: () => web().loadURL(HOME) },
        { label: '戻る', accelerator: process.platform === 'darwin' ? 'Cmd+[' : 'Alt+Left', click: () => web().navigationHistory.goBack() },
        { label: 'サイドバーを開閉', accelerator: 'CmdOrCtrl+B', click: () => setSide(sideMode === 'closed' ? 'narrow' : 'closed') },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        { label: '開発者ツール（ゲーム画面）', click: () => web().openDevTools({ mode: 'detach' }) },
      ],
    },
    { role: 'windowMenu' },
  ]));
}

function createWindow() {
  win = new BaseWindow({ width: 1500, height: 900, minWidth: 1000, minHeight: 640, title: 'Colonist Sensei' });

  const gameSession = session.fromPartition('persist:colonist');
  // 英語表示のログしか分析できないので、ブラウザの言語を英語として伝える。
  // 一部のログイン先は Electron を拒むので、UA は普通の Chrome にする
  gameSession.setUserAgent(gameSession.getUserAgent().replace(/ (?!Chrome|Safari)[\w-]*(Electron|olonist[\w -]*ensei)\/\S+/gi, ''), 'en-US,en');

  game = new WebContentsView({
    webPreferences: { session: gameSession, preload: path.join(__dirname, 'game-preload.js'), backgroundThrottling: false },
  });
  side = new WebContentsView({ webPreferences: { preload: path.join(__dirname, 'side-preload.js') } });
  win.contentView.addChildView(game);
  win.contentView.addChildView(side);
  layout();
  win.on('resize', layout);
  win.on('closed', () => app.quit());

  game.webContents.setWindowOpenHandler(({ url }) => (url.startsWith('https://') ? { action: 'allow' } : { action: 'deny' }));
  side.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) shell.openExternal(url);
    return { action: 'deny' };
  });
  side.webContents.on('will-navigate', (e) => e.preventDefault());
  game.webContents.loadURL(HOME);
  side.webContents.loadFile(path.join(__dirname, 'side.html'));
}

// サイドバー以外（ゲーム画面）からの呼び出しは受け付けない
const handleSide = (channel, fn) => ipcMain.handle(channel, (ev, ...args) => (ev.sender === side.webContents ? fn(...args) : null));
const fromGame = (ev) => game && ev.sender === game.webContents;

function start() {
  store = new Store(path.join(app.getPath('userData'), 'games'));
  handleSide('summary', () => store.summary());
  handleSide('report', (id) => store.report(id));
  handleSide('import', importFolder);
  handleSide('setSide', setSide);
  handleSide('settings', () => ({ ...loadSettings(), version: app.getVersion() }));
  handleSide('saveSettings', saveSettings);
  handleSide('openData', () => shell.openPath(store.root));
  ipcMain.handle('game:settings', (ev) => (fromGame(ev) ? loadSettings() : null));
  ipcMain.on('game:rolls', (ev, rolls) => fromGame(ev) && Array.isArray(rolls) && notify('rolls', rolls));
  ipcMain.on('game:end', (ev) => fromGame(ev) && notify('status', { busy: '試合終了。記録を集めています…' }));
  ipcMain.on('game:data', (ev, data) => {
    if (!fromGame(ev) || typeof data?.log !== 'string') return;
    onGameData(data).catch((e) => {
      console.error(e);
      notify('status', { error: '試合の記録を保存できませんでした。' });
    });
  });
  buildMenu();
  createWindow();
}

// 配布した版が動くかを確かめる自己診断：過去の試合フォルダを1つ分析して終了する（CI で使う）
async function selfTest(src, out) {
  try {
    store = new Store(path.join(app.getPath('userData'), 'games'));
    const id = store.add({ log: fs.readFileSync(path.join(src, 'game.log'), 'utf8'), date: '2026-01-01' });
    await analyze(id);
    if (!store.report(id)?.includes('試合分析レポート')) throw new Error('report.html がありません');
    fs.writeFileSync(out, 'OK');
    app.exit(0);
  } catch (e) {
    fs.writeFileSync(out, String(e && e.stack));
    app.exit(1);
  }
}

const { SENSEI_SELFTEST, SENSEI_SELFTEST_OUT, SENSEI_USER_DATA } = process.env;
if (SENSEI_USER_DATA) app.setPath('userData', SENSEI_USER_DATA);

if (SENSEI_SELFTEST) app.whenReady().then(() => selfTest(SENSEI_SELFTEST, SENSEI_SELFTEST_OUT || 'selftest.txt'));
else if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => win && (win.isMinimized() && win.restore(), win.focus()));
  app.whenReady().then(start);
}
