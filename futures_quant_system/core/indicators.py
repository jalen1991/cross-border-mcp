from typing import List, Optional, Sequence, Tuple
import math


def round_to_tick(price: float, tick_size: float) -> float:
    return round(price / tick_size) * tick_size


def calc_ema(values: Sequence[float], period: int) -> List[float]:
    if not values:
        return []
    k = 2.0 / (period + 1)
    out = [float(values[0])]
    prev = float(values[0])
    for v in values[1:]:
        prev = float(v) * k + prev * (1.0 - k)
        out.append(prev)
    return out


def calc_sma(values: Sequence[float], period: int) -> List[Optional[float]]:
    out: List[Optional[float]] = [None] * len(values)
    running = 0.0
    for i, v in enumerate(values):
        running += float(v)
        if i >= period:
            running -= float(values[i - period])
        if i >= period - 1:
            out[i] = running / period
    return out


def calc_rsi(closes: Sequence[float], period: int = 10) -> List[float]:
    n = len(closes)
    out = [50.0] * n
    avg_gain = 0.0
    avg_loss = 0.0
    for i in range(1, n):
        diff = closes[i] - closes[i - 1]
        gain = diff if diff > 0 else 0.0
        loss = -diff if diff < 0 else 0.0
        if i <= period:
            avg_gain += gain / period
            avg_loss += loss / period
        else:
            avg_gain = (avg_gain * (period - 1) + gain) / period
            avg_loss = (avg_loss * (period - 1) + loss) / period
        if i >= period:
            out[i] = 100.0 if avg_loss == 0 else 100.0 - (100.0 / (1.0 + avg_gain / avg_loss))
    return out


def calc_atr(highs: Sequence[float], lows: Sequence[float], closes: Sequence[float], period: int = 14) -> List[float]:
    n = len(closes)
    out = [0.0] * n
    trs: List[float] = []
    for i in range(n):
        if i == 0:
            tr = highs[i] - lows[i]
        else:
            tr = max(highs[i] - lows[i], abs(highs[i] - closes[i - 1]), abs(lows[i] - closes[i - 1]))
        trs.append(tr)
        if i == 0:
            out[i] = tr
        elif i < period:
            out[i] = sum(trs) / (i + 1)
        else:
            out[i] = (out[i - 1] * (period - 1) + tr) / period
    return out


def calc_bollinger(closes: Sequence[float], period: int = 20, mult: float = 2.0) -> Tuple[List[Optional[float]], List[Optional[float]], List[Optional[float]]]:
    mid = calc_sma(closes, period)
    upper: List[Optional[float]] = [None] * len(closes)
    lower: List[Optional[float]] = [None] * len(closes)
    for i in range(period - 1, len(closes)):
        m = mid[i]
        assert m is not None
        variance = sum((closes[j] - m) ** 2 for j in range(i - period + 1, i + 1)) / period
        std = math.sqrt(variance)
        upper[i] = m + mult * std
        lower[i] = m - mult * std
    return mid, upper, lower
