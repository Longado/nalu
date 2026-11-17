# 两人房间主场景的三个美术方向概念图（只出图，不动 render.py，不进网页）。
# 用法：blender -b -P room/scenes/concepts.py -- <Furniture Kit 的 glb 目录> <输出目录> [方向，如 1,2,3] [模式，day 或 day,night]
# 三个方向各是一种空间想法；镜头沿用 scripts/office/render.py 的右前方 26° 正交斜视，
# 墙、人、名牌、便签、气泡网页都叠在图上，所以每张图都留了空地。
# 每张图旁边写一份 layout-N.json（图里的像素坐标），跟 layout.js 同一个思路。
import bpy, sys, os, json, math, time, mathutils
from bpy_extras.object_utils import world_to_camera_view

argv = sys.argv[sys.argv.index('--') + 1:]
KIT = argv[0].rstrip('/') + '/'
OUT = argv[1]
WHICH = [int(n) for n in (argv[2] if len(argv) > 2 else '1,2,3').split(',')]
MODES = (argv[3] if len(argv) > 3 else 'day').split(',')
os.makedirs(OUT, exist_ok=True)

RES_X = 2000
AZIM, ELEV = -26.0, 26.0          # 同 render.py：相机在右前方，偏 26°，俯角 26°
BODY_R = 0.17                     # Agent 身子半径（同 render.py）

# 模型的包围盒（探针量出来的，单位米），用来按脚印中心摆放：(下角, 上角)
DIMS = {
    'desk': ((-0.01, -0.012), (0.724, 0.38)), 'chairDesk': ((0, 0), (0.335, 0.314)), 'laptop': ((0, 0), (0.264, 0.24)),
    'table': ((0, 0), (0.841, 0.447)), 'tableCloth': ((0, 0), (0.841, 0.447)),
    'bookcaseOpen': ((0, 0), (0.4, 0.25)), 'bookcaseClosedWide': ((0, 0), (0.8, 0.25)), 'books': ((0, 0), (0.15, 0.094)),
    'pottedPlant': ((-0.106, -0.121), (0.106, 0.121)), 'plantSmall1': ((-0.047, -0.047), (0.047, 0.047)),
    'plantSmall2': ((-0.047, -0.047), (0.047, 0.047)), 'plantSmall3': ((-0.047, -0.047), (0.047, 0.047)),
    'lampRoundFloor': ((-0.016, -0.028), (0.136, 0.148)), 'lampSquareTable': ((0, 0), (0.12, 0.12)),
    'lampRoundTable': ((-0.016, -0.028), (0.136, 0.148)),
    'rugRound': ((0, 0), (0.92, 0.92)), 'rugRectangle': ((0, 0), (1.57, 0.92)), 'rugSquare': ((0, 0), (0.904, 0.92)),
    'loungeChair': ((0, 0), (0.49, 0.41)), 'sideTable': ((-0.01, -0.01), (0.524, 0.21)), 'radio': ((0, 0), (0.315, 0.098)),
    'cardboardBoxClosed': ((0, 0), (0.212, 0.212)), 'bear': ((0, 0), (0.39, 0.248)),
}

KINDS = {'claude': '#D97757', 'codex': '#26262A', 'web': '#B9B6AE', 'agent': '#566B7A'}   # 同 render.py 的 Agent 颜色


# ---------------------------------------------------------------- 基础工具（照 render.py 抄来的，加了哑光和中心摆放）
def lin(h):
    h = h.lstrip('#')
    return tuple((int(h[i:i + 2], 16) / 255) ** 2.2 for i in (0, 2, 4)) + (1,)


def material(name, hexcol, rough=0.8, emit=0.0, spec=0.2):
    m = bpy.data.materials.new(name); m.use_nodes = True
    pb = m.node_tree.nodes['Principled BSDF']
    pb.inputs['Base Color'].default_value = lin(hexcol); pb.inputs['Roughness'].default_value = rough
    pb.inputs['Specular IOR Level'].default_value = spec
    if emit:
        pb.inputs['Emission Color'].default_value = lin(hexcol); pb.inputs['Emission Strength'].default_value = emit
    return m


def load(name, loc=(0, 0, 0), rot=0.0, scale=1.0):
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=KIT + name + '.glb')
    new = [o for o in bpy.data.objects if o not in before]
    root = bpy.data.objects.new(name, None); bpy.context.scene.collection.objects.link(root)
    for o in new:
        if o.parent is None:
            o.parent = root
    root.location = loc; root.rotation_euler[2] = math.radians(rot)
    root.scale = scale if isinstance(scale, tuple) else (scale,) * 3
    return [o for o in new if o.type == 'MESH']


def paint(meshes, table):
    for o in meshes:
        for slot in o.material_slots:
            n = slot.material.name.split('.')[0] if slot.material else ''
            if n in table:
                slot.material = table[n]


def furn(name, cx, cy, z=0.0, rot=0.0, s=1.0, table=None):
    """按脚印中心 (cx, cy) 摆一件 Kenney 家具，绕中心转 rot 度，整体放大 s 倍。"""
    (x0, y0), (x1, y1) = DIMS[name]
    ccx, ccy = (x0 + x1) / 2, (y0 + y1) / 2
    r = math.radians(rot); c, sn = math.cos(r), math.sin(r)
    ms = load(name, (cx - s * (c * ccx - sn * ccy), cy - s * (sn * ccx + c * ccy), z), rot, s)
    if table:
        paint(ms, table)
    return ms


class Frame:
    """一个工位的局部坐标：原点在桌子中心，转 rot 度，放大 s 倍。rot>0 时人朝 +x 方向偏。"""

    def __init__(self, cx, cy, rot=0.0, s=1.0, z0=0.0):
        self.cx, self.cy, self.rot, self.s, self.z0 = cx, cy, rot, s, z0

    def w(self, lx, ly):
        r = math.radians(self.rot)
        return (self.cx + self.s * (math.cos(r) * lx - math.sin(r) * ly), self.cy + self.s * (math.sin(r) * lx + math.cos(r) * ly))

    def put(self, name, lx, ly, lz=0.0, rot=0.0, table=None):
        wx, wy = self.w(lx, ly)
        return furn(name, wx, wy, self.z0 + self.s * lz, self.rot + rot, self.s, table)


