// 几何工具：倒圆角方块、回转体、礁石、枝干/绳索管、合批；以及共用材质
(function () {
  'use strict';
  const HB = window.HB, G = HB.geo = {};
  const _v = new THREE.Vector3(), _n = new THREE.Vector3(), _nm = new THREE.Matrix3();
  const ss = HB.smoothstep;

  // ---- 合批：同一种材质的静态物件并成一个网格 ----
  function Batch() { this.pos = []; this.nor = []; this.uv = []; this.col = []; this.idx = []; this.n = 0; this.k = 0.137; }
  Batch.prototype.add = function (geo, m, color, o) {
    o = o || {};
    const P = geo.attributes.position, N = geo.attributes.normal, U = geo.attributes.uv, C = geo.attributes.color;
    const base = this.n;
    if (m) _nm.getNormalMatrix(m);
    const cr = color ? color.r : 1, cg = color ? color.g : 1, cb = color ? color.b : 1;
    // 每个物件的贴图坐标错开一点，免得相邻木板长得一模一样
    let uo = 0, vo = 0;
    if (o.uvOff !== false) { this.k = (this.k * 1.6180339 + 0.2137) % 1; uo = this.k * 7.3; vo = ((this.k * 5.77) % 1) * 3.1; }
    const tide = o.tide;
    for (let i = 0; i < P.count; i++) {
      _v.fromBufferAttribute(P, i); if (m) _v.applyMatrix4(m);
      this.pos.push(_v.x, _v.y, _v.z);
      _n.fromBufferAttribute(N, i); if (m) _n.applyMatrix3(_nm).normalize();
      this.nor.push(_n.x, _n.y, _n.z);
      if (U) this.uv.push(U.getX(i) + uo, U.getY(i) + vo); else this.uv.push(0, 0);
      let r = cr, g = cg, b = cb;
      if (C) { r *= C.getX(i); g *= C.getY(i); b *= C.getZ(i); }
      if (tide !== undefined && _v.y < tide) {     // 潮线以下：发暗、带一点青苔色
        const k = Math.min(1, (tide - _v.y) / 0.55), q = k * (2 - k);
        r *= 1 - 0.70 * q; g *= 1 - 0.60 * q; b *= 1 - 0.68 * q;
      }
      this.col.push(r, g, b);
    }
    if (geo.index) { const I = geo.index; for (let i = 0; i < I.count; i++) this.idx.push(I.getX(i) + base); }
    else for (let i = 0; i < P.count; i++) this.idx.push(base + i);
    this.n += P.count;
    return this;
  };
  Batch.prototype.geometry = function () {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.setIndex(this.n > 65535 ? new THREE.Uint32BufferAttribute(this.idx, 1) : new THREE.Uint16BufferAttribute(this.idx, 1));
    g.computeBoundingSphere(); g.computeBoundingBox();
    return g;
  };
  Batch.prototype.mesh = function (material, o) {
    const mesh = new THREE.Mesh(this.geometry(), material);
    mesh.castShadow = !(o && o.cast === false);
    mesh.receiveShadow = !(o && o.receive === false);
    return mesh;
  };
  HB.Batch = Batch;

  // ---- 变换 ----
  const _e = new THREE.Euler(), _q = new THREE.Quaternion(), _s = new THREE.Vector3(), _p = new THREE.Vector3();
  HB.M = function (x, y, z, ry, rx, rz, s) {
    _e.set(rx || 0, ry || 0, rz || 0, 'YXZ'); _q.setFromEuler(_e);
    if (s === undefined) _s.set(1, 1, 1); else if (typeof s === 'number') _s.set(s, s, s); else _s.set(s[0], s[1], s[2]);
    return new THREE.Matrix4().compose(_p.set(x, y, z), _q, _s);
  };

  // ---- 倒圆角方块 ----
  // 每条棱一段斜面 + 平滑法线，面保持平；贴图坐标按米算，u 默认沿最长边（木纹方向）
  G.rbox = function (w, h, d, r, o) {
    o = o || {};
    const H = [w / 2, h / 2, d / 2];
    let grain = o.grain;
    if (grain === undefined) grain = (w >= h && w >= d) ? 'x' : (h >= d ? 'y' : 'z');
    const gi = grain === 'x' ? 0 : grain === 'y' ? 1 : grain === 'z' ? 2 : -1;
    const sharp = !(r > 0);
    const g = new THREE.BoxGeometry(w, h, d, sharp ? 1 : 3, sharp ? 1 : 3, sharp ? 1 : 3);
    const P = g.attributes.position, N = g.attributes.normal, U = g.attributes.uv;
    if (!sharp) r = Math.min(r, H[0] * 0.9, H[1] * 0.9, H[2] * 0.9);
    const c = [0, 0, 0], inn = [0, 0, 0];
    for (let i = 0; i < P.count; i++) {
      c[0] = P.getX(i); c[1] = P.getY(i); c[2] = P.getZ(i);
      const fa = Math.abs(N.getX(i)) > 0.5 ? 0 : (Math.abs(N.getY(i)) > 0.5 ? 1 : 2);
      if (!sharp) {
        let dx = 0, dy = 0, dz = 0;
        for (let a = 0; a < 3; a++) {
          const s = c[a] < 0 ? -1 : 1;
          const outer = Math.abs(c[a]) > H[a] * 0.5;
          inn[a] = s * (H[a] - r);
          c[a] = outer ? s * H[a] : inn[a];
        }
        dx = c[0] - inn[0]; dy = c[1] - inn[1]; dz = c[2] - inn[2];
        // inn 是夹到内盒的点；只有在外圈的分量才有偏移
        const len = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (len > 1e-9) {
          dx /= len; dy /= len; dz /= len;
          c[0] = inn[0] + dx * r; c[1] = inn[1] + dy * r; c[2] = inn[2] + dz * r;
          N.setXYZ(i, dx, dy, dz);
        }
        P.setXYZ(i, c[0], c[1], c[2]);
      }
      // 竖直面上默认 u 水平
      let a = fa === 0 ? 2 : 0, b = fa === 1 ? 2 : 1;
      if (gi === b) { const t = a; a = b; b = t; }
      U.setXY(i, c[a], c[b]);
    }
    return g;
  };

  // ---- 回转体：pts = [[半径, 高度], ...] 自下而上；法线按相邻线段长度加权，长直段保持平直、小倒角自然变圆 ----
  G.revolve = function (pts, seg, o) {
    o = o || {};
    const np = pts.length, pos = [], nor = [], uv = [], idx = [];
    const sn = [], sl = [];
    for (let j = 0; j < np - 1; j++) {
      const dx = pts[j + 1][0] - pts[j][0], dy = pts[j + 1][1] - pts[j][1];
      const l = Math.sqrt(dx * dx + dy * dy) || 1e-6;
      sn.push([dy / l, -dx / l]); sl.push(l);
    }
    const pn = [], vl = [0];
    for (let j = 0; j < np; j++) {
      let nx = 0, ny = 0;
      if (j > 0) { nx += sn[j - 1][0] * sl[j - 1]; ny += sn[j - 1][1] * sl[j - 1]; }
      if (j < np - 1) { nx += sn[j][0] * sl[j]; ny += sn[j][1] * sl[j]; }
      const l = Math.sqrt(nx * nx + ny * ny) || 1;
      pn.push([nx / l, ny / l]);
      if (j > 0) vl.push(vl[j - 1] + sl[j - 1]);
    }
    let rmax = 0; for (const p of pts) rmax = Math.max(rmax, p[0]);
    const circ = 2 * Math.PI * rmax;
    for (let i = 0; i <= seg; i++) {
      const a = (i / seg) * Math.PI * 2, s = Math.sin(a), c = Math.cos(a);
      for (let j = 0; j < np; j++) {
        pos.push(pts[j][0] * s, pts[j][1], pts[j][0] * c);
        nor.push(pn[j][0] * s, pn[j][1], pn[j][0] * c);
        uv.push((i / seg) * circ, vl[j]);
      }
    }
    for (let i = 0; i < seg; i++) for (let j = 0; j < np - 1; j++) {
      const a = i * np + j, b = (i + 1) * np + j, c2 = b + 1, d = a + 1;
      idx.push(a, b, d, b, c2, d);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(idx);
    return g;
  };
  // 带小倒角的圆柱/圆台，底在 y=0
  G.cyl = function (rTop, rBot, h, seg, bevel) {
    const b = bevel === undefined ? Math.min(0.02, rTop * 0.3, rBot * 0.3) : bevel;
    return G.revolve([[0, 0], [Math.max(rBot - b, 0), 0], [rBot, b], [rTop, h - b], [Math.max(rTop - b, 0), h], [0, h]], seg || 12);
  };

  // ---- 礁石 / 团块：细分二十面体按噪声推拉，法线按位置合并求平滑 ----
  function smoothNormals(g) {
    g.computeVertexNormals();
    const P = g.attributes.position, N = g.attributes.normal, map = new Map();
    const key = (i) => Math.round(P.getX(i) * 2e3) + '_' + Math.round(P.getY(i) * 2e3) + '_' + Math.round(P.getZ(i) * 2e3);
    for (let i = 0; i < P.count; i++) {
      const k = key(i); let a = map.get(k);
      if (!a) { a = [0, 0, 0]; map.set(k, a); }
      a[0] += N.getX(i); a[1] += N.getY(i); a[2] += N.getZ(i);
    }
    for (let i = 0; i < P.count; i++) {
      const a = map.get(key(i)); const l = Math.sqrt(a[0] * a[0] + a[1] * a[1] + a[2] * a[2]) || 1;
      N.setXYZ(i, a[0] / l, a[1] / l, a[2] / l);
    }
  }
  G.rock = function (seed, detail, o) {
    o = o || {};
    const amp = o.amp === undefined ? 0.38 : o.amp, freq = o.freq || 1.25, uvs = o.uv || 3.0;
    const g = new THREE.IcosahedronGeometry(1, detail === undefined ? 2 : detail);
    const P = g.attributes.position, U = g.attributes.uv;
    const sx = seed * 12.9898 % 97, sy = seed * 78.233 % 89;
    const col = o.shade ? new Float32Array(P.count * 3) : null;
    for (let i = 0; i < P.count; i++) {
      _v.fromBufferAttribute(P, i).normalize();
      const n = HB.fbm3(_v.x * freq + sx, _v.y * freq + sy, _v.z * freq, 4);
      const rg = 1 - Math.abs(HB.noise3(_v.x * freq * 2.1 + sy, _v.y * freq * 2.1, _v.z * freq * 2.1 + sx));
      const r = 1 + amp * (n * 1.5 + (rg - 0.6) * 0.45);
      if (col) { const k = 0.72 + 0.38 * HB.sat(_v.y * 0.6 + 0.5) + n * 0.25; col[i * 3] = k; col[i * 3 + 1] = k; col[i * 3 + 2] = k; }
      P.setXYZ(i, _v.x * r, _v.y * r, _v.z * r);
      U.setXY(i, U.getX(i) * uvs * 2, U.getY(i) * uvs);
    }
    if (col) g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    smoothNormals(g);
    return g;
  };

  // ---- 管：树干、树枝、绳子、电线、栏杆。pts 为 Vector3 数组，半径可渐变 ----
  G.limb = function (pts, r0, r1, radial, o) {
    o = o || {};
    const curve = pts.length > 2 ? new THREE.CatmullRomCurve3(pts) : null;
    const n = o.seg || (pts.length > 2 ? pts.length * 3 : 1);
    const rad = radial || 6, pos = [], nor = [], uv = [], idx = [];
    const t = new THREE.Vector3(), b = new THREE.Vector3(), nn = new THREE.Vector3(), p = new THREE.Vector3();
    let len = 0; const prev = new THREE.Vector3();
    for (let i = 0; i <= n; i++) {
      const f = i / n;
      if (curve) { curve.getPoint(f, p); curve.getTangent(f, t); }
      else { p.lerpVectors(pts[0], pts[1], f); t.subVectors(pts[1], pts[0]).normalize(); }
      if (i > 0) len += p.distanceTo(prev);
      prev.copy(p);
      if (Math.abs(t.y) < 0.92) b.set(0, 1, 0); else b.set(1, 0, 0);
      b.crossVectors(t, b).normalize(); nn.crossVectors(b, t).normalize();
      const r = r0 + (r1 - r0) * f;
      for (let j = 0; j <= rad; j++) {
        const a = (j / rad) * Math.PI * 2, c = Math.cos(a), s = Math.sin(a);
        const nx = nn.x * c + b.x * s, ny = nn.y * c + b.y * s, nz = nn.z * c + b.z * s;
        pos.push(p.x + nx * r, p.y + ny * r, p.z + nz * r); nor.push(nx, ny, nz);
        uv.push(len, (j / rad) * 2 * Math.PI * Math.max(r0, r1));
      }
    }
    for (let i = 0; i < n; i++) for (let j = 0; j < rad; j++) {
      const a = i * (rad + 1) + j, c = a + rad + 1;
      idx.push(a, a + 1, c, c, a + 1, c + 1);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(idx);
    return g;
  };
  // 两点之间下垂的线
  G.sag = function (a, b, sag, n) {
    const out = [];
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      out.push(new THREE.Vector3(HB.lerp(a.x, b.x, t), HB.lerp(a.y, b.y, t) - sag * 4 * t * (1 - t), HB.lerp(a.z, b.z, t)));
    }
    return out;
  };
  // 山墙三角：底边宽 w（沿 x），高 h，两面
  G.gable = function (w, h) {
    const g = new THREE.BufferGeometry();
    const p = [-w / 2, 0, 0, w / 2, 0, 0, 0, h, 0, -w / 2, 0, 0, 0, h, 0, w / 2, 0, 0];
    const n = [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, -1, 0, 0, -1, 0, 0, -1];
    const u = [-w / 2, 0, w / 2, 0, 0, h, -w / 2, 0, 0, h, w / 2, 0];
    g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(n, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(u, 2));
    return g;
  };
  G.sphere = (r, w, h) => new THREE.SphereGeometry(r, w || 12, h || 9);
  G.torus = (r, t, a, b) => new THREE.TorusGeometry(r, t, a || 6, b || 16);

  // ---- 摆放工具：kit(parent) 下的坐标都相对 parent ----
  const Z = new THREE.Vector3(0, 0, 1), _d = new THREE.Vector3(), _mid = new THREE.Vector3(), _one = new THREE.Vector3(1, 1, 1);
  function Kit(parent) { this.p = parent || null; }
  Kit.prototype.m = function (local) { return this.p ? new THREE.Matrix4().multiplyMatrices(this.p, local) : local; };
  Kit.prototype.sub = function (x, y, z, ry, rx, rz, s) { return new Kit(this.m(HB.M(x, y, z, ry, rx, rz, s))); };
  Kit.prototype.geo = function (batch, g, x, y, z, color, o) {
    o = o || {};
    batch.add(g, this.m(HB.M(x, y, z, o.ry, o.rx, o.rz, o.s)), color, o); return this;
  };
  Kit.prototype.box = function (batch, w, h, d, x, y, z, color, o) {
    o = o || {};
    return this.geo(batch, G.rbox(w, h, d, o.r === undefined ? 0.02 : o.r, o), x, y, z, color, o);
  };
  // 圆柱，底面中心在 (x,y,z)
  Kit.prototype.cyl = function (batch, rTop, rBot, h, x, y, z, color, o) {
    o = o || {};
    return this.geo(batch, G.cyl(rTop, rBot, h, o.seg || 10, o.bevel), x, y, z, color, o);
  };
  // 两点之间的一根方料（宽 w、厚 h）
  Kit.prototype.beam = function (batch, a, b, w, h, color, o) {
    o = o || {};
    _d.set(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    const len = _d.length(); _d.divideScalar(len);
    const q = new THREE.Quaternion().setFromUnitVectors(Z, _d);
    _mid.set((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2);
    const m = new THREE.Matrix4().compose(_mid, q, _one);
    batch.add(G.rbox(w, h, len + (o.ext || 0), o.r === undefined ? 0.012 : o.r, { grain: 'z' }), this.m(m), color, o);
    return this;
  };
  Kit.prototype.limb = function (batch, pts, r0, r1, radial, color, o) {
    batch.add(G.limb(pts, r0, r1, radial, o), this.p, color, o); return this;
  };
  HB.kit = (parent) => new Kit(parent);

  // ---- 共用材质 ----
  HB.initMaterials = function () {
    const T = HB.tex;
    const rep = (t, a, b) => { for (const k of ['map', 'normalMap', 'roughnessMap']) if (t[k]) t[k].repeat.set(a, b === undefined ? a : b); return t; };
    const tx = (t, ns) => ({ map: t.map, normalMap: t.normalMap, roughnessMap: t.roughnessMap, normalScale: new THREE.Vector2(ns, ns), roughness: 1 });
    const std = (o) => new THREE.MeshStandardMaterial(Object.assign({ vertexColors: true, metalness: 0, roughness: 0.8 }, o));
    rep(T.wood, 1 / 1.5, 1 / 0.5); rep(T.paint, 1 / 1.6); rep(T.plaster, 1 / 2.6); rep(T.rock, 1 / 3.2);
    rep(T.concrete, 1 / 3.0); rep(T.metal, 1 / 1.4); rep(T.roof, 1 / 2.4); rep(T.corr, 1 / 1.6); rep(T.foliage, 1 / 1.8);
    rep(T.ground, 1 / 5.0);
    T.net.repeat.set(1 / 0.55, 1 / 0.55);
    const warm = HB.col('#ffb46a');
    HB.mat = {
      wood: std(tx(T.wood, 0.9)),
      paint: std(tx(T.paint, 0.7)),
      plaster: std(tx(T.plaster, 0.7)),
      rock: std(tx(T.rock, 1.3)),
      concrete: std(tx(T.concrete, 0.8)),
      metal: std(Object.assign(tx(T.metal, 0.6), { metalness: 0.15 })),
      roof: std(tx(T.roof, 1.0)),
      corr: std(Object.assign(tx(T.corr, 1.0), { metalness: 0.2 })),
      foliage: std(tx(T.foliage, 1.0)),
      iron: std({ roughness: 0.55, metalness: 0.55 }),
      plain: std({ roughness: 0.72 }),
      glass: std({ roughness: 0.1, metalness: 0.0, envMapIntensity: 0.85 }),
      lit: std({ color: 0x1a120a, emissive: warm, emissiveIntensity: 3.4 * HB.P.lit, roughness: 0.4 }),
      lamp: std({ color: 0x1a1a1a, emissive: HB.col('#ffe2b0'), emissiveIntensity: 7.0 * HB.P.lamp, roughness: 0.4 }),
      net: std({ map: T.net, alphaTest: 0.3, side: THREE.DoubleSide, roughness: 0.9 })
    };
    HB.B = {};
    for (const k in HB.mat) HB.B[k] = new Batch();
  };
  // 把攒好的静态合批变成网格
  HB.flushBatches = function (scene) {
    for (const k in HB.B) {
      if (!HB.B[k].n) continue;
      const mesh = HB.B[k].mesh(HB.mat[k], { cast: k !== 'lit' && k !== 'lamp' && k !== 'glass' });
      mesh.name = 'static-' + k;
      scene.add(mesh);
    }
  };
  // 给动态物件（船、浮标）用：自己的一套合批，材质共用
  HB.groupBatches = function () {
    const b = {}; for (const k in HB.mat) b[k] = new Batch();
    b.into = function (group) {
      for (const k in HB.mat) if (b[k].n) group.add(b[k].mesh(HB.mat[k], { cast: k !== 'lit' && k !== 'lamp' && k !== 'glass' }));
    };
    return b;
  };
})();
