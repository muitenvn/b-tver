import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Dices,
  ExternalLink,
  Loader2,
  Play,
  RotateCcw,
  Server,
  ShieldCheck,
  SlidersHorizontal,
  Square,
} from 'lucide-react';
import type { BotConfig, BotStatusKind, FeedbackNotice, GitHubConfig, WorkflowRun } from './types';
import {
  dispatchBotWorkflow,
  fetchWorkflowRuns,
  isGitHubConfigured,
  isRunActive,
  stopActiveBotRuns,
} from './services/githubApi';
import {
  clearGitHubToken,
  DEFAULT_BOT_CONFIG,
  formatElapsedDuration,
  generatePreviewUsername,
  loadBotConfig,
  loadGitHubConfig,
  saveBotConfig,
  saveGitHubConfig,
} from './utils/storage';
import { GitHubConfigPanel } from './components/GitHubConfigPanel';
import { RunHistoryPanel } from './components/RunHistoryPanel';
import { ToggleRow } from './components/ToggleRow';

const POLL_INTERVAL_MS = 6000;
const PLAY_MINUTE_PRESETS = ['30', '45', '60', '65'];
const MC_VERSION_PRESETS = ['1.20.4', '1.20.1', '1.21.1', '1.19.4'];

export default function App() {
  const [ghConfig, setGhConfig] = useState<GitHubConfig>(() => loadGitHubConfig());
  const [botConfig, setBotConfig] = useState<BotConfig>(() => loadBotConfig());
  const [ghPanelExpanded, setGhPanelExpanded] = useState<boolean>(
    () => !isGitHubConfigured(loadGitHubConfig())
  );

  const [runs, setRuns] = useState<WorkflowRun[]>([]);
  const [runsLoading, setRunsLoading] = useState<boolean>(false);
  const [runsError, setRunsError] = useState<string | null>(null);
  const [lastSyncedAt, setLastSyncedAt] = useState<number | null>(null);

  const [dispatchBusy, setDispatchBusy] = useState<boolean>(false);
  const [stopBusy, setStopBusy] = useState<boolean>(false);
  const [confirmStop, setConfirmStop] = useState<boolean>(false);
  const [feedback, setFeedback] = useState<FeedbackNotice | null>(null);

  const [previewName, setPreviewName] = useState<string>(() => generatePreviewUsername());
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  const abortRef = useRef<AbortController | null>(null);
  const configured = isGitHubConfigured(ghConfig);

  // Tự động lưu cấu hình bot vào localStorage mỗi khi thay đổi
  useEffect(() => {
    saveBotConfig(botConfig);
  }, [botConfig]);

  // Đồng hồ đếm giây chạy thực tế cho phiên đang hoạt động
  useEffect(() => {
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  const refreshRuns = useCallback(
    async (silent = false) => {
      if (!isGitHubConfigured(ghConfig)) {
        setRuns([]);
        setRunsError(null);
        setLastSyncedAt(null);
        return;
      }

      if (abortRef.current) {
        abortRef.current.abort();
      }
      const controller = new AbortController();
      abortRef.current = controller;

      if (!silent) {
        setRunsLoading(true);
      }

      try {
        const fetched = await fetchWorkflowRuns(ghConfig, 5, controller.signal);
        setRuns(fetched);
        setRunsError(null);
        setLastSyncedAt(Date.now());
      } catch (err) {
        if ((err as Error)?.name === 'AbortError') return;
        setRunsError(err instanceof Error ? err.message : 'Không thể tải trạng thái từ GitHub API.');
      } finally {
        setRunsLoading(false);
      }
    },
    [ghConfig]
  );

  // Tự động gọi API mỗi 6 giây khi đã cấu hình GitHub
  useEffect(() => {
    if (!configured) {
      setRuns([]);
      setRunsError(null);
      return;
    }

    void refreshRuns(false);

    const intervalId = window.setInterval(() => {
      void refreshRuns(true);
    }, POLL_INTERVAL_MS);

    return () => {
      window.clearInterval(intervalId);
      if (abortRef.current) {
        abortRef.current.abort();
      }
    };
  }, [configured, refreshRuns]);

  const activeRun = useMemo(() => runs.find(isRunActive) ?? null, [runs]);
  const latestRun = runs[0] ?? null;

  const statusKind: BotStatusKind = useMemo(() => {
    if (!configured) return 'unconfigured';
    if (activeRun) {
      return activeRun.status === 'in_progress' ? 'running' : 'initializing';
    }
    return 'stopped';
  }, [configured, activeRun]);

  const statusDescriptor = useMemo(() => {
    switch (statusKind) {
      case 'running':
        return {
          label: 'Đang chạy',
          detail: activeRun
            ? `Phiên #${activeRun.run_number} đang hoạt động trên GitHub Actions`
            : 'Bot đang hoạt động',
          colorClass: 'text-[#27d884]',
        };
      case 'initializing':
        return {
          label: 'Đang khởi tạo',
          detail: activeRun
            ? `Phiên #${activeRun.run_number} đang xếp hàng hoặc cài đặt Node.js`
            : 'Đang chờ máy chủ GitHub Actions cấp phát',
          colorClass: 'text-[#e3b341]',
        };
      case 'stopped':
        return {
          label: 'Đã dừng',
          detail: latestRun
            ? `Phiên gần nhất #${latestRun.run_number} đã kết thúc`
            : 'Sẵn sàng khởi chạy phiên treo máy mới',
          colorClass: 'text-[#9cb0a5]',
        };
      default:
        return {
          label: 'Chưa kết nối GitHub',
          detail: 'Nhập Owner, Repo và Token để bật/tắt bot từ trình duyệt',
          colorClass: 'text-[#e3b341]',
        };
    }
  }, [statusKind, activeRun, latestRun]);

  const activeElapsedText = useMemo(() => {
    if (!activeRun) return '00:00';
    return formatElapsedDuration(activeRun.run_started_at || activeRun.created_at, undefined, nowMs);
  }, [activeRun, nowMs]);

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
      return 'Thời gian treo nên nằm trong khoảng 1 đến 65 phút (workflow giới hạn tối đa 70 phút).';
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
    if (!configured) {
      setGhPanelExpanded(true);
      setFeedback({
        type: 'error',
        message: 'Hãy nhập đầy đủ GitHub Owner, Repository Name và Token trước khi bật bot.',
      });
      return;
    }

    const validationError = validateBotConfig();
    if (validationError) {
      setFeedback({ type: 'error', message: validationError });
      return;
    }

    setDispatchBusy(true);
    setConfirmStop(false);
    setFeedback(null);

    try {
      await dispatchBotWorkflow(ghConfig, botConfig);
      setFeedback({
        type: 'success',
        message:
          'Đã gửi lệnh khởi chạy tới GitHub Actions. Trạng thái sẽ tự động chuyển sang "Đang khởi tạo" sau vài giây.',
      });
      window.setTimeout(() => {
        void refreshRuns(false);
      }, 2200);
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Không thể gửi lệnh bật bot.',
      });
    } finally {
      setDispatchBusy(false);
    }
  };

  const handleStopBot = async () => {
    if (!configured) {
      setGhPanelExpanded(true);
      setFeedback({
        type: 'error',
        message: 'Chưa cấu hình kết nối GitHub API.',
      });
      return;
    }

    // Xác nhận 2 bước khi có phiên đang chạy để tránh bấm nhầm trên điện thoại
    if (activeRun && !confirmStop) {
      setConfirmStop(true);
      return;
    }

    setStopBusy(true);
    setConfirmStop(false);
    setFeedback(null);

    try {
      const result = await stopActiveBotRuns(ghConfig);
      if (result.totalFound === 0) {
        setFeedback({
          type: 'info',
          message: 'Hiện không có phiên bot nào đang chạy hoặc xếp hàng để dừng.',
        });
      } else {
        setFeedback({
          type: 'success',
          message: `Đã gửi lệnh hủy ${result.canceledIds.length} phiên đang hoạt động. Bot sẽ tự thoát sạch trong vài giây.`,
        });
      }
      window.setTimeout(() => {
        void refreshRuns(false);
      }, 2000);
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Không thể gửi lệnh dừng bot.',
      });
    } finally {
      setStopBusy(false);
    }
  };

  const handleSaveGitHub = (next: GitHubConfig) => {
    saveGitHubConfig(next);
    setGhConfig(next);
    if (isGitHubConfigured(next)) {
      setGhPanelExpanded(false);
    }
    setFeedback(null);
  };

  const handleClearToken = () => {
    const updated = clearGitHubToken();
    setGhConfig(updated);
    setRuns([]);
    setRunsError(null);
    setFeedback({
      type: 'info',
      message: 'Đã xoá Personal Access Token khỏi trình duyệt.',
    });
  };

  const handleResetBotDefaults = () => {
    setBotConfig({ ...DEFAULT_BOT_CONFIG });
    setFeedback({
      type: 'info',
      message: 'Đã khôi phục thông số máy chủ và hành vi bot về mặc định.',
    });
  };

  const openConfigSection = () => {
    setGhPanelExpanded(true);
    const el = document.getElementById('github-config');
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  const actionsOverviewUrl = configured
    ? `https://github.com/${encodeURIComponent(ghConfig.owner.trim())}/${encodeURIComponent(ghConfig.repo.trim())}/actions/workflows/run-bot.yml`
    : null;

  const quickLogUrl = activeRun?.html_url || latestRun?.html_url || actionsOverviewUrl;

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
              href="#history"
              className="whitespace-nowrap shrink-0 transition-colors hover:text-[#e8f1ec]"
            >
              Lịch sử
            </a>
          </nav>

          <button
            type="button"
            onClick={openConfigSection}
            className="inline-flex min-h-[40px] shrink-0 cursor-pointer items-center whitespace-nowrap rounded-lg border border-[#24372d] bg-[#0d1511] px-3.5 py-2 text-[13px] font-medium text-[#e8f1ec] transition-colors hover:border-[#27d884]"
          >
            {configured ? 'Đổi cấu hình GitHub' : 'Cấu hình GitHub'}
          </button>
        </div>
      </header>

      {/* Main Content */}
      <main className="mx-auto max-w-6xl px-4 pb-12 pt-6 sm:px-6 lg:px-8">
        <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-12">
          {/* Cột trái: Điều khiển chính + Trạng thái trực tiếp + Cấu hình GitHub */}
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
                    ) : statusKind === 'stopped' ? (
                      <Square className="h-4 w-4 shrink-0 text-[#9cb0a5]" aria-hidden="true" />
                    ) : (
                      <AlertTriangle
                        className="h-5 w-5 shrink-0 text-[#e3b341]"
                        aria-hidden="true"
                      />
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
                  disabled={dispatchBusy || stopBusy}
                  className="inline-flex min-h-[50px] w-full cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-lg bg-[#27d884] px-5 py-3 text-[15px] font-bold text-[#05140d] transition-colors duration-150 hover:bg-[#35e491] active:translate-y-[1px] disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {dispatchBusy ? (
                    <Loader2 className="h-4 w-4 shrink-0 animate-spin" aria-hidden="true" />
                  ) : (
                    <Play className="h-4 w-4 shrink-0 fill-current" aria-hidden="true" />
                  )}
                  <span>{dispatchBusy ? 'Đang gửi...' : 'BẬT BOT'}</span>
                </button>

                <button
                  type="button"
                  onClick={handleStopBot}
                  disabled={stopBusy || dispatchBusy}
                  className={`inline-flex min-h-[50px] w-full cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-lg border px-5 py-3 text-[15px] font-bold transition-colors duration-150 active:translate-y-[1px] disabled:cursor-not-allowed disabled:opacity-60 ${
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
                      ? 'Đang hủy...'
                      : confirmStop
                        ? 'XÁC NHẬN TẮT'
                        : 'TẮT BOT'}
                  </span>
                </button>
              </div>

              {confirmStop ? (
                <div className="mt-2.5 flex items-center justify-between gap-2 text-[12px] text-[#f0706b]">
                  <span>Nhấn lại lần nữa để hủy phiên bot đang chạy trên GitHub Actions.</span>
                  <button
                    type="button"
                    onClick={() => setConfirmStop(false)}
                    className="min-h-[36px] shrink-0 cursor-pointer px-2 font-medium text-[#9cb0a5] underline underline-offset-2 hover:text-[#e8f1ec]"
                  >
                    Thôi
                  </button>
                </div>
              ) : null}

              {/* Nút mở nhanh trang log chi tiết GitHub Actions */}
              {quickLogUrl ? (
                <div className="mt-3">
                  <a
                    href={quickLogUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 whitespace-nowrap rounded-lg border border-[#24372d] bg-[#142019] px-4 py-2.5 text-[13px] font-medium text-[#e8f1ec] transition-colors hover:border-[#3fd8ee] hover:text-[#3fd8ee]"
                  >
                    <span>
                      {activeRun
                        ? `Mở log trực tiếp phiên #${activeRun.run_number}`
                        : 'Mở trang log GitHub Actions'}
                    </span>
                    <ExternalLink className="h-4 w-4 shrink-0" aria-hidden="true" />
                  </a>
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

            {/* Form kết nối GitHub API cục bộ */}
            <GitHubConfigPanel
              config={ghConfig}
              expanded={ghPanelExpanded}
              onToggleExpand={() => setGhPanelExpanded((prev) => !prev)}
              onSave={handleSaveGitHub}
              onClearToken={handleClearToken}
            />

            {/* Lưu ý bảo vệ tài khoản & vận hành */}
            <section className="rounded-xl border border-[#1e2e26] bg-[#0d1511] p-5">
              <div className="flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 shrink-0 text-[#27d884]" aria-hidden="true" />
                <h2 className="text-[14px] font-semibold text-[#e8f1ec]">Cơ chế an toàn của Bot</h2>
              </div>
              <ul className="mt-3 space-y-2 text-[13px] leading-relaxed text-[#9cb0a5]">
                <li>
                  Tự dò máy chủ bằng <span className="font-mono text-[#e8f1ec]">mc.ping</span> mỗi
                  30–60 giây; chờ bên ngoài nếu server đang ngủ hoặc đang khởi động.
                </li>
                <li>
                  Giải mã lý do kick dạng JSON/NBT; nếu có từ khóa cấm hoặc khóa tài khoản, bot
                  thoát hẳn tiến trình ngay lập tức.
                </li>
                <li>
                  Tự dừng sạch khi hết số phút treo máy và chịu giới hạn cứng 70 phút của GitHub
                  Actions.
                </li>
              </ul>
            </section>
          </div>

          {/* Cột phải: Thông số máy chủ + Bảng công tắc tính năng + Lịch sử phiên */}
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
                {/* 1. Tự động vung tay & nhảy */}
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

                {/* 2. Tự động đi dạo & né tường thông minh */}
                <ToggleRow
                  id="toggle-wander"
                  label="Tự động đi dạo & né tường thông minh"
                  description="Cảm biến quét block mỗi 350ms: tự nhảy bậc 1 block, xoay 90°–210° khi gặp tường cao, hố sâu hoặc lava, tự bơi khi xuống nước và xen kẽ nghỉ/ngồi."
                  checked={botConfig.enable_wander}
                  onChange={(val) => updateBotField('enable_wander', val)}
                />

                {/* 3. Tự động hồi sinh khi chết */}
                <ToggleRow
                  id="toggle-respawn"
                  label="Tự động hồi sinh khi chết"
                  description="Dừng toàn bộ phím điều khiển ngay khi gặp sự kiện chết để tránh ngắt socket, sau 2.5 giây tự gọi hồi sinh."
                  checked={botConfig.enable_respawn}
                  onChange={(val) => updateBotField('enable_respawn', val)}
                />

                {/* 4. Đổi tên ngẫu nhiên mỗi phiên */}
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

            {/* Giám sát trạng thái & lịch sử 5 phiên chạy gần nhất */}
            <RunHistoryPanel
              configured={configured}
              runs={runs}
              loading={runsLoading}
              error={runsError}
              lastSyncedAt={lastSyncedAt}
              nowMs={nowMs}
              onRefresh={() => void refreshRuns(false)}
              onOpenConfig={openConfigSection}
            />
          </div>
        </div>
      </main>
    </div>
  );
}
