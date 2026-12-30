import { boot, fail, ready } from './lab.js';
import { createStation } from './station.js';
import { bindLens } from './lens.js';
import { digest, encode, inspect, pack, PALETTE } from './dataset.js';
import { CLASSES, FAMILIES } from './parts.js';

const $ = id => document.getElementById(id);
const ATTEMPTS = 12;
const DEFAULTS = {
  parts: [3, 5], defectRate: 60, sizeError: [6, 12], chipSize: [8, 12], occlusion: 50,
  distance: [620, 900], tilt: [12, 42], light: [.8, 1.6], kelvin: [3800, 6500], noise: [1, 5]
};
// [key, name, unit, minimum, maximum, step]
const RANGES = {
  subject: [
    ['parts', '부품 수', '개', 1, 6, 1], ['defectRate', '불량 비율', '%', 0, 100, 5],
    ['sizeError', '치수 오차', '%', 3, 12, 1], ['chipSize', '파손 반경', 'mm', 5, 13, 1],
    ['occlusion', '공구 가림 확률', '%', 0, 100, 5]
  ],
  optics: [
    ['distance', '촬영 거리', 'mm', 450, 1200, 10], ['tilt', '카메라 기울기', '°', 0, 55, 1],
    ['light', '조명 세기', '배', .2, 3, .1], ['kelvin', '색온도', 'K', 2700, 7500, 100],
    ['noise', '센서 잡음 σ', 'DN', 0, 20, .5]
  ]
};

const values = structuredClone(DEFAULTS);
let vision, station, runtimeName, showLens;
let cameraLock = null;
let index = 0, view = 'truth', shown, dirty = false, working = false, batch, archiveUrl;

function buildRanges() {
  for (const [group, rows] of Object.entries(RANGES)) {
    $(group).append(...rows.map(([key, name, unit, min, max, step]) => {
      const row = document.createElement('div');
      const pair = Array.isArray(DEFAULTS[key]);
      row.className = 'range';
      row.innerHTML = `<div class="range-head"><span>${name}</span><output id="${key}-out"></output></div><div class="track${pair ? ' pair' : ''}"></div>`;
      const inputs = (pair ? ['최소', '최대'] : ['']).map((end, i) => {
        const input = Object.assign(document.createElement('input'), { type: 'range', min, max, step, id: pair ? `${key}-${i ? 'max' : 'min'}` : key });
        input.setAttribute('aria-label', `${name} ${end}`.trim());
        input.addEventListener('input', () => {
          if (pair) {
            values[key][i] = +input.value;
            // Pushing one thumb past the other carries it along, so the range is always valid.
            if (values[key][0] > values[key][1]) values[key][1 - i] = +input.value;
          } else values[key] = +input.value;
          showRange(key);
          refresh();
        });
        return input;
      });
      row.lastChild.append(...inputs);
      showRange.rows[key] = { inputs, unit, min, max, output: row.querySelector('output'), track: row.lastChild };
      return row;
    }));
    rows.forEach(([key]) => showRange(key));
  }
}
function showRange(key) {
  const { inputs, unit, min, max, output, track } = showRange.rows[key];
  const list = [values[key]].flat();
  inputs.forEach((input, i) => { input.value = list[i]; });
  output.textContent = (list[0] === list.at(-1) ? list[0] : list.join('–')) + unit;
  const share = v => (v - min) / (max - min) * 100 + '%';
  track.style.setProperty('--from', list.length > 1 ? share(list[0]) : '0%');
  track.style.setProperty('--to', share(list.at(-1)));
}
showRange.rows = {};

function settings() {
  const seed = $('seed').valueAsNumber;
  if (!Number.isInteger(seed) || seed < 0 || seed > 4294967295) throw new Error('시드는 0~4294967295 사이의 정수여야 합니다.');
  return {
    seed, ...structuredClone(values), ...cameraLock, defectRate: values.defectRate / 100, occlusion: values.occlusion / 100,
    families: [...document.querySelectorAll('[name=family]:checked')].map(i => +i.value)
  };
}
const imageSize = () => $('size').value.split('x').map(Number);

