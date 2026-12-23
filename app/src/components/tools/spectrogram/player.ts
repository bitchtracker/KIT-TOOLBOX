// Gapless playback of the decoded PCM session through Web Audio: chunks are fetched with vizRaw and queued
// ahead of the clock, so any codec/container the decoder handles plays, with seek and selection looping.
import { vizRaw } from "./api";
import { loopRepeats, tileInto, usableLoop } from "./looplan";

const CHUNK = 1 << 19; // frames per scheduled buffer
const AHEAD = 6; // seconds kept queued

/** `wrap` > 0: the buffer is a loop of `wrap` frames repeated, so the audible frame wraps around. */
interface Seg { t0: number; f0: number; n: number; wrap?: number }

export class Player {
  private ctx: AudioContext | null = null;
  private gain: GainNode | null = null;
  private segs: Seg[] = [];
  private sources = new Set<AudioBufferSourceNode>();
  private gen = 0;
  private pumping = false;
  private finished = false;
  private nextFrame = 0;
  private nextTime = 0;
  private limit = 0;
  private loop: { start: number; end: number } | null = null;
  private timer: ReturnType<typeof setInterval> | undefined;
  private endTimer: ReturnType<typeof setTimeout> | undefined;
  private cache: { start: number; n: number; buf: AudioBuffer } | null = null;
  playing = false;
  volume = 1;

  constructor(private id: string, private rate: number, private channels: number, private onEnd: () => void) {}

  setVolume(v: number) {
    this.volume = v;
    if (this.gain) this.gain.gain.value = v;
  }

  /** Play frames [from, end); with `loop` the range [loop.start, loop.end) repeats until pause(). */
  async play(from: number, end: number, loop: { start: number; end: number } | null) {
    this.halt();
    const my = ++this.gen;
    if (!this.ctx) {
      this.ctx = new AudioContext();
      this.gain = this.ctx.createGain();
      this.gain.gain.value = this.volume;
      this.gain.connect(this.ctx.destination);
    }
    await this.ctx.resume();
    if (my !== this.gen) return;
    this.playing = true;
    this.finished = false;
    this.segs = [];
    this.nextFrame = Math.max(0, Math.floor(from));
    this.nextTime = this.ctx.currentTime + 0.06;
    this.limit = Math.floor(end);
    this.loop = usableLoop(loop, this.rate);
    await this.pump(my);
    if (my === this.gen) this.timer = setInterval(() => void this.pump(my), 300);
  }

  private async pump(my: number) {
    if (this.pumping || !this.ctx) return;
    this.pumping = true;
    try {
      while (my === this.gen && !this.finished && this.nextTime - this.ctx.currentTime < AHEAD) {
        if (this.nextFrame >= this.limit) {
          if (!this.loop) { this.finished = true; break; }
          this.nextFrame = this.loop.start;
          this.limit = this.loop.end;
        }
        const start = this.nextFrame;
        const len = this.limit - start;
        // A short loop is tiled into one buffer of >= CHUNK frames: one node per pass would be thousands per second.
        const tile = this.loop !== null && start === this.loop.start && this.limit === this.loop.end && len < CHUNK ? loopRepeats(len, CHUNK) : 1;
        const n = tile > 1 ? len * tile : Math.min(CHUNK, len);
        const buf = tile > 1 ? await this.loadTiled(start, len, tile) : await this.load(start, n);
        if (my !== this.gen || !this.ctx || !this.gain) return;
        const t = Math.max(this.nextTime, this.ctx.currentTime + 0.02);
        const src = this.ctx.createBufferSource();
        src.buffer = buf;
        src.connect(this.gain);
        src.onended = () => this.sources.delete(src);
        src.start(t);
        this.sources.add(src);
        this.segs.push(tile > 1 ? { t0: t, f0: start, n, wrap: len } : { t0: t, f0: start, n });
        this.nextTime = t + n / this.rate;
        this.nextFrame = start + (tile > 1 ? len : n);
      }
      if (my === this.gen && this.finished && !this.endTimer) {
        const wait = Math.max(0, (this.nextTime - this.ctx.currentTime) * 1000);
        this.endTimer = setTimeout(() => {
          if (my !== this.gen) return;
          this.halt();
          this.onEnd();
        }, wait);
      }
    } finally {
      this.pumping = false;
    }
  }

  private async load(start: number, n: number): Promise<AudioBuffer> {
    const c = this.cache;
    if (c && c.start === start && c.n === n) return c.buf;
    const raw = await vizRaw(this.id, start, n);
    const buf = new AudioBuffer({ length: n, numberOfChannels: this.channels, sampleRate: this.rate });
    for (let ch = 0; ch < this.channels; ch++) {
      const out = buf.getChannelData(ch);
      for (let i = 0; i < n; i++) out[i] = raw[i * this.channels + ch] / 32768;
    }
    this.cache = { start, n, buf };
    return buf;
  }

  private async loadTiled(start: number, len: number, reps: number): Promise<AudioBuffer> {
    const one = await this.load(start, len);
    const buf = new AudioBuffer({ length: len * reps, numberOfChannels: this.channels, sampleRate: this.rate });
    for (let ch = 0; ch < this.channels; ch++) tileInto(buf.getChannelData(ch), one.getChannelData(ch), reps);
    return buf;
  }

  /** Frame currently audible, or null when not playing. */
  position(): number | null {
    if (!this.playing || !this.ctx) return null;
    const now = this.ctx.currentTime;
    let seg: Seg | undefined;
    for (const s of this.segs) if (s.t0 <= now) seg = s;
    if (!seg) return this.segs[0]?.f0 ?? this.nextFrame;
    // forget segments that are long over
    while (this.segs.length > 2 && this.segs[1].t0 <= now - 1) this.segs.shift();
    const played = Math.min(seg.n, Math.max(0, (now - seg.t0) * this.rate));
    return seg.f0 + (seg.wrap ? played % seg.wrap : played);
  }

  private halt() {
    this.gen++;
    this.playing = false;
    clearInterval(this.timer);
    clearTimeout(this.endTimer);
    this.endTimer = undefined;
    this.pumping = false;
    for (const s of this.sources) {
      try { s.stop(); } catch { /* not started */ }
      s.disconnect();
    }
    this.sources.clear();
  }

  /** Stop and return the position that was playing. */
  pause(): number | null {
    const p = this.position();
    this.halt();
    return p;
  }

  dispose() {
    this.halt();
    void this.ctx?.close();
    this.ctx = null;
    this.cache = null;
  }
}
