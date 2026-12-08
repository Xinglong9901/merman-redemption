import { SoundEngine } from '../audio/SoundEngine';
const BASE=`${import.meta.env.BASE_URL}assets/campaign/`;
type Entry={name?:string;file:string;kind:string};
export class CampaignAudio {
  private background=new Audio();private effects=new Set<HTMLAudioElement>();private muted=false;private paused=false;private unlocked=false;
  private originals:Entry[]=[];private load:Promise<void>|null=null;private synth=new SoundEngine();private generation=0;
  unlock():void{this.unlocked=true;this.synth.unlock();void this.resume();}
  private async catalog():Promise<void>{this.load??=fetch(`${BASE}media.json`).then(r=>{if(!r.ok)throw Error('audio manifest');return r.json();}).then(entries=>{this.originals=entries;}).catch(()=>{});await this.load;}
  setMuted(value:boolean):void{this.muted=value;this.background.muted=value;this.synth.setMuted(value);for(const e of this.effects)e.muted=value;if(!value)void this.resume();}
  setPaused(value:boolean):void{this.paused=value;if(value){this.background.pause();for(const e of this.effects)e.pause();}else void this.resume();}
  private async resume():Promise<void>{if(this.unlocked&&!this.paused&&!this.muted&&this.background.src)try{await this.background.play();}catch{}}
  private async music(pattern:RegExp):Promise<void>{const generation=++this.generation;await this.catalog();if(generation!==this.generation)return;const entry=this.originals.find(e=>e.kind==='audio'&&pattern.test(e.name??''));if(!entry)return;this.background.pause();this.background.src=BASE+entry.file;this.background.loop=true;this.background.volume=.28;this.background.muted=this.muted;this.paused=false;await this.resume();}
  chapter(n:number):Promise<void>{return this.music(n===1?/Erik Satie/:n===2?/BGM_Level-2/:new RegExp(`^chapter ${n}$`));}
  cut(n:number):Promise<void>{return this.music(new RegExp(['第一关过场','第二关','第三关过场','第四关过场'][n-1]));}
  cue(id:string,sound=id):void{const pattern:Record<string,RegExp>={'river':/泉水/,'butterfly':/蝴蝶/,'boat-crossing':/坐船/,'lift-reveal':/吊臂/,'box-crossing':/箱子落下/,'blue-tree':/树长出来/,'green-tree':/树长出来/,'final-offering':/跳水/};const p=pattern[sound];if(!p||this.muted||this.paused||!this.unlocked)return;const entry=this.originals.find(e=>p.test(e.name??''));if(entry)this.playEffect(entry,.4);}
  effect(kind:'start'|'commit'|'undo'|'error'|'victory'):void{
    if(this.muted||this.paused||!this.unlocked)return;const pattern=kind==='start'?/拾色/:kind==='commit'?/放色/:null;const entry=pattern?this.originals.find(e=>e.name&&pattern.test(e.name)):null;
    if(!entry){this.synth.play(kind);return;}this.playEffect(entry,.45);
  }
  private playEffect(entry:Entry,volume:number):void{
    const audio=new Audio(BASE+entry.file);
    audio.volume=volume;this.effects.add(audio);
    const done=()=>this.releaseEffect(audio);
    audio.onended=done;audio.onerror=done;void audio.play().catch(done);
  }
  private releaseEffect(audio:HTMLAudioElement):void{
    if(!this.effects.delete(audio))return;
    audio.onended=null;audio.onerror=null;
    audio.pause();audio.removeAttribute('src');audio.load();
  }
  stopEffects():void{for(const audio of this.effects)this.releaseEffect(audio);}
  stopChapterMusic():void{
    ++this.generation;
    this.background.pause();
    this.background.removeAttribute('src');this.background.load();
  }
  dispose():void{++this.generation;this.stopEffects();this.background.pause();this.background.removeAttribute('src');this.background.load();}
}
