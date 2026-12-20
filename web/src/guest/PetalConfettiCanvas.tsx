import { useEffect, useRef } from "react";
import {
  createConfettiParticles,
  MAX_CONFETTI_DURATION_MS,
  MAX_CONFETTI_PARTICLES,
  updateSlowFrameStreak,
} from "./delightUtils";

export function PetalConfettiCanvas({
  active,
  reducedMotion,
}: {
  active: boolean;
  reducedMotion: boolean;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    if (!active || reducedMotion) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const width = window.innerWidth;
    const height = window.innerHeight;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const particles = createConfettiParticles(width, height, MAX_CONFETTI_PARTICLES);
    let rafId = 0;
    let startTime = performance.now();
    let lastTime = startTime;
    let paused = document.visibilityState === "hidden";
    let slowStreak = 0;

    function clearCanvas() {
      ctx?.clearRect(0, 0, width, height);
    }

    function onVisibilityChange() {
      if (document.visibilityState === "hidden") {
        paused = true;
        if (rafId) cancelAnimationFrame(rafId);
      } else {
        paused = false;
        lastTime = performance.now();
        rafId = requestAnimationFrame(tick);
      }
    }

    function tick(now: number) {
      if (paused) return;
      const elapsed = now - startTime;
      const deltaMs = now - lastTime;
      lastTime = now;

      const slow = updateSlowFrameStreak(slowStreak, deltaMs);
      slowStreak = slow.nextStreak;
      if (slow.abort || elapsed >= MAX_CONFETTI_DURATION_MS) {
        clearCanvas();
        return;
      }

      const dt = Math.min(0.05, deltaMs / 1000);
      const fade = elapsed > MAX_CONFETTI_DURATION_MS * 0.7
        ? Math.max(0, 1 - (elapsed - MAX_CONFETTI_DURATION_MS * 0.7) / (MAX_CONFETTI_DURATION_MS * 0.3))
        : 1;

      ctx!.clearRect(0, 0, width, height);
      ctx!.globalAlpha = fade;

      for (const p of particles) {
        p.vy += 420 * dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.rot += p.vRot * dt;

        ctx!.save();
        ctx!.translate(p.x, p.y);
        ctx!.rotate(p.rot);
        ctx!.fillStyle = p.color;
        if (p.isPetal) {
          ctx!.beginPath();
          ctx!.ellipse(0, 0, p.size * 0.85, p.size * 0.45, 0, 0, Math.PI * 2);
          ctx!.fill();
        } else {
          ctx!.fillRect(-p.size * 0.5, -p.size * 0.3, p.size, p.size * 0.6);
        }
        ctx!.restore();
      }
      ctx!.globalAlpha = 1;
      rafId = requestAnimationFrame(tick);
    }

    document.addEventListener("visibilitychange", onVisibilityChange);
    if (!paused) {
      rafId = requestAnimationFrame(tick);
    }

    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      if (rafId) cancelAnimationFrame(rafId);
      clearCanvas();
    };
  }, [active, reducedMotion]);

  if (!active || reducedMotion) return null;

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-40 h-full w-full"
    />
  );
}
