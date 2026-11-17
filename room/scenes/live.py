"""Export the approved geometry and its existing poses for the live browser scene.

blender -b -P room/scenes/live.py -- room/web/live
No image rendering or changes to the editable master blend are needed.
"""
import bpy, os, sys, json, importlib.util, struct, base64

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location('room_companions', os.path.join(HERE, 'companions.py'))
companions = importlib.util.module_from_spec(spec); spec.loader.exec_module(companions)
island = companions.island
argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
out = argv[0] if argv else os.path.join(HERE, '..', 'web', 'live')
os.makedirs(out, exist_ok=True)
island.build(island.PAL, False)
camera = island.camera_and_light(False, [])
bpy.context.view_layer.update()
frame = camera.data.view_frame(scene=bpy.context.scene)
center = sum(frame, __import__('mathutils').Vector()) / len(frame)
target = camera.location + camera.matrix_world.to_3x3() @ __import__('mathutils').Vector((center.x, center.y, -40))
framing = {'target': list(target), 'height': (max(p.y for p in frame) - min(p.y for p in frame)) * 1.05}
for obj in list(bpy.context.scene.objects):
    if obj.name.startswith('nofit'): bpy.data.objects.remove(obj, do_unlink=True)

growth = {}
for key, build in island.GROW:
    before = set(bpy.context.scene.objects)
    objects, _ = build({k: island.material(k, v) for k, v in island.PAL.items()}, False)
    new = set(bpy.context.scene.objects) - before
    for obj in new:
        obj['room_growth'] = key
        obj['room_action'] = 'grow:' + key
    bpy.context.view_layer.update()
    points = [obj.matrix_world @ __import__('mathutils').Vector(p) for obj in new if obj.type == 'MESH' for p in obj.bound_box]
    growth[key] = [(min(p[i] for p in points) + max(p[i] for p in points)) / 2 for i in range(3)]

characters = [companions.float_orb(False), companions.shell_orb(False), companions.closed_orb(False), companions.rabbit_orb(False), companions.cat_orb(False)]
animation = []
def values(v): return [round(float(x), 6) for x in v]
for character in characters:
    model = character['model']
    character['root']['room_model'] = model
    origin = companions.character_center(model, 0)
    nodes = companions.descendants(character['root'])
    for n, obj in enumerate(nodes):
        obj['pose_id'] = f'{model}:{n}'
    clips = {}
    for phase, config in companions.CLIPS.items():
        frames = []
        for frame in range(config['frames']):
            companions.pose(character, 0, phase, frame / (config['frames'] - 1))
            character['root'].location -= origin
            bpy.context.view_layer.update()
            poses = []
            for obj in nodes:
                p, q, s = obj.matrix_basis.decompose()
                poses.append([*values(p), *values((q.x, q.y, q.z, q.w)), *values(s), int(not obj.hide_render)])
            frames.append(poses)
        clips[phase] = {'ms': config['ms'], 'frames': frames}
    animation.append({'id': model, 'height': companions.MODEL_HEIGHTS[model], 'offset': list(companions.MODEL_OFFSETS.get(model, (0, 0))), 'hands': [{'side': side, 'node': obj['pose_id']} for obj, _, side in character['hands']], 'feet': [{'side': side, 'node': obj['pose_id']} for obj, side in character.get('feet', [])], 'ears': [{'side': side, 'node': obj['pose_id']} for obj, side in character.get('ears', [])], 'tail': character['tail']['pose_id'] if character.get('tail') else None, 'labelHeight': .8 if model == 'rabbit-orb' else .65 if model == 'cat-orb' else .55, 'nodes': [o['pose_id'] for o in nodes], 'clips': clips})
    companions.pose(character, 0, 'idle', 0)
    character['root'].location -= origin
    for obj in nodes: obj.hide_render = False; obj.hide_set(False)

# glTF supports meshes; convert the original eye/rim curves without changing their shapes.
for obj in list(bpy.context.scene.objects):
    if obj.type == 'CURVE':
        bpy.ops.object.select_all(action='DESELECT')
        obj.select_set(True); bpy.context.view_layer.objects.active = obj
        bpy.ops.object.convert(target='MESH')

