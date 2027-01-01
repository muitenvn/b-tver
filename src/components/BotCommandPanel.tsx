import { useMemo, useState, type FormEvent, type ReactNode } from 'react';
import type { BotActiveTask, BotCommandResult, BotStatusKind, ModBridgeSummary } from '../types';
import { BOT_COMMAND_CATALOG, COMMAND_GROUP_LABELS } from '../data/commands';
import { SlidingTabs } from './SlidingTabs';

interface BotCommandPanelProps {
  statusKind: BotStatusKind;
  activeTask: BotActiveTask | null;
  defaultOwner: string;
  modBridge?: ModBridgeSummary | null;
  betweenSlot?: ReactNode;
  onSendCommand: (command: string, sender?: string) => Promise<BotCommandResult | void>;
  onFillCommand: (command: string) => void;
  onNotify: (message: string, type?: 'info' | 'success' | 'error') => void;
}

type BuilderTab = 'mine' | 'move' | 'pvp' | 'help';

const TAB_ITEMS = [
  { value: 'mine' as const, label: 'Đào khối' },
  { value: 'move' as const, label: 'Di chuyển' },
  { value: 'pvp' as const, label: 'PvP & Kỹ năng' },
  { value: 'help' as const, label: 'Tra lệnh & Mod' },
];

const BLOCK_CHIPS: Array<[string, string]> = [
  ['oak_log', 'Gỗ sồi'],
  ['stone', 'Đá'],
  ['cobblestone', 'Đá cuội'],
  ['coal_ore', 'Quặng than'],
  ['iron_ore', 'Quặng sắt'],
  ['diamond_ore', 'Quặng kim cương'],
  ['obsidian', 'Hắc diện thạch'],
  ['sand', 'Cát'],
];

const COUNT_CHIPS: Array<[string, string]> = [
  ['', '∞'],
  ['16', '16'],
  ['32', '32'],
  ['64', '64'],
  ['128', '128'],
];

const DIST_CHIPS = ['10', '24', '50', '100', '256'];

const PVP_STYLES: Array<[string, string]> = [
  ['full', 'Toàn diện'],
  ['sword', 'Kiếm'],
  ['crystal', 'Crystal'],
  ['bow', 'Cung'],
  ['defensive', 'Phòng thủ'],
];

const PVP_SKILLS: Array<[string, string]> = [
  ['crystal', 'Crystal'],
  ['pearl', 'Ngọc Ender'],
  ['ninja', 'Bắc cầu Ninja'],
  ['cung', 'Cung và nỏ'],
  ['mace', 'Chùy Mace'],
  ['cobweb', 'Mạng nhện'],
];

function stripVietnamese(s: string): string {
  return s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd');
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

async function copyText(text: string): Promise<boolean> {
  if (!text) return false;
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    return navigator.clipboard.writeText(text).then(() => true).catch(() => fallbackCopy(text));
  }
  return fallbackCopy(text);
}

