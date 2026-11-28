import React from "react";
import { FUTURES_CONTRACTS } from "../data/contracts";
import { PortfolioAllocationMode, PortfolioBacktestResult } from "../types/futures";
import { formatCurrency, formatPct, formatSignedCurrency } from "../utils/format";
import { EquityDrawdownChart } from "./EquityDrawdownChart";

interface PortfolioLabProps {
  selectedSymbols: string[];
  allocationMode: PortfolioAllocationMode;
  activeStrategyName: string;
  timeframe: string;
  result: PortfolioBacktestResult;
  onToggleSymbol: (symbol: string) => void;
  onSelectPreset: (symbols: string[]) => void;
  onChangeAllocationMode: (mode: PortfolioAllocationMode) => void;
  onInspectContract: (symbol: string) => void;
}

const corrCellColor = (corr: number, isDiag: boolean): string => {
  if (isDiag) return "rgba(99, 102, 241, 0.28)";
  const abs = Math.abs(corr);
  if (corr >= 0) {
    return `rgba(244, 63, 94, ${(0.08 + abs * 0.42).toFixed(2)})`;
  }
  return `rgba(16, 185, 129, ${(0.08 + abs * 0.42).toFixed(2)})`;
};

export const PortfolioLab: React.FC<PortfolioLabProps> = ({
  selectedSymbols,
  allocationMode,
  activeStrategyName,
  timeframe,
  result,
  onToggleSymbol,
  onSelectPreset,
  onChangeAllocationMode,
  onInspectContract,
}) => {
  const { metrics } = result;

  return (
    <div className="flex flex-col gap-5">
      {/* Portfolio Configuration Bar */}
      <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-4 flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-white">
              多品种 CTA 组合回测与风险平价配置 — {activeStrategyName} ({timeframe})
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              跨板块分散持仓检验策略真实夏普与回撤收敛效果；波动率倒数权重会自动降低原油等高波品种的资金占比。
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center bg-slate-950 p-1 rounded-lg border border-slate-800 text-xs">
              <button
                type="button"
                onClick={() => onChangeAllocationMode("RISK_PARITY")}
                className={`px-3 py-1 rounded-md font-medium transition ${
                  allocationMode === "RISK_PARITY"
                    ? "bg-indigo-600 text-white"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                波动率倒数风险平价
              </button>
              <button
                type="button"
                onClick={() => onChangeAllocationMode("EQUAL_WEIGHT")}
                className={`px-3 py-1 rounded-md font-medium transition ${
                  allocationMode === "EQUAL_WEIGHT"
                    ? "bg-indigo-600 text-white"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                等权资金分配
              </button>
            </div>

            <button
              type="button"
              onClick={() => onSelectPreset(["RB2610", "AU2612", "IF2612", "SC2611"])}
              className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs transition"
            >
              跨板块4品种
            </button>
            <button
              type="button"
              onClick={() => onSelectPreset(FUTURES_CONTRACTS.map((c) => c.symbol))}
              className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs transition"
            >
              全市场8品种
            </button>
          </div>
        </div>

        {/* Contract Basket Toggle Chips */}
        <div className="flex flex-wrap gap-2">
          {FUTURES_CONTRACTS.map((c) => {
            const active = selectedSymbols.includes(c.symbol);
            return (
              <button
                key={c.symbol}
                type="button"
                onClick={() => onToggleSymbol(c.symbol)}
                className={`px-3 py-1.5 rounded-lg text-xs border transition flex items-center gap-2 ${
                  active
                    ? "bg-indigo-950/80 border-indigo-500/60 text-white"
                    : "bg-slate-950/70 border-slate-800 text-slate-400 hover:border-slate-700 hover:text-slate-200"
                }`}
              >
                <span className="font-mono font-semibold">{c.symbol}</span>
                <span>{c.name}</span>
                <span className="text-[10px] px-1.5 py-0.2 rounded bg-slate-800/80 text-slate-400">
                  {c.sector}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Portfolio KPI Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-3.5">
          <div className="text-xs text-slate-400">组合累计净收益</div>
          <div
            className={`text-lg font-bold font-mono mt-1 ${
              metrics.totalReturnPct >= 0 ? "text-rose-400" : "text-emerald-400"
            }`}
          >
            {formatPct(metrics.totalReturnPct)}
          </div>
          <div className="text-[11px] font-mono text-slate-500 mt-0.5">
            {formatSignedCurrency(metrics.netProfit)}
          </div>
        </div>

        <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-3.5">
          <div className="text-xs text-slate-400">组合样本外收益 (30%)</div>
          <div
            className={`text-lg font-bold font-mono mt-1 ${
              result.outOfSample.totalReturnPct >= 0 ? "text-rose-400" : "text-emerald-400"
            }`}
          >
            {formatPct(result.outOfSample.totalReturnPct)}
          </div>
          <div className="text-[11px] font-mono text-slate-400 mt-0.5">
            样本外夏普 {result.outOfSample.sharpeRatio.toFixed(2)}
          </div>
        </div>

        <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-3.5">
          <div className="text-xs text-slate-400">组合夏普 / 索提诺</div>
          <div className="text-lg font-bold font-mono text-indigo-300 mt-1">
            {metrics.sharpeRatio.toFixed(2)}
          </div>
          <div className="text-[11px] font-mono text-slate-500 mt-0.5">
            Sortino {metrics.sortinoRatio.toFixed(2)}
          </div>
        </div>

        <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-3.5">
          <div className="text-xs text-slate-400">组合最大回撤</div>
          <div className="text-lg font-bold font-mono text-amber-400 mt-1">
            -{metrics.maxDrawdownPct.toFixed(2)}%
          </div>
          <div className="text-[11px] font-mono text-slate-500 mt-0.5">
            {formatCurrency(metrics.maxDrawdownAmount)}
          </div>
        </div>

        <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-3.5">
          <div className="text-xs text-slate-400">分散化降回撤收益</div>
          <div className="text-lg font-bold font-mono text-cyan-300 mt-1">
            -{metrics.diversificationReductionPct.toFixed(2)}pp
          </div>
          <div className="text-[11px] font-mono text-slate-500 mt-0.5">
            单品种加权均回撤 {metrics.weightedAvgLegDrawdownPct.toFixed(1)}%
          </div>
        </div>

        <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-3.5">
          <div className="text-xs text-slate-400">卡玛比率 & 成交</div>
          <div className="text-lg font-bold font-mono text-sky-300 mt-1">
            {metrics.calmarRatio.toFixed(2)}
          </div>
          <div className="text-[11px] font-mono text-slate-500 mt-0.5">
            共 {metrics.totalTrades} 笔 ({result.legs.length} 品种)
          </div>
        </div>
      </div>

      {/* Unified Portfolio Equity & Drawdown Chart */}
      <EquityDrawdownChart
        equityCurve={result.equityCurve}
        initialCapital={result.initialCapital}
        splitIndex={result.splitIndex}
        title={`组合合并资金净值与回撤曲线 (${result.legs.length} 品种 · ${
          allocationMode === "RISK_PARITY" ? "风险平价" : "等权"
        })`}
      />

      {/* Bottom Split: Per-Contract Attribution Table + Return Correlation Matrix */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
        <div className="xl:col-span-7 bg-slate-900/90 border border-slate-800 rounded-xl p-4">
          <div className="mb-3">
            <h3 className="text-sm font-semibold text-slate-100">各品种资金权重与收益贡献</h3>
            <p className="text-xs text-slate-400 mt-0.5">
              点击“单品种详情”可立即跳转回工作台查看该合约的 K 线与逐笔交割单。
            </p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead>
                <tr className="text-slate-400 border-b border-slate-800">
                  <th className="py-2 pr-2">合约</th>
                  <th className="py-2 px-2 text-right">权重</th>
                  <th className="py-2 px-2 text-right">净盈亏</th>
                  <th className="py-2 px-2 text-right">全样本</th>
                  <th className="py-2 px-2 text-right">样本外</th>
                  <th className="py-2 px-2 text-right">夏普</th>
                  <th className="py-2 px-2 text-right">最大回撤</th>
                  <th className="py-2 pl-2 text-right">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70 font-mono">
                {result.legs.map((leg) => (
                  <tr key={leg.symbol} className="hover:bg-slate-800/40">
                    <td className="py-2.5 pr-2 font-sans">
                      <div className="font-mono font-semibold text-slate-100">{leg.symbol}</div>
                      <div className="text-[11px] text-slate-400">
                        {leg.name} · {leg.sector}
                      </div>
                    </td>
                    <td className="py-2.5 px-2 text-right text-indigo-300">
                      {(leg.weight * 100).toFixed(1)}%
                    </td>
                    <td
                      className={`py-2.5 px-2 text-right font-semibold ${
                        leg.netProfit >= 0 ? "text-rose-400" : "text-emerald-400"
                      }`}
                    >
                      {formatSignedCurrency(leg.netProfit)}
                    </td>
                    <td
                      className={`py-2.5 px-2 text-right ${
                        leg.totalReturnPct >= 0 ? "text-rose-400" : "text-emerald-400"
                      }`}
                    >
                      {formatPct(leg.totalReturnPct, 1)}
                    </td>
                    <td
                      className={`py-2.5 px-2 text-right ${
                        leg.outOfSampleReturnPct >= 0 ? "text-rose-400" : "text-emerald-400"
                      }`}
                    >
                      {formatPct(leg.outOfSampleReturnPct, 1)}
                    </td>
                    <td className="py-2.5 px-2 text-right text-slate-200">
                      {leg.sharpeRatio.toFixed(2)}
                    </td>
                    <td className="py-2.5 px-2 text-right text-amber-400">
                      -{leg.maxDrawdownPct.toFixed(1)}%
                    </td>
                    <td className="py-2.5 pl-2 text-right font-sans">
                      <button
                        type="button"
                        onClick={() => onInspectContract(leg.symbol)}
                        className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs transition"
                      >
                        单品种详情
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {/* Correlation Matrix Heatmap */}
        <div className="xl:col-span-5 bg-slate-900/90 border border-slate-800 rounded-xl p-4">
          <div className="mb-3">
            <h3 className="text-sm font-semibold text-slate-100">策略逐 Bar 净值相关性矩阵</h3>
            <p className="text-xs text-slate-400 mt-0.5">
              相关性越接近 0 或为负，跨品种分散对冲回撤的效果越好。
            </p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-xs font-mono">
              <thead>
                <tr>
                  <th className="p-1.5 text-left text-slate-500 border border-slate-800 bg-slate-950/60">
                    品种
                  </th>
                  {result.symbols.map((sym) => (
                    <th
                      key={sym}
                      className="p-1.5 text-center text-slate-300 border border-slate-800 bg-slate-950/60"
                    >
                      {sym.replace(/\d+$/, "")}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {result.symbols.map((rowSym, i) => (
                  <tr key={rowSym}>
                    <td className="p-1.5 font-semibold text-slate-300 border border-slate-800 bg-slate-950/60">
                      {rowSym.replace(/\d+$/, "")}
                    </td>
                    {result.symbols.map((colSym, j) => {
                      const val = result.correlationMatrix[i]?.[j] ?? 0;
                      const isDiag = i === j;
                      return (
                        <td
                          key={colSym}
                          style={{ backgroundColor: corrCellColor(val, isDiag) }}
                          className={`p-1.5 text-center border border-slate-800 ${
                            isDiag ? "text-indigo-200 font-bold" : "text-slate-100"
                          }`}
                        >
                          {val.toFixed(2)}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
};
