# 两人房间的正式场景：手作庭院、自然石岸；圆球角色仍由 companions.py 提供。
# 用法：blender -b -P room/scenes/island.py -- <Furniture Kit 的 glb 目录> [输出目录，默认 room/web/island] [宽度像素，默认 2000]
# 这个场景全是自建的块面，用不上 Kenney 的模型；第一个参数只为跟 scripts/office/render.py 的调用方式一致。
# 产出（背景透明，网页自己铺底色）：
#   bg-day.webp / bg-night.webp：整座岛，浅色深色两张，相机一样，不含 Agent 身子；
#   body-<day|night>-<0|1>.webp：两个座位上的 Agent 身子，桌子挡住的部分已抠掉，裁到身子的外框；
#   grow-<件>-<day|night>.webp：岛上慢慢长出来的东西，每件只留它改变了的像素（连影子、夜里的光），网页解锁了才叠上；
#   layout.js：任务板、书、书架、信箱、两个座位和长出来的东西在 bg 图里的像素位置，网页按它叠实时内容。
# 眼睛不建模，网页按神态叠上去。
import bpy, sys, os, json, math, mathutils
import numpy as np
from bpy_extras.object_utils import world_to_camera_view

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'web', 'island')
RES_X = 2000

AZIM, ELEV = -26.0, 26.0          # 同 render.py：相机在右前方，偏 26°，俯角 26°
CAMERA_AZIM = AZIM                # Alternate views change the camera, not object orientations.
BODY_R = 0.27                     # Agent 身子半径（这个场景比办公室放大了），网页按它算眼睛多大
RW, RD, H, T = 4.6, 3.4, 1.75, 0.22   # 屋子：宽、进深、墙高、墙厚
SEATS = [(1.0, 3.02, 0.78, 'claude'), (3.6, 3.02, 0.78, 'codex')]   # 身子中心（x, y, z）和形状；桌子在 y=2.4，椅子在桌后
BODY_COLOR = {'day': {'claude': '#D97757', 'codex': '#1F1F1D'}, 'night': {'claude': '#D97757', 'codex': '#ECEBE6'}}   # 跟 style.css 的 --av-* 一致
LABELS = [(1.15, 1.8), (3.3, 1.8)]   # 名牌落在各自桌前的地板上，避开左边的盆栽和右边的信箱徽标
TABLE = (2.3, 1.2)                # 圆形共用桌中心
BOOK_Z = 0.54                     # 桌面高度
BOARD = (2.3, 1.14)               # 事项板中心的 x 和高度
MAILBOX = (5.1, -0.45)

PAL = {'wall': '#F1E7D3', 'wall2': '#E9DDC5', 'cap': '#D18B66', 'floor': '#E2D7BD', 'plank': '#A8855B', 'wood': '#BE9768',
       'woodD': '#8E704D', 'grass': '#A8B879', 'soil': '#B8A17A', 'soil2': '#A28D6D', 'soil3': '#85765D',
       'terra': '#D18B66', 'cream': '#F6EEDD', 'olive': '#94A465', 'olive2': '#7F9257', 'olive3': '#B2BD7C', 'mustard': '#D7B16B',
       'dark': '#364841', 'rug': '#A5B48F', 'stone': '#C9BDA5', 'cloud': '#FBF7EE', 'rock': '#ADA68D', 'coral': '#D98A6E',
       'worn': '#B4BB8B', 'sand': '#E8D9B9', 'water': '#C3DAD4', 'foam': '#EDF1E2'}


# ---------------------------------------------------------------- 基础工具（照 concepts.py）
def lin(h):
    h = h.lstrip('#')
    return tuple((int(h[i:i + 2], 16) / 255) ** 2.2 for i in (0, 2, 4)) + (1,)


def surface_normal(kind):
    name = 'nalu-' + kind + '-normal'
    existing = bpy.data.images.get(name)
    if existing: return existing
    n = 192
    y, x = np.mgrid[0:1:complex(n), 0:1:complex(n)]
    h = (.6 * np.sin(x * 48 * math.pi + 2 * np.sin(y * 4 * math.pi)) + .12 * np.sin(x * 93 + y * 29)) if kind == 'wood' else (.20 * np.sin(x * 119 + np.sin(y * 83)) + .15 * np.sin(y * 157 + x * 53) + .12 * np.sin(x * 263 + y * 229))
    dy, dx = np.gradient(h)
    normals = np.stack((-dx * 2, -dy * 2, np.ones_like(h)), axis=-1)
    normals /= np.linalg.norm(normals, axis=-1, keepdims=True)
    pixels = np.concatenate((normals * .5 + .5, np.ones((n, n, 1))), axis=-1).astype(np.float32)
    image = bpy.data.images.new(name, n, n, alpha=True)
    image.colorspace_settings.name = 'Non-Color'
    image.pixels.foreach_set(pixels.ravel()); image.pack()
    return image


def material(name, hexcol, rough=1.0, emit=0.0, spec=0.0):
    m = bpy.data.materials.new(name); m.use_nodes = True
    pb = m.node_tree.nodes['Principled BSDF']
    pb.inputs['Base Color'].default_value = lin(hexcol); pb.inputs['Roughness'].default_value = rough
    pb.inputs['Specular IOR Level'].default_value = spec
    if name in ('wood', 'woodD', 'plank', 'wall', 'wall2', 'cap', 'terra', 'stone', 'floor', 'rock'):
        tex = m.node_tree.nodes.new('ShaderNodeTexImage'); tex.image = surface_normal('wood' if name in ('wood', 'woodD', 'plank') else 'clay')
        normal = m.node_tree.nodes.new('ShaderNodeNormalMap'); normal.inputs['Strength'].default_value = .10 if name in ('wood', 'woodD', 'plank') else .15
        m.node_tree.links.new(tex.outputs['Color'], normal.inputs['Color']); m.node_tree.links.new(normal.outputs['Normal'], pb.inputs['Normal'])
    if emit:
        pb.inputs['Emission Color'].default_value = lin(hexcol); pb.inputs['Emission Strength'].default_value = emit
    return m


def box(size, loc, mat, bevel=0.01, seg=3, smooth=False):
    bpy.ops.mesh.primitive_cube_add(size=1, location=(0, 0, 0))
    o = bpy.context.active_object; o.scale = size
    bpy.ops.object.transform_apply(scale=True)
    o.location = loc   # 先在原点烘焙缩放再挪位置
    if bevel:
        b = o.modifiers.new('bv', 'BEVEL'); b.width = min(bevel, 0.48 * min(size)); b.segments = seg
        if smooth:
            b.harden_normals = True
    if smooth:
        bpy.ops.object.shade_smooth()
    o.data.materials.append(mat)
    return o


def cbox(M, size, loc, mat, bevel=0.06):
    return box(size, loc, M[mat], bevel, seg=4, smooth=True)


def cyl(r, h, loc, mat, bevel=0.0, verts=40, roty=0.0):
    bpy.ops.mesh.primitive_cylinder_add(radius=r, depth=h, vertices=verts, location=loc)
    o = bpy.context.active_object
    o.rotation_euler = (0, math.radians(roty), 0)
    if bevel:
        b = o.modifiers.new('bv', 'BEVEL'); b.width = min(bevel, 0.48 * min(r, h / 2)); b.segments = 4; b.harden_normals = True
    bpy.ops.object.shade_smooth()
    o.data.materials.append(mat)
    return o


def ball(r, loc, mat, scale=(1, 1, 1), sub=2):
    bpy.ops.mesh.primitive_ico_sphere_add(radius=r, subdivisions=sub, location=loc)
    o = bpy.context.active_object; o.scale = scale
    bpy.ops.object.shade_flat()
    o.data.materials.append(mat)
    return o


