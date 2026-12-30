import { unzipSync, zipSync, zlibSync, unzlibSync } from 'fflate';
import { CLASSES, FAMILIES } from './parts.js';

export const NAMES = ['normal', 'missing_hole', 'size_error', 'broken_edge'];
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

export async function digest(files) {
  const all = await new Blob([files.image, files.depth, files.mask]).arrayBuffer();
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', all))].map(b => b.toString(16).padStart(2, '0')).join('');
}

const text = value => new TextEncoder().encode(value);
const json = value => text(JSON.stringify(value, null, 1));
const stem = index => String(index + 1).padStart(6, '0');

export function pack(frames, { settings, format, width, height, licenses, runtime }) {
  const files = {};
  for (const { shot, files: f } of frames) {
    const name = `${shot.split}/${stem(shot.index)}.png`;
    files[`images/${name}`] = f.image;
    files[`depth/${name}`] = f.depth;
    files[`masks/${name}`] = f.mask;
  }
  if (format === 'yolo') {
    for (const { shot, truth } of frames) {
      files[`labels/${shot.split}/${stem(shot.index)}.txt`] = text(truth.labels.map(({ kind, box: [x, y, w, h] }) =>
        [kind, ...[(x + w / 2) / width, (y + h / 2) / height, w / width, h / height].map(n => n.toFixed(6))].join(' ')).join('\n') + '\n');
    }
    files['data.yaml'] = text(`path: .\ntrain: images/train\nval: images/val\nnames:\n${NAMES.map((n, i) => `  ${i}: ${n}`).join('\n')}\n`);
  } else {
    for (const split of ['train', 'val']) {
      const chosen = frames.filter(f => f.shot.split === split);
      files[`annotations/instances_${split}.json`] = json({
        info: { description: '머신비전 합성 데이터', version: '1.0' },
        licenses: [{ id: 1, name: 'CC BY 4.0', url: 'https://creativecommons.org/licenses/by/4.0/' }],
        categories: NAMES.map((name, i) => ({ id: i + 1, name, supercategory: 'part' })),
        images: chosen.map(({ shot }) => ({ id: shot.index + 1, file_name: `${stem(shot.index)}.png`, width, height, license: 1 })),
        annotations: chosen.flatMap(({ shot, truth }) => truth.labels.map(l => ({
          id: (shot.index + 1) * 10 + l.id, image_id: shot.index + 1, category_id: l.kind + 1, bbox: l.box, area: l.area, iscrowd: 0,
          segmentation: { size: [height, width], counts: l.counts },
          part_number: l.id, visible_ratio: +l.visible.toFixed(4), truncated: l.truncated, defect_pixels: l.defectPixels, defect_bbox: l.defectBox
        })))
      });
    }
  }
  const { fovY } = frames[0].shot.camera;
  const focal = height / 2 / Math.tan(fovY * Math.PI / 360);
  files['manifest.json'] = json({
    generator: 'https://christian289-playground.github.io/dotnetwasm-vision/', runtime, settings, format,
    camera: { width, height, fx: focal, fy: focal, cx: width / 2, cy: height / 2 },
    units: { pose: 'metre', depth: 'millimetre along the optical axis, 0 = no surface' },
    families: FAMILIES, classes: Object.fromEntries(NAMES.map((n, i) => [n, CLASSES[i]])),
    frames: frames.map(({ shot, truth, hash }) => ({ ...shot, sha256: hash, labels: truth.labels.map(({ counts, ...l }) => l) }))
  });
  files['README.txt'] = text(guide(format, width, height));
  files['LICENSE-CREDITS.txt'] = text(licenses);
  // A fixed timestamp keeps the archive byte-identical for the same settings.
  return zipSync(files, { level: 0, mtime: new Date(2026, 0, 1) });
}

const guide = (format, width, height) => `머신비전 합성 데이터 (${format.toUpperCase()}, ${width}x${height})

images/{train,val}/000001.png  8비트 sRGB 검사 이미지
depth/{train,val}/000001.png   16비트 회색조. 광축 방향 거리(mm). 0은 표면 없음
masks/{train,val}/000001.png   색인 PNG. 색인 값 0은 배경·가림 물체, 1~6은 부품 번호
manifest.json                  설정, 난수 시드, 카메라 내부값, 프레임별 자세·조명·정답·SHA-256
카메라 구도를 직접 적용했다면 settings.fixedCamera에 고정 자세가, settings.pinnedFrame에 선택한 프레임 번호와 배치 시도 번호(0부터)가 있습니다.
각 프레임의 camera.position은 작업 매트 중심 기준 위치(m), right·up·back은 카메라 축입니다. 촬영 방향은 -back입니다.
distance는 회전 중심까지의 기준 거리(m), tilt는 수직 아래를 기준으로 한 각도(°), fovY는 세로 화각(°)입니다.
${format === 'yolo'
    ? `labels/{train,val}/000001.txt  부품마다 한 줄: class x_center y_center width height (0~1 정규화)
