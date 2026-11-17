import * as THREE from 'three';
import { fbm, noise } from './geometry.js';

function textureSet(kind, size = 512) {
  const maps = ['color', 'height', 'rough'].map(() => {
    const c = document.createElement('canvas'); c.width = c.height = size; return c;
  });
  const contexts = maps.map(c => c.getContext('2d'));
  const pixels = contexts.map(c => c.createImageData(size, size));
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const u = x / size, v = y / size, broad = fbm(u * 5, v * 5, 17), fine = noise(u * 170, v * 170, 42);
    let value = .86 + (broad - .5) * .15 + (fine - .5) * .035, height = broad * .5 + fine * .08, rough = .85;
    if (kind === 'wood') {
      const warp = fbm(u * 2, v * 5, 5) * .07;
      const grain = Math.sin((v + warp) * 220 + noise(u * 6, v * 30, 18) * 3);
      const fibers = noise(u * 4, v * 250, 21);
      value = .91 + grain * .016 + (fibers - .5) * .04 + (broad - .5) * .04;
      height = .45 + grain * .045 + fibers * .10; rough = .69 + broad * .18;
    } else if (kind === 'endgrain') {
      const radius = Math.hypot(u - .43, v - .56), rings = Math.sin(radius * 155 + broad * 5);
      value = .92 + rings * .018 + (fine - .5) * .025; height = .45 + rings * .045; rough = .82;
    } else if (kind === 'fabric') {
      const a = Math.cos(u * Math.PI * 160), b = Math.cos(v * Math.PI * 160);
      value = .89 + a * b * .045 + (broad - .5) * .06; height = .5 + a * b * .15; rough = .98;
    } else if (kind === 'plaster') {
      const trowel = fbm(u * 12, v * 10, 73);
      value = .92 + (broad - .5) * .07 + (trowel - .5) * .05 + (fine - .5) * .015;
      height = trowel * .40 + fine * .10; rough = .97;
    } else if (kind === 'stone') {
      const vein = Math.sin((u + broad * .15) * 21 + v * 8);
      value = .88 + (broad - .5) * .13 + vein * .018 + (fine - .5) * .035;
      height = broad * .35 + fine * .18; rough = .91;
    } else if (kind === 'grass') {
      const patches = fbm(u * 8, v * 8, 82), fibers = noise(u * 240, v * 190, 91);
      value = .86 + (patches - .5) * .20 + (fibers - .5) * .09;
      height = patches * .30 + fibers * .25; rough = .98;
    } else if (kind === 'clay') {
      value = .90 + (broad - .5) * .07 + (fine - .5) * .025;
      height = broad * .30 + fine * .15; rough = .88 + broad * .10;
    } else if (kind === 'leaf') {
      const vein = Math.exp(-Math.abs(v - .5) * 80);
      value = .91 + vein * .04 + (broad - .5) * .09;
      height = broad * .1 + vein * .17; rough = .8;
    }
    const i = (y * size + x) * 4;
    for (let k = 0; k < 3; k++) {
      pixels[0].data[i + k] = THREE.MathUtils.clamp(value, 0, 1) * 255;
      pixels[1].data[i + k] = THREE.MathUtils.clamp(height, 0, 1) * 255;
      pixels[2].data[i + k] = k === 1 ? rough * 255 : 255;
    }
    pixels.forEach(p => p.data[i + 3] = 255);
  }
  contexts.forEach((c, i) => c.putImageData(pixels[i], 0, 0));
  // glTF carries normal maps, so bake the height field before export.
  const normal = contexts[1].createImageData(size,size);
  const sample=(x,y)=>pixels[1].data[(((y+size)%size)*size+(x+size)%size)*4]/255;
  for(let y=0;y<size;y++)for(let x=0;x<size;x++){
    const n=new THREE.Vector3((sample(x-1,y)-sample(x+1,y))*3,(sample(x,y-1)-sample(x,y+1))*3,1).normalize(),i=(y*size+x)*4;
    normal.data[i]=(n.x*.5+.5)*255;normal.data[i+1]=(n.y*.5+.5)*255;normal.data[i+2]=(n.z*.5+.5)*255;normal.data[i+3]=255;
  }
  contexts[1].putImageData(normal,0,0);
  const textures = maps.map(c => {
    const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 8; return t;
  });
  textures[0].userData.mimeType='image/jpeg';
  textures[2].userData.mimeType='image/jpeg';
  textures[0].colorSpace = THREE.SRGBColorSpace;
  return { map: textures[0], normalMap: textures[1], roughnessMap: textures[2],metalnessMap:textures[2] };
}

function bookTexture() {
  const c=document.createElement('canvas');c.width=1024;c.height=640;
  const g=c.getContext('2d');g.fillStyle='#FFF9EA';g.fillRect(0,0,c.width,c.height);
  // A few ink marks and a botanical drawing read as a book without adding interface copy.
  g.strokeStyle='#7C8971';g.lineWidth=2.0;g.lineCap='round';
  g.beginPath();g.moveTo(252,180);g.bezierCurveTo(210,270,277,350,241,473);g.stroke();
  for(let i=0;i<7;i++){
    const x=247+Math.sin(i*.9)*10,y=215+i*33,s=i%2?-1:1;
    g.beginPath();g.moveTo(x,y);g.bezierCurveTo(x+s*88,y-55,x+s*95,y+20,x,y+10);g.stroke();
  }
  g.globalAlpha=.58;g.lineWidth=1.4;
  for(let row=0;row<13;row++){
    const y=175+row*23,end=910-(row%4)*28;
    g.beginPath();g.moveTo(618,y);g.lineTo(end,y);g.stroke();
  }
  g.globalAlpha=.35;
  for(const x of[150,622]){g.strokeRect(x,120,250,1);g.strokeRect(x,515,250,1);}
  const t=new THREE.CanvasTexture(c);t.colorSpace=THREE.SRGBColorSpace;t.anisotropy=8;
  return t;
}

