import { createHash } from 'node:crypto';
import { glob, readFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder } from 'meshoptimizer';
import { validateBytes } from 'gltf-validator';
import { readVox } from './vox/read-vox';
import { transformVoxels } from './vox/scene-graph';
import { buildGreedyMesh } from './vox/greedy-mesh';

const assetsRoot = resolve('authoring/vox/Assets');
const manifestPath = resolve('public/assets/vox/manifest.json');
const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as {
  assets: { source: string; output: string; sha256: string; triangles: number }[];
};
const unmatchedSources = new Set<string>();
for await (const path of glob('**/*.vox', { cwd: assetsRoot })) {
  unmatchedSources.add(`Assets/${path.split(sep).join('/')}`);
}

let voxelCount = 0;
let validatorWarnings = 0;
let boardTriangles = 0;
await MeshoptDecoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
for (const entry of manifest.assets) {
  if (!unmatchedSources.delete(entry.source)) throw new Error(`Missing or repeated VOX source: ${entry.source}`);
  const sourcePath = resolve(assetsRoot, entry.source.slice('Assets/'.length));
  const hash = createHash('sha256').update(await readFile(sourcePath)).digest('hex');
  if (hash !== entry.sha256) throw new Error(`Reconvert changed source: ${entry.source}`);
  const asset = await readVox(sourcePath);
  voxelCount += asset.models.reduce((total, model) => total + model.voxels.length, 0);
  if (entry.source === 'Assets/neon city vox files/board1.vox') {
    boardTriangles = buildGreedyMesh(asset, transformVoxels(asset)).triangleCount;
    if (boardTriangles !== entry.triangles) throw new Error('Board1 geometry differs from the VOX manifest.');
  }
  const outputPath = resolve('public', entry.output);
  const bytes = await readFile(outputPath);
  const report = await validateBytes(new Uint8Array(bytes), { uri: entry.output, maxIssues: 100 });
  if (report.issues.numErrors > 0) {
    throw new Error(`${entry.output} failed glTF Validator: ${JSON.stringify(report.issues.messages)}`);
  }
  validatorWarnings += report.issues.numWarnings;
  const document = await io.readBinary(bytes);
  if (document.getRoot().listMeshes().length === 0) throw new Error(`${entry.output} contains no mesh.`);
}
if (!boardTriangles) throw new Error('Board1 geometry is missing.');
if (unmatchedSources.size) throw new Error(`VOX source missing from manifest: ${[...unmatchedSources].join(', ')}`);

process.stdout.write(JSON.stringify({
  voxFiles: manifest.assets.length,
  voxelCount,
  generatedGlb: manifest.assets.length,
  gltfValidatorErrors: 0,
  gltfValidatorWarnings: validatorWarnings,
  boardTriangles,
}, null, 2));
