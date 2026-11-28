import React, { useEffect, useMemo, useState } from "react";
import { FUTURES_CONTRACTS, getContractBySymbol } from "../data/contracts";
import { calcCommission, calcRequiredMargin } from "../engine/backtester";
import { AccountSummary, computeStopTakePrices } from "../engine/riskSimulator";
import {
  LiveEquityPoint,
  LiveOrder,
  LivePosition,
  PositionSide,
  RiskRuleConfig,
} from "../types/futures";
import { formatCurrency, formatPct, formatPrice, formatSignedCurrency } from "../utils/format";

interface LiveTradingDeskProps {
  quotes: Record<string, number>;
  summary: AccountSummary;
  positions: LivePosition[];
  orders: LiveOrder[];
  equityHistory: LiveEquityPoint[];
  riskRules: RiskRuleConfig;
  autoBotEnabled: boolean;
  autoBotLots: number;
  activeStrategyName: string;
  lastRejectReason: string | null;
  lastRiskAlert: string | null;
  onToggleAutoBot: () => void;
  onChangeAutoBotLots: (lots: number) => void;
  onStepMarketTick: () => void;
  onSubmitManualOrder: (
    symbol: string,
    side: PositionSide,
    lots: number,
    stopLossPct: number,
    takeProfitPct: number,
    orderType: "MARKET" | "LIMIT",
    limitPrice?: number
  ) => void;
  onCancelOrder: (orderId: string) => void;
  onUpdatePositionSlTp: (
    posId: string,
    stopLossPrice: number | null,
    takeProfitPrice: number | null
  ) => void;
  onClosePosition: (posId: string) => void;
  onCloseAllPositions: () => void;
  onResetAccount: () => void;
  onUpdateRiskRules: (next: RiskRuleConfig) => void;
}

