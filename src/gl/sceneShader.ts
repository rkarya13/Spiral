// Full-screen GPU ray tracer for the city.
// Primary rays + one traced reflection bounce (wet asphalt, glass, car paint).
export const NCARS = 12;
export const NBEACON = 3;

export const VERT = `#version 300 es
in vec2 aPos;
out vec2 vUv;
void main(){ vUv = aPos*0.5+0.5; gl_Position = vec4(aPos,0.0,1.0); }
`;

export const SCENE_FRAG = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

#define NCARS ${NCARS}
#define NBEACON ${NBEACON}
#define CELL 64.0
#define HALF 32.0
#define FAR 1500.0
#define HMAX 235.0

uniform vec2 uRes;
uniform float uTime;
uniform vec3 uCamPos;
uniform mat3 uCamMat;
uniform float uFov;
uniform sampler2D uCity;
uniform sampler2D uNoise;
uniform vec4 uCarPos[NCARS];
uniform mat3 uCarRot[NCARS];
uniform vec4 uCarCol[NCARS];
uniform vec4 uBeacon[NBEACON];
uniform vec3 uSigZ;
uniform vec3 uSigX;
uniform float uDusk;
uniform float uWet;
uniform float uFog;
uniform float uLDR;
uniform int uSteps;
uniform int uRSteps;

out vec4 fragColor;

struct Hit { float t; int kind; vec3 n; ivec2 cell; int part; int car; vec3 lp; };

const vec3 SUN = vec3(-0.5983, 0.0698, 0.7982);
const vec3 LAMPCOL = vec3(1.0, 0.74, 0.44);
const vec3 BEACONCOL = vec3(0.25, 0.9, 1.0);

// lamp layout inside one cell (x, z, height). First 4: mid-block, last 4: corners.
const vec3 LP[8] = vec3[8](
  vec3( 24.3, 0.0, 8.0), vec3(-24.3, 0.0, 8.0), vec3(0.0, 24.3, 8.0), vec3(0.0,-24.3, 8.0),
  vec3( 24.0, 24.0, 9.0), vec3(-24.0, 24.0, 9.0), vec3(24.0,-24.0, 9.0), vec3(-24.0,-24.0, 9.0));
// lamps as seen from a folded (abs) position within the cell
const vec3 LF[8] = vec3[8](
  vec3(24.3, 0.0, 8.0), vec3(0.0, 24.3, 8.0), vec3(39.7, 0.0, 8.0), vec3(0.0, 39.7, 8.0),
  vec3(24.0, 24.0, 9.0), vec3(40.0, 24.0, 9.0), vec3(24.0, 40.0, 9.0), vec3(40.0, 40.0, 9.0));

float h11(float p){ p = fract(p*0.1031); p *= p+33.33; p *= p+p; return fract(p); }
float h21(vec2 p){ vec3 p3 = fract(vec3(p.xyx)*0.1031); p3 += dot(p3, p3.yzx+33.33); return fract((p3.x+p3.y)*p3.z); }
float max3(vec3 v){ return max(v.x, max(v.y, v.z)); }
float bx(float x, float a, float b, float w){ w = max(w, 1e-4); return smoothstep(a-w, a+w, x)*smoothstep(b+w, b-w, x); }
// smooth value noise from white-noise channels (b,a)
vec4 sn(vec2 p){ vec2 i = floor(p); vec2 f = fract(p); f = f*f*(3.0-2.0*f); return textureLod(uNoise, (i+f+0.5)/256.0, 0.0); }

void cellData(ivec2 c, out vec4 A, out vec4 B){
  ivec2 w = ivec2(c.x & 63, c.y & 63);
  A = texelFetch(uCity, ivec2(w.x*2, w.y), 0);
  B = texelFetch(uCity, ivec2(w.x*2+1, w.y), 0);
}

// ------------------------------------------------------------------ sky
vec3 skyBase(vec3 rd){
  float y = max(rd.y, 0.0);
  float day = 1.0 - uDusk;
  vec3 zen = mix(vec3(0.006,0.010,0.024), vec3(0.085,0.15,0.33), day);
  vec3 hor = mix(vec3(0.050,0.046,0.058), vec3(0.50,0.40,0.42), day);
  vec3 col = mix(hor, zen, pow(y, 0.42));
  vec2 h = normalize(rd.xz + vec2(1e-5));
  float sa = max(dot(h, normalize(SUN.xz)), 0.0);
  float glow = pow(sa, 5.0)*exp(-y*5.0);
  col += vec3(1.9,0.70,0.24)*glow*day*day*1.3;
  col += vec3(0.9,0.35,0.30)*pow(sa,1.5)*exp(-y*2.2)*day*0.25;
  return col;
}
vec3 sky(vec3 rd){
  vec3 col = skyBase(rd);
  if (rd.y > 0.005){
    float day = 1.0 - uDusk;
    vec2 cp = rd.xz/(rd.y+0.10);
    cp += uTime*0.003;
    float c = textureLod(uNoise, cp*0.035, 0.0).r*0.75 + textureLod(uNoise, cp*0.11 + 0.3, 0.0).g*0.35;
    float cov = smoothstep(0.42, 0.72, c);
    vec2 h = normalize(rd.xz + vec2(1e-5));
    float sa = max(dot(h, normalize(SUN.xz)), 0.0);
    vec3 lit = vec3(1.5,0.62,0.34)*pow(sa,3.0)*day*day*exp(-rd.y*2.5);
    vec3 under = mix(vec3(0.060,0.050,0.050), vec3(0.20,0.21,0.27), day);
    vec3 cc = under*(0.55+0.9*smoothstep(0.5,0.9,c)) + lit*(1.2-0.8*smoothstep(0.5,0.85,c));
    col = mix(col, cc, cov*0.85*smoothstep(0.0, 0.18, rd.y));
  }
  return col;
}
vec3 applyFog(vec3 col, float t, vec3 rd){
  float f = 1.0 - exp(-t*uFog/(1.0+max(rd.y,0.0)*5.0));
  vec3 fc = skyBase(vec3(rd.x, 0.03, rd.z))*0.9;
  return mix(col, fc, f);
}

