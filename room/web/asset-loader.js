// Only public model/animation bytes go here; room and account responses never enter this cache.
export async function loadCharacterAssets(onProgress = () => {}, scene = 'island') {
  const response = await fetch('/asset-manifest.json', {cache:'no-store'});
  if (!response.ok) throw new Error(`资源版本读取失败（${response.status}）`);
  const full = await response.json(), keys = ['model','poses'];
  // Older manifests only describe the island at the top level.
  const manifest = full.scenes?.[scene] ?? (scene === 'island' ? full : null);
  if (!manifest) throw new Error('没有这个场景的资源');
  const total = keys.reduce((sum,key) => sum + manifest[key].bytes, 0), loaded = {model:0,poses:0};
  const controller = new AbortController();
  const report = () => { if(!controller.signal.aborted)onProgress({loaded:loaded.model+loaded.poses,total}); };
  let cache;
  try { cache = await globalThis.caches?.open('nalu-3d-v1'); } catch { /* Private browsing or storage policy: download normally. */ }
  report();
  const read = async key => {
    const asset = manifest[key];let cached;
    try { cached = await cache?.match(asset.url); } catch { /* Cache reads are optional. */ }
    if (cached) { const bytes=await cached.arrayBuffer();loaded[key]=bytes.byteLength;report();return bytes; }
    const res = await fetch(asset.url,{signal:controller.signal});
    if (!res.ok) throw new Error(`资源下载失败（${res.status}）`);
    const reader = res.body.getReader(), chunks=[];let length=0;
    while (true) {
      const {done,value}=await reader.read();if(done)break;
      chunks.push(value);length+=value.length;loaded[key]=length;report();
    }
    if (length !== asset.bytes) throw new Error('资源下载不完整，请重试');
    const bytes=new Uint8Array(length);let offset=0;
    for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
    if (cache) {
      try {
        await cache.put(asset.url,new Response(bytes,{headers:{'content-type':res.headers.get('content-type')||'application/octet-stream'}}));
        const pathname=new URL(asset.url,location.href).pathname;
        for(const old of await cache.keys())if(new URL(old.url).pathname===pathname&&old.url!==new URL(asset.url,location.href).href)await cache.delete(old);
      } catch { /* Quota/eviction must not prevent displaying downloaded resources. */ }
    }
    return bytes.buffer;
  };
  const [model,poses]=await Promise.all(keys.map(read)).catch(error=>{controller.abort();throw error;});
  return {model,poses:JSON.parse(new TextDecoder().decode(poses))};
}

export function assetProgressText({loaded,total}) {
  return loaded < total ? `正在下载 3D 资源 ${Math.floor(loaded/total*100)}%` : '正在准备 3D 画面…';
}
