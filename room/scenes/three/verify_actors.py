"""Compare the actual approved and rebuilt GLB actor resources without rounding.

python3 room/scenes/three/verify_actors.py approved.glb rebuilt.glb
The current five actors use untextured materials and pose-driven node trees.
"""
import hashlib
import json
import struct
import sys
from pathlib import Path


def actors(path):
    raw = Path(path).read_bytes()
    size = struct.unpack_from("<I", raw, 12)[0]
    doc = json.loads(raw[20:20 + size])
    binary = raw[28 + size:]

    def accessor(index):
        a = doc["accessors"][index]
        v = doc["bufferViews"][a["bufferView"]]
        width = {5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4}[a["componentType"]]
        width *= {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}[a["type"]]
        start = v.get("byteOffset", 0) + a.get("byteOffset", 0)
        stride = v.get("byteStride", width)
        data = b"".join(binary[start + i * stride:start + i * stride + width] for i in range(a["count"]))
        metadata = {k: x for k, x in a.items() if k not in ("bufferView", "byteOffset")}
        return metadata, hashlib.sha256(data).hexdigest()

    def node(index):
        n = doc["nodes"][index]
        result = {k: v for k, v in n.items() if k not in ("children", "mesh")}
        if "mesh" in n:
            mesh = doc["meshes"][n["mesh"]]
            result["mesh"] = {k: v for k, v in mesh.items() if k != "primitives"}
            primitives = []
            for p in mesh["primitives"]:
                value = {k: v for k, v in p.items() if k not in ("attributes", "indices", "material")}
                value["attributes"] = {k: accessor(a) for k, a in p["attributes"].items()}
                if "indices" in p:
                    value["indices"] = accessor(p["indices"])
                if "material" in p:
                    value["material"] = doc["materials"][p["material"]]
                primitives.append(value)
            result["mesh"]["primitives"] = primitives
        result["children"] = [node(c) for c in n.get("children", [])]
        return result

    return {n["extras"]["room_model"]: node(i) for i, n in enumerate(doc["nodes"])
            if n.get("extras", {}).get("room_model")}


if __name__ == "__main__":
    before, after = actors(sys.argv[1]), actors(sys.argv[2])
    assert len(before) == 5 and before == after, "Approved actor art changed"
    print(json.dumps({"unchangedActors": list(after),
                      "rawAccessorBytesAndFullActorNodeMaterialDataIdentical": True}))
