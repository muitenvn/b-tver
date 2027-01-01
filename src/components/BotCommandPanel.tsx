import { useEffect, useState, type FormEvent, type KeyboardEvent } from 'react';
import {
  AlertTriangle,
  Backpack,
  Check,
  Compass,
  Copy,
  Link2,
  PackageCheck,
  Pickaxe,
  Send,
  Shield,
  ShieldAlert,
  SlidersHorizontal,
  Square,
  Swords,
  Terminal,
  UserRound,
} from 'lucide-react';
import type { BotActiveTask, BotCommandResult, BotStatusKind, ModBridgeSummary } from '../types';

interface BotCommandPanelProps {
  statusKind: BotStatusKind;
  activeTask: BotActiveTask | null;
  defaultOwner: string;
  modBridge?: ModBridgeSummary | null;
  onSendCommand: (command: string, sender?: string) => Promise<BotCommandResult | void>;
}

type BuilderTab = 'mine' | 'move' | 'pvp' | 'help';

const QUICK_BLOCK_IDS = [
  'oak_log',
  'spruce_log',
  'birch_log',
  'stone',
  'cobblestone',
  'deepslate',
  'coal_ore',
  'iron_ore',
  'gold_ore',
  'diamond_ore',
  'obsidian',
  'sand',
  'dirt',
];

const MINE_COUNT_PRESETS: Array<{ value: string; label: string }> = [
  { value: '', label: '∞' },
  { value: '16', label: '16' },
  { value: '32', label: '32' },
  { value: '64', label: '64' },
  { value: '128', label: '128' },
];

const MOVE_DIST_PRESETS = ['10', '24', '50', '100', '256'];

const COMPASS_BUTTONS: Array<{ key: string; label: string }> = [
  { key: 'bac', label: 'Bắc (-Z)' },
  { key: 'nam', label: 'Nam (+Z)' },
  { key: 'dong', label: 'Đông (+X)' },
  { key: 'tay', label: 'Tây (-X)' },
];

const PVP_STYLE_PRESETS: Array<{ key: string; label: string }> = [
  { key: 'full', label: 'Toàn diện' },
  { key: 'sword', label: 'Kiếm' },
  { key: 'crystal', label: 'Crystal' },
  { key: 'bow', label: 'Cung' },
  { key: 'defensive', label: 'Phòng thủ' },
];

const PVP_SKILL_TOGGLES: Array<{ key: string; label: string }> = [
  { key: 'crystal', label: 'Crystal' },
  { key: 'pearl', label: 'Ngọc Ender' },
  { key: 'ninja', label: 'Ninja Bridge' },
  { key: 'cung', label: 'Cung/Nỏ' },
  { key: 'mace', label: 'Chùy Mace' },
  { key: 'cobweb', label: 'Mạng nhện' },
];