// ------------------------------------------------------------------ car SDF
float sdRBox(vec3 p, vec3 b, float r){ vec3 q = abs(p)-b+r; return length(max(q,0.0))+min(max(q.x,max(q.y,q.z)),0.0)-r; }
vec2 carMap(vec3 p){
  p.x = abs(p.x);
  float body = sdRBox(p - vec3(0.0,0.60,0.0), vec3(0.93 - 0.05*smoothstep(1.2,2.3,abs(p.z)),0.26,2.25), 0.22);
  vec3 q = p - vec3(0.0,1.03,-0.22);
  q.x += q.y*0.34;
  q.z = abs(q.z) + max(q.y,-0.25)*0.95;
  float cab = sdRBox(q, vec3(0.80,0.27,1.12), 0.2);
  float k = 0.2;
  float hh = clamp(0.5+0.5*(cab-body)/k, 0.0, 1.0);
  float d = mix(cab, body, hh) - k*hh*(1.0-hh);
  vec3 wp = vec3(p.x-0.82, p.y-0.34, abs(p.z)-1.40);
  float wr = length(wp.yz);
  d = max(d, -max(wr-0.43, abs(wp.x)-0.32));
  float wheel = max(wr-0.34, abs(wp.x)-0.13) - 0.02;
  if (wheel < d) return vec2(wheel, 1.0);
  return vec2(d, 0.0);
}
vec3 carNormal(vec3 p){
  vec2 e = vec2(0.008, -0.008);
  return normalize(e.xyy*carMap(p+e.xyy).x + e.yyx*carMap(p+e.yyx).x + e.yxy*carMap(p+e.yxy).x + e.xxx*carMap(p+e.xxx).x);
}

// ------------------------------------------------------------------ helpers
vec3 lampGlow(vec3 ro, vec3 rd, vec3 c, float tLimit, float size){
  vec3 oc = c - ro; float tca = dot(oc, rd);
  if (tca < 0.0 || tca > tLimit) return vec3(0.0);
  float d2 = dot(oc,oc) - tca*tca;
  float r = max(size, tca*0.0016);
  float e = size/r; e *= e;
  float core = exp(-d2/(r*r))*e;
  float halo = 1.0/(1.0 + d2*(2.5 + 60.0/(1.0+tca*0.2)));
  float atten = exp(-tca*uFog*0.8);
  return vec3(core*24.0 + halo*(0.06 + uFog*75.0))*atten;
}

bool boxHit(vec3 ro, vec3 rd, vec3 inv, vec3 bmin, vec3 bmax, out float tN, out vec3 n){
  vec3 t0 = (bmin - ro)*inv, t1 = (bmax - ro)*inv;
  vec3 tmin = min(t0,t1), tmax = max(t0,t1);
  tN = max(max(tmin.x,tmin.y),tmin.z);
  float tF = min(min(tmax.x,tmax.y),tmax.z);
  n = vec3(0.0,1.0,0.0);
  if (tN > tF || tN < 0.0) return false;
  n = -sign(rd)*step(tmin.yzx, tmin.xyz)*step(tmin.zxy, tmin.xyz);
  return true;
}

float poleHit(vec3 ro, vec3 rd, vec2 c, float r, float h, out vec3 n){
  vec2 oc = ro.xz - c;
  float a = dot(rd.xz, rd.xz) + 1e-6;
  float b = dot(oc, rd.xz);
  r += 0.0007*length(oc);
  float cc = dot(oc,oc) - r*r;
  float disc = b*b - a*cc;
  n = vec3(0.0,1.0,0.0);
  if (disc < 0.0) return -1.0;
  float t = (-b - sqrt(disc))/a;
  if (t < 0.0) return -1.0;
  float y = ro.y + rd.y*t;
  if (y < 0.0 || y > h) return -1.0;
  vec2 nn = (oc + rd.xz*t)/r;
  n = vec3(nn.x, 0.0, nn.y);
  return t;
}

