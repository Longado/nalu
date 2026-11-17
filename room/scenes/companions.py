"""Selected round companions: editable geometry + animation, baked into web atlases.

blender -b -P room/scenes/companions.py -- [output directory] [--preview]
Reuses the island's exact camera and holdouts. No generated concept image is pasted into the UI.
"""
import bpy, math, os, sys, json, importlib.util
import numpy as np
from mathutils import Vector, Quaternion

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location('room_island', os.path.join(HERE, 'island.py'))
island = importlib.util.module_from_spec(spec)
spec.loader.exec_module(island)
argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
PREVIEW = '--preview' in argv
NIGHT_ONLY = '--night-only' in argv
FRONT_VIEW = '--front' in argv
if FRONT_VIEW: island.CAMERA_AZIM = 0
OUT = next((a for a in argv if not a.startswith('--')), os.path.join(HERE, '..', 'web', 'companions'))
os.makedirs(OUT, exist_ok=True)
island.OUT = OUT
TILE, COLS, ROWS = 320, 9, 8
CLIPS = {'idle': {'start': 0, 'frames': 24, 'ms': 3600},
         'surprised': {'start': 24, 'frames': 16, 'ms': 800},
         'happy': {'start': 40, 'frames': 16, 'ms': 800},
         'angry': {'start': 56, 'frames': 16, 'ms': 800}}
MODELS = ['float-orb', 'shell-orb']
MODEL_HEIGHTS = {'float-orb': .41 + .35 * .82, 'shell-orb': .41 + .35 * 1.07 * .82, 'closed-orb': .41 + .35 * .82, 'rabbit-orb': .41 + .35 * .82, 'cat-orb': .41 + .35 * .82}
MODEL_OFFSETS = {model: (0, .45) for model in MODEL_HEIGHTS}
CENTERS = [(1.0, 2.50, 1.20), (3.6, 2.50, 1.10)]
R = .35
ELEV = math.radians(island.ELEV)
FRONT = Vector((0, -math.cos(ELEV), math.sin(ELEV)))
UP = Vector((0, math.sin(ELEV), math.cos(ELEV)))
RIGHT = Vector((1, 0, 0))


def character_center(model, seat):
    dx, dy = MODEL_OFFSETS.get(model, (0, 0))
    return Vector((CENTERS[seat][0] + dx, CENTERS[seat][1] + dy, MODEL_HEIGHTS[model]))


def mat(name, color, rough=.4, emit=0):
    return island.material(name, color, rough, emit, spec=.32)


def sphere(name, loc, scale, material, parent=None):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=48, ring_count=24, radius=1)
    o = bpy.context.object
    o.name = name
    o.parent = parent
    o.location = loc
    o.scale = scale
    o.data.materials.append(material)
    for p in o.data.polygons: p.use_smooth = True
    return o


def curve(name, points, radius, material, parent):
    c = bpy.data.curves.new(name, 'CURVE')
    c.dimensions = '3D'
    c.resolution_u = 16
    c.bevel_depth = radius
    c.bevel_resolution = 4
    s = c.splines.new('POLY')
    s.points.add(len(points) - 1)
    for p, co in zip(s.points, points): p.co = (*co, 1)
    o = bpy.data.objects.new(name, c)
    bpy.context.collection.objects.link(o)
    o.parent = parent
    o.data.materials.append(material)
    return o


def torus(name, center, major, minor, material, parent, rotation):
    bpy.ops.mesh.primitive_torus_add(major_radius=major, minor_radius=minor, major_segments=64, minor_segments=12)
    o = bpy.context.object
    o.name = name
    o.parent = parent
    o.location = center
    o.rotation_mode = 'QUATERNION'
    o.rotation_quaternion = rotation
    o.data.materials.append(material)
    for p in o.data.polygons: p.use_smooth = True
    return o


def face_point(x, y, radius):
    return RIGHT * x + UP * y + FRONT * math.sqrt(max(.001, radius * radius - x * x - y * y))


def faces(root, radius, colors):
    """Geometry for each expression, so eyes follow the spherical surface and lighting."""
    groups = {k: [] for k in CLIPS}
    for phase in CLIPS:
        for side in (-1, 1):
            x = side * radius * .22
            if phase in ('idle', 'surprised'):
                eye = sphere(f'{root.name}-{phase}-eye-{side}', face_point(x, radius * .10, radius),
                             (radius * .06, radius * .018, radius * (.18 if phase == 'surprised' else .15)), colors['eye'], root)
                eye.rotation_euler[0] = -ELEV
                groups[phase].append(eye)
            else:
                pts = []
                for j in range(17):
                    t = j / 16
                    ey = (math.sin(t * math.pi) * .10 if phase == 'happy' else -side * (.5 - t) * .12) * radius
                    offset = .02 if phase == 'angry' and root.name == 'ShellOrb' else .12
                    pts.append(face_point(x + (t - .5) * .18 * radius, ey + offset * radius, radius * 1.008))
                groups[phase].append(curve(f'{root.name}-{phase}-eye-{side}', pts, radius * .025, colors['eye'], root))
        if phase == 'surprised':
            mouth = sphere(root.name + '-surprised-mouth', face_point(0, -radius * .22, radius),
                           (radius * .04, radius * .016, radius * .055), colors['eye'], root)
            mouth.rotation_euler[0] = -ELEV
            groups[phase].append(mouth)
        if phase == 'angry':
            for side in (-1, 1):
                cheek = sphere(root.name + f'-cheek-{side}', face_point(side * radius * .42, -radius * .12, radius * 1.004),
                               (radius * .12, radius * .012, radius * .065), colors['cheek'], root)
                cheek.rotation_euler[0] = -ELEV
                groups[phase].append(cheek)
    return groups


