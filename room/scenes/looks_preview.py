"""Render the approved closed orb as real geometry, plus fixed-view fallback sprites.
blender -b -P room/scenes/looks_preview.py -- <design output> <fallback output>
The original companions-v1.blend is never overwritten.
"""
import bpy, os, sys, importlib.util, math, json
from mathutils import Vector
HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location('companions', os.path.join(HERE, 'companions.py'))
c = importlib.util.module_from_spec(spec); spec.loader.exec_module(c)
args = sys.argv[sys.argv.index('--') + 1:]
out, fallback = args[0], args[1]
os.makedirs(out, exist_ok=True); os.makedirs(fallback, exist_ok=True)

def setup_render():
    sc=bpy.context.scene; sc.render.engine='CYCLES';sc.cycles.samples=24;sc.cycles.use_denoising=True
    sc.view_settings.view_transform='Standard'
    prefs=bpy.context.preferences.addons['cycles'].preferences
    prefs.compute_device_type='METAL';prefs.get_devices()
    for d in prefs.devices:d.use=d.type=='METAL'
    sc.cycles.device='GPU' if any(d.type=='METAL' for d in prefs.devices) else 'CPU'
    sc.render.image_settings.file_format='PNG';sc.render.image_settings.color_mode='RGBA'
    return sc

def outfit(character, selected):
    for obj in c.descendants(character['root']):
        if 'room_outfit' in obj: obj.hide_render=obj['room_outfit']!=selected

if '--fallback-only' not in args:
    bpy.ops.object.select_all(action='SELECT');bpy.ops.object.delete(use_global=False)
    character=c.closed_orb(False);c.pose(character,0,'idle',0);character['root'].location=(0,0,0);character['root'].rotation_euler=(0,0,0);character['root'].scale=(1,1,1)
    for hand,loc,_ in character['hands']:hand.location=loc
    for foot,side in character['feet']:foot.location=(side*c.R*.38,-.025,-c.R*.98)
    sc=setup_render();sc.render.resolution_x=960;sc.render.resolution_y=960;sc.render.resolution_percentage=100
    world=bpy.data.worlds.new('ClosedOrb studio');sc.world=world;world.use_nodes=True;world.node_tree.nodes['Background'].inputs[0].default_value=(.85,.86,.88,1);world.node_tree.nodes['Background'].inputs[1].default_value=.8
    floor=c.mat('Preview floor','#E6E2D9',.9)
    bpy.ops.mesh.primitive_plane_add(size=200,location=(0,0,-c.R*1.15));bpy.context.object.data.materials.append(floor)
    cam=bpy.data.objects.new('Preview camera',bpy.data.cameras.new('Preview camera'));sc.collection.objects.link(cam);sc.camera=cam
    cam.location=(1.3,-6,2.8);target=Vector((0,0,.03));cam.rotation_euler=(target-cam.location).to_track_quat('-Z','Y').to_euler();cam.data.type='ORTHO';cam.data.ortho_scale=1.4
    light=bpy.data.lights.new('Softbox','AREA');light.energy=200;light.shape='DISK';light.size=4
    obj=bpy.data.objects.new('Softbox',light);sc.collection.objects.link(obj);obj.location=(-3,-4,5);obj.rotation_euler=(target-obj.location).to_track_quat('-Z','Y').to_euler()
    body=bpy.data.materials['Closed ceramic'].node_tree.nodes['Principled BSDF']
    for name,skin in [('none','#EEE7D8'),('winter','#EEE7D8'),('cape','#C7DECA')]:
        outfit(character,name);body.inputs['Base Color'].default_value=c.island.lin(skin)
        sc.render.filepath=os.path.abspath(os.path.join(out,f'model-{name}.png'));bpy.ops.render.render(write_still=True)
    outfit(character,'none');body.inputs['Base Color'].default_value=c.island.lin('#EEE7D8')
    bpy.ops.wm.save_as_mainfile(filepath=os.path.abspath(os.path.join(HERE,'models','closed-orb-v1.blend')))

# Project seated positions with the same room camera; keep the old two atlases unchanged.
layouts = {}
for view in ('angle','front'):
    for mode in (['night'] if '--night-only' in args else ['day','night']):
        night=mode=='night';c.island.CAMERA_AZIM=0 if view=='front' else c.island.AZIM
        lamps=c.island.build(c.island.night_pal(c.island.PAL) if night else c.island.PAL,night)
        camera=c.island.camera_and_light(night,lamps);background=[o for o in bpy.context.scene.objects if o.type=='MESH']
        character=c.closed_orb(night);c.pose(character,0,'idle',0);outfit(character,'none')
        for o in background:o.is_holdout=True
        if night:
            for o in bpy.context.scene.objects:
                if o.type=='LIGHT' and o.data.type=='POINT':o.data.energy=0
        sc=setup_render();sc.render.film_transparent=True;bpy.context.view_layer.update()
        positions=[]
        for seat in range(2):
            x,y=c.island.px(camera,c.character_center('closed-orb',seat))
            positions.append({'box':[round(x-c.TILE/2),round(y-c.TILE/2),c.TILE,c.TILE], 'head':[x,y-108], 'face':[x,y], 'hit':[x-80,y-90,160,180]})
        layouts[view]={'seats':positions}
        left,top,_,_=positions[0]['box']
        sc.render.use_border=True;sc.render.use_crop_to_border=True
        sc.render.border_min_x=left/sc.render.resolution_x;sc.render.border_max_x=(left+c.TILE)/sc.render.resolution_x
        sc.render.border_min_y=1-(top+c.TILE)/sc.render.resolution_y;sc.render.border_max_y=1-top/sc.render.resolution_y
        pixels=c.island.render_pixels();h,w=pixels.shape[:2]
        c.island.save_webp(pixels,w,h,os.path.join(fallback,f'closed-{view}-{mode}.webp'),92)
        print('FALLBACK',view,mode,w,h,flush=True)
with open(os.path.join(fallback,'closed-layout.js'),'w') as f:
    f.write('// Generated seated fallback positions.\nexport default '+json.dumps(layouts)+';\n')
print('CLOSED ORB PREVIEWS DONE',flush=True)
