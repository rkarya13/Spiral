import { CELL, HALF, WORLD, generateCity, generateNoise, type City } from "./city";
import { Renderer, createFrameState, type FrameState } from "../gl/renderer";
import { NBEACON, NCARS } from "../gl/sceneShader";
import { GameAudio } from "./audio";
import { Input } from "./input";

export type Phase = "menu" | "playing" | "paused" | "gameover";

export interface Toast {
  id: number;
  text: string;
  tone: "good" | "bad" | "info";
  t: number;
}

export interface Hud {
  phase: Phase;
  score: number;
  best: number;
  level: number;
  levelName: string;
  collected: number;
  target: number;
  time: number;
  speed: number;
  combo: number;
  comboLeft: number;
  arrow: number;
  dist: number;
  toasts: Toast[];
  banner: { id: number; title: string; sub: string } | null;
  muted: boolean;
  newBest: boolean;
  deliveries: number;
  nearMisses: number;
  quality: number;
}

interface Traffic {
  axis: 0 | 1; // 0: travels along z, 1: travels along x
  line: number; // street index (centre = 64*line + 32)
  dir: 1 | -1;
  off: number; // lane offset from centre line
  s: number; // position along the street
  v: number;
  vmax: number;
  col: [number, number, number];
  stun: number;
  brake: number;
  prevLz: number;
  x: number;
  z: number;
  heading: number;
  d2: number;
}

interface Beacon {
  x: number;
  z: number;
  alpha: number;
  phase: number;
  active: boolean;
}

const LEVEL_NAMES = ["Golden Hour", "Sunset", "Blue Hour", "Nightfall", "Midnight", "Downpour"];

export function levelConfig(L: number) {
  return {
    target: 4 + L,
    pickupTime: Math.max(5.5, 10.5 - (L - 1) * 0.7),
    traffic: Math.min(10 + 3 * L, 28),
    trafficSpeed: Math.min(10.5 + L * 1.3, 20),
    minD: Math.min(90 + 20 * L, 220),
    maxD: Math.min(190 + 45 * L, 520),
    dusk: Math.min(1, 0.06 + (L - 1) * 0.2),
    wet: Math.min(1, 0.6 + 0.07 * L),
    fog: Math.min(0.003, 0.0007 + 0.00028 * L),
    penalty: Math.min(5, 2 + 0.5 * L),
    name: LEVEL_NAMES[Math.min(L - 1, LEVEL_NAMES.length - 1)],
  };
}

const PAINTS: [number, number, number][] = [
  [0.55, 0.56, 0.58],
  [0.78, 0.78, 0.76],
  [0.015, 0.015, 0.018],
  [0.02, 0.05, 0.16],
  [0.1, 0.1, 0.11],
  [0.75, 0.5, 0.03],
  [0.03, 0.2, 0.2],
  [0.3, 0.02, 0.03],
  [0.75, 0.5, 0.03],
];
const PLAYER_PAINT: [number, number, number] = [0.52, 0.012, 0.02];

// lamp / signal pole positions inside a cell (must match the shader)
const POLES: [number, number][] = [
  [24.3, 0],
  [-24.3, 0],
  [0, 24.3],
  [0, -24.3],
  [24, 24],
  [-24, 24],
  [24, -24],
  [-24, -24],
];

const GREEN = [0.08, 1.0, 0.35];
const YELLOW = [1.0, 0.62, 0.04];
const RED = [1.0, 0.07, 0.035];

const MAX_SPEED = 40;
const BEST_KEY = "bluehour.best";

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const angDiff = (a: number, b: number) => {
  let d = a - b;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
};

export class Game {
  city: City;
  renderer: Renderer;
  audio = new GameAudio();
  input = new Input();
  frame: FrameState = createFrameState();
  onHud: (h: Hud) => void = () => {};
  minimap: HTMLCanvasElement | null = null;

  phase: Phase = "menu";
  time = 0; // world clock
  private raf = 0;
  private last = 0;
  private hudClock = 0;
  private mapClock = 0;
  private running = false;

  // player
  car = { x: HALF + 1.75, z: 0, heading: 0, vx: 0, vz: 0, steer: 0, roll: 0, pitch: 0, brake: 0, yaw: 0 };
  private attractDrive = true;
  private camHeading = 0;
  private camBlend = 0;
  private shake = 0;
  private flash = 0;
  private crashCd = 0;

  // run state
  level = 1;
  score = 0;
  best = 0;
  timeLeft = 45;
  collected = 0;
  combo = 0;
  comboLeft = 0;
  deliveries = 0;
  nearMisses = 0;
  newBest = false;
  private distAcc = 0;
  private lastTick = 0;
  private toasts: Toast[] = [];
  private toastId = 1;
  private banner: Hud["banner"] = null;
  private bannerUntil = 0;

  traffic: Traffic[] = [];
  beacons: Beacon[] = [];
  private cfg = levelConfig(1);
  private dusk = 0.06;
  private wet = 0.67;
  private fog = 0.001;

