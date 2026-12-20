export const MAX_CONFETTI_PARTICLES = 60;
export const MAX_CONFETTI_DURATION_MS = 2300;
export const SLOW_FRAME_THRESHOLD_MS = 40;
export const MAX_CONSECUTIVE_SLOW_FRAMES = 3;

const COLORS = ["#F29F24", "#D4AF37", "#E8A8B4", "#B8533C", "#FFF6E8"] as const;

export interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  rot: number;
  vRot: number;
  color: string;
  isPetal: boolean;
}

export function createConfettiParticles(
  width: number,
  height: number,
  count = MAX_CONFETTI_PARTICLES
): Particle[] {
  const capped = Math.min(MAX_CONFETTI_PARTICLES, Math.max(0, count));
  const list: Particle[] = [];
  for (let i = 0; i < capped; i++) {
    const angle = -Math.PI / 2 + (Math.random() - 0.5) * 1.6;
    const speed = 180 + Math.random() * 260;
    list.push({
      x: width * (0.2 + Math.random() * 0.6),
      y: height * 0.42,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed - 40,
      size: 5 + Math.random() * 5,
      rot: Math.random() * Math.PI * 2,
      vRot: (Math.random() - 0.5) * 8,
      color: COLORS[i % COLORS.length],
      isPetal: i % 2 === 0,
    });
  }
  return list;
}

export function updateSlowFrameStreak(
  streak: number,
  frameDeltaMs: number
): { nextStreak: number; abort: boolean } {
  if (frameDeltaMs > SLOW_FRAME_THRESHOLD_MS) {
    const nextStreak = streak + 1;
    return { nextStreak, abort: nextStreak >= MAX_CONSECUTIVE_SLOW_FRAMES };
  }
  return { nextStreak: 0, abort: false };
}

export function getNextTrapElement<T>(
  focusables: ReadonlyArray<T>,
  currentActive: T | null,
  shiftKey: boolean
): T | null {
  if (focusables.length === 0) return null;
  const idx = currentActive ? focusables.indexOf(currentActive) : -1;
  if (shiftKey) {
    if (idx <= 0) return focusables[focusables.length - 1];
    return focusables[idx - 1];
  }
  if (idx < 0 || idx >= focusables.length - 1) return focusables[0];
  return focusables[idx + 1];
}
