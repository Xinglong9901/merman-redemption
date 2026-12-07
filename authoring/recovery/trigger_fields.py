"""Serialized trigger layouts from the 2018.2.10f1 Windows build."""
import struct

import UnityPy


def rotate(v, q):
    u = (q.x, q.y, q.z)
    cross = lambda a, b: (a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0])
    uv = cross(u, v)
    uuv = cross(u, uv)
    return tuple(v[i] + 2*q.w*uv[i] + 2*uuv[i] for i in range(3))


class Scene:
    def __init__(self, base, index, scripts):
        self.index = index
        self.file = f"level{index}"
        self.objects = {o.path_id: o for o in UnityPy.load(str(base / self.file)).objects if o.assets_file.name == self.file}
        self.gos = {i: o.read() for i, o in self.objects.items() if o.type.name == "GameObject"}
        self.transforms = {i: o.read() for i, o in self.objects.items() if o.type.name == "Transform"}
        self.by_go = {t.m_GameObject.path_id: (i, t) for i, t in self.transforms.items()}
        self.behaviors = []
        for i, o in self.objects.items():
            if o.type.name != "MonoBehaviour":
                continue
            b = o.read(check_read=False)
            self.behaviors.append((scripts.get(b.m_Script.path_id, "unknown"), b.m_GameObject.path_id, i, o.get_raw_data()))

    def hierarchy(self, gid):
        parts = []
        t = self.by_go.get(gid, (None, None))[1]
        while t:
            g = self.gos[t.m_GameObject.path_id]
            parts.append(g.m_Name)
            t = self.transforms.get(t.m_Father.path_id)
        return "/".join(reversed(parts))

    def world(self, gid):
        t = self.by_go.get(gid, (None, None))[1]
        if not t:
            return None
        v = (0, 0, 0)
        while t:
            s, p = t.m_LocalScale, t.m_LocalPosition
            v = rotate((v[0]*s.x, v[1]*s.y, v[2]*s.z), t.m_LocalRotation)
            v = (v[0]+p.x, v[1]+p.y, v[2]+p.z)
            t = self.transforms.get(t.m_Father.path_id)
        return [round(x, 6) for x in v]

    def origin(self, gid, component=None):
        return {"assetsFile": self.file, "gameObjectPathId": gid,
                "transformPathId": self.by_go.get(gid, (None,))[0],
                "componentPathId": component, "hierarchy": self.hierarchy(gid)}


class Fields:
    def __init__(self, data, scene):
        self.data, self.scene = data, scene
        name_len = struct.unpack_from("<I", data, 28)[0]
        self.offset = (32 + name_len + 3) & ~3

    def integer(self):
        v = struct.unpack_from("<i", self.data, self.offset)[0]
        self.offset += 4
        return v

    def floating(self):
        v = struct.unpack_from("<f", self.data, self.offset)[0]
        self.offset += 4
        return v

    def ref(self):
        f, p = struct.unpack_from("<iq", self.data, self.offset)
        self.offset += 12
        g = self.scene.gos.get(p) if f == 0 else None
        return {"fileId": f, "pathId": p, "name": g.m_Name if g else None,
                "position": self.scene.world(p) if g else None}

    def refs(self):
        return [self.ref() for _ in range(self.integer())]


def read_trigger(cls, raw, scene):
    f = Fields(raw, scene)
    if cls == "LabelNext":
        return dict(gameManager=f.ref(), endAnimator=f.ref(), label=f.ref(), endingDelay=f.floating())
    if cls == "LabelShow":
        return dict(label=f.ref(), gameManager=f.ref(), labelIndex=f.integer())
    if cls == "labelShow":
        return dict(label=f.ref(), player=f.ref())
    if cls == "ButterflyAnimator":
        return dict(gameManager=f.ref(), label=f.ref(), butterflyAnimator=f.ref(), endingDelay=f.floating())
    if cls == "BoatAnimator":
        return dict(player=f.ref(), boat=f.ref(), labelTime=f.floating(), animatorTime=f.floating(),
                    endQuads=f.refs(), boatEnd=f.ref(), playerEnd=f.ref(), label=f.ref(), labelIndex=f.integer(),
                    tBoatAnimator=f.ref(), boatAnimator=f.ref())
    if cls == "BridgeAnimator":
        return dict(player=f.ref(), bridgeAnimator=f.ref(), playerEnd=f.ref(), animatorTime=f.floating())
    if cls == "LiftAnimator":
        return dict(player=f.ref(), animator1=f.ref(), animator2=f.ref(), lift1=f.ref(), lift2=f.ref())
    if cls == "BoxAnimator":
        return dict(endQuads=f.refs(), box=f.ref(), player=f.ref(), playerEnd=f.ref(), finishQuads=f.refs(),
                    waterAnimator=f.ref(), boxAnimator=f.ref(), label=f.ref(), animatorTime=f.floating())
    if cls in ("TreeBlueAnimator", "TreeGreenAnimator"):
        result = dict(endQuads=f.refs(), finishQuads=f.refs(), animator=f.ref())
        if cls == "TreeGreenAnimator":
            result.update(label=f.ref(), animatorTime=f.floating())
        return result
    if cls == "PortalTrigger":
        return dict(dialog=f.ref(), target=f.ref(), thisCamera=f.ref(), otherCamera=f.ref())
    if cls == "JumpAnimator":
        return dict(jumpAnimator=f.ref(), riverAnimator=f.ref(), label=f.ref(), player=f.ref(), mirror=f.ref(),
                    jumpDelay=f.floating(), endingDelay=f.floating())
    if cls == "GameManager":
        return dict(endQuads=f.refs(), tEndAnimator=f.ref(), endAnimator=f.ref())
    return None
