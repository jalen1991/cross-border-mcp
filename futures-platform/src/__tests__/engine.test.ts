import { describe, expect, it } from "vitest";
import { FUTURES_CONTRACTS, getContractBySymbol, roundToTick } from "../data/contracts";
import { generateMarketCandles } from "../data/marketGenerator";
import {
  calcCommission,
  calcRequiredMargin,
  compareStrategies,
  runBacktest,
  runParameterOptimization,
  runRobustnessStressTest,
  SAMPLE_HOLDOUT_RATIO,
} from "../engine/backtester";
import { exportCandlesToCsv, parseHistoricalCsv } from "../engine/csvImporter";
import { calcATR, calcBollingerBands, calcEMA, calcRSI, calcSMA } from "../engine/indicators";
import { runPortfolioBacktest } from "../engine/portfolio";
import {
  computeAccountSummary,
  computeStopTakePrices,
  evaluateTickRiskEvents,
  markPositionsToMarket,
  matchWorkingLimitOrders,
  validateNewOrder,
} from "../engine/riskSimulator";
import { getDefaultParams, STRATEGY_DEFINITIONS } from "../engine/strategies";
import { runWalkForwardValidation } from "../engine/walkForward";
import { BacktestConfig, Candle, RiskRuleConfig } from "../types/futures";

