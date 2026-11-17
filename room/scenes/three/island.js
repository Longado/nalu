import * as THREE from 'three';
import { Builder, random, noise, fbm, V, leafGeometry } from './geometry.js';
import { createMaterials } from './materials.js';

const OUTLINE = [[-.95,.3],[-1.15,-.75],[-.6,-1.7],[.6,-2.2],[2.1,-2.35],[3.3,-2.1],[4.6,-2.45],[6.2,-2.55],[7.25,-1.9],[7.7,-.5],[7.85,.8],[8.05,2.15],[7.6,3.4],[6.4,4],[4.6,4.12],[3.2,3.98],[1.6,4.1],[.1,3.7],[-.95,2.8]];
const PATH = [[1.85,-.32],[1.15,-.65],[1.02,-1.12],[1.65,-1.48],[2.45,-1.65],[3.25,-1.55],[4.05,-1.40],[4.85,-1.37],[5.50,-1.26],[5.72,-1.05],[6.22,-.55],[6.48,.02],[6.63,.64]];
const TREE = [5.75, 2.75];
const CROWNS = [[-.67,-.08,1.47,.60,.47,.32],[.03,-.32,1.77,.73,.56,.40],[.61,.12,1.77,.61,.51,.39],[-.23,.37,1.98,.65,.54,.39],[.04,.02,2.24,.56,.46,.34]];
export const ellipse = (x,y,rx,ry,n=48) => Array.from({length:n},(_,i)=>[x+Math.cos(i/n*Math.PI*2)*rx,y+Math.sin(i/n*Math.PI*2)*ry]);
const sphere = new THREE.SphereGeometry(1, 20, 12);

export function beam(b, a, c, width, depth, material = 'wood', action = '', growth = '') {
  const dir = V(c).sub(V(a)), q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0,0,1),dir.clone().normalize());
  const e = new THREE.Euler().setFromQuaternion(q);
  b.box([width,depth,dir.length()],V(a).add(V(c)).multiplyScalar(.5).toArray(),material,.009,[e.x,e.y,e.z],action,growth);
}
export function blob(b, at, size, material, action = '', growth = '', tint = 1) {
  b.add(sphere,material,at,[0,0,0],size,action,growth,tint);
}
function distanceToPath(x,y) {
  let d=100;
  for(let i=1;i<PATH.length;i++){
    const a=PATH[i-1],c=PATH[i],dx=c[0]-a[0],dy=c[1]-a[1];
    const t=THREE.MathUtils.clamp(((x-a[0])*dx+(y-a[1])*dy)/(dx*dx+dy*dy),0,1);
    d=Math.min(d,Math.hypot(x-a[0]-dx*t,y-a[1]-dy*t));
  }
  return d;
}

function terrain(b, R) {
  const curve=new THREE.CatmullRomCurve3(OUTLINE.map(p=>V([...p,0])),true,'catmullrom',.35);
  const boundary=curve.getSpacedPoints(160).slice(0,-1), center=new THREE.Vector2(3.35,.8);
  const pos=[],uv=[],colors=[],indices=[],segments=boundary.length,rings=28;
  const base=new THREE.Color('#A8B884'),worn=new THREE.Color('#C3C9A7');
  for(let j=0;j<=rings;j++)for(let i=0;i<segments;i++){
    const r=j/rings,p=boundary[i],x=center.x+(p.x-center.x)*r,y=center.y+(p.y-center.y)*r;
    const courtyard=x>-.24&&x<4.8&&y>-.05&&y<3.6;
    const edge=THREE.MathUtils.smoothstep(r,.87,1);
    const z=-.16+(courtyard?0:(fbm(x*2,y*2,5)-.5)*.055)*Math.sin(Math.PI*r*.85)-edge*(.085+noise(x*2,y*2,41)*.022);
    pos.push(x,y,z);uv.push(x*.9,y*.9);
    const travel=1-THREE.MathUtils.smoothstep(distanceToPath(x,y),.12,.46);
    const shade=.90+fbm(x*1.8,y*1.8,11)*.15;
    const color=base.clone().lerp(worn,travel*.78).multiplyScalar(shade);colors.push(color.r,color.g,color.b);
    if(j<rings){
      const a=j*segments+i,c=j*segments+(i+1)%segments,d=c+segments,e=a+segments;
      indices.push(a,e,c,c,e,d);
    }
  }
  const ground=new THREE.BufferGeometry();ground.setAttribute('position',new THREE.Float32BufferAttribute(pos,3));ground.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));ground.setAttribute('color',new THREE.Float32BufferAttribute(colors,3));ground.setIndex(indices);ground.computeVertexNormals();
  b.add(ground,'grass');
  const bankPos=[],bankUV=[],bankColor=[],bankIdx=[];
  const levels=[[-.53,1.025],[-.48,1.055],[-.38,1.055],[-.255,1]];
  for(let j=0;j<levels.length;j++)for(let i=0;i<segments;i++){
    const p=boundary[i],a=i/segments*Math.PI*2;
    const width=.7+noise(Math.cos(a)*2.2,Math.sin(a)*2.2,6)*.6;
    const r=1+(levels[j][1]-1)*width+Math.sin(a*9+j*.8)*.005, z=levels[j][0]+Math.sin(a*7+j)*.018;
    bankPos.push(center.x+(p.x-center.x)*r,center.y+(p.y-center.y)*r,z);bankUV.push(i/segments*14,z*3);
    const shade=.84+j*.025+noise(i*.3,j*.7,22)*.06;bankColor.push(shade,shade,shade);
    if(j<levels.length-1){const a0=j*segments+i,c=j*segments+(i+1)%segments,d=c+segments,e=a0+segments;bankIdx.push(a0,c,e,c,d,e);}
  }
  const bank=new THREE.BufferGeometry();bank.setAttribute('position',new THREE.Float32BufferAttribute(bankPos,3));bank.setAttribute('uv',new THREE.Float32BufferAttribute(bankUV,2));bank.setAttribute('color',new THREE.Float32BufferAttribute(bankColor,3));bank.setIndex(bankIdx);bank.computeVertexNormals();b.add(bank,'sand');
  const shore=boundary.map(p=>[center.x+(p.x-center.x)*1.068,center.y+(p.y-center.y)*1.068]);
  b.slab(shore,-.59,-.53,'sand',.018);
  // A fixed Z leaves stones floating as the shore slopes away. Probe the actual surfaces.
  const probeMaterial=new THREE.MeshBasicMaterial({side:THREE.DoubleSide});
  const beach=new THREE.ShapeGeometry(new THREE.Shape(shore.map(p=>new THREE.Vector2(...p))));
  const surfaces=[new THREE.Mesh(ground,probeMaterial),new THREE.Mesh(bank,probeMaterial),new THREE.Mesh(beach,probeMaterial)];
  surfaces[2].position.z=-.53;surfaces.forEach(o=>o.updateMatrixWorld(true));
  const ray=new THREE.Raycaster(),down=new THREE.Vector3(0,0,-1);
  const heightAt=(x,y)=>{ray.set(new THREE.Vector3(x,y,5),down);return ray.intersectObjects(surfaces,false)[0]?.point.z??-.53;};
  for(let group=0;group<9;group++){
    const index=(group*18+4)%segments,p=boundary[index];
    for(let k=0;k<3;k++){
      const a=k*1.9+group*.7,s=.12+R()*.11;
      const x=p.x+Math.cos(a)*.18,y=p.y+Math.sin(a)*.13;
      b.rock([x,y,heightAt(x,y)+s*.04],[s*1.25,s*.85,s*.75],group*7+k);
    }
  }
  // Small mineral chips interrupt the cut edge without making another continuous band.
  for(let i=0;i<33;i++){
    const p=boundary[Math.floor(R()*segments)],s=.025+R()*.045,r=1.025+R()*.025;
    const x=center.x+(p.x-center.x)*r,y=center.y+(p.y-center.y)*r;
    R(); // Keep subsequent garden variations stable when changing only rock seating.
    b.rock([x,y,heightAt(x,y)-s*.15],[s*1.5,s*.7,s],80+i,'limestone');
  }
  return {heightAt,dispose(){ground.dispose();bank.dispose();beach.dispose();probeMaterial.dispose();}};
}

