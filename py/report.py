"""対戦ゲームの試合ログを保存・集計し、試合ごとのレポートと通算成績を作る。

使い方:
  python3 report.py ingest [--push]                # 拡張が games/ に保存した新しい試合を取り込む
  python3 report.py add [ログファイル] [--push]   # 省略時はクリップボードから読む
  python3 report.py build <試合ID>                # 1試合のレポートを作り直す
  python3 report.py build-all                     # 全試合と README を作り直す
"""
import argparse
import json
import re
import shutil
import subprocess
import sys
from collections import Counter, defaultdict
from datetime import datetime
from pathlib import Path

import markdown

import replay as rp
import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt

plt.rcParams["font.family"] = "Hiragino Sans"
plt.rcParams["svg.fonttype"] = "none"

ROOT = Path(__file__).resolve().parent
GAMES = ROOT / "games"
CONFIG = json.loads((ROOT / "config.json").read_text())
ME = CONFIG["me"]  # ログの "You stole" はこのプレイヤー
CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"

RES = ["Lumber", "Brick", "Wool", "Grain", "Ore"]
RES_JA = {"Lumber": "木", "Brick": "レンガ", "Wool": "羊", "Grain": "麦", "Ore": "鉄"}
RES_COLORS = {"Lumber": "#3f7d3a", "Brick": "#b5562f", "Wool": "#9bcf6b", "Grain": "#e3b93b", "Ore": "#7a7f8a"}
PLAYER_COLORS = ["#2a6fdb", "#e08a1e", "#2e9e6a", "#b8473f", "#8a5cc2", "#5a6b7d"]
DEV_JA = {"Knight": "騎士", "Road Building": "街道建設", "Unknown": "不明（独占・収穫など）"}

cards = lambda s: re.findall(r"\[(Lumber|Brick|Wool|Grain|Ore)\]", s)