def float_orb(night):
    root = bpy.data.objects.new('FloatOrb', None)
    bpy.context.collection.objects.link(root)
    cream = mat('Float ceramic', '#EEE7D8', .32)
    coral = mat('Gyroscope terracotta', '#AC5941', .38)
    olive = mat('Gyroscope olive', '#777C4A', .35)
    inside = mat('Port inner clay', '#75452E', .48)
    eye = mat('Float eyes', '#342A23', .34)
    cheek = mat('Float warm cheek', '#EB795B', .55, .1)
    body = sphere('FloatOrb-shell', (0, 0, 0), (R, R * .98, R), cream, root)
    # The side mechanism sits in a real recess, rather than a disc drawn on the shell.
    normal = Vector((-.70, -.68, .10)).normalized()
    orientation = normal.to_track_quat('Z', 'Y')
    bpy.ops.mesh.primitive_cylinder_add(vertices=64, radius=R * .38, depth=R * 1.15, location=normal * R * .95)
    cutter = bpy.context.object
    cutter.rotation_mode = 'QUATERNION'; cutter.rotation_quaternion = orientation
    bpy.context.view_layer.objects.active = body
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    mod = body.modifiers.new('Recess', 'BOOLEAN'); mod.operation = 'DIFFERENCE'; mod.object = cutter
    bpy.ops.object.modifier_apply(modifier=mod.name)
    bpy.data.objects.remove(cutter, do_unlink=True)
    bevel = body.modifiers.new('Soft recess edge', 'BEVEL'); bevel.width = R * .012; bevel.segments = 3
    torus('FloatOrb-port-rim', normal * R * .91, R * .36, R * .05, coral, root, orientation)
    inner = sphere('FloatOrb-port-bowl', normal * R * .61, (R * .34, R * .34, R * .07), inside, root)
    inner.rotation_mode = 'QUATERNION'; inner.rotation_quaternion = orientation
    core = sphere('FloatOrb-core', normal * R * .75, (R * .14,) * 3, coral, root)
    rings = []
    for j, (m, tilt) in enumerate([(cream, .65), (olive, -.72)]):
        q = orientation @ Quaternion((1, 0, 0), tilt)
        ring = torus(f'FloatOrb-gimbal-{j}', normal * R * .77, R * (.25 - j * .025), R * .04, m, root, q)
        rings.append((ring, orientation.copy(), tilt))
    hands = []
    for side in (-1, 1):
        loc = Vector((side * R * 1.31, -R * .06, -R * .24))
        o = sphere(f'FloatOrb-paddle-{side}', loc, (R * .22, R * .12, R * .10), cream, root)
        o.rotation_euler[1] = side * -.5
        hands.append((o, loc, side))
    expressions = faces(root, R * 1.006, {'eye': eye, 'cheek': cheek})
    # Physical flame drops preserve the existing angry cue without a flat overlay.
    for side in (-1, 1):
        for k, (color, size) in enumerate([('#D65B2F', 1), ('#FFD38B', .55)]):
            o = sphere(f'FloatOrb-flame-{side}-{k}', UP * R * 1.22 + RIGHT * side * R * .18 + FRONT * R * .1,
                       (R * .075 * size, R * .035 * size, R * .16 * size), mat(f'Flame {side} {k}', color, .6, .5), root)
            o.rotation_euler[1] = side * -.18
            expressions['angry'].append(o)
    return {'model': 'float-orb', 'root': root, 'hands': hands, 'rings': rings, 'expressions': expressions, 'radius': R}


def shell_cap(name, top, material, trim, root):
    cut = .15 if top else -.17
    theta_edge = math.acos(cut)
    a, b = (0.001, theta_edge) if top else (theta_edge, math.pi - .001)
    verts, faces_out = [], []
    segments, rings = 64, 24
    for j in range(rings + 1):
        theta = a + (b - a) * j / rings
        for k in range(segments):
            phi = 2 * math.pi * k / segments
            verts.append((R * math.sin(theta) * math.cos(phi), R * math.sin(theta) * math.sin(phi), R * math.cos(theta)))
    for j in range(rings):
        for k in range(segments):
            kn = (k + 1) % segments
            faces_out.append((j * segments + k, (j + 1) * segments + k, (j + 1) * segments + kn, j * segments + kn))
    mesh = bpy.data.meshes.new(name); mesh.from_pydata(verts, [], faces_out); mesh.update()
    o = bpy.data.objects.new(name, mesh); bpy.context.collection.objects.link(o); o.parent = root
    o.data.materials.append(material); o.data.materials.append(trim)
    for p in o.data.polygons: p.use_smooth = True
    solid = o.modifiers.new('Shell thickness', 'SOLIDIFY'); solid.thickness = R * .055; solid.offset = -1; solid.material_offset = 1; solid.material_offset_rim = 1
    bevel = o.modifiers.new('Polished lip', 'BEVEL'); bevel.width = R * .018; bevel.segments = 3
    o.rotation_euler = (-ELEV, math.radians(-10), 0)
    return o