  constructor(canvas: HTMLCanvasElement) {
    this.city = generateCity(7);
    const lowPower = window.matchMedia?.("(pointer: coarse)").matches ?? false;
    this.renderer = new Renderer(canvas, this.city.data, generateNoise(99), lowPower);
    try {
      this.best = Number(localStorage.getItem(BEST_KEY) || 0) || 0;
    } catch {
      this.best = 0;
    }
    for (let i = 0; i < NBEACON; i++) this.beacons.push({ x: 0, z: 0, alpha: 0, phase: i * 2.1, active: false });
    this.syncTraffic(true);
    // a showpiece beacon ahead of the car on the title screen
    this.beacons[0] = { x: HALF + 1.75, z: 150, alpha: 0, phase: 0, active: true };
    this.input.onAction = (a) => {
      if (a === "pause") this.togglePause();
      else if (a === "mute") this.toggleMute();
      else if (a === "confirm") {
        if (this.phase === "menu" || this.phase === "gameover") this.startRun();
        else if (this.phase === "paused") this.togglePause();
      }
    };
  }

  // ------------------------------------------------------------ lifecycle
  start() {
    if (this.running) return;
    this.running = true;
    this.input.attach();
    document.addEventListener("visibilitychange", this.onVis);
    this.last = performance.now();
    const loop = (now: number) => {
      if (!this.running) return;
      const ms = now - this.last;
      this.last = now;
      const dt = Math.min(0.05, Math.max(0.001, ms / 1000));
      this.renderer.tick(ms);
      this.step(dt);
      this.raf = requestAnimationFrame(loop);
    };
    this.raf = requestAnimationFrame(loop);
  }

  stop() {
    this.running = false;
    cancelAnimationFrame(this.raf);
    this.input.detach();
    document.removeEventListener("visibilitychange", this.onVis);
  }

  private onVis = () => {
    if (document.hidden && this.phase === "playing") this.togglePause();
  };

  startRun() {
    this.audio.start();
    if (!this.attractDrive) this.snapToRoad();
    this.attractDrive = false;
    this.level = 1;
    this.cfg = levelConfig(1);
    this.score = 0;
    this.timeLeft = 45;
    this.collected = 0;
    this.combo = 0;
    this.comboLeft = 0;
    this.deliveries = 0;
    this.nearMisses = 0;
    this.newBest = false;
    this.distAcc = 0;
    this.toasts = [];
    this.crashCd = 0;
    this.phase = "playing";
    this.syncTraffic(false);
    for (const b of this.beacons) b.active = false;
    for (let i = 0; i < NBEACON; i++) this.spawnBeacon(i);
    this.showBanner("Level 1 · " + this.cfg.name, `Reach ${this.cfg.target} beacons before the clock runs out`);
    this.pushHud();
  }

  togglePause() {
    if (this.phase === "playing") {
      this.phase = "paused";
      this.input.releaseTouch();
    } else if (this.phase === "paused") {
      this.phase = "playing";
      this.audio.start();
    }
    this.pushHud();
  }

  toggleMute() {
    this.audio.setMuted(!this.audio.muted);
    this.pushHud();
  }

  quitToMenu() {
    this.phase = "menu";
    this.pushHud();
  }

  private showBanner(title: string, sub: string) {
    this.banner = { id: this.toastId++, title, sub };
    this.bannerUntil = this.time + 3.2;
  }

  private toast(text: string, tone: Toast["tone"]) {
    this.toasts.push({ id: this.toastId++, text, tone, t: this.time });
    if (this.toasts.length > 4) this.toasts.shift();
  }

  // ------------------------------------------------------------ world helpers
  private signal(axis: 0 | 1): 0 | 1 | 2 {
    const p = this.time % 20;
    if (axis === 0) return p < 8 ? 0 : p < 10 ? 1 : 2;
    return p < 10 ? 2 : p < 18 ? 0 : 1;
  }

  private placeTraffic(t: Traffic) {
    const centre = t.line * CELL + HALF;
    if (t.axis === 0) {
      t.x = centre + t.dir * t.off;
      t.z = t.s;
      t.heading = t.dir > 0 ? 0 : Math.PI;
    } else {
      t.x = t.s;
      t.z = centre - t.dir * t.off;
      t.heading = t.dir > 0 ? Math.PI / 2 : -Math.PI / 2;
    }
  }

  private spawnTraffic(t: Traffic, initial: boolean) {
    const c = this.car;
    for (let tries = 0; tries < 30; tries++) {
      t.axis = Math.random() < 0.5 ? 0 : 1;
      t.dir = Math.random() < 0.5 ? 1 : -1;
      t.off = Math.random() < 0.5 ? 1.75 : 5.25;
      const px = t.axis === 0 ? c.x : c.z;
      const ps = t.axis === 0 ? c.z : c.x;
      t.line = Math.floor(px / CELL) + Math.floor(Math.random() * 6) - 3;
      const span = initial ? 30 + Math.random() * 250 : 130 + Math.random() * 150;
      t.s = ps + (Math.random() < 0.5 ? -1 : 1) * span;
      this.placeTraffic(t);
      const d = Math.hypot(t.x - c.x, t.z - c.z);
      if (d < (initial ? 28 : 110) || d > 285) continue;
      let ok = true;
      for (const o of this.traffic) {
        if (o === t) continue;
        if (o.axis === t.axis && o.line === t.line && o.dir === t.dir && o.off === t.off && Math.abs(o.s - t.s) < 14) {
          ok = false;
          break;
        }
      }
      if (ok) break;
    }
    t.vmax = this.cfg.trafficSpeed * (0.8 + Math.random() * 0.4);
    t.v = t.vmax * 0.8;
    t.col = PAINTS[Math.floor(Math.random() * PAINTS.length)];
    t.stun = 0;
    t.brake = 0;
    t.prevLz = NaN;
  }

