import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { config } from './config.ts';

export interface Film { name: string; kind: 'negative' | 'slide' | 'instant' | 'vintage' | 'black and white'; feel: string; variants?: string }
export interface FilmPack { pack: string; films: Film[] }

/**
 * The film looks in RNI All Films 5 Pro, by name only, so albums can point at a preset you own.
 * Nothing here copies or imitates the presets. "feel" describes the real film in general terms,
 * so Claude can match films to photos; the preset itself may lean differently.
 * Source for names: https://reallyniceimages.com/products/rni-all-films-5-pro-for-adobe-lightroom.html (22 December 2026)
 * To use another pack, put a films.json in the app's data folder in the same shape.
 */
const RNI: FilmPack = {
  pack: 'RNI All Films 5 Pro',
  films: [
    { name: 'Kodak Portra 160', kind: 'negative', feel: 'soft contrast, gentle warm skin, calm colour; bright open light', variants: 'II, III, IV, v2 to v5, warm fade, faded, HC' },
    { name: 'Kodak Portra 400', kind: 'negative', feel: 'warm, natural, forgiving; people, mixed light, overcast days', variants: 'v2, normalised, warm' },
    { name: 'Kodak Portra 800', kind: 'negative', feel: 'warm with richer colour and grain; dusk, interiors, low light', variants: 'v2, v3, v4' },
    { name: 'Kodak Ektar 100', kind: 'negative', feel: 'very saturated, crisp, strong reds and blues; sunny landscapes and bold colour', variants: 'v2, v3, v4, cool fade, warm fade' },
    { name: 'Kodak Gold 200', kind: 'negative', feel: 'golden, nostalgic holiday snapshot; sun and warm light', variants: 'v2 to v6' },
    { name: 'Kodak Gold 800', kind: 'negative', feel: 'golden and grainy; evening and casual scenes', variants: 'faded, soft red cast' },
    { name: 'Kodak Ultramax 400', kind: 'negative', feel: 'punchy everyday colour, warm with blue shadows; streets', variants: 'v2, v3' },
    { name: 'Fuji Pro 400h', kind: 'negative', feel: 'airy, pale, cool greens, soft highlights; bright shade and overcast', variants: 'v2, faded' },
    { name: 'Fuji Pro 160ns', kind: 'negative', feel: 'neutral, fine, soft; gentle light and quiet subjects', variants: 'v2, v3, v4, HC, faded' },
    { name: 'Fuji Superia 200', kind: 'negative', feel: 'cool greens, crisp everyday colour; parks and streets', variants: 'v2 to v6, normalised, warm, HC' },
    { name: 'Fuji Superia 400', kind: 'negative', feel: 'green-leaning shadows, lively colour; streets and shade', variants: 'v2, faded' },
    { name: 'Fuji Superia 800', kind: 'negative', feel: 'grainy, green shadows, strong colour; dusk and city lights' },
    { name: 'Fuji Natura 1600', kind: 'negative', feel: 'grainy, soft, made for available light; night and interiors', variants: 'II' },
    { name: 'Agfa Vista 100', kind: 'negative', feel: 'saturated reds, warm and simple; sunny days' },
    { name: 'Agfa Optima 100', kind: 'negative', feel: 'clean, warm-neutral, strong reds; architecture and daylight' },
    { name: 'Agfa Optima 200', kind: 'negative', feel: 'warm, slightly muted; everyday daylight', variants: 'v2, v3, v4, faded, HC, muted, warm' },
    { name: 'Rollei Digibase CN 200', kind: 'negative', feel: 'cool and slightly unusual; urban scenes', variants: 'v2, warm' },
    { name: 'Fuji Velvia 100F', kind: 'slide', feel: 'dense, deep and very vivid; foliage, landscapes, strong colour in good light' },
    { name: 'Fuji Provia 100F', kind: 'slide', feel: 'clean, neutral, slightly cool, crisp contrast; architecture and mixed subjects' },
    { name: 'Fuji Astia 100F', kind: 'slide', feel: 'soft slide film, gentle colour; people and subtle light', variants: 'v2 to v5, warm' },
    { name: 'Fuji Fortia SP', kind: 'slide', feel: 'extreme saturation; blossom, leaves, bold colour', variants: 'v2' },
    { name: 'Fuji Sensia 200', kind: 'slide', feel: 'neutral and light; general daylight' },
    { name: 'Kodak E 100G', kind: 'slide', feel: 'clean, neutral, fine; true colour in good light', variants: 'v2' },
    { name: 'Kodak E 200', kind: 'slide', feel: 'moderate contrast, slightly warm; lower light', variants: 'v2' },
    { name: 'Kodak Elite Chrome', kind: 'slide', feel: 'rich, slightly warm slide colour; travel' },
    { name: 'Agfa Precisa 100', kind: 'slide', feel: 'crisp, cool-leaning, saturated blues; clear days', variants: 'II' },
    { name: 'Agfa RSX II', kind: 'slide', feel: 'muted, earthy slide colour; old buildings and autumn', variants: 'v2, v3' },
    { name: 'Agfa Ultra 100', kind: 'slide', feel: 'very bold reds and greens; graphic colour', variants: 'v2, warm' },
    { name: 'Fuji FP 100C', kind: 'instant', feel: 'peel-apart instant, cool shadows, dreamy; portraits and quiet scenes', variants: 'v2 to v6, HC, expired, faded' },
    { name: 'Polaroid 600', kind: 'instant', feel: 'soft, faded, off-colour; intimate snapshots', variants: 'v2, v3, expired' },
    { name: 'Polaroid 690', kind: 'instant', feel: 'soft warm instant; playful details', variants: 'v2, v3, expired, muted' },
    { name: 'Kodachrome Generic', kind: 'vintage', feel: 'deep reds, dark shadows, classic travel-magazine colour; strong sun, red subjects', variants: 'v2 to v6, normalised, muted, faded' },
    { name: 'Kodachrome 70s', kind: 'vintage', feel: 'warm, contrasty 1970s slide; streets, travel, strong red', variants: 'v2, v3' },
    { name: 'Kodachrome HC', kind: 'vintage', feel: 'hard contrast, inky blacks, dense red; graphic light', variants: 'v2 HC' },
    { name: 'Agfacolor 50s', kind: 'vintage', feel: 'muted mid-century colour, brown reds; old places', variants: 'HC, muted' },
    { name: 'Agfacolor 60s', kind: 'vintage', feel: 'faded postcard colour; landmarks and gardens', variants: 'faded' },
    { name: 'Agfacolor XP 160', kind: 'vintage', feel: 'gentle retro colour; everyday scenes', variants: 'v2, vibrant, normalised' },
    { name: 'Technicolor 2', kind: 'vintage', feel: 'two-colour cinema: red-orange against blue-green; bold, theatrical sets', variants: 'v2, HC' },
    { name: 'Autochrome 50s', kind: 'vintage', feel: 'painterly, grainy, soft; gardens and still scenes', variants: 'plus' },
    { name: 'Ilford HP5', kind: 'black and white', feel: 'classic, flexible, medium grain; streets, weather, documentary', variants: 'faded' },
    { name: 'Ilford Delta 100', kind: 'black and white', feel: 'fine and sharp; architecture and texture', variants: 'faded, HC' },
    { name: 'Ilford Delta 3200', kind: 'black and white', feel: 'heavy grain, deep blacks; night and interiors' },
    { name: 'Kodak Tri-X 200', kind: 'black and white', feel: 'punchy, gritty; people and hard light', variants: 'HC' },
    { name: 'Agfa Scala 200', kind: 'black and white', feel: 'glowing slide black and white, rich blacks; form and light', variants: '+, ++, faded, faded HC' },
  ],
};

export function filmPack(): FilmPack {
  const own = join(config.home, 'films.json');
  return existsSync(own) ? (JSON.parse(readFileSync(own, 'utf8')) as FilmPack) : RNI;
}
