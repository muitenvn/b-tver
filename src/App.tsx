import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import {
  Box,
  Clock,
  Compass,
  Copy,
  Loader2,
  MessageSquare,
  PersonStanding,
  Play,
  RotateCw,
  Shuffle,
  SlidersHorizontal,
  Sword,
  Terminal,
} from 'lucide-react';
import type {
  BotCommandResult,
  BotConfig,
  BotLogEntry,
  BotMapSnapshot,
  BotSessionRecord,
  BotStatusKind,
  BotSystemMetrics,
  ModBridgeSummary,
} from './types';
import {
  clearLocalBotLogs,
  fetchBotStatus,
  sendBotCommand,
  startLocalBot,
  stopLocalBot,
} from './services/botApi';
import {
  DEFAULT_BOT_CONFIG,
  formatElapsedDuration,
  formatTimestampVi,
  generatePreviewUsername,
  loadBotConfig,
  saveBotConfig,
} from './utils/storage';
import { BotCommandPanel } from './components/BotCommandPanel';
import { BotLogPanel } from './components/BotLogPanel';
import { BotMap2D } from './components/BotMap2D';
import { SlidingTabs } from './components/SlidingTabs';
import { SystemMetricsBar } from './components/SystemMetricsBar';

type AppView = 'home' | 'setup' | 'history';
type ToastType = 'info' | 'success' | 'error';

interface ToastState {
  id: number;
  message: string;
  type: ToastType;
}

const POLL_ACTIVE_MS = 2200;
const POLL_IDLE_MS = 5000;
const HOLD_STOP_MS = 1200;
const MC_VERSION_PRESETS = ['1.19.4', '1.20.4', '1.21.4'];
const PLAY_MINUTE_PRESETS: Array<{ value: string; label: string }> = [
  { value: '60', label: '1 giờ' },
  { value: '360', label: '6 giờ' },
  { value: '1440', label: '1 ngày' },
  { value: '21600', label: '15 ngày' },
];

const NAV_ITEMS = [
  {
    value: 'home' as const,
    label: (
      <>
        <Terminal className="h-[18px] w-[18px] shrink-0" aria-hidden="true" />
        <span>Điều khiển</span>
      </>
    ),
  },
  {
    value: 'setup' as const,
    label: (
      <>
        <SlidersHorizontal className="h-[18px] w-[18px] shrink-0" aria-hidden="true" />
        <span>Cài đặt</span>
      </>
    ),
  },
  {
    value: 'history' as const,
    label: (
      <>
        <Clock className="h-[18px] w-[18px] shrink-0" aria-hidden="true" />
        <span>Lịch sử</span>
      </>
    ),
  },
];

function formatHumanMinutes(raw: string): string {
  const mins = Number(raw);
  if (!Number.isFinite(mins) || mins <= 0) return '—';
  if (mins < 60) return `${Math.round(mins)} phút`;
  if (mins % 1440 === 0) return `${mins / 1440} ngày`;
  if (mins % 60 === 0) return `${mins / 60} giờ`;
  return `${(mins / 60).toFixed(1).replace('.', ',')} giờ`;
}

