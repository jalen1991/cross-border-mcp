import unittest
from datetime import datetime, timedelta
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import Mock, patch

from config.contracts import get_contract
from strategies.base import Bar
from strategies.rally_short import RallyShortParams, RallyShortStrategy
from tools.blind_validation import combine_curves, evaluate, format_table
from tools.fetch_akshare_data import BEIJING
from tools.fetch_market_data import fetch_symbol, select_active, select_forward, stitch_bars
from tools.locked_v2 import CAPITAL, FIXED_LOTS, MAX_LOSS_RMB, RSI_THRESHOLD, STOP_ATR_MULT, TRAILING_TRIGGER_R, spec_for_symbol
from tools.signal_funnel import CONFIRM_STEPS, LAYERS, BarAudit, loss_per_lot, window_report


def bar(stamp: str, close: float = 100, volume: float = 10, high: float | None = None, low: float | None = None, open_: float | None = None) -> Bar:
    return Bar(stamp, close if open_ is None else open_, close if high is None else high, close if low is None else low, close, volume)


class TestLockedDiagnostics(unittest.TestCase):
    def test_locked_values_and_loss_boundary(self):
        self.assertEqual((STOP_ATR_MULT, RSI_THRESHOLD, TRAILING_TRIGGER_R, FIXED_LOTS, MAX_LOSS_RMB, CAPITAL), (1.8, 55.0, 1.2, 1, 500.0, 30000.0))
        spec = get_contract("RB2705")
        self.assertEqual(loss_per_lot(spec, 50 / 1.8), 500)
        self.assertGreater(loss_per_lot(spec, 51 / 1.8), 500)
        self.assertEqual(spec_for_symbol("FG0").multiplier, 20)
        self.assertEqual(spec_for_symbol("SA2705").code, "SA2705")

    def test_components_match_the_locked_short_signal(self):
        strategy = RallyShortStrategy(RallyShortParams(trend_ma_period=5, trend_slope_lookback=2, use_daily_filter=False, rsi_threshold=55))
        bars = [bar(f"2026-06-{i:02d}", 100) for i in range(1, 8)]
        bars[4] = Bar("2026-06-05", 100, 106, 99, 105, 100)
        bars[5] = Bar("2026-06-06", 104, 106, 99, 104, 100)
        bars[6] = Bar("2026-06-07", 104, 104, 96, 97, 100)
        indicators = {
            "ema_trend": [104, 104, 104, 103, 102, 101, 100],
            "ema_slow": [100] * 7,
            "rsi": [50, 50, 50, 50, 65, 62, 55],
            "atr": [5] * 7,
            "daily_short_ok": [True] * 7,
            "daily_long_ok": [False] * 7,
        }
        flags = strategy.components(6, bars, indicators)
        self.assertTrue(all(flags[key] for _, key in LAYERS if key != "risk"))
        self.assertEqual(strategy.generate_signal(6, bars, indicators), "short")
        bars[6] = Bar(bars[6].date, bars[6].open, bars[6].high, bars[6].low, bars[6].close, 50)
        blocked = strategy.components(6, bars, indicators)
        self.assertTrue(blocked["bearish"] and blocked["weakened"])
        self.assertFalse(blocked["confirm"])
        self.assertIsNone(strategy.generate_signal(6, bars, indicators))

    def test_december_funnel_counts_the_first_blocker(self):
        bars = [
            bar("2026-11-30 10:00:00"),
            bar("2026-12-01 10:00:00"),
            bar("2026-12-02 10:00:00"),
            bar("2026-12-03 10:00:00"),
        ]
        passed = {key: True for _, key in LAYERS}
        passed.update({key: True for _, key in CONFIRM_STEPS})
        trend_fail = dict(passed, trend=False)
        confirm_fail = dict(passed, confirm=False, weakened=False)
        audits = [
            BarAudit(trend_fail, 100),
            BarAudit(trend_fail, 100),
            BarAudit(confirm_fail, 100),
            BarAudit(passed, 100),
        ]
        report = window_report("2026-12", bars, audits, "2026-12")
        self.assertEqual(report.evaluated, 3)
        self.assertEqual(report.stopped["trend"], 1)
        self.assertEqual(report.stopped["confirm"], 1)
        self.assertEqual(report.cleared, 1)
        self.assertEqual(report.confirm_stopped["weakened"], 1)
        self.assertEqual(report.reached["risk"], 1)


