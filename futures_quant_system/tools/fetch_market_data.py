#!/usr/bin/env python3
"""下载 60 分钟行情。新浪主力连续只有约 1000 根，螺纹的两年样本另按成交量拼接月份合约。"""

import argparse
import sys
from datetime import date, datetime, time, timedelta
from pathlib import Path

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from strategies.base import Bar
from strategies.rally_short import bar_session_date
from tools.fetch_akshare_data import BEIJING, DATA_DIR, fetch_csv
from tools.locked_v2 import product_of

OFFICIAL_SYMBOLS = ("RB0", "FG0", "SA0", "FG2705", "SA2705")
RB_CHAIN = ("RB2505", "RB2510", "RB2601", "RB2605", "RB2610", "RB2701", "RB2705")
STITCH_NAME = "rb_main_60m.csv"


def output_path(folder: Path, symbol: str) -> Path:
    return folder / f"{symbol.lower()}_60m.csv"


def fetch_symbol(ak, symbol: str, cutoff: datetime, folder: Path) -> Path:
    fetch_csv(ak, symbol, "1h", cutoff, folder)
    source = folder / f"{symbol.lower()}_1h.csv"
    target = output_path(folder, symbol)
    if source != target:
        target.write_bytes(source.read_bytes())
    return target


def select_active(available: list[str], previous_volume: dict[str, float]) -> str:
    """用上一交易日的成交量选择合约。同一天的量只用于下一天，避免用到尚未走完的交易日。"""
    ranked = [name for name in available if name in previous_volume]
    if not ranked:
        return available[0]
    return max(ranked, key=lambda name: (previous_volume[name], available.index(name)))


def select_forward(active: str, available: list[str], previous_volume: dict[str, float], order: list[str]) -> str:
    """主力只向更远的月份切换。上一交易日更远月份的成交量更大时才换，不因旧月份放量而切回。"""
    if active not in order:
        return select_active(available, previous_volume)
    position = order.index(active)
    if active in available and not any(previous_volume.get(name, -1) > previous_volume.get(active, 0) for name in available if order.index(name) > position):
        return active
    later = [name for name in available if order.index(name) > position]
    pool = later or [name for name in available if order.index(name) >= position] or available
    return select_active(pool, previous_volume)


def stitch_bars(series: list[tuple[str, list[Bar]]], keep_days: int = 730) -> tuple[list[Bar], list[tuple[date, str]]]:
    if not series:
        raise ValueError("没有可拼接的月份合约")
    by_session: dict[str, dict[date, list[Bar]]] = {}
    volumes: dict[str, dict[date, float]] = {}
    sessions: set[date] = set()
    for name, bars in series:
        grouped: dict[date, list[Bar]] = {}
        volume: dict[date, float] = {}
        for bar in bars:
            key = bar_session_date(bar.date)
            grouped.setdefault(key, []).append(bar)
            volume[key] = volume.get(key, 0.0) + bar.volume
            sessions.add(key)
        by_session[name] = grouped
        volumes[name] = volume
    order = [name for name, _ in series]
    chosen: list[Bar] = []
    rolls: list[tuple[date, str]] = []
    used: dict[date, str] = {}
    previous: dict[str, float] = {}
    active = ""
    for session in sorted(sessions):
        available = [name for name in order if session in by_session[name]]
        if not available:
            continue
        pick = available[0] if not active else select_forward(active, available, previous, order)
        if pick != active:
            rolls.append((session, pick))
            active = pick
        used[session] = pick
        chosen.extend(by_session[pick][session])
        previous = {name: volumes[name][session] for name in order if session in volumes[name]}
    if len(chosen) < 30:
        return chosen, rolls
    end = datetime.fromisoformat(chosen[-1].date)
    start = end - timedelta(days=keep_days)
    trimmed = [bar for bar in chosen if datetime.fromisoformat(bar.date) >= start]
    if len(trimmed) >= 30:
        chosen = trimmed
        first = bar_session_date(chosen[0].date)
        rolls = [item for item in rolls if item[0] >= first]
        if not rolls or rolls[0][0] != first:
            rolls.insert(0, (first, used[first]))
    return chosen, rolls


def load_chain(ak, symbols: tuple[str, ...], cutoff: datetime, folder: Path) -> list[tuple[str, list[Bar]]]:
    from engine.backtester import load_bars_from_csv

    loaded = []
    for symbol in symbols:
        product_of(symbol)
        try:
            path = fetch_symbol(ak, symbol, cutoff, folder)
            loaded.append((symbol, load_bars_from_csv(path)))
        except Exception as exc:
            print(f"跳过 {symbol}：{exc}")
    return loaded


def write_bars(bars: list[Bar], target: Path) -> None:
    import csv
    from tempfile import TemporaryDirectory

    target.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=target.parent) as temp_dir:
        tmp = Path(temp_dir) / target.name
        with tmp.open("w", encoding="utf-8", newline="") as handle:
            writer = csv.writer(handle)
            writer.writerow(["date", "open", "high", "low", "close", "volume"])
            for bar in bars:
                writer.writerow([bar.date, bar.open, bar.high, bar.low, bar.close, int(bar.volume)])
        tmp.replace(target)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--symbol", nargs="*", default=list(OFFICIAL_SYMBOLS))
    parser.add_argument("--stitch-rb", action="store_true", help="额外拼接近两年螺纹月份合约")
    parser.add_argument("--through", type=date.fromisoformat)
    parser.add_argument("--output-dir", type=Path, default=DATA_DIR)
    args = parser.parse_args()
    try:
        import akshare as ak
    except ImportError as exc:
        raise SystemExit("请先运行 python -m pip install -r requirements.txt") from exc
    cutoff = datetime.now(BEIJING)
    if args.through:
        cutoff = min(cutoff, datetime.combine(args.through, time(15), BEIJING))
    print(f"AkShare {ak.__version__} / 新浪 60 分钟，截止北京时间 {cutoff:%Y-%m-%d %H:%M:%S}")
    for symbol in args.symbol:
        try:
            fetch_symbol(ak, symbol.upper(), cutoff, args.output_dir)
        except Exception as exc:
            print(f"{symbol} 下载失败：{exc}")
    if args.stitch_rb:
        loaded = load_chain(ak, RB_CHAIN, cutoff, args.output_dir / "stitch_cache")
        bars, rolls = stitch_bars(loaded)
        if len(bars) < 30:
            raise SystemExit("拼接结果不足 30 根，未覆盖已有文件")
        target = args.output_dir / STITCH_NAME
        write_bars(bars, target)
        print(f"RB主力拼接: {len(bars)} 根，{bars[0].date} 至 {bars[-1].date}，切换 {len(rolls)} 次 -> {target}")
        print("拼接只向更远月份切换，依据是上一交易日成交量，价格不复权。")
        for session, name in rolls:
            print(f"- {session.isoformat()} 起使用 {name}")


if __name__ == "__main__":
    main()
