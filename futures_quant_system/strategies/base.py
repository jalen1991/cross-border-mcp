from abc import ABC, abstractmethod
from dataclasses import dataclass
from typing import Dict, List, Optional


@dataclass
class Bar:
    date: str
    open: float
    high: float
    low: float
    close: float
    volume: float = 0.0


class BaseStrategy(ABC):
    name: str = "base"

    @abstractmethod
    def prepare_indicators(self, bars: List[Bar]) -> Dict[str, List[float]]:
        """预先计算策略所需的全部指标序列。"""

    @abstractmethod
    def generate_signal(self, idx: int, bars: List[Bar], indicators: Dict[str, List[float]]) -> Optional[str]:
        """返回 'short'、'long' 或 None。"""
