/**
 * Tiny synthesizer for UI sounds. Everything is generated with the Web Audio
 * API at play time: no audio files, nothing to license, nothing to download.
 *
 * The AudioContext is created lazily on the first user gesture (browsers
 * refuse to start audio before one). Sounds requested before that are
 * silently skipped.
 */

export type SoundName = "click" | "ignite" | "connected" | "disconnect" | "error";

const clamp01 = (v: number) => Math.min(1, Math.max(0, Number.isFinite(v) ? v : 0));

class SoundEngine {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private noise: AudioBuffer | null = null;
  private enabled = true;
  private volume = 0.6;
  private armed = false;

  /** Prepare to create the AudioContext on the first pointer or key press. */
  armOnFirstGesture(): void {
    if (this.armed || typeof window === "undefined") return;
    this.armed = true;
    const unlock = () => {
      window.removeEventListener("pointerdown", unlock, true);
      window.removeEventListener("keydown", unlock, true);
      this.ensureContext();
    };
    window.addEventListener("pointerdown", unlock, true);
    window.addEventListener("keydown", unlock, true);
  }

  configure(enabled: boolean, volume: number): void {
    this.enabled = enabled;
    this.volume = clamp01(volume);
    if (this.ctx && this.master) {
      this.master.gain.setTargetAtTime(this.gainFor(this.volume), this.ctx.currentTime, 0.02);
    }
  }

  play(name: SoundName): void {
    if (!this.enabled || this.volume <= 0) return;
    const ctx = this.ctx;
    const out = this.master;
    if (!ctx || !out) return;
    if (ctx.state === "suspended") void ctx.resume();
    const t = ctx.currentTime + 0.01;
    try {
      switch (name) {
        case "click":
          this.click(ctx, out, t);
          break;
        case "ignite":
          this.ignite(ctx, out, t);
          break;
        case "connected":
          this.chord(ctx, out, t);
          break;
        case "disconnect":
          this.fall(ctx, out, t);
          break;
        case "error":
          this.buzz(ctx, out, t);
          break;
      }
    } catch (error) {
      // Audio is decoration; never let it break the UI.
      console.warn("[cinderhash] sound failed:", error);
    }
  }

  /** Perceptual-ish curve: the slider feels linear to the ear. */
  private gainFor(volume: number): number {
    return 0.5 * volume * volume;
  }

  private ensureContext(): void {
    if (this.ctx) {
      if (this.ctx.state === "suspended") void this.ctx.resume();
      return;
    }
    if (typeof AudioContext === "undefined") return;
    try {
      const ctx = new AudioContext({ latencyHint: "interactive" });
      const master = ctx.createGain();
      master.gain.value = this.gainFor(this.volume);
      // Gentle limiter so overlapping sounds never clip.
      const limiter = ctx.createDynamicsCompressor();
      limiter.threshold.value = -12;
      limiter.ratio.value = 6;
      master.connect(limiter).connect(ctx.destination);
      this.ctx = ctx;
      this.master = master;
    } catch (error) {
      console.warn("[cinderhash] audio unavailable:", error);
    }
  }

  private envelope(ctx: AudioContext, t: number, peak: number, attack: number, release: number): GainNode {
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(peak, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + attack + release);
    return g;
  }

  private noiseBuffer(ctx: AudioContext): AudioBuffer {
    if (this.noise) return this.noise;
    const length = Math.floor(ctx.sampleRate * 1.2);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) data[i] = Math.random() * 2 - 1;
    this.noise = buffer;
    return buffer;
  }

  /** Soft, short tick for UI interactions. */
  private click(ctx: AudioContext, out: AudioNode, t: number): void {
    const osc = ctx.createOscillator();
    osc.type = "sine";
    osc.frequency.setValueAtTime(1250, t);
    osc.frequency.exponentialRampToValueAtTime(720, t + 0.05);
    const env = this.envelope(ctx, t, 0.16, 0.004, 0.06);
    osc.connect(env).connect(out);
    osc.start(t);
    osc.stop(t + 0.08);
  }

  /** Rising breath of air into a coal: filtered noise sweep plus a climbing tone. */
  private ignite(ctx: AudioContext, out: AudioNode, t: number): void {
    const dur = 1.0;

    const noise = ctx.createBufferSource();
    noise.buffer = this.noiseBuffer(ctx);
    const band = ctx.createBiquadFilter();
    band.type = "bandpass";
    band.Q.value = 1.4;
    band.frequency.setValueAtTime(350, t);
    band.frequency.exponentialRampToValueAtTime(2600, t + dur);
    const noiseEnv = this.envelope(ctx, t, 0.11, 0.35, dur - 0.25);
    noise.connect(band).connect(noiseEnv).connect(out);
    noise.start(t);
    noise.stop(t + dur + 0.2);

    const osc = ctx.createOscillator();
    osc.type = "sawtooth";
    osc.frequency.setValueAtTime(110, t);
    osc.frequency.exponentialRampToValueAtTime(330, t + dur);
    const low = ctx.createBiquadFilter();
    low.type = "lowpass";
    low.frequency.setValueAtTime(300, t);
    low.frequency.exponentialRampToValueAtTime(1800, t + dur);
    const oscEnv = this.envelope(ctx, t, 0.07, 0.4, dur - 0.3);
    osc.connect(low).connect(oscEnv).connect(out);
    osc.start(t);
    osc.stop(t + dur + 0.2);
  }

  /** Warm, slightly strummed major chord: the "you're through" moment. */
  private chord(ctx: AudioContext, out: AudioNode, t: number): void {
    const notes = [293.66, 369.99, 440.0, 587.33]; // D4 F#4 A4 D5
    const low = ctx.createBiquadFilter();
    low.type = "lowpass";
    low.frequency.value = 2600;
    low.connect(out);
    notes.forEach((freq, i) => {
      const start = t + i * 0.045;
      for (const [type, detune, peak] of [
        ["sine", -4, 0.09],
        ["triangle", 4, 0.05],
      ] as const) {
        const osc = ctx.createOscillator();
        osc.type = type;
        osc.frequency.value = freq;
        osc.detune.value = detune;
        const env = this.envelope(ctx, start, peak, 0.025, 1.7);
        osc.connect(env).connect(low);
        osc.start(start);
        osc.stop(start + 1.8);
      }
    });
  }

  /** Falling tone: the ember cooling down. */
  private fall(ctx: AudioContext, out: AudioNode, t: number): void {
    const osc = ctx.createOscillator();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(520, t);
    osc.frequency.exponentialRampToValueAtTime(150, t + 0.5);
    const low = ctx.createBiquadFilter();
    low.type = "lowpass";
    low.frequency.value = 1600;
    const env = this.envelope(ctx, t, 0.14, 0.02, 0.5);
    osc.connect(low).connect(env).connect(out);
    osc.start(t);
    osc.stop(t + 0.6);
  }

  /** Two short low buzzes. */
  private buzz(ctx: AudioContext, out: AudioNode, t: number): void {
    const low = ctx.createBiquadFilter();
    low.type = "lowpass";
    low.frequency.value = 520;
    low.connect(out);
    for (const offset of [0, 0.16]) {
      const osc = ctx.createOscillator();
      osc.type = "sawtooth";
      osc.frequency.value = 98;
      const env = this.envelope(ctx, t + offset, 0.2, 0.01, 0.11);
      osc.connect(env).connect(low);
      osc.start(t + offset);
      osc.stop(t + offset + 0.14);
    }
  }
}

export const sound = new SoundEngine();