def night_pal(p):
    out = {}
    for k, v in p.items():
        h = v.lstrip('#'); c = [int(h[i:i + 2], 16) for i in (0, 2, 4)]
        f = 1.45 if k.startswith('soil') else 1.0   # 岛底的土提亮一点，深色页面上才看得出轮廓
        k2 = [min(255, int((c[0] * 0.38 + 6) * f)), min(255, int((c[1] * 0.40 + 10) * f)), min(255, int((c[2] * 0.50 + 26) * f))]
        out[k] = '#%02X%02X%02X' % tuple(k2)
    return out


# ---------------------------------------------------------------- 场景
def tag_since(before, action):
    for obj in set(bpy.context.scene.objects) - before:
        obj['room_action'] = action


def clay_mass(loc, size, mat, phase=0, resolution=(16, 10)):
    """Soft, uneven masses give stones and clustered leaves their handmade silhouette."""
    bpy.ops.mesh.primitive_uv_sphere_add(segments=resolution[0], ring_count=resolution[1], radius=1, location=loc)
    o = bpy.context.object
    for v in o.data.vertices:
        x, y, z = v.co
        v.co *= 1 + .055 * math.sin(x * 8 + phase) * math.sin(y * 7 + z * 5 + phase)
    o.scale = size
    o.data.materials.append(mat)
    for f in o.data.polygons: f.use_smooth = True
    return o


def line(points, mat, radius=.002):
    c = bpy.data.curves.new('handmade-grain', 'CURVE'); c.dimensions = '3D'; c.bevel_depth = radius; c.bevel_resolution = 2
    sp = c.splines.new('POLY'); sp.points.add(len(points) - 1)
    for p, co in zip(sp.points, points): p.co = (*co, 1)
    o = bpy.data.objects.new('handmade-grain', c); bpy.context.collection.objects.link(o); o.data.materials.append(mat)
    return o


def grain(cx, cy, z, width, depth, mat):
    for j in (-1, 1):
        line([(cx + width * (k / 8 - .5), cy + j * depth * .23 + .006 * math.sin(k * .9 + j), z) for k in range(9)], mat, .0025)


def contour(points, rounds=2):
    for _ in range(rounds):
        points = [p for a, b in zip(points, points[1:] + points[:1]) for p in ((a[0] * .75 + b[0] * .25, a[1] * .75 + b[1] * .25), (a[0] * .25 + b[0] * .75, a[1] * .25 + b[1] * .75))]
    return points


def slab(name, outline, bottom, top, mat, bevel=.03):
    n = len(outline)
    verts = [(x, y, z) for z in (bottom, top) for x, y in outline]
    faces = [tuple(reversed(range(n))), tuple(range(n, 2 * n))] + [(k, (k + 1) % n, (k + 1) % n + n, k + n) for k in range(n)]
    mesh = bpy.data.meshes.new(name); mesh.from_pydata(verts, [], faces); mesh.update(); mesh.uv_layers.new(name='UV')
    for lp in mesh.loops:
        x, y, _ = mesh.vertices[lp.vertex_index].co; mesh.uv_layers[0].data[lp.index].uv = (x * .5, y * .5)
    o = bpy.data.objects.new(name, mesh); bpy.context.collection.objects.link(o); mesh.materials.append(mat)
    if bevel:
        b = o.modifiers.new('soft-clay-edge', 'BEVEL'); b.width = bevel; b.segments = 3
    return o


def branch(a, b, radius, mat, tip=.55):
    v = mathutils.Vector(b) - mathutils.Vector(a)
    bpy.ops.mesh.primitive_cone_add(vertices=12, radius1=radius, radius2=radius * tip, depth=v.length, location=(mathutils.Vector(a) + mathutils.Vector(b)) / 2)
    o = bpy.context.object; o.rotation_euler = v.to_track_quat('Z', 'Y').to_euler(); o.data.materials.append(mat)
    for f in o.data.polygons: f.use_smooth = True
    return o


def roof_tile(size, loc, mat, seed):
    # A cupped ceramic surface and a soft rolled edge read at the real scene scale.
    n = 4; verts = []
    for side in (0, 1):
        for j in range(n + 1):
            for i in range(n + 1):
                u, v = i / n - .5, j / n - .5
                x = u * size[0] + .004 * math.sin(j * 2 + seed)
                y = v * size[1] + .005 * math.sin(i * 2.3 + seed)
                z = .022 * (u * 2) ** 2 + .008 * math.cos(v * math.pi) + side * size[2]
                verts.append((x, y, z - size[2] / 2))
    layer = (n + 1) ** 2; faces = []
    for j in range(n):
        for i in range(n):
            k = j * (n + 1) + i; q = (k, k + 1, k + n + 2, k + n + 1)
            faces += [tuple(reversed(q)), tuple(v + layer for v in q)]
    edge = list(range(n + 1)) + [(j + 1) * (n + 1) - 1 for j in range(1, n + 1)] + list(range(layer - 2, layer - n - 2, -1)) + [j * (n + 1) for j in range(n - 1, 0, -1)]
    faces += [(a, b, b + layer, a + layer) for a, b in zip(edge, edge[1:] + edge[:1])]
    mesh = bpy.data.meshes.new('cupped-tile'); mesh.from_pydata(verts, [], faces); mesh.update(); mesh.uv_layers.new(name='UV')
    for lp in mesh.loops:
        co = mesh.vertices[lp.vertex_index].co; mesh.uv_layers[0].data[lp.index].uv = (co.x / size[0] + .5, co.y / size[1] + .5)
    o = bpy.data.objects.new('cupped-tile', mesh); bpy.context.collection.objects.link(o); o.location = loc; mesh.materials.append(mat)
    bevel = o.modifiers.new('soft-tile-lip', 'BEVEL'); bevel.width = .012; bevel.segments = 2
    for face in mesh.polygons: face.use_smooth = True
    return o


TREE = (5.75, 2.75, .95)


# Broad, uneven tiers leave branches visible instead of stacking round balls.
CANOPY = [(-.63, -.12, 1.48, .59, .49, .24), (.52, .10, 1.72, .65, .53, .25),
          (-.24, .39, 2.01, .67, .52, .24), (-.14, -.31, 1.87, .61, .45, .22),
          (.10, .10, 2.31, .53, .43, .23)]


def tree_leaf(loc, length, width, angle, tilt, mat):
    outline = [(-.5, 0), (-.42, -.30), (-.16, -.50), (.18, -.43), (.42, -.20),
               (.5, 0), (.40, .23), (.14, .45), (-.18, .48), (-.42, .26)]
    n = len(outline)
    verts = [(x * length, y * width, .006) for x, y in outline]
    verts += [(0, 0, .022), (0, 0, -.014)]
    faces = [(k, (k + 1) % n, n) for k in range(n)] + [((k + 1) % n, k, n + 1) for k in range(n)]
    mesh = bpy.data.meshes.new('pressed-leaf'); mesh.from_pydata(verts, [], faces); mesh.update()
    o = bpy.data.objects.new('pressed-leaf', mesh); bpy.context.collection.objects.link(o)
    o.location = loc; o.rotation_euler = (tilt * .35, tilt, angle); mesh.materials.append(mat)
    bevel = o.modifiers.new('rounded-leaf-edge', 'BEVEL'); bevel.width = .009; bevel.segments = 2
    for f in mesh.polygons: f.use_smooth = True


