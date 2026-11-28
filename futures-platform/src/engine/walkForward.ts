import { getContractBySymbol } from "../data/contracts";
import { generateMarketCandles, getBarsPerYear } from "../data/marketGenerator";
import {
  BacktestConfig,
  Candle,
  WalkForwardFold,
  WalkForwardResult,
} from "../types/futures";
import { runBacktest } from "./backtester";
import { getStrategyDefinition } from "./strategies";

function buildAxis(min: number, max: number, step: number, count: number): number[] {
  const vals: number[] = [];
  const span = max - min;
  const rawStep = Math.max(step, span / Math.max(1, count - 1));
  for (let i = 0; i < count; i++) {
    const v = min + i * rawStep;
    const snapped = Math.round(v / step) * step;
    const decimals = step < 1 ? 2 : 0;
    const clean = Number(Math.min(max, Math.max(min, snapped)).toFixed(decimals));
    if (!vals.includes(clean)) vals.push(clean);
  }
  return vals;
}

/**
 * Rolling Walk-Forward Optimization (WFO):
 * Divides history into N sequential test folds. For each fold:
 * 1) Searches a compact 2D parameter grid strictly on the preceding training window.
 * 2) Evaluates the selected parameter pair frozen on the unseen test fold.
 * 3) Stitches all test folds together to produce a realistic chained OOS equity curve.
 */
