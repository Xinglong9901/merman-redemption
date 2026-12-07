import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { Pass, FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';

const vertexShader='varying vec2 vUv; void main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}';
export const legacyColor=(c:{r:number;g:number;b:number})=>new THREE.Color().setRGB(c.r,c.g,c.b,THREE.SRGBColorSpace);
// Gamma-domain reference samples from the published demo at 4:24, 5:52 and 7:52.
export const chapterLighting:Partial<Record<number,{background:[number,number,number];fill:number;vignette:number}>>={
  2:{background:[.6632,.6997,.8051],fill:.35,vignette:.2809},
  3:{background:[.2662,.5700,.3524],fill:0,vignette:.1982},
  5:{background:[.9070,.5488,.3590],fill:.50,vignette:.3941},
};
export function restoreStandardMaterial(material:THREE.MeshStandardMaterial):void{
  material.color.convertSRGBToLinear();material.emissive.convertSRGBToLinear();
  // Unity's reflection cubemap was specular-only; ambient diffuse is restored separately.
  material.onBeforeCompile=shader=>{shader.fragmentShader=shader.fragmentShader.replace('#include <lights_fragment_maps>',THREE.ShaderChunk.lights_fragment_maps.replace('iblIrradiance += getIBLIrradiance( geometryNormal );',''));};
  material.customProgramCacheKey=()=> 'merman-specular-environment-v1';
}

// The release used gamma-space, quarter-resolution glow, not HDR threshold bloom.
class LegacyBloomPass extends Pass {
  private a=new THREE.WebGLRenderTarget(1,1,{depthBuffer:false});
  private b=this.a.clone();
  private quad=new FullScreenQuad();
  iterations=8;
  private extract=new THREE.ShaderMaterial({uniforms:{tDiffuse:{value:null},threshold:{value:1},intensity:{value:1},bloomColor:{value:new THREE.Vector3(1,1,1)}},vertexShader,fragmentShader:`uniform sampler2D tDiffuse;uniform float threshold,intensity;uniform vec3 bloomColor;varying vec2 vUv;void main(){vec3 c=texture2D(tDiffuse,vUv).rgb;float l=dot(c,vec3(.22,.707,.071));gl_FragColor=vec4(bloomColor*max(c*(l-(1.-threshold))*intensity,vec3(0.)),1.);}`});
  private blur=new THREE.ShaderMaterial({uniforms:{tDiffuse:{value:null},direction:{value:new THREE.Vector2()}},vertexShader,fragmentShader:`uniform sampler2D tDiffuse;uniform vec2 direction;varying vec2 vUv;void main(){vec3 c=texture2D(tDiffuse,vUv).rgb*.227027027;c+=(texture2D(tDiffuse,vUv+direction*1.3846153846).rgb+texture2D(tDiffuse,vUv-direction*1.3846153846).rgb)*.3162162162;c+=(texture2D(tDiffuse,vUv+direction*3.2307692308).rgb+texture2D(tDiffuse,vUv-direction*3.2307692308).rgb)*.0702702703;gl_FragColor=vec4(c,1.);}`});
  // The exhibit holds the last visible release frame during its fade. Keep menu and next-button whites outside this pass.
  private combine=new THREE.ShaderMaterial({uniforms:{tDiffuse:{value:null},glow:{value:null},chapterFour:{value:false}},vertexShader,fragmentShader:`uniform sampler2D tDiffuse,glow;uniform bool chapterFour;varying vec2 vUv;void main(){vec3 color=texture2D(tDiffuse,vUv).rgb+texture2D(glow,vUv).rgb; if(chapterFour) color=max(vec3(0.),color*vec3(.55,.487,.459)-vec3(.19,.099,.059));gl_FragColor=vec4(color,1.);}`});
  configure(data:any,chapter:number):void{this.combine.uniforms.chapterFour.value=chapter===4;this.enabled=!!data;if(!data)return;this.extract.uniforms.threshold.value=data.threshold;this.extract.uniforms.intensity.value=data.intensity;const c=data.bloomColor;this.extract.uniforms.bloomColor.value.set(c.r,c.g,c.b);this.iterations=Math.min(8,data.blurIterations??8);}
  override setSize(w:number,h:number):void{this.a.setSize(Math.max(1,Math.floor(w/4)),Math.max(1,Math.floor(h/4)));this.b.setSize(this.a.width,this.a.height);}
  override render(renderer:THREE.WebGLRenderer,write:THREE.WebGLRenderTarget,read:THREE.WebGLRenderTarget):void{
    this.extract.uniforms.tDiffuse.value=read.texture;this.quad.material=this.extract;renderer.setRenderTarget(this.a);this.quad.render(renderer);this.quad.material=this.blur;
    for(let i=0;i<this.iterations;i++){this.blur.uniforms.tDiffuse.value=this.a.texture;this.blur.uniforms.direction.value.set(1/this.a.width,0);renderer.setRenderTarget(this.b);this.quad.render(renderer);this.blur.uniforms.tDiffuse.value=this.b.texture;this.blur.uniforms.direction.value.set(0,1/this.a.height);renderer.setRenderTarget(this.a);this.quad.render(renderer);}
    this.combine.uniforms.tDiffuse.value=read.texture;this.combine.uniforms.glow.value=this.a.texture;this.quad.material=this.combine;renderer.setRenderTarget(this.renderToScreen?null:write);this.quad.render(renderer);
  }
  override dispose():void{this.a.dispose();this.b.dispose();this.extract.dispose();this.blur.dispose();this.combine.dispose();this.quad.dispose();}
}

export class LegacyEffects {
  readonly composer:EffectComposer;
  private bloom=new LegacyBloomPass();
  private overlay:ShaderPass;
  private gradient:THREE.Texture;
  private disposed=false;
  constructor(renderer:THREE.WebGLRenderer,scene:THREE.Scene,camera:THREE.Camera){
    this.composer=new EffectComposer(renderer);this.composer.addPass(new RenderPass(scene,camera));this.composer.addPass(new OutputPass());
    // Sample the recovered gradient in the old gamma domain, without conversion.
    this.gradient=new THREE.DataTexture(new Uint8Array([0,0,0,255]),1,1);this.gradient.needsUpdate=true;
    new THREE.TextureLoader().load(`${import.meta.env.BASE_URL}assets/campaign/night_gradient.png`,texture=>{if(this.disposed){texture.dispose();return;}this.gradient.dispose();this.gradient=texture;this.overlay.uniforms.gradient.value=texture;});
    this.overlay=new ShaderPass({uniforms:{tDiffuse:{value:null},gradient:{value:this.gradient},amount:{value:0},vignette:{value:0},maximum:{value:0},mode:{value:5}},vertexShader,
      fragmentShader:`uniform sampler2D tDiffuse,gradient;uniform float amount,vignette,maximum;uniform int mode;varying vec2 vUv;float soft(float c,float t){return t>.5?c*(1.-(1.-c)*(1.-2.*t)):1.-(1.-c)*(1.-2.*c*t);}void main(){vec3 c=texture2D(tDiffuse,vUv).rgb,t=texture2D(gradient,vUv).rgb;vec3 b=mode==5?1.-(1.-c)*(1.-t):(mode==9?vec3(soft(c.r,t.r),soft(c.g,t.g),soft(c.b,t.b)):min(c,t));c=mix(c,b,amount);vec2 d=(vUv-.5)*2.;c*=max(0.,1.-dot(d,d)*maximum*vignette);gl_FragColor=vec4(c,1.);}`});
    this.composer.addPass(this.overlay);this.composer.addPass(this.bloom);
  }
  configure(data:any[],chapter:number):void{this.bloom.configure(data.find(p=>p.script==='MarvelousBloom'&&p.activeInHierarchy&&p.unity.m_Enabled)?.unity,chapter);const overlay=data.find(p=>p.script==='ScreenTextureBlend'&&p.activeInHierarchy&&p.unity.m_Enabled)?.unity;this.overlay.enabled=!!overlay;if(overlay){this.overlay.uniforms.amount.value=overlay.blendIntensity;this.overlay.uniforms.vignette.value=chapter===4?.24:(chapterLighting[chapter]?.vignette??(overlay.vignetteIntensity*overlay.vignetteMaxValue));this.overlay.uniforms.maximum.value=1;this.overlay.uniforms.mode.value=overlay.blendMode;}}
  resize(w:number,h:number,ratio:number):void{this.composer.setPixelRatio(ratio);this.composer.setSize(w,h);}
  render(delta:number):void{this.composer.render(delta);}
  dispose():void{this.disposed=true;for(const pass of this.composer.passes)pass.dispose();this.composer.dispose();this.gradient.dispose();}
}

export function waterMaterial(original:THREE.Material,clock:{value:number},chapter:number):THREE.ShaderMaterial{
  const props=original.userData.unityProperties??{},floats=Object.fromEntries(props.m_Floats??[]),colors=Object.fromEntries(props.m_Colors??[]);
  const color=(name:string,fallback:number)=>{
    const value=colors[name]?legacyColor(colors[name]):new THREE.Color(fallback);
    if(chapter===3&&(name==='_TopColor'||name==='_AmbientColor'))value.multiplyScalar(.45);
    if(chapter===5&&original.name==='WaterBox_blue'&&(name==='_TopColor'||name==='_AmbientColor'))value.multiply(new THREE.Color(1.79,.917,.843));
    return value;
  };
  return new THREE.ShaderMaterial({name:original.name,userData:original.userData,transparent:true,depthWrite:false,side:THREE.FrontSide,
    uniforms:{time:clock,opacity:{value:floats._Opacity??.68},magnitude:{value:floats._Magnitude??4},frequency:{value:floats._Frequency??25},wavelength:{value:floats._Wavelength??5.18},top:{value:color('_TopColor',0x339bc5)},front:{value:color('_FrontColor',0x3ea2b0)},right:{value:color('_RightColor',0x96e2ff)},ambient:{value:color('_AmbientColor',0)},ambientPower:{value:floats._AmbientPower??0},rim:{value:color('_RimColor',0)},rimPower:{value:floats._RimPower??0}},
    vertexShader:`uniform float time,magnitude,frequency,wavelength;varying vec3 vNormal,vView;void main(){vec3 p=position;if(p.y>=.9)p.y+=(sin(frequency*time/20.+(p.x+p.y-p.z)*wavelength)+1.)*magnitude/50.;vNormal=normalize(mat3(modelMatrix)*normal);vec4 world=modelMatrix*vec4(p,1.);vView=cameraPosition-world.xyz;gl_Position=projectionMatrix*viewMatrix*world;}`,
    fragmentShader:`uniform vec3 top,front,right,ambient,rim;uniform float opacity,ambientPower,rimPower;varying vec3 vNormal,vView;void main(){vec3 n=normalize(vNormal),weights=max(vec3(0.),1.-acos(clamp(vec3(n.x,n.y,n.z),-1.,1.))/1.5707963);vec3 c=right*weights.x+top*weights.y+front*weights.z+ambient*ambientPower+rim*(1.-weights.x-weights.y-weights.z)*rimPower;gl_FragColor=vec4(c,opacity);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }`,
  });
}

export function gradientMaterial(original:THREE.Material,chapter:number):THREE.ShaderMaterial{
  const props=original.userData.unityProperties??{},f=Object.fromEntries(props.m_Floats??[]),c=Object.fromEntries(props.m_Colors??[]),keys=original.userData.unityKeywords??'';
  const raw=(name:string,fallback=1)=>c[name]?new THREE.Vector3(c[name].r,c[name].g,c[name].b):new THREE.Vector3(fallback,fallback,fallback);
  const top=raw('_MainColor'),near=keys.includes('USE_GRADIENT')?raw('_MainColorBottom'):top;
  const calibration=chapterLighting[chapter];if(calibration&&keys.includes('USE_GRADIENT'))top.fromArray(calibration.background);
  return new THREE.ShaderMaterial({name:original.name,userData:original.userData,side:original.side,uniforms:{farColor:{value:top},nearColor:{value:near},fadeStart:{value:f._GradientStartY??0},fadeLength:{value:f._GradientHeight??1},rim:{value:raw('_RimColor')},rimPower:{value:f._RimPower??1},light:{value:new THREE.Vector3(f._RightLight??.9,f._TopLight??1,f._FrontLight??.7)},ambient:{value:raw('_AmbientColor',0)},ambientPower:{value:f._AmbientPower??0}},
    vertexShader:`varying vec3 n;varying float depth;void main(){depth=1.-uv.y;n=normalize(mat3(modelMatrix)*normal);gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
    fragmentShader:`uniform vec3 nearColor,farColor,rim,light,ambient;uniform float rimPower,ambientPower,fadeStart,fadeLength;varying vec3 n;varying float depth;void main(){vec3 weights=max(vec3(0.),1.-acos(clamp(normalize(n),-1.,1.))/1.5707963);float rest=1.-weights.x-weights.y-weights.z;float fade=clamp((depth-fadeStart)/max(fadeLength,.001),0.,1.);vec3 surface=nearColor*(dot(light,weights)+rim*rest*rimPower)+ambient*ambientPower;vec3 gammaColor=mix(surface,farColor,fade);gl_FragColor=vec4(mix(gammaColor*.0773993808,pow((gammaColor+.055)/1.055,vec3(2.4)),step(vec3(.04045),gammaColor)),1.);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }`});
}