function paving(b,R) {
  b.slab([[-.18,-.03],[4.48,-.03],[4.73,.43],[4.71,3.52],[-.18,3.52]],-.16,-.042,'stone',.024);
  for(let row=0;row<7;row++)for(let col=0;col<8;col++){
    const x=.15+col*.57+(row%2)*.035,y=.18+row*.48,w=.263+R()*.015,h=.214+R()*.012;
    const p=[[-w,-h],[-w*.38,-h*1.02],[w*.84,-h*.94],[w,-h*.42],[w*.96,h*.90],[w*.13,h],[-w*.94,h*.93]];
    b.slab(p.map(p=>[x+p[0],y+p[1]]),-.063,-.004+R()*.003,'limestone',.018,'','',.92+R()*.12);
  }
  for(let i=0;i<PATH.length;i++){
    const [x,y]=PATH[i],rx=.265+R()*.055,ry=.20+R()*.035;
    const p=Array.from({length:9},(_,k)=>{const a=k/9*Math.PI*2,r=.91+R()*.15;return[x+Math.cos(a)*rx*r,y+Math.sin(a)*ry*r];});
    b.slab(p,-.175,-.108,'limestone',.020,'','',.93+R()*.12);
  }
}

export function tileGeometry() {
  const positions=[],uv=[],indices=[],nx=8,ny=6,layer=(nx+1)*(ny+1);
  for(let side=0;side<2;side++)for(let j=0;j<=ny;j++)for(let i=0;i<=nx;i++){
    const u=i/nx-.5,v=j/ny-.5;
    positions.push(u*.32,v*.40,.028*Math.cos(u*Math.PI*1.7)+v*.10+side*.022);
    uv.push(i/nx,j/ny);
  }
  for(let j=0;j<ny;j++)for(let i=0;i<nx;i++){
    const k=j*(nx+1)+i,a=k+layer;
    indices.push(k,k+nx+1,k+1,k+1,k+nx+1,k+nx+2);
    indices.push(a,a+1,a+nx+1,a+1,a+nx+2,a+nx+1);
  }
  const edge=[...Array(nx+1).keys(),...Array.from({length:ny},(_,j)=>(j+1)*(nx+1)+nx),...Array.from({length:nx},(_,i)=>layer-2-i),...Array.from({length:ny-1},(_,j)=>(ny-1-j)*(nx+1))];
  for(let i=0;i<edge.length;i++){const a=edge[i],c=edge[(i+1)%edge.length];indices.push(a,c,a+layer,c,c+layer,a+layer);}
  const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));g.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));g.setIndex(indices);g.computeVertexNormals();return g;
}
function building(b,R) {
  const wall=(y0,y1,z0,z1)=>b.box([.22,y1-y0,z1-z0],[-.11,(y0+y1)/2,(z0+z1)/2],'plaster',.035);
  wall(0,1.45,0,1.75);wall(2.45,3.62,0,1.75);wall(1.45,2.45,0,.78);wall(1.45,2.45,1.48,1.75);
  b.box([4.82,.22,1.75],[2.19,3.51,.875],'plaster',.035);
  for(const x of [.02,1.13,4.48])b.box([.13,.17,1.78],[x,3.34,.89],'woodDark',.012);
  for(const y of [.12,1.38,2.53,3.43])b.box([.17,.13,1.78],[.015,y,.89],'woodDark',.012);
  b.box([4.80,.17,.16],[2.28,3.34,1.69],'wood',.014);
  b.box([.17,3.64,.16],[-.015,1.72,1.69],'wood',.014);
  for(const x of [.02,4.45])beam(b,[x,3.31,1.30],[x+(x<1?.32:-.32),3.31,1.65],.075,.075,'woodDark');
  for(const y of [.18,3.30])beam(b,[.04,y,1.3],[.04,y+(y<1?.30:-.30),1.66],.075,.075,'woodDark');
  for(let i=0;i<15;i++)b.box([.27+R()*.045,.18,.17+R()*.035],[.10+i*.31,3.31,.09],'stone',.026,[0,0,(R()-.5)*.055],'','',.90+R()*.16);
  for(let i=0;i<11;i++)b.box([.18,.275+R()*.04,.17+R()*.035],[.015,.15+i*.31,.09],'stone',.025,[0,0,(R()-.5)*.05],'','',.90+R()*.16);
  b.box([.028,.91,.64],[.012,1.95,1.13],'glass',.004);
  for(const y of[1.46,1.80,2.13,2.46])b.box([.09,.044,.76],[.043,y,1.13],'woodLight',.006);
  for(const z of[.77,1.15,1.49])b.box([.11,1.06,.045],[.05,1.95,z],'woodLight',.006);
  b.box([.22,1.13,.075],[.08,1.95,.746],'wood',.015);
  b.box([.05,.14,.023],[.118,2.0,.81],'brass',.005);
  const tile=tileGeometry();
  for(let row=0;row<3;row++)for(let i=0;i<16;i++)b.add(tile,i%5===1?'roofLight':'roof',[-.13+i*.315,3.34+row*.18,1.80+row*.050],[0,0,(R()-.5)*.018],[1,1,1],'','',.94+R()*.12);
  for(let row=0;row<2;row++)for(let i=0;i<12;i++)b.add(tile,i%4===1?'roofLight':'roof',[-.07-row*.18,.05+i*.30,1.80+row*.055],[0,0,Math.PI/2],[1,1,1],'','',.94+R()*.12);
  tile.dispose();
  // Felt sits inside its timber frame, rather than another wall of repeated planks.
  b.box([2.0,.105,1.02],[2.3,3.38,1.14],'woodDark',.018,[0,0,0],'task');
  b.box([1.88,.035,.90],[2.3,3.31,1.14],'linen',.010,[0,0,0],'task');
  for(const x of[1.43,3.17])for(const z of[.76,1.52])blob(b,[x,3.284,z],[.018,.012,.018],'brass','task');
}

