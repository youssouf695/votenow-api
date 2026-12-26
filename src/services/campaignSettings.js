const crypto = require('node:crypto');
const templates = require('../config/templates.json');
function invalid(message) { return Object.assign(new Error(message), { status: 400 }); }
function text(value, max, label, required = false) {
  if (typeof value !== 'string' || value.length > max || (required && !value.trim())) throw invalid(`${label} invalide`);
  return value.trim();
}
function safeUrl(value, label) {
  if (!value) return null;
  if (typeof value !== 'string' || value.length > 2048) throw invalid(`${label} invalide`);
  try { const url = new URL(value); if (url.protocol !== 'https:' || url.username || url.password) throw Error(); return url.href; }
  catch { throw invalid(`${label} : adresse HTTPS requise`); }
}
function settings(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalid('Présentation invalide');
  const template = templates.find(t => t.id === input.template_id);
  if (!template) throw invalid('Modèle de campagne inconnu');
  const result = { version: 1, template_id: template.id };
  for (const key of ['background','text','accent']) {
    const value = input[key] || template[key];
    if (typeof value !== 'string' || !/^#[a-f0-9]{6}$/i.test(value)) throw invalid('Couleur invalide');
    result[key] = value;
  }
  if(input.hero_gradient_enabled!==undefined&&typeof input.hero_gradient_enabled!=='boolean')throw invalid('Dégradé invalide');
  result.hero_gradient_enabled=input.hero_gradient_enabled===true;
  for(const key of ['hero_gradient_from','hero_gradient_to']){const value=input[key]||result.accent;if(typeof value!=='string'||!/^#[a-f0-9]{6}$/i.test(value))throw invalid('Couleur de dégradé invalide');result[key]=value;}
  result.hero_gradient_angle=input.hero_gradient_angle??120;if(!Number.isInteger(result.hero_gradient_angle)||result.hero_gradient_angle<0||result.hero_gradient_angle>360)throw invalid('Angle de dégradé invalide');
  for (const [key, allowed, fallback] of [
    ['stats_style',['strip','cards','orbit','scoreboard'],template.stats_style||'strip'],
    ['candidate_layout',['split-left','split-right','immersive'],template.candidate_layout||'split-left'],
    ['card_motion',['none','lift','zoom','reveal','spotlight'],template.card_motion||'lift'],
    ['shape',['square','rounded','round','portrait','arch','landscape'],template.shape],
    ['font',['sans','serif'],template.font],
    ['shadow',['none','soft','dramatic','glow'],template.shadow||'soft'],
    ['hero_layout',['overlay-left','overlay-center','split'],template.hero_layout],
    ['card_style',['minimal','poster','detailed'],template.card_style],
    ['podium_style',['steps','spotlight','editorial'],template.podium_style],
    ['cover_position',['top','center','bottom'],template.cover_position],
    ['decoration',['plain','glow','mesh','confetti','lattice'],template.decoration||'glow'],
    ['sound',['none','calm','bright','soft','sparkle','fanfare','marimba','pulse','chime','celebrate'],'none'],
  ]) { const value=input[key] || fallback; if (!allowed.includes(value)) throw invalid(`${key} invalide`); result[key]=value; }
  for (const key of ['show_ranking','show_counts']) { if (input[key] !== undefined && typeof input[key] !== 'boolean') throw invalid(`${key} invalide`); result[key] = input[key] !== false; }
  for(const key of ['show_podium','show_leader','show_categories','show_slogan','show_category_labels','show_vote_button','show_share_button','show_candidate_number','show_hero_stats','show_countdown']) {
    if(input[key]!==undefined&&typeof input[key]!=='boolean')throw invalid(`${key} invalide`);
    result[key]=typeof input[key]==='boolean'?input[key]:template[key]!==false;
  }
  if(input.candidate_background!==undefined&&typeof input.candidate_background!=='boolean')throw invalid('candidate_background invalide');
  result.candidate_background=typeof input.candidate_background==='boolean'?input.candidate_background:template.candidate_background===true;
  const overlay=input.hero_overlay??template.hero_overlay;
  if(!Number.isInteger(overlay)||overlay<35||overlay>85)throw invalid('Opacité de couverture invalide');
  result.hero_overlay=overlay;
  // Styles de composants facultatifs : schéma partagé avec le site (component-styles.json).
  if (input.style !== undefined && input.style !== null) {
    const {schema} = require('../config/component-styles.json'), style = {};
    if (typeof input.style !== 'object' || Array.isArray(input.style)) throw invalid('Style de composant invalide');
    for (const [part, row] of Object.entries(input.style)) {
      const fields = schema[part];
      if (!fields || !row || typeof row !== 'object' || Array.isArray(row)) throw invalid('Style de composant invalide');
      const clean = {};
      for (const [key, value] of Object.entries(row)) {
        const rule = fields[key];
        const ok = rule && (rule[0] === 'color' ? typeof value === 'string' && /^#[a-f0-9]{6}$/i.test(value) : rule[0] === 'int' ? Number.isInteger(value) && value >= rule[1] && value <= rule[2] : rule[1].includes(value));
        if (!ok) throw invalid('Style de composant invalide');
        clean[key] = value;
      }
      if (Object.keys(clean).length) style[part] = clean;
    }
    if (Object.keys(style).length) result.style = style;
  }
  // Ordre et apparence des sections : l'accueil reste en tête ; la visibilité reste portée par les options existantes.
  if (input.sections !== undefined && input.sections !== null) {
    const ids = ['categories', 'podium', 'candidats', 'classement', 'galerie'], s = input.sections, out = {};
    if (typeof s !== 'object' || Array.isArray(s)) throw invalid('Sections invalides');
    if (s.order !== undefined) {
      if (!Array.isArray(s.order) || s.order.length !== ids.length || !ids.every(id => s.order.includes(id))) throw invalid('Ordre des sections invalide');
      out.order = [...s.order];
    }
    if (s.items !== undefined) {
      if (!s.items || typeof s.items !== 'object' || Array.isArray(s.items)) throw invalid('Sections invalides');
      for (const [id, row] of Object.entries(s.items)) {
        if (!ids.includes(id) || !row || typeof row !== 'object') throw invalid('Sections invalides');
        const item = {};
        if (row.title !== undefined) item.title = text(row.title, 80, 'Titre de section');
        for (const key of ['bg', 'text']) if (row[key] !== undefined) { if (!/^#[a-f0-9]{6}$/i.test(row[key])) throw invalid('Couleur de section invalide'); item[key] = row[key]; }
        if (row.space !== undefined) { if (!Number.isInteger(row.space) || row.space < 0 || row.space > 160) throw invalid('Marge de section invalide'); item.space = row.space; }
        if (Object.keys(item).length) (out.items ||= {})[id] = item;
      }
    }
    if (Object.keys(out).length) result.sections = out;
  }
  // Bannière facultative : absente, le rendu du modèle reste inchangé.
  if (input.banner !== undefined && input.banner !== null) {
    const b = input.banner, int = (v, min, max, d) => v === undefined ? d : (Number.isInteger(v) && v >= min && v <= max ? v : (() => { throw invalid('Réglage de bannière invalide'); })());
    const one = (v, allowed, d) => v === undefined ? d : (allowed.includes(v) ? v : (() => { throw invalid('Réglage de bannière invalide'); })());
    if (typeof b !== 'object' || Array.isArray(b)) throw invalid('Réglage de bannière invalide');
    if (b.overlay_color !== undefined && !/^#[a-f0-9]{6}$/i.test(b.overlay_color)) throw invalid('Couleur du voile invalide');
    result.banner = { zoom: int(b.zoom, 100, 300, 100), x: int(b.x, 0, 100, 50), y: int(b.y, 0, 100, 50),
      height: one(b.height, ['compact', 'standard', 'tall', 'full'], 'standard'), align: one(b.align, ['left', 'center', 'right'], 'left'),
      valign: one(b.valign, ['top', 'center', 'bottom'], 'center'), overlay_color: b.overlay_color || '#000000',
      overlay_opacity: b.overlay_opacity === null || b.overlay_opacity === undefined ? null : int(b.overlay_opacity, 0, 100, null),
      mobile_image_url: b.mobile_image_url ? safeUrl(b.mobile_image_url, 'Image mobile de bannière') : null };
  }
  result.header_text = text(input.header_text ?? '', 240, 'Texte d’accueil');
  result.footer_text = text(input.footer_text ?? '', 500, 'Pied de page');
  if (input.gallery !== undefined && (!Array.isArray(input.gallery) || input.gallery.length > 30)) throw invalid('Maximum 30 images dans la galerie');
  result.gallery = (input.gallery || []).map(row => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw invalid('Image de galerie invalide');
    const image_url = safeUrl(row.image_url, 'Image de galerie');
    if (!image_url) throw invalid('Image de galerie requise');
    return { image_url, caption: text(row.caption ?? '', 200, 'Légende') };
  });
  if (input.show_gallery !== undefined && typeof input.show_gallery !== 'boolean') throw invalid('show_gallery invalide');
  result.show_gallery = input.show_gallery !== false;
  for (const key of ['sound_entry','sound_selection','sound_success']) {
    if (input[key] !== undefined && typeof input[key] !== 'boolean') throw invalid(`${key} invalide`);
    result[key] = input[key] !== false;
  }
  return result;
}
function categories(input) {
  if (!Array.isArray(input) || input.length > 100) throw invalid('Maximum 100 catégories');
  const names=new Set(), ids=new Set();
  return input.map((row,index) => {
    const name=text(row.name,100,'Nom de catégorie',true);
    if (names.has(name.toLowerCase())) throw invalid('Catégorie dupliquée'); names.add(name.toLowerCase());
    const id=row.id || crypto.randomUUID();
    if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id) || ids.has(id)) throw invalid('Identifiant catégorie invalide'); ids.add(id);
    return {id,name,position:index,cover_image_url:safeUrl(row.cover_image_url,'Couverture catégorie'),avatar_url:safeUrl(row.avatar_url,'Profil catégorie')};
  });
}
// Avatar d'un candidat sans photo : 'female', 'male' ou null (neutre).
function avatar(value) {
  if (value === undefined || value === null || value === '') return null;
  if (!['female','male'].includes(value)) throw invalid('Avatar invalide');
  return value;
}
function partners(input) {
  if (!Array.isArray(input) || input.length > 100) throw invalid('Maximum 100 partenaires');
  return input.map(row=>({name:text(row.name,150,'Nom partenaire',true),logo_url:safeUrl(row.logo_url,'Logo'),website:safeUrl(row.website,'Site partenaire'),contact:text(row.contact ?? '',200,'Contact partenaire')}));
}
module.exports={settings,avatar,categories,partners,safeUrl};
