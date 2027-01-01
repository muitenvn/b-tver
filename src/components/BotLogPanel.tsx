import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Clock,
  Copy,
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
      return <CheckCircle2 className={className} aria-hidden="true" />;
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

function compactLogLine(raw: string): string | null {
  const line = raw.trim();
  if (!line) return null;
  if (line.includes('UNDICI-EHPA') || line.includes('--trace-warnings')) return null;

  let s = line
    .replace(/^\[(\d{2}:\d{2}:\d{2})\]\s*/, '$1 ')
    .replace(/\[ZERODECODE\]\s*Đã bật bộ lọc Zero-Decode \(([^,]+),\s*v([^)]+)\)\s*—\s*bỏ qua giải mã (\d+) loại gói tin thừa ở tầng byte thô\.?/, '[ZD] on $1 v$2 (-$3 pkt)')
    .replace(/\[ZERODECODE\]\s*mode=([^|\s]+)\s*\|\s*rss=([\d.]+)MB\s+heap=([\d.]+)MB\s*\|\s*gói đã thấy=(\d+)\s+đã bỏ=(\d+)\s*\(([\d.]+)%\)\s*\|\s*dữ liệu bỏ=([\d.]+)KB\s*\(([\d.]+)%\)/, '[ZD] $1 rss=$2M heap=$3M drop=$5/$4($6%) $7KB($8%)')
    .replace(/\[STEALTH\]\s*Đã kích hoạt lớp giao thức Vanilla \(([^)]+)\)\.?/, '[ST] $1')
    .replace(/\[ENGINE\]\s*Chế độ An toàn \(Mineflayer gọn\):\s*đã tắt (\d+) plugin thừa\.?/, '[ENG] lean -$1p')
    .replace(/\[ZERODECODE\]\s*mineflayer_lean:safe\s+/, '[ZD] lean:safe ')
    .replace(/\[CONFIG\]\s*Hồ sơ máy chủ:\s*([^\s(]+)\s*\([^)]*\)\s*\|\s*/, '[CFG] host=$1 ')
    .replace(/\[CONNECT\]\s*Đang kết nối tới\s*/, '[CON] ')
    .replace(/\[CONNECT\]\s*Chờ\s*([\d.]+s)\s*sau bước dò máy chủ.*$/, '[CON] wait $1')
    .replace(/\[PING\]\s*Đang kiểm tra trạng thái máy chủ\s*/, '[PING] ')
    .replace(/\[PING\]\s*Máy chủ đã trực tuyến\s*\(([^)]+)\).*$/, '[PING] ok($1)')
    .replace(/\[BOT\]\s*Đã vào game với tên "([^"]+)"\s*tại\s*\(([^)]+)\)\.?/, '[IN] "$1" ($2)')
    .replace(/\[AREA\]\s*Nhận diện khu vực:\s*([^,(]+)\s*\(vật liệu chính:\s*([^,]+),\s*thoáng trời:\s*([^)]+)\)\.?/, '[AREA] $1|$2 sky=$3')
    .replace(/\[GOAL\]\s*Mục tiêu mới:\s*di chuyển tới\s*/, '[GOAL] ')
    .replace(/\[FOOD\]\s*Chưa thấy rương thức ăn.*$/, '[FOOD] no-chest')
    .replace(/\[SESSION\]\s*Bắt đầu tính giờ phiên chơi:\s*tối đa\s*(\d+)\s*phút.*$/, '[SES] $1m')
    .replace(/Khởi chạy phiên #(\d+) tới\s*([^\s]+)\s*\(MC ([^)]+)\)\.\.\./, 'RUN #$1 $2 v$3')
    .replace(/Hồ sơ máy chủ:\s*([^\s(]+)\s*\([^)]*\)\s*·\s*/, 'HOST $1 ')
    .replace(/Đang gửi tín hiệu dừng sạch tới tiến trình bot\.\.\./, 'STOP...')
    .replace(/Phiên #(\d+) đã kết thúc \(([^,]+),\s*mã thoát:\s*([^)]+)\)\.?/, 'END #$1 $2($3)')
    .replace(/\[SYSTEM\]\s*Nhận tín hiệu SIGTERM.*$/, '[SYS] SIGTERM')
    .replace(/\s*\(tùy chỉnh\)/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (s.length > 140) {
    s = s.slice(0, 137) + '...';
  }
  return s;
}

function copyTextSafe(text: string): Promise<boolean> {
  if (!text) return Promise.resolve(false);
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    return navigator.clipboard.writeText(text).then(() => true).catch(() => fallbackCopy(text));
  }
  return Promise.resolve(fallbackCopy(text));
}

function fallbackCopy(text: string): boolean {
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', 'true');
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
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
  const [compactView, setCompactView] = useState(true);
  const [copiedMode, setCopiedMode] = useState<'short' | 'full' | null>(null);

  const visibleEntries = compactView
    ? logs
        .map((entry) => {
          const shortMsg = compactLogLine(entry.message);
          return shortMsg ? { ...entry, displayMessage: shortMsg } : null;
        })
        .filter((item): item is BotLogEntry & { displayMessage: string } => item !== null)
    : logs.map((entry) => ({ ...entry, displayMessage: entry.message }));

  const handleCopy = async (mode: 'short' | 'full') => {
    const text =
      mode === 'short'
        ? logs
            .map((entry) => compactLogLine(entry.message))
            .filter((line): line is string => Boolean(line))
            .join('\n')
        : logs.map((entry) => entry.message).join('\n');
    const ok = await copyTextSafe(text);
    if (ok) {
      setCopiedMode(mode);
      window.setTimeout(() => setCopiedMode((prev) => (prev === mode ? null : prev)), 2000);
    }
  };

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

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setCompactView((v) => !v)}
              className={`inline-flex min-h-[40px] cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg border px-3 py-2 text-[13px] font-medium transition-colors ${
                compactView
                  ? 'border-[#27d884]/70 bg-[#16352a] text-[#e8f1ec]'
                  : 'border-[#24372d] bg-[#142019] text-[#9cb0a5] hover:text-[#e8f1ec]'
              }`}
              title="Chuyển xem log rút gọn siêu ngắn hoặc bản đầy đủ"
            >
              <span>{compactView ? 'Gọn' : 'Đủ'}</span>
            </button>

            <button
              type="button"
              onClick={() => void handleCopy('short')}
              disabled={logs.length === 0}
              className="inline-flex min-h-[40px] cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#27d884]/60 bg-[#16352a] px-3 py-2 text-[13px] font-medium text-[#e8f1ec] transition-colors hover:border-[#27d884] disabled:cursor-not-allowed disabled:opacity-40"
              title="Sao chép bản log rút gọn siêu ngắn"
            >
              {copiedMode === 'short' ? (
                <>
                  <Check className="h-3.5 w-3.5 shrink-0 text-[#27d884]" aria-hidden="true" />
                  <span className="text-[#27d884]">Đã chép</span>
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5 shrink-0 text-[#27d884]" aria-hidden="true" />
                  <span>Chép ngắn</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={() => void handleCopy('full')}
              disabled={logs.length === 0}
              className="inline-flex min-h-[40px] cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#24372d] bg-[#142019] px-3 py-2 text-[13px] font-medium text-[#9cb0a5] transition-colors hover:text-[#e8f1ec] disabled:cursor-not-allowed disabled:opacity-40"
              title="Sao chép toàn bộ log gốc"
            >
              {copiedMode === 'full' ? (
                <>
                  <Check className="h-3.5 w-3.5 shrink-0 text-[#27d884]" aria-hidden="true" />
                  <span className="text-[#27d884]">Đã chép</span>
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>Chép đủ</span>
                </>
              )}
            </button>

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
                className="h-3.5 w-3.5 shrink-0"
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
            {visibleEntries.map((entry) => (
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
                {entry.displayMessage}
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
