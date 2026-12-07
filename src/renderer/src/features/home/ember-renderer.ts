/**
 * Canvas 2D renderer for the ember core. Framework-free on purpose: React
 * only tells it the mode / throughput, the loop runs on its own.
 *
 *  idle          dim coal, faint glowing cracks, slow drifting ash
 *  connecting    cinders spiral inward, the coal heats from the rim
 *  connected     cools into a steady mint ring; pulse follows throughput
 *  disconnecting mint fades, back towards coal
 *  error         red flash + sparks, then fades back to coal
 *
 * Performance: glows are pre-rendered sprites blitted with drawImage
 * (no shadowBlur), < 150 particles, the loop stops when the window is
 * hidden and never starts under prefers-reduced-motion (static frame).
 */

export type CoreMode = "idle" | "connecting" | "connected" | "disconnecting" | "error";

type RGB = readonly [number, number, number];

const TAU = Math.PI * 2;
const EMBER: RGB = [255, 106, 61];
const ROSE: RGB = [226, 58, 110];
const MINT: RGB = [79, 224, 181];
const DANGER: RGB = [255, 84, 112];
const HOT: RGB = [255, 178, 122];
const ASH: RGB = [154, 143, 160];

const rgba = (c: RGB, a: number) => `rgba(${c[0]},${c[1]},${c[2]},${Math.max(0, Math.min(1, a))})`;
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const rand = (min: number, max: number) => min + Math.random() * (max - min);

type SpriteName = "ember" | "rose" | "mint" | "danger" | "hot";

interface AshMote {
  x: number;
  y: number;
  vy: number;
  phase: number;
  size: number;
  alpha: number;
  glowing: boolean;
}

interface Cinder {
  angle: number;
  radius: number;
  x: number;
  y: number;
  px: number;
  py: number;
  inward: number;
  spin: number;
  size: number;
  age: number;
  rose: boolean;
}

interface Orbiter {
  angle: number;
  radius: number;
  speed: number;
  size: number;
  phase: number;
}

interface Spark {
  x: number;
  y: number;
  vx: number;
  vy: number;
  age: number;
  life: number;
  size: number;
  sprite: SpriteName;
}

