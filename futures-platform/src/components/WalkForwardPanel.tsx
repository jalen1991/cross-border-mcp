import React, { useMemo } from "react";
import { WalkForwardResult } from "../types/futures";
import { formatCurrency, formatPct } from "../utils/format";

interface WalkForwardPanelProps {
  result: WalkForwardResult;
  initialCapital: number;
}

export const WalkForwardPanel: React.FC<WalkForwardPanelProps> = ({
  result,
  initialCapital,
}) => {
  const curve = useMemo(() => {
    const pts = result.stitchedOosEquity;
    if (pts.length < 2) return null;
    const w = 880;
    const h = 110;
    const padX = 10;
    const padY = 12;
    let minE = initialCapital;
    let maxE = initialCapital;
    for (const pt of pts) {
      if (pt.equity < minE) minE = pt.equity;
      if (pt.equity > maxE) maxE = pt.equity;
    }
    const span = Math.max(maxE - minE, initialCapital * 0.005);
    const xFor = (i: number) => padX + (i / (pts.length - 1)) * (w - padX * 2);
    const yFor = (val: number) =>
      padY + (h - padY * 2) - ((val - minE) / span) * (h - padY * 2);
    const path = pts
      .map((pt, i) => `${i === 0 ? "M" : "L"}${xFor(i).toFixed(1)},${yFor(pt.equity).toFixed(1)}`)
      .join(" ");
    const baseY = yFor(initialCapital);
    return { w, h, path, baseY, minE, maxE, finalEq: pts[pts.length - 1].equity };
  }, [result.stitchedOosEquity, initialCapital]);

  const alphaVsBase = result.stitchedOosReturnPct - result.baselineOosReturnPct;

  return (
    <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-4 flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-slate-100">
            滚动步进样本外检验 (Walk-Forward Optimization · {result.folds.length} 折)
          </h3>
          <p className="text-xs text-slate-400 mt-0.5">
            每折仅在历史训练窗内网格寻优，冻结参数后在前瞻测试窗运行，拼接真实滚动样本外资金曲线，检验参数跨周期稳定性。
          </p>
        </div>
        <span
          className={`px-2.5 py-1 rounded-lg text-xs font-mono font-semibold border ${
            result.efficiencyRatio >= 0.5
              ? "bg-rose-500/15 text-rose-300 border-rose-500/40"
              : "bg-amber-500/15 text-amber-300 border-amber-500/40"
          }`}
        >
          WFO 效率比 {result.efficiencyRatio.toFixed(2)} · 盈利折 {result.positiveFolds}/
          {result.folds.length}
        </span>
      </div>

      {/* WFO Summary Metrics */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 text-xs">
        <div className="rounded-lg bg-slate-950/70 border border-slate-800 p-2.5">
          <div className="text-slate-400">拼接样本外收益</div>
          <div
            className={`text-base font-bold font-mono mt-0.5 ${
              result.stitchedOosReturnPct >= 0 ? "text-rose-400" : "text-emerald-400"
            }`}
          >
            {formatPct(result.stitchedOosReturnPct)}
          </div>
        </div>
        <div className="rounded-lg bg-slate-950/70 border border-slate-800 p-2.5">
          <div className="text-slate-400">同期固定参数收益</div>
          <div
            className={`text-base font-bold font-mono mt-0.5 ${
              result.baselineOosReturnPct >= 0 ? "text-slate-100" : "text-slate-400"
            }`}
          >
            {formatPct(result.baselineOosReturnPct)}
          </div>
        </div>
        <div className="rounded-lg bg-slate-950/70 border border-slate-800 p-2.5">
          <div className="text-slate-400">滚动重优超额</div>
          <div
            className={`text-base font-bold font-mono mt-0.5 ${
              alphaVsBase >= 0 ? "text-cyan-300" : "text-amber-300"
            }`}
          >
            {formatPct(alphaVsBase)}
          </div>
        </div>
        <div className="rounded-lg bg-slate-950/70 border border-slate-800 p-2.5">
          <div className="text-slate-400">拼接样本外夏普</div>
          <div className="text-base font-bold font-mono text-indigo-300 mt-0.5">
            {result.stitchedOosSharpe.toFixed(2)}
          </div>
        </div>
        <div className="rounded-lg bg-slate-950/70 border border-slate-800 p-2.5">
          <div className="text-slate-400">样本外最大回撤</div>
          <div className="text-base font-bold font-mono text-amber-400 mt-0.5">
            -{result.stitchedOosMaxDrawdownPct.toFixed(2)}%
          </div>
        </div>
      </div>

      {/* Stitched OOS Equity Curve */}
      {curve && (
        <div className="rounded-lg bg-slate-950/70 border border-slate-800/80 p-3">
          <div className="flex items-center justify-between text-[11px] font-mono text-slate-400 mb-1.5">
            <span>滚动拼接样本外净值曲线 ({result.stitchedOosEquity.length} 根测试K线)</span>
            <span>
              期末 {formatCurrency(curve.finalEq)} (区间 {formatCurrency(curve.minE)} ~{" "}
              {formatCurrency(curve.maxE)})
            </span>
          </div>
          <svg viewBox={`0 0 ${curve.w} ${curve.h}`} className="w-full h-24 block">
            <line
              x1={10}
              y1={curve.baseY}
              x2={curve.w - 10}
              y2={curve.baseY}
              stroke="#475569"
              strokeDasharray="4 4"
            />
            <path
              d={curve.path}
              fill="none"
              stroke={result.stitchedOosReturnPct >= 0 ? "#38bdf8" : "#f59e0b"}
              strokeWidth={2}
            />
          </svg>
        </div>
      )}

      {/* Per-Fold Breakdown Table */}
      <div className="overflow-x-auto">
        <table className="w-full text-xs text-left font-mono">
          <thead>
            <tr className="text-slate-400 border-b border-slate-800 font-sans">
              <th className="py-2 pr-2">折次</th>
              <th className="py-2 px-2">训练窗口</th>
              <th className="py-2 px-2">前瞻测试窗口</th>
              <th className="py-2 px-2">
                选中参数 ({result.paramXKey} / {result.paramYKey})
              </th>
              <th className="py-2 px-2 text-right">训练夏普</th>
              <th className="py-2 px-2 text-right">样本外夏普</th>
              <th className="py-2 px-2 text-right">样本外收益</th>
              <th className="py-2 px-2 text-right">测试回撤</th>
              <th className="py-2 pl-2 text-right">笔数</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/70">
            {result.folds.map((fold) => (
              <tr key={fold.foldIndex} className="hover:bg-slate-800/40">
                <td className="py-2 pr-2 text-slate-300 font-semibold">Fold #{fold.foldIndex}</td>
                <td className="py-2 px-2 text-[11px] text-slate-400">
                  {fold.trainStartTime.slice(5)} ~ {fold.trainEndTime.slice(5)}
                </td>
                <td className="py-2 px-2 text-[11px] text-cyan-300">
                  {fold.testStartTime.slice(5)} ~ {fold.testEndTime.slice(5)}
                </td>
                <td className="py-2 px-2 text-indigo-300">
                  {fold.selectedParamX} / {fold.selectedParamY}
                </td>
                <td className="py-2 px-2 text-right text-slate-300">
                  {fold.trainSharpe.toFixed(2)}
                </td>
                <td
                  className={`py-2 px-2 text-right font-semibold ${
                    fold.testSharpe >= 0 ? "text-rose-400" : "text-emerald-400"
                  }`}
                >
                  {fold.testSharpe.toFixed(2)}
                </td>
                <td
                  className={`py-2 px-2 text-right font-semibold ${
                    fold.testReturnPct >= 0 ? "text-rose-400" : "text-emerald-400"
                  }`}
                >
                  {formatPct(fold.testReturnPct, 2)}
                </td>
                <td className="py-2 px-2 text-right text-amber-400">
                  -{fold.testMaxDrawdownPct.toFixed(1)}%
                </td>
                <td className="py-2 pl-2 text-right text-slate-300">{fold.testTrades}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};
