export type Vec3i = readonly [number, number, number];

export interface RawVoxel {
  x: number;
  y: number;
  z: number;
  color: number;
}

export interface VoxMaterial {
  id: number;
  type: '_diffuse' | '_metal' | '_glass' | '_emit';
  weight: number;
  roughness: number;
  flux: number;
  attributes: Record<string, string>;
}

export interface VoxModel {
  size: Vec3i;
  voxels: RawVoxel[];
}

export interface TransformNode {
  kind: 'transform';
  id: number;
  attributes: Record<string, string>;
  childId: number;
  layerId: number;
  frames: Record<string, string>[];
}

export interface GroupNode {
  kind: 'group';
  id: number;
  attributes: Record<string, string>;
  children: number[];
}

export interface ShapeNode {
  kind: 'shape';
  id: number;
  attributes: Record<string, string>;
  models: { modelId: number; attributes: Record<string, string> }[];
}

export type VoxNode = TransformNode | GroupNode | ShapeNode;

export interface VoxLayer {
  id: number;
  attributes: Record<string, string>;
}

export interface VoxAsset {
  version: number;
  models: VoxModel[];
  palette: Uint8Array;
  materials: Map<number, VoxMaterial>;
  nodes: Map<number, VoxNode>;
  layers: Map<number, VoxLayer>;
}

export interface Matrix3Transform {
  rotation: readonly number[];
  translation: Vec3i;
}

export interface VoxelInstance {
  modelId: number;
  transform: Matrix3Transform;
}

export interface TransformedVoxel {
  x: number;
  y: number;
  z: number;
  color: number;
}

export interface MaterialGeometry {
  slot: string;
  paletteIndex: number;
  positions: number[];
  normals: number[];
  colors: number[];
  indices: number[];
}

export interface VoxelMesh {
  geometries: Map<string, MaterialGeometry>;
  quadCount: number;
  triangleCount: number;
  vertexCount: number;
  bounds: {
    min: Vec3i;
    max: Vec3i;
  };
  voxelCount: number;
}