// ------------------------------------------------------------------ trace
Hit trace(vec3 ro, vec3 rd, int maxSteps, out vec3 glow){
  Hit h; h.t = FAR; h.kind = 0; h.n = vec3(0.0,1.0,0.0); h.cell = ivec2(0); h.part = 0; h.car = -1; h.lp = vec3(0.0);
  glow = vec3(0.0);
  rd += vec3(equal(rd, vec3(0.0)))*1e-5;
  vec3 inv = 1.0/rd;
  if (rd.y < 0.0){ float tg = -ro.y*inv.y; if (tg < FAR){ h.t = tg; h.kind = 1; } }

  // dynamic cars (sphere reject -> OBB -> SDF march)
  for (int i=0;i<NCARS;i++){
    vec4 cp = uCarPos[i];
    if (cp.w < 0.5) continue;
    vec3 oc = ro - cp.xyz;
    vec3 os = oc - vec3(0.0,0.7,0.0);
    float b = dot(os, rd); float c2 = dot(os,os) - 7.3;
    if (c2 > 0.0 && (b > 0.0 || b*b < c2)) continue;
    vec3 lo = uCarRot[i]*oc; vec3 ld = uCarRot[i]*rd;
    ld += vec3(equal(ld, vec3(0.0)))*1e-5;
    vec3 li = 1.0/ld;
    vec3 t0 = (vec3(-1.02,0.0,-2.32) - lo)*li, t1 = (vec3(1.02,1.36,2.32) - lo)*li;
    vec3 tmn = min(t0,t1), tmx = max(t0,t1);
    float tN = max(max(tmn.x,tmn.y),max(tmn.z,0.0));
    float tF = min(min(tmx.x,tmx.y),min(tmx.z,h.t));
    if (tN > tF) continue;
    float t = tN;
    for (int k=0;k<44;k++){
      vec3 q = lo + ld*t;
      float d = carMap(q).x;
      if (d < 0.0025){ h.t = t; h.kind = 3; h.car = i; h.lp = q; break; }
      t += d*0.92;
      if (t > tF) break;
    }
  }

  // city grid DDA
  ivec2 cell = ivec2(floor((ro.xz + HALF)/CELL));
  vec2 rdxz = rd.xz;
  vec2 inv2 = 1.0/rdxz;
  ivec2 stp = ivec2(sign(rdxz));
  vec2 cellMin = vec2(cell)*CELL - HALF;
  vec2 tNext = ((cellMin + step(0.0, rdxz)*CELL) - ro.xz)*inv2;
  vec2 tDelta = abs(inv2)*CELL;
  float tCur = 0.0;
  vec3 sigCol = abs(rd.z) > abs(rd.x) ? uSigZ : uSigX;
  for (int i=0;i<maxSteps;i++){
    float tExit = min(tNext.x, tNext.y);
    vec4 A, B; cellData(cell, A, B);
    vec2 cc = vec2(cell)*CELL;
    float tb; vec3 nb;
    if (A.x > 0.0){
      if (boxHit(ro, rd, inv, vec3(cc.x-A.y, -1.0, cc.y-A.z), vec3(cc.x+A.y, A.x, cc.y+A.z), tb, nb) && tb < h.t){
        h.t = tb; h.kind = 2; h.n = nb; h.cell = cell; h.part = 0;
      }
      if (B.x > 0.0){
        float qz = floor(B.w/128.0);
        vec2 th = vec2(B.w - qz*128.0, qz)*0.25;
        vec2 tc = cc + B.yz;
        if (boxHit(ro, rd, inv, vec3(tc.x-th.x, -1.0, tc.y-th.y), vec3(tc.x+th.x, B.x, tc.y+th.y), tb, nb) && tb < h.t){
          h.t = tb; h.kind = 2; h.n = nb; h.cell = cell; h.part = 1;
        }
        if (B.x > 105.0){
          float bl = 0.35 + 0.65*step(0.5, fract(uTime*0.45 + A.w*5.0));
          glow += vec3(1.0,0.06,0.03)*lampGlow(ro, rd, vec3(tc.x, B.x+1.5, tc.y), h.t, 0.5)*bl*0.5;
        }
      }
    }
    float tSeg = min(tExit, h.t);
    float y0 = ro.y + rd.y*tCur, y1 = ro.y + rd.y*tSeg;
    float yLo = min(y0,y1), yHi = max(y0,y1);
    if (yLo < 11.0){
      // lamp heads sit between 5.6 m and 9 m: only rays crossing that band can see their glow
      if (yHi > 3.6){
        for (int k=0;k<8;k++){
          vec3 lp = LP[k];
          glow += LAMPCOL*lampGlow(ro, rd, vec3(cc.x+lp.x, lp.z, cc.y+lp.y), h.t, 0.34);
          if (k >= 4){
            glow += sigCol*lampGlow(ro, rd, vec3(cc.x+lp.x*1.03, 5.6, cc.y+lp.y*1.03), h.t, 0.22)*0.3;
          }
        }
      }
      if (tCur < 170.0 && yLo < 9.0){
        for (int k=0;k<8;k++){
          vec3 lp = LP[k];
          float tp = poleHit(ro, rd, cc + lp.xy, 0.085, lp.z - 0.2, nb);
          if (tp > 0.0 && tp < h.t){ h.t = tp; h.kind = 4; h.n = nb; h.cell = cell; }
        }
      }
    }
    if (tExit >= h.t) break;
    if (rd.y > 0.0 && ro.y + rd.y*tExit > HMAX) break;
    if (tNext.x < tNext.y){ tNext.x += tDelta.x; cell.x += stp.x; }
    else { tNext.y += tDelta.y; cell.y += stp.y; }
    tCur = tExit;
  }

  // car lamps
  for (int i=0;i<NCARS;i++){
    vec4 cp = uCarPos[i];
    if (cp.w < 0.5) continue;
    vec3 fw = vec3(uCarRot[i][0].z, uCarRot[i][1].z, uCarRot[i][2].z);
    vec3 rt = vec3(uCarRot[i][0].x, uCarRot[i][1].x, uCarRot[i][2].x);
    vec3 base = cp.xyz + vec3(0.0,0.66,0.0);
    vec3 ob = base - ro;
    float tcb = dot(ob, rd);
    if (tcb < -3.0 || tcb > h.t + 3.0) continue;
    if (dot(ob,ob) - tcb*tcb > 25.0) continue;
    float facing = dot(fw, -rd);
    if (facing > 0.0){
      float fI = smoothstep(0.0, 0.5, facing);
      glow += vec3(1.0,0.95,0.86)*(lampGlow(ro, rd, base + fw*2.3 + rt*0.62, h.t+0.15, 0.13) + lampGlow(ro, rd, base + fw*2.3 - rt*0.62, h.t+0.15, 0.13))*fI*0.8;
    } else {
      float fI = smoothstep(0.0, 0.4, -facing)*(0.05 + 0.4*uCarCol[i].a);
      glow += vec3(1.0,0.05,0.03)*(lampGlow(ro, rd, base - fw*2.3 + rt*0.6, h.t+0.15, 0.13) + lampGlow(ro, rd, base - fw*2.3 - rt*0.6, h.t+0.15, 0.13))*fI;
    }
  }
  // delivery beacons (volumetric light shafts)
  for (int i=0;i<NBEACON;i++){
    vec4 bc = uBeacon[i];
    if (bc.z < 0.01) continue;
    vec2 oc = bc.xy - ro.xz;
    float a = dot(rd.xz, rd.xz) + 1e-5;
    float tb = dot(oc, rd.xz)/a;
    if (tb > 0.0 && tb < h.t){
      vec2 dv = oc - rd.xz*tb;
      float d2 = dot(dv,dv);
      float y = ro.y + rd.y*tb;
      float w = 0.45 + tb*0.006;
      float nearK = smoothstep(8.0, 130.0, tb);
      float beam = exp(-d2/(w*w))*mix(0.9, 6.0, nearK) + mix(0.25, 2.2, nearK)/(1.0 + d2*0.3);
      beam *= smoothstep(-0.5, 1.5, y)*(0.3 + 0.7*exp(-max(y,0.0)/90.0));
      beam *= 0.8 + 0.2*sin(uTime*5.0 - y*0.35 + bc.w);
      glow += BEACONCOL*beam*bc.z*min(inversesqrt(a), 2.5);
    }
  }
  return h;
}