def box(size, loc, mat, bevel=0.01, rot=0.0, roty=0.0, seg=3, smooth=False):
    bpy.ops.mesh.primitive_cube_add(size=1, location=(0, 0, 0))
    o = bpy.context.active_object; o.scale = size
    bpy.ops.object.transform_apply(scale=True)
    o.location = loc   # 先在原点烘焙缩放再挪位置，否则旋转会绕世界原点
    o.rotation_euler = (0, math.radians(roty), math.radians(rot))
    if bevel:
        b = o.modifiers.new('bv', 'BEVEL'); b.width = min(bevel, 0.48 * min(size)); b.segments = seg
        if smooth:
            b.harden_normals = True
    if smooth:
        bpy.ops.object.shade_smooth()
    o.data.materials.append(mat)
    return o


def cyl(r, h, loc, mat, bevel=0.0, verts=40, rotx=0.0, roty=0.0, smooth=True):
    """圆柱，loc 是几何中心。"""
    bpy.ops.mesh.primitive_cylinder_add(radius=r, depth=h, vertices=verts, location=loc)
    o = bpy.context.active_object
    o.rotation_euler = (math.radians(rotx), math.radians(roty), 0)
    if bevel:
        b = o.modifiers.new('bv', 'BEVEL'); b.width = min(bevel, 0.48 * min(r, h / 2)); b.segments = 4
        if smooth:
            b.harden_normals = True
    if smooth:
        bpy.ops.object.shade_smooth()
    o.data.materials.append(mat)
    return o


def ball(r, loc, mat, scale=(1, 1, 1), sub=3, flat=False):
    bpy.ops.mesh.primitive_ico_sphere_add(radius=r, subdivisions=sub, location=loc)
    o = bpy.context.active_object; o.scale = scale
    if flat:
        bpy.ops.object.shade_flat()
    else:
        bpy.ops.object.shade_smooth()
    o.data.materials.append(mat)
    return o


def uvball(r, loc, mat, scale=(1, 1, 1)):
    bpy.ops.mesh.primitive_uv_sphere_add(radius=r, location=loc, segments=48, ring_count=24)
    o = bpy.context.active_object; o.scale = scale
    bpy.ops.object.shade_smooth()
    o.data.materials.append(mat)
    return o


def string(p0, p1, sag, mat, r=0.006, n=24):
    """两点之间一根下垂的线（抛物线近似）。"""
    cu = bpy.data.curves.new('str', 'CURVE'); cu.dimensions = '3D'; cu.bevel_depth = r; cu.bevel_resolution = 2
    sp = cu.splines.new('POLY'); sp.points.add(n)
    for i in range(n + 1):
        t = i / n
        pt = [p0[k] + (p1[k] - p0[k]) * t for k in range(3)]
        pt[2] -= sag * 4 * t * (1 - t)
        sp.points[i].co = (pt[0], pt[1], pt[2], 1)
    o = bpy.data.objects.new('str', cu); bpy.context.scene.collection.objects.link(o)
    o.data.materials.append(mat)
    return o


def agent(fr, lx, ly, lz, kind, M, rot=0.0, r=BODY_R):
    """Agent 的占位身子（形状跟 render.py 的 body 一致），眼睛是占位，网页会按神态叠真的。"""
    wx, wy = fr.w(lx, ly); z = fr.z0 + fr.s * lz; R = r * fr.s
    phi = math.radians(fr.rot + rot)
    if kind == 'claude':
        o = uvball(R, (wx, wy, z), M['body-claude'], (1.0, 0.88, 0.94))
    else:
        o = box((R * 1.8, R * 1.55, R * 1.76), (wx, wy, z), M['body-codex'], R * 0.5, seg=6, smooth=True)
    o.rotation_euler[2] = phi
    f = (math.sin(phi), -math.cos(phi)); p = (math.cos(phi), math.sin(phi))
    eye = M['eye-dark'] if kind == 'claude' else M['eye-light']
    for sgn in (-1, 1):
        e = uvball(R * 0.13, (wx + f[0] * R * 0.86 + p[0] * sgn * R * 0.36, wy + f[1] * R * 0.86 + p[1] * sgn * R * 0.36, z + R * 0.1), eye, (1, 0.6, 1.25))
        e.rotation_euler[2] = phi
    return (wx, wy, z)


def std_tables(M, night):
    glass = material('glass', '#CFE3EE' if not night else '#22304C', 0.2, 0.25 if not night else 0.9)
    lamp = material('lampm', '#F6E7BE', 0.5, 0.3 if not night else 3.0)
    wall = {'_defaultMat': M['wall'], 'wood': M['trim'], 'metalDark': M['trim'], 'glass': glass}
    side = {'_defaultMat': M['wall2'], 'wood': M['trim'], 'metalDark': M['trim']}
    books = {'carpetDarker': M['b1'], 'carpetWhite': M['page'], 'metal': M['b2'], 'plant': M['b3']}
    furn_t = {'wood': M['wood'], 'metal': M['metal'], 'metalDark': M['dark'], 'metalMedium': M['mid'], 'carpet': M['chair'],
              'carpetDarker': M['rug2'], 'carpetWhite': M['page'], 'plant': M['plant'], 'woodDark': M['trim'],
              'carpetBlue': M['chair'], 'lamp': lamp, '_defaultMat': M['wood']}
    return wall, side, books, furn_t


def night_pal(p):
    out = {}
    for k, v in p.items():
        h = v.lstrip('#'); c = [int(h[i:i + 2], 16) for i in (0, 2, 4)]
        k2 = [min(255, int(c[0] * 0.38 + 6)), min(255, int(c[1] * 0.40 + 10)), min(255, int(c[2] * 0.50 + 26))]
        out[k] = '#%02X%02X%02X' % tuple(k2)
    return out


