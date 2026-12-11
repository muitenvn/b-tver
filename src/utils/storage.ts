import type { BotConfig, GitHubConfig } from '../types';

const GITHUB_STORAGE_KEY = 'mc_afk_github_config_v1';
const BOT_STORAGE_KEY = 'mc_afk_bot_config_v1';

export const DEFAULT_GITHUB_CONFIG: GitHubConfig = {
  owner: '',
  repo: '',
  branch: 'main',
  token: '',
};

export const DEFAULT_BOT_CONFIG: BotConfig = {
  host: 'crossplayvn.seedloaf.gg',
  port: '25565',
  version: '1.20.4',
  play_minutes: '60',
  random_username: true,
  custom_username: 'MinhKhoi_09',
  enable_attack: true,
  min_attack_sec: '0.5',
  max_attack_sec: '30',
  enable_wander: true,
  enable_respawn: true,
  enable_mob_combat: true,
  enable_chat_commands: true,
  command_owners: '',
  enable_shipper: true,
  enable_spawn_chest: true,
};

export function loadGitHubConfig(): GitHubConfig {
  try {
    const raw = localStorage.getItem(GITHUB_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_GITHUB_CONFIG };
    const parsed = JSON.parse(raw) as Partial<GitHubConfig>;
    return {
      owner: typeof parsed.owner === 'string' ? parsed.owner : '',
      repo: typeof parsed.repo === 'string' ? parsed.repo : '',
      branch: typeof parsed.branch === 'string' && parsed.branch.trim() ? parsed.branch : 'main',
      token: typeof parsed.token === 'string' ? parsed.token : '',
    };
  } catch {
    return { ...DEFAULT_GITHUB_CONFIG };
  }
}

export function saveGitHubConfig(config: GitHubConfig): void {
  try {
    localStorage.setItem(GITHUB_STORAGE_KEY, JSON.stringify(config));
  } catch {
    // Ignore storage quota errors in restricted browsing modes
  }
}

export function clearGitHubToken(): GitHubConfig {
  const current = loadGitHubConfig();
  const updated: GitHubConfig = { ...current, token: '' };
  saveGitHubConfig(updated);
  return updated;
}

export function loadBotConfig(): BotConfig {
  try {
    const raw = localStorage.getItem(BOT_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_BOT_CONFIG };
    const parsed = JSON.parse(raw) as Partial<BotConfig>;
    return {
      host: typeof parsed.host === 'string' && parsed.host.trim() ? parsed.host : DEFAULT_BOT_CONFIG.host,
      port: typeof parsed.port === 'string' && parsed.port.trim() ? parsed.port : DEFAULT_BOT_CONFIG.port,
      version:
        typeof parsed.version === 'string' && parsed.version.trim()
          ? parsed.version
          : DEFAULT_BOT_CONFIG.version,
      play_minutes:
        typeof parsed.play_minutes === 'string' && parsed.play_minutes.trim()
          ? parsed.play_minutes
          : DEFAULT_BOT_CONFIG.play_minutes,
      random_username:
        typeof parsed.random_username === 'boolean'
          ? parsed.random_username
          : DEFAULT_BOT_CONFIG.random_username,
      custom_username:
        typeof parsed.custom_username === 'string'
          ? parsed.custom_username
          : DEFAULT_BOT_CONFIG.custom_username,
      enable_attack:
        typeof parsed.enable_attack === 'boolean'
          ? parsed.enable_attack
          : DEFAULT_BOT_CONFIG.enable_attack,
      min_attack_sec:
        typeof parsed.min_attack_sec === 'string' && parsed.min_attack_sec.trim()
          ? parsed.min_attack_sec
          : DEFAULT_BOT_CONFIG.min_attack_sec,
      max_attack_sec:
        typeof parsed.max_attack_sec === 'string' && parsed.max_attack_sec.trim()
          ? parsed.max_attack_sec
          : DEFAULT_BOT_CONFIG.max_attack_sec,
      enable_wander:
        typeof parsed.enable_wander === 'boolean'
          ? parsed.enable_wander
          : DEFAULT_BOT_CONFIG.enable_wander,
      enable_respawn:
        typeof parsed.enable_respawn === 'boolean'
          ? parsed.enable_respawn
          : DEFAULT_BOT_CONFIG.enable_respawn,
      enable_mob_combat:
        typeof parsed.enable_mob_combat === 'boolean'
          ? parsed.enable_mob_combat
          : DEFAULT_BOT_CONFIG.enable_mob_combat,
      enable_chat_commands:
        typeof parsed.enable_chat_commands === 'boolean'
          ? parsed.enable_chat_commands
          : DEFAULT_BOT_CONFIG.enable_chat_commands,
      command_owners:
        typeof parsed.command_owners === 'string'
          ? parsed.command_owners
          : DEFAULT_BOT_CONFIG.command_owners,
      enable_shipper:
        typeof parsed.enable_shipper === 'boolean'
          ? parsed.enable_shipper
          : DEFAULT_BOT_CONFIG.enable_shipper,
      enable_spawn_chest:
        typeof parsed.enable_spawn_chest === 'boolean'
          ? parsed.enable_spawn_chest
          : DEFAULT_BOT_CONFIG.enable_spawn_chest,
    };
  } catch {
    return { ...DEFAULT_BOT_CONFIG };
  }
}

export function saveBotConfig(config: BotConfig): void {
  try {
    localStorage.setItem(BOT_STORAGE_KEY, JSON.stringify(config));
  } catch {
    // Ignore storage quota errors
  }
}

const SAMPLE_STEMS = [
  'MinhKhoi',
  'HuuPhuc',
  'TienDat',
  'GiaBao',
  'DucAnh',
  'HoangNam',
  'QuocBao',
  'TrungKien',
  'KhanhDuy',
  'NhatMinh',
  'TuanKiet',
  'BaoLong',
];

const SAMPLE_SUFFIXES = ['_09', '_08', 'VN', 'MC', '_VN', '_2k9', 'Play', '_12', '_24', '79'];

export function generatePreviewUsername(): string {
  const stem = SAMPLE_STEMS[Math.floor(Math.random() * SAMPLE_STEMS.length)];
  const suffix = SAMPLE_SUFFIXES[Math.floor(Math.random() * SAMPLE_SUFFIXES.length)];
  return `${stem}${suffix}`.slice(0, 16);
}

export function formatElapsedDuration(startIso: string, endIso?: string, nowMs = Date.now()): string {
  const start = Date.parse(startIso);
  if (!Number.isFinite(start)) return '00:00';
  const end = endIso ? Date.parse(endIso) : nowMs;
  const totalSec = Math.max(0, Math.floor((end - start) / 1000));

  const hours = Math.floor(totalSec / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const seconds = totalSec % 60;

  const pad = (n: number) => String(n).padStart(2, '0');
  if (hours > 0) {
    return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
  }
  return `${pad(minutes)}:${pad(seconds)}`;
}

export function formatTimestampVi(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('vi-VN', {
    hour: '2-digit',
    minute: '2-digit',
    day: '2-digit',
    month: '2-digit',
  }).format(date);
}
