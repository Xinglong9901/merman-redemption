import { afterEach, expect, it, vi } from 'vitest';
import { readChapterAsset } from './chapterAsset';

afterEach(()=>{vi.unstubAllGlobals();vi.useRealTimers();});

it('retries a stalled first request with a fresh cache read',async()=>{
  vi.useFakeTimers();
  const fetchAsset=vi.fn<typeof fetch>()
    .mockImplementationOnce((_url,init)=>new Promise((_,reject)=>{
      init!.signal!.addEventListener('abort',()=>reject(init!.signal!.reason),{once:true});
    }))
    .mockResolvedValueOnce(Response.json({chapter:5}));
  vi.stubGlobal('fetch',fetchAsset);
  const data=readChapterAsset('level5.json','json',new AbortController());
  await vi.advanceTimersByTimeAsync(12_001);
  await expect(data).resolves.toEqual({chapter:5});
  expect(fetchAsset.mock.calls.map(([,init])=>init?.cache)).toEqual(['default','reload']);
  expect(vi.getTimerCount()).toBe(0);
});

it('cancels a stalled response body and restarts the byte count for its retry',async()=>{
  vi.useFakeTimers();
  const cancel=vi.fn(),progress=vi.fn();
  const body=new ReadableStream({start(controller){controller.enqueue(Uint8Array.of(9));},cancel});
  const fetchAsset=vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(body)).mockResolvedValueOnce(new Response(Uint8Array.of(1,2)));
  vi.stubGlobal('fetch',fetchAsset);
  const bytes=readChapterAsset('level5.glb','arrayBuffer',{signal:new AbortController().signal,onProgress:progress});
  await vi.advanceTimersByTimeAsync(12_001);
  expect(new Uint8Array(await bytes)).toEqual(Uint8Array.of(1,2));
  expect(cancel).toHaveBeenCalledOnce();
  expect(progress.mock.calls.flat()).toEqual([0,1,0,2]);
});

it('keeps an active slow download across multiple timeout intervals without relying on Content-Length',async()=>{
  vi.useFakeTimers();
  let source!:ReadableStreamDefaultController<Uint8Array>;
  const body=new ReadableStream<Uint8Array>({start(controller){source=controller;}});
  const fetchAsset=vi.fn().mockResolvedValue(new Response(body,{headers:{'Content-Length':'1'}}));
  vi.stubGlobal('fetch',fetchAsset);
  const progress=vi.fn(),bytes=readChapterAsset('level.glb','arrayBuffer',{signal:new AbortController().signal,onProgress:progress});
  for(const value of [1,2,3]){
    await vi.advanceTimersByTimeAsync(9_000);
    source.enqueue(Uint8Array.of(value));
    await vi.advanceTimersByTimeAsync(0);
  }
  source.close();
  expect(new Uint8Array(await bytes)).toEqual(Uint8Array.of(1,2,3));
  expect(progress.mock.calls.flat()).toEqual([0,1,2,3]);
  expect(fetchAsset).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it('retries network failure and 5xx once, and stops on 4xx or invalid JSON',async()=>{
  const fetchAsset=vi.fn<typeof fetch>()
    .mockRejectedValueOnce(new TypeError('network'))
    .mockResolvedValueOnce(new Response(null,{status:503}))
    .mockResolvedValueOnce(new Response(null,{status:503}))
    .mockResolvedValueOnce(Response.json(5))
    .mockResolvedValueOnce(new Response(null,{status:404}))
    .mockResolvedValueOnce(new Response('invalid'));
  vi.stubGlobal('fetch',fetchAsset);
  const read=()=>readChapterAsset('level5.json','json',new AbortController());
  await expect(read()).rejects.toThrow('503');
  await expect(read()).resolves.toBe(5);
  await expect(read()).rejects.toThrow('404');
  await expect(read()).rejects.toThrow(SyntaxError);
  expect(fetchAsset.mock.calls.map(([,init])=>init?.cache)).toEqual(['default','reload','default','reload','default','default']);
});

it('cancels a parent-aborted transfer without retrying',async()=>{
  const parent=new AbortController(),progress=vi.fn();
  vi.stubGlobal('fetch',vi.fn().mockResolvedValue(new Response(new ReadableStream({
    start(controller){controller.enqueue(Uint8Array.of(1));},
  }))));
  const bytes=readChapterAsset('level.glb','arrayBuffer',{signal:parent.signal,onProgress:progress});
  await vi.waitFor(()=>expect(progress).toHaveBeenCalledWith(1));
  parent.abort();
  await expect(bytes).rejects.toMatchObject({name:'AbortError'});
  await expect(readChapterAsset('empty','json',parent)).rejects.toMatchObject({name:'AbortError'});
  expect(fetch).toHaveBeenCalledOnce();
});
