import { COMP_FRAG, DOWN_FRAG, NBEACON, NCARS, SCENE_FRAG, UP_FRAG, VERT } from "./sceneShader";
import { GRID } from "../game/city";

export interface FrameState {
  time: number;
  camPos: Float32Array; // 3
  camMat: Float32Array; // 9 (columns right, up, forward)
  fov: number;
  carPos: Float32Array; // NCARS*4
  carRot: Float32Array; // NCARS*9
  carCol: Float32Array; // NCARS*4
  beacons: Float32Array; // NBEACON*4
  sigZ: Float32Array;
  sigX: Float32Array;
  dusk: number;
  wet: number;
  fog: number;
  exposure: number;
  speed: number; // 0..1
  flash: number; // 0..1 crash flash
}

export function createFrameState(): FrameState {
  return {
    time: 0,
    camPos: new Float32Array(3),
    camMat: new Float32Array(9),
    fov: 0.62,
    carPos: new Float32Array(NCARS * 4),
    carRot: new Float32Array(NCARS * 9),
    carCol: new Float32Array(NCARS * 4),
    beacons: new Float32Array(NBEACON * 4),
    sigZ: new Float32Array(3),
    sigX: new Float32Array(3),
    dusk: 0.2,
    wet: 0.7,
    fog: 0.0015,
    exposure: 1,
    speed: 0,
    flash: 0,
  };
}

interface Target {
  fbo: WebGLFramebuffer;
  tex: WebGLTexture;
  w: number;
  h: number;
}

type Uniforms = Record<string, WebGLUniformLocation | null>;

const BLOOM_LEVELS = 5;

export class Renderer {
  gl: WebGL2RenderingContext;
  canvas: HTMLCanvasElement;
  private scene!: WebGLProgram;
  private down!: WebGLProgram;
  private up!: WebGLProgram;
  private comp!: WebGLProgram;
  private uScene: Uniforms = {};
  private uDown: Uniforms = {};
  private uUp: Uniforms = {};
  private uComp: Uniforms = {};
  private cityTex!: WebGLTexture;
  private noiseTex!: WebGLTexture;
  private sceneT: Target | null = null;
  private bloom: Target[] = [];
  private hdr = true;
  private vao!: WebGLVertexArrayObject;
  scale: number;
  minScale = 0.3;
  maxScale = 1;
  private frameAvg = 16;
  private sinceUp = 1000;
  private stable = 0;
  private ceiling = 1;
  private ceilingAge = 0;
  private frameCount = 0;
  private lastW = 0;
  private lastH = 0;
  steps = 34;
  rsteps = 12;
  /** when false the resolution scale is pinned (used for tests) */
  adaptive = true;