  private syncTraffic(initial: boolean) {
    const n = this.cfg.traffic;
    while (this.traffic.length > n) this.traffic.pop();
    while (this.traffic.length < n) {
      const t: Traffic = {
        axis: 0,
        line: 0,
        dir: 1,
        off: 1.75,
        s: 0,
        v: 0,
        vmax: 12,
        col: PAINTS[0],
        stun: 0,
        brake: 0,
        prevLz: NaN,
        x: 0,
        z: 0,
        heading: 0,
        d2: 0,
      };
      this.traffic.push(t);
      this.spawnTraffic(t, initial);
    }
    for (const t of this.traffic) t.vmax = this.cfg.trafficSpeed * (0.8 + Math.random() * 0.4);
  }

  private spawnBeacon(i: number) {
    const c = this.car;
    const b = this.beacons[i];
    const { minD, maxD } = this.cfg;
    let bx = c.x;
    let bz = c.z + 150;
    for (let tries = 0; tries < 60; tries++) {
      // bias the first candidates toward where the car is heading
      const a = c.heading + (Math.random() - 0.5) * (tries < 20 ? 3.2 : 6.283);
      const d = minD + Math.random() * (maxD - minD);
      const tx = c.x + Math.sin(a) * d;
      const tz = c.z + Math.cos(a) * d;
      const ci = Math.floor((tx + HALF) / CELL);
      const cj = Math.floor((tz + HALF) / CELL);
      const lane = [-5.25, -1.75, 1.75, 5.25][Math.floor(Math.random() * 4)];
      const along = (Math.random() - 0.5) * 34;
      if (Math.random() < 0.5) {
        bx = ci * CELL + HALF + lane;
        bz = cj * CELL + along;
      } else {
        bx = ci * CELL + along;
        bz = cj * CELL + HALF + lane;
      }
      const dd = Math.hypot(bx - c.x, bz - c.z);
      if (dd < minD * 0.75 || dd > maxD * 1.15) continue;
      let ok = true;
      for (let k = 0; k < this.beacons.length; k++) {
        const o = this.beacons[k];
        if (k !== i && o.active && Math.hypot(o.x - bx, o.z - bz) < 80) ok = false;
      }
      if (ok) break;
    }
    b.x = bx;
    b.z = bz;
    b.alpha = 0;
    b.active = true;
    b.phase = Math.random() * 6;
  }

  private snapToRoad() {
    const c = this.car;
    const ci = Math.floor((c.x + HALF) / CELL);
    const cj = Math.floor((c.z + HALF) / CELL);
    const lx = c.x - ci * CELL;
    const lz = c.z - cj * CELL;
    if (Math.abs(lx) > Math.abs(lz)) {
      c.x = ci * CELL + Math.sign(lx || 1) * HALF + 1.75;
      c.heading = 0;
    } else {
      c.z = cj * CELL + Math.sign(lz || 1) * HALF - 1.75;
      c.heading = Math.PI / 2;
    }
    c.vx = c.vz = 0;
    this.camHeading = c.heading;
    for (const t of this.traffic) {
      if (Math.hypot(t.x - c.x, t.z - c.z) < 30) this.spawnTraffic(t, false);
    }
  }

  /** speed an agent should aim for, given signals and whatever is ahead in its lane */
  private desiredSpeed(axis: 0 | 1, line: number, dir: number, off: number, s: number, vmax: number, self: Traffic | null): number {
    let want = vmax;
    const sd = s * dir;
    const sig = this.signal(axis);
    if (sig !== 0) {
      const cN = Math.ceil((sd - HALF) / CELL) * CELL + HALF;
      const dStop = cN - 12.5 - sd;
      if (dStop > (sig === 1 ? 7 : -0.5) && dStop < 34) want = Math.min(want, Math.max(0, dStop - 0.6) * 1.1);
    }
    for (const o of this.traffic) {
      if (o === self || o.axis !== axis || o.line !== line || o.dir !== dir || o.off !== off) continue;
      const gap = o.s * dir - sd;
      if (gap > 0 && gap < 24) want = Math.min(want, Math.max(0, gap - 7.5) * 1.2);
    }
    if (self) {
      // yield to the player's car if it sits in this lane
      const c = this.car;
      const centre = line * CELL + HALF;
      const lat = axis === 0 ? c.x - (centre + dir * off) : c.z - (centre - dir * off);
      const gap = (axis === 0 ? c.z : c.x) * dir - sd;
      if (Math.abs(lat) < 2.0 && gap > 0 && gap < 22) want = Math.min(want, Math.max(0, gap - 7.5) * 1.2);
    }
    return want;
  }

  // ------------------------------------------------------------ simulation
  private step(dt: number) {
    this.renderer.resize();
    if (this.phase !== "paused") {
      this.time += dt;
      this.simulate(dt);
    }
    this.updateCamera(dt);
    this.fillFrame();
    this.renderer.render(this.frame);

    this.hudClock += dt;
    if (this.hudClock > 0.085) {
      this.hudClock = 0;
      this.pushHud();
    }
    this.mapClock += dt;
    if (this.mapClock > 0.05) {
      this.mapClock = 0;
      this.drawMinimap();
    }
  }

