import { SoundEngine } from '../audio/SoundEngine';
import { STORY_PAGES, TUTORIAL_PAGES, type StoryPage } from '../content/story';
import { createInitialState, derive, expandStraightPath, reduce } from '../core/engine';
import { FIRST_LEVEL_NORMALIZED } from '../core/level';
import { restoreGameState, serializeGameState } from '../core/persistence';
import type { CellId, ColorMask, GameAction, GameEvent, GameState, RuleError } from '../core/types';
import { GameScene, type SceneAssetProgress } from '../render/GameScene';

const SAVE_KEY = 'merman:web-remake:neoncity-0:v1';

const MASK_INFO: Readonly<Record<ColorMask, { symbol: string; name: string; className: string }>> = {
  0: { symbol: '—', name: '尚未引流', className: 'none' },
  1: { symbol: 'R', name: '火岩之红', className: 'red' },
  2: { symbol: 'Y', name: '沙石之黄', className: 'yellow' },
  3: { symbol: 'O', name: '红黄之橙', className: 'orange' },
  4: { symbol: 'B', name: '云山之蓝', className: 'blue' },
  5: { symbol: 'P', name: '蓝红之紫', className: 'purple' },
  6: { symbol: 'G', name: '黄蓝之绿', className: 'green' },
  7: { symbol: '!', name: '三色污染', className: 'illegal' },
};

type GuideMode = 'story' | 'tutorial' | 'help' | null;

export class GameApp {
  private readonly root: HTMLElement;
  private readonly level = FIRST_LEVEL_NORMALIZED;
  private readonly audio = new SoundEngine();
  private readonly scene: GameScene;
  private state: GameState;
  private moving = false;
  private playing = false;
  private guideMode: GuideMode = 'story';
  private guideIndex = 0;
  private guideNavigationLockedUntil = 0;
  private guideFocusFrame = 0;
  private toastTimer = 0;
  private victoryTimer = 0;
  private readonly storyImagePreloads: HTMLImageElement[] = [];

  private readonly statusText: HTMLElement;
  private readonly assetProgress: HTMLElement;
  private readonly currentColor: HTMLElement;
  private readonly sourceProgress: HTMLElement;
  private readonly sinkProgress: HTMLElement;
  private readonly coverageProgress: HTMLElement;
  private readonly contextButton: HTMLButtonElement;
  private readonly undoButton: HTMLButtonElement;
  private readonly redoButton: HTMLButtonElement;
  private readonly cancelButton: HTMLButtonElement;
  private readonly restartButton: HTMLButtonElement;
  private readonly helpButton: HTMLButtonElement;
  private readonly muteButton: HTMLButtonElement;
  private readonly guideOverlay: HTMLElement;
  private readonly guideCard: HTMLElement;
  private readonly guideEyebrow: HTMLElement;
  private readonly guideTitle: HTMLElement;
  private readonly guideBody: HTMLElement;
  private readonly guideCounter: HTMLElement;
  private readonly guidePrevious: HTMLButtonElement;
  private readonly guideSkip: HTMLButtonElement;
  private readonly guideNext: HTMLButtonElement;
  private readonly toast: HTMLElement;
  private readonly victoryOverlay: HTMLElement;
  private readonly contextLost: HTMLElement;
  private guideReturnFocus: HTMLElement | null = null;

