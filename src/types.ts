export interface GitHubConfig {
  owner: string;
  repo: string;
  branch: string;
  token: string;
}

export type EngineMode = 'mineflayer_lean' | 'corezero_world' | 'experimental_zerodecode' | 'mineflayer_full';

export interface BotConfig {
  host: string;
  port: string;
  version: string;
  play_minutes: string;
  random_username: boolean;
  custom_username: string;
  enable_attack: boolean;
  min_attack_sec: string;
  max_attack_sec: string;
  enable_wander: boolean;
  enable_respawn: boolean;
  enable_mob_combat: boolean;
  enable_chat_commands: boolean;
  command_owners: string;
  enable_spawn_chest: boolean;
  engine_mode: EngineMode;
}

export interface BotLogEntry {
  id: number;
  timestamp: string;
  stream: 'stdout' | 'stderr' | 'system';
  message: string;
}

export interface BotSessionRecord {
  id: number;
  host: string;
  port: string;
  version: string;
  play_minutes: string;
  status: 'initializing' | 'running' | 'completed' | 'stopped' | 'error';
  started_at: string;
  ended_at: string | null;
  exit_code: number | null;
}

export type BotStatusKind = 'running' | 'initializing' | 'stopped';

export interface BotMapEntity {
  kind: 'zombie' | 'creeper' | 'player' | 'animal' | 'hostile';
  name: string;
  x: number;
  y: number;
  z: number;
}

export interface BotMapGoal {
  type: string;
  label: string;
  state: string;
  x: number;
  y: number;
  z: number;
}

export interface BotMapTerrain {
  cx: number;
  cz: number;
  radius: number;
  cells: string;
}

export interface BotActiveTask {
  id: number;
  type: string;
  state: string;
  summary: string;
  blockName: string | null;
  collected: number;
  targetCount: number | null;
  requester: string | null;
  waitingOffline: boolean;
  targetPos: { x: number; y: number; z: number } | null;
  startedAt: number;
}

export interface BotAreaSummary {
  kind: string;
  label: string;
  dominantMaterial: string;
  dwellScore: number;
}

export interface BotMapSnapshot {
  username: string;
  x: number;
  y: number;
  z: number;
  yaw: number;
  health: number;
  food: number;
  openSky: boolean;
  inWater: boolean;
  area?: BotAreaSummary | null;
  home: { x: number; y: number; z: number } | null;
  goal: BotMapGoal | null;
  task?: BotActiveTask | null;
  path: Array<[number, number]>;
  entities: BotMapEntity[];
  terrain: BotMapTerrain | null;
  trail: Array<[number, number]>;
  updatedAt: number;
}

export interface ModBridgeActiveClient {
  modName: string;
  modVersion: string;
  playerName: string | null;
  channel?: string;
  lastSeenAt: number;
}

export interface ModBridgeSummary {
  protocol_version: number;
  instance_id?: string;
  instance_label?: string;
  host_profile?: 'render' | 'aistudio' | 'standard';
  cpu_count?: number;
  total_mem_mb?: number;
  bot_heap_mb?: number;
  view_distance_range?: string;
  chunk_batch_max?: number;
  path_max_nodes?: number;
  map_grid_radius?: number;
  combat_tick_ms?: number;
  max_logs?: number;
  max_map_trail?: number;
  engine_mode?: EngineMode;
  last_zerodecode?: string | null;
  locked_bot_name?: string | null;
  auth_required: boolean;
  sse_clients: number;
  active_mods: ModBridgeActiveClient[];
  last_mod_ping_at: number | null;
  bot_state?: {
    username: string;
    alive: boolean;
    hp: number;
    food: number;
    totemCount: number;
    pingMs: number | null;
    pvpMode: boolean;
    pvpStyle: string;
    pvpSkills: Record<string, boolean>;
    bodyguardTarget: string | null;
    whisperCommand: string;
    updatedAt: number;
  } | null;
}

export interface BotCommandResult {
  ok: boolean;
  command: string;
  message?: string | null;
  error?: string | null;
  duration_ms?: number;
}

export interface BotSystemMetrics {
  server_cpu_pct: number;
  server_rss_mb: number;
  host_used_mb: number;
  host_total_mb: number;
  host_cpu_count: number;
  bot_cpu_pct: number | null;
  bot_rss_mb: number | null;
  bot_heap_mb: number | null;
  bot_metrics_at: number | null;
}

export interface BotStatusResponse {
  status: BotStatusKind;
  started_at: string | null;
  active_session_id: number | null;
  active_config: BotConfig | null;
  logs: BotLogEntry[];
  history: BotSessionRecord[];
  map: BotMapSnapshot | null;
  mod_bridge?: ModBridgeSummary | null;
  system_metrics?: BotSystemMetrics | null;
}

export interface WorkflowRun {
  id: number;
  name: string;
  run_number: number;
  status: 'queued' | 'in_progress' | 'completed' | 'waiting' | 'requested' | 'pending' | string;
  conclusion:
    | 'success'
    | 'failure'
    | 'cancelled'
    | 'timed_out'
    | 'skipped'
    | 'action_required'
    | 'neutral'
    | null;
  html_url: string;
  created_at: string;
  updated_at: string;
  run_started_at?: string;
  event: string;
  head_branch: string;
}

export interface WorkflowRunsResponse {
  total_count: number;
  workflow_runs: WorkflowRun[];
}

export interface FeedbackNotice {
  type: 'success' | 'error' | 'info';
  message: string;
}