function setCamera(pose) {
  // Preserve the exact arrangement in the viewfinder, even if auto mode had retried the shot.
  cameraLock = pose ? { fixedCamera: pose, pinnedFrame: { index: shown.shot.index, attempt: shown.shot.attempt } } : null;
  $('capture-mode').textContent = pose ? '구도 고정' : '자동 촬영';
  $('auto-view').hidden = !pose;
  $('optics-note').textContent = pose
    ? '구도를 고정해 거리와 기울기는 바뀌지 않습니다. 조명과 잡음만 범위 안에서 뽑습니다.'
    : '프레임마다 범위 안에서 값을 뽑습니다.';
  for (const key of ['distance', 'tilt']) {
    const { inputs, track } = showRange.rows[key];
    for (const input of inputs) input.disabled = !!pose;
    track.parentElement.classList.toggle('inactive', !!pose);
  }
  clearResult();
  refresh();
}

/** One frame: plan, build, render, expose, annotate. Compositions that hide a defect are planned again. */
async function shoot(options, frameIndex, [width, height]) {
  const text = JSON.stringify(options);
  station.resize(width, height);
  let shot, truth, planes;
  const pinned = options.pinnedFrame?.index === frameIndex;
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    shot = JSON.parse(vision.Plan(text, frameIndex, pinned ? options.pinnedFrame.attempt : attempt));
    await station.arrange(shot);
    planes = station.capture(width, height);
    truth = JSON.parse(vision.Annotate(shot.parts.map(p => p.kind)));
    // A blank view through a manually aimed lens is intentional. Don't hunt for another subject.
    if (!truth.rejected || pinned || (options.fixedCamera && truth.labels.length === 0)) break;
    if (batch) {
      await breathe();
      if (batch.cancelled) throw new DOMException('', 'AbortError');
    }
  }
  vision.Expose(options.seed | 0, frameIndex, shot.attempt, shot.noise);
  return { shot, truth, width, height, rgb: planes.rgb(), depth: planes.depth(), mask: planes.mask() };
}

function rgba(frame, mode) {
  const { width, height, rgb, depth, mask, truth: { near, far } } = frame;
  const image = new ImageData(width, height);
  const out = new Uint32Array(image.data.buffer);
  for (let i = 0; i < out.length; i++) {
    let r = rgb[i * 3], g = rgb[i * 3 + 1], b = rgb[i * 3 + 2];
    if (mode === 'depth') {
      // Near is warm, far is cool; the scale spans the parts with some margin.
      const mm = depth[i * 2] << 8 | depth[i * 2 + 1];
      const t = mm ? Math.min(1, Math.max(0, (mm / 1000 - near + .04) / (far - near + .14))) : 1;
      r = 255 * Math.min(1, 1.35 * (1 - t) ** .8);
      g = 235 * Math.sin(Math.PI * Math.min(1, .12 + t * .8)) ** 1.4;
      b = mm ? 70 + 150 * t : 20;
    } else if (mode === 'mask') [r, g, b] = mask[i] ? PALETTE[mask[i]] : [16, 17, 22];
    else if (mode === 'truth' && mask[i]) {
      const edge = mask[i - 1] !== mask[i] || mask[i + 1] !== mask[i] || mask[i - width] !== mask[i] || mask[i + width] !== mask[i];
      const k = edge ? .85 : .16, c = PALETTE[mask[i]];
      [r, g, b] = [r + (c[0] - r) * k, g + (c[1] - g) * k, b + (c[2] - b) * k];
    }
    out[i] = 0xff000000 | b << 16 | g << 8 | r;
  }
  return image;
}

