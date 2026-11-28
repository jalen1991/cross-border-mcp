import { getContractBySymbol } from "../data/contracts";
import { getBarsPerYear } from "../data/marketGenerator";
import {
  BacktestConfig,
  EquityPoint,
  PortfolioAllocationMode,
  PortfolioBacktestResult,
  PortfolioLegSummary,
  SampleWindowMetrics,
} from "../types/futures";
import { runBacktest, SAMPLE_HOLDOUT_RATIO } from "./backtester";

function pearsonCorrelation(xs: number[], ys: number[]): number {
  const n = Math.min(xs.length, ys.length);
  if (n < 3) return 0;
  let sumX = 0;
  let sumY = 0;
  for (let i = 0; i < n; i++) {
    sumX += xs[i];
    sumY += ys[i];
  }
  const meanX = sumX / n;
  const meanY = sumY / n;
  let cov = 0;
  let varX = 0;
  let varY = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - meanX;
    const dy = ys[i] - meanY;
    cov += dx * dy;
    varX += dx * dx;
    varY += dy * dy;
  }
  const denom = Math.sqrt(varX * varY);
  if (denom < 1e-12) return 0;
  return Math.max(-1, Math.min(1, cov / denom));
}

function calcEquityReturns(equities: number[]): number[] {
  const out: number[] = [];
  for (let i = 1; i < equities.length; i++) {
    const prev = equities[i - 1];
    out.push(prev > 0 ? (equities[i] - prev) / prev : 0);
  }
  return out;
}

function calcSharpeFromReturns(returns: number[], barsPerYear: number): number {
  if (returns.length < 2) return 0;
  const mean = returns.reduce((a, b) => a + b, 0) / returns.length;
  const variance =
    returns.reduce((acc, r) => acc + (r - mean) ** 2, 0) / (returns.length - 1);
  const std = Math.sqrt(variance);
  const rf = 0.02 / barsPerYear;
  return std > 1e-9 ? ((mean - rf) / std) * Math.sqrt(barsPerYear) : 0;
}

function summarizePortfolioWindow(
  label: SampleWindowMetrics["label"],
  curve: EquityPoint[],
  start: number,
  end: number,
  startEquity: number,
  totalTrades: number,
  winTrades: number,
  barsPerYear: number
): SampleWindowMetrics {
  const slice = curve.slice(start, end + 1);
  const endEquity = slice[slice.length - 1]?.equity ?? startEquity;
  const series = [startEquity, ...slice.map((pt) => pt.equity)];
  let peak = startEquity;
  let maxDrawdownPct = 0;
  for (const eq of series) {
    if (eq > peak) peak = eq;
    const dd = peak > 0 ? ((peak - eq) / peak) * 100 : 0;
    if (dd > maxDrawdownPct) maxDrawdownPct = dd;
  }
  const returns = calcEquityReturns(series);
  return {
    label,
    startIndex: start,
    endIndex: end,
    startEquity,
    endEquity,
    netProfit: endEquity - startEquity,
    totalReturnPct: startEquity > 0 ? ((endEquity - startEquity) / startEquity) * 100 : 0,
    maxDrawdownPct,
    sharpeRatio: calcSharpeFromReturns(returns, barsPerYear),
    totalTrades,
    winRatePct: totalTrades > 0 ? (winTrades / totalTrades) * 100 : 0,
  };
}