def materials(pal, rough=0.8, spec=0.2):
    M = {k: material(k, v, rough, spec=spec) for k, v in pal.items()}
    M['body-claude'] = material('body-claude', KINDS['claude'], 0.55)
    M['body-codex'] = material('body-codex', KINDS['codex'], 0.55)
    M['eye-dark'] = material('eye-dark', '#1B1B1A', 0.4)
    M['eye-light'] = material('eye-light', '#F3F1EA', 0.4, 0.3)
    return M


def pl(name, x, y, z=0.0):
    return (x, y, z)


# ---------------------------------------------------------------- 方向一：双桌斜对着坐，中间一张共用大桌
PAL1 = {'wall': '#F2E9DB', 'wall2': '#E9DDC9', 'trim': '#DCCBB0', 'floor': '#B59C7E', 'rug': '#B3C3C6', 'rug2': '#98ADB2',
        'wood': '#E8D3AE', 'metal': '#B4B0A8', 'dark': '#3B3A37', 'mid': '#8A867E', 'chair': '#5E6B73', 'plant': '#79A383',
        'page': '#FBF7EE', 'frame': '#CFC6B7', 'b1': '#B4664C', 'b2': '#5D7A8C', 'b3': '#8AA37E', 'cork': '#CDA570',
        'corkframe': '#8A6745', 'cover': '#B8664B', 'rugB': '#D3AB98', 'note1': '#F3D77A', 'note2': '#E9A08B', 'note3': '#9CC3A6',
        'cup': '#F1E9DB', 'cup2': '#C77B5E', 'pouf': '#C77B5E', 'pouf2': '#7E9AA3'}


def build1(pal, night):
    M = materials(pal)
    wall, side, books, ft = std_tables(M, night)
    W, D, HZ, S = 6, 3, 1.2, 1.35
    for i in range(W):
        for j in range(D):
            paint(load('floorFull', (i, j, -0.05)), {'wood': M['floor']})
        paint(load('wallWindow' if i in (1, 4) else 'wall', (i, D, 0), scale=(1, 1, HZ)), wall)
    for j in range(D):
        paint(load('wall', (0, j + 1, 0), rot=-90, scale=(1, 1, HZ)), side)
    # 地毯：中间一张圆毯托住共用大桌，两张桌子下各一块方毯
    furn('rugRound', 3.0, 1.2, 0, 0, 2.0, {'carpet': M['rug'], 'carpetDarker': M['rug2']})
    furn('rugSquare', 1.5, 1.95, 0, 26, 1.8, {'carpet': M['rugB'], 'carpetDarker': M['rugB']})
    furn('rugSquare', 4.5, 1.95, 0, -26, 1.8, {'carpet': M['rugB'], 'carpetDarker': M['rugB']})
    # 两个工位，各自朝中间偏 28°
    fa, fb = Frame(1.45, 2.1, 26, S), Frame(4.55, 2.1, -26, S)
    heads = []
    for fr, kind in ((fa, 'claude'), (fb, 'codex')):
        fr.put('desk', 0, 0, 0, table=ft)
        fr.put('chairDesk', 0.01, 0.393, 0, table=ft)
        fr.put('laptop', -0.025, -0.004, 0.384, 180, table=ft)
        heads.append(agent(fr, 0.01, 0.416, 0.5, kind, M))
    fa.put('plantSmall2', 0.28, 0.0, 0.384, table=ft)
    fb.put('lampSquareTable', 0.27, 0.05, 0.384, table=ft)
    # 共用大桌 + 摊开的大笔记本（文档）
    TX, TY, TS = 3.0, 1.15, 1.8
    furn('table', TX, TY, 0, 0, TS, ft)
    tz = 0.327 * TS
    box((0.92, 0.6, 0.03), (TX, TY, tz + 0.015), M['cover'], 0.012)
    box((0.42, 0.54, 0.045), (TX - 0.22, TY, tz + 0.05), M['page'], 0.01)
    box((0.42, 0.54, 0.045), (TX + 0.22, TY, tz + 0.05), M['page'], 0.01)
    box((0.04, 0.56, 0.05), (TX, TY, tz + 0.055), M['cover'], 0.01)
    box((0.28, 0.36, 0.035), (TX + 0.68, TY - 0.1, tz + 0.02), M['page'], 0.006, rot=8)
    cyl(0.06, 0.11, (TX - 0.6, TY + 0.15, tz + 0.055), M['cup2'])
    furn('lampSquareTable', TX - 0.62, TY - 0.1, tz, 0, 1.5, ft)
    # 后墙软木板（事项）：中间留空给便签
    bx, bz = 3.0, 0.95
    box((1.9, 0.03, 0.95), (bx, D - 0.03, bz), M['cork'], 0.01)
    box((2.0, 0.05, 1.05), (bx, D - 0.045, bz), M['corkframe'], 0.01)
    box((1.9, 0.03, 0.95), (bx, D - 0.065, bz), M['cork'], 0.008)
    for (dx, dz, c, rr) in ((-0.78, 0.36, 'note1', 6), (-0.55, 0.38, 'note2', -4), (0.76, -0.33, 'note3', 5), (0.5, -0.36, 'note1', -7)):
        box((0.15, 0.006, 0.15), (bx + dx, D - 0.088, bz + dz), M[c], 0.002, roty=rr)
    # 左墙书架、墙角绿植、落地灯
    sx = 0.04 + 1.3 * 0.125
    furn('bookcaseOpen', sx, 1.05, 0, -90, 1.3, ft)
    for z in (0.02, 0.3, 0.58):
        for n in range(2):
            furn('books', 0.04 + 0.03 + 0.047 * 1.3, 1.05 + 1.3 * (0.055 - n * 0.16), 1.3 * (z + 0.035), -90, 1.3, books)
    furn('pottedPlant', 0.3, 1.95, 0, 0, 1.5, ft)
    furn('pottedPlant', 5.72, 2.72, 0, 0, 1.6, ft)
    furn('lampRoundFloor', 0.35, 0.3, 0, 0, 1.4, ft)
    # 耳语角：右前一张小圆桌、两杯茶、两个蒲团
    nx, ny = 5.0, 0.62
    cyl(0.3, 0.04, (nx, ny, 0.46), M['wood'], 0.01)
    cyl(0.05, 0.4, (nx, ny, 0.25), M['wood'])
    cyl(0.17, 0.03, (nx, ny, 0.015), M['wood'])
    cyl(0.055, 0.1, (nx - 0.1, ny + 0.02, 0.53), M['cup'], 0.01)
    cyl(0.055, 0.1, (nx + 0.1, ny - 0.02, 0.53), M['cup2'], 0.01)
    cyl(0.23, 0.22, (nx - 0.62, ny + 0.05, 0.11), M['pouf'], 0.05)
    cyl(0.23, 0.22, (nx + 0.6, ny - 0.05, 0.11), M['pouf2'], 0.05)
    anchors = {'agentA': heads[0], 'agentB': heads[1], 'board': [(bx - 0.9, D - 0.1, bz + 0.4), (bx + 0.9, D - 0.1, bz + 0.4), (bx - 0.9, D - 0.1, bz - 0.4)],
               'docs': (TX, TY, tz + 0.06), 'whisper': (nx, ny, 0.55)}
    lamps = [(0.35, 0.3, 1.0, 90), (4.9, 2.3, 0.8, 40), (2.4, 1.05, 0.95, 30)] if night else []
    return anchors, lamps