// ------------------------------------------------------------------ lighting
vec3 lampLight(vec3 p, vec3 n){
  vec2 c = floor((p.xz + HALF)/CELL)*CELL;
  vec2 l = p.xz - c;
  vec2 s = vec2(l.x < 0.0 ? -1.0 : 1.0, l.y < 0.0 ? -1.0 : 1.0);
  float sum = 0.0;
  for (int k=0;k<8;k++){
    vec3 lf = LF[k];
    vec3 L = vec3(c.x + s.x*lf.x, lf.z, c.y + s.y*lf.y) - p;
    float d2 = dot(L,L);
    float id = inversesqrt(d2);
    float ndl = max(dot(n, L)*id, 0.0);
    float down = L.y*id;
    sum += ndl*smoothstep(-0.15, 0.45, down)/(d2 + 6.0);
  }
  return LAMPCOL*sum*92.0;
}

vec3 lighting(vec3 p, vec3 n){
  float day = 1.0 - uDusk;
  vec3 skyAmb = mix(vec3(0.030,0.038,0.062), vec3(0.26,0.35,0.56), day);
  vec3 gndAmb = mix(vec3(0.030,0.025,0.020), vec3(0.11,0.10,0.09), day);
  vec3 E = mix(gndAmb, skyAmb, n.y*0.5+0.5);
  E += vec3(1.25,0.55,0.26)*max(dot(n, SUN),0.0)*day*day*smoothstep(12.0, 70.0, p.y)*1.1;
  if (p.y < 45.0) E += lampLight(p, n);
  for (int i=0;i<NCARS;i++){
    vec4 cp = uCarPos[i];
    if (cp.w < 0.5) continue;
    vec3 d = p - cp.xyz;
    if (dot(d,d) > 3600.0) continue;
    vec3 q = uCarRot[i]*d;
    float zf = q.z - 2.2;
    if (zf > 0.0){
      float w = 1.0 + zf*0.22;
      float sp = exp(-(q.x*q.x)/(w*w))*smoothstep(3.2, 0.6, q.y);
      vec3 fw = vec3(uCarRot[i][0].z, uCarRot[i][1].z, uCarRot[i][2].z);
      float sf = mix(max(dot(n, -fw), 0.0)*1.6, 1.0, smoothstep(0.3, 0.8, n.y));
      E += vec3(1.0,0.94,0.84)*sp*sf*smoothstep(0.0, 2.5, zf)*5.0/(1.0 + zf*zf*0.010);
    } else {
      vec3 dq = q - vec3(0.0,0.7,-2.5);
      E += vec3(1.0,0.04,0.02)*(0.35 + 2.5*uCarCol[i].a)/(1.0 + dot(dq,dq)*1.2);
    }
  }
  for (int i=0;i<NBEACON;i++){
    vec4 bc = uBeacon[i];
    if (bc.z < 0.01) continue;
    vec3 L = vec3(bc.x, 2.5, bc.y) - p;
    float d2 = dot(L,L);
    E += BEACONCOL*bc.z*(0.3+0.7*max(dot(n,L)*inversesqrt(d2),0.0))*9.0/(4.0 + d2);
  }
  return E;
}

// ------------------------------------------------------------------ materials
vec3 lightTint(float h){ return mix(vec3(1.0,0.60,0.28), vec3(0.80,0.90,1.0), smoothstep(0.62,0.92,h)); }
vec3 signTint(float h){
  if (h < 0.2) return vec3(1.0,0.10,0.07);
  if (h < 0.4) return vec3(0.10,0.75,1.0);
  if (h < 0.55) return vec3(1.0,0.22,0.55);
  if (h < 0.7) return vec3(0.25,1.0,0.45);
  if (h < 0.85) return vec3(1.0,0.58,0.10);
  return vec3(1.0,0.97,0.9);
}

// fake rooms behind the glass: intersect the view ray with a unit box (interior mapping)
vec3 interior(vec2 f, vec3 d, float h){
  d += vec3(equal(d, vec3(0.0)))*1e-4;
  vec3 o = vec3(f, 0.0);
  vec3 tA = (step(0.0, d) - o)/d;
  float t = min(tA.x, min(tA.y, tA.z));
  vec3 q = o + d*t;
  vec3 c;
  if (t == tA.z){
    vec2 g = floor(q.xy*vec2(4.0, 3.0) + h*7.0);
    float k = h21(g + h*31.0);
    c = mix(vec3(0.42,0.40,0.38), vec3(0.95,0.9,0.85), k*k);
    c *= 0.5 + 0.5*smoothstep(0.12, 0.45, q.y + 0.15*h21(vec2(floor(q.x*5.0), h*13.0)));
  } else if (t == tA.y){
    if (d.y > 0.0) c = vec3(0.75) + vec3(0.9)*step(0.62, fract(q.z*2.0 + h))*step(0.3, fract(q.x*2.0 + h*3.0));
    else c = vec3(0.26,0.23,0.20);
  } else {
    float k = h21(floor(q.zy*vec2(3.0, 4.0)) + h*17.0);
    c = mix(vec3(0.30,0.28,0.27), vec3(0.72,0.66,0.60), k)*(0.6 + 0.4*smoothstep(0.1, 0.5, q.y));
  }
  return c*(1.0 - 0.55*q.z)*(0.55 + 0.45*smoothstep(0.0, 0.8, q.y));
}

