"""colonist.io のリプレイ（拡張が保存した JSON）から、盤面・初期配置・運と配置・得点の内訳を出す。

座標の決まり（盤面とスクリーンショットの照合、および初期配置の道が直前の開拓地に接することで確認）:
  マス (x, y) は「尖った頂点が上」の六角形の axial 座標。中心 = (√3·(x + y/2), 1.5·y)
  角 (x, y, z): z=0 はマス (x, y) の上の頂点、z=1 は下の頂点
  辺 (x, y, z): z=0 は左上の辺、z=1 は左の辺、z=2 は左下の辺
"""
import json
import math
from collections import defaultdict
from pathlib import Path

S3 = math.sqrt(3)
TILE = {0: "Desert", 1: "Lumber", 2: "Brick", 3: "Wool", 4: "Grain", 5: "Ore"}
CARD = {1: "Lumber", 2: "Brick", 3: "Wool", 4: "Grain", 5: "Ore"}
PORT = {1: None, 2: "Lumber", 3: "Brick", 4: "Wool", 5: "Grain", 6: "Ore"}  # None は 3:1
DEV = {11: "騎士", 12: "得点", 13: "独占", 14: "街道建設", 15: "収穫"}
# 勝利点の種類（endGameState.players[].victoryPoints のキー）: 個数と1個あたりの点
VP_KIND = {"0": ("開拓地", 1), "1": ("都市", 2), "2": ("得点カード", 1), "3": ("最大騎士力", 2), "4": ("最長交易路", 2)}
# colonist.io のプレイヤー色（1 赤・2 青・3 橙・4 緑）。5 以降は予備
COLOR = {1: "#d8423a", 2: "#2f6fde", 3: "#ee8a1f", 4: "#2aa84a", 5: "#7b4fc4", 6: "#6b4a2b"}
TILE_FILL = {"Desert": "#e8d9a8", "Lumber": "#3f7d3a", "Brick": "#c4613a", "Wool": "#a6d36b", "Grain": "#efc84a", "Ore": "#9aa0a8"}
RES_JA = {"Lumber": "木", "Brick": "レンガ", "Wool": "羊", "Grain": "麦", "Ore": "鉄", "Desert": "砂漠"}
V = {"T": (0, -1), "UR": (S3 / 2, -0.5), "LR": (S3 / 2, 0.5), "B": (0, 1), "LL": (-S3 / 2, 0.5), "UL": (-S3 / 2, -0.5)}
EDGE_Z = {0: ("UL", "T"), 1: ("LL", "UL"), 2: ("B", "LL")}


def pips(n):
    return 0 if not n or n == 7 else 6 - abs(7 - n)


def hex_center(x, y):
    return S3 * (x + y / 2), 1.5 * y


def _pt(p):
    return round(p[0], 3), round(p[1], 3)


