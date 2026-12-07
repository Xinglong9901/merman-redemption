import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeGraph } from '../src/campaign/runtime';
import { CHAPTERS, type GraphEdge, type GraphNode, type LevelDefinitionV2, type RestorationStage } from '../src/campaign/types';

const sourceDir = fileURLToPath(new URL('../authoring/', import.meta.url));
const outputDir = fileURLToPath(new URL('../public/assets/campaign/', import.meta.url));
const readJson = async <T>(file: string): Promise<T> => JSON.parse(await readFile(join(sourceDir, file), 'utf8'));

interface StageSource {
  id: string;
  requiresSinks?: string[];
  covers?: string[];
  enterNode?: string;
  transportTo?: string;
  effect?: string;
  requires?: string[];
  trigger?: Pick<RestorationStage, 'requires' | 'passive' | 'triggerSphere'>;
}
type LevelSource = Pick<LevelDefinitionV2,
  'id' | 'revision' | 'nodes' | 'edges' | 'sources' | 'sinks' | 'spawn' | 'requiredNodes' | 'completion'
> & { scene: string; stages: StageSource[] };
type StoryPage = { page: number; title: boolean; text: string };
type AssetSource = { file: string; source: string; license: string };

function corridors(nodes: readonly GraphNode[], edges: readonly GraphEdge[]): string[][] {
  const connected = new Set<string>();
  for (const edge of edges) {
    if (edge.kind !== 'walk') continue;
    connected.add(`${edge.from}>${edge.to}`);
    if (edge.bidirectional) connected.add(`${edge.to}>${edge.from}`);
  }

  const groups = new Map<string, { along: 'row' | 'col'; nodes: GraphNode[] }>();
  for (const node of nodes) {
    for (const axis of ['row', 'col'] as const) {
      if (node[axis] === undefined) continue;
      const key = `${node.region ?? 'world'}:${axis}:${node[axis]}`;
      const group = groups.get(key) ?? { along: axis === 'row' ? 'col' : 'row', nodes: [] };
      group.nodes.push(node);
      groups.set(key, group);
    }
  }
  const result: string[][] = [];
  for (const { along, nodes: group } of groups.values()) {
    group.sort((a, b) => (a[along] ?? 0) - (b[along] ?? 0));
    let run: string[] = [];
    for (const node of group) {
      if (run.length && !connected.has(`${run.at(-1)}>${node.id}`)) {
        if (run.length > 1) result.push(run);
        run = [];
      }
      run.push(node.id);
    }
    if (run.length > 1) result.push(run);
  }
  return result;
}

const stories = await readJson<Record<string, StoryPage[]>>('story.json');
const outputs = new Map<string, unknown>();
for (const [index, chapter] of CHAPTERS.entries()) {
  const level = await readJson<LevelSource>(`levels/${chapter.id}.json`);
  const { id, revision, completion, nodes, edges, sources, sinks, spawn, requiredNodes } = level;
  if (id !== chapter.id) throw new Error(`${chapter.id} 的关卡编号错误：${id}`);
  const story = stories[id];
  if (!story?.length) throw new Error(`${id} 缺少剧情`);
  const exhibit = completion === 'exhibit';
  const stages = level.stages.filter(stage => stage.id !== 'truth').map(stage => ({
    id: stage.id,
    sinks: (stage.requiresSinks ?? []).map(node => {
      const sink = sinks.find(sink => sink.node === node);
      if (!sink) throw new Error(`${id} 的 ${stage.id} 引用了不存在的洞口 ${node}`);
      return sink.id;
    }),
    coverage: stage.covers ?? [], at: stage.enterNode, transportTo: stage.transportTo,
    cue: stage.effect ?? stage.id, requires: stage.trigger?.requires ?? stage.requires,
    passive: stage.trigger?.passive ?? false, triggerSphere: stage.trigger?.triggerSphere,
  }));
  const definition: LevelDefinitionV2 = {
    schemaVersion: 2, id, revision, chapter: index + 1, title: chapter.title,
    nodes, edges, corridors: corridors(nodes, edges), sources, sinks, spawn, requiredNodes,
    completion, truthNode: level.stages.find(stage => stage.id === 'truth')?.enterNode, stages,
  };
  normalizeGraph(definition);
  outputs.set(`level${index + 1}.json`, {
    definition, story, stageDetails: level.stages.map(({ trigger, ...details }) => details), overrides: null,
    provenance: { mode: exhibit ? 'release-exhibit' : 'recovered', scene: level.scene },
    golden: exhibit ? undefined : await readJson(`golden/${id}.json`),
  });
}

const assets = [];
for (const { file, source, license } of await readJson<AssetSource[]>('asset-sources.json')) {
  const bytes = await readFile(join(outputDir, file));
  assets.push({ file, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), source, license });
}
outputs.set('asset-manifest.json', { schemaVersion: 1, assets, notice: '原项目素材依用户要求复用；未知授权不视为已确认授权。' });

for (const [file, contents] of outputs) {
  await writeFile(join(outputDir, file), JSON.stringify(contents));
}
console.log(`已生成 ${CHAPTERS.length} 章关卡和 ${assets.length} 项资源校验记录。`);
