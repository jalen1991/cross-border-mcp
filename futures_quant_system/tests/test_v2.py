import unittest
from config.contracts import get_contract
from core.risk_manager import RiskConfig, RiskManager
from engine.backtester import FuturesBacktester
from strategies.base import Bar, BaseStrategy
from strategies.rally_short import RallyShortParams, RallyShortStrategy, bar_session_date
from tools.walk_forward import SearchParams, acceptance, run_window, select_params, window_bounds


def bar(stamp: str, price: float, high: float | None = None, low: float | None = None) -> Bar:
    return Bar(stamp, price, price if high is None else high, price if low is None else low, price, 100)


class ScriptedShort(BaseStrategy):
    name = "scripted"

    def prepare_indicators(self, bars):
        return {"atr": [10.0] * len(bars)}

    def generate_signal(self, idx, bars, indicators):
        return "short" if idx == 3 else None


class TestV2RiskAndExecution(unittest.TestCase):
    def setUp(self):
        self.spec = get_contract("RB2705")
        self.risk = RiskConfig(fixed_lots=1, max_loss_rmb=100000, slippage_ticks=0, trailing_trigger_r=1.2)
        self.bars = [bar(f"2026-05-{day:02d} 10:00:00", 3000) for day in range(1, 5)]

    def execute(self, extra, risk=None):
        engine = FuturesBacktester(self.spec, ScriptedShort(), risk or self.risk, 30000)
        return engine.run(self.bars + extra)

    def test_same_bar_extreme_does_not_move_stop_before_trigger_check(self):
        # 旧逻辑会先把止损从 3018 收到约 3008，并被本根最高价 3010 触发。
        result = self.execute([bar("2026-05-05 10:00:00", 3000, high=3010, low=2990), bar("2026-05-06 10:00:00", 3000)])
        self.assertEqual(result.trades[0].exit_date, "2026-05-06 10:00:00")
        self.assertEqual(result.trades[0].reason, "期末平仓")

    def test_same_bar_stop_and_target_uses_stop(self):
        result = self.execute([bar("2026-05-05 10:00:00", 3000, high=3025, low=2950)])
        self.assertEqual(result.trade_count, 1)
        self.assertEqual(result.trades[0].reason, "ATR止损")
        self.assertEqual(result.trades[0].exit_price, 3018)

    def test_trailing_waits_for_one_point_two_r_then_moves_to_profit_side(self):
        half_r = self.execute([
            bar("2026-05-05 10:00:00", 2990, high=2995, low=2990),
            bar("2026-05-06 10:00:00", 3000, high=3018, low=2998),
        ])
        self.assertEqual(half_r.trades[0].reason, "ATR止损")
        activated = self.execute([
            bar("2026-05-05 10:00:00", 2978, high=2985, low=2978),
            bar("2026-05-06 10:00:00", 2996, high=2996, low=2990),
        ])
        self.assertEqual(activated.trades[0].reason, "移动止盈")
        self.assertLess(activated.trades[0].exit_price, 3000)

    def test_fixed_lot_loss_cap_and_trade_start(self):
        manager = RiskManager(self.spec, RiskConfig(fixed_lots=1, max_loss_rmb=500))
        self.assertEqual(manager.calc_position_size(30000, 3000, 50), 1)
        self.assertEqual(manager.calc_position_size(30000, 3000, 51), 0)
        self.assertEqual(self.execute([bar("2026-05-05 10:00:00", 3000)], RiskConfig(fixed_lots=1, max_loss_rmb=500)).trade_count, 1)
        blocked = FuturesBacktester(self.spec, ScriptedShort(), RiskConfig(fixed_lots=1, max_loss_rmb=100), 30000)
        self.assertEqual(blocked.run(self.bars + [bar("2026-05-05 10:00:00", 3000)]).trade_count, 0)
        delayed = FuturesBacktester(self.spec, ScriptedShort(), self.risk, 30000)
        self.assertEqual(delayed.run(self.bars + [bar("2026-05-05 10:00:00", 3000)], trade_start_index=5).trade_count, 0)

    def test_short_signal_requires_trend_touch_rsi_and_confirmation(self):
        params = RallyShortParams(trend_ma_period=5, trend_slope_lookback=2, use_daily_filter=False, rsi_threshold=60)
        strategy = RallyShortStrategy(params)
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
        self.assertEqual(strategy.generate_signal(6, bars, indicators), "short")
        bars[6] = Bar(bars[6].date, bars[6].open, bars[6].high, bars[6].low, bars[6].close, 50)
        self.assertIsNone(strategy.generate_signal(6, bars, indicators))
        bars[6] = Bar(bars[6].date, bars[6].open, bars[6].high, bars[6].low, bars[6].close, 100)
        indicators["rsi"][4] = indicators["rsi"][5] = 50
        self.assertIsNone(strategy.generate_signal(6, bars, indicators))
        self.assertEqual(str(bar_session_date("2026-12-18 22:00:00")), "2026-12-21")
        self.assertEqual(str(bar_session_date("2026-12-18 15:00:00")), "2026-12-18")
        daily = RallyShortStrategy(RallyShortParams(use_daily_filter=True, daily_ema_period=2))
        sessions = [
            Bar("2026-12-17 15:00:00", 110, 110, 110, 110, 1),
            Bar("2026-12-17 22:00:00", 90, 90, 90, 90, 1),
            Bar("2026-12-18 15:00:00", 90, 90, 90, 90, 1),
            Bar("2026-12-18 22:00:00", 80, 80, 80, 80, 1),
        ]
        flags = daily.prepare_indicators(sessions)["daily_short_ok"]
        self.assertEqual(flags, [False, False, False, True])


class TestWalkForwardRules(unittest.TestCase):
    def test_split_acceptance_and_small_grid(self):
        bars = []
        for month, days in (("2026-09", 2), ("2026-10", 2), ("2026-12", 1)):
            for day in range(1, days + 1):
                bars.append(bar(f"{month}-{day:02d} 10:00:00", 3000))
        start, end = window_bounds(bars)
        self.assertEqual(bars[start].date[:7], "2026-10")
        self.assertEqual(end, len(bars))
        positive = type("R", (), {"net_pnl": 1, "max_drawdown_pct": 7.9, "trade_count": 6})()
        stressed = type("R", (), {"net_pnl": 0})()
        self.assertTrue(all(acceptance(positive, stressed).values()))
        stressed.net_pnl = -1
        self.assertFalse(acceptance(positive, stressed)["2跳滑点下不亏损"])
        params, result, robust = select_params(
            [bar(f"2026-09-{i:02d} 10:00:00", 3000) for i in range(1, 12)],
            stops=(1.6,), rsi_levels=(60,), trails=(1.2,),
        )
        self.assertEqual(params, SearchParams(1.6, 60, 1.2))
        self.assertFalse(robust)
        self.assertGreaterEqual(result.trade_count, 0)
        self.assertEqual(run_window(bars, params, 2, start).initial_capital, 30000)
