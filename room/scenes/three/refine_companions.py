"""Fuse the authored head silhouettes and retain named pose parts and animation clips.

Blender -b -P room/scenes/three/refine_companions.py -- OUTPUT/models
Raw GLBs are authored by companions.js and the character study's exportModel.
"""
import bpy
import json
import math
import os
import sys
from mathutils import Vector

args = sys.argv[sys.argv.index('--') + 1:]
output = os.path.abspath(args[0])
bpy.ops.wm.read_factory_settings(use_empty=True)
roots = []
receipt = []
for kind in ('wave', 'cat'):
    before = set(bpy.context.scene.objects)
    bpy.ops.import_scene.gltf(filepath=os.path.join(output, f'raw-{kind}.glb'))
    imported = set(bpy.context.scene.objects) - before
    top = [obj for obj in imported if obj.parent is None]
    head = bpy.data.objects[kind + '_HeadShape']
    names = [kind + '_HeadShape'] + ([kind + '_WaveCrest', kind + '_CrestTip'] if kind == 'wave' else [kind + '_Ear-1', kind + '_Ear1'])
    bpy.ops.object.select_all(action='DESELECT')
    for name in names:
        bpy.data.objects[name].select_set(True)
    bpy.context.view_layer.objects.active = head
    bpy.ops.object.join()
    remesh = head.modifiers.new('Continuous head silhouette', 'REMESH')
    remesh.mode = 'VOXEL'
    remesh.voxel_size = .008
    remesh.use_smooth_shade = True
    bpy.ops.object.modifier_apply(modifier=remesh.name)
    smooth = head.modifiers.new('Soft sculpted join', 'SMOOTH')
    smooth.factor = .7
    smooth.iterations = 4
    bpy.ops.object.modifier_apply(modifier=smooth.name)
    decimate = head.modifiers.new('Preview topology', 'DECIMATE')
    decimate.ratio = .42
    decimate.use_collapse_triangulate = True
    bpy.ops.object.modifier_apply(modifier=decimate.name)
    for face in head.data.polygons:
        face.use_smooth = True
    bpy.ops.object.select_all(action='DESELECT')
    objects = [obj for root in top for obj in [root, *root.children_recursive]]
    for obj in objects:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = top[0]
    bpy.ops.export_scene.gltf(filepath=os.path.join(output, f'nalu-{kind}.glb'), export_format='GLB', use_selection=True, export_animations=True, export_extras=True, export_cameras=False, export_lights=False)
    receipt.append({'kind': kind, 'headVertices': len(head.data.vertices), 'headFaces': len(head.data.polygons), 'parts': [obj.name for obj in objects]})
    roots.append(top[0])

for root, x in zip(roots, (-.84, .84)):
    root.location.x = x
bpy.context.scene.world = bpy.data.worlds.new('Nalu studio')
bpy.context.scene.world.use_nodes = True
background = next(n for n in bpy.context.scene.world.node_tree.nodes if n.type == 'BACKGROUND')
background.inputs['Color'].default_value = (.85, .87, .90, 1)
background.inputs['Strength'].default_value = .7
for name, loc, power, size in [('Key', (-3, -4, 6), 450, 4), ('Fill', (4, -1, 4), 200, 3)]:
    data = bpy.data.lights.new(name, 'AREA')
    data.energy, data.shape, data.size = power, 'DISK', size
    obj = bpy.data.objects.new(name, data)
    bpy.context.scene.collection.objects.link(obj)
    obj.location = loc
    obj.rotation_euler = (Vector((0, 0, .9)) - obj.location).to_track_quat('-Z', 'Y').to_euler()
bpy.ops.object.camera_add(location=(2.8, -7, 2.7))
camera = bpy.context.object
camera.rotation_euler = (Vector((0, 0, .9)) - camera.location).to_track_quat('-Z', 'Y').to_euler()
camera.data.type = 'ORTHO'
camera.data.ortho_scale = 3.8
bpy.context.scene.camera = camera
bpy.context.scene.render.resolution_x = 1600
bpy.context.scene.render.resolution_y = 1100
bpy.context.scene.render.resolution_percentage = 100
bpy.ops.object.select_all(action='DESELECT')
for root in roots:
    for obj in [root, *root.children_recursive]:
        obj.select_set(True)
for screen in bpy.data.screens:
    for area in screen.areas:
        if area.type == 'VIEW_3D':
            area.spaces.active.region_3d.view_location = (0, 0, .9)
            area.spaces.active.region_3d.view_distance = 4.2
bpy.ops.wm.save_as_mainfile(filepath=os.path.join(output, 'nalu-companions.blend'))
with open(os.path.join(output, 'refine-receipt.json'), 'w') as stream:
    json.dump(receipt, stream, indent=2)
print('REFINED COMPANIONS SAVED', output)
