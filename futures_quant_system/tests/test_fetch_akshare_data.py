import unittest
from datetime import datetime, timedelta
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import Mock, patch

from engine.backtester import load_bars_from_csv
from tools.fetch_akshare_data import BEIJING, fetch_csv, normalize_bars


class TestAkshareData(unittest.TestCase):
    def setUp(self):
        self.cutoff = datetime(2026, 12, 18, 10, 58, tzinfo=BEIJING)
        self.daily = [
            dict(date=(self.cutoff.date() - timedelta(days=i)).isoformat(),
                 open="896", high="900", low="894", close="899", volume="100")
            for i in range(31)
        ]

    def test_daily_sorted_deduplicated_and_readable_by_engine(self):
        ak = Mock()
        ak.futures_zh_daily_sina.return_value.to_dict.return_value = self.daily + [self.daily[-1]]
        with TemporaryDirectory() as folder, patch("builtins.print"):
            fetch_csv(ak, "FG2705", "1d", self.cutoff, Path(folder))
            ak.futures_zh_daily_sina.assert_called_once_with(symbol="FG2705")
            bars = load_bars_from_csv(Path(folder) / "fg2705_1d.csv")
        self.assertEqual(len(bars), 30)
        self.assertEqual(bars[0].date, "2026-11-18")
        self.assertEqual(bars[-1].date, "2026-12-17")
        self.assertEqual(bars[-1].volume, 100)
        self.assertEqual(len(normalize_bars(self.daily, "1d", self.cutoff.replace(hour=15))), 31)

    def test_hourly_keeps_night_session_but_not_unfinished_bar(self):
        ak = Mock()
        hours = [dict(row, datetime=row["date"] + " 10:00:00") for row in self.daily]
        hours.extend([
            dict(self.daily[0], datetime="2026-12-17 22:00:00"),
            dict(self.daily[0], datetime="2026-12-18 11:15:00"),
        ])
        ak.futures_zh_min_sina.return_value.to_dict.return_value = hours
        with TemporaryDirectory() as folder, patch("builtins.print"):
            fetch_csv(ak, "RB2705", "1h", self.cutoff, Path(folder))
            ak.futures_zh_min_sina.assert_called_once_with(symbol="RB2705", period="60")
            bars = load_bars_from_csv(Path(folder) / "rb2705_1h.csv")
        self.assertEqual(bars[-2].date, "2026-12-17 22:00:00")
        self.assertEqual(bars[-1].date, "2026-12-18 10:00:00")

    def test_invalid_values_and_conflicting_timestamps(self):
        for change in ({"volume": -1}, {"high": float("nan")}, {"close": 920}):
            with self.subTest(change=change), self.assertRaisesRegex(ValueError, "无效"):
                normalize_bars(self.daily[:-1] + [dict(self.daily[-1], **change)], "1d", self.cutoff)
        with self.assertRaisesRegex(ValueError, "冲突"):
            normalize_bars(self.daily + [dict(self.daily[-1], close=897)], "1d", self.cutoff)

    def test_short_response_does_not_overwrite_previous_file(self):
        ak = Mock()
        ak.futures_zh_daily_sina.return_value.to_dict.return_value = self.daily[:30]
        with TemporaryDirectory() as folder:
            target = Path(folder) / "fg2705_1d.csv"
            target.write_text("previous", encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "29 根"):
                fetch_csv(ak, "FG2705", "1d", self.cutoff, Path(folder))
            self.assertEqual(target.read_text(encoding="utf-8"), "previous")