function laptop(b,x,y,action) {
  b.box([.36,.26,.018],[x,y,.745],'greenPaint',.008,[0,0,0],action);
  b.box([.35,.018,.22],[x,y+.13,.846],'greenPaint',.009,[-.16,0,0],action);
  b.box([.307,.003,.176],[x,y+.115,.850],'black',.003,[-.16,0,0],action);
  for(let row=0;row<3;row++)for(let col=0;col<9;col++)b.box([.022,.020,.002],[x-.123+col*.03,y+.025-row*.031,.756],'woodDark',.002,[0,0,0],action);
  b.box([.094,.054,.002],[x,y-.079,.756],'woodDark',.005,[0,0,0],action);
}
export function furniture(b,R) {
  for(let slot=0;slot<2;slot++){
    const x=slot?3.6:1,y=2.4,action='desk:'+slot;
    for(let k=0;k<4;k++)b.box([1.3,.147,.14],[x,y-.233+k*.155,.65],'woodLight',.018,[0,0,0],action,'',.95+R()*.08);
    b.box([1.21,.045,.12],[x,y-.26,.535],'wood',.007,[0,0,0],action);
    for(const dx of[-.53,.50])for(const dy of[-.20,.20]){
      const xx=x+dx,yy=y+dy;
      beam(b,[xx,yy,.015],[xx,yy,.61],.068,.072,'woodDark',action);
      b.box([.075,.08,.013],[xx,yy,.02],'wood',.003,[0,0,0],action);
    }
    b.box([.43,.46,.52],[x+.36,y,.32],'wood',.010,[0,0,0],action);
    for(const z of[.18,.41]){
      b.box([.395,.025,.185],[x+.36,y-.247,z],'woodDark',.006,[0,0,0],action);
      b.box([.365,.027,.160],[x+.36,y-.264,z],'woodLight',.006,[0,0,0],action);
      for(const dx of[-.06,.06])blob(b,[x+.36+dx,y-.282,z],[.010,.014,.010],'brass',action);
      beam(b,[x+.30,y-.296,z],[x+.42,y-.296,z],.014,.014,'brass',action);
    }
    b.box([.46,.42,.10],[x,3.02,.36],slot?'terracotta':'linen',.038,[0,0,0],action);
    b.box([.46,.09,.50],[x,3.24,.64],slot?'terracotta':'linen',.035,[0,0,0],action);
    b.box([.35,.31,.045],[x,3.02,.292],'woodDark',.009,[0,0,0],action);
    for(const dx of[-.155,.155])for(const dy of[-.115,.115])beam(b,[x+dx,3.02+dy,.01],[x+dx,3.02+dy,.30],.043,.043,'woodDark',action);
    laptop(b,x-.38,y,action);
  }
  b.cylinder(1.37,.014,[2.3,1.2,.004],'linen');
  b.add(new THREE.TorusGeometry(1.344,.008,6,128),'creamFabric',[2.3,1.2,.020]);
  for(let i=0;i<3;i++){
    const a=i/3*Math.PI*2,x=2.3+Math.cos(a)*.49,y=1.2+Math.sin(a)*.49;
    b.revolve([[0,0],[.065,0],[.073,.018],[.060,.07],[.068,.25],[.10,.36],[.10,.43],[0,.43]],[x,y,.012],'woodDark',32);
    beam(b,[2.3,1.2,.35],[x,y,.39],.055,.055,'wood');
  }
  b.cylinder(.84,.065,[2.3,1.2,.435],'woodDark');
  const radius=.821;
  for(let i=0;i<9;i++){
    const lo=-.819+i*.182,hi=Math.min(.819,lo+.1805),ys=Array.from({length:9},(_,j)=>lo+(hi-lo)*j/8);
    const p=ys.map(y=>[2.3+Math.sqrt(Math.max(0,radius*radius-y*y)),1.2+y]);
    p.push(...ys.toReversed().map(y=>[2.3-Math.sqrt(Math.max(0,radius*radius-y*y)),1.2+y]));
    b.slab(p,.484,.539,'woodLight',.006,'doc','',.95+R()*.09);
  }
  b.revolve([[.822,0],[.836,.003],[.848,.014],[.848,.044],[.838,.055],[.822,.055],[.822,0]],[2.3,1.2,.484],'wood',96);
  for(const x of[1,3.7]){
    b.revolve([[0,0],[.245,0],[.258,.025],[.245,.25],[.278,.27],[.280,.29],[.267,.31],[0,.31]],[x,.75,0],'wood',40);
    b.cylinder(.266,.006,[x,.75,.31],'endgrain');
  }
  book(b);
}