def leaf_tree(x, y, scale, M):
    def world(p): return (x + p[0] * scale, y + p[1] * scale, p[2] * scale)
    for a, b, r, taper in [((0, 0, -.17), (.11, -.03, .70), .19, .78),
                            ((.11, -.03, .65), (-.03, .04, 1.18), .145, .72),
                            ((-.03, .04, 1.12), (.10, .10, 2.10), .10, .36),
                            ((.02, 0, .83), (-.30, -.05, 1.14), .10, .70),
                            ((-.30, -.05, 1.14), (-.63, -.12, 1.45), .07, .32),
                            ((-.01, .04, 1.06), (.31, .07, 1.38), .10, .68),
                            ((.31, .07, 1.38), (.61, .11, 1.69), .068, .30),
                            ((.02, .07, 1.43), (-.24, .36, 1.97), .075, .30)]:
        branch(world(a), world(b), r * scale, M['woodD'], taper)
    for k, (dx, dy, z, rx, ry, rz) in enumerate(CANOPY):
        base = clay_mass(world((dx, dy, z)), (rx * scale * .88, ry * scale * .88, rz * scale * .95), M['olive2'], k, (16, 8))
        base.rotation_euler[2] = .12 * math.sin(k * 1.7)
        for n in range(20):
            a = n * 2.399 + k * .61
            r = math.sqrt((n + .5) / 20)
            pos = (dx + rx * r * math.cos(a), dy + ry * r * math.sin(a), z + rz * (.30 + .68 * math.sqrt(1 - r * r)))
            length = (.34 + .08 * math.sin(n * 1.8 + k)) * scale
            colour = 'olive3' if k in (2, 4) and n % 4 else 'olive' if n % 5 else 'olive2'
            tree_leaf(world(pos), length, length * (.70 + .06 * math.sin(n)), a + .3 * math.sin(k + n), -.12 + .22 * math.sin(n * 1.3), M[colour])
    for k in range(5):
        a = k * math.tau / 5 + .1
        branch(world((0, 0, .18)), world((math.cos(a) * .38, math.sin(a) * .38, -.13)), .075 * scale, M['woodD'], .25)


def garden_plant(x, y, scale, M, seed=0, flowers=False):
    for k in range(3 + seed % 3):
        a = k * 2.4 + seed * .7
        along = mathutils.Vector((math.cos(a), math.sin(a), 0))
        across = mathutils.Vector((-math.sin(a), math.cos(a), 0))
        root = mathutils.Vector((x, y, -.15))
        mid = root + along * .13 * scale + mathutils.Vector((0, 0, (.13 + .025 * (k % 2)) * scale))
        tip = root + along * (.24 + .04 * math.sin(k + seed)) * scale + mathutils.Vector((0, 0, (.15 + .045 * math.sin(k * 1.3 + seed)) * scale))
        top = [root, mid + across * .055 * scale, tip, mid - across * .055 * scale]
        verts = [tuple(p) for p in top] + [tuple(p - mathutils.Vector((0, 0, .012 * scale))) for p in top]
        mesh = bpy.data.meshes.new('broad-garden-leaf'); mesh.from_pydata(verts, [], [(0,1,2,3),(7,6,5,4),(0,4,5,1),(1,5,6,2),(2,6,7,3),(3,7,4,0)]); mesh.update()
        o = bpy.data.objects.new('broad-garden-leaf', mesh); bpy.context.collection.objects.link(o); mesh.materials.append(M['olive'] if k % 2 else M['olive2'])
        for face in mesh.polygons: face.use_smooth = True
    if flowers:
        for k in range(2):
            cx, cy, z = x + k * .10 * scale, y - k * .05 * scale, -.15 + (.32 + k * .06) * scale
            branch((cx, cy, -.15), (cx, cy, z), .009 * scale, M['olive2'], .6)
            for j in range(5):
                a = j * math.tau / 5
                clay_mass((cx + math.cos(a) * .04 * scale, cy + math.sin(a) * .04 * scale, z), (.032 * scale, .025 * scale, .015 * scale), M['cream'] if seed % 2 else M['coral'], j, (8,6))
            clay_mass((cx, cy, z + .008), (.018 * scale,) * 3, M['mustard'], 0, (8,6))


def resting_corner(M):
    x, y = 6.85, 1.45
    cyl(.91, .025, (x, y, -.147), M['sand'], .01, verts=48)
    for k in range(3):
        a = k * math.tau / 3
        branch((x + .22 * math.cos(a), y + .22 * math.sin(a), -.15), (x + .18 * math.cos(a), y + .18 * math.sin(a), .26), .055, M['woodD'], .8)
    cyl(.40, .075, (x, y, .28), M['wood'], .025)
    grain(x, y, .319, .62, .45, M['plank'])
    for sx, sy in ((6.16, 1.10), (7.38, 1.10)):
        cyl(.22, .24, (sx, sy, -.04), M['wood'], .03)
        grain(sx, sy, .081, .28, .22, M['plank'])
    cyl(.055, .10, (x, y, .37), M['cream'], .012, verts=20)
    branch((x, y, .42), (x + .01, y, .54), .006, M['olive2'])
    clay_mass((x + .01, y, .55), (.033, .033, .023), M['coral'], 0, (8,6))


def viewing_deck(M, night):
    x, y = 5.70, -2.16
    outline = [(x + 1.10 * math.cos(k * math.tau / 48), y + .70 * math.sin(k * math.tau / 48)) for k in range(48)]
    slab('deck-rounded-joist', outline, -.36, -.22, M['woodD'], .035)
    for i in range(9):
        lo = -1.04 + i * .235; hi = min(lo + .215, 1.06)
        xs = [lo, (lo + hi) / 2, hi]
        lower = [(x + u, y - .67 * math.sqrt(max(0,1 - (u / 1.08) ** 2))) for u in xs]
        upper = [(x + u, y + .67 * math.sqrt(max(0,1 - (u / 1.08) ** 2))) for u in reversed(xs)]
        slab('deck-individual-plank', lower + upper, -.23, -.10, M['wood'], .015)
    posts = []
    for k in range(5):
        a = math.pi + k * math.pi / 4
        px, py = x + 1.02 * math.cos(a), y + .63 * math.sin(a)
        cbox(M, (.10, .10, .75), (px, py, -.005), 'woodD', .025)
        cyl(.075, .045, (px, py, .39), M['wood'], .012, verts=16)
        posts.append((px, py, .35))
    for a, b in zip(posts, posts[1:]):
        line([(a[0] + (b[0] - a[0]) * t / 12, a[1] + (b[1] - a[1]) * t / 12, .35 - .105 * math.sin(t / 12 * math.pi)) for t in range(13)], M['cream'], .014)
    paper = material('deck-lantern', '#E8B86A', .9, .8 if night else .12)
    cbox(M, (.16, .14, .035), (6.44, -2.25, .44), 'woodD', .01)
    box((.11, .10, .17), (6.44, -2.25, .54), paper, .025, seg=3, smooth=True)
    cbox(M, (.16, .14, .035), (6.44, -2.25, .64), 'woodD', .01)


