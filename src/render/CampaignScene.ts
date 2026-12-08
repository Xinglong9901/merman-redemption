import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { clone as cloneSkeleton } from 'three/addons/utils/SkeletonUtils.js';
import { HDRCubeTextureLoader } from 'three/addons/loaders/HDRCubeTextureLoader.js';
import { derive } from '../core/engine';
import { BOX_HOME, boxAlong, moveBox, type BoxPosition } from '../campaign/forestBox';
import { directedKey } from '../campaign/runtime';
import { readChapterAsset } from '../campaign/chapterAsset';
import type { RuntimeLevel, RuntimeState, Vec3 } from '../campaign/types';
import { LegacyEffects, chapterLighting, legacyColor, waterMaterial, gradientMaterial, restoreStandardMaterial } from './LegacyEffects';
import { batchStaticArt } from './StaticBatches';
import { FountainEffects, type FountainSite } from './FountainEffects';

export const FLOW_COLORS = [0xb9c5d3,0xff0000,0xffeb04,0xef8432,0x0000ff,0xff00ff,0x00ff00,0xffffff];
export const FLOW_SYMBOLS = ['—','R','Y','O','B','P','G','!'];
const SCALE=.04;
const unityPoint=(p:Vec3)=>new THREE.Vector3(p[0]*SCALE,p[1]*SCALE,-p[2]*SCALE);
interface Presentation { cameras:any[]; lights:any[]; renderSettings:any; postprocessing:any[]; dynamicBindings:any[]; skinnedPlacements:any[]; animationRoots:any[]; particleSystems:any[]; }
interface TimelineTrack { pathHash?:number; path?:string; property:string; components:number; times:number[]; values:number[]; binding?:any; }
interface TimelineClip { id:string; name:string; duration:number; loop:boolean; tracks:TimelineTrack[]; }
interface Timelines { roots:{clips:string[];rootTransformPathId:number;unityPath:string;paths:{relativePath:string;pathHash:number;unityTransformPathId:number}[]}[]; clips:TimelineClip[]; }
interface Playback { clip:TimelineClip; root:Timelines['roots'][number]; start:number; loop:boolean; rate:number; }
interface OriginalCue {levelId:string;cueId:string;duration:number;clips:any[];visibility:any[];placements?:any[];character:any;narrative:any[];}
export interface SceneCallbacks { onCell:(id:string)=>void; actionAnchor:HTMLElement; onStatus:(text:string)=>void; onContext:(lost:boolean)=>void; onStats?:(text:string)=>void; }

export class CampaignScene {
  readonly canvas=document.createElement('canvas');
  readonly renderer:THREE.WebGLRenderer;
  readonly camera=new THREE.OrthographicCamera(-12,12,12,-12,.1,500);
  private readonly scene=new THREE.Scene();
  private readonly world=new THREE.Group();
  private readonly overlay=new THREE.Group();
  private readonly lights=new THREE.Group();
  private readonly labels=document.createElement('div');
  private readonly player=new THREE.Group();
  private readonly mirror=new THREE.Group();
  private readonly effects:LegacyEffects;
  private readonly time={value:0};
  private readonly target=new THREE.Vector3(0,1,0);
  private readonly ray=new THREE.Raycaster();
  private readonly pointer=new THREE.Vector2();
  private readonly picks:THREE.Mesh[]=[];
  private readonly transforms=new Map<number,THREE.Object3D>();
  private readonly gameObjects=new Map<number,THREE.Object3D>();
  private readonly renderers=new Map<number,THREE.Object3D>();
  private readonly baselines=new Map<THREE.Object3D,{p:THREE.Vector3;q:THREE.Quaternion;s:THREE.Vector3;visible:boolean}>();
  private readonly materials=new Set<THREE.Material>();
  private readonly playbacks:Playback[]=[];
  private readonly mixerList:THREE.AnimationMixer[]=[];
  private idle:THREE.AnimationAction[]=[];
  private walk:THREE.AnimationAction[]=[];
  private timeline:Timelines={roots:[],clips:[]};
  private cues:OriginalCue[]=[];
  private bridge:{cue:OriginalCue; playback:Playback; object:THREE.Object3D; materials:{mat:THREE.MeshStandardMaterial; original:THREE.Color}[]}|null=null;
  private scheduled:{cue:OriginalCue;start:number;last:number}[]=[];
  private following:{cue:OriginalCue;start:number}|null=null;
  private rig=new Map<string,THREE.Object3D>();
  private rigRest=new Map<THREE.Object3D,{p:THREE.Vector3;q:THREE.Quaternion;s:THREE.Vector3}>();
  private portals=new Map<string,{label:HTMLElement;mesh:THREE.Mesh;point:THREE.Vector3;symbols:string[];required:string[]}>();
  private activeRegion=0;
  private shadowFrame=0;
  private fountains:FountainEffects|null=null;
  private pendingPulse:{site:FountainSite;since:number}|null=null;
  private overrideIds:number[]=[];
  private environment:THREE.WebGLRenderTarget|null=null;
  private batched:THREE.Mesh[]=[];
  private presentation:Presentation|null=null;
  private level:RuntimeLevel|null=null;
  private state:RuntimeState|null=null;
  private generation=0;
  private loadAbort:AbortController|null=null;
  private frame=0;
  private rendering=false;
  private disposed=false;
  private busy=false;
  private enabled=false;
  private lastTime=0;
  private span=23;
  private yaw=45;
  private pitch=35;
  private zoom=1;
  private spin=0;
  private lastDrag=0;
  private dialog:THREE.Object3D|null=null;
  private mirrorDialog:THREE.Object3D|null=null;
  private mirrorPrompt=false;
  private pointers=new Map<number,{x:number;y:number}>();
  private gesture:{x:number;y:number;yaw:number;pitch:number;drag:boolean;axis:'x'|'y'|null}|null=null;
  private pinch=0;
  private pinched=false;
  private quality:'high'|'standard'=matchMedia('(pointer:coarse)').matches?'standard':'high';
  private motion:{update:(now:number)=>void;finish:()=>void}|null=null;
  private slowFrames=0;
  private fps=60;
  private statTime=0;
  private cursor=new THREE.Mesh(new THREE.RingGeometry(.48,.58,32),new THREE.MeshBasicMaterial({color:0xe7efff,side:THREE.DoubleSide,depthWrite:false}));
  private segments=new THREE.InstancedMesh<THREE.BufferGeometry, THREE.Material>(new THREE.BoxGeometry(1,1,1),new THREE.MeshBasicMaterial({color:0xffffff}),1024);
  private joints=new THREE.InstancedMesh<THREE.BufferGeometry, THREE.Material>(new THREE.BoxGeometry(1,.2,1),new THREE.MeshBasicMaterial({color:0xffffff}),512);