let cached;
async function makeMaterials() {
  const textures = Object.fromEntries(['wood', 'endgrain', 'fabric', 'plaster', 'stone', 'grass', 'clay', 'leaf'].map(name => [name, textureSet(name)]));
  const materials = {};
  const make = (name, color, texture, options = {}) => {
    const {bumpScale=.009,...properties}=options;
    const m = new THREE.MeshStandardMaterial({ color, roughness: .86, vertexColors: true, ...(texture ? textures[texture] : {}), normalScale:new THREE.Vector2(bumpScale*45,bumpScale*45), ...properties });
    m.name = 'Nalu ' + name; materials[name] = m; return m;
  };
  make('wood', '#BE9B70', 'wood', {bumpScale: .008, roughness: .82});
  make('woodLight', '#DAC29A', 'wood', {bumpScale: .006});
  make('woodDark', '#856B4D', 'wood', {bumpScale: .009});
  make('endgrain', '#B69060', 'endgrain', {bumpScale: .006});
  make('plaster', '#F3EEE0', 'plaster', {bumpScale: .009});
  make('limestone', '#D9D1BC', 'stone', {bumpScale: .008});
  make('stone', '#B5AD94', 'stone', {bumpScale: .011});
  make('sand', '#D8C9A8', 'clay', {bumpScale: .012});
  make('soil', '#AD9B77', 'stone', {bumpScale: .014});
  make('grass', '#FFFFFF', 'grass', {bumpScale: .012});
  make('worn', '#ADB48C', 'grass', {bumpScale: .013});
  make('moss', '#697D4D', 'grass', {bumpScale: .012});
  make('roof', '#CC8965', 'clay', {bumpScale: .007});
  make('roofLight', '#DDA17B', 'clay', {bumpScale: .007});
  make('linen', '#A6AF8F', 'fabric', {bumpScale: .013});
  make('creamFabric', '#DCD2B4', 'fabric', {bumpScale: .011});
  make('terracotta', '#BC7654', 'clay', {bumpScale: .012});
  make('ceramic', '#E9DFCD', 'clay', {roughness: .42, bumpScale: .004});
  make('paint', '#A65F45', 'clay', {roughness: .48, bumpScale: .003});
  make('greenPaint', '#3C6156', 'clay', {roughness: .48, bumpScale: .004});
  make('paper', '#F2E9D5', null, {roughness:.94});
  make('bookPaper', '#F5EFDF', null, {map:bookTexture()});
  make('ink', '#647565', null);
  make('leather', '#9F5940', 'clay', {bumpScale: .004, roughness: .65});
  make('rope', '#CDBD96', 'fabric', {bumpScale: .006});
  make('brass', '#BA9C58', null, {metalness: .7, roughness: .38});
  make('iron', '#4C4A3D', null, {metalness: .5, roughness: .65});
  make('glass', '#9DBEB7', null, {metalness: .12, roughness: .17, transparent: true, opacity: .72});
  // Clear panes for the greenhouse walls and roof: the room behind them must stay readable.
  make('pane', '#E2EEE8', null, {metalness: .05, roughness: .08, transparent: true, opacity: .2});
  make('water', '#8AB8AE', 'clay', {bumpScale: .012, metalness: .15, roughness: .19, transparent: true, opacity: .55});
  make('leaf', '#789D65', 'leaf', {bumpScale: .002, side: THREE.DoubleSide});
  make('leafLight', '#ACBB79', 'leaf', {bumpScale: .002, side: THREE.DoubleSide});
  make('leafDark', '#5A7F52', 'leaf', {bumpScale: .002, side: THREE.DoubleSide});
  make('flower', '#D89A80', 'clay', {bumpScale: .003});
  make('flowerCream', '#EBDAB0', 'clay', {bumpScale: .003});
  make('mustard', '#C9A04D', 'clay', {bumpScale: .004});
  make('black', '#29332C', null, {roughness: .64});
  make('lamp', '#E8B56B', null, {emissive: '#F2B662', emissiveIntensity: .12, roughness: .45});
  const loader = new THREE.TextureLoader();
  const [map, normalMap, roughnessMap] = await Promise.all([
    loader.loadAsync('/sources/assets/bark_willow_02_diffuse_1k.jpg'),
    loader.loadAsync('/sources/assets/bark_willow_02_nor_gl_1k.jpg'),
    loader.loadAsync('/sources/assets/bark_willow_02_rough_1k.jpg')
  ]);
  for (const t of [map, normalMap, roughnessMap]) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 8; }
  map.colorSpace = THREE.SRGBColorSpace;
  map.userData.mimeType='image/jpeg';roughnessMap.userData.mimeType='image/jpeg';
  const bark = new THREE.MeshStandardMaterial({color: '#D2BD9B', map, normalMap, roughnessMap,metalnessMap:roughnessMap, normalScale: new THREE.Vector2(.24, .24), roughness: .93, vertexColors: true});
  bark.name = 'Nalu bark'; materials.bark = bark;
  return materials;
}

export async function createMaterials(clay = false) {
  cached ??= makeMaterials();
  const original = await cached;
  if (!clay) return original;
  const neutral = new THREE.MeshStandardMaterial({color: '#D3D1C8', roughness: 1, vertexColors: true, side: THREE.DoubleSide});
  neutral.name = 'Nalu whitebox';
  return Object.fromEntries(Object.keys(original).map(key => [key, neutral]));
}
