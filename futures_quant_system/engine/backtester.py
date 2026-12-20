import csv
import math
from dataclasses import dataclass, field
from pathlib import Path
from typing import Dict, List, Optional
from config.contracts import ContractSpec
from core.fundamental_filter import FundamentalFilter, reason_code
from core.indicators import round_to_tick
from core.risk_manager import RiskConfig, RiskManager
from strategies.base import Bar, BaseStrategy


@dataclass
class TradeRecord:
    side: str
    lots: int
    entry_date: str
    entry_price: float
    exit_date: str
    exit_price: float
    reason: str
    net_pnl: float


@dataclass
class BacktestResult:
    initial_capital: float
    final_equity: float
    net_pnl: float
    total_return_pct: float
    max_drawdown_pct: float
    max_drawdown_amt: float
    win_rate_pct: float
    profit_factor: float
    payoff_ratio: float
    sharpe_ratio: float
    expectancy: float
    trade_count: int
    breaker_triggers: int
    total_fees: float
    trades: List[TradeRecord]
    equity_curve: List[float]
    fundamental_blocks: int = 0
    fundamental_missing: int = 0
    fundamental_block_reasons: Dict[str, int] = field(default_factory=dict)


def load_bars_from_csv(csv_path: str | Path) -> List[Bar]:
    bars: List[Bar] = []
    with open(csv_path, "r", encoding="utf-8-sig") as f:
        reader = csv.DictReader(f)
        for row in reader:
            norm = {k.strip().lower(): v.strip() for k, v in row.items() if k}
            bars.append(
                Bar(
                    date=norm.get("date") or norm.get("datetime") or norm.get("time") or "",
                    open=float(norm["open"]),
                    high=float(norm["high"]),
                    low=float(norm["low"]),
                    close=float(norm["close"]),
                    volume=float(norm.get("volume", 0) or 0),
                )
            )
    if len(bars) < 30:
        raise ValueError("CSV 有效 K 线数量不足 30 根，无法执行回测。")
    return bars


