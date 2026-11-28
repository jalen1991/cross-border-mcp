import React from "react";
import { RobustnessStressResult } from "../types/futures";
import { formatCurrency, formatPct } from "../utils/format";

interface RobustnessPanelProps {
  result: RobustnessStressResult;
  currentSlippageTicks: number;
}

export const RobustnessPanel: React.FC<RobustnessPanelProps> = ({
  result,
  currentSlippageTicks,
}) => {
  const maxAbsRet = Math.max(
    1,
    ...result.paths.map((p) => Math.abs(p.outOfSampleReturnPct))
  );
  const winRate =
    result.paths.length > 0 ? (result.positiveOosCount / result.paths.length) * 100 : 0;

  return (
    <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
      {/* Multi-Seed OOS Stress Distribution */}
      <div className="xl:col-span-7 bg-slate-900/90 border border-slate-800 rounded-xl p-4 flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-slate-100">
              多路径样本外鲁棒性压测 ({result.paths.length} 条独立随机行情路径)
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              检验当前参数在不同行情结构下的样本外存活率，避免只对单一路径碰巧有效。
            </p>
          </div>
          <span
            className={`px-2.5 py-1 rounded-lg text-xs font-mono font-semibold border ${
              winRate >= 50
                ? "bg-rose-500/15 text-rose-300 border-rose-500/40"
                : "bg-amber-500/15 text-amber-300 border-amber-500/40"
            }`}
          >
            样本外正收益占比 {result.positiveOosCount}/{result.paths.length} ({winRate.toFixed(0)}%)
          </span>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
          <div className="rounded-lg bg-slate-950/70 border border-slate-800 p-2.5">
            <div className="text-slate-400">中位样本外收益</div>
            <div
              className={`text-base font-bold font-mono mt-0.5 ${
                result.medianOosReturnPct >= 0 ? "text-rose-400" : "text-emerald-400"
              }`}
            >
              {formatPct(result.medianOosReturnPct)}
            </div>
          </div>
          <div className="rounded-lg bg-slate-950/70 border border-slate-800 p-2.5">
            <div className="text-slate-400">中位样本外夏普</div>
            <div className="text-base font-bold font-mono text-indigo-300 mt-0.5">
              {result.medianOosSharpe.toFixed(2)}
            </div>
          </div>
          <div className="rounded-lg bg-slate-950/70 border border-slate-800 p-2.5">
            <div className="text-slate-400">中位全样本收益</div>
            <div
              className={`text-base font-bold font-mono mt-0.5 ${
                result.medianFullReturnPct >= 0 ? "text-rose-400" : "text-emerald-400"
              }`}
            >
              {formatPct(result.medianFullReturnPct)}
            </div>
          </div>
          <div className="rounded-lg bg-slate-950/70 border border-slate-800 p-2.5">
            <div className="text-slate-400">最差路径最大回撤</div>
            <div className="text-base font-bold font-mono text-amber-400 mt-0.5">
              -{result.worstMaxDrawdownPct.toFixed(1)}%
            </div>
          </div>
        </div>

        {/* Distribution Bar Chart */}
        <div className="grid grid-cols-6 sm:grid-cols-12 gap-1.5 items-end pt-2">
          {result.paths.map((p) => {
            const heightPct = Math.max(10, (Math.abs(p.outOfSampleReturnPct) / maxAbsRet) * 100);
            const isPos = p.outOfSampleReturnPct >= 0;
            return (
              <div
                key={p.seedOffset}
                className="flex flex-col items-center gap-1"
                title={`路径 #${p.seedOffset + 1}: 样本外 ${formatPct(
                  p.outOfSampleReturnPct
                )} | 夏普 ${p.outOfSampleSharpe.toFixed(2)} | 回撤 -${p.maxDrawdownPct.toFixed(
                  1
                )}%`}
              >
                <span
                  className={`text-[10px] font-mono ${
                    isPos ? "text-rose-400" : "text-emerald-400"
                  }`}
                >
                  {p.outOfSampleReturnPct >= 0 ? "+" : ""}
                  {p.outOfSampleReturnPct.toFixed(1)}
                </span>
                <div className="w-full h-24 bg-slate-950/80 border border-slate-800/80 rounded flex items-end p-0.5">
                  <div
                    className={`w-full rounded-sm transition-all ${
                      isPos ? "bg-rose-500/75" : "bg-emerald-500/75"
                    }`}
                    style={{ height: `${heightPct}%` }}
                  />
                </div>
                <span className="text-[10px] font-mono text-slate-500">#{p.seedOffset + 1}</span>
              </div>
            );
          })}
        </div>
      </div>

      {/* Slippage Impact Sensitivity */}
      <div className="xl:col-span-5 bg-slate-900/90 border border-slate-800 rounded-xl p-4 flex flex-col gap-3">
        <div>
          <h3 className="text-sm font-semibold text-slate-100">交易摩擦与滑点冲击敏感度</h3>
          <p className="text-xs text-slate-400 mt-0.5">
            模拟单边滑点从 0 跳增至 4 跳时，策略全样本与样本外绩效的衰减速度。
          </p>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left font-mono">
            <thead>
              <tr className="text-slate-400 border-b border-slate-800 font-sans">
                <th className="py-2 pr-2">单边滑点</th>
                <th className="py-2 px-2 text-right">全样本收益</th>
                <th className="py-2 px-2 text-right">样本外收益</th>
                <th className="py-2 px-2 text-right">样本外夏普</th>
                <th className="py-2 pl-2 text-right">累计滑点成本</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {result.slippageCurve.map((pt) => {
                const isCurrent = pt.slippageTicks === currentSlippageTicks;
                return (
                  <tr
                    key={pt.slippageTicks}
                    className={isCurrent ? "bg-indigo-950/50" : "hover:bg-slate-800/40"}
                  >
                    <td className="py-2.5 pr-2 font-sans text-slate-200">
                      <span className="font-mono font-semibold">{pt.slippageTicks}</span> 跳
                      {isCurrent && (
                        <span className="ml-1.5 px-1.5 py-0.2 rounded bg-indigo-600/80 text-[10px] text-white">
                          当前
                        </span>
                      )}
                    </td>
                    <td
                      className={`py-2.5 px-2 text-right ${
                        pt.totalReturnPct >= 0 ? "text-rose-400" : "text-emerald-400"
                      }`}
                    >
                      {formatPct(pt.totalReturnPct, 2)}
                    </td>
                    <td
                      className={`py-2.5 px-2 text-right font-semibold ${
                        pt.outOfSampleReturnPct >= 0 ? "text-rose-400" : "text-emerald-400"
                      }`}
                    >
                      {formatPct(pt.outOfSampleReturnPct, 2)}
                    </td>
                    <td className="py-2.5 px-2 text-right text-indigo-300">
                      {pt.outOfSampleSharpe.toFixed(2)}
                    </td>
                    <td className="py-2.5 pl-2 text-right text-slate-400">
                      {formatCurrency(pt.totalSlippageCost)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
