#!/usr/bin/env python3
"""
天勤量化 (TqSdk) 模拟盘 / 实盘执行入口
安全规范：
- 默认使用 TqSim 模拟账户，需通过环境变量 TQ_USER / TQ_PASSWORD 认证天勤账号。
- 所有开仓手数与止损位均强制经过 RiskManager 审核。
"""

import argparse
import os
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Iterable, List, Optional

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from config.contracts import get_contract
from core.fundamental_filter import FundamentalFilter
from core.risk_manager import RiskManager
from strategies.base import Bar
from tools.locked_v2 import (
    CAPITAL,
    FIXED_LOTS,
    MAX_LOSS_RMB,
    RSI_THRESHOLD,
    STOP_ATR_MULT,
    TRAILING_TRIGGER_R,
    locked_risk,
    locked_strategy,
)

BEIJING = timezone(timedelta(hours=8))
CLOSE_FORMAT = "%Y-%m-%d %H:%M:%S"
LIVE_HISTORY_BARS = 1000


def bar_close_time(start_ns: int, kline_seconds: int) -> datetime:
    """TqSdk 的 K 线时间是开始时刻（UTC 纳秒），基本面只能看收盘时已发布的数据。"""
    start = datetime.fromtimestamp(int(start_ns) / 1e9, tz=timezone.utc)
    return (start + timedelta(seconds=kline_seconds)).astimezone(BEIJING).replace(tzinfo=None)


def klines_to_bars(rows: Iterable, kline_seconds: int) -> List[Bar]:
    """转成与回测 CSV 相同的口径：北京时间收盘时刻文本，日线滤网据此划分交易日。"""
    return [
        Bar(
            date=bar_close_time(row.datetime, kline_seconds).strftime(CLOSE_FORMAT),
            open=float(row.open),
            high=float(row.high),
            low=float(row.low),
            close=float(row.close),
            volume=float(row.volume),
        )
        for row in rows
    ]


def parse_close_stamp(stamp: str) -> datetime:
    return datetime.strptime(stamp, CLOSE_FORMAT)