# ---------------------------------------------------------------- 方向二：块面微缩，浮空小岛上被剖开的小屋
PAL2 = {'wall': '#F1E7D3', 'wall2': '#E9DDC5', 'cap': '#C4694D', 'floor': '#E6D6B6', 'plank': '#D3BD95', 'wood': '#B58660',
        'woodD': '#8A634A', 'grass': '#A3B16F', 'grass2': '#93A361', 'soil': '#9A6E50', 'soil2': '#85593F', 'soil3': '#744E39',
        'terra': '#C4694D', 'cream': '#F6EEDD', 'olive': '#85935A', 'olive2': '#75854D', 'olive3': '#98A468', 'mustard': '#E2B04A',
        'dark': '#3A3A3D', 'glass': '#BFD8DA', 'rug': '#A4AE74', 'stone': '#C9C0AC', 'cloud': '#FBF7EE', 'rock': '#B3A892',
        'coral': '#D98A6E', 'sky': '#BFD8DA'}


def cbox(M, size, loc, mat, bevel=0.06):
    return box(size, loc, M[mat], bevel, seg=4, smooth=True)


def build2(pal, night):
    M = materials(pal, rough=1.0, spec=0.0)
    glass = material('glassb', '#BFD8DA' if not night else '#22304C', 0.5, 0.25 if not night else 1.2, spec=0.0)
    RW, RD, H = 4.6, 3.4, 1.75
    # 岛：草皮 + 三层往下收的土块
    cbox(M, (7.0, 5.4, 0.3), (3.0, 1.4, -0.31), 'grass', 0.12)
    cbox(M, (6.8, 5.2, 0.65), (3.0, 1.4, -0.78), 'soil', 0.14)
    cbox(M, (5.6, 4.0, 0.7), (3.0, 1.4, -1.45), 'soil2', 0.16)
    cbox(M, (4.0, 2.6, 0.6), (3.0, 1.4, -2.1), 'soil3', 0.16)
    cbox(M, (1.9, 1.2, 0.5), (3.0, 1.4, -2.55), 'soil3', 0.14)
    # 屋子地板（凸出草皮一点）+ 木地板条纹
    cbox(M, (RW, RD, 0.3), (RW / 2, RD / 2, -0.15), 'floor', 0.07)
    for k in range(6):
        box((RW - 0.1, 0.012, 0.012), (RW / 2, 0.45 + k * 0.5, 0.006), M['plank'], 0.002)
    # 墙：左墙开一扇窗，后墙整面（中间挂事项板）
    T = 0.22
    def lwall(y0, y1, z0, z1):
        cbox(M, (T, y1 - y0, z1 - z0), (-T / 2, (y0 + y1) / 2, (z0 + z1) / 2), 'wall', 0.04)
    lwall(0, 1.45, 0, H); lwall(2.45, RD + T, 0, H); lwall(1.45, 2.45, 0, 0.78); lwall(1.45, 2.45, 1.48, H)
    cbox(M, (RW + T, T, H), ((RW - T) / 2, RD + T / 2, H / 2), 'wall2', 0.04)
    cbox(M, (T + 0.1, RD + T + 0.1, 0.12), (-T / 2, (RD + T) / 2 - 0.05, H + 0.03), 'cap', 0.04)
    cbox(M, (RW + T + 0.1, T + 0.1, 0.12), ((RW - T) / 2 + 0.05, RD + T / 2, H + 0.03), 'cap', 0.04)
    cbox(M, (0.1, 1.2, 0.07), (-0.04, 1.95, 0.76), 'wood', 0.02); cbox(M, (0.1, 1.2, 0.07), (-0.04, 1.95, 1.5), 'wood', 0.02)
    cbox(M, (0.1, 0.07, 0.8), (-0.04, 1.4, 1.14), 'wood', 0.02); cbox(M, (0.1, 0.07, 0.8), (-0.04, 2.5, 1.14), 'wood', 0.02)
    box((0.05, 1.0, 0.7), (-0.02, 1.95, 1.13), glass, 0.0)
    # 圆形树桩共用桌 + 摊开的大书（文档）
    cyl(1.35, 0.03, (2.3, 1.2, 0.015), M['rug'], 0.01)
    cyl(0.18, 0.4, (2.3, 1.2, 0.2), M['woodD'], 0.03)
    cyl(0.82, 0.14, (2.3, 1.2, 0.46), M['wood'], 0.05)
    for rr in (0.62, 0.42):
        cyl(rr, 0.01, (2.3, 1.2, 0.535), M['woodD'], 0, verts=48)
        cyl(rr - 0.025, 0.012, (2.3, 1.2, 0.538), M['wood'], 0, verts=48)
    bz = 0.54
    cbox(M, (1.12, 0.78, 0.06), (2.3, 1.2, bz + 0.03), 'terra', 0.03)
    cbox(M, (0.52, 0.7, 0.1), (2.3 - 0.27, 1.2, bz + 0.1), 'cream', 0.04)
    cbox(M, (0.52, 0.7, 0.1), (2.3 + 0.27, 1.2, bz + 0.1), 'cream', 0.04)
    cbox(M, (0.06, 0.74, 0.14), (2.3, 1.2, bz + 0.1), 'terra', 0.025)
    cyl(0.28, 0.3, (1.0, 0.75, 0.15), M['wood'], 0.05)
    cyl(0.28, 0.3, (3.7, 0.75, 0.15), M['wood'], 0.05)
    # 两个工位，贴着后墙，各自一张块面桌、椅子、笔记本、坐着的 Agent
    heads = []
    for cx, kind in ((1.0, 'claude'), (3.6, 'codex')):
        fa = Frame(cx, 2.4, 0, 1.0)
        cy = 2.4
        cbox(M, (1.3, 0.62, 0.14), (cx, cy, 0.65), 'wood', 0.05)
        cbox(M, (0.16, 0.56, 0.58), (cx - 0.52, cy, 0.29), 'woodD', 0.04)
        cbox(M, (0.46, 0.56, 0.58), (cx + 0.38, cy, 0.29), 'woodD', 0.04)
        cbox(M, (0.4, 0.02, 0.18), (cx + 0.38, cy - 0.285, 0.38), 'wood', 0.01)
        cbox(M, (0.4, 0.28, 0.04), (cx - 0.38, cy + 0.0, 0.74), 'dark', 0.015)
        box((0.4, 0.03, 0.2), (cx - 0.38, cy + 0.15, 0.83), M['dark'], 0.012, roty=0, smooth=True)
        cbox(M, (0.46, 0.42, 0.1), (cx, cy + 0.62, 0.36), 'olive' if kind == 'claude' else 'terra', 0.05)
        cbox(M, (0.2, 0.2, 0.3), (cx, cy + 0.62, 0.17), 'woodD', 0.04)
        cbox(M, (0.46, 0.09, 0.5), (cx, cy + 0.84, 0.64), 'olive' if kind == 'claude' else 'terra', 0.05)
        heads.append(agent(fa, 0, 0.62, 0.78, kind, M, r=0.27))
    # 后墙事项板：木板、三道横木条、几张挂牌
    bx, bzz = 2.3, 1.14
    cbox(M, (1.9, 0.08, 0.95), (bx, RD - 0.04, bzz), 'wood', 0.03)
    for k in (-1, 0, 1):
        cbox(M, (1.82, 0.05, 0.05), (bx, RD - 0.09, bzz + k * 0.3), 'woodD', 0.015)
    for (dx, dz, c) in ((-0.72, 0.3, 'mustard'), (-0.5, 0.31, 'cream'), (0.7, -0.3, 'coral'), (0.5, -0.29, 'olive3')):
        cbox(M, (0.17, 0.02, 0.2), (bx + dx, RD - 0.1, bzz + dz), c, 0.01)
    # 左墙书架：背板、两侧板、三层搁板，书块摆在搁板上
    cbox(M, (0.06, 0.86, 1.3), (0.03, 0.62, 0.65), 'woodD', 0.02)
    for yy in (0.2, 1.04):
        cbox(M, (0.4, 0.06, 1.3), (0.2, yy, 0.65), 'wood', 0.02)
    for zz in (0.03, 0.45, 0.87, 1.29):
        cbox(M, (0.4, 0.9, 0.06), (0.2, 0.62, zz), 'wood', 0.02)
    for k, zz in enumerate((0.06, 0.48, 0.9)):
        for n, c in enumerate(('terra', 'olive', 'mustard', 'cream', 'coral')):
            hh = 0.26 + 0.05 * ((n + k) % 3)
            cbox(M, (0.2, 0.1, hh), (0.2, 0.3 + n * 0.13, zz + hh / 2), c, 0.02)
    # 屋内绿植（后右角）
    cyl(0.2, 0.3, (0.58, 1.78, 0.15), M['terra'], 0.05)
    ball(0.3, (0.58, 1.78, 0.52), M['olive2'], (1, 1, 1.05), sub=2, flat=True)
    # 屋外：右侧一棵树、一棵小树、灌木、花
    def tree(x, y, tr, fr_):
        cyl(0.17 * tr, 1.2 * tr, (x, y, -0.15 + 0.6 * tr), M['woodD'], 0.02)
        ball(0.95 * tr, (x, y, 1.45 * tr), M['olive2'], (1, 1, 0.95), sub=2, flat=True)
        ball(0.7 * tr, (x - 0.55 * tr, y - 0.15 * tr, 1.2 * tr), M['olive'], sub=2, flat=True)
        ball(0.62 * tr, (x + 0.5 * tr, y + 0.1 * tr, 1.8 * tr), M['olive3'], sub=2, flat=True)
    tree(5.75, 2.9, 0.95, 0)
    tree(6.0, 0.9, 0.55, 0)
    for (x, y, rr) in ((-0.05, -0.55, 0.3), (0.45, -0.75, 0.22), (4.9, 3.8, 0.3), (-0.1, 3.9, 0.3), (6.3, 3.9, 0.26)):
        ball(rr, (x, y, rr * 0.6 - 0.16), M['olive'] if rr > 0.28 else M['olive2'], sub=2, flat=True)
    for k, (x, y) in enumerate(((1.0, -0.6), (1.35, -0.8), (1.7, -0.55), (2.1, -0.85))):
        cyl(0.012, 0.18, (x, y, -0.05), M['olive2'], 0, verts=8, smooth=False)
        ball(0.06, (x, y, 0.07), M['mustard'] if k % 2 else M['coral'], sub=1, flat=True)
    # 信箱（耳语）：立在右前草地上，旗子竖着
    mx, my = 5.1, -0.45
    cbox(M, (0.13, 0.13, 0.8), (mx, my, 0.24), 'woodD', 0.03)
    cbox(M, (0.52, 0.34, 0.3), (mx, my, 0.78), 'terra', 0.1)
    cyl(0.17, 0.52, (mx, my, 0.93), M['terra'], 0.0, rotx=0, roty=90)
    cbox(M, (0.03, 0.02, 0.2), (mx + 0.28, my, 0.92), 'wood', 0.008)
    cbox(M, (0.02, 0.1, 0.12), (mx + 0.3, my - 0.06, 1.08), 'mustard', 0.008)
    cbox(M, (0.3, 0.02, 0.05), (mx, my - 0.18, 0.76), 'cream', 0.01)
    for k, (x, y) in enumerate(((4.9, 0.05), (4.7, 0.4))):   # 汀步石
        cbox(M, (0.34, 0.3, 0.04), (x - 0.0, y - 0.15, -0.14), 'stone', 0.03)
    for (x, y, sx) in ((5.9, -0.7, 0.3), (-0.2, 4.0, 0.2)):
        ball(sx, (x, y, sx * 0.4 - 0.15), M['rock'], (1, 0.85, 0.7), sub=1, flat=True)
    # 云（块面）
    for (x, y, z, k) in ((-0.4, 3.9, 2.6, 0.8), (6.9, 2.0, 2.4, 0.6)):
        for dx, dz, rr in ((0, 0, 0.45), (0.5, 0.1, 0.38), (-0.5, -0.05, 0.34), (0.15, 0.25, 0.32)):
            ball(rr * k, (x + dx * k, y, z + dz * k), M['cloud'], (1.2, 1, 0.8), sub=2, flat=True).visible_shadow = False   # 云不往树上投影
    # 岛下的软影子，让它浮起来；不参与构图范围
    m = bpy.data.materials.new('shadowdisc'); m.use_nodes = True; nt = m.node_tree; nt.nodes.clear()
    out = nt.nodes.new('ShaderNodeOutputMaterial'); mix = nt.nodes.new('ShaderNodeMixShader')
    tr = nt.nodes.new('ShaderNodeBsdfTransparent'); em = nt.nodes.new('ShaderNodeEmission'); em.inputs[0].default_value = lin('#6F5F4A' if not night else '#000000'); em.inputs[1].default_value = 1
    gr = nt.nodes.new('ShaderNodeTexGradient'); gr.gradient_type = 'SPHERICAL'
    tc = nt.nodes.new('ShaderNodeTexCoord'); mp = nt.nodes.new('ShaderNodeMapping')
    mp.inputs['Location'].default_value = (-1, -1, 0); mp.inputs['Scale'].default_value = (2, 2, 1)
    ramp = nt.nodes.new('ShaderNodeValToRGB'); ramp.color_ramp.elements[0].position = 0.0; ramp.color_ramp.elements[0].color = (0, 0, 0, 1)
    ramp.color_ramp.elements[1].position = 1.0; ramp.color_ramp.elements[1].color = (0.32, 0.32, 0.32, 1)
    nt.links.new(tc.outputs['UV'], mp.inputs['Vector']); nt.links.new(mp.outputs['Vector'], gr.inputs['Vector'])
    nt.links.new(gr.outputs['Fac'], ramp.inputs['Fac']); nt.links.new(ramp.outputs['Color'], mix.inputs['Fac'])
    nt.links.new(tr.outputs[0], mix.inputs[1]); nt.links.new(em.outputs[0], mix.inputs[2]); nt.links.new(mix.outputs[0], out.inputs['Surface'])
    m.surface_render_method = 'BLENDED'
    bpy.ops.mesh.primitive_plane_add(size=1, location=(3.0, 1.4, -3.0))
    sd = bpy.context.active_object; sd.name = 'shadow'; sd.scale = (5.4, 4.4, 1)
    sd.data.materials.append(m); sd.visible_shadow = False
    anchors = {'agentA': heads[0], 'agentB': heads[1], 'board': [(bx - 0.9, RD - 0.12, bzz + 0.4), (bx + 0.9, RD - 0.12, bzz + 0.4), (bx - 0.9, RD - 0.12, bzz - 0.4)],
               'docs': (2.3, 1.2, 0.66), 'whisper': (mx, my, 0.95)}
    lamps = [(mx - 0.3, my - 0.25, 0.7, 25), (2.3, 1.2, 1.5, 160), (1.0, 2.2, 1.4, 90), (3.6, 2.2, 1.4, 90)] if night else []
    return anchors, lamps


