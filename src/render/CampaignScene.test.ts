import { afterEach, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { CampaignScene } from './CampaignScene';
import { FountainEffects } from './FountainEffects';
import { initialRuntime, normalizeGraph, reduceRuntime } from '../campaign/runtime';
import type { LevelDefinitionV2 } from '../campaign/types';
import exhibit from '../../public/assets/campaign/level4.json';
import finale from '../../public/assets/campaign/level5.json';
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js';

afterEach(()=>{vi.unstubAllGlobals();vi.restoreAllMocks();});

it('starts supporting assets before a prefetched scene completes and cancels without downloading the scene twice',async()=>{
  const fetchAsset=vi.fn((_url:string,{signal}:{signal:AbortSignal})=>new Promise<Response>((_,reject)=>{
    signal.addEventListener('abort',()=>reject(signal.reason),{once:true});
  }));
  vi.stubGlobal('fetch',fetchAsset);
  // The loading path should make progress without starting a WebGL renderer.
  const scene:CampaignScene=Object.assign(Object.create(CampaignScene.prototype),{
    generation:0,unload:vi.fn(),pointers:new Map(),joints:new THREE.Mesh(),segments:new THREE.Mesh(),
    callbacks:{onStatus:vi.fn()},
  });
  const controller=new AbortController();
  let provideModel!:(bytes:ArrayBuffer)=>void;
  const model=new Promise<ArrayBuffer>(resolve=>{provideModel=resolve;});
  const level=normalizeGraph(exhibit.definition as unknown as LevelDefinitionV2);
  const load=scene.load(level,model,controller.signal);
  const files=fetchAsset.mock.calls.map(([url])=>url.split('/').at(-1));
  expect(files.sort()).toEqual(['cues.json','level4.presentation.json','level4.timelines.json','merman.glb']);
  controller.abort();
  await load;
  provideModel(new ArrayBuffer(0));
  await model;
});

it('releases a particle texture if the parallel catalog request fails',async()=>{
  const dispose=vi.spyOn(THREE.Texture.prototype,'dispose');
  vi.stubGlobal('Image',class {onload?:()=>void;set src(_url:string){queueMicrotask(()=>this.onload?.());}});
  vi.stubGlobal('fetch',vi.fn(async(url:string)=>url.endsWith('.png')?new Response('pixels'):new Response(null,{status:503})));
  await expect(FountainEffects.load(1,2)).rejects.toThrow('无法加载泉眼粒子配置');
  expect(dispose).toHaveBeenCalledTimes(1);
});

it('aborts particle image decoding and revokes its URL',async()=>{
  let imageStarted!:()=>void;
  const started=new Promise<void>(resolve=>{imageStarted=resolve;});
  const release=vi.spyOn(URL,'revokeObjectURL');
  vi.stubGlobal('Image',class {set src(_url:string){imageStarted();}removeAttribute(){}});
  vi.stubGlobal('fetch',vi.fn(async(url:string)=>new Response(url.endsWith('.png')?'pixels':'{}')));
  const controller=new AbortController();
  const load=FountainEffects.load(5,2,controller.signal);
  await started;controller.abort();
  await expect(load).rejects.toMatchObject({name:'AbortError'});
  expect(release).toHaveBeenCalledOnce();
});

it('opens the finale with pending visuals, syncs late particles, and discards a cancelled mirror prompt',async()=>{
  const group=()=>new THREE.Group();
  const parsed=()=>({scene:group(),animations:[]}) as unknown as GLTF;
  let finishMirror!:(model:GLTF)=>void;
  const mirror=new Promise<GLTF>(resolve=>{finishMirror=resolve;});
  vi.spyOn(GLTFLoader.prototype,'parseAsync').mockImplementation(async bytes=>
    new Uint8Array(bytes as ArrayBuffer)[0]===2?mirror:parsed());
  const effect={group:group(),dispose:vi.fn(),pulse:vi.fn(),sync:vi.fn()};
  let finishEffects!:()=>void;
  vi.spyOn(FountainEffects,'load').mockImplementation(()=>new Promise(resolve=>{
    finishEffects=()=>resolve(effect as unknown as FountainEffects);
  }));
  vi.spyOn(console,'warn').mockImplementation(()=>{});
  vi.stubGlobal('fetch',vi.fn(async(url:string)=>{
    if(url.endsWith('dialog-energy.glb'))return new Response(null,{status:503});
    if(url.endsWith('.glb'))return new Response(Uint8Array.of(url.endsWith('dialog-pickup.glb')?2:1));
    return Response.json({cues:[],skinnedPlacements:[],roots:[],clips:[]});
  }));
  const scene:CampaignScene=Object.assign(Object.create(CampaignScene.prototype),{
    generation:0,unload:vi.fn(),pointers:new Map(),joints:new THREE.Mesh(),segments:new THREE.Mesh(),
    callbacks:{onStatus:vi.fn()},scene:group(),world:group(),overlay:group(),baselines:new Map(),time:{value:1},
    configureLighting:vi.fn(),configureCamera:vi.fn(),effects:{configure:vi.fn()},addCharacter:vi.fn(),
    buildProxies:vi.fn(),startAmbientClips:vi.fn(),resize:vi.fn(),
  });
  const level=normalizeGraph(finale.definition as unknown as LevelDefinitionV2);
  const controller=new AbortController();
  await scene.load(level,Promise.resolve(new ArrayBuffer(1)),controller.signal);
  expect(scene['buildProxies']).toHaveBeenCalledOnce();
  expect(scene['dialog']).toBeUndefined();
  const atSource=reduceRuntime(level,initialRuntime(level),{type:'MoveOne',to:'2,1'});
  if(!atSource.ok)throw Error('Unreachable fountain');
  const drawing=reduceRuntime(level,atSource.state,{type:'StartRoute',sourceId:'source-2,1'});
  if(!drawing.ok)throw Error('Unable to start route');
  scene['state']=drawing.state;
  scene.pulseSink('sink-4,4');
  finishEffects();await Promise.resolve();
  expect(effect.sync).toHaveBeenCalledWith([expect.objectContaining({id:'source-2,1'})],1);
  expect(effect.pulse).toHaveBeenCalledWith(expect.objectContaining({id:'sink-4,4'}),1);

  controller.abort();
  const late=parsed(),mesh=new THREE.Mesh(),dispose=vi.spyOn(mesh.geometry,'dispose');
  late.scene.add(mesh);finishMirror(late);
  await vi.waitFor(()=>expect(dispose).toHaveBeenCalledOnce());
  expect(scene['mirrorDialog']).toBeUndefined();
});
