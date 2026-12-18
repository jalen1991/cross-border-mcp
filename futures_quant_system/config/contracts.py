from dataclasses import dataclass
from typing import Dict


@dataclass(frozen=True)
class ContractSpec:
    code: str
    tq_symbol: str
    name: str
    exchange: str
    multiplier: int          # 交易单位（吨/手）
    tick_size: float         # 最小变动价位（元/吨）
    default_margin_rate: float  # 期货公司常用默认保证金比例（如 0.10 = 10%）
    exchange_min_margin: float  # 交易所最低保证金比例
    fee_per_lot: float       # 单边手续费估算（元/手）
    base_price: float        # 2026-12-16 夜盘收盘参考价
    trading_hours: str


CONTRACTS: Dict[str, ContractSpec] = {
    "RB2705": ContractSpec(
        code="RB2705", tq_symbol="SHFE.rb2705", name="螺纹钢", exchange="上期所 (SHFE)",
        multiplier=10, tick_size=1.0, default_margin_rate=0.10, exchange_min_margin=0.05,
        fee_per_lot=3.0, base_price=2961.0,
        trading_hours="日盘 09:00-11:30 / 13:30-15:00; 夜盘 21:00-23:00",
    ),
    "FG2705": ContractSpec(
        code="FG2705", tq_symbol="CZCE.FG705", name="玻璃", exchange="郑商所 (CZCE)",
        multiplier=20, tick_size=1.0, default_margin_rate=0.12, exchange_min_margin=0.05,
        fee_per_lot=6.0, base_price=889.0,
        trading_hours="日盘 09:00-11:30 / 13:30-15:00; 夜盘 21:00-23:00",
    ),
    "SA2705": ContractSpec(
        code="SA2705", tq_symbol="CZCE.SA705", name="纯碱", exchange="郑商所 (CZCE)",
        multiplier=20, tick_size=1.0, default_margin_rate=0.12, exchange_min_margin=0.05,
        fee_per_lot=4.0, base_price=990.0,
        trading_hours="日盘 09:00-11:30 / 13:30-15:00; 夜盘 21:00-23:00",
    ),
    "JM2705": ContractSpec(
        code="JM2705", tq_symbol="DCE.jm2705", name="焦煤", exchange="大商所 (DCE)",
        multiplier=60, tick_size=0.5, default_margin_rate=0.15, exchange_min_margin=0.05,
        fee_per_lot=12.0, base_price=1358.5,
        trading_hours="日盘 09:00-11:30 / 13:30-15:00; 夜盘 21:00-23:00",
    ),
    "I2705": ContractSpec(
        code="I2705", tq_symbol="DCE.i2705", name="铁矿石", exchange="大商所 (DCE)",
        multiplier=100, tick_size=0.5, default_margin_rate=0.13, exchange_min_margin=0.05,
        fee_per_lot=8.0, base_price=630.0,
        trading_hours="日盘 09:00-11:30 / 13:30-15:00; 夜盘 21:00-23:00",
    ),
}


def get_contract(code: str) -> ContractSpec:
    key = code.upper()
    if key not in CONTRACTS:
        raise ValueError(f"未配置合约 {code}，可选合约: {', '.join(CONTRACTS.keys())}")
    return CONTRACTS[key]
