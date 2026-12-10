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

export type BotStatusKind = 'unconfigured' | 'running' | 'initializing' | 'stopped';

export interface FeedbackNotice {
  type: 'success' | 'error' | 'info';
  message: string;
}
