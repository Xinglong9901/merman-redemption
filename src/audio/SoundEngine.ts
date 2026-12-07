export class SoundEngine {
  private context: AudioContext | null = null;
  private muted = false;

  get isMuted(): boolean {
    return this.muted;
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
  }

  unlock(): void {
    if (!this.context) {
      const browser = window as Window & { webkitAudioContext?: typeof AudioContext };
      const Audio = window.AudioContext ?? browser.webkitAudioContext;
      if (!Audio) return;
      try { this.context = new Audio(); } catch { return; }
    }
    if (this.context.state === 'suspended') void this.context.resume().catch(() => {});
  }

  play(kind: 'move' | 'start' | 'commit' | 'undo' | 'error' | 'victory'): void {
    if (this.muted) return;
    this.unlock();
    const context = this.context;
    if (!context) return;
    const recipes: Record<typeof kind, readonly [number, number, number][]> = {
      move: [[330, 0.025, 0.025]],
      start: [[392, 0, 0.09], [523, 0.07, 0.13]],
      commit: [[440, 0, 0.08], [659, 0.06, 0.16]],
      undo: [[392, 0, 0.07], [294, 0.05, 0.12]],
      error: [[165, 0, 0.1], [139, 0.08, 0.16]],
      victory: [[392, 0, 0.22], [523, 0.14, 0.25], [659, 0.28, 0.36], [784, 0.46, 0.65]],
    };
    for (const [frequency, delay, duration] of recipes[kind]) {
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.type = kind === 'error' ? 'square' : 'sine';
      oscillator.frequency.value = frequency;
      gain.gain.setValueAtTime(0.0001, context.currentTime + delay);
      gain.gain.exponentialRampToValueAtTime(kind === 'move' ? 0.018 : 0.045, context.currentTime + delay + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, context.currentTime + delay + duration);
      oscillator.connect(gain).connect(context.destination);
      oscillator.start(context.currentTime + delay);
      oscillator.stop(context.currentTime + delay + duration + 0.02);
    }
  }
}