  constructor(root: HTMLElement) {
    this.root = root;
    this.root.innerHTML = this.template();
    this.statusText = this.required('#status-text');
    this.assetProgress = this.required('#asset-progress');
    this.currentColor = this.required('#current-color');
    this.sourceProgress = this.required('#source-progress');
    this.sinkProgress = this.required('#sink-progress');
    this.coverageProgress = this.required('#coverage-progress');
    this.contextButton = this.required<HTMLButtonElement>('#context-action');
    this.undoButton = this.required<HTMLButtonElement>('#undo-action');
    this.redoButton = this.required<HTMLButtonElement>('#redo-action');
    this.cancelButton = this.required<HTMLButtonElement>('#cancel-action');
    this.restartButton = this.required<HTMLButtonElement>('#restart-action');
    this.helpButton = this.required<HTMLButtonElement>('#help-action');
    this.muteButton = this.required<HTMLButtonElement>('#mute-action');
    this.guideOverlay = this.required('#guide-overlay');
    this.guideCard = this.required('#guide-card');
    this.guideEyebrow = this.required('#guide-eyebrow');
    this.guideTitle = this.required('#guide-title');
    this.guideBody = this.required('#guide-body');
    this.guideCounter = this.required('#guide-counter');
    this.guidePrevious = this.required<HTMLButtonElement>('#guide-previous');
    this.guideSkip = this.required<HTMLButtonElement>('#guide-skip');
    this.guideNext = this.required<HTMLButtonElement>('#guide-next');
    this.toast = this.required('#toast');
    this.victoryOverlay = this.required('#victory-overlay');
    this.contextLost = this.required('#context-lost');

    const saved = localStorage.getItem(SAVE_KEY);
    this.state = saved ? restoreGameState(this.level, saved) ?? createInitialState(this.level) : createInitialState(this.level);
    const viewport = this.required<HTMLElement>('#viewport');
    this.scene = new GameScene(viewport, this.level, {
      onCellClick: (cell) => void this.onCellClick(cell),
      onAssetProgress: (progress) => this.onAssetProgress(progress),
      onContextLost: (lost) => this.contextLost.classList.toggle('is-visible', lost),
    });
    this.bindUi();
    this.preloadStoryImages();
    this.guideReturnFocus = this.helpButton;
    this.scene.setGameState(this.state, derive(this.level, this.state));
    this.scene.setInteractionEnabled(false);
    this.setGameChromeInert(true);
    this.updateGuide();
    this.updateUi();
  }

  dispose(): void {
    clearTimeout(this.toastTimer);
    clearTimeout(this.victoryTimer);
    cancelAnimationFrame(this.guideFocusFrame);
    window.removeEventListener('keydown', this.onKeyDown);
    this.scene.dispose();
  }

