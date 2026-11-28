import { Candle, StrategyDefinition, StrategyId } from "../types/futures";
import {
  calcATR,
  calcBollingerBands,
  calcDonchianChannels,
  calcEMA,
  calcMACD,
  calcRSI,
  calcSMA,
} from "./indicators";

export const STRATEGY_DEFINITIONS: StrategyDefinition[] = [
  {
    id: "dual_ma",
    name: "双均线趋势系统 (Dual EMA Crossover)",
    category: "趋势跟踪",
    description:
      "趋势跟踪：快线与慢线拉开到至少 0.25 倍 ATR 才持仓，均线粘合时离场。避免在缠绕区间里反复反手。",
    formulaSummary: "|EMA(Fast)-EMA(Slow)| ≥ 0.25×ATR 且快线在上持多、在下持空；价差收回带宽内则平仓观望",
    params: [
      {
        key: "fastPeriod",
        label: "快线周期 (Fast EMA)",
        min: 5,
        max: 40,
        step: 1,
        defaultValue: 10,
        description: "短期指数移动平均线周期",
      },
      {
        key: "slowPeriod",
        label: "慢线周期 (Slow EMA)",
        min: 20,
        max: 120,
        step: 5,
        defaultValue: 35,
        description: "长期指数移动平均线周期",
      },
    ],
  },
  {
    id: "turtle_donchian",
    name: "海龟唐奇安通道突破 (Turtle Donchian)",
    category: "趋势跟踪",
    description:
      "海龟唐奇安突破：收盘突破过去 N 根高点才做多，跌破 M 根低点离场。离场后必须先回到通道内，才允许下一次突破，避免离场当根立刻追回。",
    formulaSummary: "收盘突破前 N 根高点且已重新武装 -> 做多；跌破前 M 根低点离场并解除武装，回到通道内才再次允许突破",
    params: [
      {
        key: "entryPeriod",
        label: "突破入场周期 (Entry N)",
        min: 10,
        max: 60,
        step: 2,
        defaultValue: 20,
        description: "唐奇安入场通道回溯周期",
      },
      {
        key: "exitPeriod",
        label: "离场保护周期 (Exit M)",
        min: 5,
        max: 30,
        step: 1,
        defaultValue: 10,
        description: "唐奇安离场通道回溯周期",
      },
    ],
  },
  {
    id: "bollinger_reversion",
    name: "布林带均值回归 (Bollinger Mean Reversion)",
    category: "均值回归",
    description:
      "均值回归只在区间里做收回确认：中轨走平、带宽不高于近 20 根均值时，前一根收在轨道外且这一根收回轨道内才进场，回到中轨离场。趋势里不接飞刀。",
    formulaSummary: "中轨近 8 根斜率较平且带宽未扩张；前收在轨道外、本收回到轨道内 -> 进场，回归中轨平仓",
    params: [
      {
        key: "period",
        label: "布林周期 (BB Period)",
        min: 10,
        max: 50,
        step: 2,
        defaultValue: 22,
        description: "布林中轨移动平均周期",
      },
      {
        key: "stdDev",
        label: "标准差倍数 (StdDev k)",
        min: 1.4,
        max: 3.2,
        step: 0.2,
        defaultValue: 2.0,
        description: "上下轨标准差宽度系数",
      },
    ],
  },
  {
    id: "macd_trend",
    name: "MACD 柱状动能共振 (MACD Momentum)",
    category: "动量波动",
    description:
      "MACD 金叉死叉必须和长期均线的方向一致：均线向上才接受金叉做多，均线向下才接受死叉做空。逆着均线斜率的交叉只平仓、不反手。",
    formulaSummary: "DIF 上穿 DEA 且 SMA(Trend) 抬升 -> 开多；死叉且均线回落 -> 开空；交叉与斜率相反则只平仓",
    params: [
      {
        key: "fastPeriod",
        label: "快线周期 (Fast)",
        min: 6,
        max: 24,
        step: 2,
        defaultValue: 12,
        description: "MACD短期EMA参数",
      },
      {
        key: "slowPeriod",
        label: "慢线周期 (Slow)",
        min: 18,
        max: 52,
        step: 2,
        defaultValue: 26,
        description: "MACD长期EMA参数",
      },
      {
        key: "signalPeriod",
        label: "信号线周期 (DEA)",
        min: 5,
        max: 18,
        step: 1,
        defaultValue: 9,
        description: "DEA平滑周期",
      },
    ],
  },
  {
    id: "r_breaker",
    name: "R-Breaker 枢轴反转突破 (Pivot R-Breaker)",
    category: "日内突破",
    description:
      "用上一交易时段的高、低、收固定六档价，本时段内突破才进场，时段结束平仓。价位在时段内不再跟着新高上移。",
    formulaSummary: "上一时段高低收锁定 Bbreak/Sbreak；本时段收盘突破才开仓，触及观察价后跌破反转价则反手，时段末平仓",
    params: [
      {
        key: "lookback",
        label: "枢轴回溯窗口 (Lookback)",
        min: 6,
        max: 36,
        step: 2,
        defaultValue: 12,
        description: "计算枢轴高低收的滚动周期数",
      },
      {
        key: "breakFactor",
        label: "突破放大系数 (Break k)",
        min: 0.15,
        max: 0.65,
        step: 0.05,
        defaultValue: 0.35,
        description: "控制突破上轨与下轨距离的敏感系数",
      },
    ],
  },
  {
    id: "rsi_atr_momentum",
    name: "RSI + ATR 波动率自适应突破",
    category: "动量波动",
    description:
      "RSI 进入强势区且收盘突破 ATR 通道才顺势进场。离场要同时看到价格跌回均线并且 RSI 回到中性，避免刚突破就被一根回撤洗掉。",
    formulaSummary: "RSI > 55 且 Close > EMA + k×ATR 开多；Close 跌回 EMA 且 RSI < 50 才平多（空头对称）",
    params: [
      {
        key: "rsiPeriod",
        label: "RSI 周期",
        min: 7,
        max: 28,
        step: 1,
        defaultValue: 14,
        description: "相对强弱指标计算周期",
      },
      {
        key: "atrMult",
        label: "ATR 通道倍数",
        min: 0.8,
        max: 3.0,
        step: 0.2,
        defaultValue: 1.4,
        description: "ATR突破带宽乘数",
      },
    ],
  },
];

