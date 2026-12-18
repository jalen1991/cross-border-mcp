from dataclasses import dataclass
from typing import Dict, List, Optional
from core.indicators import calc_atr, calc_ema, calc_rsi
from strategies.base import Bar, BaseStrategy


@dataclass
class RallyShortParams:
    trend_ma_period: int = 60
    rsi_period: int = 10
    slow_ema_period: int = 20
    rsi_threshold: float = 60.0
    atr_period: int = 14
    direction: str = "short_only"  # 'short_only' | 'both' | 'long_only'


class RallyShortStrategy(BaseStrategy):
    """
    反弹高空策略 (Rally-Short in Downtrend):
    1. 大周期 EMA 判定空头趋势 (close < EMA_trend)。
    2. 前一根 K 线出现反抽超买 (RSI >= threshold 或最高价触及短期均线压制)。
    3. 当前 K 线承压收跌确认回落 (close < prev_close)，发出做空信号。
    """

    name = "rally_short"

    def __init__(self, params: Optional[RallyShortParams] = None):
        self.params = params or RallyShortParams()

    def prepare_indicators(self, bars: List[Bar]) -> Dict[str, List[float]]:
        closes = [b.close for b in bars]
        highs = [b.high for b in bars]
        lows = [b.low for b in bars]
        return {
            "ema_trend": calc_ema(closes, self.params.trend_ma_period),
            "ema_slow": calc_ema(closes, self.params.slow_ema_period),
            "rsi": calc_rsi(closes, self.params.rsi_period),
            "atr": calc_atr(highs, lows, closes, self.params.atr_period),
        }

    def generate_signal(self, idx: int, bars: List[Bar], indicators: Dict[str, List[float]]) -> Optional[str]:
        if idx < max(20, min(self.params.trend_ma_period, len(bars) // 4)):
            return None
        b = bars[idx]
        prev = bars[idx - 1]
        ema_trend = indicators["ema_trend"][idx]
        ema_slow_prev = indicators["ema_slow"][idx - 1]
        rsi_prev = indicators["rsi"][idx - 1]

        signal: Optional[str] = None
        if b.close < ema_trend and (rsi_prev >= self.params.rsi_threshold or prev.high >= ema_slow_prev) and b.close < prev.close:
            signal = "short"
        elif b.close > ema_trend and (rsi_prev <= (100.0 - self.params.rsi_threshold) or prev.low <= ema_slow_prev) and b.close > prev.close:
            signal = "long"

        if signal == "long" and self.params.direction == "short_only":
            return None
        if signal == "short" and self.params.direction == "long_only":
            return None
        return signal
