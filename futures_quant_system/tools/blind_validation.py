#!/usr/bin/env python3
"""用锁定参数对其他合约和更长样本做 1 跳、2 跳回测，不根据结果改参数。"""

import argparse
import sys
from dataclasses import dataclass
from pathlib import Path

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from config.contracts import ContractSpec
from engine.backtester import BacktestResult, FuturesBacktester, load_bars_from_csv
from strategies.base import Bar
from tools.fetch_akshare_data import DATA_DIR
from tools.fetch_market_data import RB_CHAIN, STITCH_NAME, fetch_symbol, output_path, stitch_bars, write_bars
from tools.locked_v2 import CAPITAL, locked_risk, locked_strategy, spec_for_symbol

# 同一品种只把一条序列放进合计资金曲线，避免连续合约和月份合约重复计算。
ROWS = (
    ("RB0", "rb0_60m.csv", False),
    ("RB主力拼接", STITCH_NAME, True),
    ("FG2705", "fg2705_60m.csv", False),
    ("FG0", "fg0_60m.csv", True),
    ("SA2705", "sa2705_60m.csv", False),
    ("SA0", "sa0_60m.csv", True),
)


@dataclass(frozen=True)
class BlindRow:
    name: str
    start: str
    end: str
    trades: int
    trades_two: int
    win_rate: float
    net_one: float
    net_two: float
    drawdown: float
    profit_factor: float
    include_in_portfolio: bool
    curve: tuple[tuple[str, float], ...]
    curve_two: tuple[tuple[str, float], ...]


def run_locked(bars: list[Bar], spec: ContractSpec, slippage_ticks: int) -> BacktestResult:
    return FuturesBacktester(spec, locked_strategy(), locked_risk(slippage_ticks), CAPITAL).run(bars)


def evaluate(name: str, bars: list[Bar], spec: ContractSpec, include: bool) -> BlindRow:
    one = run_locked(bars, spec, 1)
    two = run_locked(bars, spec, 2)
    if len(one.equity_curve) != len(bars) or len(two.equity_curve) != len(bars):
        raise RuntimeError(f"{name} 的资金曲线长度与 K 线不一致")
    return BlindRow(
        name=name,
        start=bars[0].date,
        end=bars[-1].date,
        trades=one.trade_count,
        trades_two=two.trade_count,
        win_rate=one.win_rate_pct,
        net_one=one.net_pnl,
        net_two=two.net_pnl,
        drawdown=one.max_drawdown_pct,
        profit_factor=one.profit_factor,
        include_in_portfolio=include,
        curve=tuple((bar.date, equity) for bar, equity in zip(bars, one.equity_curve)),
        curve_two=tuple((bar.date, equity) for bar, equity in zip(bars, two.equity_curve)),
    )


def combine_curves(curves: list[tuple[tuple[str, float], ...]], initial: float = CAPITAL) -> tuple[list[tuple[str, float]], float, str]:
    """每条曲线是独立的 3 万元账户。某时点没有新 K 线时沿用上一次权益。"""
    if not curves:
        return [], 0.0, ""
    indexed = [dict(curve) for curve in curves]
    stamps = sorted({stamp for curve in indexed for stamp in curve})
    last = [initial] * len(curves)
    combined: list[tuple[str, float]] = []
    peak = initial * len(curves)
    worst = 0.0
    worst_at = stamps[0]
    for stamp in stamps:
        for pos, series in enumerate(indexed):
            if stamp in series:
                last[pos] = series[stamp]
        equity = sum(last)
        combined.append((stamp, equity))
        peak = max(peak, equity)
        drawdown = (peak - equity) / peak * 100.0 if peak else 0.0
        if drawdown >= worst:
            worst = drawdown
            worst_at = stamp
    return combined, worst, worst_at


def format_table(rows: list[BlindRow]) -> str:
    header = "| 品种 | 时间区间 | 总笔数 | 胜率 | 1跳净收益 | 2跳净收益 | 最大回撤 | 利润因子 |"
    rule = "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |"
    lines = [header, rule]
    for row in rows:
        count = str(row.trades) if row.trades == row.trades_two else f"{row.trades}（2跳 {row.trades_two}）"
        lines.append(
            f"| {row.name} | {row.start} 至 {row.end} | {count} | {row.win_rate:.1f}% | "
            f"{row.net_one:,.0f} | {row.net_two:,.0f} | {row.drawdown:.2f}% | {row.profit_factor:.2f} |"
        )
    return "\n".join(lines)


