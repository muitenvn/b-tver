import {
  AlertCircle,
  CheckCircle2,
  Clock,
  ExternalLink,
  Loader2,
  RefreshCw,
  Square,
  XCircle,
} from 'lucide-react';
import type { WorkflowRun } from '../types';
import { isRunActive } from '../services/githubApi';
import { formatElapsedDuration, formatTimestampVi } from '../utils/storage';

interface RunHistoryPanelProps {
  configured: boolean;
  runs: WorkflowRun[];
  loading: boolean;
  error: string | null;
  lastSyncedAt: number | null;
  nowMs: number;
  onRefresh: () => void;
  onOpenConfig: () => void;
}

function getRunStatusMeta(run: WorkflowRun): {
  label: string;
  colorClass: string;
  icon: 'running' | 'queued' | 'success' | 'cancelled' | 'failure';
} {
  if (run.status === 'in_progress') {
    return { label: 'Đang chạy', colorClass: 'text-[#27d884]', icon: 'running' };
  }
  if (
    run.status === 'queued' ||
    run.status === 'waiting' ||
    run.status === 'requested' ||
    run.status === 'pending'
  ) {
    return { label: 'Đang khởi tạo', colorClass: 'text-[#e3b341]', icon: 'queued' };
  }
  if (run.conclusion === 'success') {
    return { label: 'Hoàn tất', colorClass: 'text-[#27d884]', icon: 'success' };
  }
  if (run.conclusion === 'cancelled') {
    return { label: 'Đã dừng', colorClass: 'text-[#9cb0a5]', icon: 'cancelled' };
  }
  if (run.conclusion === 'timed_out') {
    return { label: 'Hết giờ', colorClass: 'text-[#e3b341]', icon: 'queued' };
  }
  return { label: 'Lỗi phiên', colorClass: 'text-[#f0706b]', icon: 'failure' };
}

function RunStatusIcon({ type, className }: { type: string; className: string }) {
  switch (type) {
    case 'running':
      return <Loader2 className={`${className} animate-spin`} aria-hidden="true" />;
    case 'queued':
      return <Clock className={className} aria-hidden="true" />;
    case 'success':
      return <CheckCircle2 className={className} aria-hidden="true" />;
    case 'cancelled':
      return <Square className={className} aria-hidden="true" />;
    default:
      return <XCircle className={className} aria-hidden="true" />;
  }
}

