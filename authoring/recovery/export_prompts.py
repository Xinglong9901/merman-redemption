"""Recover the three GLBs used for the original in-world interaction prompts."""
import argparse
import json
import math
import struct
from pathlib import Path

from export_scene_assets import Archive, SceneExport


def run():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    dest = args.output
    dest.mkdir(parents=True, exist_ok=True)
    archive = Archive(args.source)
    shared=archive.files['sharedassets2.assets']
    desert=archive.files['sharedassets16.assets']
    def glb(mesh,mat,filename,scale,q):
        e=SceneExport(archive,1)
        mid=e.mesh(mesh,[mat])
        e.gl['scenes'][0]['nodes']=[0]
        e.gl['nodes']=[{'name':filename.split('.')[0],'mesh':mid,'rotation':q,'scale':scale}]
        e.gl['buffers']=[{'byteLength':len(e.bin)}]
        if e.used_extensions:e.gl['extensionsUsed']=sorted(e.used_extensions)
        for key in ('textures','images','samplers'):
            if not e.gl[key]:del e.gl[key]
        for m in e.gl['materials']:
            m.pop('extras',None)
        jb=json.dumps(e.gl,ensure_ascii=False,separators=(',',':')).encode()
        jb+=b' '*(-len(jb)%4)
        bb=bytes(e.bin)+b'\0'*(-len(e.bin)%4)
        raw=struct.pack('<III',0x46546C67,2,28+len(jb)+len(bb))+struct.pack('<II',len(jb),0x4e4f534a)+jb+struct.pack('<II',len(bb),0x004e4942)+bb
        (dest/filename).write_bytes(raw)
        print(filename, len(raw))
    # Unity Quaternion.Euler(90,135,0) applies Z/X/Y; GLB reflects Z as in level scenes.
    a,b=math.radians(90)/2,math.radians(135)/2
    q=[-math.sin(a)*math.cos(b),-math.cos(a)*math.sin(b),-math.sin(a)*math.sin(b),math.cos(a)*math.cos(b)]
    renderer=shared.objects[118].read_typetree(); flat=desert.objects[143].read_typetree()
    glb(archive.resolve(shared,renderer['m_Mesh']),shared.objects[24],'dialog-energy.glb',[21]*3,q)
    glb(archive.resolve(desert,flat['m_Mesh']),desert.objects[41],'dialog-pickup.glb',[6,1,8],q)
    b=math.radians(45)/2
    portal_rotation=[-math.sin(a)*math.cos(b),-math.cos(a)*math.sin(b),-math.sin(a)*math.sin(b),math.cos(a)*math.cos(b)]
    glb(archive.resolve(desert,desert.objects[142].read_typetree()['m_Mesh']),desert.objects[41],'dialog-portal.glb',[3,1,4],portal_rotation)


if __name__ == '__main__':
    run()
