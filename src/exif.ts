/** Just enough EXIF: capture time, rotation, position and the lens, from a TIFF block. */
export interface Exif { orientation?: number; time?: string; subsec?: string; lat?: number; lon?: number; lens?: string }

type Value = string | number | number[];

function readIfd(b: Buffer, at: number, le: boolean): Map<number, Value> {
  const u16 = (o: number) => (le ? b.readUInt16LE(o) : b.readUInt16BE(o));
  const u32 = (o: number) => (le ? b.readUInt32LE(o) : b.readUInt32BE(o));
  const out = new Map<number, Value>();
  if (at + 2 > b.length) return out;
  const n = u16(at);
  for (let i = 0; i < n; i++) {
    const e = at + 2 + i * 12;
    if (e + 12 > b.length) break;
    const tag = u16(e), type = u16(e + 2), count = u32(e + 4), v = e + 8;
    if (type === 3) out.set(tag, u16(v));
    else if (type === 4) out.set(tag, u32(v));
    else if (type === 2) {
      const p = count <= 4 ? v : u32(v);
      out.set(tag, b.subarray(p, p + count).toString('latin1').split('\0')[0]);
    } else if (type === 5) {
      const p = u32(v), r: number[] = [];
      for (let k = 0; k < Math.min(count, 3) && p + k * 8 + 8 <= b.length; k++) {
        const d = u32(p + k * 8 + 4);
        r.push(d ? u32(p + k * 8) / d : 0);
      }
      out.set(tag, r);
    }
  }
  return out;
}

export function tiffTags(b: Buffer, pointerTag?: number): Map<number, Value> {
  const mark = b.subarray(0, 2).toString('latin1');
  if (mark !== 'II' && mark !== 'MM') return new Map();
  const le = mark === 'II';
  const root = readIfd(b, le ? b.readUInt32LE(4) : b.readUInt32BE(4), le);
  if (pointerTag === undefined) return root;
  const p = root.get(pointerTag);
  return typeof p === 'number' ? readIfd(b, p, le) : new Map();
}

export function position(gps: Map<number, Value>): { lat?: number; lon?: number } {
  const deg = (v?: Value) => (Array.isArray(v) && v.length === 3 ? v[0] + v[1] / 60 + v[2] / 3600 : undefined);
  const lat = deg(gps.get(2)), lon = deg(gps.get(4));
  // A camera with no fix writes the block but no position, or zeros.
  if (lat === undefined || lon === undefined || (lat === 0 && lon === 0)) return {};
  return { lat: gps.get(1) === 'S' ? -lat : lat, lon: gps.get(3) === 'W' ? -lon : lon };
}

function fields(root: Map<number, Value>, exif: Map<number, Value>, gps: Map<number, Value>): Exif {
  return {
    orientation: root.get(0x112) as number | undefined,
    time: exif.get(0x9003) as string | undefined,
    subsec: exif.get(0x9291) as string | undefined,
    ...position(gps),
    lens: String(exif.get(0xa434) ?? '').trim() || undefined,
  };
}

/** The EXIF buffer that sharp returns for a JPEG: "Exif\0\0" and then a TIFF block. */
export function parseExif(buf?: Buffer): Exif {
  if (!buf) return {};
  const t = buf.subarray(0, 4).toString('latin1') === 'Exif' ? buf.subarray(6) : buf;
  return fields(tiffTags(t), tiffTags(t, 0x8769), tiffTags(t, 0x8825));
}

/** Canon CR3 keeps three TIFF blocks (CMT1, CMT2, CMT4) and a ready-made preview (PRVW) near the start. */
export function parseCr3(b: Buffer): { exif: Exif; preview: Buffer } {
  const box = (name: string): Buffer => {
    const i = b.indexOf(name, 0, 'latin1');
    return i < 4 ? Buffer.alloc(0) : b.subarray(i + 4, i - 4 + b.readUInt32BE(i - 4));
  };
  const p = b.indexOf('PRVW', 0, 'latin1');
  if (p < 0) throw new Error('no preview found inside this CR3 file');
  const size = b.readUInt32BE(p + 16), start = b.indexOf(Buffer.from([0xff, 0xd8]), p);
  if (start < 0 || start + size > b.length) throw new Error('the preview inside this CR3 file is cut short');
  return { exif: fields(tiffTags(box('CMT1')), tiffTags(box('CMT2')), tiffTags(box('CMT4'))), preview: b.subarray(start, start + size) };
}

/** Seconds on the camera's own clock. Used for order and gaps, never as a real UTC time. */
export function clockSeconds(e: Exif): number | null {
  const m = /^(\d{4}):(\d\d):(\d\d) (\d\d):(\d\d):(\d\d)/.exec(e.time ?? '');
  if (!m || m[1] === '0000') return null;
  const [y, mo, d, h, mi, s] = m.slice(1).map(Number);
  return Date.UTC(y, mo - 1, d, h, mi, s) / 1000 + Number(`0.${(e.subsec ?? '0').replace(/\D/g, '') || 0}`);
}
