import * as THREE from 'three';
import { createView } from './camera.js';
import { model, part } from './lab.js';
import { MAT, SENSOR, program, recipe } from './parts.js';

const PREVIEW = 1; // layer the capture camera never sees
const FINISHES = [
  { color: 0xc3c9cf, metalness: .9, roughness: .34 },  // milled aluminium
  { color: 0x34373d, metalness: .7, roughness: .42 },  // black oxide
  { color: 0xc79a4b, metalness: .92, roughness: .32 }, // brass
  { color: 0x8a9099, metalness: .85, roughness: .5 }   // zinc
];
const TOOLS = { wrench: 'handTool_wrench_1_2in_b01', screwdriver: 'handTool_screwdriver_phillips_ph1_a01', bearing: 'consumable_bearing_ball_d01' };

// Part number in red and metric depth along the optical axis in green; 0 is background.
const surfaceMaterial = id => new THREE.ShaderMaterial({
  uniforms: { id: { value: id } },
  vertexShader: 'varying float z; void main() { vec4 p = modelViewMatrix * vec4(position, 1.); z = -p.z; gl_Position = projectionMatrix * p; }',
  fragmentShader: 'uniform float id; varying float z; void main() { gl_FragColor = vec4(id, z, 0., 1.); }'
});
const flat = (r, g, b, a, options) => new THREE.ShaderMaterial({
  uniforms: { value: { value: new THREE.Vector4(r, g, b, a) } },
  vertexShader: 'void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
  fragmentShader: 'uniform vec4 value; void main() { gl_FragColor = value; }', ...options
});

function studio(renderer) {
  const room = new THREE.Scene();
  room.background = new THREE.Color(0x0c0f14);
  const panel = (x, y, z, w, h, color, power) => {
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(power), side: THREE.DoubleSide }));
    mesh.position.set(x, y, z);
    mesh.lookAt(0, 0, 0);
    room.add(mesh);
  };
  panel(0, 5, 0, 4.5, 2.4, 0xffffff, 5);
  panel(-5, 2.6, -1, 2, 4, 0xbcd4ff, 3.2);
  panel(5, 2.2, 2, 1.4, 4, 0xffe2bd, 2.6);
  panel(0, 2, -5.5, 6, .7, 0xffffff, 3);
  panel(1, 3, 6, 3, 1, 0xdfe7ff, 1.6);
  const generator = new THREE.PMREMGenerator(renderer);
  const texture = generator.fromScene(room, .03).texture;
  generator.dispose();
  return texture;
}

function shadows(object) {
  object.traverse(o => { if (o.isMesh) o.castShadow = o.receiveShadow = true; });
  return object;
}
function previewOnly(object) {
  object.traverse(o => o.layers.set(PREVIEW));
  return object;
}

