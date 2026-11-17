// Rectangles follow the source scene's deck and props; bounds include the orb's body clearance.
const zones = [[-15.2,6.8,-1.05,1.05],[6.4,9.95,-2.65,2.65],[-29.5,-14.7,-9.6,40.5]];
export const obstacles = [
  [2.98,4.22,-1.7,-.40,.8],[-11.28,-9.92,-1.6,-.30,.9],[-10.3,-9.1,-1.65,-.45,.5],
  [7.03,10.05,-3.1,-1.45,1.4],[7.0,8.83,1.83,3.1,.8],
  [-18.35,-16.83,-5.22,-2.8,1.95],[-18.65,-17.1,-8.62,-6.18,.95],
  [-27.7,-19.35,21.35,33.65,5.5],[-21.7,-18.6,5.8,10.2,2.2],[-22.1,-19.0,10.4,14.8,2.2],[-21.5,-18.4,15,19.4,2.2],
  [-18.15,-15.1,3.85,8.45,1.4],[-18.15,-15.15,19.85,23.45,1.4],[-17.65,-15.55,13.6,15.6,.55],[-17.1,-15.4,24.55,26.65,.55],
  [-19.5,-17.6,31.15,33.5,1.2],[-19.65,-17.35,21.1,24.0,1.5]
];
const within = (x,z,r) => x>=r[0]&&x<=r[1]&&z>=r[2]&&z<=r[3];
export const canWalk = (x,z) => zones.some(r=>within(x,z,r))&&!obstacles.some(r=>within(x,z,r));

export function moveOnGround(position,dx,dz) {
  const steps=Math.max(1,Math.ceil(Math.hypot(dx,dz)/.08));let {x,z}=position;
  for(let n=0;n<steps;n++) {
    if(canWalk(x+dx/steps,z))x+=dx/steps;
    if(canWalk(x,z+dz/steps))z+=dz/steps;
  }
  return {x,z};
}

function clearLine(a,b) {
  const steps=Math.max(1,Math.ceil(Math.hypot(b.x-a.x,b.z-a.z)/.1));
  for(let i=1;i<=steps;i++)if(!canWalk(a.x+(b.x-a.x)*i/steps,a.z+(b.z-a.z)*i/steps))return false;
  return true;
}

export function routeTo(start,target) {
  if(!canWalk(target.x,target.z))return [];
  if(clearLine(start,target))return [target];
  // A small fixed grid connects pier and quay. Segment checks keep diagonals out of water and props.
  const step=.5,key=(x,z)=>`${x},${z}`;
  const near=point=>{
    let best=null,distance=Infinity;
    const x=Math.round(point.x/step),z=Math.round(point.z/step);
    for(let dx=-1;dx<=1;dx++)for(let dz=-1;dz<=1;dz++) {
      const candidate={x:(x+dx)*step,z:(z+dz)*step},d=Math.hypot(candidate.x-point.x,candidate.z-point.z);
      if(d<distance&&canWalk(candidate.x,candidate.z)&&clearLine(point,candidate)){best=candidate;distance=d;}
    }
    return best;
  };
  const from=near(start),to=near(target);if(!from||!to)return [];
  const queue=[from],parents=new Map([[key(from.x,from.z),null]]);let reached=false;
  for(let i=0;i<queue.length;i++) {
    const current=queue[i];
    if(current.x===to.x&&current.z===to.z){reached=true;break;}
    for(const [dx,dz] of [[1,0],[-1,0],[0,1],[0,-1],[1,1],[1,-1],[-1,1],[-1,-1]]) {
      const next={x:current.x+dx*step,z:current.z+dz*step},k=key(next.x,next.z);
      if(!parents.has(k)&&canWalk(next.x,next.z)&&clearLine(current,next)){parents.set(k,current);queue.push(next);}
    }
  }
  if(!reached)return [];
  const path=[target];let current=to;
  while(current){path.push(current);current=parents.get(key(current.x,current.z));}
  path.reverse();const smooth=[];let anchor=start;
  for(let i=0;i<path.length;){let far=i;while(far+1<path.length&&clearLine(anchor,path[far+1]))far++;smooth.push(path[far]);anchor=path[far];i=far+1;}
  return smooth;
}