function paint(canvas, frame, mode) {
  const { width, height, truth } = frame;
  canvas.width = width;
  canvas.height = height;
  const g = canvas.getContext('2d');
  g.putImageData(rgba(frame, mode), 0, 0);
  if (mode !== 'truth') return;
  const unit = width / 640;
  g.font = `700 ${14 * unit}px system-ui, sans-serif`;
  g.textBaseline = 'middle';
  for (const l of truth.labels) {
    const [x, y, w, h] = l.box, color = `rgb(${PALETTE[l.id]})`;
    g.lineWidth = 2 * unit;
    g.strokeStyle = color;
    g.strokeRect(x, y, w, h);
    if (l.defectBox) {
      const [dx, dy, dw, dh] = l.defectBox, pad = 4 * unit;
      g.setLineDash([5 * unit, 3 * unit]);
      g.strokeStyle = '#ff6b63';
      g.strokeRect(dx - pad, dy - pad, dw + pad * 2, dh + pad * 2);
      g.setLineDash([]);
    }
  }
  // Tags go on last so that no box line crosses their text.
  for (const l of truth.labels) {
    const [x, y] = l.box;
    const name = `${l.id} ${CLASSES[l.kind]}`, tag = g.measureText(name).width + 12 * unit, high = 22 * unit;
    const tx = Math.min(Math.max(0, x - unit), width - tag), ty = y > high ? y - high : y;
    g.fillStyle = `rgb(${PALETTE[l.id]})`;
    g.fillRect(tx, ty, tag, high);
    g.fillStyle = '#14121d';
    g.fillText(name, tx + 6 * unit, ty + high / 2 + unit);
  }
}

function show(frame) {
  shown = frame;
  const { shot, truth, width, height } = frame;
  showLens(shot.camera);
  paint($('image'), frame, view);
  station.draw();
  $('frame-number').textContent = `프레임 ${shot.index + 1}`;
  $('frame-split').textContent = shot.split === 'val' ? '검증용' : '학습용';
  $('rejected').hidden = !truth.rejected;
  $('rejected').textContent = !truth.rejected ? '' : cameraLock
    ? `미리보기만 표시합니다. ${truth.rejected} — 학습용으로 저장하려면 부품이 보이도록 렌즈를 돌리세요.`
    : `${ATTEMPTS}번 배치해도 조건을 만족하지 못해 데이터셋에서 제외됩니다: ${truth.rejected}`;
  const focal = height / 2 / Math.tan(shot.camera.fovY * Math.PI / 360);
  for (const [id, value] of Object.entries({
    distance: `${Math.round(shot.camera.distance * 1000)}mm`, tilt: `${shot.camera.tilt.toFixed(1)}°`,
    scale: `${(shot.camera.distance * 1000 / focal).toFixed(2)}mm/px`, light: `${shot.light.intensity.toFixed(2)}배`,
    kelvin: `${Math.round(shot.light.kelvin)}K`, noise: `${shot.noise.toFixed(1)}DN`
  })) $(`now-${id}`).textContent = value;
  $('labels').replaceChildren(...truth.labels.map(l => {
    const part = shot.parts[l.id - 1], item = document.createElement('li');
    const detail = l.kind === 2 ? `기준 대비 ${part.amount}%` : l.defectPixels ? `결함 ${l.defectPixels}px` : '';
    item.style.setProperty('--c', `rgb(${PALETTE[l.id]})`);
    item.className = l.kind ? 'bad' : '';
    item.innerHTML = `<b>${CLASSES[l.kind]}</b><span>${FAMILIES[part.family]}${detail && ' · ' + detail}</span><span class="mono">${l.area.toLocaleString()}px · 보임 ${Math.round(l.visible * 100)}%</span>`;
    return item;
  }));
  $('label-count').textContent = `${truth.labels.length}개`;
}

/** Coalesces edits: while one frame renders, only the latest settings wait behind it. */
async function refresh() {
  dirty = true;
  if (working || batch) return;
  working = true;
  $('use-view').disabled = true;
  try {
    while (dirty && !batch) {
      dirty = false;
      await new Promise(requestAnimationFrame);
      const frame = await shoot(settings(), index, imageSize());
      if (!batch && !dirty) show(frame);
      message('');
    }
  } catch (error) {
    message(error.message, true);
  } finally {
    working = false;
    $('use-view').disabled = false;
  }
}