void facade(vec3 p, vec3 rd, vec3 n, vec4 A, float top, int part, float px, out vec3 alb, out vec3 emi, out float F0, out float gloss){
  emi = vec3(0.0); F0 = 0.04;
  if (n.y > 0.5){ alb = vec3(0.07,0.07,0.075); gloss = 0.35*uWet; return; }
  float s = fract(A.w + float(part)*0.37);
  bool xf = abs(n.x) > 0.5;
  float u = xf ? p.z : p.x;
  float face = xf ? (n.x > 0.0 ? 1.0 : 2.0) : (n.z > 0.0 ? 3.0 : 4.0);
  int style = int(fract(s*17.31)*5.0);
  float bayW = 2.6 + 1.6*fract(s*5.71);
  float flH = 3.5 + 0.5*fract(s*3.37);
  float wk = fract(s*29.3);
  vec3 wall = wk < 0.3 ? vec3(0.34,0.33,0.32) : (wk < 0.5 ? vec3(0.42,0.36,0.28) : (wk < 0.7 ? vec3(0.20,0.105,0.08) : (wk < 0.85 ? vec3(0.12,0.12,0.13) : vec3(0.50,0.49,0.47))));
  vec4 wn = textureLod(uNoise, vec2(u*0.011, p.y*0.0045) + s, 0.0);
  wall *= 0.62 + 0.55*wn.r;
  wall *= mix(1.0, 0.72, uWet*smoothstep(0.45,0.65,wn.g));
  vec3 glassTint = mix(vec3(0.012,0.018,0.024), vec3(0.026,0.020,0.014), step(0.6, fract(s*41.7)));
  // panel joints / courses on solid walls
  float jd = 1.0 - smoothstep(0.02, 0.12, px);
  wall *= 1.0 - 0.16*jd*max(step(fract(p.y*1.6), 0.07), step(fract(u*0.8 + floor(p.y*1.6)*0.5), 0.035));
  float win = 0.0, gl = 0.0;
  float y = p.y;
  float du = xf ? rd.z : rd.x;
  float dd = max(dot(rd, -n), 0.02);
  float base = part == 0 ? 4.6 : 0.0;
  if (y < base){
    // street-level storefronts
    float shopW = 6.0 + 4.0*fract(s*9.1);
    float su = u/shopW; float sid = floor(su); float sf = fract(su);
    float sh = h21(vec2(sid + face*7.0, floor(s*997.0)));
    float wx = px/shopW;
    float gm = bx(sf, 0.05, 0.95, wx)*bx(y, 0.45, 3.25, px);
    gm *= mix(1.0, smoothstep(0.012, 0.03, abs(fract(sf*3.0+0.5)-0.5)), 1.0 - smoothstep(0.05, 0.3, px));
    float open = step(0.28, sh);
    vec3 sc = lightTint(fract(sh*7.7));
    vec3 room = interior(vec2(sf, clamp(y/3.7, 0.0, 1.0)), vec3(du/shopW, rd.y/3.7, dd/(4.0 + 4.0*fract(sh*5.1))), sh);
    // window display silhouettes in front of the lit room
    float dc = floor(u*1.6);
    float dh = h21(vec2(dc, sid + face*5.0));
    float sil = step(y, 0.55 + 1.25*dh*step(0.35, dh))*step(0.12, abs(fract(u*1.6) - 0.5)*0.0 + 0.2);
    sil = mix(sil*0.8, 0.25, smoothstep(0.03, 0.25, px));
    emi = sc*room*(0.32 + 0.5*fract(sh*3.3))*open*gm*(1.0 - sil);
    float sg = bx(y, 3.6, 4.35, px)*bx(sf, 0.14, 0.86, wx)*step(0.42, sh);
    float txt = step(0.4, h21(vec2(floor(u*2.4), sid + face)))*bx(y, 3.78, 4.18, px);
    emi += signTint(fract(sh*11.3))*sg*(0.5 + 2.4*txt)*1.3;
    alb = mix(wall*0.55, glassTint, gm);
    gl = gm;
  } else {
    vec2 g = vec2(u/bayW, (y-base)/flH);
    vec2 id = floor(g); vec2 f = fract(g);
    float wx = px/bayW, wy = px/flH;
    if (style == 0){ win = bx(f.x,0.04,0.96,wx)*bx(f.y,0.08,0.74,wy); gl = bx(f.x,0.04,0.96,wx)*bx(f.y,0.03,0.97,wy); wall = vec3(0.05); }
    else if (style == 1){ win = bx(f.x,0.22,0.78,wx)*bx(f.y,0.22,0.78,wy); gl = win; }
    else if (style == 2){ win = bx(f.y,0.30,0.80,wy)*bx(f.x,0.03,0.97,wx); gl = win; }
    else if (style == 3){ win = bx(f.x,0.30,0.97,wx)*bx(f.y,0.10,0.86,wy); gl = bx(f.x,0.30,0.97,wx); }
    else { win = bx(f.x,0.025,0.975,wx)*bx(f.y,0.18,0.97,wy); gl = bx(f.x,0.025,0.975,wx); wall = vec3(0.035); glassTint *= 0.7; }
    if (style != 0 && style != 4){ float cap = smoothstep(1.3, 1.0, top - y); win *= 1.0-cap; gl *= 1.0-cap; }
    float wh = h21(id + vec2(face*17.0, floor(s*811.0)));
    float floorLit = step(0.84, h11(id.y*1.7 + s*91.0 + face));
    float lit = max(step(0.70, wh), floorLit*step(0.2, wh));
    vec3 lc = lightTint(h11(wh*71.3 + 0.1));
    float bri = 0.35 + 1.9*h11(wh*13.7 + 2.0);
    vec3 room = interior(f, vec3(du/bayW, rd.y/flH, dd/4.5), wh);
    float blind = mix(1.0, 0.4, step(1.0 - f.y, 0.2 + 0.5*h11(wh*5.1))*step(0.55, h11(wh*9.7)));
    emi = lc*room*bri*blind*lit*win*1.1;
    alb = mix(wall, glassTint, gl);
  }
  F0 = mix(0.04, 0.075, gl);
  gloss = mix(0.22*uWet, 1.0, gl);
}

