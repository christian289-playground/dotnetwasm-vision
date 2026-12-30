import * as THREE from 'three';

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

// Only this module bridges the WebGL targets and the planes owned by .NET.
export function createPasses(renderer, scene, camera, { contents, placed, flaws }, runtime, vision) {
  let frame;
  function resize(width, height) {
    if (frame?.width === width && frame.height === height) return;
    for (const t of frame?.targets ?? []) t.dispose();
    const target = (type, options) => new THREE.WebGLRenderTarget(width, height,
      { type, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, generateMipmaps: false, ...options });
    const light = target(THREE.HalfFloatType, { samples: 4 }), surface = target(THREE.FloatType), byte = target(THREE.UnsignedByteType);
    frame = { width, height, light, surface, byte, targets: [light, surface, byte], planes: JSON.parse(vision.Allocate(width, height)) };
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

  function capture() {
    const { width, height, light, surface, byte, planes } = frame;
    const pixels = width * height;
    // Memory may grow during a managed call. Reacquire the current heap, not a cached view.
    const plane = (address, Type, count) => new Type(runtime.localHeapViewU8().buffer, address, pixels * count);
    const read = (target, view) => renderer.readRenderTargetPixels(target, 0, 0, width, height, view);
    const { background, fog } = scene;
    renderer.getClearColor(clear);
    const alpha = renderer.getClearAlpha();

    renderer.setRenderTarget(light);
    renderer.render(scene, camera);
    read(light, plane(planes.light, Uint16Array, 4));

    const swapped = [];
    const replace = pick => scene.traverseVisible(o => {
      if (!o.isMesh || !o.layers.test(camera.layers)) return;
      swapped.push([o, o.material]);
      o.material = pick(o);
    });
    const restore = () => {
      for (const [object, material] of swapped) object.material = material;
      swapped.length = 0;
    };
    scene.background = scene.fog = null;
    renderer.setClearColor(0, 0);
    try {
      replace(o => numbered[placed.indexOf(o)] ?? props);
      renderer.setRenderTarget(surface);
      renderer.render(scene, camera);
      read(surface, plane(planes.surface, Float32Array, 4));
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
      read(byte, plane(planes.defect, Uint8Array, 4));
      scene.remove(marks);
      restore();

      // Outlines ignore depth: the share of each part that would show without anything in front.
      const hidden = scene.children.filter(o => o !== contents && o.visible);
      const extras = contents.children.slice(placed.length);
      for (const o of [...hidden, ...extras]) o.visible = false;
      for (let half = 0; half * 4 < placed.length; half++) {
        placed.forEach((mesh, i) => { mesh.visible = i >> 2 === half; });
        replace(o => channels[placed.indexOf(o) % 4]);
        renderer.render(scene, camera);
        read(byte, plane(half ? planes.outlineB : planes.outlineA, Uint8Array, 4));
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
      rgb: () => plane(planes.rgb, Uint8Array, 3).slice(),
      depth: () => plane(planes.depth, Uint8Array, 2).slice(),
      mask: () => plane(planes.mask, Uint8Array, 1).slice()
    };
  }

  return { resize, capture };
}