export function BotCommandPanel({
  statusKind,
  activeTask,
  defaultOwner,
  modBridge,
  betweenSlot,
  onSendCommand,
  onFillCommand,
  onNotify,
}: BotCommandPanelProps) {
  const [tab, setTab] = useState<BuilderTab>('mine');
  const [slideDir, setSlideDir] = useState<1 | -1>(1);
  const [busy, setBusy] = useState(false);

  // Mine builder
  const [blockId, setBlockId] = useState('oak_log');
  const [mineCount, setMineCount] = useState('32');
  const [receiver, setReceiver] = useState('');
  const [reassignName, setReassignName] = useState('');

  // Move builder
  const [dist, setDist] = useState('24');
  const [playerName, setPlayerName] = useState('');
  const [gx, setGx] = useState('');
  const [gy, setGy] = useState('');
  const [gz, setGz] = useState('');

  // PvP builder
  const [pvpTarget, setPvpTarget] = useState('');
  const [pvpLocalOn, setPvpLocalOn] = useState(false);
  const [pvpStyle, setPvpStyle] = useState('full');
  const [skillFlags, setSkillFlags] = useState<Record<string, boolean>>({
    crystal: true,
    pearl: true,
    ninja: true,
    cung: true,
    mace: true,
    cobweb: true,
  });

  // Search commands
  const [searchText, setSearchText] = useState('');

  const botReady = statusKind === 'running';
  const effectiveOwner = defaultOwner
    .split(/[,\s]+/)
    .map((s) => s.trim())
    .filter(Boolean)[0] || '';

  const pvpEnabled = modBridge?.bot_state ? Boolean(modBridge.bot_state.pvpMode) : pvpLocalOn;
  const activeStyle = modBridge?.bot_state?.pvpStyle || pvpStyle;
  const effectiveSkills = modBridge?.bot_state?.pvpSkills || skillFlags;

  const modUrl =
    typeof window !== 'undefined' && window.location.protocol.startsWith('http')
      ? window.location.origin
      : 'https://ten-ung-dung.onrender.com';

  const dispatch = async (command: string, sender?: string): Promise<boolean> => {
    if (!botReady) {
      onNotify('Bot chưa chạy. Bấm “Bật bot” rồi gửi lệnh.', 'error');
      return false;
    }
    setBusy(true);
    try {
      const res = await onSendCommand(command, sender);
      if (res && res.ok) {
        onNotify(res.message || `Đã gửi ${command}`, 'success');
        return true;
      }
      if (res && !res.ok) {
        onNotify(res.error || 'Không gửi được lệnh.', 'error');
        return false;
      }
      return true;
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Lỗi gửi lệnh.', 'error');
      return false;
    } finally {
      setBusy(false);
    }
  };

  const handleMineSubmit = (e: FormEvent) => {
    e.preventDefault();
    const cleaned = blockId.trim().toLowerCase().replace(/^minecraft:/, '');
    if (!/^[a-z0-9_]{1,48}$/.test(cleaned)) {
      onNotify('Tên khối viết thường, dùng dấu _, ví dụ oak_log.', 'error');
      return;
    }
    const countClean = mineCount.trim();
    if (countClean && (!Number.isInteger(Number(countClean)) || Number(countClean) < 1 || Number(countClean) > 256)) {
      onNotify('Số lượng từ 1 đến 256, hoặc để trống.', 'error');
      return;
    }
    const recv = receiver.trim() || effectiveOwner;
    const cmd = `!dao ${cleaned}${countClean ? ` ${countClean}` : ''}${countClean && recv ? ` ${recv}` : ''}`;
    void dispatch(cmd, recv || undefined);
  };

  const handlePlayerAction = (verb: 'den' | 'hove' | 'tpa' | 'vutdo') => {
    const target = playerName.trim() || effectiveOwner;
    if (!target) {
      onNotify('Nhập tên người chơi trước.', 'error');
      return;
    }
    void dispatch(`!${verb} ${target}`, target);
  };

  const handleXyzSubmit = (e: FormEvent) => {
    e.preventDefault();
    const x = gx.trim();
    const y = gy.trim();
    const z = gz.trim();
    if (!/^-?\d+$/.test(x) || !/^-?\d+$/.test(z)) {
      onNotify('X và Z phải là số nguyên.', 'error');
      return;
    }
    if (y && (!/^-?\d+$/.test(y) || Number(y) < -64 || Number(y) > 320)) {
      onNotify('Y phải từ -64 đến 320, hoặc để trống.', 'error');
      return;
    }
    void dispatch(y ? `!goto ${x} ${y} ${z}` : `!goto ${x} ${z}`);
  };

  const handleAttackSubmit = (e: FormEvent) => {
    e.preventDefault();
    const target = pvpTarget.trim();
    if (!/^\.?[A-Za-z0-9_]{3,16}$/.test(target)) {
      onNotify('Tên mục tiêu dài 3–16 ký tự, không dấu.', 'error');
      return;
    }
    void dispatch(`!danh ${target}`);
  };

  const filteredCommands = useMemo(() => {
    const q = stripVietnamese(searchText.trim());
    if (!q) return BOT_COMMAND_CATALOG;
    return BOT_COMMAND_CATALOG.filter((cmd) =>
      stripVietnamese(`${cmd.s} ${cmd.d} ${cmd.a.join(' ')} ${COMMAND_GROUP_LABELS[cmd.c]}`).includes(q)
    );
  }, [searchText]);

  const handleTabChange = (nextTab: BuilderTab, direction: 1 | -1) => {
    setSlideDir(direction);
    setTab(nextTab);
  };

  // Trạng thái thẻ nhiệm vụ
  const taskMeta = (() => {
    if (!botReady) {
      return {
        dotColor: 'bg-[#93ac9f]',
        title: statusKind === 'initializing' ? 'Đang vào máy chủ' : 'Bot đang tắt',
        subtitle:
          statusKind === 'initializing'
            ? 'Nhiệm vụ sẽ hiện khi bot vào game.'
            : 'Bấm “Bật bot” để bắt đầu.',
        progress: null as number | null,
      };
    }
    if (!activeTask) {
      return {
        dotColor: 'bg-[#93ac9f]',
        title: 'Đang chờ lệnh',
        subtitle: 'Chưa có nhiệm vụ.',
        progress: null,
      };
    }
    if (activeTask.type === 'mine') {
      const progress =
        activeTask.targetCount && activeTask.targetCount > 0
          ? Math.min(1, activeTask.collected / activeTask.targetCount)
          : null;
      return {
        dotColor: activeTask.waitingOffline ? 'bg-[#f4c66a]' : 'bg-[#8fe388]',
        title: activeTask.waitingOffline
          ? 'Đang giữ đồ chờ người nhận'
          : activeTask.summary || `Đang đào ${activeTask.blockName || 'khối'}`,
        subtitle: activeTask.waitingOffline
          ? `${activeTask.collected} ${activeTask.blockName || ''}. ${activeTask.requester || 'Người nhận'} chưa online.`
          : `Đã lấy ${activeTask.collected}${activeTask.targetCount ? ` / ${activeTask.targetCount}` : ''}${activeTask.requester ? `, giao cho ${activeTask.requester}` : ''}`,
        progress,
      };
    }
    if (activeTask.type === 'hold') {
      return {
        dotColor: 'bg-[#f4c66a]',
        title: 'Đang đứng yên',
        subtitle: 'Sẵn sàng nhận đồ tại chỗ.',
        progress: null,
      };
    }
    if (activeTask.type === 'pvp') {
      return {
        dotColor: 'bg-[#ff8f88]',
        title: activeTask.summary || 'Đang chiến đấu PvP',
        subtitle: 'Theo lệnh của chủ bot.',
        progress: null,
      };
    }
    return {
      dotColor: 'bg-[#8fe388]',
      title: activeTask.summary || 'Đang thực hiện nhiệm vụ',
      subtitle: activeTask.requester ? `Liên quan tới ${activeTask.requester}.` : '',
      progress: null,
    };
  })();

  const modConnectedCount = modBridge?.active_mods?.length ?? 0;

  return (
    <>
      {/* Thẻ nhiệm vụ hiện tại */}
      <section className="relative rounded-[20px] border border-[#263a30] bg-[#15201b] py-4 pr-4 pl-10">
        <span
          aria-hidden="true"
          className={`absolute top-[22px] left-[18px] h-2.5 w-2.5 rounded-full ${taskMeta.dotColor}`}
        />
        <h3 className="text-[16px] font-semibold text-[#edf6f0]">{taskMeta.title}</h3>
        {taskMeta.subtitle ? (
          <p className="mt-0.5 text-[12.5px] text-[#93ac9f]">{taskMeta.subtitle}</p>
        ) : null}

        {taskMeta.progress !== null ? (
          <div className="mt-2.5 h-[7px] overflow-hidden rounded bg-[#0a100d]">
            <div
              className="h-full bg-[#8fe388] transition-[width] duration-300"
              style={{ width: `${Math.round(taskMeta.progress * 100)}%` }}
            />
          </div>
        ) : null}

        {botReady ? (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            {!activeTask ? (
              <button
                type="button"
                disabled={busy}
                onClick={() => void dispatch('!stop')}
                className="min-h-[38px] cursor-pointer rounded-[11px] bg-[#1f2e27] px-3.5 text-[13px] font-medium text-[#edf6f0] transition-colors hover:border-[#8fe388] disabled:opacity-40"
              >
                Đứng yên
              </button>
            ) : activeTask.type === 'hold' ? (
              <button
                type="button"
                disabled={busy}
                onClick={() => void dispatch('!tiep')}
                className="min-h-[38px] cursor-pointer rounded-[11px] bg-[#8fe388] px-3.5 text-[13px] font-semibold text-[#08200f] transition-colors hover:bg-[#9eea97] disabled:opacity-40"
              >
                Đi tiếp
              </button>
            ) : activeTask.type === 'mine' && activeTask.waitingOffline ? (
              <>
                <input
                  type="text"
                  maxLength={16}
                  value={reassignName}
                  onChange={(e) => setReassignName(e.target.value)}
                  placeholder="Giao cho người khác"
                  aria-label="Người nhận khác"
                  className="min-h-[38px] min-w-[140px] flex-1 rounded-[11px] border border-[#263a30] bg-[#0a100d] px-3 text-[13px] text-[#edf6f0] placeholder-[#77837e] focus:border-[#8fe388]"
                />
                <button
                  type="button"
                  disabled={busy || !reassignName.trim()}
                  onClick={() => {
                    void dispatch(`!ve ${reassignName.trim()}`, reassignName.trim());
                    setReassignName('');
                  }}
                  className="min-h-[38px] cursor-pointer rounded-[11px] bg-[#8fe388] px-3.5 text-[13px] font-semibold text-[#08200f] disabled:opacity-40"
                >
                  Giao
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void dispatch('!dung')}
                  className="min-h-[38px] cursor-pointer rounded-[11px] bg-[#1f2e27] px-3.5 text-[13px] font-medium text-[#ff8f88] disabled:opacity-40"
                >
                  Hủy lệnh
                </button>
              </>
            ) : activeTask.type === 'mine' ? (
              <>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void dispatch('!ve', activeTask.requester || undefined)}
                  className="min-h-[38px] cursor-pointer rounded-[11px] bg-[#8fe388] px-3.5 text-[13px] font-semibold text-[#08200f] disabled:opacity-40"
                >
                  Về giao hàng
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void dispatch('!dung')}
                  className="min-h-[38px] cursor-pointer rounded-[11px] bg-[#1f2e27] px-3.5 text-[13px] font-medium text-[#ff8f88] disabled:opacity-40"
                >
                  Hủy lệnh
                </button>
              </>
            ) : (
              <button
                type="button"
                disabled={busy}
                onClick={() => void dispatch(activeTask.type === 'pvp' ? '!stop' : '!dung')}
                className="min-h-[38px] cursor-pointer rounded-[11px] bg-[#1f2e27] px-3.5 text-[13px] font-medium text-[#ff8f88] disabled:opacity-40"
              >
                {activeTask.type === 'pvp' ? 'Dừng đánh' : 'Hủy lệnh'}
              </button>
            )}
          </div>
        ) : null}
      </section>

      {betweenSlot}

      {/* Khối 4 tab ra lệnh */}
      <section
        id="commands"
        className="overflow-hidden rounded-[20px] border border-[#263a30] bg-[#15201b] p-3.5 sm:p-[18px]"
      >
        <SlidingTabs
          items={TAB_ITEMS}
          value={tab}
          onChange={handleTabChange}
          ariaLabel="Nhóm lệnh điều khiển"
          size="md"
        />

        <div
          key={tab}
          className={slideDir > 0 ? 'tc-slide-right pt-3.5' : 'tc-slide-left pt-3.5'}
        >
          {tab === 'mine' ? (
            <form onSubmit={handleMineSubmit}>
              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-[1.6fr_1fr_1.4fr]">
                <div className="col-span-2 sm:col-span-1">
                  <label htmlFor="tc-block" className="mb-1 block text-[12.5px] font-medium text-[#edf6f0]">
                    Tên khối
                  </label>
                  <input
                    id="tc-block"
                    type="text"
                    value={blockId}
                    onChange={(e) => setBlockId(e.target.value)}
                    className="min-h-[44px] w-full rounded-[12px] border border-[#263a30] bg-[#0a100d] px-3 font-mono text-[13.5px] text-[#edf6f0] focus:border-[#8fe388]"
                  />
                </div>
                <div>
                  <label htmlFor="tc-count" className="mb-1 block text-[12.5px] font-medium text-[#edf6f0]">
                    Số lượng (1–256)
                  </label>
                  <input
                    id="tc-count"
                    type="number"
                    min={1}
                    max={256}
                    value={mineCount}
                    onChange={(e) => setMineCount(e.target.value)}
                    placeholder="∞ đến khi dừng"
                    className="min-h-[44px] w-full rounded-[12px] border border-[#263a30] bg-[#0a100d] px-3 font-mono tabular-nums text-[13.5px] text-[#edf6f0] placeholder-[#77837e] focus:border-[#8fe388]"
                  />
                </div>
                <div>
                  <label htmlFor="tc-receiver" className="mb-1 block text-[12.5px] font-medium text-[#edf6f0]">
                    Người nhận
                  </label>
                  <input
                    id="tc-receiver"
                    type="text"
                    maxLength={16}
                    value={receiver}
                    onChange={(e) => setReceiver(e.target.value)}
                    placeholder={effectiveOwner || 'Người gần nhất'}
                    className="min-h-[44px] w-full rounded-[12px] border border-[#263a30] bg-[#0a100d] px-3 text-[13.5px] text-[#edf6f0] placeholder-[#77837e] focus:border-[#8fe388]"
                  />
                </div>
              </div>

              <div className="mt-2.5 flex flex-wrap gap-1.5">
                {BLOCK_CHIPS.map(([id, label]) => {
                  const active = blockId.trim().toLowerCase() === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setBlockId(id)}
                      className={`min-h-[34px] cursor-pointer rounded-full border px-3 text-[12.5px] font-medium transition-colors ${
                        active
                          ? 'border-[#8fe388] bg-[#1f3a29] text-[#8fe388]'
                          : 'border-[#263a30] bg-transparent text-[#edf6f0] hover:border-[#8fe388]/60'
                      }`}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>

              <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label="Chọn nhanh số lượng">
                {COUNT_CHIPS.map(([val, label]) => {
                  const active = mineCount.trim() === val;
                  return (
                    <button
                      key={label}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setMineCount(val)}
                      className={`min-h-[34px] min-w-[52px] cursor-pointer rounded-full border px-3 font-mono text-[12.5px] font-medium tabular-nums transition-colors ${
                        active
                          ? 'border-[#8fe388] bg-[#1f3a29] text-[#8fe388]'
                          : 'border-[#263a30] bg-transparent text-[#edf6f0] hover:border-[#8fe388]/60'
                      }`}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>

              <div className="mt-3.5 flex flex-wrap gap-2">
                <button
                  type="submit"
                  disabled={!botReady || busy}
                  className="min-h-[42px] cursor-pointer rounded-[11px] bg-[#8fe388] px-4 text-[13.5px] font-semibold text-[#08200f] transition-colors hover:bg-[#9eea97] disabled:cursor-not-allowed disabled:opacity-40"
                >
                  Tìm và đào
                </button>
                <button
                  type="button"
                  disabled={!botReady || busy}
                  onClick={() => void dispatch('!ve', receiver.trim() || undefined)}
                  className="min-h-[42px] cursor-pointer rounded-[11px] border border-transparent bg-[#1f2e27] px-4 text-[13.5px] font-medium text-[#edf6f0] transition-colors hover:border-[#8fe388] disabled:cursor-not-allowed disabled:opacity-40"
                >
                  Dừng đào, về giao hàng
                </button>
              </div>
            </form>
          ) : null}

          {tab === 'move' ? (
            <div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-[14px] font-semibold text-[#edf6f0]">Đi theo hướng</h3>
                <div className="flex flex-wrap gap-1.5">
                  {DIST_CHIPS.map((d) => {
                    const active = dist === d;
                    return (
                      <button
                        key={d}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setDist(d)}
                        className={`min-h-[32px] cursor-pointer rounded-full border px-2.5 font-mono text-[12px] font-medium tabular-nums transition-colors ${
                          active
                            ? 'border-[#8fe388] bg-[#1f3a29] text-[#8fe388]'
                            : 'border-[#263a30] bg-transparent text-[#edf6f0] hover:border-[#8fe388]/60'
                        }`}
                      >
                        {d}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="mt-3 grid grid-cols-3 justify-center gap-1.5 [grid-template-rows:repeat(3,48px)] sm:mx-auto sm:w-[290px]">
                <button
                  type="button"
                  disabled={!botReady || busy}
                  onClick={() => void dispatch(`!di bac ${dist}`)}
                  className="col-start-2 row-start-1 cursor-pointer rounded-[12px] border border-transparent bg-[#1f2e27] text-[13px] font-medium leading-tight text-[#edf6f0] transition-colors hover:border-[#8fe388] disabled:opacity-40"
                >
                  Bắc
                  <span className="block text-[11px] text-[#93ac9f]">−Z</span>
                </button>
                <button
                  type="button"
                  disabled={!botReady || busy}
                  onClick={() => void dispatch(`!di tay ${dist}`)}
                  className="col-start-1 row-start-2 cursor-pointer rounded-[12px] border border-transparent bg-[#1f2e27] text-[13px] font-medium leading-tight text-[#edf6f0] transition-colors hover:border-[#8fe388] disabled:opacity-40"
                >
                  Tây
                  <span className="block text-[11px] text-[#93ac9f]">−X</span>
                </button>
                <div className="col-start-2 row-start-2 flex items-center justify-center font-mono text-[12px] text-[#93ac9f]">
                  {dist} khối
                </div>
                <button
                  type="button"
                  disabled={!botReady || busy}
                  onClick={() => void dispatch(`!di dong ${dist}`)}
                  className="col-start-3 row-start-2 cursor-pointer rounded-[12px] border border-transparent bg-[#1f2e27] text-[13px] font-medium leading-tight text-[#edf6f0] transition-colors hover:border-[#8fe388] disabled:opacity-40"
                >
                  Đông
                  <span className="block text-[11px] text-[#93ac9f]">+X</span>
                </button>
                <button
                  type="button"
                  disabled={!botReady || busy}
                  onClick={() => void dispatch(`!di nam ${dist}`)}
                  className="col-start-2 row-start-3 cursor-pointer rounded-[12px] border border-transparent bg-[#1f2e27] text-[13px] font-medium leading-tight text-[#edf6f0] transition-colors hover:border-[#8fe388] disabled:opacity-40"
                >
                  Nam
                  <span className="block text-[11px] text-[#93ac9f]">+Z</span>
                </button>
              </div>

              <hr className="my-4 border-t border-[#263a30]" />

              <label htmlFor="tc-player" className="mb-1.5 block text-[12.5px] font-medium text-[#edf6f0]">
                Người chơi
              </label>
              <div className="flex flex-wrap gap-2">
                <input
                  id="tc-player"
                  type="text"
                  maxLength={16}
                  value={playerName}
                  onChange={(e) => setPlayerName(e.target.value)}
                  placeholder={effectiveOwner || 'Tên trong server'}
                  className="min-h-[42px] min-w-[160px] flex-1 rounded-[12px] border border-[#263a30] bg-[#0a100d] px-3 text-[13.5px] text-[#edf6f0] placeholder-[#77837e] focus:border-[#8fe388]"
                />
                <button
                  type="button"
                  disabled={!botReady || busy}
                  onClick={() => handlePlayerAction('den')}
                  className="min-h-[42px] cursor-pointer rounded-[11px] bg-[#8fe388] px-3.5 text-[13px] font-semibold text-[#08200f] disabled:opacity-40"
                >
                  Đi tới
                </button>
                <button
                  type="button"
                  disabled={!botReady || busy}
                  onClick={() => handlePlayerAction('hove')}
                  className="min-h-[42px] cursor-pointer rounded-[11px] bg-[#1f2e27] px-3.5 text-[13px] font-medium text-[#edf6f0] disabled:opacity-40"
                >
                  Hộ vệ
                </button>
                <button
                  type="button"
                  disabled={!botReady || busy}
                  onClick={() => handlePlayerAction('tpa')}
                  className="min-h-[42px] cursor-pointer rounded-[11px] bg-[#1f2e27] px-3.5 text-[13px] font-medium text-[#edf6f0] disabled:opacity-40"
                >
                  Gửi TPA
                </button>
              </div>

              <details className="mt-2">
                <summary className="min-h-[38px] cursor-pointer select-none py-2 text-[13px] font-medium text-[#8fe388]">
                  Thao tác TPA và đồ dư
                </summary>
                <div className="flex flex-wrap gap-2 pt-1">
                  <button
                    type="button"
                    disabled={!botReady || busy}
                    onClick={() => void dispatch('!tpaccept')}
                    className="min-h-[36px] cursor-pointer rounded-[11px] bg-[#1f2e27] px-3 text-[12.5px] font-medium text-[#edf6f0] disabled:opacity-40"
                  >
                    Nhận TPA
                  </button>
                  <button
                    type="button"
                    disabled={!botReady || busy}
                    onClick={() => void dispatch('!tpdeny')}
                    className="min-h-[36px] cursor-pointer rounded-[11px] bg-[#1f2e27] px-3 text-[12.5px] font-medium text-[#edf6f0] disabled:opacity-40"
                  >
                    Từ chối TPA
                  </button>
                  <button
                    type="button"
                    disabled={!botReady || busy}
                    onClick={() => void dispatch('!tpcancel')}
                    className="min-h-[36px] cursor-pointer rounded-[11px] bg-[#1f2e27] px-3 text-[12.5px] font-medium text-[#edf6f0] disabled:opacity-40"
                  >
                    Hủy TPA
                  </button>
                  <button
                    type="button"
                    disabled={!botReady || busy}
                    onClick={() => handlePlayerAction('vutdo')}
                    className="min-h-[36px] cursor-pointer rounded-[11px] bg-[#1f2e27] px-3 text-[12.5px] font-medium text-[#edf6f0] disabled:opacity-40"
                  >
                    Vứt đồ dư cho người này
                  </button>
                </div>
              </details>

              <hr className="my-4 border-t border-[#263a30]" />

              <h3 className="mb-2 text-[14px] font-semibold text-[#edf6f0]">Đi tới tọa độ</h3>
              <form
                onSubmit={handleXyzSubmit}
                className="grid grid-cols-3 items-end gap-2 sm:grid-cols-[1fr_1fr_1fr_auto]"
              >
                <div>
                  <label htmlFor="tc-cx" className="mb-1 block text-[12px] font-medium text-[#edf6f0]">
                    X
                  </label>
                  <input
                    id="tc-cx"
                    type="text"
                    inputMode="numeric"
                    value={gx}
                    onChange={(e) => setGx(e.target.value)}
                    placeholder="120"
                    className="min-h-[42px] w-full rounded-[12px] border border-[#263a30] bg-[#0a100d] px-3 font-mono text-[13.5px] text-[#edf6f0] placeholder-[#77837e] focus:border-[#8fe388]"
                  />
                </div>
                <div>
                  <label htmlFor="tc-cy" className="mb-1 block text-[12px] font-medium text-[#edf6f0]">
                    Y (bỏ trống được)
                  </label>
                  <input
                    id="tc-cy"
                    type="text"
                    inputMode="numeric"
                    value={gy}
                    onChange={(e) => setGy(e.target.value)}
                    placeholder="64"
                    className="min-h-[42px] w-full rounded-[12px] border border-[#263a30] bg-[#0a100d] px-3 font-mono text-[13.5px] text-[#edf6f0] placeholder-[#77837e] focus:border-[#8fe388]"
                  />
                </div>
                <div>
                  <label htmlFor="tc-cz" className="mb-1 block text-[12px] font-medium text-[#edf6f0]">
                    Z
                  </label>
                  <input
                    id="tc-cz"
                    type="text"
                    inputMode="numeric"
                    value={gz}
                    onChange={(e) => setGz(e.target.value)}
                    placeholder="-45"
                    className="min-h-[42px] w-full rounded-[12px] border border-[#263a30] bg-[#0a100d] px-3 font-mono text-[13.5px] text-[#edf6f0] placeholder-[#77837e] focus:border-[#8fe388]"
                  />
                </div>
                <button
                  type="submit"
                  disabled={!botReady || busy}
                  className="col-span-3 min-h-[42px] cursor-pointer rounded-[11px] bg-[#8fe388] px-4 text-[13.5px] font-semibold text-[#08200f] sm:col-span-1 disabled:opacity-40"
                >
                  Đi tới
                </button>
              </form>
            </div>
          ) : null}

          {tab === 'pvp' ? (
            <div>
              <button
                type="button"
                role="switch"
                aria-checked={pvpEnabled}
                disabled={!botReady || busy}
                onClick={async () => {
                  const next = !pvpEnabled;
                  const ok = await dispatch(next ? '!pvp on' : '!pvp off');
                  if (ok) setPvpLocalOn(next);
                }}
                className="flex w-full cursor-pointer items-start justify-between gap-3 py-2 text-left disabled:cursor-not-allowed disabled:opacity-45"
              >
                <span>
                  <strong className="block text-[14px] font-semibold text-[#edf6f0]">
                    Đánh trả khi bị người chơi tấn công
                  </strong>
                  <span className="text-[12.5px] text-[#93ac9f]">
                    Crystal, neo hồi sinh và ngọc Ender chỉ dùng với người chơi, không dùng với quái.
                  </span>
                </span>
                <span
                  aria-hidden="true"
                  className={`relative mt-0.5 h-[26px] w-[46px] shrink-0 rounded-[8px] transition-colors ${
                    pvpEnabled ? 'bg-[#8fe388]' : 'bg-[#56605c]'
                  }`}
                >
                  <span
                    className={`absolute top-[3px] h-[20px] w-[20px] rounded-[6px] transition-[left] duration-150 ${
                      pvpEnabled ? 'left-[23px] bg-[#08200f]' : 'left-[3px] bg-white'
                    }`}
                  />
                </span>
              </button>

              <form onSubmit={handleAttackSubmit} className="mt-2">
                <label htmlFor="tc-target" className="mb-1 block text-[12.5px] font-medium text-[#edf6f0]">
                  Tấn công một người chơi
                </label>
                <div className="flex flex-wrap gap-2">
                  <input
                    id="tc-target"
                    type="text"
                    maxLength={16}
                    value={pvpTarget}
                    onChange={(e) => setPvpTarget(e.target.value)}
                    placeholder="Tên mục tiêu"
                    className="min-h-[42px] min-w-[160px] flex-1 rounded-[12px] border border-[#263a30] bg-[#0a100d] px-3 text-[13.5px] text-[#edf6f0] placeholder-[#77837e] focus:border-[#8fe388]"
                  />
                  <button
                    type="submit"
                    disabled={!botReady || busy}
                    className="min-h-[42px] cursor-pointer rounded-[11px] bg-[#1f2e27] px-4 text-[13px] font-semibold text-[#ff8f88] transition-colors hover:border-[#ff8f88] disabled:opacity-40"
                  >
                    Tấn công
                  </button>
                  <button
                    type="button"
                    disabled={!botReady || busy}
                    onClick={() => void dispatch('!stop')}
                    className="min-h-[42px] cursor-pointer rounded-[11px] bg-[#1f2e27] px-4 text-[13px] font-medium text-[#edf6f0] disabled:opacity-40"
                  >
                    Dừng đánh
                  </button>
                </div>
              </form>

              <hr className="my-4 border-t border-[#263a30]" />

              <h3 className="text-[14px] font-semibold text-[#edf6f0]">Kiểu đánh</h3>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {PVP_STYLES.map(([key, label]) => {
                  const active = activeStyle === key;
                  return (
                    <button
                      key={key}
                      type="button"
                      aria-pressed={active}
                      disabled={!botReady || busy}
                      onClick={async () => {
                        const ok = await dispatch(`!kieupvp ${key}`);
                        if (ok) setPvpStyle(key);
                      }}
                      className={`min-h-[34px] cursor-pointer rounded-full border px-3 text-[12.5px] font-medium transition-colors disabled:opacity-40 ${
                        active
                          ? 'border-[#8fe388] bg-[#1f3a29] text-[#8fe388]'
                          : 'border-[#263a30] bg-transparent text-[#edf6f0] hover:border-[#8fe388]/60'
                      }`}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>

              <h3 className="mt-4 text-[14px] font-semibold text-[#edf6f0]">Kỹ năng</h3>
              <div className="mt-1 grid grid-cols-1 gap-x-6 sm:grid-cols-2">
                {PVP_SKILLS.map(([key, label]) => {
                  const enabled = Boolean(effectiveSkills[key]);
                  return (
                    <button
                      key={key}
                      type="button"
                      role="switch"
                      aria-checked={enabled}
                      disabled={!botReady || busy}
                      onClick={async () => {
                        const next = !enabled;
                        const ok = await dispatch(`!caidat ${key} ${next ? 'on' : 'off'}`);
                        if (ok) setSkillFlags((prev) => ({ ...prev, [key]: next }));
                      }}
                      className="flex cursor-pointer items-center justify-between gap-3 py-2 text-left disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      <span className="text-[13.5px] text-[#edf6f0]">{label}</span>
                      <span
                        aria-hidden="true"
                        className={`relative h-[26px] w-[46px] shrink-0 rounded-[8px] transition-colors ${
                          enabled ? 'bg-[#8fe388]' : 'bg-[#56605c]'
                        }`}
                      >
                        <span
                          className={`absolute top-[3px] h-[20px] w-[20px] rounded-[6px] transition-[left] duration-150 ${
                            enabled ? 'left-[23px] bg-[#08200f]' : 'left-[3px] bg-white'
                          }`}
                        />
                      </span>
                    </button>
                  );
                })}
              </div>

              <hr className="my-4 border-t border-[#263a30]" />

              <h3 className="text-[14px] font-semibold text-[#edf6f0]">Thao tác nhanh</h3>
              <div className="mt-2 flex flex-wrap gap-2">
                {[
                  ['!trangthai', 'Trạng thái'],
                  ['!tui', 'Xem túi đồ'],
                  ['!an', 'Ăn ngay'],
                  ['!macdo', 'Mặc đồ tốt nhất'],
                  ['!ping', 'Đo độ trễ'],
                ].map(([cmd, label]) => (
                  <button
                    key={cmd}
                    type="button"
                    disabled={!botReady || busy}
                    onClick={() => void dispatch(cmd)}
                    className="min-h-[38px] cursor-pointer rounded-[11px] bg-[#1f2e27] px-3.5 text-[13px] font-medium text-[#edf6f0] transition-colors hover:border-[#8fe388] disabled:opacity-40"
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          {tab === 'help' ? (
            <div>
              <label htmlFor="tc-find" className="mb-1.5 block text-[12.5px] font-medium text-[#edf6f0]">
                Tìm lệnh (gõ trong chat game hoặc thanh lệnh ở trên)
              </label>
              <input
                id="tc-find"
                type="text"
                value={searchText}
                onChange={(e) => setSearchText(e.target.value)}
                placeholder="Ví dụ: rương, câu cá, tpa"
                className="min-h-[42px] w-full rounded-[12px] border border-[#263a30] bg-[#0a100d] px-3 text-[13.5px] text-[#edf6f0] placeholder-[#77837e] focus:border-[#8fe388]"
              />

              <div className="tc-scroll mt-2.5 max-h-[340px] space-y-1.5 overflow-auto pr-0.5">
                {filteredCommands.length === 0 ? (
                  <p className="rounded-[12px] bg-[#0a100d] p-3 text-[12.5px] text-[#93ac9f]">
                    Không có lệnh khớp. Thử từ ngắn hơn.
                  </p>
                ) : (
                  filteredCommands.map((cmd) => (
                    <button
                      key={cmd.n}
                      type="button"
                      onClick={() => {
                        if (!botReady) {
                          onNotify('Bật bot để gửi lệnh.', 'info');
                          return;
                        }
                        onFillCommand(`!${cmd.n}${cmd.s.includes(' ') ? ' ' : ''}`);
                      }}
                      className="block w-full cursor-pointer rounded-[12px] border border-[#263a30]/85 bg-[#0a100d] px-3 py-2.5 text-left transition-colors hover:border-[#8fe388]/60 hover:bg-[#111b16]"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <code className="font-mono text-[13px] text-[#8fe388]">{cmd.s}</code>
                        {cmd.o ? (
                          <span className="text-[11px] font-medium text-[#f4c66a]">Chỉ chủ bot</span>
                        ) : null}
                      </div>
                      <p className="mt-0.5 text-[12px] text-[#93ac9f]">{cmd.d}</p>
                    </button>
                  ))
                )}
              </div>

              <hr className="my-4 border-t border-[#263a30]" />

              <h3 className="text-[14px] font-semibold text-[#edf6f0]">Kết nối Mod</h3>
              <p className="mt-1 text-[12.5px] text-[#93ac9f]">
                Dán địa chỉ này vào Mod để xem máu, Totem, PvP và gửi lệnh mà không bị trễ chat. Nếu máy chủ có đặt khóa Mod, Mod cần nhập đúng khóa.
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                <input
                  type="text"
                  readOnly
                  value={modUrl}
                  aria-label="Địa chỉ kết nối Mod"
                  className="min-h-[42px] min-w-[200px] flex-1 rounded-[12px] border border-[#263a30] bg-[#0a100d] px-3 font-mono text-[12.5px] text-[#edf6f0]"
                />
                <button
                  type="button"
                  onClick={async () => {
                    const ok = await copyText(modUrl);
                    onNotify(ok ? 'Đã chép địa chỉ.' : 'Không chép được địa chỉ.', ok ? 'success' : 'error');
                  }}
                  className="min-h-[42px] cursor-pointer whitespace-nowrap rounded-[11px] bg-[#1f2e27] px-4 text-[13px] font-medium text-[#edf6f0] transition-colors hover:border-[#8fe388]"
                >
                  Chép địa chỉ
                </button>
              </div>
              <p className="mt-2 text-[12.5px] text-[#93ac9f]">
                {modConnectedCount} Mod đang nối · Khóa bảo vệ:{' '}
                {modBridge?.auth_required ? 'đang bật' : 'chưa đặt'}.
              </p>
            </div>
          ) : null}
        </div>
      </section>
    </>
  );
}