data.yaml                      Ultralytics 형식 데이터 설정`
    : `annotations/instances_{train,val}.json
                               COCO 인스턴스. bbox는 [x, y, w, h] 픽셀, segmentation은 압축하지 않은 열 우선 RLE
                               추가 항목: part_number(마스크 값), visible_ratio, truncated, defect_pixels, defect_bbox`}

클래스${format === 'coco' ? ' (COCO category_id는 아래 번호 + 1)' : ''}
${NAMES.map((n, i) => `  ${i} ${n} = ${CLASSES[i]}`).join('\n')}

상자와 면적은 깊이 검사를 통과한 부품 픽셀만으로 계산합니다. 공구에 가린 부분과 배경은 빠집니다.
구멍 누락·모서리 파손은 결함 부위가 12픽셀 이상 보이는 프레임만 남깁니다.
치수 오차는 정상품과의 비율 차이이므로 결함 부위 상자가 없습니다.
합성 이미지는 실제 카메라의 광학·표면 특성을 단순화한 것입니다. 실제 검사에 쓰기 전에 실사진으로 검증하세요.

사용 조건: 배경의 작업대·공구·베어링·팔레트·상자는 NVIDIA SimReady(CC BY 4.0) 모형을 렌더링한 것입니다.
이 데이터를 배포할 때 LICENSE-CREDITS.txt의 출처 표시를 함께 제공하세요.
`;

async function pixels(bytes) {
  const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  const { width, height } = bitmap;
  const context = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true });
  context.drawImage(bitmap, 0, 0);
  bitmap.close();
  return { width, height, data: context.getImageData(0, 0, width, height).data };
}

function depthSamples(bytes, width, height) {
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

/** Reopens the finished archive and recomputes every box and area from the decoded masks. */
export async function inspect(archive, progress) {
  const files = unzipSync(archive);
  const read = name => new TextDecoder().decode(files[name]);
  const manifest = JSON.parse(read('manifest.json'));
  const { width, height } = manifest.camera;
  const coco = manifest.format === 'coco' && Object.fromEntries(['train', 'val'].map(s => [s, JSON.parse(read(`annotations/instances_${s}.json`))]));
  const colors = new Map(PALETTE.map(([r, g, b], i) => [r << 16 | g << 8 | b, i]));
  const demand = (ok, message) => { if (!ok) throw new Error(message); };
  let objects = 0;
  for (const [n, { index, split, parts }] of manifest.frames.entries()) {
    const name = `${split}/${stem(index)}`;
    const image = await pixels(files[`images/${name}.png`]);
    const mask = await pixels(files[`masks/${name}.png`]);
    demand([image, mask].every(p => p.width === width && p.height === height), `${name}: 이미지 크기가 다릅니다.`);
    const depth = depthSamples(files[`depth/${name}.png`], width, height);
    const found = new Map();
    const ids = new Uint8Array(width * height);
    for (let y = 0, i = 0; y < height; y++) for (let x = 0; x < width; x++, i++) {
      const id = colors.get(mask.data[i * 4] << 16 | mask.data[i * 4 + 1] << 8 | mask.data[i * 4 + 2]);
      demand(id !== undefined, `${name}: 마스크에 알 수 없는 값이 있습니다.`);
      if (!id) continue;
      ids[i] = id;
      demand(depth(x, y) > 0, `${name}: 부품 픽셀에 깊이가 없습니다.`);
      const b = found.get(id);
      if (!b) found.set(id, { l: x, t: y, r: x, b: y, area: 1 });
      else { b.l = Math.min(b.l, x); b.r = Math.max(b.r, x); b.b = y; b.area++; }
    }
    const expected = [...found].sort(([a], [b]) => a - b).map(([id, b]) => ({ id, kind: parts[id - 1].kind, area: b.area, box: [b.l, b.t, b.r - b.l + 1, b.b - b.t + 1] }));
    let labels;
    if (coco) {
      labels = coco[split].annotations.filter(a => a.image_id === index + 1).map(a => {
        let at = 0, on = false;
        for (const run of a.segmentation.counts) {
          if (on) for (let k = at; k < at + run; k++) demand(ids[k % height * width + Math.floor(k / height)] === a.part_number, `${name}: RLE가 마스크와 다릅니다.`);
          at += run;
          on = !on;
        }
        demand(at === width * height, `${name}: RLE 길이가 다릅니다.`);
        return { id: a.part_number, kind: a.category_id - 1, area: a.area, box: a.bbox };
      });
    } else {
      labels = read(`labels/${name}.txt`).trim().split('\n').map((line, i) => {
        const [kind, cx, cy, w, h] = line.split(' ').map(Number);
        demand([cx - w / 2, cy - h / 2, 1 - cx - w / 2, 1 - cy - h / 2].every(v => v > -2e-6) && w > 0 && h > 0, `${name}: 상자가 이미지를 벗어났습니다.`);
        return { ...expected[i], kind, box: [(cx - w / 2) * width, (cy - h / 2) * height, w * width, h * height] };
      });
    }
    demand(labels.length === expected.length, `${name}: 라벨 수가 마스크와 다릅니다.`);
    labels.forEach((l, i) => {
      const e = expected[i];
      demand(l.id === e.id && l.kind === e.kind && l.area === e.area && l.box.every((v, k) => Math.abs(v - e.box[k]) < .01), `${name}: 라벨이 마스크와 다릅니다.`);
    });
    objects += labels.length;
    progress(n + 1);
  }
  return { frames: manifest.frames.length, objects };
}