def shell_orb(night):
    root = bpy.data.objects.new('ShellOrb', None); bpy.context.collection.objects.link(root)
    shell = mat('Shell graphite', '#3B3A39', .44)
    trim = mat('Shell inner rim', '#E7D2AE', .36)
    core_mat = mat('Shell luminous core', '#E9AB45', .5, .3 if night else .18)
    eye = mat('Shell eyes', '#291D12', .35)
    cheek = mat('Shell warm cheek', '#DD6340', .5, .25)
    core = sphere('ShellOrb-core', (0, 0, 0), (R * .83,) * 3, core_mat, root)
    lower = shell_cap('ShellOrb-lower', False, shell, trim, root)
    lid = shell_cap('ShellOrb-lid', True, shell, trim, root)
    base = sphere('ShellOrb-rocker', (0, 0, -R * .95), (R * .50, R * .46, R * .12), shell, root)
    trim_base = sphere('ShellOrb-rocker-rim', (0, -.01, -R), (R * .44, R * .40, R * .07), trim, root)
    hands = []
    for side in (-1, 1):
        loc = Vector((side * R * .92, -R * .18, -R * .42))
        o = sphere(f'ShellOrb-fin-{side}', loc, (R * .07, R * .26, R * .18), trim, root)
        o.rotation_euler[1] = side * -.35
        hands.append((o, loc, side))
    expressions = faces(root, R * .837, {'eye': eye, 'cheek': cheek})
    smoke = []
    for j in range(3):
        loc = Vector((R * (1.05 + j * .07), -.02, R * (.85 + j * .12)))
        o = sphere(f'ShellOrb-steam-{j}', loc, (R * (.08 + j * .018),) * 3, trim, root)
        smoke.append((o, loc, o.scale.copy()))
        expressions['angry'].append(o)
    return {'model': 'shell-orb', 'root': root, 'hands': hands, 'lid': lid, 'core_mat': core_mat, 'smoke': smoke, 'expressions': expressions, 'radius': R}


