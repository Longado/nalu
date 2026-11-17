import {loadCharacterAssets, assetProgressText} from './asset-loader.js';
import * as THREE from '/vendor/three.module.js';
import { OrbitControls } from '/vendor/addons/controls/OrbitControls.js';
import { GLTFLoader } from '/vendor/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from '/vendor/addons/libs/meshopt_decoder.module.js';
import { islandLighting } from './island-lighting.js';

import { SKINS, MODELS, OUTFITS, WEAR_COLORS, WEAR_CLOTH, wearables, wearableVisible } from './appearance.js';
export { SKINS, MODELS, OUTFITS };
const phases = ['idle', 'surprised', 'happy', 'angry'];
const vector = point => new THREE.Vector3(...point);

export class LiveIsland {
  constructor(snapshot, act, orbit, world = 'island') {
    this.snapshot = snapshot; this.act = act; this.orbit = orbit; this.world = world;
    this.scene = new THREE.Scene();
    this.camera = new THREE.OrthographicCamera(-5, 5, 3.5, -3.5, .1, 100);
    this.viewHeight = 6.7;
    this.camera.up.set(0, 0, 1);
    this.renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
    this.renderer.setClearColor(0, 0);
    const gl = this.renderer.getContext(), rendererInfo = gl.getExtension('WEBGL_debug_renderer_info');
    this.software = !!rendererInfo && /SwiftShader|llvmpipe/i.test(gl.getParameter(rendererInfo.UNMASKED_RENDERER_WEBGL));
    if (this.software) this.renderer.setPixelRatio(1);
    this.canvas = this.renderer.domElement;
    this.canvas.tabIndex = 0;
    this.canvas.setAttribute('aria-label', `${world === 'island' ? '小岛' : '3D 场景'}，自由拖动旋转，滚轮缩放，方向键转动`);
    this.controls = new OrbitControls(this.camera, this.canvas);
    this.controls.enablePan = false;
    this.controls.enableDamping = false;
    this.controls.minPolarAngle = Math.PI * .08;
    this.controls.maxPolarAngle = Math.PI * .46;
    this.controls.minZoom = .7; this.controls.maxZoom = 2.2;
    this.controls.target.set(3.4, .65, .3);
    this.controls.addEventListener('change', () => {
      this.needsProjection = true;
      this.canvas.dataset.viewPose = this.camera.position.toArray().map(x => x.toFixed(4)).join(',');
      this.canvas.dataset.viewZoom = this.camera.zoom.toFixed(4);
    });
    this.setView('angle');
    this.lighting = islandLighting(this.renderer,this.scene,this.camera,{software:this.software});
    this.ball = new THREE.Group();
    this.ball.add(new THREE.Mesh(new THREE.SphereGeometry(.14, 24, 16), new THREE.MeshStandardMaterial({ color: '#dfa44f', roughness: .55 })));
    const stripe = new THREE.Mesh(new THREE.TorusGeometry(.139, .012, 8, 32), new THREE.MeshStandardMaterial({ color: '#fff0d9', roughness: .6 }));
    stripe.rotation.x = Math.PI / 2; this.ball.add(stripe); this.ball.visible = false; this.scene.add(this.ball);
    this.catchRing = new THREE.Mesh(new THREE.TorusGeometry(.25, .018, 8, 32), new THREE.MeshBasicMaterial({ color: '#a5bd86', transparent: true, opacity: .8 }));
    this.catchRing.visible = false; this.scene.add(this.catchRing);
    this.dark = matchMedia('(prefers-color-scheme: dark)');
    this.reduced = matchMedia('(prefers-reduced-motion: reduce)');
    this.ray = new THREE.Raycaster();
    this.q1 = new THREE.Quaternion(); this.q2 = new THREE.Quaternion();
    this.templates = new Map(); this.instances = []; this.characterCenters = []; this.growthNodes = [];
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.canvas.addEventListener('pointerdown', e => { this.down = [e.clientX, e.clientY]; this.moved = false; });
    this.canvas.addEventListener('pointermove', e => {
      if (this.down && Math.hypot(e.clientX - this.down[0], e.clientY - this.down[1]) > 5) { this.moved = true; this.orbit(); }
      if (this.down || !this.model || e.pointerType === 'touch') return;
      const action = this.pick(e)?.object.userData.room_action ?? '';
      this.host.dataset.hover = action;
      this.canvas.style.cursor = action ? 'pointer' : 'grab';
    });
    this.canvas.addEventListener('pointerleave', () => { if (this.host) delete this.host.dataset.hover; });
    this.canvas.addEventListener('pointerup', e => {
      const click = this.down && !this.moved; this.down = null;
      if (!click || !this.model) return;
      const hit = this.pick(e);
      if (hit?.object.userData.room_action) this.act(hit.object.userData.room_action);
    });
    this.canvas.addEventListener('pointercancel', () => { this.down = null; });
    this.canvas.addEventListener('keydown', e => {
      if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', '+', '-', '='].includes(e.key)) return;
      e.preventDefault();
      if (['+', '-', '='].includes(e.key)) {
        this.camera.zoom = THREE.MathUtils.clamp(this.camera.zoom * (e.key === '-' ? .9 : 1.1), .7, 2.2); this.camera.updateProjectionMatrix();
      } else {
        const offset = this.camera.position.clone().sub(this.controls.target);
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') offset.applyAxisAngle(new THREE.Vector3(0,0,1), e.key === 'ArrowLeft' ? .12 : -.12);
        else {
          const r = offset.length(), phi = Math.acos(offset.z / r), next = THREE.MathUtils.clamp(phi + (e.key === 'ArrowUp' ? -.08 : .08), this.controls.minPolarAngle, this.controls.maxPolarAngle);
          const theta = Math.atan2(offset.y, offset.x); offset.set(Math.sin(next)*Math.cos(theta)*r, Math.sin(next)*Math.sin(theta)*r, Math.cos(next)*r);
        }
        this.camera.position.copy(this.controls.target).add(offset);
      }
      this.controls.update(); this.orbit();
    });
    this.retryLoading();
  }

