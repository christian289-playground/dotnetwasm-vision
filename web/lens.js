// The sensor is independent of the observer. Positive yaw faces right from -Z;
// pitch is measured from the horizon, whereas the exported tilt starts at nadir.
const degrees = 180 / Math.PI;

function rotatedPose(source, yaw, pitch, distance) {
  const h = yaw / degrees, v = pitch / degrees;
  const s = Math.sin(h), c = Math.cos(h), up = Math.sin(v), flat = Math.cos(v);
  return {
    position: source.position, fovY: source.fovY, distance, tilt: pitch + 90,
    right: [c, 0, s], up: [-s * up, flat, c * up], back: [-s * flat, -up, c * flat]
  };
}

export function bindLens(station, apply) {
  const stage = document.getElementById('stage');
  const image = document.getElementById('image');
  const controls = document.getElementById('lens-controls');
  const pick = document.getElementById('pick-target');
  const hint = document.getElementById('pick-hint');
  const yawInput = document.getElementById('lens-yaw');
  const pitchInput = document.getElementById('lens-pitch');
  const yawLabel = document.getElementById('yaw-value');
  const pitchLabel = document.getElementById('pitch-value');
  const position = document.getElementById('lens-position');
  const live = document.getElementById('lens-live');
  let source, yaw, pitch, drag, pending;

  function picking(active) {
    pick.setAttribute('aria-pressed', String(active));
    stage.classList.toggle('picking', active);
    hint.hidden = !active;
    if (active) hint.textContent = '바라볼 표면을 누르세요 · Esc 취소';
  }

  function angles(horizontal, vertical) {
    yaw = horizontal;
    pitch = vertical;
    yawInput.value = yaw;
    pitchInput.value = pitch;
    yawLabel.textContent = `${yaw.toFixed(1)}°`;
    pitchLabel.textContent = `${pitch.toFixed(1)}°`;
  }

  function turn(horizontal, vertical, distance = source.distance) {
    if (!hint.hidden) picking(false);
    const wrapped = horizontal - 360 * Math.floor((horizontal + 180) / 360);
    angles(horizontal === 180 ? 180 : wrapped, Math.max(-90, Math.min(90, vertical)));
    pending = rotatedPose(source, yaw, pitch, distance);
    live.hidden = false;
    station.previewLens(pending, image);
  }

  // While moving, render only the optical view. On release the same pose drives
  // the full sensor, masks, labels and all following batch frames.
  function commit() {
    if (!pending) return;
    const pose = pending;
    pending = null;
    apply(pose);
  }

  image.addEventListener('pointerdown', event => {
    if (controls.disabled || !event.isPrimary || event.button !== 0) return;
    image.focus({ preventScroll: true });
    image.setPointerCapture(event.pointerId);
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, yaw, pitch };
  });
  image.addEventListener('pointermove', event => {
    if (event.pointerId !== drag?.id) return;
    turn(drag.yaw + 180 * (event.clientX - drag.x) / image.clientWidth,
      drag.pitch - 90 * (event.clientY - drag.y) / image.clientHeight);
  });
  image.addEventListener('lostpointercapture', event => {
    if (event.pointerId !== drag?.id) return;
    drag = null;
    commit();
  });
  image.addEventListener('keydown', event => {
    if (controls.disabled || event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
    const step = event.shiftKey ? .1 : 1;
    switch (event.code) {
      case 'ArrowLeft': turn(yaw - step, pitch); break;
      case 'ArrowRight': turn(yaw + step, pitch); break;
      case 'ArrowUp': turn(yaw, pitch + step); break;
      case 'ArrowDown': turn(yaw, pitch - step); break;
      default: return;
    }
    event.preventDefault(); // Don't orbit the observer as well.
  });
  image.addEventListener('keyup', commit);
  image.addEventListener('blur', commit);
  yawInput.addEventListener('input', () => turn(yawInput.valueAsNumber, pitch));
  pitchInput.addEventListener('input', () => turn(yaw, pitchInput.valueAsNumber));
  controls.addEventListener('change', commit);

  pick.addEventListener('click', () => picking(hint.hidden));
  window.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !hint.hidden) picking(false);
  });
  stage.addEventListener('pointerdown', event => {
    if (hint.hidden || controls.disabled || !event.isPrimary || event.button !== 0) return;
    event.stopImmediatePropagation(); // A pick is not the beginning of an orbit drag.
    const point = station.pickSurface(event.clientX, event.clientY);
    if (!point) {
      hint.textContent = '표면이 없습니다. 다른 곳을 누르세요 · Esc 취소';
      return;
    }
    const [x, y, z] = source.position;
    const dx = point.x - x, dy = point.y - y, dz = point.z - z;
    const planar = Math.hypot(dx, dz);
    const distance = Math.hypot(planar, dy);
    if (distance < station.near) {
      hint.textContent = '렌즈에 너무 가깝습니다. 다른 곳을 누르세요.';
      return;
    }
    turn(planar ? Math.atan2(dx, -dz) * degrees : yaw, Math.atan2(dy, planar) * degrees, distance);
    commit();
  }, { capture: true });

  return function showLens(pose) {
    if (pending) return;
    source = pose;
    const [x, y, z] = pose.position;
    position.textContent = `X ${Math.round(x * 1000)}  Y ${Math.round(y * 1000)}  Z ${Math.round(z * 1000)} mm`;
    live.hidden = true;
    picking(false);
    // The right vector retains the horizontal heading even when pointing straight up/down.
    angles(Math.atan2(pose.right[2], pose.right[0]) * degrees, pose.tilt - 90);
  };
}