# ---------------------------------------------------------------- 集計
def analyze(text: str) -> dict:
    lines = [l.strip() for l in text.splitlines() if l.strip()]
    players = []
    for l in lines:
        m = re.match(r"(\S+) placed a Settlement", l)
        if m and m.group(1) not in players:
            players.append(m.group(1))
    if not players:
        sys.exit("プレイヤーが見つかりません。ゲームの試合ログを貼ってください。")

    turn = 0
    rolls, roll_by = [], []
    placed = Counter()
    builds = defaultdict(Counter)
    income = defaultdict(Counter)
    income_by_roll = defaultdict(Counter)
    start_res = defaultdict(Counter)
    dev_bought, dev_used = Counter(), defaultdict(Counter)
    robbed, robber_by, discards = Counter(), Counter(), Counter()
    trades = Counter()
    trade_pairs = Counter()
    offers = Counter()
    bank = defaultdict(list)  # (渡した資源, 枚数)
    blocked = Counter()
    longest_road = largest_army = None
    vp_events = []  # (turn, player, delta, 理由)
    winner = None
    pending_use = None  # 発展カードを使った直後の行で種類を推定する

    def close_use():
        nonlocal pending_use
        if pending_use:
            p, kind = pending_use
            dev_used[p][kind or "Unknown"] += 1
            pending_use = None

    for i, l in enumerate(lines):
        if l.startswith("----"):
            continue
        if pending_use:
            p, kind = pending_use
            if kind is None:
                if re.match(rf"{re.escape(p)} moved Robber", l):
                    pending_use = (p, "Knight")
                elif re.match(rf"{re.escape(p)} received Largest Army|Largest Army .* to {re.escape(p)} ", l):
                    pending_use = (p, "Knight")
                elif re.match(rf"{re.escape(p)} placed a Road", l):
                    pending_use = (p, "Road Building")
            close_use()
        m = re.match(r"(\S+) rolled 🎲(\d) 🎲(\d)", l)
        if m:
            turn += 1
            rolls.append(int(m.group(2)) + int(m.group(3)))
            roll_by.append(m.group(1))
            continue
        cur = rolls[-1] if rolls else None
        if m := re.match(r"(\S+) got (.*)", l):
            if m.group(1) in players:
                c = cards(m.group(2))
                income[m.group(1)].update(c)
                income_by_roll[m.group(1)][cur] += len(c)
            continue
        if m := re.match(r"(\S+) received starting resources (.*)", l):
            start_res[m.group(1)].update(cards(m.group(2)))
            continue
        if m := re.match(r"(\S+) placed a Settlement", l):
            placed[m.group(1)] += 1
            continue
        if m := re.match(r"(\S+) built a (Road|Settlement|City)", l):
            builds[m.group(1)][m.group(2)] += 1
            if m.group(2) != "Road":
                vp_events.append((turn, m.group(1), 1, "都市" if m.group(2) == "City" else "開拓地"))
            continue
        if m := re.match(r"(\S+) received Longest Road", l):
            longest_road = m.group(1)
            vp_events.append((turn, m.group(1), 2, "最長交易路"))
            continue
        if m := re.match(r"Longest Road .* from (\S+) to (\S+)", l):
            longest_road = m.group(2)
            vp_events += [(turn, m.group(1), -2, "最長交易路を失う"), (turn, m.group(2), 2, "最長交易路")]
            continue
        if m := re.match(r"(\S+) received Largest Army", l):
            largest_army = m.group(1)
            vp_events.append((turn, m.group(1), 2, "最大騎士力"))
            continue
        if m := re.match(r"Largest Army .* from (\S+) to (\S+)", l):
            largest_army = m.group(2)
            vp_events += [(turn, m.group(1), -2, "最大騎士力を失う"), (turn, m.group(2), 2, "最大騎士力")]
            continue
        if m := re.match(r"(\S+) bought \[Development Card\]", l):
            dev_bought[m.group(1)] += 1
            continue
        if m := re.match(r"(\S+) used\s*(.*)$", l):
            name = m.group(2).strip()
            kind = "Knight" if "Knight" in name else "Road Building" if "Road Building" in name else None
            pending_use = (m.group(1), kind)
            if kind:
                close_use()
            continue
        if m := re.match(r"(You|\S+) stole .* from (\S+)", l):
            robber_by[ME if m.group(1) == "You" else m.group(1)] += 1
            robbed[m.group(2)] += 1
            continue
        if m := re.match(r"(\S+) discarded (.*)", l):
            discards[m.group(1)] += len(cards(m.group(2)))
            continue
        if m := re.match(r"(\S+) gave bank (.*) and took", l):
            given = cards(m.group(2))
            bank[m.group(1)].append((given[0] if given else "?", len(given)))
            continue
        if m := re.match(r"(\S+) gave .* from (\S+)", l):
            trades[m.group(1)] += 1
            trades[m.group(2)] += 1
            trade_pairs[tuple(sorted((m.group(1), m.group(2))))] += 1
            continue
        if m := re.match(r"(\S+) wants to give", l):
            offers[m.group(1)] += 1
            continue
        if m := re.match(r"\[prob_(\d+)\] \[(\w+) tile\] is blocked", l):
            blocked[f"{m.group(1)}の{RES_JA.get(m.group(2).capitalize(), m.group(2))}"] += 1
            continue
        if m := re.search(r"(\S+) won the game", l):
            winner = m.group(1)
    close_use()

    # 勝利点（公開分）
    vp = {}
    for p in players:
        b = builds[p]
        settlements = placed[p] + b["Settlement"] - b["City"]
        v = {"開拓地": settlements, "都市": 2 * b["City"],
             "最長交易路": 2 if longest_road == p else 0, "最大騎士力": 2 if largest_army == p else 0}
        vp[p] = v
    visible = {p: sum(vp[p].values()) for p in players}
    if winner and visible[winner] < 10:
        vp[winner]["得点カード"] = 10 - visible[winner]
        visible[winner] = 10

    timeline = {p: [[0, placed[p]]] for p in players}
    score = {p: placed[p] for p in players}
    turn_gain = Counter()
    for t, p, dlt, _ in vp_events:
        score[p] += dlt
        timeline[p].append([t, score[p]])
        if dlt > 0:
            turn_gain[(t, p)] += dlt
    for p in players:
        timeline[p].append([turn, visible[p]])

    # 港: 銀行交換の比率から推定
    ports = {}
    for p in players:
        r = set()
        for res, n in bank[p]:
            r.add(f"{RES_JA.get(res, res)}2:1" if n == 2 else "3:1" if n == 3 else None)
        ports[p] = sorted(x for x in r if x)

    rc = Counter(rolls)
    expected = {s: round((6 - abs(7 - s)) / 36 * len(rolls), 1) for s in range(2, 13)}
    best = max(turn_gain.items(), key=lambda x: x[1]) if turn_gain else None
    rank = sorted(players, key=lambda p: (-visible[p], -sum(income[p].values())))
    hidden_dev = {p: dev_bought[p] - sum(dev_used[p].values()) for p in players}

    return {
        "players": players, "winner": winner, "turns": turn, "rank": rank,
        "rolls": {str(k): rc[k] for k in range(2, 13)}, "expected": expected,
        "vp": vp, "visible": visible, "timeline": timeline,
        "best_turn": {"turn": best[0][0], "player": best[0][1], "gain": best[1]} if best else None,
        "income": {p: {r: income[p][r] for r in RES} for p in players},
        "income_total": {p: sum(income[p].values()) for p in players},
        "income_by_roll": {p: {str(k): v for k, v in sorted(income_by_roll[p].items()) if k} for p in players},
        "start_res": {p: dict(start_res[p]) for p in players},
        "builds": {p: {k: builds[p][k] for k in ("Road", "Settlement", "City")} for p in players},
        "dev_bought": {p: dev_bought[p] for p in players},
        "dev_used": {p: dict(dev_used[p]) for p in players},
        "hidden_dev": hidden_dev,
        "robbed": {p: robbed[p] for p in players},
        "robber_by": {p: robber_by[p] for p in players},
        "discards": {p: discards[p] for p in players},
        "trades": {p: trades[p] for p in players},
        "trade_pairs": [[a, b, n] for (a, b), n in trade_pairs.most_common()],
        "offers": {p: offers[p] for p in players},
        "bank": {p: len(bank[p]) for p in players},
        "ports": ports,
        "blocked": dict(blocked),
        "longest_road": longest_road, "largest_army": largest_army,
    }


