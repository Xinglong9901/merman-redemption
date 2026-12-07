import { createHash } from 'node:crypto';
import { glob, mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { buildGreedyMesh } from './vox/greedy-mesh';
import { writeGlb } from './vox/glb-writer';
import { readVox } from './vox/read-vox';
import { transformVoxels } from './vox/scene-graph';

interface ManifestEntry {
  id: string;
  source: string;
  sha256: string;
  output: string;
  voxelCount: number;
  vertices: number;
  triangles: number;
  quads: number;
  materials: number;
  bounds: { min: readonly number[]; max: readonly number[] };
  license: 'project-authorship-review-required';
  includedV1: boolean;
}

const assetsRoot = resolve('authoring/vox/Assets');
const outputRoot = resolve(process.cwd(), 'public/assets/vox');

const normalizePath = (path: string): string => path.split(sep).join('/');

const makeId = (normalized: string): string => {
  const stem = normalized.replace(/\.vox$/i, '').replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase();
  const hash = createHash('sha1').update(normalized).digest('hex').slice(0, 8);
  return `${stem || basename(normalized, '.vox')}-${hash}`;
};

const explicit = process.argv.slice(2).filter((argument) => !argument.startsWith('--'));
async function listInputs(): Promise<string[]> {
  if (explicit.length > 0) return [...new Set(explicit.map((argument) => {
    const path = normalizePath(argument);
    return path.startsWith('Assets/') ? resolve(assetsRoot, path.slice('Assets/'.length)) : resolve(argument);
  }))];
  const results: string[] = [];
  for await (const entry of glob('**/*.vox', { cwd: assetsRoot })) {
    results.push(resolve(assetsRoot, entry));
  }
  return results.sort((left, right) => left.localeCompare(right));
}

async function convert(source: string): Promise<ManifestEntry> {
  const normalized = normalizePath(relative(assetsRoot, source));
  if (normalized.startsWith('../') || isAbsolute(normalized)) {
    throw new Error(`Expected a VOX source under authoring/vox/Assets: ${source}`);
  }
  const bytes = await readFile(source);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const asset = await readVox(source);
  const voxels = transformVoxels(asset);
  const mesh = buildGreedyMesh(asset, voxels);
  const id = makeId(normalized);
  const output = resolve(outputRoot, `${id}.glb`);
  await mkdir(dirname(output), { recursive: true });
  const sourceRelative = `Assets/${normalized}`;
  await writeGlb({ assetId: id, source: sourceRelative, output, mesh, asset });
  return {
    id,
    source: sourceRelative,
    sha256,
    output: normalizePath(relative(resolve(process.cwd(), 'public'), output)),
    voxelCount: mesh.voxelCount,
    vertices: mesh.vertexCount,
    triangles: mesh.triangleCount,
    quads: mesh.quadCount,
    materials: mesh.geometries.size,
    bounds: mesh.bounds,
    license: 'project-authorship-review-required',
    includedV1: sourceRelative.includes('neon city vox files') || sourceRelative.endsWith('NEWcharacter/character_v1.vox'),
  };
}

const inputs = await listInputs();
if (!inputs.length) throw new Error('No VOX files found under authoring/vox/Assets.');
const manifestPath = resolve(outputRoot, 'manifest.json');
const previous = await readFile(manifestPath, 'utf8').then(
  (text) => JSON.parse(text) as { assets: ManifestEntry[] },
  (error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  },
);
// Converting one source must preserve the other models in the preview catalogue.
const entries = new Map((explicit.length ? previous?.assets ?? [] : []).map((entry) => [entry.id, entry]));
for (let index = 0; index < inputs.length; index += 1) {
  const source = inputs[index];
  const entry = await convert(source);
  entries.set(entry.id, entry);
  process.stdout.write(`[${index + 1}/${inputs.length}] ${entry.source} → ${entry.triangles} tris\n`);
}
const manifest = [...entries.values()].sort((left, right) => left.source.localeCompare(right.source, 'en'));
if (JSON.stringify(manifest) !== JSON.stringify(previous?.assets)) {
  await writeFile(manifestPath, `${JSON.stringify({ generatedAt: new Date().toISOString(), assets: manifest }, null, 2)}\n`, 'utf8');
}
process.stdout.write(`Converted ${inputs.length} VOX assets.\n`);