def closed_orb(night, model='closed-orb'):
    """Closed, unbroken body from the approved 2026-11-10 concept; clothing is removable."""
    prefix = {'closed-orb': 'ClosedOrb', 'rabbit-orb': 'RabbitOrb', 'cat-orb': 'CatOrb'}[model]
    label = prefix[:-3]
    root = bpy.data.objects.new(prefix, None)
    bpy.context.collection.objects.link(root)
    cream = mat(f'{label} ceramic', '#EEE7D8', .72)
    eye = mat(f'{label} eyes', '#342A23', .7)
    cheek = mat(f'{label} warm cheek', '#DC8D73', .8)
    wool = mat(f'{label} winter wool', '#C68065', .9)
    navy = mat(f'{label} cape cloth', '#39465C', .9)
    sphere(f'{prefix}-body', (0, 0, 0), (R, R, R), cream, root)
    hands, feet = [], []
    for side in (-1, 1):
        loc = Vector((side * R * 1.02, -R * .20, -R * .35))
        hand = sphere(f'{prefix}-hand-{side}', loc, (R * .22, R * .18, R * .23), cream, root)
        hands.append((hand, loc, side))
        foot = sphere(f'{prefix}-foot-{side}', (side * R * .38, -.025, -R * .98), (R * .29, R * .34, R * .16), cream, root)
        feet.append((foot, side))
    expressions = faces(root, R * 1.007, {'eye': eye, 'cheek': cheek})
    for phase in ('idle', 'surprised'):
        for obj in expressions[phase]:
            if '-eye-' in obj.name:
                obj.scale.x *= 1.15
                obj.scale.z = R * (.115 if phase == 'idle' else .15)
    for phase in ('idle', 'happy', 'angry'):
        pts = []
        for j in range(21):
            t = j / 20
            y = (-.17 - .065 * math.sin(t * math.pi)) if phase != 'angry' else (-.24 + .035 * math.sin(t * math.pi))
            pts.append(face_point((t - .5) * R * .30, y * R, R * 1.01))
        expressions[phase].append(curve(f'{prefix}-{phase}-mouth', pts, R * .024, eye, root))
        for k, point in enumerate((pts[0], pts[-1])):
            expressions[phase].append(sphere(f'{prefix}-{phase}-mouth-tip-{k}', point, (R*.024,)*3, eye, root))

    ears, tail = [], None
    inner = mat(f'{label} ear blush', '#DDA792', .85)
    if model in ('rabbit-orb', 'cat-orb'):
        for side in (-1, 1):
            pivot = bpy.data.objects.new(f'{prefix}-ear-pivot-{side}', None)
            bpy.context.collection.objects.link(pivot); pivot.parent = root
            pivot.location = (side * R * .55, 0, R * .77)
            pivot.rotation_euler[1] = side * .17
            pivot['room_ear_side'] = side; ears.append((pivot, side))
            if model == 'rabbit-orb':
                sphere(f'{prefix}-ear-outer-{side}', (0, 0, R * .48), (R * .20, R * .16, R * .64), cream, pivot)
                sphere(f'{prefix}-ear-inner-{side}', (0, -R * .145, R * .49), (R * .10, R * .025, R * .46), inner, pivot)
            else:
                for part, width, depth, height, y, material in [('outer', .10, .045, .21, 0, cream), ('inner', .055, .009, .12, -.05, inner)]:
                    verts = [(-width, -depth, 0), (width, -depth, 0), (0, -depth, height), (-width, depth, 0), (width, depth, 0), (0, depth, height)]
                    mesh = bpy.data.meshes.new(f'{prefix}-ear-{part}-{side}')
                    mesh.from_pydata(verts, [], [(0,2,1),(3,4,5),(0,1,4,3),(1,2,5,4),(2,0,3,5)]);mesh.update()
                    obj = bpy.data.objects.new(mesh.name, mesh);bpy.context.collection.objects.link(obj);obj.parent = pivot;obj.location = (0,y,.025 if part=='inner' else 0)
                    obj.data.materials.append(material)
                    bevel = obj.modifiers.new('Soft ear edges','BEVEL');bevel.width=.018 if part=='outer' else .008;bevel.segments=3
                    for face in mesh.polygons:face.use_smooth=True
        if model == 'rabbit-orb':
            tail = sphere(f'{prefix}-tail', (0,R*1.02,-R*.15), (R*.26,)*3, cream, root)
        else:
            tail = bpy.data.objects.new(f'{prefix}-tail-pivot', None);bpy.context.collection.objects.link(tail);tail.parent=root;tail.location=(R*.78,R*.35,-R*.30)
            points=[(0,0,0),(.13,.08,0),(.25,.06,.08),(.28,0,.20),(.23,-.05,.26),(.15,-.05,.24)]
            data=bpy.data.curves.new(f'{prefix}-tail','CURVE');data.dimensions='3D';data.resolution_u=16;data.bevel_depth=R*.10;data.bevel_resolution=4;data.use_fill_caps=True
            spline=data.splines.new('BEZIER');spline.bezier_points.add(len(points)-1)
            for point,position in zip(spline.bezier_points,points):point.co=position;point.handle_left_type='AUTO';point.handle_right_type='AUTO'
            obj=bpy.data.objects.new(data.name,data);bpy.context.collection.objects.link(obj);obj.parent=tail;obj.data.materials.append(cream)
            sphere(f'{prefix}-tail-tip',points[-1],(R*.10,)*3,cream,tail)
        for obj in [tail, *tail.children_recursive]:obj['room_standing_only']=True

    def cap(name, bottom, material):
        # Spherical crown follows the body without a hollow cut into it.
        verts, quads = [], []
        rings, segments, radius = 16, 48, R * 1.055
        edge = math.acos(bottom / radius)
        for j in range(rings + 1):
            theta = .001 + (edge - .001) * j / rings
            for k in range(segments):
                a = k * math.tau / segments
                verts.append((radius * math.sin(theta) * math.cos(a), radius * math.sin(theta) * math.sin(a), bottom + (radius * math.cos(theta) - bottom) * 1.5 + .015))
        for j in range(rings):
            for k in range(segments):
                n = (k + 1) % segments
                quads.append((j*segments+k, (j+1)*segments+k, (j+1)*segments+n, j*segments+n))
        mesh = bpy.data.meshes.new(name); mesh.from_pydata(verts, [], quads); mesh.update()
        obj = bpy.data.objects.new(name, mesh); bpy.context.collection.objects.link(obj); obj.parent = root
        obj.data.materials.append(material)
        for poly in mesh.polygons: poly.use_smooth = True
        return math.sqrt(radius * radius - bottom * bottom)

    start = set(root.children_recursive)
    brim_radius = cap(f'{prefix}-winter-cap', R * .61, wool)
    torus(f'{prefix}-winter-brim', (0, 0, R * .61 + .015), brim_radius, R * .065, wool, root, Quaternion())
    sphere(f'{prefix}-winter-pom', (0, 0, R * 1.46), (R * .16,) * 3, wool, root)
    tilt = Quaternion((1,0,0), -.25)
    for obj in set(root.children_recursive) - start:
        obj.location = tilt @ obj.location
        obj.rotation_mode = 'QUATERNION'; obj.rotation_quaternion = tilt @ obj.rotation_quaternion
    torus(f'{prefix}-scarf-wrap', (0, 0, -R * .32), R * .96, R * .085, wool, root, Quaternion())
    scarf_tail = island.box((R*.33,R*.12,R*.58), (R*.35,-R*1.01,-R*.58), wool, R*.045, smooth=True)
    scarf_tail.name=f'{prefix}-scarf-tail';scarf_tail.parent=root;scarf_tail.rotation_euler[1]=-.08
    for i in range(3):
        fringe = island.box((R*.07,R*.10,R*.12), (R*(.24+i*.11),-R*1.01,-R*.91), wool, R*.025, smooth=True)
        fringe.name=f'{prefix}-scarf-fringe-{i}';fringe.parent=root
    for obj in set(root.children_recursive) - start: obj['room_outfit'] = 'winter'

    start = set(root.children_recursive)
    brim_radius = cap(f'{prefix}-bucket-crown', R * .64, navy)
    brim = torus(f'{prefix}-bucket-brim', (0, 0, R * .64), brim_radius + R * .045, R * .13, navy, root, Quaternion())
    brim.scale.z = .32
    tilt = Quaternion((1,0,0), -.20)
    for obj in set(root.children_recursive) - start:
        obj.location = tilt @ obj.location
        obj.rotation_mode='QUATERNION';obj.rotation_quaternion=tilt @ obj.rotation_quaternion
    verts, quads = [], []
    for row in range(9):
        t = row / 8
        for k in range(64):
            a = k * math.tau / 64
            top = R * (.15 + .12 * math.sin(a))
            z = top * (1-t) + R * (-.74 + .035 * math.cos(a*3)) * t
            radius = math.sqrt(R*R-z*z) + R * (.045 + .08*t)
            verts.append((radius*math.cos(a), radius*math.sin(a), z))
    for row in range(8):
        for k in range(64): quads.append((row*64+k, (row+1)*64+k, (row+1)*64+(k+1)%64, row*64+(k+1)%64))
    mesh = bpy.data.meshes.new(f'{prefix}-cape'); mesh.from_pydata(verts, [], quads); mesh.update()
    cape = bpy.data.objects.new(f'{prefix}-cape', mesh); bpy.context.collection.objects.link(cape); cape.parent = root; cape.data.materials.append(navy)
    for poly in mesh.polygons: poly.use_smooth = True
    sphere(f'{prefix}-cape-button', (0, -R * 1.065, -R * .03), (R * .085, R * .035, R * .085), mat(f'{label} ivory button','#EEE4CE',.7), root)
    for obj in set(root.children_recursive) - start: obj['room_outfit'] = 'cape'
    for obj in root.children_recursive:
        outfit = obj.get('room_outfit')
        if not outfit: continue
        head = '-winter-' in obj.name or '-bucket-' in obj.name
        obj['room_wear_slot'] = 'headwear' if head else 'neckwear'
        obj['room_wear_item'] = ('knit' if outfit == 'winter' else 'bucket') if head else ('scarf' if outfit == 'winter' else 'cape')
        # A small hat sits between the ears, instead of hiding or intersecting them.
        if head and model != 'closed-orb':
            obj.scale *= .36; obj.location *= .36; obj.location.z += R * .81
    wear_extras(root, prefix, label, model)
    return {'model': model, 'root': root, 'hands': hands, 'feet': feet, 'expressions': expressions, 'radius': R, 'ears': ears, 'tail': tail}


