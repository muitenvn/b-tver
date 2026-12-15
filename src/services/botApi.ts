import type { BotCommandResult, BotConfig, BotStatusResponse } from '../types';

function formatApiError(status: number, fallbackMessage: string): string {
  if (status === 405 || status === 404) {
    return `Trang hiện tại không có máy chủ điều khiển bot (${status}). Hãy mở đúng đường dẫn Web Service trên Render thay vì GitHub Pages.`;
  }
  return fallbackMessage;
}

export async function fetchBotStatus(signal?: AbortSignal): Promise<BotStatusResponse> {
  const res = await fetch('/api/bot/status', {
    method: 'GET',
    cache: 'no-store',
    signal,
  });

  if (!res.ok) {
    throw new Error(
      formatApiError(
        res.status,
        `Không kết nối được máy chủ điều khiển bot (${res.status}). Hãy đảm bảo dịch vụ Render đang hoạt động.`
      )
    );
  }

  return (await res.json()) as BotStatusResponse;
}

export async function startLocalBot(config: BotConfig): Promise<{ session_id: number }> {
  const res = await fetch('/api/bot/start', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(config),
  });

  const data = (await res.json().catch(() => ({}))) as {
    error?: string;
    session_id?: number;
  };

  if (!res.ok) {
    throw new Error(
      data.error || formatApiError(res.status, `Không thể khởi chạy bot (${res.status}).`)
    );
  }

  return { session_id: data.session_id ?? 0 };
}

export async function stopLocalBot(): Promise<{ stopped: boolean; message: string }> {
  const res = await fetch('/api/bot/stop', {
    method: 'POST',
  });

  const data = (await res.json().catch(() => ({}))) as {
    stopped?: boolean;
    message?: string;
    error?: string;
  };

  if (!res.ok) {
    throw new Error(
      data.error || formatApiError(res.status, `Không thể dừng bot (${res.status}).`)
    );
  }

  return {
    stopped: Boolean(data.stopped),
    message: data.message || 'Đã gửi lệnh dừng bot.',
  };
}

export async function clearLocalBotLogs(): Promise<void> {
  const res = await fetch('/api/bot/logs/clear', {
    method: 'POST',
  });
  if (!res.ok) {
    throw new Error(formatApiError(res.status, 'Không thể xoá nhật ký tạm thời.'));
  }
}

export async function sendBotCommand(
  command: string,
  sender?: string
): Promise<BotCommandResult> {
  const res = await fetch('/api/bot/command', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      command,
      sender: sender?.trim() || undefined,
    }),
  });

  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    command?: string;
    message?: string | null;
    error?: string | null;
    duration_ms?: number;
  };

  if (!res.ok) {
    throw new Error(
      data.error || formatApiError(res.status, `Không thể gửi lệnh tới bot (${res.status}).`)
    );
  }

  return {
    ok: Boolean(data.ok),
    command: data.command || command,
    message: data.message ?? null,
    error: data.error ?? null,
    duration_ms: data.duration_ms,
  };
}
