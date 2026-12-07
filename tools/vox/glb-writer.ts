import { Document, NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS, KHRMaterialsUnlit } from '@gltf-transform/extensions';
import { dedup, meshopt, prune } from '@gltf-transform/functions';
import { MeshoptEncoder } from 'meshoptimizer';
import type { VoxAsset, VoxelMesh } from './types';

export interface WriteGlbOptions {
  assetId: string;
  source: string;
  output: string;
  mesh: VoxelMesh;
  asset: VoxAsset;
  compressed?: boolean;
}

export async function writeGlb(options: WriteGlbOptions): Promise<void> {
  const { assetId, source, output, mesh, asset } = options;
  const document = new Document();
  const buffer = document.createBuffer('buffer');
  const gltfMesh = document.createMesh(assetId);
  const unlitExtension = document.createExtension(KHRMaterialsUnlit);

  for (const geometry of mesh.geometries.values()) {
    const position = document.createAccessor(`${geometry.slot}:POSITION`, buffer)
      .setType('VEC3')
      .setArray(new Float32Array(geometry.positions));
    const normal = document.createAccessor(`${geometry.slot}:NORMAL`, buffer)
      .setType('VEC3')
      .setArray(new Float32Array(geometry.normals));
    const color = document.createAccessor(`${geometry.slot}:COLOR_0`, buffer)
      .setType('VEC4')
      .setArray(new Uint8Array(geometry.colors))
      .setNormalized(true);
    const IndexArray = geometry.positions.length / 3 > 65_535 ? Uint32Array : Uint16Array;
    const indices = document.createAccessor(`${geometry.slot}:indices`, buffer)
      .setType('SCALAR')
      .setArray(new IndexArray(geometry.indices));

    const material = document.createMaterial(geometry.slot)
      .setBaseColorFactor([1, 1, 1, 1])
      .setMetallicFactor(0)
      .setRoughnessFactor(0.82);

    if (geometry.slot === 'glass') {
      material
        .setAlphaMode('BLEND')
        .setBaseColorFactor([1, 1, 1, 0.42])
        .setDoubleSided(true);
    }
    if (geometry.slot === 'emissive') {
      material.setExtension('KHR_materials_unlit', unlitExtension.createUnlit());
    }

    gltfMesh.addPrimitive(
      document.createPrimitive()
        .setAttribute('POSITION', position)
        .setAttribute('NORMAL', normal)
        .setAttribute('COLOR_0', color)
        .setIndices(indices)
        .setMaterial(material),
    );
  }

  const node = document.createNode(assetId).setMesh(gltfMesh).setExtras({
    source,
    voxVersion: asset.version,
    voxelCount: mesh.voxelCount,
    boundsUnity: mesh.bounds,
    quadCount: mesh.quadCount,
  });
  const scene = document.createScene('Scene').addChild(node);
  document.getRoot().setDefaultScene(scene).setExtras({ generator: 'Merman VOX pipeline' });

  const io = new NodeIO()
    .registerExtensions(ALL_EXTENSIONS)
    .registerDependencies({ 'meshopt.encoder': MeshoptEncoder });
  if (options.compressed !== false) {
    await MeshoptEncoder.ready;
    await document.transform(dedup(), prune(), meshopt({ encoder: MeshoptEncoder, level: 'medium' }));
  } else {
    await document.transform(dedup(), prune());
  }
  await io.write(output, document);
}
