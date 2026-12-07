import { readFile } from 'node:fs/promises';
import type {
  GroupNode,
  RawVoxel,
  ShapeNode,
  TransformNode,
  Vec3i,
  VoxAsset,
  VoxLayer,
  VoxMaterial,
  VoxModel,
} from './types';

class Cursor {
  readonly view: DataView;

  constructor(
    readonly data: Uint8Array,
    public offset = 0,
    readonly end = data.byteLength,
  ) {
    this.view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  }

  ensure(bytes: number): void {
    if (this.offset + bytes > this.end) throw new Error(`Unexpected end of VOX data at ${this.offset}.`);
  }

  u8(): number {
    this.ensure(1);
    return this.view.getUint8(this.offset++);
  }

  i32(): number {
    this.ensure(4);
    const value = this.view.getInt32(this.offset, true);
    this.offset += 4;
    return value;
  }

  ascii(length: number): string {
    this.ensure(length);
    const text = new TextDecoder('ascii').decode(this.data.subarray(this.offset, this.offset + length));
    this.offset += length;
    return text;
  }

  string(): string {
    const length = this.i32();
    if (length < 0) throw new Error('Negative VOX string length.');
    this.ensure(length);
    const text = new TextDecoder().decode(this.data.subarray(this.offset, this.offset + length));
    this.offset += length;
    return text;
  }

  dict(): Record<string, string> {
    const count = this.i32();
    if (count < 0 || count > 100_000) throw new Error(`Invalid VOX dictionary size ${count}.`);
    const value: Record<string, string> = {};
    for (let index = 0; index < count; index += 1) value[this.string()] = this.string();
    return value;
  }
}

function fallbackPalette(): Uint8Array {
  const palette = new Uint8Array(256 * 4);
  for (let index = 1; index < 256; index += 1) {
    const value = Math.round(((index - 1) / 254) * 255);
    palette[index * 4] = value;
    palette[index * 4 + 1] = value;
    palette[index * 4 + 2] = value;
    palette[index * 4 + 3] = 255;
  }
  return palette;
}

const numberAttribute = (value: string | undefined, fallback: number): number => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
};

function parseMaterial(id: number, attributes: Record<string, string>): VoxMaterial {
  const rawType = attributes._type;
  const type: VoxMaterial['type'] =
    rawType === '_metal' || rawType === '_glass' || rawType === '_emit' ? rawType : '_diffuse';
  return {
    id,
    type,
    weight: numberAttribute(attributes._weight, type === '_diffuse' ? 0 : 1),
    roughness: numberAttribute(attributes._rough, 0.5),
    flux: numberAttribute(attributes._flux, 1),
    attributes,
  };
}

export async function readVox(path: string): Promise<VoxAsset> {
  const bytes = new Uint8Array(await readFile(path));
  const cursor = new Cursor(bytes);
  if (cursor.ascii(4) !== 'VOX ') throw new Error(`${path} is not a MagicaVoxel VOX file.`);
  const version = cursor.i32();
  if (version !== 150) throw new Error(`${path} uses unsupported VOX version ${version}.`);

  const models: VoxModel[] = [];
  let pendingSize: Vec3i | null = null;
  let palette = fallbackPalette();
  const materials = new Map<number, VoxMaterial>();
  const nodes = new Map<number, TransformNode | GroupNode | ShapeNode>();
  const layers = new Map<number, VoxLayer>();

  const parseRange = (start: number, end: number): void => {
    const range = new Cursor(bytes, start, end);
    while (range.offset < end) {
      range.ensure(12);
      const id = range.ascii(4);
      const contentSize = range.i32();
      const childrenSize = range.i32();
      if (contentSize < 0 || childrenSize < 0) throw new Error(`Invalid ${id} chunk length.`);
      const contentStart = range.offset;
      const contentEnd = contentStart + contentSize;
      const childrenEnd = contentEnd + childrenSize;
      if (childrenEnd > end) throw new Error(`${id} chunk exceeds its parent bounds.`);
      const content = new Cursor(bytes, contentStart, contentEnd);

      switch (id) {
        case 'SIZE':
          pendingSize = [content.i32(), content.i32(), content.i32()];
          break;
        case 'XYZI': {
          if (!pendingSize) throw new Error('XYZI appeared before SIZE.');
          const count = content.i32();
          const voxels: RawVoxel[] = [];
          for (let index = 0; index < count; index += 1) {
            voxels.push({ x: content.u8(), y: content.u8(), z: content.u8(), color: content.u8() });
          }
          models.push({ size: pendingSize, voxels });
          pendingSize = null;
          break;
        }
        case 'RGBA': {
          const parsed = new Uint8Array(256 * 4);
          for (let index = 0; index < 256; index += 1) {
            const paletteIndex = index < 255 ? index + 1 : 0;
            const offset = paletteIndex * 4;
            parsed[offset] = content.u8();
            parsed[offset + 1] = content.u8();
            parsed[offset + 2] = content.u8();
            parsed[offset + 3] = content.u8();
          }
          palette = parsed;
          break;
        }
        case 'MATL': {
          const materialId = content.i32();
          const attributes = content.dict();
          materials.set(materialId, parseMaterial(materialId, attributes));
          break;
        }
        case 'nTRN': {
          const nodeId = content.i32();
          const attributes = content.dict();
          const childId = content.i32();
          content.i32();
          const layerId = content.i32();
          const frameCount = content.i32();
          const frames: Record<string, string>[] = [];
          for (let frame = 0; frame < frameCount; frame += 1) frames.push(content.dict());
          nodes.set(nodeId, { kind: 'transform', id: nodeId, attributes, childId, layerId, frames });
          break;
        }
        case 'nGRP': {
          const nodeId = content.i32();
          const attributes = content.dict();
          const childCount = content.i32();
          const children: number[] = [];
          for (let index = 0; index < childCount; index += 1) children.push(content.i32());
          nodes.set(nodeId, { kind: 'group', id: nodeId, attributes, children });
          break;
        }
        case 'nSHP': {
          const nodeId = content.i32();
          const attributes = content.dict();
          const modelCount = content.i32();
          const shapeModels: ShapeNode['models'] = [];
          for (let index = 0; index < modelCount; index += 1) {
            shapeModels.push({ modelId: content.i32(), attributes: content.dict() });
          }
          nodes.set(nodeId, { kind: 'shape', id: nodeId, attributes, models: shapeModels });
          break;
        }
        case 'LAYR': {
          const layerId = content.i32();
          const attributes = content.dict();
          content.i32();
          layers.set(layerId, { id: layerId, attributes });
          break;
        }
        default:
          break;
      }

      if (childrenSize > 0) parseRange(contentEnd, childrenEnd);
      range.offset = childrenEnd;
    }
  };

  parseRange(cursor.offset, bytes.byteLength);
  if (models.length === 0) throw new Error(`${path} does not contain a voxel model.`);
  return { version, models, palette, materials, nodes, layers };
}