export function BotCommandPanel({
  statusKind,
  activeTask,
  defaultOwner,
  modBridge,
  onSendCommand,
}: BotCommandPanelProps) {
  const [tab, setTab] = useState<BuilderTab>('mine');
  const [rawCommand, setRawCommand] = useState('');
  const [cmdHistory, setCmdHistory] = useState<string[]>([]);
  const [historyCursor, setHistoryCursor] = useState<number>(-1);
  const [busy, setBusy] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [localSuccess, setLocalSuccess] = useState<string | null>(null);
  const [copiedBridgeUrl, setCopiedBridgeUrl] = useState(false);

  // Quick builder: Đào khối
  const [blockId, setBlockId] = useState('oak_log');
  const [mineCount, setMineCount] = useState('32');
  const [requesterName, setRequesterName] = useState('');

  // Quick builder: Di chuyển
  const [dirDistance, setDirDistance] = useState('24');
  const [targetPlayer, setTargetPlayer] = useState('');
  const [coordX, setCoordX] = useState('');
  const [coordY, setCoordY] = useState('');
  const [coordZ, setCoordZ] = useState('');

  // Giao cho người khác khi người yêu cầu thoát server
  const [altReceiver, setAltReceiver] = useState('');

  // Quick builder: PvP Quản trị viên
  const [pvpTarget, setPvpTarget] = useState('');
  const [selectedPvpStyle, setSelectedPvpStyle] = useState<string>('full');
  const [skillFlags, setSkillFlags] = useState<Record<string, boolean>>({
    crystal: true,
    pearl: true,
    ninja: true,
    cung: true,
    mace: true,
    cobweb: true,
  });

  const botReady = statusKind === 'running';
  const effectiveDefaultOwner = defaultOwner.split(/[,\s]+/).filter(Boolean)[0] || '';

  useEffect(() => {
    if (!localSuccess) return;
    const timer = window.setTimeout(() => setLocalSuccess(null), 4500);
    return () => window.clearTimeout(timer);
  }, [localSuccess]);

  const dispatch = async (cmd: string, explicitSender?: string) => {
    let normalized = cmd.trim();
    if (!normalized) {
      setLocalError('Vui lòng nhập lệnh trước khi gửi.');
      return;
    }
    if (!normalized.startsWith('!') && !normalized.startsWith('/')) {
      normalized = `!${normalized}`;
    }
    if (normalized.length > 160) {
      normalized = normalized.slice(0, 160).trimEnd();
    }

    setBusy(true);
    setLocalError(null);
    setLocalSuccess(null);
    try {
      const result = await onSendCommand(normalized, explicitSender || effectiveDefaultOwner || undefined);
      if (result && result.ok === false) {
        setLocalError(result.error || `Lệnh ${normalized} không được chấp nhận.`);
      } else if (result && result.message) {
        setLocalSuccess(result.message);
      } else {
        setLocalSuccess(`Đã gửi: ${normalized}`);
      }
      setCmdHistory((prev) => {
        const next = [normalized, ...prev.filter((item) => item !== normalized)];
        return next.slice(0, 20);
      });
      setHistoryCursor(-1);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Không thể gửi lệnh tới bot.');
    } finally {
      setBusy(false);
    }
  };

  const bridgeBaseUrl = typeof window !== 'undefined' ? window.location.origin : '';

  const handleCopyBridgeUrl = async () => {
    if (!bridgeBaseUrl) return;
    try {
      await navigator.clipboard.writeText(bridgeBaseUrl);
      setCopiedBridgeUrl(true);
      window.setTimeout(() => setCopiedBridgeUrl(false), 2200);
    } catch {
      setLocalError('Trình duyệt không cho phép sao chép tự động — bạn có thể bôi đen địa chỉ để chép.');
    }
  };

  const handleRawSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!rawCommand.trim()) return;
    const toSend = rawCommand;
    void dispatch(toSend).then(() => {
      setRawCommand('');
    });
  };

  const handleRawKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (cmdHistory.length === 0) return;
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      const nextIdx = Math.min(cmdHistory.length - 1, historyCursor + 1);
      setHistoryCursor(nextIdx);
      setRawCommand(cmdHistory[nextIdx]);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (historyCursor <= 0) {
        setHistoryCursor(-1);
        setRawCommand('');
      } else {
        const nextIdx = historyCursor - 1;
        setHistoryCursor(nextIdx);
        setRawCommand(cmdHistory[nextIdx]);
      }
    }
  };

  const handleMineSubmit = (e: FormEvent) => {
    e.preventDefault();
    const cleanedBlock = blockId
      .trim()
      .toLowerCase()
      .replace(/^minecraft:/, '');
    if (!/^[a-z0-9_]{1,48}$/.test(cleanedBlock)) {
      setLocalError('Tên block phải dùng chữ thường và dấu gạch dưới, ví dụ: oak_log, stone, diamond_ore.');
      return;
    }

    const countTrimmed = mineCount.trim();
    if (countTrimmed) {
      const n = Number(countTrimmed);
      if (!Number.isInteger(n) || n < 1 || n > 256) {
        setLocalError('Số lượng cần lấy phải là số nguyên từ 1 đến 256 (hoặc để trống để đào tới khi gọi dừng).');
        return;
      }
    }

    const receiver = requesterName.trim() || effectiveDefaultOwner;
    const parts = ['!dao', cleanedBlock];
    if (countTrimmed) parts.push(countTrimmed);
    void dispatch(parts.join(' '), receiver || undefined);
  };

  const handleDirectionClick = (dirKey: string) => {
    const dist = Number(dirDistance.trim() || '24');
    if (!Number.isInteger(dist) || dist < 2 || dist > 256) {
      setLocalError('Khoảng cách di chuyển phải là số nguyên từ 2 đến 256 block.');
      return;
    }
    void dispatch(`!di ${dirKey} ${dist}`);
  };

  const handleComeSubmit = (e: FormEvent) => {
    e.preventDefault();
    const who = targetPlayer.trim() || effectiveDefaultOwner;
    void dispatch(who ? `!den ${who}` : '!den', who || undefined);
  };

  const handleGotoSubmit = (e: FormEvent) => {
    e.preventDefault();
    const x = coordX.trim();
    const y = coordY.trim();
    const z = coordZ.trim();
    if (!/^-?\d+$/.test(x) || !/^-?\d+$/.test(z)) {
      setLocalError('Tọa độ X và Z bắt buộc là số nguyên.');
      return;
    }
    if (y && !/^-?\d+$/.test(y)) {
      setLocalError('Tọa độ Y phải là số nguyên từ -64 đến 320 (hoặc để trống).');
      return;
    }
    void dispatch(y ? `!goto ${x} ${y} ${z}` : `!goto ${x} ${z}`);
  };

  const handlePvpAttackSubmit = (e: FormEvent) => {
    e.preventDefault();
    const target = pvpTarget.trim();
    if (!/^[A-Za-z0-9_]{3,16}$/.test(target)) {
      setLocalError('Tên mục tiêu PvP phải dài 3–16 ký tự (chỉ gồm chữ, số và dấu gạch dưới).');
      return;
    }
    void dispatch(`!danh ${target}`);
  };

  const handleSelectPvpStyle = (styleKey: string) => {
    setSelectedPvpStyle(styleKey);
    if (styleKey === 'full') {
      setSkillFlags({ crystal: true, pearl: true, ninja: true, cung: true, mace: true, cobweb: true });
    } else if (styleKey === 'sword') {
      setSkillFlags({ crystal: false, pearl: false, ninja: true, cung: false, mace: true, cobweb: true });
    } else if (styleKey === 'crystal') {
      setSkillFlags({ crystal: true, pearl: true, ninja: true, cung: false, mace: false, cobweb: true });
    } else if (styleKey === 'bow') {
      setSkillFlags({ crystal: false, pearl: true, ninja: false, cung: true, mace: false, cobweb: true });
    } else if (styleKey === 'defensive') {
      setSkillFlags({ crystal: true, pearl: true, ninja: false, cung: true, mace: false, cobweb: true });
    }
    void dispatch(`!kieupvp ${styleKey}`);
  };

  const handleToggleSkill = (skillKey: string) => {
    const nextVal = !skillFlags[skillKey];
    setSkillFlags((prev) => ({ ...prev, [skillKey]: nextVal }));
    void dispatch(`!caidat ${skillKey} ${nextVal ? 'on' : 'off'}`);
  };

  return (
    <section
      id="commands"
      className="rounded-xl border border-[#1e2e26] bg-[#0d1511] p-5"
      aria-labelledby="commands-heading"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#1e2e26] pb-4">
        <div>
          <div className="flex items-center gap-2">
            <Terminal className="h-4 w-4 shrink-0 text-[#27d884]" aria-hidden="true" />
            <h2 id="commands-heading" className="text-[16px] font-semibold text-[#e8f1ec]">
              Ra lệnh trực tiếp cho Bot
            </h2>
          </div>
          <p className="mt-1 text-[13px] text-[#9cb0a5]">
            Gửi kín từ web không lộ chat công cộng · dùng phím ↑/↓ để gọi lại lệnh vừa gửi
          </p>
        </div>

        <div className="flex items-center gap-1 rounded-lg bg-[#142019] p-1">
          <button
            type="button"
            onClick={() => setTab('mine')}
            className={`min-h-[34px] cursor-pointer whitespace-nowrap rounded-md px-3 text-[12px] font-medium transition-colors ${
              tab === 'mine'
                ? 'bg-[#16352a] text-[#27d884]'
                : 'text-[#9cb0a5] hover:text-[#e8f1ec]'
            }`}
          >
            Đào khối
          </button>
          <button
            type="button"
            onClick={() => setTab('move')}
            className={`min-h-[34px] cursor-pointer whitespace-nowrap rounded-md px-3 text-[12px] font-medium transition-colors ${
              tab === 'move'
                ? 'bg-[#16352a] text-[#27d884]'
                : 'text-[#9cb0a5] hover:text-[#e8f1ec]'
            }`}
          >
            Di chuyển
          </button>
          <button
            type="button"
            onClick={() => setTab('pvp')}
            className={`min-h-[34px] cursor-pointer whitespace-nowrap rounded-md px-3 text-[12px] font-medium transition-colors ${
              tab === 'pvp'
                ? 'bg-[#2a1515] text-[#f0706b]'
                : 'text-[#9cb0a5] hover:text-[#e8f1ec]'
            }`}
          >
            PvP & Kỹ năng
          </button>
          <button
            type="button"
            onClick={() => setTab('help')}
            className={`min-h-[34px] cursor-pointer whitespace-nowrap rounded-md px-3 text-[12px] font-medium transition-colors ${
              tab === 'help'
                ? 'bg-[#16352a] text-[#27d884]'
                : 'text-[#9cb0a5] hover:text-[#e8f1ec]'
            }`}
          >
            Cú pháp chat
          </button>
        </div>
      </div>

      {/* Trạng thái nhiệm vụ đang chạy */}
      {activeTask ? (
        <div
          className={`mt-4 rounded-lg border p-3.5 ${
            activeTask.waitingOffline
              ? 'border-[#e3b341]/50 bg-[#1f1a0f]'
              : activeTask.type === 'pvp'
                ? 'border-[#f0706b]/50 bg-[#221212]'
                : 'border-[#27d884]/35 bg-[#102018]'
          }`}
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px]">
                <span
                  className={`font-semibold ${
                    activeTask.waitingOffline
                      ? 'text-[#e3b341]'
                      : activeTask.type === 'pvp'
                        ? 'text-[#f0706b]'
                        : activeTask.type === 'hold' || activeTask.type === 'tpa_wait' || activeTask.state === 'delivering_tpa' || activeTask.type === 'bodyguard'
                          ? 'text-[#3fd8ee]'
                          : 'text-[#27d884]'
                  }`}
                >
                  {activeTask.waitingOffline
                    ? 'Đang giữ đồ chờ người yêu cầu quay lại'
                    : activeTask.type === 'pvp'
                      ? 'Đang chiến đấu PvP theo lệnh quản trị viên'
                      : activeTask.type === 'bodyguard'
                        ? 'Đang bật chế độ Hộ vệ theo sát chủ bot'
                        : activeTask.type === 'tpa_wait' || activeTask.state === 'delivering_tpa' || activeTask.state === 'dump_tpa'
                          ? 'Đang đứng yên chờ chấp nhận /tpa'
                          : activeTask.type === 'dump_unused'
                            ? 'Đang tới vứt đồ không dùng vào người nhận'
                            : activeTask.type === 'hold'
                              ? 'Đang đứng yên tại chỗ (sẵn sàng nhận đồ)'
                              : 'Đang thực thi lệnh'}
                </span>
                <span className="text-[#5b7166]" aria-hidden="true">
                  ·
                </span>
                <span className="font-mono tabular-nums text-[#9cb0a5]">#{activeTask.id}</span>
                {activeTask.blockName ? (
                  <>
                    <span className="text-[#5b7166]" aria-hidden="true">
                      ·
                    </span>
                    <span className="font-mono tabular-nums text-[#e8f1ec]">
                      {activeTask.collected}
                      {activeTask.targetCount ? `/${activeTask.targetCount}` : ''} {activeTask.blockName}
                    </span>
                  </>
                ) : null}
              </div>
              <p className="mt-1 text-[13px] font-medium text-[#e8f1ec]">{activeTask.summary}</p>
            </div>

            <div className="flex shrink-0 items-center gap-2">
              {activeTask.type === 'tpa_wait' || activeTask.state === 'delivering_tpa' || activeTask.state === 'dump_tpa' ? (
                <button
                  type="button"
                  disabled={!botReady || busy}
                  onClick={() => void dispatch('!huytpa')}
                  className="inline-flex min-h-[38px] cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md border border-[#e3b341]/55 bg-[#211b0d] px-3 py-1.5 text-[12px] font-semibold text-[#e3b341] transition-colors hover:border-[#e3b341] disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <span>Hủy /tpa</span>
                </button>
              ) : null}
              {activeTask.blockName && activeTask.state === 'searching' ? (
                <button
                  type="button"
                  disabled={!botReady || busy}
                  onClick={() => void dispatch('!ve', activeTask.requester || undefined)}
                  className="inline-flex min-h-[38px] cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md border border-[#3fd8ee]/50 bg-[#102428] px-3 py-1.5 text-[12px] font-semibold text-[#3fd8ee] transition-colors hover:border-[#3fd8ee] disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <PackageCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>Về giao đồ</span>
                </button>
              ) : null}
              {activeTask.type === 'hold' ? (
                <button
                  type="button"
                  disabled={!botReady || busy}
                  onClick={() => void dispatch('!tiep')}
                  className="inline-flex min-h-[38px] cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md bg-[#27d884] px-3.5 py-1.5 text-[12px] font-bold text-[#05140d] transition-colors hover:bg-[#35e491] disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <span>Đi tiếp (!tiep)</span>
                </button>
              ) : (
                <button
                  type="button"
                  disabled={!botReady || busy}
                  onClick={() => void dispatch('!stop')}
                  className="inline-flex min-h-[38px] cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md border border-[#f0706b]/50 bg-[#221212] px-3 py-1.5 text-[12px] font-semibold text-[#f0706b] transition-colors hover:border-[#f0706b] disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <Square className="h-3 w-3 shrink-0 fill-current" aria-hidden="true" />
                  <span>Đứng yên (!stop)</span>
                </button>
              )}
            </div>
          </div>

          {activeTask.waitingOffline ? (
            <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-[#e3b341]/25 pt-3">
              <input
                type="text"
                maxLength={16}
                value={altReceiver}
                onChange={(e) => setAltReceiver(e.target.value)}
                placeholder="Tên người nhận khác (nếu muốn giao thay)"
                className="min-h-[38px] flex-1 rounded-md border border-[#3a321d] bg-[#0d1511] px-3 py-1.5 font-mono text-[12px] text-[#e8f1ec] placeholder-[#7c8c83] focus:border-[#e3b341]"
              />
              <button
                type="button"
                disabled={!botReady || busy || !altReceiver.trim()}
                onClick={() => {
                  const target = altReceiver.trim();
                  if (!target) return;
                  void dispatch(`!tra ${target}`);
                  setAltReceiver('');
                }}
                className="inline-flex min-h-[38px] cursor-pointer items-center whitespace-nowrap rounded-md bg-[#e3b341] px-3 py-1.5 text-[12px] font-bold text-[#141005] transition-colors hover:bg-[#ecc25c] disabled:cursor-not-allowed disabled:opacity-45"
              >
                Giao cho người này
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      {/* Thanh gõ lệnh trực tiếp */}
      <form onSubmit={handleRawSubmit} className="mt-4 flex flex-col gap-2 sm:flex-row">
        <input
          type="text"
          value={rawCommand}
          onChange={(e) => setRawCommand(e.target.value)}
          onKeyDown={handleRawKeyDown}
          disabled={!botReady || busy}
          placeholder="Nhập lệnh nhanh: !hove  |  !kieupvp crystal  |  !dao diamond_ore 32  |  !tui  |  !trangthai"
          aria-label="Nhập lệnh điều khiển bot"
          className="min-h-[44px] flex-1 rounded-lg border border-[#24372d] bg-[#142019] px-3.5 py-2 font-mono text-[13px] text-[#e8f1ec] placeholder-[#5b7166] transition-colors focus:border-[#27d884] disabled:cursor-not-allowed disabled:opacity-55"
        />
        <button
          type="submit"
          disabled={!botReady || busy || !rawCommand.trim()}
          className="inline-flex min-h-[44px] shrink-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-lg bg-[#27d884] px-4 py-2 text-[13px] font-bold text-[#05140d] transition-colors hover:bg-[#35e491] disabled:cursor-not-allowed disabled:opacity-45"
        >
          <Send className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>Gửi lệnh</span>
        </button>
        {activeTask?.type !== 'hold' ? (
          <button
            type="button"
            disabled={!botReady || busy}
            onClick={() => void dispatch('!stop')}
            className="inline-flex min-h-[44px] shrink-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-[#3fd8ee]/45 bg-[#102428] px-3.5 py-2 text-[13px] font-semibold text-[#3fd8ee] transition-colors hover:border-[#3fd8ee] disabled:cursor-not-allowed disabled:opacity-45"
          >
            <Square className="h-3 w-3 shrink-0 fill-current" aria-hidden="true" />
            <span>Đứng yên</span>
          </button>
        ) : (
          <button
            type="button"
            disabled={!botReady || busy}
            onClick={() => void dispatch('!tiep')}
            className="inline-flex min-h-[44px] shrink-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-lg bg-[#27d884] px-3.5 py-2 text-[13px] font-bold text-[#05140d] transition-colors hover:bg-[#35e491] disabled:cursor-not-allowed disabled:opacity-45"
          >
            <span>Đi tiếp</span>
          </button>
        )}
      </form>

      {/* Nội dung từng tab hỗ trợ nhập lệnh nhanh */}
      {tab === 'mine' ? (
        <form onSubmit={handleMineSubmit} className="mt-4 space-y-3 border-t border-[#1e2e26] pt-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
            <div className="sm:col-span-5">
              <label
                htmlFor="cmd-block-id"
                className="mb-1 block text-[12px] font-medium text-[#b9cbc1]"
              >
                Tên Block chính xác (gạch dưới)
              </label>
              <input
                id="cmd-block-id"
                type="text"
                value={blockId}
                onChange={(e) => setBlockId(e.target.value)}
                placeholder="oak_log"
                className="min-h-[42px] w-full rounded-lg border border-[#24372d] bg-[#142019] px-3 py-2 font-mono text-[13px] text-[#e8f1ec] placeholder-[#5b7166] focus:border-[#27d884]"
              />
            </div>

            <div className="sm:col-span-3">
              <div className="mb-1 flex items-center justify-between">
                <label
                  htmlFor="cmd-mine-count"
                  className="block text-[12px] font-medium text-[#b9cbc1]"
                >
                  Số lượng
                </label>
                <div className="flex items-center gap-1">
                  {MINE_COUNT_PRESETS.map((p) => (
                    <button
                      key={p.label}
                      type="button"
                      onClick={() => setMineCount(p.value)}
                      className={`cursor-pointer rounded px-1.5 py-0.5 font-mono text-[10px] transition-colors ${
                        mineCount === p.value
                          ? 'bg-[#16352a] text-[#27d884]'
                          : 'bg-[#142019] text-[#8ca397] hover:text-[#e8f1ec]'
                      }`}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>
              <input
                id="cmd-mine-count"
                type="number"
                min={1}
                max={256}
                value={mineCount}
                onChange={(e) => setMineCount(e.target.value)}
                placeholder="Liên tục"
                className="min-h-[42px] w-full rounded-lg border border-[#24372d] bg-[#142019] px-3 py-2 font-mono tabular-nums text-[13px] text-[#e8f1ec] placeholder-[#5b7166] focus:border-[#27d884]"
              />
            </div>

            <div className="sm:col-span-4">
              <label
                htmlFor="cmd-requester"
                className="mb-1 block text-[12px] font-medium text-[#b9cbc1]"
              >
                Người nhận đồ (tùy chọn)
              </label>
              <input
                id="cmd-requester"
                type="text"
                maxLength={16}
                value={requesterName}
                onChange={(e) => setRequesterName(e.target.value)}
                placeholder={effectiveDefaultOwner || 'Người gần nhất'}
                className="min-h-[42px] w-full rounded-lg border border-[#24372d] bg-[#142019] px-3 py-2 font-mono text-[13px] text-[#e8f1ec] placeholder-[#5b7166] focus:border-[#27d884]"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {QUICK_BLOCK_IDS.map((name) => {
              const selected = blockId.trim().toLowerCase() === name;
              return (
                <button
                  key={name}
                  type="button"
                  onClick={() => setBlockId(name)}
                  className={`min-h-[32px] cursor-pointer whitespace-nowrap rounded-md border px-2.5 font-mono text-[11px] transition-colors ${
                    selected
                      ? 'border-[#27d884] bg-[#16352a] text-[#27d884]'
                      : 'border-[#24372d] bg-[#142019] text-[#9cb0a5] hover:text-[#e8f1ec]'
                  }`}
                >
                  {name}
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              type="submit"
              disabled={!botReady || busy}
              className="inline-flex min-h-[42px] cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg bg-[#27d884] px-4 py-2 text-[13px] font-bold text-[#05140d] transition-colors hover:bg-[#35e491] disabled:cursor-not-allowed disabled:opacity-45"
            >
              <Pickaxe className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>Tìm & đào khối</span>
            </button>

            <button
              type="button"
              disabled={!botReady || busy}
              onClick={() => void dispatch('!ve', requesterName.trim() || effectiveDefaultOwner || undefined)}
              className="inline-flex min-h-[42px] cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#24372d] bg-[#142019] px-3.5 py-2 text-[13px] font-medium text-[#3fd8ee] transition-colors hover:border-[#3fd8ee] disabled:cursor-not-allowed disabled:opacity-45"
            >
              <PackageCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>Dừng đào & về giao (!ve)</span>
            </button>

            <button
              type="button"
              disabled={!botReady || busy}
              onClick={() => void dispatch('!dung')}
              className="inline-flex min-h-[42px] cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#24372d] bg-[#142019] px-3.5 py-2 text-[13px] font-medium text-[#9cb0a5] transition-colors hover:border-[#f0706b] hover:text-[#f0706b] disabled:cursor-not-allowed disabled:opacity-45"
            >
              <Square className="h-3 w-3 shrink-0 fill-current" aria-hidden="true" />
              <span>Hủy lệnh (!dung)</span>
            </button>
          </div>
        </form>
      ) : null}

      {tab === 'move' ? (
        <div className="mt-4 space-y-4 border-t border-[#1e2e26] pt-4">
          {/* Đi theo hướng la bàn */}
          <div>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[#b9cbc1]">
                <Compass className="h-3.5 w-3.5 text-[#3fd8ee]" aria-hidden="true" />
                Đi theo hướng la bàn
              </span>
              <div className="flex flex-wrap items-center gap-1.5 text-[12px] text-[#9cb0a5]">
                {MOVE_DIST_PRESETS.map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => setDirDistance(d)}
                    className={`min-h-[28px] cursor-pointer rounded border px-2 font-mono text-[11px] transition-colors ${
                      dirDistance === d
                        ? 'border-[#27d884] bg-[#16352a] text-[#27d884]'
                        : 'border-[#24372d] bg-[#142019] text-[#9cb0a5] hover:text-[#e8f1ec]'
                    }`}
                  >
                    {d}
                  </button>
                ))}
                <input
                  id="cmd-dir-dist"
                  type="number"
                  min={2}
                  max={256}
                  value={dirDistance}
                  onChange={(e) => setDirDistance(e.target.value)}
                  aria-label="Khoảng cách di chuyển theo hướng"
                  className="min-h-[30px] w-16 rounded-md border border-[#24372d] bg-[#142019] px-2 py-1 font-mono tabular-nums text-[12px] text-[#e8f1ec] focus:border-[#27d884]"
                />
                <span>block</span>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {COMPASS_BUTTONS.map((btn) => (
                <button
                  key={btn.key}
                  type="button"
                  disabled={!botReady || busy}
                  onClick={() => handleDirectionClick(btn.key)}
                  className="min-h-[40px] cursor-pointer whitespace-nowrap rounded-lg border border-[#24372d] bg-[#142019] px-3 py-2 text-[12px] font-medium text-[#e8f1ec] transition-colors hover:border-[#27d884] hover:text-[#27d884] disabled:cursor-not-allowed disabled:opacity-45"
                >
                  {btn.label}
                </button>
              ))}
            </div>
          </div>

          {/* Đi về phía người chơi, Hộ vệ hoặc /tpa */}
          <form onSubmit={handleComeSubmit} className="space-y-2">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
              <div className="flex-1">
                <label
                  htmlFor="cmd-come-player"
                  className="mb-1 inline-flex items-center gap-1.5 text-[12px] font-medium text-[#b9cbc1]"
                >
                  <UserRound className="h-3.5 w-3.5 text-[#3fd8ee]" aria-hidden="true" />
                  Người chơi mục tiêu (đi tới, hộ vệ, /tpa hoặc vứt đồ dư)
                </label>
                <input
                  id="cmd-come-player"
                  type="text"
                  maxLength={16}
                  value={targetPlayer}
                  onChange={(e) => setTargetPlayer(e.target.value)}
                  placeholder={effectiveDefaultOwner || 'Nhập tên người chơi trong server'}
                  className="min-h-[42px] w-full rounded-lg border border-[#24372d] bg-[#142019] px-3 py-2 font-mono text-[13px] text-[#e8f1ec] placeholder-[#5b7166] focus:border-[#27d884]"
                />
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="submit"
                  disabled={!botReady || busy}
                  className="min-h-[42px] cursor-pointer whitespace-nowrap rounded-lg border border-[#24372d] bg-[#142019] px-3 py-2 text-[12px] font-medium text-[#e8f1ec] transition-colors hover:border-[#27d884] hover:text-[#27d884] disabled:cursor-not-allowed disabled:opacity-45"
                >
                  Đi tới (!den)
                </button>
                <button
                  type="button"
                  disabled={!botReady || busy}
                  onClick={() => {
                    const who = targetPlayer.trim() || effectiveDefaultOwner;
                    void dispatch(who ? `!hove ${who}` : '!hove', who || undefined);
                  }}
                  className="inline-flex min-h-[42px] cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#27d884]/50 bg-[#10241b] px-3 py-2 text-[12px] font-semibold text-[#27d884] transition-colors hover:border-[#27d884] disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <Shield className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>Hộ vệ (!hove)</span>
                </button>
                <button
                  type="button"
                  disabled={!botReady || busy}
                  onClick={() => {
                    const who = targetPlayer.trim() || effectiveDefaultOwner;
                    void dispatch(who ? `!tpa ${who}` : '!tpa', who || undefined);
                  }}
                  className="min-h-[42px] cursor-pointer whitespace-nowrap rounded-lg border border-[#3fd8ee]/50 bg-[#102428] px-3 py-2 text-[12px] font-semibold text-[#3fd8ee] transition-colors hover:border-[#3fd8ee] disabled:cursor-not-allowed disabled:opacity-45"
                >
                  Xin /tpa
                </button>
                <button
                  type="button"
                  disabled={!botReady || busy}
                  onClick={() => {
                    const who = targetPlayer.trim() || effectiveDefaultOwner;
                    void dispatch(who ? `!vutdo ${who}` : '!vutdo', who || undefined);
                  }}
                  className="min-h-[42px] cursor-pointer whitespace-nowrap rounded-lg border border-[#e3b341]/50 bg-[#211b0d] px-3 py-2 text-[12px] font-semibold text-[#e3b341] transition-colors hover:border-[#e3b341] disabled:cursor-not-allowed disabled:opacity-45"
                >
                  Vứt đồ dư
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              <button
                type="button"
                disabled={!botReady || busy}
                onClick={() => void dispatch('!tpaccept')}
                className="min-h-[34px] cursor-pointer whitespace-nowrap rounded-md border border-[#24372d] bg-[#142019] px-2.5 text-[11px] font-medium text-[#27d884] transition-colors hover:border-[#27d884] disabled:cursor-not-allowed disabled:opacity-45"
              >
                Nhận TPA (!tpaccept)
              </button>
              <button
                type="button"
                disabled={!botReady || busy}
                onClick={() => void dispatch('!tpdeny')}
                className="min-h-[34px] cursor-pointer whitespace-nowrap rounded-md border border-[#24372d] bg-[#142019] px-2.5 text-[11px] font-medium text-[#f0706b] transition-colors hover:border-[#f0706b] disabled:cursor-not-allowed disabled:opacity-45"
              >
                Từ chối TPA (!tpdeny)
              </button>
              <button
                type="button"
                disabled={!botReady || busy}
                onClick={() => void dispatch('!huytpa')}
                className="min-h-[34px] cursor-pointer whitespace-nowrap rounded-md border border-[#24372d] bg-[#142019] px-2.5 text-[11px] font-medium text-[#e3b341] transition-colors hover:border-[#e3b341] disabled:cursor-not-allowed disabled:opacity-45"
              >
                Hủy TPA (!huytpa)
              </button>
            </div>
          </form>

          {/* Đi tới tọa độ chính xác */}
          <form onSubmit={handleGotoSubmit} className="grid grid-cols-1 gap-2 sm:grid-cols-12 sm:items-end">
            <div className="sm:col-span-3">
              <label htmlFor="cmd-x" className="mb-1 block text-[12px] font-medium text-[#b9cbc1]">
                Tọa độ X
              </label>
              <input
                id="cmd-x"
                type="number"
                value={coordX}
                onChange={(e) => setCoordX(e.target.value)}
                placeholder="120"
                className="min-h-[42px] w-full rounded-lg border border-[#24372d] bg-[#142019] px-3 py-2 font-mono tabular-nums text-[13px] text-[#e8f1ec] placeholder-[#5b7166] focus:border-[#27d884]"
              />
            </div>
            <div className="sm:col-span-3">
              <label htmlFor="cmd-y" className="mb-1 block text-[12px] font-medium text-[#b9cbc1]">
                Y (tùy chọn)
              </label>
              <input
                id="cmd-y"
                type="number"
                value={coordY}
                onChange={(e) => setCoordY(e.target.value)}
                placeholder="64"
                className="min-h-[42px] w-full rounded-lg border border-[#24372d] bg-[#142019] px-3 py-2 font-mono tabular-nums text-[13px] text-[#e8f1ec] placeholder-[#5b7166] focus:border-[#27d884]"
              />
            </div>
            <div className="sm:col-span-3">
              <label htmlFor="cmd-z" className="mb-1 block text-[12px] font-medium text-[#b9cbc1]">
                Tọa độ Z
              </label>
              <input
                id="cmd-z"
                type="number"
                value={coordZ}
                onChange={(e) => setCoordZ(e.target.value)}
                placeholder="-45"
                className="min-h-[42px] w-full rounded-lg border border-[#24372d] bg-[#142019] px-3 py-2 font-mono tabular-nums text-[13px] text-[#e8f1ec] placeholder-[#5b7166] focus:border-[#27d884]"
              />
            </div>
            <div className="sm:col-span-3">
              <button
                type="submit"
                disabled={!botReady || busy}
                className="min-h-[42px] w-full cursor-pointer whitespace-nowrap rounded-lg bg-[#27d884] px-3.5 py-2 text-[13px] font-bold text-[#05140d] transition-colors hover:bg-[#35e491] disabled:cursor-not-allowed disabled:opacity-45"
              >
                Đi tới tọa độ
              </button>
            </div>
          </form>
        </div>
      ) : null}

      {tab === 'pvp' ? (
        <div className="mt-4 space-y-4 border-t border-[#1e2e26] pt-4">
          <div className="rounded-lg border border-[#2a3b32] bg-[#142019] p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="flex items-center gap-1.5 text-[13px] font-semibold text-[#e8f1ec]">
                  <ShieldAlert className="h-4 w-4 shrink-0 text-[#f0706b]" aria-hidden="true" />
                  <span>Chế độ PvP phản công (Chỉ quản trị viên)</span>
                </div>
                <p className="mt-1 text-[12px] text-[#9cb0a5]">
                  Bật để đánh trả người chơi Sinh tồn. End Crystal, Mỏ neo và Ngọc Ender chỉ dùng trong PvP, không dùng với quái.
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  disabled={!botReady || busy}
                  onClick={() => void dispatch('!pvp on')}
                  className="min-h-[40px] cursor-pointer whitespace-nowrap rounded-lg bg-[#f0706b] px-3.5 py-2 text-[12px] font-bold text-[#1c0807] transition-colors hover:bg-[#f58580] disabled:cursor-not-allowed disabled:opacity-45"
                >
                  Bật PvP (!pvp on)
                </button>
                <button
                  type="button"
                  disabled={!botReady || busy}
                  onClick={() => void dispatch('!pvp off')}
                  className="min-h-[40px] cursor-pointer whitespace-nowrap rounded-lg border border-[#24372d] bg-[#0d1511] px-3.5 py-2 text-[12px] font-semibold text-[#b9cbc1] transition-colors hover:border-[#27d884] hover:text-[#27d884] disabled:cursor-not-allowed disabled:opacity-45"
                >
                  Tắt PvP (!pvp off)
                </button>
              </div>
            </div>
          </div>

          <form onSubmit={handlePvpAttackSubmit} className="flex flex-col gap-2 sm:flex-row sm:items-end">
            <div className="flex-1">
              <label
                htmlFor="cmd-pvp-target"
                className="mb-1 inline-flex items-center gap-1.5 text-[12px] font-medium text-[#b9cbc1]"
              >
                <Swords className="h-3.5 w-3.5 text-[#f0706b]" aria-hidden="true" />
                Ra lệnh tấn công người chơi cụ thể (!danh)
              </label>
              <input
                id="cmd-pvp-target"
                type="text"
                maxLength={16}
                value={pvpTarget}
                onChange={(e) => setPvpTarget(e.target.value)}
                placeholder="Nhập tên người chơi mục tiêu"
                className="min-h-[42px] w-full rounded-lg border border-[#24372d] bg-[#142019] px-3 py-2 font-mono text-[13px] text-[#e8f1ec] placeholder-[#5b7166] focus:border-[#f0706b]"
              />
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <button
                type="submit"
                disabled={!botReady || busy || !pvpTarget.trim()}
                className="inline-flex min-h-[42px] cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg bg-[#f0706b] px-4 py-2 text-[13px] font-bold text-[#1c0807] transition-colors hover:bg-[#f58580] disabled:cursor-not-allowed disabled:opacity-45"
              >
                <Swords className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>Tấn công (!danh)</span>
              </button>
              <button
                type="button"
                disabled={!botReady || busy}
                onClick={() => void dispatch('!stop')}
                className="min-h-[42px] cursor-pointer whitespace-nowrap rounded-lg border border-[#24372d] bg-[#142019] px-3.5 py-2 text-[13px] font-medium text-[#9cb0a5] transition-colors hover:border-[#3fd8ee] hover:text-[#3fd8ee] disabled:cursor-not-allowed disabled:opacity-45"
              >
                Dừng (!stop)
              </button>
            </div>
          </form>

          {/* Kiểu đánh PvP & Tùy chỉnh từng kỹ năng */}
          <div className="rounded-lg border border-[#1e2e26] bg-[#111b16] p-3.5 space-y-3">
            <div>
              <div className="mb-2 flex items-center gap-1.5 text-[12px] font-semibold text-[#d2e2d9]">
                <SlidersHorizontal className="h-3.5 w-3.5 text-[#3fd8ee]" aria-hidden="true" />
                <span>Kiểu đánh PvP (!kieupvp)</span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {PVP_STYLE_PRESETS.map((st) => (
                  <button
                    key={st.key}
                    type="button"
                    disabled={!botReady || busy}
                    onClick={() => handleSelectPvpStyle(st.key)}
                    className={`min-h-[34px] cursor-pointer whitespace-nowrap rounded-md border px-3 text-[12px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
                      selectedPvpStyle === st.key
                        ? 'border-[#27d884] bg-[#16352a] text-[#27d884]'
                        : 'border-[#24372d] bg-[#142019] text-[#9cb0a5] hover:text-[#e8f1ec]'
                    }`}
                  >
                    {st.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="border-t border-[#1e2e26] pt-3">
              <div className="mb-2 text-[12px] font-medium text-[#9cb0a5]">
                Bật / Tắt từng kỹ năng PvP (!caidat)
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {PVP_SKILL_TOGGLES.map((sk) => {
                  const enabled = Boolean(skillFlags[sk.key]);
                  return (
                    <button
                      key={sk.key}
                      type="button"
                      disabled={!botReady || busy}
                      onClick={() => handleToggleSkill(sk.key)}
                      className={`min-h-[32px] cursor-pointer whitespace-nowrap rounded-md border px-2.5 text-[11px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
                        enabled
                          ? 'border-[#27d884]/60 bg-[#16352a] text-[#27d884]'
                          : 'border-[#24372d] bg-[#142019] text-[#7c9487] hover:text-[#e8f1ec]'
                      }`}
                    >
                      {sk.label}: {enabled ? 'BẬT' : 'TẮT'}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="border-t border-[#1e2e26] pt-3">
              <div className="mb-2 flex items-center gap-1.5 text-[12px] font-medium text-[#9cb0a5]">
                <Backpack className="h-3.5 w-3.5 text-[#27d884]" aria-hidden="true" />
                <span>Thao tác nhanh</span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  disabled={!botReady || busy}
                  onClick={() => void dispatch('!trangthai')}
                  className="min-h-[34px] cursor-pointer whitespace-nowrap rounded-md border border-[#24372d] bg-[#142019] px-2.5 text-[11px] font-medium text-[#3fd8ee] transition-colors hover:border-[#3fd8ee] disabled:cursor-not-allowed disabled:opacity-45"
                >
                  Trạng thái (!trangthai)
                </button>
                <button
                  type="button"
                  disabled={!botReady || busy}
                  onClick={() => void dispatch('!tui')}
                  className="min-h-[34px] cursor-pointer whitespace-nowrap rounded-md border border-[#24372d] bg-[#142019] px-2.5 text-[11px] font-medium text-[#e8f1ec] transition-colors hover:border-[#27d884] disabled:cursor-not-allowed disabled:opacity-45"
                >
                  Xem túi (!tui)
                </button>
                <button
                  type="button"
                  disabled={!botReady || busy}
                  onClick={() => void dispatch('!an')}
                  className="min-h-[34px] cursor-pointer whitespace-nowrap rounded-md border border-[#24372d] bg-[#142019] px-2.5 text-[11px] font-medium text-[#e3b341] transition-colors hover:border-[#e3b341] disabled:cursor-not-allowed disabled:opacity-45"
                >
                  Ăn ngay (!an)
                </button>
                <button
                  type="button"
                  disabled={!botReady || busy}
                  onClick={() => void dispatch('!macdo')}
                  className="min-h-[34px] cursor-pointer whitespace-nowrap rounded-md border border-[#24372d] bg-[#142019] px-2.5 text-[11px] font-medium text-[#27d884] transition-colors hover:border-[#27d884] disabled:cursor-not-allowed disabled:opacity-45"
                >
                  Mặc giáp tốt nhất (!macdo)
                </button>
                <button
                  type="button"
                  disabled={!botReady || busy}
                  onClick={() => void dispatch('!hove')}
                  className="min-h-[34px] cursor-pointer whitespace-nowrap rounded-md border border-[#24372d] bg-[#142019] px-2.5 text-[11px] font-medium text-[#27d884] transition-colors hover:border-[#27d884] disabled:cursor-not-allowed disabled:opacity-45"
                >
                  Bật/Tắt hộ vệ (!hove)
                </button>
                <button
                  type="button"
                  disabled={!botReady || busy}
                  onClick={() => void dispatch('!ping')}
                  className="min-h-[34px] cursor-pointer whitespace-nowrap rounded-md border border-[#24372d] bg-[#142019] px-2.5 text-[11px] font-medium text-[#3fd8ee] transition-colors hover:border-[#3fd8ee] disabled:cursor-not-allowed disabled:opacity-45"
                >
                  Kiểm tra kết nối (!ping)
                </button>
              </div>
            </div>
          </div>

          <p className="text-[12px] leading-relaxed text-[#8ca397]">
            Bot tự tận dụng trang bị có trong túi: Auto-Crystal &amp; Anchor PvP (chỉ dùng với người chơi, tự che chân &amp; khóa nhảy), Ninja Bridge PvP, đập Chùy Mace, lướt Riptide, ném Ngọc Ender (chỉ PvP), rìu phá khiên, bọc Totem tức thì và MLG xô nước/tuyết bột có tự múc lại xô.
          </p>
        </div>
      ) : null}

      {tab === 'help' ? (
        <div className="mt-4 space-y-4 border-t border-[#1e2e26] pt-4 text-[12px] leading-relaxed text-[#9cb0a5]">
          <div className="rounded-lg border border-[#24372d] bg-[#142019] p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-[13px] font-semibold text-[#e8f1ec]">
                <Link2 className="h-4 w-4 text-[#27d884]" aria-hidden="true" />
                <span>Cầu nối máy chủ cho Mod (Giao thức v{modBridge?.protocol_version ?? 2})</span>
              </div>
              <span className="font-mono text-[11px] text-[#3fd8ee]">
                {modBridge?.active_mods?.length
                  ? `${modBridge.active_mods.length} Mod đang nối · ${modBridge.sse_clients} luồng live`
                  : 'Sẵn sàng nhận Mod'}
              </span>
            </div>

            <p className="mt-1.5 text-[12px] text-[#9cb0a5]">
              Mod có thể kết nối trực tiếp tới máy chủ bot qua HTTP/SSE để nhận HP/Totem/PvP theo thời gian thực và gửi lệnh 2 chiều không bị trễ chat Minecraft, hoặc dùng kênh /msg tự nhận diện đa plugin.
            </p>

            {bridgeBaseUrl ? (
              <div className="mt-2.5 flex flex-wrap items-center gap-2">
                <code className="min-w-0 flex-1 truncate rounded-md border border-[#1e2e26] bg-[#0d1511] px-2.5 py-1.5 font-mono text-[11px] text-[#27d884]">
                  {bridgeBaseUrl}
                </code>
                <button
                  type="button"
                  onClick={() => void handleCopyBridgeUrl()}
                  className="inline-flex min-h-[32px] cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md border border-[#24372d] bg-[#0d1511] px-2.5 text-[11px] font-medium text-[#e8f1ec] transition-colors hover:border-[#27d884]"
                >
                  {copiedBridgeUrl ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-[#27d884]" aria-hidden="true" />
                      <span className="text-[#27d884]">Đã chép</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Chép địa chỉ</span>
                    </>
                  )}
                </button>
              </div>
            ) : null}

            <div className="mt-2.5 grid grid-cols-1 gap-1 font-mono text-[11px] sm:grid-cols-2">
              <div className="text-[#b9cbc1]">
                <span className="text-[#27d884]">POST</span> /api/mod/handshake
              </div>
              <div className="text-[#b9cbc1]">
                <span className="text-[#3fd8ee]">GET</span> /api/mod/state &amp; /api/mod/events
              </div>
              <div className="text-[#b9cbc1]">
                <span className="text-[#27d884]">POST</span> /api/mod/command &amp; /api/mod/batch
              </div>
              <div className="text-[#b9cbc1]">
                <span className="text-[#e3b341]">Bảo vệ:</span>{' '}
                {modBridge?.auth_required ? 'Đã bật khóa MOD_API_KEY' : 'Chưa đặt MOD_API_KEY'}
              </div>
              <div className="text-[#b9cbc1] sm:col-span-2">
                <span className="text-[#3fd8ee]">Luồng hiện tại:</span>{' '}
                <span className="text-[#e8f1ec]">{modBridge?.instance_label || modBridge?.instance_id || 'default'}</span>{' '}
                <span className="text-[#8ca397]">
                  (tách 2 máy chủ chung 1 key bằng <span className="text-[#27d884]">KEY@{modBridge?.instance_id || 'render'}</span> hoặc header <span className="text-[#27d884]">X-Bot-Instance: {modBridge?.instance_id || 'render'}</span>
                  {modBridge?.locked_bot_name ? ` · khóa bot: ${modBridge.locked_bot_name}` : ''})
                </span>
              </div>
              {modBridge?.host_profile ? (
                <div className="text-[#b9cbc1] sm:col-span-2">
                  <span className="text-[#27d884]">Tối ưu máy chủ:</span>{' '}
                  <span className="text-[#e8f1ec]">
                    {modBridge.host_profile === 'render'
                      ? 'Render (siêu nhẹ)'
                      : modBridge.host_profile === 'aistudio'
                        ? 'AI Studio (tối ưu sâu ≤6 chunk)'
                        : 'VPS / Tiêu chuẩn (≤6 chunk)'}
                  </span>
                  <span className="text-[#8ca397]">
                    {` · ${modBridge.cpu_count ?? '?'} CPU · ${modBridge.total_mem_mb ?? '?'} MB RAM · heap ${modBridge.bot_heap_mb ?? '?'} MB · view ${modBridge.view_distance_range ?? '?'} chunk · ≤${modBridge.chunk_batch_max ?? '?'} chunk/tick · A* ${modBridge.path_max_nodes ?? '?'} node · radar r=${modBridge.map_grid_radius ?? '?'} · phản xạ ${modBridge.combat_tick_ms ?? '?'}ms`}
                  </span>
                </div>
              ) : null}
            </div>
          </div>

          <div>
            <p className="mb-2.5 text-[#b9cbc1]">
              Gửi qua <span className="font-mono text-[#e8f1ec]">/msg &lt;tên_bot&gt; !lệnh</span> (tự đổi sang <span className="font-mono text-[#e8f1ec]">/tell</span> hoặc <span className="font-mono text-[#e8f1ec]">/w</span> nếu server chặn /msg). Tương thích đầy đủ Mod <span className="font-mono text-[#27d884]">TouchSMP Helper</span>:
            </p>
            <div className="space-y-1.5 font-mono">
              <div className="flex flex-wrap justify-between gap-2 border-b border-[#1a2821] py-1">
                <span className="text-[#27d884]">!auth TouchSMP [ver]</span>
                <span className="font-sans text-[#9cb0a5]">Tự nhận diện Mod TouchSMP, cấp quyền chủ bot &amp; mở nhịp lệnh nhanh</span>
              </div>
              <div className="flex flex-wrap justify-between gap-2 border-b border-[#1a2821] py-1">
                <span className="text-[#3fd8ee]">!ping · !hud</span>
                <span className="font-sans text-[#9cb0a5]">Kiểm tra độ trễ kết nối &amp; đồng bộ gọn thông số HUD cho Mod</span>
              </div>
              <div className="flex flex-wrap justify-between gap-2 border-b border-[#1a2821] py-1">
                <span className="text-[#27d884]">!trangthai / !tui / !an / !macdo</span>
                <span className="font-sans text-[#9cb0a5]">Báo HP &amp; Totem cho Mini HUD, xem túi, ăn hồi máu, mặc giáp tốt nhất</span>
              </div>
              <div className="flex flex-wrap justify-between gap-2 border-b border-[#1a2821] py-1">
                <span className="text-[#27d884]">!hove [tên]</span>
                <span className="font-sans text-[#9cb0a5]">Bật/tắt chế độ Hộ vệ đi theo sát và bảo vệ chủ bot liên tục</span>
              </div>
            <div className="flex flex-wrap justify-between gap-2 border-b border-[#1a2821] py-1">
              <span className="text-[#f0706b]">!pvp on|off · !danh &lt;tên&gt;</span>
              <span className="font-sans text-[#9cb0a5]">Bật/tắt PvP (tắt sẽ xóa mục tiêu đang khóa) hoặc đánh người chơi cụ thể</span>
            </div>
            <div className="flex flex-wrap justify-between gap-2 border-b border-[#1a2821] py-1">
              <span className="text-[#f0706b]">!kieupvp &lt;full|sword|crystal|bow|defensive&gt;</span>
              <span className="font-sans text-[#9cb0a5]">Đổi nhanh phong cách đánh PvP</span>
            </div>
            <div className="flex flex-wrap justify-between gap-2 border-b border-[#1a2821] py-1">
              <span className="text-[#3fd8ee]">!caidat &lt;mục&gt; on|off</span>
              <span className="font-sans text-[#9cb0a5]">Chỉnh langthang, danhquai, ruongspawn, crystal, pearl, ninja, cung, mace, cobweb</span>
            </div>
            <div className="flex flex-wrap justify-between gap-2 border-b border-[#1a2821] py-1">
              <span className="text-[#27d884]">!dao &lt;block&gt; [số] · !ve [tên]</span>
              <span className="font-sans text-[#9cb0a5]">Đào khối liên tục (không ngắt nửa chừng) và tự mang về giao</span>
            </div>
            <div className="flex flex-wrap justify-between gap-2 border-b border-[#1a2821] py-1">
              <span className="text-[#27d884]">!di &lt;hướng&gt; [số] · !den [tên] · !goto x [y] z</span>
              <span className="font-sans text-[#9cb0a5]">Di chuyển theo la bàn, lại gần người chơi hoặc đi tới tọa độ</span>
            </div>
            <div className="flex flex-wrap justify-between gap-2 border-b border-[#1a2821] py-1">
              <span className="text-[#3fd8ee]">!tpa / !tpaccept / !tpdeny / !huytpa</span>
              <span className="font-sans text-[#9cb0a5]">Gửi, đồng ý, từ chối hoặc hủy dịch chuyển /tpa</span>
            </div>
            <div className="flex flex-wrap justify-between gap-2 border-b border-[#1a2821] py-1">
              <span className="text-[#e3b341]">!vutdo [tên] · !ngoi · !nhay</span>
              <span className="font-sans text-[#9cb0a5]">Vứt đồ thừa (giữ giáp/vũ khí/xô), ngồi bật/tắt hoặc nhảy 1 nhịp</span>
            </div>
            <div className="flex flex-wrap justify-between gap-2 border-b border-[#1a2821] py-1">
              <span className="text-[#3fd8ee]">!themchu &lt;tên&gt; · !xoachu &lt;tên&gt; · !thoat</span>
              <span className="font-sans text-[#9cb0a5]">Quản lý danh sách chủ bot từ xa hoặc tắt bot sạch</span>
            </div>
            <div className="flex flex-wrap justify-between gap-2 py-1">
              <span className="text-[#f0706b]">!stop · !tiep</span>
              <span className="font-sans text-[#9cb0a5]">Đứng yên nhận đồ / tiếp tục hoạt động bình thường</span>
            </div>
          </div>
            <p className="mt-2.5 text-[#8ca397]">
              Bot tự động từ chối /tpa từ người lạ để tránh bẫy, chỉ đánh trả Enderman/quái trung lập khi bị tấn công trước, và luôn ưu tiên múc lại xô nước/tuyết bột sau khi đặt.
            </p>
          </div>
        </div>
      ) : null}

      {!botReady ? (
        <p className="mt-3 text-[12px] text-[#7c9487]">
          Bấm <strong className="text-[#e8f1ec]">BẬT BOT</strong> và chờ trạng thái chuyển sang <strong className="text-[#27d884]">Đang chạy</strong> để gửi lệnh.
        </p>
      ) : null}

      {localError ? (
        <div className="mt-3 flex items-start gap-2 rounded-lg border border-[#f0706b]/40 bg-[#221212] px-3 py-2 text-[12px] text-[#f7c0be]">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#f0706b]" aria-hidden="true" />
          <span>{localError}</span>
        </div>
      ) : null}

      {localSuccess ? (
        <p className="mt-3 font-mono text-[12px] text-[#27d884]">{localSuccess}</p>
      ) : null}
    </section>
  );
}