  constructor(private container:HTMLElement,private callbacks:SceneCallbacks){
    this.canvas.className='game-canvas'; this.canvas.setAttribute('aria-label','三维解谜场景：点击道路移动，拖动旋转视角');
    this.canvas.tabIndex=0; this.labels.className='scene-label-layer'; container.append(this.canvas,this.labels);
    this.renderer=new THREE.WebGLRenderer({canvas:this.canvas,antialias:true,powerPreference:'high-performance'});
    this.renderer.outputColorSpace=THREE.SRGBColorSpace; this.renderer.shadowMap.enabled=true; this.renderer.shadowMap.type=THREE.PCFSoftShadowMap;
    this.renderer.info.autoReset=false;
    this.world.scale.setScalar(SCALE); this.scene.add(this.world,this.overlay,this.lights,this.player,this.mirror);
    this.scene.background=new THREE.Color(0x071220); this.effects=new LegacyEffects(this.renderer,this.scene,this.camera);
    this.cursor.visible=false;this.overlay.add(this.cursor,this.segments,this.joints); this.segments.count=0;this.joints.count=0;
    this.segments.frustumCulled=false;this.joints.frustumCulled=false;
    window.addEventListener('resize',this.resize); document.addEventListener('visibilitychange',this.visibility);
    this.canvas.addEventListener('pointerdown',this.down);this.canvas.addEventListener('pointermove',this.move);
    this.canvas.addEventListener('pointerup',this.up);this.canvas.addEventListener('pointercancel',this.cancelPointer);
    this.canvas.addEventListener('wheel',this.wheel,{passive:false});
    this.canvas.addEventListener('webglcontextlost',this.contextLost);this.canvas.addEventListener('webglcontextrestored',this.contextRestored);
    this.resize();
  }
  setRendering(visible:boolean):void{
    this.rendering=visible;
    this.visibility();
  }
  setEnabled(enabled:boolean):void{this.enabled=enabled;}
  setQuality(value:'high'|'standard'):void{this.quality=value;this.updateShadowQuality();this.resize();}
  private updateShadowQuality():void{let index=0;for(const light of this.lights.children)if(light instanceof THREE.DirectionalLight){light.castShadow=!!light.userData.originalShadow&&(this.quality==='high'||index===0);light.shadow.mapSize.setScalar(this.quality==='high'?2048:1024);light.shadow.map?.dispose();light.shadow.map=null;light.shadow.needsUpdate=true;index++;}}
  getQuality():string{return this.quality;}
  getStats(){return {drawCalls:this.renderer.info.render.calls,triangles:this.renderer.info.render.triangles,textures:this.renderer.info.memory.textures,geometries:this.renderer.info.memory.geometries,quality:this.quality};}
  point(id:string):THREE.Vector3 {const node=this.level?.nodes.get(id);return node?unityPoint(node.position).add(new THREE.Vector3(0,.08,0)):new THREE.Vector3();}

  async load(level:RuntimeLevel,model?:Promise<ArrayBuffer>,signal?:AbortSignal):Promise<void>{
    if(this.disposed||signal?.aborted)return;
    const generation=++this.generation;this.loadAbort?.abort();this.motion?.finish();this.unload();this.level=level;this.pointers.clear();this.gesture=null;this.spin=0;this.activeRegion=0;
    const abort=this.loadAbort=new AbortController(), n=level.definition.chapter;
    const cityRoad = n === 1;
    if (cityRoad !== (this.joints.material instanceof THREE.MeshStandardMaterial)) {
      const previous = new Set([this.segments.material, this.joints.material]);
      const material = cityRoad ? new THREE.MeshStandardMaterial({ roughness: 0.5, metalness: 0 }) : new THREE.MeshBasicMaterial();
      if (material instanceof THREE.MeshStandardMaterial) restoreStandardMaterial(material);
      this.segments.material = this.joints.material = material;
      previous.forEach(old => old.dispose());
    }
    this.segments.receiveShadow = this.joints.receiveShadow = cityRoad;
    const base=`${import.meta.env.BASE_URL}assets/campaign/`;
    const loader=new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
    // A scene can be ready while its fountain and prompt models are still loading.
    signal?.addEventListener('abort',()=>abort.abort(),{once:true,signal:abort.signal});
    const pendingResources=new Map<object,()=>void>();
    const hold=<T extends object>(resource:T,dispose:(resource:T)=>void):T=>{
      if(abort.signal.aborted){dispose(resource);abort.signal.throwIfAborted();}
      pendingResources.set(resource,()=>dispose(resource));
      return resource;
    };
    try{
      const parseGLB=async(bytes:ArrayBuffer)=>{
        abort.signal.throwIfAborted();
        const gltf=await loader.parseAsync(bytes,base);
        if(abort.signal.aborted){this.releaseObject(gltf.scene);abort.signal.throwIfAborted();}
        return gltf;
      };
      const fetchGLB=(url:string)=>readChapterAsset(url,'arrayBuffer',abort).then(parseGLB);
      const keepModel=(model:Promise<GLTF>)=>model.then(gltf=>hold(gltf,g=>this.releaseObject(g.scene)));
      this.callbacks.onStatus(`正在恢复第${n}章原场景…`);
      const metadata=readChapterAsset<Presentation>(`${base}level${n}.presentation.json`,'json',abort);
      const [art,character,presentation,timeline,cueData,props,cube]=await Promise.all([
        keepModel(model?model.then(parseGLB):fetchGLB(`${base}level${n}.glb`)),
        keepModel(fetchGLB(`${base}merman.glb`)),
        metadata,
        readChapterAsset<Timelines>(`${base}level${n}.timelines.json`,'json',abort),
        readChapterAsset<{cues:OriginalCue[]}>(`${base}cues.json`,'json',abort),
        metadata.then(p=>Promise.all(p.skinnedPlacements.filter(s=>s.assetFile&&!s.assetFile.endsWith('/merman.glb'))
          .map(async placement=>({placement,gltf:await keepModel(fetchGLB(base+placement.assetFile.split('/').at(-1)))})))),
        n===1?new HDRCubeTextureLoader().loadAsync(['px','nx','py','ny','pz','nz'].map(face=>`${base}environment/${face}.hdr`))
          .then(texture=>hold(texture,t=>t.dispose())):null,
        level.definition.completion==='exhibit'?null:this.loadFlowEffects(level,fetchGLB,base,abort.signal),
      ]);
      abort.signal.throwIfAborted();
      this.cues=cueData.cues.filter(c=>c.levelId===level.definition.id);
      this.presentation=presentation;this.timeline=timeline;this.world.add(art.scene);
      pendingResources.delete(art);
      art.scene.traverse(o=>{
        if(o.userData.unityTransformPathId){this.transforms.set(o.userData.unityTransformPathId,o);o.visible=o.userData.activeSelf!==false;}
        if(o.userData.unityTransformPathId&&o.userData.unityGameObjectPathId)this.gameObjects.set(o.userData.unityGameObjectPathId,o);
        if(o.userData.unityRendererPathId){this.renderers.set(o.userData.unityRendererPathId,o);o.visible=o.userData.enabled!==false&&o.userData.renderRole!=='overlay';}
        if(o instanceof THREE.Mesh){
          o.castShadow=true;o.receiveShadow=true;
          const original=Array.isArray(o.material)?o.material:[o.material];
          const converted=original.map(m=>{this.materials.add(m);const shader=m.userData.unityShader??'',cloned=shader.includes('WaterBox')?waterMaterial(m,this.time,n):shader.includes('CustomLighting')?gradientMaterial(m,n):m.clone();if(cloned instanceof THREE.MeshStandardMaterial)restoreStandardMaterial(cloned);this.materials.add(cloned);if(cloned.transparent)cloned.depthWrite=false;return cloned;});
          o.material=Array.isArray(o.material)?converted:converted[0];
        }
        this.baselines.set(o,{p:o.position.clone(),q:o.quaternion.clone(),s:o.scale.clone(),visible:o.visible});
      });
      this.configureLighting(presentation);
      this.configureCamera(level,presentation);
      this.effects.configure(presentation.postprocessing??[],n);
      pendingResources.delete(character);
      this.addCharacter(character);
      for(const {placement,gltf} of props){
        const target=this.transforms.get(placement.transformPathId);
        pendingResources.delete(gltf);
        if(!target){this.releaseObject(gltf.scene);continue;}
        target.add(gltf.scene);
        gltf.scene.traverse(o=>{
          if(o instanceof THREE.Bone&&o.userData.unityTransformPathId)this.transforms.set(o.userData.unityTransformPathId,o);
          if(o instanceof THREE.Mesh){o.castShadow=true;o.receiveShadow=true;}
          this.baselines.set(o,{p:o.position.clone(),q:o.quaternion.clone(),s:o.scale.clone(),visible:o.visible});
        });
      }
      if(cube){
        const pmrem=new THREE.PMREMGenerator(this.renderer);
        pendingResources.delete(cube);
        try{
          this.environment=pmrem.fromCubemap(cube);this.scene.environment=this.environment.texture;
          this.scene.environmentIntensity=presentation.renderSettings.m_ReflectionIntensity??1;
        }finally{cube.dispose();pmrem.dispose();}
      }
      if(level.definition.completion!=='exhibit')this.buildProxies();
      this.startAmbientClips();
      this.callbacks.onStatus('原版场景已就绪');this.resize();
    }catch(error){
      const cancelled=abort.signal.aborted;
      abort.abort();
      if(generation===this.generation)this.unload();
      if(!cancelled)throw error;
    }finally{
      for(const release of pendingResources.values())release();
      pendingResources.clear();
    }
  }

