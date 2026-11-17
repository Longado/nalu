"""Shrink a scene GLB for the web: meshopt geometry (gltfpack) plus WebP textures.

python3 room/scenes/three/shrink.py <gltfpack binary> <in.glb> <out.glb>
gltfpack keeps every named node, material and extras block (clicks, poses, wearables, growth),
and leaves positions as floats so the room can keep moving character nodes directly.
The npm build of gltfpack cannot write WebP, so PNG/JPEG textures are re-encoded here with Pillow.
The room loads these files with GLTFLoader + MeshoptDecoder.
"""
import io
import json
import struct
import subprocess
import sys
import tempfile
from pathlib import Path

from PIL import Image


def read(path):
    raw = Path(path).read_bytes()
    size = struct.unpack_from('<I', raw, 12)[0]
    doc = json.loads(raw[20:20 + size])
    start = 20 + size
    return doc, raw[start + 8:start + 8 + struct.unpack_from('<I', raw, start)[0]]


def write(path, doc, binary):
    text = json.dumps(doc, separators=(',', ':')).encode()
    text += b' ' * (-len(text) % 4)
    binary = bytes(binary) + b'\0' * (-len(binary) % 4)
    with open(path, 'wb') as f:
        f.write(struct.pack('<4sII', b'glTF', 2, 28 + len(text) + len(binary)))
        f.write(struct.pack('<I4s', len(text), b'JSON')); f.write(text)
        f.write(struct.pack('<I4s', len(binary), b'BIN\0')); f.write(binary)


def webp_textures(doc, binary):
    """Re-encode embedded images as WebP and rebuild buffer 0 without the old image bytes."""
    views = doc['bufferViews']
    images = {}
    for index, image in enumerate(doc.get('images', [])):
        view = views[image['bufferView']]
        data = binary[view.get('byteOffset', 0):view.get('byteOffset', 0) + view['byteLength']]
        picture = Image.open(io.BytesIO(data))
        out = io.BytesIO()
        picture.save(out, 'WEBP', quality=88, method=6, lossless=False)
        if out.tell() < len(data):
            images[image['bufferView']] = out.getvalue()
            image['mimeType'] = 'image/webp'
    # Every byte range that lives in buffer 0: plain bufferViews and meshopt-compressed payloads.
    regions = []
    for view in views:
        if view.get('buffer', 0) == 0:
            regions.append(view)
        ext = view.get('extensions', {}).get('EXT_meshopt_compression')
        if ext and ext.get('buffer', 0) == 0:
            regions.append(ext)
    payload = bytearray()
    for region in regions:
        index = next((i for i, v in enumerate(views) if v is region), None)
        start = region.get('byteOffset', 0)
        data = images.get(index) if index in images else binary[start:start + region['byteLength']]
        payload.extend(b'\0' * (-len(payload) % 8))
        region['byteOffset'] = len(payload)
        region['byteLength'] = len(data)
        payload.extend(data)
    doc['buffers'][0]['byteLength'] = len(payload)
    if images:
        for texture in doc.get('textures', []):
            source = texture.get('source')
            if source is not None and doc['images'][source]['mimeType'] == 'image/webp':
                texture.pop('source')
                texture.setdefault('extensions', {})['EXT_texture_webp'] = {'source': source}
        for key in ('extensionsUsed', 'extensionsRequired'):
            doc[key] = sorted(set(doc.get(key, [])) | {'EXT_texture_webp'})
    return payload


def main(gltfpack, source, target):
    with tempfile.TemporaryDirectory() as tmp:
        packed = Path(tmp) / 'packed.glb'
        subprocess.run([gltfpack, '-i', source, '-o', str(packed), '-cc', '-kn', '-km', '-ke', '-vpf'], check=True)
        doc, binary = read(packed)
    write(target, doc, webp_textures(doc, binary))
    print(json.dumps({'in': Path(source).stat().st_size, 'out': Path(target).stat().st_size}))


if __name__ == '__main__':
    main(*sys.argv[1:4])
