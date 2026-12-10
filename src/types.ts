export interface GitHubConfig {
  owner: string;
  repo: string;
  branch: string;
  token: string;
}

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
  enable_survival_craft: boolean;
  roam_distance: string;
  enable_mob_combat: boolean;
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

export interface BotStatusResponse {
  status: BotStatusKind;
  started_at: string | null;
  active_session_id: number | null;
  active_config: BotConfig | null;
  logs: BotLogEntry[];
  history: BotSessionRecord[];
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
