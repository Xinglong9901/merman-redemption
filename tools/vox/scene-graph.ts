import type {
  Matrix3Transform,
  TransformedVoxel,
  Vec3i,
  VoxelInstance,
  VoxAsset,
  VoxNode,
} from './types';

const IDENTITY: Matrix3Transform = {
  rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1],
  translation: [0, 0, 0],
};

const parseTranslation = (value?: string): Vec3i => {
  if (!value) return [0, 0, 0];
  const parts = value.trim().split(/\s+/).map(Number);
  return parts.length === 3 && parts.every(Number.isFinite)
    ? [parts[0], parts[1], parts[2]]
    : [0, 0, 0];
};

function decodeRotation(value?: string): readonly number[] {
  if (!value) return IDENTITY.rotation;
  const encoded = Number(value);
  if (!Number.isInteger(encoded)) throw new Error(`Invalid VOX rotation ${value}.`);
  const row0Axis = encoded & 3;
  const row1Axis = (encoded >> 2) & 3;
  const row2Axis = 3 - row0Axis - row1Axis;
  if (new Set([row0Axis, row1Axis, row2Axis]).size !== 3 || row2Axis < 0 || row2Axis > 2) {
    throw new Error(`Invalid VOX rotation bitfield ${encoded}.`);
  }
  const signs = [
    (encoded & 16) === 0 ? 1 : -1,
    (encoded & 32) === 0 ? 1 : -1,
    (encoded & 64) === 0 ? 1 : -1,
  ];
  const matrix = new Array<number>(9).fill(0);
  matrix[row0Axis] = signs[0];
  matrix[3 + row1Axis] = signs[1];
  matrix[6 + row2Axis] = signs[2];
  return matrix;
}

const transformVector = (matrix: readonly number[], vector: readonly number[]): Vec3i => [
  matrix[0] * vector[0] + matrix[1] * vector[1] + matrix[2] * vector[2],
  matrix[3] * vector[0] + matrix[4] * vector[1] + matrix[5] * vector[2],
  matrix[6] * vector[0] + matrix[7] * vector[1] + matrix[8] * vector[2],
];

function compose(parent: Matrix3Transform, local: Matrix3Transform): Matrix3Transform {
  const a = parent.rotation;
  const b = local.rotation;
  const rotation = new Array<number>(9).fill(0);
  for (let row = 0; row < 3; row += 1) {
    for (let col = 0; col < 3; col += 1) {
      for (let inner = 0; inner < 3; inner += 1) {
        rotation[row * 3 + col] += a[row * 3 + inner] * b[inner * 3 + col];
      }
    }
  }
  const translated = transformVector(parent.rotation, local.translation);
  return {
    rotation,
    translation: [
      translated[0] + parent.translation[0],
      translated[1] + parent.translation[1],
      translated[2] + parent.translation[2],
    ],
  };
}

const isHidden = (attributes: Record<string, string> | undefined): boolean => attributes?._hidden === '1';

export function collectVisibleInstances(asset: VoxAsset): VoxelInstance[] {
  if (asset.nodes.size === 0) return asset.models.map((_, modelId) => ({ modelId, transform: IDENTITY }));
  const referenced = new Set<number>();
  for (const node of asset.nodes.values()) {
    if (node.kind === 'transform') referenced.add(node.childId);
    if (node.kind === 'group') for (const child of node.children) referenced.add(child);
  }
  const roots = [...asset.nodes.keys()].filter((id) => !referenced.has(id));
  const instances: VoxelInstance[] = [];

  const visit = (nodeId: number, parent: Matrix3Transform, inheritedHidden: boolean): void => {
    const node: VoxNode | undefined = asset.nodes.get(nodeId);
    if (!node) throw new Error(`Missing VOX scene node ${nodeId}.`);
    const hidden = inheritedHidden || isHidden(node.attributes);
    if (node.kind === 'transform') {
      const frame = node.frames[0] ?? {};
      const layerHidden = isHidden(asset.layers.get(node.layerId)?.attributes);
      const local: Matrix3Transform = {
        rotation: decodeRotation(frame._r),
        translation: parseTranslation(frame._t),
      };
      visit(node.childId, compose(parent, local), hidden || layerHidden || isHidden(frame));
      return;
    }
    if (node.kind === 'group') {
      for (const child of node.children) visit(child, parent, hidden);
      return;
    }
    if (!hidden) {
      for (const model of node.models) {
        if (!isHidden(model.attributes)) instances.push({ modelId: model.modelId, transform: parent });
      }
    }
  };

  for (const root of roots) visit(root, IDENTITY, false);
  if (instances.length === 0) throw new Error('VOX scene graph has no visible model instances.');
  return instances;
}

export function transformVoxels(asset: VoxAsset): TransformedVoxel[] {
  const instances = collectVisibleInstances(asset);
  const transformed = new Map<string, TransformedVoxel>();
  for (const instance of instances) {
    const model = asset.models[instance.modelId];
    if (!model) throw new Error(`VOX scene references missing model ${instance.modelId}.`);
    const [sizeX, sizeY, sizeZ] = model.size;
    const center = [sizeX / 2, sizeY / 2, sizeZ / 2] as const;
    for (const voxel of model.voxels) {
      const relative = [
        voxel.x + 0.5 - center[0],
        voxel.y + 0.5 - center[1],
        voxel.z + 0.5 - center[2],
      ];
      const rotated = transformVector(instance.transform.rotation, relative);
      const positioned = [
        rotated[0] + instance.transform.translation[0],
        rotated[1] + instance.transform.translation[1],
        rotated[2] + instance.transform.translation[2],
      ];
      const q = [
        Math.floor(positioned[0] + sizeX),
        Math.floor(positioned[1] + sizeY),
        Math.floor(positioned[2]),
      ];
      const result: TransformedVoxel = {
        x: sizeX - 1 - q[0],
        y: q[2],
        z: sizeY - 1 - q[1],
        color: voxel.color,
      };
      transformed.set(`${result.x},${result.y},${result.z}`, result);
    }
  }
  return [...transformed.values()];
}