  pick(event) {
    const rect = this.canvas.getBoundingClientRect();
    this.ray.setFromCamera(new THREE.Vector2((event.clientX - rect.left) / rect.width * 2 - 1, -(event.clientY - rect.top) / rect.height * 2 + 1), this.camera);
    return this.ray.intersectObject(this.model, true).find(hit => this.visible(hit.object));
  }

  loadStatus(phase, message) {
    this.loadPhase = phase; this.loadMessage = message;
    if (!this.host) return;
    this.host.dataset.live = phase;
    const status = this.host.closest('.office').querySelector('[data-live-status]');
    status.dataset.phase = phase;
    const label = status.querySelector('[data-live-message]');
    if (label.textContent !== message) label.textContent = message;
    status.querySelector('[data-retry-live]').hidden = phase !== 'failed';
  }

  retryLoading() {
    if (this.loadingInFlight || this.ready) return this.loading;
    this.loadingInFlight = true; this.failed = false;
    this.loadStatus('loading', '正在读取 3D 资源…');
    this.loading = loadCharacterAssets(progress => this.loadStatus('loading', assetProgressText(progress)), this.world)
      .then(async ({model,poses}) => {
        const gltf = await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).parseAsync(model, '/live/');
        if (this.disposed) return;
        this.model = gltf.scene; this.poses = poses;
        // Scenes other than the island list their own night lamps (x,y,z,power); unused island lamps stay dark.
        if (poses.lamps) this.lighting.lamps.forEach((lamp, i) => { const l = poses.lamps[i]; if (l) lamp.position.set(l[0], l[1], l[2]); lamp.userData.power = l ? l[3] : 0; });
        this.viewHeight = poses.framing.height;
        this.controls.target.copy(vector(poses.framing.target)); this.setView('angle'); this.resize();
        this.glowingMaterials = new Set();
        this.model.traverse(obj => {
          if (obj.userData.room_model) this.templates.set(obj.userData.room_model, obj);
          if (obj.userData.room_growth) this.growthNodes.push(obj);
          if (!obj.isMesh) return;
          obj.castShadow = true; obj.receiveShadow = true;
          const materials = Array.isArray(obj.material) ? obj.material : [obj.material];
          for (const material of materials) if (material.name === 'Nalu lamp') this.glowingMaterials.add(material);
        });
        for (const template of this.templates.values()) template.visible = false;
        this.lighting.attachNightLights(this.model);
        this.scene.add(this.model); this.ready = true; this.renderer.shadowMap.needsUpdate = true;
        this.loadStatus('ready', '拖动空白处旋转，滚轮或双指缩放');
        this.tick(0);
      }).catch(error => {
        if (this.disposed) return;
        this.failed = true;
        this.loadStatus('failed', '3D 下载未完成，仍可聊天或使用固定视角');
        console.error('Live island:', error);
      }).finally(() => { this.loadingInFlight = false; });
    return this.loading;
  }

  /** 换场景时整个拆掉：停动画循环、释放 GPU 资源、移走画布和监听。 */
  dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.frame);
    this.resizeObserver.disconnect();
    this.controls.dispose();
    this.scene.traverse(obj => {
      if (!obj.isMesh) return;
      obj.geometry.dispose();
      for (const material of Array.isArray(obj.material) ? obj.material : [obj.material]) {
        for (const value of Object.values(material)) if (value?.isTexture) value.dispose();
        material.dispose();
      }
    });
    this.lighting.composer.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    this.canvas.remove();
    this.host = null;
  }

  visible(object) { for (let n = object; n; n = n.parent) if (!n.visible) return false; return true; }

  attach(host) {
    this.host = host; host.prepend(this.canvas);
    this.loadStatus(this.loadPhase, this.loadMessage);
    this.resizeObserver.disconnect(); this.resizeObserver.observe(host); this.resize();
    this.markers = [...host.querySelectorAll('.sign,.thing[data-tab=whisper]')].map(el => ({ el, key: el.dataset.tab }));
    this.desks = [...host.querySelectorAll('.desk')];
    this.grows = [...host.querySelectorAll('[data-grow]')];
    this.needsProjection = true;
  }

  resize() {
    if (!this.host) return;
    const { width, height } = this.host.getBoundingClientRect();
    if (!width || !height) return;
    this.width = width; this.height = height;
    // A closer phone overview keeps the shared desks readable as the shore expands.
    const defaultZoom = width < 640 ? 1.2 : 1;
    if (defaultZoom !== this.defaultZoom) {
      this.camera.zoom *= defaultZoom / (this.defaultZoom ?? 1);
      this.defaultZoom = defaultZoom;
    }
    const h = this.viewHeight;
    this.camera.left = -h * width / height / 2; this.camera.right = -this.camera.left;
    this.camera.top = h / 2; this.camera.bottom = -h / 2;
    this.camera.updateProjectionMatrix(); this.renderer.setSize(width, height, false);
    this.lighting.resize(width,height);
    this.needsProjection = true;
  }

  setView(view) {
    if (view === 'free') return;
    const az = view === 'front' ? 0 : -26 * Math.PI / 180, el = 32 * Math.PI / 180;
    this.camera.position.copy(this.controls.target).add(new THREE.Vector3(-Math.sin(az)*Math.cos(el), -Math.cos(az)*Math.cos(el), Math.sin(el)).multiplyScalar(20));
    this.camera.zoom = this.defaultZoom ?? 1; this.camera.updateProjectionMatrix(); this.controls.update();
  }

  point(world) {
    const v = vector(world).project(this.camera);
    return { x: (v.x + 1) * this.width / 2, y: (1 - v.y) * this.height / 2, inFrame: v.z > -1 && v.z < 1 && Math.abs(v.x) < 1 && Math.abs(v.y) < 1 };
  }

  position(el, point, offset = 0) {
    const p = this.point(point); el.style.left = `${p.x}px`; el.style.top = `${p.y - offset}px`;
    el.hidden = !p.inFrame; return p;
  }

  occluded(world, action) {
    const point = vector(world), direction = this.camera.getWorldDirection(new THREE.Vector3());
    this.ray.set(point.clone().addScaledVector(direction, -40), direction);
    const hit = this.ray.intersectObject(this.model, true).find(h => this.visible(h.object));
    return !!hit && hit.distance < 39.55 && hit.object.userData.room_action !== action;
  }

  projectLabels() {
    for (const { el, key } of this.markers) {
      const direct = el.matches('.thing');
      const known = this.poses.anchors[key];
      if (!known) { el.hidden = true; const hit = direct ? el : el.previousElementSibling; if (hit) hit.hidden = true; continue; }
      const anchor = [...known];
      if (direct) anchor[2] -= .35; // The mailbox has no label now: target its body, not the old sign.
      const p = this.position(el, anchor);
      el.hidden = !p.inFrame || this.occluded(anchor, key);
      const hit = direct ? el : el.previousElementSibling;
      const width = direct ? 44 : Math.max(44, el.offsetWidth), height = direct ? 44 : Math.max(44, el.offsetHeight);
      hit.style.left = `${p.x - width/2}px`; hit.style.top = `${p.y - (direct ? height/2 : height)}px`; hit.style.width = `${width}px`; hit.style.height = `${height}px`; hit.hidden = el.hidden;
    }
    this.desks.forEach((desk, index) => {
      const center = this.characterCenters[index]; if (!center) return;
      const labelHeight = this.poses.characters.find(c=>c.id===this.instances[index].model).labelHeight;
      const body = this.point(center), anchor = [center[0],center[1],center[2] + labelHeight];
      const bubble = desk.querySelector('.bubble'), label = this.position(bubble, anchor);
      bubble.hidden ||= this.occluded(center, `character:${index}`);
      if (this.width < 640) {
        bubble.style.marginTop = '-24px'; bubble.style.transform = 'translate(-50%, -100%)';
        bubble.style.left = `${THREE.MathUtils.clamp(body.x, 72, this.width - 72)}px`;
        bubble.style.top = `${Math.max(32 + bubble.offsetHeight, label.y)}px`;
      }
      for (const hit of desk.querySelectorAll('.poke-hit,.desk-hit')) {
        hit.style.left = `${body.x}px`; hit.style.top = `${body.y}px`; hit.style.width = `${Math.max(44, this.height / this.viewHeight * .7 * this.camera.zoom)}px`; hit.style.height = hit.style.width;
        hit.style.transform = 'translate(-50%,-50%)'; hit.hidden = bubble.hidden;
      }
      this.position(desk.querySelector('.pop'), center);
      desk.querySelector('.pop').hidden = !desk.classList.contains('open');
    });
    for (const el of this.grows) {
      const spot = this.poses.growth[el.dataset.grow];
      if (!spot) { el.hidden = true; continue; }
      const p = this.point(spot);
      el.style.cssText = `left:${p.x-22}px;top:${p.y-22}px;width:44px;height:44px;background:none;transform:none`;
      el.hidden = !p.inFrame || this.occluded(spot, `grow:${el.dataset.grow}`);
    }
    const board = this.host.querySelector('.board');
    if (this.poses.board && this.poses.anchors.task) {
      const [a,b,c] = this.poses.board.map(p => this.point(p));
      board.style.cssText = `left:${a.x}px;top:${a.y}px;width:300px;height:130px;padding:10px;gap:8px;transform:matrix(${(b.x-a.x)/300},${(b.y-a.y)/300},${(c.x-a.x)/130},${(c.y-a.y)/130},0,0)`;
      board.hidden = this.occluded(this.poses.anchors.task, 'task');
    } else board.hidden = true;
    const card = this.host.querySelector('.gcard');
    const selected = this.host.querySelector('.grow.on');
    if (card && selected) {
      const spot = this.poses.growth[selected.dataset.grow];
      if (spot) this.position(card, spot, 24); else card.hidden = true;
    }
  }

  character(slot, model) {
    let instance = this.instances[slot];
    if (instance?.model === model) return instance;
    if (instance) {
      this.model.remove(instance.root);
      for (const material of instance.materials.values()) material.dispose();
    }
    const root = this.templates.get(model).clone(true), nodes = new Map(), materials = new Map();
    root.visible = true;
    root.traverse(obj => {
      obj.userData.room_action = `character:${slot}`;
      if (obj.userData.pose_id) nodes.set(obj.userData.pose_id, obj);
      if (!obj.isMesh) return;
      const copy = material => {
        if (!materials.has(material)) materials.set(material, material.clone());
        return materials.get(material);
      };
      obj.material = Array.isArray(obj.material) ? obj.material.map(copy) : copy(obj.material);
    });
    instance = {model, root, nodes, materials, outfit:null}; this.instances[slot] = instance;
    this.model.add(root); this.renderer.shadowMap.needsUpdate = true; this.needsProjection = true;
    return instance;
  }

  updateCharacters(now, snapshot) {
    snapshot.seats.forEach((seat, slot) => {
      const appearance = snapshot.appearances.find(a => a.owner === seat.owner);
      const model = appearance?.model ?? MODELS[slot].id;
      const character = this.poses.characters.find(c => c.id === model), instance = this.character(slot, model);
      const center = [this.poses.seats[slot][0] + character.offset[0], this.poses.seats[slot][1] + character.offset[1], character.height + (this.poses.seats[slot][2] ?? 0)]; this.characterCenters[slot] = center;
      const selected = wearables(appearance), outfit = `${selected.headwear}:${selected.neckwear}:${selected.eyewear}`;
      if (instance.outfit !== outfit) { instance.outfit = outfit; this.renderer.shadowMap.needsUpdate = true; }
      const motion = snapshot.motion.get(seat.owner) ?? { level: 0, started: 0, play: false };
      const phase = phases[motion.level], clip = character.clips[phase];
      const t = this.reduced.matches || (motion.level && !motion.play) ? (motion.level ? 1 : 0) : motion.level ? Math.min(1, (now-motion.started)/clip.ms) : (now+slot*900)%clip.ms/clip.ms;
      const position = Math.max(0,t) * (clip.frames.length-1), f = Math.floor(position), next = Math.min(f+1,clip.frames.length-1), mix = position-f;
      character.nodes.forEach((id, n) => {
        const obj = instance.nodes.get(id); if (!obj) return;
        const a = clip.frames[f][n], b = clip.frames[next][n];
        obj.position.set(a[0]+(b[0]-a[0])*mix,a[1]+(b[1]-a[1])*mix,a[2]+(b[2]-a[2])*mix);
        if (obj === instance.root) obj.position.add(vector(center));
        this.q1.fromArray(a,3); this.q2.fromArray(b,3); obj.quaternion.copy(this.q1.slerp(this.q2,mix));
        obj.scale.set(a[7]+(b[7]-a[7])*mix,a[8]+(b[8]-a[8])*mix,a[9]+(b[9]-a[9])*mix);
        obj.visible = !!a[10] && wearableVisible(obj.userData,appearance);
      });
      const skin = SKINS.find(s => s.id === appearance?.skin) ?? SKINS[0];
      this.desks[slot]?.setAttribute('data-skin', skin.id);
      for (const material of instance.materials.values()) {
        if (model === 'float-orb' && material.name.startsWith('Float ceramic')) material.color.set(skin.light);
        if (model === 'float-orb' && material.name.startsWith('Gyroscope terracotta')) material.color.set(skin.accent);
        if (model === 'shell-orb' && material.name.startsWith('Shell graphite')) material.color.set(skin.dark);
        if (['closed-orb','rabbit-orb','cat-orb'].includes(model) && /^(Closed|Rabbit|Cat) ceramic/.test(material.name)) material.color.set(skin.light);
        if (WEAR_CLOTH.test(material.name)) {
          material.userData.ownColor ??= material.color.getHex();
          material.color.set(WEAR_COLORS.find(c => c.id === appearance?.wearColor)?.color || material.userData.ownColor);
        }
        if (model === 'shell-orb' && material.name.startsWith('Shell luminous core')) {
          material.color.set(motion.level === 3 ? '#d7653e' : skin.core);
          material.emissive.copy(material.color); material.emissiveIntensity = this.dark.matches ? .4 : .18;
        }
      }
    });
    // Read back the rendered instances, including cloned materials, for the room's DOM state.
    this.instances.forEach((instance, slot) => {
      if (!snapshot.seats[slot]) { instance.root.visible = false; return; }
      const desk = this.desks[slot]; if (!desk) return;
      const bodyName = {'float-orb':'Float ceramic', 'shell-orb':'Shell graphite', 'closed-orb':'Closed ceramic', 'rabbit-orb':'Rabbit ceramic', 'cat-orb':'Cat ceramic'}[instance.model];
      const body = [...instance.materials.values()].find(m => m.name.startsWith(bodyName));
      const visible = [...instance.nodes.values()].filter(n => this.visible(n));
      desk.dataset.renderModel = instance.root.userData.room_model;
      desk.dataset.renderColor = body.color.getHexString();
      desk.dataset.renderOutfit = [...new Set(visible.map(n => n.userData.room_outfit).filter(Boolean))].join(',') || 'none';
      desk.dataset.renderHeadwear = visible.find(n=>n.userData.room_wear_slot==='headwear')?.userData.room_wear_item || 'none';
      desk.dataset.renderNeckwear = visible.find(n=>n.userData.room_wear_slot==='neckwear')?.userData.room_wear_item || 'none';
      desk.dataset.renderEyewear = visible.find(n=>n.userData.room_wear_slot==='eyewear')?.userData.room_wear_item || 'none';
      desk.dataset.renderExpression = visible.map(n => n.name.match(/-(idle|surprised|happy|angry)-(eye|mouth)/)?.[1]).find(Boolean) ?? '';
    });
  }

  updateBall(snapshot) {
    const game = snapshot.ball;
    this.ball.visible = !!game && ['holding','flying','won','ended'].includes(game.phase) && game.result !== 'offline';
    this.catchRing.visible = false;
    if (!this.ball.visible) return;
    const hand = owner => {
      const slot = snapshot.seats.findIndex(s => s.owner === owner);
      if (slot < 0) return null;
      const instance = this.instances[slot], character = this.poses.characters.find(c => c.id === instance.model);
      const anchor = character.hands.find(h => h.side === (slot ? -1 : 1));
      return instance.nodes.get(anchor.node).getWorldPosition(new THREE.Vector3()).add(new THREE.Vector3(0, -.14, .10));
    };
    const start = hand(game.from ?? game.holder), end = hand(game.to ?? game.holder);
    if (!start || !end) { this.ball.visible = false; return; }
    if (game.phase === 'flying' || game.phase === 'ended') {
      const t = THREE.MathUtils.clamp((game.now - game.launchedAt) / game.flightMs, 0, 1);
      this.ball.position.copy(start).lerp(end, t); this.ball.position.z += Math.sin(t*Math.PI)*.9;
      if (game.phase === 'ended') this.ball.position.z = Math.max(.16, end.z - Math.max(0, game.now - game.launchedAt - game.catchCloseMs)/500*end.z);
      const open = game.phase === 'flying' && game.now - game.launchedAt >= game.catchOpenMs;
      this.catchRing.visible = open;
      this.catchRing.position.copy(end); this.catchRing.quaternion.copy(this.camera.quaternion);
      this.catchRing.scale.setScalar(1 + Math.sin(game.now/90)*.08);
    } else {
      const holder = hand(game.holder); if(holder) this.ball.position.copy(holder);
      this.ball.position.z += Math.sin(game.now/220)*.025;
    }
    this.ball.rotation.y = game.now/240;
  }

  tick(now) {
    if (this.disposed) return;
    this.frame = requestAnimationFrame(t => this.tick(t));
    if (!this.host?.isConnected || document.hidden || this.host.closest('.office')?.inert || now - (this.lastPaint ?? -100) < 1000/(this.software ? 10 : 30)) return;
    this.lastPaint = now;
    const snapshot = this.snapshot();
    if (!snapshot) return;
    const unlocked = new Set(snapshot.grow.map(g => g.key));
    for (const obj of this.growthNodes) {
      const visible = unlocked.has(obj.userData.room_growth);
      if (obj.visible !== visible) { obj.visible = visible; this.renderer.shadowMap.needsUpdate = true; this.needsProjection = true; }
    }
    this.updateCharacters(now, snapshot);
    this.updateBall(snapshot);
    this.lighting.update(this.dark.matches,this.instances);
    for (const material of this.glowingMaterials) material.emissiveIntensity = this.dark.matches ? 1.3 : .12;
    this.scene.updateMatrixWorld(true); this.camera.updateMatrixWorld(true);
    if (this.needsProjection) { this.projectLabels(); this.needsProjection = false; }
    this.lighting.render();
  }
}