class TestBlindAndStitch(unittest.TestCase):
    def test_roll_uses_the_previous_session_volume(self):
        first = [
            bar("2024-01-02 10:00:00", 100, 50),
            bar("2024-01-02 15:00:00", 100, 50),
            bar("2024-01-03 10:00:00", 100, 5),
            bar("2024-01-03 15:00:00", 100, 5),
            bar("2024-01-04 10:00:00", 100, 1),
        ]
        second = [
            bar("2024-01-03 10:00:00", 200, 20),
            bar("2024-01-03 15:00:00", 200, 20),
            bar("2024-01-04 10:00:00", 200, 30),
            bar("2024-01-04 15:00:00", 200, 30),
        ]
        self.assertEqual(select_active(["RB2505", "RB2510"], {"RB2505": 5, "RB2510": 5}), "RB2510")
        order = ["RB2505", "RB2510"]
        self.assertEqual(select_forward("RB2510", order, {"RB2505": 99, "RB2510": 1}, order), "RB2510")
        bars, rolls = stitch_bars([("RB2505", first), ("RB2510", second)], keep_days=3650)
        self.assertEqual([item.close for item in bars], [100, 100, 100, 100, 200, 200])
        self.assertEqual(rolls[0][1], "RB2505")
        self.assertEqual(rolls[-1][1], "RB2510")
        self.assertEqual(bars[-1].date[:10], "2024-01-04")

    def test_stitch_keeps_the_recent_two_years(self):
        old = [bar(f"2024-01-{day:02d} 10:00:00") for day in range(1, 32)]
        recent = [bar(f"2026-11-{day:02d} 10:00:00", 300) for day in range(1, 31)]
        recent += [bar(f"2026-12-{day:02d} 10:00:00", 300) for day in range(1, 18)]
        bars, _ = stitch_bars([("RB2505", old + recent)], keep_days=60)
        self.assertGreaterEqual(len(bars), 30)
        self.assertTrue(all(item.date.startswith("2026-") for item in bars))

    def test_portfolio_curve_carries_each_account(self):
        combined, drawdown, when = combine_curves([
            (("2026-12-01", 30000), ("2026-12-02", 29000)),
            (("2026-12-02", 30000), ("2026-12-03", 28000)),
        ])
        self.assertEqual(combined[0], ("2026-12-01", 60000))
        self.assertEqual(combined[1], ("2026-12-02", 59000))
        self.assertEqual(combined[2], ("2026-12-03", 57000))
        self.assertAlmostEqual(drawdown, 3000 / 60000 * 100)
        self.assertEqual(when, "2026-12-03")
        row = evaluate("RB0", [bar(f"2026-05-{day:02d} 10:00:00", 3000) for day in range(1, 32)], get_contract("RB2705"), False)
        self.assertEqual(row.trades, 0)
        self.assertIn("RB0", format_table([row]))
        self.assertIn("0.00%", format_table([row]))

    def test_fetch_writes_60m_without_touching_another_folder(self):
        cutoff = datetime(2026, 12, 18, 10, 58, tzinfo=BEIJING)
        hours = []
        for offset in range(31):
            day = (cutoff.date() - timedelta(days=offset)).isoformat()
            hours.append(dict(datetime=f"{day} 10:00:00", open="3000", high="3002", low="2998", close="3001", volume="100", hold="1"))
        hours.append(dict(hours[0], datetime="2026-12-18 11:15:00"))
        ak = Mock()
        ak.futures_zh_min_sina.return_value.to_dict.return_value = hours
        with TemporaryDirectory() as folder, patch("builtins.print"):
            path = fetch_symbol(ak, "RB0", cutoff, Path(folder))
            self.assertEqual(path.name, "rb0_60m.csv")
            self.assertTrue((Path(folder) / "rb0_1h.csv").exists())
            self.assertIn("2026-12-18 10:00:00", path.read_text(encoding="utf-8"))
            self.assertNotIn("11:15:00", path.read_text(encoding="utf-8"))