  private simulate(dt: number) {
    const c = this.car;
    const playing = this.phase === "playing";
    const ctl = playing ? this.input.read() : { throttle: 0, steer: 0, handbrake: false };

    // -------- player car
    const fx = Math.sin(c.heading);
    const fz = Math.cos(c.heading);
    const rx = fz;
    const rz = -fx;
    let vf = c.vx * fx + c.vz * fz;
    let vr = c.vx * rx + c.vz * rz;
    let braking = 0;

    if (playing) {
      c.steer += (ctl.steer - c.steer) * Math.min(1, dt * (Math.abs(ctl.steer) > Math.abs(c.steer) ? 6 : 10));
      if (ctl.throttle > 0) {
        if (vf < 0) vf += 16 * dt;
        vf += 15.5 * ctl.throttle * (1 - Math.max(vf, 0) / MAX_SPEED) * dt;
      } else if (ctl.throttle < 0) {
        if (vf > 0.6) {
          vf -= 27 * dt;
          braking = 1;
        } else vf -= 9 * dt * (1 + vf / 12);
      }
      if (ctl.handbrake) {
        vf -= Math.sign(vf) * Math.min(Math.abs(vf), 9 * dt);
        braking = 1;
      }
    } else if (this.phase === "menu" && this.attractDrive) {
      const want = this.desiredSpeed(0, Math.floor((c.x - HALF) / CELL + 0.5), 1, 1.75, c.z, 11, null);
      const dv = clamp(want - vf, -9 * dt, 3.5 * dt);
      braking = want < vf - 0.5 ? 1 : 0;
      vf += dv;
      c.steer *= 0.9;
    } else {
      // game over / idle: roll to a stop
      vf -= Math.sign(vf) * Math.min(Math.abs(vf), 14 * dt);
      braking = 1;
      c.steer *= 0.9;
    }
    // drag + rolling resistance
    vf -= vf * 0.03 * dt + Math.sign(vf) * Math.min(Math.abs(vf), 0.6 * dt);
    const grip = ctl.handbrake ? 1.5 : 6.5;
    vr *= Math.exp(-grip * dt);

    const sp = Math.abs(vf);
    const auth = clamp(sp / 6, 0, 1) / (1 + sp / 27);
    c.yaw = c.steer * 2.35 * auth * Math.sign(vf || 1) * (ctl.handbrake ? 1.4 : 1);
    c.vx = fx * vf + rx * vr;
    c.vz = fz * vf + rz * vr;
    c.heading += c.yaw * dt;
    c.x += c.vx * dt;
    c.z += c.vz * dt;
    c.brake += (braking - c.brake) * Math.min(1, dt * 14);
    const targetRoll = clamp(c.yaw * sp * 0.0032, -0.06, 0.06);
    c.roll += (targetRoll - c.roll) * Math.min(1, dt * 7);
    const targetPitch = clamp((braking ? -0.022 : 0) + (playing && ctl.throttle > 0 ? 0.014 * (1 - sp / MAX_SPEED) : 0), -0.03, 0.03) * Math.min(1, sp / 4 + (ctl.throttle > 0 ? 1 : 0));
    c.pitch += (targetPitch - c.pitch) * Math.min(1, dt * 6);

    this.collideWorld();

    // -------- traffic
    let px = Math.sin(c.heading);
    let pz = Math.cos(c.heading);
    for (const t of this.traffic) {
      const want = t.stun > 0 ? 0 : this.desiredSpeed(t.axis, t.line, t.dir, t.off, t.s, t.vmax, t);
      t.stun = Math.max(0, t.stun - dt);
      const dv = clamp(want - t.v, -11 * dt, 3.5 * dt);
      t.brake += ((dv < -2 * dt || t.v < 0.3 ? 1 : 0) - t.brake) * Math.min(1, dt * 10);
      t.v = Math.max(0, t.v + dv);
      t.s += t.v * t.dir * dt;
      this.placeTraffic(t);
      const dx = t.x - c.x;
      const dz = t.z - c.z;
      t.d2 = dx * dx + dz * dz;
      if (t.d2 > 300 * 300) {
        this.spawnTraffic(t, false);
        continue;
      }
      if (playing) {
        this.collideTraffic(t);
        // near miss: car slides from ahead to behind while close alongside
        px = Math.sin(c.heading);
        pz = Math.cos(c.heading);
        const lz = dx * px + dz * pz;
        const lx = dx * pz - dz * px;
        const speed = Math.hypot(c.vx, c.vz);
        if (t.prevLz > 0 && lz <= 0 && Math.abs(lx) < 3.1 && speed > 15 && this.crashCd <= 0) {
          const pts = 50 * this.level;
          this.score += pts;
          this.nearMisses++;
          this.toast(`Near miss +${pts}`, "info");
          this.audio.nearMiss();
        }
        t.prevLz = lz;
      }
    }

    // -------- beacons / run rules
    for (const b of this.beacons) b.alpha += ((b.active ? 1 : 0) - b.alpha) * Math.min(1, dt * 2.5);
    this.crashCd = Math.max(0, this.crashCd - dt);
    this.shake = Math.max(0, this.shake - dt * 2.2);
    this.flash = Math.max(0, this.flash - dt * 1.8);

    if (playing) {
      const speed = Math.hypot(c.vx, c.vz);
      this.distAcc += speed * dt;
      if (this.distAcc > 5) {
        const n = Math.floor(this.distAcc / 5);
        this.distAcc -= n * 5;
        this.score += n * this.level;
      }
      this.comboLeft = Math.max(0, this.comboLeft - dt);
      if (this.comboLeft <= 0) this.combo = 0;
      for (let i = 0; i < this.beacons.length; i++) {
        const b = this.beacons[i];
        if (!b.active) continue;
        if (Math.hypot(b.x - c.x, b.z - c.z) < 5.2) this.collect(i);
      }
      this.timeLeft -= dt;
      if (this.timeLeft < 10 && this.timeLeft > 0) {
        const sec = Math.ceil(this.timeLeft);
        if (sec !== this.lastTick) {
          this.lastTick = sec;
          this.audio.tick();
        }
      }
      if (this.timeLeft <= 0) this.endRun();
    }

    // -------- atmosphere follows the level
    const k = Math.min(1, dt * 0.45);
    this.dusk += (this.cfg.dusk - this.dusk) * k;
    this.wet += (this.cfg.wet - this.wet) * k;
    this.fog += (this.cfg.fog - this.fog) * k;

    // -------- keep coordinates small: the city tiles every WORLD metres
    if (Math.abs(c.x) > WORLD / 2 || Math.abs(c.z) > WORLD / 2) {
      const sx = Math.abs(c.x) > WORLD / 2 ? -Math.sign(c.x) * WORLD : 0;
      const sz = Math.abs(c.z) > WORLD / 2 ? -Math.sign(c.z) * WORLD : 0;
      c.x += sx;
      c.z += sz;
      for (const b of this.beacons) {
        b.x += sx;
        b.z += sz;
      }
      for (const t of this.traffic) {
        if (t.axis === 0) {
          t.line += sx / CELL;
          t.s += sz;
        } else {
          t.line += sz / CELL;
          t.s += sx;
        }
        this.placeTraffic(t);
      }
    }

    const spd = Math.hypot(c.vx, c.vz);
    this.audio.update(clamp(spd / MAX_SPEED, 0, 1), playing ? Math.max(0, ctl.throttle) : 0.15, this.wet, playing);
  }

