#!/usr/bin/env python3
"""Recover the player's BC6H sky reflection without reducing it to an 8-bit image.

Windows D3D11 WARP is the HDR decoder; Python ctypes calls the OS libraries only.
UnityPy reads the archive, Pillow creates diagnostic previews, neither decodes HDR.
Writes the stage art/level1-environment archive.
"""
from __future__ import annotations

import argparse
import array
import ctypes as C
import hashlib
import io
import json
import math
import struct
import sys
from pathlib import Path


U32, I32, F32, PTR = C.c_uint32, C.c_int32, C.c_float, C.c_void_p
FACE_NAMES = ('px', 'nx', 'py', 'ny', 'pz', 'nz')


def sha(data):
    return hashlib.sha256(data).hexdigest()


def checked(hr, operation):
    if hr < 0:
        raise RuntimeError(f'{operation}: HRESULT 0x{hr & 0xffffffff:08x}')


def com(obj, slot, result, *types):
    address = C.cast(obj, C.POINTER(C.POINTER(PTR))).contents[slot]
    return C.WINFUNCTYPE(result, PTR, *types)(address)


class SampleDesc(C.Structure):
    _fields_ = [('Count', U32), ('Quality', U32)]


class TextureDesc(C.Structure):
    _fields_ = [('Width', U32), ('Height', U32), ('MipLevels', U32),
                ('ArraySize', U32), ('Format', U32), ('SampleDesc', SampleDesc),
                ('Usage', U32), ('BindFlags', U32), ('CPUAccessFlags', U32),
                ('MiscFlags', U32)]


class Subresource(C.Structure):
    _fields_ = [('pSysMem', PTR), ('SysMemPitch', U32), ('SysMemSlicePitch', U32)]


class Mapped(C.Structure):
    _fields_ = [('pData', PTR), ('RowPitch', U32), ('DepthPitch', U32)]


class Viewport(C.Structure):
    _fields_ = [('TopLeftX', F32), ('TopLeftY', F32), ('Width', F32),
                ('Height', F32), ('MinDepth', F32), ('MaxDepth', F32)]


class RasterDesc(C.Structure):
    _fields_ = [('FillMode', U32), ('CullMode', U32), ('FrontCounterClockwise', I32),
                ('DepthBias', I32), ('DepthBiasClamp', F32), ('SlopeScaledDepthBias', F32),
                ('DepthClipEnable', I32), ('ScissorEnable', I32),
                ('MultisampleEnable', I32), ('AntialiasedLineEnable', I32)]