def wear_extras(root, prefix, label, model):
    """Second wardrobe batch (2026-11-15): beret, flower crown, headphones, bow tie, bandana, two glasses.
    Each piece is tagged with its slot and item directly; the runtime shows the one the owner picked."""
    def tag(objects, slot, item):
        # One light mesh per item: the web model carries every item for three characters,
        # so dozens of 48x24 spheres per piece would add megabytes to each scene file.
        for obj in objects:
            if obj.type == 'CURVE':
                bpy.ops.object.select_all(action='DESELECT'); obj.select_set(True); bpy.context.view_layer.objects.active = obj
                bpy.ops.object.convert(target='MESH')
        meshes = [obj for obj in objects if obj.type == 'MESH']
        for obj in meshes:
            bpy.context.view_layer.objects.active = obj
            for modifier in list(obj.modifiers): bpy.ops.object.modifier_apply(modifier=modifier.name)
            if len(obj.data.polygons) > 400:
                dec = obj.modifiers.new('Lighter', 'DECIMATE'); dec.ratio = .25; bpy.ops.object.modifier_apply(modifier=dec.name)
        bpy.ops.object.select_all(action='DESELECT')
        for obj in meshes: obj.select_set(True)
        bpy.context.view_layer.objects.active = meshes[0]
        bpy.ops.object.join()
        joined = meshes[0]; joined.name = f'{prefix}-{slot}-{item}'
        joined['room_wear_slot'] = slot; joined['room_wear_item'] = item
    def grab(build):
        before = set(root.children_recursive); build(); return list(set(root.children_recursive) - before)
    def tilt(objects, angle):
        q = Quaternion((1, 0, 0), angle)
        for obj in objects:
            obj.location = q @ obj.location
            obj.rotation_mode = 'QUATERNION'; obj.rotation_quaternion = q @ obj.rotation_quaternion
    facing = Vector((0, 0, 1)).rotation_difference(FRONT)
    eared = model != 'closed-orb'

    def beret():
        cloth = mat(f'{label} beret felt', '#9E4237', .9)
        top = sphere(f'{prefix}-beret-top', (R * .08, 0, R * .9), (R * .8, R * .76, R * .25), cloth, root)
        sphere(f'{prefix}-beret-band', (0, 0, R * .8), (R * .74, R * .72, R * .1), cloth, root)
        sphere(f'{prefix}-beret-stem', (R * .08, 0, R * 1.15), (R * .05, R * .05, R * .07), cloth, root)
    items = grab(beret); tilt(items, -.25)
    for obj in items:
        if eared: obj.scale *= .6; obj.location *= .6; obj.location.z += R * .55
    tag(items, 'headwear', 'beret')

    def crown():
        leaf = mat(f'{label} crown leaves', '#6F8F5A', .85)
        petals = [mat(f'{label} crown pink', '#E9A9A0', .8), mat(f'{label} crown cream', '#F2E7C9', .8)]
        heart = mat(f'{label} crown heart', '#E2B54E', .7)
        z = R * .6; ring = math.sqrt(R * R - z * z) + R * .03
        torus(f'{prefix}-crown-vine', (0, 0, z), ring, R * .05, leaf, root, Quaternion())
        for k in range(9):
            a = -math.pi / 2 + (k - 4) * .38
            center = Vector((math.cos(a) * ring, math.sin(a) * ring, z + R * .03))
            out = Vector((math.cos(a), math.sin(a), .55)).normalized(); turn = Vector((0, 0, 1)).rotation_difference(out)
            if k % 2:
                for j in range(2): sphere(f'{prefix}-crown-leaf-{k}-{j}', center + turn @ Vector(((j - .5) * R * .14, 0, 0)), (R * .09, R * .04, R * .025), leaf, root)
                continue
            for j in range(5):
                b = j / 5 * math.tau
                petal = sphere(f'{prefix}-crown-petal-{k}-{j}', center + turn @ Vector((math.cos(b) * R * .07, math.sin(b) * R * .07, 0)), (R * .065, R * .065, R * .025), petals[(k // 2) % 2], root)
                petal.rotation_mode = 'QUATERNION'; petal.rotation_quaternion = turn
            sphere(f'{prefix}-crown-heart-{k}', center + turn @ Vector((0, 0, R * .02)), (R * .04,) * 3, heart, root)
    items = grab(crown); tilt(items, -.18); tag(items, 'headwear', 'crown')

    def phones():
        shell = mat(f'{label} headphone shell', '#3E3C3A', .45)
        pad = mat(f'{label} headphone pad', '#D9B36A', .85)
        arc = [(math.cos(t) * R * 1.12, 0, math.sin(t) * R * 1.12) for t in [i / 24 * math.pi * .78 + math.pi * .11 for i in range(25)]]
        curve(f'{prefix}-phones-band', arc, R * .05, shell, root)
        for side in (-1, 1):
            cup = sphere(f'{prefix}-phones-cup-{side}', (side * R * 1.04, 0, R * .3), (R * .12, R * .27, R * .27), shell, root)
            sphere(f'{prefix}-phones-pad-{side}', (side * R * .96, 0, R * .3), (R * .07, R * .23, R * .23), pad, root)
    items = grab(phones); tilt(items, .42); tag(items, 'headwear', 'phones')

    def bow():
        red = mat(f'{label} bow tie', '#B5473A', .75)
        for side in (-1, 1):
            wing = sphere(f'{prefix}-bow-wing-{side}', face_point(side * R * .17, -R * .52, R * 1.04), (R * .17, R * .12, R * .05), red, root)
            wing.rotation_mode = 'QUATERNION'; wing.rotation_quaternion = facing @ Quaternion((0, 0, 1), side * .12)
        knot = sphere(f'{prefix}-bow-knot', face_point(0, -R * .52, R * 1.06), (R * .07, R * .07, R * .05), red, root)
        knot.rotation_mode = 'QUATERNION'; knot.rotation_quaternion = facing
    items = grab(bow); tag(items, 'neckwear', 'bow')

    def bandana():
        cloth = mat(f'{label} bandana', '#557A95', .9)
        dots = mat(f'{label} bandana dots', '#EEE4CE', .9)
        torus(f'{prefix}-bandana-wrap', (0, 0, -R * .3), R * .96, R * .06, cloth, root, Quaternion())
        # Triangle of cloth draped over the front of the body: a grid laid on the sphere, not a flat chord.
        rows, cols, verts, quads = 10, 10, [], []
        for i in range(rows + 1):
            t = i / rows
            for j in range(cols + 1):
                verts.append(face_point((j / cols - .5) * R * 1.0 * (1 - t), R * (-.34 - .5 * t), R * 1.03))
        for i in range(rows):
            for j in range(cols): quads.append((i * (cols + 1) + j, i * (cols + 1) + j + 1, (i + 1) * (cols + 1) + j + 1, (i + 1) * (cols + 1) + j))
        mesh = bpy.data.meshes.new(f'{prefix}-bandana-front'); mesh.from_pydata(verts, [], quads); mesh.update()
        front = bpy.data.objects.new(mesh.name, mesh); bpy.context.collection.objects.link(front); front.parent = root; front.data.materials.append(cloth)
        for poly in mesh.polygons: poly.use_smooth = True
        solid = front.modifiers.new('Cloth thickness', 'SOLIDIFY'); solid.thickness = R * .035; solid.offset = 0
        for x, y in [(-.25, -.42), (.25, -.42), (0, -.6), (-.1, -.5), (.12, -.52), (0, -.4)]:
            d = sphere(f'{prefix}-bandana-dot-{x}-{y}', face_point(R * x, R * y, R * 1.05), (R * .03, R * .03, R * .008), dots, root)
            d.rotation_mode = 'QUATERNION'; d.rotation_quaternion = facing
    items = grab(bandana); tag(items, 'neckwear', 'bandana')

    def glasses(item, lens):
        frame = mat(f'{label} {item} frame', '#3A2F28' if item == 'round' else '#2E2B2A', .4)
        for side in (-1, 1):
            center = face_point(side * R * .22, R * .1, R * 1.07)
            torus(f'{prefix}-{item}-rim-{side}', center, R * .16, R * .022, frame, root, facing)
            if lens:
                glass = sphere(f'{prefix}-{item}-lens-{side}', center, (R * .155, R * .155, R * .015), lens, root)
                glass.rotation_mode = 'QUATERNION'; glass.rotation_quaternion = facing
            arm = [face_point(side * R * (.38 + .22 * t), R * (.1 + .03 * t), R * (1.07 - .055 * t)) for t in (0, .5, 1)]
            curve(f'{prefix}-{item}-arm-{side}', arm, R * .016, frame, root)
        bridge = [face_point(x * R, R * (.12 + .03 * math.sin((x + .07) / .14 * math.pi)), R * 1.08) for x in (-.07, -.035, 0, .035, .07)]
        curve(f'{prefix}-{item}-bridge', bridge, R * .018, frame, root)
    items = grab(lambda: glasses('round', None)); tag(items, 'eyewear', 'round')
    items = grab(lambda: glasses('shades', mat(f'{label} shade lens', '#2B3238', .15))); tag(items, 'eyewear', 'shades')


def rabbit_orb(night):
    return closed_orb(night, 'rabbit-orb')


def cat_orb(night):
    return closed_orb(night, 'cat-orb')


def pose(character, index, phase, t):
    root, radius = character['root'], character['radius']
    model = character['model']
    bob = 0 if phase == 'idle' else .018 * radius * math.sin(t * math.pi) * (1-t)
    root.location = character_center(model, index) + Vector((0, 0, bob))
    # Every model uses the same chair space, with its own cushion-contact height.
    root.scale = (.82, .64, .82)
    root.rotation_euler = (0, 0, 0)
    if model in ('closed-orb', 'rabbit-orb', 'cat-orb'):
        for foot, side in character['feet']: foot.location = (side * .075, -.34, -R * .98)
    hand_height = {'float-orb': .085, 'shell-orb': .08, 'closed-orb': .12, 'rabbit-orb': .12, 'cat-orb': .12}[model]
    for o, loc, side in character['hands']:
        base = Vector((loc.x, -.44, hand_height))
        if phase == 'idle':
            wave = math.sin(t * 2 * math.pi + side)
            lift = .03 * (1 + wave)
        else:
            lift = .18 * math.sin(t * math.pi)
        o.location = base + UP * radius * lift
        o.rotation_euler[1] = side * (-.4 + (.16 if phase == 'idle' else .7) * math.sin(t * math.pi * 2))
    for key, objects in character['expressions'].items():
        for o in objects: o.hide_render = key != phase
    for obj in descendants(root):
        if obj.get('room_standing_only'): obj.hide_render = True
    if phase == 'idle':
        # A short blink within the idle loop; geometry, not a second painted face.
        blink = .10 if .66 < t < .77 else 1
        for o in character['expressions']['idle']:
            if '-eye-' in o.name: o.scale.z = radius * (.15 * .837 if model == 'shell-orb' else .115 if model in ('closed-orb', 'rabbit-orb', 'cat-orb') else .15) * blink
    if model == 'float-orb':
        for j, (o, orientation, tilt) in enumerate(character['rings']):
            turn = t * math.pi * 2 if phase == 'idle' else math.sin(t * math.pi) * .9
            o.rotation_quaternion = orientation @ Quaternion((0, 0, 1), turn * (-1 if j else 1)) @ Quaternion((1, 0, 0), tilt)
    elif model == 'shell-orb':
        lid = character['lid']
        opening = {'idle': .13 + .025 * math.sin(t * math.pi * 2), 'surprised': .24 + .12 * math.sin(t * math.pi),
                   'happy': .18 + .04 * math.sin(t * math.pi * 2), 'angry': -.04}[phase]
        lid.location = UP * radius * opening
        lid.rotation_euler = (-ELEV, math.radians(-10), math.radians((7 * math.sin(t * math.pi)) if phase == 'surprised' else 0))
        pb = character['core_mat'].node_tree.nodes['Principled BSDF']
        col = '#D7653E' if phase == 'angry' else '#E9AB45'
        pb.inputs['Base Color'].default_value = island.lin(col)
        pb.inputs['Emission Color'].default_value = island.lin(col)
        for o, loc, scale in character['smoke']:
            o.location = loc + UP * radius * t * .25
            o.scale = scale * (1 - .4 * t)


def descendants(root):
    return [root, *root.children_recursive]


def bake(characters):
    scene = bpy.context.scene
    scene.render.fps = 20
    for key, clip in CLIPS.items():
        scene.timeline_markers.new(key, frame=clip['start'] + 1)
        for f in range(clip['frames']):
            frame = clip['start'] + f + 1
            for i, character in enumerate(characters):
                pose(character, i, key, f / (clip['frames'] - 1))
                for o in descendants(character['root']):
                    for data_path in ('location', 'rotation_quaternion' if o.rotation_mode == 'QUATERNION' else 'rotation_euler', 'scale', 'hide_render'):
                        o.keyframe_insert(data_path, frame=frame)
                if i == 1:
                    pb = character['core_mat'].node_tree.nodes['Principled BSDF']
                    for field in ('Base Color', 'Emission Color'): pb.inputs[field].keyframe_insert('default_value', frame=frame)
    scene.frame_start = 1; scene.frame_end = COLS * ROWS
    scene.frame_set(1)


def render_all():
    layout = None
    for mode in (['night'] if NIGHT_ONLY else ['day', 'night'] if FRONT_VIEW else ['day'] if PREVIEW else ['day', 'night']):
        night = mode == 'night'
        lamps = island.build(island.night_pal(island.PAL) if night else island.PAL, night)
        camera = island.camera_and_light(night, lamps)
        if night:
            # These companions sit above the desks, closer to the decorative lamps than the old heads.
            for light in bpy.context.scene.objects:
                if light.type == 'LIGHT' and light.data.type == 'POINT': light.data.energy *= .08
        sc = bpy.context.scene
        # Cycles avoids EEVEE's coarse alpha tiles at holdout edges in cropped sprite renders.
        sc.render.engine = 'CYCLES'
        sc.view_settings.view_transform = 'Standard'
        sc.cycles.samples = 8 if '--quick' in argv else 32
        sc.render.use_persistent_data = True
        sc.cycles.use_denoising = True
        preferences = bpy.context.preferences.addons['cycles'].preferences
        preferences.compute_device_type = 'METAL'
        preferences.get_devices()
        for device in preferences.devices: device.use = device.type == 'METAL'
        sc.cycles.device = 'GPU' if any(d.type == 'METAL' for d in preferences.devices) else 'CPU'
        background = [o for o in sc.objects if o.type == 'MESH']
        characters = [float_orb(night), shell_orb(night)]
        bake(characters)
        bpy.context.view_layer.update()
        seats = []
        for i, model in enumerate(MODELS):
            cx, cy = island.px(camera, character_center(model, i))
            left, top = round(cx - TILE / 2), round(cy - TILE / 2)
            seats.append({'model': MODELS[i], 'box': [left, top, TILE, TILE], 'head': [cx, cy - 116], 'face': [cx, cy],
                          'hit': [cx - 112, cy - 100, 224, 220]})
        layout = layout or {'size': [sc.render.resolution_x, sc.render.resolution_y], 'tile': TILE, 'columns': COLS, 'rows': ROWS, 'clips': CLIPS, 'seats': seats}
        layout['models'] = {}
        for model in MODELS:
            projected=[]
            for i in range(2):
                cx,cy=island.px(camera,character_center(model,i))
                projected.append({'model':model, 'box':[round(cx-TILE/2),round(cy-TILE/2),TILE,TILE], 'head':[cx,cy-108], 'face':[cx,cy], 'hit':[cx-80,cy-90,160,180]})
            layout['models'][model]={'seats':projected}
        if mode == 'day' and not FRONT_VIEW and '--no-master' not in argv:
            model_dir = OUT if PREVIEW else os.path.join(HERE, 'models')
            os.makedirs(model_dir, exist_ok=True)
            bpy.ops.wm.save_as_mainfile(filepath=os.path.abspath(os.path.join(model_dir, 'companions-v1.blend')))
        for o in background: o.is_holdout = True
        sc.render.use_border = True; sc.render.use_crop_to_border = True
        for i, character in enumerate(characters):
            left, top, width, height = seats[i]['box']
            sc.render.border_min_x = left / sc.render.resolution_x
            sc.render.border_max_x = (left + width) / sc.render.resolution_x
            sc.render.border_min_y = 1 - (top + height) / sc.render.resolution_y
            sc.render.border_max_y = 1 - top / sc.render.resolution_y
            frame_numbers = [CLIPS[k]['start'] + CLIPS[k]['frames'] for k in CLIPS] if PREVIEW else range(1, COLS * ROWS + 1)
            atlas = None
            for frame in frame_numbers:
                sc.frame_set(frame)
                # Other character's keyframes must not turn it back on between renders.
                for o in descendants(characters[1 - i]['root']): o.hide_render = True
                A = island.render_pixels()
                h, w = A.shape[:2]
                if PREVIEW:
                    island.save_webp(A, w, h, os.path.join(OUT, f'{mode}-{i}-{frame}.webp'), 94)
                else:
                    if atlas is None: atlas = np.zeros((ROWS * h, COLS * w, 4), dtype=np.float32)
                    x, y = (frame - 1) % COLS, ROWS - 1 - (frame - 1) // COLS
                    atlas[y * h:(y + 1) * h, x * w:(x + 1) * w] = A
                print(f'COMPANION {mode} {i} frame {frame} ({w}x{h})', flush=True)
            if atlas is not None: island.save_webp(atlas, atlas.shape[1], atlas.shape[0], os.path.join(OUT, f'{mode}-{i}.webp'), 88)
    with open(os.path.join(OUT, 'layout.js'), 'w') as f:
        f.write('// Generated by room/scenes/companions.py.\nexport default ' + json.dumps(layout) + ';\n')
    print('COMPANIONS DONE', os.path.abspath(OUT), flush=True)


if __name__ == '__main__':
    render_all()