export function runWalkForwardValidation(
  baseConfig: BacktestConfig,
  foldCount = 4,
  gridSteps = 4,
  providedCandles?: Candle[]
): WalkForwardResult {
  const contract = getContractBySymbol(baseConfig.symbol);
  const candles =
    providedCandles ?? generateMarketCandles(contract, baseConfig.timeframe, baseConfig.barCount);
  const def = getStrategyDefinition(baseConfig.strategyId);
  const pX = def.params[0];
  const pY = def.params[1] ?? def.params[0];

  const xValues = buildAxis(pX.min, pX.max, pX.step, gridSteps);
  const yValues = buildAxis(pY.min, pY.max, pY.step, gridSteps);

  const n = candles.length;
  const numFolds = Math.max(2, Math.min(6, Math.round(foldCount)));
  // Reserve 45% for initial training window, split remaining 55% into numFolds sequential OOS folds
  const initialTrainBars = Math.max(60, Math.floor(n * 0.45));
  const oosTotalBars = Math.max(numFolds * 20, n - initialTrainBars);
  const testBarsPerFold = Math.max(20, Math.floor(oosTotalBars / numFolds));

  const folds: WalkForwardFold[] = [];
  const stitchedOosEquity: { timeStr: string; equity: number }[] = [];
  let runningEquity = baseConfig.initialCapital;
  let baselineRunningEquity = baseConfig.initialCapital;

  for (let f = 0; f < numFolds; f++) {
    const testStart = initialTrainBars + f * testBarsPerFold;
    const testEnd =
      f === numFolds - 1 ? n - 1 : Math.min(n - 1, testStart + testBarsPerFold - 1);
    if (testStart >= n - 5 || testEnd <= testStart + 4) break;

    const trainStart = Math.max(0, testStart - initialTrainBars);
    const trainSlice = candles.slice(trainStart, testStart);
    const testSlice = candles.slice(testStart, testEnd + 1);
    if (trainSlice.length < 30 || testSlice.length < 10) break;

    let bestX = baseConfig.params[pX.key] ?? pX.defaultValue;
    let bestY = baseConfig.params[pY.key] ?? pY.defaultValue;
    let bestTrainSharpe = -Infinity;
    let bestTrainReturn = 0;
    let foundTraded = false;

    for (const xVal of xValues) {
      for (const yVal of yValues) {
        if (
          (baseConfig.strategyId === "dual_ma" || baseConfig.strategyId === "macd_trend") &&
          xVal >= yVal
        ) {
          continue;
        }
        if (baseConfig.strategyId === "turtle_donchian" && yVal >= xVal) {
          continue;
        }

        const candidateParams = {
          ...baseConfig.params,
          [pX.key]: xVal,
          [pY.key]: yVal,
        };
        const trainRes = runBacktest(
          { ...baseConfig, params: candidateParams, barCount: trainSlice.length },
          trainSlice
        );
        const traded = trainRes.metrics.totalTrades >= 2;
        if (traded && (!foundTraded || trainRes.metrics.sharpeRatio > bestTrainSharpe)) {
          foundTraded = true;
          bestTrainSharpe = trainRes.metrics.sharpeRatio;
          bestTrainReturn = trainRes.metrics.totalReturnPct;
          bestX = xVal;
          bestY = yVal;
        } else if (!foundTraded && trainRes.metrics.sharpeRatio > bestTrainSharpe) {
          bestTrainSharpe = trainRes.metrics.sharpeRatio;
          bestTrainReturn = trainRes.metrics.totalReturnPct;
          bestX = xVal;
          bestY = yVal;
        }
      }
    }

    const frozenParams = {
      ...baseConfig.params,
      [pX.key]: bestX,
      [pY.key]: bestY,
    };

    // Include preceding bars strictly as indicator warm-up (zero trades before testStart)
    const warmupStart = Math.max(0, testStart - 120);
    const warmupOffset = testStart - warmupStart;
    const testWithWarmup = candles.slice(warmupStart, testEnd + 1);

    const testRes = runBacktest(
      {
        ...baseConfig,
        params: frozenParams,
        initialCapital: runningEquity,
        barCount: testWithWarmup.length,
      },
      testWithWarmup,
      warmupOffset
    );

    const baseRes = runBacktest(
      {
        ...baseConfig,
        initialCapital: baselineRunningEquity,
        barCount: testWithWarmup.length,
      },
      testWithWarmup,
      warmupOffset
    );

    for (const pt of testRes.equityCurve) {
      stitchedOosEquity.push({ timeStr: pt.timeStr, equity: pt.equity });
    }

    runningEquity = testRes.metrics.finalEquity;
    baselineRunningEquity = baseRes.metrics.finalEquity;

    folds.push({
      foldIndex: f + 1,
      trainStartTime: trainSlice[0].timeStr,
      trainEndTime: trainSlice[trainSlice.length - 1].timeStr,
      testStartTime: testSlice[0].timeStr,
      testEndTime: testSlice[testSlice.length - 1].timeStr,
      selectedParamX: bestX,
      selectedParamY: bestY,
      trainSharpe: Number.isFinite(bestTrainSharpe) ? bestTrainSharpe : 0,
      trainReturnPct: bestTrainReturn,
      testSharpe: testRes.metrics.sharpeRatio,
      testReturnPct: testRes.metrics.totalReturnPct,
      testMaxDrawdownPct: testRes.metrics.maxDrawdownPct,
      testTrades: testRes.metrics.totalTrades,
    });
  }

  const stitchedOosReturnPct =
    baseConfig.initialCapital > 0
      ? ((runningEquity - baseConfig.initialCapital) / baseConfig.initialCapital) * 100
      : 0;
  const baselineOosReturnPct =
    baseConfig.initialCapital > 0
      ? ((baselineRunningEquity - baseConfig.initialCapital) / baseConfig.initialCapital) * 100
      : 0;

  let peak = baseConfig.initialCapital;
  let maxDdPct = 0;
  const returns: number[] = [];
  for (let i = 0; i < stitchedOosEquity.length; i++) {
    const eq = stitchedOosEquity[i].equity;
    if (eq > peak) peak = eq;
    const dd = peak > 0 ? ((peak - eq) / peak) * 100 : 0;
    if (dd > maxDdPct) maxDdPct = dd;
    if (i > 0 && stitchedOosEquity[i - 1].equity > 0) {
      returns.push((eq - stitchedOosEquity[i - 1].equity) / stitchedOosEquity[i - 1].equity);
    }
  }

  const barsPerYear = getBarsPerYear(baseConfig.timeframe);
  let stitchedOosSharpe = 0;
  if (returns.length > 1) {
    const mean = returns.reduce((a, b) => a + b, 0) / returns.length;
    const variance =
      returns.reduce((acc, r) => acc + (r - mean) ** 2, 0) / (returns.length - 1);
    const std = Math.sqrt(variance);
    const rf = 0.02 / barsPerYear;
    stitchedOosSharpe = std > 1e-9 ? ((mean - rf) / std) * Math.sqrt(barsPerYear) : 0;
  }

  const avgTrainSharpe =
    folds.length > 0 ? folds.reduce((s, f) => s + f.trainSharpe, 0) / folds.length : 0;
  const avgTestSharpe =
    folds.length > 0 ? folds.reduce((s, f) => s + f.testSharpe, 0) / folds.length : 0;
  const efficiencyRatio =
    Math.abs(avgTrainSharpe) > 0.05 ? avgTestSharpe / Math.abs(avgTrainSharpe) : 0;
  const positiveFolds = folds.filter((f) => f.testReturnPct > 0).length;

  return {
    paramXKey: pX.key,
    paramXLabel: pX.label,
    paramYKey: pY.key,
    paramYLabel: pY.label,
    folds,
    stitchedOosEquity,
    stitchedOosReturnPct,
    stitchedOosSharpe,
    stitchedOosMaxDrawdownPct: maxDdPct,
    baselineOosReturnPct,
    efficiencyRatio,
    positiveFolds,
  };
}