class BC6HDecoder:
    """A lossless BC6H -> float32 readback, using Windows' CPU D3D implementation."""
    def __init__(self):
        if sys.platform != 'win32':
            raise RuntimeError('This decoder uses Windows D3D11 WARP; exported assets are platform independent.')
        self.objects = []
        dll = C.WinDLL('d3d11.dll')
        create = dll.D3D11CreateDevice
        create.argtypes = [PTR, U32, PTR, U32, C.POINTER(U32), U32, U32,
                           C.POINTER(PTR), C.POINTER(U32), C.POINTER(PTR)]
        create.restype = I32
        self.device, self.context, feature = PTR(), PTR(), U32()
        # D3D_DRIVER_TYPE_WARP=5, D3D11_SDK_VERSION=7. No GPU dependency.
        checked(create(None, 5, None, 0, None, 0, 7, C.byref(self.device),
                       C.byref(feature), C.byref(self.context)), 'D3D11CreateDevice(WARP)')
        self.objects += [self.device, self.context]
        self.feature_level = hex(feature.value)
        vs = self.shader(b'float4 main(uint id:SV_VertexID):SV_Position { '
                         b'return float4(id==2?3:-1,id==1?3:-1,0,1); }', b'vs_5_0', 12)
        ps = self.shader(b'Texture2D<float4> source : register(t0); '
                         b'float4 main(float4 p:SV_Position):SV_Target {'
                         b'return source.Load(int3(int2(p.xy),0)); }', b'ps_5_0', 15)
        com(self.context, 11, None, PTR, PTR, U32)(self.context, vs, None, 0)
        com(self.context, 9, None, PTR, PTR, U32)(self.context, ps, None, 0)
        com(self.context, 24, None, U32)(self.context, 4)  # TRIANGLELIST
        raster = PTR()
        desc = RasterDesc(3, 1, 0, 0, 0, 0, 1, 0, 0, 0)  # solid, cull none
        checked(com(self.device, 22, I32, PTR, C.POINTER(PTR))(
            self.device, C.byref(desc), C.byref(raster)), 'CreateRasterizerState')
        self.objects.append(raster)
        com(self.context, 43, None, PTR)(self.context, raster)

    def shader(self, source, profile, slot):
        compile_shader = C.WinDLL('d3dcompiler_47.dll').D3DCompile
        compile_shader.argtypes = [PTR, C.c_size_t, C.c_char_p, PTR, PTR, C.c_char_p,
                                  C.c_char_p, U32, U32, C.POINTER(PTR), C.POINTER(PTR)]
        compile_shader.restype = I32
        blob, errors, shader = PTR(), PTR(), PTR()
        hr = compile_shader(source, len(source), b'hdr_readback', None, None,
                            b'main', profile, 0, 0, C.byref(blob), C.byref(errors))
        if errors:
            text = C.string_at(com(errors, 3, PTR)(errors), com(errors, 4, C.c_size_t)(errors))
            com(errors, 2, U32)(errors)
            if hr < 0:
                raise RuntimeError(text.decode(errors='replace'))
        checked(hr, 'D3DCompile')
        try:
            checked(com(self.device, slot, I32, PTR, C.c_size_t, PTR, C.POINTER(PTR))(
                self.device, com(blob, 3, PTR)(blob), com(blob, 4, C.c_size_t)(blob),
                None, C.byref(shader)), f'CreateShader {profile!r}')
        finally:
            com(blob, 2, U32)(blob)
        self.objects.append(shader)
        return shader

    def decode(self, blocks, width, height):
        owned = []
        try:
            texture, srv, target, rtv, staging = [PTR() for _ in range(5)]
            # DXGI_FORMAT_BC6H_UF16=95, SRV bind=8. Input is raw D3D-order rows.
            desc = TextureDesc(width, height, 1, 1, 95, SampleDesc(1, 0), 0, 8, 0, 0)
            storage = C.create_string_buffer(blocks)
            data = Subresource(C.cast(storage, PTR), max(1, (width+3)//4)*16, len(blocks))
            checked(com(self.device, 5, I32, PTR, PTR, C.POINTER(PTR))(
                self.device, C.byref(desc), C.byref(data), C.byref(texture)), 'Create BC6H texture')
            owned.append(texture)
            checked(com(self.device, 7, I32, PTR, PTR, C.POINTER(PTR))(
                self.device, texture, None, C.byref(srv)), 'Create BC6H SRV')
            owned.append(srv)
            # DXGI_FORMAT_R32G32B32A32_FLOAT=2, render target bind=32.
            desc.Format, desc.BindFlags = 2, 32
            checked(com(self.device, 5, I32, PTR, PTR, C.POINTER(PTR))(
                self.device, C.byref(desc), None, C.byref(target)), 'Create float target')
            owned.append(target)
            checked(com(self.device, 9, I32, PTR, PTR, C.POINTER(PTR))(
                self.device, target, None, C.byref(rtv)), 'Create float RTV')
            owned.append(rtv)
            desc.Usage, desc.BindFlags, desc.CPUAccessFlags = 3, 0, 0x20000
            checked(com(self.device, 5, I32, PTR, PTR, C.POINTER(PTR))(
                self.device, C.byref(desc), None, C.byref(staging)), 'Create readback staging')
            owned.append(staging)
            com(self.context, 33, None, U32, PTR, PTR)(self.context, 1, C.byref(rtv), None)
            com(self.context, 8, None, U32, U32, PTR)(self.context, 0, 1, C.byref(srv))
            viewport = Viewport(0, 0, width, height, 0, 1)
            com(self.context, 44, None, U32, PTR)(self.context, 1, C.byref(viewport))
            com(self.context, 13, None, U32, U32)(self.context, 3, 0)
            com(self.context, 47, None, PTR, PTR)(self.context, staging, target)
            mapped = Mapped()
            checked(com(self.context, 14, I32, PTR, U32, U32, U32, PTR)(
                self.context, staging, 0, 1, 0, C.byref(mapped)), 'Map float staging')
            try:
                raw = b''.join(C.string_at(mapped.pData+y*mapped.RowPitch, width*16) for y in range(height))
            finally:
                com(self.context, 15, None, PTR, U32)(self.context, staging, 0)
            rgba = array.array('f')
            rgba.frombytes(raw)
            assert all(v == 1 for v in rgba[3::4]), 'Float render was not fully covered'
            return [tuple(rgba[i:i+3]) for i in range(0, len(rgba), 4)]
        finally:
            null = PTR()
            com(self.context, 33, None, U32, PTR, PTR)(self.context, 0, None, None)
            com(self.context, 8, None, U32, U32, PTR)(self.context, 0, 1, C.byref(null))
            for obj in reversed(owned):
                com(obj, 2, U32)(obj)

    def close(self):
        for obj in reversed(self.objects):
            com(obj, 2, U32)(obj)
        self.objects.clear()


def transformed(pixels, n, flip_x, flip_y):
    return [pixels[(n-1-y if flip_y else y)*n+(n-1-x if flip_x else x)]
            for y in range(n) for x in range(n)]


def encode_rgbe(rgb):
    v = max(rgb)
    if v < 1e-32:
        return bytes(4)
    _, exponent = math.frexp(v)
    factor = math.ldexp(256.0, -exponent)
    return bytes([max(0, min(255, int(c*factor))) for c in rgb]+[exponent+128])


def hdr_bytes(pixels, n):
    # Modern Radiance scanline RLE. Never quantize beyond RGBE's shared exponent.
    output = bytearray(f'#?RADIANCE\n# Original Unity BC6H decoded to linear HDR\nFORMAT=32-bit_rle_rgbe\n\n-Y {n} +X {n}\n'.encode())
    for y in range(n):
        row = [encode_rgbe(rgb) for rgb in pixels[y*n:(y+1)*n]]
        output += bytes((2, 2, n >> 8, n & 255))
        for c in range(4):
            values = bytes(v[c] for v in row)
            pos = 0
            while pos < n:
                run = 1
                while pos+run<n and run<127 and values[pos+run]==values[pos]:
                    run += 1
                if run >= 4:
                    output += bytes((128+run,values[pos]))
                    pos += run
                else:
                    start = pos
                    pos += run
                    while pos<n and pos-start<127:
                        run = 1
                        while pos+run<n and run<4 and values[pos+run]==values[pos]:
                            run += 1
                        if run>=4:
                            break
                        pos += min(run,127-(pos-start))
                    output.append(pos-start)
                    output += values[start:pos]
    return bytes(output)


def float_bytes(pixels):
    values = array.array('f', (c for p in pixels for c in p))
    if sys.byteorder != 'little':
        values.byteswap()
    return values.tobytes()


def stats(pixels):
    channels = [c for p in pixels for c in p]
    assert all(math.isfinite(c) and c >= 0 for c in channels)
    luminance = [sum(c*w for c, w in zip(p, (.2126, .7152, .0722))) for p in pixels]
    return {'rgbMin': min(channels), 'rgbMax': max(channels),
            'rgbMean': [sum(p[i] for p in pixels)/len(pixels) for i in range(3)],
            'luminanceMin': min(luminance), 'luminanceMax': max(luminance),
            'luminanceMean': sum(luminance)/len(luminance),
            'pixelsAboveOne': sum(max(p)>1 for p in pixels), 'allFiniteNonnegative': True}


def face_direction(face, u, v):
    s, t = 2*u-1, 2*v-1
    return ((1,-t,-s), (-1,-t,s), (s,1,t), (s,-1,-t), (s,-t,1), (-s,-t,-1))[face]


def verify_orientation(mapping, reflect_x=False):
    # Verify the exact ray mapping, not just a visually plausible horizontal sky.
    count = 0
    for dst, (src, fx, fy) in enumerate(mapping):
        for u, v in ((.13,.29),(.71,.91),(.5,.5),(0,0),(1,1)):
            d = face_direction(dst, u, v)
            expected = (-d[0] if reflect_x else d[0], d[1], -d[2])
            actual = face_direction(src, 1-u if fx else u, 1-v if fy else v)
            assert max(abs(a-b) for a,b in zip(expected,actual)) < 1e-12
            count += 1
    return count


def preview(faces, n, output):
    from PIL import Image, ImageDraw
    canvas = Image.new('RGB', (n*3, (n+28)*2), '#20252b')
    draw = ImageDraw.Draw(canvas)
    for index, pixels in enumerate(faces):
        # Diagnostic exposure -2 stops, Reinhard and display gamma; not runtime art.
        values = [tuple(round(255*((c*.25)/(1+c*.25))**(1/2.2)) for c in p) for p in pixels]
        img = Image.new('RGB', (n,n))
        img.putdata(values)
        x,y = index%3*n,index//3*(n+28)
        canvas.paste(img,(x,y+28))
        draw.text((x+8,y+8), FACE_NAMES[index]+' / RH', fill='white')
    canvas.save(output)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True, help='Staging art directory')
    args = parser.parse_args()
    from export_scene_assets import Archive, clean
    archive = Archive(args.source)
    sf = archive.files['level10']
    obj = sf.objects[3]
    tree, cube = obj.read_typetree(), obj.read()
    assert tree['m_TextureFormat']==24 and tree['m_ImageCount']==6
    assert tree['m_Width']==tree['m_Height']
    blocks = cube.get_image_data()
    size = tree['m_Width']
    mip_sizes = [max(1,((size>>m)+3)//4)**2*16 for m in range(tree['m_MipCount'])]
    face_bytes = sum(mip_sizes)
    assert face_bytes==tree['m_CompleteImageSize'] and len(blocks)==face_bytes*6
    decoder = BC6HDecoder()
    try:
        unity_faces = [decoder.decode(blocks[f*face_bytes:f*face_bytes+mip_sizes[0]],size,size) for f in range(6)]
    finally:
        decoder.close()
    # Direct textureCube sample in RH world: sampleUnity(x,y,-z).
    rh_map = [(0,True,False),(1,True,False),(2,False,True),(3,False,True),(5,True,False),(4,True,False)]
    # Three's non-render-target CubeTexture adds flipEnvMap=-1 (X reflection).
    # Precompensate that documented-in-local-code convention for stock PMREM use.
    three_map = [(1,False,False),(0,False,False),(2,True,True),(3,True,True),(5,False,False),(4,False,False)]
    checked_rays = verify_orientation(rh_map)+verify_orientation(three_map,True)
    args.output.mkdir(parents=True,exist_ok=True)
    folder = args.output/'level1-environment'
    folder.mkdir(exist_ok=True)
    rh_faces = [transformed(unity_faces[s],size,fx,fy) for s,fx,fy in rh_map]
    three_faces = [transformed(unity_faces[s],size,fx,fy) for s,fx,fy in three_map]
    entries = []
    for i,name in enumerate(FACE_NAMES):
        entry = {'face':name,'sourceUnityFaceRH':FACE_NAMES[rh_map[i][0]],
                 'rhFlipX':rh_map[i][1],'rhFlipY':rh_map[i][2],
                 'sourceUnityFaceThree':FACE_NAMES[three_map[i][0]],
                 'threeFlipX':three_map[i][1],'threeFlipY':three_map[i][2],
                 'stats':stats(rh_faces[i]), 'files':{}}
        for kind,pixels in [('rh',rh_faces[i]),('three',three_faces[i])]:
            blob = hdr_bytes(pixels,size)
            name_out=f'{kind}-{name}.hdr'
            (folder/name_out).write_bytes(blob)
            entry['files'][kind]={'file':name_out,'bytes':len(blob),'sha256':sha(blob)}
        entries.append(entry)
    raw = b''.join(float_bytes(p) for p in rh_faces)
    (folder/'rh-rgb-f32le.bin').write_bytes(raw)
    settings_object = next(o for o in sf.objects.values() if o.type.name=='RenderSettings')
    settings = settings_object.read_typetree()
    material = archive.resolve(sf,settings['m_SkyboxMaterial'])
    material_tree = material.read_typetree()
    shader = archive.resolve(material.assets_file,material_tree['m_Shader'])
    shader_tree = shader.read_typetree()
    shader_name = shader_tree.get('m_Name') or shader_tree.get('m_ParsedForm',{}).get('m_Name')
    report = {
        'schemaVersion':1,'id':'level1-original-sky-reflection','size':size,
        'encoding':'linear RGBE, Radiance scanline RLE, -Y +X row order',
        'faceOrder':list(FACE_NAMES),'faces':entries,
        'floatArchive':{'file':'rh-rgb-f32le.bin','dtype':'little-endian IEEE754 float32','channels':'RGB',
                        'shape':[6,size,size,3],'sha256':sha(raw),'bytes':len(raw)},
        'loading':{
            'recommendedFiles':[f'three-{n}.hdr' for n in FACE_NAMES],
            'recommendedLoader':'Three.js HDRCubeTextureLoader, default CubeTexture isRenderTargetTexture=false; LinearSRGBColorSpace; PMREMGenerator.fromCubemap; do not invert or flip faces again.',
            'rhFiles':'rh-*.hdr or floatArchive use direct OpenGL cube sampling, no X reflection. To use stock Three.js PMREM prefer the three-* variant instead.',
            'rowOrientation':'Raw decoded first row is v=0; CubeTexture.flipY=false. Radiance -Y +X is top-to-bottom file order. HDRCubeTextureLoader respects this.',
            'lightingOnly':True,
            'originalReflectionIntensity':settings['m_ReflectionIntensity'],
            'warning':'Do not install as a visible skybox: original gameplay camera uses a solid-color background. Do not derive ambient diffuse a second time when restoring the original flat ambient / baked probe.'},
        'orientation':{'worldConversion':'RH=(Unity.x,Unity.y,-Unity.z)',
                       'rhSampling':'sourceUnity(directionRH.x,directionRH.y,-directionRH.z)',
                       'threeSampling':'Stored Three cube precompensates stock flipEnvMap=-1: sourceUnity(-cubeDirection.x,cubeDirection.y,-cubeDirection.z).',
                       'directionTestsPassed':checked_rays},
        'validation':{'decoder':'Windows d3d11.dll WARP + d3dcompiler_47.dll; BC6H_UF16 -> R32G32B32A32_FLOAT Texture.Load without filtering, tone mapping, or gamma conversion',
                      'featureLevel':decoder.feature_level,'globalStats':stats([p for face in unity_faces for p in face]),
                      'originalMipCount':tree['m_MipCount'],'originalMipByteLengthsPerFace':mip_sizes,
                      'allOriginalStreamBytesAccountedFor':True,'note':'Only highest-resolution mip decoded for PMREM regeneration. Original mip chains remain untouched in source stream. RGBE is quantized; floatArchive preserves exact decoder output.'},
        'provenance':{'sourceScene':'level10','sourceSceneSha256':sha((args.source/'level10').read_bytes()),
                      'pathId':obj.path_id,'renderSettingsPathId':settings_object.path_id,
                      'sourceStream':tree['m_StreamData']['path'],
                      'sourceStreamSha256':sha((args.source/tree['m_StreamData']['path']).read_bytes()),
                      'compressedPayloadSha256':sha(blocks),'cubemapMetadata':clean(tree),
                      'skyboxMaterial':{'file':material.assets_file.name,'pathId':material.path_id,'properties':clean(material_tree)},
                      'skyboxShader':{'file':shader.assets_file.name,'pathId':shader.path_id,'name':shader_name},
                      'licenseStatus':'Generated reflection of the original Unity Default-Skybox procedural material; no external source texture references. Local presence and build inclusion verified; separate permission/license document for redistribution not found by this extraction, no new license is asserted.',
                      'notNewArt':True},
    }
    errors=[]
    for face in rh_faces:
        for pixel in face:
            encoded=encode_rgbe(pixel)
            decoded=[math.ldexp(v,encoded[3]-128-8) for v in encoded[:3]] if encoded[3] else [0]*3
            errors.append(max(abs(a-b) for a,b in zip(pixel,decoded))/max(max(pixel),1e-10))
    report['validation']['rgbeWorstAbsoluteErrorRelativeToPixelMax']=max(errors)
    assert max(errors)<1/128
    (folder/'environment.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
    preview(rh_faces,size,folder/'preview-tonemapped.png')
    print(folder/'environment.json')


if __name__=='__main__':
    main()
