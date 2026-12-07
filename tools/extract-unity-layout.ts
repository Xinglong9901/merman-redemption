import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { Matrix4, Quaternion, Vector3 } from 'three';

type Vector3Tuple = [number, number, number];
type QuaternionTuple = [number, number, number, number];

interface SceneGameObject {
  id: string;
  name: string;
  active: boolean;
}

interface SceneTransform {
  id: string;
  gameObjectId: string;
  parentId: string;
  position: Vector3Tuple;
  rotation: QuaternionTuple;
  scale: Vector3Tuple;
}

interface PrefabPlacement {
  instanceId: string;
  prefabGuid: string;
  prefabPath?: string;
  voxelSource?: string;
  name?: string;
  parentTransformId: string;
  parentPath: string[];
  localPosition: Vector3Tuple;
  localRotation: QuaternionTuple;
  localScale: Vector3Tuple;
  position: Vector3Tuple;
  rotation: QuaternionTuple;
  scale: Vector3Tuple;
  active?: boolean;
  activeInHierarchy: boolean;
  unresolvedTransform: boolean;
}

const sampleRoot = resolve('authoring/legacy-neoncity0');
const scenePath = resolve(sampleRoot, 'neoncity0.unity');
const outputPath = resolve(process.cwd(), 'src/content/generated/legacy-neoncity0-layout.json');
// Resolved from this sample's prefab .meta GUIDs and voxelFileObject references.
const prefabLinks = JSON.parse(await readFile(resolve(sampleRoot, 'prefab-links.json'), 'utf8')) as
  Record<string, { prefabPath: string; voxelSource?: string }>;

const scalar = (body: string, key: string, fallback: number): number => {
  const value = Number(body.match(new RegExp(`${key}:\\s*([^,}\\r\\n]+)`))?.[1]);
  return Number.isFinite(value) ? value : fallback;
};

const vector3 = (body: string, key: string, fallback: Vector3Tuple): Vector3Tuple => {
  const inline = body.match(new RegExp(`${key}:\\s*\\{([^}]+)\\}`))?.[1];
  if (!inline) return [...fallback];
  return [scalar(inline, 'x', fallback[0]), scalar(inline, 'y', fallback[1]), scalar(inline, 'z', fallback[2])];
};

const quaternion = (body: string, key: string, fallback: QuaternionTuple): QuaternionTuple => {
  const inline = body.match(new RegExp(`${key}:\\s*\\{([^}]+)\\}`))?.[1];
  if (!inline) return [...fallback];
  return [
    scalar(inline, 'x', fallback[0]),
    scalar(inline, 'y', fallback[1]),
    scalar(inline, 'z', fallback[2]),
    scalar(inline, 'w', fallback[3]),
  ];
};

const compose = (position: Vector3Tuple, rotation: QuaternionTuple, scale: Vector3Tuple): Matrix4 =>
  new Matrix4().compose(new Vector3(...position), new Quaternion(...rotation), new Vector3(...scale));

const scene = await readFile(scenePath, 'utf8');
const documents = scene.split(/^--- !u!/m).slice(1);
const gameObjects = new Map<string, SceneGameObject>();
const transforms = new Map<string, SceneTransform>();

