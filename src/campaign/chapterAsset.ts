interface ReadOptions {
  signal:AbortSignal;
  onProgress?:(receivedBytes:number)=>void;
}

const stallMs=12_000;

async function download(url:string,{signal,onProgress}:ReadOptions):Promise<ArrayBuffer>{
  for(let attempt=1;;attempt++){
    signal.throwIfAborted();
    const controller=new AbortController();
    const cancel=()=>controller.abort(signal.reason);
    signal.addEventListener('abort',cancel,{once:true});
    let lastProgress=performance.now(),retryable=true;
    let timer:ReturnType<typeof setTimeout>;
    const checkProgress=()=>{
      const remaining=stallMs-(performance.now()-lastProgress);
      if(remaining>0)timer=setTimeout(checkProgress,remaining);
      else controller.abort(new Error(`资源连续 12 秒未收到数据：${url}`));
    };
    timer=setTimeout(checkProgress,stallMs);
    try{
      onProgress?.(0);
      const response=await fetch(url,{signal:controller.signal,cache:attempt===1?'default':'reload'});
      if(!response.ok){
        retryable=response.status>=500;
        throw Error(`资源读取失败（HTTP ${response.status}）：${url}`);
      }
      controller.signal.throwIfAborted();
      if(!response.body)return new ArrayBuffer(0);
      const reader=response.body.getReader(),chunks:Uint8Array[]=[];
      const cancelReader=()=>{void reader.cancel(controller.signal.reason).catch(()=>{});};
      controller.signal.addEventListener('abort',cancelReader,{once:true});
      let size=0;
      try{
        while(true){
          const {done,value}=await reader.read();
          controller.signal.throwIfAborted();
          if(done)break;
          if(!value.length)continue;
          chunks.push(value);size+=value.length;lastProgress=performance.now();onProgress?.(size);
        }
      }finally{controller.signal.removeEventListener('abort',cancelReader);reader.releaseLock();}
      const first=chunks[0];
      if(chunks.length===1&&first.buffer instanceof ArrayBuffer&&first.byteOffset===0&&first.byteLength===first.buffer.byteLength)return first.buffer;
      // Content-Length may describe gzip bytes. Allocate once using the decoded size.
      const bytes=new Uint8Array(size);
      let offset=0;
      for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
      return bytes.buffer;
    }catch(error){
      signal.throwIfAborted();
      const cause=controller.signal.aborted?controller.signal.reason:error;
      controller.abort();
      if(!retryable||attempt===2)throw cause;
    }finally{
      clearTimeout(timer);
      signal.removeEventListener('abort',cancel);
    }
  }
}

export function readChapterAsset<T>(url:string,format:'json',options:ReadOptions):Promise<T>;
export function readChapterAsset(url:string,format:'arrayBuffer',options:ReadOptions):Promise<ArrayBuffer>;
export async function readChapterAsset<T>(url:string,format:'json'|'arrayBuffer',options:ReadOptions):Promise<T|ArrayBuffer>{
  const bytes=await download(url,options);
  return format==='json'?JSON.parse(new TextDecoder().decode(bytes)) as T:bytes;
}