def build(pal, night):
    """Nalu garden: preserve the original work surfaces and character seats."""
    bpy.ops.wm.read_factory_settings(use_empty=True)
    M = {k: material(k, v) for k, v in pal.items()}
    glass = material('glassb', '#547584' if night else '#BED8D9', .9, .2 if night else .05)
    outline = contour([(-.95, .3), (-1.15, -.75), (-.6, -1.7), (.6, -2.2), (2.1, -2.35), (3.3, -2.1),
                       (4.6, -2.45), (6.2, -2.55), (7.25, -1.9), (7.7, -.5), (7.85, .8), (8.05, 2.15),
                       (7.6, 3.4), (6.4, 4.), (4.6, 4.12), (3.2, 3.98), (1.6, 4.1), (.1, 3.7), (-.95, 2.8)])
    scaled = lambda f: [(3.35 + (x - 3.35) * f, .8 + (y - .8) * f) for x, y in outline]
    slab('sand-shore', scaled(1.035), -.62, -.45, M['sand'], .045)
    slab('earth-bank', scaled(.99), -.51, -.25, M['soil'], .055)
    slab('scalloped-grass', outline, -.30, -.16, M['grass'], .065)
    # Small rock groups and clear stretches of sand break the old perimeter-fence rhythm.
    for group, index in enumerate((2, 10, 19, 29, 39, 49, 60, 69)):
        x, y = outline[index]; a, b = outline[index - 1], outline[(index + 1) % len(outline)]
        tangent = mathutils.Vector((b[0] - a[0], b[1] - a[1])).normalized()
        for k, (offset, radius) in enumerate(((-.22, .15), (.03, .22), (.30, .11))):
            clay_mass((x + tangent.x * offset, y + tangent.y * offset, -.36), (radius * 1.25, radius * .84, radius * .75), M['stone'] if (group + k) % 3 else M['rock'], group * 3 + k)
    # A stone courtyard sits at the original floor height so the existing seated poses still meet it.
    paving = contour([(-.18, -.03), (4.48, -.03), (4.73, .43), (4.71, 3.52), (-.18, 3.52)], 2)
    slab('courtyard-base', paving, -.16, -.045, M['stone'], .035)
    for row in range(7):
        for col in range(8):
            x, y = .15 + col * .57 + (row % 2) * .045, .18 + row * .48
            w, h = .265 + .018 * math.sin(col * 4 + row), .222 + .012 * math.sin(row * 3 + col)
            points = [(x - w, y - h), (x + w * .7, y - h * .98), (x + w, y - h * .65), (x + w, y + h), (x - w * .85, y + h * .97), (x - w, y + h * .65)]
            slab('courtyard-paver', points, -.065, -.003 + .002 * math.sin(row + col), M['floor'] if (row + col) % 4 else M['stone'], .025)
    # Cream plaster, timber frame, stone footing and individual terracotta eave tiles.
    def lwall(y0, y1, z0, z1):
        cbox(M, (T, y1 - y0, z1 - z0), (-T / 2, (y0 + y1) / 2, (z0 + z1) / 2), 'wall', .06)
    lwall(0, 1.45, 0, H); lwall(2.45, RD + T, 0, H); lwall(1.45, 2.45, 0, .78); lwall(1.45, 2.45, 1.48, H)
    cbox(M, (RW + T, T, H), ((RW - T) / 2, RD + T / 2, H / 2), 'wall2', .06)
    for x in (.03, 1.13, 4.49): cbox(M, (.13, .16, 1.74), (x, RD - .04, .86), 'woodD', .025)
    for y in (.12, 1.38, 2.53, 3.43): cbox(M, (.16, .13, 1.74), (.015, y, .86), 'woodD', .025)
    cbox(M, (4.78, .16, .15), (2.28, RD - .03, 1.68), 'wood', .035)
    cbox(M, (.16, 3.62, .15), (-.025, 1.72, 1.68), 'wood', .035)
    for k in range(19):
        clay_mass((.05 + k * .245, RD - .14, .13), (.16, .12, .13 + .025 * math.sin(k)), M['stone'] if k % 3 else M['rock'], k)
    for k in range(14):
        clay_mass((.025, .08 + k * .25, .12), (.13, .16, .13 + .015 * math.sin(k)), M['stone'] if k % 3 else M['rock'], k)
    for row in range(2):
        for k in range(16):
            o = roof_tile((.345, .31, .09), (-.13 + k * .315, 3.34 + row * .19, 1.84 + row * .045), M['cap'], k + row * 19)
            o.rotation_euler = (math.radians(12), .015 * math.sin(k), .02 * math.sin(k * 4 + row))
        for k in range(12):
            o = roof_tile((.31, .345, .09), (-.14 - row * .19, .02 + k * .31, 1.84 + row * .045), M['terra'], k + row * 17)
            o.rotation_euler = (.015 * math.sin(k), math.radians(-12), .02 * math.sin(k * 3 + row))
    for z in (.76, 1.5): cbox(M, (.12, 1.23, .08), (.005, 1.95, z), 'wood', .025)
    for y in (1.38, 2.52): cbox(M, (.12, .08, .8), (.005, y, 1.14), 'wood', .025)
    cbox(M, (.12, .045, .7), (.005, 1.95, 1.13), 'wood', .01)
    cbox(M, (.12, 1.05, .04), (.005, 1.95, 1.13), 'wood', .01)
    box((.05, 1., .7), (-.02, 1.95, 1.13), glass, 0)
    # Shared book table: broad planks, three short legs and a woven-looking circular rug.
    tx, ty = TABLE
    cyl(1.35, .025, (tx, ty, .015), M['rug'], .01, verts=64)
    for rr in (1.17, 1.25, 1.30):
        line([(tx + rr * math.cos(k * math.tau / 72), ty + rr * math.sin(k * math.tau / 72), .03) for k in range(73)], M['olive3'], .003)
    for k in range(3):
        a = k * math.tau / 3
        branch((tx + .52 * math.cos(a), ty + .52 * math.sin(a), .02), (tx + .47 * math.cos(a), ty + .47 * math.sin(a), .43), .10, M['woodD'], .8)
    cyl(.84, .14, (tx, ty, .46), M['wood'], .045, verts=64)
    for dy in (-.46, -.15, .16, .47):
        width = math.sqrt(.79 ** 2 - dy ** 2) * 2
        line([(tx + width * (k / 12 - .5), ty + dy + .004 * math.sin(k), .531) for k in range(13)], M['plank'], .003)
    grain(tx, ty, .534, 1.25, .85, M['plank'])
    before = set(bpy.context.scene.objects)
    cbox(M, (1.12, .78, .06), (tx, ty, BOOK_Z + .03), 'terra', .03)
    for dx in (-.27, .27):
        cbox(M, (.52, .70, .10), (tx + dx, ty, BOOK_Z + .1), 'cream', .04)
        for j in range(4): line([(tx + dx - .16, ty - .21 + j * .11, BOOK_Z + .153), (tx + dx + .16, ty - .21 + j * .11, BOOK_Z + .153)], M['floor'], .002)
    cbox(M, (.06, .74, .14), (tx, ty, BOOK_Z + .1), 'terra', .025)
    tag_since(before, 'doc')
    for x in (1., 3.7):
        cyl(.28, .30, (x, .75, .15), M['wood'], .04)
        grain(x, .75, .301, .38, .28, M['plank'])
    for slot, (cx, kind) in enumerate(((1., 'claude'), (3.6, 'codex'))):
        before = set(bpy.context.scene.objects); cy = 2.4
        # These three contact envelopes are the existing character/hand/cushion contract.
        cbox(M, (1.3, .62, .14), (cx, cy, .65), 'wood', .05)
        cbox(M, (.46, .42, .10), (cx, cy + .62, .36), 'olive' if not slot else 'terra', .05)
        cbox(M, (.46, .09, .50), (cx, cy + .84, .64), 'olive' if not slot else 'terra', .05)
        cbox(M, (.13, .47, .58), (cx - .50, cy, .29), 'woodD', .028)
        cbox(M, (.44, .48, .58), (cx + .36, cy, .29), 'woodD', .035)
        for z in (.18, .41):
            cbox(M, (.38, .035, .19), (cx + .36, cy - .255, z), 'wood', .025)
            clay_mass((cx + .36, cy - .281, z), (.035, .018, .025), M['woodD'])
        cbox(M, (1.18, .08, .12), (cx, cy - .22, .55), 'wood', .025)
        grain(cx, cy, .721, 1.20, .48, M['plank'])
        cbox(M, (.20, .20, .30), (cx, cy + .62, .17), 'woodD', .04)
        cbox(M, (.40, .28, .04), (cx - .38, cy, .74), 'dark', .015)
        box((.40, .03, .20), (cx - .38, cy + .15, .83), M['dark'], .012, smooth=True)
        tag_since(before, f'desk:{slot}')
    bx, bz = BOARD; before = set(bpy.context.scene.objects)
    cbox(M, (1.98, .10, 1.01), (bx, RD - .02, bz), 'woodD', .04)
    cbox(M, (1.88, .07, .92), (bx, RD - .09, bz), 'rug', .025)
    for x in (bx - .86, bx + .86):
        for z in (bz - .36, bz + .36): clay_mass((x, RD - .145, z), (.035, .02, .035), M['woodD'])
    tag_since(before, 'task')
    before = set(bpy.context.scene.objects)
    cbox(M, (.07, .95, 1.37), (.015, .62, .685), 'woodD', .025)
    for y in (.15, 1.09): cbox(M, (.44, .09, 1.38), (.20, y, .69), 'wood', .025)
    for z in (.035, .46, .885, 1.31):
        cbox(M, (.48, 1.06, .08), (.20, .62, z), 'wood', .025)
        grain(.20, .62, z + .041, .38, .84, M['plank'])
    for row, z in enumerate((.08, .51, .93)):
        for n, colour in enumerate(('terra', 'olive', 'mustard', 'cream', 'coral')):
            h = .23 + .045 * ((n + row) % 3)
            o = cbox(M, (.23, .10, h), (.20, .29 + n * .14, z + h / 2), colour, .018)
            o.rotation_euler[0] = .07 * math.sin(n + row)
    tag_since(before, 'share')
    cyl(.20, .30, (.58, 1.78, .15), M['terra'], .045)
    cyl(.22, .04, (.58, 1.78, .30), M['terra'], .015)
    for k, (dx, dy, dz, r) in enumerate(((-.13, 0, .49, .19), (.12, .06, .50, .21), (0, -.09, .60, .20), (.02, .10, .66, .16))):
        clay_mass((.58 + dx, 1.78 + dy, dz), (r, r, r * .85), M[('olive', 'olive2', 'olive3')[k % 3]], k)
    leaf_tree(*TREE, M)
    # Low plants are grouped at the two edges, leaving the central activities clear.
    for group, (x, y, s) in enumerate(((-.12, -.57, .25), (.18, -.80, .21), (5.45, 1.80, .30), (6.05, 3.45, .29), (4.95, 3.64, .26))):
        for k in range(4):
            a = k * 2.4; r = s * (.76 + .13 * math.sin(k))
            clay_mass((x + math.cos(a) * s * .55, y + math.sin(a) * s * .45, -.10 + s * .5 + k % 2 * .07), (r, r * .82, r * .72), M[('olive', 'olive2', 'olive3')[(group + k) % 3]], k)
    for group, (x, y) in enumerate(((.65, -.35), (5.75, -.43))):
        for k in range(3):
            dx, dy = .10 * math.sin(k * 2.4), .10 * math.cos(k * 2.4)
            branch((x + dx, y + dy, -.15), (x + dx, y + dy, .13 + k * .035), .012, M['olive2'], .7)
            clay_mass((x + dx, y + dy, .14 + k * .035), (.055, .055, .06), M['coral'] if k != 1 else M['mustard'], k)
    mx, my = MAILBOX; before = set(bpy.context.scene.objects)
    cbox(M, (.14, .14, .80), (mx, my, .24), 'woodD', .028)
    profile = [(-.26, -.15), (.26, -.15)] + [(.26 * math.cos(k * math.pi / 12), .05 + .26 * math.sin(k * math.pi / 12)) for k in range(13)]
    n = len(profile); verts = [(mx + x, my + y, .78 + z) for y in (-.18, .18) for x, z in profile]
    faces = [tuple(reversed(range(n))), tuple(range(n, 2 * n))] + [(k, (k + 1) % n, (k + 1) % n + n, k + n) for k in range(n)]
    me = bpy.data.meshes.new('arched-mailbox'); me.from_pydata(verts, [], faces); me.update()
    ob = bpy.data.objects.new('arched-mailbox', me); bpy.context.collection.objects.link(ob); me.materials.append(M['terra'])
    b = ob.modifiers.new('soft-mailbox-edge', 'BEVEL'); b.width = .025; b.segments = 3
    cbox(M, (.30, .025, .06), (mx, my - .193, .76), 'cream', .015)
    cbox(M, (.025, .025, .19), (mx + .28, my, .92), 'wood', .008)
    cbox(M, (.025, .10, .11), (mx + .30, my - .04, 1.07), 'mustard', .01)
    tag_since(before, 'whisper')
    path = [(1.85, -.32), (1.15, -.65), (1.02, -1.12), (1.65, -1.48), (2.45, -1.65), (3.25, -1.55),
            (4.05, -1.40), (4.85, -1.37), (5.50, -1.26)]
    path += [(5.72, -1.05), (6.22, -.55), (6.48, .02), (6.63, .64)]
    for group, index in enumerate((1, 3, 6, 10)):
        x, y = path[index]
        a, b = path[index - 1], path[index + 1]
        direction = math.atan2(b[1] - a[1], b[0] - a[0])
        patch = []
        for k in range(16):
            angle = k * math.tau / 16
            u = (.65 + .06 * math.sin(k * 2.3 + group)) * math.cos(angle)
            v = (.30 + .045 * math.sin(k * 1.9 + group)) * math.sin(angle)
            patch.append((x + u * math.cos(direction) - v * math.sin(direction), y + u * math.sin(direction) + v * math.cos(direction)))
        slab('worn-grass-patch', contour(patch, 1), -.168, -.153, M['worn'], .012)
    bed = [(TREE[0] + .83 * math.cos(k * math.tau / 16) * (1 + .09 * math.sin(k * 2.7)),
            TREE[1] + .66 * math.sin(k * math.tau / 16)) for k in range(16)]
    slab('tree-earth-bed', contour(bed, 1), -.168, -.154, M['soil'], .01)
    for k, (x, y) in enumerate(path):
        w, d = .28 + .04 * math.sin(k * 2.1), .21 + .025 * math.cos(k * 1.8)
        pts = [(x + math.cos(j * math.tau / 9) * w * (1 + .08 * math.sin(j * 3 + k)), y + math.sin(j * math.tau / 9) * d) for j in range(9)]
        slab('garden-path-stone', pts, -.18, -.105, M['floor'] if k % 3 else M['stone'], .028)
    resting_corner(M)
    viewing_deck(M, night)
    for k, (x, y, size, flowers) in enumerate(((-.65, .35, 1.1, True), (-.45, -.66, .85, False), (.25, -1.62, .85, True),
                                             (3.35, -1.97, .75, False), (4.36, -2.10, .8, True), (7.35, -.45, 1.05, False), (7.28, 2.7, 1.2, True))):
        garden_plant(x, y, size, M, k, flowers)
    for k, (x, y) in enumerate(((5.83, 2.45), (5.96, 2.72), (5.70, -.76), (-.18, 3.68), (7.46, 2.9))):
        clay_mass((x, y, -.04), (.18, .14, .13), M['rock'], k)

    return [(mx - .3, my - .25, .7, 25), (TABLE[0], TABLE[1], 1.5, 160), (1., 2.2, 1.4, 90), (3.6, 2.2, 1.4, 90), (6.44, -2.25, .62, 18)] if night else []


