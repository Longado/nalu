"""Append the approved actor roots to a Three.js GLB without re-exporting their art.

python3 room/scenes/three/assemble.py environment.glb approved.glb output.glb
Only reachable actor resources are copied; the previous environment is excluded.
"""
import copy
import json
import struct
import sys
from pathlib import Path


def read(path):
    raw = Path(path).read_bytes()
    if raw[:4] != b"glTF":
        raise ValueError("Expected a GLB")
    size = struct.unpack_from("<I", raw, 12)[0]
    doc = json.loads(raw[20:20 + size])
    start = 20 + size
    binary_size = struct.unpack_from("<I", raw, start)[0]
    return doc, raw[start + 8:start + 8 + binary_size]


def assemble(environment, approved, output):
    dest, binary = read(environment)
    src, source_binary = read(approved)
    payload = bytearray(binary[:dest["buffers"][0]["byteLength"]])
    copied = {}

    def resource(kind, index, convert):
        key = kind, index
        if key in copied:
            return copied[key]
        target = dest.setdefault(kind, [])
        mapped = len(target)
        copied[key] = mapped
        target.append(None)
        value = copy.deepcopy(src[kind][index])
        convert(value)
        target[mapped] = value
        return mapped

    def view(index):
        def convert(value):
            if value.get("buffer", 0) != 0:
                raise ValueError("Expected a single embedded buffer")
            payload.extend(b"\0" * (-len(payload) % 4))
            offset = value.get("byteOffset", 0)
            data = source_binary[offset:offset + value["byteLength"]]
            value["buffer"] = 0
            value["byteOffset"] = len(payload)
            payload.extend(data)
        return resource("bufferViews", index, convert)

    def accessor(index):
        def convert(value):
            if "bufferView" in value:
                value["bufferView"] = view(value["bufferView"])
            for part in value.get("sparse", {}).values():
                if isinstance(part, dict) and "bufferView" in part:
                    part["bufferView"] = view(part["bufferView"])
        return resource("accessors", index, convert)

    def sampler(index):
        return resource("samplers", index, lambda _: None)

    def image(index):
        def convert(value):
            if "bufferView" in value:
                value["bufferView"] = view(value["bufferView"])
            elif not value.get("uri", "").startswith("data:"):
                raise ValueError("The approved actor has an external image")
        return resource("images", index, convert)

    def texture(index):
        def convert(value):
            if "source" in value:
                value["source"] = image(value["source"])
            if "sampler" in value:
                value["sampler"] = sampler(value["sampler"])
            for extension in value.get("extensions", {}).values():
                if "source" in extension:
                    extension["source"] = image(extension["source"])
        return resource("textures", index, convert)

    def material(index):
        def convert(value):
            def walk(obj):
                for key, part in obj.items():
                    if isinstance(part, dict):
                        if key.endswith("Texture") and "index" in part:
                            part["index"] = texture(part["index"])
                        else:
                            walk(part)
            walk(value)
        return resource("materials", index, convert)

    def mesh(index):
        def convert(value):
            for primitive in value["primitives"]:
                primitive["attributes"] = {k: accessor(a) for k, a in primitive["attributes"].items()}
                if "indices" in primitive:
                    primitive["indices"] = accessor(primitive["indices"])
                if "material" in primitive:
                    primitive["material"] = material(primitive["material"])
                for target in primitive.get("targets", []):
                    for key in target:
                        target[key] = accessor(target[key])
        return resource("meshes", index, convert)

    def node(index):
        def convert(value):
            if "skin" in value or "camera" in value:
                raise ValueError("This room uses pose-driven actors")
            if "mesh" in value:
                value["mesh"] = mesh(value["mesh"])
            if "children" in value:
                value["children"] = [node(n) for n in value["children"]]
        return resource("nodes", index, convert)

    roots = [(i, n) for i, n in enumerate(src["nodes"]) if n.get("extras", {}).get("room_model")]
    parents = {c for n in src["nodes"] for c in n.get("children", [])}
    if len(roots) != 5 or any(i in parents for i, _ in roots):
        raise ValueError("Expected the five original scene-level character roots")
    scene = dest["scenes"][dest.get("scene", 0)]
    scene["nodes"].extend(node(i) for i, _ in roots)
    for key in ("extensionsUsed", "extensionsRequired"):
        names = sorted(set(dest.get(key, []) + src.get(key, [])))
        if names:
            dest[key] = names
    dest["buffers"] = [{"byteLength": len(payload)}]
    encoded = json.dumps(dest, separators=(",", ":")).encode()
    encoded += b" " * (-len(encoded) % 4)
    payload.extend(b"\0" * (-len(payload) % 4))
    total = 12 + 8 + len(encoded) + 8 + len(payload)
    Path(output).write_bytes(
        struct.pack("<4sII", b"glTF", 2, total)
        + struct.pack("<I4s", len(encoded), b"JSON") + encoded
        + struct.pack("<I4s", len(payload), b"BIN\0") + payload)
    print(json.dumps({"bytes": total, "preservedActors": [n["extras"]["room_model"] for _, n in roots]}))


if __name__ == "__main__":
    assemble(*sys.argv[1:4])
