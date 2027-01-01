import { Cpu, MemoryStick } from 'lucide-react';
import type { BotStatusKind, BotSystemMetrics } from '../types';

interface SystemMetricsBarProps {
  metrics: BotSystemMetrics | null;
  statusKind: BotStatusKind;
}

function fmtPct(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '—';
  return `${value.toFixed(1).replace('.', ',')}%`;
}

function fmtMb(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '—';
  return value >= 1024 ? `${(value / 1024).toFixed(2).replace('.', ',')} GB` : `${Math.round(value)} MB`;
}

function getBarColor(pct: number): string {
  if (pct >= 90) return 'bg-[#ff8f88]';
  if (pct >= 75) return 'bg-[#f4c66a]';
  return 'bg-[#8fe388]';
}

export function SystemMetricsBar({ metrics, statusKind }: SystemMetricsBarProps) {
  const isRunningOrInit = statusKind === 'running' || statusKind === 'initializing';
  const cpuCount = metrics?.host_cpu_count ?? 1;
  const hostTotalMb = metrics?.host_total_mb ?? 0;
  const hostUsedMb = metrics?.host_used_mb ?? 0;
  const ramPct = hostTotalMb > 0 ? Math.min(100, Math.round((hostUsedMb / hostTotalMb) * 100)) : 0;

  // CPU hiển thị theo tổng năng lực (0–100%) kèm thanh tiến độ mượt
  const botCpuPct = isRunningOrInit ? (metrics?.bot_cpu_pct ?? null) : null;
  const serverCpuPct = metrics ? metrics.server_cpu_pct : null;
  const activeCpuTotal =
    metrics !== null ? Math.round(((metrics.server_cpu_pct + (botCpuPct ?? 0)) / cpuCount) * 10) / 10 : null;
  const cpuBarPct = activeCpuTotal !== null ? Math.min(100, Math.max(0, activeCpuTotal)) : 0;

  const botRamText = isRunningOrInit
    ? metrics?.bot_rss_mb !== null && metrics?.bot_rss_mb !== undefined
      ? `Bot ${fmtMb(metrics.bot_rss_mb)}${metrics.bot_heap_mb !== null ? ` (heap ${fmtMb(metrics.bot_heap_mb)})` : ''}`
      : 'Bot đang đo…'
    : 'Bot đang tắt';

  const botCpuText = isRunningOrInit
    ? botCpuPct !== null
      ? `Bot ${fmtPct(botCpuPct)}`
      : 'Bot đang đo…'
    : 'Bot đang tắt';

  return (
    <section
      aria-label="Theo dõi CPU và RAM"
      className="mb-3 grid grid-cols-2 gap-2 min-[901px]:mb-3.5 min-[901px]:gap-3"
    >
      {/* CPU */}
      <div className="min-w-0 rounded-[16px] border border-[#263a30] bg-[#15201b] px-3 py-2.5 min-[901px]:px-4 min-[901px]:py-3">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex min-w-0 items-center gap-1.5 text-[12px] font-medium text-[#93ac9f]">
            <Cpu className="h-3.5 w-3.5 shrink-0 text-[#8fe388]" aria-hidden="true" />
            <span className="truncate">CPU ({cpuCount} nhân)</span>
          </span>
          <strong className="shrink-0 font-mono text-[13px] font-semibold tabular-nums text-[#edf6f0] min-[901px]:text-[14px]">
            {fmtPct(activeCpuTotal)}
          </strong>
        </div>
        <div className="mt-2 h-[6px] overflow-hidden rounded-full bg-[#0a100d]">
          <div
            className={`h-full rounded-full transition-[width] duration-300 ${getBarColor(cpuBarPct)}`}
            style={{ width: `${cpuBarPct}%` }}
          />
        </div>
        <p className="mt-1.5 truncate font-mono text-[11px] tabular-nums text-[#93ac9f] min-[901px]:text-[12px]">
          {botCpuText}
          <span className="hidden sm:inline"> · Web {fmtPct(serverCpuPct)}</span>
        </p>
      </div>

      {/* RAM */}
      <div className="min-w-0 rounded-[16px] border border-[#263a30] bg-[#15201b] px-3 py-2.5 min-[901px]:px-4 min-[901px]:py-3">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex min-w-0 items-center gap-1.5 text-[12px] font-medium text-[#93ac9f]">
            <MemoryStick className="h-3.5 w-3.5 shrink-0 text-[#8fe388]" aria-hidden="true" />
            <span className="truncate">RAM</span>
          </span>
          <strong className="shrink-0 font-mono text-[13px] font-semibold tabular-nums text-[#edf6f0] min-[901px]:text-[14px]">
            {metrics ? `${ramPct}%` : '—'}
          </strong>
        </div>
        <div className="mt-2 h-[6px] overflow-hidden rounded-full bg-[#0a100d]">
          <div
            className={`h-full rounded-full transition-[width] duration-300 ${getBarColor(ramPct)}`}
            style={{ width: `${ramPct}%` }}
          />
        </div>
        <p className="mt-1.5 truncate font-mono text-[11px] tabular-nums text-[#93ac9f] min-[901px]:text-[12px]">
          {botRamText}
          <span className="hidden sm:inline">
            {metrics ? ` · ${fmtMb(hostUsedMb)} / ${fmtMb(hostTotalMb)}` : ''}
          </span>
        </p>
      </div>
    </section>
  );
}