  private collect(i: number) {
    this.combo = this.comboLeft > 0 ? Math.min(this.combo + 1, 8) : 1;
    this.comboLeft = 14;
    const pts = 100 * this.level * this.combo;
    this.score += pts;
    this.collected++;
    this.deliveries++;
    this.timeLeft += this.cfg.pickupTime;
    this.toast(`+${pts}${this.combo > 1 ? `  ×${this.combo}` : ""}   +${this.cfg.pickupTime.toFixed(0)}s`, "good");
    this.audio.pickup(this.combo);
    this.flash = Math.min(this.flash, 0);
    if (this.collected >= this.cfg.target) {
      const bonus = Math.round(this.timeLeft) * 10 * this.level;
      this.score += bonus;
      this.level++;
      this.collected = 0;
      this.cfg = levelConfig(this.level);
      this.timeLeft += 12;
      this.syncTraffic(false);
      this.showBanner(`Level ${this.level} · ${this.cfg.name}`, `Time bonus +${bonus} · ${this.cfg.target} beacons · heavier traffic`);
      this.audio.levelUp();
    }
    this.spawnBeacon(i);
  }

  private endRun() {
    this.timeLeft = 0;
    this.phase = "gameover";
    this.input.releaseTouch();
    this.newBest = this.score > this.best;
    if (this.newBest) {
      this.best = this.score;
      try {
        localStorage.setItem(BEST_KEY, String(this.best));
      } catch {
        /* storage unavailable */
      }
    }
    this.audio.gameOver();
    this.pushHud();
  }

  private crash(strength: number, penalty: boolean) {
    this.shake = Math.min(1, this.shake + 0.35 + strength);
    this.audio.crash(clamp(strength, 0, 1));
    if (penalty && this.crashCd <= 0 && this.phase === "playing") {
      this.crashCd = 1.2;
      this.flash = 1;
      this.timeLeft = Math.max(0.05, this.timeLeft - this.cfg.penalty);
      this.combo = 0;
      this.comboLeft = 0;
      this.toast(`Collision −${this.cfg.penalty.toFixed(1)}s`, "bad");
    }
  }

  private resolve(nx: number, nz: number, pen: number, restitution: number): number {
    const c = this.car;
    c.x += nx * pen;
    c.z += nz * pen;
    const vn = c.vx * nx + c.vz * nz;
    if (vn < 0) {
      c.vx -= nx * vn * (1 + restitution);
      c.vz -= nz * vn * (1 + restitution);
      const loss = clamp(1 - -vn * 0.02, 0.6, 1);
      c.vx *= loss;
      c.vz *= loss;
      return -vn;
    }
    return 0;
  }