  private loadFlowEffects(level:RuntimeLevel,fetchGLB:(url:string)=>Promise<GLTF>,base:string,signal:AbortSignal):Promise<void>{
    const chapter=level.definition.chapter;
    const prompt=async(file:string,mirror:boolean)=>{
      const {scene}=await fetchGLB(base+file);
      if(signal.aborted){this.releaseObject(scene);return;}
      scene.scale.setScalar(SCALE);scene.visible=false;this.overlay.add(scene);
      if(mirror)this.mirrorDialog=scene;else this.dialog=scene;
    };
    const fountains=FountainEffects.load(chapter,level.normalized.sources.length+level.normalized.sinks.length,signal).then(effect=>{
      if(signal.aborted){effect.dispose();return;}
      this.fountains=effect;this.scene.add(effect.group);
      if(this.state)this.syncFountains(this.state,derive(level.normalized,this.state.flow));
      if(this.pendingPulse){effect.pulse(this.pendingPulse.site,this.pendingPulse.since);this.pendingPulse=null;}
    });
    const visuals=[prompt('dialog-energy.glb',false),fountains];
    if(chapter!==5)return Promise.all(visuals).then(()=>{});
    visuals.push(prompt('dialog-pickup.glb',true));
    // At the final chapter's spawn, neither actor is at a fountain yet.
    for(const visual of visuals)void visual.catch(error=>{if(!signal.aborted)console.warn('引流特效加载失败',error);});
    return Promise.resolve();
  }