describe("Futures Quantitative Engine & Backtester", () => {
  it("generates deterministic OHLCV candles respecting contract tickSize and OHLC invariants", () => {
    const rb = getContractBySymbol("RB2610");
    const c1 = generateMarketCandles(rb, "1h", 150);
    const c2 = generateMarketCandles(rb, "1h", 150);

    expect(c1).toHaveLength(150);
    expect(c1).toEqual(c2);

    for (const bar of c1) {
      expect(bar.high).toBeGreaterThanOrEqual(Math.max(bar.open, bar.close));
      expect(bar.low).toBeLessThanOrEqual(Math.min(bar.open, bar.close));
      expect(bar.volume).toBeGreaterThan(0);
      expect(bar.openInterest).toBeGreaterThan(0);
      expect(roundToTick(bar.close, rb.tickSize)).toBe(bar.close);
    }
  });

  it("computes technical indicators accurately without NaN propagation", () => {
    const rb = getContractBySymbol("AU2612");
    const candles = generateMarketCandles(rb, "1d", 80);
    const closes = candles.map((c) => c.close);

    const sma10 = calcSMA(closes, 10);
    const ema10 = calcEMA(closes, 10);
    const rsi14 = calcRSI(closes, 14);
    const atr14 = calcATR(candles, 14);
    const boll = calcBollingerBands(closes, 20, 2);

    expect(sma10[8]).toBeNull();
    expect(sma10[9]).not.toBeNull();
    expect(ema10[9]).toBeCloseTo(sma10[9] as number, 6);

    for (let i = 20; i < closes.length; i++) {
      expect(rsi14[i]).toBeGreaterThanOrEqual(0);
      expect(rsi14[i]).toBeLessThanOrEqual(100);
      expect(atr14[i]).toBeGreaterThan(0);
      expect(boll.upper[i]!).toBeGreaterThanOrEqual(boll.middle[i]!);
      expect(boll.lower[i]!).toBeLessThanOrEqual(boll.middle[i]!);
    }
  });

  it("runs all 6 strategies across futures contracts with consistent equity accounting", () => {
    for (const strat of STRATEGY_DEFINITIONS) {
      const cfg: BacktestConfig = {
        symbol: FUTURES_CONTRACTS[0].symbol,
        timeframe: "1h",
        strategyId: strat.id,
        params: getDefaultParams(strat.id),
        initialCapital: 1_000_000,
        positionSizingMode: "RISK_PCT",
        fixedLots: 5,
        riskPctPerTrade: 2,
        slippageTicks: 1,
        stopLossPct: 2.5,
        takeProfitPct: 6.0,
        barCount: 300,
      };

      const res = runBacktest(cfg);
      expect(res.equityCurve).toHaveLength(300);
      expect(Number.isFinite(res.metrics.finalEquity)).toBe(true);
      expect(Number.isFinite(res.metrics.sharpeRatio)).toBe(true);
      expect(res.metrics.maxDrawdownPct).toBeGreaterThanOrEqual(0);

      // Final position is closed on last bar so sum of netPnl equals finalEquity - initialCapital
      const sumTradeNetPnl = res.trades.reduce((acc, t) => acc + t.netPnl, 0);
      expect(res.metrics.netProfit).toBeCloseTo(sumTradeNetPnl, 4);
    }
  });

  it("runs 2D parameter grid optimization and identifies valid best Sharpe cell", () => {
    const cfg: BacktestConfig = {
      symbol: "IF2612",
      timeframe: "1h",
      strategyId: "dual_ma",
      params: getDefaultParams("dual_ma"),
      initialCapital: 1_000_000,
      positionSizingMode: "FIXED_LOTS",
      fixedLots: 2,
      riskPctPerTrade: 2,
      slippageTicks: 1,
      stopLossPct: 0,
      takeProfitPct: 0,
      barCount: 240,
    };

    const grid = runParameterOptimization(cfg, 4);
    expect(grid.cells.length).toBeGreaterThan(0);
    expect(grid.bestCell).not.toBeNull();
    // Ensure fastPeriod < slowPeriod constraint respected
    for (const cell of grid.cells) {
      expect(cell.paramX).toBeLessThan(cell.paramY);
    }
  });

  it("enforces margin, single-order lot limit, and circuit breaker rules in paper-trading simulator", () => {
    const contract = getContractBySymbol("CU2611"); // Copper: 5 tons/lot
    const margin = calcRequiredMargin(contract, 76000, 2);
    expect(margin).toBe(76000 * 5 * 2 * 0.1);

    const comm = calcCommission(contract, 76000, 2);
    expect(comm).toBeCloseTo(76000 * 5 * 2 * 0.00005, 4);

    const rules: RiskRuleConfig = {
      maxMarginUtilizationPct: 60,
      maxDailyLossPct: 5,
      maxSingleOrderLots: 10,
      autoForceCloseMarginPct: 95,
      circuitBreakerActive: true,
    };

    const marked = markPositionsToMarket(
      [
        {
          id: "P1",
          symbol: "CU2611",
          name: contract.name,
          side: "LONG",
          lots: 2,
          avgEntryPrice: 75000,
          lastPrice: 75000,
          multiplier: contract.multiplier,
          marginUsed: 0,
          unrealizedPnl: 0,
          returnOnMarginPct: 0,
          stopLossPrice: null,
          takeProfitPrice: null,
          strategyTag: "test",
          openedAt: "09:00:00",
        },
      ],
      { CU2611: 76000 }
    );

    expect(marked[0].unrealizedPnl).toBe((76000 - 75000) * 5 * 2);

    const summary = computeAccountSummary(500_000, 500_000, 0, marked, rules);
    expect(summary.dynamicEquity).toBe(510_000);

    // Exceeds single order lots
    const tooManyLots = validateNewOrder("CU2611", "LONG", 15, 76000, summary, rules);
    expect(tooManyLots.allowed).toBe(false);

    // Exceeds margin utilization limit
    const overMargin = validateNewOrder("CU2611", "LONG", 8, 76000, summary, rules);
    expect(overMargin.allowed).toBe(false);

    // Reasonable 1-lot order passes
    const validOrder = validateNewOrder("CU2611", "LONG", 1, 76000, summary, rules);
    expect(validOrder.allowed).toBe(true);
  });

  it("splits every backtest into a 70/30 in-sample and out-of-sample window", () => {
    const cfg: BacktestConfig = {
      symbol: "RB2610",
      timeframe: "1h",
      strategyId: "dual_ma",
      params: getDefaultParams("dual_ma"),
      initialCapital: 1_000_000,
      positionSizingMode: "FIXED_LOTS",
      fixedLots: 2,
      riskPctPerTrade: 2,
      slippageTicks: 1,
      stopLossPct: 0,
      takeProfitPct: 0,
      barCount: 200,
    };
    const result = runBacktest(cfg);
    expect(result.splitIndex).toBe(Math.floor(200 * (1 - SAMPLE_HOLDOUT_RATIO)));
    expect(result.inSample.endIndex).toBe(result.splitIndex - 1);
    expect(result.outOfSample.startIndex).toBe(result.splitIndex);
    expect(result.inSample.totalTrades + result.outOfSample.totalTrades).toBe(result.metrics.totalTrades);
    expect(result.outOfSample.endEquity).toBeCloseTo(result.metrics.finalEquity, 4);
  });

  it("ranks all six strategies on one shared candle path", () => {
    const cfg: BacktestConfig = {
      symbol: "AU2612",
      timeframe: "1h",
      strategyId: "turtle_donchian",
      params: getDefaultParams("turtle_donchian"),
      initialCapital: 1_000_000,
      positionSizingMode: "FIXED_LOTS",
      fixedLots: 1,
      riskPctPerTrade: 2,
      slippageTicks: 1,
      stopLossPct: 2,
      takeProfitPct: 0,
      trailingAtrMult: 1.5,
      barCount: 180,
    };
    const scores = compareStrategies(cfg);
    expect(scores).toHaveLength(STRATEGY_DEFINITIONS.length);
    const traded = (score: (typeof scores)[number]) => (score.outOfSampleTrades >= 2 ? 1 : 0);
    for (let i = 1; i < scores.length; i++) {
      const prev = scores[i - 1];
      const curr = scores[i];
      if (traded(prev) === traded(curr)) {
        expect(prev.outOfSampleSharpe).toBeGreaterThanOrEqual(curr.outOfSampleSharpe);
      } else {
        expect(traded(prev)).toBeGreaterThan(traded(curr));
      }
    }
  });

  it("closes a long trend with the ATR trailing stop when price reverses", () => {
    const contract = getContractBySymbol("RB2610");
    const candles: Candle[] = [];
    let price = 3600;
    const start = Date.UTC(2026, 0, 1);
    for (let i = 0; i < 90; i++) {
      const ret = i === 85 ? -0.12 : i < 25 ? -0.002 : 0.006;
      const open = price;
      const close = roundToTick(price * (1 + ret), contract.tickSize);
      candles.push({
        timestamp: start + i * 3600_000,
        timeStr: `2026-01-${String((i % 28) + 1).padStart(2, "0")} ${String(i % 24).padStart(2, "0")}:00`,
        open,
        high: Math.max(open, close),
        low: Math.min(open, close),
        close,
        volume: 10000,
        openInterest: 80000,
      });
      price = close;
    }

    const result = runBacktest(
      {
        symbol: "RB2610",
        timeframe: "1h",
        strategyId: "dual_ma",
        params: { fastPeriod: 4, slowPeriod: 12 },
        initialCapital: 1_000_000,
        positionSizingMode: "FIXED_LOTS",
        fixedLots: 1,
        riskPctPerTrade: 2,
        slippageTicks: 0,
        stopLossPct: 0,
        takeProfitPct: 0,
        trailingAtrMult: 1,
        barCount: candles.length,
      },
      candles
    );

    expect(result.trades.some((trade) => trade.exitReason.includes("ATR 跟踪止损"))).toBe(true);
  });

  it("does not reopen the same side on the stop bar or the next bar", () => {
    const result = runBacktest({
      symbol: "RB2610",
      timeframe: "1h",
      strategyId: "dual_ma",
      params: getDefaultParams("dual_ma"),
      initialCapital: 1_000_000,
      positionSizingMode: "RISK_PCT",
      fixedLots: 5,
      riskPctPerTrade: 2,
      slippageTicks: 1,
      stopLossPct: 2.5,
      takeProfitPct: 6,
      trailingAtrMult: 1.5,
      barCount: 360,
    });
    const protective = result.trades.filter((trade) =>
      /ATR 跟踪止损|硬止损|风控止盈/.test(trade.exitReason)
    );
    expect(protective.length).toBeGreaterThan(0);
    for (const trade of protective) {
      const reopened = result.trades.find(
        (next) =>
          next.side === trade.side &&
          (next.entryIndex === trade.exitIndex || next.entryIndex === trade.exitIndex + 1)
      );
      expect(reopened).toBeUndefined();
    }
  });

  it("produces trades for the session-anchored R-Breaker", () => {
    const result = runBacktest({
      symbol: "RB2610",
      timeframe: "1h",
      strategyId: "r_breaker",
      params: getDefaultParams("r_breaker"),
      initialCapital: 1_000_000,
      positionSizingMode: "FIXED_LOTS",
      fixedLots: 1,
      riskPctPerTrade: 2,
      slippageTicks: 1,
      stopLossPct: 0,
      takeProfitPct: 0,
      trailingAtrMult: 0,
      barCount: 360,
    });
    expect(result.metrics.totalTrades).toBeGreaterThan(0);
    expect(result.trades.some((trade) => trade.entryReason.includes("R-Breaker"))).toBe(true);
  });

  it("runs multi-contract CTA portfolio backtests with risk-parity weights and symmetric correlations", () => {
    const baseCfg: BacktestConfig = {
      symbol: "RB2610",
      timeframe: "1h",
      strategyId: "dual_ma",
      params: getDefaultParams("dual_ma"),
      initialCapital: 1_000_000,
      positionSizingMode: "RISK_PCT",
      fixedLots: 5,
      riskPctPerTrade: 2,
      slippageTicks: 1,
      stopLossPct: 2.5,
      takeProfitPct: 6,
      trailingAtrMult: 3,
      barCount: 240,
    };

    const symbols = ["RB2610", "AU2612", "IF2612", "SC2611"];
    const rp = runPortfolioBacktest(baseCfg, symbols, "RISK_PARITY");
    const eq = runPortfolioBacktest(baseCfg, symbols, "EQUAL_WEIGHT");

    expect(rp.legs).toHaveLength(4);
    expect(rp.equityCurve).toHaveLength(240);
    const weightSum = rp.legs.reduce((s, l) => s + l.weight, 0);
    expect(weightSum).toBeCloseTo(1, 6);

    // Lower-volatility gold (AU2612) must receive a larger risk-parity allocation than crude oil (SC2611)
    const auWeight = rp.legs.find((l) => l.symbol === "AU2612")!.weight;
    const scWeight = rp.legs.find((l) => l.symbol === "SC2611")!.weight;
    expect(auWeight).toBeGreaterThan(scWeight);

    for (const leg of eq.legs) {
      expect(leg.weight).toBeCloseTo(0.25, 6);
    }

    // Correlation matrix invariants: 1 on diagonal, symmetric, bounded [-1, 1]
    expect(rp.correlationMatrix).toHaveLength(4);
    for (let i = 0; i < 4; i++) {
      expect(rp.correlationMatrix[i][i]).toBe(1);
      for (let j = 0; j < 4; j++) {
        const c = rp.correlationMatrix[i][j];
        expect(c).toBeGreaterThanOrEqual(-1);
        expect(c).toBeLessThanOrEqual(1);
        expect(c).toBe(rp.correlationMatrix[j][i]);
      }
    }
    expect(rp.metrics.diversificationReductionPct).toBeGreaterThanOrEqual(0);
  });

  it("evaluates multi-seed robustness stress test and slippage sensitivity curve", () => {
    const cfg: BacktestConfig = {
      symbol: "RB2610",
      timeframe: "1h",
      strategyId: "turtle_donchian",
      params: getDefaultParams("turtle_donchian"),
      initialCapital: 1_000_000,
      positionSizingMode: "RISK_PCT",
      fixedLots: 5,
      riskPctPerTrade: 2,
      slippageTicks: 1,
      stopLossPct: 2.5,
      takeProfitPct: 6,
      trailingAtrMult: 3,
      barCount: 240,
    };

    const stress = runRobustnessStressTest(cfg, 6);
    expect(stress.paths).toHaveLength(6);
    expect(stress.positiveOosCount).toBeGreaterThanOrEqual(0);
    expect(stress.positiveOosCount).toBeLessThanOrEqual(6);
    expect(stress.worstMaxDrawdownPct).toBeGreaterThanOrEqual(0);
    expect(stress.slippageCurve).toHaveLength(5);
    expect(stress.slippageCurve[0].totalSlippageCost).toBe(0);
    expect(stress.slippageCurve[4].totalSlippageCost).toBeGreaterThanOrEqual(
      stress.slippageCurve[1].totalSlippageCost
    );
  });

  it("triggers intraday stop-loss, take-profit, and auto force-close on live ticks", () => {
    const rb = getContractBySymbol("RB2610");
    const sc = getContractBySymbol("SC2611");
    const slTpLong = computeStopTakePrices("RB2610", "LONG", 3500, 2, 4);
    expect(slTpLong.stopLossPrice).toBe(3430);
    expect(slTpLong.takeProfitPrice).toBe(3640);

    const rules: RiskRuleConfig = {
      maxMarginUtilizationPct: 70,
      maxDailyLossPct: 5,
      maxSingleOrderLots: 25,
      autoForceCloseMarginPct: 90,
      circuitBreakerActive: true,
    };

    // 1. Stop-loss on LONG & take-profit on SHORT trigger simultaneously
    const res1 = evaluateTickRiskEvents(
      1_000_000,
      1_000_000,
      0,
      [
        {
          id: "P-SL",
          symbol: "RB2610",
          name: rb.name,
          side: "LONG",
          lots: 2,
          avgEntryPrice: 3500,
          lastPrice: 3500,
          multiplier: rb.multiplier,
          marginUsed: 0,
          unrealizedPnl: 0,
          returnOnMarginPct: 0,
          stopLossPrice: 3430,
          takeProfitPrice: 3640,
          strategyTag: "test",
          openedAt: "09:30:00",
        },
        {
          id: "P-TP",
          symbol: "SC2611",
          name: sc.name,
          side: "SHORT",
          lots: 1,
          avgEntryPrice: 550,
          lastPrice: 550,
          multiplier: sc.multiplier,
          marginUsed: 0,
          unrealizedPnl: 0,
          returnOnMarginPct: 0,
          stopLossPrice: 565,
          takeProfitPrice: 530,
          strategyTag: "test",
          openedAt: "09:30:00",
        },
      ],
      { RB2610: 3420, SC2611: 525 },
      rules,
      9001,
      "10:00:00"
    );

    expect(res1.positions).toHaveLength(0);
    expect(res1.closedOrders).toHaveLength(2);
    expect(res1.closedOrders.some((o) => o.source.includes("自动止损"))).toBe(true);
    expect(res1.closedOrders.some((o) => o.source.includes("自动止盈"))).toBe(true);

    // 2. Margin utilization breach triggers automatic forced liquidation
    const res2 = evaluateTickRiskEvents(
      100_000,
      100_000,
      0,
      [
        {
          id: "P-LIQ",
          symbol: "SC2611",
          name: sc.name,
          side: "LONG",
          lots: 2,
          avgEntryPrice: 550,
          lastPrice: 550,
          multiplier: sc.multiplier,
          marginUsed: 0,
          unrealizedPnl: 0,
          returnOnMarginPct: 0,
          stopLossPrice: null,
          takeProfitPrice: null,
          strategyTag: "test",
          openedAt: "09:30:00",
        },
      ],
      { SC2611: 545 },
      rules,
      9100,
      "10:05:00"
    );

    expect(res2.positions).toHaveLength(0);
    expect(res2.closedOrders).toHaveLength(1);
    expect(res2.closedOrders[0].source).toContain("强平风控");
  });

  it("parses English and Chinese OHLCV CSVs with tick rounding and rejects malformed files", () => {
    const rb = getContractBySymbol("RB2610");
    const generated = generateMarketCandles(rb, "1h", 60);
    const csv = exportCandlesToCsv(generated);
    const roundTrip = parseHistoricalCsv(csv, rb);
    expect(roundTrip.ok).toBe(true);
    expect(roundTrip.candles).toHaveLength(60);
    expect(roundTrip.candles[0].close).toBe(generated[0].close);

    // Chinese headers with UTF-8 BOM and reverse chronological order
    const zhRows = ["\uFEFF日期,开盘价,最高价,最低价,收盘价,成交量,持仓量"];
    for (let i = 39; i >= 0; i--) {
      const p = 3500 + i * 2;
      zhRows.push(`2026-02-${String((i % 28) + 1).padStart(2, "0")} ${String(i % 24).padStart(2, "0")}:00,${p},${p + 5},${p - 5},${p + 1},12000,90000`);
    }
    const zhParsed = parseHistoricalCsv(zhRows.join("\n"), rb);
    expect(zhParsed.ok).toBe(true);
    expect(zhParsed.candles).toHaveLength(40);
    for (let i = 1; i < zhParsed.candles.length; i++) {
      expect(zhParsed.candles[i].timestamp).toBeGreaterThanOrEqual(zhParsed.candles[i - 1].timestamp);
    }

    // Rejects missing columns or too few rows
    expect(parseHistoricalCsv("time,foo,bar\n1,2,3", rb).ok).toBe(false);
    expect(parseHistoricalCsv("time,open,high,low,close\n2026-01-01,100,101,99,100", rb).ok).toBe(false);
  });

  it("runs rolling walk-forward validation across sequential folds and stitches OOS equity", () => {
    const cfg: BacktestConfig = {
      symbol: "RB2610",
      timeframe: "1h",
      strategyId: "dual_ma",
      params: getDefaultParams("dual_ma"),
      initialCapital: 1_000_000,
      positionSizingMode: "RISK_PCT",
      fixedLots: 5,
      riskPctPerTrade: 2,
      slippageTicks: 1,
      stopLossPct: 2.5,
      takeProfitPct: 6,
      trailingAtrMult: 3,
      barCount: 360,
    };

    const wfo = runWalkForwardValidation(cfg, 4, 4);
    expect(wfo.folds).toHaveLength(4);
    expect(wfo.stitchedOosEquity.length).toBeGreaterThan(100);
    expect(Number.isFinite(wfo.stitchedOosReturnPct)).toBe(true);
    expect(Number.isFinite(wfo.stitchedOosSharpe)).toBe(true);
    expect(Number.isFinite(wfo.efficiencyRatio)).toBe(true);
    for (const fold of wfo.folds) {
      expect(fold.selectedParamX).toBeLessThan(fold.selectedParamY);
      // Warmed-up indicators allow every fold to trade even when slowPeriod > test fold bars
      expect(fold.testTrades).toBeGreaterThan(0);
    }
  });

  it("matches working limit orders on tick cross and rejects risk-violating limit fills", () => {
    const rules: RiskRuleConfig = {
      maxMarginUtilizationPct: 70,
      maxDailyLossPct: 5,
      maxSingleOrderLots: 10,
      autoForceCloseMarginPct: 95,
      circuitBreakerActive: true,
    };

    const match = matchWorkingLimitOrders(
      1_000_000,
      1_000_000,
      0,
      [],
      [
        {
          id: "ORD-9001",
          time: "10:00:00",
          symbol: "RB2610",
          side: "LONG",
          offset: "OPEN",
          lots: 2,
          price: 3450,
          status: "WORKING",
          source: "限价条件挂单",
          commission: 0,
          orderType: "LIMIT",
          stopLossPct: 2,
          takeProfitPct: 4,
        },
        {
          id: "ORD-9002",
          time: "10:00:00",
          symbol: "SC2611",
          side: "SHORT",
          offset: "OPEN",
          lots: 1,
          price: 580,
          status: "WORKING",
          source: "限价条件挂单",
          commission: 0,
          orderType: "LIMIT",
        },
        {
          id: "ORD-9003",
          time: "10:00:00",
          symbol: "RB2610",
          side: "LONG",
          offset: "OPEN",
          lots: 20, // Exceeds maxSingleOrderLots=10
          price: 3460,
          status: "WORKING",
          source: "限价条件挂单",
          commission: 0,
          orderType: "LIMIT",
        },
      ],
      { RB2610: 3445, SC2611: 560 },
      rules,
      "10:01:00"
    );

    // ORD-9001 filled with SL/TP, ORD-9002 remains WORKING, ORD-9003 rejected
    expect(match.positions).toHaveLength(1);
    expect(match.positions[0].symbol).toBe("RB2610");
    expect(match.positions[0].stopLossPrice).toBe(3381);
    expect(match.positions[0].takeProfitPrice).toBe(3588);
    expect(match.orders.find((o) => o.id === "ORD-9001")?.status).toBe("FILLED");
    expect(match.orders.find((o) => o.id === "ORD-9002")?.status).toBe("WORKING");
    expect(match.orders.find((o) => o.id === "ORD-9003")?.status).toBe("REJECTED");
    expect(match.commissionPaid).toBeGreaterThan(0);
  });
});