export function runPortfolioBacktest(
  baseConfig: BacktestConfig,
  rawSymbols: string[],
  allocationMode: PortfolioAllocationMode = "RISK_PARITY"
): PortfolioBacktestResult {
  const uniqueSymbols = Array.from(new Set(rawSymbols)).filter(Boolean);
  const symbols = uniqueSymbols.length > 0 ? uniqueSymbols : [baseConfig.symbol];
  const contracts = symbols.map((sym) => getContractBySymbol(sym));

  // Equal weight or inverse-volatility risk parity weights
  const rawWeights = contracts.map((c) =>
    allocationMode === "RISK_PARITY" ? 1 / Math.max(c.volatility, 0.002) : 1
  );
  const weightSum = rawWeights.reduce((a, b) => a + b, 0);
  const weights = rawWeights.map((w) => w / weightSum);

  const legResults = contracts.map((contract, idx) => {
    const weight = weights[idx];
    const allocatedCapital = baseConfig.initialCapital * weight;
    const res = runBacktest({
      ...baseConfig,
      symbol: contract.symbol,
      initialCapital: allocatedCapital,
      fixedLots: Math.max(1, Math.round(baseConfig.fixedLots * weight)),
    });
    return { contract, weight, allocatedCapital, res };
  });

  const barCount = Math.min(...legResults.map((l) => l.res.equityCurve.length));
  const equityCurve: EquityPoint[] = [];
  let peakEquity = baseConfig.initialCapital;
  let maxDrawdownPct = 0;
  let maxDrawdownAmount = 0;

  for (let i = 0; i < barCount; i++) {
    let equity = 0;
    let balance = 0;
    let unrealizedPnl = 0;
    let marginUsed = 0;
    let totalLots = 0;

    for (const leg of legResults) {
      const pt = leg.res.equityCurve[i];
      equity += pt.equity;
      balance += pt.balance;
      unrealizedPnl += pt.unrealizedPnl;
      marginUsed += pt.marginUsed;
      totalLots += pt.positionLots;
    }

    if (equity > peakEquity) peakEquity = equity;
    const ddAmount = peakEquity - equity;
    const ddPct = peakEquity > 0 ? (ddAmount / peakEquity) * 100 : 0;
    if (ddPct > maxDrawdownPct) maxDrawdownPct = ddPct;
    if (ddAmount > maxDrawdownAmount) maxDrawdownAmount = ddAmount;

    const refPt = legResults[0].res.equityCurve[i];
    equityCurve.push({
      index: i,
      timeStr: refPt.timeStr,
      price: refPt.price,
      equity,
      balance,
      unrealizedPnl,
      marginUsed,
      drawdownPct: -ddPct,
      positionSide: null,
      positionLots: totalLots,
    });
  }

  const barsPerYear = getBarsPerYear(baseConfig.timeframe);
  const finalEquity = equityCurve[equityCurve.length - 1]?.equity ?? baseConfig.initialCapital;
  const netProfit = finalEquity - baseConfig.initialCapital;
  const totalReturnPct = (netProfit / baseConfig.initialCapital) * 100;
  const years = Math.max(barCount / barsPerYear, 1 / 52);
  const annualizedReturnPct =
    finalEquity > 0
      ? (Math.pow(finalEquity / baseConfig.initialCapital, 1 / years) - 1) * 100
      : -100;

  const portReturns = calcEquityReturns(equityCurve.map((pt) => pt.equity));
  const sharpeRatio = calcSharpeFromReturns(portReturns, barsPerYear);
  const rfPerBar = 0.02 / barsPerYear;
  const meanRet =
    portReturns.length > 0 ? portReturns.reduce((a, b) => a + b, 0) / portReturns.length : 0;
  const downsideVariance =
    portReturns.length > 1
      ? portReturns.reduce((acc, r) => {
          const diff = Math.min(0, r - rfPerBar);
          return acc + diff * diff;
        }, 0) /
        (portReturns.length - 1)
      : 0;
  const downsideStd = Math.sqrt(downsideVariance);
  const sortinoRatio =
    downsideStd > 1e-9 ? ((meanRet - rfPerBar) / downsideStd) * Math.sqrt(barsPerYear) : 0;
  const calmarRatio = maxDrawdownPct > 0.01 ? annualizedReturnPct / maxDrawdownPct : 0;

  const splitIndex = Math.min(
    barCount - 2,
    Math.max(2, Math.floor(barCount * (1 - SAMPLE_HOLDOUT_RATIO)))
  );

  let isTrades = 0;
  let isWins = 0;
  let oosTrades = 0;
  let oosWins = 0;
  for (const leg of legResults) {
    for (const t of leg.res.trades) {
      if (t.entryIndex < splitIndex) {
        isTrades++;
        if (t.netPnl > 0) isWins++;
      } else {
        oosTrades++;
        if (t.netPnl > 0) oosWins++;
      }
    }
  }

  const inSample = summarizePortfolioWindow(
    "样本内",
    equityCurve,
    0,
    splitIndex - 1,
    baseConfig.initialCapital,
    isTrades,
    isWins,
    barsPerYear
  );
  const outOfSample = summarizePortfolioWindow(
    "样本外",
    equityCurve,
    splitIndex,
    barCount - 1,
    equityCurve[splitIndex - 1]?.equity ?? baseConfig.initialCapital,
    oosTrades,
    oosWins,
    barsPerYear
  );

  const legs: PortfolioLegSummary[] = legResults.map(({ contract, weight, allocatedCapital, res }) => ({
    symbol: contract.symbol,
    name: contract.name,
    sector: contract.sector,
    weight,
    allocatedCapital,
    netProfit: res.metrics.netProfit,
    totalReturnPct: res.metrics.totalReturnPct,
    outOfSampleReturnPct: res.outOfSample.totalReturnPct,
    sharpeRatio: res.metrics.sharpeRatio,
    outOfSampleSharpe: res.outOfSample.sharpeRatio,
    maxDrawdownPct: res.metrics.maxDrawdownPct,
    totalTrades: res.metrics.totalTrades,
    winRatePct: res.metrics.winRatePct,
  }));

  const weightedAvgLegDrawdownPct = legs.reduce(
    (acc, leg) => acc + leg.maxDrawdownPct * leg.weight,
    0
  );
  const diversificationReductionPct = Math.max(0, weightedAvgLegDrawdownPct - maxDrawdownPct);

  const legReturnSeries = legResults.map((l) =>
    calcEquityReturns(l.res.equityCurve.slice(0, barCount).map((pt) => pt.equity))
  );
  const correlationMatrix: number[][] = legReturnSeries.map((rA, i) =>
    legReturnSeries.map((rB, j) => (i === j ? 1 : Number(pearsonCorrelation(rA, rB).toFixed(2))))
  );

  return {
    symbols,
    allocationMode,
    initialCapital: baseConfig.initialCapital,
    equityCurve,
    splitIndex,
    inSample,
    outOfSample,
    legs,
    correlationMatrix,
    metrics: {
      finalEquity,
      netProfit,
      totalReturnPct,
      annualizedReturnPct,
      sharpeRatio,
      sortinoRatio,
      calmarRatio,
      maxDrawdownPct,
      maxDrawdownAmount,
      weightedAvgLegDrawdownPct,
      diversificationReductionPct,
      totalTrades: isTrades + oosTrades,
    },
  };
}
