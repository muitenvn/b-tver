import { useEffect, useRef } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Loader2,
  RefreshCw,
  Square,
  Terminal,
  Trash2,
  XCircle,
} from 'lucide-react';
import type { BotLogEntry, BotSessionRecord } from '../types';
import { formatElapsedDuration, formatTimestampVi } from '../utils/storage';

interface BotLogPanelProps {
  logs: BotLogEntry[];
  history: BotSessionRecord[];
  loading: boolean;
  error: string | null;
  lastSyncedAt: number | null;
  nowMs: number;
  onRefresh: () => void;
  onClearLogs: () => void;
}

function getSessionMeta(status: BotSessionRecord['status']): {
  label: string;
  colorClass: string;
} {
  switch (status) {
    case 'running':
      return { label: 'Đang chạy', colorClass: 'text-[#27d884]' };
    case 'initializing':
      return { label: 'Đang khởi tạo', colorClass: 'text-[#e3b341]' };
    case 'completed':
      return { label: 'Hoàn tất', colorClass: 'text-[#27d884]' };
    case 'stopped':
      return { label: 'Đã dừng', colorClass: 'text-[#9cb0a5]' };
    default:
      return { label: 'Lỗi phiên', colorClass: 'text-[#f0706b]' };
  }
}

function SessionStatusIcon({
  status,
  className,
}: {
  status: BotSessionRecord['status'];
  className: string;
}) {
  switch (status) {
    case 'running':
      return <Loader2 className={`${className} animate-spin`} aria-hidden="true" />;
    case 'initializing':
      return <Clock className={className} aria-hidden="true" />;
    case 'completed':
      return <CheckCircle2 className={className} aria-hidden="true" />;
    case 'stopped':
      return <Square className={className} aria-hidden="true" />;
    default:
      return <XCircle className={className} aria-hidden="true" />;
  }
}