  private collideWorld() {
    const c = this.car;
    const R = 1.0;
    for (let k = 0; k < 2; k++) {
      const o = k === 0 ? 1.25 : -1.25;
      const cx = c.x + Math.sin(c.heading) * o;
      const cz = c.z + Math.cos(c.heading) * o;
      const ci = Math.floor((cx + HALF) / CELL);
      const cj = Math.floor((cz + HALF) / CELL);
      const lx = cx - ci * CELL;
      const lz = cz - cj * CELL;
      if (this.city.podH(ci, cj) > 0) {
        const hx = this.city.podHX(ci, cj);
        const hz = this.city.podHZ(ci, cj);
        const qx = clamp(lx, -hx, hx);
        const qz = clamp(lz, -hz, hz);
        let dx = lx - qx;
        let dz = lz - qz;
        let d = Math.hypot(dx, dz);
        let pen = 0;
        if (d === 0) {
          // centre inside the footprint: leave along the shallowest axis
          const ex = hx - Math.abs(lx);
          const ez = hz - Math.abs(lz);
          if (ex < ez) {
            dx = Math.sign(lx || 1);
            dz = 0;
            pen = ex + R;
          } else {
            dx = 0;
            dz = Math.sign(lz || 1);
            pen = ez + R;
          }
          d = 1;
        } else if (d < R) pen = R - d;
        if (pen > 0) {
          const impact = this.resolve(dx / d, dz / d, pen, 0.2);
          if (impact > 5) this.crash(impact / 40, impact > 14);
        }
      }
      for (const p of POLES) {
        const dx = lx - p[0];
        const dz = lz - p[1];
        const d = Math.hypot(dx, dz);
        if (d < R + 0.2 && d > 1e-4) {
          const impact = this.resolve(dx / d, dz / d, R + 0.2 - d, 0.1);
          if (impact > 5) this.crash(impact / 50, false);
        }
      }
    }
  }

  private collideTraffic(t: Traffic) {
    if (t.d2 > 64) return;
    const c = this.car;
    const tfx = Math.sin(t.heading);
    const tfz = Math.cos(t.heading);
    const trx = tfz;
    const trz = -tfx;
    for (let k = 0; k < 2; k++) {
      const o = k === 0 ? 1.25 : -1.25;
      const cx = c.x + Math.sin(c.heading) * o - t.x;
      const cz = c.z + Math.cos(c.heading) * o - t.z;
      const lx = cx * trx + cz * trz;
      const lz = cx * tfx + cz * tfz;
      const qx = clamp(lx, -0.95, 0.95);
      const qz = clamp(lz, -2.25, 2.25);
      let dx = lx - qx;
      let dz = lz - qz;
      let d = Math.hypot(dx, dz);
      const R = 1.0;
      let pen = 0;
      if (d === 0) {
        const ex = 0.95 - Math.abs(lx);
        const ez = 2.25 - Math.abs(lz);
        if (ex < ez) {
          dx = Math.sign(lx || 1);
          dz = 0;
          pen = ex + R;
        } else {
          dx = 0;
          dz = Math.sign(lz || 1);
          pen = ez + R;
        }
        d = 1;
      } else if (d < R) pen = R - d;
      if (pen <= 0) continue;
      const nx = (dx / d) * trx + (dz / d) * tfx;
      const nz = (dx / d) * trz + (dz / d) * tfz;
      // work in the traffic car's frame of reference
      const tvx = tfx * t.v;
      const tvz = tfz * t.v;
      c.vx -= tvx;
      c.vz -= tvz;
      const impact = this.resolve(nx, nz, pen, 0.3);
      c.vx += tvx;
      c.vz += tvz;
      if (impact > 1.5) {
        // rear-ended traffic gets shoved forward; anything else stops in shock
        const along = nx * tfx + nz * tfz;
        if (along < -0.7) t.v = Math.min(t.v + impact * 0.6, 30);
        else {
          t.v *= 0.4;
          t.stun = 1.3;
        }
        this.crash(impact / 30, true);
      }
    }
  }

