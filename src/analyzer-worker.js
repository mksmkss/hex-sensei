// 分析を画面と別のスレッドで動かす。Python は Pyodide（WASM）なので、利用者の PC に Python は要らない
const { parentPort, workerData } = require('worker_threads');
const fs = require('fs');
const path = require('path');
const { loadPyodide } = require('pyodide');

const { pyDir, wheelsDir, gamesDir } = workerData;

const ready = (async () => {
  const py = await loadPyodide({ packageCacheDir: wheelsDir, stdout: () => {}, stderr: () => {} });
  await py.loadPackage('matplotlib', { messageCallback: () => {} });
  const markdown = fs.readdirSync(wheelsDir).find((f) => /^markdown-.*\.whl$/i.test(f));
  const site = py.runPython('import site; site.getsitepackages()[0]');
  py.unpackArchive(new Uint8Array(fs.readFileSync(path.join(wheelsDir, markdown))), 'wheel', { extractDir: site });
  py.FS.mkdirTree('/app');
  for (const f of ['report.py', 'replay.py', 'run.py']) py.FS.writeFile(`/app/${f}`, fs.readFileSync(path.join(pyDir, f), 'utf8'));
  py.FS.writeFile('/app/config.json', '{"me": ""}');
  py.FS.mkdirTree('/games');
  py.FS.mount(py.FS.filesystems.NODEFS, { root: gamesDir }, '/games');
  py.runPython('import sys; sys.path.insert(0, "/app"); import run');
  return py;
})();

let queue = Promise.resolve();
parentPort.on('message', ({ seq, id, me }) => {
  queue = queue.then(async () => {
    try {
      const py = await ready;
      const run = py.pyimport('run');
      run.analyze(`/games/${id}`, me);
      run.destroy();
      parentPort.postMessage({ seq });
    } catch (e) {
      parentPort.postMessage({ seq, error: String(e && e.message) });
    }
  });
});
