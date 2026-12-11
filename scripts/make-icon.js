// build/icon.png（1024px）を作る。electron-builder がここから Mac/Windows のアイコンを作る
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const hex = (cx, cy, r) => [0, 1, 2, 3, 4, 5].map((i) => {
  const a = (Math.PI / 180) * (60 * i - 90);
  return `${cx + r * Math.cos(a)},${cy + r * Math.sin(a)}`;
}).join(' ');
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024">
<rect x="64" y="64" width="896" height="896" rx="200" fill="#1f3a5f"/>
<polygon points="${hex(512, 512, 330)}" fill="#efc84a" stroke="#fff" stroke-width="36" stroke-linejoin="round"/>
<text x="512" y="640" font-family="Hiragino Sans, sans-serif" font-weight="800" font-size="360" text-anchor="middle" fill="#1f3a5f">先</text>
</svg>`;

app.whenReady().then(async () => {
  const w = new BrowserWindow({ width: 1024, height: 1024, show: false, frame: false, transparent: true, webPreferences: { offscreen: true } });
  await w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(`<body style="margin:0">${svg}</body>`));
  await new Promise((r) => setTimeout(r, 500));
  const img = (await w.webContents.capturePage()).resize({ width: 1024, height: 1024 });
  fs.writeFileSync(path.join(__dirname, '..', 'build', 'icon.png'), img.toPNG());
  app.quit();
});