# Keep animated parts independent; batch static pieces by material and interaction.
# This preserves picking/growth while avoiding a draw call for every board and book.
groups = {}
for obj in bpy.context.scene.objects:
    if obj.type == 'MESH' and 'pose_id' not in obj:
        key = (tuple(m.name for m in obj.data.materials), obj.get('room_action'), obj.get('room_growth'))
        groups.setdefault(key, []).append(obj)
for objects in groups.values():
    if len(objects) < 2: continue
    bpy.ops.object.select_all(action='DESELECT')
    for obj in objects:
        obj.select_set(True); bpy.context.view_layer.objects.active = obj
        # Apply bevels before joining, otherwise only the active object's modifier survives.
        for modifier in list(obj.modifiers): bpy.ops.object.modifier_apply(modifier=modifier.name)
    bpy.context.view_layer.objects.active = objects[0]
    bpy.ops.object.join()

metadata = {
    'framing': framing,
    'grounding': [[*island.TABLE, .004, 1.65, 1.15], [1., 2.4, .004, 1.5, .8], [3.6, 2.4, .004, 1.5, .8],
                  [island.TREE[0], island.TREE[1], -.151, 1.0, .75], [6.85, 1.45, -.13, .85, .6]],
    'characters': animation,
    'seats': [list(center[:2]) for center in companions.CENTERS],
    'anchors': {'doc': [*island.TABLE, island.BOOK_Z + .45], 'task': [island.BOARD[0], island.RD - .12, island.BOARD[1] + .55],
                'share': [.2, .62, 1.45], 'whisper': [*island.MAILBOX, 1.3]},
    'board': [[island.BOARD[0] - .9, island.RD - .12, island.BOARD[1] + .4], [island.BOARD[0] + .9, island.RD - .12, island.BOARD[1] + .4], [island.BOARD[0] - .9, island.RD - .12, island.BOARD[1] - .4]],
    'growth': growth,
}
with open(os.path.join(out, 'poses.json'), 'w') as f: json.dump(metadata, f, separators=(',', ':'))
bpy.ops.export_scene.gltf(filepath=os.path.abspath(os.path.join(out, 'island.glb')), export_format='GLB',
    export_yup=False, export_apply=True, export_animations=False, export_extras=True, export_cameras=False, export_lights=False)
# The floating orb uses a boolean-cut shell. Retessellating it after changing the
# environment can change that approved mesh; keep its original triangulated surface.
path = os.path.join(out, 'island.glb')
with open(path, 'rb') as f: packed = f.read()
length = struct.unpack_from('<I', packed, 12)[0]
gltf = json.loads(packed[20:20 + length])
binary = bytearray(packed[28 + length:])
with open(os.path.join(HERE, 'models', 'float-shell-preserved.json')) as f: preserved = json.load(f)
node = next(n for n in gltf['nodes'] if n.get('name') == 'FloatOrb-shell')
primitive = gltf['meshes'][node['mesh']]['primitives'][0]
for name, source in preserved.items():
    binary.extend(b'\0' * (-len(binary) % 4))
    raw = base64.b64decode(source['data'])
    view = len(gltf['bufferViews'])
    gltf['bufferViews'].append({'buffer': 0, 'byteOffset': len(binary), 'byteLength': len(raw), 'target': 34963 if name == 'indices' else 34962})
    binary.extend(raw)
    accessor = len(gltf['accessors'])
    gltf['accessors'].append({**source['accessor'], 'bufferView': view})
    if name == 'indices': primitive['indices'] = accessor
    else: primitive['attributes'][name] = accessor
gltf['buffers'][0]['byteLength'] = len(binary)
document = json.dumps(gltf, separators=(',', ':')).encode()
document += b' ' * (-len(document) % 4); binary.extend(b'\0' * (-len(binary) % 4))
with open(path, 'wb') as f:
    f.write(struct.pack('<4sII', b'glTF', 2, 28 + len(document) + len(binary)))
    f.write(struct.pack('<I4s', len(document), b'JSON')); f.write(document)
    f.write(struct.pack('<I4s', len(binary), b'BIN\0')); f.write(binary)
print('LIVE EXPORT DONE', out, flush=True)
