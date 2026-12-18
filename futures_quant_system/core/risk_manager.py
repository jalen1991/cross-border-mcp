from dataclasses import dataclass
import math
from config.contracts import ContractSpec
from core.indicators import round_to_tick


@dataclass
class RiskConfig:
    risk_per_trade_pct: float = 0.015   # 单笔最大亏损占权益比例 (1.5%)
    max_margin_ratio_pct: float = 0.30  # 单合约保证金占权益上限 (30%)
    stop_atr_mult: float = 1.8          # ATR 止损倍数
    tp_rr_ratio: float = 2.2            # 目标盈亏比
    use_trailing_stop: bool = True      # 是否启用 ATR 移动跟踪止盈
    max_consec_losses: int = 3          # 连续止损熔断阈值
    cooldown_bars: int = 6              # 触发熔断后的冷静期 K 线数
    slippage_ticks: int = 1             # 单边滑点跳数


@dataclass
class PositionPlan:
    lots: int
    entry_price: float
    stop_price: float
    tp_price: float
    stop_distance: float
    max_loss_amount: float
    margin_required: float
    margin_ratio: float


class RiskManager:
    def __init__(self, spec: ContractSpec, config: RiskConfig):
        self.spec = spec
        self.config = config
        self.consec_losses = 0
        self.cooldown_left = 0
        self.breaker_triggers = 0

    def can_open_trade(self) -> bool:
        if self.cooldown_left > 0:
            self.cooldown_left -= 1
            return False
        return True

    def record_trade_result(self, net_pnl: float) -> bool:
        """记录平仓盈亏，返回是否触发连亏熔断。"""
        if net_pnl < 0:
            self.consec_losses += 1
            if self.consec_losses >= self.config.max_consec_losses:
                self.cooldown_left = self.config.cooldown_bars
                self.breaker_triggers += 1
                self.consec_losses = 0
                return True
        else:
            self.consec_losses = 0
        return False

    def calc_position_size(self, equity: float, entry_price: float, stop_distance: float, margin_rate: float | None = None) -> int:
        """以损定仓 + 保证金风险度双重上限。"""
        if equity <= 0 or entry_price <= 0 or stop_distance <= 0:
            return 0
        m_rate = margin_rate if margin_rate is not None else self.spec.default_margin_rate
        loss_per_lot = stop_distance * self.spec.multiplier
        lots_by_risk = math.floor((equity * self.config.risk_per_trade_pct) / loss_per_lot)
        margin_per_lot = entry_price * self.spec.multiplier * m_rate
        lots_by_margin = math.floor((equity * self.config.max_margin_ratio_pct) / margin_per_lot) if margin_per_lot > 0 else 0
        return max(0, min(lots_by_risk, lots_by_margin))

    def build_position_plan(self, equity: float, side: str, raw_price: float, atr_val: float) -> PositionPlan:
        slip = self.config.slippage_ticks * self.spec.tick_size
        entry = round_to_tick(raw_price + slip if side == "long" else raw_price - slip, self.spec.tick_size)
        stop_dist = max(self.spec.tick_size * 3, round_to_tick(atr_val * self.config.stop_atr_mult, self.spec.tick_size))
        tp_dist = round_to_tick(stop_dist * self.config.tp_rr_ratio, self.spec.tick_size)

        lots = self.calc_position_size(equity, entry, stop_dist)
        stop_price = round_to_tick(entry - stop_dist if side == "long" else entry + stop_dist, self.spec.tick_size)
        tp_price = round_to_tick(entry + tp_dist if side == "long" else entry - tp_dist, self.spec.tick_size)

        max_loss = lots * stop_dist * self.spec.multiplier
        margin_req = lots * entry * self.spec.multiplier * self.spec.default_margin_rate
        margin_ratio = (margin_req / equity) if equity > 0 else 0.0

        return PositionPlan(
            lots=lots,
            entry_price=entry,
            stop_price=stop_price,
            tp_price=tp_price,
            stop_distance=stop_dist,
            max_loss_amount=max_loss,
            margin_required=margin_req,
            margin_ratio=margin_ratio,
        )

    def update_trailing_stop(self, side: str, current_stop: float, best_price: float, atr_val: float) -> float:
        if not self.config.use_trailing_stop:
            return current_stop
        if side == "short":
            candidate = round_to_tick(best_price + atr_val * self.config.stop_atr_mult, self.spec.tick_size)
            return min(current_stop, candidate)
        candidate = round_to_tick(best_price - atr_val * self.config.stop_atr_mult, self.spec.tick_size)
        return max(current_stop, candidate)
