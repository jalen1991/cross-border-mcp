#!/usr/bin/env python3
"""
天勤量化 (TqSdk) 模拟盘 / 实盘执行入口
安全规范：
- 默认使用 TqSim 模拟账户，需通过环境变量 TQ_USER / TQ_PASSWORD 认证天勤账号。
- 所有开仓手数与止损位均强制经过 RiskManager 审核。
"""

import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from config.contracts import get_contract
from core.risk_manager import RiskConfig, RiskManager
from strategies.base import Bar
from strategies.rally_short import RallyShortParams, RallyShortStrategy


def run_live(contract_code: str = "RB2705", kline_seconds: int = 3600, init_balance: float = 100000.0) -> None:
    try:
        from tqsdk import TqApi, TqAuth, TqSim, TargetPosTask
    except ImportError as exc:
        raise SystemExit("未安装 tqsdk，请先执行: pip install tqsdk") from exc

    tq_user = os.environ.get("TQ_USER", "")
    tq_pass = os.environ.get("TQ_PASSWORD", "")
    if not tq_user or not tq_pass:
        raise SystemExit("请先设置环境变量 TQ_USER 和 TQ_PASSWORD 后再启动 TqSdk。")

    spec = get_contract(contract_code)
    strategy = RallyShortStrategy(RallyShortParams(direction="short_only"))
    rm = RiskManager(spec, RiskConfig())

    api = TqApi(TqSim(init_balance=init_balance), auth=TqAuth(tq_user, tq_pass))
    klines = api.get_kline_serial(spec.tq_symbol, kline_seconds, data_length=200)
    account = api.get_account()
    target_pos = TargetPosTask(api, spec.tq_symbol)

    pos = None
    print(f"[启动] TqSim 模拟盘监听 {spec.code} ({spec.tq_symbol}), 周期={kline_seconds}s")

    try:
        while True:
            api.wait_update()
            if api.is_changing(klines.iloc[-1], "datetime"):
                bars = [
                    Bar(
                        date=str(row.datetime),
                        open=float(row.open),
                        high=float(row.high),
                        low=float(row.low),
                        close=float(row.close),
                        volume=float(row.volume),
                    )
                    for row in klines.iloc[:-1].itertuples()
                ]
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
                        if plan.lots >= 1:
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


if __name__ == "__main__":
    run_live()