export const LiveTradingDesk: React.FC<LiveTradingDeskProps> = ({
  quotes,
  summary,
  positions,
  orders,
  equityHistory,
  riskRules,
  autoBotEnabled,
  autoBotLots,
  activeStrategyName,
  lastRejectReason,
  lastRiskAlert,
  onToggleAutoBot,
  onChangeAutoBotLots,
  onStepMarketTick,
  onSubmitManualOrder,
  onCancelOrder,
  onUpdatePositionSlTp,
  onClosePosition,
  onCloseAllPositions,
  onResetAccount,
  onUpdateRiskRules,
}) => {
  const [orderSymbol, setOrderSymbol] = useState<string>("RB2610");
  const [orderType, setOrderType] = useState<"MARKET" | "LIMIT">("MARKET");
  const [orderLots, setOrderLots] = useState<number>(2);
  const [limitPriceInput, setLimitPriceInput] = useState<string>("");
  const [orderSlPct, setOrderSlPct] = useState<number>(2.0);
  const [orderTpPct, setOrderTpPct] = useState<number>(4.5);

  // Inline SL/TP editor state for an open position
  const [editingPosId, setEditingPosId] = useState<string | null>(null);
  const [editSlVal, setEditSlVal] = useState<string>("");
  const [editTpVal, setEditTpVal] = useState<string>("");

  const selectedContract = getContractBySymbol(orderSymbol);
  const currentQuote = quotes[orderSymbol] ?? selectedContract.basePrice;

  useEffect(() => {
    setLimitPriceInput(formatPrice(currentQuote, selectedContract.tickSize));
  }, [orderSymbol, selectedContract.tickSize]);

  const parsedLimitPrice = Number(limitPriceInput);
  const pricingRef =
    orderType === "LIMIT" && Number.isFinite(parsedLimitPrice) && parsedLimitPrice > 0
      ? parsedLimitPrice
      : currentQuote;

  const estMargin = calcRequiredMargin(selectedContract, pricingRef, orderLots);
  const estComm = calcCommission(selectedContract, pricingRef, orderLots);
  const previewLongSlTp = computeStopTakePrices(
    orderSymbol,
    "LONG",
    pricingRef,
    orderSlPct,
    orderTpPct
  );

  const workingOrders = useMemo(
    () => orders.filter((o) => o.status === "WORKING"),
    [orders]
  );

  const riskBadgeClass =
    summary.riskDegreeLevel === "安全"
      ? "bg-emerald-500/20 text-emerald-300 border-emerald-500/40"
      : summary.riskDegreeLevel === "预警"
        ? "bg-amber-500/20 text-amber-300 border-amber-500/40"
        : "bg-rose-500/20 text-rose-300 border-rose-500/40";

  // Compact SVG intraday equity sparkline
  const sparkline = useMemo(() => {
    const pts = equityHistory.slice(-60);
    if (pts.length < 2) return null;
    const w = 600;
    const h = 84;
    const padX = 8;
    const padY = 10;
    let minE = summary.initialBalance;
    let maxE = summary.initialBalance;
    for (const pt of pts) {
      if (pt.equity < minE) minE = pt.equity;
      if (pt.equity > maxE) maxE = pt.equity;
    }
    const span = Math.max(maxE - minE, summary.initialBalance * 0.002);
    const xFor = (i: number) => padX + (i / (pts.length - 1)) * (w - padX * 2);
    const yFor = (val: number) => padY + (h - padY * 2) - ((val - minE) / span) * (h - padY * 2);
    const line = pts
      .map((pt, i) => `${i === 0 ? "M" : "L"}${xFor(i).toFixed(1)},${yFor(pt.equity).toFixed(1)}`)
      .join(" ");
    const baseY = yFor(summary.initialBalance);
    const latest = pts[pts.length - 1];
    return { w, h, line, baseY, minE, maxE, latest };
  }, [equityHistory, summary.initialBalance]);

  const beginEditSlTp = (pos: LivePosition) => {
    const c = getContractBySymbol(pos.symbol);
    setEditingPosId(pos.id);
    setEditSlVal(pos.stopLossPrice !== null ? formatPrice(pos.stopLossPrice, c.tickSize) : "");
    setEditTpVal(pos.takeProfitPrice !== null ? formatPrice(pos.takeProfitPrice, c.tickSize) : "");
  };

  const commitEditSlTp = (posId: string) => {
    const slNum = editSlVal.trim() === "" ? null : Number(editSlVal);
    const tpNum = editTpVal.trim() === "" ? null : Number(editTpVal);
    onUpdatePositionSlTp(
      posId,
      slNum !== null && Number.isFinite(slNum) && slNum > 0 ? slNum : null,
      tpNum !== null && Number.isFinite(tpNum) && tpNum > 0 ? tpNum : null
    );
    setEditingPosId(null);
  };

  return (
    <div className="flex flex-col gap-5">
      {/* Top Account Capital & Margin Risk Bar */}
      <div className="grid grid-cols-2 md:grid-cols-6 gap-3">
        <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-3.5">
          <div className="text-xs text-slate-400">动态权益 (Dynamic Equity)</div>
          <div className="text-lg font-bold font-mono text-slate-100 mt-1">
            {formatCurrency(summary.dynamicEquity)}
          </div>
          <div
            className={`text-xs font-mono mt-0.5 ${
              summary.dailyPnlPct >= 0 ? "text-rose-400" : "text-emerald-400"
            }`}
          >
            当日 {formatPct(summary.dailyPnlPct)}
          </div>
        </div>

        <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-3.5">
          <div className="text-xs text-slate-400">浮动盈亏 (Unrealized PnL)</div>
          <div
            className={`text-lg font-bold font-mono mt-1 ${
              summary.unrealizedPnl >= 0 ? "text-rose-400" : "text-emerald-400"
            }`}
          >
            {formatSignedCurrency(summary.unrealizedPnl)}
          </div>
          <div className="text-xs text-slate-500 mt-0.5">逐笔盯市 · 自动触发止盈止损</div>
        </div>

        <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-3.5">
          <div className="text-xs text-slate-400">平仓已实现盈亏</div>
          <div
            className={`text-lg font-bold font-mono mt-1 ${
              summary.realizedPnl >= 0 ? "text-rose-400" : "text-emerald-400"
            }`}
          >
            {formatSignedCurrency(summary.realizedPnl)}
          </div>
          <div className="text-xs text-slate-500 mt-0.5">已扣除双边手续费</div>
        </div>

        <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-3.5">
          <div className="text-xs text-slate-400">占用保证金 (Margin Used)</div>
          <div className="text-lg font-bold font-mono text-sky-400 mt-1">
            {formatCurrency(summary.marginUsed)}
          </div>
          <div className="text-xs text-slate-400 mt-0.5">
            可用资金 {formatCurrency(summary.availableFunds)}
          </div>
        </div>

        <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-3.5">
          <div className="text-xs text-slate-400">风险度 (保证金占用率)</div>
          <div className="flex items-center gap-2 mt-1">
            <span className="text-lg font-bold font-mono text-slate-100">
              {summary.marginUtilizationPct.toFixed(1)}%
            </span>
            <span className={`px-2 py-0.5 text-[11px] rounded border ${riskBadgeClass}`}>
              {summary.riskDegreeLevel}
            </span>
          </div>
          <div className="w-full h-1.5 bg-slate-800 rounded-full overflow-hidden mt-2">
            <div
              className={`h-full transition-all ${
                summary.marginUtilizationPct > riskRules.maxMarginUtilizationPct
                  ? "bg-rose-500"
                  : summary.marginUtilizationPct > 40
                    ? "bg-amber-400"
                    : "bg-indigo-500"
              }`}
              style={{ width: `${Math.min(100, summary.marginUtilizationPct)}%` }}
            />
          </div>
        </div>

        <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-3.5 flex flex-col justify-between gap-1.5">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>策略托管引擎</span>
            <label className="flex items-center gap-1 font-mono text-[11px] text-slate-300">
              手数
              <input
                type="number"
                min={1}
                max={10}
                value={autoBotLots}
                onChange={(e) =>
                  onChangeAutoBotLots(Math.max(1, Math.min(10, Number(e.target.value) || 1)))
                }
                className="w-10 bg-slate-950 border border-slate-700 rounded px-1 py-0.2 text-center text-slate-100"
              />
            </label>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={onToggleAutoBot}
              className={`flex-1 py-1.5 px-2 rounded-lg text-xs font-semibold transition ${
                autoBotEnabled
                  ? "bg-emerald-600 hover:bg-emerald-500 text-white"
                  : "bg-slate-800 hover:bg-slate-700 text-slate-200"
              }`}
            >
              {autoBotEnabled ? "● 自动跟单中" : "○ 启动跟单"}
            </button>
            <button
              type="button"
              onClick={onStepMarketTick}
              className="py-1.5 px-2 rounded-lg bg-indigo-600/80 hover:bg-indigo-500 text-white text-xs font-medium transition"
              title="立即推进一拍Tick行情"
            >
              推进Tick
            </button>
          </div>
          <div className="text-[11px] text-slate-500 truncate">绑定: {activeStrategyName}</div>
        </div>
      </div>

      {lastRejectReason && (
        <div className="px-4 py-2.5 rounded-xl bg-rose-950/70 border border-rose-500/50 text-xs text-rose-200 flex items-center justify-between">
          <span>事前风控拦截提示：{lastRejectReason}</span>
        </div>
      )}

      {lastRiskAlert && (
        <div className="px-4 py-2.5 rounded-xl bg-amber-950/70 border border-amber-500/50 text-xs text-amber-200 flex items-center justify-between">
          <span>盘中撮合与风控回报：{lastRiskAlert}</span>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Left: Manual Order Ticket + Pre-trade Risk Controls */}
        <div className="lg:col-span-4 flex flex-col gap-4">
          <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-4 flex flex-col gap-3.5">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-100">模拟柜台闪电报单 (CTP仿真)</h3>
              <span className="text-[11px] font-mono text-indigo-400">自动保存会话</span>
            </div>

            {/* Market vs Limit Order Type Toggle */}
            <div className="grid grid-cols-2 gap-1.5 bg-slate-950 p-1 rounded-lg border border-slate-800 text-xs">
              <button
                type="button"
                onClick={() => setOrderType("MARKET")}
                className={`py-1.5 rounded font-medium transition ${
                  orderType === "MARKET"
                    ? "bg-indigo-600 text-white"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                市价对手价
              </button>
              <button
                type="button"
                onClick={() => {
                  setOrderType("LIMIT");
                  setLimitPriceInput(formatPrice(currentQuote, selectedContract.tickSize));
                }}
                className={`py-1.5 rounded font-medium transition ${
                  orderType === "LIMIT"
                    ? "bg-indigo-600 text-white"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                限价条件挂单
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3 text-xs">
              <div>
                <label className="text-slate-400 block mb-1">交易合约</label>
                <select
                  value={orderSymbol}
                  onChange={(e) => setOrderSymbol(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-2 text-slate-100 focus:outline-none focus:border-indigo-500"
                >
                  {FUTURES_CONTRACTS.map((c) => (
                    <option key={c.symbol} value={c.symbol}>
                      {c.symbol} - {c.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-slate-400 block mb-1">报单手数 (Lots)</label>
                <input
                  type="number"
                  min={1}
                  max={100}
                  value={orderLots}
                  onChange={(e) => setOrderLots(Math.max(1, Number(e.target.value) || 1))}
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-2 font-mono text-slate-100 focus:outline-none focus:border-indigo-500"
                />
              </div>
            </div>

            {orderType === "LIMIT" && (
              <div className="text-xs">
                <div className="flex items-center justify-between mb-1">
                  <label className="text-slate-400">
                    委托限价 ({selectedContract.unit})
                  </label>
                  <button
                    type="button"
                    onClick={() =>
                      setLimitPriceInput(formatPrice(currentQuote, selectedContract.tickSize))
                    }
                    className="text-[11px] text-indigo-400 hover:text-indigo-300"
                  >
                    填入现价 {formatPrice(currentQuote, selectedContract.tickSize)}
                  </button>
                </div>
                <input
                  type="number"
                  step={selectedContract.tickSize}
                  value={limitPriceInput}
                  onChange={(e) => setLimitPriceInput(e.target.value)}
                  className="w-full bg-slate-950 border border-indigo-500/50 rounded-lg px-2.5 py-2 font-mono text-slate-100 focus:outline-none focus:border-indigo-400"
                />
                <div className="text-[10px] text-slate-500 mt-1">
                  买多限价在行情 ≤ 委托价时成交；卖空限价在行情 ≥ 委托价时成交。
                </div>
              </div>
            )}

            {/* Protective SL/TP inputs */}
            <div className="grid grid-cols-2 gap-3 text-xs">
              <div>
                <label className="text-slate-400 block mb-1">
                  附加止损 (%) <span className="text-slate-500">0=关闭</span>
                </label>
                <input
                  type="number"
                  min={0}
                  max={15}
                  step={0.5}
                  value={orderSlPct}
                  onChange={(e) => setOrderSlPct(Math.max(0, Number(e.target.value) || 0))}
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 font-mono text-emerald-300 focus:outline-none focus:border-indigo-500"
                />
              </div>
              <div>
                <label className="text-slate-400 block mb-1">
                  附加止盈 (%) <span className="text-slate-500">0=关闭</span>
                </label>
                <input
                  type="number"
                  min={0}
                  max={30}
                  step={0.5}
                  value={orderTpPct}
                  onChange={(e) => setOrderTpPct(Math.max(0, Number(e.target.value) || 0))}
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 font-mono text-rose-300 focus:outline-none focus:border-indigo-500"
                />
              </div>
            </div>

            <div className="rounded-lg bg-slate-950/70 border border-slate-800/80 p-3 text-xs space-y-1.5 font-mono">
              <div className="flex justify-between">
                <span className="text-slate-400">最新对手价:</span>
                <span className="text-slate-100 font-semibold">
                  {formatPrice(currentQuote, selectedContract.tickSize)} {selectedContract.unit}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">合约乘数 / 保证金率:</span>
                <span className="text-slate-300">
                  {selectedContract.multiplier} / {(selectedContract.marginRate * 100).toFixed(0)}%
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">预计占用保证金:</span>
                <span className="text-sky-400">{formatCurrency(estMargin)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">预计开仓手续费:</span>
                <span className="text-slate-300">{formatCurrency(estComm, 2)}</span>
              </div>
              {(orderSlPct > 0 || orderTpPct > 0) && (
                <div className="flex justify-between pt-1 border-t border-slate-800/70">
                  <span className="text-slate-400">做多参考 止损/止盈:</span>
                  <span className="text-slate-200">
                    {previewLongSlTp.stopLossPrice !== null
                      ? formatPrice(previewLongSlTp.stopLossPrice, selectedContract.tickSize)
                      : "--"}{" "}
                    /{" "}
                    {previewLongSlTp.takeProfitPrice !== null
                      ? formatPrice(previewLongSlTp.takeProfitPrice, selectedContract.tickSize)
                      : "--"}
                  </span>
                </div>
              )}
            </div>

            <div className="grid grid-cols-2 gap-3 pt-1">
              <button
                type="button"
                onClick={() =>
                  onSubmitManualOrder(
                    orderSymbol,
                    "LONG",
                    orderLots,
                    orderSlPct,
                    orderTpPct,
                    orderType,
                    orderType === "LIMIT" ? pricingRef : undefined
                  )
                }
                className="py-2.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white font-semibold text-xs transition shadow"
              >
                {orderType === "LIMIT" ? "限价挂买多" : "买入开多 (Buy Long)"}
              </button>
              <button
                type="button"
                onClick={() =>
                  onSubmitManualOrder(
                    orderSymbol,
                    "SHORT",
                    orderLots,
                    orderSlPct,
                    orderTpPct,
                    orderType,
                    orderType === "LIMIT" ? pricingRef : undefined
                  )
                }
                className="py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-semibold text-xs transition shadow"
              >
                {orderType === "LIMIT" ? "限价挂卖空" : "卖出开空 (Sell Short)"}
              </button>
            </div>
          </div>

          {/* Pre-trade & Intraday Risk Rules Engine */}
          <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-4 flex flex-col gap-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-100">事前与盘中风控参数阀值</h3>
              <label className="flex items-center gap-1.5 text-xs text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={riskRules.circuitBreakerActive}
                  onChange={(e) =>
                    onUpdateRiskRules({
                      ...riskRules,
                      circuitBreakerActive: e.target.checked,
                    })
                  }
                  className="rounded accent-indigo-500"
                />
                启用亏损熔断
              </label>
            </div>

            <div className="space-y-3 text-xs">
              <div>
                <div className="flex justify-between mb-1">
                  <span className="text-slate-400">最大保证金占用上限</span>
                  <span className="font-mono text-slate-200">
                    {riskRules.maxMarginUtilizationPct}%
                  </span>
                </div>
                <input
                  type="range"
                  min={20}
                  max={90}
                  step={5}
                  value={riskRules.maxMarginUtilizationPct}
                  onChange={(e) =>
                    onUpdateRiskRules({
                      ...riskRules,
                      maxMarginUtilizationPct: Number(e.target.value),
                    })
                  }
                  className="w-full accent-indigo-500"
                />
              </div>

              <div>
                <div className="flex justify-between mb-1">
                  <span className="text-slate-400">自动强平风险度线</span>
                  <span className="font-mono text-amber-300">
                    {riskRules.autoForceCloseMarginPct}%
                  </span>
                </div>
                <input
                  type="range"
                  min={60}
                  max={100}
                  step={5}
                  value={riskRules.autoForceCloseMarginPct}
                  onChange={(e) =>
                    onUpdateRiskRules({
                      ...riskRules,
                      autoForceCloseMarginPct: Number(e.target.value),
                    })
                  }
                  className="w-full accent-indigo-500"
                />
              </div>

              <div>
                <div className="flex justify-between mb-1">
                  <span className="text-slate-400">单笔最大报单手数上限</span>
                  <span className="font-mono text-slate-200">{riskRules.maxSingleOrderLots} 手</span>
                </div>
                <input
                  type="range"
                  min={1}
                  max={50}
                  step={1}
                  value={riskRules.maxSingleOrderLots}
                  onChange={(e) =>
                    onUpdateRiskRules({
                      ...riskRules,
                      maxSingleOrderLots: Number(e.target.value),
                    })
                  }
                  className="w-full accent-indigo-500"
                />
              </div>

              <div>
                <div className="flex justify-between mb-1">
                  <span className="text-slate-400">单日最大亏损熔断线</span>
                  <span className="font-mono text-rose-400">-{riskRules.maxDailyLossPct}%</span>
                </div>
                <input
                  type="range"
                  min={1}
                  max={15}
                  step={0.5}
                  value={riskRules.maxDailyLossPct}
                  onChange={(e) =>
                    onUpdateRiskRules({
                      ...riskRules,
                      maxDailyLossPct: Number(e.target.value),
                    })
                  }
                  className="w-full accent-indigo-500"
                />
              </div>

              <div className="pt-2 border-t border-slate-800/80 flex justify-end">
                <button
                  type="button"
                  onClick={onResetAccount}
                  className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs transition"
                >
                  重置仿真账户 (¥1,000,000)
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* Right: Intraday Equity Sparkline, Working Orders, Active Positions & Order Blotter */}
        <div className="lg:col-span-8 flex flex-col gap-4">
          {sparkline && (
            <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-4">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-2 text-xs">
                <span className="font-semibold text-slate-100">
                  模拟账户盘中实时权益曲线 ({equityHistory.length} 拍)
                </span>
                <span className="font-mono text-slate-400">
                  区间 {formatCurrency(sparkline.minE)} ~ {formatCurrency(sparkline.maxE)} · 最新{" "}
                  <b
                    className={
                      sparkline.latest.equity >= summary.initialBalance
                        ? "text-rose-400"
                        : "text-emerald-400"
                    }
                  >
                    {formatCurrency(sparkline.latest.equity)}
                  </b>
                </span>
              </div>
              <svg viewBox={`0 0 ${sparkline.w} ${sparkline.h}`} className="w-full h-20 block">
                <line
                  x1={8}
                  y1={sparkline.baseY}
                  x2={sparkline.w - 8}
                  y2={sparkline.baseY}
                  stroke="#475569"
                  strokeDasharray="4 4"
                />
                <path
                  d={sparkline.line}
                  fill="none"
                  stroke={
                    sparkline.latest.equity >= summary.initialBalance ? "#fb7185" : "#34d399"
                  }
                  strokeWidth={2}
                />
              </svg>
            </div>
          )}

          {/* Working Limit Orders Queue */}
          {workingOrders.length > 0 && (
            <div className="bg-slate-900/90 border border-amber-500/40 rounded-xl p-4">
              <div className="flex items-center justify-between mb-2.5">
                <h3 className="text-sm font-semibold text-amber-200">
                  当前挂单委托队列 ({workingOrders.length} 笔待触价撮合)
                </h3>
                <span className="text-[11px] text-slate-400">行情触及委托限价后自动执行</span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left font-mono">
                  <thead>
                    <tr className="text-slate-400 border-b border-slate-800 font-sans">
                      <th className="py-1.5 pr-2">委托号</th>
                      <th className="py-1.5 px-2">合约</th>
                      <th className="py-1.5 px-2">方向</th>
                      <th className="py-1.5 px-2 text-right">手数</th>
                      <th className="py-1.5 px-2 text-right">委托限价</th>
                      <th className="py-1.5 px-2 text-right">最新价</th>
                      <th className="py-1.5 pl-2 text-right">操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60">
                    {workingOrders.map((ord) => {
                      const c = getContractBySymbol(ord.symbol);
                      const lastQ = quotes[ord.symbol] ?? c.basePrice;
                      return (
                        <tr key={ord.id}>
                          <td className="py-2 pr-2 text-slate-400">{ord.id}</td>
                          <td className="py-2 px-2 text-slate-100 font-semibold">{ord.symbol}</td>
                          <td className="py-2 px-2 font-sans">
                            <span
                              className={
                                ord.side === "LONG" ? "text-rose-400" : "text-emerald-400"
                              }
                            >
                              {ord.side === "LONG" ? "限价买多" : "限价卖空"}
                            </span>
                          </td>
                          <td className="py-2 px-2 text-right text-slate-200">{ord.lots}</td>
                          <td className="py-2 px-2 text-right text-amber-300 font-semibold">
                            {formatPrice(ord.price, c.tickSize)}
                          </td>
                          <td className="py-2 px-2 text-right text-slate-300">
                            {formatPrice(lastQ, c.tickSize)}
                          </td>
                          <td className="py-2 pl-2 text-right font-sans">
                            <button
                              type="button"
                              onClick={() => onCancelOrder(ord.id)}
                              className="px-2.5 py-1 rounded bg-slate-800 hover:bg-rose-600/30 text-rose-300 text-xs transition"
                            >
                              撤单
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-4">
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-sm font-semibold text-slate-100">
                实时持仓监控 ({positions.length} 笔在途合约)
              </h3>
              {positions.length > 0 && (
                <button
                  type="button"
                  onClick={onCloseAllPositions}
                  className="px-3 py-1 rounded-lg bg-rose-600/20 hover:bg-rose-600/40 border border-rose-500/40 text-rose-300 text-xs font-medium transition"
                >
                  一键全平紧急避险
                </button>
              )}
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead>
                  <tr className="text-slate-400 border-b border-slate-800">
                    <th className="py-2 pr-2">合约</th>
                    <th className="py-2 px-2">方向</th>
                    <th className="py-2 px-2 text-right">手数</th>
                    <th className="py-2 px-2 text-right">开仓均价</th>
                    <th className="py-2 px-2 text-right">最新价</th>
                    <th className="py-2 px-2 text-right">止损 / 止盈价</th>
                    <th className="py-2 px-2 text-right">占用保证金</th>
                    <th className="py-2 px-2 text-right">逐笔浮盈</th>
                    <th className="py-2 pl-2 text-right">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70 font-mono">
                  {positions.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="py-8 text-center text-slate-500 font-sans">
                        当前空仓观望中，可通过左侧闪电报单面板或开启自动跟单生成持仓
                      </td>
                    </tr>
                  ) : (
                    positions.map((pos) => {
                      const c = getContractBySymbol(pos.symbol);
                      const isEditing = editingPosId === pos.id;
                      return (
                        <tr key={pos.id} className="hover:bg-slate-800/40">
                          <td className="py-2.5 pr-2">
                            <div className="font-semibold text-slate-100">{pos.symbol}</div>
                            <div className="text-[11px] text-slate-400 font-sans">
                              {pos.name} · {pos.strategyTag}
                            </div>
                          </td>
                          <td className="py-2.5 px-2">
                            <span
                              className={`px-2 py-0.5 rounded text-[11px] font-sans font-semibold ${
                                pos.side === "LONG"
                                  ? "bg-rose-500/20 text-rose-300"
                                  : "bg-emerald-500/20 text-emerald-300"
                              }`}
                            >
                              {pos.side === "LONG" ? "多头" : "空头"}
                            </span>
                          </td>
                          <td className="py-2.5 px-2 text-right text-slate-200">{pos.lots}</td>
                          <td className="py-2.5 px-2 text-right text-slate-300">
                            {formatPrice(pos.avgEntryPrice, c.tickSize)}
                          </td>
                          <td className="py-2.5 px-2 text-right text-slate-100 font-semibold">
                            {formatPrice(pos.lastPrice, c.tickSize)}
                          </td>
                          <td className="py-2.5 px-2 text-right text-[11px]">
                            {isEditing ? (
                              <div className="flex items-center justify-end gap-1">
                                <input
                                  type="number"
                                  step={c.tickSize}
                                  placeholder="止损"
                                  value={editSlVal}
                                  onChange={(e) => setEditSlVal(e.target.value)}
                                  className="w-16 bg-slate-950 border border-emerald-500/60 rounded px-1 py-0.5 text-right text-emerald-300"
                                />
                                <input
                                  type="number"
                                  step={c.tickSize}
                                  placeholder="止盈"
                                  value={editTpVal}
                                  onChange={(e) => setEditTpVal(e.target.value)}
                                  className="w-16 bg-slate-950 border border-rose-500/60 rounded px-1 py-0.5 text-right text-rose-300"
                                />
                              </div>
                            ) : (
                              <>
                                <span className="text-emerald-400">
                                  {pos.stopLossPrice !== null
                                    ? formatPrice(pos.stopLossPrice, c.tickSize)
                                    : "--"}
                                </span>
                                <span className="text-slate-600 mx-1">/</span>
                                <span className="text-rose-400">
                                  {pos.takeProfitPrice !== null
                                    ? formatPrice(pos.takeProfitPrice, c.tickSize)
                                    : "--"}
                                </span>
                              </>
                            )}
                          </td>
                          <td className="py-2.5 px-2 text-right text-sky-400">
                            {formatCurrency(pos.marginUsed)}
                          </td>
                          <td
                            className={`py-2.5 px-2 text-right font-semibold ${
                              pos.unrealizedPnl >= 0 ? "text-rose-400" : "text-emerald-400"
                            }`}
                          >
                            {formatSignedCurrency(pos.unrealizedPnl)} (
                            {formatPct(pos.returnOnMarginPct, 1)})
                          </td>
                          <td className="py-2.5 pl-2 text-right font-sans">
                            <div className="flex items-center justify-end gap-1">
                              {isEditing ? (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => commitEditSlTp(pos.id)}
                                    className="px-2 py-1 rounded bg-indigo-600 hover:bg-indigo-500 text-white text-xs transition"
                                  >
                                    保存
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setEditingPosId(null)}
                                    className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs transition"
                                  >
                                    取消
                                  </button>
                                </>
                              ) : (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => beginEditSlTp(pos)}
                                    className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-indigo-300 text-xs transition"
                                  >
                                    改止损
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => onClosePosition(pos.id)}
                                    className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs transition"
                                  >
                                    平仓
                                  </button>
                                </>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Order Execution Blotter */}
          <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-4">
            <h3 className="text-sm font-semibold text-slate-100 mb-3">当日委托与成交回报流水</h3>
            <div className="overflow-x-auto max-h-60 overflow-y-auto">
              <table className="w-full text-xs text-left">
                <thead>
                  <tr className="text-slate-400 border-b border-slate-800">
                    <th className="py-2 pr-2">委托编号</th>
                    <th className="py-2 px-2">时间</th>
                    <th className="py-2 px-2">合约</th>
                    <th className="py-2 px-2">开平方向</th>
                    <th className="py-2 px-2 text-right">手数</th>
                    <th className="py-2 px-2 text-right">成交/委托价</th>
                    <th className="py-2 px-2">状态</th>
                    <th className="py-2 pl-2">来源 / 备注</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60 font-mono">
                  {orders.map((ord) => (
                    <tr key={ord.id} className="hover:bg-slate-800/30">
                      <td className="py-2 pr-2 text-slate-400">{ord.id}</td>
                      <td className="py-2 px-2 text-slate-400">{ord.time}</td>
                      <td className="py-2 px-2 text-slate-200">{ord.symbol}</td>
                      <td className="py-2 px-2 font-sans">
                        <span
                          className={
                            ord.side === "LONG" ? "text-rose-400" : "text-emerald-400"
                          }
                        >
                          {ord.offset === "OPEN"
                            ? ord.side === "LONG"
                              ? "买开"
                              : "卖开"
                            : ord.side === "LONG"
                              ? "买平"
                              : "卖平"}
                        </span>
                      </td>
                      <td className="py-2 px-2 text-right text-slate-200">{ord.lots}</td>
                      <td className="py-2 px-2 text-right text-slate-200">
                        {formatPrice(ord.price, getContractBySymbol(ord.symbol).tickSize)}
                      </td>
                      <td className="py-2 px-2">
                        <span
                          className={`px-1.5 py-0.5 rounded text-[10px] font-sans ${
                            ord.status === "FILLED"
                              ? "bg-emerald-500/20 text-emerald-300"
                              : ord.status === "REJECTED"
                                ? "bg-rose-500/20 text-rose-300"
                                : ord.status === "CANCELED"
                                  ? "bg-slate-700/60 text-slate-300"
                                  : "bg-amber-500/20 text-amber-300"
                          }`}
                        >
                          {ord.status === "FILLED"
                            ? "已成交"
                            : ord.status === "REJECTED"
                              ? "风控拒单"
                              : ord.status === "CANCELED"
                                ? "已撤单"
                                : "挂单中"}
                        </span>
                      </td>
                      <td className="py-2 pl-2 font-sans text-slate-400">
                        {ord.source}
                        {ord.realizedPnl !== undefined && (
                          <span
                            className={`ml-2 font-mono ${
                              ord.realizedPnl >= 0 ? "text-rose-400" : "text-emerald-400"
                            }`}
                          >
                            净盈亏 {formatSignedCurrency(ord.realizedPnl)}
                          </span>
                        )}
                        {ord.note && <span className="ml-2 text-amber-300">({ord.note})</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