  // ------------------------------------------------------------ camera
  private updateCamera(dt: number) {
    const c = this.car;
    const f = this.frame;
    const speed = Math.hypot(c.vx, c.vz);
    const chase = this.phase === "playing" || this.phase === "paused";
    this.camBlend += ((chase ? 1 : 0) - this.camBlend) * Math.min(1, dt * 2.2);
    if (this.phase !== "paused") this.camHeading += angDiff(c.heading, this.camHeading) * (1 - Math.exp(-dt * 5.5));

    // chase camera
    const dist = 6.4 + speed * 0.04;
    const h = 2.35 + speed * 0.012;
    const chx = c.x - Math.sin(this.camHeading) * dist;
    const chz = c.z - Math.cos(this.camHeading) * dist;
    const clx = c.x + Math.sin(this.camHeading) * 5;
    const clz = c.z + Math.cos(this.camHeading) * 5;

    // orbit camera for title / game over
    const a = this.time * 0.1 + 2.5 + c.heading;
    const orad = 7.2;
    const ox = c.x + Math.sin(a) * orad;
    const oz = c.z + Math.cos(a) * orad;
    const oy = 1.25 + 0.45 * Math.sin(this.time * 0.17);

    const b = this.camBlend;
    const e = b * b * (3 - 2 * b);
    let cx = ox + (chx - ox) * e;
    let cy = oy + (h - oy) * e;
    let cz = oz + (chz - oz) * e;
    const lx = c.x + (clx - c.x) * e;
    const ly = 0.75 + (1.15 - 0.75) * e;
    const lz = c.z + (clz - c.z) * e;

    if (this.shake > 0) {
      const s = this.shake * this.shake * 0.35;
      cx += Math.sin(this.time * 71) * s;
      cy += Math.sin(this.time * 93 + 1) * s * 0.7;
      cz += Math.cos(this.time * 83) * s;
    }
    // subtle road rumble at speed
    cy += Math.sin(this.time * 37) * 0.004 * speed * 0.1;

    // keep the camera out of buildings
    const ci = Math.floor((cx + HALF) / CELL);
    const cj = Math.floor((cz + HALF) / CELL);
    if (this.city.podH(ci, cj) > cy) {
      const hx = this.city.podHX(ci, cj) + 0.7;
      const hz = this.city.podHZ(ci, cj) + 0.7;
      const px = cx - ci * CELL;
      const pz = cz - cj * CELL;
      if (Math.abs(px) < hx && Math.abs(pz) < hz) {
        if (hx - Math.abs(px) < hz - Math.abs(pz)) cx = ci * CELL + Math.sign(px || 1) * hx;
        else cz = cj * CELL + Math.sign(pz || 1) * hz;
      }
    }

    let dx = lx - cx;
    let dy = ly - cy;
    let dz = lz - cz;
    const dl = Math.hypot(dx, dy, dz) || 1;
    dx /= dl;
    dy /= dl;
    dz /= dl;
    // on the title / results screens, frame the car away from the text block
    const canvas = this.renderer.canvas;
    const aspect = canvas.width / Math.max(1, canvas.height);
    const off = 1 - e;
    if (off > 0.001) {
      if (aspect > 1.15) {
        const yaw = (this.phase === "gameover" ? 0 : -0.33) * off;
        const cs = Math.cos(yaw);
        const sn = Math.sin(yaw);
        const ndx = dx * cs + dz * sn;
        const ndz = dz * cs - dx * sn;
        dx = ndx;
        dz = ndz;
      } else {
        dy -= 0.3 * off;
        const nl = Math.hypot(dx, dy, dz);
        dx /= nl;
        dy /= nl;
        dz /= nl;
      }
    }
    // right = cross(up, fwd)
    let rx = dz;
    let rz = -dx;
    const rl = Math.hypot(rx, rz) || 1;
    rx /= rl;
    rz /= rl;
    // up = cross(fwd, right)
    const ux = dy * rz;
    const uy = dz * rx - dx * rz;
    const uz = -dy * rx;
    f.camPos[0] = cx;
    f.camPos[1] = Math.max(0.3, cy);
    f.camPos[2] = cz;
    f.camMat.set([rx, 0, rz, ux, uy, uz, dx, dy, dz]);
    const baseFov = 0.6 + 0.13 * clamp(speed / MAX_SPEED, 0, 1) * e;
    f.fov = baseFov * (aspect < 1 ? 1 + (1 - aspect) * 0.55 : 1);
    f.speed = clamp(speed / MAX_SPEED, 0, 1) * e;
  }

  private setCar(i: number, x: number, z: number, heading: number, roll: number, pitch: number, col: [number, number, number], brake: number) {
    const f = this.frame;
    f.carPos[i * 4] = x;
    f.carPos[i * 4 + 1] = 0;
    f.carPos[i * 4 + 2] = z;
    f.carPos[i * 4 + 3] = 1;
    const s = Math.sin(heading);
    const c = Math.cos(heading);
    // base axes
    let fwx = s;
    let fwy = 0;
    let fwz = c;
    let upx = 0;
    let upy = 1;
    let upz = 0;
    let rtx = c;
    let rty = 0;
    let rtz = -s;
    if (pitch !== 0) {
      const cp = Math.cos(pitch);
      const spn = Math.sin(pitch);
      const nfx = fwx * cp;
      const nfy = spn;
      const nfz = fwz * cp;
      upx = -fwx * spn;
      upy = cp;
      upz = -fwz * spn;
      fwx = nfx;
      fwy = nfy;
      fwz = nfz;
    }
    if (roll !== 0) {
      const cr = Math.cos(roll);
      const sr = Math.sin(roll);
      const nrx = rtx * cr + upx * sr;
      const nry = rty * cr + upy * sr;
      const nrz = rtz * cr + upz * sr;
      const nux = upx * cr - rtx * sr;
      const nuy = upy * cr - rty * sr;
      const nuz = upz * cr - rtz * sr;
      rtx = nrx;
      rty = nry;
      rtz = nrz;
      upx = nux;
      upy = nuy;
      upz = nuz;
    }
    // world -> local (rows are the local axes), column-major
    const o = i * 9;
    const m = f.carRot;
    m[o] = rtx;
    m[o + 1] = upx;
    m[o + 2] = fwx;
    m[o + 3] = rty;
    m[o + 4] = upy;
    m[o + 5] = fwy;
    m[o + 6] = rtz;
    m[o + 7] = upz;
    m[o + 8] = fwz;
    f.carCol[i * 4] = col[0];
    f.carCol[i * 4 + 1] = col[1];
    f.carCol[i * 4 + 2] = col[2];
    f.carCol[i * 4 + 3] = brake;
  }

  private sorted: Traffic[] = [];

  private fillFrame() {
    const f = this.frame;
    const c = this.car;
    f.time = this.time % 3600;
    this.setCar(0, c.x, c.z, c.heading, c.roll, c.pitch, PLAYER_PAINT, c.brake);
    this.sorted = this.traffic.slice().sort((a, b) => a.d2 - b.d2);
    for (let i = 1; i < NCARS; i++) {
      const t = this.sorted[i - 1];
      if (t) this.setCar(i, t.x, t.z, t.heading, 0, 0, t.col, t.brake);
      else f.carPos[i * 4 + 3] = 0;
    }
    for (let i = 0; i < NBEACON; i++) {
      const b = this.beacons[i];
      f.beacons[i * 4] = b.x;
      f.beacons[i * 4 + 1] = b.z;
      f.beacons[i * 4 + 2] = b.alpha;
      f.beacons[i * 4 + 3] = b.phase;
    }
    const cols = [GREEN, YELLOW, RED];
    f.sigZ.set(cols[this.signal(0)]);
    f.sigX.set(cols[this.signal(1)]);
    f.dusk = this.dusk;
    f.wet = this.wet;
    f.fog = this.fog;
    f.exposure = 1.0 + this.dusk * 0.4;
    f.flash = this.flash;
  }