# ---------------------------------------------------------------- グラフ
def charts(s: dict, out: Path):
    P = s["players"]
    col = {p: PLAYER_COLORS[i % len(PLAYER_COLORS)] for i, p in enumerate(P)}
    if R := s.get("replay"):
        col.update({name: rp.COLOR.get(int(c), "#999") for c, name in R["names"].items()})
        luck_chart(R, out)

    fig, ax = plt.subplots(figsize=(7, 3.4))
    for p in P:
        t = s["timeline"][p]
        ax.step([a for a, _ in t], [b for _, b in t], where="post", color=col[p],
                lw=2.4 if p == s["winner"] else 1.5, label=p)
    ax.axhline(10, color="#ccc", lw=0.8, ls="--")
    ax.set_xlabel("ターン（サイコロを振った回数）")
    ax.set_ylabel("勝利点（公開分）")
    ax.set_yticks(range(0, 11, 2))
    ax.spines[["top", "right"]].set_visible(False)
    ax.legend(frameon=False, ncol=len(P), loc="upper left", fontsize=8)
    fig.tight_layout(); fig.savefig(out / "vp.svg"); plt.close(fig)

    fig, ax = plt.subplots(figsize=(7, 0.6 * len(P) + 1.2))
    left = [0] * len(P)
    for r in RES:
        vals = [s["income"][p][r] for p in P]
        ax.barh(P, vals, left=left, color=RES_COLORS[r], label=RES_JA[r])
        left = [a + b for a, b in zip(left, vals)]
    for i, tot in enumerate(left):
        ax.text(tot + 0.5, i, str(tot), va="center", fontsize=9)
    ax.invert_yaxis()
    ax.set_xlabel("出目で得た資源カード枚数")
    ax.spines[["top", "right"]].set_visible(False)
    ax.legend(frameon=False, ncol=5, loc="lower right", fontsize=8)
    fig.tight_layout(); fig.savefig(out / "income.svg"); plt.close(fig)

    fig, ax = plt.subplots(figsize=(7, 3.0))
    xs = list(range(2, 13))
    ax.bar(xs, [s["rolls"][str(x)] for x in xs], color="#2a6fdb", width=0.6, label="実際の回数")
    ax.plot(xs, [s["expected"][x] if x in s["expected"] else s["expected"][str(x)] for x in xs],
            color="#999", marker="o", lw=1.5, label="確率どおりの回数")
    ax.set_xticks(xs); ax.set_xlabel("出目"); ax.set_ylabel("回数")
    ax.spines[["top", "right"]].set_visible(False)
    ax.legend(frameon=False)
    fig.tight_layout(); fig.savefig(out / "rolls.svg"); plt.close(fig)


def luck_chart(R: dict, out: Path):
    """出目の平均どおりならもらえた枚数と、実際にもらった枚数を並べる。"""
    order = sorted(R["order"], key=lambda c: -R["luck"][c]["expected"])
    names = [R["names"][c] for c in order]
    exp = [R["luck"][c]["expected"] for c in order]
    act = [R["luck"][c]["actual"] for c in order]
    cols = [rp.COLOR.get(int(c), "#999") for c in order]
    fig, ax = plt.subplots(figsize=(7, 0.62 * len(order) + 1.1))
    ys = range(len(order))
    ax.barh([y + 0.19 for y in ys], exp, height=0.36, color="#c9ced6", label="出目が平均どおりなら")
    ax.barh([y - 0.19 for y in ys], act, height=0.36, color=cols, label="実際")
    for y, e, a in zip(ys, exp, act):
        d = a - e
        ax.text(max(a, e) + 1, y, f"{'+' if d >= 0 else ''}{d:.1f}", va="center", fontsize=9,
                color="#1b7f3b" if d >= 0 else "#b03a2e")
    ax.set_yticks(list(ys)); ax.set_yticklabels(names)
    ax.invert_yaxis()
    ax.set_xlabel("出目で得た資源カード（枚）")
    ax.spines[["top", "right"]].set_visible(False)
    ax.legend(frameon=False, fontsize=8, loc="lower right")
    fig.tight_layout(); fig.savefig(out / "luck.svg"); plt.close(fig)


