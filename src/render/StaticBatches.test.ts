import { describe,it,expect } from 'vitest';
import * as THREE from 'three';
import { batchStaticArt } from './StaticBatches';

describe('original static art batching',()=>{
  it('keeps independently lit window slots separate from initially identical walls',()=>{
    const world=new THREE.Group(),building=new THREE.Group();
    building.userData.unityRendererPathId=32;world.add(building);
    for(const slot of ['wall','window','window']){
      const material=new THREE.MeshStandardMaterial();
      material.userData.unityAsset=slot;building.add(new THREE.Mesh(new THREE.BoxGeometry(),material));
    }
    const [wall,window]=building.children as THREE.Mesh<THREE.BoxGeometry,THREE.MeshStandardMaterial>[];
    batchStaticArt(world,new Set(),new Map([[32,'red']]));
    window.material.emissive.set(0xff0000);
    const batch=world.children.find(child=>child.name==='Static art batch') as THREE.Mesh;
    expect(batch.material).toBe(window.material);
    expect(wall.visible).toBe(true);
    expect(wall.material.emissive.getHex()).toBe(0);
  });
  it('does not merge distant regions into one unculled object',()=>{
    const world=new THREE.Group(),material=new THREE.MeshStandardMaterial();
    for(const x of [0,1,42,43]){const m=new THREE.Mesh(new THREE.BoxGeometry(),material);m.position.x=x;world.add(m);}
    const hidden=batchStaticArt(world,new Set(),new Map(),true);expect(hidden).toHaveLength(4);expect(world.children.filter(o=>o.name==='Static art batch')).toHaveLength(2);
  });
  it('preserves outward winding when baking negative scale',()=>{
    const world=new THREE.Group(),material=new THREE.MeshStandardMaterial();
    for(const x of [-1,1]){const m=new THREE.Mesh(new THREE.PlaneGeometry(),material);m.scale.x=x;world.add(m);}
    batchStaticArt(world,new Set(),new Map());const batch=world.children.find(o=>o.name==='Static art batch')as THREE.Mesh,g=batch.geometry,index=g.index!,positions=g.getAttribute('position'),normals=g.getAttribute('normal');
    for(let i=0;i<index.count;i+=3){const a=new THREE.Vector3().fromBufferAttribute(positions,index.getX(i)),b=new THREE.Vector3().fromBufferAttribute(positions,index.getX(i+1)),c=new THREE.Vector3().fromBufferAttribute(positions,index.getX(i+2)),n=new THREE.Vector3().fromBufferAttribute(normals,index.getX(i));expect(b.sub(a).cross(c.sub(a)).dot(n)).toBeGreaterThan(0);}
  });
});