SHADOW_Z, SHADOW_SCALE, SHADOW_PAD = -2.0, (5.2, 3.6, 1), 0.3


# ---------------------------------------------------------------- 岛上会长出来的东西
# 每件单独加进场景渲一张，跟底图比，只留变了的像素。位置挑的是镜头看得见、互相不挡的空地；
# 太阳从右边来，影子往左后方拖，一件的影子落到另一件身上，两块叠起来会有毛边，所以每件左边要空出一截。
# 相机在底图那一步已经定好，这些东西不参与构图。
G = -0.16          # 草皮顶面高度
GROW_MAT = {'lantern': '#F4C06A', 'flame': '#F2A93B', 'flame2': '#FBE08A', 'cat': '#E0A050', 'catD': '#B87838', 'fruit': '#E8803A', 'cap': '#D9654B'}


def holder(loc, face=True):
    """一件东西的根：放在 loc，face=True 时整体转向镜头。"""
    e = bpy.data.objects.new('grow-root', None); bpy.context.scene.collection.objects.link(e)
    e.location = loc
    if face:
        e.rotation_euler[2] = math.radians(-AZIM)
    return e


def kids(root, objs):
    for o in objs:
        o.parent = root
    return [root] + objs


def g_lantern(M, night):   # 第一句悄悄话：屋子左前角（书架前）立一盏灯笼，像门口。信箱旁会被小牌挡，右边树下被小树挡
    r = holder((0.3, 0.1, 0.16), face=False)
    r.rotation_euler[2] = math.pi   # 横杆朝屋里伸
    paper = material('lanternp', '#E8A048' if night else GROW_MAT['lantern'], 0.8, 1.4 if night else 0.15)
    o = [cbox(M, (0.07, 0.07, 1.0), (0, 0, G + 0.5), 'woodD', 0.02),
         cbox(M, (0.3, 0.05, 0.05), (-0.12, 0, G + 0.97), 'woodD', 0.015),
         cbox(M, (0.02, 0.02, 0.1), (-0.22, 0, G + 0.9), 'dark', 0.005),
         box((0.17, 0.17, 0.22), (-0.22, 0, G + 0.74), paper, 0.05, seg=4, smooth=True),
         cbox(M, (0.13, 0.13, 0.03), (-0.22, 0, G + 0.86), 'woodD', 0.01),
         cbox(M, (0.13, 0.13, 0.03), (-0.22, 0, G + 0.62), 'woodD', 0.01)]
    return kids(r, o), ([(0.52, 0.1, 0.74, 12, 0.7)] if night else [])