# ---------------------------------------------------------------- 方向三：三开间——左右各一间私人小屋，中间是共用天井
PAL3 = {'wall': '#E7E8DE', 'wall2': '#DCDFD2', 'trim': '#CDBFA6', 'floor': '#B09274', 'tile': '#BCC8C0', 'tile2': '#A8B7AF',
        'rug': '#E3B55F', 'rug2': '#C98B49', 'rugB': '#C9705A', 'wood': '#E4CCA5', 'metal': '#B4B0A8', 'dark': '#3B3A37',
        'mid': '#8A867E', 'chair': '#5F7A78', 'plant': '#6F9C7B', 'page': '#FBF8EF', 'frame': '#B79B72', 'b1': '#C9705A',
        'b2': '#5D7A8C', 'b3': '#D9A441', 'slate': '#3D4B43', 'cover': '#5D7A8C', 'can': '#C8C6BC', 'string': '#E9E2D0',
        'note1': '#F3D77A', 'note2': '#E9A08B', 'note3': '#BFE0CC', 'post': '#9C7A52'}


def build3(pal, night):
    M = materials(pal)
    wall, side, books, ft = std_tables(M, night)
    W, D, HZ, S = 7, 3, 1.2, 1.3
    for i in range(W):
        zone = 'tile' if 2 <= i <= 4 else 'floor'
        for j in range(D):
            t = M['tile'] if (zone == 'tile' and (i + j) % 2 == 0) else M['tile2'] if zone == 'tile' else M['floor']
            paint(load('floorFull', (i, j, -0.05)), {'wood': t})
        paint(load('wallWindow' if i in (1, 5) else 'wall', (i, D, 0), scale=(1, 1, HZ)), wall)
    for j in range(D):
        paint(load('wall', (0, j + 1, 0), rot=-90, scale=(1, 1, HZ)), side)
    # 两道矮隔墙：把天井和两间小屋隔开，前端留一米宽的门口
    for px_ in (2.0, 5.0):
        box((0.12, 2.0, 0.5), (px_, 2.0, 0.25), M['trim'], 0.02)
        box((0.18, 2.0, 0.05), (px_, 2.0, 0.52), M['frame'], 0.015)
    # 天井：圆毯托共用桌、桌上摊开的文档
    furn('rugRound', 3.5, 1.2, 0, 0, 2.5, {'carpet': M['rug'], 'carpetDarker': M['rug2']})
    furn('tableCloth', 3.5, 1.2, 0, 0, 2.2, {'carpet': M['rugB'], 'wood': M['wood']})
    tz = 0.327 * 2.2
    box((0.9, 0.58, 0.03), (3.45, 1.2, tz + 0.015), M['cover'], 0.012)
    box((0.42, 0.52, 0.04), (3.45 - 0.22, 1.2, tz + 0.045), M['page'], 0.01)
    box((0.42, 0.52, 0.04), (3.45 + 0.22, 1.2, tz + 0.045), M['page'], 0.01)
    box((0.3, 0.38, 0.03), (4.05, 1.05, tz + 0.015), M['page'], 0.006, rot=-9)
    furn('lampSquareTable', 2.85, 1.35, tz, 0, 1.6, ft)
    furn('pottedPlant', 4.6, 2.7, 0, 0, 1.7, ft)
    # 天井后墙：石板黑板（事项），下方留一道线的位置
    bx, bz = 3.6, 1.08
    box((2.3, 0.04, 0.8), (bx, D - 0.03, bz), M['frame'], 0.01)
    box((2.18, 0.03, 0.68), (bx, D - 0.06, bz), M['slate'], 0.006)
    box((1.8, 0.06, 0.03), (bx, D - 0.09, bz - 0.36), M['frame'], 0.008)
    for (dx, dz, c, rr) in ((-0.9, 0.22, 'note1', 5), (0.85, -0.15, 'note2', -6)):
        box((0.14, 0.006, 0.14), (bx + dx, D - 0.078, bz + dz), M[c], 0.002, roty=rr)
    # 两间小屋：桌椅 + Agent，朝天井偏 16°
    fa, fb = Frame(1.2, 2.1, 16, S), Frame(5.8, 2.1, -16, S)
    heads = []
    for fr, kind in ((fa, 'claude'), (fb, 'codex')):
        fr.put('desk', 0, 0, 0, table=ft)
        fr.put('chairDesk', 0.01, 0.393, 0, table=ft)
        fr.put('laptop', -0.025, -0.004, 0.384, 180, table=ft)
        heads.append(agent(fr, 0.01, 0.416, 0.5, kind, M))
    furn('rugRectangle', 1.0, 1.55, 0, 0, 0.95, {'carpet': M['rugB'], 'carpetDarker': M['rugB']})
    furn('rugRectangle', 6.0, 1.55, 0, 0, 0.95, {'carpet': M['rug'], 'carpetDarker': M['rug2']})
    # A 屋：左墙书架、落地灯；B 屋：矮柜、绿植
    furn('bookcaseOpen', 0.04 + 1.3 * 0.125, 1.15, 0, -90, 1.3, ft)
    for z in (0.02, 0.3, 0.58):
        for n in range(2):
            furn('books', 0.04 + 0.03 + 0.047 * 1.3, 1.15 + 1.3 * (0.055 - n * 0.16), 1.3 * (z + 0.035), -90, 1.3, books)
    furn('lampRoundFloor', 0.35, 0.35, 0, 0, 1.4, ft)
    furn('bookcaseClosedWide', 6.62, 2.78, 0, 0, 1.15, ft)
    furn('pottedPlant', 6.7, 0.5, 0, 0, 1.6, ft)
    furn('plantSmall1', 0.0 + fa.w(0.28, 0)[0], fa.w(0.28, 0)[1], 0.384 * S, 0, S, ft)
    # 耳语（易拉罐电话）：两道隔墙内侧各立一根柱子，柱顶一只罐子，一根线横过天井
    for px_, sgn in ((2.0, 1), (5.0, -1)):
        box((0.09, 0.09, 0.62), (px_ + sgn * 0.17, 2.55, 0.31 + 0.0), M['post'], 0.01)
        cyl(0.055, 0.15, (px_ + sgn * 0.28, 2.55, 0.62), M['can'], 0.006, rotx=0, roty=90)
        cyl(0.045, 0.01, (px_ + sgn * 0.205, 2.55, 0.62), M['dark'], 0, roty=90)
    string((2.37, 2.55, 0.62), (4.63, 2.55, 0.62), 0.2, M['string'], 0.007)
    anchors = {'agentA': heads[0], 'agentB': heads[1], 'board': [(bx - 1.1, D - 0.07, bz + 0.35), (bx + 1.1, D - 0.07, bz + 0.35), (bx - 1.1, D - 0.07, bz - 0.35)],
               'docs': (3.45, 1.2, tz + 0.06), 'whisper': (3.5, 2.55, 0.5)}
    lamps = [(0.35, 0.35, 1.0, 90), (2.85, 1.35, 0.95, 40)] if night else []
    return anchors, lamps


