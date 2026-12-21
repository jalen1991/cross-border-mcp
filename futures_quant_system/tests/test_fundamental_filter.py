import unittest
from datetime import datetime
from pathlib import Path
from tempfile import TemporaryDirectory

from config.contracts import get_contract
from core.fundamental_filter import (
    FundamentalConfig,
    FundamentalFilter,
    FundamentalSnapshot,
    default_csv_path,
    load_snapshots,
)
from core.risk_manager import RiskConfig
from engine.backtester import FuturesBacktester
from live.tqsdk_runner import bar_close_time
from strategies.base import Bar, BaseStrategy

ROOT = Path(__file__).resolve().parents[1]
HEADER = "date,symbol,spot_price,futures_price,inventory,cash_cost,consecutive_destock_weeks\n"


def snap(stamp: str, spot=None, cost=None, weeks=None) -> FundamentalSnapshot:
    return FundamentalSnapshot(datetime.fromisoformat(stamp), "RB", spot, 3000.0, 500.0, cost, weeks)


class ScriptedShort(BaseStrategy):
    name = "scripted"

    def prepare_indicators(self, bars):
        return {"atr": [10.0] * len(bars)}

    def generate_signal(self, idx, bars, indicators):
        return "short" if idx == 3 else None


class TestFundamentalRules(unittest.TestCase):
    def test_deep_backwardation_blocks(self):
        gate = FundamentalFilter([snap("2026-12-01 15:00:00", spot=3200, cost=2500, weeks=0)])
        allowed, reason = gate.allow_short("2026-12-02 10:00:00", 3000)
        self.assertFalse(allowed)
        self.assertTrue(reason.startswith("deep_backwardation"))
        allowed, reason = gate.allow_short("2026-12-02 10:00:00", 3020)
        self.assertTrue(allowed, reason)
        self.assertTrue(reason.startswith("pass"))

    def test_below_cash_cost_blocks(self):
        gate = FundamentalFilter([snap("2026-12-01 15:00:00", spot=3000, cost=3200, weeks=0)])
        allowed, reason = gate.allow_short("2026-12-02 10:00:00", 3000)
        self.assertFalse(allowed)
        self.assertTrue(reason.startswith("below_cash_cost"))
        self.assertTrue(gate.allow_short("2026-12-02 10:00:00", 3040)[0])

    def test_destock_with_backwardation_blocks(self):
        gate = FundamentalFilter([snap("2026-12-01 15:00:00", spot=3100, cost=2500, weeks=3)])
        allowed, reason = gate.allow_short("2026-12-02 10:00:00", 3000)
        self.assertFalse(allowed)
        self.assertTrue(reason.startswith("destock_backwardation"))
        two_weeks = FundamentalFilter([snap("2026-12-01 15:00:00", spot=3100, cost=2500, weeks=2)])
        self.assertTrue(two_weeks.allow_short("2026-12-02 10:00:00", 3000)[0])
        small_basis = FundamentalFilter([snap("2026-12-01 15:00:00", spot=3060, cost=2500, weeks=5)])
        self.assertTrue(small_basis.allow_short("2026-12-02 10:00:00", 3000)[0])

    def test_thresholds_are_configurable(self):
        loose = FundamentalFilter(
            [snap("2026-12-01 15:00:00", spot=3200, cost=2500, weeks=0)],
            FundamentalConfig(max_basis_rate=0.08),
        )
        self.assertTrue(loose.allow_short("2026-12-02 10:00:00", 3000)[0])