// Shared notes: a notebook at the same scale as the laptops, plus one mug per person.
// The whole tabletop carries the 'doc' action, so the small notebook stays easy to click.
function book(b) {
  const top=.539,cx=2.12,cy=1.05,a=.28,c=Math.cos(a),s=Math.sin(a),k=1.3;
  const at=(u,v,z)=>[cx+(u*c-v*s)*k,cy+(u*s+v*c)*k,z];
  b.box([.40*k,.27*k,.012],at(0,0,top+.006),'leather',.004,[0,0,a],'doc');
  for(const side of[-1,1])b.box([.188*k,.25*k,.012],at(side*.097,0,top+.018),'paper',.003,[0,0,a],'doc');
  for(let i=0;i<5;i++)b.box([.13*k,.005,.001],at(.097,.08-i*.038,top+.0245),'ink',.0005,[0,0,a],'doc');
  b.box([.006,.25*k,.001],at(0,0,top+.0245),'paper',.0005,[0,0,a],'doc');
  b.box([.17*k,.011,.011],at(.05,-.19,top+.006),'mustard',.004,[0,0,a+.5],'doc');
  // Small teapot between the two mugs.
  const tx=2.5,ty=1.48;
  b.revolve([[0,0],[.07,0],[.095,.03],[.10,.07],[.085,.11],[.05,.13],[.02,.14],[0,.14]],[tx,ty,top],'ceramic',32,'doc');
  b.revolve([[0,0],[.022,0],[.02,.02],[.008,.035],[0,.04]],[tx,ty,top+.135],'terracotta',16,'doc');
  beam(b,[tx-.09,ty-.03,top+.05],[tx-.16,ty-.07,top+.11],.022,.022,'ceramic','doc');
  b.add(new THREE.TorusGeometry(.045,.011,8,20),'ceramic',[tx+.1,ty,top+.075],[Math.PI/2,0,0],[1,1,1],'doc');
  for(const [x,y,mat] of [[2.72,1.06,'ceramic'],[1.9,1.5,'terracotta']]){
    b.cylinder(.052,.095,[x,y,top],mat,'doc');
    b.cylinder(.044,.004,[x,y,top+.084],'woodDark','doc');
    b.add(new THREE.TorusGeometry(.028,.008,8,20),mat,[x+.058,y,top+.05],[Math.PI/2,0,0],[1,1,1],'doc');
  }
}

export function shelf(b,R) {
  const action='share';
  b.box([.05,1.00,1.38],[-.014,.62,.69],'woodDark',.008,[0,0,0],action);
  for(const y of[.12,1.12])b.box([.45,.075,1.38],[.20,y,.69],'wood',.012,[0,0,0],action);
  for(const z of[.04,.465,.89,1.315])b.box([.48,1.08,.068],[.20,.62,z],'woodLight',.009,[0,0,0],action);
  const colors=['leather','linen','terracotta','creamFabric','greenPaint'];
  for(let row=0;row<3;row++){
    let y=.20;
    for(let i=0;i<6;i++){
      const w=.07+R()*.045,h=.24+R()*.075,z=.078+row*.425,tilt=i===5?.11:0;
      b.box([.255,w,h],[.20,y+w/2,z+h/2],colors[(i+row)%colors.length],.006,[tilt,0,0],action);
      b.box([.240,w*.76,h-.027],[.208,y+w/2,z+h/2],'paper',.003,[tilt,0,0],action);
      b.box([.025,w+.004,h],[.342,y+w/2,z+h/2],colors[(i+row)%colors.length],.005,[tilt,0,0],action);
      for(const f of[.16,.83])b.box([.027,w*.68,.008],[.357,y+w/2,z+h*f],'brass',.001,[tilt,0,0],action);
      y+=w+.018;
    }
  }
}

