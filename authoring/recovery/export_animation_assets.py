#!/usr/bin/env python3
"""Recover Merman's original rig, runtime animation curves and media.

The old player is read-only. Outputs are confined to campaign/animation and
campaign/media. UnityPy 1.25.x is required; no Unity installation is needed.
All exported spatial data uses glTF's right handed coordinates (reflect Z).
"""
from __future__ import annotations

import argparse
import bisect
import hashlib
import io
import json
import math
import re
import struct
import subprocess
import zlib
from pathlib import Path

import UnityPy
from UnityPy.helpers.MeshHelper import MeshHandler
from trigger_fields import Scene, read_trigger

LEVELS = {1: 10, 2: 12, 3: 14, 4: 16, 5: 18}


def sha(path: Path) -> str:
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def write_json(path: Path, data) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2, allow_nan=False) + "\n", encoding="utf-8")


def safe_name(text: str) -> str:
    return re.sub(r"[^\w.-]+", "-", text, flags=re.UNICODE).strip("-.") or "unnamed"


def vec(d, keys="xyz") -> list[float]:
    return [float(d[k] if isinstance(d, dict) else getattr(d, k)) for k in keys]


def reflect(v: list[float], prop: str) -> list[float]:
    if prop == "translation":
        return [v[0], v[1], -v[2]]
    if prop == "rotation":
        return [-v[0], -v[1], v[2], v[3]]
    if prop == "eulerDegrees":
        return [-v[0], -v[1], v[2]]
    return v


def euler_quaternion(v: list[float]) -> list[float]:
    """Unity applies Euler Z, then X, then Y: quaternion qY*qX*qZ."""
    x, y, z = [a * math.pi / 360 for a in v]
    sx, cx, sy, cy, sz, cz = math.sin(x), math.cos(x), math.sin(y), math.cos(y), math.sin(z), math.cos(z)
    return [cy*sx*cz + sy*cx*sz, sy*cx*cz - cy*sx*sz, cy*cx*sz - sy*sx*cz, cy*cx*cz + sy*sx*sz]


def ref_info(ptr) -> dict:
    try:
        ob = ptr.read().object_reader
        return {"file": ob.assets_file.name, "pathId": ob.path_id}
    except Exception:
        return {"fileId": ptr.m_FileID, "pathId": ptr.m_PathID}