def replay_section(gdir: Path, R: dict) -> str:
    """リプレイから分かること（盤面・初期配置・運と配置・正確な得点・発展カード）。"""
    nm = R["names"]
    me = R.get("me")
    td = lambda v: f"<td class=n>{v}</td>"
    who = lambda c: nm[c] + ("（自分）" if c == me else "")

    prow = ""
    for c in R["order"]:
        p = R["placement"][c]
        cells = []
        for st in p["settlements"]:
            port = f"・港{st['port']}" if st["port"] else ""
            cells.append(f"<td>{st['order']}番目：{'・'.join(st['tiles'])}{port}（{st['pips']}）</td>")
        prow += (f"<tr><td>{who(c)}</td>" + "".join(cells) + td(p["pips"])
                 + f"<td>{'・'.join(p['missing']) or 'なし'}</td></tr>")

    lrow = ""
    for c in sorted(R["order"], key=lambda c: -R["luck"][c]["diff"]):
        L = R["luck"][c]
        lrow += (f"<tr><td>{who(c)}</td>" + td(L["expected"]) + td(L["actual"])
                 + td(f"{'+' if L['diff'] >= 0 else ''}{L['diff']}") + td(L["blocked"]) + "</tr>")

    kinds = ["開拓地", "都市", "最長交易路", "最大騎士力", "得点カード"]
    vrow = ""
    for c in sorted(R["vp"], key=lambda c: R["vp"][c]["rank"] or 9):
        v = R["vp"][c]
        vrow += (f"<tr{' class=win' if v['win'] else ''}><td>{who(c)}</td>"
                 + "".join(td(v["items"].get(k, 0)) for k in kinds) + td(f"<b>{v['total']}</b>") + "</tr>")

    rs = R["resource_stats"]
    rrow = ""
    for c in R["order"]:
        x = rs.get(c, {})
        rrow += (f"<tr><td>{who(c)}</td>" + td(x.get("rollingIncome", 0)) + td(x.get("tradeIncome", 0))
                 + td(x.get("robbingIncome", 0)) + td(x.get("devCardIncome", 0))
                 + td(x.get("tradeLoss", 0)) + td(x.get("robbingLoss", 0)) + td(x.get("rollingLoss", 0))
                 + td(R["activity"].get(c, {}).get("resourceIncomeBlocked", 0)) + "</tr>")

    drow = ""
    for c in R["order"]:
        d = R["dev"][c]
        held = f"（引いたカード：{'・'.join(d['held_known'])}）" if d["held_known"] else ""
        drow += f"<tr><td>{who(c)}</td>" + td(d["bought"]) + f"<td>{'・'.join(d['used']) or '-'}{held}</td></tr>"
    dev_all = Counter(R["dev_all"])
    dev_all_txt = "・".join(f"{k}{v}枚" for k, v in dev_all.most_common()) or "なし"

    return f"""
<h2>盤面と初期配置</h2>
<div class=boards>
<figure>{(gdir / 'board_initial.svg').read_text()}<figcaption>初期配置。数字は置いた順（1〜{len(R['order'])}巡目→折り返し）。黒丸は盗賊の位置。</figcaption></figure>
<figure>{(gdir / 'board_final.svg').read_text()}<figcaption>終了時の盤面（大きい家＝都市）。</figcaption></figure>
</div>
<table><tr><th>プレイヤー</th><th>1軒目</th><th>2軒目</th><th>合計</th><th>届かない資源</th></tr>{prow}</table>
<p class=note>（）内は接するマスの数字の「目の出やすさ」の合計（6と8が5、5と9が4…2と12が1。36回振ると平均その枚数もらえる）。合計が大きいほど資源が多く入る配置。</p>

<h2>運と配置</h2>
<figure>{inline_svg(gdir / 'luck.svg')}<figcaption>灰色＝その時々の建物と盗賊の位置のまま、出目が平均どおりに出た場合にもらえた枚数。初期配置だけでなく、途中で建てた開拓地・都市と盗賊の位置も入っている。色つき＝実際。差が運。</figcaption></figure>
<table><tr><th>プレイヤー</th><th>平均どおりなら</th><th>実際</th><th>差（運）</th><th>盗賊で止まった分</th></tr>{lrow}</table>
<p class=note>サイコロ{R['rolls']}回分。初期配置でもらう資源は含めない。「盗賊で止まった分」は、盗賊が置かれたマスから平均どおりならもらえた枚数。</p>

<h2>勝利点の内訳（正確な値）</h2>
<table><tr><th>プレイヤー</th><th>開拓地</th><th>都市</th><th>最長交易路</th><th>最大騎士力</th><th>得点カード</th><th>合計</th></tr>{vrow}</table>
<p class=note>個数。点は 開拓地1・都市2・最長交易路2・最大騎士力2・得点カード1。リプレイの終了時の記録から（手札に隠した得点カードも含む）。</p>

<h2>資源の収支</h2>
<table><tr><th>プレイヤー</th><th>出目</th><th>交換で得</th><th>盗み</th><th>発展</th><th>交換で出</th><th>盗まれ</th><th>捨て札</th><th>盗賊で止まった</th></tr>{rrow}</table>
<p class=note>枚数。出目には初期配置でもらった分も含む（ゲーム側の集計）。</p>

<h2>発展カード</h2>
<table><tr><th>プレイヤー</th><th>買った枚数</th><th>使ったカード</th></tr>{drow}</table>
<p class=note>この試合で買われた発展カード全体：{dev_all_txt}。他の人が持ったまま終わったカードの中身は、得点カード以外は分からない。</p>
"""


