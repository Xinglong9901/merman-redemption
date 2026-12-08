import { afterEach, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { CampaignScene } from './CampaignScene';
import { FountainEffects } from './FountainEffects';
import { normalizeGraph } from '../campaign/runtime';
import type { LevelDefinitionV2 } from '../campaign/types';
import exhibit from '../../public/assets/campaign/level4.json';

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
  const texture=new THREE.Texture(),dispose=vi.spyOn(texture,'dispose');
  vi.spyOn(THREE.TextureLoader.prototype,'loadAsync').mockResolvedValue(texture);
  vi.stubGlobal('fetch',vi.fn().mockResolvedValue(new Response(null,{status:503})));
  await expect(FountainEffects.load(1,2)).rejects.toThrow('无法加载泉眼粒子配置');
  expect(dispose).toHaveBeenCalledTimes(1);
});
