import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

/** Merge only immutable, currently visible art. Animated roots and light groups remain independent. */
export function batchStaticArt(world:THREE.Group,animated:Set<number>,lightGroups:Map<number,string>,regional=false):THREE.Mesh[]{
  world.updateWorldMatrix(true,true);const inverse=world.matrixWorld.clone().invert(),groups=new Map<string,THREE.Mesh[]>();
  world.traverse(o=>{
    if(!(o instanceof THREE.Mesh)||o instanceof THREE.SkinnedMesh||Array.isArray(o.material)||!(o.material instanceof THREE.MeshStandardMaterial)||o.material.transparent)return;
    let group='',parent:THREE.Object3D|null=o;
    while(parent&&parent!==world){if(!parent.visible||animated.has(parent.userData.unityTransformPathId))return;const binding=lightGroups.get(parent.userData.unityRendererPathId);if(binding)group=binding;parent=parent.parent;}
    const center=new THREE.Vector3();o.getWorldPosition(center);
    const region=regional?(center.x>20?'distant':'main'):'';
    // A dark window and its wall can initially have identical PBR values.
    // A sink toggles the original Unity slots separately after this batch is built.
    const m=o.material;
    const dynamicMaterial=group?(m.userData.unityAsset??m.uuid):null;
    const key=JSON.stringify([region,group,dynamicMaterial,m.map?.uuid,m.emissiveMap?.uuid,m.normalMap?.uuid,m.aoMap?.uuid,m.color.toArray(),m.emissive.toArray(),m.emissiveIntensity,m.roughness,m.metalness,m.side,m.alphaTest,m.vertexColors,Object.entries(o.geometry.attributes).map(([k,a])=>[k,(a as THREE.BufferAttribute).itemSize,(a as THREE.BufferAttribute).normalized]),!!o.geometry.index]);
    const list=groups.get(key)??[];list.push(o);groups.set(key,list);
  });
  const hidden:THREE.Mesh[]=[];
  for(const meshes of groups.values()){
    if(meshes.length<2)continue;const geometries=meshes.map(m=>{
      const matrix=inverse.clone().multiply(m.matrixWorld),geometry=m.geometry.clone().applyMatrix4(matrix);
      // Baking a mirrored transform must also reverse its triangle winding.
      if(matrix.determinant()<0){if(!geometry.index)geometry.setIndex(Array.from({length:geometry.getAttribute('position').count},(_,i)=>i));const index=geometry.index!;for(let i=0;i<index.count;i+=3){const b=index.getX(i+1);index.setX(i+1,index.getX(i+2));index.setX(i+2,b);}}
      return geometry;
    });
    const geometry=mergeGeometries(geometries,false);geometries.forEach(g=>g.dispose());if(!geometry)continue;
    const material=meshes[0].material,batch=new THREE.Mesh(geometry,material);batch.name='Static art batch';batch.castShadow=true;batch.receiveShadow=true;world.add(batch);
    for(const mesh of meshes){mesh.material=material;mesh.visible=false;hidden.push(mesh);}
  }
  return hidden;
}