for (const document of documents) {
  const header = document.match(/^(\d+) &(-?\d+)(?: stripped)?/);
  if (!header) continue;
  const [, classId, id] = header;
  if (classId === '1') {
    gameObjects.set(id, {
      id,
      name: document.match(/\n  m_Name:\s*([^\r\n]*)/)?.[1].trim() || `GameObject ${id}`,
      active: document.match(/\n  m_IsActive:\s*(\d+)/)?.[1] !== '0',
    });
  } else if (classId === '4' && document.includes('m_LocalPosition:')) {
    transforms.set(id, {
      id,
      gameObjectId: document.match(/m_GameObject:\s*\{fileID:\s*(-?\d+)/)?.[1] ?? '0',
      parentId: document.match(/m_Father:\s*\{fileID:\s*(-?\d+)/)?.[1] ?? '0',
      position: vector3(document, 'm_LocalPosition', [0, 0, 0]),
      rotation: quaternion(document, 'm_LocalRotation', [0, 0, 0, 1]),
      scale: vector3(document, 'm_LocalScale', [1, 1, 1]),
    });
  }
}

const worldMatrices = new Map<string, Matrix4>();
function worldMatrix(transformId: string, stack = new Set<string>()): Matrix4 {
  if (!transformId || transformId === '0') return new Matrix4();
  const cached = worldMatrices.get(transformId);
  if (cached) return cached.clone();
  const transform = transforms.get(transformId);
  if (!transform || stack.has(transformId)) return new Matrix4();
  stack.add(transformId);
  const local = compose(transform.position, transform.rotation, transform.scale);
  const world = transform.parentId === '0' ? local : worldMatrix(transform.parentId, stack).multiply(local);
  stack.delete(transformId);
  worldMatrices.set(transformId, world.clone());
  return world;
}

function parentPath(transformId: string): string[] {
  const path: string[] = [];
  const visited = new Set<string>();
  let current = transformId;
  while (current && current !== '0' && !visited.has(current)) {
    visited.add(current);
    const transform = transforms.get(current);
    if (!transform) break;
    path.unshift(gameObjects.get(transform.gameObjectId)?.name ?? `Transform ${current}`);
    current = transform.parentId;
  }
  return path;
}

function hierarchyActive(transformId: string): boolean {
  const visited = new Set<string>();
  let current = transformId;
  while (current && current !== '0' && !visited.has(current)) {
    visited.add(current);
    const transform = transforms.get(current);
    if (!transform) break;
    if (gameObjects.get(transform.gameObjectId)?.active === false) return false;
    current = transform.parentId;
  }
  return true;
}

const placements: PrefabPlacement[] = [];
for (const document of documents) {
  const header = document.match(/^1001 &(-?\d+)/);
  if (!header) continue;
  const sourceGuid = document.match(/m_SourcePrefab:\s*\{fileID:\s*[^,}]+,\s*guid:\s*([a-f0-9]+)/)?.[1];
  if (!sourceGuid) continue;
  const modificationBlock = document.match(/m_Modification:\s*\n([\s\S]*?)(?=\n  m_SourcePrefab:)/)?.[1] ?? '';
  const parentTransformId = modificationBlock.match(/m_TransformParent:\s*\{fileID:\s*(-?\d+)/)?.[1] ?? '0';
  const entryPattern = /- target:\s*\{fileID:\s*([^,}]+),\s*guid:\s*([a-f0-9]+)[^}]*\}\s*\n\s*propertyPath:\s*([^\r\n]+)\s*\n\s*value:\s*([^\r\n]*)/g;
  const byTarget = new Map<string, Map<string, string>>();
  for (const match of modificationBlock.matchAll(entryPattern)) {
    const target = match[1].trim();
    const properties = byTarget.get(target) ?? new Map<string, string>();
    properties.set(match[3].trim(), match[4].trim());
    byTarget.set(target, properties);
  }
  const transform = [...byTarget.values()].find((properties) =>
    properties.has('m_LocalPosition.x') && properties.has('m_LocalPosition.y') && properties.has('m_LocalPosition.z'));
  const gameObject = [...byTarget.values()].find((properties) => properties.has('m_Name') || properties.has('m_IsActive'));
  const numberValue = (properties: Map<string, string> | undefined, key: string, fallback: number): number => {
    const value = Number(properties?.get(key));
    return Number.isFinite(value) ? value : fallback;
  };
  const localPosition: Vector3Tuple = [
    numberValue(transform, 'm_LocalPosition.x', 0),
    numberValue(transform, 'm_LocalPosition.y', 0),
    numberValue(transform, 'm_LocalPosition.z', 0),
  ];
  const localRotation: QuaternionTuple = [
    numberValue(transform, 'm_LocalRotation.x', 0),
    numberValue(transform, 'm_LocalRotation.y', 0),
    numberValue(transform, 'm_LocalRotation.z', 0),
    numberValue(transform, 'm_LocalRotation.w', 1),
  ];
  const localScale: Vector3Tuple = [
    numberValue(transform, 'm_LocalScale.x', 1),
    numberValue(transform, 'm_LocalScale.y', 1),
    numberValue(transform, 'm_LocalScale.z', 1),
  ];
  const world = worldMatrix(parentTransformId).multiply(compose(localPosition, localRotation, localScale));
  const worldPosition = new Vector3();
  const worldRotation = new Quaternion();
  const worldScale = new Vector3();
  world.decompose(worldPosition, worldRotation, worldScale);
  const active = gameObject?.has('m_IsActive') ? gameObject.get('m_IsActive') !== '0' : undefined;
  const link = prefabLinks[sourceGuid];
  if (!link) throw new Error(`Add prefab GUID ${sourceGuid} to authoring/legacy-neoncity0/prefab-links.json.`);
  placements.push({
    instanceId: header[1],
    prefabGuid: sourceGuid,
    prefabPath: link.prefabPath,
    voxelSource: link.voxelSource,
    name: gameObject?.get('m_Name') || undefined,
    parentTransformId,
    parentPath: parentPath(parentTransformId),
    localPosition,
    localRotation,
    localScale,
    position: worldPosition.toArray() as Vector3Tuple,
    rotation: worldRotation.toArray() as QuaternionTuple,
    scale: worldScale.toArray() as Vector3Tuple,
    active,
    activeInHierarchy: active !== false && hierarchyActive(parentTransformId),
    unresolvedTransform: !transform,
  });
}

const result = {
  schemaVersion: 2,
  coordinateSpace: 'unity-world',
  source: 'Assets/Demo/Scenes/neoncity0.unity',
  prefabInstances: placements.length,
  voxelPlacements: placements.filter((placement) => placement.voxelSource).length,
  activeVoxelPlacements: placements.filter((placement) => placement.voxelSource && placement.activeInHierarchy).length,
  unresolvedTransforms: placements.filter((placement) => placement.unresolvedTransform).length,
  placements,
};
const previous = await readFile(outputPath, 'utf8').then(
  (text) => JSON.parse(text),
  (error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return {};
  },
);
delete previous.extractedAt;
if (JSON.stringify(result) !== JSON.stringify(previous)) {
  await mkdir(dirname(outputPath), { recursive: true });
  await writeFile(outputPath, `${JSON.stringify({ ...result, extractedAt: new Date().toISOString() }, null, 2)}\n`, 'utf8');
}

process.stdout.write(
  `Extracted ${placements.length} prefab instances (${placements.filter((item) => item.voxelSource).length} VOX-backed, ` +
  `${placements.filter((item) => item.voxelSource && item.activeInHierarchy).length} active in hierarchy).\n`,
);
