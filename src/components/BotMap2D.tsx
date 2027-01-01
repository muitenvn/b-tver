import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { Compass, Minus, Plus } from 'lucide-react';
import type { BotMapSnapshot, BotStatusKind } from '../types';

interface BotMap2DProps {
  map: BotMapSnapshot | null;
  statusKind: BotStatusKind;
}

const ZOOM_STEPS = [
  { label: '0.8×', pxPerBlock: 10 },
  { label: '1.0×', pxPerBlock: 14 },
  { label: '1.4×', pxPerBlock: 20 },
];

const TERRAIN_COLORS: Record<string, string> = {
  ' ': '#070b09', // chunk chưa tải
  '.': '#122018', // mặt đất phẳng thoáng trời
  '+': '#1b3124', // địa hình cao hơn +1
  '^': '#274233', // tường / cây / vách cao
  '-': '#0d1711', // bậc thấp hơn
  v: '#070b09', // hố sâu / vực
  '~': '#133444', // nước
  '!': '#4c1d1b', // dung nham / lửa / nguy hiểm
  c: '#1a1824', // khu vực có mái hang che kín
  p: '#3b3116', // điểm mốc (đuốc, rương, bàn chế tạo...)
};

function getCardinalLabel(yaw: number): string {
  const fx = -Math.sin(yaw);
  const fz = -Math.cos(yaw);
  const deg = ((Math.atan2(fx, -fz) * 180) / Math.PI + 360) % 360;
  if (deg >= 337.5 || deg < 22.5) return 'Bắc (-Z)';
  if (deg < 67.5) return 'Đông Bắc';
  if (deg < 112.5) return 'Đông (+X)';
  if (deg < 157.5) return 'Đông Nam';
  if (deg < 202.5) return 'Nam (+Z)';
  if (deg < 247.5) return 'Tây Nam';
  if (deg < 292.5) return 'Tây (-X)';
  return 'Tây Bắc';
}

