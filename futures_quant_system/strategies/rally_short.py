from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
from typing import Dict, List, Optional
from core.indicators import calc_atr, calc_ema, calc_rsi
from strategies.base import Bar, BaseStrategy


def bar_session_date(stamp: str) -> date:
    """15:00 及以前归入当日；夜盘归入下一交易日，周末顺延到周一。"""
    text = stamp.strip().replace("T", " ")
    if " " not in text:
        return date.fromisoformat(text[:10])
    moment = datetime.fromisoformat(text)
    if moment.time() <= time(15, 0):
        return moment.date()
    nxt = moment.date() + timedelta(days=1)
    while nxt.weekday() >= 5:
        nxt += timedelta(days=1)
    return nxt


@dataclass
class RallyShortParams:
    trend_ma_period: int = 60
    rsi_period: int = 10
    slow_ema_period: int = 20
    rsi_threshold: float = 60.0
    atr_period: int = 14
    trend_slope_lookback: int = 5
    use_daily_filter: bool = True
    daily_ema_period: int = 20
    direction: str = "short_only"  # 'short_only' | 'both' | 'long_only'


class RallyShortStrategy(BaseStrategy):
    """
    反弹高空策略：
    空头趋势（收盘低于 EMA60 且 EMA60 向下）、前 1～2 根触及 EMA20 且 RSI 超买、
    当前收阴并跌破前低或实体转弱，且确认 K 线成交量不低于前一根。小时线可再用上一交易日 EMA20 过滤。
    """

    name = "rally_short"

    def __init__(self, params: Optional[RallyShortParams] = None):
        self.params = params or RallyShortParams()

    def prepare_indicators(self, bars: List[Bar]) -> Dict[str, List[float]]:
        closes = [b.close for b in bars]
        highs = [b.high for b in bars]
        lows = [b.low for b in bars]
        daily_short, daily_long = self._daily_direction(bars)
        return {
            "ema_trend": calc_ema(closes, self.params.trend_ma_period),
            "ema_slow": calc_ema(closes, self.params.slow_ema_period),
            "rsi": calc_rsi(closes, self.params.rsi_period),
            "atr": calc_atr(highs, lows, closes, self.params.atr_period),
            "daily_short_ok": daily_short,
            "daily_long_ok": daily_long,
        }

    def _daily_direction(self, bars: List[Bar]) -> tuple[List[bool], List[bool]]:
        n = len(bars)
        allow_short = [not self.params.use_daily_filter] * n
        allow_long = [not self.params.use_daily_filter] * n
        if not self.params.use_daily_filter or not any(" " in b.date or "T" in b.date for b in bars):
            return [True] * n, [True] * n
        sessions: List[tuple[date, float]] = []
        keys: List[date] = []
        for bar in bars:
            key = bar_session_date(bar.date)
            keys.append(key)
            if not sessions or sessions[-1][0] != key:
                sessions.append((key, bar.close))
            else:
                sessions[-1] = (key, bar.close)
        closes = [close for _, close in sessions]
        ema = calc_ema(closes, self.params.daily_ema_period)
        index = {key: i for i, (key, _) in enumerate(sessions)}
        period = self.params.daily_ema_period
        for i, key in enumerate(keys):
            prev = index[key] - 1
            if prev < period - 1:
                continue
            allow_short[i] = closes[prev] < ema[prev]
            allow_long[i] = closes[prev] > ema[prev]
        return allow_short, allow_long

    def generate_signal(self, idx: int, bars: List[Bar], indicators: Dict[str, List[float]]) -> Optional[str]:
        lookback = self.params.trend_slope_lookback
        if idx < max(self.params.trend_ma_period, lookback, 2):
            return None
        bar = bars[idx]
        prev = bars[idx - 1]
        trend_now = indicators["ema_trend"][idx]
        trend_then = indicators["ema_trend"][idx - lookback]
        signal: Optional[str] = None
        if self._short_setup(idx, bar, prev, bars, indicators, trend_now, trend_then):
            signal = "short"
        elif self._long_setup(idx, bar, prev, bars, indicators, trend_now, trend_then):
            signal = "long"
        if signal == "long" and self.params.direction == "short_only":
            return None
        if signal == "short" and self.params.direction == "long_only":
            return None
        return signal

    def components(self, idx: int, bars: List[Bar], indicators: Dict[str, List[float]]) -> Dict[str, bool]:
        """与做空开仓完全相同的分层条件，供漏斗诊断复用，避免另写一套规则。"""
        bar = bars[idx]
        prev = bars[idx - 1]
        lookback = self.params.trend_slope_lookback
        trend_now = indicators["ema_trend"][idx]
        trend_then = indicators["ema_trend"][idx - lookback]
        pressure = self._touched(idx - 1, bars, indicators, above=True) or self._touched(idx - 2, bars, indicators, above=True)
        rsi_hot = indicators["rsi"][idx - 1] >= self.params.rsi_threshold or indicators["rsi"][idx - 2] >= self.params.rsi_threshold
        bearish = bar.close < bar.open
        weakened = bar.close < prev.low or abs(bar.close - bar.open) < abs(prev.close - prev.open)
        volume_ok = bar.volume >= prev.volume
        return {
            "trend": bar.close < trend_now and trend_now < trend_then,
            "daily": bool(indicators["daily_short_ok"][idx]),
            "pressure": pressure,
            "rsi": rsi_hot,
            "pressure_rsi": pressure and rsi_hot,
            "bearish": bearish,
            "weakened": weakened,
            "volume_ok": volume_ok,
            "confirm": bearish and weakened and volume_ok,
        }

    def _short_setup(self, idx, bar, prev, bars, indicators, trend_now, trend_then) -> bool:
        flags = self.components(idx, bars, indicators)
        return flags["trend"] and flags["daily"] and flags["pressure_rsi"] and flags["confirm"]

    def _long_setup(self, idx, bar, prev, bars, indicators, trend_now, trend_then) -> bool:
        touched = self._touched(idx - 1, bars, indicators, above=False) or self._touched(idx - 2, bars, indicators, above=False)
        cold_level = 100.0 - self.params.rsi_threshold
        cold = indicators["rsi"][idx - 1] <= cold_level or indicators["rsi"][idx - 2] <= cold_level
        bullish = bar.close > bar.open
        strengthened = bar.close > prev.high or abs(bar.close - bar.open) < abs(prev.close - prev.open)
        volume_ok = bar.volume >= prev.volume
        return (
            bar.close > trend_now
            and trend_now > trend_then
            and touched
            and cold
            and bullish
            and strengthened
            and volume_ok
            and bool(indicators["daily_long_ok"][idx])
        )

    @staticmethod
    def _touched(idx: int, bars: List[Bar], indicators: Dict[str, List[float]], above: bool) -> bool:
        if idx < 0:
            return False
        ema = indicators["ema_slow"][idx]
        return bars[idx].high >= ema if above else bars[idx].low <= ema