function message(value, bad = false) {
  $('message').textContent = value;
  $('message').classList.toggle('bad', bad);
}
function progress(done, total, value) {
  $('progress').value = done / total;
  message(value);
}
const breathe = () => new Promise(resolve => setTimeout(resolve));

function setRunning(running) {
  for (const set of document.querySelectorAll('fieldset')) set.disabled = running;
  $('run').hidden = running;
  $('cancel').hidden = !running;
  $('progress').hidden = !running;
}

function clearResult() {
  URL.revokeObjectURL(archiveUrl);
  archiveUrl = undefined;
  $('result').hidden = true;
  $('sheet').replaceChildren();
}

function thumbnail(frame) {
  const button = document.createElement('button'), canvas = document.createElement('canvas');
  paint(canvas, frame, 'truth');
  const small = document.createElement('canvas');
  small.width = 160;
  small.height = 120;
  const g = small.getContext('2d');
  g.imageSmoothingQuality = 'high';
  g.drawImage(canvas, 0, 0, 160, 120);
  button.type = 'button';
  button.append(small);
  button.setAttribute('aria-label', `프레임 ${frame.shot.index + 1} 보기`);
  button.addEventListener('click', () => { if (!batch) { index = frame.shot.index; refresh(); } });
  $('sheet').append(button);
}

async function run() {
  if (batch) return;
  const job = batch = { cancelled: false };
  const stop = () => { if (job.cancelled) throw new DOMException('', 'AbortError'); };
  let options, size, count, format;
  try {
    options = settings();
    count = $('count').valueAsNumber;
    if (!Number.isInteger(count) || count < 1 || count > 100) throw new Error('수량은 1~100장이어야 합니다.');
    if (!options.families.length) throw new Error('부품을 하나 이상 선택하세요.');
    size = imageSize();
    format = $('format').value;
  } catch (error) {
    batch = undefined;
    message(error.message, true);
    return;
  }
  setRunning(true);
  clearResult();
  const frames = [], tally = [0, 0, 0, 0];
  let excluded = 0, occluded = 0;
  try {
    while (working) await breathe();
    for (let i = 0; i < count; i++) {
      progress(i, count, `${i + 1} / ${count}장 촬영 중`);
      await breathe();
      stop();
      const frame = await shoot(options, i, size);
      index = i;
      show(frame);
      if (frame.truth.rejected) { excluded++; continue; }
      const files = encode(frame);
      frames.push({ shot: frame.shot, truth: frame.truth, files, hash: await digest(files) });
      for (const l of frame.truth.labels) { tally[l.kind]++; if (l.visible < .98) occluded++; }
      thumbnail(frame);
    }
    if (!frames.length) throw new Error(options.fixedCamera
      ? '이 구도에서 저장할 수 있는 프레임이 없습니다. 구도를 조정하거나 자동 촬영으로 복귀하세요.'
      : '조건을 만족하는 프레임이 없습니다. 가림 확률이나 부품 수를 낮추세요.');
    const again = [...new Set([0, frames.length >> 1, frames.length - 1])];
    for (const [n, i] of again.entries()) {
      progress(n, again.length, `같은 시드로 다시 촬영해 비교 중 (${n + 1} / ${again.length})`);
      await breathe();
      stop();
      if (await digest(encode(await shoot(options, frames[i].shot.index, size))) !== frames[i].hash) {
        throw new Error(`프레임 ${frames[i].shot.index + 1}을 같은 시드로 다시 촬영했지만 결과가 다릅니다.`);
      }
    }
    progress(0, 1, '압축 파일을 만드는 중');
    await breathe();
    const archive = pack(frames, { settings: options, format, width: size[0], height: size[1], licenses: await notices(), runtime: runtimeName });
    const checked = await inspect(archive, n => { stop(); progress(n, frames.length, `압축 파일을 다시 열어 라벨 검사 중 (${n} / ${frames.length})`); });
    stop();
    archiveUrl = URL.createObjectURL(new Blob([archive], { type: 'application/zip' }));
    Object.assign($('download'), { href: archiveUrl, download: `vision-${format}-${options.seed}-${frames.length}.zip` });
    $('download').textContent = `ZIP 내려받기 · ${(archive.length / 1048576).toFixed(1)}MB`;
    $('tally').replaceChildren(...tally.map((n, kind) => {
      const row = document.createElement('div');
      row.innerHTML = `<dt>${CLASSES[kind]}</dt><dd class="mono">${n}</dd>`;
      row.style.setProperty('--share', n / Math.max(...tally));
      return row;
    }));
    $('checks').textContent = `${checked.frames}장·부품 ${checked.objects}개의 라벨이 압축 파일 속 마스크와 일치합니다. `
      + `${again.length}장은 다시 촬영해도 바이트까지 같았습니다. 일부 가려진 부품은 ${occluded}개입니다.`
      + (excluded ? ` 조건을 만족하지 못한 ${excluded}장은 뺐습니다.` : '');
    $('result').hidden = false;
    message('완료');
  } catch (error) {
    clearResult();
    if (error.name === 'AbortError') message(`${frames.length}장에서 취소했습니다. 파일은 만들지 않았습니다.`);
    else { console.warn(error); message(error.message, true); }
  } finally {
    batch = undefined;
    setRunning(false);
  }
}
const notices = async () => {
  const response = await fetch('./credits.txt');
  if (!response.ok) throw new Error('모형 출처 파일을 불러오지 못했습니다.');
  return response.text();
};