export async function createStation(canvas, runtime, vision) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  const gl = renderer.getContext();
  if (!gl.getExtension('EXT_color_buffer_float')) throw new Error('실수 렌더 버퍼를 지원하는 WebGL 2 브라우저가 필요합니다.');
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.shadowMap.autoUpdate = false;
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x0d1016);
  scene.fog = new THREE.Fog(0x0d1016, 3.2, 7);
  scene.environment = studio(renderer);

  const [table, pallet, carton, wrench, screwdriver, bearing, matScene, body, lens, ring] = await Promise.all([
    model('table_metal_stainless_a03'), model('pallet_block_a01'), model('box_cardboard_a01'),
    model(TOOLS.wrench), model(TOOLS.screwdriver), model(TOOLS.bearing),
    part(MAT), part(SENSOR.body), part(SENSOR.lens), part(SENSOR.ring)
  ]);

  // The mat surface is the world origin; everything below hangs from it.
  const size = object => new THREE.Box3().setFromObject(object);
  const mat = shadows(matScene);
  mat.position.y = -.004;
  mat.traverse(o => { if (o.isMesh) o.material = new THREE.MeshStandardMaterial({ color: 0x17333d, roughness: .82, metalness: .05, side: THREE.DoubleSide }); });
  // Half a millimetre lower than the mat, or steel shines through hairline gaps between its triangles.
  shadows(table).position.y = -.0045 - size(table).max.y;
  const floorY = table.position.y;
  const floor = new THREE.Mesh(new THREE.CircleGeometry(7, 64).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0x23272f, roughness: .7, metalness: .1 }));
  floor.position.y = floorY;
  floor.receiveShadow = true;
  scene.add(mat, table, floor);
  const rest = (object, x, y, z, turn) => {
    const holder = new THREE.Group();
    object.position.y -= size(object).min.y;
    holder.add(object);
    holder.position.set(x, y, z);
    holder.rotation.y = turn;
    scene.add(shadows(holder));
    return size(holder).max.y;
  };
  const deck = rest(pallet, .25, floorY, -1.35, Math.PI / 2);
  const first = rest(carton, -.12, deck, -1.35, .06);
  rest(carton.clone(), .62, deck, -1.32, 1.5);
  rest(carton.clone(), .05, first, -1.36, -.12);

  // Tools start at their grip end, on the mat, along +X: the pose the planner computes.
  const kit = {};
  for (const [name, object] of Object.entries({ wrench, screwdriver, bearing })) {
    const box = size(object);
    const holder = new THREE.Group();
    object.position.set(name === 'bearing' ? 0 : -box.min.x, -box.min.y, -(box.min.z + box.max.z) / 2);
    kit[name] = shadows(holder.add(object));
  }

  const key = new THREE.SpotLight(0xffffff, 1, 5, .62, .55, 2);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  key.shadow.camera.near = .3;
  key.shadow.camera.far = 3;
  key.shadow.bias = -.0004;
  key.shadow.normalBias = .0006;
  const fill = new THREE.PointLight(0xffd9b0, .7, 2.2);
  fill.position.set(.75, .55, -.72);
  scene.add(key, key.target, fill);

  const camera = new THREE.PerspectiveCamera(35, 4 / 3, .05, 12);
  scene.add(camera);

  // Preview-only rig, showing where the camera and the light really are.
  const rig = new THREE.Group();
  const head = new THREE.Group();
  const dark = new THREE.MeshStandardMaterial({ color: 0x3b3550, roughness: .38, metalness: .6 });
  const glow = new THREE.MeshBasicMaterial({ color: 0xb29aff });
  for (const [object, material] of [[body, dark], [lens, new THREE.MeshStandardMaterial({ color: 0x111318, roughness: .2, metalness: .7 })], [ring, glow]]) {
    object.traverse(o => { if (o.isMesh) o.material = material; });
    head.add(object);
  }
  head.rotation.x = Math.PI / 2; // Sculta's lens points down, a camera looks along -Z
  const sensor = new THREE.Group().add(head);
  const frustum = new THREE.LineSegments(new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(54), 3)),
    new THREE.LineBasicMaterial({ color: 0xb29aff, transparent: true, opacity: .75 }));
  const beam = new THREE.Mesh(new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(36), 3)),
    new THREE.MeshBasicMaterial({ color: 0xb29aff, transparent: true, opacity: .045, side: THREE.DoubleSide, depthWrite: false }));
  frustum.frustumCulled = beam.frustumCulled = false;
  const softbox = new THREE.Group();
  const shell = new THREE.Mesh(new THREE.CylinderGeometry(.13, .06, .1, 4, 1).rotateY(Math.PI / 4).rotateX(Math.PI / 2), dark);
  const diffuser = new THREE.Mesh(new THREE.PlaneGeometry(.17, .17), new THREE.MeshBasicMaterial());
  diffuser.position.z = .051;
  softbox.add(shell, diffuser);
  const rod = () => new THREE.Mesh(new THREE.CylinderGeometry(.009, .009, 1, 16), new THREE.MeshStandardMaterial({ color: 0x9aa0ad, roughness: .3, metalness: .9 }));
  const mast = rod(), arm = rod();
  rig.add(sensor, frustum, beam, softbox, mast, arm);
  scene.add(previewOnly(rig));
  const between = (mesh, a, b) => {
    mesh.position.lerpVectors(a, b, .5);
    mesh.scale.y = a.distanceTo(b);
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
  };

  const { view, fit, home, look, pose } = createView(canvas, camera, draw);
  view.layers.enable(PREVIEW);
  const sight = new THREE.Ray();
  const picker = new THREE.Raycaster();
  let queued = false, livePose, liveImage;
  function pickSurface(clientX, clientY) {
    const bounds = canvas.getBoundingClientRect();
    view.updateMatrixWorld();
    picker.setFromCamera({
      x: 2 * (clientX - bounds.left) / bounds.width - 1,
      y: 1 - 2 * (clientY - bounds.top) / bounds.height
    }, view);
    // The default raycaster layer contains real surfaces but not the displayed camera and beams.
    return picker.intersectObjects(scene.children)[0]?.point;
  }

  function previewLens(pose, image) {
    livePose = pose;
    liveImage = image;
    draw();
  }
  function draw() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      renderer.setRenderTarget(null);
      renderer.toneMappingExposure = 1.5;
      if (livePose) {
        pointSensor(livePose);
        // Reuse the WebGL context before drawing the observer. The sensor projection
        // is 4:3; drawImage maps its full viewport back to that aspect ratio.
        renderer.render(scene, camera);
        liveImage.getContext('2d').drawImage(canvas, 0, 0, liveImage.width, liveImage.height);
        livePose = null;
      }
      // Pulling back along the optical axis must not put the virtual camera in front of the parts.
      sight.origin.copy(view.position);
      view.getWorldDirection(sight.direction);
      rig.visible = view.position.distanceToSquared(camera.position) > .2 ** 2
        && sight.distanceSqToPoint(camera.position) > .1 ** 2;
      renderer.render(scene, view);
    });
  }
  new ResizeObserver(() => {
    const { clientWidth: w, clientHeight: h } = canvas.parentElement;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    fit(w, h);
    draw();
  }).observe(canvas.parentElement);

  // Each recipe runs through Sculta once; frames with the same part share its geometry.
  const solids = new Map();
  async function solid(code) {
    if (!solids.has(code)) {
      const { geometry } = (await part(program(code))).getObjectByProperty('isMesh', true);
      solids.set(code, geometry);
    }
    return solids.get(code);
  }

  const contents = new THREE.Group();
  scene.add(contents);
  const aim = new THREE.Vector3();
  const finishes = FINISHES.map(f => new THREE.MeshStandardMaterial(f));
  let placed = [], flaws = [];

  async function arrange(shot) {
    const built = await Promise.all(shot.parts.map(async p => {
      const [whole, difference] = recipe(p.family, p.kind, p.variant, p.amount);
      return [p, await solid(whole), difference && await solid(difference)];
    }));
    contents.clear();
    placed = [];
    flaws = [];
    for (const [p, whole, difference] of built) {
      const mesh = new THREE.Mesh(whole, finishes[p.finish]);
      mesh.position.set(p.x, 0, p.z);
      mesh.rotation.y = p.yaw;
      mesh.castShadow = mesh.receiveShadow = true;
      placed.push(mesh);
      if (difference) flaws.push({ id: placed.length, geometry: difference, pose: mesh });
      contents.add(mesh);
    }
    for (const p of shot.props) {
      const prop = kit[p.model].clone();
      prop.position.set(p.x, 0, p.z);
      prop.rotation.set(0, p.yaw, p.pitch, 'YZX');
      contents.add(prop);
    }

    key.position.fromArray(shot.light.position);
    key.color.setRGB(...shot.light.color);
    key.intensity = shot.light.intensity * 2.2;
    scene.environmentIntensity = shot.light.ambient * .62;
    renderer.shadowMap.needsUpdate = true;

    softbox.position.copy(key.position);
    softbox.lookAt(0, 0, 0);
    diffuser.material.color.copy(key.color).multiplyScalar(1 + shot.light.intensity * 1.5);
    livePose = null;
    pointSensor(shot.camera);
  }

  const basis = new THREE.Matrix4(), axis = new THREE.Vector3();
  const corners = Array.from({ length: 4 }, () => new THREE.Vector3());
  const top = new THREE.Vector3(-.5, 0, -.3), foot = new THREE.Vector3(-.5, -.004, -.3);
  const mount = new THREE.Vector3();
  function pointSensor({ position, right, up, back, fovY, distance }) {
    camera.fov = fovY;
    camera.position.fromArray(position);
    basis.set(right[0], up[0], back[0], 0, right[1], up[1], back[1], 0, right[2], up[2], back[2], 0, 0, 0, 0, 1);
    camera.quaternion.setFromRotationMatrix(basis);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    axis.fromArray(back);
    aim.copy(camera.position).addScaledVector(axis, -distance);
    sensor.position.copy(camera.position);
    sensor.quaternion.copy(camera.quaternion);

    const lines = frustum.geometry.attributes.position, faces = beam.geometry.attributes.position;
    for (let i = 0; i < 4; i++) {
      const ray = corners[i].set(i === 0 || i === 3 ? -1 : 1, i < 2 ? -1 : 1, .5)
        .unproject(camera).sub(camera.position).normalize();
      const reach = -camera.position.y / ray.y;
      const length = distance * 1.7;
      ray.multiplyScalar(reach > 0 ? Math.min(reach, length) : length).add(camera.position);
    }
    for (let i = 0; i < 4; i++) {
      const c = corners[i], next = corners[(i + 1) % 4];
      lines.setXYZ(i * 4, ...camera.position);
      lines.setXYZ(i * 4 + 1, ...c);
      lines.setXYZ(i * 4 + 2, ...c);
      lines.setXYZ(i * 4 + 3, ...next);
      faces.setXYZ(i * 3, ...camera.position);
      faces.setXYZ(i * 3 + 1, ...c);
      faces.setXYZ(i * 3 + 2, ...next);
    }
    lines.setXYZ(16, ...camera.position);
    lines.setXYZ(17, ...aim);
    lines.needsUpdate = faces.needsUpdate = true;
    top.y = Math.max(camera.position.y + .1, .6);
    between(mast, foot, top);
    between(arm, top, mount.copy(camera.position).addScaledVector(axis, .05));
  }

  let frame;
  function resize(width, height) {
    if (frame?.width === width && frame.height === height) return;
    for (const t of frame?.targets ?? []) t.dispose();
    const target = (type, options) => new THREE.WebGLRenderTarget(width, height,
      { type, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, generateMipmaps: false, ...options });
    const light = target(THREE.HalfFloatType, { samples: 4 }), surface = target(THREE.FloatType), byte = target(THREE.UnsignedByteType);
    frame = { width, height, light, surface, byte, targets: [light, surface, byte], base: vision.Allocate(width, height) };
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
  }

  const props = surfaceMaterial(0);
  const numbered = Array.from({ length: 6 }, (_, i) => surfaceMaterial(i + 1));
  const nothing = flat(0, 0, 0, 0);
  const markers = Array.from({ length: 6 }, (_, i) => flat((i + 1) / 255, 0, 0, 1, { polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -8 }));
  const presence = { depthTest: false, depthWrite: false, side: THREE.DoubleSide, transparent: true, blending: THREE.CustomBlending,
    blendEquation: THREE.MaxEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor };
  const channels = [0, 1, 2, 3].map(i => flat(...[0, 1, 2, 3].map(k => +(k === i)), presence));
  const clear = new THREE.Color();

  /** Renders every plane from one camera pose directly into .NET memory. Synchronous, so nothing can move in between. */
  function capture(width, height) {
    resize(width, height);
    const { light, surface, byte, base } = frame;
    const pixels = width * height;
    const plane = (offset, Type, count) => new Type(runtime.localHeapViewU8().buffer, base + pixels * offset, pixels * count);
    const read = (target, view) => renderer.readRenderTargetPixels(target, 0, 0, width, height, view);
    const { background, fog } = scene;
    renderer.getClearColor(clear);
    const alpha = renderer.getClearAlpha();

    renderer.setRenderTarget(light);
    renderer.render(scene, camera);
    read(light, plane(16, Uint16Array, 4));

    const swapped = [];
    const replace = pick => scene.traverseVisible(o => {
      if (!o.isMesh || !o.layers.test(camera.layers)) return;
      swapped.push([o, o.material]);
      o.material = pick(o);
    });
    const restore = () => { for (const [o, material] of swapped.splice(0).reverse()) o.material = material; };
    scene.background = scene.fog = null;
    renderer.setClearColor(0, 0);
    try {
      replace(o => numbered[placed.indexOf(o)] ?? props);
      renderer.setRenderTarget(surface);
      renderer.render(scene, camera);
      read(surface, plane(0, Float32Array, 4));
      restore();

      replace(() => nothing);
      const marks = new THREE.Group();
      for (const { id, geometry, pose } of flaws) {
        const mesh = new THREE.Mesh(geometry, markers[id - 1]);
        mesh.position.copy(pose.position);
        mesh.rotation.copy(pose.rotation);
        mesh.renderOrder = 1;
        marks.add(mesh);
      }
      scene.add(marks);
      renderer.setRenderTarget(byte);
      renderer.render(scene, camera);
      read(byte, plane(24, Uint8Array, 4));
      scene.remove(marks);
      restore();

      // Outlines ignore depth: the share of each part that would show without anything in front.
      const hidden = scene.children.filter(o => o !== contents && o.visible);
      const extras = contents.children.slice(placed.length);
      for (const o of [...hidden, ...extras]) o.visible = false;
      for (const half of [0, 1]) {
        placed.forEach((mesh, i) => { mesh.visible = i >> 2 === half; });
        replace(o => channels[placed.indexOf(o) % 4]);
        renderer.render(scene, camera);
        read(byte, plane(28 + half * 4, Uint8Array, 4));
        restore();
      }
      for (const o of [...hidden, ...contents.children]) o.visible = true;
    } finally {
      restore();
      Object.assign(scene, { background, fog });
      renderer.setClearColor(clear, alpha);
      renderer.setRenderTarget(null);
    }
    return {
      rgb: () => plane(38, Uint8Array, 3).slice(),
      depth: () => plane(36, Uint8Array, 2).slice(),
      mask: () => plane(41, Uint8Array, 1).slice()
    };
  }

  return { arrange, capture, draw, home, look: () => look(aim), pose, resize, previewLens, pickSurface, near: camera.near };
}
