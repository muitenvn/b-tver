import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Dices,
  Loader2,
  Package,
  Play,
  RotateCcw,
  Server,
  ShieldCheck,
  SlidersHorizontal,
  Square,
} from 'lucide-react';
import type {
  BotConfig,
  BotLogEntry,
  BotMapSnapshot,
  BotSessionRecord,
  BotShipperSummary,
  BotStatusKind,
  FeedbackNotice,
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
  generatePreviewUsername,
  loadBotConfig,
  saveBotConfig,
} from './utils/storage';
import { BotCommandPanel } from './components/BotCommandPanel';
import { BotLogPanel } from './components/BotLogPanel';
import { BotMap2D } from './components/BotMap2D';
import { ToggleRow } from './components/ToggleRow';

const POLL_ACTIVE_MS = 4500;
const POLL_IDLE_MS = 5000;
const PLAY_MINUTE_PRESETS: Array<{ value: string; label: string }> = [
  { value: '60', label: '1h' },
  { value: '360', label: '6h' },
  { value: '1440', label: '24h' },
  { value: '21600', label: '360h' },
];
const MC_VERSION_PRESETS = ['1.20.4', '1.20.1', '1.21.1', '1.19.4'];

export default function App() {
  const [botConfig, setBotConfig] = useState<BotConfig>(() => loadBotConfig());

  const [statusKind, setStatusKind] = useState<BotStatusKind>('stopped');
  const [startedAt, setStartedAt] = useState<string | null>(null);
  const [activeSessionId, setActiveSessionId] = useState<number | null>(null);
  const [logs, setLogs] = useState<BotLogEntry[]>([]);
  const [history, setHistory] = useState<BotSessionRecord[]>([]);
  const [mapData, setMapData] = useState<BotMapSnapshot | null>(null);
  const [shipperSummary, setShipperSummary] = useState<BotShipperSummary | null>(null);

  const [statusLoading, setStatusLoading] = useState<boolean>(false);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [lastSyncedAt, setLastSyncedAt] = useState<number | null>(null);

  const [startBusy, setStartBusy] = useState<boolean>(false);
  const [stopBusy, setStopBusy] = useState<boolean>(false);
  const [confirmStop, setConfirmStop] = useState<boolean>(false);
  const [feedback, setFeedback] = useState<FeedbackNotice | null>(null);

  const [previewName, setPreviewName] = useState<string>(() => generatePreviewUsername());
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    saveBotConfig(botConfig);
  }, [botConfig]);

  useEffect(() => {
    if (statusKind === 'stopped') return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [statusKind]);

  const refreshStatus = useCallback(async (silent = false) => {
    if (abortRef.current) {
      abortRef.current.abort();
    }
    const controller = new AbortController();
    abortRef.current = controller;

    if (!silent) {
      setStatusLoading(true);
    }

    try {
      const data = await fetchBotStatus(controller.signal);
      setStatusKind(data.status);
      setStartedAt(data.started_at);
      setActiveSessionId(data.active_session_id);
      setLogs(data.logs);
      setHistory(data.history);
      setMapData(data.map ?? null);
      setShipperSummary(data.shipper ?? null);
      setStatusError(null);
      setLastSyncedAt(Date.now());
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') return;
      setStatusError(
        err instanceof Error
          ? err.message
          : 'Không thể đọc trạng thái từ máy chủ điều khiển bot.'
      );
    } finally {
      setStatusLoading(false);
    }
  }, []);

  const isRunningOrInit = statusKind === 'running' || statusKind === 'initializing';

  useEffect(() => {
    void refreshStatus(false);
    const intervalId = window.setInterval(() => {
      void refreshStatus(true);
    }, isRunningOrInit ? POLL_ACTIVE_MS : POLL_IDLE_MS);

    return () => {
      window.clearInterval(intervalId);
      if (abortRef.current) {
        abortRef.current.abort();
      }
    };
  }, [refreshStatus, isRunningOrInit]);

  const statusDescriptor = useMemo(() => {
    if (statusKind === 'running') {
      return {
        label: 'Đang chạy',
        detail: activeSessionId
          ? `Phiên #${activeSessionId} đang kết nối và treo máy trên máy chủ`
          : 'Bot đang hoạt động trong máy chủ',
        colorClass: 'text-[#27d884]',
      };
    }
    if (statusKind === 'initializing') {
      return {
        label: 'Đang khởi tạo',
        detail: activeSessionId
          ? `Phiên #${activeSessionId} đang dò server và chuẩn bị vào game`
          : 'Đang dò trạng thái máy chủ Minecraft',
        colorClass: 'text-[#e3b341]',
      };
    }
    return {
      label: 'Đã dừng',
      detail: 'Mở app là bật được ngay, không cần nhập mã bảo mật hay GitHub Token',
      colorClass: 'text-[#9cb0a5]',
    };
  }, [statusKind, activeSessionId]);

  const activeElapsedText = useMemo(() => {
    if (!startedAt || !isRunningOrInit) return '00:00';
    return formatElapsedDuration(startedAt, undefined, nowMs);
  }, [startedAt, isRunningOrInit, nowMs]);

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
      return 'Thời gian treo phải nằm trong khoảng 1 phút đến 21.600 phút (360 giờ).';
    }
    if (!botConfig.random_username) {
      const cleanedName = botConfig.custom_username.trim();
      if (!/^[A-Za-z0-9_]{3,16}$/.test(cleanedName)) {
        return 'Tên tùy chỉnh chỉ gồm chữ cái, số, dấu gạch dưới (_) và dài 3–16 ký tự.';
      }
    }
    if (botConfig.enable_attack) {
      const minSec = Number(botConfig.min_attack_sec);
      const maxSec = Number(botConfig.max_attack_sec);
      if (!Number.isFinite(minSec) || !Number.isFinite(maxSec) || minSec < 0.2) {
        return 'Độ trễ vung tay tối thiểu phải từ 0.2 giây trở lên.';
      }
      if (maxSec < minSec) {
        return 'Độ trễ vung tay tối đa phải lớn hơn hoặc bằng độ trễ tối thiểu.';
      }
    }
    return null;
  };

  const handleStartBot = async () => {
    const validationError = validateBotConfig();
    if (validationError) {
      setFeedback({ type: 'error', message: validationError });
      return;
    }

    setStartBusy(true);
    setConfirmStop(false);
    setFeedback(null);

    try {
      const res = await startLocalBot(botConfig);
      setFeedback({
        type: 'success',
        message: `Đã bật bot (phiên #${res.session_id}). Xem trực tiếp trạng thái dò server ở bảng nhật ký bên dưới.`,
      });
      await refreshStatus(true);
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Không thể khởi chạy bot.',
      });
    } finally {
      setStartBusy(false);
    }
  };

  const handleStopBot = async () => {
    if (isRunningOrInit && !confirmStop) {
      setConfirmStop(true);
      return;
    }

    setStopBusy(true);
    setConfirmStop(false);
    setFeedback(null);

    try {
      const res = await stopLocalBot();
      setFeedback({
        type: res.stopped ? 'success' : 'info',
        message: res.message,
      });
      window.setTimeout(() => {
        void refreshStatus(true);
      }, 600);
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Không thể dừng bot.',
      });
    } finally {
      setStopBusy(false);
    }
  };

  const handleClearLogs = async () => {
    try {
      await clearLocalBotLogs();
      setLogs([]);
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Không thể xoá nhật ký.',
      });
    }
  };

  const handleSendCommand = async (command: string, sender?: string) => {
    await sendBotCommand(command, sender);
    window.setTimeout(() => {
      void refreshStatus(true);
    }, 350);
  };

  const handleResetBotDefaults = () => {
    setBotConfig({ ...DEFAULT_BOT_CONFIG });
    setFeedback({
      type: 'info',
      message: 'Đã khôi phục thông số máy chủ và hành vi bot về mặc định.',
    });
  };

  const scrollToLogs = () => {
    const el = document.getElementById('logs');
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  return (
    <div className="min-h-screen overflow-x-hidden bg-[#070b09] text-[#e8f1ec]">
      {/* Top Bar: nền đặc 100% không mờ alpha, chỉ sticky trên màn hình rộng để tránh lỗi vỡ tile trên trình duyệt di động */}
      <header className="relative z-20 border-b border-[#1e2e26] bg-[#070b09] md:sticky md:top-0">
        <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-8 px-4 sm:px-6 lg:px-8">
          <a
            href="#control"
            className="whitespace-nowrap shrink-0 text-[16px] font-bold tracking-tight text-[#e8f1ec]"
          >
            AFK Bot Console
          </a>

          <nav
            className="hidden items-center gap-6 text-[14px] font-medium text-[#9cb0a5] md:flex"
            aria-label="Điều hướng chính"
          >
            <a
              href="#control"
              className="whitespace-nowrap shrink-0 transition-colors hover:text-[#e8f1ec]"
            >
              Điều khiển
            </a>
            <a
              href="#map2d"
              className="whitespace-nowrap shrink-0 transition-colors hover:text-[#e8f1ec]"
            >
              Bản đồ 2D
            </a>
            <a
              href="#commands"
              className="whitespace-nowrap shrink-0 transition-colors hover:text-[#e8f1ec]"
            >
              Ra lệnh
            </a>
            <a
              href="#server"
              className="whitespace-nowrap shrink-0 transition-colors hover:text-[#e8f1ec]"
            >
              Máy chủ
            </a>
            <a
              href="#logs"
              className="whitespace-nowrap shrink-0 transition-colors hover:text-[#e8f1ec]"
            >
              Nhật ký
            </a>
          </nav>

          <button
            type="button"
            onClick={scrollToLogs}
            className="inline-flex min-h-[40px] shrink-0 cursor-pointer items-center whitespace-nowrap rounded-lg border border-[#24372d] bg-[#0d1511] px-3.5 py-2 text-[13px] font-medium text-[#e8f1ec] transition-colors hover:border-[#27d884]"
          >
            Xem nhật ký
          </button>
        </div>
      </header>

      {/* Main Content */}
      <main className="mx-auto max-w-6xl px-4 pb-12 pt-6 sm:px-6 lg:px-8">
        <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-12">
          {/* Cột trái: Điều khiển trực tiếp + Nhật ký & Lịch sử */}
          <div className="space-y-6 lg:col-span-5">
            <section
              id="control"
              className="rounded-xl border border-[#1e2e26] bg-[#0d1511] p-5"
              aria-labelledby="control-heading"
            >
              <div className="flex items-start justify-between gap-4">
                <div className="min-w-0">
                  <p className="text-[13px] font-medium text-[#9cb0a5]">Trạng thái Bot</p>
                  <div className="mt-1 flex items-center gap-2">
                    {statusKind === 'running' ? (
                      <CheckCircle2
                        className="h-5 w-5 shrink-0 text-[#27d884]"
                        aria-hidden="true"
                      />
                    ) : statusKind === 'initializing' ? (
                      <Clock className="h-5 w-5 shrink-0 text-[#e3b341]" aria-hidden="true" />
                    ) : (
                      <Square className="h-4 w-4 shrink-0 text-[#9cb0a5]" aria-hidden="true" />
                    )}
                    <h1
                      id="control-heading"
                      className={`text-[22px] font-bold tracking-tight ${statusDescriptor.colorClass}`}
                    >
                      {statusDescriptor.label}
                    </h1>
                  </div>
                  <p className="mt-1.5 text-[13px] leading-relaxed text-[#9cb0a5]">
                    {statusDescriptor.detail}
                  </p>
                </div>

                <div className="shrink-0 text-right">
                  <p className="text-[12px] text-[#7c9487]">Thời gian chạy</p>
                  <p className="mt-0.5 font-mono text-[22px] font-semibold tabular-nums text-[#e8f1ec]">
                    {activeElapsedText}
                  </p>
                </div>
              </div>

              {/* Thông số tóm tắt phiên hiện tại (unboxed metadata) */}
              <div className="mt-4 flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-[#1e2e26] pt-3.5 text-[12px] text-[#9cb0a5]">
                <span className="font-mono text-[#e8f1ec]">
                  {botConfig.host}:{botConfig.port}
                </span>
                <span className="text-[#5b7166]" aria-hidden="true">
                  ·
                </span>
                <span className="font-mono tabular-nums">MC {botConfig.version}</span>
                <span className="text-[#5b7166]" aria-hidden="true">
                  ·
                </span>
                <span className="font-mono tabular-nums">{botConfig.play_minutes} phút</span>
                <span className="text-[#5b7166]" aria-hidden="true">
                  ·
                </span>
                <span>
                  {botConfig.random_username
                    ? 'Tên ngẫu nhiên'
                    : `Tên ${botConfig.custom_username || 'MinhKhoi_09'}`}
                </span>
              </div>

              {/* Hai nút thao tác chính: BẬT BOT và TẮT BOT (dùng màu đặc khi vô hiệu hóa để tránh tạo lớp mờ alpha trên mobile GPU) */}
              <div className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-2">
                <button
                  type="button"
                  onClick={handleStartBot}
                  disabled={startBusy || stopBusy || isRunningOrInit}
                  className="inline-flex min-h-[50px] w-full cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-lg bg-[#27d884] px-5 py-3 text-[15px] font-bold text-[#05140d] transition-colors duration-150 hover:bg-[#35e491] disabled:cursor-not-allowed disabled:bg-[#16352a] disabled:text-[#6ea388]"
                >
                  {startBusy ? (
                    <Loader2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                  ) : (
                    <Play className="h-4 w-4 shrink-0 fill-current" aria-hidden="true" />
                  )}
                  <span>{startBusy ? 'Đang bật...' : 'BẬT BOT'}</span>
                </button>

                <button
                  type="button"
                  onClick={handleStopBot}
                  disabled={stopBusy || startBusy || !isRunningOrInit}
                  className={`inline-flex min-h-[50px] w-full cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-lg border px-5 py-3 text-[15px] font-bold transition-colors duration-150 disabled:cursor-not-allowed disabled:border-[#2a2222] disabled:bg-[#141111] disabled:text-[#7c5c5b] ${
                    confirmStop
                      ? 'border-[#f0706b] bg-[#f0706b] text-[#1a0707] hover:bg-[#f48580]'
                      : 'border-[#5a2626] bg-[#1f1212] text-[#f0706b] hover:border-[#f0706b] hover:bg-[#2b1515]'
                  }`}
                >
                  {stopBusy ? (
                    <Loader2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                  ) : (
                    <Square className="h-4 w-4 shrink-0 fill-current" aria-hidden="true" />
                  )}
                  <span>
                    {stopBusy
                      ? 'Đang dừng...'
                      : confirmStop
                        ? 'XÁC NHẬN TẮT'
                        : 'TẮT BOT'}
                  </span>
                </button>
              </div>

              {confirmStop ? (
                <div className="mt-2.5 flex items-center justify-between gap-2 text-[12px] text-[#f0706b]">
                  <span>Nhấn lại lần nữa để ngắt kết nối và dừng bot ngay lập tức.</span>
                  <button
                    type="button"
                    onClick={() => setConfirmStop(false)}
                    className="min-h-[36px] shrink-0 cursor-pointer px-2 font-medium text-[#9cb0a5] underline underline-offset-2 hover:text-[#e8f1ec]"
                  >
                    Thôi
                  </button>
                </div>
              ) : null}

              {/* Phản hồi lệnh */}
              {feedback ? (
                <div
                  role="status"
                  className={`mt-4 flex items-start gap-2.5 rounded-lg border px-3.5 py-3 text-[13px] leading-relaxed ${
                    feedback.type === 'success'
                      ? 'border-[#27d884]/40 bg-[#10241a] text-[#bcefd5]'
                      : feedback.type === 'error'
                        ? 'border-[#f0706b]/45 bg-[#221212] text-[#f7c0be]'
                        : 'border-[#3fd8ee]/35 bg-[#102024] text-[#bcecf5]'
                  }`}
                >
                  {feedback.type === 'success' ? (
                    <CheckCircle2
                      className="mt-0.5 h-4 w-4 shrink-0 text-[#27d884]"
                      aria-hidden="true"
                    />
                  ) : (
                    <AlertTriangle
                      className={`mt-0.5 h-4 w-4 shrink-0 ${
                        feedback.type === 'error' ? 'text-[#f0706b]' : 'text-[#3fd8ee]'
                      }`}
                      aria-hidden="true"
                    />
                  )}
                  <span>{feedback.message}</span>
                </div>
              ) : null}
            </section>

            {/* Bản đồ 2D trực tiếp vị trí, hướng nhìn, địa hình và mục tiêu của Bot */}
            <BotMap2D map={mapData} statusKind={statusKind} />

            {/* Lưu ý vận hành an toàn */}
            <section className="rounded-xl border border-[#1e2e26] bg-[#0d1511] p-5">
              <div className="flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 shrink-0 text-[#27d884]" aria-hidden="true" />
                <h2 className="text-[14px] font-semibold text-[#e8f1ec]">
                  Chế độ chạy trực tiếp không dùng Token
                </h2>
              </div>
              <ul className="mt-3 space-y-2 text-[13px] leading-relaxed text-[#9cb0a5]">
                <li>
                  Bot chạy trực tiếp trên máy chủ của ứng dụng, không gọi GitHub API và không lưu
                  bất kỳ mã bí mật nào trên trình duyệt.
                </li>
                <li>
                  Tự dò máy chủ bằng <span className="font-mono text-[#e8f1ec]">mc.ping</span> mỗi
                  30–60 giây; tự chờ bên ngoài khi server đang ngủ hoặc đang khởi động.
                </li>
                <li>
                  Tự giải mã lý do kick dạng JSON/NBT; nếu phát hiện từ khóa cấm hoặc khóa tài
                  khoản, bot lập tức thoát hẳn tiến trình.
                </li>
              </ul>
            </section>
          </div>

          {/* Cột phải: Ra lệnh trực tiếp + Thông số máy chủ + Bảng công tắc tính năng + Nhật ký trực tiếp */}
          <div className="space-y-6 lg:col-span-7">
            <BotCommandPanel
              statusKind={statusKind}
              activeTask={mapData?.task ?? null}
              defaultOwner={botConfig.command_owners}
              onSendCommand={handleSendCommand}
            />

            {isRunningOrInit && shipperSummary?.enabled ? (
              <section
                className="rounded-xl border border-[#1e2e26] bg-[#0d1511] p-5"
                aria-label="Trạng thái giao hàng Shipper"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#1e2e26] pb-3.5">
                  <div className="flex items-center gap-2">
                    <Package className="h-4 w-4 shrink-0 text-[#3fd8ee]" aria-hidden="true" />
                    <h2 className="text-[15px] font-semibold text-[#e8f1ec]">
                      Trạng thái Shipper giao hàng miễn phí
                    </h2>
                  </div>
                  <span className="font-mono text-[12px] text-[#9cb0a5]">
                    {shipperSummary.queuedOrders.length > 0
                      ? `Hàng đợi: ${shipperSummary.queuedOrders.length} đơn`
                      : 'Hàng đợi trống'}
                  </span>
                </div>

                <div className="mt-3.5 grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="rounded-lg border border-[#1e2e26] bg-[#142019] p-3">
                    <p className="text-[12px] font-medium text-[#9cb0a5]">Bot chính</p>
                    {shipperSummary.primaryOrder ? (
                      <div className="mt-1 space-y-0.5 text-[13px] text-[#e8f1ec]">
                        <p className="font-mono text-[#27d884]">
                          #{shipperSummary.primaryOrder.orderId}: {shipperSummary.primaryOrder.sender} →{' '}
                          {shipperSummary.primaryOrder.recipient}
                        </p>
                        <p className="text-[12px] text-[#9cb0a5]">
                          Hàng: {shipperSummary.primaryOrder.cargoSummary}
                          {shipperSummary.primaryOrder.waitingOffline ? ' · Đang giữ chờ quay lại' : ''}
                        </p>
                      </div>
                    ) : (
                      <p className="mt-1 text-[13px] text-[#7c9487]">
                        Sẵn sàng nhận đơn <span className="font-mono text-[#e8f1ec]">!ship</span>
                      </p>
                    )}
                  </div>

                  <div className="rounded-lg border border-[#1e2e26] bg-[#142019] p-3">
                    <p className="text-[12px] font-medium text-[#9cb0a5]">
                      Bot phụ #2 {shipperSummary.helperUsername ? `(${shipperSummary.helperUsername})` : ''}
                    </p>
                    {shipperSummary.helperRunning ? (
                      shipperSummary.helperOrder ? (
                        <div className="mt-1 space-y-0.5 text-[13px] text-[#e8f1ec]">
                          <p className="font-mono text-[#3fd8ee]">
                            #{shipperSummary.helperOrder.orderId}: {shipperSummary.helperOrder.sender} →{' '}
                            {shipperSummary.helperOrder.recipient}
                          </p>
                          <p className="text-[12px] text-[#9cb0a5]">
                            Hàng: {shipperSummary.helperOrder.cargoSummary}
                            {shipperSummary.helperOrder.waitingOffline ? ' · Đang giữ chờ quay lại' : ''}
                          </p>
                        </div>
                      ) : (
                        <p className="mt-1 text-[13px] text-[#e3b341]">
                          Đang vào máy chủ / chờ đơn phụ (tự thoát sau 60s rảnh)
                        </p>
                      )
                    ) : (
                      <p className="mt-1 text-[13px] text-[#7c9487]">
                        Đang nghỉ · Tự cử đi khi có đơn chồng đơn
                      </p>
                    )}
                  </div>
                </div>

                <p className="mt-3 text-[12px] leading-relaxed text-[#7c9487]">
                  Mọi người chơi gõ <span className="font-mono text-[#e8f1ec]">!ship &lt;tên_người_nhận&gt;</span>,
                  thả đồ cho bot rồi gõ <span className="font-mono text-[#e8f1ec]">!xacnhan</span> để giao miễn phí
                  hoặc <span className="font-mono text-[#e8f1ec]">!thuhoi</span> để nhận lại đúng số đồ vừa đưa.
                </p>
              </section>
            ) : null}

            {/* Thông số máy chủ & phiên chơi */}
            <section
              id="server"
              className="rounded-xl border border-[#1e2e26] bg-[#0d1511] p-5"
              aria-labelledby="server-heading"
            >
              <div className="flex items-center justify-between gap-3 border-b border-[#1e2e26] pb-4">
                <div className="flex items-center gap-2.5">
                  <Server className="h-4 w-4 shrink-0 text-[#27d884]" aria-hidden="true" />
                  <h2 id="server-heading" className="text-[16px] font-semibold text-[#e8f1ec]">
                    Máy chủ & Thời lượng treo
                  </h2>
                </div>

                <button
                  type="button"
                  onClick={handleResetBotDefaults}
                  className="inline-flex min-h-[40px] cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#24372d] bg-[#142019] px-3 py-1.5 text-[12px] font-medium text-[#9cb0a5] transition-colors hover:text-[#e8f1ec]"
                >
                  <RotateCcw className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>Mặc định</span>
                </button>
              </div>

              <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-12">
                <div className="sm:col-span-8">
                  <label
                    htmlFor="mc-host"
                    className="mb-1.5 block text-[13px] font-medium text-[#b9cbc1]"
                  >
                    Địa chỉ máy chủ (Host)
                  </label>
                  <input
                    id="mc-host"
                    type="text"
                    value={botConfig.host}
                    onChange={(e) => updateBotField('host', e.target.value)}
                    placeholder="crossplayvn.seedloaf.gg"
                    className="min-h-[44px] w-full rounded-lg border border-[#24372d] bg-[#142019] px-3.5 py-2.5 font-mono text-[14px] text-[#e8f1ec] placeholder-[#5b7166] transition-colors focus:border-[#27d884]"
                  />
                </div>

                <div className="sm:col-span-4">
                  <label
                    htmlFor="mc-port"
                    className="mb-1.5 block text-[13px] font-medium text-[#b9cbc1]"
                  >
                    Cổng (Port)
                  </label>
                  <input
                    id="mc-port"
                    type="number"
                    min={1}
                    max={65535}
                    value={botConfig.port}
                    onChange={(e) => updateBotField('port', e.target.value)}
                    className="min-h-[44px] w-full rounded-lg border border-[#24372d] bg-[#142019] px-3.5 py-2.5 font-mono tabular-nums text-[14px] text-[#e8f1ec] transition-colors focus:border-[#27d884]"
                  />
                </div>

                <div className="sm:col-span-6">
                  <label
                    htmlFor="mc-version"
                    className="mb-1.5 block text-[13px] font-medium text-[#b9cbc1]"
                  >
                    Phiên bản Minecraft
                  </label>
                  <input
                    id="mc-version"
                    type="text"
                    value={botConfig.version}
                    onChange={(e) => updateBotField('version', e.target.value)}
                    placeholder="1.20.4"
                    className="min-h-[44px] w-full rounded-lg border border-[#24372d] bg-[#142019] px-3.5 py-2.5 font-mono tabular-nums text-[14px] text-[#e8f1ec] transition-colors focus:border-[#27d884]"
                  />
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {MC_VERSION_PRESETS.map((ver) => {
                      const active = botConfig.version.trim() === ver;
                      return (
                        <button
                          key={ver}
                          type="button"
                          onClick={() => updateBotField('version', ver)}
                          className={`min-h-[34px] cursor-pointer rounded-md border px-2.5 font-mono text-[12px] tabular-nums transition-colors ${
                            active
                              ? 'border-[#27d884] bg-[#16352a] text-[#27d884]'
                              : 'border-[#24372d] bg-[#142019] text-[#9cb0a5] hover:text-[#e8f1ec]'
                          }`}
                        >
                          {ver}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="sm:col-span-6">
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <label
                      htmlFor="play-minutes"
                      className="block text-[13px] font-medium text-[#b9cbc1]"
                    >
                      Thời gian treo (phút · tối đa 360h)
                    </label>
                    {Number(botConfig.play_minutes) >= 60 ? (
                      <span className="font-mono text-[12px] tabular-nums text-[#27d884]">
                        ≈ {(Number(botConfig.play_minutes) / 60).toFixed(Number(botConfig.play_minutes) % 60 === 0 ? 0 : 1)}h
                      </span>
                    ) : null}
                  </div>
                  <input
                    id="play-minutes"
                    type="number"
                    min={1}
                    max={21600}
                    value={botConfig.play_minutes}
                    onChange={(e) => updateBotField('play_minutes', e.target.value)}
                    className="min-h-[44px] w-full rounded-lg border border-[#24372d] bg-[#142019] px-3.5 py-2.5 font-mono tabular-nums text-[14px] text-[#e8f1ec] transition-colors focus:border-[#27d884]"
                  />
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {PLAY_MINUTE_PRESETS.map((preset) => {
                      const active = botConfig.play_minutes.trim() === preset.value;
                      return (
                        <button
                          key={preset.value}
                          type="button"
                          onClick={() => updateBotField('play_minutes', preset.value)}
                          className={`min-h-[34px] cursor-pointer rounded-md border px-2.5 font-mono text-[12px] tabular-nums transition-colors ${
                            active
                              ? 'border-[#27d884] bg-[#16352a] text-[#27d884]'
                              : 'border-[#24372d] bg-[#142019] text-[#9cb0a5] hover:text-[#e8f1ec]'
                          }`}
                        >
                          {preset.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            </section>

            {/* Bảng công tắc tính năng bot */}
            <section
              id="features"
              className="rounded-xl border border-[#1e2e26] bg-[#0d1511] px-5 pt-5 pb-2"
              aria-labelledby="features-heading"
            >
              <div className="flex items-center gap-2.5 border-b border-[#1e2e26] pb-4">
                <SlidersHorizontal className="h-4 w-4 shrink-0 text-[#27d884]" aria-hidden="true" />
                <h2 id="features-heading" className="text-[16px] font-semibold text-[#e8f1ec]">
                  Công tắc hành vi Bot
                </h2>
              </div>

              <div>
                <ToggleRow
                  id="toggle-attack"
                  label="Cử chỉ tự nhiên chống AFK (thay vung tay lặp)"
                  description="Thỉnh thoảng đổi nhanh ô hotbar, cúi người ngắn hoặc nhảy nhẹ theo nhịp bất quy tắc giống người thật (kèm lượng tử hóa chuột GCD Minecraft), tránh vung tay vào hư không."
                  checked={botConfig.enable_attack}
                  onChange={(val) => updateBotField('enable_attack', val)}
                >
                  {botConfig.enable_attack ? (
                    <div className="grid grid-cols-2 gap-3 rounded-lg bg-[#142019] p-3.5">
                      <div>
                        <label
                          htmlFor="min-attack-sec"
                          className="mb-1 block text-[12px] font-medium text-[#9cb0a5]"
                        >
                          Tối thiểu (giây)
                        </label>
                        <input
                          id="min-attack-sec"
                          type="number"
                          step="0.1"
                          min={0.2}
                          max={300}
                          value={botConfig.min_attack_sec}
                          onChange={(e) => updateBotField('min_attack_sec', e.target.value)}
                          className="min-h-[42px] w-full rounded-md border border-[#24372d] bg-[#0d1511] px-3 py-2 font-mono tabular-nums text-[14px] text-[#e8f1ec] focus:border-[#27d884]"
                        />
                      </div>
                      <div>
                        <label
                          htmlFor="max-attack-sec"
                          className="mb-1 block text-[12px] font-medium text-[#9cb0a5]"
                        >
                          Tối đa (giây)
                        </label>
                        <input
                          id="max-attack-sec"
                          type="number"
                          step="0.5"
                          min={0.2}
                          max={600}
                          value={botConfig.max_attack_sec}
                          onChange={(e) => updateBotField('max_attack_sec', e.target.value)}
                          className="min-h-[42px] w-full rounded-md border border-[#24372d] bg-[#0d1511] px-3 py-2 font-mono tabular-nums text-[14px] text-[#e8f1ec] focus:border-[#27d884]"
                        />
                      </div>
                    </div>
                  ) : null}
                </ToggleRow>

                <ToggleRow
                  id="toggle-wander"
                  label="Tự động đi dạo 3D, né hang & đập khối mở đường"
                  description="Quét 3D theo bầu trời để tránh chui hang; nếu lọt hang, lọt hố hoặc vướng vách cao không leo chân được sẽ tự đập khối đào bậc thang 3D thoát lên mặt đất."
                  checked={botConfig.enable_wander}
                  onChange={(val) => updateBotField('enable_wander', val)}
                />

                <ToggleRow
                  id="toggle-mob-combat"
                  label="Đánh Zombie thông minh trên mặt đất (20×4×20) & ăn an toàn"
                  description="Chỉ săn Zombie trên mặt đất trong hộp 20×4×20: canh đúng hồi chiêu kiếm/rìu, kiểm tra tầm nhìn không đánh xuyên tường, giữ khoảng cách, thả diều khi bị vây, lùi hồi máu/ăn an toàn, tự dùng khiên nếu sẵn có và nhặt thịt thối."
                  checked={botConfig.enable_mob_combat}
                  onChange={(val) => updateBotField('enable_mob_combat', val)}
                />

                <ToggleRow
                  id="toggle-respawn"
                  label="Tự động hồi sinh khi chết"
                  description="Dừng toàn bộ phím điều khiển ngay khi gặp sự kiện chết để tránh ngắt socket, sau 2.5 giây tự gọi hồi sinh."
                  checked={botConfig.enable_respawn}
                  onChange={(val) => updateBotField('enable_respawn', val)}
                />

                <ToggleRow
                  id="toggle-chat-commands"
                  label="Nhận lệnh điều khiển từ chat Minecraft (!di, !den, !goto, !dao, !ve)"
                  description="Nên điền tên 2 tài khoản chính bên dưới để khóa quyền điều khiển riêng cho bạn; chế độ giao hàng công khai vẫn mở tách biệt cho mọi người chơi."
                  checked={botConfig.enable_chat_commands}
                  onChange={(val) => updateBotField('enable_chat_commands', val)}
                >
                  {botConfig.enable_chat_commands ? (
                    <div className="rounded-lg bg-[#142019] p-3.5">
                      <label
                        htmlFor="command-owners"
                        className="mb-1.5 block text-[12px] font-medium text-[#9cb0a5]"
                      >
                        Tên các tài khoản chính được phép ra lệnh điều khiển (cách nhau bằng dấu phẩy)
                      </label>
                      <input
                        id="command-owners"
                        type="text"
                        value={botConfig.command_owners}
                        onChange={(e) => updateBotField('command_owners', e.target.value)}
                        placeholder="TaiKhoanChinh1, TaiKhoanChinh2"
                        className="min-h-[42px] w-full rounded-md border border-[#24372d] bg-[#0d1511] px-3 py-2 font-mono text-[13px] text-[#e8f1ec] placeholder-[#5b7166] focus:border-[#27d884]"
                      />
                    </div>
                  ) : null}
                </ToggleRow>

                <ToggleRow
                  id="toggle-shipper"
                  label="Chế độ Shipper giao hàng miễn phí (công khai + tự cử bot thứ 2)"
                  description="Mở cho mọi người chơi dùng !ship <tên_người_nhận>, !xacnhan, !thuhoi. Ghi sổ chính xác phần đồ người gửi vừa thả (thu hồi trả đúng số đó, không đụng đồ gốc của bot); tự cử thêm 1 bot phụ khi nhiều đơn rồi tự thoát sau 60 giây rảnh."
                  checked={botConfig.enable_shipper}
                  onChange={(val) => updateBotField('enable_shipper', val)}
                />

                <ToggleRow
                  id="toggle-spawn-chest"
                  label="Tự lấy thức ăn từ rương khởi đầu tại spawn"
                  description="Khi túi còn ít thức ăn, bot tự kiểm tra rương/thùng quanh điểm spawn (bán kính 16 block) lấy tối đa 16 món để ăn duy trì và hạn chế đánh quái không cần thiết. Nếu chưa đặt rương hoặc rương hết đồ sẽ tự quay về săn Zombie lấy thịt thối."
                  checked={botConfig.enable_spawn_chest}
                  onChange={(val) => updateBotField('enable_spawn_chest', val)}
                />

                <ToggleRow
                  id="toggle-random-username"
                  label="Đổi tên ngẫu nhiên mỗi phiên"
                  description="Tự ghép tên giống người chơi thật (8–16 ký tự) cho mỗi lần bật bot. Tắt nếu muốn dùng tên cố định."
                  checked={botConfig.random_username}
                  onChange={(val) => updateBotField('random_username', val)}
                  isLast
                >
                  {botConfig.random_username ? (
                    <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-[#142019] px-3.5 py-2.5">
                      <div className="text-[13px] text-[#9cb0a5]">
                        <span>Ví dụ tên phiên: </span>
                        <span className="font-mono font-semibold text-[#27d884]">{previewName}</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setPreviewName(generatePreviewUsername())}
                        className="inline-flex min-h-[38px] cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md border border-[#24372d] bg-[#0d1511] px-3 py-1.5 text-[12px] font-medium text-[#e8f1ec] transition-colors hover:border-[#27d884]"
                      >
                        <Dices className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        <span>Thử tên khác</span>
                      </button>
                    </div>
                  ) : (
                    <div className="rounded-lg bg-[#142019] p-3.5">
                      <label
                        htmlFor="custom-username"
                        className="mb-1.5 block text-[12px] font-medium text-[#9cb0a5]"
                      >
                        Tên người chơi tùy chỉnh (3–16 ký tự, không dấu)
                      </label>
                      <input
                        id="custom-username"
                        type="text"
                        maxLength={16}
                        value={botConfig.custom_username}
                        onChange={(e) => updateBotField('custom_username', e.target.value)}
                        placeholder="MinhKhoi_09"
                        className="min-h-[42px] w-full rounded-md border border-[#24372d] bg-[#0d1511] px-3 py-2 font-mono text-[14px] text-[#e8f1ec] placeholder-[#5b7166] focus:border-[#27d884]"
                      />
                    </div>
                  )}
                </ToggleRow>
              </div>
            </section>

            {/* Nhật ký hoạt động trực tiếp & Lịch sử phiên */}
            <BotLogPanel
              logs={logs}
              history={history}
              loading={statusLoading}
              error={statusError}
              lastSyncedAt={lastSyncedAt}
              nowMs={nowMs}
              onRefresh={() => void refreshStatus(false)}
              onClearLogs={() => void handleClearLogs()}
            />
          </div>
        </div>
      </main>
    </div>
  );
}
