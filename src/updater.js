// 自動更新。GitHub の最新リリースを確認し、ZIP を落として自分自身を置き換え、起動し直す。
// 署名していない Mac アプリは Electron 標準の自動更新を使えないので、自前で入れ替える。
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');

const FEED = 'https://api.github.com/repos/mksmkss/hex-sensei/releases/latest';

const assetName = (platform, arch) =>
  platform === 'darwin' ? `HexSensei-mac-${arch === 'arm64' ? 'arm64' : 'x64'}.zip` : platform === 'win32' ? 'HexSensei-win-x64.zip' : null;

function isNewer(a, b) {
  const x = a.split('.').map(Number);
  const y = b.split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  }
  return false;
}

// 今より新しく、この端末用の配布物があるときだけ返す
function pickUpdate(release, current, platform = process.platform, arch = process.arch) {
  const version = String(release?.tag_name || '').replace(/^v/, '');
  const asset = release?.assets?.find((a) => a.name === assetName(platform, arch));
  if (!asset || !isNewer(version, current)) return null;
  return { version, url: asset.browser_download_url, digest: asset.digest || null };
}

async function check(current) {
  const r = await fetch(FEED, { headers: { accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`GitHub ${r.status}`);
  return pickUpdate(await r.json(), current);
}

const run = (cmd, args) => new Promise((resolve, reject) => execFile(cmd, args, (e) => (e ? reject(e) : resolve())));

// アプリの終了を待ってから入れ替える。失敗したら元に戻して、元の版を開く
const MAC_SCRIPT = `#!/bin/sh
pid="$1"; new="$2"; dest="$3"; work="$4"
while kill -0 "$pid" 2>/dev/null; do sleep 0.2; done
if mv "$dest" "$work/old.app"; then
  /usr/bin/ditto "$new" "$dest" || { rm -rf "$dest"; mv "$work/old.app" "$dest"; }
fi
/usr/bin/open "$dest"
rm -rf "$work"
`;

const WIN_SCRIPT = `param($AppPid, $New, $Dest, $Exe, $Work)
Wait-Process -Id $AppPid -ErrorAction SilentlyContinue
$old = "$Dest.old"
if (Test-Path -LiteralPath $old) { Remove-Item -LiteralPath $old -Recurse -Force -ErrorAction SilentlyContinue }
for ($i = 0; $i -lt 50; $i++) {
  try { Rename-Item -LiteralPath $Dest -NewName (Split-Path $old -Leaf) -ErrorAction Stop; break } catch { Start-Sleep -Milliseconds 200 }
}
if (Test-Path -LiteralPath $old) {
  try { Copy-Item -LiteralPath $New -Destination $Dest -Recurse -ErrorAction Stop; Remove-Item -LiteralPath $old -Recurse -Force }
  catch { Remove-Item -LiteralPath $Dest -Recurse -Force -ErrorAction SilentlyContinue; Rename-Item -LiteralPath $old -NewName (Split-Path $Dest -Leaf) }
}
Start-Process -FilePath $Exe
Remove-Item -LiteralPath $Work -Recurse -Force -ErrorAction SilentlyContinue
`;

// 成功したら、呼び出し側はアプリを終了する
async function install(update, execPath = process.execPath) {
  const mac = process.platform === 'darwin';
  const dest = mac ? path.resolve(execPath, '../../..') : path.dirname(execPath);
  try {
    if (dest.includes('/AppTranslocation/')) throw new Error('translocated');
    fs.accessSync(path.dirname(dest), fs.constants.W_OK);
  } catch (_) {
    throw new Error('この場所のアプリは更新できません。インストールのコマンドを実行し直してください。');
  }

  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'hex-update-'));
  try {
    const r = await fetch(update.url, { signal: AbortSignal.timeout(10 * 60 * 1000) });
    if (!r.ok) throw new Error(`ダウンロードできません（${r.status}）`);
    const data = Buffer.from(await r.arrayBuffer());
    if (update.digest && update.digest !== `sha256:${crypto.createHash('sha256').update(data).digest('hex')}`) {
      throw new Error('ダウンロードしたファイルが壊れています');
    }
    const zip = path.join(work, 'update.zip');
    fs.writeFileSync(zip, data);
    const out = path.join(work, 'new');
    fs.mkdirSync(out);
    // Windows 10 以降の tar は ZIP も展開できる
    await run(mac ? '/usr/bin/ditto' : 'tar', mac ? ['-x', '-k', zip, out] : ['-xf', zip, '-C', out]);

    const next = mac ? path.join(out, 'Hex Sensei.app') : out;
    if (mac) await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', next]);
    else if (!fs.existsSync(path.join(next, path.basename(execPath)))) throw new Error('ダウンロードしたファイルにアプリがありません');

    const script = path.join(work, mac ? 'apply.sh' : 'apply.ps1');
    // BOM を付けると、Windows PowerShell が日本語のパスを正しく扱える
    fs.writeFileSync(script, mac ? MAC_SCRIPT : `﻿${WIN_SCRIPT}`);
    const pid = String(process.pid);
    const child = mac
      ? spawn('/bin/sh', [script, pid, next, dest, work], { detached: true, stdio: 'ignore' })
      : spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, pid, next, dest, execPath, work],
        { detached: true, stdio: 'ignore', windowsHide: true, cwd: os.tmpdir() });
    child.unref();
  } catch (e) {
    fs.rmSync(work, { recursive: true, force: true });
    throw e;
  }
}

module.exports = { check, install, isNewer, pickUpdate };
