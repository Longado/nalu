"""Native model studies and new-model seated fallback sprites, without opening a window."""
import bpy,os,sys,math,json,importlib.util
from mathutils import Vector
HERE=os.path.dirname(os.path.abspath(__file__))
spec=importlib.util.spec_from_file_location('companions',os.path.join(HERE,'companions.py'))
c=importlib.util.module_from_spec(spec);spec.loader.exec_module(c)
args=sys.argv[sys.argv.index('--')+1:];out,fallback=args[:2]
only=next((arg.split('=',1)[1] for arg in args if arg.startswith('--model=')),None)
os.makedirs(out,exist_ok=True);os.makedirs(fallback,exist_ok=True)
c.island.OUT='/private/tmp/room-wardrobe-render';os.makedirs(c.island.OUT,exist_ok=True)

def setup():
 sc=bpy.context.scene;sc.render.engine='CYCLES';sc.cycles.samples=12;sc.cycles.use_denoising=True;sc.render.use_persistent_data=True;sc.view_settings.view_transform='Standard'
 prefs=bpy.context.preferences.addons['cycles'].preferences;prefs.compute_device_type='METAL';prefs.get_devices()
 for device in prefs.devices:device.use=device.type=='METAL'
 sc.cycles.device='GPU' if any(d.type=='METAL' for d in prefs.devices) else 'CPU'
 sc.render.image_settings.file_format='PNG';sc.render.image_settings.color_mode='RGBA'
 return sc

def wear(character,head='none',neck='none',standing=False):
 for obj in c.descendants(character['root']):
  slot=obj.get('room_wear_slot')
  if slot:obj.hide_render=obj['room_wear_item']!=({'headwear':head,'neckwear':neck}[slot])
  if obj.get('room_standing_only'):obj.hide_render=not standing

if '--fallback-only' not in args:
 for model,build in [('closed-orb',c.closed_orb),('rabbit-orb',c.rabbit_orb),('cat-orb',c.cat_orb)]:
  if only and model!=only:continue
  bpy.ops.object.select_all(action='SELECT');bpy.ops.object.delete(use_global=False)
  character=build(False);c.pose(character,0,'idle',0);root=character['root'];root.location=(0,0,0);root.rotation_euler=(0,0,0);root.scale=(1,1,1)
  for hand,loc,_ in character['hands']:hand.location=loc
  for foot,side in character['feet']:foot.location=(side*c.R*.38,-.025,-c.R*.98)
  sc=setup();sc.render.resolution_x=900;sc.render.resolution_y=900;sc.render.resolution_percentage=100
  world=bpy.data.worlds.new('Character studio');sc.world=world;world.use_nodes=True;world.node_tree.nodes['Background'].inputs[0].default_value=(.85,.86,.88,1);world.node_tree.nodes['Background'].inputs[1].default_value=.8
  bpy.ops.mesh.primitive_plane_add(size=200,location=(0,0,-c.R*1.15));bpy.context.object.data.materials.append(c.mat('Studio floor','#E6E2D9',.9))
  target=Vector((0,0,.13));cam=bpy.data.objects.new('Studio camera',bpy.data.cameras.new('Studio camera'));sc.collection.objects.link(cam);sc.camera=cam;cam.location=(1.3,-6,2.8);cam.rotation_euler=(target-cam.location).to_track_quat('-Z','Y').to_euler();cam.data.type='ORTHO';cam.data.ortho_scale=1.6
  light=bpy.data.lights.new('Softbox','AREA');light.energy=200;light.shape='DISK';light.size=4;obj=bpy.data.objects.new('Softbox',light);sc.collection.objects.link(obj);obj.location=(-3,-4,5);obj.rotation_euler=(target-obj.location).to_track_quat('-Z','Y').to_euler()
  for name,head,neck in [('none','none','none'),('mixed','knit' if model!='cat-orb' else 'bucket','cape' if model!='cat-orb' else 'scarf')]:
   wear(character,head,neck,True);sc.render.filepath=os.path.abspath(os.path.join(out,f'{model}-{name}.png'));bpy.ops.render.render(write_still=True)
  if model!='closed-orb':
   wear(character,standing=True);bpy.ops.wm.save_as_mainfile(filepath=os.path.abspath(os.path.join(HERE,'models',model+'-v1.blend')))

layouts={}
layout_path=os.path.join(fallback,'animal-layout.js')
if only and os.path.exists(layout_path):
 with open(layout_path) as existing:layouts=json.loads(existing.read().removeprefix('export default ').strip().removesuffix(';'))
for model,build in [('rabbit-orb',c.rabbit_orb),('cat-orb',c.cat_orb)]:
 if only and model!=only:continue
 for mode in ('day','night'):
  night=mode=='night';c.island.CAMERA_AZIM=c.island.AZIM
  lamps=c.island.build(c.island.night_pal(c.island.PAL) if night else c.island.PAL,night);camera=c.island.camera_and_light(night,lamps);background=[o for o in bpy.context.scene.objects if o.type=='MESH']
  character=build(night);c.pose(character,0,'idle',0);wear(character)
  for obj in background:obj.is_holdout=True
  if night:
   for obj in bpy.context.scene.objects:
    if obj.type=='LIGHT' and obj.data.type=='POINT':obj.data.energy=0
  sc=setup();sc.render.film_transparent=True;bpy.context.view_layer.update();positions=[]
  for seat in range(2):
   x,y=c.island.px(camera,c.character_center(model,seat));positions.append({'box':[round(x-c.TILE/2),round(y-c.TILE/2),c.TILE,c.TILE],'head':[x,y-(140 if model=='rabbit-orb' else 120)],'face':[x,y],'hit':[x-80,y-120,160,210]})
  layouts[model]={'seats':positions};left,top,_,_=positions[0]['box'];sc.render.use_border=True;sc.render.use_crop_to_border=True
  sc.render.border_min_x=left/sc.render.resolution_x;sc.render.border_max_x=(left+c.TILE)/sc.render.resolution_x;sc.render.border_min_y=1-(top+c.TILE)/sc.render.resolution_y;sc.render.border_max_y=1-top/sc.render.resolution_y
  pixels=c.island.render_pixels();h,w=pixels.shape[:2];c.island.save_webp(pixels,w,h,os.path.join(fallback,f'{model}-{mode}.webp'),92)
  print('NEW CHARACTER FALLBACK',model,mode,flush=True)
with open(os.path.join(fallback,'animal-layout.js'),'w') as f:f.write('export default '+json.dumps(layouts)+';\n')
print('WARDROBE PREVIEWS DONE',flush=True)