def g_bench(M, night):     # 第一条分享：长椅
    r = holder((4.25, -0.85, 0), face=False)
    before = set(bpy.context.scene.objects)
    cbox(M, (.94, .29, .085), (0, 0, G + .29), 'wood', .035)
    cbox(M, (.94, .065, .19), (0, .14, G + .49), 'wood', .03)
    grain(0, 0, G + .334, .82, .23, M['plank'])
    for dx in (-.36, .36):
        for dy in (-0.08, 0.1):
            cbox(M, (.075, .075, .29), (dx, dy, G + .145), 'woodD', .018)
        cbox(M, (.065, .065, .26), (dx, .14, G + .41), 'woodD', .018)
    o = list(set(bpy.context.scene.objects) - before)
    return kids(r, o), []


def g_birdhouse(M, night):  # 第一份文档：鸟屋
    r = holder((0.8, -0.97, 0))
    o = [cyl(0.03, 0.72, (0, 0, G + 0.36), M['woodD'], 0.01, verts=12),
         cbox(M, (0.2, 0.18, 0.2), (0, 0, G + 0.82), 'terra', 0.02),
         cbox(M, (0.27, 0.25, 0.05), (0, 0, G + 0.945), 'cream', 0.02),
         cbox(M, (0.06, 0.02, 0.06), (0, -0.095, G + 0.84), 'dark', 0.02),
         cbox(M, (0.03, 0.08, 0.015), (0, -0.12, G + 0.78), 'woodD', 0.005)]
    return kids(r, o), []


def g_swing(M, night):     # 第一件做完的事：秋千
    r = holder((2.85, -0.62, 0), face=False)
    o = []
    for dx in (-0.42, 0.42):
        for dy in (-0.1, 0.1):
            o.append(cbox(M, (0.06, 0.06, 0.98), (dx, dy, G + 0.49), 'woodD', 0.015))
    o.append(cyl(0.035, 0.95, (0, 0, G + 0.97), M['wood'], 0.01, verts=16, roty=90))
    for dx in (-0.15, 0.15):
        o.append(cbox(M, (0.015, 0.015, 0.6), (dx, 0, G + 0.66), 'dark', 0.004))
    o.append(cbox(M, (0.4, 0.15, 0.04), (0, 0, G + 0.35), 'terra', 0.015))
    return kids(r, o), []


def g_cat(M, night):       # 两个人第一次同一天都来：猫坐在右边的树桩凳上
    r = holder((3.7, 0.75, 0.3))
    fur, furD = material('cat', GROW_MAT['cat'] if not night else '#6A5236', 0.9), material('catD', GROW_MAT['catD'] if not night else '#4F3C28', 0.9)
    eye = M['dark']
    o = [box((0.22, 0.17, 0.18), (0, 0.02, 0.09), fur, 0.06, seg=4, smooth=True),
         box((0.19, 0.15, 0.15), (0, -0.03, 0.25), fur, 0.05, seg=4, smooth=True),
         box((0.05, 0.04, 0.07), (-0.06, -0.03, 0.34), furD, 0.015, seg=2),
         box((0.05, 0.04, 0.07), (0.06, -0.03, 0.34), furD, 0.015, seg=2),
         box((0.025, 0.01, 0.03), (-0.045, -0.106, 0.26), eye, 0.006, seg=2),
         box((0.025, 0.01, 0.03), (0.045, -0.106, 0.26), eye, 0.006, seg=2),
         box((0.04, 0.2, 0.04), (0.12, 0.1, 0.03), furD, 0.018, seg=3, smooth=True)]
    return kids(r, o), []


def g_fruit(M, night):     # Existing reward, hung below the new leaf tiers.
    fruit = material('fruit', '#8C4E2C' if night else GROW_MAT['fruit'], .7)
    x, y, tr = TREE
    facing = math.radians(-90 - AZIM)
    o = []
    for group in (0, 1, 3):
        dx, dy, z, rx, ry, rz = CANOPY[group]
        for k in range(2):
            a = facing + (k - .5) * .72
            loc = (x + (dx + rx * .83 * math.cos(a)) * tr, y + (dy + ry * .83 * math.sin(a)) * tr, (z - rz * .30) * tr)
            o.append(ball(.065, loc, fruit, sub=2))
    return o, []


def g_campfire(M, night):  # 两个人同一天都来满 7 天：篝火
    r = holder((5.72, 0.02, 0), face=False)
    o = []
    for k in range(7):
        t = k / 7 * math.tau
        o.append(ball(0.06, (0.24 * math.cos(t), 0.2 * math.sin(t), G + 0.03), M['rock'], (1.1, 1, 0.7), sub=1))
    for k in range(3):
        lg = cyl(0.035, 0.34, (0, 0, G + 0.06), M['woodD'], 0.01, verts=10, roty=90)
        lg.rotation_euler[2] = k * math.pi / 3
        o.append(lg)
    bpy.ops.mesh.primitive_cone_add(radius1=0.1, radius2=0.0, depth=0.26, vertices=8, location=(0, 0, G + 0.2))
    f1 = bpy.context.active_object; f1.data.materials.append(material('flame', GROW_MAT['flame'], 1.0, 4.0 if night else 1.2))
    bpy.ops.mesh.primitive_cone_add(radius1=0.055, radius2=0.0, depth=0.17, vertices=8, location=(0.02, -0.02, G + 0.17))
    f2 = bpy.context.active_object; f2.data.materials.append(material('flame2', GROW_MAT['flame2'], 1.0, 5.0 if night else 1.5))
    o += [f1, f2]
    return kids(r, o), ([(5.72, 0.02, G + 0.35, 30, 1.3)] if night else [])


