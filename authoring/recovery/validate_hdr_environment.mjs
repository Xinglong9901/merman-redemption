/** Read-only Three.js HDR parsing validation; emits report only under campaign/art. */
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { HDRLoader } from 'three/examples/jsm/loaders/HDRLoader.js';
import { FloatType } from 'three';
if (!process.argv[2]) throw new Error('Usage: node validate_hdr_environment.mjs ENVIRONMENT_DIRECTORY');
const art = path.resolve(process.argv[2]);
const loader = new HDRLoader().setDataType(FloatType);
const metadata = JSON.parse(fs.readFileSync(path.join(art, 'environment.json'), 'utf8'));
const raw = fs.readFileSync(path.join(art, metadata.floatArchive.file));
const n = metadata.size;
const results = [];
for (const kind of ['rh', 'three']) {
  for (let f = 0; f < 6; f++) {
    const file = `${kind}-${metadata.faceOrder[f]}.hdr`;
    const source = fs.readFileSync(path.join(art, file));
    const data = loader.parse(source.buffer.slice(source.byteOffset, source.byteOffset + source.byteLength));
    assert.equal(data.width, n);
    assert.equal(data.height, n);
    assert.equal(data.data.length, n * n * 4);
    let worst = 0;
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const srcFace = kind === 'three' && f < 2 ? 1 - f : f;
        const srcX = kind === 'three' ? n - 1 - x : x;
        const offset = ((srcFace * n + y) * n + srcX) * 12;
        const rgb = [0, 4, 8].map(k => raw.readFloatLE(offset + k));
        for (let c = 0; c < 3; c++) {
          const actual = data.data[(y * n + x) * 4 + c];
          assert(Number.isFinite(actual) && actual >= 0);
          worst = Math.max(worst, Math.abs(actual - rgb[c]) / Math.max(...rgb));
        }
        assert.equal(data.data[(y * n + x) * 4 + 3], 1);
      }
    }
    assert(worst < 1 / 128, `${file}: RGBE quantization exceeded expected bound ${worst}`);
    results.push({ file, bytes: source.length, width: n, height: n, verifiedChannels: n * n * 4, worstRelativePixelError: worst });
  }
}
const report = {
  decoder: 'Installed Three.js HDRLoader FloatType, used by HDRCubeTextureLoader',
  results, allPassed: true,
  threeFaceBytes: results.filter(r => r.file.startsWith('three-')).reduce((n, r) => n + r.bytes, 0),
  orientation: 'All Three faces compared against exact float32 RH source with stock CubeTexture flipEnvMap=-1 compensation.',
};
fs.writeFileSync(path.join(art, 'three-validation.json'), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report, null, 2));