export const BotMap2D = memo(function BotMap2D({ map, statusKind }: BotMap2DProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [zoomIdx, setZoomIdx] = useState<number>(1);
  const [showHuntBox, setShowHuntBox] = useState<boolean>(true);
  const [showTrail, setShowTrail] = useState<boolean>(true);
  const [hoverCoord, setHoverCoord] = useState<{ x: number; z: number } | null>(null);

  const pxPerBlock = ZOOM_STEPS[zoomIdx].pxPerBlock;

  const entitySummary = useMemo(() => {
    if (!map) return { zombies: 0, players: 0, creepers: 0 };
    let zombies = 0;
    let players = 0;
    let creepers = 0;
    for (const e of map.entities) {
      if (e.kind === 'zombie') zombies++;
      else if (e.kind === 'player') players++;
      else if (e.kind === 'creeper') creepers++;
    }
    return { zombies, players, creepers };
  }, [map]);

  useEffect(() => {
    if (!map) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    // Dùng backing store phần mềm ổn định (willReadFrequently + alpha:false) để tránh lỗi vỡ VRAM/tile GPU trên trình duyệt mobile (Opera/Android)
    const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const width = canvas.clientWidth || 340;
    const height = canvas.clientHeight || 300;
    const targetW = Math.round(width * dpr);
    const targetH = Math.round(height * dpr);

    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    ctx.save();
    ctx.scale(dpr, dpr);

    // 1. Nền bản đồ phẳng tonal dark
    ctx.fillStyle = '#070b09';
    ctx.fillRect(0, 0, width, height);

    const cx = width / 2;
    const cy = height / 2;
    const centerWorldX = map ? map.x : 0;
    const centerWorldZ = map ? map.z : 0;

    const toScreenX = (wx: number) => cx + (wx - centerWorldX) * pxPerBlock;
    const toScreenY = (wz: number) => cy + (wz - centerWorldZ) * pxPerBlock;

    // 2. Lớp địa hình 2D từ trên xuống (25x25 ô quanh bot)
    if (map && map.terrain && map.terrain.cells) {
      const { cx: gridCx, cz: gridCz, radius, cells } = map.terrain;
      const side = radius * 2 + 1;
      for (let dz = -radius; dz <= radius; dz++) {
        for (let dx = -radius; dx <= radius; dx++) {
          const idx = (dz + radius) * side + (dx + radius);
          const ch = cells[idx];
          if (!ch) continue;
          const sx = toScreenX(gridCx + dx);
          const sy = toScreenY(gridCz + dz);
          if (sx + pxPerBlock < 0 || sx > width || sy + pxPerBlock < 0 || sy > height) continue;

          ctx.fillStyle = TERRAIN_COLORS[ch] || '#122018';
          ctx.fillRect(Math.floor(sx), Math.floor(sy), Math.ceil(pxPerBlock), Math.ceil(pxPerBlock));

          // Đánh dấu nhẹ ô điểm mốc (đuốc/rương/bàn chế tạo) bằng chấm vuông amber
          if (ch === 'p') {
            ctx.fillStyle = '#e3b341';
            const dotSize = Math.max(3, Math.floor(pxPerBlock * 0.28));
            ctx.fillRect(
              Math.round(sx + (pxPerBlock - dotSize) / 2),
              Math.round(sy + (pxPerBlock - dotSize) / 2),
              dotSize,
              dotSize
            );
          }
        }
      }
    }

    // 3. Lưới tọa độ thế giới (mỗi 4 block một đường mảnh)
    const minBlockX = Math.floor(centerWorldX - width / (2 * pxPerBlock)) - 1;
    const maxBlockX = Math.ceil(centerWorldX + width / (2 * pxPerBlock)) + 1;
    const minBlockZ = Math.floor(centerWorldZ - height / (2 * pxPerBlock)) - 1;
    const maxBlockZ = Math.ceil(centerWorldZ + height / (2 * pxPerBlock)) + 1;

    ctx.lineWidth = 1;
    for (let bx = minBlockX; bx <= maxBlockX; bx++) {
      if (bx % 4 !== 0) continue;
      const sx = Math.round(toScreenX(bx)) + 0.5;
      ctx.strokeStyle = bx % 16 === 0 ? 'rgba(63, 216, 238, 0.16)' : 'rgba(156, 176, 165, 0.08)';
      ctx.beginPath();
      ctx.moveTo(sx, 0);
      ctx.lineTo(sx, height);
      ctx.stroke();
    }
    for (let bz = minBlockZ; bz <= maxBlockZ; bz++) {
      if (bz % 4 !== 0) continue;
      const sy = Math.round(toScreenY(bz)) + 0.5;
      ctx.strokeStyle = bz % 16 === 0 ? 'rgba(63, 216, 238, 0.16)' : 'rgba(156, 176, 165, 0.08)';
      ctx.beginPath();
      ctx.moveTo(0, sy);
      ctx.lineTo(width, sy);
      ctx.stroke();
    }

    if (map) {
      // 4. Khung vùng săn Zombie 20x20 quanh bot
      if (showHuntBox) {
        const halfPx = 10 * pxPerBlock;
        ctx.save();
        ctx.strokeStyle = 'rgba(39, 216, 132, 0.45)';
        ctx.lineWidth = 1;
        ctx.setLineDash([5, 4]);
        ctx.strokeRect(
          Math.round(cx - halfPx) + 0.5,
          Math.round(cy - halfPx) + 0.5,
          Math.round(halfPx * 2),
          Math.round(halfPx * 2)
        );
        ctx.restore();
      }

      // 5. Vệt di chuyển đã đi qua (trail)
      if (showTrail && map.trail && map.trail.length > 1) {
        ctx.save();
        ctx.strokeStyle = 'rgba(39, 216, 132, 0.48)';
        ctx.lineWidth = 2;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        for (let i = 0; i < map.trail.length; i++) {
          const sx = toScreenX(map.trail[i][0]);
          const sy = toScreenY(map.trail[i][1]);
          if (i === 0) ctx.moveTo(sx, sy);
          else ctx.lineTo(sx, sy);
        }
        ctx.lineTo(cx, cy);
        ctx.stroke();
        ctx.restore();
      }

      // 6. Tuyến đường Micro-A* dự kiến & đích mục tiêu
      if (showTrail && map.path && map.path.length > 0) {
        ctx.save();
        ctx.strokeStyle = 'rgba(63, 216, 238, 0.78)';
        ctx.lineWidth = 1.6;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        for (let i = 0; i < map.path.length; i++) {
          ctx.lineTo(toScreenX(map.path[i][0]), toScreenY(map.path[i][1]));
        }
        ctx.stroke();
        ctx.restore();
      }

      // 7. Điểm xuất phát / neo tuần tra (Home)
      if (map.home) {
        const hx = toScreenX(map.home.x);
        const hy = toScreenY(map.home.z);
        if (hx >= -10 && hx <= width + 10 && hy >= -10 && hy <= height + 10) {
          ctx.save();
          ctx.strokeStyle = '#3fd8ee';
          ctx.fillStyle = '#0d1511';
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(hx, hy - 5);
          ctx.lineTo(hx + 5, hy);
          ctx.lineTo(hx, hy + 5);
          ctx.lineTo(hx - 5, hy);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
          ctx.restore();
        }
      }

      // 8. Đích mục tiêu có mục đích hiện tại (điểm cao / điểm mốc / quan sát)
      if (map.goal) {
        const gx = toScreenX(map.goal.x);
        const gy = toScreenY(map.goal.z);
        if (gx >= -12 && gx <= width + 12 && gy >= -12 && gy <= height + 12) {
          ctx.save();
          ctx.strokeStyle = '#3fd8ee';
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.arc(gx, gy, 5.5, 0, Math.PI * 2);
          ctx.stroke();
          ctx.beginPath();
          ctx.moveTo(gx - 8, gy);
          ctx.lineTo(gx + 8, gy);
          ctx.moveTo(gx, gy - 8);
          ctx.lineTo(gx, gy + 8);
          ctx.stroke();
          ctx.restore();
        }
      }

      // 9. Các thực thể xung quanh (hình khối + màu phân biệt rõ ràng)
      for (const e of map.entities) {
        const ex = toScreenX(e.x);
        const ey = toScreenY(e.z);
        if (ex < -16 || ex > width + 16 || ey < -16 || ey > height + 16) continue;

        ctx.save();
        if (e.kind === 'zombie') {
          // Hình vuông đỏ nguy hiểm cho Zombie
          ctx.fillStyle = '#f0706b';
          ctx.strokeStyle = '#070b09';
          ctx.lineWidth = 1;
          ctx.fillRect(ex - 4, ey - 4, 8, 8);
          ctx.strokeRect(ex - 4, ey - 4, 8, 8);
        } else if (e.kind === 'creeper') {
          // Hình tam giác vàng cảnh báo cho Creeper
          ctx.fillStyle = '#e3b341';
          ctx.strokeStyle = '#070b09';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(ex, ey - 5.5);
          ctx.lineTo(ex + 5, ey + 4);
          ctx.lineTo(ex - 5, ey + 4);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
        } else if (e.kind === 'player') {
          // Vòng tròn cyan kèm tên cho Người chơi
          ctx.fillStyle = '#3fd8ee';
          ctx.strokeStyle = '#070b09';
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.arc(ex, ey, 4.8, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();

          ctx.font = '600 10px "JetBrains Mono", monospace';
          ctx.fillStyle = '#e8f1ec';
          ctx.textAlign = 'center';
          ctx.fillText(e.name.slice(0, 12), ex, ey - 8);
        } else if (e.kind === 'animal') {
          ctx.fillStyle = '#8ad8b4';
          ctx.beginPath();
          ctx.arc(ex, ey, 3.2, 0, Math.PI * 2);
          ctx.fill();
        } else {
          ctx.fillStyle = '#d98c88';
          ctx.beginPath();
          ctx.arc(ex, ey, 3.2, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }

      // 10. Vị trí Bot ở trung tâm + nón tầm nhìn + mũi tên hướng mặt chính xác
      const dirX = -Math.sin(map.yaw);
      const dirY = -Math.cos(map.yaw);
      const headingAngle = Math.atan2(dirY, dirX);

      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(headingAngle);

      // Nón hướng nhìn nhẹ (phẳng, không glow)
      ctx.fillStyle = 'rgba(39, 216, 132, 0.14)';
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.arc(0, 0, Math.max(24, pxPerBlock * 2.4), -0.45, 0.45);
      ctx.closePath();
      ctx.fill();

      // Mũi tên định vị Bot sắc nét
      ctx.fillStyle = '#27d884';
      ctx.strokeStyle = '#05140d';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(9.5, 0);
      ctx.lineTo(-6.5, -5.8);
      ctx.lineTo(-3.5, 0);
      ctx.lineTo(-6.5, 5.8);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    } else {
      // Tâm chữ thập chờ kết nối
      ctx.strokeStyle = 'rgba(156, 176, 165, 0.28)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(cx - 10, cy);
      ctx.lineTo(cx + 10, cy);
      ctx.moveTo(cx, cy - 10);
      ctx.lineTo(cx, cy + 10);
      ctx.stroke();
    }

    // 11. Nhãn 4 hướng la bàn trên viền bản đồ (B = Bắc -Z, N = Nam +Z, Đ = Đông +X, T = Tây -X)
    ctx.font = '600 11px "JetBrains Mono", monospace';
    ctx.fillStyle = '#9cb0a5';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText('B (-Z)', cx, 7);
    ctx.textBaseline = 'bottom';
    ctx.fillText('N (+Z)', cx, height - 6);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText('T', 8, cy);
    ctx.textAlign = 'right';
    ctx.fillText('Đ', width - 8, cy);

    ctx.restore();
  }, [map, pxPerBlock, showHuntBox, showTrail]);

  const handlePointerMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!map) {
      setHoverCoord(null);
      return;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    const dxPx = e.clientX - rect.left - rect.width / 2;
    const dzPx = e.clientY - rect.top - rect.height / 2;
    setHoverCoord({
      x: Math.floor(map.x + dxPx / pxPerBlock),
      z: Math.floor(map.z + dzPx / pxPerBlock),
    });
  };

  return (
    <section
      id="map2d"
      className="rounded-xl border border-[#1e2e26] bg-[#0d1511] p-5"
      aria-labelledby="map2d-heading"
    >
      {/* Tiêu đề & nút điều khiển bản đồ */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#1e2e26] pb-3.5">
        <div className="flex items-center gap-2">
          <Compass className="h-4 w-4 shrink-0 text-[#27d884]" aria-hidden="true" />
          <h2 id="map2d-heading" className="text-[15px] font-semibold text-[#e8f1ec]">
            Bản đồ 2D vị trí Bot
          </h2>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setShowHuntBox((v) => !v)}
            className={`min-h-[36px] cursor-pointer whitespace-nowrap rounded-md border px-2.5 text-[12px] font-medium transition-colors ${
              showHuntBox
                ? 'border-[#27d884] bg-[#16352a] text-[#27d884]'
                : 'border-[#24372d] bg-[#142019] text-[#9cb0a5] hover:text-[#e8f1ec]'
            }`}
          >
            Vùng 20×20
          </button>

          <button
            type="button"
            onClick={() => setShowTrail((v) => !v)}
            className={`min-h-[36px] cursor-pointer whitespace-nowrap rounded-md border px-2.5 text-[12px] font-medium transition-colors ${
              showTrail
                ? 'border-[#3fd8ee] bg-[#11272e] text-[#3fd8ee]'
                : 'border-[#24372d] bg-[#142019] text-[#9cb0a5] hover:text-[#e8f1ec]'
            }`}
          >
            Đường đi
          </button>

          <div className="flex items-center rounded-md border border-[#24372d] bg-[#142019]">
            <button
              type="button"
              onClick={() => setZoomIdx((z) => Math.max(0, z - 1))}
              disabled={zoomIdx === 0}
              aria-label="Thu nhỏ bản đồ"
              className="inline-flex min-h-[36px] min-w-[34px] cursor-pointer items-center justify-center text-[#b9cbc1] transition-colors hover:text-[#e8f1ec] disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Minus className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <span className="px-1.5 font-mono text-[11px] tabular-nums text-[#9cb0a5]">
              {ZOOM_STEPS[zoomIdx].label}
            </span>
            <button
              type="button"
              onClick={() => setZoomIdx((z) => Math.min(ZOOM_STEPS.length - 1, z + 1))}
              disabled={zoomIdx === ZOOM_STEPS.length - 1}
              aria-label="Phóng to bản đồ"
              className="inline-flex min-h-[36px] min-w-[34px] cursor-pointer items-center justify-center text-[#b9cbc1] transition-colors hover:text-[#e8f1ec] disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>

      {/* Tọa độ trực tiếp dạng văn bản sạch không pill */}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-y-1 text-[12px]">
        {map ? (
          <>
            <div className="flex flex-wrap items-center gap-x-2 font-mono tabular-nums text-[#e8f1ec]">
              <span>X {map.x.toFixed(1)}</span>
              <span className="text-[#5b7166]" aria-hidden="true">
                ·
              </span>
              <span>Y {map.y.toFixed(1)}</span>
              <span className="text-[#5b7166]" aria-hidden="true">
                ·
              </span>
              <span>Z {map.z.toFixed(1)}</span>
            </div>
            <div className="flex flex-wrap items-center gap-x-2 text-[#9cb0a5]">
              <span>Hướng {getCardinalLabel(map.yaw)}</span>
              <span className="text-[#5b7166]" aria-hidden="true">
                ·
              </span>
              <span
                className={
                  map.area?.kind === 'pit_trap'
                    ? 'text-[#f0706b]'
                    : map.inWater
                      ? 'text-[#3fd8ee]'
                      : map.openSky
                        ? 'text-[#27d884]'
                        : 'text-[#e3b341]'
                }
              >
                {map.area?.label || (map.inWater ? 'Dưới nước' : map.openSky ? 'Ngoài trời' : 'Trong hang')}
              </span>
            </div>
          </>
        ) : (
          <p className="text-[#9cb0a5]">
            {statusKind === 'initializing'
              ? 'Đang chờ bot vào máy chủ để nhận tọa độ trực tiếp...'
              : 'Chưa có tọa độ — bấm BẬT BOT để theo dõi vị trí bot theo thời gian thực.'}
          </p>
        )}
      </div>

      {/* Khung Canvas 2D — chỉ gắn canvas khi đã có tọa độ thật để tránh tạo lớp đồ họa trống trên trình duyệt di động */}
      <div className="relative mt-3 overflow-hidden rounded-lg border border-[#1e2e26] bg-[#070b09]">
        {map ? (
          <>
            <canvas
              ref={canvasRef}
              onMouseMove={handlePointerMove}
              onMouseLeave={() => setHoverCoord(null)}
              className="block h-[300px] w-full cursor-crosshair select-none"
              aria-label="Bản đồ 2D hiển thị vị trí và hướng di chuyển của bot"
            />

            {hoverCoord ? (
              <div className="pointer-events-none absolute bottom-2 left-2 rounded border border-[#24372d] bg-[#0d1511] px-2 py-1 font-mono text-[11px] tabular-nums text-[#b9cbc1]">
                Con trỏ: X {hoverCoord.x}, Z {hoverCoord.z}
              </div>
            ) : null}

            <div className="pointer-events-none absolute bottom-2 right-2 rounded border border-[#24372d] bg-[#0d1511] px-2 py-1 font-mono text-[11px] tabular-nums text-[#9cb0a5]">
              HP {map.health.toFixed(0)}/20 · No {map.food.toFixed(0)}/20
            </div>
          </>
        ) : (
          <div className="flex h-[220px] flex-col items-center justify-center gap-2 px-4 text-center">
            <Compass className="h-6 w-6 text-[#3a5447]" aria-hidden="true" />
            <p className="max-w-[260px] text-[12px] leading-relaxed text-[#7c9487]">
              {statusKind === 'initializing'
                ? 'Bản đồ 2D sẽ tự hiện ngay khi bot vào được thế giới Minecraft.'
                : 'Bấm BẬT BOT để kích hoạt bản đồ 2D trực tiếp.'}
            </p>
          </div>
        )}
      </div>

      {/* Mục tiêu hiện tại & đếm thực thể quanh bot */}
      {map ? (
        <div className="mt-3 space-y-1.5 text-[12px] text-[#9cb0a5]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="truncate">
              Mục tiêu:{' '}
              <span className="font-medium text-[#e8f1ec]">
                {map.goal
                  ? `${map.goal.state === 'inspecting' ? 'Đang quan sát' : 'Đang tới'} ${map.goal.label}`
                  : 'Đang quét khu vực xung quanh'}
              </span>
            </span>
            <span className="shrink-0 font-mono tabular-nums text-[#b9cbc1]">
              Zombie {entitySummary.zombies} · Creeper {entitySummary.creepers} · Người chơi{' '}
              {entitySummary.players}
            </span>
          </div>
        </div>
      ) : null}

      {/* Chú thích ký hiệu bản đồ (hình khối + màu rõ ràng) */}
      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 border-t border-[#1e2e26] pt-3 text-[11px] text-[#9cb0a5]">
        <span className="inline-flex items-center gap-1.5">
          <span className="inline-block h-2.5 w-2.5 bg-[#27d884]" aria-hidden="true" />
          Bot
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="inline-block h-2.5 w-2.5 bg-[#f0706b]" aria-hidden="true" />
          Zombie
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="inline-block h-2.5 w-2.5 bg-[#e3b341]" aria-hidden="true" />
          Creeper / Điểm mốc
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="inline-block h-2.5 w-2.5 rounded-full bg-[#3fd8ee]" aria-hidden="true" />
          Người chơi / Đích
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="inline-block h-2.5 w-2.5 bg-[#133444]" aria-hidden="true" />
          Nước
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="inline-block h-2.5 w-2.5 bg-[#1a1824]" aria-hidden="true" />
          Mái hang
        </span>
      </div>
    </section>
  );
});
