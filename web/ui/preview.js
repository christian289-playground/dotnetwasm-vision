import { CLASSES, FAMILIES } from '../parts.js';
import { PALETTE } from '../data/png.js';
import { ATTEMPTS } from '../capture.js';

const $ = id => document.getElementById(id);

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

export function createPreview() {
  let shown, view = 'truth';
  const scratch = document.createElement('canvas');
  for (const input of document.querySelectorAll('[name=view]')) input.addEventListener('change', () => {
    view = input.value;
    paint($('image'), shown, view);
  });

  function show(frame, cameraLock) {
    shown = frame;
    const { shot, truth, width, height } = frame;
    paint($('image'), frame, view);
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

  function thumbnail(frame) {
    const canvas = view === 'truth' ? $('image') : scratch;
    if (canvas === scratch) paint(canvas, frame, 'truth');
    const small = document.createElement('canvas');
    small.width = 160;
    small.height = 120;
    const g = small.getContext('2d');
    g.imageSmoothingQuality = 'high';
    g.drawImage(canvas, 0, 0, 160, 120);
    return small;
  }
  return { show, thumbnail };
}
