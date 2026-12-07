import './style.css';
import './campaign.css';
import { Source } from 'three';
import { CampaignController } from './campaign/CampaignController';

const root = document.querySelector<HTMLElement>('#app');
if (!root) throw new Error('Missing #app mount point.');

const probe = document.createElement('canvas');
const webgl2 = probe.getContext('webgl2');

if (!webgl2) {
  root.innerHTML = `
    <main class="compatibility-page">
      <section>
        <p class="eyebrow">MERMAN · 兼容性提示</p>
        <h1>这个浏览器无法启动 WebGL2</h1>
        <p>请使用当前版本的 Chrome、Edge、Firefox 或 Safari，并确认浏览器已开启硬件加速。</p>
      </section>
    </main>
  `;
} else {
  webgl2.getExtension('WEBGL_lose_context')?.loseContext();
  // Three r180 probes VideoFrame without checking for WebCodecs, even for ordinary images.
  if (typeof VideoFrame === 'undefined') {
    Source.prototype.getSize = function (target) {
      const data = this.data;
      if (data instanceof HTMLVideoElement) return target.set(data.videoWidth, data.videoHeight, 0);
      return target.set(data?.width ?? 0, data?.height ?? 0, data?.depth ?? 0);
    };
  }
  const game = new CampaignController(root);
  window.addEventListener('pagehide', event => {if(!event.persisted)game.dispose();});
}
