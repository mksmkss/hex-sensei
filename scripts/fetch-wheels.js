// 分析に使う Python パッケージを wheels/ に集める（配布物に入れて、友人の PC ではダウンロードしない）
const fs = require('fs');
const path = require('path');
const { loadPyodide } = require('pyodide');

const wheels = path.join(__dirname, '..', 'wheels');

(async () => {
  fs.mkdirSync(wheels, { recursive: true });
  const py = await loadPyodide({ packageCacheDir: wheels });
  await py.loadPackage('matplotlib');
  const meta = await (await fetch('https://pypi.org/pypi/Markdown/3.11.4/json')).json();
  const file = meta.urls.find((u) => u.filename.endsWith('py3-none-any.whl'));
  const buf = Buffer.from(await (await fetch(file.url)).arrayBuffer());
  const sha = require('crypto').createHash('sha256').update(buf).digest('hex');
  if (sha !== file.digests.sha256) throw new Error('Markdown の wheel のハッシュが合いません');
  fs.writeFileSync(path.join(wheels, file.filename), buf);
  console.log(fs.readdirSync(wheels).join('\n'));
})();
