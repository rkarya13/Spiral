// Small synthesized sound set: engine, rain / road hiss, chimes, impacts.
export class GameAudio {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private engGain: GainNode | null = null;
  private engFilter: BiquadFilterNode | null = null;
  private osc: OscillatorNode[] = [];
  private hissGain: GainNode | null = null;
  private rainGain: GainNode | null = null;
  muted = false;

  start() {
    if (this.ctx) {
      void this.ctx.resume();
      return;
    }
    const AC: typeof AudioContext | undefined =
      window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    try {
      const ctx = new AC();
      this.ctx = ctx;
      const master = ctx.createGain();
      master.gain.value = this.muted ? 0 : 0.6;
      const comp = ctx.createDynamicsCompressor();
      master.connect(comp);
      comp.connect(ctx.destination);
      this.master = master;

      // engine: two detuned saws + sub through a low-pass
      const filter = ctx.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.value = 300;
      filter.Q.value = 1.2;
      const eg = ctx.createGain();
      eg.gain.value = 0;
      filter.connect(eg);
      eg.connect(master);
      const types: OscillatorType[] = ["sawtooth", "sawtooth", "triangle"];
      types.forEach((type, i) => {
        const o = ctx.createOscillator();
        o.type = type;
        o.frequency.value = 50;
        o.detune.value = i === 1 ? 9 : 0;
        const g = ctx.createGain();
        g.gain.value = i === 2 ? 0.9 : 0.35;
        o.connect(g);
        g.connect(filter);
        o.start();
        this.osc.push(o);
      });
      this.engGain = eg;
      this.engFilter = filter;

      // noise bed
      const len = ctx.sampleRate * 2;
      const buf = ctx.createBuffer(1, len, ctx.sampleRate);
      const d = buf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
      const mk = (type: BiquadFilterType, freq: number, q: number) => {
        const src = ctx.createBufferSource();
        src.buffer = buf;
        src.loop = true;
        const f = ctx.createBiquadFilter();
        f.type = type;
        f.frequency.value = freq;
        f.Q.value = q;
        const g = ctx.createGain();
        g.gain.value = 0;
        src.connect(f);
        f.connect(g);
        g.connect(master);
        src.start();
        return g;
      };
      this.rainGain = mk("highpass", 3200, 0.3);
      this.hissGain = mk("bandpass", 1400, 0.5);
    } catch {
      this.ctx = null;
    }
  }

  setMuted(m: boolean) {
    this.muted = m;
    if (this.master && this.ctx) this.master.gain.setTargetAtTime(m ? 0 : 0.6, this.ctx.currentTime, 0.05);
  }

  /** speed 0..1, throttle 0..1, active = in-game */
  update(speed: number, throttle: number, wet: number, active: boolean) {
    const ctx = this.ctx;
    if (!ctx || !this.engGain || !this.engFilter) return;
    const t = ctx.currentTime;
    // fake gearbox
    const gears = 5;
    const g = Math.min(gears - 1, Math.floor(speed * gears * 0.999));
    const inGear = speed * gears - g;
    const rpm = 0.25 + 0.75 * (g === 0 ? inGear : 0.35 + 0.65 * inGear);
    const f = 38 + rpm * 78 + g * 4;
    this.osc[0].frequency.setTargetAtTime(f, t, 0.05);
    this.osc[1].frequency.setTargetAtTime(f * 1.5, t, 0.05);
    this.osc[2].frequency.setTargetAtTime(f * 0.5, t, 0.05);
    this.engFilter.frequency.setTargetAtTime(220 + rpm * 700 + throttle * 500, t, 0.08);
    this.engGain.gain.setTargetAtTime(active ? 0.1 + throttle * 0.09 : 0.03, t, 0.1);
    this.hissGain?.gain.setTargetAtTime(active ? speed * 0.1 * (0.5 + wet) : 0.012, t, 0.15);
    this.rainGain?.gain.setTargetAtTime(0.018 + wet * 0.03, t, 0.3);
  }

  private tone(freq: number, dur: number, type: OscillatorType, vol: number, delay = 0, slide = 0) {
    const ctx = this.ctx;
    if (!ctx || !this.master) return;
    const t = ctx.currentTime + delay;
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(20, freq * slide), t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g);
    g.connect(this.master);
    o.start(t);
    o.stop(t + dur + 0.05);
  }

  private burst(dur: number, vol: number, freq: number) {
    const ctx = this.ctx;
    if (!ctx || !this.master) return;
    const len = Math.floor(ctx.sampleRate * dur);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2.2);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const f = ctx.createBiquadFilter();
    f.type = "lowpass";
    f.frequency.value = freq;
    const g = ctx.createGain();
    g.gain.value = vol;
    src.connect(f);
    f.connect(g);
    g.connect(this.master);
    src.start();
  }

  pickup(combo: number) {
    const base = 660 * Math.pow(1.06, Math.min(combo, 8));
    this.tone(base, 0.22, "sine", 0.22);
    this.tone(base * 1.5, 0.34, "sine", 0.2, 0.08);
    this.tone(base * 3, 0.3, "sine", 0.04, 0.08);
  }
  crash(strength: number) {
    this.burst(0.35, 0.5 * strength + 0.15, 900);
    this.tone(70, 0.3, "sine", 0.4 * strength + 0.1, 0, 0.5);
  }
  nearMiss() {
    this.tone(1250, 0.12, "triangle", 0.07, 0, 1.25);
  }
  levelUp() {
    [523, 659, 784, 1047].forEach((f, i) => this.tone(f, 0.4, "sine", 0.16, i * 0.09));
  }
  tick() {
    this.tone(980, 0.06, "square", 0.045);
  }
  gameOver() {
    [392, 330, 262, 196].forEach((f, i) => this.tone(f, 0.55, "triangle", 0.16, i * 0.16));
  }
}
