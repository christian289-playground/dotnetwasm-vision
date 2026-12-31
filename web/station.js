import * as THREE from 'three';
import { createSwitch } from '../silk/switch.js';
import { createView } from './camera.js';
import { createWorkbench } from './scene/workbench.js';
import { createRig, PREVIEW } from './scene/rig.js';
import { createPasses } from './scene/passes.js';

export async function createStation(canvas, runtime, vision, placeGrip) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  const output = createSwitch(renderer);
  if (!renderer.getContext().getExtension('EXT_color_buffer_float')) {
    throw new Error('실수 렌더 버퍼를 지원하는 WebGL 2 브라우저가 필요합니다.');
  }
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.shadowMap.autoUpdate = false;
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x0d1016);
  scene.fog = new THREE.Fog(0x0d1016, 3.2, 7);

  const [bench, rig] = await Promise.all([createWorkbench(renderer, scene), createRig(scene)]);
  const { camera } = rig;
  const passes = createPasses(renderer, output, scene, camera, bench, runtime, vision);
  const { view, fit, home, look, pose } = createView(canvas, camera, draw);
  view.layers.enable(PREVIEW);
  const sight = new THREE.Ray(), grip = new THREE.Vector3();
  const picker = new THREE.Raycaster();
  let queued = false, livePose, liveImage;

  function pick(clientX, clientY, layer, root) {
    const bounds = canvas.getBoundingClientRect();
    view.updateMatrixWorld();
    picker.layers.set(layer);
    picker.setFromCamera({
      x: 2 * (clientX - bounds.left) / bounds.width - 1,
      y: 1 - 2 * (clientY - bounds.top) / bounds.height
    }, view);
    return picker.intersectObject(root)[0]?.point;
  }

  // Freeze the drag plane at mouse-down. Screen-space motion is converted to metres
  // at the sensor's depth, not the depth of whichever object happens to be behind it.
  function cameraDrag(x, y, onGrip) {
    if (!rig.root.visible || (!onGrip && !pick(x, y, PREVIEW, rig.sensor))) return;
    const depth = -view.worldToLocal(camera.position.clone()).z;
    const scale = 2 * depth * Math.tan(THREE.MathUtils.degToRad(view.fov / 2)) / canvas.clientHeight;
    const right = new THREE.Vector3().setFromMatrixColumn(view.matrixWorld, 0).multiplyScalar(scale);
    const up = new THREE.Vector3().setFromMatrixColumn(view.matrixWorld, 1).multiplyScalar(scale);
    const delta = new THREE.Vector3();
    return (dx, dy, vertical) => vertical ? delta.set(0, -dy * scale, 0)
      : delta.copy(right).multiplyScalar(dx).addScaledVector(up, -dy);
  }

  async function arrange(shot) {
    await bench.arrange(shot);
    livePose = null;
    rig.light(bench.key, shot.light.intensity);
    rig.pointSensor(shot.camera);
  }

  function previewLens(next, image) {
    livePose = next;
    liveImage = image;
    draw();
  }

  function draw() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      renderer.toneMappingExposure = 1.5;
      if (livePose) {
        rig.pointSensor(livePose);
        // Reuse the context before drawing the observer. Map the sensor's entire projection to 4:3.
        output.render(scene, camera);
        liveImage.getContext('2d').drawImage(output.canvas, 0, 0, liveImage.width, liveImage.height);
        livePose = null;
      }
      sight.origin.copy(view.position);
      view.getWorldDirection(sight.direction);
      rig.root.visible = view.position.distanceToSquared(camera.position) > .2 ** 2
        && sight.distanceSqToPoint(camera.position) > .1 ** 2;
      output.render(scene, view);
      grip.set(0, 0, .03).applyMatrix4(rig.sensor.matrixWorld).project(view);
      placeGrip(rig.root.visible && Math.abs(grip.z) <= 1 && Math.abs(grip.x) <= 1 && Math.abs(grip.y) <= 1 ? grip : null);
    });
  }

  output.mount(document.querySelector('.intro'), draw);
  new ResizeObserver(() => {
    const { clientWidth: width, clientHeight: height } = canvas.parentElement;
    if (!width || !height) return;
    renderer.setSize(width, height, false);
    fit(width, height);
    draw();
  }).observe(canvas.parentElement);

  return {
    arrange, draw, home, look: () => look(rig.aim), pose, cameraDrag, previewLens,
    pickSurface: (x, y) => pick(x, y, 0, scene), near: camera.near, ...passes
  };
}
