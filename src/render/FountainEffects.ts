import * as THREE from 'three';

type Range = [number, number];
type ColorKey = [number, [number, number, number]];
const enum Layer { Sparkle, Star, Glow, Nova, Ring, FloorGlow }
interface Emitter {
  life: Range; speed: Range; size: Range; radius: number; rate: number; burst: number;
  alpha: Range[]; scaleCurve: Range[]; color: ColorKey[]; startColor: [number,number,number,number];
}
export interface FountainSite { id: string; point: THREE.Vector3; mask: number; source: boolean }
interface Stream { site: FountainSite; since: number; burst: boolean; seed: number }
const UNIT = 0.04 * 20;
// Compensate for additive overlap in the WebGL render. Keep the expanding rim
// brighter than the sparks and the floor glow, as in the city recording.
const OPACITY = [1,1,1,.43,1.2,.4];
const catalogURL = import.meta.env.BASE_URL + 'assets/campaign/flow-effects/';
const mix = THREE.MathUtils.lerp;

function noise(seed: number): number {
  let h = Math.imul(seed ^ (seed >>> 16), 0x45d9f3b);
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b);
  return ((h ^ (h >>> 16)) >>> 0) / 0x100000000;
}

function curve(keys: Range[], t: number): number {
  for (let i=1; i<keys.length; i++) if (t<=keys[i][0]) {
    const a=keys[i-1], b=keys[i];
    return mix(a[1],b[1],THREE.MathUtils.clamp((t-a[0])/(b[0]-a[0] || 1),0,1));
  }
  return keys[keys.length-1]?.[1] ?? 1;
}

function colorAt(keys: ColorKey[], t: number, out: THREE.Color): THREE.Color {
  for(let i=1;i<keys.length;i++) if(t<=keys[i][0]){
    const [t0,a]=keys[i-1], [t1,b]=keys[i], u=THREE.MathUtils.clamp((t-t0)/(t1-t0||1),0,1);
    return out.setRGB(mix(a[0],b[0],u),mix(a[1],b[1],u),mix(a[2],b[2],u));
  }
  return out.fromArray(keys[keys.length-1][1]);
}

export class FountainEffects {
  readonly group = new THREE.Group();
  private readonly sustained = new Map<string,Stream>();
  private burst: Stream | null = null;
  private readonly color = new THREE.Color();
  private count = 0;
  private readonly geo = new THREE.InstancedBufferGeometry();
  private readonly shader: THREE.ShaderMaterial;
  private readonly mesh: THREE.Mesh;
  private centers!: THREE.InstancedBufferAttribute;
  private sizes!: THREE.InstancedBufferAttribute;
  private frames!: THREE.InstancedBufferAttribute;
  private colors!: THREE.InstancedBufferAttribute;
  private constructor(private readonly atlas: THREE.Texture, private readonly catalog: Record<string,Emitter[]>, private chapter:number, maxSites:number) {
    const plane = new THREE.PlaneGeometry(1,1);
    this.geo.index = plane.index; this.geo.attributes = plane.attributes;
    this.shader = new THREE.ShaderMaterial({uniforms:{atlas:{value:atlas}}, transparent:true, depthWrite:false, side:THREE.DoubleSide, forceSinglePass:true, blending:THREE.AdditiveBlending,
      vertexShader:`attribute vec3 center;attribute vec2 extent;attribute vec4 tile,tint;varying vec2 coord;varying vec4 shade;
      void main(){coord=vec2((tile.x+uv.x*tile.z)/1024.0,1.0-(tile.y+(1.0-uv.y)*tile.w)/512.0);shade=tint;
        vec4 view=viewMatrix*vec4(center,1.);
        if(extent.y>.5){view+=viewMatrix*vec4(position.x*extent.x,0.,position.y*extent.x,0.);}
        else{view.xy+=position.xy*extent.x;}gl_Position=projectionMatrix*view;}`,
      fragmentShader:`uniform sampler2D atlas;varying vec2 coord;varying vec4 shade;
      void main(){vec4 texel=texture2D(atlas,coord);gl_FragColor=vec4(2.*texel.rgb*shade.rgb,texel.a*shade.a);
        #include <colorspace_fragment>
      }`});
    this.mesh=new THREE.Mesh(this.geo,this.shader);this.mesh.frustumCulled=false;this.mesh.renderOrder=8;this.group.add(this.mesh);
    this.allocate(maxSites*80+47);this.geo.instanceCount=0;this.mesh.visible=false;
  }

  static async load(chapter:number,maxSites:number,signal?:AbortSignal):Promise<FountainEffects>{
    const [catalog,atlas]=await Promise.allSettled([
      fetch(catalogURL+'emitters.json',{signal}).then(response=>{
        if(!response.ok)throw Error('无法加载泉眼粒子配置');
        return response.json() as Promise<Record<string,Emitter[]>>;
      }),
      this.loadAtlas(signal),
    ]);
    if(atlas.status==='rejected')throw atlas.reason;
    const texture=atlas.value;
    try{
      signal?.throwIfAborted();
      if(catalog.status==='rejected')throw catalog.reason;
      texture.colorSpace=THREE.SRGBColorSpace;texture.minFilter=THREE.LinearFilter;texture.generateMipmaps=false;
      return new FountainEffects(texture,catalog.value,chapter,maxSites);
    }catch(error){texture.dispose();throw error;}
  }