class Glb:
    def __init__(self):
        self.data = {"asset": {"version": "2.0", "generator": "Merman original-rig recovery"}, "scene": 0,
                     "scenes": [{"nodes": [0]}], "nodes": [], "meshes": [], "materials": [], "skins": [],
                     "animations": [], "buffers": [{"byteLength": 0}], "bufferViews": [], "accessors": []}
        self.binary = bytearray()

    def blob(self, blob: bytes, target=None) -> int:
        while len(self.binary) % 4:
            self.binary.append(0)
        view = {"buffer": 0, "byteOffset": len(self.binary), "byteLength": len(blob)}
        if target:
            view["target"] = target
        self.binary.extend(blob)
        self.data["bufferViews"].append(view)
        return len(self.data["bufferViews"]) - 1

    def accessor(self, values, kind: str, component=5126, target=None, bounds=False) -> int:
        width = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}[kind]
        rows = [[v] if width == 1 else list(v) for v in values]
        flat = [n for row in rows for n in row]
        code = {5126: "f", 5125: "I", 5123: "H"}[component]
        view = self.blob(struct.pack("<" + code * len(flat), *flat), target)
        acc = {"bufferView": view, "componentType": component, "count": len(rows), "type": kind}
        if bounds:
            acc["min"] = [min(row[i] for row in rows) for i in range(width)]
            acc["max"] = [max(row[i] for row in rows) for i in range(width)]
        self.data["accessors"].append(acc)
        return len(self.data["accessors"]) - 1

    def write(self, path: Path):
        while len(self.binary) % 4:
            self.binary.append(0)
        self.data["buffers"][0]["byteLength"] = len(self.binary)
        for key in [key for key, value in self.data.items() if value == []]:
            del self.data[key]
        raw = json.dumps(self.data, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode()
        raw += b" " * ((-len(raw)) % 4)
        result = struct.pack("<III", 0x46546C67, 2, 28+len(raw)+len(self.binary))
        result += struct.pack("<II", len(raw), 0x4E4F534A) + raw
        result += struct.pack("<II", len(self.binary), 0x004E4942) + self.binary
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(result)


def export_character(source: Path, out: Path, scene_name="level10", renderer_id=936, filename="merman.glb") -> dict:
    env = UnityPy.load(str(source / scene_name))
    objs = {o.path_id: o for o in env.objects if o.assets_file.name == scene_name}
    skin_obj = objs[renderer_id]
    skin = skin_obj.read()
    mesh = skin.m_Mesh.read()
    helper = MeshHandler(mesh)
    helper.process()
    root_go_id = skin.m_GameObject.m_PathID
    transforms = {o.path_id: o.read_typetree() for o in objs.values() if o.type.name == "Transform"}
    gos = {o.path_id: o.read_typetree() for o in objs.values() if o.type.name == "GameObject"}
    root_id = next(tid for tid, t in transforms.items() if t["m_GameObject"]["m_PathID"] == root_go_id)
    glb = Glb()
    nodes_by_id, nodes_by_path = {}, {}

    def add_node(tid: int, path: str) -> int:
        t = transforms[tid]
        name = gos[t["m_GameObject"]["m_PathID"]]["m_Name"]
        index = len(glb.data["nodes"])
        nodes_by_id[tid] = index
        nodes_by_path[path] = index
        node = {"name": name, "extras": {"unityTransformPathId": tid, "unityRelativePath": path}}
        if path:
            node.update(translation=reflect(vec(t["m_LocalPosition"]), "translation"),
                        rotation=reflect(vec(t["m_LocalRotation"], "xyzw"), "rotation"),
                        scale=vec(t["m_LocalScale"]))
        glb.data["nodes"].append(node)
        children = []
        for ref in t["m_Children"]:
            child_id = ref["m_PathID"]
            child_name = gos[transforms[child_id]["m_GameObject"]["m_PathID"]]["m_Name"]
            children.append(add_node(child_id, f"{path}/{child_name}".strip("/")))
        if children:
            node["children"] = children
        return index

    add_node(root_id, "")
    image_cache = {}
    for ptr in skin.m_Materials:
        material = ptr.read()
        tree = material.object_reader.read_typetree()
        props = tree["m_SavedProperties"]
        colors = dict(props["m_Colors"])
        floats = dict(props["m_Floats"])
        color = colors.get("_Color", {"r": 1, "g": 1, "b": 1, "a": 1})
        m = {"name": material.m_Name, "pbrMetallicRoughness": {
            "baseColorFactor": vec(color, "rgba"), "metallicFactor": floats.get("_Metallic", 0),
            "roughnessFactor": 1-floats.get("_Glossiness", .5)},
            "extras": {"unityMaterial": tree, "license": "unknown"}}
        for name, tex in material.m_SavedProperties.m_TexEnvs:
            if name != "_MainTex" or not tex.m_Texture.m_PathID:
                continue
            key = str(ref_info(tex.m_Texture))
            if key not in image_cache:
                stream = io.BytesIO()
                tex.m_Texture.read().image.save(stream, format="PNG")
                image_index = len(glb.data.setdefault("images", []))
                glb.data["images"].append({"bufferView": glb.blob(stream.getvalue()), "mimeType": "image/png"})
                texture_index = len(glb.data.setdefault("textures", []))
                glb.data["textures"].append({"source": image_index, "sampler": 0})
                glb.data["samplers"] = [{"magFilter": 9728, "minFilter": 9728, "wrapS": 33071, "wrapT": 33071}]
                image_cache[key] = texture_index
            m["pbrMetallicRoughness"]["baseColorTexture"] = {"index": image_cache[key]}
        if "_EMISSION" in tree.get("m_ShaderKeywords", ""):
            emission = vec(colors["_EmissionColor"], "rgb")
            m["emissiveFactor"] = emission
        glb.data["materials"].append(m)
    attrs = {"POSITION": glb.accessor([reflect(list(v), "translation") for v in helper.m_Vertices], "VEC3", target=34962, bounds=True),
             "NORMAL": glb.accessor([reflect(list(v), "translation") for v in helper.m_Normals], "VEC3", target=34962),
             "TEXCOORD_0": glb.accessor([[v[0], 1-v[1]] for v in helper.m_UV0], "VEC2", target=34962),
             "JOINTS_0": glb.accessor(helper.m_BoneIndices, "VEC4", component=5123, target=34962),
             "WEIGHTS_0": glb.accessor([[v/sum(w) for v in w] for w in helper.m_BoneWeights], "VEC4", target=34962)}
    primitives = []
    index_size = 2 if helper.m_Use16BitIndices else 4
    for i, sub in enumerate(mesh.m_SubMeshes):
        first = sub.firstByte // index_size
        indices = list(helper.m_IndexBuffer[first:first+sub.indexCount])
        flipped = [value for n in range(0, len(indices), 3) for value in [indices[n], indices[n+2], indices[n+1]]]
        primitives.append({"attributes": attrs, "indices": glb.accessor(flipped, "SCALAR", component=5123, target=34963), "material": i})
    glb.data["meshes"].append({"name": gos[root_go_id]["m_Name"], "primitives": primitives})
    glb.data["nodes"][0].update(mesh=0, skin=0)
    matrices = []
    for bind in mesh.m_BindPose:
        matrices.append([getattr(bind, f"e{r}{c}") * (-1 if (r == 2) != (c == 2) else 1) for c in range(4) for r in range(4)])
    glb.data["skins"].append({"name": f"Original {len(skin.m_Bones)}-bone rig",
                              "inverseBindMatrices": glb.accessor(matrices, "MAT4"),
                              "skeleton": nodes_by_id[skin.m_RootBone.m_PathID],
                              "joints": [nodes_by_id[p.m_PathID] for p in skin.m_Bones]})
    animation = next((o.read() for o in objs.values() if o.type.name == "Animation" and o.read().m_GameObject.m_PathID == root_go_id), None)
    clip_details = []
    for ptr in animation.m_Animations if animation else []:
        obj = ptr.read().object_reader
        tree = obj.read_typetree()
        name = tree["m_Name"]
        anim = {"name": name, "channels": [], "samplers": []}
        unmapped = []
        for field, prop, components in [("m_RotationCurves", "rotation", "xyzw"), ("m_PositionCurves", "translation", "xyz"), ("m_ScaleCurves", "scale", "xyz")]:
            for curve in tree[field]:
                path = curve["path"]
                if path not in nodes_by_path:
                    unmapped.append(path)
                    continue
                # Imported legacy clips are already baked at 60 Hz. Keep every
                # original key, using glTF linear quaternion interpolation.
                keys = sorted({float(k["time"]): k for k in curve["curve"]["m_Curve"]}.items())
                times = [t for t, _ in keys]
                values = [reflect(vec(k["value"], components), prop) for _, k in keys]
                if prop == "rotation":
                    values = [[c/math.sqrt(sum(v*v for v in q)) for c in q] for q in values]
                    for i in range(1, len(values)):
                        if sum(a*b for a, b in zip(values[i-1], values[i])) < 0:
                            values[i] = [-v for v in values[i]]
                sampler = len(anim["samplers"])
                anim["samplers"].append({"input": glb.accessor(times, "SCALAR", bounds=True), "output": glb.accessor(values, "VEC4" if prop == "rotation" else "VEC3"), "interpolation": "LINEAR"})
                anim["channels"].append({"sampler": sampler, "target": {"node": nodes_by_path[path], "path": prop}})
        glb.data["animations"].append(anim)
        clip_details.append({"name": name, "source": ref_info(ptr), "channels": len(anim["channels"]), "unmapped": unmapped})
    output = out / "animation" / filename
    glb.write(output)
    result = {"schemaVersion": 1, "file": output.name, "bytes": output.stat().st_size, "sha256": sha(output),
              "coordinates": "Unity units; right-handed Z reflection; model root identity",
              "sourceFiles": [{"path": n, "sha256": sha(source / n)} for n in sorted({scene_name, mesh.object_reader.assets_file.name})],
              "unityScene": scene_name, "unityRendererPathId": renderer_id, "unityTransformPathId": root_id,
              "unityGameObjectPathId": root_go_id, "name": gos[root_go_id]["m_Name"],
              "mesh": ref_info(skin.m_Mesh), "vertexCount": helper.m_VertexCount, "boneCount": len(skin.m_Bones),
              "clips": clip_details, "pathToNode": nodes_by_path, "license": "unknown"}
    if filename == "merman.glb":
        write_json(out / "animation/character-manifest.json", result)
    print(json.dumps({"character": result["file"], "bytes": result["bytes"], "bones": result["boneCount"], "clips": clip_details}, ensure_ascii=False), flush=True)
    return result


def export_other_skins(source: Path, out: Path) -> dict:
    entries = []
    for number, scene_index in LEVELS.items():
        scene_name = f"level{scene_index}"
        env = UnityPy.load(str(source / scene_name))
        for obj in env.objects:
            if obj.assets_file.name != scene_name or obj.type.name != "SkinnedMeshRenderer":
                continue
            renderer = obj.read()
            mesh = ref_info(renderer.m_Mesh)
            if mesh.get("file") == "sharedassets2.assets" and mesh["pathId"] == 45:
                continue
            filename = f"level{number}-skin-{obj.path_id}.glb"
            result = export_character(source, out, scene_name, obj.path_id, filename)
            result["levelId"] = f"level{number}"
            entries.append(result)
    manifest = {"schemaVersion": 1, "coordinates": "right-handed Z reflection; Unity units; identity root",
                "attach": "Replace the corresponding renderer beneath the static scene transform. Keep child bones from GLB; animation tracks target extras.unityTransformPathId.",
                "entries": entries}
    write_json(out / "animation/skinned-props-manifest.json", manifest)
    return manifest


def stream_curves(data: dict) -> tuple[dict[int, list], list[str]]:
    words = data.get("data", [])
    raw = struct.pack("<" + "I"*len(words), *words)
    cursor, curves, errors = 0, {}, []
    while cursor + 8 <= len(raw):
        time, count = struct.unpack_from("<fI", raw, cursor)
        cursor += 8
        if count > 100000 or cursor + count*20 > len(raw):
            errors.append(f"Invalid streamed frame at byte {cursor-8}")
            break
        for _ in range(count):
            index, a, b, c, d = struct.unpack_from("<Iffff", raw, cursor)
            cursor += 20
            if math.isfinite(time) and time > -1e20:
                curves.setdefault(index, []).append({"time": time, "coefficients": [a, b, c, d]})
    return curves, errors


def evaluate_stream(keys, time):
    if not keys:
        return 0.0
    i = max(0, bisect.bisect_right([k["time"] for k in keys], time)-1)
    k = keys[i]
    delta = max(0., time-k["time"])
    a, b, c, d = k["coefficients"]
    return ((a*delta+b)*delta+c)*delta+d


def curve_property(binding):
    typ, attr, custom = binding["typeID"], binding["attribute"], binding.get("customType", 0)
    if typ == 4:
        return {1: ("translation", 3), 2: ("rotation", 4), 3: ("scale", 3), 4: ("eulerDegrees", 3)}.get(attr, ("unknown", 1))
    if typ == 1 and attr == zlib.crc32(b"m_IsActive"):
        return "active", 1
    if typ in (23, 137) and custom == 22 and attr & 0x0fffffff == zlib.crc32(b"_Color") & 0x0fffffff:
        component = (attr >> 28)-4
        if 0 <= component < 4:
            return f"material._Color.{'rgba'[component]}", 1
    return "unknown", 1


def decode_clip(obj) -> dict:
    tree = obj.read_typetree()
    muscle = tree.get("m_MuscleClip", {})
    packed = muscle.get("m_Clip", {}).get("data", {})
    stream = packed.get("m_StreamedClip", {})
    dense = packed.get("m_DenseClip", {})
    constant = packed.get("m_ConstantClip", {}).get("data", [])
    streams, errors = stream_curves(stream)
    stop = float(muscle.get("m_StopTime", 0))
    bindings = tree.get("m_ClipBindingConstant", {}).get("genericBindings", [])
    nstream, ndense = stream.get("curveCount", 0), dense.get("m_CurveCount", 0)
    start = float(muscle.get("m_StartTime", 0))
    # Sample cubic segments at 60Hz, also preserving every key/discontinuity.
    times = {round(start + i/60, 8) for i in range(max(0, math.ceil((stop-start)*60))+1)}
    times = {min(stop, t) for t in times}
    times.update(k["time"] for keys in streams.values() for k in keys if start <= k["time"] <= stop)
    times = sorted(times or {0.})

    def value_at(index, time):
        if index < nstream:
            return evaluate_stream(streams.get(index, []), time)
        if index < nstream+ndense:
            frame = max(0, min(dense["m_FrameCount"]-1, int(round((time-dense.get("m_BeginTime", 0))*dense["m_SampleRate"]))))
            return dense["m_SampleArray"][frame*ndense + index-nstream]
        ci = index-nstream-ndense
        if ci >= len(constant):
            errors.append(f"Curve {index} exceeds stream/dense/constant data")
            return 0.
        return constant[ci]

    tracks, cursor = [], 0
    for binding in bindings:
        prop, width = curve_property(binding)
        values = [[value_at(cursor+i, t) for i in range(width)] for t in times]
        values = [reflect(v, prop) for v in values]
        if prop == "eulerDegrees":
            # Reflect quaternion instead of assuming other Euler conventions.
            values = [reflect(euler_quaternion([value_at(cursor+i, t) for i in range(3)]), "rotation") for t in times]
            output_prop, output_width = "rotation", 4
        else:
            output_prop, output_width = prop, width
        tracks.append({"pathHash": binding["path"], "binding": binding, "property": output_prop,
                       "components": output_width, "times": times,
                       "values": [x for row in values for x in row],
                       "interpolation": "STEP" if prop == "active" else "LINEAR",
                       "sourceCurveIndices": list(range(cursor, cursor+width))})
        if prop == "unknown":
            errors.append(f"Unrecognized binding {binding}")
        cursor += width
    # Legacy clips expose curves directly instead of packed stream data.
    legacy = []
    for field, prop, components in [("m_RotationCurves", "rotation", "xyzw"), ("m_PositionCurves", "translation", "xyz"), ("m_ScaleCurves", "scale", "xyz"), ("m_EulerCurves", "eulerDegrees", "xyz")]:
        for curve in tree.get(field, []):
            keys = curve["curve"]["m_Curve"]
            ct = [float(k["time"]) for k in keys]
            values = [reflect(vec(k["value"], components), prop) for k in keys]
            if prop == "eulerDegrees":
                values = [reflect(euler_quaternion(vec(k["value"])), "rotation") for k in keys]
            output_prop = "rotation" if prop == "eulerDegrees" else prop
            tracks.append({"pathHash": zlib.crc32(curve["path"].encode()), "relativePath": curve["path"],
                           "property": output_prop, "components": len(values[0]) if values else len(components),
                           "times": ct, "values": [x for row in values for x in row], "interpolation": "LINEAR"})
            stop = max(stop, max(ct, default=0))
            legacy.append({"field": field, "curve": curve})
    for curve in tree.get("m_FloatCurves", []):
        errors.append(f"Legacy float curve retained without interpretation: {curve.get('attribute')}")
        legacy.append({"field": "m_FloatCurves", "curve": curve})
    return {"id": f"{obj.assets_file.name}:{obj.path_id}", "name": tree["m_Name"], "sourceFile": obj.assets_file.name,
            "sourcePathId": obj.path_id, "duration": stop, "sampleRate": 60, "loop": bool(muscle.get("m_LoopTime", False)),
            "coordinates": "right-handed Z reflection; Unity units", "tracks": tracks, "events": tree.get("m_Events", []),
            "sourceStream": {"curveCount": nstream, "curves": streams, "dense": dense, "constant": constant},
            "sourceLegacyCurves": legacy, "unresolved": list(dict.fromkeys(errors))}


def export_timelines(source: Path, out: Path) -> dict:
    assets = {}
    for index in range(20):
        path = source / f"sharedassets{index}.assets"
        if not path.exists():
            continue
        env = UnityPy.load(str(path))
        for obj in env.objects:
            if obj.type.name == "AnimationClip":
                clip = decode_clip(obj)
                assets[clip["id"]] = clip
    levels = {}
    for number, scene_index in LEVELS.items():
        env = UnityPy.load(str(source / f"level{scene_index}"))
        objects = {o.path_id: o for o in env.objects if o.assets_file.name == f"level{scene_index}"}
        transforms = {o.path_id: o.read_typetree() for o in objects.values() if o.type.name == "Transform"}
        gos = {o.path_id: o.read_typetree() for o in objects.values() if o.type.name == "GameObject"}
        go_transform = {t["m_GameObject"]["m_PathID"]: tid for tid, t in transforms.items()}

        def path_of(tid, relative_to=0):
            if tid == relative_to or not tid:
                return ""
            t = transforms[tid]
            parent = t["m_Father"]["m_PathID"]
            return (path_of(parent, relative_to) + "/" + gos[t["m_GameObject"]["m_PathID"]]["m_Name"]).strip("/")

        def descendants(tid):
            yield tid
            for child in transforms[tid]["m_Children"]:
                yield from descendants(child["m_PathID"])

        roots = []
        for obj in objects.values():
            if obj.type.name not in ("Animator", "Animation"):
                continue
            data = obj.read()
            tid = go_transform.get(data.m_GameObject.m_PathID)
            if tid is None:
                continue
            clips = []
            if obj.type.name == "Animation":
                for ptr in data.m_Animations:
                    ref = ref_info(ptr)
                    clips.append(f"{ref.get('file')}:{ref['pathId']}")
            else:
                try:
                    controller = data.m_Controller.read()
                    for ptr in controller.m_AnimationClips:
                        ref = ref_info(ptr)
                        clips.append(f"{ref.get('file')}:{ref['pathId']}")
                except Exception:
                    pass
            paths = [{"relativePath": path_of(child, tid), "pathHash": zlib.crc32(path_of(child, tid).encode()),
                      "unityTransformPathId": child, "unityPath": path_of(child)} for child in descendants(tid)]
            roots.append({"component": obj.type.name, "componentPathId": obj.path_id, "rootTransformPathId": tid,
                          "unityPath": path_of(tid), "clips": clips, "paths": paths, "source": obj.read_typetree()})
        relevant = set(clip for root in roots for clip in root["clips"])
        # Some clips are selected dynamically by script; include local asset clips.
        relevant.update(key for key, clip in assets.items() if clip["sourceFile"] == f"sharedassets{scene_index}.assets")
        clips = [assets[k] for k in sorted(relevant) if k in assets]
        unmatched = []
        for root in roots:
            path_hashes = {path["pathHash"] for path in root["paths"]}
            for clip in clips:
                if clip["id"] not in root["clips"]:
                    continue
                missing = sorted({track["pathHash"] for track in clip["tracks"]}-path_hashes)
                if missing:
                    unmatched.append({"rootTransformPathId": root["rootTransformPathId"], "unityPath": root["unityPath"],
                                      "clipId": clip["id"], "name": clip["name"], "unmatchedPathHashes": missing})
        level = {"schemaVersion": 1, "levelId": f"level{number}", "unityScene": f"level{scene_index}",
                 "roots": roots, "clips": clips, "unresolvedClipRefs": sorted(relevant-set(assets)),
                 "unmatchedBindings": unmatched}
        path = out / f"animation/level{number}.timelines.json"
        write_json(path, level)
        runtime_clips = []
        for clip in clips:
            if clip["name"].startswith("Character_"):
                continue  # Already present in the shared portable character GLB.
            tracks = []
            for track in clip["tracks"]:
                if track["property"] == "unknown":
                    continue
                n = track["components"]
                times, values = track["times"], track["values"]
                keep = []
                for i, t in enumerate(times):
                    if i and i < len(times)-1:
                        a, v, b = values[(i-1)*n:i*n], values[i*n:(i+1)*n], values[(i+1)*n:(i+2)*n]
                        if a == v == b:
                            continue
                    keep.append(i)
                # Stream key times and 60Hz sample times can differ below 1e-7.
                # Collapse them after rounding, preserving strictly increasing time.
                unique_keep = {round(times[i], 7): i for i in keep}
                kept_times = sorted(unique_keep)
                compact = {"pathHash": track["pathHash"], "property": track["property"], "components": n,
                           "times": kept_times,
                           "values": [round(v, 7) for t in kept_times for v in values[unique_keep[t]*n:(unique_keep[t]+1)*n]],
                           "interpolation": track["interpolation"]}
                if "relativePath" in track:
                    compact["relativePath"] = track["relativePath"]
                tracks.append(compact)
            runtime_clips.append({k: clip[k] for k in ["id", "name", "duration", "loop"]} | {"tracks": tracks})
        runtime_ids = {c["id"] for c in runtime_clips}
        runtime_roots = [{k: root[k] for k in ["rootTransformPathId", "unityPath", "paths"]} |
                         {"clipIds": [clip for clip in root["clips"] if clip in runtime_ids]}
                         for root in roots if any(clip in runtime_ids for clip in root["clips"])]
        runtime = {"schemaVersion": 1, "levelId": f"level{number}", "coordinates": "right-handed Z reflection; Unity units",
                   "roots": runtime_roots, "clips": runtime_clips}
        runtime_path = out / f"animation/level{number}.runtime.json"
        runtime_path.write_text(json.dumps(runtime, ensure_ascii=False, separators=(",", ":"), allow_nan=False)+"\n", encoding="utf-8")
        levels[f"level{number}"] = {"file": path.name, "bytes": path.stat().st_size, "sha256": sha(path),
                                    "runtimeFile": runtime_path.name, "runtimeBytes": runtime_path.stat().st_size, "runtimeSha256": sha(runtime_path),
                                    "clipCount": len(clips), "rootCount": len(roots),
                                    "unmatchedBindings": unmatched,
                                    "unresolved": [dict(name=c["name"], issues=c["unresolved"]) for c in clips if c["unresolved"]]}
        print(f"Timelines level {number}: {len(clips)} clips, {len(roots)} animation roots", flush=True)
    manifest = {"schemaVersion": 1, "coordinates": "right-handed Z reflection; Unity units", "levels": levels,
                "allClipNames": sorted(c["name"] for c in assets.values()), "license": "unknown"}
    write_json(out / "animation/timeline-manifest.json", manifest)
    return manifest


def run_ffmpeg(arguments):
    subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", *map(str, arguments)], check=True)


def export_media(source: Path, out: Path, audio: bool) -> dict:
    folder = out / "media"
    folder.mkdir(parents=True, exist_ok=True)
    original = source / "sharedassets19.resource"
    video = folder / "ending.mp4"
    if not video.exists():
        run_ffmpeg(["-i", original, "-c:v", "libx264", "-preset", "medium", "-crf", "23", "-pix_fmt", "yuv420p", "-r", "30", "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", video])
    if video.stat().st_size > 15*1024*1024:
        raise ValueError("Ending exceeds 15 MiB delivery budget")
    poster = folder / "ending-poster.jpg"
    if not poster.exists():
        run_ffmpeg(["-ss", "18", "-i", original, "-frames:v", "1", "-q:v", "3", poster])
    entries = [{"id": "ending", "kind": "video", "file": video.name, "bytes": video.stat().st_size,
                "sha256": sha(video), "source": original.name, "sourceSha256": sha(original), "license": "unknown"}]
    previous_manifest = folder / "manifest.json"
    if not audio and previous_manifest.exists():
        entries.extend(e for e in json.loads(previous_manifest.read_text(encoding="utf-8"))["entries"] if e["kind"] == "audio")
    issues = []
    if audio:
        audio_folder = folder / "audio"
        audio_folder.mkdir(exist_ok=True)
        for index in range(20):
            path = source / f"sharedassets{index}.assets"
            if not path.exists():
                continue
            env = UnityPy.load(str(path))
            for obj in env.objects:
                if obj.type.name != "AudioClip":
                    continue
                clip = obj.read()
                try:
                    metadata = obj.read_typetree()
                    resource = metadata.get("m_Resource", {})
                    resource_path = source / resource.get("m_Source", "")
                    payload_hash = None
                    if resource_path.is_file():
                        with resource_path.open("rb") as file:
                            file.seek(resource.get("m_Offset", 0))
                            payload_hash = hashlib.sha256(file.read(resource.get("m_Size", 0))).hexdigest()
                    samples = clip.samples
                    if not samples:
                        raise ValueError("FMOD decoder returned no samples")
                    for sample_name, sample in samples.items():
                        stem = f"s{index}-{obj.path_id}-{safe_name(clip.m_Name)}"
                        extension = Path(sample_name).suffix or ".wav"
                        original_audio = audio_folder / f"{stem}{extension}"
                        if not original_audio.exists():
                            original_audio.write_bytes(sample)
                        target = audio_folder / f"{stem}.m4a"
                        if not target.exists():
                            run_ffmpeg(["-i", original_audio, "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", target])
                        entries.append({"id": stem, "kind": "audio", "name": clip.m_Name, "file": f"audio/{target.name}",
                                        "originalFile": f"audio/{original_audio.name}", "bytes": target.stat().st_size,
                                        "sha256": sha(target), "decodedSha256": sha(original_audio), "source": path.name,
                                        "sourcePathId": obj.path_id, "sourceSha256": sha(path),
                                        "sourceResource": resource, "sourcePayloadSha256": payload_hash,
                                        "duration": metadata.get("m_Length"), "channels": metadata.get("m_Channels"),
                                        "sampleRate": metadata.get("m_Frequency"), "license": "unknown"})
                except Exception as exc:
                    issues.append({"name": clip.m_Name, "source": path.name, "pathId": obj.path_id, "error": str(exc)})
    manifest = {"schemaVersion": 1, "entries": entries, "unresolved": issues, "originalBuildUnchanged": True}
    write_json(folder / "manifest.json", manifest)
    print(f"Media: {len(entries)} recovered, {len(issues)} unresolved", flush=True)
    return manifest


def verify_outputs(out: Path) -> dict:
    """Structural rig/rest-pose and timeline checks; Khronos validator if present."""
    report = {"schemaVersion": 1, "rigs": [], "timelines": []}
    identity = [[float(r == c) for c in range(4)] for r in range(4)]

    def multiply(a, b):
        return [[sum(a[r][k]*b[k][c] for k in range(4)) for c in range(4)] for r in range(4)]

    def trs(node):
        x, y, z, w = node.get("rotation", [0, 0, 0, 1])
        s = node.get("scale", [1, 1, 1])
        t = node.get("translation", [0, 0, 0])
        m = [[1-2*(y*y+z*z), 2*(x*y-z*w), 2*(x*z+y*w), t[0]],
             [2*(x*y+z*w), 1-2*(x*x+z*z), 2*(y*z-x*w), t[1]],
             [2*(x*z-y*w), 2*(y*z+x*w), 1-2*(x*x+y*y), t[2]], [0, 0, 0, 1]]
        for r in range(3):
            for c in range(3):
                m[r][c] *= s[c]
        return m

    for path in (out / "animation").glob("*.glb"):
        raw = path.read_bytes()
        json_length = struct.unpack_from("<I", raw, 12)[0]
        doc = json.loads(raw[20:20+json_length])
        binary_offset = 28+json_length
        worlds = {}

        def visit(index, parent):
            worlds[index] = multiply(parent, trs(doc["nodes"][index]))
            for child in doc["nodes"][index].get("children", []):
                visit(child, worlds[index])

        visit(0, identity)
        max_error = 0
        for skin in doc.get("skins", []):
            acc = doc["accessors"][skin["inverseBindMatrices"]]
            view = doc["bufferViews"][acc["bufferView"]]
            offset = binary_offset+view.get("byteOffset", 0)+acc.get("byteOffset", 0)
            numbers = struct.unpack_from("<"+"f"*(acc["count"]*16), raw, offset)
            for i, joint in enumerate(skin["joints"]):
                m = [[numbers[i*16+c*4+r] for c in range(4)] for r in range(4)]
                restored = multiply(worlds[joint], m)
                max_error = max(max_error, max(abs(restored[r][c]-identity[r][c]) for r in range(4) for c in range(4)))
        entry = {"file": path.name, "restBindMatrixMaxError": max_error, "restPoseVerified": max_error < .001}
        if not entry["restPoseVerified"]:
            raise ValueError(f"Skin rest-pose mismatch {path}: {max_error}")
        report["rigs"].append(entry)
    for path in (out / "animation").glob("*.runtime.json"):
        data = json.loads(path.read_text(encoding="utf-8"))
        track_count = 0
        for clip in data["clips"]:
            for track in clip["tracks"]:
                ts, vs, width = track["times"], track["values"], track["components"]
                assert len(vs) == len(ts)*width, (path, clip["name"])
                assert all(b > a for a, b in zip(ts, ts[1:])), (path, clip["name"], "non-increasing time")
                assert all(math.isfinite(v) for v in ts+vs)
                track_count += 1
        report["timelines"].append({"file": path.name, "tracks": track_count, "strictTimesAndFiniteValues": True})
    cue_path = out / "animation/cues.json"
    if cue_path.exists():
        cue_data = json.loads(cue_path.read_text(encoding="utf-8"))
        verified_cues = []
        seen = set()
        for cue in cue_data["cues"]:
            key = (cue["levelId"], cue["cueId"])
            assert key not in seen
            seen.add(key)
            level_name = cue["levelId"].replace("-", "")
            runtime = json.loads((out / f"animation/{level_name}.runtime.json").read_text(encoding="utf-8"))
            by_id = {c["id"]: c for c in runtime["clips"]}
            roots = {r["rootTransformPathId"]: r for r in runtime["roots"]}
            for playback in cue["clips"]:
                clip = by_id[playback["clipId"]]
                root = roots[playback["rootTransformId"]]
                hashes = {p["pathHash"] for p in root["paths"]}
                assert all(track["pathHash"] in hashes for track in clip["tracks"]), (key, playback)
                assert playback["playbackRate"] > 0 and playback["startDelay"] >= 0
            verified_cues.append({"levelId": cue["levelId"], "cueId": cue["cueId"], "clipCount": len(cue["clips"]), "allClipRootBindingsResolved": True})
        report["cues"] = verified_cues
    node_modules = Path(__file__).resolve().parents[2] / "node_modules"
    validator = node_modules / "gltf-validator/index.js"
    if validator.exists():
        javascript = """const fs=require('fs'); const v=require(process.argv[1]); (async()=>{const rows=[];for(const p of process.argv.slice(2)){const r=await v.validateBytes(new Uint8Array(fs.readFileSync(p))); rows.push({file:require('path').basename(p),issues:r.issues});}console.log(JSON.stringify(rows));})();"""
        response = subprocess.run(["node", "-e", javascript, str(validator), *map(str, sorted((out/"animation").glob("*.glb")))], capture_output=True, text=True, check=True)
        report["gltfValidator"] = json.loads(response.stdout)
        assert all(row["issues"]["numErrors"] == 0 for row in report["gltfValidator"])
    write_json(out / "animation/verification.json", report)
    print(f"Verified {len(report['rigs'])} rigs and {len(report['timelines'])} timeline packs", flush=True)
    return report


def export_cues(source: Path, out: Path) -> dict:
    """Bind exact serialized trigger references to their Animator clip roots.

    Trigger ordering/delays were checked against this build's Assembly-CSharp
    IL (BoatAnimator, BridgeAnimator, BoxAnimator, TreeBlue/GreenAnimator,
    JumpAnimator, LabelNext, ButterflyAnimator). State playback speed comes
    from AnimatorController, not from guessing clip duration.
    """
    cues = []
    scripts = {o.path_id: o.read().m_ClassName for o in UnityPy.load(str(source / "globalgamemanagers.assets")).objects
               if o.type.name == "MonoScript"}
    for number, scene_index in LEVELS.items():
        if number == 4:
            continue  # Exhibit advances to its illustration through the Next button.
        scene = Scene(source, scene_index, scripts)
        triggers = []
        for cls, gid, component, raw in scene.behaviors:
            fields = read_trigger(cls, raw, scene)
            if fields is not None:
                triggers.append({"class": cls, "fields": fields, "source": scene.origin(gid, component)})
        timeline = json.loads((out / f"animation/level{number}.timelines.json").read_text(encoding="utf-8"))
        clips = {c["id"]: c for c in timeline["clips"]}
        objs = scene.objects
        gos = {o.path_id: o.read_typetree() for o in objs.values() if o.type.name == "GameObject"}
        trans = {o.path_id: o.read_typetree() for o in objs.values() if o.type.name == "Transform"}
        by_go = {t["m_GameObject"]["m_PathID"]: tid for tid, t in trans.items()}

        def target(gid):
            return {"gameObjectId": gid, "transformId": by_go[gid], "name": gos[gid]["m_Name"],
                    "initiallyActiveSelf": bool(gos[gid]["m_IsActive"])}

        def descendants(tid):
            yield tid
            for child in trans[tid]["m_Children"]:
                yield from descendants(child["m_PathID"])

        def default_animation(gid, delay=0., recursive=False):
            tids = set(descendants(by_go[gid])) if recursive else {by_go[gid]}
            result = []
            for root in timeline["roots"]:
                if root["component"] != "Animator" or root["rootTransformPathId"] not in tids:
                    continue
                animator = objs[root["componentPathId"]].read()
                if not animator.m_Controller.m_PathID:
                    continue
                controller = animator.m_Controller.read()
                ct = controller.object_reader.read_typetree()
                machine = ct["m_Controller"]["m_StateMachineArray"][0]["data"]
                state = machine["m_StateConstantArray"][machine["m_DefaultState"]]["data"]
                blend = state["m_BlendTreeConstantArray"][0]["data"]["m_NodeArray"][0]["data"]
                ref = ref_info(controller.m_AnimationClips[blend["m_ClipID"]])
                clip_id = f"{ref['file']}:{ref['pathId']}"
                clip = clips[clip_id]
                rate = state["m_Speed"]
                result.append({"clipId": clip_id, "clipName": clip["name"],
                               "controllerStateName": dict(ct["m_TOS"]).get(state["m_NameID"]),
                               "rootTransformId": root["rootTransformPathId"],
                               "rootGameObjectId": animator.m_GameObject.m_PathID,
                               "startDelay": delay, "playbackRate": rate, "sourceDuration": clip["duration"],
                               "duration": clip["duration"]/rate, "loop": state["m_Loop"],
                               "holdLastFrame": not state["m_Loop"]})
            return result

        def visibility(at, enable=(), hide=(), **extra):
            return {"at": at, "enableGameObjectIds": list(enable), "hideGameObjectIds": list(hide),
                    "enableTransformIds": [by_go[g] for g in enable], "hideTransformIds": [by_go[g] for g in hide], **extra}

        def follow(player_gid, avatar_tid, at, until, body_clip="Character_Idle", bone_tracks=False):
            return {"mode": "follow-animation-transform", "primaryPlayerGameObjectId": player_gid,
                    "targetTransformId": avatar_tid, "animatedAvatarGameObjectId": trans[avatar_tid]["m_GameObject"]["m_PathID"],
                    "startDelay": at, "duration": until-at, "bodyClip": body_clip,
                    "applyTimelineToRigBones": bone_tracks,
                    "renderPolicy": "Drive the portable character from this transform; suppress the embedded avatar renderer to avoid duplicates. Preserve the target world scale."}

        def add(cue_id, trigger, duration, **data):
            cue = {"levelId": f"level-{number}", "cueId": cue_id, "startDelay": 0, "duration": duration,
                   "sourceTrigger": trigger["source"] if trigger else None, "clips": [], "visibility": [],
                   "character": {"mode": "normal"}, "narrative": [], "once": True}
            cue.update(data)
            relevant = set(g for v in cue["visibility"] for g in v["enableGameObjectIds"]+v["hideGameObjectIds"])
            relevant.update(c["rootGameObjectId"] for c in cue["clips"])
            cue["targets"] = [target(g) for g in sorted(relevant)]
            cues.append(cue)

        for trigger in triggers:
            cls, f = trigger["class"], trigger["fields"]
            if cls == "LabelNext" and f["endAnimator"]["pathId"]:
                gid = f["endAnimator"]["pathId"]
                add("restoration", trigger, f["endingDelay"], clips=default_animation(gid),
                    visibility=[visibility(0, enable=[gid])], narrative=[{"at": 0, "instructionIndex": 2}],
                    endingAt=f["endingDelay"])
            elif cls == "ButterflyAnimator" and f["butterflyAnimator"]["pathId"]:
                gid = f["butterflyAnimator"]["pathId"]
                add("restoration", trigger, f["endingDelay"], clips=default_animation(gid),
                    visibility=[visibility(0, enable=[gid])], narrative=[{"at": 0, "instructionIndex": 1}],
                    endingAt=f["endingDelay"])
            elif cls == "BoatAnimator":
                player, boat, animated = (f[k]["pathId"] for k in ["player", "boat", "boatAnimator"])
                seconds = f["animatorTime"]
                add("boat-crossing", trigger, seconds, clips=default_animation(animated),
                    visibility=[visibility(0, enable=[animated], hide=[player, boat],
                                           sourceAction="Original script moves player and boat to (0,-300,0); hiding is equivalent during the replacement animation."),
                                visibility(seconds, enable=[player, boat], hide=[animated])],
                    character=follow(player, 378, 0, seconds),
                    narrative=[{"at": f["labelTime"], "instructionIndex": f["labelIndex"]}],
                    placements=[{"at": seconds, **target(player), "node": "6,6", "worldPosition": reflect(f["playerEnd"]["position"], "translation")},
                                {"at": seconds, **target(boat), "node": "6,7", "worldPosition": reflect(f["boatEnd"]["position"], "translation")}])
            elif cls == "BridgeAnimator":
                player, animated = f["player"]["pathId"], f["bridgeAnimator"]["pathId"]
                seconds = f["animatorTime"]
                add("bridge-climb", trigger, seconds, clips=default_animation(animated),
                    visibility=[visibility(0, enable=[animated], hide=[player]),
                                visibility(seconds, enable=[player], hide=[animated],
                                           adaptation="Original script leaves the bridge animation enabled. Hide the completed duplicate avatar to avoid a ghost character.")],
                    character=follow(player, 459, 0, seconds, "Character_Walk"),
                    placements=[{"at": seconds, **target(player), "node": "2,6", "worldPosition": reflect(f["playerEnd"]["position"], "translation")}])
            elif cls == "LiftAnimator":
                enabled = [f[k]["pathId"] for k in ["animator1", "animator2"]]
                hidden = [f[k]["pathId"] for k in ["lift1", "lift2"]]
                anims = [a for gid in enabled for a in default_animation(gid)]
                add("lift-reveal", trigger, max(a["duration"] for a in anims), clips=anims,
                    visibility=[visibility(0, enable=enabled, hide=hidden)], blocksInput=False)
            elif cls == "BoxAnimator":
                player, box, water, animated = (f[k]["pathId"] for k in ["player", "box", "waterAnimator", "boxAnimator"])
                seconds = f["animatorTime"]
                add("box-crossing", trigger, seconds, clips=default_animation(animated)+default_animation(water),
                    visibility=[visibility(0, enable=[water, animated], hide=[player, box]), visibility(seconds, enable=[player])],
                    character=follow(player, 645, 0, seconds, "Character_Idle", True),
                    narrative=[{"at": seconds, "instructionIndex": 0}],
                    placements=[{"at": seconds, **target(player), "node": "1,2", "worldPosition": reflect(f["playerEnd"]["position"], "translation")}],
                    notes=["Water motion continues for 10.5 seconds after start. BoxAnimator and original Box visibility remain at their scripted end state.",
                           "FlowWithBox also animates Merman/Hips (transform 537). Bind the portable rig's Hips to this target, not only the avatar root."])
            elif cls in ["TreeBlueAnimator", "TreeGreenAnimator"]:
                gid = f["animator"]["pathId"]
                anims = default_animation(gid, recursive=True)
                green = cls == "TreeGreenAnimator"
                duration = f["animatorTime"] if green else max(a["duration"] for a in anims)
                add("green-tree" if green else "blue-tree", trigger, duration,
                    clips=anims, visibility=[visibility(0, enable=[gid])],
                    narrative=[{"at": 0, "instructionIndex": 1}] if green else [],
                    endingAt=duration if green else None, blocksInput=green)
            elif cls == "labelShow" and number == 5:
                add("truth", trigger, 0, narrative=[{"at": 0, "instructionIndex": 0}], blocksInput=False,
                    notes=["Pure dialogue trigger on colored entry at node 1,4. No original transform animation; primary and mirror remain in normal movement."])
            elif cls == "JumpAnimator":
                player, mirror, jump, river = (f[k]["pathId"] for k in ["player", "mirror", "jumpAnimator", "riverAnimator"])
                delay, ending = f["jumpDelay"], f["endingDelay"]
                add("final-offering", trigger, ending, clips=default_animation(jump, delay)+default_animation(river, delay),
                    visibility=[visibility(delay, enable=[jump, river], hide=[player, mirror])],
                    character=follow(player, 263, delay, ending), narrative=[{"at": 0, "instructionIndex": 1}],
                    endingAt=ending, notes=["Delay values are measured from cue trigger, not added sequentially. At t=4s hide both normal players and start jump plus river; at t=8s open original ending flow.",
                                            "The river controller defaults to SevenColorRiverAnim-level6 at speed 2.0; SevenColorRiverAnim1 is a non-default alternate."])
    result = {"schemaVersion": 1, "coordinates": "right-handed Z reflection; Unity units", "timeUnit": "seconds from cue trigger",
              "cues": cues,
              "characterGrounding": {"file": "merman.glb", "restBoundsMin": [-12.5, 0, -9.5], "restBoundsMax": [12.5, 30, 13.5],
                                      "feetY": 0, "height": 30, "rootTransform": "identity",
                                      "placementRule": "Root is already grounded at the feet. Place root at walk-surface Y plus a small epsilon; never add or subtract half its height."},
              "sourceAssembly": {"path": "Managed/Assembly-CSharp.dll", "sha256": sha(source / "Managed/Assembly-CSharp.dll")}}
    path = out / "animation/cues.json"
    write_json(path, result)
    print(f"Recovered {len(cues)} exact campaign cues to {path.name}", flush=True)
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--only", choices=["character", "props", "timelines", "media", "cues", "verify", "all"], default="all")
    parser.add_argument("--skip-audio", action="store_true")
    args = parser.parse_args()
    if args.only in ("character", "all"):
        export_character(args.source, args.out)
    if args.only in ("props", "all"):
        export_other_skins(args.source, args.out)
    if args.only in ("timelines", "all"):
        export_timelines(args.source, args.out)
    if args.only in ("media", "all"):
        export_media(args.source, args.out, not args.skip_audio)
    if args.only in ("cues", "all"):
        export_cues(args.source, args.out)
    if args.only in ("verify", "all"):
        verify_outputs(args.out)


if __name__ == "__main__":
    main()
