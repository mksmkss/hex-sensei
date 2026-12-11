// colonist.io の画面に付けるスクリプト。Colonist Log Saver 拡張の取得処理を移したもの。
// 通信は読むだけで書き換えない。試合が終わったら、ログとリプレイをアプリに渡す。
const { contextBridge, ipcRenderer } = require('electron');

const TAG = '__colonistSensei';

// ---- ページ本体の側で動く部分（この関数は丸ごとページに渡るので、外の変数は使えない） ----
function capture(TAG) {
  const REPLAY_PATH = '/api/replay/data-from-game-id';
  const state = { gameId: null, playerColor: null, ended: false };
  const originalFetch = window.fetch.bind(window);
  const emit = (kind, data) => window.postMessage({ [TAG]: true, kind, data }, location.origin);

  function decodeMsgpack(buf) {
    const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    const td = new TextDecoder();
    let p = 0;
    const take = (size, get) => { const v = view[get](p); p += size; return v; };
    const str = (n) => { const s = td.decode(buf.subarray(p, p + n)); p += n; return s; };
    const bin = (n) => { const b = buf.slice(p, p + n); p += n; return b; };
    const arr = (n) => { const a = new Array(n); for (let i = 0; i < n; i++) a[i] = read(); return a; };
    const map = (n) => { const o = {}; for (let i = 0; i < n; i++) { const k = read(); o[k] = read(); } return o; };
    const ext = (n) => { p += 1; return bin(n); };
    const u8 = () => take(1, 'getUint8');
    const u16 = () => take(2, 'getUint16');
    const u32 = () => take(4, 'getUint32');
    function read() {
      const b = u8();
      if (b <= 0x7f) return b;
      if (b <= 0x8f) return map(b & 0x0f);
      if (b <= 0x9f) return arr(b & 0x0f);
      if (b <= 0xbf) return str(b & 0x1f);
      if (b >= 0xe0) return b - 0x100;
      switch (b) {
        case 0xc0: return null;
        case 0xc2: return false;
        case 0xc3: return true;
        case 0xc4: return bin(u8());
        case 0xc5: return bin(u16());
        case 0xc6: return bin(u32());
        case 0xc7: return ext(u8());
        case 0xc8: return ext(u16());
        case 0xc9: return ext(u32());
        case 0xca: return take(4, 'getFloat32');
        case 0xcb: return take(8, 'getFloat64');
        case 0xcc: return u8();
        case 0xcd: return u16();
        case 0xce: return u32();
        case 0xcf: return Number(take(8, 'getBigUint64'));
        case 0xd0: return take(1, 'getInt8');
        case 0xd1: return take(2, 'getInt16');
        case 0xd2: return take(4, 'getInt32');
        case 0xd3: return Number(take(8, 'getBigInt64'));
        case 0xd4: return ext(1);
        case 0xd5: return ext(2);
        case 0xd6: return ext(4);
        case 0xd7: return ext(8);
        case 0xd8: return ext(16);
        case 0xd9: return str(u8());
        case 0xda: return str(u16());
        case 0xdb: return str(u32());
        case 0xdc: return arr(u16());
        case 0xdd: return arr(u32());
        case 0xde: return map(u16());
        case 0xdf: return map(u32());
        default: throw new Error('msgpack: unknown byte ' + b);
      }
    }
    return read();
  }

  async function fetchReplay() {
    const { gameId, playerColor } = state;
    if (gameId != null && playerColor != null) {
      const url = `${REPLAY_PATH}?gameId=${encodeURIComponent(gameId)}&playerColor=${encodeURIComponent(playerColor)}`;
      for (const delay of [2000, 8000, 30000]) {
        await new Promise((r) => setTimeout(r, delay));
        try {
          const res = await originalFetch(url, { credentials: 'include' });
          if (res.ok) return emit('replay', await res.json());
        } catch (_) {}
      }
    }
    emit('replay', null);
  }

  function onFrame(frame) {
    const data = frame && frame.data;
    if (!data || String(frame.id) !== '130' || typeof data !== 'object') return;
    const p = data.payload || {};
    if (data.type === 1 && p.databaseGameId != null) {
      if (state.gameId !== p.databaseGameId) state.ended = false;
      state.gameId = p.databaseGameId;
    } else if (data.type === 4 && p.playerColor != null) {
      state.playerColor = p.playerColor;
    } else if (data.type === 45 && !state.ended) {
      state.ended = true;
      emit('gameEnd', null);
      fetchReplay();
    }
  }

  async function onMessageData(raw) {
    try {
      if (typeof raw === 'string') {
        if (raw[0] === '{') onFrame(JSON.parse(raw));
      } else if (raw instanceof ArrayBuffer) onFrame(decodeMsgpack(new Uint8Array(raw)));
      else if (raw instanceof Blob) onFrame(decodeMsgpack(new Uint8Array(await raw.arrayBuffer())));
    } catch (_) {}
  }

  const NativeWS = window.WebSocket;
  function WrappedWebSocket(...args) {
    const ws = new NativeWS(...args);
    if (/colonist\.io/.test(String(args[0]))) ws.addEventListener('message', (ev) => onMessageData(ev.data));
    return ws;
  }
  WrappedWebSocket.prototype = NativeWS.prototype;
  for (const k of ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED']) WrappedWebSocket[k] = NativeWS[k];
  window.WebSocket = WrappedWebSocket;
}

const onColonist = location.hostname === 'colonist.io';
if (onColonist && process.isMainFrame) contextBridge.executeInMainWorld({ func: capture, args: [TAG] });

// ---- ログ欄の収集（仮想スクロールなので data-index をキーに溜める） ----
const entries = new Map();

function nodeToText(node) {
  let out = '';
  node.childNodes.forEach((n) => {
    if (n.nodeType === Node.TEXT_NODE) out += n.textContent;
    else if (n.nodeName === 'IMG') {
      if (/avatar/i.test(n.className)) return;
      const alt = n.getAttribute('alt');
      const dice = alt && alt.match(/^dice_(\d)$/);
      if (dice) out += `🎲${dice[1]}`;
      else if (alt && !/アバター|avatar/i.test(alt)) out += `[${alt}]`;
    } else if (n.nodeName === 'HR') out += '----------';
    else if (n.nodeType === Node.ELEMENT_NODE) out += nodeToText(n);
  });
  return out;
}

function scan() {
  document.querySelectorAll('[class*="scrollItemContainer"][data-index]').forEach((el) => {
    if (!el.querySelector('[class*="feedMessage"]')) return;
    if (el.closest('[class*="chatContainer"]') || el.querySelector('[class*="playerDropdown"], [class*="username"]')) return;
    const root = el.querySelector('[class*="messagePart"]') || el;
    const text = root.querySelector('hr') ? '----------' : nodeToText(root).replace(/\s+/g, ' ').trim();
    if (text) entries.set(Number(el.getAttribute('data-index')), text);
  });
}

function findLogScroller() {
  const cands = [...document.querySelectorAll('[class*="virtualContainer"]')].filter(
    (c) => !c.closest('[class*="chatContainer"]') && c.querySelector('[class*="feedMessage"]')
  );
  for (const c of cands) {
    for (let el = c; el && el !== document.body; el = el.parentElement) {
      if (el.scrollHeight > el.clientHeight + 2 && /auto|scroll/.test(getComputedStyle(el).overflowY)) return el;
    }
  }
  return null;
}

async function fillAll() {
  const sc = findLogScroller();
  if (!sc) return;
  const saved = sc.scrollTop;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  sc.scrollTop = 0;
  await wait(150);
  scan();
  const step = Math.max(50, sc.clientHeight * 0.6);
  while (sc.scrollTop + sc.clientHeight < sc.scrollHeight - 2) {
    const before = sc.scrollTop;
    sc.scrollTop = before + step;
    await wait(120);
    scan();
    if (sc.scrollTop === before) break;
  }
  scan();
  sc.scrollTop = saved;
}

// ---- 取引のショートカット：x で一番上の申し出を断り、a で受ける（画面のボタンを押すだけ） ----
const ICON = { x: 'icon_x', a: 'icon_check' };
let settings = { tradeKeys: true, hideAds: false };

function toast(text) {
  let t = document.getElementById('sensei-toast');
  if (!t) {
    t = document.createElement('div');
    t.id = 'sensei-toast';
    t.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);z-index:2147483647;'
      + 'background:rgba(20,20,20,.85);color:#fff;font:13px/1.4 sans-serif;padding:6px 12px;border-radius:6px;pointer-events:none';
    document.documentElement.append(t);
  }
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.hidden = true), 1500);
}