void groundMat(vec3 p, float px, out vec3 alb, out vec3 emi, out vec3 n, out float F0, out float gloss, out float ao){
  vec2 cf = floor((p.xz + HALF)/CELL);
  vec2 c = cf*CELL; vec2 l = p.xz - c; vec2 a = abs(l);
  float m = max(a.x, a.y);
  vec4 A, B; cellData(ivec2(cf), A, B);
  emi = vec3(0.0); ao = 1.0; F0 = 0.028;
  vec4 nP = textureLod(uNoise, p.xz*0.013, 0.0);
  vec4 nM = textureLod(uNoise, p.xz*0.075 + 0.37, clamp(log2(px*19.0 + 1e-4), 0.0, 8.0));
  float lodF = clamp(log2(px*20.0 + 1e-4), 0.0, 8.0);
  vec4 nF = textureLod(uNoise, p.xz*0.078, lodF);
  float fineK = 1.0 - smoothstep(1.0, 5.0, lodF);
  float pud = 0.0; float bump = 0.055;
  if (m > 25.0){
    bool inter = min(a.x, a.y) > 25.0;
    float across = 32.0 - m;
    float along = min(a.x, a.y);
    pud = smoothstep(0.46, 0.62, nP.r + 0.10*smoothstep(4.0, 7.0, across) - 0.05);
    alb = vec3(0.050,0.050,0.053)*(0.86 + 0.28*nF.b*fineK)*(0.8 + 0.4*nP.g);
    alb = mix(alb, vec3(0.022,0.023,0.026), pud*0.8);
    float wear = smoothstep(0.20, 0.52, nM.g*0.75 + nF.a*0.4);
    if (!inter){
      float w = px*0.7;
      float mk = bx(across, 0.07, 0.19, w);
      vec3 mc = vec3(0.60,0.43,0.06);
      float dash = bx(across, 3.43, 3.57, w)*step(fract(along/8.0 + 0.25), 0.42)*step(along, 19.0);
      float edge = bx(across, 6.55, 6.68, w)*step(along, 20.5);
      float zeb = bx(along, 21.3, 24.2, w)*step(fract(across/1.15 + 0.2), 0.52)*step(across, 6.9);
      float stopl = bx(along, 19.5, 20.0, w)*step(across, 6.6);
      float white = max(max(dash, edge), max(zeb, stopl*0.8));
      alb = mix(alb, mc, mk*wear*0.9);
      alb = mix(alb, vec3(0.50,0.50,0.48), white*wear*0.9);
      bump *= 1.0 - 0.5*max(white, mk);
    }
    ao *= mix(0.55, 1.0, smoothstep(25.0, 25.7, m));
    gloss = mix(0.50, 1.0, pud)*mix(0.35, 1.0, uWet);
  } else if (m > 22.0 || A.x > 0.0){
    float ts = m > 22.0 ? 0.9 : 1.8;
    vec2 tl = fract(p.xz/ts);
    float j = smoothstep(0.0, 0.035 + px, min(min(tl.x, tl.y), min(1.0-tl.x, 1.0-tl.y))*ts);
    float tv = h21(floor(p.xz/ts));
    alb = vec3(0.15,0.146,0.14)*(0.62 + 0.38*j)*(0.8 + 0.25*tv*fineK + 0.3*nP.g);
    if (m > 24.65) alb = vec3(0.22,0.22,0.21)*(0.8+0.3*nP.g);
    pud = smoothstep(0.56, 0.66, nP.r)*0.8;
    alb = mix(alb, alb*0.55, pud);
    gloss = mix(0.40, 1.0, pud)*mix(0.3, 1.0, uWet);
    bump = 0.035;
    if (A.x > 0.0){ float d = max(a.x - A.y, a.y - A.z); ao *= 0.5 + 0.5*smoothstep(0.0, 3.5, d); }
  } else {
    // park
    float path = min(min(a.x, a.y), abs(length(l) - 9.0)*1.3);
    float pm = smoothstep(1.6, 1.3, path);
    vec3 grass = vec3(0.028,0.060,0.016)*(0.5 + 1.0*nF.b*fineK + 0.5*nP.g);
    vec3 pav = vec3(0.24,0.22,0.19)*(0.75 + 0.4*nM.r);
    alb = mix(grass, pav, pm);
    gloss = mix(0.06, 0.55, pm)*uWet;
    bump = mix(0.0, 0.04, pm);
  }
  vec2 bn = (nM.rg - 0.5)*bump*(1.0 - 0.75*pud);
  bn += (nF.ba - 0.5)*0.012*fineK*(1.0 - pud)*step(0.001, bump);
  vec2 rip = (textureLod(uNoise, p.xz*0.21 + uTime*vec2(0.11,-0.09), lodF).ba - 0.5)
           + (textureLod(uNoise, p.xz*0.17 - uTime*vec2(0.08,0.12), lodF).ab - 0.5);
  bn += rip*0.006*pud*uWet*fineK;
  n = normalize(vec3(bn.x, 1.0, bn.y));
  // contact shadows under cars
  for (int i=0;i<NCARS;i++){
    vec4 cp = uCarPos[i];
    if (cp.w < 0.5) continue;
    vec3 d = p - cp.xyz;
    if (dot(d,d) > 20.0) continue;
    vec3 q = uCarRot[i]*d;
    vec2 e = max(abs(q.xz) - vec2(0.80,2.10), 0.0);
    ao *= 0.22 + 0.78*smoothstep(0.0, 0.75, length(e));
  }
  // beacon ground rings
  for (int i=0;i<NBEACON;i++){
    vec4 bc = uBeacon[i];
    if (bc.z < 0.01) continue;
    float r = length(p.xz - bc.xy);
    if (r > 8.0) continue;
    float pulse = fract(uTime*0.6 + bc.w);
    float ring = bx(r, 3.6, 3.85, px) + bx(r, pulse*3.5, pulse*3.5 + 0.12, px)*(1.0-pulse)*0.8;
    emi += BEACONCOL*ring*2.2*bc.z;
  }
}

