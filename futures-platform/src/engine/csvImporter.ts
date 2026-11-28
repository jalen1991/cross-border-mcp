import { roundToTick } from "../data/contracts";
import { Candle, FuturesContract } from "../types/futures";

export interface CsvImportResult {
  ok: boolean;
  candles: Candle[];
  skippedRows: number;
  error?: string;
}

const HEADER_ALIASES: Record<string, string[]> = {
  time: ["timestamp", "datetime", "date", "time", "时间", "日期", "交易时间", "交易日期"],
  open: ["open", "开盘", "开盘价"],
  high: ["high", "最高", "最高价"],
  low: ["low", "最低", "最低价"],
  close: ["close", "收盘", "收盘价", "最新价"],
  volume: ["volume", "vol", "成交量", "量"],
  openInterest: ["openinterest", "open_interest", "oi", "持仓量", "持仓"],
};

function normalizeHeader(cell: string): string {
  return cell
    .replace(/^\uFEFF/, "")
    .trim()
    .toLowerCase()
    .replace(/[\s\-()（）]/g, "");
}

function findColumnIndex(headers: string[], key: keyof typeof HEADER_ALIASES): number {
  const aliases = HEADER_ALIASES[key];
  return headers.findIndex((h) => aliases.includes(h));
}

function parseTimestampMs(raw: string, fallbackIndex: number): { ts: number; timeStr: string } {
  const trimmed = raw.trim().replace(/^["']|["']$/g, "");
  if (!trimmed) {
    const base = Date.UTC(2026, 0, 1) + fallbackIndex * 3600_000;
    return { ts: base, timeStr: new Date(base).toISOString().slice(0, 16).replace("T", " ") };
  }
  if (/^\d{10,13}$/.test(trimmed)) {
    const num = Number(trimmed);
    const ts = trimmed.length === 10 ? num * 1000 : num;
    const d = new Date(ts);
    const timeStr = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(
      d.getUTCDate()
    ).padStart(2, "0")} ${String(d.getUTCHours()).padStart(2, "0")}:${String(
      d.getUTCMinutes()
    ).padStart(2, "0")}`;
    return { ts, timeStr };
  }
  const normalized = trimmed.replace(/\//g, "-");
  const parsed = Date.parse(normalized.includes("T") ? normalized : normalized.replace(" ", "T"));
  if (Number.isFinite(parsed)) {
    return { ts: parsed, timeStr: normalized.slice(0, 16) };
  }
  const base = Date.UTC(2026, 0, 1) + fallbackIndex * 3600_000;
  return { ts: base, timeStr: normalized.slice(0, 16) };
}

/**
 * Parses real historical futures OHLCV CSV (supports English & Chinese column names,
 * UTF-8 BOM, chronological sorting, tick rounding, and OHLC sanity normalization).
 */
export function parseHistoricalCsv(
  csvText: string,
  contract: FuturesContract
): CsvImportResult {
  const lines = csvText
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (lines.length < 31) {
    return {
      ok: false,
      candles: [],
      skippedRows: 0,
      error: "CSV 有效数据行数不足（至少需要 30 根 K 线才能运行回测）",
    };
  }

  const sep = lines[0].includes("\t") ? "\t" : ",";
  const rawHeaders = lines[0].split(sep).map(normalizeHeader);

  const timeIdx = findColumnIndex(rawHeaders, "time");
  const openIdx = findColumnIndex(rawHeaders, "open");
  const highIdx = findColumnIndex(rawHeaders, "high");
  const lowIdx = findColumnIndex(rawHeaders, "low");
  const closeIdx = findColumnIndex(rawHeaders, "close");
  const volIdx = findColumnIndex(rawHeaders, "volume");
  const oiIdx = findColumnIndex(rawHeaders, "openInterest");

  if (openIdx < 0 || highIdx < 0 || lowIdx < 0 || closeIdx < 0) {
    return {
      ok: false,
      candles: [],
      skippedRows: 0,
      error: "缺少必需列：请确保表头包含 open/high/low/close（或 开盘/最高/最低/收盘）",
    };
  }

  const parsed: Candle[] = [];
  let skippedRows = 0;

  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i].split(sep).map((c) => c.trim().replace(/^["']|["']$/g, ""));
    const oRaw = Number(cols[openIdx]);
    const hRaw = Number(cols[highIdx]);
    const lRaw = Number(cols[lowIdx]);
    const cRaw = Number(cols[closeIdx]);

    if (
      !Number.isFinite(oRaw) ||
      !Number.isFinite(hRaw) ||
      !Number.isFinite(lRaw) ||
      !Number.isFinite(cRaw) ||
      oRaw <= 0 ||
      cRaw <= 0
    ) {
      skippedRows++;
      continue;
    }

    const { ts, timeStr } = parseTimestampMs(timeIdx >= 0 ? cols[timeIdx] ?? "" : "", i);
    const open = roundToTick(oRaw, contract.tickSize);
    const close = roundToTick(cRaw, contract.tickSize);
    const high = roundToTick(Math.max(open, close, hRaw), contract.tickSize);
    const low = roundToTick(Math.min(open, close, lRaw), contract.tickSize);

    const volNum = volIdx >= 0 ? Number(cols[volIdx]) : NaN;
    const oiNum = oiIdx >= 0 ? Number(cols[oiIdx]) : NaN;
    const volume = Number.isFinite(volNum) && volNum > 0 ? Math.round(volNum) : 10000;
    const openInterest = Number.isFinite(oiNum) && oiNum > 0 ? Math.round(oiNum) : 80000;

    parsed.push({
      timestamp: ts,
      timeStr,
      open,
      high,
      low,
      close,
      volume,
      openInterest,
    });
  }

  if (parsed.length < 30) {
    return {
      ok: false,
      candles: [],
      skippedRows,
      error: `仅解析出 ${parsed.length} 根有效 K 线（至少需要 30 根），请检查数值格式`,
    };
  }

  parsed.sort((a, b) => a.timestamp - b.timestamp);

  return {
    ok: true,
    candles: parsed,
    skippedRows,
  };
}

export function exportCandlesToCsv(candles: Candle[]): string {
  const header = "datetime,open,high,low,close,volume,openInterest";
  const rows = candles.map((c) =>
    [c.timeStr, c.open, c.high, c.low, c.close, c.volume, c.openInterest].join(",")
  );
  return [header, ...rows].join("\n");
}
