import os
import sys
import types
import unittest
from collections import namedtuple
from datetime import datetime, timedelta
from pathlib import Path
from unittest.mock import patch

from engine.backtester import load_bars_from_csv
from live.tqsdk_runner import BEIJING, LIVE_HISTORY_BARS, klines_to_bars, parse_close_stamp, run_live
from strategies.base import Bar
from tools.locked_v2 import locked_strategy

ROOT = Path(__file__).resolve().parents[1]
Row = namedtuple("Row", "datetime open high low close volume")


def to_tq_rows(bars, seconds=3600):
    """把回测 CSV 的收盘时刻还原成 TqSdk 的开始时刻（UTC 纳秒）。"""
    rows = []
    for bar in bars:
        end = datetime.fromisoformat(bar.date).replace(tzinfo=BEIJING)
        start_ns = int((end - timedelta(seconds=seconds)).timestamp()) * 1_000_000_000
        rows.append(Row(start_ns, bar.open, bar.high, bar.low, bar.close, bar.volume))
    return rows


class TestTqsdkBars(unittest.TestCase):
    def setUp(self):
        raw = load_bars_from_csv(ROOT / "data" / "sample_rb2705_1h.csv")
        self.csv_bars = [
            Bar(datetime.fromisoformat(b.date).strftime("%Y-%m-%d %H:%M:%S"), b.open, b.high, b.low, b.close, b.volume)
            for b in raw
        ]
        self.rows = to_tq_rows(self.csv_bars)

    def test_dates_match_the_backtest_close_time(self):
        live = klines_to_bars(self.rows, 3600)
        self.assertEqual([b.date for b in live], [b.date for b in self.csv_bars])
        self.assertEqual(parse_close_stamp(live[-1].date), datetime(2026, 11, 30, 22, 0))
        night = klines_to_bars([Row(int(datetime(2026, 12, 18, 21, 0, tzinfo=BEIJING).timestamp()) * 10**9, 1, 1, 1, 1, 1)], 3600)
        self.assertEqual(night[0].date, "2026-12-18 22:00:00")

    def test_daily_filter_matches_backtest_in_paper_trading(self):
        strategy = locked_strategy()
        expected = strategy.prepare_indicators(self.csv_bars)["daily_short_ok"]
        live = strategy.prepare_indicators(klines_to_bars(self.rows, 3600))["daily_short_ok"]
        self.assertEqual(live, expected)
        self.assertIn(False, expected)
        numeric = [Bar(str(row.datetime), row.open, row.high, row.low, row.close, row.volume) for row in self.rows]
        self.assertNotIn(False, strategy.prepare_indicators(numeric)["daily_short_ok"])


class FakeFrame:
    def __init__(self, rows):
        self.rows = rows

    @property
    def iloc(self):
        return self

    def __getitem__(self, key):
        return FakeFrame(self.rows[key]) if isinstance(key, slice) else self.rows[key]

    def itertuples(self):
        return iter(self.rows)


class Finished(Exception):
    pass


def fake_tqsdk(rows, warmup):
    calls = {"volumes": [], "balance": None, "closed": False, "data_length": None}
    frame = FakeFrame(list(rows[:warmup]))
    pending = list(rows[warmup:])

    class TqApi:
        def __init__(self, account, auth):
            calls["balance"] = account.init_balance

        def get_kline_serial(self, symbol, seconds, data_length):
            calls["data_length"] = data_length
            return frame

        def get_account(self):
            return types.SimpleNamespace(balance=30000.0)

        def wait_update(self):
            if not pending:
                raise Finished
            frame.rows.append(pending.pop(0))

        def is_changing(self, row, field):
            return True

        def close(self):
            calls["closed"] = True

    class TargetPosTask:
        def __init__(self, api, symbol):
            pass

        def set_target_volume(self, volume):
            calls["volumes"].append(volume)

    module = types.SimpleNamespace(
        TqApi=TqApi,
        TqAuth=lambda user, password: (user, password),
        TqSim=lambda init_balance: types.SimpleNamespace(init_balance=init_balance),
        TargetPosTask=TargetPosTask,
    )
    return module, calls


class TestPaperLoop(unittest.TestCase):
    WARMUP = 70

    def setUp(self):
        raw = load_bars_from_csv(ROOT / "data" / "sample_rb2705_1h.csv")
        self.bars = [Bar(datetime.fromisoformat(b.date).strftime("%Y-%m-%d %H:%M:%S"), b.open, b.high, b.low, b.close, b.volume) for b in raw]

    def run_paper(self):
        module, calls = fake_tqsdk(to_tq_rows(self.bars), self.WARMUP)
        env = {"TQ_USER": "demo-user", "TQ_PASSWORD": "demo-pass"}
        with patch.dict(sys.modules, {"tqsdk": module}), patch.dict(os.environ, env), patch("builtins.print") as printed:
            with self.assertRaises(Finished):
                run_live("RB2705")
        return calls, "\n".join(str(call.args[0]) for call in printed.call_args_list)

    def backtest_entries(self):
        from config.contracts import get_contract
        from engine.backtester import FuturesBacktester
        from tools.locked_v2 import locked_risk, locked_strategy

        # 模拟盘每次看到的是“到上一根为止”的 K 线，对应回测从第 WARMUP 根之后才开始交易。
        result = FuturesBacktester(get_contract("RB2705"), locked_strategy(), locked_risk(1), 30000).run(self.bars, self.WARMUP - 1)
        return result

    def test_sample_stops_exceed_500_so_paper_stays_flat(self):
        calls, text = self.run_paper()
        self.assertTrue(calls["closed"])
        self.assertEqual(calls["balance"], 30000)
        self.assertEqual(calls["data_length"], LIVE_HISTORY_BARS)
        self.assertEqual(calls["volumes"], [])
        self.assertEqual(self.backtest_entries().trade_count, 0)
        self.assertIn("RSI 55", text)
        self.assertIn("固定 1 手", text)
        self.assertNotIn("demo-pass", text)

    def test_entries_and_exits_follow_the_backtest_when_the_cap_allows(self):
        with patch("tools.locked_v2.MAX_LOSS_RMB", 1000.0):
            calls, _ = self.run_paper()
            expected = self.backtest_entries()
        self.assertGreater(expected.trade_count, 0)
        self.assertTrue(set(calls["volumes"]) <= {-1, 0})
        self.assertEqual(calls["volumes"].count(-1), expected.trade_count)
        self.assertEqual(calls["volumes"][0], -1)
