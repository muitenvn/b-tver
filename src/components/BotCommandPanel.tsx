import { useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Compass,
  PackageCheck,
  Pickaxe,
  Send,
  ShieldAlert,
  Square,
  Swords,
  Terminal,
  UserRound,
} from 'lucide-react';
import type { BotActiveTask, BotStatusKind } from '../types';

interface BotCommandPanelProps {
  statusKind: BotStatusKind;
  activeTask: BotActiveTask | null;
  defaultOwner: string;
  onSendCommand: (command: string, sender?: string) => Promise<void>;
}

type BuilderTab = 'mine' | 'move' | 'pvp' | 'help';

const QUICK_BLOCK_IDS = [
  'oak_log',
  'spruce_log',
  'birch_log',
  'stone',
  'coal_ore',
  'dirt',
  'sand',
  'gravel',
];

const COMPASS_BUTTONS: Array<{ key: string; label: string }> = [
  { key: 'bac', label: 'Bắc (-Z)' },
  { key: 'nam', label: 'Nam (+Z)' },
  { key: 'dong', label: 'Đông (+X)' },
  { key: 'tay', label: 'Tây (-X)' },
];

export function BotCommandPanel({
  statusKind,
  activeTask,
  defaultOwner,
  onSendCommand,
}: BotCommandPanelProps) {
  const [tab, setTab] = useState<BuilderTab>('mine');
  const [rawCommand, setRawCommand] = useState('');
  const [busy, setBusy] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [localSuccess, setLocalSuccess] = useState<string | null>(null);

  // Quick builder: Đào khối
  const [blockId, setBlockId] = useState('oak_log');
  const [mineCount, setMineCount] = useState('32');
  const [requesterName, setRequesterName] = useState('');

  // Quick builder: Di chuyển
  const [dirDistance, setDirDistance] = useState('30');
  const [targetPlayer, setTargetPlayer] = useState('');
  const [coordX, setCoordX] = useState('');
  const [coordY, setCoordY] = useState('');
  const [coordZ, setCoordZ] = useState('');

  // Giao cho người khác khi người yêu cầu thoát server
  const [altReceiver, setAltReceiver] = useState('');

  // Quick builder: PvP Quản trị viên
  const [pvpTarget, setPvpTarget] = useState('');

  const botReady = statusKind === 'running';
  const effectiveDefaultOwner = defaultOwner.split(/[,\s]+/).filter(Boolean)[0] || '';

  const dispatch = async (cmd: string, explicitSender?: string) => {
    const trimmed = cmd.trim();
    if (!trimmed) {
      setLocalError('Vui lòng nhập lệnh trước khi gửi.');
      return;
    }
    setBusy(true);
    setLocalError(null);
    setLocalSuccess(null);
    try {
      await onSendCommand(trimmed, explicitSender || effectiveDefaultOwner || undefined);
      setLocalSuccess(`Đã gửi: ${trimmed}`);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Không thể gửi lệnh tới bot.');
    } finally {
      setBusy(false);
    }
  };

  const handleRawSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!rawCommand.trim()) return;
    void dispatch(rawCommand).then(() => {
      setRawCommand('');
    });
  };

  const handleMineSubmit = (e: FormEvent) => {
    e.preventDefault();
    const cleanedBlock = blockId
      .trim()
      .toLowerCase()
      .replace(/^minecraft:/, '');
    if (!/^[a-z0-9_]{1,48}$/.test(cleanedBlock)) {
      setLocalError('Tên block phải dùng chữ thường và dấu gạch dưới, ví dụ: oak_log, stone, coal_ore.');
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
            Lệnh tường minh gửi kín từ web (không lộ tin nhắn chat) hoặc gõ trực tiếp trong chat Minecraft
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
            PvP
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
                        : activeTask.type === 'hold' || activeTask.type === 'tpa_wait' || activeTask.state === 'delivering_tpa'
                          ? 'text-[#3fd8ee]'
                          : 'text-[#27d884]'
                  }`}
                >
                  {activeTask.waitingOffline
                    ? 'Đang giữ đồ chờ người yêu cầu quay lại'
                    : activeTask.type === 'pvp'
                      ? 'Đang chiến đấu PvP theo lệnh quản trị viên'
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
          disabled={!botReady || busy}
          placeholder="Nhập lệnh nhanh: !tpa TenBan  |  !dao oak_log 32  |  !di bac 40  |  !den TenBan  |  !ve"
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
        ) : null}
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
              <label
                htmlFor="cmd-mine-count"
                className="mb-1 block text-[12px] font-medium text-[#b9cbc1]"
              >
                Số lượng (bỏ trống = vô hạn)
              </label>
              <input
                id="cmd-mine-count"
                type="number"
                min={1}
                max={256}
                value={mineCount}
                onChange={(e) => setMineCount(e.target.value)}
                placeholder="Tự do"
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
              <div className="flex items-center gap-2 text-[12px] text-[#9cb0a5]">
                <label htmlFor="cmd-dir-dist">Khoảng cách:</label>
                <input
                  id="cmd-dir-dist"
                  type="number"
                  min={2}
                  max={256}
                  value={dirDistance}
                  onChange={(e) => setDirDistance(e.target.value)}
                  className="min-h-[34px] w-20 rounded-md border border-[#24372d] bg-[#142019] px-2.5 py-1 font-mono tabular-nums text-[12px] text-[#e8f1ec] focus:border-[#27d884]"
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

          {/* Đi về phía người chơi hoặc gửi /tpa */}
          <form onSubmit={handleComeSubmit} className="flex flex-col gap-2 sm:flex-row sm:items-end">
            <div className="flex-1">
              <label
                htmlFor="cmd-come-player"
                className="mb-1 inline-flex items-center gap-1.5 text-[12px] font-medium text-[#b9cbc1]"
              >
                <UserRound className="h-3.5 w-3.5 text-[#3fd8ee]" aria-hidden="true" />
                Đi về phía người chơi hoặc xin /tpa sang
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
            <div className="flex shrink-0 items-center gap-2">
              <button
                type="submit"
                disabled={!botReady || busy}
                className="min-h-[42px] cursor-pointer whitespace-nowrap rounded-lg border border-[#24372d] bg-[#142019] px-3.5 py-2 text-[13px] font-medium text-[#e8f1ec] transition-colors hover:border-[#27d884] hover:text-[#27d884] disabled:cursor-not-allowed disabled:opacity-45"
              >
                Đi tới (!den)
              </button>
              <button
                type="button"
                disabled={!botReady || busy}
                onClick={() => {
                  const who = targetPlayer.trim() || effectiveDefaultOwner;
                  void dispatch(who ? `!tpa ${who}` : '!tpa', who || undefined);
                }}
                className="min-h-[42px] cursor-pointer whitespace-nowrap rounded-lg border border-[#3fd8ee]/50 bg-[#102428] px-3.5 py-2 text-[13px] font-semibold text-[#3fd8ee] transition-colors hover:border-[#3fd8ee] disabled:cursor-not-allowed disabled:opacity-45"
              >
                Xin /tpa (!tpa)
              </button>
              <button
                type="button"
                disabled={!botReady || busy}
                onClick={() => {
                  const who = targetPlayer.trim() || effectiveDefaultOwner;
                  void dispatch(who ? `!vutdo ${who}` : '!vutdo', who || undefined);
                }}
                className="min-h-[42px] cursor-pointer whitespace-nowrap rounded-lg border border-[#e3b341]/50 bg-[#211b0d] px-3.5 py-2 text-[13px] font-semibold text-[#e3b341] transition-colors hover:border-[#e3b341] disabled:cursor-not-allowed disabled:opacity-45"
              >
                Vứt đồ dư (!vutdo)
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
                  Khi bật, bất kỳ ai tấn công bot đều bị đánh trả (kể cả quản trị viên đang Sinh tồn; tự bỏ qua nếu đối phương ở chế độ Sáng tạo).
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

          <p className="text-[12px] leading-relaxed text-[#8ca397]">
            Bot tự tận dụng trang bị có trong túi: Hit-Crystal (chém hất tung + Obsidian/End Crystal che chân, khóa nhảy lúc nổ), Anchor PvP (Mỏ neo hồi sinh + Đá phát sáng tự đặt khối che chân), đập Chùy (Mace) khi rơi trúng mục tiêu dưới chân, bay Elytra + pháo hoa, lướt Đinh ba Riptide, ném Đinh ba Loyalty, rìu phá khiên, tự đổi Totem và đáp đất giảm/triệt tiêu sát thương rơi (ưu tiên nước, tuyết bột, slime, mạng nhện, wind charge trước rơm).
          </p>
        </div>
      ) : null}

      {tab === 'help' ? (
        <div className="mt-4 border-t border-[#1e2e26] pt-4 text-[12px] leading-relaxed text-[#9cb0a5]">
          <p className="mb-2.5 text-[#b9cbc1]">
            Gõ các lệnh dưới đây trực tiếp vào chat Minecraft (bắt buộc có dấu <span className="font-mono text-[#e8f1ec]">!</span> đầu dòng) hoặc gửi kín ở ô trên. Bot thực thi lặng lẽ không spam chat công cộng:
          </p>
          <div className="space-y-1.5 font-mono">
            <div className="flex flex-wrap justify-between gap-2 border-b border-[#1a2821] py-1">
              <span className="text-[#27d884]">!help / !trogiup</span>
              <span className="font-sans text-[#9cb0a5]">Tự động gửi kín danh sách đầy đủ tất cả lệnh đang hỗ trợ qua /msg</span>
            </div>
            <div className="flex flex-wrap justify-between gap-2 border-b border-[#1a2821] py-1">
              <span className="text-[#e3b341]">!vutdo [tên] / !drop</span>
              <span className="font-sans text-[#9cb0a5]">Giữ lại giáp/vũ khí/cúp/đồ ăn & tới vứt hết đồ dư vào bạn (xa &ge;100 block tự /tpa)</span>
            </div>
            <div className="flex flex-wrap justify-between gap-2 border-b border-[#1a2821] py-1">
              <span className="text-[#27d884]">!di bac 30</span>
              <span className="font-sans text-[#9cb0a5]">Đi 30 block về hướng Bắc (bac/nam/dong/tay)</span>
            </div>
            <div className="flex flex-wrap justify-between gap-2 border-b border-[#1a2821] py-1">
              <span className="text-[#3fd8ee]">!tpa [tên]</span>
              <span className="font-sans text-[#9cb0a5]">Bot gửi /tpa sang bạn và đứng yên chờ bạn gõ /tpaccept</span>
            </div>
            <div className="flex flex-wrap justify-between gap-2 border-b border-[#1a2821] py-1">
              <span className="text-[#3fd8ee]">!tpaccept / !tpdeny / !huytpa</span>
              <span className="font-sans text-[#9cb0a5]">Cho bot đồng ý, từ chối hoặc hủy yêu cầu dịch chuyển</span>
            </div>
            <div className="flex flex-wrap justify-between gap-2 border-b border-[#1a2821] py-1">
              <span className="text-[#27d884]">!den [tên]</span>
              <span className="font-sans text-[#9cb0a5]">Đi về phía bạn (nếu ở quá xa sẽ tự gửi /tpa sang luôn)</span>
            </div>
            <div className="flex flex-wrap justify-between gap-2 border-b border-[#1a2821] py-1">
              <span className="text-[#27d884]">!goto 120 64 -45</span>
              <span className="font-sans text-[#9cb0a5]">Đi tới tọa độ X [Y] Z chính xác</span>
            </div>
            <div className="flex flex-wrap justify-between gap-2 border-b border-[#1a2821] py-1">
              <span className="text-[#27d884]">!dao oak_log 32</span>
              <span className="font-sans text-[#9cb0a5]">Đào đủ 32 khối rồi tự về giao (ở xa sẽ tự xin /tpa để giao)</span>
            </div>
            <div className="flex flex-wrap justify-between gap-2 border-b border-[#1a2821] py-1">
              <span className="text-[#27d884]">!dao stone</span>
              <span className="font-sans text-[#9cb0a5]">Đào liên tục cho tới khi bạn gọi !ve hoặc !dung</span>
            </div>
            <div className="flex flex-wrap justify-between gap-2 border-b border-[#1a2821] py-1">
              <span className="text-[#3fd8ee]">!ve [tên]</span>
              <span className="font-sans text-[#9cb0a5]">Dừng đào ngay và mang đồ về thả trước mặt</span>
            </div>
            <div className="flex flex-wrap justify-between gap-2 border-b border-[#1a2821] py-1">
              <span className="text-[#f0706b]">!pvp [on | off]</span>
              <span className="font-sans text-[#9cb0a5]">Chỉ quản trị viên: bật/tắt phản công khi bị đánh (bỏ qua người ở Sáng tạo)</span>
            </div>
            <div className="flex flex-wrap justify-between gap-2 border-b border-[#1a2821] py-1">
              <span className="text-[#f0706b]">!danh &lt;tên&gt;</span>
              <span className="font-sans text-[#9cb0a5]">Chỉ quản trị viên: khóa mục tiêu tấn công toàn lực một người chơi</span>
            </div>
            <div className="flex flex-wrap justify-between gap-2 border-b border-[#1a2821] py-1">
              <span className="text-[#f0706b]">!stop / !dung</span>
              <span className="font-sans text-[#9cb0a5]">Dừng đi / dừng PvP và đứng yên tại chỗ (tự nhặt đồ & mặc giáp)</span>
            </div>
            <div className="flex flex-wrap justify-between gap-2 py-1">
              <span className="text-[#27d884]">!tiep / !resume</span>
              <span className="font-sans text-[#9cb0a5]">Tắt đứng yên để bot tiếp tục đi lại bình thường</span>
            </div>
          </div>
          <p className="mt-2.5 text-[#8ca397]">
            Nếu người lạ gửi /tpahere hay /tpa, bot sẽ tự từ chối để tránh bẫy. Chỉ chủ bot hoặc người đang giao nhiệm vụ mới được tự động đồng ý.
          </p>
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
