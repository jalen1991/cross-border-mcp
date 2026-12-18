#!/usr/bin/env python3
"""按锁定的 V2 规则逐层统计 RB2705 小时线信号被哪一层拦下。"""

import argparse
import sys
from dataclasses import dataclass
from pathlib import Path

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from config.contracts import ContractSpec
from core.indicators import round_to_tick
from core.risk_manager import RiskManager
from engine.backtester import load_bars_from_csv
from strategies.base import Bar
from tools.locked_v2 import CAPITAL, MAX_LOSS_RMB, locked_risk, locked_strategy, spec_for_symbol
from tools.walk_forward import resolve_csv

LAYERS = (
    ("60m空头趋势", "trend"),
    ("日线趋势过滤", "daily"),
    ("反抽压力位且RSI不低于55", "pressure_rsi"),
    ("收阴转弱且量能不减", "confirm"),
    ("单笔止损不超过500元", "risk"),
)
CONFIRM_STEPS = (
    ("未收阴", "bearish"),
    ("未跌破前低且实体未转弱", "weakened"),
    ("量能低于前一根", "volume_ok"),
)


@dataclass(frozen=True)
class BarAudit:
    passed: dict[str, bool]
    loss_per_lot: float


@dataclass(frozen=True)
class FunnelWindow:
    label: str
    evaluated: int
    warmup: int
    reached: dict[str, int]
    stopped: dict[str, int]
    confirm_stopped: dict[str, int]
    cleared: int


def loss_per_lot(spec: ContractSpec, atr_value: float) -> float:
    atr_used = max(spec.tick_size * 2, atr_value)
    distance = max(spec.tick_size * 3, round_to_tick(atr_used * locked_risk(1).stop_atr_mult, spec.tick_size))
    return distance * spec.multiplier


def audit_bars(bars: list[Bar], spec: ContractSpec) -> tuple[list[BarAudit | None], int]:
    strategy = locked_strategy()
    indicators = strategy.prepare_indicators(bars)
    risk = RiskManager(spec, locked_risk(1))
    warmup = max(strategy.params.trend_ma_period, strategy.params.trend_slope_lookback, 2)
    audits: list[BarAudit | None] = []
    for idx, bar in enumerate(bars):
        if idx < warmup:
            audits.append(None)
            continue
        flags = strategy.components(idx, bars, indicators)
        atr_value = max(spec.tick_size * 2, indicators["atr"][idx])
        plan = risk.build_position_plan(CAPITAL, "short", bar.close, atr_value)
        amount = plan.stop_distance * spec.multiplier
        flags["risk"] = amount <= MAX_LOSS_RMB and plan.lots >= 1
        audits.append(BarAudit(flags, amount))
    return audits, warmup


def window_report(label: str, bars: list[Bar], audits: list[BarAudit | None], month: str | None = None) -> FunnelWindow:
    reached = {key: 0 for _, key in LAYERS}
    stopped = {key: 0 for _, key in LAYERS}
    confirm_stopped = {key: 0 for _, key in CONFIRM_STEPS}
    evaluated = warmup = cleared = 0
    for bar, audit in zip(bars, audits):
        if month is not None and bar.date[:7] != month:
            continue
        if audit is None:
            warmup += 1
            continue
        evaluated += 1
        alive = True
        for _, key in LAYERS:
            if not alive:
                break
            if audit.passed[key]:
                reached[key] += 1
            else:
                stopped[key] += 1
                alive = False
        if alive:
            cleared += 1
        elif audit.passed["trend"] and audit.passed["daily"] and audit.passed["pressure_rsi"] and not audit.passed["confirm"]:
            for _, key in CONFIRM_STEPS:
                if not audit.passed[key]:
                    confirm_stopped[key] += 1
                    break
    return FunnelWindow(label, evaluated, warmup, reached, stopped, confirm_stopped, cleared)


def format_window(report: FunnelWindow) -> str:
    lines = [f"{report.label}：评估 {report.evaluated} 根，预热未计入 {report.warmup} 根，五层全部通过 {report.cleared} 根"]
    previous = report.evaluated
    for title, key in LAYERS:
        count = report.reached[key]
        of_all = 100.0 * count / report.evaluated if report.evaluated else 0.0
        of_prev = 100.0 * count / previous if previous else 0.0
        lines.append(f"- {title}: 通过 {count} 根，占评估 K 线 {of_all:.1f}%，占上一层 {of_prev:.1f}%")
        previous = count
    if report.evaluated:
        lines.append("首个拦截层占比：")
        for title, key in LAYERS:
            share = 100.0 * report.stopped[key] / report.evaluated
            lines.append(f"- {title}: {report.stopped[key]} 根，{share:.1f}%")
        lines.append(f"- 没有被拦截: {report.cleared} 根，{100.0 * report.cleared / report.evaluated:.1f}%")
    if any(report.confirm_stopped.values()):
        lines.append("进入收阴转弱层后被拦下的内部原因：")
        for title, key in CONFIRM_STEPS:
            lines.append(f"- {title}: {report.confirm_stopped[key]} 根")
    return "\n".join(lines)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--csv", type=Path)
    parser.add_argument("--month", default="2026-12")
    args = parser.parse_args()
    path = resolve_csv(args.csv)
    bars = load_bars_from_csv(path)
    spec = spec_for_symbol("RB2705")
    audits, _ = audit_bars(bars, spec)
    print(f"数据: {path.name}，{bars[0].date} 至 {bars[-1].date}")
    print("参数锁定: 止损 1.8×ATR，RSI 55，跟踪门槛 1.2R，固定 1 手，单笔上限 500 元")
    print(format_window(window_report("全样本", bars, audits)))
    print()
    month = window_report(args.month, bars, audits, args.month)
    print(format_window(month))
    if month.cleared == 0:
        print(f"{args.month} 没有任何 K 线通过全部过滤，所以该月成交为 0。")
    else:
        print(f"{args.month} 有 {month.cleared} 根 K 线通过全部过滤；若成交仍为 0，是因为当时已有持仓、处于熔断冷静期，或信号落在最后一根无法开仓。")


if __name__ == "__main__":
    main()
