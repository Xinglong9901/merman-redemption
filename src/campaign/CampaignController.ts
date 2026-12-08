import { STORY_PAGES, TUTORIAL_PAGES, type StoryPage } from '../content/story';
import teamPhoto from '../content/team-photo.jpg';
import { derive, expandStraightPath } from '../core/engine';
import { initialRuntime,normalizeGraph,reduceRuntime,type RuntimeAction,type RuntimeEvent } from './runtime';
import { CAMPAIGN_SAVE_KEY,OLD_SAVE_KEY,freshCampaign,migrateFirstLevel,parseCampaign,restoreRuntime } from './storage';
import { CHAPTERS,type CampaignSaveV2,type LevelDefinitionV2,type RuntimeLevel,type RuntimeState } from './types';
import { CampaignScene,FLOW_SYMBOLS } from '../render/CampaignScene';
import { CampaignAudio } from './audio';
import { readChapterAsset } from './chapterAsset';

interface Bundle {definition:LevelDefinitionV2;story:{page:number;title:boolean;text:string}[];stageDetails:any[];overrides:any;}
interface ChapterLoad {
  chapter:number;
  controller:AbortController;
  bundle:Promise<Bundle>;
  model:Promise<ArrayBuffer>;
  scene?:Promise<RuntimeLevel>;
  received:number;
  lastProgress:number;
}
const BASE=`${import.meta.env.BASE_URL}assets/campaign/`;
const readLocal=(key:string):string|null=>{try{return localStorage.getItem(key);}catch{return null;}};
export class CampaignController {
  private save:CampaignSaveV2=parseCampaign(readLocal(CAMPAIGN_SAVE_KEY));
  private readonly scene:CampaignScene;
  private readonly audio=new CampaignAudio();
  private readonly events=new AbortController();
  private bundle:Bundle|null=null;
  private level:RuntimeLevel|null=null;
  private state:RuntimeState|null=null;
  private modal=true;
  private busy=false;
  private disposed=false;
  private generation=0;
  private loading:ChapterLoad|null=null;
  private warmTimer=0;
  private endingVideo:HTMLVideoElement|null=null;
  private comic:HTMLImageElement|null=null;
  private toastTimer=0;
  private sequence=0;
  private resolvePages:(()=>void)|null=null;
  private pageKey:((event:KeyboardEvent)=>void)|null=null;
  private stagePlaying=false;
  private fade:Animation|null=null;
  private readonly overlay:HTMLElement;
  private readonly hud:HTMLElement;