# ---------------------------------------------------------------- 自動の要点
def highlights(s: dict) -> list[str]:
    P, w, inc = s["players"], s["winner"], s["income_total"]
    h = []
    if w:
        parts = "・".join(f"{k}{v}" for k, v in s["vp"][w].items() if v)
        h.append(f"勝者は <b>{w}</b>（{s['turns']}ターン目に10点。内訳：{parts}）。")
    top = max(P, key=lambda p: inc[p])
    second = sorted(inc.values(), reverse=True)[1] if len(P) > 1 else 0
    ratio = f"、2位の{inc[top] / second:.1f}倍" if second else ""
    h.append(f"出目で得た資源は <b>{top}</b> が最多の{inc[top]}枚{ratio}。")
    for p in P:
        r = s["income"][p]
        tot = inc[p]
        if tot >= 10:
            res, n = max(r.items(), key=lambda x: x[1])
            if n / tot >= 0.45:
                h.append(f"{p} は {RES_JA[res]}に偏り（{tot}枚中{n}枚）。")
    if b := s["best_turn"]:
        if b["gain"] >= 2:
            h.append(f"1ターンの最大得点は {b['turn']}ターン目の <b>{b['player']}（+{b['gain']}点）</b>。")
    most = max(P, key=lambda p: s["robbed"][p])
    if s["robbed"][most]:
        h.append(f"盗賊で最も狙われたのは {most}（{s['robbed'][most]}回）。")
    dev = [(n, s["expected"][str(n)] if str(n) in s["expected"] else s["expected"][n], s["rolls"][str(n)]) for n in range(2, 13) if n != 7]
    dev.sort(key=lambda x: -abs(x[2] - x[1]))
    n, e, a = dev[0]
    h.append(f"出目の偏りが最も大きかったのは <b>{n}</b>（{a}回、確率どおりなら{e}回）。")
    if s["blocked"]:
        k, v = max(s["blocked"].items(), key=lambda x: x[1])
        h.append(f"盗賊で資源が止まったのは計{sum(s['blocked'].values())}回。最多は{k}（{v}回）。")
    if R := s.get("replay"):
        nm = R["names"]
        best = max(R["order"], key=lambda c: R["placement"][c]["pips"])
        h.append(f"初期配置が最も強かったのは <b>{nm[best]}</b>（目の出やすさ合計{R['placement'][best]['pips']}）。")
        lk = max(R["order"], key=lambda c: R["luck"][c]["diff"])
        un = min(R["order"], key=lambda c: R["luck"][c]["diff"])
        L, U = R["luck"][lk], R["luck"][un]
        h.append(f"出目の運が最も良かったのは <b>{nm[lk]}</b>（平均どおりなら{L['expected']}枚のところ{L['actual']}枚、+{L['diff']}）。"
                 f"最も悪かったのは {nm[un]}（{U['diff']:+}）。")
    if ME in P:
        rk = s["rank"].index(ME) + 1
        h.append(f"自分（{ME}）は <b>{rk}位</b>・公開{s['visible'][ME]}点・出目で{inc[ME]}枚・発展カード{s['dev_bought'][ME]}枚購入。")
    return h


# ---------------------------------------------------------------- レポート
CSS = """
@page { size: A4; margin: 16mm 15mm; }
body { font-family: "Hiragino Sans", sans-serif; font-size: 10pt; line-height: 1.7; color: #222; }
h1 { font-size: 19pt; margin: 0 0 2px; }
.sub { color: #666; margin-bottom: 14px; }
h2 { font-size: 13pt; border-left: 4px solid #2a6fdb; padding-left: 8px; margin: 20px 0 8px; break-after: avoid; }
h3 { font-size: 11pt; margin: 12px 0 4px; break-after: avoid; }
table { border-collapse: collapse; width: 100%; margin: 6px 0; font-size: 9.5pt; break-inside: avoid; }
th, td { border-bottom: 1px solid #ddd; padding: 4px 6px; text-align: left; }
th { background: #f3f5f8; font-weight: 600; white-space: nowrap; }
td.n { text-align: right; font-variant-numeric: tabular-nums; }
tr.win td { background: #eef4ff; font-weight: 600; }
.summary { background: #f6f8fb; border-radius: 6px; padding: 10px 14px; break-inside: avoid; }
figure { margin: 4px auto 2px; width: 86%; break-inside: avoid; }
.boards { display: flex; gap: 10px; break-inside: avoid; }
.boards figure { width: 50%; margin: 4px 0; }
figcaption { font-size: 8.5pt; color: #666; }
.note { font-size: 8.5pt; color: #777; }
ul { padding-left: 1.3em; margin: 4px 0; }
li { break-inside: avoid; }
"""


def inline_svg(path: Path) -> str:
    t = path.read_text()
    t = t[t.index("<svg"):]
    return re.sub(r'(<svg[^>]*?) width="[^"]*" height="[^"]*"', r'\1 width="100%"', t, count=1)


