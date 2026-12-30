import { aimAt, heading, positionText, rotate, steer, translate, withCoordinate } from './pose.js';

const $ = id => document.getElementById(id);

// Returning no handler leaves the gesture to the observer's OrbitControls.
function dragSurface(element, start, finish) {
  let gesture;
  element.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0) return;
    const move = start(event);
    if (!move) return;
    event.stopImmediatePropagation();
    element.focus({ preventScroll: true });
    element.setPointerCapture(event.pointerId);
    gesture = { move, id: event.pointerId, x: event.clientX, y: event.clientY };
  }, { capture: true });
  element.addEventListener('pointermove', event => {
    if (event.pointerId !== gesture?.id) return;
    gesture.move(event.clientX - gesture.x, event.clientY - gesture.y, event.shiftKey);
  });
  element.addEventListener('lostpointercapture', event => {
    if (event.pointerId !== gesture?.id) return;
    gesture = null;
    finish();
  });
}

// Projection is provided by the scene; the handle itself is UI and is never captured.
export function placeGrip(point) {
  const grip = $('camera-grip');
  grip.hidden = !point;
  if (point) {
    grip.style.left = `${(1 + point.x) * 50}%`;
    grip.style.top = `${(1 - point.y) * 50}%`;
  }
}

export function bindLens(station, apply) {
  const stage = $('stage'), image = $('image'), grip = $('camera-grip');
  const controls = $('lens-controls'), pick = $('pick-target'), hint = $('pick-hint');
  const yawInput = $('lens-yaw'), pitchInput = $('lens-pitch');
  const axes = ['x', 'y', 'z'].map(axis => ({
    number: $(`camera-${axis}`), slider: $(`camera-${axis}-range`)
  }));
  let pose, pending = false, aiming = false;

  // Only the toggle and Escape own this mode. Rendering, moving and picking never exit it.
  function toggleAim(active) {
    aiming = active;
    pick.setAttribute('aria-pressed', String(active));
    stage.classList.toggle('picking', active);
    hint.hidden = !active;
    hint.textContent = '연속 조준 중 · 원하는 곳을 클릭하세요 · Esc 종료';
    $('pick-label').textContent = active ? '조준 종료' : '지점 조준';
  }
  pick.addEventListener('click', () => toggleAim(!aiming));
  window.addEventListener('keydown', event => {
    if (event.key === 'Escape' && aiming) toggleAim(false);
  });

  function display(next, editing) {
    pose = next;
    const yaw = heading(pose), pitch = pose.tilt - 90;
    yawInput.value = yaw;
    pitchInput.value = pitch;
    $('yaw-value').textContent = `${yaw.toFixed(1)}°`;
    $('pitch-value').textContent = `${pitch.toFixed(1)}°`;
    $('lens-position').textContent = positionText(pose.position);
    axes.forEach(({ number, slider }, i) => {
      const mm = Math.round(pose.position[i] * 1000);
      if (editing !== number) number.value = mm;
      slider.min = Math.min(-2000, mm);
      slider.max = Math.max(2000, mm);
      slider.value = mm;
    });
  }

  function preview(next, editing) {
    display(next, editing);
    pending = true;
    $('lens-live').hidden = false;
    station.previewLens(pose, image);
  }
  function commit() {
    if (!pending) return;
    pending = false;
    apply(pose);
  }

  function moveCamera(event) {
    if (controls.disabled) return;
    const offset = station.cameraDrag(event.clientX, event.clientY, event.currentTarget === grip);
    if (!offset) return;
    const start = pose;
    return (dx, dy, vertical) => preview(translate(start, ...offset(dx, dy, vertical)));
  }
  dragSurface(grip, moveCamera, commit);
  dragSurface(stage, event => {
    if (controls.disabled) return;
    if (!aiming) return moveCamera(event);
    event.stopImmediatePropagation();
    const point = station.pickSurface(event.clientX, event.clientY);
    const next = point && aimAt(pose, point, station.near);
    if (!next) {
      hint.textContent = point ? '렌즈에 너무 가깝습니다. 다른 곳을 누르세요.' : '표면이 없습니다. 다른 곳을 누르세요 · Esc 종료';
      return;
    }
    hint.textContent = '연속 조준 중 · 다음 지점을 클릭하세요 · Esc 종료';
    preview(next);
    commit();
  }, commit);
  dragSurface(image, () => {
    if (controls.disabled) return;
    const start = pose, yaw = heading(start), pitch = start.tilt - 90;
    const sx = 180 / image.clientWidth, sy = 90 / image.clientHeight;
    return (dx, dy) => preview(rotate(start, yaw + dx * sx, pitch - dy * sy));
  }, commit);

  for (const target of [image, grip, stage, pick]) {
    target.addEventListener('keydown', event => {
      if ((target === stage || target === pick) && !aiming) return;
      if (controls.disabled || event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
      const next = steer(pose, event.code, event.shiftKey);
      if (!next) return;
      event.preventDefault(); // Don't move the observer too.
      preview(next);
    });
    target.addEventListener('keyup', commit);
    target.addEventListener('blur', commit);
  }
  yawInput.addEventListener('input', () => preview(rotate(pose, yawInput.valueAsNumber, pose.tilt - 90)));
  pitchInput.addEventListener('input', () => preview(rotate(pose, heading(pose), pitchInput.valueAsNumber)));
  controls.addEventListener('change', commit);
  axes.forEach(({ number, slider }, axis) => {
    slider.addEventListener('input', () => preview(withCoordinate(pose, axis, slider.valueAsNumber)));
    slider.addEventListener('change', commit);
    number.addEventListener('change', () => {
      if (!number.validity.valid || !Number.isSafeInteger(number.valueAsNumber)) {
        number.value = Math.round(pose.position[axis] * 1000);
        return;
      }
      preview(withCoordinate(pose, axis, number.valueAsNumber));
      commit();
    });
    number.addEventListener('keydown', event => { if (event.key === 'Enter') number.blur(); });
  });

  return function showLens(camera) {
    if (pending) return;
    display(camera);
    $('lens-live').hidden = true;
  };
}
