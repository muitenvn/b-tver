import type { BotConfig, BotStatusResponse } from '../types';

export async function fetchBotStatus(signal?: AbortSignal): Promise<BotStatusResponse> {
  const res = await fetch('/api/bot/status', {
    method: 'GET',
    cache: 'no-store',
    signal,
  });

  if (!res.ok) {
    throw new Error(
      `Không kết nối được máy chủ điều khiển bot (${res.status}). Hãy đảm bảo ứng dụng đang chạy ở chế độ máy chủ Node.js.`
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
    throw new Error(data.error || `Không thể khởi chạy bot (${res.status}).`);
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
    throw new Error(data.error || `Không thể dừng bot (${res.status}).`);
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
    throw new Error('Không thể xoá nhật ký tạm thời.');
  }
}