  constructor(private root:HTMLElement){
    root.innerHTML=`<main class="game-shell campaign-shell">
      <section id="campaign-viewport" class="viewport"></section>
      <div id="campaign-hud" class="campaign-hud" hidden>
        <button id="settings-toggle" class="original-control gear" aria-label="设置" aria-expanded="false" aria-controls="game-settings"></button>
        <section id="game-settings" class="game-settings" aria-label="设置" hidden>
        <div class="settings-actions"><button id="restart" class="original-control setting-replay" aria-label="重新开始本章"></button><button id="menu-button" class="original-control setting-select" aria-label="返回选关"></button></div>
        </section>
        <details id="extra-controls"><summary>辅助操作</summary>
        <header class="campaign-header"><div><span id="chapter-number" class="eyebrow"></span><h1 id="chapter-name"></h1></div><div class="campaign-options"><button id="quality-button">画质</button><button id="help-button">帮助</button><button id="sound-button">♪ 声音</button></div></header>
        <aside class="campaign-progress"><span id="flow-color">水流 —</span><span id="sink-count"></span><span id="road-count"></span></aside>
        <div id="game-status" class="campaign-status" role="status" aria-live="polite"></div>
        <div class="campaign-bottom"><details id="navigation" class="accessible-navigation"><summary>道路导航</summary><div id="neighbors"></div><output id="render-stats" class="render-stats"></output></details>
        <nav class="campaign-toolbar" aria-label="引流操作"><button id="undo">撤销</button><button id="redo">重做</button><button id="cancel">取消路线</button><button id="context" class="primary-button">开始引流</button><button id="portal" hidden>穿过洞口 ◇</button></nav></div></details>
        <button id="scene-action" class="scene-action" hidden></button>
        <button id="original-next" class="demo-next" aria-label="查看第四章过场插画" hidden><span lang="en">next</span></button>
      </div>
      <section id="campaign-overlay" class="campaign-overlay" role="dialog" aria-modal="true" aria-label="游戏菜单"></section>
      <div id="campaign-toast" class="toast" role="status" aria-live="polite"></div>
      <div id="campaign-context-lost" class="context-lost" role="alert"><strong>图形显示暂时中断</strong><span>正在恢复。进度已经保存在本机。</span><button id="graphics-reload">重新加载画面</button></div>
    </main>`;
    this.overlay=this.el('campaign-overlay');this.hud=this.el('campaign-hud');
    this.scene=new CampaignScene(this.el('campaign-viewport'),{onCell:id=>void this.moveTo(id),actionAnchor:this.el('scene-action'),onStatus:text=>this.el('game-status').textContent=text,onStats:text=>this.el('render-stats').textContent=text,onContext:lost=>{this.el('campaign-context-lost').classList.toggle('is-visible',lost);this.scene.setEnabled(!lost&&!this.modal&&this.el('game-settings').hidden);}});
    this.audio.setMuted(this.save.muted);this.bind();this.menu();
  }
  private el<T extends HTMLElement=HTMLElement>(id:string):T{return this.root.querySelector(`#${id}`) as T;}
  private on(id:string,fn:()=>void):void{this.el(id).addEventListener('click',fn,{signal:this.events.signal});}
  private bind():void{
    this.on('graphics-reload',()=>{this.persist();location.reload();});
    const gear=this.el('settings-toggle'),events={signal:this.events.signal};
    let hold=0,held=false;
    const cancelHold=()=>window.clearTimeout(hold);
    gear.addEventListener('pointerdown',event=>{
      cancelHold();held=false;
      if(event.button===0)hold=window.setTimeout(()=>{held=true;this.toggleAuxiliary();},650);
    },events);
    for(const name of ['pointerup','pointercancel','pointerleave'])gear.addEventListener(name,cancelHold,events);
    this.events.signal.addEventListener('abort',cancelHold,{once:true});
    gear.addEventListener('contextmenu',event=>event.preventDefault(),events);
    this.on('settings-toggle',()=>{if(!held)this.toggleSettings(this.el('game-settings').hidden);held=false;});
    this.on('scene-action',()=>{if(this.el('scene-action').dataset.action==='portal')this.el('portal').click();else void this.contextAction();});
    this.on('original-next',()=>{
      if(this.level?.definition.completion!=='exhibit'||!this.state||this.busy||this.modal)return;
      this.state={...this.state,seen:[...this.state.seen,'chapter-cut']};
      this.save.unlocked=5;this.persist();void this.showChapterCut(4);
    });
    this.on('menu-button',()=>{if(!this.busy)this.menu();});this.on('help-button',()=>void this.help());
    this.on('sound-button',()=>{this.save.muted=!this.save.muted;this.audio.setMuted(this.save.muted);this.el('sound-button').textContent=this.save.muted?'∅ 静音':'♪ 声音';this.persist();});
    this.on('quality-button',()=>{this.scene.setQuality(this.scene.getQuality()==='high'?'standard':'high');this.toast(`已切换${this.scene.getQuality()==='high'?'高':'标准'}画质`);});
    for(const [id,type]of [['undo','Undo'],['redo','Redo'],['cancel','CancelRoute']]as const)this.on(id,()=>void this.dispatch({type}));
    this.on('restart',()=>{if(!this.busy)void this.confirmReset('重新开始这一关？其他章节的进度会保留。').then(yes=>{if(yes)void this.dispatch({type:'Restart'});});});
    this.on('context',()=>void this.contextAction());
    this.on('portal',()=>{const edge=this.level?.definition.edges.find(e=>e.kind==='portal'&&e.from===this.state?.flow.playerCell);if(edge)void this.moveTo(edge.to);});
    window.addEventListener('keydown',this.key,{signal:this.events.signal});
    // Every accepted action is already saved. An inactive tab must not overwrite a newer journey on close/HMR.
    window.addEventListener('storage',event=>{if(event.key!==CAMPAIGN_SAVE_KEY)return;++this.generation;this.resolvePages?.();this.stopVideo();this.save=parseCampaign(event.newValue);this.state=null;this.level=null;this.bundle=null;this.busy=false;this.stagePlaying=false;this.audio.setPaused(true);this.menu();this.toast('另一页面更新了进度，请从选关继续最新旅途。');},{signal:this.events.signal});
    document.addEventListener('visibilitychange',()=>{
      const ending=this.overlay.matches('.ending-surface,.conclusion-surface')&&!this.overlay.hidden;
      this.audio.setPaused(document.hidden||ending);
    },{signal:this.events.signal});
  }
  private toggleSettings(open:boolean):void{
    this.el('game-settings').hidden=!open;
    this.el('settings-toggle').setAttribute('aria-expanded',String(open));
    this.scene.setEnabled(!open&&!this.modal&&!this.busy);
    this.el<HTMLDetailsElement>('extra-controls').open=false;
    if(open)this.el('restart').focus({preventScroll:true});
  }
  private toggleAuxiliary():void{
    if(this.busy||this.modal||this.level?.definition.completion==='exhibit')return;
    const controls=this.el<HTMLDetailsElement>('extra-controls'),open=!controls.open;
    this.toggleSettings(false);controls.open=open;
    if(open)controls.querySelector('summary')?.focus();else this.scene.canvas.focus();
  }
  private setModal(value:boolean,sceneVisible=!value):void{this.modal=value;this.overlay.hidden=!value;this.overlay.inert=!value;this.hud.inert=value;this.scene.setRendering(sceneVisible);this.toggleSettings(false);if(!value)this.scene.canvas.focus({preventScroll:true});}
  private menu():void{
    this.cancelLoading();
    this.stopVideo();
    this.audio.stopEffects();
    this.overlay.removeAttribute('aria-busy');
    this.fade?.cancel();this.fade=null;
    this.setModal(true);this.overlay.className='campaign-overlay menu-surface';
    const resumable=!!Object.keys(this.save.levels).length;
    this.overlay.innerHTML=`<article class="original-selection" aria-label="莫尔曼的救赎 · 选择章节">
      <div class="selection-monitor">${CHAPTERS.map((c,i)=>`<button data-chapter="${i+1}" class="chapter-hotspot" aria-label="第${i+1}章 ${c.title}" title="${c.title}"></button>`).join('')}</div>
      ${resumable||this.state?`<div class="journey-actions">${resumable?'<button id="journey-continue">继续旅途</button><button id="journey-new">重新开始</button>':''}${this.state?'<button id="journey-return">返回游戏</button>':''}</div>`:''}</article>`;
    if(resumable)this.el('journey-new').onclick=()=>void this.newJourney();
    if(resumable)this.el('journey-continue').onclick=()=>{
      this.audio.unlock();
      if(this.save.current===4&&this.save.levels['level-4']?.state?.seen?.includes('chapter-cut'))void this.showChapterCut(4);
      else void this.enter(this.save.current,true);
    };
    if(this.state)this.el('journey-return').onclick=()=>{this.cancelLoading();this.setModal(false);if(this.level?.definition.chapter===5)this.prepareEnding();};
    const prepare=(button:HTMLElement,chapter:number)=>{
      clearTimeout(this.warmTimer);
      this.warmTimer=window.setTimeout(()=>{
        if(button.isConnected&&this.overlay.classList.contains('menu-surface'))this.chapterLoad(chapter);
      },160);
    };
    const selections=this.overlay.querySelectorAll<HTMLButtonElement>('[data-chapter]');
    selections.forEach(b=>{
      b.onclick=()=>{clearTimeout(this.warmTimer);const chapter=Number(b.dataset.chapter);this.audio.unlock();if(chapter===1&&!this.save.prologueSeen)void this.prologue();else void this.enter(chapter,!this.save.completed.includes(chapter)&&!!this.save.levels[CHAPTERS[chapter-1].id]);};
    });
    this.overlay.querySelector<HTMLElement>('.chapter-hotspot')?.focus({preventScroll:true});
    for(const b of this.overlay.querySelectorAll<HTMLButtonElement>('[data-chapter],#journey-continue')){
      const chapter=b.dataset.chapter?Number(b.dataset.chapter):this.save.current;
      b.onfocus=()=>prepare(b,chapter);
      b.onpointerenter=e=>{if(e.pointerType==='mouse')prepare(b,chapter);};
      const cancelWarm=()=>clearTimeout(this.warmTimer);
      b.onpointerleave=cancelWarm;b.onblur=cancelWarm;
    }
  }
  private async newJourney():Promise<void>{
    const generation=this.generation;
    if(Object.keys(this.save.levels).length&&!await this.confirmReset('开始新的旅途会重置本浏览器中的五关进度。原版第一关存档仍保留。'))return;
    if(generation!==this.generation||this.disposed)return;
    this.audio.unlock();const muted=this.save.muted;this.state=null;this.level=null;this.bundle=null;this.save={...freshCampaign(),muted};this.persist();
    await this.prologue();
  }
  private async prologue():Promise<void>{
    const generation=this.generation;
    const pages=this.showPages(STORY_PAGES,'跳过序章');
    void this.prepareScene(this.chapterLoad(1));
    await pages;if(generation!==this.generation||this.disposed)return;this.save.prologueSeen=true;this.persist();await this.enter(1,false);
  }
  private confirmReset(message:string):Promise<boolean>{
    const wasModal=this.modal;this.setModal(true);this.overlay.className='campaign-overlay';this.overlay.innerHTML='<article class="conclusion-card"><h2>重新出发？</h2><p id="reset-description"></p><div class="menu-primary"><button id="reset-cancel">保留进度</button><button id="reset-confirm" class="primary-button">确认重新开始</button></div></article>';this.el('reset-description').textContent=message;
    return new Promise(resolve=>{this.el('reset-cancel').onclick=()=>{if(wasModal)this.menu();else this.setModal(false);resolve(false);};this.el('reset-confirm').onclick=()=>{this.setModal(false);resolve(true);};this.el('reset-cancel').focus();});
  }
  private cancelLoading():void{
    clearTimeout(this.warmTimer);
    this.loading?.controller.abort();
    this.loading=null;
    this.comic=null;
  }
  private chapterLoad(chapter:number):ChapterLoad{
    if(this.loading?.chapter===chapter)return this.loading;
    this.loading?.controller.abort();
    const controller=new AbortController(), {signal}=controller;
    const onProgress=(received:number)=>{
      const current=this.loading;
      if(current?.controller!==controller)return;
      const now=performance.now(),previous=current.received;
      current.received=received;
      if(now-current.lastProgress<160&&received>0&&previous!==0)return;
      current.lastProgress=now;
      const progress=this.el('chapter-download');
      if(progress)progress.textContent=this.downloadStatus(received);
    };
    const bundle=readChapterAsset<Bundle>(`${BASE}level${chapter}.json`,'json',{signal});
    const model=readChapterAsset(`${BASE}level${chapter}.glb`,'arrayBuffer',{signal,onProgress});
    // These requests can settle during the preceding story, before enter() observes them.
    void bundle.catch(()=>{});void model.catch(()=>{});
    return this.loading={chapter,controller,bundle,model,received:0,lastProgress:0};
  }
  private prepareScene(load:ChapterLoad):Promise<RuntimeLevel>{
    if(!load.scene){
      load.scene=load.bundle.then(async bundle=>{
        const {signal}=load.controller;
        signal.throwIfAborted();
        const level=normalizeGraph(bundle.definition);
        await this.scene.load(level,load.model,signal);
        signal.throwIfAborted();
        this.scene.applyOverrides(bundle.overrides);
        this.scene.finalizeStatics();
        return level;
      });
      void load.scene.catch(()=>{});
    }
    return load.scene;
  }
  private downloadStatus(bytes:number):string{
    return bytes>0?`已读取场景数据 ${(bytes/1048576).toFixed(2)} MB`:'正在读取场景数据…';
  }
  private showChapterWait(chapter:number,resume:boolean):void{
    this.overlay.className='campaign-overlay chapter-wait';
    this.overlay.innerHTML=`<article class="loading-card"><p>正在进入第 ${chapter} 章「${CHAPTERS[chapter-1].title}」</p><p id="chapter-download"></p><div class="menu-primary"><button id="load-retry">重新加载</button><button id="load-menu">返回选关</button></div></article>`;
    const bytes=this.loading?.chapter===chapter?this.loading.received:0;
    this.el('chapter-download').textContent=this.downloadStatus(bytes);
    this.el('load-retry').onclick=()=>{this.cancelLoading();void this.enter(chapter,resume);};
    this.el('load-menu').onclick=()=>{++this.generation;this.busy=false;this.menu();};
  }
  private async enter(chapter:number,resume:boolean):Promise<void>{
    const generation=++this.generation;
    clearTimeout(this.warmTimer);
    this.busy=true;this.setModal(true);this.hud.hidden=true;this.audio.stopEffects();
    this.bundle=null;this.level=null;this.state=null;this.comic=null;
    this.showChapterWait(chapter,resume);
    const load=this.chapterLoad(chapter);
    try{
      const scene=this.prepareScene(load);
      const story=load.bundle.then(async bundle=>{
        if(generation!==this.generation||this.disposed||this.loading!==load)return bundle;
        const title=bundle.story.find(page=>page.title);
        if(!resume&&title){
          await this.textPages([title.text],'进入关卡');
          if(this.loading===load&&generation===this.generation)this.showChapterWait(chapter,resume);
        }
        return bundle;
      });
      const [level,bundle]=await Promise.all([scene,story]);
      if(generation!==this.generation||this.disposed)return;
      this.loading=null;
      this.bundle=bundle;this.level=level;
      const saved=this.save.levels[level.definition.id];
      this.state=resume&&saved?.revision===level.definition.revision?restoreRuntime(level,saved.state):null;
      if(!this.state&&resume&&chapter===1)this.state=migrateFirstLevel(level,readLocal(OLD_SAVE_KEY));
      this.state??=initialRuntime(level);const resumed=reduceRuntime(level,this.state,{type:'Resume'});if(resumed.ok)this.state=resumed.state;this.save.current=chapter;this.busy=false;this.hud.hidden=false;
      this.scene.restoreMechanisms(this.state);this.scene.setState(this.state);this.update();this.persist();void this.audio.chapter(chapter);
      this.overlay.removeAttribute('aria-busy');
      this.setModal(false);
      if(chapter===5)this.prepareEnding();
      if(!resume&&!matchMedia('(prefers-reduced-motion: reduce)').matches)this.scene.canvas.animate([{opacity:0},{opacity:1}],{duration:350});
      if(chapter===4)this.comicImage(4);
      if(this.state.pending)await this.handle({type:'cue',id:this.state.pending});
      else if(this.state.flow.phase==='victory')await this.finishChapter();
    }catch(error){if(generation!==this.generation||this.disposed)return;this.cancelLoading();this.resolvePages?.();this.busy=false;this.setModal(true);this.overlay.removeAttribute('aria-busy');this.overlay.className='campaign-overlay';this.overlay.innerHTML='<article class="loading-card"><h2>场景暂时没有加载成功</h2><p id="load-error"></p><button id="load-retry" class="primary-button">重试这一关</button><button id="load-menu">返回选关</button></article>';this.el('load-error').textContent=error instanceof Error?error.message:'请检查网络连接';this.el('load-retry').onclick=()=>void this.enter(chapter,resume);this.el('load-menu').onclick=()=>this.menu();}
  }
  private async moveTo(to:string):Promise<void>{
    if(!this.level||!this.state||this.busy||this.modal||this.level.definition.completion==='exhibit')return;
    if(to===this.state.flow.playerCell){await this.contextAction();return;}
    const from=this.state.flow.playerCell,path=expandStraightPath(this.level.normalized,from,to);if(!path.ok){this.toast(path.error.message);return;}
    let visible=this.state;const level=this.level;
    await this.dispatch({type:'MoveStraight',to},async approach=>this.scene.animatePath(from,path.cells.slice(0,path.cells.indexOf(this.state!.flow.playerCell)+1),cell=>{
      const step=reduceRuntime(level,visible,{type:'MoveOne',to:cell});if(step.ok){
        visible=step.state;this.scene.setState(visible,false);
        for(const event of step.events)if((event.type==='cue'||event.type==='cue-reverted')&&event.id==='blue-tree')approach(event.id,event.type);
      }
    },approach));
  }
  private async contextAction():Promise<void>{
    if(!this.level||!this.state)return;const flow=this.state.flow,source=this.level.normalized.sourceByCell.get(flow.playerCell),sink=this.level.normalized.sinkByCell.get(flow.playerCell);
    if(!flow.activeRoute&&source&&!flow.usedSourceIds.includes(source.id))await this.dispatch({type:'StartRoute',sourceId:source.id});
    else if(flow.activeRoute&&sink)await this.dispatch({type:'CommitAtSink',sinkId:sink.id});
  }
  private async dispatch(action:RuntimeAction,animate?:(approach:(id:string,type?:'cue'|'cue-reverted')=>void)=>Promise<void>):Promise<void>{
    if(!this.level||!this.state||this.busy||this.modal)return;const result=reduceRuntime(this.level,this.state,action);
    if(!result.ok){this.toast(result.error.message);this.audio.effect('error');return;}
    const generation=this.generation;this.state=result.state;this.busy=true;if(!animate)this.scene.setState(this.state);this.update();this.persist();
    if(['Undo','Redo','Restart','CancelRoute'].includes(action.type)){this.scene.clearFlowPulses();this.audio.stopEffects();this.scene.restoreMechanisms(this.state);this.audio.effect('undo');}
    const played = new Set<RuntimeEvent>();
    const approach = (id:string,type:'cue'|'cue-reverted'='cue') => {
      if (generation !== this.generation || this.disposed) return;
      const event = result.events.find(e => !played.has(e) && e.type === type && 'id' in e && e.id === id);
      if (event) { played.add(event); void this.handle(event); }
    };
    try{if(animate)await animate(approach);}finally{if(generation===this.generation){this.busy=false;this.scene.setState(this.state);this.update();}}
    if(generation!==this.generation)return;
    for(const event of result.events){if(generation!==this.generation||this.disposed)return;if(played.has(event))continue;await this.handle(event);}
  }
  private async handle(event:RuntimeEvent):Promise<void>{
    if(event.type==='cue-reverted'){this.scene.resetPassive(event.id);return;}
    if(event.type==='route-started')this.audio.effect('start');
    if(event.type==='route-committed'){
      this.scene.pulseSink(event.sinkId);
      this.audio.effect('commit');
    }
    if(event.type==='cue'){
      if(event.id==='truth'){const generation=this.generation;await this.dialogue(1);if(generation!==this.generation||!this.state||!this.level)return;const result=reduceRuntime(this.level,this.state,{type:'CompleteCue',id:'truth'});if(result.ok)this.state=result.state;this.setModal(false);this.update();this.persist();return;}
      if(event.id==='blue-tree'||this.level?.definition.stages.find(s=>s.id===event.id)?.passive){this.scene.playPassive(event.id);this.audio.cue(event.id);return;}
      await this.playStage(event.id);
    }
    if(event.type==='level-won')await this.finishChapter();
  }
  private async playStage(id:string):Promise<void>{
    if(!this.state||!this.level||this.stagePlaying)return;this.stagePlaying=true;this.busy=true;this.scene.setEnabled(false);this.update();
    const generation=this.generation,chapter=this.level.definition.chapter,stage=this.level.definition.stages.find(s=>s.id===id)!,detail=this.bundle?.stageDetails.find(s=>s.id===id);
    try{
      if(detail?.endsLevel&&chapter<CHAPTERS.length){
        this.comicImage(chapter);
        this.chapterLoad(chapter+1);
      }
      const duration=detail?.seconds??(id==='final-offering'?8:id==='restoration'?8:1.2);
      const dialogues:Promise<void>[]=[];const requested=new Set<number>();
      const narrate=(page:number)=>{if(generation!==this.generation||this.disposed||requested.has(page))return;requested.add(page);dialogues.push(this.dialogue(page,(id==='restoration'&&chapter===2)||(id==='green-tree')?4:page));};
      this.audio.cue(id,id==='restoration'&&chapter===1?'river':id==='restoration'&&chapter===2?'butterfly':id);
      const movie=this.scene.cue(id,duration,stage.transportTo,narrate);
      if(id.startsWith('city-narrative-'))narrate((detail?.narrativeIndex??0)+1);
      await movie;if(generation!==this.generation)return;
      if(detail?.endsLevel){
        if(!matchMedia('(prefers-reduced-motion: reduce)').matches){
          this.fade=this.scene.canvas.animate([{opacity:1},{opacity:0}],{duration:450,fill:'forwards'});
          try{await this.fade.finished;}catch{}
        }
        if(generation!==this.generation||this.disposed)return;
        this.resolvePages?.();
      }
      await Promise.all(dialogues);if(generation!==this.generation)return;
      const result=reduceRuntime(this.level,this.state,{type:'CompleteCue',id});
      if(!result.ok){this.toast(result.error.message);return;}this.state=result.state;this.scene.setState(this.state);this.persist();
      this.stagePlaying=false;this.busy=false;this.setModal(false);this.update();for(const event of result.events){if(generation!==this.generation||this.disposed)return;await this.handle(event);}
    }finally{if(generation===this.generation){this.stagePlaying=false;this.busy=false;this.update();}}
  }
  private async finishChapter():Promise<void>{
    if(!this.level)return;const chapter=this.level.definition.chapter;
    this.audio.stopEffects();
    this.save.completed=[...new Set([...this.save.completed,chapter])];
    this.save.unlocked=Math.min(5,Math.max(this.save.unlocked,chapter+1));this.persist();
    this.fade?.cancel();this.fade=null;
    if(chapter===5){await this.ending();return;}
    this.showChapterCut(chapter);
  }
  private comicImage(chapter:number):HTMLImageElement{
    if(this.comic?.dataset.chapter===String(chapter))return this.comic;
    const image=new Image();
    image.dataset.chapter=String(chapter);
    image.fetchPriority='high';image.decoding='async';
    image.alt=`第${chapter}章原版过场插画`;
    image.src=BASE+(chapter===1?'chapter1-5.webp':`chapter${chapter}-2.webp`);
    void image.decode().catch(()=>{});
    return this.comic=image;
  }
  private showChapterCut(chapter:number):void{
    this.setModal(true);this.overlay.className='campaign-overlay chapter-cut';
    const image=this.comicImage(chapter);
    this.overlay.innerHTML=`<article class="comic-page" data-chapter="${chapter}"><progress id="chapter-loading" aria-label="下一章准备中"></progress><button id="next-chapter" class="original-control comic-next" aria-label="前往${CHAPTERS[chapter].title}"></button></article>`;
    const next=this.el<HTMLButtonElement>('next-chapter'),bar=this.el<HTMLProgressElement>('chapter-loading');
    bar.before(image);
    next.onclick=()=>void this.enter(chapter+1,false);
    next.focus({preventScroll:true});
    void this.audio.cut(chapter);
    const ready=()=>{bar.value=1;};
    void this.prepareScene(this.chapterLoad(chapter+1)).then(ready,()=>{bar.hidden=true;});
  }
  private prepareEnding():HTMLVideoElement{
    if(this.endingVideo)return this.endingVideo;
    const video=document.createElement('video');
    video.id='ending-video';video.playsInline=true;video.preload='auto';
    video.setAttribute('aria-label','莫尔曼的救赎原版结局影片');
    const connection=(navigator as Navigator & {connection?:{saveData?:boolean;downlink?:number}}).connection;
    const samples=performance.getEntriesByName(new URL(BASE+'level5.glb',document.baseURI).href) as PerformanceResourceTiming[];
    const model=samples.filter(entry=>entry.transferSize>300&&entry.encodedBodySize>0&&entry.duration>0).at(-1);
    const measuredMbps=model?model.encodedBodySize*8/(model.duration*1000):Infinity;
    // Leave room on the connection for the chapter music and short throughput dips.
    const lite=connection?.saveData||Math.min(measuredMbps,connection?.downlink??Infinity)<2;
    video.src=BASE+(lite?'ending-lite.mp4':'ending.mp4?v=914db0dd');
    video.load();
    return this.endingVideo=video;
  }
  private async ending():Promise<void>{
    const generation=this.generation;
    this.setModal(true);this.audio.stopChapterMusic();this.audio.setPaused(true);this.overlay.className='campaign-overlay ending-surface';
    this.overlay.innerHTML='<article><p id="ending-status" role="status"></p></article>';
    const status=this.el('ending-status'),video=this.prepareEnding();
    status.before(video);video.muted=this.save.muted;
    let finished=false;const done=(watched:boolean)=>{if(finished||generation!==this.generation||this.disposed)return;finished=true;this.stopVideo();if(watched){this.save.endingSeen=true;this.persist();}void this.conclusion();};
    const buffering=()=>{if(!video.error&&!status.querySelector('button'))status.textContent='影片缓冲中…';};
    video.onwaiting=buffering;
    video.onplaying=()=>status.replaceChildren();
    if(video.readyState < HTMLMediaElement.HAVE_FUTURE_DATA)buffering();
    video.onended=()=>done(true);
    const failed=()=>{
      if(generation!==this.generation||this.disposed||finished)return;
      const retry=document.createElement('button'),returnButton=document.createElement('button');
      status.textContent='影片加载失败。';retry.textContent='重试播放';returnButton.textContent='返回旅途完成';
      retry.onclick=()=>{status.replaceChildren();video.load();void play();};
      returnButton.onclick=()=>done(false);status.append(retry,returnButton);
    };
    video.onerror=failed;
    const play=async()=>{
      try{await video.play();}catch{
        if(generation!==this.generation||this.disposed||finished||video.error)return;
        const button=document.createElement('button');button.textContent='播放结局影片';
        button.onclick=()=>{this.el('ending-status').replaceChildren();void play();};
        this.el('ending-status').replaceChildren(button);
      }
    };
    if(video.error)failed();else await play();
  }
  private async conclusion():Promise<void>{
    this.overlay.className='campaign-overlay conclusion-surface';
    this.overlay.innerHTML=`<article class="conclusion-card">
      <h1 tabindex="-1">旅途完成</h1>
      <p>河流的终点，即是我们的来处。</p>
      <img class="team-photo" src="${teamPhoto}" width="3264" height="2448" alt="《莫尔曼的救赎》团队获奖合影">
      <div class="conclusion-actions" inert>
        <div class="menu-primary">
          <button id="ending-replay">重看结局</button>
          <button id="ending-menu">返回选关</button>
          <button id="ending-restart">重新开始</button>
        </div>
        <a href="https://github.com/Xinglong9901/merman-redemption" target="_blank" rel="noopener noreferrer">项目源码 · GitHub</a>
      </div>
    </article>`;
    const card=this.overlay.querySelector<HTMLElement>('.conclusion-card')!;
    const photo=card.querySelector('img')!;
    const photoReady=photo.decode().catch(()=>{photo.hidden=true;});
    this.el('ending-replay').onclick=()=>void this.ending();
    this.el('ending-menu').onclick=()=>{this.audio.setPaused(false);this.menu();};
    this.el('ending-restart').onclick=()=>{this.audio.setPaused(false);void this.newJourney();};
    const pause=(ms:number)=>new Promise<void>(resolve=>window.setTimeout(resolve,ms));
    card.querySelector('h1')!.focus({preventScroll:true});
    if(!matchMedia('(prefers-reduced-motion: reduce)').matches){
      const lines=Array.from(card.querySelectorAll('h1,p'),line=>{
        const fullText=line.textContent??'',typed=document.createTextNode(''),rest=document.createElement('bdi');
        line.setAttribute('aria-label',fullText);
        rest.className='unwritten';rest.textContent=fullText;line.replaceChildren(typed,rest);
        return {typed,rest,fullText};
      });
      for(const [index,{typed,rest,fullText}] of lines.entries()){
        if(index>0)await pause(240);
        for(const glyph of fullText){
          if(typed.length)await pause(95);
          if(!card.isConnected||this.disposed)return;
          typed.appendData(glyph);rest.textContent=fullText.slice(typed.length);
        }
        rest.remove();
      }
    }
    await Promise.all([pause(1000),photoReady]);
    if(!card.isConnected||this.disposed)return;
    photo.classList.add('revealed');
    await Promise.allSettled(photo.getAnimations().map(animation=>animation.finished));
    await pause(5000);
    if(!card.isConnected||this.disposed)return;
    card.querySelector<HTMLElement>('.conclusion-actions')!.inert=false;
  }
  private async dialogue(from:number,to=from):Promise<void>{const pages=this.bundle?.story.filter(p=>!p.title&&p.page>=from&&p.page<=to).map(p=>p.text)??[];if(pages.length)await this.textPages(pages,'继续旅途',true);}
  private textPages(texts:string[],skip:string,subtitle=false):Promise<void>{return this.showPages(texts.map((body,i)=>({id:`chapter-text-${i}`,eyebrow:'',title:'',body,surface:'monologue'})),skip,subtitle);}
  private help():Promise<void>{if(this.busy)return Promise.resolve();const generation=this.generation;return this.showPages(TUTORIAL_PAGES,'返回游戏').then(()=>{if(generation===this.generation&&!this.disposed)this.setModal(false);});}
  private showPages(pages:readonly StoryPage[],skip:string,subtitle=false):Promise<void>{
    if(!pages.length)return Promise.resolve();this.resolvePages?.();const sequence=++this.sequence;this.setModal(true,subtitle);let index=0,last=-Infinity,leaving=false;
    let upcoming:HTMLImageElement|undefined;
    const pageImage=(page:StoryPage)=>{
      const src=import.meta.env.BASE_URL+page.image!.src.replace(/^\//,'');
      if(upcoming?.getAttribute('src')===src)return upcoming;
      const image=new Image();image.alt=page.body;image.draggable=false;
      image.decoding='async';image.src=src;
      return upcoming=image;
    };
    return new Promise(resolve=>{
      const finish=()=>{if(sequence!==this.sequence||!this.resolvePages)return;this.pageKey=null;this.resolvePages=null;if(subtitle&&!this.disposed)this.setModal(false);resolve();};this.resolvePages=finish;
      const draw=()=>{const page=pages[index];const title=page.body.trimStart().startsWith('【');
        this.overlay.className=`campaign-overlay story-screen ${subtitle?'subtitle-surface':page.surface==='letter'?'letter-surface':title?'chapter-title-surface':'monologue-surface'}`;
        const cityLetter=subtitle&&page.body.includes('这是城市的遗书');
        if(cityLetter)this.overlay.classList.add('city-letter');
        if(subtitle&&this.level?.definition.chapter===5)this.overlay.classList.add('truth-subtitle');
        this.overlay.innerHTML=`<article class="narrative-sheet"><button id="page-next" aria-label="继续"><span id="narrative-content"></span></button></article><details class="story-options"><summary class="gear" aria-label="旁白设置"></summary><button id="page-back" ${index===0?'disabled':''}>上一页</button><button id="page-skip">${skip}</button></details>`;
        const content=this.el('narrative-content');
        if(page.image){
          const image=pageImage(page);
          const fallback=()=>{content.textContent=page.body;};
          image.onerror=fallback;content.append(image);
          if(image.complete&&!image.naturalWidth)fallback();
        }else this.richText(content,page.body,true);
        const nextImage=pages[index+1];
        if(nextImage?.image)void pageImage(nextImage).decode().catch(()=>{});
        this.el('page-next').setAttribute('aria-label',page.body+'，点击继续');
        const reveal=subtitle&&!cityLetter?this.typeLines(content):null;
        const next=async()=>{const now=performance.now();if(leaving||now-last<170)return;last=now;if(reveal?.())return;
          if(!matchMedia('(prefers-reduced-motion: reduce)').matches&&(title||subtitle||page.id.startsWith('prologue-'))){
            leaving=true;try{await content.animate([{opacity:1},{opacity:0}],{duration:180,fill:'forwards'}).finished;}catch{}leaving=false;
            if(sequence!==this.sequence||!this.resolvePages||this.disposed)return;
          }
          if(++index>=pages.length)finish();else draw();};
        const prev=()=>{const now=performance.now();if(leaving||now-last<220||!index)return;last=now;--index;draw();};
        this.el('page-back').onclick=prev;this.el('page-next').onclick=next;this.el('page-skip').onclick=finish;
        this.pageKey=e=>{if(e.repeat)return;if(e.key==='ArrowLeft'){e.preventDefault();prev();}else if(e.key==='ArrowRight'){e.preventDefault();next();}};this.el('page-next').focus({preventScroll:true});
      };draw();
    });
  }
  private typeLines(content:HTMLElement):()=>boolean{
    if(matchMedia('(prefers-reduced-motion: reduce)').matches)return ()=>false;
    let column=0;
    for(const run of Array.from(content.children)){
      const chars=document.createDocumentFragment();
      for(const char of run.textContent??''){
        if(char==='\n'){chars.append(char);column=0;continue;}
        const glyph=document.createElement('span');glyph.textContent=char;glyph.className='typing-glyph';glyph.style.animationDelay=`${column++*.05}s`;chars.append(glyph);
      }
      run.replaceChildren(chars);
    }
    return ()=>{const hidden=[...content.querySelectorAll<HTMLElement>('.typing-glyph')].some(g=>getComputedStyle(g).opacity==='0');if(hidden)content.classList.add('fully-revealed');return hidden;};
  }
  private richText(target:HTMLElement,text:string,compact:boolean):void{
    let source=text.replace(/\r/g,'').trim();if(compact)source=source.replace(/[ \t]*\n[ \t]*\n+/g,'\n');let color='';
    for(const token of source.split(/(\[(?:[0-9a-f]{6,8}|-|i|b|u|\/i|\/b|\/u)\])/gi)){if(/^\[[0-9a-f]{6,8}\]$/i.test(token)){color='#'+token.slice(1,7);continue;}if(token==='[-]'){color='';continue;}if(/^\[\/?[ibu]\]$/i.test(token))continue;const span=document.createElement('span');span.textContent=token;if(color)span.style.color=color;target.append(span);}
  }
  private update():void{
    if(!this.state||!this.level)return;const flow=this.state.flow,level=this.level.normalized,derived=derive(level,flow),mask=flow.activeRoute?derived.preview.routes.get(flow.activeRoute.id)?.masks.at(-1)??0:0;
    this.el('chapter-number').textContent=`第 ${this.level.definition.chapter} 章`;this.el('chapter-name').textContent=this.level.definition.title;
    this.el('flow-color').textContent=`当前水流 ${FLOW_SYMBOLS[mask]}`;this.el('sink-count').textContent=`洞口 ${[...derived.preview.sinkStates.values()].filter(s=>s.satisfied).length} / ${level.sinks.length}`;
    this.el('road-count').textContent=this.level.definition.completion==='offering'?'寻找最后的能量':`道路 ${[...level.requiredCells].filter(c=>derived.canonical.coveredCells.has(c)).length} / ${level.requiredCells.size}`;
    const source=level.sourceByCell.get(flow.playerCell),sink=level.sinkByCell.get(flow.playerCell),context=this.el<HTMLButtonElement>('context');
    const exhibit=this.level.definition.completion==='exhibit';
    this.el('extra-controls').hidden=exhibit;
    this.el('original-next').hidden=!exhibit||this.busy;
    context.textContent=flow.activeRoute?(sink?'向洞口灌注':'引导水流前进'):(source&&!flow.usedSourceIds.includes(source.id)?'从泉眼引流':'走向一处泉眼');
    context.disabled=this.busy||flow.phase==='victory'||!(flow.activeRoute?sink:source&&!flow.usedSourceIds.includes(source.id));
    this.el<HTMLButtonElement>('undo').disabled=this.busy||(!flow.activeRoute&&!this.state.undo.length);this.el<HTMLButtonElement>('redo').disabled=this.busy||!!flow.activeRoute||!this.state.redo.length;this.el<HTMLButtonElement>('cancel').disabled=this.busy||!flow.activeRoute;
    const portal=this.level.definition.edges.find(e=>e.kind==='portal'&&e.from===flow.playerCell);this.el<HTMLButtonElement>('portal').hidden=!portal;this.el<HTMLButtonElement>('portal').disabled=this.busy||!!portal?.requires?.some(id=>!this.state!.stages.includes(id));this.el('portal').textContent=`单向传送 ◇ → ${portal?.to??''}`;
    const action=this.el<HTMLButtonElement>('scene-action'),usePortal=context.disabled&&portal&&!this.el<HTMLButtonElement>('portal').disabled;
    action.hidden=this.busy||(context.disabled&&!usePortal);action.dataset.action=usePortal?'portal':'color';action.setAttribute('aria-label',usePortal?'穿过洞口':context.textContent!);action.title=action.getAttribute('aria-label')!;
    action.textContent=usePortal?'◇':'';
    const neighbors=this.el('neighbors');neighbors.replaceChildren();for(const id of level.adjacency.get(flow.playerCell)??[]){const button=document.createElement('button'),edge=this.level.edges.get(`${flow.playerCell}>${id}`);button.textContent=`${edge?.kind==='portal'?'单向传送':'前往'} ${id}`;button.dataset.node=id;button.disabled=this.busy||!!edge?.requires?.some(s=>!this.state!.stages.includes(s));button.onclick=()=>void this.moveTo(id);neighbors.append(button);}
    this.el('game-status').textContent=this.busy?'河流正在复苏…':flow.activeRoute?'再次点击脚下洞口，或按“向洞口灌注”。':'选择连通道路移动；到达泉眼后开始引流。';
    if(!this.busy&&portal)this.el('game-status').textContent=portal.requires?.some(id=>!this.state!.stages.includes(id))?'先唤醒橙色洞口并填满上层道路。此洞单向通往下层。':'此洞口为单向传送，可携水前往另一端。';
  }
  private readonly key=(event:KeyboardEvent):void=>{
    if(this.modal){if(event.key==='Tab'){const list=[...this.overlay.querySelectorAll<HTMLElement>('button:not(:disabled),video,[tabindex="0"]')];if(list.length){const first=list[0],last=list.at(-1)!;if(event.shiftKey&&document.activeElement===first){event.preventDefault();last.focus();}else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first.focus();}}}this.pageKey?.(event);return;}
    if(event.repeat||this.level?.definition.completion==='exhibit')return;
    if(event.key==='F1'){
      event.preventDefault();this.toggleAuxiliary();return;
    }
    if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='z'){event.preventDefault();void this.dispatch({type:event.shiftKey?'Redo':'Undo'});}else if(event.key==='Escape')void this.dispatch({type:'CancelRoute'});else if(event.key.toLowerCase()==='e'||(event.key===' '&&document.activeElement===this.scene.canvas)){event.preventDefault();void this.contextAction();}else if(event.key.toLowerCase()==='h')void this.help();
  };
  private persist():void{
    if(this.state&&this.level)this.save.levels[this.level.definition.id]={revision:this.level.definition.revision,state:this.state};
    try{localStorage.setItem(CAMPAIGN_SAVE_KEY,JSON.stringify(this.save));}catch{this.toast('浏览器未允许保存进度，本次仍可继续游玩。');}
  }
  private toast(text:string):void{const el=this.el('campaign-toast');el.textContent=text;el.classList.add('is-visible');clearTimeout(this.toastTimer);this.toastTimer=window.setTimeout(()=>el.classList.remove('is-visible'),3500);}
  private stopVideo():void{
    const video=this.endingVideo;
    this.endingVideo=null;
    if(!video)return;
    video.onended=null;video.onerror=null;video.onwaiting=null;video.onplaying=null;
    video.pause();video.removeAttribute('src');video.load();
  }
  dispose():void{if(this.disposed)return;this.disposed=true;++this.generation;this.cancelLoading();this.events.abort();this.resolvePages?.();this.fade?.cancel();this.stopVideo();this.scene.dispose();this.audio.dispose();clearTimeout(this.toastTimer);}
}
