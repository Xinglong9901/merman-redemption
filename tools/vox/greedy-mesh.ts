import type {
  MaterialGeometry,
  TransformedVoxel,
  Vec3i,
  VoxAsset,
  VoxMaterial,
  VoxelMesh,
} from './types';

const materialFor = (asset: VoxAsset, paletteIndex: number): VoxMaterial =>
  asset.materials.get(paletteIndex) ?? {
    id: paletteIndex,
    type: '_diffuse',
    weight: 0,
    roughness: 0.5,
    flux: 1,
    attributes: {},
  };

export const materialSlot = (asset: VoxAsset, paletteIndex: number): string => {
  const material = materialFor(asset, paletteIndex);
  if (material.type === '_glass') return 'glass';
  if (material.type === '_emit') return 'emissive';
  return 'opaque';
};

const srgbToLinearByte = (value: number): number => {
  const normalized = value / 255;
  const linear = normalized <= 0.04045
    ? normalized / 12.92
    : ((normalized + 0.055) / 1.055) ** 2.4;
  return Math.max(0, Math.min(255, Math.round(linear * 255)));
};

function addVector(a: readonly number[], b: readonly number[]): number[] {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

export function buildGreedyMesh(asset: VoxAsset, voxels: readonly TransformedVoxel[]): VoxelMesh {
  if (voxels.length === 0) throw new Error('Cannot mesh an empty VOX asset.');
  const min: number[] = [Infinity, Infinity, Infinity];
  const max: number[] = [-Infinity, -Infinity, -Infinity];
  for (const voxel of voxels) {
    min[0] = Math.min(min[0], voxel.x);
    min[1] = Math.min(min[1], voxel.y);
    min[2] = Math.min(min[2], voxel.z);
    max[0] = Math.max(max[0], voxel.x + 1);
    max[1] = Math.max(max[1], voxel.y + 1);
    max[2] = Math.max(max[2], voxel.z + 1);
  }
  const dims = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
  const volume = dims[0] * dims[1] * dims[2];
  if (volume <= 0 || volume > 300_000_000) throw new Error(`Unsafe VOX bounds volume ${volume}.`);

  const grid = new Uint8Array(volume);
  const gridIndex = (x: number, y: number, z: number): number => x + dims[0] * (y + dims[1] * z);
  for (const voxel of voxels) {
    grid[gridIndex(voxel.x - min[0], voxel.y - min[1], voxel.z - min[2])] = voxel.color;
  }

  const outerDims = [dims[0] + 2, dims[1] + 2, dims[2] + 2];
  const outerVolume = outerDims[0] * outerDims[1] * outerDims[2];
  const outsideAir = new Uint8Array(outerVolume);
  const outerIndex = (x: number, y: number, z: number): number => x + outerDims[0] * (y + outerDims[1] * z);
  const queue = new Int32Array(outerVolume);
  let head = 0;
  let tail = 0;
  queue[tail++] = 0;
  outsideAir[0] = 1;
  const directions = [[1,0,0],[-1,0,0],[0,1,0],[0,-1,0],[0,0,1],[0,0,-1]] as const;
  while (head < tail) {
    const index = queue[head++];
    const z = Math.floor(index / (outerDims[0] * outerDims[1]));
    const remainder = index - z * outerDims[0] * outerDims[1];
    const y = Math.floor(remainder / outerDims[0]);
    const x = remainder - y * outerDims[0];
    for (const [dx, dy, dz] of directions) {
      const nx = x + dx;
      const ny = y + dy;
      const nz = z + dz;
      if (nx < 0 || ny < 0 || nz < 0 || nx >= outerDims[0] || ny >= outerDims[1] || nz >= outerDims[2]) continue;
      const next = outerIndex(nx, ny, nz);
      if (outsideAir[next]) continue;
      const gx = nx - 1;
      const gy = ny - 1;
      const gz = nz - 1;
      const occupied = gx >= 0 && gy >= 0 && gz >= 0 && gx < dims[0] && gy < dims[1] && gz < dims[2]
        ? grid[gridIndex(gx, gy, gz)] !== 0
        : false;
      if (!occupied) {
        outsideAir[next] = 1;
        queue[tail++] = next;
      }
    }
  }

  const geometries = new Map<string, MaterialGeometry>();
  let quadCount = 0;
  const getGeometry = (paletteIndex: number): MaterialGeometry => {
    const slot = materialSlot(asset, paletteIndex);
    let geometry = geometries.get(slot);
    if (!geometry) {
      geometry = { slot, paletteIndex, positions: [], normals: [], colors: [], indices: [] };
      geometries.set(slot, geometry);
    }
    return geometry;
  };

  const visibleFace = (
    current: number,
    neighbor: number,
    neighborPosition: readonly number[],
  ): boolean => {
    if (current === 0) return false;
    if (neighbor === 0) {
      const outside = outerIndex(neighborPosition[0] + 1, neighborPosition[1] + 1, neighborPosition[2] + 1);
      return outsideAir[outside] === 1;
    }
    if (materialSlot(asset, current) === materialSlot(asset, neighbor)) return false;
    return materialFor(asset, neighbor).type === '_glass';
  };

  const emitQuad = (
    axis: number,
    sign: -1 | 1,
    layer: number,
    startU: number,
    startV: number,
    width: number,
    height: number,
    paletteIndex: number,
  ): void => {
    const u = (axis + 1) % 3;
    const v = (axis + 2) % 3;
    const p = [0, 0, 0];
    p[axis] = min[axis] + layer + (sign > 0 ? 1 : 0);
    p[u] = min[u] + startU;
    p[v] = min[v] + startV;
    const du = [0, 0, 0];
    const dv = [0, 0, 0];
    du[u] = width;
    dv[v] = height;
    const unityVertices = sign > 0
      ? [p, addVector(p, du), addVector(addVector(p, du), dv), addVector(p, dv)]
      : [p, addVector(p, dv), addVector(addVector(p, du), dv), addVector(p, du)];
    const normal = [0, 0, 0];
    normal[axis] = sign;
    const gltfNormal = [-normal[0], normal[1], normal[2]];
    const colorOffset = paletteIndex * 4;
    const color = [
      srgbToLinearByte(asset.palette[colorOffset]),
      srgbToLinearByte(asset.palette[colorOffset + 1]),
      srgbToLinearByte(asset.palette[colorOffset + 2]),
      asset.palette[colorOffset + 3],
    ];
    const geometry = getGeometry(paletteIndex);
    const base = geometry.positions.length / 3;
    for (const vertex of unityVertices) {
      geometry.positions.push(-vertex[0], vertex[1], vertex[2]);
      geometry.normals.push(...gltfNormal);
      geometry.colors.push(...color);
    }
    geometry.indices.push(base, base + 2, base + 1, base, base + 3, base + 2);
    quadCount += 1;
  };

  for (let axis = 0; axis < 3; axis += 1) {
    const u = (axis + 1) % 3;
    const v = (axis + 2) % 3;
    const mask = new Uint16Array(dims[u] * dims[v]);
    for (const sign of [-1, 1] as const) {
      for (let layer = 0; layer < dims[axis]; layer += 1) {
        mask.fill(0);
        for (let vv = 0; vv < dims[v]; vv += 1) {
          for (let uu = 0; uu < dims[u]; uu += 1) {
            const point = [0, 0, 0];
            point[axis] = layer;
            point[u] = uu;
            point[v] = vv;
            const neighbor = [...point];
            neighbor[axis] += sign;
            const currentColor = grid[gridIndex(point[0], point[1], point[2])];
            const neighborColor = neighbor[axis] >= 0 && neighbor[axis] < dims[axis]
              ? grid[gridIndex(neighbor[0], neighbor[1], neighbor[2])]
              : 0;
            if (visibleFace(currentColor, neighborColor, neighbor)) mask[uu + dims[u] * vv] = currentColor;
          }
        }

        for (let vv = 0; vv < dims[v]; vv += 1) {
          for (let uu = 0; uu < dims[u];) {
            const key = mask[uu + dims[u] * vv];
            if (key === 0) {
              uu += 1;
              continue;
            }
            let width = 1;
            while (uu + width < dims[u] && mask[uu + width + dims[u] * vv] === key) width += 1;
            let height = 1;
            heightLoop: while (vv + height < dims[v]) {
              for (let offset = 0; offset < width; offset += 1) {
                if (mask[uu + offset + dims[u] * (vv + height)] !== key) break heightLoop;
              }
              height += 1;
            }
            emitQuad(axis, sign, layer, uu, vv, width, height, key);
            for (let clearV = 0; clearV < height; clearV += 1) {
              for (let clearU = 0; clearU < width; clearU += 1) {
                mask[uu + clearU + dims[u] * (vv + clearV)] = 0;
              }
            }
            uu += width;
          }
        }
      }
    }
  }

  const vertexCount = [...geometries.values()].reduce((total, geometry) => total + geometry.positions.length / 3, 0);
  return {
    geometries,
    quadCount,
    triangleCount: quadCount * 2,
    vertexCount,
    bounds: { min: min as unknown as Vec3i, max: max as unknown as Vec3i },
    voxelCount: voxels.length,
  };
}
