const $ = (id) => document.getElementById(id);
const el = (tag, text) => Object.assign(document.createElement(tag), { textContent: text });

function show(tab) {
  for (const name of ['dice', 'teacher', 'history', 'settings']) {
    $(name).hidden = name !== tab;
    $(`tab-${name}`).setAttribute('aria-selected', String(name === tab));
  }
}

function status(d) {
  $('status').hidden = !d;
  if (!d) return;
  $('status').textContent = d.busy || d.error || d.info;
  $('status').classList.toggle('error', !!d.error);
}

async function openReport(id) {
  const html = await sensei.report(id);
  if (!html) return status({ error: 'この試合の分析はありません。' });
  status(null);
  $('empty').hidden = true;
  $('report').hidden = false;
  $('report').srcdoc = html.replace('</style>', 'body{padding:0 12px}.boards{flex-wrap:wrap}.boards figure{width:100%}table{display:block;overflow-x:auto}</style>');
  show('teacher');
}

async function refresh() {
  const { games, total } = await sensei.summary();
  const num = (v) => (v == null ? '-' : v.toFixed(1));
  const tiles = [
    ['試合数', total.count],
    ['勝ち', total.wins],
    ['勝率', total.count ? `${Math.round((total.wins / total.count) * 100)}%` : '-'],
    ['平均順位', num(total.rank)],
    ['平均得点', num(total.vp)],
    ['平均獲得', num(total.income)],
  ];
  $('tiles').replaceChildren(...tiles.map(([label, value]) => {
    const d = el('div', label);
    d.className = 'tile';
    d.append(el('b', value));
    return d;
  }));
  $('games').replaceChildren(...games.map((g) => {
    const tr = document.createElement('tr');
    const [, date, n] = g.id.match(/^(.*)-(\d+)$/);
    tr.append(el('td', `${date} #${n}`), el('td', g.rank ?? '-'), el('td', g.vp ?? '-'), el('td', g.winner ?? '-'));
    tr.onclick = () => openReport(g.id);
    return tr;
  }));
}

let side = 'narrow';
let lastRolls = 0;

function renderRolls(rolls) {
  const count = Array(13).fill(0);
  for (const r of rolls) count[r]++;
  const expected = (n) => ((6 - Math.abs(7 - n)) / 36) * rolls.length;
  const max = Math.max(1, ...count, expected(7));
  $('rollcount').textContent = rolls.length ? `サイコロ ${rolls.length}回` : 'まだサイコロは振られていません。';
  const rows = [];
  for (let n = 2; n <= 12; n++) {
    const row = document.createElement('div');
    row.className = 'bar';
    const track = el('div', '');
    track.className = 'track';
    const fill = el('div', '');
    fill.className = 'fill';
    fill.style.width = `${(count[n] / max) * 100}%`;
    const mark = el('div', '');
    mark.className = 'mark';
    mark.style.left = `${(expected(n) / max) * 100}%`;
    mark.hidden = !rolls.length;
    track.append(fill, mark);
    row.append(el('span', n), track, el('span', `${count[n]}回 ${rolls.length ? Math.round((count[n] / rolls.length) * 100) : 0}%`));
    rows.push(row);
  }
  $('bars').replaceChildren(...rows);
  $('recent').textContent = rolls.length ? `直近: ${rolls.slice(-10).join(', ')}` : '';
}

function applySide(mode) {
  side = mode;
  document.body.classList.toggle('closed', mode === 'closed');
}

for (const name of ['dice', 'teacher', 'history', 'settings']) {
  $(`tab-${name}`).onclick = () => { show(name); if (name === 'history') refresh(); };
}
$('wide').onclick = () => sensei.setSide(side === 'wide' ? 'narrow' : 'wide');
$('close').onclick = () => sensei.setSide('closed');
$('open').onclick = () => sensei.setSide('narrow');
$('import').onclick = async () => {
  const { canceled, found, count, failed } = await sensei.importFolder();
  if (canceled) return;
  if (!found) status({ error: '試合が見つかりません。2026-12-08-1 のような試合フォルダか、その上のフォルダを選んでください。' });
  else if (failed) status({ error: `${count}試合を取り込みました。${failed}試合は分析できませんでした。` });
  else status({ info: count ? `${count}試合を取り込みました。` : '選んだ試合は、取り込み済みです。' });
  refresh();
};
$('openData').onclick = () => sensei.openData();
sensei.onUpdate((version) => {
  $('updateText').textContent = `新しい版 ${version} があります。対戦中の場合は、終わってから更新してください。`;
  $('update').hidden = false;
});
$('updateNow').onclick = () => { $('update').hidden = true; sensei.installUpdate(); };
$('updateLater').onclick = () => { $('update').hidden = true; };
for (const key of ['tradeKeys', 'hideAds']) $(key).onchange = (e) => sensei.saveSettings({ [key]: e.target.checked });
sensei.settings().then((s) => {
  $('tradeKeys').checked = s.tradeKeys;
  $('hideAds').checked = s.hideAds;
  $('version').textContent = `バージョン ${s.version}`;
});
sensei.onSide(applySide);
sensei.onStatus(status);
sensei.onRolls((rolls) => {
  if (!lastRolls && rolls.length) show('dice'); // 試合が始まったら出目を出す
  lastRolls = rolls.length;
  renderRolls(rolls);
});
sensei.onAnalyzed(async ({ id }) => {
  await refresh();
  await openReport(id); // 分析が終わったら、先生タブを自動で開く
});
renderRolls([]);
refresh();
