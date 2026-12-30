import { CLASSES } from '../parts.js';

const $ = id => document.getElementById(id);

export function message(value, bad = false) {
  $('message').textContent = value;
  $('message').classList.toggle('bad', bad);
}
export function progress(done, total, value) {
  $('progress').value = done / total;
  message(value);
}

export function setRunning(running) {
  for (const set of document.querySelectorAll('fieldset')) set.disabled = running;
  $('camera-grip').disabled = running;
  $('run').hidden = running;
  $('cancel').hidden = !running;
  $('progress').hidden = !running;
}

export function createResults(selectFrame) {
  let archiveUrl;
  function clear() {
    if (archiveUrl) URL.revokeObjectURL(archiveUrl);
    archiveUrl = undefined;
    $('result').hidden = true;
    $('sheet').replaceChildren();
  }

  // Retain only the small canvas and frame number, not the full RGB-D buffers.
  function append(index, small) {
    const button = document.createElement('button');
    button.type = 'button';
    button.append(small);
    button.setAttribute('aria-label', '프레임 ' + (index + 1) + ' 보기');
    button.addEventListener('click', () => selectFrame(index));
    $('sheet').append(button);
  }

  function publish({ archive, format, seed, checked, repeated, tally, excluded, occluded }) {
    archiveUrl = URL.createObjectURL(new Blob([archive], { type: 'application/zip' }));
    Object.assign($('download'), { href: archiveUrl, download: `vision-${format}-${seed}-${checked.frames}.zip` });
    $('download').textContent = `ZIP 내려받기 · ${(archive.length / 1048576).toFixed(1)}MB`;
    $('tally').replaceChildren(...tally.map((n, kind) => {
      const row = document.createElement('div');
      row.innerHTML = `<dt>${CLASSES[kind]}</dt><dd class="mono">${n}</dd>`;
      row.style.setProperty('--share', n / Math.max(...tally));
      return row;
    }));
    $('checks').textContent = `${checked.frames}장·부품 ${checked.objects}개의 라벨이 압축 파일 속 마스크와 일치합니다. `
      + `${repeated}장은 다시 촬영해도 바이트까지 같았습니다. 일부 가려진 부품은 ${occluded}개입니다.`
      + (excluded ? ` 조건을 만족하지 못한 ${excluded}장은 뺐습니다.` : '');
    $('result').hidden = false;
    message('완료');
  }
  return { append, clear, publish };
}