vec3 shade(vec3 ro, vec3 rd, Hit h, out vec3 rn, out vec3 rw){
  rn = h.n; rw = vec3(0.0);
  if (h.kind == 0) return sky(rd);
  vec3 p = ro + rd*h.t;
  float px = h.t*2.0*uFov/uRes.y;
  vec3 alb = vec3(0.1); vec3 emi = vec3(0.0); vec3 n = h.n;
  float F0 = 0.04; float gloss = 0.0; float ao = 1.0;
  vec3 tint = vec3(1.0);
  if (h.kind == 1){
    groundMat(p, px, alb, emi, n, F0, gloss, ao);
  } else if (h.kind == 2){
    vec4 A, B; cellData(h.cell, A, B);
    facade(p, rd, n, A, h.part == 0 ? A.x : B.x, h.part, px, alb, emi, F0, gloss);
    ao = 0.55 + 0.45*smoothstep(0.0, 9.0, p.y);
  } else if (h.kind == 3){
    vec3 lp = h.lp;
    vec3 nl = carNormal(lp);
    n = normalize(transpose(uCarRot[h.car])*nl);
    float mt = carMap(lp).y;
    vec4 cc = uCarCol[h.car];
    float ax = abs(lp.x);
    if (mt > 0.5){
      float wr = length(vec2(lp.y-0.34, abs(lp.z)-1.40));
      float rim = step(wr, 0.215)*step(0.78, ax);
      alb = mix(vec3(0.012), vec3(0.17,0.175,0.185)*(0.55 + 0.45*step(0.5, fract(atan(lp.y-0.34, abs(lp.z)-1.40)*0.7958 + 0.25))), rim);
      F0 = mix(0.03, 0.55, rim); gloss = mix(0.12, 0.8, rim);
    } else {
      alb = cc.rgb*0.8; F0 = 0.07; gloss = 1.0;
      float cz = lp.z + 0.22;
      float sideWin = step(abs(cz), 0.98)*step(0.055, abs(cz + 0.05))*step(0.5, abs(nl.x));
      float endWin = step(0.80, abs(cz))*step(ax, 0.66)*step(abs(nl.x), 0.75);
      float glass = step(0.90, lp.y)*step(lp.y, 1.235)*max(sideWin, endWin);
      alb = mix(alb, vec3(0.008,0.010,0.012), glass);
      F0 = mix(F0, 0.09, glass);
      if (lp.y < 0.44){ alb = vec3(0.016); gloss = 0.3; F0 = 0.04; }
      if (lp.z > 2.10 && lp.y > 0.56 && lp.y < 0.76 && ax > 0.40 && ax < 0.86){ emi = vec3(1.0,0.95,0.86)*9.0; alb = vec3(0.4); }
      if (lp.z < -2.10 && lp.y > 0.62 && lp.y < 0.78 && ax < 0.88){
        float seg = step(0.42, ax);
        emi = vec3(1.0,0.035,0.02)*((1.1 + 12.0*cc.a)*seg + (0.12 + 3.0*cc.a)*(1.0-seg));
        alb = vec3(0.15,0.0,0.0);
      }
    }
    ao = 0.45 + 0.55*smoothstep(0.1, 0.8, lp.y);
  } else {
    alb = vec3(0.035,0.037,0.04); F0 = 0.2; gloss = 0.12;
    ao = 1.0;
  }
  vec3 E = lighting(p, n)*ao;
  float fr = F0 + (1.0-F0)*pow(1.0 - clamp(dot(-rd, n), 0.0, 1.0), 5.0);
  rw = vec3(fr*gloss);
  rn = n;
  return alb*E*(1.0 - 0.7*fr*gloss) + emi;
}

vec3 envApprox(vec3 r){
  vec3 e = skyBase(vec3(r.x, max(r.y, 0.0), r.z));
  return e*smoothstep(-0.2, 0.5, r.y)*0.8 + vec3(0.03,0.026,0.022)*(1.0-uDusk*0.5);
}