def g_mushroom(M, night):  # 文档一共存满 20 版：蘑菇
    cap = material('mcap', '#86453A' if night else GROW_MAT['cap'], 0.8)
    o = []
    for (x, y, s) in ((0.12, -0.98, 1.0), (0.26, -1.03, 0.75), (0.02, -1.06, 0.6)):
        o.append(cyl(0.022 * s, 0.12 * s, (x, y, G + 0.06 * s), M['cream'], 0.005, verts=10))
        o.append(ball(0.07 * s, (x, y, G + 0.13 * s), cap, (1, 1, 0.6), sub=2))
        o.append(ball(0.014 * s, (x - 0.03 * s, y - 0.045 * s, G + 0.155 * s), M['cream'], sub=1))
    return o, []


GROW = [('lantern', g_lantern), ('bench', g_bench), ('birdhouse', g_birdhouse), ('swing', g_swing),
        ('cat', g_cat), ('fruit', g_fruit), ('campfire', g_campfire), ('mushroom', g_mushroom)]


def grow_pass(cam, base, pal, night, mode):
    """每件东西：加进场景渲一张，跟底图 base 比，存下变了的那块。返回 {件: {rect: [x, y, w, h] 自上而下, tip: 东西本身顶上的点}}。"""
    M = {k: material(k, v) for k, v in pal.items()}
    H_, W_ = base.shape[:2]
    out = {}
    for key, fn in GROW:
        objs, lamps = fn(M, night)
        lights = []
        for (x, y, z, en, cut) in lamps:
            l = bpy.data.lights.new('glow', 'POINT'); l.energy = en; l.color = (1.0, 0.75, 0.45); l.use_shadow = False
            l.use_custom_distance = True; l.cutoff_distance = cut
            lo = bpy.data.objects.new('glow', l); bpy.context.scene.collection.objects.link(lo); lo.location = (x, y, z); lights.append(lo)
        bpy.context.view_layer.update()
        A = render_pixels()
        # 只在这件东西投影附近找变化，别处光线追踪的细小噪点不算
        pts = []
        for ob in objs:
            if ob.type == 'MESH':
                pts += [px(cam, ob.matrix_world @ mathutils.Vector(c)) for c in ob.bound_box]
        xs, ys = [p[0] for p in pts], [p[1] for p in pts]
        pad = 140
        X0, X1 = max(0, int(min(xs)) - pad), min(W_, int(max(xs)) + pad)
        Y0, Y1 = max(0, int(min(ys)) - pad), min(H_, int(max(ys)) + pad)
        r0, r1 = H_ - Y1, H_ - Y0            # 换成 Blender 自下而上的行号
        diff = np.abs(A[r0:r1, X0:X1] - base[r0:r1, X0:X1]).max(axis=2)
        rr, cc = np.where(diff > 0.02)
        y0, y1, x0, x1 = rr.min(), rr.max() + 1, cc.min(), cc.max() + 1
        m = 3
        y0, x0, y1, x1 = max(0, y0 - m), max(0, x0 - m), min(diff.shape[0], y1 + m), min(diff.shape[1], x1 + m)
        patch = A[r0:r1, X0:X1][y0:y1, x0:x1].copy()
        patch[:, :, 3] *= np.clip((diff[y0:y1, x0:x1] - 0.015) / 0.04, 0, 1)   # 太小的变化（光线追踪的余波）不要，免得盖住旁边那件
        save_webp(patch, x1 - x0, y1 - y0, os.path.join(OUT, f'grow-{key}-{mode}.webp'), quality=88)
        out[key] = {'rect': [X0 + int(x0), H_ - (r0 + int(y1)), int(x1 - x0), int(y1 - y0)], 'tip': [round((min(xs) + max(xs)) / 2, 1), round(min(ys), 1)]}
        print('GROW', mode, key, out[key], flush=True)
        for ob in objs + lights:
            bpy.data.objects.remove(ob, do_unlink=True)
    return out