def render(gdir: Path):
    s = json.loads((gdir / "stats.json").read_text())
    charts(s, gdir)
    P, w = s["players"], s["winner"]
    meta = json.loads((gdir / "meta.json").read_text()) if (gdir / "meta.json").exists() else {}

    def td(v):
        return f"<td class=n>{v}</td>"

    R = s.get("replay")
    by_name = {n: c for c, n in R["names"].items()} if R else {}
    rows = ""
    order = sorted(P, key=lambda p: R["vp"][by_name[p]]["rank"] or 9) if R and all(p in by_name for p in P) else s["rank"]
    for p in order:
        b = s["builds"][p]
        used = "・".join(f"{DEV_JA.get(k, k)}{v}" for k, v in s["dev_used"][p].items()) or "-"
        pts = s["visible"][p]
        if R and p in by_name:  # リプレイがあれば正確な値を使う
            c = by_name[p]
            pts = R["vp"][c]["total"]
            used = "・".join(f"{k}{v}" for k, v in Counter(R["dev"][c]["used"]).items()) or "-"
        rows += (f"<tr{' class=win' if p == w else ''}><td>{p}{'（自分）' if p == ME else ''}</td>"
                 + td(pts) + td(s["income_total"][p])
                 + td(f"{b['Settlement']}/{b['City']}/{b['Road']}")
                 + td(f"{s['dev_bought'][p]}") + f"<td>{used}</td>"
                 + td(f"{s['robber_by'][p]}/{s['robbed'][p]}") + td(s["trades"][p])
                 + f"<td>{'・'.join(s['ports'][p]) or '-'}</td></tr>")

    vp_rows = "".join(
        f"<tr><td>{p}</td>" + "".join(td(s["vp"][p].get(k, 0)) for k in ("開拓地", "都市", "最長交易路", "最大騎士力", "得点カード")) + "</tr>"
        for p in s["rank"])
    pairs = "".join(f"<li>{a} ⇄ {b}：{n}回</li>" for a, b, n in s["trade_pairs"][:5]) or "<li>なし</li>"
    hidden = [f"{p}：未使用{n}枚" for p, n in s["hidden_dev"].items() if n > 0]

    notes = ""
    if (gdir / "notes.md").exists():
        notes = "<h2>講評</h2>" + markdown.markdown((gdir / "notes.md").read_text(), extensions=["tables"])

    vp_block = f"""<h3>勝利点の内訳</h3>
<table><tr><th>プレイヤー</th><th>開拓地</th><th>都市</th><th>最長交易路</th><th>最大騎士力</th><th>得点カード</th></tr>{vp_rows}</table>
{f'<p class=note>未使用の発展カード（得点カードの可能性あり）：{"、".join(hidden)}</p>' if hidden else ''}"""
    if R:
        vp_block = replay_section(gdir, R)
        sub = (f"{label(gdir.name)}・{len(P)}人戦・サイコロ{R['rolls']}回（初期配置を含め{R['turns_total']}手番）"
               f"・{R['duration_min']}分・勝者 {w or '不明'}")
    else:
        sub = f"{label(gdir.name)}・{len(P)}人戦・全{s['turns']}ターン・勝者 {w or '不明'}"

    title = meta.get("title") or f"試合 {label(gdir.name)}"
    html = f"""<!DOCTYPE html><html lang=ja><head><meta charset=utf-8><title>{title}</title><style>{CSS}</style></head><body>
<h1>試合分析レポート</h1>
<div class=sub>{sub}</div>
<div class=summary><b>要点</b><ul>{''.join(f'<li>{x}</li>' for x in highlights(s))}</ul></div>

<h2>最終結果</h2>
<table><tr><th>プレイヤー</th><th>点</th><th>獲得</th><th>開/都/道</th><th>発展</th><th>使った発展</th><th>盗/盗まれ</th><th>交換</th><th>港</th></tr>{rows}</table>
<p class=note>獲得＝出目で得た資源の枚数。開/都/道＝建てた開拓地・都市・道。発展＝発展カードの購入枚数。{'点と使った発展カードはリプレイの記録（正確な値）。' if R else '点は公開分（勝者のみ10点に満たない分を得点カードとみなす）。発展カードの種類は直後の行動（盗賊を動かす→騎士、道2本→街道建設）から推定。'}開拓地・都市・道は初期配置を除いた建設数。港は銀行交換の比率から推定。</p>

{vp_block}

<h2>勝利点の推移</h2>
<figure>{inline_svg(gdir / 'vp.svg')}<figcaption>横軸はサイコロを振った回数（{len(P)}人で1周＝{len(P)}ターン）。</figcaption></figure>

<h2>資源の獲得（出目で得た分）</h2>
<figure>{inline_svg(gdir / 'income.svg')}<figcaption>初期資源・交換・盗みは含まない。</figcaption></figure>
<h3>よく交換した組み合わせ</h3><ul>{pairs}</ul>

<h2>出目の分布</h2>
<figure>{inline_svg(gdir / 'rolls.svg')}<figcaption>{s['turns']}回分。灰色の線は確率どおりの回数。</figcaption></figure>
{notes}
<p class=note>出典：{gdir.name}/game.log{' と replay.json' if R else ''} を自動集計。盗まれた資源の中身は自分が盗んだ分以外ログに出ないため、手札は推定していない。</p>
</body></html>"""
    (gdir / "report.html").write_text(html)
    subprocess.run([CHROME, "--headless", "--disable-gpu", "--no-pdf-header-footer",
                    f"--print-to-pdf={gdir / 'report.pdf'}", f"file://{gdir / 'report.html'}"],
                   check=True, capture_output=True)


def build(gdir: Path):
    s = analyze((gdir / "game.log").read_text())
    if (gdir / "replay.json").exists():
        r = rp.Replay(gdir / "replay.json")
        s["replay"] = r.summary()
        (gdir / "board_initial.svg").write_text(r.board_svg("initial"))
        (gdir / "board_final.svg").write_text(r.board_svg("final"))
    (gdir / "stats.json").write_text(json.dumps(s, ensure_ascii=False, indent=1))
    render(gdir)
    print(f"built {gdir.name}: winner={s['winner']}")


# ---------------------------------------------------------------- README（通算）
def game_key(d: Path):
    """2026-12-07-10 が 2026-12-07-2 より後に来るよう、日付と番号で並べる。"""
    m = re.match(r"(\d{4}-\d{2}-\d{2})-(\d+)$", d.name)
    return (m.group(1), int(m.group(2))) if m else (d.name, 0)


def label(gid: str) -> str:
    m = re.match(r"(\d{4}-\d{2}-\d{2})-(\d+)$", gid)
    return f"{m.group(1)} 第{m.group(2)}試合" if m else gid