export function mailbox(b) {
  const action='whisper',x=5.1,y=-.45;
  b.box([.13,.13,.86],[x,y,.25],'woodDark',.013,[0,0,0],action);
  b.box([.12,.075,.19],[x,y-.07,.46],'wood',.009,[0,0,0],action);
  const profile=[[-.26,-.15],[.26,-.15],...Array.from({length:25},(_,i)=>[.26*Math.cos(i/24*Math.PI),.05+.26*Math.sin(i/24*Math.PI)])];
  const shape=new THREE.Shape(profile.map(p=>new THREE.Vector2(...p))),g=new THREE.ExtrudeGeometry(shape,{depth:.35,bevelEnabled:true,bevelThickness:.012,bevelSize:.010,bevelSegments:3,steps:1});
  // Shape axes are x/z; depth runs toward the back of the mailbox.
  b.add(g,'paint',[x,y+.175,.78],[Math.PI/2,0,0],[1,1,1],action);
  b.box([.28,.022,.037],[x,y-.192,.792],'black',.007,[0,0,0],action);
  b.box([.31,.016,.025],[x,y-.207,.772],'brass',.005,[0,0,0],action);
  b.box([.024,.03,.18],[x+.28,y,.96],'brass',.004,[0,0,0],action);
  b.box([.025,.13,.09],[x+.29,y-.048,1.065],'roofLight',.005,[0,0,0],action);
  blob(b,[x,y-.203,.70],[.012,.007,.012],'iron',action);
}

export function bench(b, x, y, growth='') {
  const action=growth?'grow:'+growth:'';
  for(const dx of[-.36,.36])for(const dy of[-.10,.10])beam(b,[x+dx,y+dy,-.15],[x+dx,y+dy,.15],.052,.06,'woodDark',action,growth);
  for(let j=0;j<3;j++)b.box([.96,.087,.055],[x,y-.10+j*.10,.17],'woodLight',.009,[0,0,0],action,growth,.96+j*.025);
  for(const dx of[-.36,.36])b.box([.05,.05,.37],[x+dx,y+.13,.26],'woodDark',.007,[0,0,0],action,growth);
  for(let j=0;j<2;j++)b.box([.96,.045,.082],[x,y+.137,.35+j*.095],'wood',.008,[0,0,0],action,growth);
}
function dock(b) {
  const x=5.70,y=-2.16;
  b.slab(ellipse(x,y,1.10,.70),-.38,-.25,'woodDark',.018);
  for(let i=0;i<11;i++){
    const lo=-1.065+i*.195,hi=Math.min(1.07,lo+.187),xs=[lo,(lo+hi)/2,hi];
    const p=xs.map(u=>[x+u,y-.67*Math.sqrt(Math.max(0,1-u*u/(1.08*1.08)))]);
    p.push(...xs.toReversed().map(u=>[x+u,y+.67*Math.sqrt(Math.max(0,1-u*u/(1.08*1.08)))]));
    b.slab(p,-.25,-.105,'wood',.007,'','',.91+i%4*.035);
    for(const yy of[-.27,.25])blob(b,[x+(lo+hi)/2,y+yy,-.10],[.008,.008,.003],'iron');
  }
  const posts=[];
  for(let k=0;k<5;k++){
    const a=Math.PI+k*Math.PI/4,px=x+1.02*Math.cos(a),py=y+.63*Math.sin(a);
    b.box([.095,.095,.80],[px,py,-.02],'woodDark',.012);
    b.cylinder(.063,.033,[px,py,.382],'endgrain');
    posts.push([px,py,.345]);
    if(k<4)b.box([.106,.106,.035],[px,py,-.30],'iron',.005);
  }
  for(let i=1;i<posts.length;i++){
    const a=posts[i-1],c=posts[i],mid=V(a).add(V(c)).multiplyScalar(.5);mid.z-=.12;
    b.limb([a,mid.toArray(),c],.014,.014,'rope','','',28);
    for(const p of[a,c])b.add(new THREE.TorusGeometry(.057,.010,5,24),'rope',[p[0],p[1],p[2]],[Math.PI/2,0,0]);
  }
  lantern(b,[6.44,-2.25,.44]);
}

function tree(b,R) {
  const p=(x,y,z)=>[TREE[0]+x,TREE[1]+y,z];
  b.limb([p(0,0,-.17),p(.10,-.035,.46),p(-.01,.015,1.05),p(.13,.10,1.69),p(.04,.11,2.20)],.19,.025,'bark','','',38);
  const tips=[[-.71,-.12,1.45],[.61,.12,1.77],[-.23,.37,1.98],[.03,-.32,1.77]];
  tips.forEach((t,i)=>{
    const start=p(.02,.02,.78+i*.19),mid=p(t[0]*.5,t[1]*.45,t[2]-.30),end=p(...t);
    b.limb([start,mid,end],.082-i*.009,.018,'bark','','',22);
    for(let j=0;j<3;j++){
      const a=j*2.1+i,d=.22+j*.035;
      b.limb([mid,end,p(t[0]+Math.cos(a)*d,t[1]+Math.sin(a)*d,t[2]+.20)],.024,.006,'bark','','',12);
    }
  });
  for(let k=0;k<6;k++){
    const a=k/6*Math.PI*2+.2,len=.30+R()*.15;
    b.limb([p(0,0,.15),p(Math.cos(a)*len*.55,Math.sin(a)*len*.55,-.08),p(Math.cos(a)*len,Math.sin(a)*len,-.16)],.076,.012,'bark','','',12);
  }
  const leaf=leafGeometry(.21,.125,.022);
  for(let c=0;c<CROWNS.length;c++){
    const [cx,cy,cz,rx,ry,rz]=CROWNS[c];
    for(let i=0;i<185;i++){
      const az=R()*Math.PI*2,nz=R()*2-1,radius=.38+Math.pow(R(),.35)*.64,rr=Math.sqrt(1-nz*nz);
      const x=cx+Math.cos(az)*rr*rx*radius,y=cy+Math.sin(az)*rr*ry*radius,z=cz+nz*rz*radius;
      const mat=nz>.25&&R()>.3?'leafLight':nz<-.25?'leafDark':'leaf';
      const scale=.83+R()*.43;
      b.add(leaf,mat,p(x,y,z),[(R()-.5)*1.2,(R()-.5)*.9,az+R()*.8],[scale,scale,scale],'','',.94+R()*.10);
    }
  }
  leaf.dispose();
  for(let i=0;i<9;i++){const a=R()*Math.PI*2,r=.22+R()*.42;b.rock(p(Math.cos(a)*r,Math.sin(a)*r,-.10),[.13,.10,.09],i+21,'stone');}
}

