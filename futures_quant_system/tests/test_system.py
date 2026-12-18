import unittest
from pathlib import Path
from config.contracts import get_contract
from core.risk_manager import RiskConfig, RiskManager
from engine.backtester import FuturesBacktester, load_bars_from_csv
from strategies.rally_short import RallyShortParams, RallyShortStrategy


class TestFuturesQuantSystem(unittest.TestCase):
    def test_contract_specs(self):
        rb = get_contract("RB2705")
        self.assertEqual(rb.multiplier, 10)
        self.assertEqual(rb.tick_size, 1.0)
        fg = get_contract("FG2705")
        self.assertEqual(fg.multiplier, 20)

    def test_position_sizing_dual_cap(self):
        rb = get_contract("RB2705")
        rm = RiskManager(rb, RiskConfig(risk_per_trade_pct=0.015, max_margin_ratio_pct=0.30))
        # Equity 100,000 -> 1.5% risk = 1,500; stop_dist=50 -> loss/lot=500 -> 3 lots by risk
        # Margin/lot = 3000 * 10 * 0.10 = 3,000; 30% margin cap = 30,000 -> 10 lots by margin
        lots = rm.calc_position_size(equity=100000, entry_price=3000, stop_distance=50)
        self.assertEqual(lots, 3)

    def test_circuit_breaker(self):
        rb = get_contract("RB2705")
        rm = RiskManager(rb, RiskConfig(max_consec_losses=2, cooldown_bars=3))
        self.assertFalse(rm.record_trade_result(-500))
        self.assertTrue(rm.record_trade_result(-500))
        self.assertEqual(rm.breaker_triggers, 1)
        self.assertFalse(rm.can_open_trade())

    def test_end_to_end_backtest(self):
        csv_path = Path(__file__).resolve().parent.parent / "data" / "sample_rb2705_1h.csv"
        bars = load_bars_from_csv(csv_path)
        rb = get_contract("RB2705")
        bt = FuturesBacktester(rb, RallyShortStrategy(RallyShortParams(direction="short_only")), RiskConfig(), 100000.0)
        res = bt.run(bars)
        self.assertEqual(len(res.equity_curve), len(bars))
        self.assertGreater(res.final_equity, 0)


if __name__ == "__main__":
    unittest.main()