export function RunHistoryPanel({
  configured,
  runs,
  loading,
  error,
  lastSyncedAt,
  nowMs,
  onRefresh,
  onOpenConfig,
}: RunHistoryPanelProps) {
  return (
    <section
      id="history"
      className="rounded-xl border border-[#1e2e26] bg-[#0d1511] p-5"
      aria-labelledby="history-heading"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-[#1e2e26]">
        <div>
          <h2 id="history-heading" className="text-[16px] font-semibold text-[#e8f1ec]">
            Phiên chạy gần đây
          </h2>
          <p className="mt-1 text-[13px] text-[#9cb0a5]">
            Tự động cập nhật mỗi 6 giây
            {lastSyncedAt ? (
              <>
                <span className="mx-1.5 text-[#5b7166]" aria-hidden="true">
                  ·
                </span>
                <span className="font-mono tabular-nums text-[#b9cbc1]">
                  {formatTimestampVi(new Date(lastSyncedAt).toISOString())}
                </span>
              </>
            ) : null}
          </p>
        </div>

        <button
          type="button"
          onClick={onRefresh}
          disabled={!configured || loading}
          className="inline-flex min-h-[44px] cursor-pointer items-center gap-2 whitespace-nowrap rounded-lg border border-[#24372d] bg-[#142019] px-3.5 py-2 text-[13px] font-medium text-[#e8f1ec] transition-colors hover:border-[#27d884]/60 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <RefreshCw
            className={`h-4 w-4 shrink-0 ${loading ? 'animate-spin' : ''}`}
            aria-hidden="true"
          />
          <span>Làm mới</span>
        </button>
      </div>

      {!configured ? (
        <div className="py-8 text-center">
          <p className="text-[14px] text-[#9cb0a5]">
            Chưa có thông tin kết nối GitHub API để theo dõi lịch sử workflow.
          </p>
          <button
            type="button"
            onClick={onOpenConfig}
            className="mt-4 inline-flex min-h-[44px] cursor-pointer items-center justify-center whitespace-nowrap rounded-lg border border-[#27d884] bg-[#16352a] px-4 py-2 text-[13px] font-semibold text-[#27d884] transition-colors hover:bg-[#1c4234]"
          >
            Nhập cấu hình GitHub
          </button>
        </div>
      ) : error ? (
        <div className="mt-4 rounded-lg border border-[#f0706b]/40 bg-[#1e1212] p-4">
          <div className="flex items-start gap-2.5">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#f0706b]" aria-hidden="true" />
            <p className="text-[13px] leading-relaxed text-[#f6b8b5]">{error}</p>
          </div>
        </div>
      ) : loading && runs.length === 0 ? (
        <div className="divide-y divide-[#1e2e26]" aria-label="Đang tải danh sách phiên chạy">
          {[0, 1, 2].map((idx) => (
            <div key={idx} className="flex h-[68px] items-center justify-between gap-4 py-3.5">
              <div className="space-y-2 flex-1">
                <div className="h-4 w-40 rounded bg-[#142019]" />
                <div className="h-3 w-56 rounded bg-[#142019]" />
              </div>
              <div className="h-9 w-20 rounded-lg bg-[#142019]" />
            </div>
          ))}
        </div>
      ) : runs.length === 0 ? (
        <div className="py-8 text-center">
          <p className="text-[14px] text-[#9cb0a5]">
            Chưa có phiên chạy nào cho workflow{' '}
            <span className="font-mono text-[#e8f1ec]">run-bot.yml</span>. Nhấn BẬT BOT để khởi chạy phiên đầu tiên.
          </p>
        </div>
      ) : (
        <ul className="divide-y divide-[#1e2e26]">
          {runs.map((run) => {
            const active = isRunActive(run);
            const meta = getRunStatusMeta(run);
            const startRef = run.run_started_at || run.created_at;
            const duration = active
              ? formatElapsedDuration(startRef, undefined, nowMs)
              : formatElapsedDuration(startRef, run.updated_at, nowMs);

            return (
              <li
                key={run.id}
                className="flex flex-col gap-3 py-3.5 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[14px]">
                    <span className={`inline-flex items-center gap-1.5 font-semibold ${meta.colorClass}`}>
                      <RunStatusIcon type={meta.icon} className="h-4 w-4 shrink-0" />
                      <span>{meta.label}</span>
                    </span>
                    <span className="text-[#5b7166]" aria-hidden="true">
                      ·
                    </span>
                    <span className="font-mono tabular-nums font-medium text-[#e8f1ec]">
                      #{run.run_number}
                    </span>
                    <span className="text-[#5b7166]" aria-hidden="true">
                      ·
                    </span>
                    <span className="font-mono tabular-nums text-[13px] text-[#b9cbc1]">
                      {duration}
                    </span>
                  </div>

                  <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px] text-[#8ca397]">
                    <span className="font-mono tabular-nums">
                      Bắt đầu {formatTimestampVi(run.created_at)}
                    </span>
                    <span className="text-[#4d6257]" aria-hidden="true">
                      ·
                    </span>
                    <span className="font-mono">{run.head_branch}</span>
                    <span className="text-[#4d6257]" aria-hidden="true">
                      ·
                    </span>
                    <span className="font-mono tabular-nums">ID {run.id}</span>
                  </div>
                </div>

                <a
                  href={run.html_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex min-h-[44px] shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-[#24372d] bg-[#142019] px-3.5 py-2 text-[13px] font-medium text-[#e8f1ec] transition-colors hover:border-[#3fd8ee] hover:text-[#3fd8ee]"
                >
                  <span>Mở log</span>
                  <ExternalLink className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                </a>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