  private template(): string {
    return `
      <main class="game-shell">
        <section id="viewport" class="viewport" aria-label="三维游戏场景"></section>

        <header class="brandbar">
          <div class="brand-lockup">
            <p class="eyebrow">失落国度 · 第一章</p>
            <h1>MERMAN <span>色彩之流</span></h1>
          </div>
          <div class="top-status">
            <div id="asset-progress" class="asset-progress" aria-live="polite">准备原体素场景</div>
            <div class="status-chip" aria-live="polite">
              <span class="status-dot"></span>
              <span id="status-text">阅读来自失落国度的信</span>
            </div>
          </div>
        </header>

        <aside class="legend" aria-label="颜色图例">
          <p>色彩力量</p>
          <div><span class="swatch red">R</span><small>火岩之红</small></div>
          <div><span class="swatch yellow">Y</span><small>沙石之黄</small></div>
          <div><span class="swatch blue">B</span><small>云山之蓝</small></div>
          <div class="mix-row"><span class="swatch orange">O</span><span class="swatch purple">P</span><span class="swatch green">G</span></div>
        </aside>

        <aside class="progress-panel" aria-label="关卡进度">
          <p class="panel-label">当前水流</p>
          <div id="current-color" class="current-color none"><strong>—</strong><span>尚未引流</span></div>
          <dl>
            <div><dt>泉眼</dt><dd id="source-progress">0 / ${this.level.sources.length}</dd></div>
            <div><dt>已唤醒洞口</dt><dd id="sink-progress">0 / ${this.level.sinks.length}</dd></div>
            <div><dt>道路覆盖</dt><dd id="coverage-progress">0 / 28</dd></div>
          </dl>
        </aside>

        <button id="context-action" class="context-action is-hidden" type="button">开始引流</button>

        <nav class="toolbar" aria-label="游戏操作">
          <button id="undo-action" type="button" aria-label="撤销"><b>↶</b><span>撤销</span></button>
          <button id="redo-action" type="button" aria-label="重做"><b>↷</b><span>重做</span></button>
          <button id="cancel-action" type="button" aria-label="取消当前路线"><b>×</b><span>取消</span></button>
          <button id="restart-action" type="button" aria-label="重新开始"><b>↻</b><span>重开</span></button>
          <button id="help-action" type="button" aria-label="查看帮助"><b>?</b><span>帮助</span></button>
          <button id="mute-action" type="button" aria-label="静音"><b>♪</b><span>声音</span></button>
        </nav>

        <div class="gesture-hint" aria-hidden="true"><span>↔</span> 拖拽观察 · 松手吸附 90°</div>

        <section id="guide-overlay" class="modal-layer" aria-modal="true" role="dialog" aria-labelledby="guide-title" aria-describedby="guide-body">
          <article id="guide-card" class="story-card">
            <div class="guide-meta">
              <p id="guide-eyebrow" class="chapter"></p>
              <span id="guide-counter"></span>
            </div>
            <div class="guide-copy">
              <h2 id="guide-title" tabindex="-1"></h2>
              <div id="guide-body" class="guide-body" aria-live="polite"></div>
            </div>
            <div class="story-actions">
              <button id="guide-previous" class="icon-button" type="button" aria-label="上一页">←</button>
              <span class="action-spacer"></span>
              <button id="guide-skip" class="ghost-button" type="button">跳过序章</button>
              <button id="guide-next" class="primary-button" type="button">继续</button>
            </div>
          </article>
        </section>

        <section id="victory-overlay" class="modal-layer is-hidden" aria-modal="true" role="dialog" aria-labelledby="victory-title">
          <article class="victory-card">
            <div class="victory-emblem" aria-hidden="true">✦</div>
            <p class="chapter">失落国度 · 河流复苏</p>
            <h2 id="victory-title">关卡完成</h2>
            <p>五股泉水重新贯穿城市，28 格道路都已被色彩覆盖。</p>
            <div class="victory-stats"><span>${this.level.sources.length} / ${this.level.sources.length} 泉眼</span><span>${this.level.sinks.length} / ${this.level.sinks.length} 洞口</span><span>${this.level.requiredCells.size} / ${this.level.requiredCells.size} 道路</span></div>
            <button id="replay-action" class="primary-button" type="button">重新游玩第一关</button>
          </article>
        </section>

        <div id="toast" class="toast" role="status" aria-live="assertive"></div>
        <div id="context-lost" class="context-lost" role="alert">
          <strong>图形上下文暂时中断</strong><span>正在等待浏览器恢复 WebGL2 场景…</span>
        </div>
      </main>
    `;
  }