/** Deterministic PRNG so the coal's cracks look the same every launch. */
function mulberry32(seed: number) {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Short, jagged veins in the outer part of the coal (unit coordinates).
 * The centre stays clean so the label on top of it stays readable.
 */
function makeCracks(): Array<Array<readonly [number, number]>> {
  const random = mulberry32(0xc1d3);
  const cracks: Array<Array<readonly [number, number]>> = [];
  const count = 9;
  for (let i = 0; i < count; i++) {
    const start = (i / count) * TAU + random() * 0.5;
    let dist = 0.5 + random() * 0.22;
    let x = Math.cos(start) * dist;
    let y = Math.sin(start) * dist;
    // Mostly along the rim, drifting outwards.
    let heading = start + (random() < 0.5 ? 1 : -1) * (0.9 + random() * 0.5);
    const points: Array<readonly [number, number]> = [[x, y]];
    const steps = 3 + Math.floor(random() * 3);
    for (let s = 0; s < steps; s++) {
      const len = 0.06 + random() * 0.08;
      heading += (random() - 0.5) * 1.3;
      x += Math.cos(heading) * len;
      y += Math.sin(heading) * len;
      dist = Math.hypot(x, y);
      if (dist > 0.93 || dist < 0.42) break;
      points.push([x, y]);
    }
    if (points.length > 1) cracks.push(points);
  }
  return cracks;
}

function makeSprite(color: RGB): HTMLCanvasElement {
  const size = 128;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  g.addColorStop(0, rgba(color, 1));
  g.addColorStop(0.18, rgba(color, 0.62));
  g.addColorStop(0.45, rgba(color, 0.2));
  g.addColorStop(0.72, rgba(color, 0.05));
  g.addColorStop(1, rgba(color, 0));
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  return canvas;
}

export interface EmberRendererOptions {
  /** Core radius in CSS pixels. */
  radius: number;
  mode: CoreMode;
  reducedMotion: boolean;
}

export class EmberRenderer {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly sprites: Record<SpriteName, HTMLCanvasElement>;
  private readonly cracks = makeCracks();
  private readonly resizeObserver: ResizeObserver;

  private R: number;
  private w = 0;
  private h = 0;
  private dpr = 1;
  private cx = 0;
  private cy = 0;

  private mode: CoreMode;
  private modeTime = 0;
  private time = 0;
  private heat = 0;
  private kick = 0;
  private cool = 0;
  private ashLevel = 1;
  private flash = 0;
  private bloom = 0;
  private hover = 0;
  private hoverTarget = 0;
  private intensity = 0;
  private intensityTarget = 0;
  private pulse = 0;
  private spawnDebt = 0;

  private ash: AshMote[] = [];
  private cinders: Cinder[] = [];
  private orbiters: Orbiter[] = [];
  private sparks: Spark[] = [];

  private reduced: boolean;
  private running = false;
  private raf = 0;
  private last = 0;

  constructor(canvas: HTMLCanvasElement, options: EmberRendererOptions) {
    const ctx = canvas.getContext("2d", { alpha: true });
    if (!ctx) throw new Error("2D canvas unavailable");
    this.canvas = canvas;
    this.ctx = ctx;
    this.R = options.radius;
    this.mode = options.mode;
    this.reduced = options.reducedMotion;
    this.sprites = {
      ember: makeSprite(EMBER),
      rose: makeSprite(ROSE),
      mint: makeSprite(MINT),
      danger: makeSprite(DANGER),
      hot: makeSprite(HOT),
    };
    this.resize();
    this.snapToMode();
    if (!this.reduced) this.seedParticles();

    this.resizeObserver = new ResizeObserver(() => {
      this.resize();
      if (!this.running) this.draw();
    });
    this.resizeObserver.observe(canvas);
    document.addEventListener("visibilitychange", this.onVisibility);

    this.draw();
    this.start();
  }

  destroy(): void {
    this.stop();
    this.resizeObserver.disconnect();
    document.removeEventListener("visibilitychange", this.onVisibility);
  }

  setMode(mode: CoreMode): void {
    if (mode === this.mode) return;
    const prev = this.mode;
    this.mode = mode;
    this.modeTime = 0;
    if (this.reduced) {
      this.snapToMode();
      this.draw();
      return;
    }
    if (mode === "error") {
      this.flash = 1;
      this.burst(18, ["danger", "ember"]);
    }
    if (mode === "connected" && prev === "connecting") {
      this.bloom = 1;
      this.burst(10, ["mint"]);
    }
  }

  /** 0..1 activity level derived from throughput. */
  setIntensity(value: number): void {
    this.intensityTarget = clamp01(value);
    if (this.reduced) {
      this.intensity = this.intensityTarget;
    }
  }

  setHover(active: boolean): void {
    this.hoverTarget = active ? 1 : 0;
    if (this.reduced) {
      this.hover = this.hoverTarget;
      this.draw();
    }
  }

  setReducedMotion(reduced: boolean): void {
    if (reduced === this.reduced) return;
    this.reduced = reduced;
    if (reduced) {
      this.stop();
      this.ash = [];
      this.cinders = [];
      this.orbiters = [];
      this.sparks = [];
      this.snapToMode();
      this.draw();
    } else {
      this.seedParticles();
      this.start();
    }
  }

  /* ------------------------------------------------------------ loop */

  private readonly onVisibility = () => {
    if (document.hidden) this.stop();
    else this.start();
  };

  private start(): void {
    if (this.running || this.reduced || document.hidden) return;
    this.running = true;
    this.last = performance.now();
    this.raf = requestAnimationFrame(this.frame);
  }

  private stop(): void {
    this.running = false;
    cancelAnimationFrame(this.raf);
  }

  private readonly frame = (now: number) => {
    if (!this.running) return;
    const dt = Math.min(0.05, Math.max(0, (now - this.last) / 1000));
    this.last = now;
    if (window.devicePixelRatio !== this.dpr) this.resize();
    this.step(dt);
    this.draw();
    this.raf = requestAnimationFrame(this.frame);
  };

  private resize(): void {
    const rect = this.canvas.getBoundingClientRect();
    this.dpr = Math.min(2.5, window.devicePixelRatio || 1);
    this.w = Math.max(1, rect.width);
    this.h = Math.max(1, rect.height);
    this.canvas.width = Math.round(this.w * this.dpr);
    this.canvas.height = Math.round(this.h * this.dpr);
    this.cx = this.w / 2;
    this.cy = this.h / 2;
  }

  /* --------------------------------------------------------- physics */

  private targets(): { heat: number; cool: number; ash: number } {
    switch (this.mode) {
      case "idle":
        return { heat: 0, cool: 0, ash: 1 };
      case "connecting":
        return {
          heat: this.reduced ? 0.8 : 0.35 + 0.6 * Math.min(1, this.modeTime / 2.6),
          cool: 0,
          ash: 0.3,
        };
      case "connected":
        return { heat: 0, cool: 1, ash: 0 };
      case "disconnecting":
        return { heat: 0.06, cool: 0, ash: 0.6 };
      case "error":
        return { heat: 0, cool: 0, ash: 1 };
    }
  }

  private snapToMode(): void {
    const t = this.targets();
    this.heat = t.heat;
    this.cool = t.cool;
    this.ashLevel = t.ash;
    this.flash = 0;
    this.bloom = 0;
    this.kick = 0;
  }

  private seedParticles(): void {
    this.ash = Array.from({ length: 34 }, () => this.newAsh(true));
    this.orbiters = Array.from({ length: 12 }, () => ({
      angle: rand(0, TAU),
      radius: this.R * rand(1.14, 1.4),
      speed: rand(0.12, 0.3) * (Math.random() < 0.5 ? -1 : 1),
      size: rand(1.8, 3.2),
      phase: rand(0, TAU),
    }));
  }

  private newAsh(anywhere: boolean): AshMote {
    return {
      x: this.cx + rand(-0.5, 0.5) * this.w,
      y: anywhere ? rand(0, this.h) : this.h + rand(2, 24),
      vy: -rand(5, 15),
      phase: rand(0, TAU),
      size: rand(0.6, 1.7),
      alpha: rand(0.18, 0.5),
      glowing: Math.random() < 0.16,
    };
  }

  private burst(count: number, sprites: readonly SpriteName[]): void {
    for (let i = 0; i < count; i++) {
      const angle = rand(0, TAU);
      const speed = rand(50, 150);
      this.sparks.push({
        x: this.cx + Math.cos(angle) * this.R,
        y: this.cy + Math.sin(angle) * this.R,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        age: 0,
        life: rand(0.45, 0.9),
        size: rand(2, 3.6),
        sprite: sprites[i % sprites.length] ?? "ember",
      });
    }
  }

  private step(dt: number): void {
    this.time += dt;
    this.modeTime += dt;
    const ease = (rate: number) => 1 - Math.exp(-dt * rate);
    const t = this.targets();

    this.heat += (t.heat - this.heat) * ease(this.mode === "connecting" ? 2.4 : 1.7);
    this.cool += (t.cool - this.cool) * ease(this.mode === "connected" ? 1.5 : 3.2);
    this.ashLevel += (t.ash - this.ashLevel) * ease(1.2);
    this.hover += (this.hoverTarget - this.hover) * ease(9);
    this.intensity += (this.intensityTarget - this.intensity) * ease(1.4);
    this.kick = Math.max(0, this.kick - dt * 0.9);
    this.flash = Math.max(0, this.flash - dt * 1.5);
    this.bloom = Math.max(0, this.bloom - dt * 0.85);
    this.pulse += dt * (0.3 + this.intensity * 1.25);

    // Ash drifts up and wobbles sideways.
    for (const mote of this.ash) {
      mote.y += mote.vy * dt;
      mote.x += Math.sin(this.time * 0.6 + mote.phase) * 7 * dt;
      if (mote.y < -6) Object.assign(mote, this.newAsh(false));
    }

    // Cinders spawn while connecting and spiral into the core.
    if (this.mode === "connecting") {
      this.spawnDebt += dt * 34;
      while (this.spawnDebt >= 1 && this.cinders.length < 110) {
        this.spawnDebt -= 1;
        const angle = rand(0, TAU);
        const radius = this.R * rand(1.7, 2.9);
        const x = this.cx + Math.cos(angle) * radius;
        const y = this.cy + Math.sin(angle) * radius * 0.94;
        this.cinders.push({
          angle,
          radius,
          x,
          y,
          px: x,
          py: y,
          inward: rand(16, 34),
          spin: rand(0.75, 1.25),
          size: rand(1.4, 2.6),
          age: 0,
          rose: Math.random() < 0.4,
        });
      }
    } else {
      this.spawnDebt = 0;
    }
    const reach = this.R * 1.9;
    this.cinders = this.cinders.filter((c) => {
      const closeness = clamp01(1 - (c.radius - this.R) / reach);
      c.radius -= (c.inward + 150 * closeness * closeness) * dt;
      c.angle += ((c.spin * this.R * 1.5) / Math.max(c.radius, this.R * 0.6)) * dt;
      c.px = c.x;
      c.py = c.y;
      c.x = this.cx + Math.cos(c.angle) * c.radius;
      c.y = this.cy + Math.sin(c.angle) * c.radius * 0.94;
      c.age += dt;
      if (c.radius <= this.R) {
        this.kick = Math.min(0.18, this.kick + 0.012);
        return false;
      }
      return true;
    });

    for (const o of this.orbiters) {
      o.angle += o.speed * (1 + this.intensity * 3.2) * dt;
    }

    this.sparks = this.sparks.filter((s) => {
      s.age += dt;
      s.x += s.vx * dt;
      s.y += s.vy * dt;
      s.vx *= 1 - dt * 2.2;
      s.vy = s.vy * (1 - dt * 2.2) + 30 * dt;
      return s.age < s.life;
    });
  }

  /* ---------------------------------------------------------- render */

  private glow(sprite: SpriteName, x: number, y: number, radius: number, alpha: number): void {
    if (alpha <= 0.003 || radius <= 0) return;
    this.ctx.globalAlpha = Math.min(1, alpha);
    this.ctx.drawImage(this.sprites[sprite], x - radius, y - radius, radius * 2, radius * 2);
  }

  private ring(radius: number, width: number, style: string | CanvasGradient, alpha: number): void {
    if (alpha <= 0.003) return;
    const { ctx } = this;
    ctx.globalAlpha = Math.min(1, alpha);
    ctx.lineWidth = width;
    ctx.strokeStyle = style;
    ctx.beginPath();
    ctx.arc(this.cx, this.cy, radius, 0, TAU);
    ctx.stroke();
  }

  private draw(): void {
    const { ctx, cx, cy, R } = this;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
    ctx.clearRect(0, 0, this.w, this.h);

    const heat = clamp01(this.heat + this.kick);
    const cool = this.cool;
    const breath = 0.5 + 0.5 * Math.sin(this.time * 0.9);
    const amp = 0.3 + 0.7 * this.intensity;
    const beat = 0.5 + 0.5 * Math.sin(this.pulse * TAU);
    const coalness = (1 - heat) * (1 - cool);

    // Ash behind everything.
    for (const mote of this.ash) {
      const edge = clamp01(Math.min(mote.y / 40, (this.h - mote.y) / 40));
      const a = mote.alpha * this.ashLevel * edge;
      if (a <= 0.01) continue;
      if (mote.glowing) {
        ctx.globalCompositeOperation = "lighter";
        this.glow("ember", mote.x, mote.y, mote.size * 4, a * 0.5);
        ctx.globalCompositeOperation = "source-over";
      }
      ctx.globalAlpha = a;
      ctx.fillStyle = rgba(mote.glowing ? HOT : ASH, 1);
      ctx.beginPath();
      ctx.arc(mote.x, mote.y, mote.size, 0, TAU);
      ctx.fill();
    }

    // Outer glows.
    ctx.globalCompositeOperation = "lighter";
    const warm = (0.2 + 0.07 * breath) * coalness + heat * 0.85 + this.hover * 0.16 * (1 - cool);
    this.glow("ember", cx, cy, R * (1.5 + heat * 0.75 + this.hover * 0.1), warm * 0.5);
    this.glow("rose", cx, cy, R * (1.25 + heat * 0.55), heat * 0.42);
    this.glow("mint", cx, cy, R * (1.55 + beat * 0.16 * amp), cool * (0.2 + beat * 0.14 * amp));
    this.glow("danger", cx, cy, R * 2, this.flash * 0.55);

    // Cinders spiralling in, with short tails.
    for (const c of this.cinders) {
      const closeness = clamp01(1 - (c.radius - R) / (R * 1.9));
      const a = clamp01(c.age / 0.35) * (0.45 + 0.55 * closeness);
      const tailX = c.x + (c.px - c.x) * 5;
      const tailY = c.y + (c.py - c.y) * 5;
      ctx.globalAlpha = a * 0.55;
      ctx.strokeStyle = rgba(c.rose ? ROSE : EMBER, 1);
      ctx.lineWidth = c.size * 0.9;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(tailX, tailY);
      ctx.lineTo(c.x, c.y);
      ctx.stroke();
      this.glow(c.rose ? "rose" : "ember", c.x, c.y, c.size * 4.5, a * 0.6);
      this.glow("hot", c.x, c.y, c.size * 1.4, a);
    }

    // Coal body.
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
    let g = ctx.createRadialGradient(cx - R * 0.35, cy - R * 0.4, R * 0.05, cx, cy, R);
    g.addColorStop(0, "#3d3344");
    g.addColorStop(0.6, "#241e28");
    g.addColorStop(1, "#17131a");
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, TAU);
    ctx.fill();

    if (heat > 0.01) {
      // Heats from the rim inwards; the centre stays deep red so the label stays readable.
      g = ctx.createRadialGradient(cx, cy + R * 0.06, R * 0.1, cx, cy, R);
      g.addColorStop(0, "#5a1a2c");
      g.addColorStop(0.6, "#8a2540");
      g.addColorStop(0.86, "#d63f62");
      g.addColorStop(1, "#ff8a55");
      ctx.globalAlpha = heat;
      ctx.fillStyle = g;
      ctx.fill();
    }

    if (cool > 0.01) {
      g = ctx.createRadialGradient(cx, cy - R * 0.15, R * 0.1, cx, cy, R);
      g.addColorStop(0, rgba(MINT, 0.1));
      g.addColorStop(0.72, rgba(MINT, 0.03));
      g.addColorStop(1, rgba(MINT, 0.2));
      ctx.globalAlpha = cool;
      ctx.fillStyle = g;
      ctx.fill();
    }

    // Glowing cracks, clipped to the coal.
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, R - 1, 0, TAU);
    ctx.clip();
    ctx.globalCompositeOperation = "lighter";
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    const crackAlpha = (0.1 + 0.08 * breath + this.hover * 0.16) * coalness + heat * 0.85 + this.flash * 0.3;
    for (const [width, alpha, color] of [
      [3.2, crackAlpha * 0.28, EMBER],
      [1.1, crackAlpha, heat > 0.4 ? HOT : EMBER],
    ] as const) {
      ctx.globalAlpha = clamp01(alpha);
      ctx.lineWidth = width;
      ctx.strokeStyle = rgba(color, 1);
      for (const crack of this.cracks) {
        ctx.beginPath();
        crack.forEach(([x, y], i) => {
          if (i === 0) ctx.moveTo(cx + x * R, cy + y * R);
          else ctx.lineTo(cx + x * R, cy + y * R);
        });
        ctx.stroke();
      }
    }
    ctx.restore();

    // Rings.
    ctx.globalCompositeOperation = "source-over";
    this.ring(R - 0.75, 1.5, "#3b3241", coalness * (1 - this.hover));
    ctx.globalCompositeOperation = "lighter";
    this.ring(R - 0.75, 1.5, rgba(EMBER, 1), this.hover * 0.7 * coalness);
    if (heat > 0.01) {
      const lg = ctx.createLinearGradient(cx - R, cy - R, cx + R, cy + R);
      lg.addColorStop(0, rgba(EMBER, 1));
      lg.addColorStop(1, rgba(ROSE, 1));
      this.ring(R - 1, 1.5 + heat * 2.5, lg, heat);
    }
    if (cool > 0.01) {
      this.ring(R - 1, 2 + beat * amp * 1.6, rgba(MINT, 1), cool * (0.72 + 0.28 * beat));
      const p = this.pulse % 1;
      this.ring(R + p * R * (0.16 + 0.24 * amp), 1.5, rgba(MINT, 1), (1 - p) ** 2 * cool * (0.16 + 0.34 * amp));
    }
    if (this.bloom > 0.01) {
      this.ring(R + (1 - this.bloom) * R * 0.45, 1.5 + this.bloom * 3, rgba(MINT, 1), this.bloom * 0.7);
    }
    if (this.flash > 0.01) {
      this.ring(R - 1, 2.5, rgba(DANGER, 1), this.flash);
    }

    // Mint motes orbiting while connected.
    if (cool > 0.02) {
      for (const o of this.orbiters) {
        const a = cool * (0.3 + 0.3 * Math.sin(this.time * 1.3 + o.phase)) * (0.6 + 0.4 * amp);
        const x = cx + Math.cos(o.angle) * o.radius;
        const y = cy + Math.sin(o.angle) * o.radius;
        this.glow("mint", x, y, o.size * 4, a * 0.6);
        this.glow("mint", x, y, o.size * 1.2, a);
      }
    }

    for (const s of this.sparks) {
      const a = 1 - s.age / s.life;
      this.glow(s.sprite, s.x, s.y, s.size * 4, a * 0.6);
      this.glow("hot", s.x, s.y, s.size * 1.1, a * 0.9);
    }

    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
  }
}