def next_id(date: str) -> str:
    n = [game_key(d)[1] for d in GAMES.glob(f"{date}-*") if game_key(d)[0] == date]
    return f"{date}-{max(n, default=0) + 1}"


def index():
    games = sorted((d for d in GAMES.iterdir() if (d / "stats.json").exists()), key=game_key)
    rows, my = [], []
    opp = Counter()
    days = defaultdict(lambda: {"n": 0, "win": 0, "rank": []})
    for d in reversed(games):
        s = json.loads((d / "stats.json").read_text())
        me_in = ME in s["players"]
        rk = s["rank"].index(ME) + 1 if me_in else "-"
        day = days[game_key(d)[0]]
        day["n"] += 1
        if me_in:
            day["win"] += s["winner"] == ME
            day["rank"].append(rk)
            my.append({"win": s["winner"] == ME, "vp": s["visible"][ME], "rank": rk,
                       "income": s["income_total"][ME], "dev": s["dev_bought"][ME]})
        for p in s["players"]:
            if p != ME:
                opp[p] += 1
        rows.append(f"| [{label(d.name)}](games/{d.name}/report.pdf) | {s['winner']} | {rk} | "
                    f"{s['visible'].get(ME, '-')} | {len(s['players'])} | {s['turns']} |")
    n = len(my)
    avg = lambda k: f"{sum(x[k] for x in my) / n:.1f}" if n else "-"
    wins = sum(x["win"] for x in my)
    day_rows = "\n".join(
        f"| {k} | {v['n']} | {v['win']} | {sum(v['rank']) / len(v['rank']):.1f} |" if v["rank"] else f"| {k} | {v['n']} | - | - |"
        for k, v in sorted(days.items(), reverse=True))
    regulars = "、".join(f"{p}（{c}回）" for p, c in opp.most_common(5) if c >= 2) or "まだなし"
    readme = f"""# 試合ログと分析

対戦ゲームの試合ログを保存し、試合ごとに分析レポート（PDF）を作っています。

## 通算成績（{ME}）

| 試合数 | 勝ち | 勝率 | 平均順位 | 平均得点 | 出目での平均獲得 | 発展カード平均購入 |
|---:|---:|---:|---:|---:|---:|---:|
| {n} | {wins} | {f"{wins / n:.0%}" if n else "-"} | {avg('rank')} | {avg('vp')} | {avg('income')} | {avg('dev')} |

よく一緒に遊ぶ相手：{regulars}

## 日ごとの成績

| 日付 | 試合数 | 勝ち | 平均順位 |
|---|---:|---:|---:|
{day_rows}

## 試合一覧

| 試合 | 勝者 | 自分の順位 | 自分の点 | 人数 | ターン |
|---|---|---:|---:|---:|---:|
{chr(10).join(rows)}

## 試合の追加

[Hex Log Saver](https://github.com/mksmkss/hex-log-saver) を入れておくと、試合が終わったときにログ（TXT）とリプレイ（JSON）が自動で保存されます。拡張の設定の「保存先のフォルダ」で、このリポジトリの `games/` を選んでおくと、拡張が `games/<日付>-<その日の何試合目>/` を作ってそこに保存します。取り込むときは次を実行します。

```sh
python3 report.py ingest --push
```

`games/` の中のまだ登録していない試合フォルダについて、レポートと README を作り、GitHub に push します（拡張が保存した元のファイルは Git に入れません）。同じログは二重に登録しません。ダウンロードフォルダなどに平らに保存したファイルを取り込むときは `python3 report.py ingest ~/Downloads/hex-log-saver --push` のようにフォルダを指定します（取り込んだファイルは `processed/` に移ります）。

ログを手でコピーした場合は `python3 report.py add --push` で、クリップボードから1試合を登録できます。過去の試合を後から登録するときは `--date 2026-12-07` で日付を指定します。講評を書くときは、その試合のフォルダに `notes.md` を置いて `python3 report.py build <試合ID>` を実行します。Claude に頼んだ詳しい分析は、その試合のフォルダの `analysis.md` と `analysis.pdf` に置きます（自動では作りません）。
"""
    (ROOT / "README.md").write_text(readme)


# ---------------------------------------------------------------- 追加・取り込み
def norm_log(t: str) -> str:
    return "\n".join(l.strip() for l in t.strip().splitlines())


def check_log(text: str, skip: Path | None = None):
    """登録できるログか確かめる。できないときは ValueError。"""
    if "rolled" not in text:
        raise ValueError("ログに見えません（rolled の行がない）。英語表示の試合ログが必要です。")
    for d in GAMES.glob("*/game.log"):
        if d.parent != skip and norm_log(d.read_text()) == norm_log(text):
            raise ValueError(f"同じログが既に {d.parent.name} にあります（二重登録を止めました）。")


def add_game(text: str, date: str | None = None, gid: str | None = None, replay: Path | None = None) -> str:
    """ログを1試合として登録し、レポートまで作る。登録できないときは ValueError。"""
    check_log(text)
    gid = gid or next_id(date or datetime.now().strftime("%Y-%m-%d"))
    gdir = GAMES / gid
    if gdir.exists():
        raise ValueError(f"{gid} は既にあります。--id で別の名前を付けてください。")
    gdir.mkdir(parents=True)
    (gdir / "game.log").write_text(text.strip() + "\n")
    if replay and replay.exists():
        shutil.copyfile(replay, gdir / "replay.json")
    build(gdir)
    return gid