  constructor(canvas: HTMLCanvasElement, city: Float32Array, noise: Uint8Array, lowPower: boolean) {
    this.canvas = canvas;
    const gl = canvas.getContext("webgl2", {
      antialias: false,
      alpha: false,
      depth: false,
      stencil: false,
      powerPreference: "high-performance",
      preserveDrawingBuffer: false,
    });
    if (!gl) throw new Error("WebGL2 is not available in this browser.");
    this.gl = gl;
    this.scale = lowPower ? 0.5 : 0.75;
    if (lowPower) {
      this.steps = 28;
      this.rsteps = 9;
    }
    const ext = gl.getExtension("EXT_color_buffer_float") || gl.getExtension("EXT_color_buffer_half_float");
    this.hdr = !!ext;

    this.scene = this.program(VERT, SCENE_FRAG);
    this.down = this.program(VERT, DOWN_FRAG);
    this.up = this.program(VERT, UP_FRAG);
    this.comp = this.program(VERT, COMP_FRAG);
    this.uScene = this.uniforms(this.scene);
    this.uDown = this.uniforms(this.down);
    this.uUp = this.uniforms(this.up);
    this.uComp = this.uniforms(this.comp);

    // fullscreen triangle
    this.vao = gl.createVertexArray()!;
    gl.bindVertexArray(this.vao);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    for (const p of [this.scene, this.down, this.up, this.comp]) gl.bindAttribLocation(p, 0, "aPos");
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    // city data
    this.cityTex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.cityTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, GRID * 2, GRID, 0, gl.RGBA, gl.FLOAT, city);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    this.noiseTex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.noiseTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 256, 256, 0, gl.RGBA, gl.UNSIGNED_BYTE, noise);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);

    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
  }

  private program(vs: string, fs: string): WebGLProgram {
    const gl = this.gl;
    const compile = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
        const log = gl.getShaderInfoLog(s) || "unknown";
        throw new Error("Shader compile failed: " + log);
      }
      return s;
    };
    const p = gl.createProgram()!;
    gl.attachShader(p, compile(gl.VERTEX_SHADER, vs));
    gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fs));
    gl.bindAttribLocation(p, 0, "aPos");
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      throw new Error("Shader link failed: " + (gl.getProgramInfoLog(p) || "unknown"));
    }
    return p;
  }

  private uniforms(p: WebGLProgram): Uniforms {
    const gl = this.gl;
    const out: Uniforms = {};
    const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS) as number;
    for (let i = 0; i < n; i++) {
      const info = gl.getActiveUniform(p, i);
      if (!info) continue;
      const name = info.name.replace(/\[0\]$/, "");
      out[name] = gl.getUniformLocation(p, info.name);
    }
    return out;
  }

  private target(w: number, h: number): Target {
    const gl = this.gl;
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    if (this.hdr) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const fbo = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    if (this.hdr && gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      // HDR targets not renderable after all: fall back to encoded 8-bit
      gl.deleteFramebuffer(fbo);
      gl.deleteTexture(tex);
      this.hdr = false;
      return this.target(w, h);
    }
    return { fbo, tex, w, h };
  }

  private free(t: Target | null) {
    if (!t) return;
    this.gl.deleteFramebuffer(t.fbo);
    this.gl.deleteTexture(t.tex);
  }

  private ensureTargets() {
    const c = this.canvas;
    // never trace more than ~1.8M primary rays, however large the display
    const eff = Math.min(this.scale, Math.sqrt(1.8e6 / Math.max(1, c.width * c.height)));
    const w = Math.max(64, Math.round(c.width * eff));
    const h = Math.max(64, Math.round(c.height * eff));
    if (w === this.lastW && h === this.lastH && this.sceneT) return;
    this.lastW = w;
    this.lastH = h;
    this.free(this.sceneT);
    this.bloom.forEach((b) => this.free(b));
    this.bloom = [];
    this.sceneT = this.target(w, h);
    let bw = w;
    let bh = h;
    for (let i = 0; i < BLOOM_LEVELS; i++) {
      bw = Math.max(2, bw >> 1);
      bh = Math.max(2, bh >> 1);
      this.bloom.push(this.target(bw, bh));
    }
  }

  resize() {
    const c = this.canvas;
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const w = Math.max(2, Math.floor(c.clientWidth * dpr));
    const h = Math.max(2, Math.floor(c.clientHeight * dpr));
    if (c.width !== w || c.height !== h) {
      c.width = w;
      c.height = h;
    }
  }

  /** feed frame times (ms) to drive dynamic resolution */
  tick(ms: number) {
    if (!this.adaptive) return;
    this.frameAvg += (Math.min(ms, 100) - this.frameAvg) * 0.1;
    this.sinceUp++;
    if (++this.frameCount < 20) return;
    this.frameCount = 0;
    if (this.ceilingAge++ > 60) this.ceiling = this.maxScale;
    if (this.frameAvg > 21 && this.scale > this.minScale) {
      // too slow: drop resolution; if we had just probed upward, remember that as the ceiling
      if (this.sinceUp < 200) {
        this.ceiling = this.scale * 0.94;
        this.ceilingAge = 0;
      }
      this.scale = Math.max(this.minScale, this.scale * (this.frameAvg > 36 ? 0.75 : 0.88));
      this.frameAvg = 17;
      this.stable = 0;
    } else if (this.frameAvg < 17.8) {
      // holding the display rate: after a calm stretch, probe a little higher
      if (++this.stable >= 5 && this.scale < Math.min(this.maxScale, this.ceiling)) {
        this.scale = Math.min(this.maxScale, this.ceiling, this.scale * 1.07);
        this.sinceUp = 0;
        this.stable = 0;
      }
    } else this.stable = 0;
  }

  render(f: FrameState) {
    const gl = this.gl;
    this.ensureTargets();
    const st = this.sceneT!;
    const ldr = this.hdr ? 0 : 1;
    gl.bindVertexArray(this.vao);
    gl.disable(gl.BLEND);

    // ---- ray traced scene
    gl.bindFramebuffer(gl.FRAMEBUFFER, st.fbo);
    gl.viewport(0, 0, st.w, st.h);
    gl.useProgram(this.scene);
    const u = this.uScene;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.cityTex);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.noiseTex);
    gl.uniform1i(u.uCity, 0);
    gl.uniform1i(u.uNoise, 1);
    gl.uniform2f(u.uRes, st.w, st.h);
    gl.uniform1f(u.uTime, f.time);
    gl.uniform3fv(u.uCamPos, f.camPos);
    gl.uniformMatrix3fv(u.uCamMat, false, f.camMat);
    gl.uniform1f(u.uFov, f.fov);
    gl.uniform4fv(u.uCarPos, f.carPos);
    gl.uniformMatrix3fv(u.uCarRot, false, f.carRot);
    gl.uniform4fv(u.uCarCol, f.carCol);
    gl.uniform4fv(u.uBeacon, f.beacons);
    gl.uniform3fv(u.uSigZ, f.sigZ);
    gl.uniform3fv(u.uSigX, f.sigX);
    gl.uniform1f(u.uDusk, f.dusk);
    gl.uniform1f(u.uWet, f.wet);
    gl.uniform1f(u.uFog, f.fog);
    gl.uniform1f(u.uLDR, ldr);
    gl.uniform1i(u.uSteps, this.steps);
    gl.uniform1i(u.uRSteps, this.rsteps);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // ---- bloom down
    gl.activeTexture(gl.TEXTURE0);
    gl.useProgram(this.down);
    gl.uniform1i(this.uDown.uTex, 0);
    gl.uniform1f(this.uDown.uLDR, ldr);
    let src = st;
    for (let i = 0; i < this.bloom.length; i++) {
      const dst = this.bloom[i];
      gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fbo);
      gl.viewport(0, 0, dst.w, dst.h);
      gl.bindTexture(gl.TEXTURE_2D, src.tex);
      gl.uniform2f(this.uDown.uTexel, 1 / src.w, 1 / src.h);
      gl.uniform1f(this.uDown.uThresh, i === 0 ? 1.1 : 0);
      gl.uniform1f(this.uDown.uOutScale, i === 0 && ldr ? 1 / 16 : 1);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      src = dst;
    }
    // ---- bloom up (additive)
    gl.useProgram(this.up);
    gl.uniform1i(this.uUp.uTex, 0);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    for (let i = this.bloom.length - 1; i > 0; i--) {
      const s = this.bloom[i];
      const dst = this.bloom[i - 1];
      gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fbo);
      gl.viewport(0, 0, dst.w, dst.h);
      gl.bindTexture(gl.TEXTURE_2D, s.tex);
      gl.uniform2f(this.uUp.uTexel, 1 / s.w, 1 / s.h);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    gl.disable(gl.BLEND);

    // ---- composite to screen
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.useProgram(this.comp);
    const uc = this.uComp;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, st.tex);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.bloom[0].tex);
    gl.uniform1i(uc.uScene, 0);
    gl.uniform1i(uc.uBloom, 1);
    gl.uniform2f(uc.uRes, this.canvas.width, this.canvas.height);
    gl.uniform2f(uc.uSceneTexel, 1 / st.w, 1 / st.h);
    gl.uniform1f(uc.uTime, f.time);
    gl.uniform1f(uc.uExposure, f.exposure);
    gl.uniform1f(uc.uLDR, ldr);
    gl.uniform1f(uc.uBloomK, 0.105);
    gl.uniform1f(uc.uWet, f.wet);
    gl.uniform1f(uc.uSpeed, f.speed);
    gl.uniform1f(uc.uFlash, f.flash);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
}