def camera_and_light(night, lamps):
    sc = bpy.context.scene
    sc.render.engine = 'BLENDER_EEVEE'
    sc.render.resolution_x = RES_X
    sc.render.film_transparent = True
    sc.view_settings.view_transform = 'Standard'
    sc.eevee.taa_render_samples = 64
    sc.eevee.use_shadows = True
    sc.eevee.use_raytracing = True
    # 构图只看真实顶点（含倒角），不含 nofit 的影子
    dg = bpy.context.evaluated_depsgraph_get()
    pts_w = []
    for o in sc.objects:
        if o.type == 'MESH' and not o.name.startswith('nofit'):
            e = o.evaluated_get(dg); me = e.to_mesh(); mw = o.matrix_world
            pts_w += [mw @ v.co for v in me.vertices]
            e.to_mesh_clear()
    lo = [min(p[i] for p in pts_w) for i in range(3)]; hi = [max(p[i] for p in pts_w) for i in range(3)]
    target = mathutils.Vector([(lo[i] + hi[i]) / 2 for i in range(3)])
    cam = bpy.data.objects.new('cam', bpy.data.cameras.new('cam')); sc.collection.objects.link(cam)
    cam.data.type = 'ORTHO'
    a, e = math.radians(CAMERA_AZIM), math.radians(ELEV)
    cam.location = target + 40 * mathutils.Vector((-math.sin(a) * math.cos(e), -math.cos(a) * math.cos(e), math.sin(e)))
    cam.rotation_euler = (target - cam.location).to_track_quat('-Z', 'Y').to_euler()
    sc.camera = cam
    bpy.context.view_layer.update()
    inv = cam.matrix_world.inverted()
    cp = [inv @ p for p in pts_w]
    xs, ys = [p.x for p in cp], [p.y for p in cp] + [min(p.y for p in cp) - SHADOW_PAD]   # 底下多留一截给影子
    w, h = max(xs) - min(xs), max(ys) - min(ys)
    cam.data.sensor_fit = 'HORIZONTAL'
    cam.data.ortho_scale = w * FIT_PAD
    sc.render.resolution_y = round(RES_X * h * FIT_PAD / w / 2) * 2
    cam.data.shift_x = (max(xs) + min(xs)) / 2 / cam.data.ortho_scale
    cam.data.shift_y = (max(ys) + min(ys)) / 2 / cam.data.ortho_scale
    # Expanded scenery uses its actual bounds; reproject_atlases.py keeps the approved sprite art aligned.
    # 世界：只负责打光，背景透明由 film_transparent 管
    world = bpy.data.worlds.new('w'); sc.world = world; world.use_nodes = True
    bg = world.node_tree.nodes['Background']
    bg.inputs[0].default_value = (0.25, 0.3, 0.42, 1) if night else (0.92, 0.93, 0.92, 1)
    bg.inputs[1].default_value = 0.3 if night else 0.62
    cx, cy = (lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2

    def light(kind, loc, energy, color, size=None, aim=(cx, cy, 0), shadow=True, angle=14):
        l = bpy.data.lights.new(kind, kind); l.energy = energy; l.color = color; l.use_shadow = shadow
        if kind == 'SUN':
            l.angle = math.radians(angle)
        if size:
            l.size = size
        o = bpy.data.objects.new(kind, l); sc.collection.objects.link(o); o.location = loc
        o.rotation_euler = (mathutils.Vector(aim) - mathutils.Vector(loc)).to_track_quat('-Z', 'Y').to_euler()
    R = max(hi[0] - lo[0], 4)
    if not night:
        light('SUN', (cx + R, cy - 3, 8), 2.3, (1.0, 0.98, 0.95), angle=22)
        light('AREA', (cx - 4, cy - 5, 4), 300, (0.86, 0.9, 1.0), size=8)
    else:
        light('SUN', (cx + R, cy - 3, 8), 1.2, (0.62, 0.7, 0.95), angle=20)
        light('AREA', (cx - 4, cy - 5, 4), 160, (0.7, 0.78, 1.0), size=8)
        for (x, y, z, en) in lamps:
            light('POINT', (x, y, z), en, (1.0, 0.8, 0.55), shadow=False)
    return cam


FIT_PAD = 1.03


# ---------------------------------------------------------------- 出图与位置
def px(cam, p):
    v = world_to_camera_view(bpy.context.scene, cam, mathutils.Vector(p))
    r = bpy.context.scene.render
    return [round(v.x * r.resolution_x, 1), round((1 - v.y) * r.resolution_y, 1)]


def bbox(cam, lo, hi):
    pts = [px(cam, (x, y, z)) for x in (lo[0], hi[0]) for y in (lo[1], hi[1]) for z in (lo[2], hi[2])]
    x0, y0 = min(p[0] for p in pts), min(p[1] for p in pts)
    return [x0, y0, round(max(p[0] for p in pts) - x0, 1), round(max(p[1] for p in pts) - y0, 1)]


def body(seat, color):
    """Agent 的身子：ball 是 claude，圆角方块是 codex，正脸朝镜头，眼睛不建模。"""
    x, y, z, kind = seat
    R = BODY_R
    if kind == 'claude':
        bpy.ops.mesh.primitive_uv_sphere_add(radius=R, location=(x, y, z), segments=48, ring_count=24)
        o = bpy.context.active_object; o.scale = (1.0, 0.88, 0.94)
        bpy.ops.object.shade_smooth()
    else:
        o = box((R * 1.8, R * 1.55, R * 1.76), (x, y, z), material('body', color, 0.55), R * 0.5, seg=6, smooth=True)
    o.rotation_euler[2] = math.radians(-AZIM)   # 相机在 +x、-y 一侧，正脸转向它
    if kind == 'claude':
        o.data.materials.append(material('body', color, 0.55))
    return o


def save_webp(pixels, w, h, path, quality=82):
    img = bpy.data.images.new(os.path.basename(path), w, h, alpha=True)
    img.pixels = pixels.ravel().tolist()
    sc = bpy.context.scene
    sc.render.image_settings.file_format = 'WEBP'; sc.render.image_settings.color_mode = 'RGBA'
    sc.render.image_settings.quality = quality
    img.save_render(path, scene=sc)
    bpy.data.images.remove(img)


def render_pixels():
    """渲一张，返回自下而上的 RGBA 数组（Blender 的像素顺序）。"""
    tmp = os.path.join(OUT, '_render.png')
    sc = bpy.context.scene
    sc.render.image_settings.file_format = 'PNG'; sc.render.image_settings.color_mode = 'RGBA'
    sc.render.filepath = tmp
    bpy.ops.render.render(write_still=True)
    img = bpy.data.images.load(tmp)
    A = np.array(img.pixels[:], dtype=np.float32).reshape(img.size[1], img.size[0], 4)
    bpy.data.images.remove(img); os.remove(tmp)
    return A


def layout(cam, bodies):
    r = bpy.context.scene.render
    bx, bz = BOARD
    tx, ty = TABLE
    mx, my = MAILBOX
    seats = []
    for (x, y, z, kind), (lx, ly), rect in zip(SEATS, LABELS, bodies):
        seats.append({
            'face': px(cam, (x, y, z)),
            'head': px(cam, (x, y, z + BODY_R + 0.02)),
            'label': px(cam, (lx, ly, 0)),
            'hit': bbox(cam, (x - 0.68, 2.09, 0), (x + 0.68, y + 0.3, z + BODY_R)),
            'body': rect,
        })
    return {
        'size': [r.resolution_x, r.resolution_y],
        'faceR': round(BODY_R / cam.data.ortho_scale * r.resolution_x, 1),
        'seats': seats,
        # 任务板可写区域的左上、右上、左下三个角：网页用它把挂牌斜着贴到墙上
        'board': [px(cam, (bx - 0.9, RD - 0.12, bz + 0.4)), px(cam, (bx + 0.9, RD - 0.12, bz + 0.4)), px(cam, (bx - 0.9, RD - 0.12, bz - 0.4))],
        'boardHit': bbox(cam, (bx - 0.95, RD - 0.12, bz - 0.475), (bx + 0.95, RD, bz + 0.475)),
        'book': px(cam, (tx, ty, BOOK_Z + 0.45)),
        'bookHit': bbox(cam, (tx - 0.56, ty - 0.39, BOOK_Z), (tx + 0.56, ty + 0.39, BOOK_Z + 0.17)),
        'shelf': px(cam, (0.2, 0.62, 1.45)),
        'shelfHit': bbox(cam, (0, 0.17, 0), (0.4, 1.07, 1.32)),
        'mailbox': px(cam, (mx, my, 1.3)),
        'mailboxHit': bbox(cam, (mx - 0.3, my - 0.2, 0), (mx + 0.34, my + 0.2, 1.16)),
    }



def render_island():
    L = None
    rects = {}
    grow = {}
    for mode in ('day', 'night'):
        night = mode == 'night'
        lamps = build(night_pal(PAL) if night else PAL, night)
        cam = camera_and_light(night, lamps)
        A = render_pixels()
        save_webp(A, A.shape[1], A.shape[0], os.path.join(OUT, f'bg-{mode}.webp'))
        grow[mode] = grow_pass(cam, A, night_pal(PAL) if night else PAL, night, mode)
        # 屋子范围占整张图宽度的比例（地板四角 + 墙顶），构图用
        hp = [px(cam, p) for p in ((-T - 0.05, -0.05, 0), (RW + T, RD + T + 0.05, H + 0.1), (RW, 0, 0), (-T, RD + T, H + 0.1))]
        print('HOUSE width share %.3f' % ((max(p[0] for p in hp) - min(p[0] for p in hp)) / A.shape[1]), 'size', A.shape[1], A.shape[0], flush=True)
        # 身子一个个单独渲：别的东西都设成镂空，桌子、笔记本挡住的部分自然抠掉
        for o in [o for o in bpy.context.scene.objects if o.type == 'MESH']:
            o.is_holdout = True
        for o in bpy.context.scene.objects:
            if o.type == 'LIGHT' and o.data.type == 'POINT':
                o.data.energy *= 0.45   # 夜里台灯就在身子旁边，原亮度会把浅色方块照成一片白，看不出形状
        for i, seat in enumerate(SEATS):
            b = body(seat, BODY_COLOR[mode][seat[3]])
            A = render_pixels()
            ys, xs = np.where(A[:, :, 3] > 0.01)
            x0, x1, y0, y1 = int(xs.min()), int(xs.max()) + 1, int(ys.min()), int(ys.max()) + 1
            save_webp(A[y0:y1, x0:x1], x1 - x0, y1 - y0, os.path.join(OUT, f'body-{mode}-{i}.webp'))
            rect = [x0, A.shape[0] - y1, x1 - x0, y1 - y0]   # 换成自上而下的坐标
            assert rects.get(i, rect) == rect, f'座位 {i} 白天黑夜的轮廓不一样：{rects[i]} vs {rect}'
            rects[i] = rect
            bpy.data.objects.remove(b, do_unlink=True)
        L = L or layout(cam, [rects[0], rects[1]])

    # 长出来的东西：白天黑夜各一块（夜里带光，范围大一点），点它的提示挂在东西本身的顶上
    L['grow'] = {k: {'day': grow['day'][k]['rect'], 'night': grow['night'][k]['rect'], 'tip': grow['day'][k]['tip']} for k, _ in GROW}
    with open(os.path.join(OUT, 'layout.js'), 'w') as f:
        f.write('// 由 room/scenes/island.py 生成，别手改。坐标是 bg-*.webp 里的像素。\n')
        f.write('export default ' + json.dumps(L, ensure_ascii=False) + ';\n')
    print('ISLAND done', os.path.abspath(OUT))


if __name__ == '__main__':
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    OUT = argv[1] if len(argv) > 1 else OUT
    RES_X = int(argv[2]) if len(argv) > 2 else RES_X
    os.makedirs(OUT, exist_ok=True)
    render_island()
