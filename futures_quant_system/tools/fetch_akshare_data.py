#!/usr/bin/env python3
"""下载指定交割月的新浪期货 K 线，转换为回测器所需的 CSV。"""

import argparse
import csv
import math
from datetime import date, datetime, time, timedelta, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Iterable, Mapping


BEIJING = timezone(timedelta(hours=8))
DATA_DIR = Path(__file__).resolve().parents[1] / "data"
CONTRACTS = ("RB2705", "FG2705")  # 新浪使用四位交割月，玻璃不能传天勤的 FG705。
PERIODS = ("1d", "1h")
FIELDS = ("date", "open", "high", "low", "close", "volume")


def normalize_bars(
    records: Iterable[Mapping], period: str, cutoff: datetime
) -> list[dict]:
    """按北京时间收盘时刻过滤，避免把盘中未完成的 K 线纳入历史回测。"""
    daily = period == "1d"
    bars = {}
    for record in records:
        if daily:
            day = date.fromisoformat(str(record["date"]))
            end = datetime.combine(day, time(15), BEIJING)
        else:
            # 新浪分钟线标记的是结束时间，盘中可提前返回下一收盘时刻的记录。
            end = datetime.fromisoformat(str(record["datetime"]))
            end = end.astimezone(BEIJING) if end.tzinfo else end.replace(tzinfo=BEIJING)
        if end > cutoff:
            continue
        stamp = end.strftime("%Y-%m-%d" if daily else "%Y-%m-%d %H:%M:%S")
        o, h, low, c, vol = (float(record[key]) for key in FIELDS[1:])
        valid_prices = 0 < low <= o <= h and low <= c <= h and math.isfinite(h)
        if not valid_prices or not vol.is_integer() or vol < 0:
            raise ValueError(f"{stamp} 的 OHLC 或成交量无效")
        row = dict(zip(FIELDS, (stamp, o, h, low, c, int(vol))))
        if stamp in bars and bars[stamp] != row:
            raise ValueError(f"{stamp} 出现内容冲突的重复 K 线")
        bars[stamp] = row
    if len(bars) < 30:
        raise ValueError(f"仅有 {len(bars)} 根已收盘 K 线，回测至少需要 30 根")
    return [bars[key] for key in sorted(bars)]


def fetch_csv(ak, contract: str, period: str, cutoff: datetime, output_dir: Path) -> None:
    if period == "1d":
        frame = ak.futures_zh_daily_sina(symbol=contract)
    else:
        frame = ak.futures_zh_min_sina(symbol=contract, period="60")
    rows = normalize_bars(frame.to_dict("records"), period, cutoff)
    output_dir.mkdir(parents=True, exist_ok=True)
    target = output_dir / f"{contract.lower()}_{period}.csv"
    # 写入失败时保留上一次下载的完整文件。
    with TemporaryDirectory(dir=output_dir) as temp_dir:
        tmp = Path(temp_dir) / target.name
        with tmp.open("w", encoding="utf-8", newline="") as f:
            writer = csv.DictWriter(f, fieldnames=FIELDS)
            writer.writeheader()
            writer.writerows(rows)
        tmp.replace(target)
    print(f"{contract} {period}: {len(rows)} 根，{rows[0]['date']} 至 {rows[-1]['date']} -> {target}")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--contract", type=str.upper, choices=CONTRACTS, help="默认下载两个合约")
    parser.add_argument("--period", choices=PERIODS, help="默认下载日线和 60 分钟线")
    parser.add_argument("--through", type=date.fromisoformat, help="截止到 YYYY-MM-DD 北京时间 15:00")
    parser.add_argument("--output-dir", type=Path, default=DATA_DIR)
    args = parser.parse_args()
    try:
        import akshare as ak
    except ImportError as exc:
        raise SystemExit("请先运行 python -m pip install -r requirements.txt") from exc

    cutoff = datetime.now(BEIJING)
    if args.through:
        cutoff = min(cutoff, datetime.combine(args.through, time(15), BEIJING))
    print(f"AkShare {ak.__version__} / 新浪期货，截止北京时间 {cutoff:%Y-%m-%d %H:%M:%S}")
    for contract in [args.contract] if args.contract else CONTRACTS:
        for period in [args.period] if args.period else PERIODS:
            try:
                fetch_csv(ak, contract, period, cutoff, args.output_dir)
            except Exception as exc:
                raise SystemExit(f"{contract} {period} 下载或校验失败：{exc}") from exc


if __name__ == "__main__":
    main()
