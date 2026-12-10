import type { BotConfig, GitHubConfig, WorkflowRun, WorkflowRunsResponse } from '../types';

const WORKFLOW_FILE = 'run-bot.yml';
const GITHUB_API_BASE = 'https://api.github.com';

export function isGitHubConfigured(config: GitHubConfig): boolean {
  return Boolean(config.owner.trim() && config.repo.trim() && config.token.trim());
}

function buildHeaders(token: string): HeadersInit {
  return {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${token.trim()}`,
    'X-GitHub-Api-Version': '2022-11-28',
    'Content-Type': 'application/json',
  };
}

async function parseGitHubError(res: Response): Promise<string> {
  let apiMessage = '';
  try {
    const data = (await res.json()) as { message?: string };
    if (data && typeof data.message === 'string') {
      apiMessage = data.message;
    }
  } catch {
    // Non-JSON response body
  }

  if (res.status === 401) {
    return 'Token GitHub không hợp lệ hoặc đã hết hạn (401). Hãy kiểm tra lại Personal Access Token.';
  }
  if (res.status === 403) {
    return `Token thiếu quyền truy cập hoặc vượt giới hạn API (403). Đảm bảo token có quyền "workflow" / "Actions: Read and write".${apiMessage ? ` (${apiMessage})` : ''}`;
  }
  if (res.status === 404) {
    return `Không tìm thấy repository hoặc workflow "${WORKFLOW_FILE}" (404). Hãy kiểm tra Owner, Repo Name và đảm bảo đã đẩy file workflow lên GitHub.`;
  }
  if (res.status === 422) {
    return `GitHub từ chối yêu cầu (422): nhánh "${apiMessage || 'không hợp lệ'}" hoặc cấu hình input chưa khớp workflow.`;
  }

  return `Lỗi GitHub API (${res.status})${apiMessage ? `: ${apiMessage}` : ''}`;
}

export async function fetchWorkflowRuns(
  config: GitHubConfig,
  perPage = 5,
  signal?: AbortSignal
): Promise<WorkflowRun[]> {
  const owner = encodeURIComponent(config.owner.trim());
  const repo = encodeURIComponent(config.repo.trim());
  const url = `${GITHUB_API_BASE}/repos/${owner}/${repo}/actions/workflows/${WORKFLOW_FILE}/runs?per_page=${perPage}`;

  const res = await fetch(url, {
    method: 'GET',
    headers: buildHeaders(config.token),
    cache: 'no-store',
    signal,
  });

  if (!res.ok) {
    throw new Error(await parseGitHubError(res));
  }

  const data = (await res.json()) as WorkflowRunsResponse;
  return Array.isArray(data.workflow_runs) ? data.workflow_runs : [];
}

export async function dispatchBotWorkflow(
  config: GitHubConfig,
  botConfig: BotConfig
): Promise<void> {
  const owner = encodeURIComponent(config.owner.trim());
  const repo = encodeURIComponent(config.repo.trim());
  const url = `${GITHUB_API_BASE}/repos/${owner}/${repo}/actions/workflows/${WORKFLOW_FILE}/dispatches`;

  const payload = {
    ref: config.branch.trim() || 'main',
    inputs: {
      host: botConfig.host.trim() || 'crossplayvn.seedloaf.gg',
      port: String(botConfig.port.trim() || '25565'),
      version: botConfig.version.trim() || '1.20.4',
      play_minutes: String(botConfig.play_minutes.trim() || '60'),
      random_username: botConfig.random_username ? 'true' : 'false',
      custom_username: botConfig.custom_username.trim() || 'MinhKhoi_09',
      enable_attack: botConfig.enable_attack ? 'true' : 'false',
      min_attack_sec: String(botConfig.min_attack_sec.trim() || '0.5'),
      max_attack_sec: String(botConfig.max_attack_sec.trim() || '30'),
      enable_wander: botConfig.enable_wander ? 'true' : 'false',
      enable_respawn: botConfig.enable_respawn ? 'true' : 'false',
    },
  };

  const res = await fetch(url, {
    method: 'POST',
    headers: buildHeaders(config.token),
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    throw new Error(await parseGitHubError(res));
  }
}

export function isRunActive(run: WorkflowRun): boolean {
  return (
    run.status === 'in_progress' ||
    run.status === 'queued' ||
    run.status === 'waiting' ||
    run.status === 'requested' ||
    run.status === 'pending'
  );
}

export async function stopActiveBotRuns(
  config: GitHubConfig
): Promise<{ canceledIds: number[]; totalFound: number }> {
  const runs = await fetchWorkflowRuns(config, 10);
  const activeRuns = runs.filter(isRunActive);

  if (activeRuns.length === 0) {
    return { canceledIds: [], totalFound: 0 };
  }

  const owner = encodeURIComponent(config.owner.trim());
  const repo = encodeURIComponent(config.repo.trim());
  const canceledIds: number[] = [];

  for (const run of activeRuns) {
    const cancelUrl = `${GITHUB_API_BASE}/repos/${owner}/${repo}/actions/runs/${run.id}/cancel`;
    const res = await fetch(cancelUrl, {
      method: 'POST',
      headers: buildHeaders(config.token),
    });

    if (!res.ok && res.status !== 202 && res.status !== 409) {
      throw new Error(await parseGitHubError(res));
    }
    canceledIds.push(run.id);
  }

  return { canceledIds, totalFound: activeRuns.length };
}
