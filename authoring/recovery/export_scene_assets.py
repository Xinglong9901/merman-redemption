#!/usr/bin/env python3
"""Recover the final Unity player's five static scenes, without changing the player.

Install requirements.txt in a Python 3.12 virtual environment.
GLB coordinates retain Unity units and reflect Z: p=(x,y,-z), q=(-x,-y,z,w).
Static renderers stay separate from their Transform so disabled renderers do not
hide children. Inactive nodes remain available for restored scripted sequences.
"""
from __future__ import annotations

import argparse
import hashlib
import io
import json
import math
import struct
import zlib
from pathlib import Path


def arguments():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source', type=Path, required=True, help='Original Windows player Data directory')
    parser.add_argument('--output', type=Path, required=True, help='Staging art directory')
    parser.add_argument('--levels', nargs='+', type=int, default=[1, 2, 3, 4, 5], choices=range(1, 6))
    return parser.parse_args()


def clamp(v):
    return max(0.0, min(1.0, float(v)))


def rgba(v, default=(1, 1, 1, 1)):
    return [float(v.get(k, d)) for k, d in zip('rgba', default)] if v else list(default)


def matrix(p, q, s):
    x, y, z, w = q
    return [(1-2*y*y-2*z*z)*s[0], (2*x*y+2*z*w)*s[0], (2*x*z-2*y*w)*s[0], 0,
            (2*x*y-2*z*w)*s[1], (1-2*x*x-2*z*z)*s[1], (2*y*z+2*x*w)*s[1], 0,
            (2*x*z+2*y*w)*s[2], (2*y*z-2*x*w)*s[2], (1-2*x*x-2*y*y)*s[2], 0,
            *p, 1]


def multiply(a, b):
    return [sum(a[k*4+r]*b[c*4+k] for k in range(4)) for c in range(4) for r in range(4)]


