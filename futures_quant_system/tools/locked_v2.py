"""已经锁定的 V2 参数。诊断和盲测只读这些值，不再搜索。"""

from config.contracts import ContractSpec, get_contract
from core.risk_manager import RiskConfig
from strategies.rally_short import RallyShortParams, RallyShortStrategy

STOP_ATR_MULT = 1.8
RSI_THRESHOLD = 55.0
TRAILING_TRIGGER_R = 1.2
FIXED_LOTS = 1
MAX_LOSS_RMB = 500.0
CAPITAL = 30_000.0
SPEC_BY_PRODUCT = {"RB": "RB2705", "FG": "FG2705", "SA": "SA2705"}


def product_of(symbol: str) -> str:
    letters = "".join(ch for ch in symbol if ch.isalpha()).upper()
    if letters not in SPEC_BY_PRODUCT:
        raise ValueError(f"无法识别品种 {symbol}")
    return letters


def spec_for_symbol(symbol: str) -> ContractSpec:
    return get_contract(SPEC_BY_PRODUCT[product_of(symbol)])


def locked_strategy() -> RallyShortStrategy:
    return RallyShortStrategy(RallyShortParams(rsi_threshold=RSI_THRESHOLD, direction="short_only", use_daily_filter=True))


def locked_risk(slippage_ticks: int) -> RiskConfig:
    return RiskConfig(
        fixed_lots=FIXED_LOTS,
        max_loss_rmb=MAX_LOSS_RMB,
        stop_atr_mult=STOP_ATR_MULT,
        trailing_trigger_r=TRAILING_TRIGGER_R,
        slippage_ticks=slippage_ticks,
    )