def run_live(
    contract_code: str = "RB2705",
    kline_seconds: int = 3600,
    init_balance: float = CAPITAL,
    fundamentals: Optional[FundamentalFilter] = None,
) -> None:
    try:
        from tqsdk import TqApi, TqAuth, TqSim, TargetPosTask
    except ImportError as exc:
        raise SystemExit("未安装 tqsdk，请先执行: pip install tqsdk") from exc

    tq_user = os.environ.get("TQ_USER", "")
    tq_pass = os.environ.get("TQ_PASSWORD", "")
    if not tq_user or not tq_pass:
        raise SystemExit("请先设置环境变量 TQ_USER 和 TQ_PASSWORD 后再启动 TqSdk。")

    spec = get_contract(contract_code)
    strategy = locked_strategy()
    rm = RiskManager(spec, locked_risk(slippage_ticks=1))
    print(
        f"[参数] 止损 {STOP_ATR_MULT}×ATR，RSI {RSI_THRESHOLD:g}，跟踪门槛 {TRAILING_TRIGGER_R}R，"
        f"固定 {FIXED_LOTS} 手，单笔上限 {MAX_LOSS_RMB:g} 元，TqSim 资金 {init_balance:,.0f} 元"
    )

    api = TqApi(TqSim(init_balance=init_balance), auth=TqAuth(tq_user, tq_pass))
    # 日线 EMA20 需要 20 个完整交易日，EMA60 也要足够预热；200 根小时线只有约 30 个交易日，与回测偏差较大。
    klines = api.get_kline_serial(spec.tq_symbol, kline_seconds, data_length=LIVE_HISTORY_BARS)
    account = api.get_account()
    target_pos = TargetPosTask(api, spec.tq_symbol)

    pos = None
    print(f"[启动] TqSim 模拟盘监听 {spec.code} ({spec.tq_symbol}), 周期={kline_seconds}s")

    try:
        while True:
            api.wait_update()
            if api.is_changing(klines.iloc[-1], "datetime"):
                bars = klines_to_bars(klines.iloc[:-1].itertuples(), kline_seconds)
                closed_at = parse_close_stamp(bars[-1].date)
                indicators = strategy.prepare_indicators(bars)
                idx = len(bars) - 1
                last_bar = bars[idx]
                cur_atr = max(spec.tick_size * 2, indicators["atr"][idx])

                if pos is not None:
                    stop_hit = last_bar.high >= pos["stop_price"] if pos["side"] == "short" else last_bar.low <= pos["stop_price"]
                    tp_hit = last_bar.low <= pos["tp_price"] if pos["side"] == "short" else last_bar.high >= pos["tp_price"]
                    if stop_hit or tp_hit:
                        direction = -1 if pos["side"] == "short" else 1
                        pnl = (last_bar.close - pos["entry_price"]) * direction * spec.multiplier * pos["lots"]
                        rm.record_trade_result(pnl)
                        target_pos.set_target_volume(0)
                        print(f"[平仓] {pos['side']} 价格={last_bar.close}, 估算盈亏={pnl:.1f}, 原因={'止损优先' if stop_hit else '止盈'}")
                        pos = None
                    else:
                        if pos["side"] == "short":
                            pos["best_price"] = min(pos["best_price"], last_bar.low)
                        else:
                            pos["best_price"] = max(pos["best_price"], last_bar.high)
                        pos["stop_price"] = rm.update_trailing_stop(
                            pos["side"], pos["stop_price"], pos["best_price"], cur_atr,
                            pos["entry_price"], pos["initial_stop_distance"],
                        )

                if pos is None and rm.can_open_trade():
                    sig = strategy.generate_signal(idx, bars, indicators)
                    if sig is not None:
                        plan = rm.build_position_plan(float(account.balance), sig, last_bar.close, cur_atr)
                        allowed = True
                        if plan.lots >= 1 and sig == "short" and fundamentals is not None:
                            allowed, why = fundamentals.allow_short(closed_at, last_bar.close)
                            print(f"[基本面] {closed_at:%Y-%m-%d %H:%M} {'放行' if allowed else '红灯拦截'}：{why}")
                        if plan.lots >= 1 and allowed:
                            vol = plan.lots if sig == "long" else -plan.lots
                            target_pos.set_target_volume(vol)
                            pos = {
                                "side": sig,
                                "lots": plan.lots,
                                "entry_price": plan.entry_price,
                                "stop_price": plan.stop_price,
                                "tp_price": plan.tp_price,
                                "initial_stop_distance": plan.stop_distance,
                                "best_price": plan.entry_price,
                            }
                            print(f"[开仓] {sig} {plan.lots}手 @ {plan.entry_price}, 止损={plan.stop_price}, 止盈={plan.tp_price}")
    finally:
        api.close()


def main() -> None:
    parser = argparse.ArgumentParser(description="TqSim 模拟盘运行入口")
    parser.add_argument("--contract", default="RB2705")
    parser.add_argument("--use-fundamentals", action="store_true", help="开空前用 data/fundamentals_<品种>.csv 做基本面红绿灯过滤")
    parser.add_argument("--fundamentals-csv", type=Path, help="基本面快照 CSV；默认 data/fundamentals_<品种>.csv")
    args = parser.parse_args()
    fundamentals = None
    if args.use_fundamentals:
        try:
            fundamentals = FundamentalFilter.from_csv(args.contract, args.fundamentals_csv)
        except ValueError as exc:
            parser.error(f"基本面 CSV 无效：{exc}")
        print(f"[基本面] {fundamentals.source}，{len(fundamentals.snapshots)} 条快照")
    elif args.fundamentals_csv is not None:
        parser.error("--fundamentals-csv 需要同时传入 --use-fundamentals")
    run_live(args.contract, fundamentals=fundamentals)


if __name__ == "__main__":
    main()