  private bindUi(): void {
    this.guidePrevious.addEventListener('click', () => {
      this.audio.unlock();
      this.retreatGuide();
    });
    this.guideNext.addEventListener('click', () => {
      this.audio.unlock();
      this.advanceGuide();
    });
    this.guideSkip.addEventListener('click', () => {
      this.audio.unlock();
      if (!this.lockGuideNavigation()) return;
      if (this.guideMode === 'story') this.openGuide('tutorial', 0);
      else this.finishGuide();
    });
    this.guideCard.addEventListener('click', (event) => {
      if (!this.guideMode || !(event.target instanceof Element) || event.target.closest('button, a')) return;
      this.audio.unlock();
      this.advanceGuide();
    });
    this.contextButton.addEventListener('click', () => this.performContextAction());
    this.undoButton.addEventListener('click', () => this.dispatch({ type: 'Undo' }));
    this.redoButton.addEventListener('click', () => this.dispatch({ type: 'Redo' }));
    this.cancelButton.addEventListener('click', () => this.dispatch({ type: 'CancelRoute' }));
    this.restartButton.addEventListener('click', () => this.restart());
    this.helpButton.addEventListener('click', () => this.openGuide('help', 0));
    this.muteButton.addEventListener('click', () => {
      this.audio.setMuted(!this.audio.isMuted);
      this.muteButton.classList.toggle('is-muted', this.audio.isMuted);
      this.muteButton.querySelector('b')!.textContent = this.audio.isMuted ? '∅' : '♪';
      this.muteButton.querySelector('span')!.textContent = this.audio.isMuted ? '已静音' : '声音';
    });
    this.required<HTMLButtonElement>('#replay-action').addEventListener('click', () => this.restart());
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('pointerdown', () => this.audio.unlock(), { once: true });
  }

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (this.guideMode) {
      const isGuideButton = event.target instanceof HTMLButtonElement && Boolean(event.target.closest('#guide-overlay'));
      const isNavigationKey = event.key === 'ArrowLeft' || event.key === 'ArrowRight' || event.key === 'Enter' || event.key === ' ';
      if (event.repeat && isNavigationKey) {
        event.preventDefault();
        return;
      }
      if (event.key === 'Escape' && this.guideMode === 'help') {
        event.preventDefault();
        this.finishGuide();
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        this.retreatGuide();
      } else if (event.key === 'ArrowRight' || (!isGuideButton && (event.key === 'Enter' || event.key === ' '))) {
        event.preventDefault();
        this.advanceGuide();
      }
      return;
    }
    if (event.ctrlKey || event.metaKey) {
      if (event.key.toLowerCase() === 'z') {
        event.preventDefault();
        this.dispatch({ type: event.shiftKey ? 'Redo' : 'Undo' });
      } else if (event.key.toLowerCase() === 'y') {
        event.preventDefault();
        this.dispatch({ type: 'Redo' });
      }
      return;
    }
    if (event.key === 'Escape') {
      if (this.state.activeRoute) this.dispatch({ type: 'CancelRoute' });
    } else if ((event.key === ' ' || event.key.toLowerCase() === 'e') && this.playing) {
      event.preventDefault();
      this.performContextAction();
    } else if (event.key.toLowerCase() === 'h') {
      this.openGuide('help', 0);
    }
  };

  private guidePages(): readonly StoryPage[] {
    return this.guideMode === 'story' ? STORY_PAGES : TUTORIAL_PAGES;
  }

  private updateGuide(): void {
    if (!this.guideMode) return;
    const pages = this.guidePages();
    const page = pages[this.guideIndex];
    const surface = this.guideMode === 'help' ? 'help' : page.surface;
    this.guideOverlay.classList.remove(
      'guide-surface-monologue',
      'guide-surface-letter',
      'guide-surface-tutorial',
      'guide-surface-help',
    );
    this.guideOverlay.classList.add(`guide-surface-${surface}`);
    this.guideOverlay.dataset.page = String(this.guideIndex + 1);
    this.guideOverlay.dataset.guideId = page.id;
    this.guideCard.style.setProperty('--guide-page', String(this.guideIndex));
    this.guideCard.classList.toggle('has-image', Boolean(page.image));
    this.guideEyebrow.textContent = page.eyebrow;
    this.guideTitle.textContent = page.title;
    this.guideTitle.classList.toggle('visually-hidden', Boolean(page.lines || page.image));
    this.renderGuideBody(page);
    this.guideCounter.textContent = `${this.guideIndex + 1} / ${pages.length}`;
    this.guidePrevious.disabled = this.guideIndex === 0;
    this.guideSkip.textContent = this.guideMode === 'story' ? '跳过序章' : this.guideMode === 'help' ? '关闭帮助' : '跳过教程';
    const isLast = this.guideIndex === pages.length - 1;
    this.guideNext.textContent = isLast
      ? this.guideMode === 'story' ? '学习引流' : this.guideMode === 'help' ? '返回游戏' : '开始第一关'
      : '继续';
    cancelAnimationFrame(this.guideFocusFrame);
    this.guideFocusFrame = requestAnimationFrame(() => {
      if (!this.guideMode) return;
      this.guideTitle.focus({ preventScroll: true });
      this.guideFocusFrame = 0;
    });
  }

  private renderGuideBody(page: StoryPage): void {
    this.guideBody.replaceChildren();
    if (page.image) {
      const figure = document.createElement('figure');
      figure.className = 'guide-image-frame';

      const image = document.createElement('img');
      image.className = 'guide-image';
      image.src = import.meta.env.BASE_URL + page.image.src.replace(/^\//, '');
      image.width = page.image.width;
      image.height = page.image.height;
      image.alt = '';
      image.decoding = 'async';
      image.draggable = false;

      const transcript = document.createElement('figcaption');
      transcript.className = 'visually-hidden';
      transcript.textContent = page.body;

      const fallback = document.createElement('p');
      fallback.className = 'guide-image-fallback';
      fallback.textContent = page.body;
      fallback.hidden = true;

      image.addEventListener('error', () => {
        image.hidden = true;
        transcript.remove();
        fallback.hidden = false;
      }, { once: true });
      figure.append(image, transcript, fallback);
      this.guideBody.append(figure);
      return;
    }
    if (!page.lines) {
      this.guideBody.textContent = page.body;
      return;
    }

    const lines = document.createElement('div');
    lines.className = 'guide-lines';
    page.lines.forEach((line, lineIndex) => {
      const paragraph = document.createElement('p');
      paragraph.className = `guide-line align-${line.align ?? 'start'}`;
      paragraph.style.setProperty('--line-index', String(lineIndex));
      for (const fragment of line.fragments) {
        const span = document.createElement('span');
        span.textContent = fragment.text;
        if (fragment.emphasis) span.classList.add(`emphasis-${fragment.emphasis}`);
        paragraph.append(span);
      }
      lines.append(paragraph);
    });
    this.guideBody.append(lines);
  }

  private advanceGuide(): void {
    if (!this.guideMode || !this.lockGuideNavigation()) return;
    const pages = this.guidePages();
    if (this.guideIndex < pages.length - 1) {
      this.guideIndex += 1;
      this.updateGuide();
      return;
    }
    if (this.guideMode === 'story') this.openGuide('tutorial', 0);
    else this.finishGuide();
  }

  private retreatGuide(): void {
    if (!this.guideMode || this.guideIndex === 0 || !this.lockGuideNavigation()) return;
    this.guideIndex -= 1;
    this.updateGuide();
  }

  private lockGuideNavigation(): boolean {
    const now = performance.now();
    if (now < this.guideNavigationLockedUntil) return false;
    this.guideNavigationLockedUntil = now + 220;
    return true;
  }

  private preloadStoryImages(): void {
    for (const page of STORY_PAGES) {
      if (!page.image) continue;
      const image = new Image();
      image.decoding = 'async';
      image.src = import.meta.env.BASE_URL + page.image.src.replace(/^\//, '');
      this.storyImagePreloads.push(image);
    }
  }

  private openGuide(mode: Exclude<GuideMode, null>, index: number): void {
    if (!this.guideMode) this.guideReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.guideMode = mode;
    this.guideIndex = index;
    this.guideOverlay.classList.remove('is-hidden');
    this.guideOverlay.inert = false;
    this.guideOverlay.setAttribute('aria-hidden', 'false');
    this.scene.setInteractionEnabled(false);
    this.setGameChromeInert(true);
    this.updateGuide();
  }

  private finishGuide(): void {
    cancelAnimationFrame(this.guideFocusFrame);
    this.guideFocusFrame = 0;
    this.guideMode = null;
    this.guideOverlay.classList.add('is-hidden');
    this.guideOverlay.inert = true;
    this.guideOverlay.setAttribute('aria-hidden', 'true');
    this.setGameChromeInert(false);
    this.playing = true;
    this.scene.setInteractionEnabled(this.state.phase !== 'victory');
    this.updateUi();
    if (this.state.phase === 'victory') this.showVictory();
    this.guideReturnFocus?.focus({ preventScroll: true });
    this.guideReturnFocus = null;
  }

  private setGameChromeInert(inert: boolean): void {
    const selectors = ['#viewport', '.brandbar', '.legend', '.progress-panel', '#context-action', '.toolbar', '.gesture-hint'];
    for (const selector of selectors) {
      const element = this.root.querySelector<HTMLElement>(selector);
      if (element) element.inert = inert;
    }
  }

  private async onCellClick(cell: CellId): Promise<void> {
    if (!this.playing || this.moving || this.state.phase === 'victory') return;
    if (cell === this.state.playerCell) {
      this.performContextAction();
      return;
    }
    const expanded = expandStraightPath(this.level, this.state.playerCell, cell);
    if (!expanded.ok) {
      this.reportError(expanded.error);
      return;
    }
    const result = reduce(this.level, this.state, { type: 'MoveStraight', to: cell });
    if (!result.ok) {
      this.reportError(result.error);
      return;
    }
    this.moving = true;
    this.state = result.state;
    const derived = derive(this.level, this.state);
    this.scene.setGameState(this.state, derived, false);
    this.updateUi();
    this.persist();
    this.audio.play('move');
    await this.scene.animatePlayerPath(expanded.cells);
    this.moving = false;
    this.scene.setGameState(this.state, derive(this.level, this.state));
    this.updateUi();
  }

  private performContextAction(): void {
    if (!this.playing || this.moving || this.state.phase === 'victory') return;
    const source = this.level.sourceByCell.get(this.state.playerCell);
    if (!this.state.activeRoute && source && !this.state.usedSourceIds.includes(source.id)) {
      this.dispatch({ type: 'StartRoute', sourceId: source.id });
      return;
    }
    const sink = this.level.sinkByCell.get(this.state.playerCell);
    if (this.state.activeRoute && sink) {
      this.dispatch({ type: 'CommitAtSink', sinkId: sink.id });
    }
  }

  private dispatch(action: GameAction): void {
    if (!this.playing || this.moving) return;
    const result = reduce(this.level, this.state, action);
    if (!result.ok) {
      this.reportError(result.error);
      return;
    }
    this.state = result.state;
    const derived = derive(this.level, this.state);
    this.scene.setGameState(this.state, derived);
    this.updateUi();
    this.persist();
    this.handleEvents(result.events);
  }

  private handleEvents(events: readonly GameEvent[]): void {
    for (const event of events) {
      if (event.type === 'route-started') this.audio.play('start');
      else if (event.type === 'route-committed' || event.type === 'route-redone') {
        this.audio.play('commit');
        this.announceSinkContribution(event.routeId);
      }
      else if (event.type === 'route-cancelled' || event.type === 'route-undone') this.audio.play('undo');
      else if (event.type === 'sink-deactivated') this.announceSinkState(event.sinkId, '撤回水流后');
      else if (event.type === 'level-won') {
        this.audio.play('victory');
        this.scene.setInteractionEnabled(false);
        clearTimeout(this.victoryTimer);
        this.victoryTimer = window.setTimeout(() => this.showVictory(), 850);
      }
    }
  }

  private announceSinkContribution(routeId: string): void {
    const route = this.state.committedRoutes.find((candidate) => candidate.id === routeId);
    if (!route) return;
    this.announceSinkState(route.sinkId, '灌注完成');
  }

  private announceSinkState(sinkId: string, prefix: string): void {
    const sink = this.level.sinkById.get(sinkId);
    const status = derive(this.level, this.state).canonical.sinkStates.get(sinkId);
    if (!sink || !status) return;
    const required = MASK_INFO[sink.required];
    const arriving = MASK_INFO[status.arriving];
    if (status.satisfied) {
      this.showToast(`${prefix}：${required.symbol} 洞口当前为 ${arriving.symbol}，已经唤醒。`);
      return;
    }
    const missingMask = (sink.required & ~status.arriving & 0b111) as ColorMask;
    const missing = MASK_INFO[missingMask];
    this.showToast(`${prefix}：${required.symbol} 洞口当前为 ${arriving.symbol}，还缺 ${missing.symbol}。`);
  }

  private restart(): void {
    const result = reduce(this.level, this.state, { type: 'Restart' });
    if (!result.ok) return;
    clearTimeout(this.victoryTimer);
    this.state = result.state;
    this.victoryOverlay.classList.add('is-hidden');
    this.scene.setGameState(this.state, derive(this.level, this.state));
    this.scene.setInteractionEnabled(this.playing && !this.guideMode);
    this.persist();
    this.updateUi();
    this.showToast('河流已经回到最初的沉寂。');
  }

  private showVictory(): void {
    this.victoryOverlay.classList.remove('is-hidden');
    this.scene.setInteractionEnabled(false);
  }

  private reportError(error: RuleError): void {
    this.audio.play('error');
    this.showToast(error.message, true);
  }

  private updateUi(): void {
    const derived = derive(this.level, this.state);
    const activeMask = this.state.activeRoute
      ? derived.preview.routes.get(this.state.activeRoute.id)?.masks.at(-1) ?? 0
      : 0;
    const info = MASK_INFO[activeMask];
    this.currentColor.className = `current-color ${info.className}`;
    this.currentColor.innerHTML = `<strong>${info.symbol}</strong><span>${info.name}</span>`;
    this.sourceProgress.textContent = `${this.state.usedSourceIds.length} / ${this.level.sources.length}`;
    const satisfied = [...derived.canonical.sinkStates.values()].filter((sink) => sink.satisfied).length;
    this.sinkProgress.textContent = `${satisfied} / ${this.level.sinks.length}`;
    this.coverageProgress.textContent = `${derived.canonical.coveredCells.size} / ${this.level.requiredCells.size}`;
    if (!this.playing) this.statusText.textContent = '阅读来自失落国度的信';
    else if (this.state.phase === 'victory') this.statusText.textContent = '所有色彩已经苏醒';
    else if (this.state.activeRoute) this.statusText.textContent = `正在引导 ${info.symbol} ${info.name}`;
    else this.statusText.textContent = '走到未使用的泉眼，开始引流';

    const unavailable = !this.playing || this.moving || this.state.phase === 'victory';
    this.undoButton.disabled = unavailable || (!this.state.activeRoute && this.state.committedRoutes.length === 0);
    this.redoButton.disabled = unavailable || this.state.redoStack.length === 0;
    this.cancelButton.disabled = unavailable || !this.state.activeRoute;
    this.restartButton.disabled = !this.playing || this.moving;
    this.updateContextButton(unavailable);
  }

  private updateContextButton(unavailable: boolean): void {
    const source = this.level.sourceByCell.get(this.state.playerCell);
    const sink = this.level.sinkByCell.get(this.state.playerCell);
    let label = '';
    if (!this.state.activeRoute && source && !this.state.usedSourceIds.includes(source.id)) {
      const info = MASK_INFO[source.color];
      label = `从 ${info.symbol} ${info.name}开始引流`;
    } else if (this.state.activeRoute && sink) {
      const derived = derive(this.level, this.state);
      const activeMask = derived.preview.routes.get(this.state.activeRoute.id)?.masks.at(-1) ?? 0;
      const sinkState = derived.canonical.sinkStates.get(sink.id);
      let previewMask = activeMask;
      for (const routeId of sinkState?.routeIds ?? []) {
        previewMask = (previewMask | (derived.preview.routes.get(routeId)?.masks.at(-1) ?? 0)) as ColorMask;
      }
      const current = MASK_INFO[sinkState?.arriving ?? 0];
      const preview = MASK_INFO[previewMask];
      const required = MASK_INFO[sink.required];
      const active = MASK_INFO[activeMask];
      const activates = (previewMask & sink.required) === sink.required;
      label = `灌入 ${active.symbol} · ${required.symbol} 洞口 ${current.symbol}→${preview.symbol}${activates ? ' ✓' : ''}`;
    }
    this.contextButton.textContent = label;
    this.contextButton.disabled = unavailable || !label;
    this.contextButton.classList.toggle('is-hidden', !label);
  }

  private onAssetProgress(progress: SceneAssetProgress): void {
    const ratio = progress.total > 0 ? Math.round((progress.loaded / progress.total) * 100) : 0;
    this.assetProgress.textContent = progress.complete ? progress.label : `${progress.label} ${ratio}%`;
    this.assetProgress.classList.toggle('is-complete', progress.complete && !progress.failed);
    this.assetProgress.classList.toggle('is-failed', Boolean(progress.failed));
  }

  private persist(): void {
    localStorage.setItem(SAVE_KEY, serializeGameState(this.state));
  }

  private showToast(message: string, error = false): void {
    clearTimeout(this.toastTimer);
    this.toast.textContent = message;
    this.toast.classList.toggle('is-error', error);
    this.toast.classList.add('is-visible');
    this.toastTimer = window.setTimeout(() => this.toast.classList.remove('is-visible'), 2800);
  }

  private required<T extends Element = HTMLElement>(selector: string): T {
    const element = this.root.querySelector<T>(selector);
    if (!element) throw new Error(`Missing UI element ${selector}`);
    return element;
  }
}