function press(el) {
  const r = el.getBoundingClientRect();
  const o = { bubbles: true, cancelable: true, composed: true, view: window, button: 0, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
  el.dispatchEvent(new PointerEvent('pointerdown', { ...o, pointerId: 1, isPrimary: true }));
  el.dispatchEvent(new MouseEvent('mousedown', o));
  el.dispatchEvent(new PointerEvent('pointerup', { ...o, pointerId: 1, isPrimary: true }));
  el.dispatchEvent(new MouseEvent('mouseup', o));
  el.dispatchEvent(new MouseEvent('click', o));
}

function onKey(ev) {
  if (!settings.tradeKeys || ev.repeat || ev.ctrlKey || ev.metaKey || ev.altKey || ev.shiftKey) return;
  const key = ev.key.toLowerCase();
  const typing = (t) => t instanceof Element && !!t.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]');
  if (!ICON[key] || typing(ev.target) || typing(document.activeElement)) return;
  const top = (el) => el.getBoundingClientRect().top;
  const offer = [...document.querySelectorAll('[class*="gameTradeOffersContainer"] [class*="tradeContainer"]')]
    .filter((el) => el.getClientRects().length > 0)
    .sort((a, b) => top(a) - top(b))[0];
  if (!offer) return;
  const img = [...offer.querySelectorAll('[class*="tradeButton"] img')]
    .find((i) => (i.getAttribute('src') || '').split('/').pop().startsWith(ICON[key] + '.'));
  const btn = img && img.closest('[class*="tradeButton"]');
  if (!btn) return toast(key === 'x' ? '断るボタンが見つかりません' : '受けるボタンが見つかりません');
  if (key === 'a' && btn.querySelector('[class*="Disabled"]')) return toast('この取引は受けられません（資源が足りない）');
  ev.preventDefault();
  ev.stopPropagation();
  press(btn);
  toast(key === 'x' ? '取引を断りました' : '取引を受けました');
}