def push(message: str):
    subprocess.run(["git", "-C", str(ROOT), "add", "games", "README.md"], check=True)
    if subprocess.run(["git", "-C", str(ROOT), "diff", "--cached", "--quiet"]).returncode == 0:
        return
    subprocess.run(["git", "-C", str(ROOT), "commit", "-m", message], check=True)
    subprocess.run(["git", "-C", str(ROOT), "push"], check=True)


def saved_logs(d: Path) -> list:
    """拡張が保存したログ。colonist- は拡張の以前の名前で保存した分"""
    return sorted([*d.glob("hex-*.txt"), *d.glob("colonist-*.txt")], key=lambda p: p.name.split("-", 1)[1])


def ingest_games(do_push: bool):
    """拡張が games/<日付>-<何試合目>/ に直接保存した試合を、そのフォルダのまま登録する。
    フォルダの中の hex-*.txt（以前の名前のファイルも可）をログ、同じ名前の .json をリプレイとして使う（元のファイルは残す）。"""
    added = []
    for d in sorted((d for d in GAMES.iterdir() if d.is_dir()), key=game_key):
        if (d / "game.log").exists() or not re.match(r"\d{4}-\d{2}-\d{2}-\d+$", d.name):
            continue
        txts = saved_logs(d)
        if not txts:
            continue
        txt = txts[-1]
        if time_since_modified(txt) < 5:
            continue  # まだ書き込み中
        try:
            text = txt.read_text()
            check_log(text, skip=d)
        except ValueError as e:
            print(f"取り込めませんでした: {d.name}: {e}")
            continue
        (d / "game.log").write_text(text.strip() + "\n")
        js = txt.with_suffix(".json")
        if js.exists():
            shutil.copyfile(js, d / "replay.json")
        build(d)
        added.append(d.name)
        print(f"取り込みました: {d.name}")
    if not added:
        print("新しい試合はありませんでした。")
        return
    index()
    if do_push:
        push("試合を追加: " + ", ".join(added))


def ingest(folder: Path, do_push: bool):
    """Hex Log Saver が保存した hex-YYYYMMDD-HHMMSS-<試合ID>.txt（と同名の .json）を取り込む。
    取り込んだファイル（登録できなかったものも）は folder/processed/ に移す。"""
    try:
        list(folder.iterdir())  # 読めないときに黙って「0件」にしないため、先に確かめる
    except PermissionError:
        sys.exit(f"{folder} を読めません（macOS のファイル保護）。")
    except FileNotFoundError:
        sys.exit(f"{folder} がありません。拡張の保存先を確かめてください。")
    done = folder / "processed"
    added = []
    for txt in saved_logs(folder):
        m = re.match(r"(?:hex|colonist)-(\d{4})(\d{2})(\d{2})-\d{6}-", txt.name)
        if not m:
            continue
        js = txt.with_suffix(".json")
        if any(folder.glob(txt.stem + "*.crdownload")) or time_since_modified(txt) < 5:
            continue  # まだ書き込み中
        try:
            gid = add_game(txt.read_text(), f"{m.group(1)}-{m.group(2)}-{m.group(3)}", replay=js)
            added.append(gid)
            print(f"取り込みました: {txt.name} → {gid}")
        except ValueError as e:
            print(f"取り込めませんでした: {txt.name}: {e}")
        done.mkdir(exist_ok=True)
        for f in (txt, js):
            if f.exists():
                shutil.move(str(f), done / f.name)
    if added:
        index()
        if do_push:
            push("試合を追加: " + ", ".join(added))


def time_since_modified(p: Path) -> float:
    return datetime.now().timestamp() - p.stat().st_mtime


# ---------------------------------------------------------------- 入口
def main():
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    a = sub.add_parser("add"); a.add_argument("file", nargs="?"); a.add_argument("--id"); a.add_argument("--date", help="試合の日付 YYYY-MM-DD（省略時は今日）"); a.add_argument("--push", action="store_true")
    a.add_argument("--replay", help="拡張が保存したリプレイの JSON")
    g = sub.add_parser("ingest", help="拡張の保存フォルダにある新しい試合をまとめて取り込む")
    g.add_argument("dir", nargs="?", help="拡張の保存フォルダ（省略時は games/ の中の新しい試合フォルダ）"); g.add_argument("--push", action="store_true")
    b = sub.add_parser("build"); b.add_argument("id")
    sub.add_parser("build-all")
    args = ap.parse_args()

    if args.cmd == "add":
        text = Path(args.file).read_text() if args.file else subprocess.run(["pbpaste"], capture_output=True, text=True).stdout
        try:
            gid = add_game(text, args.date, args.id, Path(args.replay) if args.replay else None)
        except ValueError as e:
            sys.exit(str(e))
        index()
        if args.push:
            push(f"試合を追加: {gid}")
        print(f"保存しました（{label(gid)}）: {GAMES / gid / 'report.pdf'}")
    elif args.cmd == "ingest":
        if args.dir:
            ingest(Path(args.dir).expanduser(), args.push)
        else:
            ingest_games(args.push)
    elif args.cmd == "build":
        build(GAMES / args.id); index()
    else:
        for d in sorted(GAMES.iterdir()):
            if (d / "game.log").exists():
                build(d)
        index()


if __name__ == "__main__":
    main()