class TestNoLookAhead(unittest.TestCase):
    def setUp(self):
        self.gate = FundamentalFilter([
            snap("2026-12-01 15:00:00", spot=3000, cost=2500, weeks=0),
            snap("2026-12-08 16:00:00", spot=3300, cost=2500, weeks=0),
        ])

    def test_uses_latest_snapshot_at_or_before_bar_time(self):
        self.assertEqual(self.gate.snapshot_at("2026-12-08 15:00:00").spot_price, 3000)
        self.assertTrue(self.gate.allow_short("2026-12-08 15:00:00", 3000)[0])
        self.assertEqual(self.gate.snapshot_at("2026-12-08 16:00:00").spot_price, 3300)
        self.assertFalse(self.gate.allow_short("2026-12-08 16:00:00", 3000)[0])
        self.assertFalse(self.gate.allow_short("2026-12-08 22:00:00", 3000)[0])

    def test_nothing_before_first_release_is_missing_data(self):
        allowed, reason = self.gate.allow_short("2026-12-01 14:00:00", 3000)
        self.assertTrue(allowed)
        self.assertTrue(reason.startswith("missing_data"))

    def test_date_only_rows_are_available_after_the_close(self):
        with TemporaryDirectory() as folder:
            path = Path(folder) / "fundamentals_rb.csv"
            path.write_text(HEADER + "2026-12-08,RB2705,3300,3000,500,2500,0\n", encoding="utf-8")
            gate = FundamentalFilter.from_csv("RB2705", path)
        self.assertIsNone(gate.snapshot_at("2026-12-08 10:00:00"))
        self.assertIsNotNone(gate.snapshot_at("2026-12-08 15:00:00"))
        self.assertIsNotNone(gate.snapshot_at("2026-12-08"))
        self.assertFalse(gate.allow_short("2026-12-08 21:00:00", 3000)[0])

    def test_backtest_uses_only_released_rows(self):
        bars = [Bar(f"2026-12-0{day} 10:00:00", 3000, 3000, 3000, 3000, 1) for day in range(1, 7)]
        released_after_signal = FundamentalFilter([snap("2026-12-04 10:00:01", spot=3300, cost=2500, weeks=0)])
        result = self.run_engine(bars, released_after_signal)
        self.assertEqual(result.trade_count, 1)
        self.assertEqual(result.fundamental_blocks, 0)
        self.assertEqual(result.fundamental_missing, 1)
        released_at_signal = FundamentalFilter([snap("2026-12-04 10:00:00", spot=3300, cost=2500, weeks=0)])
        result = self.run_engine(bars, released_at_signal)
        self.assertEqual(result.trade_count, 0)
        self.assertEqual(result.fundamental_blocks, 1)
        self.assertEqual(result.fundamental_block_reasons, {"deep_backwardation": 1})

    @staticmethod
    def run_engine(bars, gate):
        risk = RiskConfig(fixed_lots=1, max_loss_rmb=500, slippage_ticks=0)
        return FuturesBacktester(get_contract("RB2705"), ScriptedShort(), risk, 30000, gate).run(bars)


class TestMissingAndInvalidData(unittest.TestCase):
    def test_missing_csv_allows_and_marks_missing_data(self):
        with TemporaryDirectory() as folder:
            gate = FundamentalFilter.from_csv("SA2705", Path(folder) / "fundamentals_sa.csv")
        self.assertEqual(gate.snapshots, [])
        allowed, reason = gate.allow_short("2026-12-18 10:00:00", 1200)
        self.assertTrue(allowed)
        self.assertTrue(reason.startswith("missing_data"))
        self.assertEqual(default_csv_path("SA2705").name, "fundamentals_sa.csv")

    def test_blank_fields_skip_only_their_rules(self):
        no_spot = FundamentalFilter([snap("2026-12-01 15:00:00", spot=None, cost=3200, weeks=4)])
        allowed, reason = no_spot.allow_short("2026-12-02 10:00:00", 3000)
        self.assertFalse(allowed)
        self.assertTrue(reason.startswith("below_cash_cost"))
        nothing = FundamentalFilter([snap("2026-12-01 15:00:00")])
        allowed, reason = nothing.allow_short("2026-12-02 10:00:00", 3000)
        self.assertTrue(allowed)
        self.assertIn("spot_price", reason)
        self.assertTrue(reason.startswith("missing_data"))

    def test_templates_load_as_empty_and_bad_files_fail(self):
        for name, symbol in (("fundamentals_rb_template.csv", "RB2705"), ("fundamentals_sa_template.csv", "SA2705")):
            self.assertEqual(load_snapshots(ROOT / "data" / name, symbol), [])
        with TemporaryDirectory() as folder:
            path = Path(folder) / "fundamentals_rb.csv"
            path.write_text(HEADER + "2026-12-08,RB,3300,,,,\n2026-12-01,RB,3300,,,,\n", encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "升序"):
                load_snapshots(path, "RB2705")
            path.write_text(HEADER + "2026-12-08,SA,1200,,,,\n", encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "不是 RB2705"):
                load_snapshots(path, "RB2705")
            path.write_text(HEADER + "2026-12-08,RB,abc,,,,\n", encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "不是数字"):
                load_snapshots(path, "RB2705")

    def test_default_backtest_has_no_fundamental_counts(self):
        bars = [Bar(f"2026-12-0{day} 10:00:00", 3000, 3000, 3000, 3000, 1) for day in range(1, 7)]
        result = TestNoLookAhead.run_engine(bars, None)
        self.assertEqual(result.trade_count, 1)
        self.assertEqual((result.fundamental_blocks, result.fundamental_missing, result.fundamental_block_reasons), (0, 0, {}))

    def test_live_checks_the_bar_close_in_beijing(self):
        start_ns = int(datetime.fromisoformat("2026-12-18T01:00:00+00:00").timestamp() * 1e9)
        self.assertEqual(bar_close_time(start_ns, 3600), datetime(2026, 12, 18, 10, 0))