export function plant(b,x,y,size,R,flowers=false,growth='') {
  const action=growth?'grow:'+growth:'',leaf=leafGeometry(.27*size,.105*size,.045*size);
  const count=7+Math.floor(R()*6);
  for(let i=0;i<count;i++){
    const a=R()*Math.PI*2,r=.07*size+R()*.13*size,h=.08*size+R()*.13*size;
    const at=[x+Math.cos(a)*r,y+Math.sin(a)*r,-.15+h];
    b.limb([[x,y,-.15],at],.004*size,.002*size,'leafDark',action,growth,4);
    b.add(leaf,i%3?'leaf':'leafLight',at,[0,-.45+R()*.8,a],[1,1,1],action,growth);
  }
  leaf.dispose();
  if(flowers)for(let k=0;k<3;k++){
    const fx=x+(R()-.5)*.2*size,fy=y+(R()-.5)*.15*size,h=.20*size+R()*.14*size;
    b.limb([[fx,fy,-.15],[fx+.018,fy,-.15+h]],.004,.002,'leafDark',action,growth,5);
    for(let j=0;j<5;j++){
      const a=j/5*Math.PI*2;
      blob(b,[fx+.018+Math.cos(a)*.024*size,fy+Math.sin(a)*.024*size,h-.15],[.025*size,.015*size,.009*size],k%2?'flower':'flowerCream',action,growth);
    }
    blob(b,[fx+.018,fy,h-.145],[.013*size,.013*size,.008*size],'mustard',action,growth);
  }
}

export function fern(b,x,y,size,R) {
  const leaflet=leafGeometry(.16,.058,.014);
  for(let frond=0;frond<6;frond++){
    const az=frond/6*Math.PI*2+R()*.36,length=(.32+R()*.16)*size,height=(.28+R()*.14)*size;
    const point=t=>[x+Math.cos(az)*length*t,y+Math.sin(az)*length*t,-.15+Math.sin(t*Math.PI*.65)*height];
    b.limb(Array.from({length:7},(_,i)=>point(i/6)),.005*size,.0015*size,'leafDark','','',12);
    for(let j=1;j<9;j++)for(const s of[-1,1]){
      const t=j/10,angle=az+s*(.95-t*.25),scale=(1-t*.73)*size,p=point(t);
      p[0]+=Math.cos(angle)*.055*scale;p[1]+=Math.sin(angle)*.055*scale;
      b.add(leaflet,j%3?'leaf':'leafLight',p,[0,-.22,angle],[scale,scale,scale]);
    }
  }
  leaflet.dispose();
}

function planting(b,R) {
  b.revolve([[0,0],[.126,0],[.155,.025],[.197,.265],[.218,.274],[.218,.309],[.199,.32],[.18,.298],[.166,.06],[0,.06]],[.58,1.78,0],'terracotta',48);
  b.cylinder(.175,.012,[.58,1.78,.285],'soil');
  const leaf=leafGeometry(.30,.16,.035);
  for(let i=0;i<13;i++){
    const a=i*2.4,at=[.58+Math.cos(a)*.12,1.78+Math.sin(a)*.12,.44+R()*.19];
    b.limb([[.58,1.78,.29],at],.006,.003,'leafDark','','',6);
    b.add(leaf,i%3?'leaf':'leafLight',at,[0,(R()-.5)*.7,a],[1,1,1]);
  }leaf.dispose();
  for(const [x,y,size,flower]of[[-.62,.34,.9,1],[-.40,-.61,.8,0],[.21,-1.60,.8,1],[3.35,-1.96,.66,0],[4.38,-2.09,.7,1],[7.35,-.43,1,0],[7.23,2.72,1.1,1],[5.45,1.80,.95,0],[6.08,3.44,.9,0],[4.95,3.63,.75,0]])plant(b,x,y,size,R,flower);
  for(const [x,y,size]of[[-.67,-.18,.92],[5.35,2.25,.9],[6.35,3.25,1.05],[7.48,2.02,.82]])fern(b,x,y,size,R);
  for(const [x,y,size]of[[-.61,-.40,.75],[7.48,2.30,.95],[6.38,3.44,.9]])plant(b,x,y,size,R,true);
  const grass=new THREE.BufferGeometry();
  grass.setAttribute('position',new THREE.Float32BufferAttribute([-.010,0,0,.010,0,0,.012,0,.07,-.003,0,.135,-.005,0,.07],3));
  grass.setAttribute('uv',new THREE.Float32BufferAttribute([0,0,1,0,1,.5,.5,1,0,.5],2));grass.setIndex([0,1,4,1,2,4,2,3,4]);grass.computeVertexNormals();
  for(const [x,y]of[[-.42,-1.10],[.0,-1.50],[2.98,-2.0],[4.0,-2.05],[7.42,.52],[7.42,2.1]]){
    for(let i=0;i<25;i++){
      const a=R()*Math.PI*2,r=R()*.22;
      b.add(grass,i%4?'leafDark':'leaf',[x+Math.cos(a)*r,y+Math.sin(a)*r,-.15],[(R()-.5)*.7,(R()-.5)*.7,a],[1,1,.6+R()*.65],'','',.85+R()*.20);
    }
  }grass.dispose();
}