export function getStrategyDefinition(id: StrategyId): StrategyDefinition {
  return STRATEGY_DEFINITIONS.find((s) => s.id === id) ?? STRATEGY_DEFINITIONS[0];
}

export function getDefaultParams(id: StrategyId): Record<string, number> {
  const def = getStrategyDefinition(id);
  const out: Record<string, number> = {};
  for (const p of def.params) {
    out[p.key] = p.defaultValue;
  }
  return out;
}

export interface StrategySignalOutput {
  /** Target position after bar i: 1 = LONG, -1 = SHORT, 0 = FLAT */
  desiredPosition: number[];
  reasons: string[];
  indicators: Record<string, (number | null)[]>;
}

export function evaluateStrategySignals(
  strategyId: StrategyId,
  candles: Candle[],
  params: Record<string, number>
): StrategySignalOutput {
  const n = candles.length;
  const closes = candles.map((c) => c.close);
  const desiredPosition = new Array<number>(n).fill(0);
  const reasons = new Array<string>(n).fill("");
  const indicators: Record<string, (number | null)[]> = {};

  if (strategyId === "dual_ma") {
    const fastP = Math.max(2, Math.round(params.fastPeriod ?? 10));
    const slowP = Math.max(fastP + 2, Math.round(params.slowPeriod ?? 35));
    const emaFast = calcEMA(closes, fastP);
    const emaSlow = calcEMA(closes, slowP);
    const atr = calcATR(candles, 14);
    const gapAtr = 0.25;
    indicators[`EMA(${fastP})`] = emaFast;
    indicators[`EMA(${slowP})`] = emaSlow;

    let pos = 0;
    for (let i = 1; i < n; i++) {
      const fCurr = emaFast[i];
      const sCurr = emaSlow[i];
      const a = atr[i];
      if (fCurr !== null && sCurr !== null && a !== null && a > 0) {
        const gap = Math.abs(fCurr - sCurr);
        if (fCurr > sCurr && gap >= a * gapAtr) {
          if (pos !== 1) reasons[i] = `EMA(${fastP}) 高于 EMA(${slowP}) 且价差达到 ${gapAtr}×ATR，持多`;
          pos = 1;
        } else if (fCurr < sCurr && gap >= a * gapAtr) {
          if (pos !== -1) reasons[i] = `EMA(${fastP}) 低于 EMA(${slowP}) 且价差达到 ${gapAtr}×ATR，持空`;
          pos = -1;
        } else if (pos !== 0) {
          pos = 0;
          reasons[i] = `均线价差小于 ${gapAtr}×ATR，粘合离场`;
        }
      }
      desiredPosition[i] = pos;
    }
    return { desiredPosition, reasons, indicators };
  }

  if (strategyId === "turtle_donchian") {
    const entryP = Math.max(5, Math.round(params.entryPeriod ?? 20));
    const exitP = Math.max(3, Math.min(entryP - 1, Math.round(params.exitPeriod ?? 10)));
    const { entryHigh, entryLow, exitHigh, exitLow } = calcDonchianChannels(candles, entryP, exitP);
    indicators[`上轨(${entryP})`] = entryHigh;
    indicators[`下轨(${entryP})`] = entryLow;

    let pos = 0;
    let armedLong = true;
    let armedShort = true;
    for (let i = 1; i < n; i++) {
      const eh = entryHigh[i];
      const el = entryLow[i];
      const xh = exitHigh[i];
      const xl = exitLow[i];
      const c = closes[i];

      if (eh !== null && el !== null && c < eh && c > el) {
        armedLong = true;
        armedShort = true;
      }

      if (pos === 1 && xl !== null && c < xl) {
        pos = 0;
        armedLong = false;
        reasons[i] = `跌破${exitP}周期保护低点离场，等待重新回到通道`;
      } else if (pos === -1 && xh !== null && c > xh) {
        pos = 0;
        armedShort = false;
        reasons[i] = `突破${exitP}周期保护高点离场，等待重新回到通道`;
      }

      if (pos === 0 && eh !== null && c > eh && armedLong) {
        pos = 1;
        armedLong = false;
        reasons[i] = `收盘突破${entryP}周期唐奇安上轨追多`;
      } else if (pos === 0 && el !== null && c < el && armedShort) {
        pos = -1;
        armedShort = false;
        reasons[i] = `收盘跌破${entryP}周期唐奇安下轨追空`;
      }

      desiredPosition[i] = pos;
    }
    return { desiredPosition, reasons, indicators };
  }

  if (strategyId === "bollinger_reversion") {
    const period = Math.max(5, Math.round(params.period ?? 22));
    const stdDev = Number(params.stdDev ?? 2.0);
    const { middle, upper, lower } = calcBollingerBands(closes, period, stdDev);
    indicators[`BOLL上轨`] = upper;
    indicators[`BOLL中轨`] = middle;
    indicators[`BOLL下轨`] = lower;

    let pos = 0;
    for (let i = 1; i < n; i++) {
      const m = middle[i];
      const u = upper[i];
      const l = lower[i];
      const c = closes[i];
      if (m === null || u === null || l === null) continue;

      if (pos === 1 && c >= m) {
        pos = 0;
        reasons[i] = "价格回归布林中轨平多止盈";
      } else if (pos === -1 && c <= m) {
        pos = 0;
        reasons[i] = "价格回归布林中轨平空止盈";
      }

      const priorMiddle = i >= 8 ? middle[i - 8] : null;
      const trending =
        priorMiddle !== null && priorMiddle !== 0 && Math.abs(m - priorMiddle) / priorMiddle > 0.004;
      let widthSum = 0;
      let widthCount = 0;
      for (let k = Math.max(0, i - 20); k < i; k++) {
        const mk = middle[k];
        const uk = upper[k];
        const lk = lower[k];
        if (mk !== null && uk !== null && lk !== null && mk !== 0) {
          widthSum += (uk - lk) / mk;
          widthCount += 1;
        }
      }
      const widthNow = m !== 0 ? (u - l) / m : 0;
      const compressed = widthCount > 0 && widthNow <= widthSum / widthCount;

      if (pos === 0 && !trending && compressed) {
        const prevClose = closes[i - 1];
        const prevLower = lower[i - 1];
        const prevUpper = upper[i - 1];
        if (prevLower !== null && prevClose < prevLower && c > l) {
          pos = 1;
          reasons[i] = `区间内跌破布林下轨(${stdDev}σ)后收回，均值回归做多`;
        } else if (prevUpper !== null && prevClose > prevUpper && c < u) {
          pos = -1;
          reasons[i] = `区间内突破布林上轨(${stdDev}σ)后回落，均值回归做空`;
        }
      }

      desiredPosition[i] = pos;
    }
    return { desiredPosition, reasons, indicators };
  }

  if (strategyId === "macd_trend") {
    const fastP = Math.max(4, Math.round(params.fastPeriod ?? 12));
    const slowP = Math.max(fastP + 4, Math.round(params.slowPeriod ?? 26));
    const sigP = Math.max(3, Math.round(params.signalPeriod ?? 9));
    const { macd, signal } = calcMACD(closes, fastP, slowP, sigP);
    const trendMa = calcSMA(closes, slowP * 2);
    indicators[`SMA(${slowP * 2})`] = trendMa;

    let pos = 0;
    for (let i = 1; i < n; i++) {
      const mPrev = macd[i - 1];
      const sPrev = signal[i - 1];
      const mCurr = macd[i];
      const sCurr = signal[i];
      const tMa = trendMa[i];
      if (mPrev === null || sPrev === null || mCurr === null || sCurr === null) continue;

      const crossUp = mPrev <= sPrev && mCurr > sCurr;
      const crossDown = mPrev >= sPrev && mCurr < sCurr;
      const priorTrend = i >= 3 ? trendMa[i - 3] : null;
      const trendUp = tMa !== null && priorTrend !== null && tMa > priorTrend;
      const trendDown = tMa !== null && priorTrend !== null && tMa < priorTrend;

      if (pos === 1 && crossDown) {
        if (trendDown && closes[i] < (tMa as number)) {
          pos = -1;
          reasons[i] = "MACD死叉且趋势均线回落，反手做空";
        } else {
          pos = 0;
          reasons[i] = "MACD死叉但均线未转空，平多观望";
        }
      } else if (pos === -1 && crossUp) {
        if (trendUp && closes[i] > (tMa as number)) {
          pos = 1;
          reasons[i] = "MACD金叉且趋势均线抬升，反手做多";
        } else {
          pos = 0;
          reasons[i] = "MACD金叉但均线未转多，平空观望";
        }
      } else if (pos === 0) {
        if (crossUp && trendUp && closes[i] >= (tMa as number)) {
          pos = 1;
          reasons[i] = "MACD金叉且趋势均线抬升，共振开多";
        } else if (crossDown && trendDown && closes[i] <= (tMa as number)) {
          pos = -1;
          reasons[i] = "MACD死叉且趋势均线回落，共振开空";
        }
      }

      desiredPosition[i] = pos;
    }
    return { desiredPosition, reasons, indicators };
  }

  if (strategyId === "r_breaker") {
    const lookback = Math.max(4, Math.round(params.lookback ?? 16));
    const breakFactor = Number(params.breakFactor ?? 0.35);

    const bBreakArr: (number | null)[] = new Array(n).fill(null);
    const sBreakArr: (number | null)[] = new Array(n).fill(null);
    const breakK = Math.min(0.5, breakFactor * 0.7);

    let pos = 0;
    let levelSession = -1;
    let levels: {
      bBreak: number;
      sBreak: number;
      sSetup: number;
      bSetup: number;
      sEnter: number;
      bEnter: number;
    } | null = null;

    for (let i = 0; i < n; i++) {
      const sessionIndex = Math.floor(i / lookback);
      if (sessionIndex !== levelSession) {
        levelSession = sessionIndex;
        const prevStart = (sessionIndex - 1) * lookback;
        const prevEnd = sessionIndex * lookback - 1;
        if (prevStart >= 0) {
          let highPrev = -Infinity;
          let lowPrev = Infinity;
          for (let j = prevStart; j <= prevEnd; j++) {
            if (candles[j].high > highPrev) highPrev = candles[j].high;
            if (candles[j].low < lowPrev) lowPrev = candles[j].low;
          }
          const closePrev = candles[prevEnd].close;
          const sSetup = highPrev + breakFactor * (closePrev - lowPrev);
          const bSetup = lowPrev - breakFactor * (highPrev - closePrev);
          const sEnter = (1.07 / 2) * (highPrev + lowPrev) - 0.07 * lowPrev;
          const bEnter = (1.07 / 2) * (highPrev + lowPrev) - 0.07 * highPrev;
          levels = {
            sSetup,
            bSetup,
            sEnter,
            bEnter,
            bBreak: sSetup + breakK * (sSetup - bSetup),
            sBreak: bSetup - breakK * (sSetup - bSetup),
          };
        } else {
          levels = null;
        }
      }

      if (!levels) {
        desiredPosition[i] = 0;
        continue;
      }

      bBreakArr[i] = levels.bBreak;
      sBreakArr[i] = levels.sBreak;

      const isSessionClose = i % lookback === lookback - 1;
      const c = candles[i].close;
      const h = candles[i].high;
      const l = candles[i].low;

      if (isSessionClose) {
        if (pos !== 0) reasons[i] = "R-Breaker 时段结束，下一根开盘平仓";
        pos = 0;
      } else if (pos === 0) {
        if (c > levels.bBreak) {
          pos = 1;
          reasons[i] = "收盘突破上一时段锁定的 R-Breaker 多头突破线";
        } else if (c < levels.sBreak) {
          pos = -1;
          reasons[i] = "收盘跌破上一时段锁定的 R-Breaker 空头突破线";
        }
      } else if (pos === 1) {
        if (h > levels.sSetup && c < levels.sEnter) {
          pos = -1;
          reasons[i] = "触及观察上轨后跌破反转线，R-Breaker 多翻空";
        } else if (c < levels.sBreak) {
          pos = -1;
          reasons[i] = "跌破空头突破线，R-Breaker 止损反手";
        }
      } else if (pos === -1) {
        if (l < levels.bSetup && c > levels.bEnter) {
          pos = 1;
          reasons[i] = "触及观察下轨后收复反转线，R-Breaker 空翻多";
        } else if (c > levels.bBreak) {
          pos = 1;
          reasons[i] = "突破多头突破线，R-Breaker 止损反手";
        }
      }

      desiredPosition[i] = pos;
    }

    indicators["R-Breaker多突"] = bBreakArr;
    indicators["R-Breaker空突"] = sBreakArr;
    return { desiredPosition, reasons, indicators };
  }

  // rsi_atr_momentum
  const rsiP = Math.max(4, Math.round(params.rsiPeriod ?? 14));
  const atrMult = Number(params.atrMult ?? 1.4);
  const emaBase = calcEMA(closes, rsiP * 2);
  const atr = calcATR(candles, rsiP);
  const rsi = calcRSI(closes, rsiP);

  const upperBand: (number | null)[] = new Array(n).fill(null);
  const lowerBand: (number | null)[] = new Array(n).fill(null);
  for (let i = 0; i < n; i++) {
    if (emaBase[i] !== null && atr[i] !== null) {
      upperBand[i] = (emaBase[i] as number) + atrMult * (atr[i] as number);
      lowerBand[i] = (emaBase[i] as number) - atrMult * (atr[i] as number);
    }
  }
  indicators["ATR上轨"] = upperBand;
  indicators["EMA中轴"] = emaBase;
  indicators["ATR下轨"] = lowerBand;

  let pos = 0;
  for (let i = 1; i < n; i++) {
    const r = rsi[i];
    const u = upperBand[i];
    const l = lowerBand[i];
    const m = emaBase[i];
    const c = closes[i];
    if (r === null || u === null || l === null || m === null) continue;

    if (pos === 1 && c < m && r < 50) {
      pos = 0;
      reasons[i] = "跌回EMA中轴且RSI回到50以下，动量衰竭平多";
    } else if (pos === -1 && c > m && r > 50) {
      pos = 0;
      reasons[i] = "收复EMA中轴且RSI回到50以上，动量衰竭平空";
    }

    if (pos === 0) {
      if (r > 55 && c > u) {
        pos = 1;
        reasons[i] = `RSI(${r.toFixed(1)})强势且突破ATR波动上轨做多`;
      } else if (r < 45 && c < l) {
        pos = -1;
        reasons[i] = `RSI(${r.toFixed(1)})弱势且跌破ATR波动下轨做空`;
      }
    }

    desiredPosition[i] = pos;
  }

  return { desiredPosition, reasons, indicators };
}
