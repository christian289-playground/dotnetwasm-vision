import { zlibSync, unzlibSync } from 'fflate';

// Entry 0 is background, entries 1-6 the part numbers.
export const PALETTE = [[0, 0, 0], [178, 154, 255], [99, 223, 186], [255, 196, 92], [255, 126, 150], [96, 184, 255], [232, 236, 120]];

const CRC = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xEDB88320 ^ (n >>> 1) : n >>> 1;
  return n;
});
function crc(bytes) {
  let c = -1;
  for (let i = 0; i < bytes.length; i++) c = CRC[(c ^ bytes[i]) & 255] ^ (c >>> 8);
  return ~c >>> 0;
}

// Canvas cannot write 16-bit or indexed PNG, so the planes are packed here.
function png(pixels, width, height, bits, color, palette) {
  const stride = pixels.length / height;
  const rows = new Uint8Array(pixels.length + height);
  for (let y = 0; y < height; y++) rows.set(pixels.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  const header = new Uint8Array(13);
  const v = new DataView(header.buffer);
  v.setUint32(0, width);
  v.setUint32(4, height);
  header.set([bits, color], 8);
  const chunks = [['IHDR', header], ...(palette ? [['PLTE', Uint8Array.from(palette.flat())]] : []),
    ['IDAT', zlibSync(rows, { level: color === 2 ? 1 : 6 })], ['IEND', new Uint8Array()]];
  const out = new Uint8Array(8 + chunks.reduce((sum, [, data]) => sum + data.length + 12, 0));
  const view = new DataView(out.buffer);
  out.set([137, 80, 78, 71, 13, 10, 26, 10]);
  let at = 8;
  for (const [type, data] of chunks) {
    view.setUint32(at, data.length);
    out.set([...type].map(c => c.charCodeAt()), at + 4);
    out.set(data, at + 8);
    view.setUint32(at + 8 + data.length, crc(out.subarray(at + 4, at + 8 + data.length)));
    at += data.length + 12;
  }
  return out;
}

export function encode({ rgb, depth, mask, width, height }) {
  return {
    image: png(rgb, width, height, 8, 2),
    depth: png(depth, width, height, 16, 0),
    mask: png(mask, width, height, 8, 3, PALETTE)
  };
}

export async function pixels(bytes) {
  const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  const { width, height } = bitmap;
  const context = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true });
  context.drawImage(bitmap, 0, 0);
  bitmap.close();
  return { width, height, data: context.getImageData(0, 0, width, height).data };
}

export function depthSamples(bytes, width, height) {
  const view = new DataView(bytes.buffer, bytes.byteOffset);
  const parts = [];
  for (let at = 8; at < bytes.length;) {
    const length = view.getUint32(at);
    if (String.fromCharCode(...bytes.subarray(at + 4, at + 8)) === 'IDAT') parts.push(bytes.subarray(at + 8, at + 8 + length));
    if (view.getUint32(at + 8 + length) !== crc(bytes.subarray(at + 4, at + 8 + length))) throw new Error('깊이 PNG 검사값이 다릅니다.');
    at += length + 12;
  }
  const rows = unzlibSync(parts[0]);
  if (rows.length !== (width * 2 + 1) * height) throw new Error('깊이 PNG 크기가 다릅니다.');
  return (x, y) => { const i = y * (width * 2 + 1) + 1 + x * 2; return rows[i] << 8 | rows[i + 1]; };
}
