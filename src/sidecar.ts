import { parseLook, PROFILE_ONLY, tableName, text } from './looks.ts';
import { parseCr3, tiffTags } from './exif.ts';

/** A part of a picture, as shares of its width and height. */
interface Box { l: number; t: number; r: number; b: number }

/** How a raw file lies on the sensor, as its EXIF number, or undefined when it can't be told. */
export function lies(head: Buffer, ext: string): number | undefined {
  try { return ext.toLowerCase() === '.cr3' ? parseCr3(head).exif.orientation ?? 1 : tiffTags(head).get(0x112) as number | undefined; } catch { return undefined; }
}

/** Lightroom counts a crop on the picture as it lies on the sensor, before it is turned upright. Null for a mirrored or unknown one: no crop is better than a wrong one. */
export function onSensor({ x, y, w, h }: { x: number; y: number; w: number; h: number }, orientation?: number): Box | null {
  switch (orientation) {
    case 1: return { l: x, t: y, r: x + w, b: y + h };
    case 3: return { l: 1 - x - w, t: 1 - y - h, r: 1 - x, b: 1 - y };
    case 6: return { l: y, t: 1 - x - w, r: y + h, b: 1 - x };
    case 8: return { l: 1 - y - h, t: x, r: 1 - y, b: x + w };
    default: return null;
  }
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const ALONG = /^(Supports\w+|Copyright)$/;

/** The film as Lightroom writes one it put on itself: the whole profile, with its colour table under the name Lightroom knows it by. */
function filmXml(profile: string): string {
  const look = parseLook(profile);
  if (!look) throw new Error('Not a film profile');
  // The file's own words go over as they are, so nothing is lost by reading them as numbers and back.
  const attrs = [...profile.matchAll(/\scrs:(\w+)="([^"]*)"/g)].map((m) => [m[1], m[2]]), of = new Map(attrs as [string, string][]);
  const packed = of.get(`Table_${of.get('RGBTable')}`);
  let table = of.get('RGBTable');
  if (packed) try { table = tableName(text(packed)); } catch { /* it keeps the file's own name, as in parseLook */ }
  const settings = attrs.filter(([k]) => !PROFILE_ONLY.test(k)).map(([k, v]) => `crs:${k}="${k === 'RGBTable' ? table : v}"`);
  if (packed) settings.push(`crs:Table_${table}="${packed}"`);
  const curves = [...profile.matchAll(/<crs:(\w+)>\s*<rdf:Seq>[\s\S]*?<\/rdf:Seq>\s*<\/crs:\1>/g)].filter((m) => !PROFILE_ONLY.test(m[1])).map((m) => m[0]);
  return `<crs:Look><rdf:Description crs:Name="${esc(look.name)}" crs:Amount="1" crs:UUID="${esc(look.settings.UUID)}" crs:Cluster="${esc(look.settings.Cluster)}"${attrs.filter(([k]) => ALONG.test(k)).map(([k, v]) => ` crs:${k}="${v}"`).join('')}>
<crs:Group><rdf:Alt><rdf:li xml:lang="x-default">${esc(look.grp)}</rdf:li></rdf:Alt></crs:Group>
<crs:Parameters><rdf:Description ${settings.join('\n ')}>${curves.join('\n')}</rdf:Description></crs:Parameters>
</rdf:Description></crs:Look>`;
}

/** The brightness the film previews start from, as film_base keeps it: Lightroom's own Auto, without its changes to colour. */
export type Light = Record<string, number>;
const LIGHT = ['Exposure2012', 'Highlights2012', 'Shadows2012', 'Whites2012', 'Blacks2012'];
const lit = (l: Light) => LIGHT.filter((k) => Number.isFinite(l[k])).map((k) => { const v = Number(l[k].toFixed(k === LIGHT[0] ? 2 : 0)) || 0, s = k === LIGHT[0] ? v.toFixed(2) : String(v); return ` crs:${k}="${v > 0 ? '+' : ''}${s}"`; }).join('');

/**
 * Lightroom's two lens fixes: colour fringes, and the bent lines and dark corners the lens gives. The previews have the second on,
 * because Lightroom Classic starts a photo that way. A photo with an .xmp gets neither unless the .xmp says so.
 */
const LENS = ' crs:AutoLateralCA="1" crs:LensProfileEnable="1" crs:LensProfileSetup="LensDefaults"';

/**
 * The .xmp file that lies beside a raw photo and tells Lightroom how to open it: in this film, with this brightness and crop, and the lens fixes on.
 * The photo itself isn't touched, and all of it can be changed there.
 */
export function sidecar(profile: string | null, box: Box | null, light: Light | null = null): string {
  const of = (k: string) => profile?.match(new RegExp(`\\scrs:${k}="([^"]*)"`))?.[1], n = (v: number) => Math.min(1, Math.max(0, v)).toFixed(6);
  const cut = box ? `\n crs:HasCrop="True" crs:CropLeft="${n(box.l)}" crs:CropTop="${n(box.t)}" crs:CropRight="${n(box.r)}" crs:CropBottom="${n(box.b)}" crs:CropAngle="0" crs:CropConstrainToWarp="0"` : '';
  return `<?xpacket begin="\ufeff" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/"
 crs:Version="${of('Version') ?? '16.0'}" crs:ProcessVersion="${of('ProcessVersion') ?? '15.4'}" crs:HasSettings="True" crs:AlreadyApplied="False"${LENS}${light ? `\n${lit(light)}` : ''}${cut}>
${profile ? filmXml(profile) : ''}</rdf:Description></rdf:RDF></x:xmpmeta>
<?xpacket end="w"?>
`;
}
