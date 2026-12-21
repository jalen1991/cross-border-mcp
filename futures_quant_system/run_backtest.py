#!/usr/bin/env python3
"""一键运行国内商品期货策略回测并导出成交明细 CSV。"""

import argparse
from pathlib import Path
from config.contracts import get_contract
from core.fundamental_filter import FundamentalFilter
from core.risk_manager import RiskConfig
from engine.backtester import FuturesBacktester, export_trades_csv, load_bars_from_csv
from strategies.rally_short import RallyShortParams, RallyShortStrategy


def main() -> None:
    parser = argparse.ArgumentParser(description="国内商品期货策略回测入口")
    parser.add_argument("--contract", default="RB2705", help="合约代码 (RB2705/FG2705/SA2705/JM2705/I2705)")
    parser.add_argument("--csv", type=Path, help="K 线 CSV 路径；省略时仅运行 RB2705 内置样本")
    parser.add_argument("--capital", type=float, default=100000.0, help="初始资金（元）")
    parser.add_argument("--risk-pct", type=float, default=1.5, help="动态手数模式下的单笔最大风险比例（%）")
    parser.add_argument("--fixed-lots", type=int, default=1, help="固定手数；0 表示改回按风险百分比计算")
    parser.add_argument("--max-loss-rmb", type=float, default=500.0, help="固定手数时允许的单笔最大止损金额")
    parser.add_argument("--stop-atr-mult", type=float, default=1.8, help="ATR 止损倍数")
    parser.add_argument("--trailing-trigger-r", type=float, default=1.2, help="启动移动止盈所需的浮盈 R 倍数")
    parser.add_argument("--rsi-threshold", type=float, default=60.0, help="反抽 RSI 阈值")
    parser.add_argument("--no-daily-filter", action="store_true", help="关闭由小时线重采样的日线方向过滤")
    parser.add_argument("--direction", choices=["short_only", "both", "long_only"], default="short_only", help="交易方向")
    parser.add_argument("--use-fundamentals", action="store_true", help="开空前用 data/fundamentals_<品种>.csv 做基本面红绿灯过滤")
    parser.add_argument("--fundamentals-csv", type=Path, help="基本面快照 CSV；默认 data/fundamentals_<品种>.csv")
    parser.add_argument("--out-csv", default="backtest_trades.csv", help="成交明细输出 CSV 路径")
    args = parser.parse_args()

    spec = get_contract(args.contract)
    if args.csv is None:
        if spec.code != "RB2705":
            parser.error("内置样本仅适用于 RB2705，请用 --csv 指定对应合约的行情文件")
        args.csv = Path(__file__).resolve().parent / "data" / "sample_rb2705_1h.csv"
    bars = load_bars_from_csv(args.csv)
    strategy = RallyShortStrategy(RallyShortParams(
        direction=args.direction,
        rsi_threshold=args.rsi_threshold,
        use_daily_filter=not args.no_daily_filter,
    ))
    risk_cfg = RiskConfig(
        risk_per_trade_pct=args.risk_pct / 100.0,
        fixed_lots=None if args.fixed_lots <= 0 else args.fixed_lots,
        max_loss_rmb=args.max_loss_rmb,
        stop_atr_mult=args.stop_atr_mult,
        trailing_trigger_r=args.trailing_trigger_r,
    )

    fundamentals = None
    if args.use_fundamentals:
        try:
            fundamentals = FundamentalFilter.from_csv(spec.code, args.fundamentals_csv)
        except ValueError as exc:
            parser.error(f"基本面 CSV 无效：{exc}")
    elif args.fundamentals_csv is not None:
        parser.error("--fundamentals-csv 需要同时传入 --use-fundamentals")

    engine = FuturesBacktester(spec, strategy, risk_cfg, initial_capital=args.capital, fundamental_filter=fundamentals)
    res = engine.run(bars)
    export_trades_csv(res.trades, args.out_csv)

    print(f"================ 回测绩效报告 ({spec.code} {spec.name}) ================")
    print(f"数据源       : {args.csv.name} ({len(bars)} 根 K 线，{bars[0].date} 至 {bars[-1].date})")
    lots_text = "动态" if risk_cfg.fixed_lots is None else f"固定 {risk_cfg.fixed_lots} 手 / 止损上限 ¥{risk_cfg.max_loss_rmb:,.0f}"
    print(f"策略 / 方向  : {strategy.name} / {args.direction}")
    print(f"仓位 / 跟踪  : {lots_text} | 止损 {risk_cfg.stop_atr_mult:.1f}×ATR | 跟踪门槛 {risk_cfg.trailing_trigger_r:.1f}R")
    print(f"初始 / 期末  : ¥{res.initial_capital:,.0f} -> ¥{res.final_equity:,.0f} ({res.total_return_pct:+.2f}%)")
    print(f"净盈亏       : ¥{res.net_pnl:+,.0f} (含手续费 ¥{res.total_fees:,.0f})")
    print(f"最大回撤     : -{res.max_drawdown_pct:.2f}% (¥{res.max_drawdown_amt:,.0f})")
    print(f"胜率 / 笔数  : {res.win_rate_pct:.1f}% ({res.trade_count} 笔, 熔断 {res.breaker_triggers} 次)")
    print(f"利润因子/盈亏比: PF={res.profit_factor:.2f} | R:R={res.payoff_ratio:.2f}:1 | Sharpe={res.sharpe_ratio:.2f}")
    if fundamentals is not None:
        source = fundamentals.source.name if fundamentals.source else "未指定"
        loaded = f"{len(fundamentals.snapshots)} 条快照" if fundamentals.snapshots else "未找到可用快照，全部按缺数据放行"
        detail = "、".join(f"{code} {count} 次" for code, count in sorted(res.fundamental_block_reasons.items()))
        print(f"基本面过滤   : {source}（{loaded}）")
        print(f"基本面红灯拦截次数: {res.fundamental_blocks}{f'（{detail}）' if detail else ''} | 缺数据放行 {res.fundamental_missing} 次")
    print(f"成交明细已导出: {args.out_csv}")
    print("==================================================================")


if __name__ == "__main__":
    main()
