// Procedural city layout. The same data is uploaded to the GPU as a float
// texture (for ray tracing) and used on the CPU (for collisions / minimap).
export const CELL = 64;
export const HALF = 32;
export const GRID = 64; // cells per axis before the city tiles
export const WORLD = CELL * GRID;

export function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface City {
  /** RGBA32F, width GRID*2, height GRID */
  data: Float32Array;
  podH(i: number, j: number): number;
  podHX(i: number, j: number): number;
  podHZ(i: number, j: number): number;
}

const wrap = (v: number) => ((v % GRID) + GRID) % GRID;

export function generateCity(seed = 7): City {
  const rnd = mulberry32(seed);
  const data = new Float32Array(GRID * 2 * GRID * 4);

  // low-frequency "downtown" density, periodic
  const L = 8;
  const lat = new Float32Array(L * L);
  for (let i = 0; i < L * L; i++) lat[i] = rnd();
  const density = (i: number, j: number) => {
    const x = (i / GRID) * L;
    const y = (j / GRID) * L;
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    let fx = x - x0;
    let fy = y - y0;
    fx = fx * fx * (3 - 2 * fx);
    fy = fy * fy * (3 - 2 * fy);
    const g = (a: number, b: number) => lat[(((b % L) + L) % L) * L + (((a % L) + L) % L)];
    const v = g(x0, y0) * (1 - fx) * (1 - fy) + g(x0 + 1, y0) * fx * (1 - fy) + g(x0, y0 + 1) * (1 - fx) * fy + g(x0 + 1, y0 + 1) * fx * fy;
    return Math.min(1, Math.max(0, (v - 0.25) * 1.7));
  };

  for (let j = 0; j < GRID; j++) {
    for (let i = 0; i < GRID; i++) {
      const o = (j * GRID * 2 + i * 2) * 4;
      // keep the blocks around the origin dense so the opening view is a proper street canyon
      const nearStart = (i < 3 || i > GRID - 3) && (j < 3 || j > GRID - 3);
      const dt = nearStart ? Math.max(0.6, density(i, j)) : density(i, j);
      const r = rnd();
      const seedv = rnd();
      let podH = 0;
      let hx = 0;
      let hz = 0;
      let towH = 0;
      let tx = 0;
      let tz = 0;
      let thx = 0;
      let thz = 0;
      if (r < 0.07 && !nearStart) {
        // park
      } else {
        hx = 16 + rnd() * 5.75;
        hz = 16 + rnd() * 5.75;
        const k = rnd();
        if (k < 0.22 + 0.62 * dt) {
          podH = 8 + rnd() * 16;
          const rr = rnd();
          towH = podH + 22 + rr * rr * 175 * (0.3 + 0.7 * dt) + 30 * dt;
          thx = hx * (0.45 + rnd() * 0.42);
          thz = hz * (0.45 + rnd() * 0.42);
          tx = (rnd() - 0.5) * 2 * (hx - thx);
          tz = (rnd() - 0.5) * 2 * (hz - thz);
        } else if (k < 0.62 + 0.3 * dt) {
          podH = 24 + rnd() * 70 * (0.35 + 0.65 * dt);
          if (rnd() < 0.5) {
            towH = podH + 6 + rnd() * 26;
            thx = hx * (0.6 + rnd() * 0.3);
            thz = hz * (0.6 + rnd() * 0.3);
            tx = (rnd() - 0.5) * 2 * (hx - thx);
            tz = (rnd() - 0.5) * 2 * (hz - thz);
          }
        } else {
          podH = 9 + rnd() * 17;
        }
      }
      towH = Math.min(towH, 225);
      const qx = Math.min(127, Math.round(thx * 4));
      const qz = Math.min(127, Math.round(thz * 4));
      data[o] = podH;
      data[o + 1] = hx;
      data[o + 2] = hz;
      data[o + 3] = seedv;
      data[o + 4] = towH;
      data[o + 5] = tx;
      data[o + 6] = tz;
      data[o + 7] = qx + qz * 128;
    }
  }

  const idx = (i: number, j: number) => (wrap(j) * GRID * 2 + wrap(i) * 2) * 4;
  return {
    data,
    podH: (i, j) => data[idx(i, j)],
    podHX: (i, j) => data[idx(i, j) + 1],
    podHZ: (i, j) => data[idx(i, j) + 2],
  };
}

/** 256x256 RGBA8: R,G = tileable fbm, B,A = white noise */
export function generateNoise(seed = 99): Uint8Array {
  const S = 256;
  const rnd = mulberry32(seed);
  const out = new Uint8Array(S * S * 4);
  const acc = [new Float32Array(S * S), new Float32Array(S * S)];
  for (let ch = 0; ch < 2; ch++) {
    let amp = 0.5;
    let total = 0;
    for (let oct = 0; oct < 4; oct++) {
      const f = 8 << oct;
      const lat = new Float32Array(f * f);
      for (let i = 0; i < f * f; i++) lat[i] = rnd();
      const step = S / f;
      for (let y = 0; y < S; y++) {
        const gy = y / step;
        const y0 = Math.floor(gy);
        let fy = gy - y0;
        fy = fy * fy * (3 - 2 * fy);
        const ya = (y0 % f) * f;
        const yb = ((y0 + 1) % f) * f;
        for (let x = 0; x < S; x++) {
          const gx = x / step;
          const x0 = Math.floor(gx);
          let fx = gx - x0;
          fx = fx * fx * (3 - 2 * fx);
          const xa = x0 % f;
          const xb = (x0 + 1) % f;
          const v = lat[ya + xa] * (1 - fx) * (1 - fy) + lat[ya + xb] * fx * (1 - fy) + lat[yb + xa] * (1 - fx) * fy + lat[yb + xb] * fx * fy;
          acc[ch][y * S + x] += v * amp;
        }
      }
      total += amp;
      amp *= 0.5;
    }
    for (let i = 0; i < S * S; i++) acc[ch][i] /= total;
  }
  for (let i = 0; i < S * S; i++) {
    // stretch contrast a little so thresholds are easier to hit
    out[i * 4] = Math.max(0, Math.min(255, ((acc[0][i] - 0.5) * 1.9 + 0.5) * 255));
    out[i * 4 + 1] = Math.max(0, Math.min(255, ((acc[1][i] - 0.5) * 1.9 + 0.5) * 255));
    out[i * 4 + 2] = rnd() * 255;
    out[i * 4 + 3] = rnd() * 255;
  }
  return out;
}
