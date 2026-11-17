import * as THREE from 'three';

const HEAD = [[0,.735],[.26,.738],[.46,.79],[.55,.94],[.562,1.12],[.50,1.36],[.35,1.54],[.17,1.63],[0,1.655]];
const BODY = [[0,.11],[.20,.115],[.32,.17],[.375,.34],[.345,.59],[.25,.765],[0,.805]];
const profile = points => new THREE.SplineCurve(points.map(p=>new THREE.Vector2(...p))).getPoints(80).map(p=>new THREE.Vector2(Math.max(0,p.x),p.y));
const headProfile = profile(HEAD);
const headRadius = z => {
  for(let i=1;i<headProfile.length;i++) {
    const a=headProfile[i-1],b=headProfile[i];
    if(z>=a.y&&z<=b.y)return THREE.MathUtils.lerp(a.x,b.x,(z-a.y)/(b.y-a.y));
  }
  return 0;
};
const facePoint = (x,z,offset=0) => new THREE.Vector3(x,-Math.sqrt(Math.max(0,headRadius(z)**2-x*x))*.79-offset,z);

function surface(points,depth) {
  const g=new THREE.LatheGeometry(profile(points),80);
  g.rotateX(Math.PI/2);g.scale(1,depth,1);g.computeVertexNormals();return g;
}
function sweep(points,radius) {
  const curve=new THREE.CatmullRomCurve3(points.map(p=>new THREE.Vector3(...p)));
  const g=new THREE.TubeGeometry(curve,64,1,16,false),p=g.attributes.position;
  for(let i=0;i<=64;i++) {
    const t=i/64,c=curve.getPointAt(t),r=typeof radius==='function'?radius(t):radius;
    for(let j=0;j<=16;j++) {
      const k=i*17+j,v=new THREE.Vector3().fromBufferAttribute(p,k).sub(c).multiplyScalar(r).add(c);
      p.setXYZ(k,v.x,v.y,v.z);
    }
  }
  p.needsUpdate=true;g.computeVertexNormals();return g;
}
function earGeometry(side,inner=false) {
  const s=new THREE.Shape();
  s.moveTo(-.17,-.025);s.quadraticCurveTo(-.16,.13,-.105,.315);
  s.quadraticCurveTo(-.074,.41,-.024,.365);s.quadraticCurveTo(.10,.24,.175,.015);
  s.quadraticCurveTo(.09,-.035,-.17,-.025);
  const g=new THREE.ExtrudeGeometry(s,{depth:inner?.012:.105,bevelEnabled:true,bevelSegments:5,steps:1,bevelSize:inner?.018:.038,bevelThickness:inner?.012:.035,curveSegments:20});
  g.rotateX(Math.PI/2);g.scale(side*(inner?.59:1),1,inner?.62:1);
  if(side<0){const index=g.index;if(index){for(let i=0;i<index.count;i+=3){const a=index.getX(i);index.setX(i,index.getX(i+2));index.setX(i+2,a);}}else{const attrs=Object.values(g.attributes);for(let i=0;i<g.attributes.position.count;i+=3)for(const attr of attrs)for(let k=0;k<attr.itemSize;k++){const a=attr.array[i*attr.itemSize+k];attr.array[i*attr.itemSize+k]=attr.array[(i+2)*attr.itemSize+k];attr.array[(i+2)*attr.itemSize+k]=a;}}}
  g.computeVertexNormals();return g;
}

