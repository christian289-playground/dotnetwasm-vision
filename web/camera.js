import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

// The operator can move independently of the sensor, including during a batch.
export function createView(canvas, sensor, redraw) {
  const view = sensor.clone();
  const controls = new OrbitControls(view, canvas);
  controls.minDistance = sensor.near * 1.1;
  controls.maxDistance = 10;
  const guide = document.getElementById('view-guide');
  const coordinates = document.getElementById('view-coords');
  const angle = document.getElementById('view-tilt');
  const mode = document.getElementById('free-look');
  let inPlace = false;

  function turnMode(enabled) {
    inPlace = enabled;
    mode.setAttribute('aria-pressed', String(enabled));
    controls.rotateSpeed = enabled ? -.18 : .52;
  }
  mode.addEventListener('click', () => turnMode(!inPlace));

  // Fit the sensor rectangle inside the responsive viewport without stretching or cropping it.
  function fit(width, height) {
    const frameHeight = Math.min(height, width / sensor.aspect);
    guide.style.width = `${frameHeight * sensor.aspect}px`;
    guide.style.height = `${frameHeight}px`;
    view.aspect = width / height;
    const halfAngle = THREE.MathUtils.degToRad(sensor.fov / 2);
    view.fov = 2 * THREE.MathUtils.radToDeg(Math.atan(Math.tan(halfAngle) * height / frameHeight));
    view.updateProjectionMatrix();
  }

  const eye = new THREE.Vector3();
  const facing = new THREE.Quaternion();
  const back = new THREE.Vector3();
  function tilt() {
    back.set(0, 0, 1).applyQuaternion(view.quaternion);
    return THREE.MathUtils.radToDeg(Math.acos(THREE.MathUtils.clamp(back.y, -1, 1)));
  }
  controls.addEventListener('change', () => {
    // Undo only the eye displacement due to rotation, keeping OrbitControls' pan and dolly.
    if (inPlace && 1 - Math.abs(facing.dot(view.quaternion)) > 1e-12) {
      controls.target.sub(view.position).add(eye);
      view.position.copy(eye);
    }
    eye.copy(view.position);
    facing.copy(view.quaternion);
    coordinates.textContent = `X ${Math.round(eye.x * 1000)}  Y ${Math.round(eye.y * 1000)}  Z ${Math.round(eye.z * 1000)} mm`;
    angle.textContent = `${tilt().toFixed(1)}°`;
    redraw();
  });

  function home() {
    turnMode(false);
    controls.target.set(0, .2, 0);
    view.position.set(.35, 1.055, .52);
    controls.update();
  }

  function look(target) {
    eye.copy(sensor.position);
    view.position.copy(eye);
    controls.target.copy(target);
    // At exactly vertical incidence the sight line alone has no azimuth. Preserve the sensor's up direction.
    if (eye.x === target.x && eye.z === target.z) {
      controls.target.addScaledVector(new THREE.Vector3().setFromMatrixColumn(sensor.matrixWorld, 1), 1e-6);
    }
    controls.update();
  }

  // Copy values, not references to the live camera. Distance refers to the current orbit centre.
  function pose() {
    view.updateMatrixWorld();
    const m = view.matrixWorld.elements;
    return {
      position: view.position.toArray(), right: m.slice(0, 3), up: m.slice(4, 7), back: m.slice(8, 11),
      fovY: sensor.fov, distance: controls.getDistance(), tilt: tilt()
    };
  }

  const travel = new THREE.Vector3();
  canvas.addEventListener('pointerdown', () => canvas.focus({ preventScroll: true }));
  // A toolbar click moves focus off the canvas. Keep page-level shortcuts available
  // while the scene is on screen, without taking keys from the editor or native controls.
  window.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey || event.isComposing) return;
    const focused = document.activeElement;
    if (focused?.isContentEditable || focused?.matches('input, select, textarea')) return;
    const { top, bottom } = canvas.getBoundingClientRect();
    if (bottom <= 0 || top >= window.innerHeight) return;
    const step = event.shiftKey ? .2 : 1;
    const turn = inPlace ? -step : step;
    const distance = controls.getDistance() * .04 * step;
    travel.set(0, 0, 0);
    switch (event.code) {
      case 'KeyW': travel.z = -distance; break;
      case 'KeyS': travel.z = distance; break;
      case 'KeyA': travel.x = -distance; break;
      case 'KeyD': travel.x = distance; break;
      case 'KeyQ': travel.y = -distance; break;
      case 'KeyE': travel.y = distance; break;
      case 'ArrowLeft': controls.rotateLeft(.08 * turn); break;
      case 'ArrowRight': controls.rotateLeft(-.08 * turn); break;
      case 'ArrowUp': controls.rotateUp(.06 * turn); break;
      case 'ArrowDown': controls.rotateUp(-.06 * turn); break;
      case 'Equal': case 'NumpadAdd': controls.dollyIn(1 - .1 * step); break;
      case 'Minus': case 'NumpadSubtract': controls.dollyOut(1 - .1 * step); break;
      case 'Home': home(); break;
      default: return;
    }
    event.preventDefault();
    if (travel.lengthSq()) {
      if (!travel.y) travel.applyQuaternion(view.quaternion);
      view.position.add(travel);
      controls.target.add(travel);
      controls.update();
    }
  });
  return { view, fit, home, look, pose };
}
