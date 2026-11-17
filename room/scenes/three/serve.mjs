import http from 'node:http';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {resolve,sep,extname} from 'node:path';

const root=fileURLToPath(new URL('../../..',import.meta.url));
const source=fileURLToPath(new URL('.',import.meta.url));
const baseline=process.env.NALU_BASELINE??resolve(root,'room/web/live');
const output=resolve(root,process.env.NALU_ART_OUTPUT??'docs/design/nalu-three-2026-11-14');
await mkdir(output,{recursive:true});
const mime={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.jpg':'image/jpeg','.json':'application/json','.glb':'model/gltf-binary'};
function under(base,path){const p=resolve(base,path);return p.startsWith(resolve(base)+sep)?p:null;}
const server=http.createServer(async(req,res)=>{
  try{
    const path=new URL(req.url,'http://localhost').pathname;
    if(req.method==='POST'&&path==='/export/environment.glb'){
      const chunks=[];let total=0;
      for await(const c of req){total+=c.length;if(total>70e6)throw new Error('GLB too large');chunks.push(c);}
      await writeFile(resolve(output,'environment.glb'),Buffer.concat(chunks));res.end('saved');return;
    }
    let file;
    if(path==='/')file=resolve(source,'study.html');
    else if(path==='/app/island-lighting.js')file=resolve(root,'room/web/island-lighting.js');
    else if(path.startsWith('/sources/'))file=under(source,decodeURIComponent(path.slice(9)));
    else if(path.startsWith('/vendor/addons/'))file=under(resolve(root,'node_modules/three/examples/jsm'),path.slice(15));
    else if(path.startsWith('/vendor/'))file=under(resolve(root,'node_modules/three/build'),path.slice(8));
    else if(path==='/original/island.glb')file=resolve(baseline,'island.glb');
    else if(path==='/original/poses.json')file=resolve(baseline,'poses.json');
    if(!file){res.writeHead(404);res.end();return;}
    let bytes=await readFile(file);
    if(path.startsWith('/vendor/addons/'))bytes=Buffer.from(bytes.toString().replaceAll("from 'three'","from '/vendor/three.module.js'"));
    res.writeHead(200,{'content-type':mime[extname(file)]??'application/octet-stream','cache-control':'no-store'});res.end(bytes);
  }catch(error){res.writeHead(500);res.end(String(error));}
});
server.listen(0,'127.0.0.1',()=>console.log(JSON.stringify({url:'http://127.0.0.1:'+server.address().port})));
