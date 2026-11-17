// 基础：命名空间、带种子的随机数、噪声、海浪函数（JS 和着色器共用同一组参数）
(function () {
  'use strict';
  const HB = window.HB = {
    SEED: 20261110,
    DECK: 1.1,        // 栈桥面和码头面的高度（海平面为 0）
    EYE: 1.6,
    tick: [],         // 每帧回调 (t, dt)
    smoke: [],        // 烟囱出烟点
    splash: []        // 礁石浪花点
  };

  HB.clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
  HB.sat = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
  HB.lerp = (a, b, t) => a + (b - a) * t;
  HB.smoothstep = (a, b, x) => {
    const t = HB.sat((x - a) / (b - a));
    return t * t * (3 - 2 * t);
  };

  // mulberry32
  HB.rng = function (seed) {
    let a = (seed ^ HB.SEED) >>> 0;
    const f = function () {
      a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    f.range = (lo, hi) => lo + (hi - lo) * f();
    f.pick = (arr) => arr[Math.floor(f() * arr.length)];
    f.sign = () => (f() < 0.5 ? -1 : 1);
    f.int = (lo, hi) => lo + Math.floor(f() * (hi - lo + 1));
    return f;
  };

  // ---- 噪声 ----
  const P = new Uint8Array(512);
  (function () {
    const r = HB.rng(0x9e3779b9);
    const p = [];
    for (let i = 0; i < 256; i++) p[i] = i;
    for (let i = 255; i > 0; i--) {
      const j = Math.floor(r() * (i + 1));
      const t = p[i]; p[i] = p[j]; p[j] = t;
    }
    for (let i = 0; i < 512; i++) P[i] = p[i & 255];
  })();
  const fade = (t) => t * t * t * (t * (t * 6 - 15) + 10);
  const grad3 = (h, x, y, z) => {
    h &= 15;
    const u = h < 8 ? x : y;
    const v = h < 4 ? y : (h === 12 || h === 14 ? x : z);
    return ((h & 1) ? -u : u) + ((h & 2) ? -v : v);
  };
  HB.noise3 = function (x, y, z) {
    let X = Math.floor(x), Y = Math.floor(y), Z = Math.floor(z);
    x -= X; y -= Y; z -= Z;
    X &= 255; Y &= 255; Z &= 255;
    const u = fade(x), v = fade(y), w = fade(z);
    const A = P[X] + Y, AA = P[A] + Z, AB = P[A + 1] + Z;
    const B = P[X + 1] + Y, BA = P[B] + Z, BB = P[B + 1] + Z;
    const l = HB.lerp;
    return l(
      l(l(grad3(P[AA], x, y, z), grad3(P[BA], x - 1, y, z), u),
        l(grad3(P[AB], x, y - 1, z), grad3(P[BB], x - 1, y - 1, z), u), v),
      l(l(grad3(P[AA + 1], x, y, z - 1), grad3(P[BA + 1], x - 1, y, z - 1), u),
        l(grad3(P[AB + 1], x, y - 1, z - 1), grad3(P[BB + 1], x - 1, y - 1, z - 1), u), v),
      w);
  };
  HB.noise2 = (x, y) => HB.noise3(x, y, 0.37);
  HB.fbm2 = function (x, y, oct) {
    let a = 0.5, f = 1, s = 0, n = 0;
    for (let i = 0; i < oct; i++) {
      s += a * HB.noise3(x * f, y * f, i * 7.31 + 0.5);
      n += a; a *= 0.5; f *= 2.03;
    }
    return s / n;
  };
  HB.fbm3 = function (x, y, z, oct) {
    let a = 0.5, f = 1, s = 0, n = 0;
    for (let i = 0; i < oct; i++) {
      s += a * HB.noise3(x * f + i * 3.1, y * f, z * f);
      n += a; a *= 0.5; f *= 2.03;
    }
    return s / n;
  };

  // 可平铺的二维梯度噪声（贴图用）
  const grad2 = (h, x, y) => {
    switch (h & 7) {
      case 0: return x + y; case 1: return x - y; case 2: return -x + y; case 3: return -x - y;
      case 4: return x; case 5: return -x; case 6: return y; default: return -y;
    }
  };
  HB.pnoise2 = function (x, y, px, py) {
    const xi = Math.floor(x), yi = Math.floor(y);
    const xf = x - xi, yf = y - yi;
    const x0 = ((xi % px) + px) % px, x1 = (x0 + 1) % px;
    const y0 = ((yi % py) + py) % py, y1 = (y0 + 1) % py;
    const u = fade(xf), v = fade(yf);
    const a = P[P[x0 & 255] + (y0 & 255)], b = P[P[x1 & 255] + (y0 & 255)];
    const c = P[P[x0 & 255] + (y1 & 255)], d = P[P[x1 & 255] + (y1 & 255)];
    const l = HB.lerp;
    return l(l(grad2(a, xf, yf), grad2(b, xf - 1, yf), u),
      l(grad2(c, xf, yf - 1), grad2(d, xf - 1, yf - 1), u), v);
  };
  // u,v ∈ [0,1)；fx,fy 为整数基频，保证平铺
  HB.tfbm = function (u, v, fx, fy, oct, seed) {
    let a = 0.5, s = 0, n = 0, m = 1;
    for (let i = 0; i < oct; i++) {
      const px = Math.min(256, fx * m), py = Math.min(256, fy * m);
      s += a * HB.pnoise2(u * px + seed * 13 + i * 17, v * py + seed * 7 + i * 29, px, py);
      n += a; a *= 0.5; m *= 2;
    }
    return s / n;
  };

  // ---- 海浪：四个正弦波，JS 与 GLSL 用同一份参数 ----
  // [方向x, 方向z, 振幅, 波长]，浪从外海（东）向岸边走
  HB.WAVES = [
    [-0.92, 0.39, 0.085, 17.0],
    [-0.70, -0.71, 0.050, 9.5],
    [-0.98, -0.17, 0.030, 5.2],
    [-0.35, 0.94, 0.018, 3.1]
  ];
  const WK = HB.WAVES.map((w, i) => {
    const k = 2 * Math.PI / w[3];
    return { dx: w[0], dz: w[1], a: w[2], k: k, om: Math.sqrt(9.8 * k) * 0.55, ph: i * 1.7 };
  });
  HB.waveHeight = function (x, z, t) {
    let h = 0;
    for (let i = 0; i < WK.length; i++) {
      const w = WK[i];
      h += w.a * Math.sin(w.k * (w.dx * x + w.dz * z) - w.om * t + w.ph);
    }
    return h;
  };
  (function () {
    const f = (n) => n.toFixed(5);
    let h = 'float waveH(vec2 p, float t){ float h = 0.0;\n';
    let g = 'vec2 waveGrad(vec2 p, float t){ vec2 g = vec2(0.0); float c;\n';
    WK.forEach((w) => {
      const arg = `${f(w.k)}*(${f(w.dx)}*p.x + ${f(w.dz)}*p.y) - ${f(w.om)}*t + ${f(w.ph)}`;
      h += `  h += ${f(w.a)}*sin(${arg});\n`;
      g += `  c = ${f(w.a * w.k)}*cos(${arg}); g += c*vec2(${f(w.dx)}, ${f(w.dz)});\n`;
    });
    HB.waveGLSL = h + '  return h; }\n' + g + '  return g; }\n';
  })();

  // ---- 着色器公共片段 ----
  HB.glslNoise = `
float hash12(vec2 p){ vec3 p3 = fract(vec3(p.xyx)*.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y)*p3.z); }
float vnoise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.0 - 2.0*f);
  return mix(mix(hash12(i), hash12(i + vec2(1.0, 0.0)), f.x), mix(hash12(i + vec2(0.0, 1.0)), hash12(i + vec2(1.0, 1.0)), f.x), f.y); }
float fbm(vec2 p){ float a = 0.5, s = 0.0; for (int i = 0; i < 5; i++){ s += a*vnoise(p); p = p*2.03 + vec2(17.1, 9.2); a *= 0.5; } return s; }
`;

  // ---- 时段预设：网址后面加 ?t=noon 或 ?t=dusk 切换，不加就是清晨 ----
  // light/glow 是 [方位角, 仰角]（度）：方位 0 朝东、90 朝南、180 朝西、270 朝北。
  // light 是投影子的那盏主光（太阳或月亮）；glow 是天边发亮的那一侧，默认跟主光同向。
  const PRESETS = {
    dawn: {
      light: [12, 10.5], lightCol: [1.0, 0.60, 0.34, 3.3], glow: null,
      haze: [[0.46, 0.55, 0.76], [0.95, 0.61, 0.57], [1.12, 0.63, 0.31]],
      skyLow: [0.50, 0.68, 0.94], skyTop: [0.17, 0.37, 0.80],
      glowA: [1.0, 0.48, 0.20, 0.36], glowB: [1.0, 0.72, 0.42, 1.0],
      cloud: [[0.60, 0.60, 0.74], [1.30, 0.80, 0.62], [1.25, 1.02, 0.86]], cloudCov: [0.45, 0.76], cloudA: 0.78,
      disc: [1.0, 0.84, 0.58, 42, 0.99972, 0.99990], below: [0.10, 0.17, 0.22], stars: 0,
      hemi: ['#9fb6e0', '#6a5d4c', 0.22], exposure: 0.92, fog: [0.0033, 0.00034],
      water: [[0.012, 0.075, 0.125], [0.09, 0.27, 0.27]], spec: 0.62, foam: [0.60, 0.65, 0.72],
      lit: 1, litP: 1, lamp: 1, beam: 1,
      gullAmb: [0.40, 0.48, 0.60], smoke: [0.56, 0.55, 0.58], spray: [0.70, 0.75, 0.82],
      shadow: [-68, 68, 34, -24, 4096, 2048]
    },
    // 晴朗午后：太阳高挂东南，天蓝、海是透亮的青绿，几乎不起雾，灯都关着
    noon: {
      light: [70, 40], lightCol: [1.0, 0.93, 0.82, 3.5], glow: null,
      haze: [[0.50, 0.64, 0.88], [0.54, 0.67, 0.90], [0.70, 0.78, 0.90]],
      skyLow: [0.38, 0.60, 0.95], skyTop: [0.06, 0.20, 0.62],
      glowA: [1.0, 0.92, 0.80, 0.10], glowB: [1.0, 0.95, 0.85, 0.45],
      cloud: [[0.70, 0.75, 0.86], [1.32, 1.30, 1.26], [1.32, 1.32, 1.30]], cloudCov: [0.54, 0.80], cloudA: 0.72,
      disc: [1.0, 0.97, 0.90, 40, 0.99975, 0.99992], below: [0.12, 0.20, 0.26], stars: 0,
      hemi: ['#a9c3ee', '#7d6f5a', 0.3], exposure: 0.74, fog: [0.0011, 0.00012],
      water: [[0.008, 0.085, 0.15], [0.05, 0.36, 0.37]], spec: 0.5, foam: [0.85, 0.88, 0.92],
      lit: 0.25, litP: 0.25, lamp: 0.04, beam: 0.1,
      gullAmb: [0.55, 0.62, 0.74], smoke: [0.76, 0.76, 0.79], spray: [0.86, 0.89, 0.93],
      shadow: [-82, 82, 72, -72, 4096, 4096]
    },
    // 蓝调黄昏：太阳刚落到西边山后，天边一抹橙粉，头顶深蓝有星；月亮从东北海上升起，窗户和路灯都亮了
    dusk: {
      light: [-25, 24], lightCol: [0.62, 0.72, 1.0, 0.6], glow: [192, -4],
      haze: [[0.10, 0.14, 0.30], [0.36, 0.26, 0.44], [1.05, 0.46, 0.24]],
      skyLow: [0.13, 0.20, 0.44], skyTop: [0.018, 0.035, 0.12],
      glowA: [1.0, 0.42, 0.18, 0.55], glowB: [1.0, 0.55, 0.25, 0.6],
      cloud: [[0.10, 0.11, 0.20], [0.95, 0.48, 0.40], [0.35, 0.30, 0.48]], cloudCov: [0.48, 0.78], cloudA: 0.85,
      disc: [1.0, 0.96, 0.88, 10, 0.99990, 0.99996], below: [0.02, 0.035, 0.06], stars: 1,
      hemi: ['#40568c', '#241f1c', 0.32], exposure: 1.15, fog: [0.0030, 0.00030],
      water: [[0.004, 0.018, 0.04], [0.02, 0.07, 0.09]], spec: 1.0, foam: [0.30, 0.34, 0.42],
      lit: 2.6, litP: 2.3, lamp: 2.6, beam: 2.2,
      gullAmb: [0.16, 0.19, 0.30], smoke: [0.22, 0.22, 0.27], spray: [0.32, 0.36, 0.46],
      shadow: [-75, 75, 45, -40, 4096, 2048]
    }
  };
  const QS = new URLSearchParams(location.search);
  HB.TOD = PRESETS[QS.get('t')] ? QS.get('t') : 'dusk';
  HB.P = PRESETS[HB.TOD];
  HB.forcePR = parseFloat(QS.get('pr')) || 0;   // 录素材时固定渲染倍率
  HB.g3 = (a) => 'vec3(' + a.slice(0, 3).map((v) => v.toFixed(4)).join(', ') + ')';
  const dirOf = (d) => {
    const az = d[0] * Math.PI / 180, el = d[1] * Math.PI / 180;
    return new THREE.Vector3(Math.cos(el) * Math.cos(az), Math.sin(el), Math.cos(el) * Math.sin(az)).normalize();
  };
  HB.sunDir = dirOf(HB.P.light);
  HB.glowDir = dirOf(HB.P.glow || HB.P.light);
  HB.sunCol = new THREE.Color(HB.P.lightCol[0], HB.P.lightCol[1], HB.P.lightCol[2]).multiplyScalar(HB.P.lightCol[3]);   // 线性值，已含强度

  // 地平线一圈的雾色：发亮的一侧暖，两侧过渡，背面冷。天空、薄雾共用，远景才能融进天边。
  HB.glslHaze = `
uniform vec3 uGlowDir;
vec3 hazeColor(vec3 dir){
  vec2 a = normalize(dir.xz + vec2(1e-5)), s = normalize(uGlowDir.xz);
  float t = dot(a, s)*0.5 + 0.5;
  vec3 c = mix(${HB.g3(HB.P.haze[0])}, ${HB.g3(HB.P.haze[1])}, smoothstep(0.05, 0.68, t));
  c = mix(c, ${HB.g3(HB.P.haze[2])}, smoothstep(0.62, 1.0, t));
  return c;
}
`;

  // 颜色：这一版 three 的颜色管理默认关着，十六进制色要自己转成线性
  HB.col = (hex) => new THREE.Color(hex).convertSRGBToLinear();
  HB.tint = (v, warm) => new THREE.Color(v * (1 + (warm || 0) * 0.07), v, v * (1 - (warm || 0) * 0.09));
})();