def portfolio_line(slippage: str, curves: list[tuple[tuple[str, float], ...]], trades: int) -> str:
    combined, drawdown, when = combine_curves(curves)
    if not combined:
        return "没有可汇总的跨品种曲线。"
    start = CAPITAL * len(curves)
    end = combined[-1][1]
    return f"{slippage}总成交 {trades} 笔，期末 {end:,.0f} 元，净收益 {end - start:,.0f} 元，最大回撤 {drawdown:.2f}%（{when}）。"


def portfolio_text(rows: list[BlindRow]) -> str:
    selected = [row for row in rows if row.include_in_portfolio]
    if not selected:
        return "没有可汇总的跨品种曲线。"
    names = "、".join(row.name for row in selected)
    one = portfolio_line("1 跳", [row.curve for row in selected], sum(row.trades for row in selected))
    two = portfolio_line("2 跳", [row.curve_two for row in selected], sum(row.trades_two for row in selected))
    return (
        f"跨品种合计使用 {names}。这些是互不重复的独立 3 万元账户，合计起始 {CAPITAL * len(selected):,.0f} 元。\n"
        f"{one}\n{two}\n月份合约已在表中单列，不重复计入。"
    )


def ensure_data(folder: Path, refresh: bool) -> None:
    try:
        import akshare as ak
    except ImportError as exc:
        raise SystemExit("请先运行 python -m pip install -r requirements.txt") from exc
    from datetime import datetime
    from tools.fetch_akshare_data import BEIJING

    cutoff = datetime.now(BEIJING)
    for symbol, filename, _ in ROWS:
        if symbol == "RB主力拼接":
            continue
        target = folder / filename
        fallback = folder / filename.replace("_60m.csv", "_1h.csv")
        if target.exists() and not refresh:
            continue
        if fallback.exists() and not refresh and not target.exists():
            target.write_bytes(fallback.read_bytes())
            continue
        fetch_symbol(ak, symbol, cutoff, folder)
    stitch_path = folder / STITCH_NAME
    if refresh or not stitch_path.exists():
        from engine.backtester import load_bars_from_csv

        cache = folder / "stitch_cache"
        loaded = []
        for symbol in RB_CHAIN:
            path = output_path(cache, symbol)
            if refresh or not path.exists():
                try:
                    fetch_symbol(ak, symbol, cutoff, cache)
                except Exception as exc:
                    print(f"跳过 {symbol}：{exc}")
                    continue
            if path.exists():
                loaded.append((symbol, load_bars_from_csv(path)))
        bars, rolls = stitch_bars(loaded)
        if len(bars) < 30:
            raise SystemExit("拼接结果不足 30 根，未覆盖已有文件")
        write_bars(bars, stitch_path)
        print(f"RB主力拼接: {bars[0].date} 至 {bars[-1].date}，{len(bars)} 根，切换 {len(rolls)} 次")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data-dir", type=Path, default=DATA_DIR)
    parser.add_argument("--refresh", action="store_true")
    parser.add_argument("--no-fetch", action="store_true")
    args = parser.parse_args()
    if not args.no_fetch:
        ensure_data(args.data_dir, args.refresh)
    rows = []
    for name, filename, include in ROWS:
        path = args.data_dir / filename
        if not path.exists():
            print(f"缺少 {path.name}，跳过 {name}")
            continue
        bars = load_bars_from_csv(path)
        rows.append(evaluate(name, bars, spec_for_symbol(name if name != "RB主力拼接" else "RB0"), include))
    print("参数锁定且未重新优化: 止损 1.8×ATR，RSI 55，跟踪门槛 1.2R，固定 1 手，单笔上限 500 元，本金 30000 元")
    print("胜率、最大回撤和利润因子来自 1 跳；2 跳净收益单独列出。")
    print(format_table(rows))
    print(portfolio_text(rows))
    print(f"表内全部序列 1 跳成交合计 {sum(row.trades for row in rows)} 笔（含同一品种的重复样本，不能当成组合笔数）。")


if __name__ == "__main__":
    main()
