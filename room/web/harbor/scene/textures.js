// 程序化贴图：木纹、漆面木板、斑驳墙面、岩石、地面、锈铁、瓦片、混凝土、波纹铁皮、树叶、渔网、贩卖机面板、水面法线
(function () {
  'use strict';
  const HB = window.HB;
  const sat = HB.sat, lerp = HB.lerp, ss = HB.smoothstep, tf = HB.tfbm;
  const hash = (a, b) => { const s = Math.sin(a * 127.1 + b * 311.7) * 43758.5453; return s - Math.floor(s); };

  function finish(tex, srgb) {
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.anisotropy = HB.maxAniso || 8;
    if (srgb) tex.encoding = THREE.sRGBEncoding;
    tex.needsUpdate = true;
    return tex;
  }

  // fn(u, v, o) 写入 o = [r, g, b, 高度, 粗糙度]，颜色按屏幕上看到的值给
  function make(size, bump, fn) {
    const mk = () => { const c = document.createElement('canvas'); c.width = c.height = size; return c; };
    const cc = mk(), cn = mk(), cr = mk();
    const xc = cc.getContext('2d'), xn = cn.getContext('2d'), xr = cr.getContext('2d');
    const ic = xc.createImageData(size, size), inn = xn.createImageData(size, size), ir = xr.createImageData(size, size);
    const H = new Float32Array(size * size);
    const o = [0, 0, 0, 0.5, 0.8];
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        fn((x + 0.5) / size, (y + 0.5) / size, o);
        const i = (y * size + x), j = i * 4;
        ic.data[j] = sat(o[0]) * 255; ic.data[j + 1] = sat(o[1]) * 255; ic.data[j + 2] = sat(o[2]) * 255; ic.data[j + 3] = 255;
        H[i] = o[3];
        ir.data[j] = 255; ir.data[j + 1] = sat(o[4]) * 255; ir.data[j + 2] = 0; ir.data[j + 3] = 255;
      }
    }
    for (let y = 0; y < size; y++) {
      const ym = (y + size - 1) % size, yp = (y + 1) % size;
      for (let x = 0; x < size; x++) {
        const xm = (x + size - 1) % size, xp = (x + 1) % size;
        const dx = (H[y * size + xp] - H[y * size + xm]) * bump;
        const dy = (H[yp * size + x] - H[ym * size + x]) * bump;
        const inv = 1 / Math.sqrt(dx * dx + dy * dy + 1);
        const j = (y * size + x) * 4;
        inn.data[j] = (-dx * inv * 0.5 + 0.5) * 255;
        inn.data[j + 1] = (dy * inv * 0.5 + 0.5) * 255;   // 画布朝下，贴图 v 朝上
        inn.data[j + 2] = (inv * 0.5 + 0.5) * 255;
        inn.data[j + 3] = 255;
      }
    }
    xc.putImageData(ic, 0, 0); xn.putImageData(inn, 0, 0); xr.putImageData(ir, 0, 0);
    return {
      map: finish(new THREE.CanvasTexture(cc), true),
      normalMap: finish(new THREE.CanvasTexture(cn), false),
      roughnessMap: finish(new THREE.CanvasTexture(cr), false)
    };
  }
  const mix3 = (o, a, b, t) => { o[0] = lerp(a[0], b[0], t); o[1] = lerp(a[1], b[1], t); o[2] = lerp(a[2], b[2], t); };
  const into = (o, c, t) => { o[0] = lerp(o[0], c[0], t); o[1] = lerp(o[1], c[1], t); o[2] = lerp(o[2], c[2], t); };
  const mul = (o, k) => { o[0] *= k; o[1] *= k; o[2] *= k; };

  HB.initTextures = function () {
    const T = HB.tex = {};
    const S = 512;

    // 老木头：纹理沿 u 方向走，晒白的灰斑、细裂缝
    T.wood = make(S, 5.0, (u, v, o) => {
      const warp = tf(u, v, 2, 4, 3, 1) * 0.05;
      const g1 = tf(u, v + warp, 2, 28, 4, 5);
      const g2 = tf(u, v + warp * 2, 4, 96, 2, 9);
      const rings = Math.sin((v + warp * 3) * Math.PI * 2 * 9 + g1 * 2.0) * 0.5 + 0.5;
      const blot = tf(u, v, 3, 3, 3, 21);
      const t = sat(0.5 + g1 * 0.9 + g2 * 0.35 + (rings - 0.5) * 0.22);
      const wear = sat(0.45 + blot * 1.4);
      mix3(o, [0.33, 0.23, 0.15], [0.66, 0.50, 0.33], t);
      into(o, [lerp(0.44, 0.72, t), lerp(0.42, 0.69, t), lerp(0.39, 0.63, t)], wear * 0.72);
      const cr = 1 - ss(0.0, 0.03, Math.abs(tf(u, v, 2, 22, 2, 33)));
      const crack = cr * ss(0.0, 0.25, tf(u, v, 3, 3, 2, 37) + 0.1);
      mul(o, 1 - crack * 0.55);
      o[3] = 0.5 + g2 * 0.45 + g1 * 0.25 - crack * 0.6;
      o[4] = 0.78 + wear * 0.16;
    });

    // 刷过漆的横木板（近白，靠顶点色上色）：板缝、污渍、掉漆露木头
    T.paint = make(S, 4.0, (u, v, o) => {
      const row = Math.floor(v * 8), fv = v * 8 - row;
      const seam = ss(0.0, 0.07, fv) * ss(1.0, 0.93, fv);
      const dirt = sat(0.5 + tf(u, v, 3, 3, 4, 47) * 1.2);
      const streak = sat(tf(u, v, 26, 3, 3, 41) * 1.6 + 0.2);
      const chip = ss(0.30, 0.42, tf(u, v, 6, 12, 4, 53) + (1 - seam) * 0.22);
      const val = (0.96 - 0.11 * dirt - 0.06 * streak) * (0.93 + 0.07 * hash(row, 3));
      o[0] = val; o[1] = val * 0.99; o[2] = val * 0.965;
      const g = 0.5 + tf(u, v, 2, 40, 3, 59) * 0.3;
      into(o, [0.60 * g + 0.2, 0.54 * g + 0.18, 0.46 * g + 0.16], chip * 0.9);
      mul(o, 0.5 + 0.5 * seam);
      o[3] = seam * 0.65 + (1 - chip) * 0.22 + tf(u, v, 4, 64, 2, 61) * 0.12;
      o[4] = 0.58 + chip * 0.34;
    });

    // 斑驳灰泥墙：大片水渍、往下淌的污痕、裂纹、掉皮
    T.plaster = make(S, 3.5, (u, v, o) => {
      const stain = sat(0.5 + tf(u, v, 2, 2, 4, 61) * 1.4);
      const drip = sat(tf(u, v, 22, 2, 3, 67) * 1.8);
      const patch = ss(0.27, 0.33, tf(u, v, 3, 3, 4, 71));
      const cr = (1 - ss(0.0, 0.018, Math.abs(tf(u, v, 4, 4, 3, 73)))) * ss(-0.05, 0.2, tf(u, v, 2, 2, 2, 79));
      const fine = tf(u, v, 48, 48, 2, 83);
      const val = 0.95 - 0.12 * stain - 0.07 * drip + fine * 0.03;
      o[0] = val; o[1] = val * 0.985; o[2] = val * 0.955;
      into(o, [0.66 + fine * 0.1, 0.58 + fine * 0.1, 0.50 + fine * 0.1], patch * 0.9);
      mul(o, 1 - 0.5 * cr);
      o[3] = (1 - patch) * 0.55 + fine * 0.12 - cr * 0.5;
      o[4] = 0.86 + patch * 0.1;
    });

    // 岩石
    T.rock = make(S, 7.0, (u, v, o) => {
      const n1 = tf(u, v, 3, 3, 5, 81), n2 = tf(u, v, 9, 9, 4, 83);
      const strata = tf(u, v + n1 * 0.08, 2, 14, 3, 87);
      const ridg = 1 - Math.abs(tf(u, v, 5, 5, 4, 89)) * 2.4;
      const cracks = Math.pow(sat(ridg), 5);
      const t = sat(0.5 + n1 * 0.75 + n2 * 0.3 + strata * 0.25);
      mix3(o, [0.44, 0.42, 0.40], [0.82, 0.78, 0.72], t);
      into(o, [0.72, 0.62, 0.47], sat(tf(u, v, 2, 2, 3, 91) * 1.6) * 0.32);
      into(o, [0.70, 0.72, 0.58], ss(0.42, 0.55, tf(u, v, 14, 14, 3, 93)) * 0.5);
      mul(o, 1 - 0.2 * cracks);
      o[3] = 0.5 + n1 * 0.55 + n2 * 0.35 - cracks * 0.35;
      o[4] = 0.92;
    });

    // 地面细节（近白，地形用顶点色上色）
    T.ground = make(256, 3.0, (u, v, o) => {
      const n = tf(u, v, 6, 6, 5, 101), sp = tf(u, v, 48, 48, 2, 103);
      const val = 0.86 + n * 0.2 + sp * 0.1;
      o[0] = o[1] = o[2] = val;
      o[3] = 0.5 + n * 0.4 + sp * 0.35; o[4] = 0.95;
    });

    // 刷漆铁皮 + 锈
    T.metal = make(S, 3.0, (u, v, o) => {
      const r1 = tf(u, v, 4, 4, 5, 111), drip = sat(tf(u, v, 18, 2, 3, 113) * 1.5);
      const rust = ss(0.10, 0.34, r1 + drip * 0.28);
      const fine = tf(u, v, 24, 24, 3, 119);
      const val = 0.94 - 0.07 * sat(0.5 + tf(u, v, 3, 3, 3, 117));
      o[0] = val; o[1] = val; o[2] = val * 0.985;
      const k = sat(0.5 + fine);
      into(o, [lerp(0.52, 0.34, k), lerp(0.26, 0.15, k), lerp(0.12, 0.08, k)], rust);
      o[3] = 0.5 + rust * (0.15 + 0.35 * fine);
      o[4] = lerp(0.40, 0.93, rust);
    });

    // 瓦片屋面（近白，靠顶点色上色）：8 排，隔排错半片
    T.roof = make(S, 6.0, (u, v, o) => {
      const row = Math.floor(v * 8), fv = v * 8 - row;
      const cu = u * 8 + (row & 1) * 0.5;
      const ci = ((Math.floor(cu) % 8) + 8) % 8, fu = cu - Math.floor(cu);
      const edge = ss(0.0, 0.09, fu) * ss(1.0, 0.91, fu);
      const lap = ss(0.0, 0.16, fv);
      const moss = ss(0.2, 0.45, tf(u, v, 4, 4, 4, 131) + (1 - edge) * 0.15) * 0.55;
      const val = 0.95 * (0.80 + 0.20 * hash(ci, row)) * (0.62 + 0.38 * edge) * (0.62 + 0.38 * lap);
      o[0] = o[1] = o[2] = val;
      into(o, [0.50, 0.56, 0.42], moss);
      o[3] = Math.sin(fu * Math.PI) * 0.55 * edge + fv * 0.45;
      o[4] = 0.82;
    });

    // 混凝土
    T.concrete = make(S, 3.0, (u, v, o) => {
      const n = tf(u, v, 3, 3, 5, 141), pores = tf(u, v, 40, 40, 2, 143), stain = sat(tf(u, v, 12, 2, 3, 147) * 1.5);
      const pit = sat(pores - 0.3) * 1.6;
      const line = 1 - ss(0.0, 0.012, Math.abs((v * 4) % 1 - 0.5));
      const val = 0.76 + n * 0.16 - pit * 0.35 - stain * 0.09 - line * 0.12;
      o[0] = val; o[1] = val * 0.99; o[2] = val * 0.96;
      into(o, [0.52, 0.56, 0.46], sat(tf(u, v, 5, 5, 3, 149) * 2.0 - 0.2) * 0.3);
      o[3] = 0.5 + n * 0.3 - pit * 0.5 - line * 0.5;
      o[4] = 0.92;
    });

    // 波纹铁皮（竖楞，近白）
    T.corr = make(S, 9.0, (u, v, o) => {
      const ridge = Math.sin(u * Math.PI * 2 * 16) * 0.5 + 0.5;
      const drip = sat(tf(u, v, 24, 2, 4, 153) * 1.7 + 0.1);
      const rust = ss(0.25, 0.6, drip * 0.7 + tf(u, v, 4, 4, 4, 157) + (1 - ss(0.0, 0.08, Math.abs(v - 0.5))) * 0.3);
      const val = 0.93 * (0.84 + 0.16 * ridge);
      o[0] = val; o[1] = val; o[2] = val;
      into(o, [0.50, 0.26, 0.13], rust * 0.85);
      mul(o, 1 - 0.3 * (1 - ss(0.0, 0.01, Math.abs((u * 4) % 1 - 0.5))));
      o[3] = ridge; o[4] = lerp(0.45, 0.9, rust);
    });

    // 树叶团
    T.foliage = make(256, 6.0, (u, v, o) => {
      const n = tf(u, v, 6, 6, 4, 161), c = tf(u, v, 20, 20, 3, 163);
      const val = 0.74 + n * 0.34 + c * 0.26;
      o[0] = val * 0.94; o[1] = val; o[2] = val * 0.88;
      o[3] = 0.5 + n * 0.4 + c * 0.6; o[4] = 0.86;
    });

    // 水面细波法线
    T.water = make(256, 9.0, (u, v, o) => {
      const n = tf(u, v, 4, 4, 5, 171);
      const r = 1 - Math.abs(tf(u, v, 7, 7, 3, 173)) * 2;
      o[0] = o[1] = o[2] = 0.5;
      o[3] = 0.5 + n * 0.7 + r * 0.18; o[4] = 0.1;
    }).normalMap;

    // 渔网（透明底）
    (function () {
      const c = document.createElement('canvas'); c.width = c.height = 256;
      const x = c.getContext('2d');
      x.clearRect(0, 0, 256, 256);
      x.strokeStyle = '#ffffff'; x.lineWidth = 3.2; x.lineCap = 'round';
      for (let i = -8; i <= 16; i++) {
        x.beginPath(); x.moveTo(i * 32, 0); x.lineTo(i * 32 + 256, 256); x.stroke();
        x.beginPath(); x.moveTo(i * 32, 0); x.lineTo(i * 32 - 256, 256); x.stroke();
      }
      x.fillStyle = '#ffffff';
      for (let a = 0; a <= 8; a++) for (let b = 0; b <= 16; b++) {
        x.beginPath(); x.arc(a * 32 + (b & 1) * 16, b * 16, 3.6, 0, 6.3); x.fill();
      }
      T.net = finish(new THREE.CanvasTexture(c), true);
    })();

    // 自动贩卖机正面：上半是亮着的陈列窗，中间一排按钮，右侧投币口，下面取货口
    (function () {
      const R = HB.rng(7001);
      const mk = () => { const c = document.createElement('canvas'); c.width = 256; c.height = 512; return c; };
      const c = mk(), e = mk();
      const x = c.getContext('2d'), y = e.getContext('2d');
      x.fillStyle = '#e9e6dc'; x.fillRect(0, 0, 256, 512);
      y.fillStyle = '#000'; y.fillRect(0, 0, 256, 512);
      x.fillStyle = '#c2453a'; x.fillRect(0, 0, 256, 34);
      x.fillStyle = '#f4efe2'; x.beginPath(); x.arc(40, 17, 9, 0, 6.3); x.fill(); x.fillRect(60, 12, 90, 10);
      const wx = 16, wy = 46, ww = 176, wh = 250;
      x.fillStyle = '#f1f6f2'; x.fillRect(wx, wy, ww, wh);
      y.fillStyle = '#cfe6dc'; y.fillRect(wx, wy, ww, wh);
      const cols = ['#d6473b', '#e8a23a', '#3f7fb5', '#4fa36a', '#f0ede4', '#8a5a3c', '#e27a9a', '#2f3b4a', '#d9c34a'];
      for (let r = 0; r < 3; r++) {
        const sy = wy + 12 + r * 80;
        for (let k = 0; k < 6; k++) {
          const bx = wx + 10 + k * 27.5, col = R.pick(cols), tall = R() < 0.5;
          const bh = tall ? 54 : 40, by = sy + 56 - bh;
          for (const g of [x, y]) {
            g.fillStyle = col; g.fillRect(bx, by, 20, bh);
            if (tall) { g.fillRect(bx + 6, by - 8, 8, 9); }
            g.fillStyle = 'rgba(255,255,255,0.75)'; g.fillRect(bx + 3, by + bh * 0.35, 14, bh * 0.25);
          }
        }
        x.fillStyle = '#b9bdb6'; x.fillRect(wx, sy + 58, ww, 5);
        y.fillStyle = '#5a6a62'; y.fillRect(wx, sy + 58, ww, 5);
        for (let k = 0; k < 6; k++) {
          const bx = wx + 12 + k * 27.5, hot = R() < 0.4;
          x.fillStyle = hot ? '#d6473b' : '#3f7fb5'; x.fillRect(bx, sy + 65, 16, 7);
          y.fillStyle = hot ? '#ff6a50' : '#58a6ff'; y.fillRect(bx + 5, sy + 66, 6, 5);
        }
      }
      x.strokeStyle = '#8f938c'; x.lineWidth = 3; x.strokeRect(wx, wy, ww, wh);
      x.fillStyle = '#d4d1c6'; x.fillRect(204, 46, 40, 250);
      x.fillStyle = '#2b2f33'; x.fillRect(212, 96, 24, 6); x.fillRect(212, 150, 24, 30);
      y.fillStyle = '#7dffb0'; y.fillRect(214, 70, 20, 10);
      x.fillStyle = '#3a4046'; x.fillRect(214, 70, 20, 10);
      x.fillStyle = '#c2453a'; x.fillRect(212, 210, 24, 24);
      x.fillStyle = '#d8d5ca'; x.fillRect(16, 312, 228, 60);
      x.fillStyle = '#c2453a'; x.fillRect(16, 336, 228, 12);
      x.fillStyle = '#22262a'; x.fillRect(40, 394, 176, 58);
      x.fillStyle = '#3b4148'; x.fillRect(46, 400, 164, 46);
      x.fillStyle = 'rgba(120,80,40,0.25)';
      for (let i = 0; i < 60; i++) x.fillRect(R() * 256, 470 + R() * 42, 2 + R() * 10, 1 + R() * 3);
      x.fillStyle = '#9a968a'; x.fillRect(0, 488, 256, 24);
      const tc = new THREE.CanvasTexture(c), te = new THREE.CanvasTexture(e);
      tc.encoding = te.encoding = THREE.sRGBEncoding; tc.anisotropy = te.anisotropy = 8;
      T.vend = tc; T.vendGlow = te;
    })();
  };
})();