function step(by) {
  if (batch) return;
  index = Math.max(0, index + by);
  refresh();
}

function reset() {
  Object.assign(values, structuredClone(DEFAULTS));
  Object.keys(DEFAULTS).forEach(showRange);
  for (const input of document.querySelectorAll('[name=family]')) input.checked = true;
  for (const id of ['seed', 'count']) $(id).value = $(id).defaultValue;
  for (const id of ['size', 'format']) $(id).selectedIndex = 0;
  index = 0;
  station.home();
  setCamera(null);
}

function bind() {
  showLens = bindLens(station, setCamera);
  for (const input of document.querySelectorAll('[name=family]')) input.addEventListener('change', refresh);
  for (const id of ['seed', 'size']) $(id).addEventListener('change', refresh);
  $('dice').addEventListener('click', () => { $('seed').value = crypto.getRandomValues(new Uint32Array(1))[0]; index = 0; refresh(); });
  $('previous').addEventListener('click', () => step(-1));
  $('next').addEventListener('click', () => step(1));
  $('reset').addEventListener('click', reset);
  $('home').addEventListener('click', station.home);
  $('look').addEventListener('click', station.look);
  $('use-view').addEventListener('click', () => setCamera(station.pose()));
  $('auto-view').addEventListener('click', () => setCamera(null));
  $('run').addEventListener('click', run);
  $('cancel').addEventListener('click', () => { batch.cancelled = true; message('취소하는 중'); });
  for (const input of document.querySelectorAll('[name=view]')) input.addEventListener('change', () => {
    view = input.value;
    paint($('image'), shown, view);
  });
  $('stage').addEventListener('webglcontextlost', () => fail(new Error('그래픽 장치 연결이 끊겼습니다. 페이지를 새로 고치세요.')));
}

try {
  buildRanges();
  const { exports, runtime } = await boot();
  vision = exports.Vision;
  runtimeName = exports.Host.Runtime();
  station = await createStation($('stage'), runtime, vision);
  bind();
  station.home();
  show(await shoot(settings(), index, imageSize()));
  for (const set of document.querySelectorAll('fieldset')) set.disabled = false;
  $('run').disabled = false;
  ready();
} catch (error) {
  fail(error);
}