  // ------------------------------------------------------------ HUD
  private nearestBeacon(): Beacon | null {
    let best: Beacon | null = null;
    let bd = Infinity;
    for (const b of this.beacons) {
      if (!b.active) continue;
      const d = Math.hypot(b.x - this.car.x, b.z - this.car.z);
      if (d < bd) {
        bd = d;
        best = b;
      }
    }
    return best;
  }

  pushHud() {
    const c = this.car;
    const nb = this.nearestBeacon();
    let arrow = 0;
    let dist = 0;
    if (nb) {
      const dx = nb.x - c.x;
      const dz = nb.z - c.z;
      const fx = Math.sin(c.heading);
      const fz = Math.cos(c.heading);
      arrow = Math.atan2(dx * fz - dz * fx, dx * fx + dz * fz);
      dist = Math.hypot(dx, dz);
    }
    if (this.banner && this.time > this.bannerUntil) this.banner = null;
    this.toasts = this.toasts.filter((t) => this.time - t.t < 2.2);
    this.onHud({
      phase: this.phase,
      score: Math.floor(this.score),
      best: this.best,
      level: this.level,
      levelName: this.cfg.name,
      collected: this.collected,
      target: this.cfg.target,
      time: this.timeLeft,
      speed: Math.round(Math.hypot(c.vx, c.vz) * 3.6),
      combo: this.combo,
      comboLeft: this.comboLeft,
      arrow,
      dist,
      toasts: this.toasts.slice(),
      banner: this.banner,
      muted: this.audio.muted,
      newBest: this.newBest,
      deliveries: this.deliveries,
      nearMisses: this.nearMisses,
      quality: this.renderer.scale,
    });
  }

  private drawMinimap() {
    const cv = this.minimap;
    if (!cv || this.phase === "menu") return;
    const ctx = cv.getContext("2d");
    if (!ctx) return;
    const S = cv.width;
    const c = this.car;
    const range = 230;
    const s = S / 2 / range;
    const fx = Math.sin(c.heading);
    const fz = Math.cos(c.heading);
    const rx = fz;
    const rz = -fx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, S, S);
    ctx.save();
    ctx.beginPath();
    ctx.arc(S / 2, S / 2, S / 2 - 1, 0, Math.PI * 2);
    ctx.clip();
    ctx.fillStyle = "rgba(118,128,150,0.5)";
    ctx.fillRect(0, 0, S, S);
    // heading-up transform: screen = (d·right, -d·fwd) * s + centre
    const a = rx * s;
    const cc = rz * s;
    const b = -fx * s;
    const d = -fz * s;
    ctx.setTransform(a, b, cc, d, S / 2 - (a * c.x + cc * c.z), S / 2 - (b * c.x + d * c.z));
    const ci = Math.floor((c.x + HALF) / CELL);
    const cj = Math.floor((c.z + HALF) / CELL);
    for (let j = cj - 6; j <= cj + 6; j++) {
      for (let i = ci - 6; i <= ci + 6; i++) {
        const park = this.city.podH(i, j) <= 0;
        ctx.fillStyle = park ? "rgba(30,62,44,0.95)" : "rgba(10,13,20,0.95)";
        ctx.fillRect(i * CELL - 24.5, j * CELL - 24.5, 49, 49);
      }
    }
    ctx.fillStyle = "rgba(255,255,255,0.85)";
    for (const t of this.traffic) {
      if (t.d2 > range * range * 1.6) continue;
      ctx.beginPath();
      ctx.arc(t.x, t.z, 3.4, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    // beacons, clamped to the rim
    for (const bc of this.beacons) {
      if (!bc.active) continue;
      const dx = bc.x - c.x;
      const dz = bc.z - c.z;
      let sx = (dx * rx + dz * rz) * s;
      let sy = -(dx * fx + dz * fz) * s;
      const r = Math.hypot(sx, sy);
      const lim = S / 2 - 7;
      const out = r > lim;
      if (out) {
        sx *= lim / r;
        sy *= lim / r;
      }
      const pulse = 0.5 + 0.5 * Math.sin(this.time * 5 + bc.phase);
      ctx.beginPath();
      ctx.arc(S / 2 + sx, S / 2 + sy, (out ? 4 : 5) + pulse * 2.5, 0, Math.PI * 2);
      ctx.fillStyle = "rgba(111,227,255,0.28)";
      ctx.fill();
      ctx.beginPath();
      ctx.arc(S / 2 + sx, S / 2 + sy, out ? 3 : 4, 0, Math.PI * 2);
      ctx.fillStyle = "#8eeaff";
      ctx.fill();
    }
    // player
    ctx.translate(S / 2, S / 2);
    ctx.beginPath();
    ctx.moveTo(0, -8);
    ctx.lineTo(5.5, 6);
    ctx.lineTo(0, 3);
    ctx.lineTo(-5.5, 6);
    ctx.closePath();
    ctx.fillStyle = "#ffb454";
    ctx.fill();
    ctx.restore();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }
}
