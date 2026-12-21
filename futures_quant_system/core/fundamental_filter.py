"""产业基本面红绿灯：只决定是否允许开空，不改变信号、仓位或止损。"""

import csv
import io
from bisect import bisect_right
from dataclasses import dataclass
from datetime import date, datetime, time
from pathlib import Path
from typing import List, Optional, Sequence, Tuple

DATA_DIR = Path(__file__).resolve().parents[1] / "data"
FIELDS = (
    "date", "symbol", "spot_price", "futures_price", "inventory", "cash_cost", "consecutive_destock_weeks",
)
# 只有日期的记录按当天 15:00 收盘后才算发布，避免日内 K 线提前看到当天收盘后的现货和库存。
DATE_ONLY_PUBLISH_TIME = time(15, 0)


@dataclass(frozen=True)
class FundamentalSnapshot:
    date: datetime
    symbol: str
    spot_price: Optional[float]
    futures_price: Optional[float]
    inventory: Optional[float]
    cash_cost: Optional[float]
    consecutive_destock_weeks: Optional[int]


@dataclass(frozen=True)
class FundamentalConfig:
    max_basis_rate: float = 0.06
    min_cost_ratio: float = 0.95
    destock_weeks: int = 3
    destock_basis_rate: float = 0.03


def product_code(symbol: str) -> str:
    letters = "".join(ch for ch in symbol if ch.isalpha()).lower()
    if not letters:
        raise ValueError(f"无法从 {symbol!r} 识别品种")
    return letters


def default_csv_path(symbol: str, data_dir: Path = DATA_DIR) -> Path:
    return data_dir / f"fundamentals_{product_code(symbol)}.csv"


def parse_moment(text: str) -> datetime:
    """K 线和快照共用的时间口径：纯日期视为当日 15:00。"""
    value = text.strip().replace("T", " ")
    if not value:
        raise ValueError("时间为空")
    if len(value) == 10:
        return datetime.combine(date.fromisoformat(value), DATE_ONLY_PUBLISH_TIME)
    moment = datetime.fromisoformat(value)
    return moment.replace(tzinfo=None) if moment.tzinfo else moment


def _number(raw: Optional[str], name: str, stamp: str) -> Optional[float]:
    if raw is None or not raw.strip():
        return None
    try:
        value = float(raw)
    except ValueError as exc:
        raise ValueError(f"{stamp} 的 {name} 不是数字：{raw!r}") from exc
    if value != value or value < 0:
        raise ValueError(f"{stamp} 的 {name} 无效：{raw!r}")
    return value


def load_snapshots(path: Path, symbol: str) -> List[FundamentalSnapshot]:
    """读取并校验快照。以 # 开头的行是说明，不参与解析。"""
    text = path.read_text(encoding="utf-8-sig")
    lines = [line for line in text.splitlines() if line.strip() and not line.lstrip().startswith("#")]
    if not lines:
        return []
    reader = csv.DictReader(io.StringIO("\n".join(lines)))
    header = [name.strip() for name in reader.fieldnames or []]
    missing = [name for name in FIELDS if name not in header]
    if missing:
        raise ValueError(f"{path.name} 缺少列：{', '.join(missing)}")
    wanted = product_code(symbol)
    snapshots: List[FundamentalSnapshot] = []
    for row in reader:
        row = {(key or "").strip(): (value or "").strip() for key, value in row.items()}
        stamp = row["date"]
        if product_code(row["symbol"]) != wanted:
            raise ValueError(f"{path.name} 的 {stamp} 属于 {row['symbol']}，不是 {symbol}")
        weeks = _number(row["consecutive_destock_weeks"], "consecutive_destock_weeks", stamp)
        if weeks is not None and not weeks.is_integer():
            raise ValueError(f"{stamp} 的 consecutive_destock_weeks 必须是整数")
        snapshot = FundamentalSnapshot(
            date=parse_moment(stamp),
            symbol=row["symbol"],
            spot_price=_number(row["spot_price"], "spot_price", stamp),
            futures_price=_number(row["futures_price"], "futures_price", stamp),
            inventory=_number(row["inventory"], "inventory", stamp),
            cash_cost=_number(row["cash_cost"], "cash_cost", stamp),
            consecutive_destock_weeks=None if weeks is None else int(weeks),
        )
        if snapshots and snapshot.date <= snapshots[-1].date:
            raise ValueError(f"{path.name} 必须按发布时间严格升序，{stamp} 不晚于上一行")
        snapshots.append(snapshot)
    return snapshots


class FundamentalFilter:
    def __init__(
        self,
        snapshots: Sequence[FundamentalSnapshot] = (),
        config: Optional[FundamentalConfig] = None,
        source: Optional[Path] = None,
    ):
        self.snapshots = list(snapshots)
        self.config = config or FundamentalConfig()
        self.source = source
        self._times = [item.date for item in self.snapshots]
        if any(b <= a for a, b in zip(self._times, self._times[1:])):
            raise ValueError("基本面快照必须按发布时间严格升序")

    @classmethod
    def from_csv(cls, symbol: str, path: Optional[Path] = None, config: Optional[FundamentalConfig] = None) -> "FundamentalFilter":
        target = path or default_csv_path(symbol)
        if not target.exists():
            return cls((), config, target)
        return cls(load_snapshots(target, symbol), config, target)

    def snapshot_at(self, moment: datetime | str) -> Optional[FundamentalSnapshot]:
        when = parse_moment(moment) if isinstance(moment, str) else moment.replace(tzinfo=None)
        pos = bisect_right(self._times, when)
        return self.snapshots[pos - 1] if pos else None

    def allow_short(self, dt: datetime | str, futures_price: float) -> Tuple[bool, str]:
        snap = self.snapshot_at(dt)
        if snap is None:
            return True, "missing_data: 该时间之前没有已发布的基本面记录"
        if futures_price <= 0:
            return True, "missing_data: 期货价格无效"
        cfg = self.config
        gaps = []
        basis_rate = None
        if snap.spot_price is None:
            gaps.append("spot_price")
        else:
            basis_rate = (snap.spot_price - futures_price) / futures_price
            if basis_rate > cfg.max_basis_rate:
                return False, f"deep_backwardation: 基差率 {basis_rate:.2%} > {cfg.max_basis_rate:.2%}（{snap.date:%Y-%m-%d %H:%M}）"
        if snap.cash_cost is None:
            gaps.append("cash_cost")
        elif futures_price < snap.cash_cost * cfg.min_cost_ratio:
            return False, (
                f"below_cash_cost: 期货 {futures_price:g} < 现金成本 {snap.cash_cost:g}×{cfg.min_cost_ratio:g}"
                f"（{snap.date:%Y-%m-%d %H:%M}）"
            )
        if snap.consecutive_destock_weeks is None:
            gaps.append("consecutive_destock_weeks")
        elif (
            basis_rate is not None
            and snap.consecutive_destock_weeks >= cfg.destock_weeks
            and basis_rate > cfg.destock_basis_rate
        ):
            return False, (
                f"destock_backwardation: 连续去库 {snap.consecutive_destock_weeks} 周且基差率 {basis_rate:.2%}"
                f" > {cfg.destock_basis_rate:.2%}（{snap.date:%Y-%m-%d %H:%M}）"
            )
        if gaps:
            return True, f"missing_data: 缺少 {', '.join(gaps)}，未判定的规则按放行处理"
        return True, f"pass: 基差率 {basis_rate:.2%}（{snap.date:%Y-%m-%d %H:%M}）"


def reason_code(reason: str) -> str:
    return reason.split(":", 1)[0]