class FuturesBacktester:
    def __init__(
        self,
        spec: ContractSpec,
        strategy: BaseStrategy,
        risk_config: RiskConfig,
        initial_capital: float = 100000.0,
        fundamental_filter: Optional[FundamentalFilter] = None,
    ):
        self.spec = spec
        self.strategy = strategy
        self.risk_config = risk_config
        self.initial_capital = initial_capital
        self.fundamental_filter = fundamental_filter

    def run(self, bars: List[Bar], trade_start_index: int = 0) -> BacktestResult:
        indicators = self.strategy.prepare_indicators(bars)
        rm = RiskManager(self.spec, self.risk_config)

        equity = self.initial_capital
        peak_equity = equity
        max_dd_pct = 0.0
        max_dd_amt = 0.0
        total_fees = 0.0
        trades: List[TradeRecord] = []
        equity_curve: List[float] = []
        fundamental_blocks = 0
        fundamental_missing = 0
        block_reasons: Dict[str, int] = {}

        pos: Optional[Dict] = None
        slip = self.risk_config.slippage_ticks * self.spec.tick_size
        start = min(max(0, trade_start_index), max(0, len(bars) - 1))

        for i, b in enumerate(bars):
            cur_atr = max(self.spec.tick_size * 2, indicators["atr"][i])

            # 1. 只用上一根收盘后已经确定的止损/止盈检查本根；同根双触发先止损。
            if pos is not None:
                exit_price, reason = self._exit_on_bar(pos, b, i == len(bars) - 1, slip)
                if exit_price is None:
                    if pos["side"] == "short":
                        pos["best_price"] = min(pos["best_price"], b.low)
                    else:
                        pos["best_price"] = max(pos["best_price"], b.high)
                    pos["stop_price"] = rm.update_trailing_stop(
                        pos["side"], pos["stop_price"], pos["best_price"], cur_atr,
                        pos["entry_price"], pos["initial_stop_distance"],
                    )

                if exit_price is not None:
                    direction = 1 if pos["side"] == "long" else -1
                    gross = (exit_price - pos["entry_price"]) * direction * self.spec.multiplier * pos["lots"]
                    fee = self.spec.fee_per_lot * pos["lots"] * 2
                    net = gross - fee
                    total_fees += fee
                    equity += net
                    rm.record_trade_result(net)
                    trades.append(
                        TradeRecord(
                            side=pos["side"],
                            lots=pos["lots"],
                            entry_date=pos["entry_date"],
                            entry_price=pos["entry_price"],
                            exit_date=b.date,
                            exit_price=exit_price,
                            reason=reason,
                            net_pnl=net,
                        )
                    )
                    pos = None

            # 2. Entry signals。入场当根不再用本根极值移动止损。
            if pos is None and start <= i < len(bars) - 1:
                if rm.can_open_trade():
                    sig = self.strategy.generate_signal(i, bars, indicators)
                    if sig is not None:
                        plan = rm.build_position_plan(equity, sig, b.close, cur_atr)
                        allowed = True
                        if plan.lots >= 1 and sig == "short" and self.fundamental_filter is not None:
                            allowed, why = self.fundamental_filter.allow_short(b.date, b.close)
                            code = reason_code(why)
                            if code == "missing_data":
                                fundamental_missing += 1
                            if not allowed:
                                fundamental_blocks += 1
                                block_reasons[code] = block_reasons.get(code, 0) + 1
                        if plan.lots >= 1 and allowed:
                            pos = {
                                "side": sig,
                                "lots": plan.lots,
                                "entry_date": b.date,
                                "entry_price": plan.entry_price,
                                "stop_price": plan.stop_price,
                                "tp_price": plan.tp_price,
                                "initial_stop_price": plan.stop_price,
                                "initial_stop_distance": plan.stop_distance,
                                "best_price": plan.entry_price,
                            }

            # 3. Mark-to-market equity。预热区间不进入绩效曲线。
            if i < start:
                continue
            mtm = equity
            if pos is not None:
                direction = 1 if pos["side"] == "long" else -1
                mtm += (b.close - pos["entry_price"]) * direction * self.spec.multiplier * pos["lots"]
            peak_equity = max(peak_equity, mtm)
            dd_amt = peak_equity - mtm
            dd_pct = (dd_amt / peak_equity * 100.0) if peak_equity > 0 else 0.0
            max_dd_amt = max(max_dd_amt, dd_amt)
            max_dd_pct = max(max_dd_pct, dd_pct)
            equity_curve.append(mtm)

        net_pnl = equity - self.initial_capital
        total_ret_pct = (net_pnl / self.initial_capital * 100.0) if self.initial_capital > 0 else 0.0
        wins = [t for t in trades if t.net_pnl > 0]
        losses = [t for t in trades if t.net_pnl <= 0]
        win_rate = (len(wins) / len(trades) * 100.0) if trades else 0.0
        sum_win = sum(t.net_pnl for t in wins)
        sum_loss = abs(sum(t.net_pnl for t in losses))
        profit_factor = (sum_win / sum_loss) if sum_loss > 0 else (9.99 if sum_win > 0 else 0.0)
        avg_win = (sum_win / len(wins)) if wins else 0.0
        avg_loss = (sum_loss / len(losses)) if losses else 0.0
        payoff_ratio = (avg_win / avg_loss) if avg_loss > 0 else (9.99 if avg_win > 0 else 0.0)
        expectancy = (net_pnl / len(trades)) if trades else 0.0

        rets = [
            (equity_curve[i] - equity_curve[i - 1]) / equity_curve[i - 1]
            for i in range(1, len(equity_curve))
            if equity_curve[i - 1] > 0
        ]
        mean_r = sum(rets) / len(rets) if rets else 0.0
        std_r = math.sqrt(sum((r - mean_r) ** 2 for r in rets) / len(rets)) if rets else 0.0
        sharpe = (mean_r / std_r * math.sqrt(252)) if std_r > 1e-8 else 0.0

        return BacktestResult(
            initial_capital=self.initial_capital,
            final_equity=equity,
            net_pnl=net_pnl,
            total_return_pct=total_ret_pct,
            max_drawdown_pct=max_dd_pct,
            max_drawdown_amt=max_dd_amt,
            win_rate_pct=win_rate,
            profit_factor=profit_factor,
            payoff_ratio=payoff_ratio,
            sharpe_ratio=sharpe,
            expectancy=expectancy,
            trade_count=len(trades),
            breaker_triggers=rm.breaker_triggers,
            total_fees=total_fees,
            trades=trades,
            equity_curve=equity_curve,
            fundamental_blocks=fundamental_blocks,
            fundamental_missing=fundamental_missing,
            fundamental_block_reasons=block_reasons,
        )

    def _exit_on_bar(self, pos: Dict, bar: Bar, is_last: bool, slip: float) -> tuple[Optional[float], str]:
        tick = self.spec.tick_size
        if pos["side"] == "short":
            stop_hit = bar.high >= pos["stop_price"]
            tp_hit = bar.low <= pos["tp_price"]
            if stop_hit:
                price = round_to_tick(pos["stop_price"] + slip, tick)
                reason = "移动止盈" if pos["stop_price"] < pos["initial_stop_price"] else "ATR止损"
                return price, reason
            if tp_hit:
                return round_to_tick(pos["tp_price"] + slip, tick), "目标止盈"
        else:
            stop_hit = bar.low <= pos["stop_price"]
            tp_hit = bar.high >= pos["tp_price"]
            if stop_hit:
                price = round_to_tick(pos["stop_price"] - slip, tick)
                reason = "移动止盈" if pos["stop_price"] > pos["initial_stop_price"] else "ATR止损"
                return price, reason
            if tp_hit:
                return round_to_tick(pos["tp_price"] - slip, tick), "目标止盈"
        if is_last:
            return bar.close, "期末平仓"
        return None, ""


def export_trades_csv(trades: List[TradeRecord], out_path: str | Path) -> None:
    with open(out_path, "w", encoding="utf-8-sig", newline="") as f:
        writer = csv.writer(f)
        writer.writerow(["序号", "方向", "手数", "开仓时间", "开仓价", "平仓时间", "平仓价", "平仓原因", "净盈亏"])
        for idx, t in enumerate(trades, 1):
            writer.writerow([idx, "做空" if t.side == "short" else "做多", t.lots, t.entry_date, t.entry_price, t.exit_date, t.exit_price, t.reason, round(t.net_pnl, 2)])
