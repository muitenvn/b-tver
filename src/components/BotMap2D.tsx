import { memo, useEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import { Minus, Plus } from 'lucide-react';
import type { BotMapSnapshot, BotStatusKind } from '../types';

interface BotMap2DProps {
  map: BotMapSnapshot | null;
  statusKind: BotStatusKind;
}

const ZOOM_RADII = [8, 12, 18, 25];

const TERRAIN_COLORS: Record<string, string> = {
  ' ': '#0a100d',
  '.': '#1d3124',
  '+': '#2b4734',
  '^': '#385741',
  '-': '#15241b',
  v: '#0a100d',
  '~': '#214d63',
  '!': '#642420',
  c: '#262133',
  p: '#4d3e1c',
};

function getCardinalLabel(yaw: number): string {
  const fx = -Math.sin(yaw);
  const fz = -Math.cos(yaw);
  const deg = ((Math.atan2(fx, -fz) * 180) / Math.PI + 360) % 360;
  if (deg >= 337.5 || deg < 22.5) return 'Bắc (−Z)';
  if (deg < 67.5) return 'Đông Bắc';
  if (deg < 112.5) return 'Đông (+X)';
  if (deg < 157.5) return 'Đông Nam';
  if (deg < 202.5) return 'Nam (+Z)';
  if (deg < 247.5) return 'Tây Nam';
  if (deg < 292.5) return 'Tây (−X)';
  return 'Tây Bắc';
}

function PipBar({
  value,
  color,
  label,
}: {
  value: number | null;
  color: 'hp' | 'food';
  label: string;
}) {
  const v = value ?? 0;
  const fullHex = color === 'hp' ? '#ff6f66' : '#f4c66a';
  return (
    <div>
      <div className="mb-1 flex items-center justify-between text-[12.5px]">
        <span className="text-[#93ac9f]">{label}</span>
        <span className="font-mono tabular-nums text-[#edf6f0]">
          {value !== null ? `${Math.round(v)}/20` : '–'}
        </span>
      </div>
      <div
        className="grid grid-cols-10 gap-[2px]"
        role="img"
        aria-label={value !== null ? `${Math.round(v)} trên 20` : 'Chưa có dữ liệu'}
      >
        {Array.from({ length: 10 }, (_, i) => {
          const isFull = v >= i * 2 + 2;
          const isHalf = !isFull && v >= i * 2 + 1;
          return (
            <span
              key={i}
              className="h-[9px] rounded-[2px]"
              style={{
                background: isFull
                  ? fullHex
                  : isHalf
                    ? `linear-gradient(90deg, ${fullHex} 50%, #0a100d 50%)`
                    : '#0a100d',
              }}
            />
          );
        })}
      </div>
    </div>
  );
}

export const BotMap2D = memo(function BotMap2D({ map, statusKind }: BotMap2DProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [zoomIdx, setZoomIdx] = useState<number>(1);
  const [hoverCoord, setHoverCoord] = useState<{ x: number; z: number } | null>(null);

  const radiusBlocks = ZOOM_RADII[zoomIdx];

  const entitySummary = useMemo(() => {
    if (!map) return { zombies: 0, creepers: 0, players: 0 };
    let zombies = 0;
    let creepers = 0;
    let players = 0;
    for (const e of map.entities) {
      if (e.kind === 'zombie') zombies++;
      else if (e.kind === 'creeper') creepers++;
      else if (e.kind === 'player') players++;
    }
    return { zombies, creepers, players };
  }, [map]);

  useEffect(() => {
    if (!map) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
    if (!ctx) return;

    const drawMap = () => {
      const sizeCss = canvas.clientWidth;
      if (!sizeCss) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      const targetPx = Math.round(sizeCss * dpr);
      if (canvas.width !== targetPx || canvas.height !== targetPx) {
        canvas.width = targetPx;
        canvas.height = targetPx;
      }

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = '#0a100d';
      ctx.fillRect(0, 0, sizeCss, sizeCss);

      const cell = sizeCss / (radiusBlocks * 2 + 1);
      const centerX = map.x;
      const centerZ = map.z;
      const toSX = (wx: number) => (wx - centerX + radiusBlocks + 0.5) * cell;
      const toSY = (wz: number) => (wz - centerZ + radiusBlocks + 0.5) * cell;

      // 1. Lớp địa hình
      if (map.terrain?.cells) {
        const { cx: gridCx, cz: gridCz, radius, cells } = map.terrain;
        const side = radius * 2 + 1;
        for (let dz = -radius; dz <= radius; dz++) {
          for (let dx = -radius; dx <= radius; dx++) {
            const idx = (dz + radius) * side + (dx + radius);
            const ch = cells[idx];
            if (!ch) continue;
            const sx = toSX(gridCx + dx - 0.5);
            const sy = toSY(gridCz + dz - 0.5);
            if (sx + cell < 0 || sx > sizeCss || sy + cell < 0 || sy > sizeCss) continue;

            ctx.fillStyle = TERRAIN_COLORS[ch] || '#1d3124';
            ctx.fillRect(sx, sy, cell + 0.6, cell + 0.6);

            if (ch === 'p') {
              ctx.fillStyle = '#ffc63d';
              const dot = Math.max(3, cell * 0.36);
              ctx.fillRect(sx + (cell - dot) / 2, sy + (cell - dot) / 2, dot, dot);
            }
          }
        }
      }

      // 2. Đường đi dự kiến
      if (map.path && map.path.length > 0) {
        ctx.beginPath();
        ctx.moveTo(toSX(map.x), toSY(map.z));
        for (const [px, pz] of map.path) {
          ctx.lineTo(toSX(px), toSY(pz));
        }
        ctx.setLineDash([3, 4]);
        ctx.lineWidth = 2;
        ctx.strokeStyle = '#ffd3f8';
        ctx.stroke();
        ctx.setLineDash([]);
      }

      // 3. Điểm mốc nhà / spawn
      const k = Math.max(2.6, Math.min(6, cell * 0.42));
      const drawDot = (
        wx: number,
        wz: number,
        color: string,
        shape: 'sq' | 'tri' | 'circle'
      ) => {
        const clampedX = Math.max(centerX - radiusBlocks + 0.6, Math.min(centerX + radiusBlocks - 0.6, wx));
        const clampedZ = Math.max(centerZ - radiusBlocks + 0.6, Math.min(centerZ + radiusBlocks - 0.6, wz));
        const a = toSX(clampedX);
        const b = toSY(clampedZ);
        ctx.beginPath();
        if (shape === 'sq') {
          ctx.rect(a - k, b - k, k * 2, k * 2);
        } else if (shape === 'tri') {
          ctx.moveTo(a, b - k * 1.3);
          ctx.lineTo(a + k * 1.2, b + k);
          ctx.lineTo(a - k * 1.2, b + k);
          ctx.closePath();
        } else {
          ctx.arc(a, b, k, 0, Math.PI * 2);
        }
        ctx.fillStyle = color;
        ctx.fill();
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = '#0a100d';
        ctx.stroke();
      };

      if (map.home) {
        const inView =
          Math.abs(map.home.x - centerX) <= radiusBlocks &&
          Math.abs(map.home.z - centerZ) <= radiusBlocks;
        if (inView) {
          drawDot(map.home.x, map.home.z, '#ffc63d', 'sq');
        }
      }

      // 4. Đích di chuyển
      if (map.goal) {
        drawDot(map.goal.x, map.goal.z, '#f06be0', 'circle');
      }

      // 5. Thực thể quanh bot
      for (const e of map.entities) {
        if (
          Math.abs(e.x - centerX) > radiusBlocks ||
          Math.abs(e.z - centerZ) > radiusBlocks
        ) {
          continue;
        }
        if (e.kind === 'zombie') drawDot(e.x, e.z, '#ff5a50', 'sq');
        else if (e.kind === 'creeper') drawDot(e.x, e.z, '#c4f45c', 'tri');
        else if (e.kind === 'player') drawDot(e.x, e.z, '#4fe0ff', 'circle');
      }

      // 6. Mũi tên vị trí & hướng nhìn của bot
      ctx.save();
      ctx.translate(toSX(map.x), toSY(map.z));
      const fx = -Math.sin(map.yaw);
      const fz = -Math.cos(map.yaw);
      const angle = Math.atan2(fx, -fz);
      ctx.rotate(angle);
      const a = Math.max(7, Math.min(12, cell));
      ctx.beginPath();
      ctx.moveTo(0, -a * 1.2);
      ctx.lineTo(a * 0.8, a * 0.8);
      ctx.lineTo(0, a * 0.35);
      ctx.lineTo(-a * 0.8, a * 0.8);
      ctx.closePath();
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#0a100d';
      ctx.stroke();
      ctx.restore();
    };

    drawMap();

    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(drawMap);
      ro.observe(canvas);
      return () => ro.disconnect();
    }
  }, [map, radiusBlocks]);

  const handlePointer = (e: PointerEvent<HTMLCanvasElement>) => {
    if (!map) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const cell = rect.width / (radiusBlocks * 2 + 1);
    const wx = Math.round(map.x) + Math.floor((e.clientX - rect.left) / cell) - radiusBlocks;
    const wz = Math.round(map.z) + Math.floor((e.clientY - rect.top) / cell) - radiusBlocks;
    setHoverCoord({ x: wx, z: wz });
  };

  const areaText = map
    ? map.area?.label || (map.inWater ? 'Dưới nước' : map.openSky ? 'Ngoài trời' : 'Trong hang')
    : '';

  const goalSummary = !map
    ? '–'
    : map.task?.requester
      ? map.task.requester
      : map.goal
        ? `X ${Math.round(map.goal.x)}, Z ${Math.round(map.goal.z)}`
        : 'Chưa có';

  return (
    <section
      id="map2d"
      className="rounded-[20px] border border-[#263a30] bg-[#15201b] p-2.5 sm:p-3"
      aria-labelledby="map2d-heading"
    >
      <div className="flex items-center justify-between gap-2 px-1.5 pt-0.5 pb-2.5">
        <h2 id="map2d-heading" className="truncate text-[16px] font-semibold text-[#edf6f0]">
          {map ? map.username : 'Bản đồ quanh bot'}
        </h2>
        <span
          className={`shrink-0 text-[12.5px] font-medium ${
            map?.area?.kind === 'pit_trap'
              ? 'text-[#ff8f88]'
              : map?.inWater
                ? 'text-[#4fe0ff]'
                : map?.openSky === false
                  ? 'text-[#f4c66a]'
                  : 'text-[#8fe388]'
          }`}
        >
          {areaText}
        </span>
      </div>

      <div className="relative mx-auto aspect-square w-full max-w-[460px] overflow-hidden rounded-[14px] bg-[#0a100d]">
        {map ? (
          <>
            <canvas
              ref={canvasRef}
              onPointerMove={handlePointer}
              onPointerDown={handlePointer}
              onPointerLeave={(e) => {
                if (e.pointerType === 'mouse') setHoverCoord(null);
              }}
              className="block h-full w-full cursor-crosshair select-none"
              role="img"
              aria-label="Bản đồ 2D trực tiếp quanh bot"
            />
            <span
              aria-hidden="true"
              className="pointer-events-none absolute top-2 left-1/2 -translate-x-1/2 rounded-full bg-[#0a100d]/85 px-2.5 py-0.5 text-[11.5px] font-medium text-[#edf6f0]"
            >
              Bắc
            </span>
            <div className="absolute right-2 bottom-2 z-10 flex flex-col gap-1">
              <button
                type="button"
                onClick={() => setZoomIdx((i) => Math.max(0, i - 1))}
                disabled={zoomIdx === 0}
                aria-label="Phóng to bản đồ"
                className="flex h-[38px] w-[38px] cursor-pointer items-center justify-center rounded-[11px] border border-[#263a30] bg-[#0a100d]/90 text-[#edf6f0] transition-colors hover:border-[#8fe388] disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => setZoomIdx((i) => Math.min(ZOOM_RADII.length - 1, i + 1))}
                disabled={zoomIdx === ZOOM_RADII.length - 1}
                aria-label="Thu nhỏ bản đồ"
                className="flex h-[38px] w-[38px] cursor-pointer items-center justify-center rounded-[11px] border border-[#263a30] bg-[#0a100d]/90 text-[#edf6f0] transition-colors hover:border-[#8fe388] disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Minus className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
            {hoverCoord ? (
              <div className="pointer-events-none absolute bottom-2 left-2 rounded-[7px] bg-[#0a100d]/90 px-2 py-0.5 font-mono text-[11.5px] tabular-nums text-[#edf6f0]">
                X {hoverCoord.x}, Z {hoverCoord.z}
              </div>
            ) : null}
          </>
        ) : (
          <div className="flex h-full w-full items-center justify-center px-5 text-center text-[12.5px] text-[#93ac9f]">
            {statusKind === 'initializing'
              ? 'Đang chờ bot vào thế giới…'
              : 'Bot đang tắt. Bấm “Bật bot” để xem bản đồ.'}
          </div>
        )}
      </div>

      <ul
        aria-label="Quanh bot và ký hiệu"
        className="mt-2.5 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-[12px] text-[#93ac9f]"
      >
        <li className="inline-flex items-center gap-1.5">
          <span className="h-[9px] w-[9px] rounded-[2px] bg-[#ff5a50]" aria-hidden="true" />
          Zombie {map ? <strong className="font-mono text-[#edf6f0]">{entitySummary.zombies}</strong> : null}
        </li>
        <li className="inline-flex items-center gap-1.5">
          <span className="h-[9px] w-[9px] rounded-[2px] bg-[#c4f45c]" aria-hidden="true" />
          Creeper {map ? <strong className="font-mono text-[#edf6f0]">{entitySummary.creepers}</strong> : null}
        </li>
        <li className="inline-flex items-center gap-1.5">
          <span className="h-[9px] w-[9px] rounded-[2px] bg-[#4fe0ff]" aria-hidden="true" />
          Người {map ? <strong className="font-mono text-[#edf6f0]">{entitySummary.players}</strong> : null}
        </li>
        <li className="inline-flex items-center gap-1.5">
          <span className="h-[9px] w-[9px] rounded-[2px] bg-[#ffc63d]" aria-hidden="true" />
          Mốc
        </li>
        <li className="inline-flex items-center gap-1.5">
          <span className="h-[9px] w-[9px] rounded-[2px] bg-[#f06be0]" aria-hidden="true" />
          Đích
        </li>
      </ul>

      <div className="mt-3.5 grid grid-cols-2 gap-3.5 px-1.5">
        <PipBar value={map ? map.health : null} color="hp" label="Máu" />
        <PipBar value={map ? map.food : null} color="food" label="Độ no" />
      </div>

      <dl className="mt-3 grid grid-cols-3 gap-1.5">
        <div className="min-w-0 rounded-[12px] bg-[#0a100d] px-1.5 py-2 text-center">
          <dt className="truncate text-[11px] text-[#93ac9f]">Tọa độ X Y Z</dt>
          <dd className="truncate font-mono text-[13px] font-medium tabular-nums text-[#edf6f0]">
            {map ? `${Math.round(map.x)} ${Math.round(map.y)} ${Math.round(map.z)}` : '–'}
          </dd>
        </div>
        <div className="min-w-0 rounded-[12px] bg-[#0a100d] px-1.5 py-2 text-center">
          <dt className="truncate text-[11px] text-[#93ac9f]">Hướng nhìn</dt>
          <dd className="truncate text-[13px] font-medium text-[#edf6f0]">
            {map ? getCardinalLabel(map.yaw) : '–'}
          </dd>
        </div>
        <div className="min-w-0 rounded-[12px] bg-[#0a100d] px-1.5 py-2 text-center">
          <dt className="truncate text-[11px] text-[#93ac9f]">Đang tới</dt>
          <dd className="truncate text-[13px] font-medium text-[#edf6f0]">{goalSummary}</dd>
        </div>
      </dl>
    </section>
  );
});