function formatRemainingText(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const days = Math.floor(totalSec / 86400);
  const hours = Math.floor((totalSec % 86400) / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  if (days > 0) return `${days} ngày ${hours} giờ`;
  if (hours > 0) return `${hours} giờ ${minutes} phút`;
  if (minutes > 0) return `${minutes} phút`;
  return `${totalSec} giây`;
}

function fallbackCopyText(text: string): boolean {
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

async function copyText(text: string): Promise<boolean> {
  if (!text) return false;
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    return navigator.clipboard.writeText(text).then(() => true).catch(() => fallbackCopyText(text));
  }
  return fallbackCopyText(text);
}

function hashSeed(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function PixelAvatar({ name, active }: { name: string; active: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const seed = hashSeed(name || 'TramCanh');
    const skinPalette = ['#e6be98', '#d4a379', '#dfc198', '#c9a37b'];
    const hairPalette = ['#5c422c', '#4a3525', '#3d2c1e', '#634832', '#2d2018'];

    const skin = skinPalette[seed % skinPalette.length];
    const hair = hairPalette[(seed >>> 3) % hairPalette.length];

    ctx.clearRect(0, 0, 8, 8);
    ctx.fillStyle = skin;
    ctx.fillRect(0, 0, 8, 8);

    // Tóc phía trên kiểu Minecraft
    ctx.fillStyle = hair;
    ctx.fillRect(0, 0, 8, 2);
    ctx.fillRect(0, 2, 1, 1);
    ctx.fillRect(7, 2, 1, 1);

    // Mắt đen vuông
    ctx.fillStyle = '#1c1917';
    ctx.fillRect(1, 3, 2, 1);
    ctx.fillRect(5, 3, 2, 1);

    // Miệng nhỏ
    ctx.fillStyle = '#5c422c';
    ctx.fillRect(3, 5, 2, 1);
  }, [name]);

  return (
    <canvas
      ref={canvasRef}
      width={8}
      height={8}
      aria-hidden="true"
      className={`h-[42px] w-[42px] shrink-0 rounded-[9px] [image-rendering:pixelated] transition-[filter,opacity] duration-200 min-[901px]:h-[56px] min-[901px]:w-[56px] min-[901px]:rounded-[12px] ${
        active ? '' : 'opacity-50 grayscale'
      }`}
    />
  );
}

interface SwitchItemProps {
  id: string;
  icon: ReactNode;
  title: string;
  description: string;
  checked: boolean;
  onChange: (next: boolean) => void;
  children?: ReactNode;
}

function SwitchItem({
  id,
  icon,
  title,
  description,
  checked,
  onChange,
  children,
}: SwitchItemProps) {
  return (
    <div className="border-b border-[#263a30] py-3 last:border-b-0 last:pb-1 first:pt-1">
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={() => onChange(!checked)}
        className="flex w-full cursor-pointer items-center justify-between gap-3 text-left"
      >
        <span
          className={`flex h-[38px] w-[38px] shrink-0 items-center justify-center rounded-[12px] transition-colors ${
            checked ? 'bg-[#1f3a29] text-[#8fe388]' : 'bg-[#0a100d] text-[#93ac9f]'
          }`}
        >
          {icon}
        </span>
        <span className="min-w-0 flex-1">
          <strong className="block text-[14px] font-semibold leading-snug text-[#edf6f0]">
            {title}
          </strong>
          <span className="mt-0.5 block text-[12.5px] leading-[1.45] text-[#93ac9f]">
            {description}
          </span>
        </span>
        <span
          aria-hidden="true"
          className={`relative h-[26px] w-[46px] shrink-0 rounded-[8px] transition-colors ${
            checked ? 'bg-[#8fe388] shadow-[inset_0_1px_0_rgba(255,255,255,0.45)]' : 'bg-[#56605c]'
          }`}
        >
          <span
            className={`absolute top-[3px] left-[3px] h-[20px] w-[20px] rounded-[6px] transition-transform duration-150 ${
              checked
                ? 'translate-x-[20px] bg-[#08200f]'
                : 'translate-x-0 bg-white shadow-[0_1px_2px_rgba(0,0,0,0.35)]'
            }`}
          />
        </span>
      </button>
      {children ? <div className="mt-2.5">{children}</div> : null}
    </div>
  );
}

function getSessionBadge(status: BotSessionRecord['status']): {
  label: string;
  className: string;
} {
  switch (status) {
    case 'running':
      return { label: 'Đang chạy', className: 'text-[#8fe388]' };
    case 'initializing':
      return { label: 'Đang vào', className: 'text-[#f4c66a]' };
    case 'completed':
      return { label: 'Hoàn tất', className: 'text-[#8fe388]' };
    case 'error':
      return { label: 'Lỗi', className: 'text-[#ff8f88]' };
    default:
      return { label: 'Đã dừng', className: 'text-[#93ac9f]' };
  }
}

export default function App() {
  const [botConfig, setBotConfig] = useState<BotConfig>(() => loadBotConfig());
  const [activeView, setActiveView] = useState<AppView>('home');
  const [viewSlideDir, setViewSlideDir] = useState<1 | -1>(1);

  const [statusKind, setStatusKind] = useState<BotStatusKind>('stopped');
  const [startedAt, setStartedAt] = useState<string | null>(null);
  const [logs, setLogs] = useState<BotLogEntry[]>([]);
  const [history, setHistory] = useState<BotSessionRecord[]>([]);
  const [mapData, setMapData] = useState<BotMapSnapshot | null>(null);
  const [modBridge, setModBridge] = useState<ModBridgeSummary | null>(null);
  const [systemMetrics, setSystemMetrics] = useState<BotSystemMetrics | null>(null);

  const [startBusy, setStartBusy] = useState<boolean>(false);
  const [stopBusy, setStopBusy] = useState<boolean>(false);
  const [holdingStop, setHoldingStop] = useState<boolean>(false);
  const [statusError, setStatusError] = useState<string | null>(null);

  const [commandDraft, setCommandDraft] = useState<string>('');
  const [commandDraftNonce, setCommandDraftNonce] = useState<number>(0);

  const [toast, setToast] = useState<ToastState | null>(null);
  const [previewName, setPreviewName] = useState<string>(() => generatePreviewUsername());
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  const abortRef = useRef<AbortController | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const toastSeqRef = useRef<number>(0);
  const holdTimerRef = useRef<number | null>(null);
  const holdActiveRef = useRef<boolean>(false);
  const holdCompletedRef = useRef<boolean>(false);

  const showToast = useCallback((message: string, type: ToastType = 'info') => {
    toastSeqRef.current += 1;
    const id = toastSeqRef.current;
    setToast({ id, message, type });
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(
      () => {
        setToast((cur) => (cur?.id === id ? null : cur));
      },
      type === 'error' ? 6000 : 3500
    );
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
      if (holdTimerRef.current !== null) window.clearTimeout(holdTimerRef.current);
    };
  }, []);

  useEffect(() => {
    saveBotConfig(botConfig);
  }, [botConfig]);

  const isRunningOrInit = statusKind === 'running' || statusKind === 'initializing';

  useEffect(() => {
    if (!isRunningOrInit) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [isRunningOrInit]);

  const refreshStatus = useCallback(async () => {
    if (abortRef.current) {
      abortRef.current.abort();
    }
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const data = await fetchBotStatus(controller.signal);
      setStatusKind(data.status);
      setStartedAt(data.started_at);
      setLogs(data.logs);
      setHistory(data.history);
      setMapData(data.map ?? null);
      setModBridge(data.mod_bridge ?? null);
      setSystemMetrics(data.system_metrics ?? null);
      setStatusError(null);
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') return;
      setStatusError(
        err instanceof Error ? err.message : 'Không kết nối được tới máy chủ điều khiển.'
      );
    }
  }, []);

  useEffect(() => {
    void refreshStatus();
    const intervalId = window.setInterval(
      () => {
        void refreshStatus();
      },
      isRunningOrInit ? POLL_ACTIVE_MS : POLL_IDLE_MS
    );

    return () => {
      window.clearInterval(intervalId);
      if (abortRef.current) {
        abortRef.current.abort();
      }
    };
  }, [refreshStatus, isRunningOrInit]);

  const activeBotName = useMemo(() => {
    if (mapData?.username) return mapData.username;
    if (botConfig.random_username) return previewName;
    return botConfig.custom_username.trim() || 'MinhKhoi_09';
  }, [mapData?.username, botConfig.random_username, botConfig.custom_username, previewName]);

  const activeElapsedText = useMemo(() => {
    if (!startedAt || !isRunningOrInit) return '00:00';
    return formatElapsedDuration(startedAt, undefined, nowMs);
  }, [startedAt, isRunningOrInit, nowMs]);

  const remainingText = useMemo(() => {
    if (statusKind === 'initializing') return 'Đang dò máy chủ…';
    if (statusKind !== 'running' || !startedAt) return 'Sẵn sàng bật';
    const startMs = Date.parse(startedAt);
    const totalMs = Number(botConfig.play_minutes) * 60000;
    if (!Number.isFinite(startMs) || !Number.isFinite(totalMs) || totalMs <= 0) {
      return 'Đang treo máy';
    }
    const leftMs = startMs + totalMs - nowMs;
    if (leftMs <= 0) return 'Sắp hết giờ treo';
    return `Còn ${formatRemainingText(leftMs)}`;
  }, [statusKind, startedAt, botConfig.play_minutes, nowMs]);

  const statusMeta = useMemo(() => {
    if (statusKind === 'running') {
      return {
        label: 'Đang chạy',
        colorClass: 'text-[#8fe388]',
      };
    }
    if (statusKind === 'initializing') {
      return {
        label: 'Đang khởi tạo',
        colorClass: 'text-[#f4c66a]',
      };
    }
    return {
      label: 'Đã dừng',
      colorClass: 'text-[#93ac9f]',
    };
  }, [statusKind]);

  const updateBotField = <K extends keyof BotConfig>(key: K, value: BotConfig[K]) => {
    setBotConfig((prev) => ({ ...prev, [key]: value }));
  };

  const validateBotConfig = (): string | null => {
    if (!botConfig.host.trim()) {
      return 'Vui lòng nhập địa chỉ máy chủ (Host).';
    }
    const portNum = Number(botConfig.port);
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      return 'Cổng (Port) phải là số nguyên từ 1 đến 65535.';
    }
    const playMins = Number(botConfig.play_minutes);
    if (!Number.isFinite(playMins) || playMins < 1 || playMins > 21600) {
      return 'Thời gian treo phải nằm trong khoảng 1 đến 21.600 phút.';
    }
    if (!botConfig.random_username) {
      const cleanedName = botConfig.custom_username.trim();
      if (!/^[A-Za-z0-9_]{3,16}$/.test(cleanedName)) {
        return 'Tên tùy chỉnh chỉ gồm chữ cái, số, dấu _ và dài 3–16 ký tự.';
      }
    }
    if (botConfig.enable_attack) {
      const minSec = Number(botConfig.min_attack_sec);
      const maxSec = Number(botConfig.max_attack_sec);
      if (!Number.isFinite(minSec) || !Number.isFinite(maxSec) || minSec < 0.2) {
        return 'Độ trễ tối thiểu phải từ 0,2 giây trở lên.';
      }
      if (maxSec < minSec) {
        return 'Độ trễ tối đa phải lớn hơn hoặc bằng tối thiểu.';
      }
    }
    return null;
  };

  const handleStartBot = async () => {
    const errText = validateBotConfig();
    if (errText) {
      showToast(errText, 'error');
      return;
    }
    setStartBusy(true);
    try {
      const res = await startLocalBot(botConfig);
      showToast(`Đã bật bot (phiên #${res.session_id}).`, 'success');
      await refreshStatus();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể bật bot.', 'error');
    } finally {
      setStartBusy(false);
    }
  };

  const executeStopBot = useCallback(async () => {
    setStopBusy(true);
    try {
      const res = await stopLocalBot();
      showToast(res.message || 'Đã gửi lệnh tắt bot.', res.stopped ? 'success' : 'info');
      window.setTimeout(() => {
        void refreshStatus();
      }, 500);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể tắt bot.', 'error');
    } finally {
      setStopBusy(false);
    }
  }, [refreshStatus, showToast]);

  const startHoldStop = () => {
    if (stopBusy || startBusy || !isRunningOrInit || holdActiveRef.current) return;
    holdActiveRef.current = true;
    holdCompletedRef.current = false;
    setHoldingStop(true);
    holdTimerRef.current = window.setTimeout(() => {
      holdActiveRef.current = false;
      holdCompletedRef.current = true;
      setHoldingStop(false);
      void executeStopBot();
    }, HOLD_STOP_MS);
  };

  const cancelHoldStop = (notifyEarly: boolean) => {
    if (!holdActiveRef.current) return;
    holdActiveRef.current = false;
    setHoldingStop(false);
    if (holdTimerRef.current !== null) {
      window.clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
    if (notifyEarly && !holdCompletedRef.current) {
      showToast('Giữ nút lâu hơn một chút để tắt bot.', 'info');
    }
  };

  const handleStopPointerDown = (e: ReactPointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    startHoldStop();
  };

  const handleStopKeyDown = (e: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (e.repeat) return;
    if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault();
      startHoldStop();
    }
  };

  const handleStopKeyUp = (e: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (e.key === ' ' || e.key === 'Enter') {
      cancelHoldStop(true);
    }
  };

  const handleClearLogs = async () => {
    try {
      await clearLocalBotLogs();
      setLogs([]);
      showToast('Đã xoá nhật ký.', 'info');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể xoá nhật ký.', 'error');
    }
  };

  const handleSendCommand = async (command: string, sender?: string): Promise<BotCommandResult> => {
    const res = await sendBotCommand(command, sender);
    window.setTimeout(() => {
      void refreshStatus();
    }, 350);
    return res;
  };

  const handleFillCommand = (command: string) => {
    setCommandDraft(command);
    setCommandDraftNonce((n) => n + 1);
    showToast(`Đã điền ${command.trim()} vào thanh lệnh.`, 'info');
  };

  const handleResetDefaults = () => {
    setBotConfig({ ...DEFAULT_BOT_CONFIG });
    showToast('Đã đặt lại cấu hình về mặc định.', 'info');
  };

  const handleCopyAddress = async () => {
    const addr = `${botConfig.host.trim()}:${botConfig.port.trim()}`;
    const ok = await copyText(addr);
    showToast(ok ? `Đã chép ${addr}.` : 'Không chép được địa chỉ máy chủ.', ok ? 'success' : 'error');
  };

  const handleViewChange = (nextView: AppView, direction: 1 | -1) => {
    setViewSlideDir(direction);
    setActiveView(nextView);
  };

  const hostAddress = `${botConfig.host.trim() || '—'}:${botConfig.port.trim() || '25565'}`;

  return (
    <div className="min-h-screen overflow-x-hidden bg-[#0d1411] text-[#edf6f0]">
      <div className="mx-auto max-w-[1220px] px-3 pt-2.5 pb-[calc(92px+env(safe-area-inset-bottom))] sm:px-5 lg:px-6 lg:pb-10">
        {/* Đầu trang không khung đúng bố cục ảnh mẫu Trạm Canh */}
        <header
          id="head"
          aria-label="Trạng thái bot"
          className="mb-3 grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2.5 gap-y-2 [grid-template-areas:'who_act'_'time_time'_'host_host'] min-[901px]:mb-3.5 min-[901px]:grid-cols-[auto_auto_minmax(0,1fr)_auto] min-[901px]:gap-x-[30px] min-[901px]:gap-y-0 min-[901px]:py-2.5 min-[901px]:[grid-template-areas:'who_time_host_act']"
        >
          <div className="flex min-w-0 items-center gap-2.5 [grid-area:who] min-[901px]:gap-3.5">
            <PixelAvatar name={activeBotName} active={isRunningOrInit} />
            <div className="min-w-0">
              <h1
                aria-live="polite"
                className={`whitespace-nowrap text-[16px] font-extrabold leading-[1.25] min-[901px]:text-[20px] ${statusMeta.colorClass}`}
              >
                {statusMeta.label}
              </h1>
              <p className="truncate text-[12.5px] text-[#93ac9f]">{activeBotName}</p>
            </div>
          </div>

          <div className="flex items-baseline justify-between [grid-area:time] min-[901px]:block min-[901px]:border-l min-[901px]:border-white/12 min-[901px]:pl-[30px]">
            <p className="whitespace-nowrap font-mono text-[30px] leading-[1.1] tabular-nums text-[#edf6f0] min-[901px]:text-[36px]">
              {activeElapsedText}
            </p>
            <p className="text-[12.5px] text-[#93ac9f]">{remainingText}</p>
          </div>

          <div className="min-w-0 [grid-area:host] min-[901px]:border-l min-[901px]:border-white/12 min-[901px]:pl-[30px]">
            <button
              type="button"
              onClick={() => void handleCopyAddress()}
              title="Chép địa chỉ máy chủ"
              className="group flex max-w-full min-h-[30px] cursor-pointer items-center gap-2 bg-transparent p-0 text-left"
            >
              <span className="truncate font-mono text-[12.5px] text-[#edf6f0] min-[901px]:text-[14px]">
                {hostAddress}
              </span>
              <Copy
                className="h-[15px] w-[15px] shrink-0 text-[#93ac9f] transition-colors group-hover:text-[#8fe388]"
                aria-hidden="true"
              />
            </button>
            <p className="hidden whitespace-nowrap text-[12px] text-[#93ac9f] min-[901px]:block">
              Minecraft {botConfig.version || '1.20.4'}, treo {formatHumanMinutes(botConfig.play_minutes)}
            </p>
          </div>

          <div className="shrink-0 [grid-area:act]">
            {isRunningOrInit ? (
              <button
                type="button"
                disabled={stopBusy || startBusy}
                onPointerDown={handleStopPointerDown}
                onPointerUp={() => cancelHoldStop(true)}
                onPointerLeave={() => cancelHoldStop(false)}
                onPointerCancel={() => cancelHoldStop(false)}
                onBlur={() => cancelHoldStop(false)}
                onKeyDown={handleStopKeyDown}
                onKeyUp={handleStopKeyUp}
                onContextMenu={(e) => e.preventDefault()}
                className={`tc-hold-btn tc-press ${
                  holdingStop ? 'holding' : ''
                } relative inline-flex min-h-[44px] min-w-[108px] cursor-pointer select-none touch-none items-center justify-center overflow-hidden rounded-[15px] border border-[#8a4a4d] bg-[#3a2426]/90 px-4 text-[13.5px] font-semibold text-[#ffaaa4] shadow-[inset_0_1px_0_rgba(255,255,255,0.14)] hover:border-[#ff8f88] disabled:cursor-not-allowed disabled:opacity-50 min-[901px]:min-h-[50px] min-[901px]:min-w-[140px]`}
              >
                <span
                  aria-hidden="true"
                  className="tc-hold-fill pointer-events-none absolute inset-0 bg-[#7a2c31]"
                />
                <span className="relative z-10 inline-flex items-center gap-1.5 whitespace-nowrap">
                  {stopBusy ? <Loader2 className="h-4 w-4 shrink-0" aria-hidden="true" /> : null}
                  <span>
                    {stopBusy
                      ? 'Đang tắt…'
                      : holdingStop
                        ? 'Tiếp tục giữ…'
                        : 'Giữ để tắt'}
                  </span>
                </span>
              </button>
            ) : (
              <button
                type="button"
                disabled={startBusy || stopBusy}
                onClick={() => void handleStartBot()}
                className="tc-glass-accent tc-press inline-flex min-h-[44px] min-w-[108px] cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-[15px] px-5 text-[14px] font-semibold text-[#0b2b1a] hover:brightness-105 disabled:cursor-not-allowed disabled:opacity-50 min-[901px]:min-h-[50px] min-[901px]:min-w-[140px]"
              >
                {startBusy ? (
                  <Loader2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                ) : (
                  <Play className="h-4 w-4 shrink-0 fill-current" aria-hidden="true" />
                )}
                <span>{startBusy ? 'Đang bật…' : 'Bật bot'}</span>
              </button>
            )}
          </div>
        </header>

        {/* Thanh chuyển mục nổi ở đáy (mobile) / trên đầu (desktop) có hiệu ứng kính lỏng nhẹ */}
        <nav
          aria-label="Điều hướng chính"
          className="tc-bottom-nav fixed bottom-[calc(10px+env(safe-area-inset-bottom))] left-1/2 z-40 w-[min(440px,calc(100%-24px))] -translate-x-1/2 lg:static lg:bottom-auto lg:left-auto lg:mb-3.5 lg:w-[420px] lg:translate-x-0"
        >
          <SlidingTabs
            items={NAV_ITEMS}
            value={activeView}
            onChange={handleViewChange}
            ariaLabel="Chọn màn hình"
            size="nav"
            roleType="navigation"
            bgClassName="tc-glass-nav"
            frosted
          />
        </nav>

        <SystemMetricsBar metrics={systemMetrics} statusKind={statusKind} />

        {statusError ? (
          <div
            role="alert"
            className="mb-3.5 rounded-[14px] border border-[#5a2f2c] bg-[#2a1716] px-4 py-2.5 text-[13px] text-[#ff8f88]"
          >
            {statusError}
          </div>
        ) : null}

        {/* Nội dung chính với chuyển cảnh lướt ngang nhẹ */}
        <main
          key={activeView}
          className={viewSlideDir > 0 ? 'tc-slide-right' : 'tc-slide-left'}
        >
          {activeView === 'home' ? (
            <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
              <BotLogPanel
                logs={logs}
                statusKind={statusKind}
                commandDraft={commandDraft}
                commandDraftNonce={commandDraftNonce}
                onSendCommand={handleSendCommand}
                onClearLogs={() => void handleClearLogs()}
                onNotify={showToast}
              />

              <div className="flex flex-col gap-3.5">
                <BotCommandPanel
                  statusKind={statusKind}
                  activeTask={mapData?.task ?? null}
                  defaultOwner={botConfig.command_owners}
                  modBridge={modBridge}
                  betweenSlot={<BotMap2D map={mapData} statusKind={statusKind} />}
                  onSendCommand={handleSendCommand}
                  onFillCommand={handleFillCommand}
                  onNotify={showToast}
                />
              </div>
            </div>
          ) : null}

          {activeView === 'setup' ? (
            <div className="space-y-3.5">
              {isRunningOrInit ? (
                <div className="rounded-[20px] border border-[#5c4d24] bg-[#15201b] px-4 py-3 text-[12.5px] text-[#f4c66a]">
                  Bot đang chạy. Thay đổi ở trang này áp dụng từ lần bật tiếp theo.
                </div>
              ) : null}

              <div className="grid grid-cols-1 items-start gap-3.5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]">
                {/* Cột trái: Máy chủ, Thời gian treo, An toàn */}
                <div className="flex flex-col gap-3.5">
                  <section className="tc-glass rounded-[20px] border border-[#263a30] p-4 sm:p-[18px]">
                    <div className="flex items-center justify-between gap-2">
                      <h2 className="text-[16px] font-semibold text-[#edf6f0]">Máy chủ</h2>
                      <button
                        type="button"
                        onClick={handleResetDefaults}
                        className="min-h-[32px] cursor-pointer bg-transparent px-2 text-[12.5px] font-medium text-[#93ac9f] transition-colors hover:text-[#edf6f0]"
                      >
                        Đặt lại mặc định
                      </button>
                    </div>

                    <div className="mt-3 grid grid-cols-[minmax(0,1fr)_88px] gap-2">
                      <div>
                        <label
                          htmlFor="setup-host"
                          className="mb-1.5 block text-[12.5px] font-medium text-[#edf6f0]"
                        >
                          Địa chỉ
                        </label>
                        <input
                          id="setup-host"
                          type="text"
                          autoCapitalize="off"
                          spellCheck={false}
                          value={botConfig.host}
                          onChange={(e) => updateBotField('host', e.target.value)}
                          placeholder="crossplayvn.seedloaf.gg"
                          className="min-h-[44px] w-full rounded-[12px] border border-[#263a30] bg-[#0a100d] px-2.5 font-mono text-[13px] text-[#edf6f0] placeholder-[#77837e] focus:border-[#8fe388] sm:text-[13.5px]"
                        />
                      </div>
                      <div>
                        <label
                          htmlFor="setup-port"
                          className="mb-1.5 block text-[12.5px] font-medium text-[#edf6f0]"
                        >
                          Cổng
                        </label>
                        <input
                          id="setup-port"
                          type="number"
                          min={1}
                          max={65535}
                          value={botConfig.port}
                          onChange={(e) => updateBotField('port', e.target.value)}
                          className="min-h-[44px] w-full rounded-[12px] border border-[#263a30] bg-[#0a100d] px-2.5 font-mono tabular-nums text-[13.5px] text-[#edf6f0] focus:border-[#8fe388]"
                        />
                      </div>
                    </div>

                    <div className="mt-3.5">
                      <span className="mb-1.5 block text-[12.5px] font-medium text-[#edf6f0]">
                        Phiên bản Minecraft
                      </span>
                      <div className="grid grid-cols-3 gap-1 rounded-[14px] bg-[#0a100d] p-1">
                        {MC_VERSION_PRESETS.map((ver) => {
                          const active = botConfig.version.trim() === ver;
                          return (
                            <button
                              key={ver}
                              type="button"
                              aria-pressed={active}
                              onClick={() => updateBotField('version', ver)}
                              className={`tc-press min-h-[40px] cursor-pointer rounded-[11px] font-mono text-[13px] tabular-nums ${
                                active
                                  ? 'tc-glass-accent font-semibold text-[#08200f]'
                                  : 'bg-transparent font-medium text-[#edf6f0] hover:bg-[#1f2e27]'
                              }`}
                            >
                              {ver}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </section>

                  <section className="tc-glass rounded-[20px] border border-[#263a30] p-4 sm:p-[18px]">
                    <div className="flex items-baseline justify-between gap-2">
                      <h2 className="text-[16px] font-semibold text-[#edf6f0]">Thời gian treo</h2>
                      <span className="font-mono text-[24px] leading-none text-[#8fe388]">
                        {formatHumanMinutes(botConfig.play_minutes)}
                      </span>
                    </div>

                    <div className="mt-3 grid grid-cols-4 gap-1 rounded-[14px] bg-[#0a100d] p-1">
                      {PLAY_MINUTE_PRESETS.map((preset) => {
                        const active = botConfig.play_minutes.trim() === preset.value;
                        return (
                          <button
                            key={preset.value}
                            type="button"
                            aria-pressed={active}
                            onClick={() => updateBotField('play_minutes', preset.value)}
                            className={`tc-press min-h-[40px] cursor-pointer rounded-[11px] px-1 text-[13px] ${
                              active
                                ? 'tc-glass-accent font-semibold text-[#08200f]'
                                : 'bg-transparent font-medium text-[#edf6f0] hover:bg-[#1f2e27]'
                            }`}
                          >
                            {preset.label}
                          </button>
                        );
                      })}
                    </div>

                    <div className="mt-3.5">
                      <label
                        htmlFor="setup-minutes"
                        className="mb-1.5 block text-[12.5px] font-medium text-[#edf6f0]"
                      >
                        Hoặc nhập số phút (tối đa 21.600)
                      </label>
                      <input
                        id="setup-minutes"
                        type="number"
                        min={1}
                        max={21600}
                        value={botConfig.play_minutes}
                        onChange={(e) => updateBotField('play_minutes', e.target.value)}
                        className="min-h-[44px] w-full rounded-[12px] border border-[#263a30] bg-[#0a100d] px-3 font-mono tabular-nums text-[13.5px] text-[#edf6f0] focus:border-[#8fe388]"
                      />
                    </div>
                  </section>

                  <section className="tc-glass rounded-[20px] border border-[#263a30] p-4 sm:p-[18px]">
                    <details>
                      <summary className="flex min-h-[28px] cursor-pointer list-none items-center gap-2 text-[14px] font-semibold text-[#edf6f0]">
                        <span>An toàn khi treo bot</span>
                      </summary>
                      <ul className="mt-3 list-disc space-y-1.5 border-t border-[#263a30] pt-3 pl-[18px] text-[12.5px] leading-relaxed text-[#93ac9f]">
                        <li>Bot chạy trên máy chủ của ứng dụng. Trình duyệt không lưu token hay mật khẩu.</li>
                        <li>Máy chủ đang ngủ hoặc khởi động: bot tự chờ và dò lại sau 30–60 giây.</li>
                        <li>Bị cấm hoặc khóa tài khoản: bot thoát hẳn, không tự vào lại.</li>
                        <li>Chỉ treo bot ở máy chủ cho phép. Nhiều máy chủ cấm bot và treo máy.</li>
                      </ul>
                    </details>
                  </section>
                </div>

                {/* Cột phải: 3 nhóm công tắc đúng thứ tự, icon và nội dung ảnh mẫu */}
                <div className="flex flex-col gap-3.5">
                  <section className="tc-glass rounded-[20px] border border-[#263a30] p-4 sm:p-[18px]">
                    <h2 className="mb-1 text-[16px] font-semibold text-[#edf6f0]">Khi treo máy</h2>
                    <SwitchItem
                      id="sw-attack"
                      icon={<PersonStanding className="h-5 w-5" aria-hidden="true" />}
                      title="Cử chỉ chống AFK"
                      description="Thỉnh thoảng đổi ô hotbar, cúi người hoặc nhảy nhẹ theo nhịp không đều."
                      checked={botConfig.enable_attack}
                      onChange={(val) => updateBotField('enable_attack', val)}
                    >
                      {botConfig.enable_attack ? (
                        <div className="grid grid-cols-2 gap-2.5 rounded-[12px] bg-[#0a100d] p-3">
                          <div>
                            <label
                              htmlFor="sw-min-sec"
                              className="mb-1.5 block text-[12.5px] font-medium text-[#edf6f0]"
                            >
                              Nghỉ tối thiểu (giây)
                            </label>
                            <input
                              id="sw-min-sec"
                              type="number"
                              step="0.1"
                              min={0.2}
                              max={300}
                              value={botConfig.min_attack_sec}
                              onChange={(e) => updateBotField('min_attack_sec', e.target.value)}
                              className="min-h-[42px] w-full rounded-[12px] border border-[#263a30] bg-[#15201b] px-3 font-mono tabular-nums text-[13.5px] text-[#edf6f0] focus:border-[#8fe388]"
                            />
                          </div>
                          <div>
                            <label
                              htmlFor="sw-max-sec"
                              className="mb-1.5 block text-[12.5px] font-medium text-[#edf6f0]"
                            >
                              Nghỉ tối đa (giây)
                            </label>
                            <input
                              id="sw-max-sec"
                              type="number"
                              step="0.5"
                              min={0.2}
                              max={600}
                              value={botConfig.max_attack_sec}
                              onChange={(e) => updateBotField('max_attack_sec', e.target.value)}
                              className="min-h-[42px] w-full rounded-[12px] border border-[#263a30] bg-[#15201b] px-3 font-mono tabular-nums text-[13.5px] text-[#edf6f0] focus:border-[#8fe388]"
                            />
                          </div>
                        </div>
                      ) : null}
                    </SwitchItem>
                    <SwitchItem
                      id="sw-wander"
                      icon={<Compass className="h-5 w-5" aria-hidden="true" />}
                      title="Đi dạo, né hang và mở đường"
                      description="Tránh chui hang. Nếu bị kẹt thì tự đào bậc thang lên mặt đất."
                      checked={botConfig.enable_wander}
                      onChange={(val) => updateBotField('enable_wander', val)}
                    />
                  </section>

                  <section className="tc-glass rounded-[20px] border border-[#263a30] p-4 sm:p-[18px]">
                    <h2 className="mb-1 text-[16px] font-semibold text-[#edf6f0]">Sinh tồn</h2>
                    <SwitchItem
                      id="sw-mob"
                      icon={<Sword className="h-5 w-5" aria-hidden="true" />}
                      title="Đánh Zombie và ăn an toàn"
                      description="Chỉ săn Zombie trên mặt đất quanh bot, lùi lại để ăn khi yếu máu."
                      checked={botConfig.enable_mob_combat}
                      onChange={(val) => updateBotField('enable_mob_combat', val)}
                    />
                    <SwitchItem
                      id="sw-respawn"
                      icon={<RotateCw className="h-5 w-5" aria-hidden="true" />}
                      title="Tự hồi sinh"
                      description="Chết thì hồi sinh sau khoảng 2,5 giây."
                      checked={botConfig.enable_respawn}
                      onChange={(val) => updateBotField('enable_respawn', val)}
                    />
                  </section>

                  <section className="tc-glass rounded-[20px] border border-[#263a30] p-4 sm:p-[18px]">
                    <h2 className="mb-1 text-[16px] font-semibold text-[#edf6f0]">
                      Điều khiển và tên bot
                    </h2>
                    <SwitchItem
                      id="sw-chat"
                      icon={<MessageSquare className="h-5 w-5" aria-hidden="true" />}
                      title="Nhận lệnh từ chat trong game"
                      description="Nên điền tài khoản chính để người khác không điều khiển được bot."
                      checked={botConfig.enable_chat_commands}
                      onChange={(val) => updateBotField('enable_chat_commands', val)}
                    >
                      {botConfig.enable_chat_commands ? (
                        <div className="rounded-[12px] bg-[#0a100d] p-3">
                          <label
                            htmlFor="sw-owners"
                            className="mb-1.5 block text-[12.5px] font-medium text-[#edf6f0]"
                          >
                            Tài khoản chính (cách nhau bằng dấu phẩy)
                          </label>
                          <input
                            id="sw-owners"
                            type="text"
                            value={botConfig.command_owners}
                            onChange={(e) => updateBotField('command_owners', e.target.value)}
                            placeholder="TaiKhoanChinh1, TaiKhoanChinh2"
                            className="min-h-[42px] w-full rounded-[12px] border border-[#263a30] bg-[#15201b] px-3 font-mono text-[13.5px] text-[#edf6f0] placeholder-[#77837e] focus:border-[#8fe388]"
                          />
                        </div>
                      ) : null}
                    </SwitchItem>
                    <SwitchItem
                      id="sw-chest"
                      icon={<Box className="h-5 w-5" aria-hidden="true" />}
                      title="Lấy đồ ăn từ rương spawn"
                      description="Khi sắp hết thức ăn, lấy tối đa 16 món trong bán kính 16 khối."
                      checked={botConfig.enable_spawn_chest}
                      onChange={(val) => updateBotField('enable_spawn_chest', val)}
                    />
                    <SwitchItem
                      id="sw-random"
                      icon={<Shuffle className="h-5 w-5" aria-hidden="true" />}
                      title="Đổi tên ngẫu nhiên mỗi phiên"
                      description="Tắt để dùng một tên cố định."
                      checked={botConfig.random_username}
                      onChange={(val) => updateBotField('random_username', val)}
                    >
                      {botConfig.random_username ? (
                        <div className="flex flex-wrap items-center justify-between gap-2 rounded-[12px] bg-[#0a100d] px-3 py-2.5">
                          <span className="text-[13px] text-[#93ac9f]">
                            Ví dụ:{' '}
                            <strong className="font-mono font-semibold text-[#edf6f0]">
                              {previewName}
                            </strong>
                          </span>
                          <button
                            type="button"
                            onClick={() => setPreviewName(generatePreviewUsername())}
                            className="tc-glass-btn min-h-[38px] cursor-pointer rounded-[11px] border px-3.5 text-[13px] font-medium text-[#edf6f0]"
                          >
                            Đổi ví dụ
                          </button>
                        </div>
                      ) : (
                        <div className="rounded-[12px] bg-[#0a100d] p-3">
                          <label
                            htmlFor="sw-custom-name"
                            className="mb-1.5 block text-[12.5px] font-medium text-[#edf6f0]"
                          >
                            Tên bot tùy chỉnh (3–16 ký tự, không dấu)
                          </label>
                          <input
                            id="sw-custom-name"
                            type="text"
                            maxLength={16}
                            value={botConfig.custom_username}
                            onChange={(e) => updateBotField('custom_username', e.target.value)}
                            placeholder="MinhKhoi_09"
                            className="min-h-[42px] w-full rounded-[12px] border border-[#263a30] bg-[#15201b] px-3 font-mono text-[13.5px] text-[#edf6f0] placeholder-[#77837e] focus:border-[#8fe388]"
                          />
                        </div>
                      )}
                    </SwitchItem>
                  </section>
                </div>
              </div>
            </div>
          ) : null}

          {activeView === 'history' ? (
            <section className="tc-glass max-w-[720px] rounded-[20px] border border-[#263a30] p-4 sm:p-[18px]">
              <h2 className="mb-1 text-[16px] font-semibold text-[#edf6f0]">Các phiên đã chạy</h2>

              {history.length === 0 ? (
                <p className="py-10 text-center text-[13.5px] text-[#93ac9f]">
                  Chưa có phiên nào được ghi lại. Bấm “Bật bot” để bắt đầu phiên đầu tiên.
                </p>
              ) : (
                <ul className="mt-2 list-none divide-y divide-[#263a30] p-0">
                  {history.map((session) => {
                    const badge = getSessionBadge(session.status);
                    const durationText = session.ended_at
                      ? formatElapsedDuration(session.started_at, session.ended_at, nowMs)
                      : null;
                    return (
                      <li key={session.id} className="py-3 last:pb-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[14px] font-semibold text-[#edf6f0]">
                            Phiên #{session.id}
                          </span>
                          <span
                            className={`rounded-[7px] bg-[#0a100d] px-[9px] py-[2px] text-[12px] font-semibold ${badge.className}`}
                          >
                            {badge.label}
                          </span>
                        </div>
                        <p className="mt-1 truncate font-mono text-[13px] text-[#edf6f0]">
                          {session.host}:{session.port} · {session.version}
                        </p>
                        <p className="mt-0.5 text-[12.5px] text-[#93ac9f]">
                          {formatTimestampVi(session.started_at)}
                          {durationText ? `, chạy ${durationText}.` : ''}
                        </p>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          ) : null}
        </main>
      </div>

      {/* Thông báo nổi gọn gàng */}
      {toast ? (
        <div
          role="status"
          aria-live="polite"
          className="fixed top-3 left-1/2 z-50 w-[min(420px,calc(100%-24px))] -translate-x-1/2 lg:top-auto lg:right-5 lg:bottom-5 lg:left-auto lg:w-auto lg:max-w-[380px] lg:translate-x-0"
        >
          <div
            key={toast.id}
            className={`tc-glass-toast tc-toast-in rounded-[14px] border px-4 py-2.5 text-[13px] font-medium ${
              toast.type === 'success'
                ? 'border-[#477a54] bg-[#16281c]/88 text-[#b9f3b4]'
                : toast.type === 'error'
                  ? 'border-[#7a3f3b] bg-[#2a1716]/90 text-[#ffb0ac]'
                  : 'border-[#335041] bg-[#1f2e27]/88 text-[#edf6f0]'
            }`}
          >
            {toast.message}
          </div>
        </div>
      ) : null}
    </div>
  );
}
