const $ = id => document.getElementById(id);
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

export function createSettings(refresh) {
  const values = structuredClone(DEFAULTS);
  const ranges = {};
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
        ranges[key] = { inputs, unit, min, max, output: row.querySelector('output'), track: row.lastChild };
        return row;
      }));
      rows.forEach(([key]) => showRange(key));
    }
  }
  function showRange(key) {
    const { inputs, unit, min, max, output, track } = ranges[key];
    const list = [values[key]].flat();
    inputs.forEach((input, i) => { input.value = list[i]; });
    output.textContent = (list[0] === list.at(-1) ? list[0] : list.join('–')) + unit;
    const share = v => (v - min) / (max - min) * 100 + '%';
    track.style.setProperty('--from', list.length > 1 ? share(list[0]) : '0%');
    track.style.setProperty('--to', share(list.at(-1)));
  }

  function read(cameraLock) {
    const seed = $('seed').valueAsNumber;
    if (!Number.isInteger(seed) || seed < 0 || seed > 4294967295) throw new Error('시드는 0~4294967295 사이의 정수여야 합니다.');
    return {
      seed, ...structuredClone(values), ...cameraLock, defectRate: values.defectRate / 100, occlusion: values.occlusion / 100,
      families: [...document.querySelectorAll('[name=family]:checked')].map(i => +i.value)
    };
  }
  const imageSize = () => $('size').value.split('x').map(Number);

  function displayCameraMode(fixed) {
    $('capture-mode').textContent = fixed ? '구도 고정' : '자동 촬영';
    $('auto-view').hidden = !fixed;
    $('optics-note').textContent = fixed
      ? '구도를 고정해 거리와 기울기는 바뀌지 않습니다. 조명과 잡음만 범위 안에서 뽑습니다.'
      : '프레임마다 범위 안에서 값을 뽑습니다.';
    for (const key of ['distance', 'tilt']) {
      const { inputs, track } = ranges[key];
      for (const input of inputs) input.disabled = !!fixed;
      track.parentElement.classList.toggle('inactive', !!fixed);
    }
  }

  function reset() {
    Object.assign(values, structuredClone(DEFAULTS));
    Object.keys(DEFAULTS).forEach(showRange);
    for (const input of document.querySelectorAll('[name=family]')) input.checked = true;
    for (const id of ['seed', 'count']) $(id).value = $(id).defaultValue;
    for (const id of ['size', 'format']) $(id).selectedIndex = 0;
  }

  function batch(cameraLock) {
    const options = read(cameraLock);
    const count = $('count').valueAsNumber;
      if (!Number.isInteger(count) || count < 1 || count > 100) throw new Error('수량은 1~100장이어야 합니다.');
      if (!options.families.length) throw new Error('부품을 하나 이상 선택하세요.');
    return { options, count, size: imageSize(), format: $('format').value };
  }

  buildRanges();
  for (const input of document.querySelectorAll('[name=family]')) input.addEventListener('change', refresh);
  for (const id of ['seed', 'size']) $(id).addEventListener('change', refresh);
  return { read, imageSize, displayCameraMode, batch, reset };
}
