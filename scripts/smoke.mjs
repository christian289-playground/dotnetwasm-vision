import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { unzipSync, unzlibSync } from 'fflate';
import { verify } from './browser.mjs';

// Reads the unfiltered PNGs the app writes, independently of its own checker.
function png(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset);
  const width = view.getUint32(16), height = view.getUint32(20), stride = Math.ceil(width * bytes[24] * (bytes[25] === 2 ? 3 : 1) / 8);
  const data = [];
  for (let at = 8; at < bytes.length; at += view.getUint32(at) + 12) {
    if (Buffer.from(bytes.subarray(at + 4, at + 8)).toString() === 'IDAT') data.push(bytes.subarray(at + 8, at + 8 + view.getUint32(at)));
  }
  const rows = unzlibSync(Buffer.concat(data));
  assert.equal(rows.length, (stride + 1) * height);
  return { width, height, bits: bytes[24], at: (x, y) => rows[y * (stride + 1) + 1 + x] };
}
function boxes({ width, height, at }) {
  const found = {};
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const id = at(x, y);
    if (!id) continue;
    const b = found[id] ??= [x, y, x, y, 0];
    b[0] = Math.min(b[0], x); b[1] = Math.min(b[1], y); b[2] = Math.max(b[2], x); b[3] = Math.max(b[3], y); b[4]++;
  }
  return Object.entries(found).map(([id, [l, t, r, b, area]]) => ({ id: +id, box: [l, t, r - l + 1, b - t + 1], area }));
}

await verify(async (page, checkPage) => {
  const pixels = () => page.$eval('#image', c => {
    const data = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let hash = 0;
    for (const v of data) hash = Math.imul(hash, 31) + v | 0;
    return hash;
  });
  const settled = async (before) => { while (await pixels() === before) await page.waitForTimeout(50); return pixels(); };
  const slide = (id, value) => page.$eval('#' + id, (input, v) => { input.value = v; input.dispatchEvent(new Event('input')); }, String(value));
  const batch = async () => {
    await page.click('#run');
    await page.waitForSelector('#run:not([hidden])', { timeout: 240000 });
    const text = await page.textContent('#message');
    if (await page.isHidden('#result')) return { text };
    const waiting = page.waitForEvent('download');
    await page.click('#download');
    const bytes = new Uint8Array(readFileSync(await (await waiting).path()));
    return { text, bytes, files: unzipSync(bytes) };
  };
  await page.screenshot({ path: 'artifacts/desktop.png', fullPage: true });

  // Each view shows different data from the same frame, and stepping back restores a frame exactly.
  const seen = new Set();
  for (const name of ['truth', 'depth', 'mask', 'rgb']) {
    await page.check(`[name=view][value=${name}]`, { force: true });
    seen.add(await pixels());
  }
  assert.equal(seen.size, 4);
  // Compared as RGB: Chrome may switch how it smooths the overlay's text between reads.
  const first = await pixels();
  await page.click('#next');
  const second = await settled(first);
  await page.click('#previous');
  assert.equal(await settled(second), first, '같은 시드의 프레임이 달라졌습니다.');
  await page.check('[name=view][value=truth]', { force: true });

  // A single-valued range must reach the renderer, and crossing thumbs must stay ordered.
  await slide('distance-min', 1000);
  assert.equal(await page.inputValue('#distance-max'), '1000');
  await page.waitForFunction(() => document.querySelector('#now-distance').textContent === '1000mm');
  await slide('defectRate', 0);
  await page.waitForFunction(() => !document.querySelector('#labels .bad'));
  await page.focus('#stage');
  await page.keyboard.press('ArrowLeft');

  // Invalid input is refused with a reason.
  await page.fill('#seed', '-1');
  await page.click('#run');
  assert.match(await page.textContent('#message'), /시드/);
  await page.click('#reset');
  await page.waitForFunction(() => document.querySelector('#message').textContent === '');
  assert.equal(await page.inputValue('#seed'), '2026');

  // Cancelling leaves no file behind.
  await page.fill('#count', '60');
  await page.click('#run');
  await page.waitForSelector('#sheet button');
  await page.click('#cancel');
  await page.waitForSelector('#run:not([hidden])');
  assert.match(await page.textContent('#message'), /취소/);
  assert.ok(await page.isHidden('#result'));

  // YOLO: every line must match a box recomputed here from the mask file.
  await page.fill('#count', '6');
  await page.selectOption('#size', '512x384');
  const yolo = await batch();
  assert.equal(yolo.text, '완료');
  await page.screenshot({ path: 'artifacts/result.png', fullPage: true });
  const manifest = JSON.parse(Buffer.from(yolo.files['manifest.json']));
  const kinds = new Set();
  for (const { index, split, labels } of manifest.frames) {
    const name = `${split}/${String(index + 1).padStart(6, '0')}`;
    const image = png(yolo.files[`images/${name}.png`]), depth = png(yolo.files[`depth/${name}.png`]);
    assert.deepEqual([image.width, image.height, depth.width, depth.bits], [512, 384, 512, 16]);
    const expected = boxes(png(yolo.files[`masks/${name}.png`]));
    const lines = Buffer.from(yolo.files[`labels/${name}.txt`]).toString().trim().split('\n').map(l => l.split(' ').map(Number));
    assert.equal(lines.length, expected.length);
    lines.forEach(([kind, cx, cy, w, h], i) => {
      kinds.add(kind);
      [(cx - w / 2) * 512, (cy - h / 2) * 384, w * 512, h * 384].forEach((v, k) => assert.ok(Math.abs(v - expected[i].box[k]) < .01, name));
      assert.equal(labels[i].area, expected[i].area);
      if (kind === 1 || kind === 3) assert.ok(labels[i].defectPixels >= 12);
    });
  }
  assert.ok(kinds.size > 1, '한 종류의 부품만 만들었습니다.');
  assert.match(Buffer.from(yolo.files['LICENSE-CREDITS.txt']).toString(), /NVIDIA SimReady assets — CC BY 4\.0/);
  assert.ok(yolo.files['data.yaml'] && yolo.files['README.txt']);
  assert.deepEqual((await batch()).bytes, yolo.bytes, '같은 설정의 ZIP이 다릅니다.');

  // COCO: the run lengths must rebuild the mask.
  await page.selectOption('#format', 'coco');
  const coco = await batch();
  let annotations = 0;
  for (const split of ['train', 'val']) {
    const set = JSON.parse(Buffer.from(coco.files[`annotations/instances_${split}.json`]));
    for (const a of set.annotations) {
      const mask = png(coco.files[`masks/${split}/${set.images.find(i => i.id === a.image_id).file_name}`]);
      let at = 0;
      a.segmentation.counts.forEach((run, i) => {
        for (const end = at + run; at < end; at++) assert.equal(mask.at(Math.floor(at / 384), at % 384) === a.part_number, i % 2 === 1);
      });
      assert.equal(at, 512 * 384);
      annotations++;
    }
  }
  assert.ok(annotations >= 6);
  console.log(`✓ YOLO·COCO ZIP, 부품 ${annotations}개 정답 대조, 재현성, 취소`);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => scrollTo(0, 0));
  await page.waitForTimeout(500);
  await page.screenshot({ path: 'artifacts/mobile.png', fullPage: true });
  await checkPage();
});
