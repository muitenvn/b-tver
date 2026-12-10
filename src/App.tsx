import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Dices,
  Loader2,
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
  BotSessionRecord,
  BotStatusKind,
  FeedbackNotice,
} from './types';
import {
  clearLocalBotLogs,
  fetchBotStatus,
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
import { BotLogPanel } from './components/BotLogPanel';
import { ToggleRow } from './components/ToggleRow';

const POLL_INTERVAL_MS = 2000;
const PLAY_MINUTE_PRESETS = ['30', '45', '60', '65'];
const MC_VERSION_PRESETS = ['1.20.4', '1.20.1', '1.21.1', '1.19.4'];

export default function App() {
  const [botConfig, setBotConfig] = useState<BotConfig>(() => loadBotConfig());

  const [statusKind, setStatusKind] = useState<BotStatusKind>('stopped');
  const [startedAt, setStartedAt] = useState<string | null>(null);
  const [activeSessionId, setActiveSessionId] = useState<number | null>(null);
  const [logs, setLogs] = useState<BotLogEntry[]>([]);
  const [history, setHistory] = useState<BotSessionRecord[]>([]);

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
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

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

  useEffect(() => {
    void refreshStatus(false);
    const intervalId = window.setInterval(() => {
      void refreshStatus(true);
    }, POLL_INTERVAL_MS);

    return () => {
      window.clearInterval(intervalId);
      if (abortRef.current) {
        abortRef.current.abort();
      }
    };
  }, [refreshStatus]);

  const isRunningOrInit = statusKind === 'running' || statusKind === 'initializing';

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
    if (!Number.isFinite(playMins) || playMins < 1 || playMins > 65) {
      return 'Thời gian treo nên nằm trong khoảng 1 đến 65 phút.';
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
    if (botConfig.enable_survival_craft) {
      const roamDist = Number(botConfig.roam_distance);
      if (!Number.isFinite(roamDist) || roamDist < 20 || roamDist > 300) {
        return 'Khoảng cách chạy xa khỏi spawn phải từ 20 đến 300 block.';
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
    <div className="min-h-screen bg-[#070b09] text-[#e8f1ec]">
      {/* Top Bar: 3-zone contract */}
      <header className="sticky top-0 z-30 border-b border-[#1e2e26] bg-[#070b09]/95">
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
              href="#server"
              className="whitespace-nowrap shrink-0 transition-colors hover:text-[#e8f1ec]"
            >
              Máy chủ
            </a>
            <a
              href="#features"
              className="whitespace-nowrap shrink-0 transition-colors hover:text-[#e8f1ec]"
            >
              Tính năng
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
                      <Loader2
                        className="h-5 w-5 shrink-0 animate-spin text-[#27d884]"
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

              {/* Hai nút thao tác chính: BẬT BOT và TẮT BOT */}
              <div className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-2">
                <button
                  type="button"
                  onClick={handleStartBot}
                  disabled={startBusy || stopBusy || isRunningOrInit}
                  className="inline-flex min-h-[50px] w-full cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-lg bg-[#27d884] px-5 py-3 text-[15px] font-bold text-[#05140d] transition-colors duration-150 hover:bg-[#35e491] active:translate-y-[1px] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {startBusy ? (
                    <Loader2 className="h-4 w-4 shrink-0 animate-spin" aria-hidden="true" />
                  ) : (
                    <Play className="h-4 w-4 shrink-0 fill-current" aria-hidden="true" />
                  )}
                  <span>{startBusy ? 'Đang bật...' : 'BẬT BOT'}</span>
                </button>

                <button
                  type="button"
                  onClick={handleStopBot}
                  disabled={stopBusy || startBusy || !isRunningOrInit}
                  className={`inline-flex min-h-[50px] w-full cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-lg border px-5 py-3 text-[15px] font-bold transition-colors duration-150 active:translate-y-[1px] disabled:cursor-not-allowed disabled:opacity-45 ${
                    confirmStop
                      ? 'border-[#f0706b] bg-[#f0706b] text-[#1a0707] hover:bg-[#f48580]'
                      : 'border-[#f0706b]/50 bg-[#1f1212] text-[#f0706b] hover:border-[#f0706b] hover:bg-[#2b1515]'
                  }`}
                >
                  {stopBusy ? (
                    <Loader2 className="h-4 w-4 shrink-0 animate-spin" aria-hidden="true" />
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

          {/* Cột phải: Thông số máy chủ + Bảng công tắc tính năng + Nhật ký trực tiếp */}
          <div className="space-y-6 lg:col-span-7">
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
                  <label
                    htmlFor="play-minutes"
                    className="mb-1.5 block text-[13px] font-medium text-[#b9cbc1]"
                  >
                    Thời gian treo (phút)
                  </label>
                  <input
                    id="play-minutes"
                    type="number"
                    min={1}
                    max={65}
                    value={botConfig.play_minutes}
                    onChange={(e) => updateBotField('play_minutes', e.target.value)}
                    className="min-h-[44px] w-full rounded-lg border border-[#24372d] bg-[#142019] px-3.5 py-2.5 font-mono tabular-nums text-[14px] text-[#e8f1ec] transition-colors focus:border-[#27d884]"
                  />
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {PLAY_MINUTE_PRESETS.map((mins) => {
                      const active = botConfig.play_minutes.trim() === mins;
                      return (
                        <button
                          key={mins}
                          type="button"
                          onClick={() => updateBotField('play_minutes', mins)}
                          className={`min-h-[34px] cursor-pointer rounded-md border px-2.5 font-mono text-[12px] tabular-nums transition-colors ${
                            active
                              ? 'border-[#27d884] bg-[#16352a] text-[#27d884]'
                              : 'border-[#24372d] bg-[#142019] text-[#9cb0a5] hover:text-[#e8f1ec]'
                          }`}
                        >
                          {mins}p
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
                  label="Tự động vung tay & nhảy"
                  description="Vung tay và thỉnh thoảng nhảy nhẹ với độ trễ ngẫu nhiên để giữ hoạt động tự nhiên."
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
                  label="Tự động đi dạo 3D & né chướng ngại thông minh"
                  description="Quét đa tia 3D theo độ cao (leo bậc, xuống dốc, né tường/hàng rào/hố sâu/lava), đi vòng tròn tránh lặp ô cũ, xoay đầu mượt, liếc nhìn người chơi gần đó, tự tìm bờ khi xuống nước và tự thoát kẹt."
                  checked={botConfig.enable_wander}
                  onChange={(val) => updateBotField('enable_wander', val)}
                />

                <ToggleRow
                  id="toggle-survival-craft"
                  label="Tự chạy xa, chặt gỗ, đào đá & chế tạo bộ đá"
                  description="Chạy ra xa điểm spawn, tìm chặt nguyên cây gỗ sồi, xẻ ván, đặt bàn chế tạo, làm cúp gỗ rồi tự tìm đào đá để chế đủ bộ kiếm, cúp, rìu, xẻng bằng đá."
                  checked={botConfig.enable_survival_craft}
                  onChange={(val) => updateBotField('enable_survival_craft', val)}
                >
                  {botConfig.enable_survival_craft ? (
                    <div className="rounded-lg bg-[#142019] p-3.5">
                      <label
                        htmlFor="roam-distance"
                        className="mb-1 block text-[12px] font-medium text-[#9cb0a5]"
                      >
                        Khoảng cách chạy xa khỏi spawn (block)
                      </label>
                      <input
                        id="roam-distance"
                        type="number"
                        min={20}
                        max={300}
                        value={botConfig.roam_distance}
                        onChange={(e) => updateBotField('roam_distance', e.target.value)}
                        className="min-h-[42px] w-full rounded-md border border-[#24372d] bg-[#0d1511] px-3 py-2 font-mono tabular-nums text-[14px] text-[#e8f1ec] focus:border-[#27d884]"
                      />
                    </div>
                  ) : null}
                </ToggleRow>

                <ToggleRow
                  id="toggle-mob-combat"
                  label="Tự đánh quái tự nhiên & ăn thịt thối khi đói"
                  description="Sau khi có đồ (đặc biệt buổi tối hoặc lúc đói), tự đi từ từ tới đánh quái theo nhịp người thật (xoay đầu chậm, né Creeper, không khóa tâm), nhặt thịt thối và tự ăn khi đói."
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
