#!/usr/bin/env python3
"""一键运行国内商品期货策略回测并导出成交明细 CSV。"""

import argparse
from pathlib import Path
from config.contracts import get_contract
from core.risk_manager import RiskConfig
from engine.backtester import FuturesBacktester, export_trades_csv, load_bars_from_csv
from strategies.rally_short import RallyShortParams, RallyShortStrategy


def main() -> None:
    parser = argparse.ArgumentParser(description="国内商品期货策略回测入口")
    parser.add_argument("--contract", default="RB2705", help="合约代码 (RB2705/FG2705/SA2705/JM2705/I2705)")
    parser.add_argument("--csv", type=Path, help="K 线 CSV 路径；省略时仅运行 RB2705 内置样本")
    parser.add_argument("--capital", type=float, default=100000.0, help="初始资金（元）")
    parser.add_argument("--risk-pct", type=float, default=1.5, help="单笔最大风险比例（%）")
    parser.add_argument("--direction", choices=["short_only", "both", "long_only"], default="short_only", help="交易方向")
    parser.add_argument("--out-csv", default="backtest_trades.csv", help="成交明细输出 CSV 路径")
    args = parser.parse_args()

    spec = get_contract(args.contract)
    if args.csv is None:
        if spec.code != "RB2705":
            parser.error("内置样本仅适用于 RB2705，请用 --csv 指定对应合约的行情文件")
        args.csv = Path(__file__).resolve().parent / "data" / "sample_rb2705_1h.csv"
    bars = load_bars_from_csv(args.csv)
    strategy = RallyShortStrategy(RallyShortParams(direction=args.direction))
    risk_cfg = RiskConfig(risk_per_trade_pct=args.risk_pct / 100.0)

    engine = FuturesBacktester(spec, strategy, risk_cfg, initial_capital=args.capital)
    res = engine.run(bars)
    export_trades_csv(res.trades, args.out_csv)

    print(f"================ 回测绩效报告 ({spec.code} {spec.name}) ================")
    print(f"数据源       : {args.csv.name} ({len(bars)} 根 K 线，{bars[0].date} 至 {bars[-1].date})")
    print(f"策略 / 方向  : {strategy.name} / {args.direction}")
    print(f"初始 / 期末  : ¥{res.initial_capital:,.0f} -> ¥{res.final_equity:,.0f} ({res.total_return_pct:+.2f}%)")
    print(f"净盈亏       : ¥{res.net_pnl:+,.0f} (含手续费 ¥{res.total_fees:,.0f})")
    print(f"最大回撤     : -{res.max_drawdown_pct:.2f}% (¥{res.max_drawdown_amt:,.0f})")
    print(f"胜率 / 笔数  : {res.win_rate_pct:.1f}% ({res.trade_count} 笔, 熔断 {res.breaker_triggers} 次)")
    print(f"利润因子/盈亏比: PF={res.profit_factor:.2f} | R:R={res.payoff_ratio:.2f}:1 | Sharpe={res.sharpe_ratio:.2f}")
    print(f"成交明细已导出: {args.out_csv}")
    print("==================================================================")


if __name__ == "__main__":
    main()
