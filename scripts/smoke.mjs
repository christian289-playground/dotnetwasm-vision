import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { unzipSync, unzlibSync } from 'fflate';
import { verify } from './browser.mjs';
import { compareRenderers } from './renderers.mjs';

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
  await compareRenderers(page, '.viewport');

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
  // No canvas click should be needed on load or after using the camera toolbar.
  const coordinates = () => page.textContent('#view-coords');
  const initialEye = await coordinates();
  await page.keyboard.press('w');
  assert.notEqual(await coordinates(), initialEye, '처음 연 화면에서 W 이동이 되지 않습니다.');
  await page.click('#home');
  assert.equal(await coordinates(), initialEye);
  await page.keyboard.press('e');
  assert.notEqual(await coordinates(), initialEye, '시점 초기화 버튼을 누른 뒤 E 이동이 되지 않습니다.');
  await page.click('#home');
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

  // Looking around must not move the eye; moving the observer must not silently edit a shot.
  const stage = page.locator('#stage');
  const drag = async (button, dx, dy, surface = stage) => {
    const b = await surface.boundingBox();
    const x = b.x + b.width / 2, y = b.y + b.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down({ button });
    await page.mouse.move(x + dx, y + dy, { steps: 3 });
    await page.mouse.up({ button });
  };
  await page.click('#use-view');
  await page.waitForSelector('#use-view:enabled');
  assert.ok(await page.isHidden('#rejected'), '첫 화면에서 바로 촬영한 부품이 식별되지 않습니다.');
  await page.click('#auto-view');
  await page.waitForSelector('#use-view:enabled');
  await page.click('#look');
  const eye = await coordinates();
  const tilt = await page.textContent('#view-tilt');
  await page.click('#free-look');
  await page.keyboard.press('ArrowUp');
  assert.equal(await coordinates(), eye);
  assert.notEqual(await page.textContent('#view-tilt'), tilt, '제자리 회전 버튼을 누른 뒤 방향키가 작동하지 않습니다.');
  const turned = await page.textContent('#view-tilt');
  await drag('left', 15, 24);
  assert.equal(await coordinates(), eye);
  assert.notEqual(await page.textContent('#view-tilt'), turned);
  await page.click('#free-look');
  await page.click('#look');
  await drag('right', 12, 4);
  assert.notEqual(await coordinates(), eye, '우클릭 이동이 관찰 위치를 바꾸지 못했습니다.');
  const panned = await coordinates();
  await stage.press('d');
  assert.notEqual(await coordinates(), panned);
  await stage.press('-');
  await stage.press('-');
  await stage.press('-');
  await stage.press('ArrowUp');
  assert.equal(await pixels(), first);

  // The committed pose must drive both preview and every ZIP plane, not follow further navigation.
  await page.click('#use-view');
  await page.waitForSelector('#use-view:enabled');
  assert.ok(await page.isDisabled('#tilt-min'));
  const composed = await pixels();
  assert.notEqual(composed, first);

  // Steering the lens must change what the sensor sees without moving either camera.
  const sensorPosition = await coordinates();
  const originalTilt = await page.textContent('#now-tilt');
  const image = page.locator('#image');
  await drag('left', 12, -8, image);
  await page.waitForSelector('#use-view:enabled');
  assert.notEqual(await pixels(), composed);
  assert.notEqual(await page.textContent('#now-tilt'), originalTilt);
  assert.equal(await coordinates(), sensorPosition);
  const dragTilt = await page.textContent('#now-tilt');
  await image.press('ArrowDown');
  await page.waitForSelector('#use-view:enabled');
  const finalTilt = await page.textContent('#now-tilt');
  assert.notEqual(finalTilt, dragTilt);
  await page.click('#look');
  assert.equal(await coordinates(), sensorPosition, '렌즈를 돌리다가 촬영 위치가 바뀌었습니다.');
  assert.equal(await page.textContent('#view-tilt'), finalTilt);

  // Move the actual sensor, not the observer. The next batch must contain the new origin.
  const lensPosition = async () => (await page.textContent('#lens-position')).match(/-?\d+/g).map(Number);
  const [x, y, z] = await lensPosition();
  await image.press('Shift+e');
  await page.waitForSelector('#use-view:enabled');
  const moved = await lensPosition();
  assert.ok(moved[1] > y && moved[0] === x && moved[2] === z);
  assert.equal(await coordinates(), sensorPosition, '촬영 카메라 이동이 관찰자까지 옮겼습니다.');
  const manual = await pixels();
  const distance = await page.textContent('#now-distance');
  await page.click('#home');
  assert.equal(await pixels(), manual);
  await page.fill('#count', '2');
  const fixed = await batch();
  assert.equal(fixed.text, '완료');
  const locked = JSON.parse(Buffer.from(fixed.files['manifest.json']));
  assert.equal(locked.frames.length, 2);
  for (const frame of locked.frames) {
    assert.deepEqual(frame.camera, locked.settings.fixedCamera);
    assert.equal(`${Math.round(frame.camera.distance * 1000)}mm`, distance);
    assert.equal(`${frame.camera.tilt.toFixed(1)}°`, finalTilt);
    assert.deepEqual(frame.camera.position.map(x => Math.round(x * 1000)), moved);
  }
  const captured = png(fixed.files[`images/${locked.frames[0].split}/000001.png`]);
  let hash = 0;
  for (let y = 0; y < captured.height; y++) for (let x = 0; x < captured.width * 3; x += 3) {
    for (let c = 0; c < 3; c++) hash = Math.imul(hash, 31) + captured.at(x + c, y) | 0;
    hash = Math.imul(hash, 31) + 255 | 0;
  }
  assert.equal(hash, manual, '고정한 미리보기와 ZIP의 첫 사진이 다릅니다.');
  await page.click('#auto-view');
  await page.waitForSelector('#use-view:enabled');
  assert.equal(await pixels(), second, '자동 촬영 복귀 후 기존 시드 구도가 달라졌습니다.');
  assert.ok(await page.isEnabled('#tilt-min'));
  await page.click('#previous');
  await page.waitForSelector('#use-view:enabled');
  await page.check('[name=view][value=truth]', { force: true });
  // Aiming at empty space must not auto-centre the lens or move the parts to get a valid label.
  await page.click('#look');
  const autoEye = await coordinates();
  await page.click('#home');
  await page.locator('#lens-pitch').press('End');
  await page.waitForSelector('#use-view:enabled');
  assert.equal(await page.locator('#labels li').count(), 0);
  assert.ok(await page.isVisible('#rejected'));
  assert.equal(await page.textContent('#now-tilt'), '180.0°');
  await page.click('#pick-target');
  const bench = await stage.boundingBox();
  await stage.click({ position: { x: bench.width / 2, y: bench.height * .68 } });
  await page.waitForSelector('#use-view:enabled');
  assert.ok(await page.locator('#labels li').count() > 0);
  assert.ok(Number(await page.inputValue('#lens-pitch')) < 0);
  const targeting = () => page.getAttribute('#pick-target', 'aria-pressed');
  const bearing = () => page.inputValue('#lens-yaw');
  const firstBearing = await bearing();
  const observer = await coordinates();
  assert.equal(await targeting(), 'true');
  await stage.click({ position: { x: bench.width * .4, y: bench.height * .6 } });
  await page.waitForSelector('#use-view:enabled');
  assert.notEqual(await bearing(), firstBearing, '두 번째 클릭으로 조준 지점이 바뀌지 않았습니다.');
  assert.equal(await targeting(), 'true');
  assert.equal(await coordinates(), observer);
  assert.deepEqual(await lensPosition(), autoEye.match(/-?\d+/g).map(Number));

  // A pick is a direction change, not an instruction to keep following a point.
  const picked = await bearing();
  const prior = await lensPosition();
  await page.locator('#camera-x').fill(String(prior[0] + 50));
  await page.locator('#camera-x').press('Tab');
  await page.waitForSelector('#use-view:enabled');
  const translated = await lensPosition();
  assert.deepEqual(translated, [prior[0] + 50, prior[1], prior[2]]);
  assert.equal(await bearing(), picked, '위치를 옮긴 뒤에도 이전 지점을 추적합니다.');
  assert.equal(await targeting(), 'true');
  await drag('left', 18, -10, page.locator('#camera-grip'));
  await page.waitForSelector('#use-view:enabled');
  assert.notDeepEqual(await lensPosition(), translated);
  assert.equal(await coordinates(), observer);
  assert.equal(await targeting(), 'true');
  await stage.click({ position: { x: bench.width * .58, y: bench.height * .66 } });
  await page.waitForSelector('#use-view:enabled');
  assert.notEqual(await bearing(), picked);
  await page.click('#auto-view');
  await page.waitForSelector('#use-view:enabled');
  assert.equal(await page.textContent('#now-tilt'), tilt);
  assert.equal(await targeting(), 'true');
  await page.keyboard.press('Escape');
  assert.equal(await targeting(), 'false');
  await page.click('#pick-target');
  await page.click('#pick-target');
  assert.equal(await targeting(), 'false');
  console.log('✓ 촬영 카메라 좌표·키·드래그 이동, 추적 없는 연속 조준과 명시적 해제');
  console.log('✓ 관찰 이동·제자리 회전·렌즈 직접 회전·빈 장면·3D 조준·고정 구도 배치와 RGB 일치·자동 복귀');

  // A single-valued range must reach the renderer, and crossing thumbs must stay ordered.
  await slide('distance-min', 1000);
  assert.equal(await page.inputValue('#distance-max'), '1000');
  await page.waitForFunction(() => document.querySelector('#now-distance').textContent === '1000mm');
  await slide('defectRate', 0);
  await page.waitForFunction(() => !document.querySelector('#labels .bad'));
  const beforeSlider = await coordinates();
  const slider = page.locator('#tilt-min');
  const tiltValue = Number(await slider.inputValue());
  await slider.press('ArrowRight');
  assert.ok(Number(await slider.inputValue()) > tiltValue);
  assert.equal(await coordinates(), beforeSlider, '슬라이더를 조절할 때 카메라도 움직입니다.');
  await slider.press('ArrowLeft');
  await page.waitForSelector('#use-view:enabled');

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