/** Z-up, front -Y, feet on Z=0. All visible features are editable mesh geometry. */
export function createCompanion(kind='wave') {
  const cat=kind==='cat';
  const root=new THREE.Group();root.name=cat?'Nalu_Cat':'Nalu_Wave';
  root.userData={room_model:cat?'cat-companion':'wave-companion',nalu_character_version:1};
  const cream=new THREE.MeshStandardMaterial({name:'Porcelain ivory',color:'#EEE6D5',roughness:.62,metalness:0});
  const blue=new THREE.MeshStandardMaterial({name:'Ocean blue',color:'#0867ED',roughness:.55,metalness:0});
  const eye=new THREE.MeshStandardMaterial({name:'Warm charcoal',color:'#302C2B',roughness:.48,metalness:0});
  const peach=new THREE.MeshStandardMaterial({name:'Warm inner ear',color:'#D7B18D',roughness:.78,metalness:0});
  const mesh=(name,g,m,parent=root)=>{
    const obj=new THREE.Mesh(g,m);obj.name=kind+'_'+name;obj.castShadow=true;obj.receiveShadow=true;parent.add(obj);return obj;
  };
  const orb=(name,pos,scale,material,parent=root)=>{
    const o=mesh(name,new THREE.SphereGeometry(1,40,28),material,parent);o.position.set(...pos);o.scale.set(...scale);return o;
  };
  const torso=new THREE.Group();torso.name=kind+'_Torso';root.add(torso);
  mesh('Body',surface(BODY,.78),cream,torso);
  const head=new THREE.Group();head.name=kind+'_Head';root.add(head);
  mesh('HeadShape',surface(HEAD,.79),cream,head);
  const eyes=[];
  for(const side of [-1,1]) {
    const x=side*.188,z=1.17,p=facePoint(x,z,.007),r=headRadius(z);
    const slope=(headRadius(z+.002)-headRadius(z-.002))/.004;
    const normal=new THREE.Vector3(x,p.y/(.79*.79),-r*slope).normalize();
    const o=orb(side<0?'LeftEye':'RightEye',p.toArray(),[.041,.015,.076],eye,head);
    o.quaternion.setFromUnitVectors(new THREE.Vector3(0,-1,0),normal);eyes.push(o);
  }
  const mouth=[];
  for(let i=0;i<=24;i++) {const t=i/24*2-1;mouth.push(facePoint(t*.068,1.035+.033*t*t,.008).toArray());}
  mesh('Smile',sweep(mouth,.0105),eye,head);
  for(const side of [-1,1])orb('SmileEnd'+side,facePoint(side*.068,1.068,.008).toArray(),[.0105,.0105,.0105],eye,head);
  const collar=[];
  for(let i=0;i<64;i++){const a=i/64*Math.PI*2;collar.push([Math.cos(a)*.30,Math.sin(a)*.238,.758+Math.sin(a)*.025]);}
  collar.push(collar[0]);
  mesh('Collar',sweep(collar,.048),blue,torso);
  const arms=[];
  for(const side of [-1,1]) {
    const arm=new THREE.Group();arm.name=kind+(side<0?'_LeftArm':'_RightArm');arm.position.set(side*.278,0,.635);torso.add(arm);
    orb('Arm'+side,[side*.105,-.012,-.151],[.114,.105,.212],cream,arm);
    arms.push({node:arm,side});
  }
  const feet=[];
  for(const side of [-1,1]) {
    const foot=orb('Foot'+side,[side*.17,-.057,.067],[.128,.162,.067],cream,root);
    feet.push({node:foot,side});
  }
  let tail;
  if(cat) {
    for(const side of [-1,1]) {
      const outer=mesh('Ear'+side,earGeometry(side),cream,head);outer.position.set(side*.345,.025,1.435);
      const inner=mesh('InnerEar'+side,earGeometry(side,true),peach,head);inner.position.set(side*.345,-.13,1.505);
    }
    orb('ScarfKnot',[.17,-.258,.738],[.069,.052,.073],blue,torso);
    const fold=orb('ScarfFold',[.208,-.288,.604],[.081,.037,.156],blue,torso);fold.rotation.y=-.22;fold.rotation.x=.13;
    tail=mesh('CurlTail',sweep([[.05,.24,.23],[.19,.35,.21],[.32,.39,.31],[.33,.38,.49],[.23,.365,.56],[.17,.36,.51]],t=>.058*Math.min(1,t*14+.15,(1-t)*12+.2)),cream,torso);
    orb('TailTip',[.17,.36,.51],[.017,.017,.017],cream,torso);
  } else {
    mesh('WaveCrest',sweep([[-.17,.04,1.48],[-.15,.025,1.66],[-.035,.018,1.71],[.13,.005,1.66],[.30,-.007,1.62],[.40,.005,1.65],[.445,.015,1.715]],t=>.15*Math.sin(Math.PI*(t*.91+.06))*(1-.65*t)),cream,head);
    orb('CrestTip',[.445,.015,1.715],[.006,.006,.008],cream,head);
  }
  const pose=(seated=false,time=0,wave=false)=>{
    torso.position.z=seated?-.04:0;
    head.position.z=Math.sin(time*1.6)*.005;
    head.rotation.y=wave?-.035*Math.sin(time*2):0;
    for(const {node,side} of arms) {
      node.position.y=seated?-.05:0;
      node.position.z=seated?.82:.635;
      node.rotation.set(seated?-.95:0,-side*(wave&&side===1?1.15+Math.sin(time*9)*.18:.10),0);
    }
    for(const {node,side} of feet) {node.position.set(side*.17,seated?-.20:-.057,seated?.09:.067);node.rotation.x=seated?-.18:0;}
    if(tail)tail.visible=!seated;
  };
  pose();
  const q=angle=>new THREE.Quaternion().setFromEuler(new THREE.Euler(0,angle,0)).toArray();
  const waveValues=[q(-.10),q(-1.1),q(-1.38),q(-.96),q(-1.38),q(-1.1),q(-.10)].flat();
  const animations=[new THREE.AnimationClip('Idle',2,[new THREE.VectorKeyframeTrack(head.name+'.position',[0,1,2],[0,0,0,0,0,.005,0,0,0])]),
    new THREE.AnimationClip('Wave',1.8,[new THREE.QuaternionKeyframeTrack(arms[1].node.name+'.quaternion',[0,.3,.6,.9,1.2,1.5,1.8],waveValues)])];
  return {root,head,torso,arms,feet,eyes,pose,animations,kind};
}