// ---- 広告の枠を隠す（設定でオンにしたときだけ） ----
const AD_CSS = '[id^="in_game_ad"], .web-layout-ad-space, [id^="main_page_ad_"], #scene_homepage_ad_container { display: none !important; }';

function applyAds() {
  let style = document.getElementById('sensei-ads');
  if (!style) {
    style = document.createElement('style');
    style.id = 'sensei-ads';
    document.documentElement.append(style);
  }
  style.textContent = settings.hideAds ? AD_CSS : '';
  window.dispatchEvent(new Event('resize')); // ゲーム画面に空いた分を使わせる
}

// ---- 出目の集計と、試合終了の受け渡し ----
if (onColonist && process.isMainFrame) {
  let gameKey = location.hash || location.pathname;
  let waiting = null;
  let sentRolls = '';

  const lines = () => [...entries.entries()].sort((a, b) => a[0] - b[0]).map((e) => e[1]);

  function sendRolls() {
    const rolls = [];
    for (const line of lines()) {
      const m = line.match(/(?:巻き|rolled)\s*🎲(\d)\s*🎲(\d)/);
      if (m) rolls.push(Number(m[1]) + Number(m[2]));
    }
    const key = rolls.join(',');
    if (key === sentRolls) return;
    sentRolls = key;
    ipcRenderer.send('game:rolls', rolls);
  }

  window.addEventListener('message', async (ev) => {
    const m = ev.data;
    if (ev.source !== window || !m || !m[TAG]) return;
    if (m.kind === 'gameEnd' && !waiting) {
      ipcRenderer.send('game:end');
      const replay = new Promise((resolve) => { waiting = resolve; setTimeout(() => resolve(null), 90000); });
      await fillAll();
      const data = await replay;
      waiting = null;
      ipcRenderer.send('game:data', { log: lines().join('\n'), replay: data ? JSON.stringify(data) : null });
    } else if (m.kind === 'replay' && waiting) waiting(m.data);
  });

  ipcRenderer.on('settings', (_e, s) => { settings = s; applyAds(); });
  document.addEventListener('keydown', onKey, true);

  window.addEventListener('DOMContentLoaded', async () => {
    settings = await ipcRenderer.invoke('game:settings');
    applyAds();
    let timer = null;
    const onChange = () => {
      timer = null;
      const key = location.hash || location.pathname;
      if (key !== gameKey) {
        gameKey = key;
        entries.clear();
        setTimeout(() => fillAll().then(sendRolls), 2500);
      }
      scan();
      sendRolls();
    };
    new MutationObserver(() => { if (!timer) timer = setTimeout(onChange, 150); })
      .observe(document.body, { childList: true, subtree: true, characterData: true });
    setTimeout(() => fillAll().then(sendRolls), 2500);
  });
}