def clean(value):
    if isinstance(value, bytes):
        return {'byteLength': len(value), 'sha256': hashlib.sha256(value).hexdigest()}
    if isinstance(value, dict):
        return {str(k): clean(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [clean(v) for v in value]
    if isinstance(value, float) and not math.isfinite(value):
        return str(value)
    return value


class Archive:
    def __init__(self, root, *, asset_files=None):
        import UnityPy
        self.root, self.files, self.envs = root, {}, []
        for path in sorted(root.iterdir()):
            if asset_files is not None and path.name not in asset_files:
                continue
            if path.suffix == '.assets' or path.name in {f'level{i}' for i in range(20)}:
                env = UnityPy.load(str(path))
                self.envs.append(env)
                self.files[path.name.lower()] = next(iter(env.files.values()))
        builtin = root / 'Resources' / 'unity default resources'
        if asset_files is None and builtin.exists():
            env = UnityPy.load(str(builtin))
            self.envs.append(env)
            self.files[builtin.name.lower()] = next(iter(env.files.values()))
        self.generator = None
        self.generator_error = None
        if asset_files is not None:
            return
        try:
            from UnityPy.helpers.TypeTreeGenerator import TypeTreeGenerator
            self.generator = TypeTreeGenerator('2018.2.10f1')
            self.generator.load_local_dll_folder(str(root / 'Managed'))
        except Exception as ex:
            self.generator_error = str(ex)

    def resolve(self, sf, ref):
        if not ref['m_PathID']:
            return None
        target = self.files[Path(sf.externals[ref['m_FileID']-1].path).name.lower()] if ref['m_FileID'] else sf
        return target.objects[ref['m_PathID']]

    def reference(self, sf, ref):
        obj = self.resolve(sf, ref)
        return {'file': obj.assets_file.name, 'pathId': obj.path_id} if obj else None

    def mono(self, obj):
        head = obj.read_typetree(check_read=False)
        script = self.resolve(obj.assets_file, head['m_Script']).read_typetree()
        name = script['m_ClassName']
        ns = script['m_Namespace']
        if not self.generator:
            raise ValueError(self.generator_error)
        nodes = self.generator.get_nodes_up(script['m_AssemblyName'], f'{ns}.{name}' if ns else name)
        tree = obj.read_typetree(nodes=nodes)
        # Generated heads use a different bool alignment; the generic native
        # head is authoritative. Custom fields begin at the correct offset.
        tree.update(head)
        return name, tree


class SceneExport:
    def __init__(self, archive, level):
        self.archive, self.level = archive, level
        self.sf = archive.files[f'level{8 + 2*level}']
        self.bin = bytearray()
        self.gl = {'asset': {'version': '2.0', 'generator': 'Merman original player recovery'},
                   'scene': 0, 'scenes': [{'nodes': []}], 'nodes': [], 'meshes': [], 'materials': [],
                   'textures': [], 'images': [], 'samplers': [], 'accessors': [], 'bufferViews': []}
        self.geometry, self.meshes, self.materials, self.textures = {}, {}, {}, {}
        self.gos, self.transforms, self.go_transform, self.node_ids, self.worlds = {}, {}, {}, {}, {}
        self.errors, self.warnings, self.renderers, self.skin, self.effects, self.bindings = [], [], [], [], [], []
        self.nonvisual_renderers = []
        self.particles = []
        self.lights, self.cameras = [], []
        self.used_extensions = set()
        self.triangle_count = 0

    def record_error(self, obj, stage, ex):
        self.errors.append({'file': obj.assets_file.name, 'pathId': obj.path_id, 'type': obj.type.name, 'stage': stage, 'error': str(ex)})

    def view(self, data, target=None):
        while len(self.bin) % 4:
            self.bin.append(0)
        view = {'buffer': 0, 'byteOffset': len(self.bin), 'byteLength': len(data)}
        if target:
            view['target'] = target
        self.bin.extend(data)
        self.gl['bufferViews'].append(view)
        return len(self.gl['bufferViews'])-1

    def accessor(self, rows, width, integer=False, bounds=False):
        flat = [x for row in rows for x in row] if width > 1 else list(rows)
        values = [int(v) for v in flat] if integer else [float(v) for v in flat]
        if not values:
            raise ValueError('Empty accessor')
        if any(not math.isfinite(v) for v in values):
            raise ValueError('Nonfinite geometry component')
        data = struct.pack('<' + ('I' if integer else 'f')*len(values), *values)
        acc = {'bufferView': self.view(data, 34963 if integer else 34962), 'componentType': 5125 if integer else 5126,
               'count': len(values)//width, 'type': {1:'SCALAR', 2:'VEC2', 3:'VEC3', 4:'VEC4'}[width]}
        if bounds:
            acc['min'] = [min(values[i::width]) for i in range(width)]
            acc['max'] = [max(values[i::width]) for i in range(width)]
        self.gl['accessors'].append(acc)
        return len(self.gl['accessors'])-1

    @staticmethod
    def key(obj):
        return f'{obj.assets_file.name}:{obj.path_id}'

    def texture(self, obj):
        key = self.key(obj)
        if key in self.textures:
            return self.textures[key]
        tex = obj.read()
        image = tex.image.convert('RGBA')
        stream = io.BytesIO()
        image.save(stream, format='PNG', optimize=True)
        self.gl['images'].append({'name': tex.m_Name, 'mimeType':'image/png', 'bufferView':self.view(stream.getvalue()),
                                  'extras': {'unityAsset': key, 'width': image.width, 'height': image.height}})
        settings = tex.m_TextureSettings
        filtering = 9728 if settings.m_FilterMode == 0 else 9729
        wrap = {0:10497, 1:33071, 2:33648}
        sampler = {'magFilter':filtering, 'minFilter':filtering,
                   'wrapS':wrap.get(getattr(settings, 'm_WrapU', 0),10497), 'wrapT':wrap.get(getattr(settings,'m_WrapV',0),10497)}
        if sampler not in self.gl['samplers']:
            self.gl['samplers'].append(sampler)
        result = len(self.gl['textures'])
        self.gl['textures'].append({'source':len(self.gl['images'])-1, 'sampler':self.gl['samplers'].index(sampler), 'name':tex.m_Name})
        self.textures[key] = result
        return result

    def texinfo(self, sf, value):
        obj = self.archive.resolve(sf, value['m_Texture'])
        if not obj:
            return None
        info = {'index':self.texture(obj)}
        sx, sy = value['m_Scale']['x'], value['m_Scale']['y']
        ox, oy = value['m_Offset']['x'], value['m_Offset']['y']
        if (sx,sy,ox,oy) != (1,1,0,0):
            info['extensions'] = {'KHR_texture_transform': {'scale':[sx,sy], 'offset':[ox,1-sy-oy]}}
            self.used_extensions.add('KHR_texture_transform')
        return info

    def material(self, obj):
        key = self.key(obj)
        if key in self.materials:
            return self.materials[key]
        tree = obj.read_typetree()
        sh = self.archive.resolve(obj.assets_file, tree['m_Shader']).read_typetree()
        shader = sh.get('m_Name') or sh.get('m_ParsedForm',{}).get('m_Name')
        props = tree['m_SavedProperties']
        floats, colors, textures = dict(props['m_Floats']), dict(props['m_Colors']), dict(props['m_TexEnvs'])
        base = [clamp(v) for v in rgba(colors.get('_Color'))]
        if shader == 'Kirnu/Marvelous/WaterBox':
            base = rgba(colors.get('_TopColor')); base[3] = clamp(floats.get('_Opacity',.68))
        mode = floats.get('_Mode',0)
        transparent = mode in (2,3) or 'WaterBox' in shader or 'Transparent' in shader or 'Additive' in shader or 'Vignette' in shader
        mat = {'name':tree['m_Name'], 'pbrMetallicRoughness':{'baseColorFactor':base,
               'metallicFactor':clamp(floats.get('_Metallic',0)), 'roughnessFactor':clamp(1-floats.get('_Glossiness',.5))},
               'extras':{'unityAsset':key, 'unityShader':shader, 'unityKeywords':tree['m_ShaderKeywords'],
                         'unityProperties':clean(props), 'unityRenderQueue':tree['m_CustomRenderQueue']}}
        if transparent:
            mat['alphaMode'] = 'BLEND'; mat['doubleSided'] = True
        elif mode == 1:
            mat.update(alphaMode='MASK', alphaCutoff=clamp(floats.get('_Cutoff',.5)))
        for uname, field in (('_MainTex','baseColorTexture'),('_BumpMap','normalTexture'),('_OcclusionMap','occlusionTexture')):
            if uname not in textures:
                continue
            info = self.texinfo(obj.assets_file,textures[uname])
            if info:
                if field == 'baseColorTexture': mat['pbrMetallicRoughness'][field] = info
                else: mat[field] = info
        emission = rgba(colors.get('_EmissionColor'),(0,0,0,1))[:3]
        mat['extras']['unityEmissionColor'] = emission
        mat['extras']['unityEmissionEnabled'] = '_EMISSION' in tree['m_ShaderKeywords']
        # Keep a dormant emission texture bound: endpoint scripts may enable it
        # later even when the original material starts with emission disabled.
        if '_EmissionMap' in textures:
            info = self.texinfo(obj.assets_file,textures['_EmissionMap'])
            if info:mat['emissiveTexture']=info
        if '_EMISSION' in tree['m_ShaderKeywords'] and max(emission) > 0:
            strength = max(1,max(emission));mat['emissiveFactor']=[clamp(v/strength) for v in emission]
            if strength > 1:
                mat.setdefault('extensions',{})['KHR_materials_emissive_strength']={'emissiveStrength':strength}
                self.used_extensions.add('KHR_materials_emissive_strength')
        if shader != 'Standard':
            mat['extras']['requiresWebShader'] = True
        index=len(self.gl['materials']); self.gl['materials'].append(mat); self.materials[key]=index
        return index

    def mesh(self, meshobj, materialobjs):
        from UnityPy.helpers.MeshHelper import MeshHandler
        key=self.key(meshobj); variant=key+'|'+','.join(self.key(m) for m in materialobjs)
        if variant in self.meshes:
            return self.meshes[variant]
        if key not in self.geometry:
            data=meshobj.read(); helper=MeshHandler(data); helper.process()
            positions=[(p[0],p[1],-p[2]) for p in helper.m_Vertices]
            attributes={'POSITION':self.accessor(positions,3,bounds=True)}
            if helper.m_Normals:
                normals=[]
                for n in helper.m_Normals:
                    size=math.sqrt(sum(c*c for c in n[:3]))
                    normals.append((n[0]/size,n[1]/size,-n[2]/size) if size>1e-12 else (0,1,0))
                attributes['NORMAL']=self.accessor(normals,3)
            if helper.m_UV0: attributes['TEXCOORD_0']=self.accessor([(u[0],1-u[1]) for u in helper.m_UV0],2)
            if helper.m_UV1: attributes['TEXCOORD_1']=self.accessor([(u[0],1-u[1]) for u in helper.m_UV1],2)
            if helper.m_Colors: attributes['COLOR_0']=self.accessor([[clamp(c) for c in p] for p in helper.m_Colors],4)
            primitives=[]
            for triangles in helper.get_triangles():
                indices=[v for tri in triangles for v in (tri[0],tri[2],tri[1])]
                primitives.append({'attributes':attributes, 'indices':self.accessor(indices,1,integer=True)})
            self.geometry[key]=(primitives, sum(len(t) for t in helper.get_triangles()))
        primitives, tris=self.geometry[key]
        if len(materialobjs)<len(primitives):
            raise ValueError(f'{key}: {len(primitives)} submeshes but {len(materialobjs)} material slots')
        result=[]
        for j, primitive in enumerate(primitives):
            result.append({**primitive,'material':self.material(materialobjs[j])})
        if len(materialobjs)>len(primitives):
            self.warnings.append({'mesh':key,'extraMaterialSlots':len(materialobjs)-len(primitives),'note':'Unity draws extra slots on last submesh; preserved as additional glTF primitives.'})
            for material in materialobjs[len(primitives):]:result.append({**primitives[-1],'material':self.material(material)})
        index=len(self.gl['meshes']);self.gl['meshes'].append({'name':meshobj.read_typetree()['m_Name'],'primitives':result,'extras':{'unityAsset':key,'triangleCount':tris}})
        self.meshes[variant]=index
        return index

    def active(self, tid):
        t=self.transforms[tid];go=self.gos[t['m_GameObject']['m_PathID']]
        parent=t['m_Father']['m_PathID']
        return bool(go['m_IsActive']) and (self.active(parent) if parent in self.transforms else True)

    def path(self, tid):
        t=self.transforms[tid];name=self.gos[t['m_GameObject']['m_PathID']]['m_Name'];parent=t['m_Father']['m_PathID']
        return self.path(parent)+'/'+name if parent in self.transforms else name

    def world(self, tid):
        if tid not in self.worlds:
            n=self.gl['nodes'][self.node_ids[tid]];local=matrix(n['translation'],n['rotation'],n['scale'])
            parent=self.transforms[tid]['m_Father']['m_PathID']
            self.worlds[tid]=multiply(self.world(parent),local) if parent in self.transforms else local
        return self.worlds[tid]

    def placement(self, goid):
        tid=self.go_transform[goid]
        return {'gameObjectPathId':goid,'transformPathId':tid,'gltfNode':self.node_ids[tid],
                'name':self.gos[goid]['m_Name'],'unityPath':self.path(tid),'activeInHierarchy':self.active(tid),'worldMatrix':self.world(tid)}

    def export(self, output):
        for obj in self.sf.objects.values():
            if obj.type.name=='GameObject':self.gos[obj.path_id]=obj.read_typetree()
            elif obj.type.name in ('Transform','RectTransform'):
                t=obj.read_typetree();self.transforms[obj.path_id]=t;self.go_transform[t['m_GameObject']['m_PathID']]=obj.path_id
        for tid,t in self.transforms.items():
            gid=t['m_GameObject']['m_PathID'];go=self.gos[gid];p=t['m_LocalPosition'];q=t['m_LocalRotation'];s=t['m_LocalScale']
            self.node_ids[tid]=len(self.gl['nodes'])
            self.gl['nodes'].append({'name':go['m_Name'],'translation':[p['x'],p['y'],-p['z']],
                'rotation':[-q['x'],-q['y'],q['z'],q['w']],'scale':[s['x'],s['y'],s['z']],
                'extras':{'unityTransformPathId':tid,'unityGameObjectPathId':gid,'unityName':go['m_Name'],
                          'unityPath':self.path(tid),'activeSelf':bool(go['m_IsActive']),'activeInHierarchy':self.active(tid)}})
        for tid,t in self.transforms.items():
            node=self.node_ids[tid];parent=t['m_Father']['m_PathID']
            if parent in self.node_ids:self.gl['nodes'][self.node_ids[parent]].setdefault('children',[]).append(node)
            else:self.gl['scenes'][0]['nodes'].append(node)
        filters={}
        for obj in self.sf.objects.values():
            if obj.type.name=='MeshFilter':
                t=obj.read_typetree();filters[t['m_GameObject']['m_PathID']]=t['m_Mesh']
        for obj in self.sf.objects.values():
            try:
                if obj.type.name in ('MeshRenderer','SkinnedMeshRenderer'):
                    t=obj.read_typetree();gid=t['m_GameObject']['m_PathID'];place=self.placement(gid)
                    if obj.type.name=='SkinnedMeshRenderer':
                        self.skin.append({**place,'rendererPathId':obj.path_id,'enabled':bool(t['m_Enabled']),
                            'mesh':self.archive.reference(self.sf,t['m_Mesh']),'rootBone':t['m_RootBone'],
                            'bones':t['m_Bones'],'materials':[self.archive.reference(self.sf,r) for r in t['m_Materials']]})
                        continue
                    mesh=self.archive.resolve(self.sf,filters[gid])
                    if not mesh:
                        self.warnings.append({'renderer':obj.path_id,'note':'Null mesh in original renderer'});continue
                    materialobjs=[self.archive.resolve(self.sf,r) for r in t['m_Materials']]
                    if any(m is None for m in materialobjs):
                        if not t['m_Enabled']:
                            self.nonvisual_renderers.append({**place,'rendererPathId':obj.path_id,'enabled':False,
                                'reason':'Original disabled renderer has null material; retained Transform for gameplay proxy.',
                                'mesh':self.archive.reference(self.sf,filters[gid]),'unity':t})
                            continue
                        raise ValueError('Enabled renderer has null material slot')
                    mi=self.mesh(mesh,materialobjs)
                    mnames=[self.gl['materials'][self.material(m)]['extras']['unityShader'] for m in materialobjs]
                    role='water' if any('WaterBox' in s for s in mnames) else 'overlay' if any('Vignette' in s for s in mnames) else 'scene'
                    node={'name':f"{place['name']}__renderer_{obj.path_id}",'mesh':mi,
                          'extras':{'unityRendererPathId':obj.path_id,'unityGameObjectPathId':gid,
                                    'rendererPathId':obj.path_id,'gameObjectPathId':gid,'unityPath':place['unityPath'],
                                    'originalActive':place['activeInHierarchy'],'originalEnabled':bool(t['m_Enabled']),
                                    'enabled':bool(t['m_Enabled']),'renderRole':role,'castShadows':t['m_CastShadows'],
                                    'receiveShadows':bool(t['m_ReceiveShadows'])}}
                    nid=len(self.gl['nodes']);self.gl['nodes'].append(node);self.gl['nodes'][place['gltfNode']].setdefault('children',[]).append(nid)
                    self.renderers.append({**place,'rendererPathId':obj.path_id,'rendererNode':nid,'meshNode':mi,'enabled':bool(t['m_Enabled']),
                                           'renderRole':role,'materialBindings':[self.material(m) for m in materialobjs]})
                elif obj.type.name in ('Camera','Light'):
                    t=obj.read_typetree();item={**self.placement(t['m_GameObject']['m_PathID']),'componentPathId':obj.path_id,'unity':t}
                    (self.cameras if obj.type.name=='Camera' else self.lights).append(item)
                elif obj.type.name=='MonoBehaviour':
                    h=obj.read_typetree(check_read=False);sr=self.archive.resolve(self.sf,h['m_Script']).read_typetree();name=sr['m_ClassName']
                    allowed=name in ('MarvelousBloom','ScreenTextureBlend','CameraOverlay','SwitchCamera','PortalTrigger','TriggerPick','CubeRotate') or 'Animator' in name or 'Building' in name or name.lower().startswith(('board','building'))
                    if not allowed:continue
                    name,t=self.archive.mono(obj)
                    item={**self.placement(h['m_GameObject']['m_PathID']),'componentPathId':obj.path_id,'script':name,'unity':clean(t)}
                    if name in ('MarvelousBloom','ScreenTextureBlend','CameraOverlay'):
                        if 'gradientTexture' in t:
                            gt=self.archive.resolve(self.sf,t['gradientTexture'])
                            if gt:item['gradientTexture']=self.texture(gt)
                        self.effects.append(item)
                    else:self.bindings.append(item)
            except Exception as ex:
                self.record_error(obj,'export',ex)
        triggers={b['gameObjectPathId']:b for b in self.bindings if b['script']=='TriggerPick'}
        slots = json.loads(Path(__file__).with_name('emission-slots.json').read_text(encoding='utf-8'))
        for binding in self.bindings:
            binding['targetRenderers']=[{'rendererPathId':r['rendererPathId'],'rendererNode':r['rendererNode'],
                                        'materialBindings':r['materialBindings']} for r in self.renderers
                                       if r['gameObjectPathId']==binding['gameObjectPathId']]
            end=binding['unity'].get('whichEnd')
            if end and end['m_FileID']==0 and end['m_PathID'] in self.go_transform:
                gid=end['m_PathID'];binding['triggerTarget']={**self.placement(gid),'triggerPickPathId':triggers.get(gid,{}).get('componentPathId')}
            if binding['script'] in slots:
                binding.update(slots[binding['script']])
        roots=[]
        for obj in self.sf.objects.values():
            if obj.type.name not in ('Animation','Animator'):continue
            t=obj.read_typetree();gid=t['m_GameObject']['m_PathID'];root=self.placement(gid);prefix=root['unityPath']+'/'
            descendants=[]
            for tid in self.transforms:
                full=self.path(tid)
                if full==root['unityPath'] or full.startswith(prefix):
                    relative=full[len(prefix):] if full.startswith(prefix) else ''
                    descendants.append({'relativePath':relative,'pathHash':zlib.crc32(relative.encode('utf-8')),
                                        'transformPathId':tid,'gltfNode':self.node_ids[tid]})
            roots.append({**root,'componentPathId':obj.path_id,'type':obj.type.name,'unity':t,'descendants':descendants})
        particle_renderers={}
        for obj in self.sf.objects.values():
            if obj.type.name=='ParticleSystemRenderer':
                t=obj.read_typetree();particle_renderers[t['m_GameObject']['m_PathID']]=(obj,t)
        for obj in self.sf.objects.values():
            if obj.type.name!='ParticleSystem':continue
            try:
                t=obj.read_typetree();gid=t['m_GameObject']['m_PathID'];renderer=particle_renderers.get(gid)
                item={**self.placement(gid),'componentPathId':obj.path_id,'unity':t,'renderedInStaticGlb':False}
                if renderer:
                    ro,rt=renderer
                    item['renderer']={'componentPathId':ro.path_id,'unity':rt,'materialBindings':[
                        self.material(self.archive.resolve(self.sf,r)) for r in rt['m_Materials'] if r['m_PathID']]}
                self.particles.append(item)
            except Exception as ex:self.record_error(obj,'particle-metadata',ex)
        render_settings=next(o.read_typetree() for o in self.sf.objects.values() if o.type.name=='RenderSettings')
        prop_manifest=output.parent/'animation'/'skinned-props-manifest.json'
        props=json.loads(prop_manifest.read_text(encoding='utf-8'))['entries'] if prop_manifest.exists() else []
        for placement in self.skin:
            if placement['mesh']=={'file':'sharedassets2.assets','pathId':45}:
                placement['assetFile']='../animation/merman.glb'
            else:
                prop=next((p for p in props if p['unityScene']==self.sf.name and p['unityRendererPathId']==placement['rendererPathId']),None)
                if prop:placement['assetFile']='../animation/'+prop['file']
                else:placement['assetStatus']='Pending separate skeletal export; source mesh, bones and placement retained.'
        presentation={'schemaVersion':1,'level':self.level,'unityScene':self.sf.name,'unityVersion':'2018.2.10f1',
            'coordinates':{'handedness':'right','conversion':'reflect-Z','units':'original Unity units','position':'x,y,-z','quaternion':'-x,-y,z,w','triangleWinding':'reversed','uv':'u,1-v'},
            'renderSettings':render_settings,'cameras':self.cameras,'lights':self.lights,'postprocessing':self.effects,
            'renderers':self.renderers,'nonvisualRenderers':self.nonvisual_renderers,'skinnedPlacements':self.skin,'dynamicBindings':self.bindings,'animationRoots':roots,
            'particleSystems':self.particles,
            'errors':self.errors,'warnings':self.warnings,
            'counts':{'transforms':len(self.transforms),'staticRenderers':len(self.renderers),'nonvisualOriginalRenderers':len(self.nonvisual_renderers),'skinnedPlacements':len(self.skin),
                      'particleSystems':len(self.particles),
                      'uniqueMeshData':len(self.geometry),'meshMaterialVariants':len(self.meshes),'materials':len(self.materials),'textures':len(self.textures)}}
        if self.used_extensions:self.gl['extensionsUsed']=sorted(self.used_extensions)
        self.gl['buffers']=[{'byteLength':len(self.bin)}]
        self.gl['asset']['extras']={'sourceScene':self.sf.name,'coordinateConversion':'reflect-Z','units':'Unity units','staticOnly':True}
        json_bytes=json.dumps(self.gl,ensure_ascii=False,separators=(',',':'),allow_nan=False).encode('utf-8')
        json_bytes+=b' '*((-len(json_bytes))%4)
        self.bin.extend(b'\0'*((-len(self.bin))%4))
        glb=struct.pack('<III',0x46546c67,2,12+8+len(json_bytes)+8+len(self.bin))
        glb+=struct.pack('<II',len(json_bytes),0x4e4f534a)+json_bytes+struct.pack('<II',len(self.bin),0x004e4942)+self.bin
        output.mkdir(parents=True,exist_ok=True)
        name=f'level{self.level}'
        (output/f'{name}.glb').write_bytes(glb)
        presentation['glb']={'file':f'{name}.glb','bytes':len(glb),'sha256':hashlib.sha256(glb).hexdigest()}
        (output/f'{name}.presentation.json').write_text(json.dumps(clean(presentation),ensure_ascii=False,indent=2,allow_nan=False)+'\n',encoding='utf-8')
        print(json.dumps({'level':self.level,'glbBytes':len(glb),**presentation['counts'],'errors':self.errors,'warnings':len(self.warnings)},ensure_ascii=False))
        return presentation


def recover_chapter_images(archive, output):
    results=[]
    for chapter,i in enumerate((11,13,15,17),1):
        sf=archive.files[f'sharedassets{i}.assets']
        for obj in sf.objects.values():
            if obj.type.name!='Texture2D':continue
            tex=obj.read()
            if tex.m_Width>=1200 and tex.m_Height>=700:
                name=f'chapter{chapter}-{obj.path_id}.png';dest=output/name
                tex.image.save(dest,format='PNG',optimize=True)
                results.append({'chapter':chapter,'file':name,'source':f'{sf.name}:{obj.path_id}','name':tex.m_Name,
                                'width':tex.m_Width,'height':tex.m_Height,'sha256':hashlib.sha256(dest.read_bytes()).hexdigest()})
    (output/'chapter-images.json').write_text(json.dumps(results,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
    print('Chapter images:',len(results))


def export_marker_assets(archive, output):
    """Small, self-contained source/sink prototype library, pivoted at the grid cell."""
    builder=SceneExport(archive,1);sf=builder.sf
    gos={o.path_id:o.read_typetree() for o in sf.objects.values() if o.type.name=='GameObject'}
    trs={o.path_id:o.read_typetree() for o in sf.objects.values() if o.type.name=='Transform'}
    go_tr={t['m_GameObject']['m_PathID']:tid for tid,t in trs.items()}
    renderers={};filters={}
    for obj in sf.objects.values():
        if obj.type.name in ('MeshRenderer','MeshFilter'):
            t=obj.read_typetree();gid=t['m_GameObject']['m_PathID']
            (renderers if obj.type.name=='MeshRenderer' else filters)[gid]=(obj,t)
    specifications=[('StartRed','source-R'),('StartYellow','source-Y'),('StartBlue','source-B'),
                    ('FinishRed','sink-R'),('FinishYellow','sink-Y'),('FinishBlue','sink-B'),('FinishGreen','sink-G')]
    info=[]
    def add(tid,root_name=None):
        t=trs[tid];gid=t['m_GameObject']['m_PathID'];go=gos[gid];p=t['m_LocalPosition'];q=t['m_LocalRotation'];s=t['m_LocalScale']
        node={'name':root_name or go['m_Name'],'translation':[0,0,0] if root_name else [p['x'],p['y'],-p['z']],
              'rotation':[-q['x'],-q['y'],q['z'],q['w']],'scale':[s['x'],s['y'],s['z']],
              'extras':{'unityName':go['m_Name'],'unityGameObjectPathId':gid,'unityTransformPathId':tid,'markerPrototype':bool(root_name)}}
        index=len(builder.gl['nodes']);builder.gl['nodes'].append(node)
        if gid in renderers and gid in filters:
            ro,rt=renderers[gid];fo,ft=filters[gid]
            mesh=archive.resolve(sf,ft['m_Mesh']);mats=[archive.resolve(sf,r) for r in rt['m_Materials']]
            if rt['m_Enabled'] and mesh and all(m is not None for m in mats):node['mesh']=builder.mesh(mesh,mats)
        for c in t['m_Children']:
            if c['m_PathID'] in trs:node.setdefault('children',[]).append(add(c['m_PathID']))
        return index
    for original,name in specifications:
        ids=[gid for gid,go in gos.items() if go['m_Name']==original]
        if len(ids)!=1:raise ValueError(f'Expected one marker named {original}, found {ids}')
        tid=go_tr[ids[0]];node=add(tid,name);builder.gl['scenes'][0]['nodes'].append(node)
        info.append({'id':name,'unityName':original,'gltfNode':node,'sourceScene':'level10','gameObjectPathId':ids[0],'transformPathId':tid})
    if builder.used_extensions:builder.gl['extensionsUsed']=sorted(builder.used_extensions)
    builder.gl['asset']['extras']={'coordinateConversion':'reflect-Z','units':'Unity units','rootsAtOrigin':True}
    builder.gl['buffers']=[{'byteLength':len(builder.bin)}]
    jb=json.dumps(builder.gl,ensure_ascii=False,separators=(',',':')).encode('utf-8');jb+=b' '*((-len(jb))%4)
    builder.bin.extend(b'\0'*((-len(builder.bin))%4))
    raw=struct.pack('<III',0x46546c67,2,28+len(jb)+len(builder.bin))+struct.pack('<II',len(jb),0x4e4f534a)+jb+struct.pack('<II',len(builder.bin),0x004e4942)+builder.bin
    (output/'markers.glb').write_bytes(raw)
    (output/'markers.json').write_text(json.dumps({'schemaVersion':1,'coordinateConversion':'reflect-Z','units':'Unity units',
        'rootsAtOrigin':True,'retainedOriginalRotationAndScale':True,'markers':info,'bytes':len(raw),'sha256':hashlib.sha256(raw).hexdigest()},ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
    texture=archive.files['resources.assets'].objects[18].read()
    if texture.m_Name!='night_gradient':raise ValueError(f'Unexpected gradient asset: {texture.m_Name}')
    texture.image.save(output/'night_gradient.png',format='PNG',optimize=True)
    print('Marker prototypes:',len(info),'GLB bytes:',len(raw),'gradient:',texture.m_Width,texture.m_Height)


def main():
    args=arguments()
    archive=Archive(args.source.resolve());failed=False
    for level in args.levels:
        result=SceneExport(archive,level).export(args.output.resolve())
        failed=failed or bool(result['errors'])
    recover_chapter_images(archive,args.output.resolve())
    export_marker_assets(archive,args.output.resolve())
    if failed:raise SystemExit('Export recorded failures; inspect presentation.json errors before integration.')


if __name__=='__main__':main()
