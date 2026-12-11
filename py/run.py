"""アプリから catan.py を呼ぶ橋渡し。catan.py / replay.py は catan-analysis のものを書き換えずに使う。"""
import json
import types
from pathlib import Path

import catan

# アプリ内では PDF（Mac の Chrome 呼び出し）を作らず、report.html を画面に出す
catan.subprocess = types.SimpleNamespace(run=lambda *a, **k: None)
catan.plt.rcParams["font.family"] = "sans-serif"


def analyze(game_dir: str, me: str) -> None:
    catan.ME = me
    try:
        catan.build(Path(game_dir))
    except SystemExit as e:  # catan.py は読めないログで終了するので、アプリでは普通のエラーにする
        raise ValueError(str(e))