function rest(b) {
  b.slab(ellipse(6.85,1.45,.91,.84),-.159,-.139,'sand',.006);
  for(let i=0;i<3;i++){const a=i/3*Math.PI*2;beam(b,[6.85+Math.cos(a)*.22,1.45+Math.sin(a)*.22,-.14],[6.85+Math.cos(a)*.17,1.45+Math.sin(a)*.17,.28],.042,.042,'woodDark');}
  b.cylinder(.40,.056,[6.85,1.45,.26],'woodLight');
  b.add(new THREE.TorusGeometry(.387,.007,6,64),'wood',[6.85,1.45,.315]);
  for(const x of[6.16,7.38]){
    b.revolve([[0,0],[.174,0],[.188,.018],[.183,.20],[.222,.206],[.225,.236],[.21,.25],[0,.25]],[x,1.1,-.15],'wood',32);
    b.cylinder(.210,.005,[x,1.1,.10],'endgrain');
  }
  b.revolve([[0,0],[.036,0],[.047,.015],[.044,.08],[.025,.105],[.027,.12],[.018,.123]],[6.85,1.45,.316],'ceramic',32);
  b.limb([[6.85,1.45,.40],[6.86,1.45,.55]],.003,.002,'leaf');
  for(let i=0;i<5;i++){const a=i/5*Math.PI*2;blob(b,[6.86+Math.cos(a)*.016,1.45+Math.sin(a)*.016,.55],[.018,.012,.007],'flower');}
}

export function lantern(b,at,growth='') {
  const action=growth?'grow:'+growth:'',[x,y,z]=at;
  b.box([.17,.14,.025],[x,y,z],'iron',.004,[0,0,0],action,growth);
  b.box([.112,.09,.16],[x,y,z+.09],'lamp',.008,[0,0,0],action,growth);
  for(const dx of[-.065,.065])for(const dy of[-.05,.05])b.box([.012,.012,.18],[x+dx,y+dy,z+.10],'iron',.003,[0,0,0],action,growth);
  b.box([.16,.13,.027],[x,y,z+.20],'iron',.004,[0,0,0],action,growth);
  b.add(new THREE.TorusGeometry(.031,.006,6,24),'iron',[x,y,z+.244],[Math.PI/2,0,0],[1,1,1],action,growth);
}

function flowerBox(b,x,y,heightAt,R) {
  const feet=[[-.255,-.105],[-.255,.105],[.255,-.105],[.255,.105]];
  const bases=feet.map(([dx,dy])=>heightAt(x+dx,y+dy));
  const z=Math.max(...bases)+.045;
  feet.forEach(([dx,dy],i)=>beam(b,[x+dx,y+dy,bases[i]-.018],[x+dx,y+dy,z+.065],.044,.045,'woodDark'));
  b.box([.64,.28,.038],[x,y,z+.02],'woodDark',.007);
  for(const side of[-1,1]){
    for(let row=0;row<3;row++)b.box([.66,.030,.068],[x,y+side*.145,z+.068+row*.071],'wood',.008);
    b.box([.030,.29,.232],[x+side*.318,y,z+.135],'wood',.009);
    b.box([.704,.043,.038],[x,y+side*.155,z+.258],'woodLight',.009);
    b.box([.045,.29,.038],[x+side*.332,y,z+.258],'woodLight',.008);
    for(const dx of[-.271,.271])blob(b,[x+dx,y+side*.162,z+.169],[.007,.004,.007],'iron');
  }
  const soil=z+.220;
  b.box([.600,.251,.025],[x,y,soil-.012],'soil',.009);
  const leaf=leafGeometry(.15,.065,.023);
  for(let stem=0;stem<5;stem++){
    const px=x-.24+stem*.12,py=y+(R()-.5)*.095,top=soil+.13+R()*.10;
    b.limb([[px,py,soil],[px+.018,py+.01,(soil+top)/2],[px+.013,py,top]],.0035,.002,'leafDark','','',8);
    for(const s of[-1,1]){
      const angle=s*.95+stem*.7;
      b.add(leaf,stem%2?'leaf':'leafLight',[px+Math.cos(angle)*.045,py+Math.sin(angle)*.045,soil+.075],[0,-.48,angle]);
    }
    for(let k=0;k<5;k++){
      const angle=k/5*Math.PI*2;
      blob(b,[px+.013+Math.cos(angle)*.024,py+Math.sin(angle)*.024,top],[.022,.015,.010],stem%3?'flowerCream':'flower');
    }
    blob(b,[px+.013,py,top+.007],[.011,.011,.008],'mustard');
  }
  leaf.dispose();
}

function lowFence(b,heightAt) {
  const posts=[[7.68,1.00],[7.68,1.475],[7.68,1.95]],bases=posts.map(([x,y])=>heightAt(x,y));
  posts.forEach(([x,y],i)=>{
    const z=bases[i];
    b.cylinder(.064,.035,[x,y,z-.014],'limestone');
    b.box([.060,.060,.39],[x,y,z+.197],'wood',.011);
    b.box([.082,.082,.027],[x,y,z+.402],'woodLight',.010);
  });
  for(let i=1;i<posts.length;i++)for(const h of[.13,.28]){
    const a=[...posts[i-1],bases[i-1]+h],c=[...posts[i],bases[i]+h];
    beam(b,a,c,.040,.047,'woodLight');
  }
}