export function BotLogPanel({
  logs,
  history,
  loading,
  error,
  lastSyncedAt,
  nowMs,
  onRefresh,
  onClearLogs,
}: BotLogPanelProps) {
  const logContainerRef = useRef<HTMLDivElement | null>(null);
  const shouldAutoScrollRef = useRef(true);
  const lastLogId = logs.length > 0 ? logs[logs.length - 1].id : null;

  const handleLogScroll = () => {
    const el = logContainerRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    shouldAutoScrollRef.current = distanceFromBottom <= 36;
  };

  useEffect(() => {
    if (logs.length === 0) {
      shouldAutoScrollRef.current = true;
      return;
    }
    const el = logContainerRef.current;
    if (el && shouldAutoScrollRef.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [lastLogId, logs.length]);

  return (
    <div className="space-y-6">
      {/* Nhật ký chạy trực tiếp */}
      <section
        id="logs"
        className="rounded-xl border border-[#1e2e26] bg-[#0d1511] p-5"
        aria-labelledby="logs-heading"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#1e2e26] pb-4">
          <div>
            <div className="flex items-center gap-2">
              <Terminal className="h-4 w-4 shrink-0 text-[#3fd8ee]" aria-hidden="true" />
              <h2 id="logs-heading" className="text-[16px] font-semibold text-[#e8f1ec]">
                Nhật ký hoạt động trực tiếp
              </h2>
            </div>
            <p className="mt-1 text-[13px] text-[#9cb0a5]">
              Cập nhật mỗi 5 giây (tiết kiệm CPU)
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

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClearLogs}
              disabled={logs.length === 0}
              className="inline-flex min-h-[40px] cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#24372d] bg-[#142019] px-3 py-2 text-[13px] font-medium text-[#9cb0a5] transition-colors hover:text-[#e8f1ec] disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Trash2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>Xoá log</span>
            </button>

            <button
              type="button"
              onClick={onRefresh}
              disabled={loading}
              className="inline-flex min-h-[40px] cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#24372d] bg-[#142019] px-3 py-2 text-[13px] font-medium text-[#e8f1ec] transition-colors hover:border-[#27d884]/60 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 shrink-0 ${loading ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span>Làm mới</span>
            </button>
          </div>
        </div>

        {error ? (
          <div className="mt-4 rounded-lg border border-[#f0706b]/40 bg-[#1e1212] p-4">
            <div className="flex items-start gap-2.5">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#f0706b]" aria-hidden="true" />
              <p className="text-[13px] leading-relaxed text-[#f6b8b5]">{error}</p>
            </div>
          </div>
        ) : logs.length === 0 ? (
          <div className="mt-4 rounded-lg border border-[#1e2e26] bg-[#070b09] px-4 py-8 text-center">
            <p className="text-[13px] text-[#8ca397]">
              Chưa có dòng nhật ký nào. Nhấn <strong className="text-[#e8f1ec]">BẬT BOT</strong> để xem quá trình dò server và kết nối tại đây.
            </p>
          </div>
        ) : (
          <div
            ref={logContainerRef}
            onScroll={handleLogScroll}
            className="mt-4 max-h-[300px] overflow-y-auto rounded-lg border border-[#1e2e26] bg-[#070b09] p-3.5 font-mono text-[12px] leading-relaxed"
            role="log"
            aria-live="polite"
          >
            {logs.map((entry) => (
              <div
                key={entry.id}
                className={`break-words py-0.5 ${
                  entry.stream === 'stderr'
                    ? 'text-[#f0706b]'
                    : entry.stream === 'system'
                      ? 'text-[#3fd8ee]'
                      : 'text-[#d5e4dc]'
                }`}
              >
                {entry.message}
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Lịch sử phiên gần đây */}
      <section
        id="history"
        className="rounded-xl border border-[#1e2e26] bg-[#0d1511] p-5"
        aria-labelledby="history-heading"
      >
        <div className="border-b border-[#1e2e26] pb-4">
          <h2 id="history-heading" className="text-[16px] font-semibold text-[#e8f1ec]">
            Phiên chạy gần đây
          </h2>
          <p className="mt-1 text-[13px] text-[#9cb0a5]">
            Lưu lịch sử các phiên bot chạy trực tiếp trên máy chủ này
          </p>
        </div>

        {history.length === 0 ? (
          <div className="py-7 text-center">
            <p className="text-[13px] text-[#8ca397]">Chưa có phiên nào được khởi chạy.</p>
          </div>
        ) : (
          <ul className="divide-y divide-[#1e2e26]">
            {history.map((session) => {
              const meta = getSessionMeta(session.status);
              const active = session.status === 'running' || session.status === 'initializing';
              const duration = active
                ? formatElapsedDuration(session.started_at, undefined, nowMs)
                : formatElapsedDuration(
                    session.started_at,
                    session.ended_at || session.started_at,
                    nowMs
                  );

              return (
                <li
                  key={session.id}
                  className="flex flex-col gap-1.5 py-3.5 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[14px]">
                      <span
                        className={`inline-flex items-center gap-1.5 font-semibold ${meta.colorClass}`}
                      >
                        <SessionStatusIcon status={session.status} className="h-4 w-4 shrink-0" />
                        <span>{meta.label}</span>
                      </span>
                      <span className="text-[#5b7166]" aria-hidden="true">
                        ·
                      </span>
                      <span className="font-mono tabular-nums font-medium text-[#e8f1ec]">
                        #{session.id}
                      </span>
                      <span className="text-[#5b7166]" aria-hidden="true">
                        ·
                      </span>
                      <span className="font-mono text-[13px] text-[#b9cbc1]">
                        {session.host}:{session.port}
                      </span>
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-x-2 text-[12px] text-[#8ca397]">
                      <span className="font-mono tabular-nums">
                        Bắt đầu {formatTimestampVi(session.started_at)}
                      </span>
                      <span className="text-[#4d6257]" aria-hidden="true">
                        ·
                      </span>
                      <span className="font-mono tabular-nums">MC {session.version}</span>
                      <span className="text-[#4d6257]" aria-hidden="true">
                        ·
                      </span>
                      <span className="font-mono tabular-nums">Giới hạn {session.play_minutes}p</span>
                    </div>
                  </div>

                  <div className="shrink-0 font-mono text-[14px] font-medium tabular-nums text-[#e8f1ec]">
                    {duration}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