CONCEPTS = {1: (build1, PAL1, 'studio'), 2: (build2, PAL2, 'diorama'), 3: (build3, PAL3, 'courtyard')}
BG = {'day': '#F3EEE4', 'night': '#16171C'}


# ---------------------------------------------------------------- 镜头、灯、世界
def camera_and_light(night, bgcol, lamps, key):
    sc = bpy.context.scene
    sc.render.engine = 'BLENDER_EEVEE'
    sc.render.resolution_x = RES_X
    sc.render.film_transparent = False
    sc.view_settings.view_transform = 'Standard'
    sc.eevee.taa_render_samples = 64
    sc.eevee.use_shadows = True
    sc.eevee.use_raytracing = True
    pts_w = []
    bpy.context.view_layer.update()
    for o in sc.objects:
        if o.type in ('MESH', 'CURVE') and not o.name.startswith('nofit'):
            pts_w += [o.matrix_world @ mathutils.Vector(c) for c in o.bound_box]
    lo = [min(p[i] for p in pts_w) for i in range(3)]; hi = [max(p[i] for p in pts_w) for i in range(3)]
    target = mathutils.Vector([(lo[i] + hi[i]) / 2 for i in range(3)])
    cam = bpy.data.objects.new('cam', bpy.data.cameras.new('cam')); sc.collection.objects.link(cam)
    cam.data.type = 'ORTHO'
    a, e = math.radians(AZIM), math.radians(ELEV)
    cam.location = target + 40 * mathutils.Vector((-math.sin(a) * math.cos(e), -math.cos(a) * math.cos(e), math.sin(e)))
    cam.rotation_euler = (target - cam.location).to_track_quat('-Z', 'Y').to_euler()
    sc.camera = cam
    bpy.context.view_layer.update()
    inv = cam.matrix_world.inverted()
    cp = [inv @ p for p in pts_w]
    xs, ys = [p.x for p in cp], [p.y for p in cp]
    w, h = max(xs) - min(xs), max(ys) - min(ys)
    pad = 1.05
    cam.data.sensor_fit = 'HORIZONTAL'
    cam.data.ortho_scale = w * pad
    sc.render.resolution_y = round(RES_X * h / w / 2) * 2
    cam.data.shift_x = (max(xs) + min(xs)) / 2 / cam.data.ortho_scale
    cam.data.shift_y = (max(ys) + min(ys)) / 2 / cam.data.ortho_scale
    # 世界：打光的环境色 + 相机直接看到的纯色底（用来出不透明的概念图）
    world = bpy.data.worlds.new('w'); sc.world = world; world.use_nodes = True
    nt = world.node_tree; nt.nodes.clear()
    out = nt.nodes.new('ShaderNodeOutputWorld'); lp = nt.nodes.new('ShaderNodeLightPath'); mix = nt.nodes.new('ShaderNodeMixShader')
    b1 = nt.nodes.new('ShaderNodeBackground'); b2 = nt.nodes.new('ShaderNodeBackground')
    if key == 'diorama':
        b1.inputs[0].default_value = (0.92, 0.93, 0.92, 1) if not night else (0.25, 0.3, 0.42, 1)
        b1.inputs[1].default_value = 0.62 if not night else 0.3
    else:
        b1.inputs[0].default_value = (0.25, 0.3, 0.42, 1) if night else (0.94, 0.925, 0.89, 1)
        b1.inputs[1].default_value = 0.25 if night else 0.65
    b2.inputs[0].default_value = lin(bgcol); b2.inputs[1].default_value = 1.0
    nt.links.new(lp.outputs['Is Camera Ray'], mix.inputs['Fac']); nt.links.new(b1.outputs[0], mix.inputs[1])
    nt.links.new(b2.outputs[0], mix.inputs[2]); nt.links.new(mix.outputs[0], out.inputs['Surface'])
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
        light('SUN', (cx + R, cy - 3, 8), 3.4 if key != 'diorama' else 2.3, (1.0, 0.98, 0.95), angle=14 if key != 'diorama' else 22)
        light('AREA', (cx - 4, cy - 5, 4), 260 if key != 'diorama' else 300, (0.86, 0.9, 1.0), size=8)
    else:
        light('SUN', (cx + R, cy - 3, 8), 1.2, (0.62, 0.7, 0.95), angle=20)
        light('AREA', (cx - 4, cy - 5, 4), 160, (0.7, 0.78, 1.0), size=8)
        for (x, y, z, en) in lamps:
            light('POINT', (x, y, z), en, (1.0, 0.8, 0.55), shadow=False)
    return cam


