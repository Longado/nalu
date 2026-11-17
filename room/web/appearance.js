export const SKINS = [
  { id: 'original', name: '原色', light: '#eee7d8', dark: '#3b3a39', accent: '#ac5941', core: '#e9ab45' },
  { id: 'mint', name: '薄荷', light: '#c7deca', dark: '#355c50', accent: '#5d8770', core: '#d6d58b' },
  { id: 'peach', name: '陶桃', light: '#efd0ba', dark: '#824c3f', accent: '#c27050', core: '#f0c184' },
  { id: 'night', name: '夜蓝', light: '#ccd7df', dark: '#344f65', accent: '#627e95', core: '#b4d5d9' },
  { id: 'butter', name: '奶黄', light: '#f1e2b0', dark: '#6b5a2e', accent: '#c9973f', core: '#f2c46a' },
  { id: 'blossom', name: '樱粉', light: '#f2d3d6', dark: '#7d4a55', accent: '#c47a86', core: '#f0b3a8' },
  { id: 'moss', name: '苔绿', light: '#cfd6b4', dark: '#4e5a33', accent: '#7f8f52', core: '#d8cf86' },
  { id: 'graphite', name: '石墨', light: '#a9a6a1', dark: '#2f2e2d', accent: '#6b6763', core: '#e9ab45' },
];
export const MODELS = [
  {id:'float-orb', name:'漂浮球', sprite:0},
  {id:'shell-orb', name:'开合球', sprite:1},
  {id:'closed-orb', name:'圆球', wearable:true, preview:'/companions/closed-angle-day.webp'},
  {id:'rabbit-orb', name:'兔耳球', wearable:true, preview:'/companions/rabbit-orb-day.webp'},
  {id:'cat-orb', name:'猫耳球', wearable:true, preview:'/companions/cat-orb-day.webp'},
];
export const OUTFITS = [
  {id:'none', name:'原样'}, {id:'winter', name:'毛线帽围巾'}, {id:'cape', name:'帽子披肩'},
];
export const HEADWEAR = [{id:'none',name:'不戴帽子'},{id:'knit',name:'毛线帽'},{id:'bucket',name:'软帽'},{id:'beret',name:'贝雷帽'},{id:'crown',name:'花环'},{id:'phones',name:'耳机'}];
export const NECKWEAR = [{id:'none',name:'不戴颈饰'},{id:'scarf',name:'围巾'},{id:'cape',name:'披肩'},{id:'bow',name:'领结'},{id:'bandana',name:'方巾'}];
// Colour for the cloth pieces (hats, scarf, cape, beret, bow tie, bandana); 'default' keeps each piece's own colour.
export const WEAR_COLORS = [{id:'default',name:'原本',color:''},{id:'navy',name:'藏青',color:'#3D4A63'},{id:'rust',name:'砖红',color:'#B5543F'},{id:'sage',name:'灰绿',color:'#7F977A'},{id:'mustard',name:'芥黄',color:'#D2A445'},{id:'cream',name:'米白',color:'#EDE3CC'}];
export const WEAR_CLOTH = /(winter wool|cape cloth|beret felt|bow tie|bandana)(?! dots)/;
export const EYEWEAR = [{id:'none',name:'不戴眼镜'},{id:'round',name:'圆框眼镜'},{id:'shades',name:'墨镜'}];

export function wearables(appearance) {
  return {
    headwear:appearance?.headwear ?? (appearance?.outfit==='winter'?'knit':appearance?.outfit==='cape'?'bucket':'none'),
    neckwear:appearance?.neckwear ?? (appearance?.outfit==='winter'?'scarf':appearance?.outfit==='cape'?'cape':'none'),
    eyewear:appearance?.eyewear ?? 'none',
  };
}

export function wearableVisible(data, appearance) {
  if(data.room_wear_slot)return wearables(appearance)[data.room_wear_slot]===data.room_wear_item;
  return !data.room_outfit || data.room_outfit===(appearance?.outfit??'none');
}