void main(){
  vec2 uv = (gl_FragCoord.xy*2.0 - uRes)/uRes.y;
  vec3 rd = normalize(uCamMat*vec3(uv*uFov, 1.0));
  vec3 ro = uCamPos;
  vec3 glow;
  Hit h = trace(ro, rd, uSteps, glow);
  vec3 rn, rw;
  vec3 col = shade(ro, rd, h, rn, rw);
  if (h.kind != 0){
    if (max3(rw) > 0.004){
      vec3 p = ro + rd*h.t;
      vec3 gn = h.kind == 3 ? rn : h.n;
      vec3 r = reflect(rd, rn);
      float dn = dot(r, gn);
      if (dn < 0.02) r = normalize(r + gn*(0.02 - dn));
      vec3 g2;
      Hit h2 = trace(p + gn*0.03, r, uRSteps, g2);
      vec3 rn2, rw2;
      vec3 c2 = shade(p, r, h2, rn2, rw2);
      if (h2.kind != 0){
        c2 += rw2*envApprox(reflect(r, rn2));
        c2 = applyFog(c2, h2.t, r);
      }
      c2 += g2;
      col += rw*c2;
    }
    col = applyFog(col, h.t, rd);
  }
  col += glow;
  col = max(col, vec3(0.0));
  if (uLDR > 0.5) col = sqrt(min(col/16.0, vec3(1.0)));
  fragColor = vec4(col, 1.0);
}
`;

// ---------------------------------------------------------------- post FX
export const DOWN_FRAG = `#version 300 es
precision highp float;
uniform sampler2D uTex;
uniform vec2 uTexel;
uniform float uThresh;
uniform float uLDR;
uniform float uOutScale;
in vec2 vUv;
out vec4 fragColor;
vec3 tap(vec2 uv){
  vec3 c = texture(uTex, uv).rgb;
  if (uThresh > 0.0){
    if (uLDR > 0.5) c = c*c*16.0;
    c = min(c, vec3(40.0));
    float l = max(c.r, max(c.g, c.b));
    float k = max(l - uThresh, 0.0);
    c *= k/(l + 1e-4);
    c /= (1.0 + l*0.04);
  }
  return c;
}
void main(){
  vec3 c = tap(vUv)*0.25;
  c += tap(vUv + uTexel*vec2(-1.0,-1.0))*0.1875;
  c += tap(vUv + uTexel*vec2( 1.0,-1.0))*0.1875;
  c += tap(vUv + uTexel*vec2(-1.0, 1.0))*0.1875;
  c += tap(vUv + uTexel*vec2( 1.0, 1.0))*0.1875;
  fragColor = vec4(c*uOutScale, 1.0);
}
`;

export const UP_FRAG = `#version 300 es
precision highp float;
uniform sampler2D uTex;
uniform vec2 uTexel;
in vec2 vUv;
out vec4 fragColor;
void main(){
  vec3 c = texture(uTex, vUv).rgb*4.0;
  c += texture(uTex, vUv + uTexel*vec2(-1.0, 0.0)).rgb*2.0;
  c += texture(uTex, vUv + uTexel*vec2( 1.0, 0.0)).rgb*2.0;
  c += texture(uTex, vUv + uTexel*vec2( 0.0,-1.0)).rgb*2.0;
  c += texture(uTex, vUv + uTexel*vec2( 0.0, 1.0)).rgb*2.0;
  c += texture(uTex, vUv + uTexel*vec2(-1.0,-1.0)).rgb;
  c += texture(uTex, vUv + uTexel*vec2( 1.0,-1.0)).rgb;
  c += texture(uTex, vUv + uTexel*vec2(-1.0, 1.0)).rgb;
  c += texture(uTex, vUv + uTexel*vec2( 1.0, 1.0)).rgb;
  fragColor = vec4(c/16.0, 1.0);
}
`;

export const COMP_FRAG = `#version 300 es
precision highp float;
uniform sampler2D uScene;
uniform sampler2D uBloom;
uniform vec2 uRes;
uniform vec2 uSceneTexel;
uniform float uTime;
uniform float uExposure;
uniform float uLDR;
uniform float uBloomK;
uniform float uWet;
uniform float uSpeed;
uniform float uFlash;
in vec2 vUv;
out vec4 fragColor;
float hash(vec2 p){ vec3 p3 = fract(vec3(p.xyx)*0.1031); p3 += dot(p3, p3.yzx+33.33); return fract((p3.x+p3.y)*p3.z); }
vec3 scene(vec2 uv){ vec3 c = texture(uScene, uv).rgb; if (uLDR > 0.5) c = c*c*16.0; return c; }
float rain(vec2 uv, float sc, float sp, float seed){
  vec2 q = vec2(uv.x*sc*uRes.x/uRes.y, uv.y*sc*0.055);
  q.x += uv.y*sc*0.10;
  q.y += uTime*sp;
  vec2 id = floor(q); vec2 f = fract(q);
  float h = hash(id + seed);
  float x = abs(f.x - 0.5 - (h - 0.5)*0.7);
  float px = sc*uRes.x/uRes.y/uRes.x;
  float s = smoothstep(px*1.4, 0.0, x)*smoothstep(0.0, 0.25, f.y)*smoothstep(1.0, 0.45, f.y);
  return s*step(0.55, hash(id + seed + 11.0));
}
// FXAA on reversibly tone-mapped samples so HDR highlights do not defeat the edge filter
vec3 T(vec2 uv){ vec3 c = scene(uv); return c/(1.0 + max(c.r, max(c.g, c.b))); }
vec3 fxaa(vec2 uv){
  vec2 p = uSceneTexel;
  const vec3 L = vec3(0.299, 0.587, 0.114);
  vec3 cM = T(uv);
  float lNW = dot(T(uv + vec2(-1.0,-1.0)*p), L);
  float lNE = dot(T(uv + vec2( 1.0,-1.0)*p), L);
  float lSW = dot(T(uv + vec2(-1.0, 1.0)*p), L);
  float lSE = dot(T(uv + vec2( 1.0, 1.0)*p), L);
  float lM = dot(cM, L);
  float lMin = min(lM, min(min(lNW, lNE), min(lSW, lSE)));
  float lMax = max(lM, max(max(lNW, lNE), max(lSW, lSE)));
  vec3 outc = cM;
  if (lMax - lMin > max(0.02, lMax*0.09)){
    vec2 dir = vec2(-((lNW + lNE) - (lSW + lSE)), (lNW + lSW) - (lNE + lSE));
    float red = max((lNW + lNE + lSW + lSE)*0.03125, 1.0/128.0);
    dir = clamp(dir/(min(abs(dir.x), abs(dir.y)) + red), -8.0, 8.0)*p;
    vec3 A = 0.5*(T(uv + dir*(1.0/3.0 - 0.5)) + T(uv + dir*(2.0/3.0 - 0.5)));
    vec3 B = A*0.5 + 0.25*(T(uv - dir*0.5) + T(uv + dir*0.5));
    float lB = dot(B, L);
    outc = (lB < lMin || lB > lMax) ? A : B;
  }
  return outc/max(1.0 - max(outc.r, max(outc.g, outc.b)), 0.02);
}
vec3 aces(vec3 x){ return clamp((x*(2.51*x+0.03))/(x*(2.43*x+0.59)+0.14), 0.0, 1.0); }
void main(){
  vec2 uv = vUv;
  vec2 d = uv - 0.5;
  float r2 = dot(d,d);
  float ca = (0.004 + 0.004*uSpeed)*r2;
  vec3 col = fxaa(uv);
  float caw = smoothstep(0.06, 0.32, r2);
  col.r = mix(col.r, scene(uv + d*ca).r, caw);
  col.b = mix(col.b, scene(uv - d*ca).b, caw);
  vec3 bl = texture(uBloom, uv).rgb;
  if (uLDR > 0.5) bl *= 16.0;
  col += bl*uBloomK;
  float lum = dot(col, vec3(0.3,0.5,0.2));
  float rn = rain(uv, 46.0, 2.6, 0.0) + rain(uv + 0.31, 78.0, 3.4, 5.0)*0.7 + rain(uv + 0.67, 130.0, 4.4, 9.0)*0.45;
  col += vec3(0.62,0.70,0.82)*rn*uWet*(0.022 + lum*0.08 + bl.g*0.04);
  col *= uExposure;
  col *= 1.0 - 0.9*r2*(1.0 + 0.3*uSpeed);
  col = aces(col);
  col = pow(col, vec3(1.0/2.2));
  col = mix(col, col*col*(3.0 - 2.0*col), 0.4);
  // gentle filmic grade: cool shadows, warm highlights
  float l2 = dot(col, vec3(0.3,0.5,0.2));
  col = mix(col*vec3(0.96,1.0,1.06), col*vec3(1.04,1.0,0.95), smoothstep(0.15, 0.8, l2));
  col = mix(col, vec3(1.0,0.25,0.15), uFlash*0.35*smoothstep(0.1, 0.6, r2*2.0));
  col += (hash(gl_FragCoord.xy + fract(uTime)*91.7) - 0.5)*0.022;
  fragColor = vec4(col, 1.0);
}
`;
