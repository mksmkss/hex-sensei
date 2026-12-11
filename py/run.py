"""アプリから report.py を呼ぶ橋渡し。report.py / replay.py は hex-analysis のものを書き換えずに使う。"""
import json
import types
from pathlib import Path

import report

# アプリ内では PDF（Mac の Chrome 呼び出し）を作らず、report.html を画面に出す
report.subprocess = types.SimpleNamespace(run=lambda *a, **k: None)
report.plt.rcParams["font.family"] = "sans-serif"


def analyze(game_dir: str, me: str) -> None:
    report.ME = me
    try:
        report.build(Path(game_dir))
    except SystemExit as e:  # report.py は読めないログで終了するので、アプリでは普通のエラーにする
        raise ValueError(str(e))
