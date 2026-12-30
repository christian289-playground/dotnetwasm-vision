import { unzipSync } from 'fflate';
import { PALETTE, pixels, depthSamples } from './png.js';
import { stem } from '../dataset.js';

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
