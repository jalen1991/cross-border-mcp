#!/usr/bin/env python3
"""在 RB2705 小时线上做样本内参数筛选，并锁定参数检验样本外与 2 跳滑点。"""

import argparse
import sys
from dataclasses import dataclass
from pathlib import Path

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from config.contracts import get_contract
from core.risk_manager import RiskConfig
from engine.backtester import BacktestResult, FuturesBacktester, load_bars_from_csv
from strategies.base import Bar
from strategies.rally_short import RallyShortParams, RallyShortStrategy

ROOT = Path(__file__).resolve().parents[1]
STOPS = (1.6, 1.8, 2.0, 2.2, 2.4, 2.6)
RSI_LEVELS = tuple(range(55, 69))
TRAILS = (1.0, 1.1, 1.2, 1.3, 1.4, 1.5)
OOS_MONTHS = ("2026-10", "2026-11", "2026-12")


@dataclass(frozen=True)
class SearchParams:
    stop_atr_mult: float
    rsi_threshold: float
    trailing_trigger_r: float


def month_of(bar: Bar) -> str:
    return bar.date[:7]


def resolve_csv(path: Path | None = None) -> Path:
    if path is not None:
        return path
    for name in ("rb2705_60m.csv", "rb2705_1h.csv"):
        candidate = ROOT / "data" / name
        if candidate.exists():
            return candidate
    raise FileNotFoundError("缺少 data/rb2705_60m.csv（也未找到 data/rb2705_1h.csv）")


def window_bounds(bars: list[Bar]) -> tuple[int, int]:
    """返回样本外起点和 2026-12 之后的终点。样本内为起点之前的全部 K 线。"""
    oos_start = next((i for i, bar in enumerate(bars) if month_of(bar) >= "2026-10"), len(bars))
    oos_end = next((i for i, bar in enumerate(bars) if month_of(bar) > "2026-12"), len(bars))
    if oos_start == 0 or oos_start >= oos_end:
        raise ValueError("数据没有同时覆盖 2026-05 至 09 月和 2026-10 至 12 月")
    return oos_start, oos_end


def run_window(bars: list[Bar], params: SearchParams, slippage_ticks: int, trade_start: int) -> BacktestResult:
    strategy = RallyShortStrategy(RallyShortParams(rsi_threshold=params.rsi_threshold, direction="short_only"))
    risk = RiskConfig(
        fixed_lots=1,
        max_loss_rmb=500,
        stop_atr_mult=params.stop_atr_mult,
        trailing_trigger_r=params.trailing_trigger_r,
        slippage_ticks=slippage_ticks,
    )
    return FuturesBacktester(get_contract("RB2705"), strategy, risk, 30_000).run(bars, trade_start)


def select_params(
    bars: list[Bar],
    stops: tuple[float, ...] = STOPS,
    rsi_levels: tuple[int, ...] = RSI_LEVELS,
    trails: tuple[float, ...] = TRAILS,
) -> tuple[SearchParams, BacktestResult, bool]:
    """优先选择样本内盈利、回撤低于 12% 且至少 6 笔的低回撤参数；否则保留交易数最多的候选。"""
    best_robust: tuple[tuple, SearchParams, BacktestResult] | None = None
    best_fallback: tuple[tuple, SearchParams, BacktestResult] | None = None
    for stop in stops:
        for rsi in rsi_levels:
            for trail in trails:
                params = SearchParams(stop, float(rsi), trail)
                result = run_window(bars, params, 1, 0)
                robust = result.net_pnl > 0 and result.max_drawdown_pct < 12 and result.trade_count >= 6
                robust_rank = (result.max_drawdown_pct, -result.profit_factor, -result.net_pnl)
                fallback_rank = (result.trade_count < 6, -result.net_pnl, result.max_drawdown_pct)
                if robust and (best_robust is None or robust_rank < best_robust[0]):
                    best_robust = (robust_rank, params, result)
                if best_fallback is None or fallback_rank < best_fallback[0]:
                    best_fallback = (fallback_rank, params, result)
    chosen = best_robust or best_fallback
    assert chosen is not None
    return chosen[1], chosen[2], best_robust is not None


def acceptance(primary: BacktestResult, stressed: BacktestResult) -> dict[str, bool]:
    return {
        "净收益 > 0": primary.net_pnl > 0,
        "最大回撤 < 8%": primary.max_drawdown_pct < 8,
        "2跳滑点下不亏损": stressed.net_pnl >= 0,
        "交易笔数 >= 6": primary.trade_count >= 6,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--csv", type=Path)
    args = parser.parse_args()
    csv_path = resolve_csv(args.csv)
    bars = load_bars_from_csv(csv_path)
    oos_start, oos_end = window_bounds(bars)
    print(f"数据: {csv_path.name}，{bars[0].date} 至 {bars[oos_end - 1].date}")
    print(f"样本内: {bars[0].date} 至 {bars[oos_start - 1].date}；样本外: {bars[oos_start].date} 至 {bars[oos_end - 1].date}")
    params, insample, robust = select_params(bars[:oos_start])
    print(
        f"锁定参数: 止损 {params.stop_atr_mult:.1f}×ATR，RSI {params.rsi_threshold:.0f}，"
        f"跟踪门槛 {params.trailing_trigger_r:.1f}R"
    )
    print(
        f"样本内: {'满足' if robust else '没有参数同时满足'}正收益、回撤<12%、至少6笔；"
        f"采用组合净收益 ¥{insample.net_pnl:,.0f}，回撤 {insample.max_drawdown_pct:.2f}%，{insample.trade_count} 笔"
    )
    history = bars[:oos_end]
    oos = run_window(history, params, 1, oos_start)
    oos_two_ticks = run_window(history, params, 2, oos_start)
    checks = acceptance(oos, oos_two_ticks)
    print(
        f"样本外 1 跳: 净收益 ¥{oos.net_pnl:,.0f}，回撤 {oos.max_drawdown_pct:.2f}%，"
        f"{oos.trade_count} 笔，胜率 {oos.win_rate_pct:.1f}%"
    )
    print(f"样本外 2 跳: 净收益 ¥{oos_two_ticks.net_pnl:,.0f}，回撤 {oos_two_ticks.max_drawdown_pct:.2f}%，{oos_two_ticks.trade_count} 笔")
    for mon in OOS_MONTHS:
        start = next((i for i, bar in enumerate(history) if month_of(bar) >= mon), None)
        end = next((i for i, bar in enumerate(history) if month_of(bar) > mon), len(history))
        if start is None or start >= end:
            continue
        month_result = run_window(history[:end], params, 1, start)
        print(f"滚动月份 {mon}: 净收益 ¥{month_result.net_pnl:,.0f}，回撤 {month_result.max_drawdown_pct:.2f}%，{month_result.trade_count} 笔")
    passed = all(checks.values())
    print(f"样本外验收: {'通过' if passed else '未通过'}")
    for name, ok in checks.items():
        print(f"- {name}: {'是' if ok else '否'}")


if __name__ == "__main__":
    main()