function restGarden(b,heightAt) {
  // A separate seed keeps new prop edits from reshuffling the approved island planting.
  flowerBox(b,7.22,.10,heightAt,random(6141114));
  lowFence(b,heightAt);
  const x=7.10,y=.67,z=heightAt(x,y);
  b.cylinder(.095,.047,[x,y,z-.018],'limestone');
  b.box([.064,.064,1.015],[x,y,z+.52],'wood',.012);
  b.box([.084,.084,.035],[x,y,z+1.037],'woodLight',.010);
  beam(b,[x+.02,y,z+.98],[x-.17,y,z+.98],.045,.045,'woodDark');
  beam(b,[x,y,z+.79],[x-.14,y,z+.965],.022,.025,'woodDark');
  lantern(b,[x-.14,y,z+.736]);
  return [x-.14,y,z+.826];
}

function growth(b,R) {
  b.box([.055,.055,.85],[.30,.10,.265],'woodDark',.008,[0,0,0],'grow:lantern','lantern');
  b.box([.28,.045,.045],[.42,.10,.68],'woodDark',.005,[0,0,0],'grow:lantern','lantern');
  lantern(b,[.52,.1,.42],'lantern');
  bench(b,4.25,-.85,'bench');
  const bird='birdhouse';
  b.box([.045,.045,.73],[.8,-.97,.205],'woodDark',.006,[0,0,0],'grow:'+bird,bird);
  b.box([.22,.19,.22],[.8,-.97,.65],'greenPaint',.012,[0,0,0],'grow:'+bird,bird);
  for(const s of[-1,1])b.box([.15,.24,.032],[.8+s*.063,-.97,.793],'roof',.006,[0,s*.48,0],'grow:'+bird,bird);
  blob(b,[.80,-1.073,.68],[.034,.003,.034],'black','grow:'+bird,bird);
  b.box([.025,.09,.018],[.80,-1.10,.59],'woodLight',.003,[0,0,0],'grow:'+bird,bird);
  const swing='swing';
  for(const dx of[-.42,.42])for(const dy of[-.13,.13])beam(b,[2.85+dx,-.62+dy,-.16],[2.85+dx,-.62,.82],.048,.048,'woodDark','grow:'+swing,swing);
  beam(b,[2.36,-.62,.83],[3.34,-.62,.83],.075,.075,'wood','grow:'+swing,swing);
  for(const x of[2.70,3.00])b.limb([[x,-.62,.82],[x,-.62,.19]],.009,.009,'rope','grow:'+swing,swing,10);
  b.box([.43,.20,.045],[2.85,-.62,.18],'woodLight',.008,[0,0,0],'grow:'+swing,swing);
  const cat='cat';
  blob(b,[3.7,.75,.40],[.115,.095,.13],'mustard','grow:'+cat,cat);
  blob(b,[3.7,.725,.565],[.098,.09,.095],'mustard','grow:'+cat,cat);
  for(const s of[-1,1]){
    b.add(new THREE.ConeGeometry(.036,.085,12),'mustard',[3.7+s*.064,.727,.653],[Math.PI/2,0,s*.20],[1,1,1],'grow:'+cat,cat);
    blob(b,[3.7+s*.035,.642,.568],[.010,.006,.014],'black','grow:'+cat,cat);
  }
  b.limb([[3.77,.81,.35],[3.84,.87,.38],[3.86,.86,.45]],.027,.013,'mustard','grow:'+cat,cat,14);
  for(let i=0;i<9;i++){
    const c=CROWNS[i%3],a=-1.1+(i%3-1)*.48;
    blob(b,[TREE[0]+c[0]+Math.cos(a)*c[3]*.90,TREE[1]+c[1]+Math.sin(a)*c[4]*.90,c[2]-.13],[.060,.059,.064],'terracotta','grow:fruit','fruit');
  }
  const fire='campfire';
  for(let i=0;i<8;i++){const a=i/8*Math.PI*2;b.rock([5.72+Math.cos(a)*.25,.02+Math.sin(a)*.22,-.105],[.075,.065,.07],i+91,'stone',fire);}
  for(const a of[-.6,.8])beam(b,[5.72-Math.cos(a)*.17,.02-Math.sin(a)*.17,-.10],[5.72+Math.cos(a)*.17,.02+Math.sin(a)*.17,-.02],.065,.06,'bark','grow:'+fire,fire);
  blob(b,[5.72,.02,.06],[.065,.065,.13],'lamp','grow:'+fire,fire);
  for(let i=0;i<3;i++){
    const x=.1+i*.1,y=-1.03+i*.04,z=-.16;
    b.cylinder(.018,.10,[x,y,z],'creamFabric','grow:mushroom','mushroom');
    b.revolve([[0,0],[.055,0],[.068,.01],[.055,.045],[.020,.063],[0,.065]],[x,y,z+.09],'terracotta',24,'grow:mushroom','mushroom');
  }
}

export async function createIsland({clay=false}={}) {
  const materials=await createMaterials(clay),b=new Builder(materials),R=random(291114);
  const surface=terrain(b,R);
  paving(b,R);building(b,R);furniture(b,R);shelf(b,R);mailbox(b);dock(b);tree(b,R);planting(b,R);rest(b);growth(b,R);
  const root=b.finish(),gardenBuilder=new Builder(materials),bulb=restGarden(gardenBuilder,surface.heightAt);
  surface.dispose();
  const garden=gardenBuilder.finish();garden.name='Rest garden additions';garden.userData.room_collection='rest-garden';
  const marker=new THREE.Object3D();marker.name='Rest garden lamp';marker.position.fromArray(bulb);
  marker.userData.room_night_light={color:'#FFCE8A',power:.8,distance:2.1};garden.add(marker);root.add(garden);
  root.userData.sourceObjects=b.count+gardenBuilder.count;
  return {root,materials,growthAnchors:{fruit:[5.72,2.4,1.8]}};
}
