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
  $('status').classList.toggle('busy', !!d.busy);
}

// 分析レポートは印刷向けの見た目なので、サイドバー用に上書きする
const REPORT_CSS = `
body { margin: 0; padding: 12px; background: #f5f6f8; color: #16202b; font: 13px/1.7 -apple-system, "Segoe UI", "Hiragino Sans", "Yu Gothic UI", sans-serif; }
h1 { font-size: 18px; } .sub { color: #66717f; font-size: 12px; }
h2 { border: 0; padding: 0; margin: 22px 2px 8px; font-size: 14px; } h3 { font-size: 13px; }
.summary, figure, table { background: #fff; border: 1px solid #e4e7ec; border-radius: 12px; }
.summary { padding: 12px 14px; }
figure { width: 100%; margin: 0 0 6px; padding: 8px; box-sizing: border-box; }
figure svg { max-width: 100%; height: auto; }
.boards { flex-wrap: wrap; gap: 6px; } .boards figure { width: 100%; }
table { display: block; overflow-x: auto; width: auto; max-width: 100%; font-size: 12px; border-spacing: 0; border-collapse: separate; }
th, td { padding: 6px 9px; border-bottom: 1px solid #eef0f3; white-space: nowrap; }
th { background: #f8f9fb; color: #66717f; font-size: 11px; }
tr:last-child td { border-bottom: 0; }
tr.win td { background: #fdf3d3; }
.note, figcaption { color: #66717f; font-size: 11px; }
`;

async function openReport(id) {
  const html = await sensei.report(id);
  if (!html) return status({ error: 'この試合の分析はありません。' });
  status(null);
  $('empty').hidden = true;
  $('report').hidden = false;
  $('report-back').hidden = false;
  $('report').srcdoc = html.replace('</style>', () => `${REPORT_CSS}</style>`);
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
    const [, date, n] = g.id.match(/^(.*)-(\d+)$/);
    const row = el('button', '');
    row.className = 'game';
    const rank = el('span', g.rank ? `${g.rank}位` : '-');
    rank.className = g.rank === 1 ? 'rank first' : 'rank';
    const name = el('span', '');
    name.append(el('b', `${date} #${n}`), el('small', g.winner ? `勝者 ${g.winner}` : '勝者不明'));
    const points = el('span', g.vp ?? '-');
    points.className = 'points';
    points.append(el('small', '点'));
    row.append(rank, name, points);
    row.onclick = () => openReport(g.id);
    return row;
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
  const columns = [];
  for (let n = 2; n <= 12; n++) {
    const col = el('div', '');
    col.className = 'col';
    col.title = `${n}：${count[n]}回（${rolls.length ? Math.round((count[n] / rolls.length) * 100) : 0}%）／確率どおりなら ${expected(n).toFixed(1)}回`;
    const plot = el('div', '');
    plot.className = 'plot';
    const fill = el('div', '');
    fill.className = 'fill';
    fill.style.height = `${(count[n] / max) * 100}%`;
    const mark = el('div', '');
    mark.className = 'mark';
    mark.style.bottom = `${(expected(n) / max) * 100}%`;
    mark.hidden = !rolls.length;
    plot.append(fill, mark);
    col.append(el('small', count[n] || ''), plot, el('span', n));
    columns.push(col);
  }
  $('bars').replaceChildren(...columns);
  $('recent').replaceChildren(...rolls.slice(-10).map((r) => el('span', r)));
}

function applySide(mode) {
  side = mode;
  document.body.classList.toggle('closed', mode === 'closed');
}

for (const name of ['dice', 'teacher', 'history', 'settings']) {
  $(`tab-${name}`).onclick = () => { show(name); if (name === 'history') refresh(); };
}
$('report-back').onclick = () => { show('history'); refresh(); };
$('wide').onclick = () => sensei.setSide(side === 'wide' ? 'narrow' : 'wide');
$('close').onclick = () => sensei.setSide('closed');
$('open').onclick = () => sensei.setSide('narrow');
for (const action of ['back', 'forward', 'reload', 'home']) $(`nav-${action}`).onclick = () => sensei.gameNav(action);
$('nav-back-mini').onclick = () => sensei.gameNav('back');
sensei.onNav(({ back, forward }) => { $('nav-back-mini').disabled = !back; $('nav-back').disabled = !back; $('nav-forward').disabled = !forward; });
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