  private configureCamera(level:RuntimeLevel,p:Presentation):void{
    const points=[...level.nodes.values()].filter(n=>n.position[0]<500).map(n=>unityPoint(n.position));
    const box=new THREE.Box3().setFromPoints(points);box.getCenter(this.target);this.target.y+=1;
    const camera=this.activeRegion===1?p.cameras.find(c=>c.unityPath==='Camera Rotation/Camera-level5'):p.cameras.find(c=>c.activeInHierarchy&&!c.unityPath.includes('UI'));
    this.span=camera?Math.max(19,camera.unity['orthographic size']*SCALE*2):23;
    if(this.span>40)this.span=23;
    this.yaw=45;this.pitch=35;this.zoom=1;
    if(camera){const m=camera.worldMatrix,eye=new THREE.Vector3(m[12],m[13],m[14]).multiplyScalar(SCALE),forward=new THREE.Vector3(-m[8],-m[9],-m[10]).normalize();this.target.copy(eye).addScaledVector(forward,-eye.y/forward.y);this.yaw=THREE.MathUtils.radToDeg(Math.atan2(-forward.x,-forward.z));this.pitch=THREE.MathUtils.radToDeg(Math.asin(-forward.y));this.scene.background=legacyColor(camera.unity.m_BackGroundColor);}
    const calibration=chapterLighting[level.definition.chapter];if(calibration)this.scene.background=new THREE.Color().setRGB(...calibration.background,THREE.SRGBColorSpace);
  }
  private configureLighting(p:Presentation):void{
    this.disposeLights();const env=p.renderSettings;
    const sky=env?.m_AmbientSkyColor??{r:.22,g:.25,b:.32},ground=env?.m_AmbientGroundColor??{r:.08,g:.09,b:.1};
    if(env?.m_AmbientMode===3)this.lights.add(new THREE.AmbientLight(legacyColor(sky),Math.PI));
    else if(env?.m_AmbientMode===1)this.lights.add(new THREE.HemisphereLight(legacyColor(sky),legacyColor(ground),Math.PI));
    const fill=chapterLighting[this.level!.definition.chapter]?.fill;if(fill)this.lights.add(new THREE.AmbientLight(0xffffff,fill*Math.PI));
    for(const entry of p.lights){if(!entry.activeInHierarchy||!entry.unity.m_Enabled)continue;const u=entry.unity,c=u.m_Color,m=entry.worldMatrix;
      if(u.m_Type===1){const l=new THREE.DirectionalLight(legacyColor(c),u.m_Intensity*Math.PI);l.position.set(m[8],m[9],m[10]).normalize().multiplyScalar(30);l.userData.offset=l.position.clone();l.userData.originalShadow=this.level?.definition.chapter!==4&&u.m_Shadows?.m_Type>0;l.castShadow=l.userData.originalShadow;l.shadow.autoUpdate=false;l.shadow.needsUpdate=true;l.shadow.mapSize.setScalar(this.quality==='high'?2048:1024);Object.assign(l.shadow.camera,{left:-14,right:14,top:14,bottom:-14,near:.1,far:90});l.shadow.bias=-.0003;l.shadow.normalBias=.04;this.lights.add(l,l.target);}
      else if(u.m_Type===2&&!entry.unityPath.includes('Merman')){const l=new THREE.PointLight(legacyColor(c),u.m_Intensity*3,u.m_Range*SCALE,1);l.position.set(m[12]*SCALE,m[13]*SCALE,m[14]*SCALE);this.lights.add(l);}
    }
    if(this.level?.definition.chapter===3)for(const light of this.lights.children)if(light instanceof THREE.Light)light.intensity*=.75;
    this.updateShadowQuality();
  }
  private addCharacter(gltf:GLTF):void{
    this.player.add(gltf.scene);gltf.scene.scale.setScalar(SCALE*1.3396);
    this.player.rotation.set(0,Math.PI,0);
    const makeMixer=(root:THREE.Object3D)=>{const mixer=new THREE.AnimationMixer(root);this.mixerList.push(mixer);const idle=gltf.animations.find(a=>a.name==='Character_Idle'),walk=gltf.animations.find(a=>a.name==='Character_Walk');if(idle)this.idle.push(mixer.clipAction(idle).play());if(walk)this.walk.push(mixer.clipAction(walk));};
    makeMixer(gltf.scene);
    gltf.scene.traverse(o=>{if(o instanceof THREE.Mesh){o.castShadow=true;o.receiveShadow=true;}const path=o.userData.unityRelativePath as string|undefined;if(path){this.rig.set(path,o);this.rigRest.set(o,{p:o.position.clone(),q:o.quaternion.clone(),s:o.scale.clone()});const parts=path.split('/'),index=parts.indexOf('Hips');if(index>=0)this.rig.set(parts.slice(index).join('/'),o);}});
    if(this.level?.definition.chapter===5){const copy=cloneSkeleton(gltf.scene);this.mirror.add(copy);makeMixer(copy);}
    this.mirror.visible=this.level?.definition.chapter===5;
  }
  applyOverrides(overrides:{hideGameObjectIds:number[]}|null):void{this.overrideIds=overrides?.hideGameObjectIds??[];for(const id of this.overrideIds){const o=this.gameObjects.get(id);if(o)o.visible=false;}}
  private forestBox(position:BoxPosition|null,drop=0):void{
    const box=this.transforms.get(557);
    if(!box)return;
    box.visible=position!==null;
    if(position)box.position.set(position[0],22-drop,-position[1]);
  }
  private bindBridge():void{
    const cue=this.cues.find(c=>c.cueId==='bridge-climb'),entry=cue?.clips[0];
    if(!cue||!entry)return;
    const root=this.timeline.roots.find(r=>r.rootTransformPathId===entry.rootTransformId);
    const clip=this.timeline.clips.find(c=>c.id===entry.clipId);
    const object=this.transforms.get(entry.rootTransformId);
    if(!root||!clip||!object)return;
    const materials:{mat:THREE.MeshStandardMaterial;original:THREE.Color}[]=[];
    object.traverse(child=>{
      if(child instanceof THREE.Mesh&&child.material instanceof THREE.MeshStandardMaterial&&child.material.name==='PathForAnim-Yellow'){
        materials.push({mat:child.material,original:child.material.color.clone()});
      }
    });
    // Older exports hid the full road along with the duplicate actor at the end.
    // Only the actor should disappear; the five span meshes belong to the route.
    for(const event of cue.visibility){
      if(event.at===cue.duration)event.hideTransformIds=event.hideTransformIds?.map((id:number)=>id===entry.rootTransformId?cue.character.targetTransformId:id);
    }
    this.bridge={cue,object,playback:{clip,root,start:0,loop:false,rate:1},materials};
  }
  private colorBridge(mask:number):void{
    for(const {mat,original} of this.bridge?.materials??[]){
      if(mask===2)mat.color.copy(original);
      else mat.color.setHex(FLOW_COLORS[mask]);
    }
  }
  finalizeStatics():void{
    this.bindBridge();
    const animated=new Set<number>();for(const clip of this.timeline.clips)for(const root of this.timeline.roots.filter(r=>r.clips.includes(clip.id)))for(const track of clip.tracks){const path=root.paths.find(p=>p.pathHash===track.pathHash);if(path)animated.add(path.unityTransformPathId);}
    for(const cue of this.cues){for(const v of cue.visibility??[])for(const id of [...v.enableTransformIds??[],...v.hideTransformIds??[]])animated.add(id);for(const p of cue.placements??[])animated.add(p.transformId);}
    const groups=new Map<number,string>();for(const [i,binding]of (this.presentation?.dynamicBindings??[]).entries())for(const renderer of binding.targetRenderers??[])groups.set(renderer.rendererPathId,String(i));
    this.batched=batchStaticArt(this.world,animated,groups,this.level?.definition.chapter===4);
  }
  private buildProxies():void{
    if(!this.level)return;
    const pickMat=new THREE.MeshBasicMaterial({visible:false,side:THREE.DoubleSide});this.materials.add(pickMat);
    for(const node of this.level.nodes.values()){const mesh=new THREE.Mesh(new THREE.PlaneGeometry(1.78,1.78),pickMat);mesh.rotation.x=-Math.PI/2;mesh.position.copy(this.point(node.id));mesh.userData.cellId=node.id;this.overlay.add(mesh);this.picks.push(mesh);}
    for(const [i,edge]of this.level.definition.edges.filter(e=>e.kind==='portal').entries())for(const [id,direction]of [[edge.from,'→'],[edge.to,'←']]as const){let portal=this.portals.get(id);if(!portal){const point=this.point(id),label=document.createElement('div');label.className='scene-marker-label portal-marker-label';this.labels.append(label);const mesh=new THREE.Mesh(new THREE.RingGeometry(.61,.7,4),new THREE.MeshBasicMaterial({color:FLOW_COLORS[0],side:THREE.DoubleSide,transparent:true,opacity:.85,depthWrite:false}));mesh.rotation.x=-Math.PI/2;mesh.position.copy(point).add(new THREE.Vector3(0,.05,0));this.overlay.add(mesh);portal={label,mesh,point:point.clone().add(new THREE.Vector3(0,.85,0)),symbols:[],required:[]};this.portals.set(id,portal);}portal.symbols.push(`${String.fromCharCode(65+i)}${direction}`);portal.required.push(...edge.requires??[]);}
  }
  pulseSink(sinkId:string):void {
    const sink=this.level?.normalized.sinkById.get(sinkId);
    if(!sink)return;
    const site={id:sink.id,point:this.point(sink.cell),mask:sink.required,source:false};
    if(this.fountains)this.fountains.pulse(site,this.time.value);
    else this.pendingPulse={site,since:this.time.value};
  }
  clearFlowPulses():void{this.pendingPulse=null;this.fountains?.clearBursts();}
  private syncFountains(state:RuntimeState,d:ReturnType<typeof derive>):void{
    if(!this.fountains||!this.level)return;
    const sourceIds=new Set(state.flow.usedSourceIds);
    if(state.flow.activeRoute)sourceIds.add(state.flow.activeRoute.sourceId);
    const active:FountainSite[]=[];
    for(const s of this.level.normalized.sources)if(sourceIds.has(s.id))active.push({id:s.id,point:this.point(s.cell),mask:s.color,source:true});
    for(const s of this.level.normalized.sinks)if(d.canonical.sinkStates.get(s.id)?.arriving)active.push({id:s.id,point:this.point(s.cell),mask:s.required,source:false});
    this.fountains.sync(active,this.time.value);
  }
  setState(state:RuntimeState,syncPlayer=true):void{
    this.state=state;if(!this.level)return;
    if(this.level.definition.chapter===3)this.forestBox(state.stages.includes('box-crossing')?null:state.box===undefined?BOX_HOME:state.box);
    const d=derive(this.level.normalized,state.flow);
    if(syncPlayer&&!this.busy){const next=this.point(state.flow.playerCell);if(this.level.definition.chapter===4){const region=next.x>20?1:0;if(region!==this.activeRegion&&this.presentation){this.activeRegion=region;this.configureCamera(this.level,this.presentation);}}this.player.position.copy(next);}
    this.cursor.position.copy(this.point(state.flow.playerCell)).add(new THREE.Vector3(0,.08,0));
    const mask=state.flow.activeRoute?d.preview.routes.get(state.flow.activeRoute.id)?.masks.at(-1)??0:0;(this.cursor.material as THREE.MeshBasicMaterial).color.setHex(FLOW_COLORS[mask]);
    this.updateRoutes();
    for(const [cell,portal]of this.portals){let water=0;for(const route of [...state.flow.committedRoutes,...(state.flow.activeRoute?[state.flow.activeRoute]:[])]){const index=route.cells.indexOf(cell);if(index>=0)water|=d.preview.routes.get(route.id)?.masks[index]??0;}const locked=portal.required.some(id=>!state.stages.includes(id));portal.label.textContent=`◇ ${portal.symbols.join(' ')}${locked?' · 锁定':''}${water?` · ${FLOW_SYMBOLS[water]}`:''}`;portal.label.style.setProperty('--marker-color',`#${FLOW_COLORS[water].toString(16)}`);(portal.mesh.material as THREE.MeshBasicMaterial).color.setHex(FLOW_COLORS[water]);}
    this.syncFountains(state,d);
    for(const binding of this.presentation?.dynamicBindings??[]){if(!binding.triggerTarget)continue;const m=binding.triggerTarget.worldMatrix,point=new THREE.Vector3(m[12]*SCALE,m[13]*SCALE,m[14]*SCALE);
      const sink=this.level.normalized.sinks.reduce((best,s)=>this.point(s.cell).distanceToSquared(point)<this.point(best.cell).distanceToSquared(point)?s:best,this.level.normalized.sinks[0]);
      const active=sink&&d.preview.sinkStates.get(sink.id)?.satisfied;
      for(const r of binding.targetRenderers??[]){const root=this.renderers.get(r.rendererPathId);if(!root)continue;const meshes:THREE.Mesh[]=[];root.traverse(o=>{if(o instanceof THREE.Mesh)meshes.push(o);});
        for(const slot of binding.emissionMaterialSlots??[]){const mesh=meshes[slot];if(!mesh)continue;const mat=mesh.material as THREE.MeshStandardMaterial;if(!mat.emissive)continue;const emission=mat.userData.unityEmissionColor??[1,1,1];mat.emissive.fromArray(emission).convertSRGBToLinear();mat.emissiveIntensity=active?(this.level.definition.chapter===1?4:1):0;}
      }
    }
    this.mirror.position.set(-this.player.position.x,this.player.position.y,-this.player.position.z);this.mirror.rotation.y=this.player.rotation.y+Math.PI;
    this.mirrorPrompt=this.level.definition.chapter===5&&state.flow.playerCell==='4,4'&&!!state.flow.activeRoute;
  }
  private updateRoutes():void{
    if(!this.level||!this.state)return;const flow=this.state.flow,d=derive(this.level.normalized,flow),routes=[...flow.committedRoutes,...(flow.activeRoute?[flow.activeRoute]:[])];let count=0,nodes=0;
    const matrix=new THREE.Matrix4(),q=new THREE.Quaternion(),scale=new THREE.Vector3(),up=new THREE.Vector3(0,0,1);
    let bridgeMask=0;
    for(const route of routes){const colors=d.preview.routes.get(route.id)?.masks??[];
      route.cells.forEach((id,i)=>{const p=this.point(id).add(new THREE.Vector3(0,.045,0)),mask=colors[i]??0;
        matrix.compose(p,new THREE.Quaternion(),new THREE.Vector3(1,1,1));this.joints.setMatrixAt(nodes,matrix);this.joints.setColorAt(nodes++,new THREE.Color(FLOW_COLORS[mask]));
        if(i){const previous=route.cells[i-1],edge=this.level!.edges.get(directedKey(previous,id));if(edge?.kind==='bridge'){bridgeMask|=mask;return;}if(edge?.kind==='portal')return;const a=this.point(previous).add(new THREE.Vector3(0,.0446,0)),dir=p.clone().sub(a);q.setFromUnitVectors(up,dir.clone().normalize());scale.set(1,.2,dir.length());matrix.compose(a.add(p).multiplyScalar(.5),q,scale);this.segments.setMatrixAt(count,matrix);this.segments.setColorAt(count++,new THREE.Color(FLOW_COLORS[mask]));}
        if(this.level!.definition.chapter===5){p.x=-p.x;p.z=-p.z;matrix.compose(p,new THREE.Quaternion(),new THREE.Vector3(1,1,1));this.joints.setMatrixAt(nodes,matrix);this.joints.setColorAt(nodes++,new THREE.Color(FLOW_COLORS[1]));}
      });}
    if(this.bridge&&this.following?.cue!==this.bridge.cue){
      this.bridge.object.visible=bridgeMask!==0;
      if(bridgeMask){
        this.colorBridge(bridgeMask);
        this.sample(this.bridge.playback,this.bridge.playback.clip.duration);
      }
    }
    this.segments.count=count;this.joints.count=nodes;this.segments.instanceMatrix.needsUpdate=true;this.joints.instanceMatrix.needsUpdate=true;if(this.segments.instanceColor)this.segments.instanceColor.needsUpdate=true;if(this.joints.instanceColor)this.joints.instanceColor.needsUpdate=true;
  }
  async animatePath(from:string,cells:readonly string[],arrived:(cell:string)=>void,approach:(id:string)=>void):Promise<void>{
    if(!this.level)return;this.busy=true;this.idle.forEach(a=>a.fadeOut(.12));this.walk.forEach(a=>a.reset().fadeIn(.12).play());
    const generation=this.generation;let previous=from;
    try{for(const cell of cells){if(generation!==this.generation)break;const edge=this.level.edges.get(directedKey(previous,cell));
      if(edge?.kind==='bridge'&&this.bridge){
        const flow=this.state?.flow,route=flow?.activeRoute;
        if(flow&&route)this.colorBridge(derive(this.level.normalized,flow).preview.routes.get(route.id)?.masks.at(-1)??2);
        await this.cue(this.bridge.cue.cueId,this.bridge.cue.duration,cell);if(generation!==this.generation)break;arrived(cell);previous=cell;continue;}
      const start=this.player.position.clone(),end=this.point(cell),duration=edge?.kind==='portal'?1.2:Math.max(.05,start.distanceTo(end)/(100*SCALE));
      const boxMotion=this.level.definition.chapter===3&&this.state&&!this.state.stages.includes('box-crossing')
        ?moveBox(this.level,this.state.box===undefined?BOX_HOME:this.state.box,this.level.nodes.get(previous)!.position,this.level.nodes.get(cell)!.position):null;
      const stage = this.level.definition.stages.find(s => s.at === cell && s.triggerSphere);
      const sphere = stage?.triggerSphere;
      // point() places the visual player root 0.08 units above the logical root.
      const center = sphere ? unityPoint(sphere.center).add(new THREE.Vector3(0,.08,0)) : undefined;
      let entered = false;
      const direction=end.clone().sub(start),heading=this.player.rotation.y;
      const turn=THREE.MathUtils.euclideanModulo(Math.atan2(direction.x,direction.z)-heading+Math.PI,Math.PI*2)-Math.PI;
      await this.animate(duration,t=>{if(edge?.kind==='portal'){this.player.scale.setScalar(Math.max(.05,Math.abs(t-.5)*2));if(t*duration>=.5){this.player.position.copy(end);const region=end.x>20?1:0;if(region!==this.activeRegion&&this.presentation&&this.level){this.activeRegion=region;this.configureCamera(this.level,this.presentation);}}}else this.player.position.lerpVectors(start,end,t);
        if(boxMotion?.pushed)this.forestBox(boxAlong(boxMotion,t));
        if (!entered && stage && sphere && center && this.player.position.distanceToSquared(center) < (sphere.radius*SCALE)**2) {
          entered = true;
          approach(stage.id);
        }
        this.player.rotation.y=heading+Math.sign(turn)*Math.min(Math.abs(turn),t*duration*Math.PI*3);
        this.mirror.position.set(-this.player.position.x,this.player.position.y,-this.player.position.z);this.mirror.rotation.y=this.player.rotation.y+Math.PI;});
      if(generation!==this.generation)break;
      if(boxMotion?.fall&&boxMotion.pushed){
        const pushed=boxMotion.pushed,from=this.level.nodes.get(previous)!.position,to=this.level.nodes.get(cell)!.position;
        const dx=Math.sign(to[0]-from[0]),dz=Math.sign(to[2]-from[2]);
        await this.animate(.48,t=>this.forestBox([pushed[0]+dx*26*t,pushed[1]+dz*26*t],56*t*t));
        if(generation!==this.generation)break;
      }
      this.player.scale.setScalar(1);this.player.position.copy(end);arrived(cell);previous=cell;
    }}finally{if(generation===this.generation){this.busy=false;this.walk.forEach(a=>a.fadeOut(.12));this.idle.forEach(a=>a.reset().fadeIn(.12).play());}}
  }
  async cue(id:string,duration:number,transportTo?:string,onNarrative?:(index:number)=>void):Promise<void>{
    const generation=this.generation,cue=this.cues.find(c=>c.cueId===id),start=this.time.value;this.busy=true;
    if(cue){this.beginCue(cue);if(cue.character?.mode==='follow-animation-transform')this.following={cue,start};}
    const narrated=new Set<number>();
    try{await this.animate(Math.max(.05,duration),t=>{for(const entry of cue?.narrative??[]){if(t*duration>=entry.at&&!narrated.has(entry.instructionIndex)){narrated.add(entry.instructionIndex);onNarrative?.(entry.instructionIndex+1);}}});
      if(generation!==this.generation)return;
      if(cue)this.applyCueEvents(cue,duration,-1);
      if(transportTo)this.player.position.copy(this.point(transportTo));
    }finally{if(generation===this.generation){this.following=null;this.resetRig();this.player.scale.setScalar(1);if(id==='final-offering'){this.player.visible=false;this.mirror.visible=false;}this.busy=false;}}
  }
  playPassive(id:string):void{const cue=this.cues.find(c=>c.cueId===id);if(cue)this.beginCue(cue);}
  resetPassive(id:string):void{
    const cue=this.cues.find(c=>c.cueId===id);
    if(!cue)return;
    const roots=new Set(cue.clips.map(entry=>entry.rootTransformId));
    for(let i=this.playbacks.length-1;i>=0;i--)if(roots.has(this.playbacks[i].root.rootTransformPathId))this.playbacks.splice(i,1);
    this.scheduled=this.scheduled.filter(entry=>entry.cue!==cue);
    for(const event of cue.visibility??[])for(const target of [...event.enableTransformIds??[],...event.hideTransformIds??[]]){
      const obj=this.transforms.get(target),rest=obj&&this.baselines.get(obj);
      if(obj&&rest)obj.visible=rest.visible;
    }
  }
  private beginCue(cue:OriginalCue):void{
    const roots=new Set(cue.clips.map(entry=>entry.rootTransformId));for(let i=this.playbacks.length-1;i>=0;i--)if(roots.has(this.playbacks[i].root.rootTransformPathId))this.playbacks.splice(i,1);
    for(const entry of cue.clips){const clip=this.timeline.clips.find(c=>c.id===entry.clipId),root=this.timeline.roots.find(r=>r.rootTransformPathId===entry.rootTransformId);if(clip&&root)this.playbacks.push({clip,root,start:this.time.value+entry.startDelay,loop:entry.loop,rate:entry.playbackRate??1});}
    this.applyCueEvents(cue,0,-1);this.scheduled.push({cue,start:this.time.value,last:0});
  }
  private applyCueEvents(cue:OriginalCue,time:number,last:number):void{
    for(const event of cue.visibility??[]){if(event.at>time||event.at<=last)continue;for(const id of event.enableTransformIds??[]){const o=this.transforms.get(id);if(o)o.visible=true;}for(const id of event.hideTransformIds??[]){const o=this.transforms.get(id);if(o)o.visible=false;}}
    for(const event of cue.placements??[]){if(event.at>time||event.at<=last||event.gameObjectId===cue.character?.primaryPlayerGameObjectId)continue;const o=this.transforms.get(event.transformId);if(o&&event.worldPosition){for(let i=this.playbacks.length-1;i>=0;i--)if(this.playbacks[i].root.rootTransformPathId===event.transformId)this.playbacks.splice(i,1);const p=new THREE.Vector3().fromArray(event.worldPosition).multiplyScalar(SCALE);o.parent?.worldToLocal(p);o.position.copy(p);}}
  }
  private followCharacter():void{
    if(!this.following)return;const {cue,start}=this.following,c=cue.character,elapsed=this.time.value-start;
    if(elapsed<(c.startDelay??0))return;const target=this.transforms.get(c.targetTransformId);if(!target)return;
    target.updateWorldMatrix(true,true);target.getWorldPosition(this.player.position);target.getWorldQuaternion(this.player.quaternion);target.getWorldScale(this.player.scale).multiplyScalar(1/(SCALE*1.3396));
    if(c.applyTimelineToRigBones){target.traverse(o=>{const parts=(o.userData.unityPath??'').split('/'),i=parts.indexOf('Hips'),bone=i>=0?this.rig.get(parts.slice(i).join('/')):undefined;if(bone){bone.position.copy(o.position);bone.quaternion.copy(o.quaternion);bone.scale.copy(o.scale);}});}
    if(cue.cueId==='final-offering')this.mirror.visible=false;
  }
  restoreMechanisms(state:RuntimeState):void{
    this.resetRig();
    this.playbacks.length=0;this.scheduled=[];this.following=null;for(const [o,b]of this.baselines){o.position.copy(b.p);o.quaternion.copy(b.q);o.scale.copy(b.s);o.visible=b.visible;}
    this.player.visible=true;this.mirror.visible=this.level?.definition.chapter===5;
    this.startAmbientClips();
    for(const id of state.stages){const cue=this.cues.find(c=>c.cueId===id);if(!cue)continue;for(const entry of cue.clips){const clip=this.timeline.clips.find(c=>c.id===entry.clipId),root=this.timeline.roots.find(r=>r.rootTransformPathId===entry.rootTransformId);if(clip&&root)this.sample({clip,root,start:0,loop:false,rate:1},clip.duration);}this.applyCueEvents(cue,Infinity,-1);}
    if(state.stages.includes('final-offering')){this.player.visible=false;this.mirror.visible=false;}
    this.applyOverrides({hideGameObjectIds:this.overrideIds});
    this.batched.forEach(mesh=>mesh.visible=false);
    if(this.level?.definition.chapter===3)this.forestBox(state.stages.includes('box-crossing')?null:state.box===undefined?BOX_HOME:state.box);
    // Restoring baselines also resets animated road meshes. Reapply the saved route.
    if(this.bridge&&this.state===state)this.updateRoutes();
  }
  private resetRig():void{for(const [bone,rest]of this.rigRest){bone.position.copy(rest.p);bone.quaternion.copy(rest.q);bone.scale.copy(rest.s);}}
  private startAmbientClips():void{for(const clip of this.timeline.clips)if(clip.loop||/^(Red|Blue|Yellow)Rotation$/.test(clip.name)){
    for(const root of this.timeline.roots.filter(r=>r.clips.includes(clip.id))){const object=this.transforms.get(root.rootTransformPathId),entry=this.presentation?.animationRoots.find(r=>r.transformPathId===root.rootTransformPathId);if(!object||!entry?.activeInHierarchy||!entry.unity.m_Enabled)continue;if(entry.type==='Animation'&&!entry.unity.m_PlayAutomatically)continue;this.playbacks.push({clip,root,start:this.time.value,loop:true,rate:1});}
  }}
  private playClip(name:string,loop=false,atEnd=false):void{
    const clip=this.timeline.clips.find(c=>c.name===name)??this.timeline.clips.find(c=>c.name.toLowerCase().includes(name.toLowerCase()));if(!clip)return;
    for(const root of this.timeline.roots.filter(r=>r.clips.includes(clip.id))){const object=this.transforms.get(root.rootTransformPathId);if(!object)continue;const playback={clip,root,start:this.time.value,loop,rate:1};if(atEnd)this.sample(playback,clip.duration);else this.playbacks.push(playback);}
  }
  private sample(playback:Playback,time:number):void{
    for(const track of playback.clip.tracks){const path=playback.root.paths.find(p=>track.pathHash!==undefined?p.pathHash===track.pathHash:p.relativePath===track.path);if(!path)continue;const object=this.transforms.get(path.unityTransformPathId);if(!object||!track.times.length)continue;
      let low=0,high=track.times.length-1;while(low<high){const mid=Math.ceil((low+high)/2);if(track.times[mid]<=time)low=mid;else high=mid-1;}const next=Math.min(low+1,track.times.length-1),span=track.times[next]-track.times[low],t=span?THREE.MathUtils.clamp((time-track.times[low])/span,0,1):0;
      const values=Array.from({length:track.components},(_,i)=>THREE.MathUtils.lerp(track.values[low*track.components+i],track.values[next*track.components+i],t));
      if(track.property==='translation')object.position.fromArray(values);else if(track.property==='rotation')object.quaternion.fromArray(values).normalize();else if(track.property==='scale')object.scale.fromArray(values);else if(track.property==='active')object.visible=track.values[low*track.components]>=.5;
      else if(track.property.startsWith('material'))object.traverse(o=>{if(o instanceof THREE.Mesh){for(const m of Array.isArray(o.material)?o.material:[o.material]){const c=(m as THREE.MeshStandardMaterial).color,component=track.property.split('.').at(-1);if(component==='a'){if(m.transparent)m.opacity=THREE.MathUtils.clamp(values[0],0,1);}else if(c&&component&&['r','g','b'].includes(component)){c[component as 'r'|'g'|'b']=THREE.ColorManagement.convert(new THREE.Color(values[0],values[0],values[0]),THREE.SRGBColorSpace,THREE.LinearSRGBColorSpace).r;}else if(c&&values.length>=3)c.fromArray(values);}}});
    }
  }
  private animate(seconds:number,update:(t:number)=>void):Promise<void>{
    this.motion?.finish();
    return new Promise(resolve=>{
      const start=this.time.value;
      const finish=()=>{this.motion=null;resolve();};
      this.motion={finish,update:now=>{
        const t=Math.min(1,(now-start)/seconds);
        update(t);
        if(t===1)finish();
      }};
    });
  }
  private readonly down=(e:PointerEvent):void=>{this.canvas.setPointerCapture(e.pointerId);this.pointers.set(e.pointerId,{x:e.clientX,y:e.clientY});this.spin=0;this.lastDrag=e.timeStamp;if(this.pointers.size===1){this.pinched=false;this.gesture={x:e.clientX,y:e.clientY,yaw:this.yaw,pitch:this.pitch,drag:false,axis:null};}else{this.pinched=true;this.pinch=this.pinchDistance();}};
  private pinchDistance():number{const p=[...this.pointers.values()];return p.length<2?0:Math.hypot(p[0].x-p[1].x,p[0].y-p[1].y);}
  private readonly move=(e:PointerEvent):void=>{
    if(!this.pointers.has(e.pointerId))return;
    this.pointers.set(e.pointerId,{x:e.clientX,y:e.clientY});
    if(this.pointers.size>1){const d=this.pinchDistance();if(this.pinch)this.zoom=THREE.MathUtils.clamp(this.zoom*d/this.pinch,.8,1.25);this.pinch=d;return;}
    if(!this.gesture||this.pinched)return;
    const dx=e.clientX-this.gesture.x,dy=e.clientY-this.gesture.y;
    if(Math.hypot(dx,dy)>8)this.gesture.drag=true;
    if(!this.gesture.drag)return;
    if((this.level?.definition.chapter??0)>2)return;
    const yaw=this.gesture.yaw-dx*.28;
    this.spin=THREE.MathUtils.clamp((yaw-this.yaw)*1000/Math.max(8,e.timeStamp-this.lastDrag),-720,720);
    this.yaw=yaw;this.lastDrag=e.timeStamp;
  };
  private readonly up=(e:PointerEvent):void=>{const g=this.gesture;this.pointers.delete(e.pointerId);if(this.pointers.size)return;if(e.timeStamp-this.lastDrag>80||this.pinched)this.spin=0;if(!g?.drag&&!this.pinched&&this.enabled&&!this.busy)this.pick(e.clientX,e.clientY);this.gesture=null;};
  private readonly cancelPointer=(e:PointerEvent):void=>{this.pointers.delete(e.pointerId);this.gesture=null;this.pinched=true;};
  private readonly wheel=(e:WheelEvent):void=>{e.preventDefault();this.zoom=THREE.MathUtils.clamp(this.zoom*Math.exp(-e.deltaY*.001),.8,1.25);};
  private pick(x:number,y:number):void{const r=this.canvas.getBoundingClientRect();this.pointer.set((x-r.left)/r.width*2-1,-(y-r.top)/r.height*2+1);this.ray.setFromCamera(this.pointer,this.camera);const hit=this.ray.intersectObjects(this.picks,false)[0];if(hit)this.callbacks.onCell(hit.object.userData.cellId);}
  private readonly resize=():void=>{const w=this.container.clientWidth,h=this.container.clientHeight;if(!w||!h)return;const ratio=Math.min(devicePixelRatio,this.quality==='high'?2:1.5);this.renderer.setPixelRatio(ratio);this.renderer.setSize(w,h,false);this.effects.resize(w,h,ratio);};
  private readonly visibility=():void=>{
    cancelAnimationFrame(this.frame);
    this.lastTime=performance.now();
    if(this.rendering&&!document.hidden&&!this.disposed)this.frame=requestAnimationFrame(this.render);
  };
  private readonly contextLost=(e:Event):void=>{e.preventDefault();this.callbacks.onContext(true);};
  private readonly contextRestored=():void=>{this.resize();this.callbacks.onContext(false);};
  private readonly render=(now:number):void=>{
    if(this.disposed)return;this.frame=requestAnimationFrame(this.render);const dt=Math.max(0,(now-this.lastTime)/1000);this.lastTime=now;if(document.hidden)return;this.time.value+=dt;
    if(this.spin&&!this.pointers.size){this.yaw+=this.spin*Math.min(dt,.08);this.spin=Math.sign(this.spin)*Math.max(0,Math.abs(this.spin)-2700*dt);}
    const yaw=THREE.MathUtils.degToRad(this.yaw),pitch=THREE.MathUtils.degToRad(this.pitch),w=this.container.clientWidth,h=this.container.clientHeight,aspect=w/Math.max(1,h),span=this.span/this.zoom*(aspect<1?1/aspect:1);
    this.camera.left=-span*aspect/2;this.camera.right=span*aspect/2;this.camera.top=span/2;this.camera.bottom=-span/2;this.camera.position.copy(this.target).add(new THREE.Vector3(Math.sin(yaw)*Math.cos(pitch),Math.sin(pitch),Math.cos(yaw)*Math.cos(pitch)).multiplyScalar(75));this.camera.lookAt(this.target);this.camera.updateProjectionMatrix();
    this.mixerList.forEach(m=>m.update(dt));for(let i=this.playbacks.length-1;i>=0;i--){const p=this.playbacks[i],time=(this.time.value-p.start)*p.rate;if(time<0)continue;this.sample(p,p.loop?time%p.clip.duration:Math.min(time,p.clip.duration));if(!p.loop&&time>=p.clip.duration)this.playbacks.splice(i,1);}
    for(let i=this.scheduled.length-1;i>=0;i--){const scheduled=this.scheduled[i],elapsed=this.time.value-scheduled.start;this.applyCueEvents(scheduled.cue,elapsed,scheduled.last);scheduled.last=elapsed;if(elapsed>=scheduled.cue.duration)this.scheduled.splice(i,1);}
    this.motion?.update(this.time.value);
    this.followCharacter();
    this.fountains?.update(this.time.value);
    this.shadowFrame++;for(const light of this.lights.children)if(light instanceof THREE.DirectionalLight){light.position.copy(this.target).add(light.userData.offset);light.target.position.copy(this.target);if(this.shadowFrame%(this.quality==='high'?2:4)===0)light.shadow.needsUpdate=true;}
    this.camera.updateMatrixWorld();
    for(const marker of this.portals.values()){const v=marker.point.clone().project(this.camera);const distant=marker.point.distanceTo(this.target)>28;marker.label.hidden=distant||v.z>1;marker.label.style.transform=`translate(${(v.x*.5+.5)*w}px,${(-v.y*.5+.5)*h}px) translate(-50%,-100%)`;}
    const anchor=this.callbacks.actionAnchor,visible=!anchor.hidden&&this.player.visible&&!this.busy;
    if(this.dialog)this.dialog.visible=visible;
    if(visible){
      const v=this.player.position.clone();v.y+=80*SCALE;
      if(this.dialog){this.dialog.position.copy(v);this.dialog.rotation.y=this.time.value*Math.PI;}
      v.project(this.camera);anchor.style.left=`${(v.x*.5+.5)*w}px`;anchor.style.top=`${(-v.y*.5+.5)*h}px`;
      if(!this.dialog&&anchor.textContent!=='◇')anchor.textContent='◇';
      else if(this.dialog&&anchor.dataset.action==='color'&&anchor.textContent)anchor.textContent='';
    }
    if(this.mirrorDialog){this.mirrorDialog.visible=visible&&this.mirrorPrompt&&this.mirror.visible;this.mirrorDialog.position.copy(this.mirror.position);this.mirrorDialog.position.y+=80*SCALE;}
    this.renderer.info.reset();this.effects.render(dt);if(dt>.045)this.slowFrames++;else this.slowFrames=Math.max(0,this.slowFrames-1);if(this.slowFrames>120&&this.quality==='high'){this.setQuality('standard');this.callbacks.onStatus('已自动切换标准画质，完整玩法不受影响');}
    if(dt>0)this.fps=this.fps*.95+(1/dt)*.05;if(this.time.value-this.statTime>1){this.statTime=this.time.value;const stats=this.getStats();this.callbacks.onStats?.(`${Math.round(this.fps)} FPS · ${stats.drawCalls} 次绘制 · ${(stats.triangles/1000).toFixed(0)}k 三角形 · ${stats.textures} 纹理`);}
  };
  private releaseObject(root:THREE.Object3D):void{
    const geometries=new Set<THREE.BufferGeometry>(),materials=new Set<THREE.Material>(),textures=new Set<THREE.Texture>(),skeletons=new Set<THREE.Skeleton>();
    root.traverse(o=>{
      if(o instanceof THREE.SkinnedMesh)skeletons.add(o.skeleton);
      if(o instanceof THREE.Mesh){geometries.add(o.geometry);for(const m of Array.isArray(o.material)?o.material:[o.material])materials.add(m);}
    });
    for(const m of materials){for(const v of Object.values(m))if(v instanceof THREE.Texture)textures.add(v);if(m instanceof THREE.ShaderMaterial)for(const u of Object.values(m.uniforms))if(u.value instanceof THREE.Texture)textures.add(u.value);}
    for(const skeleton of skeletons)skeleton.dispose();
    geometries.forEach(g=>g.dispose());materials.forEach(m=>m.dispose());textures.forEach(t=>{if(typeof ImageBitmap!=='undefined'&&t.image instanceof ImageBitmap)t.image.close();t.dispose();});
  }
  private unload():void{
    this.bridge=null;
    this.batched=[];
    this.fountains?.dispose();this.fountains=null;this.pendingPulse=null;
    this.scene.environment=null;this.environment?.dispose();this.environment=null;
    this.scheduled=[];this.following=null;this.cues=[];this.rig.clear();this.rigRest.clear();this.overrideIds=[];this.state=null;this.playbacks.length=0;for(const m of this.mixerList){m.stopAllAction();m.uncacheRoot(m.getRoot());}this.mixerList.length=0;this.idle=[];this.walk=[];
    this.releaseObject(this.world);this.releaseObject(this.player);this.releaseObject(this.mirror);
    for(const p of this.picks){p.geometry.dispose();p.removeFromParent();}this.picks.length=0;
    for(const prompt of [this.dialog,this.mirrorDialog])if(prompt){this.releaseObject(prompt);prompt.removeFromParent();}
    this.dialog=null;this.mirrorDialog=null;this.mirrorPrompt=false;
    for(const p of this.portals.values()){p.label.remove();this.releaseObject(p.mesh);p.mesh.removeFromParent();}this.portals.clear();
    for(const m of this.materials)m.dispose();this.materials.clear();
    this.world.clear();this.player.clear();this.mirror.clear();this.disposeLights();this.transforms.clear();this.gameObjects.clear();this.renderers.clear();this.baselines.clear();this.segments.count=0;this.joints.count=0;this.player.visible=true;this.busy=false;
  }
  private disposeLights():void{for(const object of this.lights.children)if(object instanceof THREE.Light&&'shadow'in object)(object as THREE.DirectionalLight).shadow?.dispose();this.lights.clear();}
  dispose():void{if(this.disposed)return;this.disposed=true;++this.generation;this.loadAbort?.abort();this.motion?.finish();cancelAnimationFrame(this.frame);this.unload();this.releaseObject(this.overlay);this.effects.dispose();this.renderer.dispose();window.removeEventListener('resize',this.resize);document.removeEventListener('visibilitychange',this.visibility);this.canvas.remove();this.labels.remove();}
}