  private static async loadAtlas(signal?:AbortSignal):Promise<THREE.Texture>{
    const response=await fetch(catalogURL+'particles.png',{signal});
    if(!response.ok)throw Error('无法加载泉眼粒子贴图');
    const blob=await response.blob();
    signal?.throwIfAborted();
    const url=URL.createObjectURL(blob),image=new Image();
    try{
      await new Promise<void>((resolve,reject)=>{
        const cancel=()=>{image.removeAttribute('src');reject(signal!.reason);};
        signal?.addEventListener('abort',cancel,{once:true});
        image.onload=()=>{signal?.removeEventListener('abort',cancel);resolve();};
        image.onerror=()=>{signal?.removeEventListener('abort',cancel);reject(Error('泉眼粒子贴图解码失败'));};
        image.src=url;
      });
      signal?.throwIfAborted();
      const texture=new THREE.Texture(image);texture.needsUpdate=true;
      return texture;
    }finally{image.onload=null;image.onerror=null;URL.revokeObjectURL(url);}
  }

  sync(sites:FountainSite[],now:number):void {
    const active=new Set(sites.map(site=>site.id));
    for(const id of this.sustained.keys()) if(!active.has(id))this.sustained.delete(id);
    for(const site of sites){
      if(!this.sustained.has(site.id))this.sustained.set(site.id,{site,since:now,burst:false,seed:this.seed(site)});
    }
  }
  private seed(site:FountainSite):number {let seed=site.mask;for(const c of site.id)seed=Math.imul(seed,31)+c.charCodeAt(0)|0;return seed;}
  pulse(site:FountainSite,now:number):void{this.burst={site,since:now,burst:true,seed:this.seed(site)};}
  clearBursts():void{this.burst=null;}

  private allocate(size:number):void{

    const attr=(key:string,items:number)=>{
      const value=new THREE.InstancedBufferAttribute(new Float32Array(size*items),items).setUsage(THREE.DynamicDrawUsage);
      this.geo.setAttribute(key,value);return value;
    };
    this.centers=attr('center',3);this.sizes=attr('extent',2);this.frames=attr('tile',4);this.colors=attr('tint',4);
  }
  update(now:number):void{
    this.count=0;
    for(const s of this.sustained.values())this.emit(s,now);
    if(this.burst && now-this.burst.since>.61)this.clearBursts();
    if(this.burst)this.emit(this.burst,now);
    this.geo.instanceCount=this.count;this.mesh.visible=this.count>0;
    if(this.count)for(const attr of [this.centers,this.sizes,this.frames,this.colors]){attr.clearUpdateRanges();attr.addUpdateRange(0,this.count*attr.itemSize);attr.needsUpdate=true;}
  }
  private emit(stream:Stream,now:number):void{
    const {site,burst,seed}=stream,elapsed=now-stream.since,settings=this.catalog[site.mask];
    if(!settings)return;
    const raised=this.chapter===1||site.source;
    const height=raised===burst ? .20 : .80;
    const y=site.point.y+height-.08;
    for(let part=burst?Layer.Nova:Layer.Sparkle;part<=(burst?Layer.FloorGlow:Layer.Glow);part++){
      const e=settings[part],total=e.burst||Math.ceil(e.life[1]*e.rate);
      const latest=burst?total-1:Math.floor(elapsed*e.rate);
      for(let slot=Math.max(0,latest-total+1);slot<=latest;slot++){
        const k=(seed^Math.imul(part+1,15401)^Math.imul(slot+1,104729))|0;
        const age=burst?elapsed:elapsed-slot/e.rate,life=mix(e.life[0],e.life[1],noise(k));
        if(age<0||age>=life)continue;
        const t=age/life, theta=noise(k+1)*Math.PI*2;
        let r=Math.sqrt(noise(k+2))*e.radius*UNIT;
        const speed=mix(e.speed[0],e.speed[1],noise(k+3))*UNIT;
        let rise=0;
        if(part===Layer.Nova){r+=speed*age*.61;rise=speed*age*.09;}
        if(part===Layer.Sparkle||part===Layer.Star){rise=age*speed*(.55+.45*noise(k+4)); r+=age*speed*(part===Layer.Sparkle ? .38 : .13);}
        const i=this.count++;this.centers.setXYZ(i,site.point.x+r*Math.cos(theta),y+rise,site.point.z+r*Math.sin(theta));
        const size=mix(e.size[0],e.size[1],noise(k+5))*UNIT*curve(e.scaleCurve,t)*(part===Layer.Nova ? .72 : 1);
        this.sizes.setXY(i,size,part>=Layer.Ring?1:0);
        const tint=colorAt(e.color,t,this.color),c=e.startColor,alpha=c[3]*curve(e.alpha,t)*OPACITY[part];
        this.colors.setXYZW(i,tint.r*c[0],tint.g*c[1],tint.b*c[2],alpha);
        const ci=site.mask-1;
        if(part<=Layer.Star){const f=part===Layer.Sparkle?7:Math.min(7,Math.floor((t*2%1)*8));this.frames.setXYZW(i,ci*96+.5,f*34+.5,31,31);}
        else if(part===Layer.Nova){this.frames.setXYZW(i,ci*40+.5,441.5,31,31);}
        else if(part===Layer.Ring){const f=Math.floor(mix(.874286,.154286,t)*.5*16);this.frames.setXYZW(i,ci*144+f%4*34+.5,290+Math.floor(f/4)*34+.5,31,31);}
        else this.frames.setXYZW(i,320.5,441.5,63,63);
      }
    }
  }
  dispose():void{this.sustained.clear();this.clearBursts();this.group.removeFromParent();this.geo.dispose();this.shader.dispose();this.atlas.dispose();}
}