class Replay:
    def __init__(self, path: Path):
        d = json.loads(Path(path).read_text())["data"]
        self.raw = d
        eh = d["eventHistory"]
        m = eh["initialState"]["mapState"]
        self.names = {p["selectedColor"]: p["username"] for p in d["playerUserStates"]}
        self.order = d["playOrder"]
        self.me_color = d.get("playerPerspective")

        # 盤面
        self.hexes = {}
        for k, h in m["tileHexStates"].items():
            cx, cy = hex_center(h["x"], h["y"])
            self.hexes[int(k)] = {"res": TILE[h["type"]], "num": h.get("diceNumber") or 0, "c": (cx, cy)}
        self.corners = {}
        for k, c in m["tileCornerStates"].items():
            cx, cy = hex_center(c["x"], c["y"])
            self.corners[int(k)] = _pt((cx, cy - 1 if c["z"] == 0 else cy + 1))
        self.edges = {}
        for k, e in m["tileEdgeStates"].items():
            self.edges[int(k)] = self._edge_pts(e)
        self.ports = []
        for p in m["portEdgeStates"].values():
            self.ports.append({"res": PORT.get(p["type"]), "pts": self._edge_pts(p)})
        # 角に接するマス
        self.corner_hexes = {
            k: [i for i, h in self.hexes.items() if math.dist(h["c"], pt) < 1.01] for k, pt in self.corners.items()
        }
        # 角に付いている港
        self.corner_port = {}
        for p in self.ports:
            for k, pt in self.corners.items():
                if any(math.dist(pt, q) < 0.01 for q in p["pts"]):
                    self.corner_port[k] = p["res"] or "3:1"

        self._walk(eh)
        self.end = eh.get("endGameState") or {}

    def _edge_pts(self, e):
        cx, cy = hex_center(e["x"], e["y"])
        a, b = EDGE_Z[e["z"]]
        return tuple(sorted([_pt((cx + V[a][0], cy + V[a][1])), _pt((cx + V[b][0], cy + V[b][1]))]))

    # ------------------------------------------------------------ 試合の再生
    def _walk(self, eh):
        corners, edges = {}, {}
        robber = (eh["initialState"].get("mechanicRobberState") or {}).get("locationTileIndex")
        self.robber_start = robber
        self.builds = []  # (種類, 色, 角/辺, 何番目のサイコロの前か)
        self.rolls = []  # (色, 出目)
        self.expected = defaultdict(float)  # 出目の平均どおりならもらえた枚数
        self.blocked_exp = defaultdict(float)  # 盗賊に止められた分（期待値）
        self.income = defaultdict(lambda: defaultdict(int))  # 実際に出目でもらった枚数（資源別）
        self.dev_used = defaultdict(list)
        self.dev_seen = defaultdict(set)
        for ev in eh["events"]:
            sc = ev.get("stateChange") or {}
            ms = sc.get("mapState") or {}
            for k, v in (ms.get("tileCornerStates") or {}).items():
                if not v:
                    continue
                k = int(k)
                prev = corners.get(k, {}).get("buildingType")
                corners.setdefault(k, {}).update(v)
                bt = corners[k].get("buildingType")
                if bt != prev and corners[k].get("owner"):
                    self.builds.append(("settlement" if bt == 1 else "city", corners[k]["owner"], k, len(self.rolls)))
            for k, v in (ms.get("tileEdgeStates") or {}).items():
                if v and v.get("owner") and int(k) not in edges:
                    edges[int(k)] = v["owner"]
                    self.builds.append(("road", v["owner"], int(k), len(self.rolls)))
            rs = sc.get("mechanicRobberState") or {}
            if "locationTileIndex" in rs:
                robber = rs["locationTileIndex"]
            for g in (sc.get("gameLogState") or {}).values():
                t = (g or {}).get("text") or {}
                if t.get("type") == 10:  # サイコロ
                    self._count_expected(corners, robber)
                    self.rolls.append((t.get("playerColor"), t["firstDice"] + t["secondDice"]))
                elif t.get("type") == 47 and t.get("distributionType") == 1:  # 出目で資源をもらった
                    for c in t.get("cardsToBroadcast") or []:
                        if c in CARD:
                            self.income[t["playerColor"]][CARD[c]] += 1
            md = sc.get("mechanicDevelopmentCardsState") or {}
            for p, v in (md.get("players") or {}).items():
                if not v:
                    continue
                if v.get("developmentCardsUsed") is not None:
                    self.dev_used[int(p)] = list(v["developmentCardsUsed"])
                for c in ((v.get("developmentCards") or {}).get("cards") or []):
                    if c in DEV:
                        self.dev_seen[int(p)].add(c)
        self.final_corners = corners
        self.final_edges = edges
        self.robber = robber

    def _count_expected(self, corners, robber):
        for k, c in corners.items():
            if not c.get("owner"):
                continue
            mult = 2 if c.get("buildingType") == 2 else 1
            for h in self.corner_hexes[k]:
                e = pips(self.hexes[h]["num"]) / 36 * mult
                if h == robber:
                    self.blocked_exp[c["owner"]] += e
                else:
                    self.expected[c["owner"]] += e

    # ------------------------------------------------------------ 集計
    def initial(self):
        """初期配置（各プレイヤー最初の2つの開拓地と道）を、置いた順に返す。"""
        out, seen = [], defaultdict(int)
        for kind, col, k, _ in self.builds:
            if kind == "settlement" and seen[col] < 2:
                seen[col] += 1
                out.append({"color": col, "corner": k})
            elif kind == "road" and out and out[-1]["color"] == col and "road" not in out[-1]:
                out[-1]["road"] = k
            if len(out) == 2 * len(self.names) and "road" in out[-1]:
                break
        return out

    def corner_info(self, k):
        hs = [self.hexes[h] for h in self.corner_hexes[k] if self.hexes[h]["res"] != "Desert"]
        return {
            "tiles": [f"{RES_JA[h['res']]}{h['num']}" for h in sorted(hs, key=lambda h: -pips(h["num"]))],
            "pips": sum(pips(h["num"]) for h in hs),
            "res": {h["res"] for h in hs},
            "port": self.corner_port.get(k),
        }

    def summary(self) -> dict:
        init = self.initial()
        players = [c for c in self.order if c in self.names]
        placement = {}
        for col in players:
            mine = [i for i in init if i["color"] == col]
            infos = [self.corner_info(i["corner"]) for i in mine]
            res = set().union(*(i["res"] for i in infos)) if infos else set()
            placement[col] = {
                "settlements": [{"order": init.index(i) + 1, **{k: v for k, v in inf.items() if k != "res"}}
                                for i, inf in zip(mine, infos)],
                "pips": sum(i["pips"] for i in infos),
                "missing": [RES_JA[r] for r in ("Lumber", "Brick", "Wool", "Grain", "Ore") if r not in res],
            }
        vp = {}
        for p in (self.end.get("players") or {}).values():
            items = {VP_KIND[k][0]: n for k, n in p.get("victoryPoints", {}).items() if k in VP_KIND and n}
            total = sum(VP_KIND[k][1] * n for k, n in p.get("victoryPoints", {}).items() if k in VP_KIND)
            vp[p["color"]] = {"items": items, "total": total, "rank": p.get("rank"), "win": p.get("winningPlayer")}
        rstats = self.end.get("resourceStats") or {}
        astats = self.end.get("activityStats") or {}
        luck = {}
        for col in players:
            actual = sum(self.income[col].values())
            luck[col] = {
                "expected": round(self.expected[col], 1),
                "actual": actual,
                "diff": round(actual - self.expected[col], 1),
                "blocked": round(self.blocked_exp[col], 1),
            }
        dev = {}
        for col in players:
            a = astats.get(str(col), {})
            dev[col] = {
                "bought": a.get("devCardsBought", 0),
                "used": [DEV.get(c, str(c)) for c in self.dev_used.get(col, [])],
                "held_known": [DEV[c] for c in sorted(self.dev_seen.get(col, set()))] if col == self.me_color else [],
            }
        all_dev = [DEV.get(c, str(c)) for c in self.end.get("developmentCardStats") or []]
        return {
            "names": {str(c): self.names[c] for c in players},
            "order": [str(c) for c in players],
            "me": str(self.me_color) if self.me_color else None,
            "turns_total": self.end.get("totalTurnCount"),
            "duration_min": round((self.end.get("gameDurationInMS") or 0) / 60000),
            "rolls": len(self.rolls),
            "placement": {str(c): v for c, v in placement.items()},
            "vp": {str(c): v for c, v in vp.items()},
            "luck": {str(c): v for c, v in luck.items()},
            "income_by_res": {str(c): dict(self.income[c]) for c in players},
            "resource_stats": {k: v for k, v in rstats.items()},
            "activity": {k: v for k, v in astats.items()},
            "dev": {str(c): v for c, v in dev.items()},
            "dev_all": all_dev,
        }

    # ------------------------------------------------------------ 盤面の図（SVG）
    def board_svg(self, mode: str = "initial") -> str:
        """mode='initial' は初期配置だけ（置いた順の番号つき）、'final' は終了時の盤面。"""
        R = 46  # 六角形の半径（px）
        pts = [h["c"] for h in self.hexes.values()]
        minx = min(p[0] for p in pts) - 2.2
        maxx = max(p[0] for p in pts) + 2.2
        miny = min(p[1] for p in pts) - 2.2
        maxy = max(p[1] for p in pts) + 2.2
        W, H = (maxx - minx) * R, (maxy - miny) * R
        X = lambda p: ((p[0] - minx) * R, (p[1] - miny) * R)
        o = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W:.0f} {H:.0f}" width="100%" '
             f'font-family="Hiragino Sans, sans-serif">',
             f'<rect width="{W:.0f}" height="{H:.0f}" rx="12" fill="#2b6cb0"/>']
        cx0 = sum(p[0] for p in pts) / len(pts)
        cy0 = sum(p[1] for p in pts) / len(pts)

        # 港（マスより先に描いて、桟橋がマスの下に入るようにする）
        for p in self.ports:
            (ax, ay), (bx, by) = p["pts"]
            mx, my = (ax + bx) / 2, (ay + by) / 2
            dx, dy = mx - cx0, my - cy0
            n = math.hypot(dx, dy)
            px, py = mx + dx / n * 0.75, my + dy / n * 0.75
            for q in p["pts"]:
                o.append(f'<line x1="{X((px, py))[0]:.1f}" y1="{X((px, py))[1]:.1f}" x2="{X(q)[0]:.1f}" y2="{X(q)[1]:.1f}" '
                         f'stroke="#8b5a2b" stroke-width="5"/>')
            fill = TILE_FILL[p["res"]] if p["res"] else "#ffffff"
            label = f"{RES_JA[p['res']]} 2:1" if p["res"] else "3:1"
            x, y = X((px, py))
            o.append(f'<circle cx="{x:.1f}" cy="{y:.1f}" r="19" fill="{fill}" stroke="#333" stroke-width="1.5"/>'
                     f'<text x="{x:.1f}" y="{y + 4:.1f}" text-anchor="middle" font-size="10.5" font-weight="700" '
                     f'fill="#222">{label}</text>')

        # マスと数字
        for i, h in self.hexes.items():
            c = h["c"]
            poly = " ".join(f"{X((c[0] + v[0], c[1] + v[1]))[0]:.1f},{X((c[0] + v[0], c[1] + v[1]))[1]:.1f}"
                            for v in V.values())
            o.append(f'<polygon points="{poly}" fill="{TILE_FILL[h["res"]]}" stroke="#f5e6c4" stroke-width="3"/>')
            x, y = X(c)
            if h["res"] == "Desert":
                o.append(f'<text x="{x:.1f}" y="{y + 5:.1f}" text-anchor="middle" font-size="13" fill="#7a6a3a">砂漠</text>')
            else:
                o.append(f'<text x="{x:.1f}" y="{y - 22:.1f}" text-anchor="middle" font-size="11" font-weight="600" '
                         f'fill="#fff" stroke="#0005" stroke-width="2.5" paint-order="stroke">{RES_JA[h["res"]]}</text>')
            if h["num"]:
                hot = h["num"] in (6, 8)
                o.append(f'<circle cx="{x:.1f}" cy="{y:.1f}" r="16" fill="#fbf5e6" stroke="#333" stroke-width="1"/>'
                         f'<text x="{x:.1f}" y="{y + 4:.1f}" text-anchor="middle" font-size="15" font-weight="700" '
                         f'fill="{"#c0392b" if hot else "#222"}">{h["num"]}</text>')
                k = pips(h["num"])
                for j in range(k):
                    o.append(f'<circle cx="{x + (j - (k - 1) / 2) * 4:.1f}" cy="{y + 10:.1f}" r="1.4" '
                             f'fill="{"#c0392b" if hot else "#222"}"/>')

        # 盗賊
        rob = self.robber_start if mode == "initial" else self.robber
        if rob is not None and rob in self.hexes:
            x, y = X(self.hexes[rob]["c"])
            o.append(f'<circle cx="{x + 22:.1f}" cy="{y - 18:.1f}" r="9" fill="#222" stroke="#fff" stroke-width="1.5"/>'
                     f'<text x="{x + 22:.1f}" y="{y - 14.5:.1f}" text-anchor="middle" font-size="9" fill="#fff">盗</text>')

        # 道と建物
        if mode == "initial":
            init = self.initial()
            roads = [(i["road"], i["color"]) for i in init if "road" in i]
            towns = [(i["corner"], i["color"], 1, n + 1) for n, i in enumerate(init)]
        else:
            roads = list(self.final_edges.items())
            towns = [(k, c["owner"], c.get("buildingType", 1), None) for k, c in self.final_corners.items() if c.get("owner")]
        for k, col in roads:
            a, b = self.edges[k]
            (x1, y1), (x2, y2) = X(a), X(b)
            sx, sy = (x2 - x1) * 0.14, (y2 - y1) * 0.14
            o.append(f'<line x1="{x1 + sx:.1f}" y1="{y1 + sy:.1f}" x2="{x2 - sx:.1f}" y2="{y2 - sy:.1f}" stroke="#222" '
                     f'stroke-width="9" stroke-linecap="round"/>'
                     f'<line x1="{x1 + sx:.1f}" y1="{y1 + sy:.1f}" x2="{x2 - sx:.1f}" y2="{y2 - sy:.1f}" '
                     f'stroke="{COLOR.get(col, "#999")}" stroke-width="6" stroke-linecap="round"/>')
        for k, col, bt, num in towns:
            x, y = X(self.corners[k])
            fill = COLOR.get(col, "#999")
            if bt == 2:  # 都市
                o.append(f'<path d="M{x - 16:.1f},{y + 10:.1f} V{y - 4:.1f} L{x - 8:.1f},{y - 14:.1f} L{x:.1f},{y - 4:.1f} '
                         f'H{x + 16:.1f} V{y + 10:.1f} Z" fill="{fill}" stroke="#fff" stroke-width="2.2"/>'
                         f'<rect x="{x - 11:.1f}" y="{y + 1:.1f}" width="5" height="9" fill="#fff" opacity=".85"/>')
            else:  # 開拓地
                o.append(f'<path d="M{x - 9:.1f},{y + 8:.1f} V{y - 2:.1f} L{x:.1f},{y - 11:.1f} L{x + 9:.1f},{y - 2:.1f} '
                         f'V{y + 8:.1f} Z" fill="{fill}" stroke="#fff" stroke-width="2"/>')
            if num:
                o.append(f'<circle cx="{x + 11:.1f}" cy="{y - 11:.1f}" r="8" fill="#fff" stroke="#222" stroke-width="1.2"/>'
                         f'<text x="{x + 11:.1f}" y="{y - 7.6:.1f}" text-anchor="middle" font-size="10" font-weight="700" '
                         f'fill="#222">{num}</text>')

        # 凡例（色とプレイヤー名）
        ly = H - 10
        lx = 12
        for col in self.order:
            if col not in self.names:
                continue
            name = self.names[col]
            o.append(f'<rect x="{lx}" y="{ly - 10}" width="12" height="12" rx="2" fill="{COLOR.get(col, "#999")}" stroke="#fff"/>'
                     f'<text x="{lx + 16}" y="{ly}" font-size="11" fill="#fff">{name}</text>')
            lx += 24 + 7 * len(name)
        o.append("</svg>")
        return "\n".join(o)