def px(cam, p):
    v = world_to_camera_view(bpy.context.scene, cam, mathutils.Vector(p))
    r = bpy.context.scene.render
    return [round(v.x * r.resolution_x, 1), round((1 - v.y) * r.resolution_y, 1)]


def layout(cam, an):
    out = {'size': [bpy.context.scene.render.resolution_x, bpy.context.scene.render.resolution_y]}
    for k, v in an.items():
        out[k] = [px(cam, p) for p in v] if isinstance(v, list) else px(cam, v)
    return out


for n in WHICH:
    fn, pal, key = CONCEPTS[n]
    for mode in MODES:
        t0 = time.time()
        night = mode == 'night'
        bpy.ops.wm.read_factory_settings(use_empty=True)
        an, lamps = fn(night_pal(pal) if night else pal, night)
        cam = camera_and_light(night, BG[mode], lamps, key)
        sc = bpy.context.scene
        sc.render.image_settings.file_format = 'PNG'; sc.render.image_settings.color_mode = 'RGB'
        suffix = '' if mode == 'day' else '-night'
        sc.render.filepath = os.path.join(OUT, f'concept-{n}{suffix}.png')
        bpy.ops.render.render(write_still=True)
        if mode == 'day':
            with open(os.path.join(OUT, f'layout-{n}.json'), 'w') as f:
                json.dump(layout(cam, an), f, ensure_ascii=False)
        print(f'CONCEPT {n} {mode} {key} render+build {time.time() - t0:.1f}s', flush=True)
