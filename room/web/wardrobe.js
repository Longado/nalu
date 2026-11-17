import {MODELS,SKINS,HEADWEAR,NECKWEAR,EYEWEAR,WEAR_COLORS,wearables} from './appearance.js';
import characters from './companions/layout.js';

export function wardrobeOptions() {
  const clothing=(key,items,label)=>`<section data-${key}-row><h3>${label}</h3><div class="wear-options" role="group" aria-label="${label}">${items.map(item=>`<button type="button" class="skin-option" data-${key}-choice="${item.id}" aria-pressed="false">${item.name}</button>`).join('')}</div></section>`;
  return `<div class="wardrobe-options"><h3>造型</h3><div class="model-options" role="group" aria-label="角色造型">${MODELS.map(model=>`<button type="button" class="skin-option model-option" data-model-choice="${model.id}" aria-pressed="false"><span class="look-thumb" aria-hidden="true">${model.preview?`<img src="${model.preview}" alt="">`:`<span class="companion-sprite companion-${model.sprite}" style="background-size:${characters.columns*100}% ${characters.rows*100}%"></span>`}</span>${model.name}</button>`).join('')}</div>${clothing('headwear',HEADWEAR,'帽子')}${clothing('neckwear',NECKWEAR,'颈饰')}${clothing('eyewear',EYEWEAR,'眼镜')}<section data-wearColor-row><h3>饰品颜色</h3><div class="wear-options" role="group" aria-label="饰品颜色">${WEAR_COLORS.map(c=>`<button type="button" class="skin-option" data-wear-color-choice="${c.id}" aria-pressed="false">${c.color?`<span class="skin-swatch" aria-hidden="true" style="--light:${c.color};--dark:${c.color}"></span>`:''}${c.name}</button>`).join('')}</div></section><p class="wardrobe-note" data-wardrobe-note hidden>这款造型保留机械结构，可换配色；圆球、兔耳球和猫耳球可以搭配服饰。</p><h3>配色</h3><div class="skin-options" role="group" aria-label="配色">${SKINS.map(skin=>`<button type="button" class="skin-option" data-skin-choice="${skin.id}" aria-pressed="false"><span class="skin-swatch" aria-hidden="true" style="--light:${skin.light};--dark:${skin.dark}"></span>${skin.name}</button>`).join('')}</div></div>`;
}

export function updateWardrobe(element, appearance, fallback='float-orb') {
  const current={skin:'original',...appearance,model:appearance?.model??fallback,...wearables(appearance)};
  for(const field of ['model','headwear','neckwear','eyewear','skin'])for(const option of element.querySelectorAll(`[data-${field}-choice]`))option.setAttribute('aria-pressed',String(option.dataset[`${field}Choice`]===current[field]));
  for(const option of element.querySelectorAll('[data-wear-color-choice]'))option.setAttribute('aria-pressed',String(option.dataset.wearColorChoice===(appearance?.wearColor??'default')));
  const wearable=MODELS.find(model=>model.id===current.model).wearable;
  for(const field of ['headwear','neckwear','eyewear','wearColor'])element.querySelector(`[data-${field}-row]`).hidden=!wearable;
  element.querySelector('[data-wardrobe-note]').hidden=!!wearable;
}

export function wardrobePatch(button) {
  if(button.dataset.wearColorChoice)return {wearColor:button.dataset.wearColorChoice};
  for(const field of ['model','headwear','neckwear','eyewear','skin'])if(button.dataset[`${field}Choice`])return {[field]:button.dataset[`${field}Choice`]};
}
