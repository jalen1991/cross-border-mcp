#!/usr/bin/env python3
"""生成适配文华随身行 / 博易云 / 快期的云端自动条件单参数表。"""

import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from config.contracts import get_contract
from core.indicators import round_to_tick
from core.risk_manager import RiskConfig, RiskManager


def generate_order_sheet(contract_code: str, equity: float, risk_pct: float, side: str, entry_price: float | None, atr_val: float | None, app: str) -> str:
    spec = get_contract(contract_code)
    entry = entry_price if entry_price is not None else spec.base_price
    atr = atr_val if atr_val is not None else max(spec.tick_size * 10, round_to_tick(entry * 0.012, spec.tick_size))
    rm = RiskManager(spec, RiskConfig(risk_per_trade_pct=risk_pct / 100.0))
    plan = rm.build_position_plan(equity, side, entry, atr)

    app_map = {
        "wenhua": "文华随身行 (下单界面 -> 条件单 -> 价格条件单 + 损盈条件单)",
        "boyi": "博易云 (交易 -> 云条件单 -> 价格条件 + 止损止盈)",
        "kuaiqi": "快期 (交易面板 -> 条件单 -> 价格触发 + 自动止盈止损)",
    }
    dir_text = "卖出开仓（空单）" if side == "short" else "买入开仓（多单）"
    trail_trigger = round_to_tick(plan.entry_price - plan.stop_distance if side == "short" else plan.entry_price + plan.stop_distance, spec.tick_size)
    trail_back = max(spec.tick_size * 4, round_to_tick(plan.stop_distance * 0.65, spec.tick_size))

    lines = [
        f"================ 期货自动条件单执行方案 ({spec.code} {spec.name}) ================",
        f"目标终端   : {app_map.get(app, app)}",
        f"交易方向   : {dir_text}",
        f"建议手数   : {plan.lots} 手 (可用权益 ¥{equity:,.0f} | 单笔风险上限 {risk_pct:.1f}%)",
        f"触发开仓价 : {plan.entry_price} 元/吨 (委托方式: 对手价 / 超价1跳)",
        f"硬止损价   : {plan.stop_price} 元/吨 (止损点数 {plan.stop_distance} | 最大预估亏损 ¥{plan.max_loss_amount:,.0f})",
        f"目标止盈价 : {plan.tp_price} 元/吨 (目标盈亏比 {rm.config.tp_rr_ratio}:1)",
        f"跟踪止盈   : 浮盈触及 {trail_trigger} 元/吨后启动，回撤 {trail_back} 点自动平仓",
        f"保证金占用 : ¥{plan.margin_required:,.0f} (账户风险度 {plan.margin_ratio * 100:.1f}%)",
        "==========================================================================",
    ]
    return "\n".join(lines)


def main() -> None:
    parser = argparse.ArgumentParser(description="国内商品期货手机端自动条件单参数生成器")
    parser.add_argument("--contract", default="RB2705", help="合约代码，如 RB2705, FG2705")
    parser.add_argument("--equity", type=float, default=100000.0, help="当前可用权益（元）")
    parser.add_argument("--risk-pct", type=float, default=1.5, help="单笔最大风险比例（%）")
    parser.add_argument("--side", choices=["short", "long"], default="short", help="交易方向")
    parser.add_argument("--entry", type=float, default=None, help="计划开仓价（不填则使用参考价）")
    parser.add_argument("--atr", type=float, default=None, help="当前 ATR 波动值（可选）")
    parser.add_argument("--app", choices=["wenhua", "boyi", "kuaiqi"], default="wenhua", help="目标手机软件")
    args = parser.parse_args()
    print(generate_order_sheet(args.contract, args.equity, args.risk_pct, args.side, args.entry, args.atr, args.app))


if __name__ == "__main__":
    main()
