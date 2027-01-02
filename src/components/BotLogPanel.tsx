import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import {
  Activity,
  Backpack,
  Home,
  Pause,
  Play,
  Shield,
  Utensils,
  X,
} from 'lucide-react';
import type { BotCommandResult, BotLogEntry, BotStatusKind } from '../types';
import { SlidingTabs } from './SlidingTabs';

interface BotLogPanelProps {
  logs: BotLogEntry[];
  statusKind: BotStatusKind;
  commandDraft: string;
  commandDraftNonce: number;
  onSendCommand: (command: string, sender?: string) => Promise<BotCommandResult | void>;
  onClearLogs: () => void;
  onNotify: (message: string, type?: 'info' | 'success' | 'error') => void;
}

const LOG_MODE_STORAGE_KEY = 'tc_log_mode_v1';

function readInitialLogMode(): 'short' | 'full' {
  try {
    const saved = window.localStorage.getItem(LOG_MODE_STORAGE_KEY);
    return saved === 'full' ? 'full' : 'short';
  } catch {
    return 'short';
  }
}

function compactLogLine(raw: string): string | null {
  const line = raw.trim();
  if (!line) return null;
  if (line.includes('UNDICI-EHPA') || line.includes('--trace-warnings')) return null;

  // Giữ giờ ngắn HH:MM:SS ở đầu nếu có
  const tsMatch = line.match(/^\[?(\d{2}:\d{2}:\d{2})\]?\s*/);
  const tsPrefix = tsMatch ? `${tsMatch[1]} ` : '';
  let body = tsMatch ? line.slice(tsMatch[0].length) : line;

  body = body
    // Hệ thống & server wrapper
    .replace(
      /^Khởi chạy phiên #(\d+) tới\s*([^\s]+)\s*\(MC ([^)]+)\)\.\.\.$/,
      'RUN #$1 $2 v$3'
    )
    .replace(
      /^Hồ sơ máy chủ:\s*([^\s(]+)\s*\((?:[^()]|\([^()]*\))*\)\s*·\s*(\d+)\s*CPU\s*·\s*(\d+)\s*MB RAM\s*·\s*heap\s*(\d+)\s*MB.*$/,
      'HOST $1 $2c/$3M h=$4M'
    )
    .replace(/^Hồ sơ máy chủ:\s*([^\s(]+)\s*\((?:[^()]|\([^()]*\))*\)\s*·\s*/, 'HOST $1 ')
    .replace(/^Đang gửi tín hiệu dừng sạch tới tiến trình bot\.\.\.$/, 'STOP...')
    .replace(
      /^Phiên #(\d+) đã kết thúc \(([^,]+),\s*mã thoát:\s*([^)]+)\)\.?$/,
      'END #$1 $2($3)'
    )
    .replace(/^Đã gửi lệnh từ bảng web:\s*/, '[WEB] ')
    // CONFIG
    .replace(
      /^\[CONFIG\]\s*Host:\s*([^\s|]+)\s*\|\s*Version:\s*([^\s|]+)\s*\|\s*Thời gian:\s*(\d+)\s*phút.*$/,
      '[CFG] $1 v$2 $3m'
    )
    .replace(
      /^\[CONFIG\]\s*Hồ sơ máy chủ:\s*([^\s(]+)\s*\((?:[^()]|\([^()]*\))*\)\s*\|\s*CPU:\s*(\d+)\s*\|\s*RAM:\s*(\d+)\s*MB\s*\|\s*view:\s*([^\s|]+).*$/,
      '[CFG] $1 $2c/$3M v$4'
    )
    .replace(
      /^\[CONFIG\]\s*Username:\s*([^\s(]+)(?:\s*\([^)]*\))?\s*\|\s*Attack:\s*(true|false)(?:\s*\([^)]*\))?.*$/,
      (_, u: string, atk: string) => `[CFG] ${u} atk=${atk === 'true' ? 'on' : 'off'}`
    )
    .replace(/^\[CONFIG\]\s*/, '[CFG] ')
    // ZERO-DECODE / STEALTH / ENGINE
    .replace(
      /^\[ZERODECODE\]\s*Đã bật bộ lọc Zero-Decode \(([^,]+),\s*v([^)]+)\)\s*—\s*bỏ qua giải mã (\d+) loại gói tin thừa ở tầng byte thô\.?$/,
      '[ZD] on $1 v$2 (-$3p)'
    )
    .replace(
      /^\[ZERODECODE\]\s*mode=([^|\s]+)\s*\|\s*rss=([\d.]+)MB\s+heap=([\d.]+)MB\s*\|\s*gói đã thấy=(\d+)\s+đã bỏ=(\d+)\s*\(([\d.]+)%\)\s*\|\s*dữ liệu bỏ=([\d.]+)KB\s*\(([\d.]+)%\)$/,
      '[ZD] $1 $2/$3M drop=$6%($7KB)'
    )
    .replace(/^\[ZERODECODE\]\s*mineflayer_lean:safe\s+/, '[ZD] lean ')
    .replace(/^\[ZERODECODE\]\s*/, '[ZD] ')
    .replace(/^\[STEALTH\]\s*Đã kích hoạt lớp giao thức Vanilla \(([^)]+)\)\.?$/, '[ST] $1')
    .replace(
      /^\[ENGINE\]\s*Chế độ An toàn \(Mineflayer gọn\):\s*đã tắt (\d+) plugin thừa\.?$/,
      '[ENG] lean -$1p'
    )
    .replace(/^\[ENGINE\]\s*Chế độ Gốc.*$/, '[ENG] full')
    // DIAG
    .replace(
      /^\[DIAG\]\s*Độ trễ event-loop:\s*(\d+ms)\s*\(max\s*(\d+ms)[^)]*\)\s*\|\s*keep_alive cuối:\s*([^|]+?)\s*\|\s*pos=([^\s]+).*$/,
      '[DIAG] lag=$1 max=$2 ka=$3 $4'
    )
    .replace(
      /^\[DIAG\]\s*Kết thúc phiên sau\s*([\d.]+s)\s*\|\s*spawned=(true|false)\s*\|\s*lag_max=(\d+ms)[^|]*\|\s*keep_alive cuối:\s*([^|]+?)\s*\|\s*lý do:\s*(.+)$/,
      '[DIAG] end $1 sp=$2 lag=$3 ka=$4 $5'
    )
    .replace(
      /^\[DIAG\]\s*Bot rụng liên tiếp\s*(\d+)\s*lần\s*\(sống\s*([\d.]+s),\s*lag_max=(\d+ms)\).*$/,
      '[DIAG] rụng x$1 ($2, lag=$3)'
    )
    .replace(/^\[DIAG\]\s*/, '[DIAG] ')
    // KẾT NỐI / PING / PHIÊN / BOT
    .replace(/^\[CONNECT\]\s*Đang kết nối tới\s*/, '[CON] ')
    .replace(/^\[CONNECT\]\s*Chờ\s*([\d.]+s)\s*sau bước dò máy chủ.*$/, '[CON] wait $1')
    .replace(/^\[PING\]\s*Đang kiểm tra trạng thái máy chủ\s*/, '[PING] ')
    .replace(/^\[PING\]\s*Máy chủ đã trực tuyến\s*\(([^)]+)\).*$/, '[PING] ok($1)')
    .replace(/^\[PING\]\s*Chưa kết nối được tới máy chủ\s*\(([^)]*)\).*$/, '[PING] fail: $1')
    .replace(/^\[PING\]\s*Chờ\s*(\d+)\s*giây rồi kiểm tra lại\.?$/, '[PING] wait $1s')
    .replace(/^\[BOT\]\s*Đã vào game với tên "([^"]+)"\s*tại\s*\(([^)]+)\)\.?$/, '[IN] "$1" ($2)')
    .replace(/^\[BOT\]\s*Đã vào game với tên "([^"]+)"\s*\(([^)]+)\)\.?$/, '[IN] "$1" $2')
    .replace(/^\[BOT\]\s*Nhân vật đã chết.*$/, '[BOT] chết')
    .replace(/^\[BOT\]\s*Đang gọi bot\.respawn\(\).*$/, '[BOT] respawn')
    .replace(/^\[SESSION\]\s*Bắt đầu tính giờ phiên chơi:\s*tối đa\s*(\d+)\s*phút.*$/, '[SES] $1m')
    .replace(/^\[SESSION\]\s*Đã hết thời gian phiên chơi.*$/, '[SES] hết giờ')
    .replace(
      /^\[RECONNECT\]\s*Mất kết nối \(lần\s*(\d+),\s*([^,]+),\s*v([^)]+)\)\.\s*Sẽ chờ\s*(\d+)\s*giây.*$/,
      '[REC] #$1 $2 wait $4s'
    )
    .replace(
      /^\[RECONNECT\]\s*Phiên kết thúc \(([^)]+)\)\.\s*Kết nối lại sau\s*([\d.]+s).*$/,
      '[REC] $1 wait $2'
    )
    .replace(/^\[RECONNECT\]\s*/, '[REC] ')
    .replace(/^\[SINGLETON\]\s*/, '[SGL] ')
    .replace(/^\[SYSTEM\]\s*Nhận tín hiệu SIGTERM.*$/, '[SYS] SIGTERM')
    .replace(/^\[SYSTEM\]\s*Nhận tín hiệu SIGINT.*$/, '[SYS] SIGINT')
    .replace(/^\[SYSTEM\]\s*/, '[SYS] ')
    // KHU VỰC / MỤC TIÊU
    .replace(
      /^\[AREA\]\s*Nhận diện khu vực:\s*(.+?)\s*\(vật liệu chính:\s*([^,]+),\s*thoáng trời:\s*([^)]+)\)\.?$/,
      '[AREA] $1|$2 sky=$3'
    )
    .replace(/^\[GOAL\]\s*Mục tiêu mới:\s*di chuyển tới\s*/, '[GOAL] ')
    // CHIẾN ĐẤU / PVP / MLG / ESCAPE
    .replace(
      /^\[COMBAT\]\s*Khóa mục tiêu\s*([^\s(]+)\s*\(cách\s*([\d.]+)\s*block\).*$/,
      '[CBT] khóa $1 $2m'
    )
    .replace(
      /^\[COMBAT\]\s*Phát hiện quái siêu nguy hiểm\s*\(([^)]+)\).*$/,
      '[CBT] né $1!'
    )
    .replace(
      /^\[COMBAT\]\s*Không tiếp cận được\s*([^\s(]+)\s*sau\s*(\d+)\s*giây.*$/,
      '[CBT] bỏ qua $1 ($2s)'
    )
    .replace(/^\[COMBAT\]\s*Bị kẹt góc\/vướng cây khi rút.*$/, '[CBT] kẹt -> phản công')
    .replace(/^\[COMBAT\]\s*/, '[CBT] ')
    .replace(
      /^\[MLG\]\s*MLG đáp đất 0% sát thương bằng\s*([^\s(]+)\s*\(cách đất\s*([\d.]+)\s*block\)!?$/,
      '[MLG] ok $1 $2m'
    )
    .replace(
      /^\[MLG\]\s*Đáp đất bằng\s*([^\s(]+).*?(?:cách đất|độ cao)\s*([\d.]+)\s*block.*$/,
      '[MLG] $1 $2m'
    )
    .replace(/^\[MLG\]\s*MLG bám tường bằng\s*([^\s!]+).*$/, '[MLG] tường $1')
    .replace(
      /^\[PVP\]\s*Bắn (Cung|Nỏ) đạn đạo chuẩn vào\s*([^\s(]+)\s*\(cách\s*([\d.]+)\s*block,\s*ΔY=([^)]+)\)!?$/,
      '[PVP] $1 $2 $3m ΔY=$4'
    )
    .replace(/^\[PVP\]\s*Đặt mạng nhện đón đầu khóa chân\s*([^!]+)!?$/, '[PVP] web khóa $1')
    .replace(/^\[PVP\]\s*Dính mạng nhện trong PvP.*$/, '[PVP] web -> xả nước')
    .replace(/^\[PVP\]\s*Đã rời khỏi mạng nhện.*$/, '[PVP] đã thoát web')
    .replace(/^\[PVP\]\s*Dính mạng nhện \(không có xô nước\).*$/, '[PVP] phá web')
    .replace(/^\[PVP\]\s*Totem tay phụ vừa kích hoạt.*$/, '[PVP] bọc lại Totem')
    .replace(/^\[PVP\]\s*Tung đòn đập Chùy MACE SMASH vào\s*([^\s]+).*$/, '[PVP] Mace Smash $1')
    .replace(/^\[PVP\]\s*Hit-Crystal: kích nổ End Crystal sẵn có sát\s*([^!]+)!?$/, '[PVP] Crystal $1')
    .replace(
      /^\[PVP\]\s*Đã dùng Rìu chặt phá khiên của\s*([^\s—]+).*$/,
      '[PVP] phá khiên $1'
    )
    .replace(/^\[PVP\]\s*/, '[PVP] ')
    .replace(/^\[ESCAPE3D\]\s*Đang đập\s*(\d+)\s*khối.*$/, '[ESC] đập $1 khối')
    .replace(/^\[ESCAPE3D\]\s*Đã thoát lên mặt đất thoáng tại\s*(Y=\d+).*$/, '[ESC] thoát $1')
    .replace(/^\[ESCAPE3D\]\s*/, '[ESC] ')
    .replace(/^\[SURVIVAL\]\s*Hơi thở dưới nước nguy cấp.*$/, '[SURV] múc khí thở')
    .replace(/^\[SURVIVAL\]\s*/, '[SURV] ')
    // ĐỒ / THỨC ĂN / LỆNH / LỖI
    .replace(/^\[GEAR\]\s*Đã tự mặc giáp:\s*([^\s(]+)(?:\s*\(([^)]+)\))?\.?$/, '[GEAR] mặc $1')
    .replace(/^\[GEAR\]\s*Đã trang bị [^:]+:\s*([^\s.]+)\.?$/, '[GEAR] cầm $1')
    .replace(/^\[GEAR\]\s*Đã cầm tay phụ:\s*([^\s.]+)\.?$/, '[GEAR] phụ $1')
    .replace(/^\[FOOD\]\s*Chưa thấy rương thức ăn.*$/, '[FOOD] no-chest')
    .replace(/^\[FOOD\]\s*Rương tại spawn hiện chưa có.*$/, '[FOOD] chest empty')
    .replace(/^\[FOOD\]\s*Không mở được rương thức ăn.*$/, '[FOOD] chest fail')
    .replace(/^\[FOOD\]\s*Phát hiện rương khởi đầu tại\s*\(([^)]+)\).*$/, '[FOOD] chest ($1)')
    .replace(
      /^\[FOOD\]\s*Đang vừa di chuyển vừa ăn\s*([^\s(]+)\s*\(đói\s*([^,]+),\s*máu\s*([^)]+)\).*$/,
      '[FOOD] ăn $1 ($2/$3)'
    )
    .replace(
      /^\[FOOD\]\s*Đã ăn xong\s*([^\s(]+)\s*\(độ no:\s*([^,]+),\s*máu:\s*([^)]+)\)\.?$/,
      '[FOOD] xong $1 ($2/$3)'
    )
    .replace(/^\[CMD\]\s*(.+?)\s*\|\s*Đồ:\s*.*$/, '[CMD] $1')
    .replace(/^\[CMD\]\s*Đã kích hoạt gỡ kẹt.*$/, '[CMD] unstuck')
    .replace(/^\[CMD\]\s*Đã gửi danh sách\s*(\d+)\s*nhóm lệnh.*$/, '[CMD] !help ($1 nhóm)')
    .replace(/^\[CMD\]\s*Từ chối lệnh từ\s*([^\s(]+).*$/, '[CMD] chặn $1')
    .replace(/^\[MOD\]\s*Server không hỗ trợ\s*([^\s—]+)\s*—\s*tự động chuyển sang\s*([^\s]+).*$/, '[MOD] $1->$2')
    .replace(/^\[ERROR\]\s*Uncaught exception:\s*/, '[ERR] ')
    .replace(/^\[ERROR\]\s*Unhandled rejection:\s*/, '[ERR] rej: ')
    .replace(/^\[ERROR\]\s*/, '[ERR] ')
    .replace(/^\[WARN\]\s*Lỗi socket\/bot\s*\(([^)]*)\):\s*/, '[WARN] sock($1): ')
    .replace(/^\[WARN\]\s*Quá 22s chưa hoàn tất đăng nhập.*$/, '[WARN] login timeout 22s')
    .replace(/^\[WARN\]\s*/, '[WARN] ')
    // Thu gọn đơn vị & khoảng trắng thừa
    .replace(/\s*\(tùy chỉnh\)/g, '')
    .replace(/(\d+(?:\.\d+)?)\s+block\b/g, '$1m')
    .replace(/(\d+(?:\.\d+)?)\s+giây\b/g, '$1s')
    .replace(/\s+/g, ' ')
    .trim();

  // Bỏ phần diễn giải dài sau " — " nếu dòng vẫn quá dài
  const maxBodyLen = Math.max(40, 88 - tsPrefix.length);
  if (body.length > maxBodyLen && body.includes(' — ')) {
    const head = body.split(' — ')[0].trim();
    if (head.length >= 10) {
      body = head;
    }
  }
  if (body.length > maxBodyLen) {
    body = body.slice(0, maxBodyLen - 1).trimEnd() + '…';
  }
  return body ? `${tsPrefix}${body}` : null;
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

async function copyTextSafe(text: string): Promise<boolean> {
  if (!text) return false;
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    return navigator.clipboard.writeText(text).then(() => true).catch(() => fallbackCopy(text));
  }
  return fallbackCopy(text);
}

const QUICK_ACTIONS: Array<{
  cmd: string;
  label: string;
  danger?: boolean;
  icon: typeof Pause;
}> = [
  { cmd: '!stop', label: 'Đứng yên', icon: Pause },
  { cmd: '!tiep', label: 'Đi tiếp', icon: Play },
  { cmd: '!ve', label: 'Về giao', icon: Home },
  { cmd: '!dung', label: 'Hủy lệnh', danger: true, icon: X },
  { cmd: '!trangthai', label: 'Trạng thái', icon: Activity },
  { cmd: '!tui', label: 'Xem túi', icon: Backpack },
  { cmd: '!an', label: 'Ăn ngay', icon: Utensils },
  { cmd: '!macdo', label: 'Mặc giáp', icon: Shield },
];

const LOG_MODE_ITEMS = [
  { value: 'short' as const, label: 'Rút gọn' },
  { value: 'full' as const, label: 'Đầy đủ' },
];

function classifyLogColor(entry: BotLogEntry): string {
  const m = entry.message;
  if (entry.stream === 'stderr' || /\[ERROR\]|\[ERR\]|lỗi|kick|bị đánh|chết/i.test(m)) {
    return 'text-[#ff8f88]';
  }
  if (entry.stream === 'system' || /\[SYSTEM\]|\[CMD\]|\[PING\]|Khởi chạy phiên/i.test(m)) {
    return 'text-[#8fc6ea]';
  }
  if (/\[IN\]|Đã vào game|Hoàn tất|trực tuyến|Đã hạ|Đã giao|thành công/i.test(m)) {
    return 'text-[#8fe388]';
  }
  return 'text-[#d6dedb]';
}

export function BotLogPanel({
  logs,
  statusKind,
  commandDraft,
  commandDraftNonce,
  onSendCommand,
  onClearLogs,
  onNotify,
}: BotLogPanelProps) {
  const logContainerRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const shouldAutoScrollRef = useRef(true);

  const [logMode, setLogMode] = useState<'short' | 'full'>(readInitialLogMode);
  const [confirmClear, setConfirmClear] = useState(false);
  const clearTimerRef = useRef<number | null>(null);

  const [rawCommand, setRawCommand] = useState('');
  const [cmdHistory, setCmdHistory] = useState<string[]>([]);
  const [cursor, setCursor] = useState(-1);
  const [busy, setBusy] = useState(false);

  const botReady = statusKind === 'running';
  const lastLogId = logs.length > 0 ? logs[logs.length - 1].id : null;

  const handleLogModeChange = (val: 'short' | 'full') => {
    setLogMode(val);
    try {
      window.localStorage.setItem(LOG_MODE_STORAGE_KEY, val);
    } catch {
      // ignore storage errors
    }
  };

  useEffect(() => {
    if (commandDraftNonce === 0) return;
    setRawCommand(commandDraft);
    const el = inputRef.current;
    if (el && !el.disabled) {
      el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      el.focus({ preventScroll: true });
    }
  }, [commandDraft, commandDraftNonce]);

  useEffect(() => {
    return () => {
      if (clearTimerRef.current) window.clearTimeout(clearTimerRef.current);
    };
  }, []);

  const visibleEntries =
    logMode === 'short'
      ? logs
          .map((entry) => {
            const shortMsg = compactLogLine(entry.message);
            return shortMsg ? { ...entry, displayMessage: shortMsg } : null;
          })
          .filter((item): item is BotLogEntry & { displayMessage: string } => item !== null)
      : logs.map((entry) => ({ ...entry, displayMessage: entry.message }));

  useEffect(() => {
    if (logs.length === 0) {
      shouldAutoScrollRef.current = true;
      return;
    }
    const el = logContainerRef.current;
    if (el && shouldAutoScrollRef.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [lastLogId, logs.length, logMode]);

  const handleLogScroll = () => {
    const el = logContainerRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    shouldAutoScrollRef.current = distance <= 40;
  };

  const handleCopy = async (mode: 'short' | 'full') => {
    if (logs.length === 0) {
      onNotify('Nhật ký đang trống.', 'info');
      return;
    }
    const text =
      mode === 'short'
        ? logs
            .map((entry) => compactLogLine(entry.message))
            .filter((line): line is string => Boolean(line))
            .join('\n')
        : logs.map((entry) => entry.message).join('\n');
    const ok = await copyTextSafe(text);
    onNotify(
      ok
        ? mode === 'short'
          ? 'Đã chép bản rút gọn.'
          : 'Đã chép bản đầy đủ.'
        : 'Trình duyệt chặn sao chép. Hãy bôi đen rồi chép tay.',
      ok ? 'success' : 'error'
    );
  };

  const handleClearClick = () => {
    if (logs.length === 0) return;
    if (!confirmClear) {
      setConfirmClear(true);
      clearTimerRef.current = window.setTimeout(() => {
        setConfirmClear(false);
        clearTimerRef.current = null;
      }, 3000);
      return;
    }
    if (clearTimerRef.current) {
      window.clearTimeout(clearTimerRef.current);
      clearTimerRef.current = null;
    }
    setConfirmClear(false);
    onClearLogs();
    onNotify('Đã xoá nhật ký.', 'success');
  };

  const dispatchCommand = async (cmd: string) => {
    const trimmed = cmd.trim();
    if (!trimmed) {
      onNotify('Nhập lệnh trước khi gửi.', 'error');
      return false;
    }
    if (!botReady) {
      onNotify('Bot chưa chạy. Bấm “Bật bot” rồi gửi lệnh.', 'error');
      return false;
    }
    setBusy(true);
    try {
      const normalized = /^[!/]/.test(trimmed) ? trimmed : `!${trimmed}`;
      setCmdHistory((prev) => [normalized, ...prev.filter((x) => x !== normalized)].slice(0, 20));
      setCursor(-1);
      const res = await onSendCommand(normalized);
      if (res && res.ok) {
        onNotify(res.message || `Đã gửi ${normalized}`, 'success');
        return true;
      }
      if (res && !res.ok) {
        onNotify(res.error || 'Không gửi được lệnh.', 'error');
        return false;
      }
      return true;
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Lỗi gửi lệnh tới bot.', 'error');
      return false;
    } finally {
      setBusy(false);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const ok = await dispatchCommand(rawCommand);
    if (ok) setRawCommand('');
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if ((e.key !== 'ArrowUp' && e.key !== 'ArrowDown') || cmdHistory.length === 0) return;
    e.preventDefault();
    const nextCursor = Math.max(
      -1,
      Math.min(cmdHistory.length - 1, cursor + (e.key === 'ArrowUp' ? 1 : -1))
    );
    setCursor(nextCursor);
    setRawCommand(nextCursor < 0 ? '' : cmdHistory[nextCursor]);
  };

  return (
    <section
      id="logs"
      aria-label="Nhật ký và lệnh"
      className="tc-glass flex min-w-0 flex-col gap-2.5 rounded-[20px] border border-[#263a30] p-2.5 sm:p-3.5 lg:sticky lg:top-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="w-[158px] shrink-0">
          <SlidingTabs
            items={LOG_MODE_ITEMS}
            value={logMode}
            onChange={handleLogModeChange}
            ariaLabel="Độ chi tiết nhật ký"
            size="sm"
            roleType="group"
          />
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => void handleCopy('short')}
            disabled={logs.length === 0}
            className="tc-glass-btn min-h-[34px] cursor-pointer whitespace-nowrap rounded-[11px] border px-2.5 text-[12.5px] font-medium text-[#edf6f0] disabled:cursor-not-allowed disabled:opacity-40"
          >
            Chép gọn
          </button>
          <button
            type="button"
            onClick={() => void handleCopy('full')}
            disabled={logs.length === 0}
            className="tc-glass-btn min-h-[34px] cursor-pointer whitespace-nowrap rounded-[11px] border px-2.5 text-[12.5px] font-medium text-[#edf6f0] disabled:cursor-not-allowed disabled:opacity-40"
          >
            Chép đủ
          </button>
          <button
            type="button"
            onClick={handleClearClick}
            disabled={logs.length === 0}
            className="tc-glass-btn tc-glass-btn-danger min-h-[34px] cursor-pointer whitespace-nowrap rounded-[11px] border px-2.5 text-[12.5px] font-medium text-[#ff8f88] disabled:cursor-not-allowed disabled:opacity-40"
          >
            {confirmClear ? 'Xoá thật?' : 'Xoá'}
          </button>
        </div>
      </div>

      <div
        ref={logContainerRef}
        onScroll={handleLogScroll}
        tabIndex={0}
        role="log"
        aria-label="Nhật ký của bot"
        className={`tc-scroll h-[230px] overflow-auto rounded-[14px] bg-[#0a100d] px-3 py-2 font-mono text-[12px] text-[#d6dedb] [contain:content] sm:h-[260px] lg:h-[clamp(320px,calc(100vh-370px),600px)] lg:text-[12.5px] ${
          logMode === 'short' ? 'leading-[1.55]' : 'leading-[1.7]'
        }`}
      >
        {visibleEntries.length === 0 ? (
          <p className="py-2 text-[#93ac9f]">
            Nhật ký trống. Dòng mới sẽ hiện ở đây khi bot hoạt động.
          </p>
        ) : (
          visibleEntries.map((entry) => (
            <div
              key={entry.id}
              className={`py-[1px] ${
                logMode === 'full'
                  ? 'whitespace-pre-wrap break-words [overflow-wrap:anywhere]'
                  : 'break-words [overflow-wrap:anywhere]'
              } ${classifyLogColor(entry)}`}
            >
              {entry.displayMessage}
            </div>
          ))
        )}
      </div>

      <div className="grid grid-cols-4 gap-1.5" aria-label="Lệnh nhanh">
        {QUICK_ACTIONS.map(({ cmd, label, danger, icon: Icon }) => (
          <button
            key={cmd}
            type="button"
            disabled={!botReady || busy}
            onClick={() => void dispatchCommand(cmd)}
            className={`tc-glass-btn flex min-h-[58px] cursor-pointer flex-col items-center justify-center gap-1 rounded-[14px] border px-1 py-1.5 text-[11.5px] font-medium leading-tight disabled:cursor-not-allowed disabled:opacity-40 sm:text-[12px] ${
              danger ? 'tc-glass-btn-danger text-[#ff8f88]' : 'text-[#edf6f0]'
            }`}
          >
            <Icon
              className={`h-[19px] w-[19px] shrink-0 ${danger ? 'text-[#ff8f88]' : 'text-[#8fe388]'}`}
              aria-hidden="true"
            />
            <span>{label}</span>
          </button>
        ))}
      </div>

      <form onSubmit={(e) => void handleSubmit(e)} className="flex gap-2">
        <input
          ref={inputRef}
          type="text"
          maxLength={160}
          autoComplete="off"
          value={rawCommand}
          onChange={(e) => setRawCommand(e.target.value)}
          onKeyDown={handleKeyDown}
          disabled={!botReady || busy}
          aria-label="Nhập lệnh cho bot"
          placeholder="Gõ lệnh, ví dụ !dao stone 32"
          className="min-h-[44px] min-w-0 flex-1 rounded-[12px] border border-[#263a30] bg-[#0a100d] px-3 py-2 font-mono text-[13px] text-[#edf6f0] placeholder-[#77837e] focus:border-[#8fe388] disabled:cursor-not-allowed disabled:opacity-45"
        />
        <button
          type="submit"
          disabled={!botReady || busy || !rawCommand.trim()}
          className="tc-glass-accent tc-press min-h-[44px] shrink-0 cursor-pointer whitespace-nowrap rounded-[11px] px-4 text-[13.5px] font-semibold text-[#08200f] hover:brightness-105 disabled:cursor-not-allowed disabled:opacity-40"
        >
          Gửi
        </button>
      </form>

      <p className="hidden text-[12px] text-[#93ac9f] lg:block">
        {botReady
          ? 'Lệnh gửi kín từ web, không hiện trong chat công cộng. Phím ↑ ↓ gọi lại lệnh cũ.'
          : 'Bật bot để gửi lệnh.'}
      </p>
      {!botReady ? (
        <p className="text-[12px] text-[#93ac9f] lg:hidden">Bật bot để gửi lệnh.</p>
      ) : null}
    </section>
  );
}
