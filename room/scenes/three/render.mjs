import {createRequire} from 'node:module';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
const require=createRequire(import.meta.url);
// NALU_BROWSER_MODULE: a module exporting connect() that returns a Playwright browser; otherwise launch local Chrome via playwright-core.
const connect=process.env.NALU_BROWSER_MODULE?require(process.env.NALU_BROWSER_MODULE).connect:async()=>(await import('playwright-core')).chromium.launch({channel:'chrome'});
const root=fileURLToPath(new URL('../../..',import.meta.url));
const output=resolve(root,process.env.NALU_ART_OUTPUT??'docs/design/nalu-three-2026-11-14');
const browser=await connect();
const context=await browser.newContext({viewport:{width:1600,height:1000},deviceScaleFactor:1});
const page=await context.newPage(),errors=[];
page.on('pageerror',e=>errors.push(e.message));
page.on('console',m=>{if(m.type()==='error')errors.push(m.text());});
async function savePNG(path,options){
  const data=await page.evaluate(options=>study.render(options),options);
  await writeFile(path,Buffer.from(data.split(',')[1],'base64'));
}
try {
  await page.goto(process.argv[2]);
  await page.waitForFunction(()=>document.documentElement.dataset.ready==='true',null,{timeout:60000});
  if(process.argv[3]==='fixed'){
    const out=resolve(output,'fixed');await mkdir(out,{recursive:true});
    const poses=JSON.parse(await readFile(resolve(root,'room/web/live/poses.json'),'utf8'));
    const frames=JSON.parse(await readFile(new URL('./fixed-projections.json',import.meta.url),'utf8'));
    const metadata={};
    for(const view of ['angle','front']){
      const frame=frames[view];
      const calibration=await page.evaluate(async({frame,poses,view})=>{
        const T=await import('/vendor/three.module.js'),az=(view==='front'?0:-26)*Math.PI/180,el=26*Math.PI/180;
        const d=new T.Vector3(-Math.sin(az)*Math.cos(el),-Math.cos(az)*Math.cos(el),Math.sin(el));
        const right=new T.Vector3(0,0,1).cross(d).normalize(),up=d.clone().cross(right).normalize();
        const [width,height]=frame.size,p=new T.Vector3(...poses.board[0]),q=new T.Vector3(...poses.board[1]);
        const ppu=(frame.board[1][0]-frame.board[0][0])/q.clone().sub(p).dot(right);
        const target=new T.Vector3(...poses.framing.target);
        target.addScaledVector(right,p.clone().sub(target).dot(right)-(frame.board[0][0]-width/2)/ppu);
        target.addScaledVector(up,p.clone().sub(target).dot(up)+(frame.board[0][1]-height/2)/ppu);
        const camera={position:target.clone().addScaledVector(d,20).toArray(),target:target.toArray(),left:-width/ppu/2,right:width/ppu/2,top:height/ppu/2,bottom:-height/ppu/2};
        const projected=poses.board.map(p=>{const v=new T.Vector3(...p).sub(target);return[width/2+v.dot(right)*ppu,height/2-v.dot(up)*ppu];});
        const error=Math.max(...projected.flatMap((p,i)=>p.map((x,j)=>Math.abs(x-frame.board[i][j]))));
        const limits={};
        study.root.updateMatrixWorld(true);
        study.root.traverse(o=>{
          const key=o.userData.room_growth;if(!key||!o.isMesh)return;
          const bounds=limits[key]??=[Infinity,-Infinity,Infinity],positions=o.geometry.attributes.position;
          for(let i=0;i<positions.count;i++){
            const p=new T.Vector3().fromBufferAttribute(positions,i).applyMatrix4(o.matrixWorld).sub(target);
            const x=width/2+p.dot(right)*ppu,y=height/2-p.dot(up)*ppu;
            bounds[0]=Math.min(bounds[0],x);bounds[1]=Math.max(bounds[1],x);bounds[2]=Math.min(bounds[2],y);
          }
        });
        const growthTips=Object.fromEntries(Object.entries(limits).map(([key,b])=>[key,[+((b[0]+b[1])/2).toFixed(1),+b[2].toFixed(1)]]));
        return {camera,projected,error,ppu,growthTips};
      },{frame,poses,view});
      if(calibration.error>.2)throw new Error('Sprite projection changed: '+view);
      metadata[view]={...calibration,frame};
      for(const night of [false,true]){
        const mode=night?'night':'day',common={stage:'light',view:'overview',night,actors:false,width:frame.size[0],height:frame.size[1],camera:calibration.camera};
        await savePNG(resolve(out,view+'-'+mode+'-base.png'),{...common,growth:false});
        for(const key of Object.keys(poses.growth))await savePNG(resolve(out,view+'-'+mode+'-'+key+'.png'),{...common,growth:key});
        console.log(JSON.stringify({rendered:view+'-'+mode}));
      }
    }
    await writeFile(resolve(out,'projection.json'),JSON.stringify(metadata,null,2));
  }else{
    let n=0;
    for(const stage of ['whitebox','materials','light'])for(const view of ['overview','table','tree']){
      await page.evaluate(options=>study.render(options),{stage,view,night:false,growth:true,actors:true});
      await page.screenshot({path:resolve(output,String(++n).padStart(2,'0')+'-'+stage+'-'+view+'.png')});
    }
    for(const view of ['overview','tree','dock']){
      await page.evaluate(options=>study.render(options),{stage:'light',view,night:true,growth:true,actors:true});
      await page.screenshot({path:resolve(output,String(++n).padStart(2,'0')+'-night-'+view+'.png')});
    }
    await writeFile(resolve(output,'scene-stats.json'),JSON.stringify(await page.evaluate(()=>study.stats),null,2));
  }
  if(errors.length)throw new Error(errors.join('\n'));
}finally{
  await context.close();await browser.close();
}
