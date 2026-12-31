import * as THREE from 'three';

// Describes a Three.js scene to the C# renderer once per frame, in one block of memory.
// Three.js supplies the finished shader text. C# owns the rest of the picture: buffers, textures,
// shadow maps, culling, sorting, uniforms and draw calls.

const VIEW = 94, ITEM = 52, LIGHT = 112, MATERIAL = 28; // 32-bit words per record in Frame.cs

const BYTE = 0x1401, FLOAT = 0x1406, HALF = 0x140b;
const ELEMENT = new Map([[Int8Array, 0x1400], [Uint8Array, BYTE], [Uint8ClampedArray, BYTE], [Int16Array, 0x1402], [Uint16Array, 0x1403],
  [Int32Array, 0x1404], [Uint32Array, 0x1405], [Float32Array, FLOAT]]);
const DEPTH = [0x200, 0x207, 0x201, 0x203, 0x202, 0x206, 0x204, 0x205];
const ADD = 0x8006, EQUATION = { [THREE.AddEquation]: ADD, [THREE.SubtractEquation]: 0x800a, [THREE.ReverseSubtractEquation]: 0x800b, [THREE.MinEquation]: 0x8007, [THREE.MaxEquation]: 0x8008 };
const FACTOR = {
  [THREE.ZeroFactor]: 0, [THREE.OneFactor]: 1, [THREE.SrcColorFactor]: 0x300, [THREE.OneMinusSrcColorFactor]: 0x301, [THREE.SrcAlphaFactor]: 0x302,
  [THREE.OneMinusSrcAlphaFactor]: 0x303, [THREE.DstAlphaFactor]: 0x304, [THREE.OneMinusDstAlphaFactor]: 0x305, [THREE.DstColorFactor]: 0x306, [THREE.OneMinusDstColorFactor]: 0x307
};
const WRAP = { [THREE.RepeatWrapping]: 0x2901, [THREE.ClampToEdgeWrapping]: 0x812f, [THREE.MirroredRepeatWrapping]: 0x8370 };
const FILTER = {
  [THREE.NearestFilter]: 0x2600, [THREE.LinearFilter]: 0x2601, [THREE.NearestMipmapNearestFilter]: 0x2700, [THREE.LinearMipmapNearestFilter]: 0x2701,
  [THREE.NearestMipmapLinearFilter]: 0x2702, [THREE.LinearMipmapLinearFilter]: 0x2703
};
// Storage for byte, half-float and float texels, then the transfer format.
const FORMAT = {
  [THREE.RedFormat]: [0x8229, 0x822d, 0x822e, 0x1903], [THREE.RGFormat]: [0x822b, 0x822f, 0x8230, 0x8227], [THREE.RGBAFormat]: [0x8058, 0x881a, 0x8814, 0x1908]
};

const { BackSide, FrontSide, DoubleSide } = THREE;
const turn = new THREE.Matrix3(), rotation = new THREE.Matrix4(), color = new THREE.Color(), clear = new THREE.Color(), white = new THREE.Color(1, 1, 1);
const position = new THREE.Vector3(), target = new THREE.Vector3(), flipped = new THREE.Vector2(), viewport = new THREE.Vector4();

const typeOf = texture => texture.type === THREE.FloatType ? FLOAT : texture.type === THREE.HalfFloatType ? HALF : BYTE;
const sourceOf = attribute => attribute.isInterleavedBufferAttribute ? attribute.data : attribute;

function check(object, material) {
  const reason = object.isPoints || object.isSkinnedMesh || object.isBatchedMesh ? object.type
    : object.morphTargetInfluences?.length ? 'morph' : material.wireframe ? 'wireframe' : null;
  if (reason) throw new Error(`지원하지 않는 3D 요소입니다: ${reason}`);
}

function blending(material) {
  const { NoBlending, NormalBlending, AdditiveBlending, CustomBlending } = THREE, source = material.premultipliedAlpha ? 1 : 0x302;
  switch (material.blending) {
    case NoBlending: return [0, 0, 0, 0, 0, 0, 0];
    case NormalBlending: return [+material.transparent, ADD, ADD, source, 0x303, 1, 0x303];
    case AdditiveBlending: return [1, ADD, ADD, source, 1, 1, 1];
    case CustomBlending: return [1, EQUATION[material.blendEquation], EQUATION[material.blendEquationAlpha ?? material.blendEquation],
      FACTOR[material.blendSrc], FACTOR[material.blendDst], FACTOR[material.blendSrcAlpha ?? material.blendSrc], FACTOR[material.blendDstAlpha ?? material.blendDst]];
  }
  throw new Error(`지원하지 않는 혼합 방식입니다: ${material.blending}`);
}

/** The values Three.js derives for its own uniforms, read from the live material. */
function valueOf(key, material, { uniforms, envMap }, scene, lut) {
  if (material.isShaderMaterial) return uniforms[key]?.value;
  const flip = material.side === BackSide ? -1 : 1;
  switch (key) {
    case 'diffuse': return material.color;
    case 'emissive': return color.copy(material.emissive).multiplyScalar(material.emissiveIntensity);
    case 'envMap': return envMap;
    case 'envMapIntensity': return material.envMap ? material.envMapIntensity : scene.environmentIntensity;
    case 'envMapRotation': return turn.setFromMatrix4(rotation.makeRotationFromEuler(material.envMap ? material.envMapRotation : scene.environmentRotation)).transpose();
    case 'dfgLUT': return lut;
    case 'bumpScale': return material.bumpScale * flip;
    case 'normalScale': return flipped.copy(material.normalScale).multiplyScalar(flip);
    case 'clearcoatNormalScale': return flipped.copy(material.clearcoatNormalScale).multiplyScalar(flip);
    case 'sheenColor': return color.copy(material.sheenColor).multiplyScalar(material.sheen);
    case 'totalSize': return material.dashSize + material.gapSize;
  }
  if (key.endsWith('Transform')) {
    const map = material[key.slice(0, -9)];
    if (map?.matrixAutoUpdate) map.updateMatrix();
    return map?.matrix;
  }
  return material[key] ?? uniforms[key]?.value;
}

/** Starts the Silk.NET runtime. `sources` maps each compiled WebGLShader to its text. */
export async function openBridge(renderer, canvas, sources) {
  const { dotnet } = await import(new URL('./silk/_framework/dotnet.js', import.meta.url).href);
  const runtime = await dotnet.create();
  const { Renderer: gpu } = await runtime.getAssemblyExports('Silk');
  const name = gpu.Open('#' + canvas.id);

  const uniformIds = new Map(), programs = new Map(), setups = new Map(), variants = new WeakMap();
  const buffers = new WeakMap(), shapes = new WeakMap(), textures = new WeakMap();
  const entries = [], lights = [], materials = [], blocks = new Map();
  const gl = renderer.getContext(), reader = gl.createFramebuffer(), probe = new THREE.WebGLRenderTarget(1, 1);
  // Scene objects dropped without dispose() still give their GPU memory back. Deleting an id twice is harmless.
  const dropped = new FinalizationRegistry(([remove, id]) => gpu[remove](id));
  let ids = 0, setup = 0, length = 0, doubles = new Float64Array(1 << 13), floats = new Float32Array(doubles.buffer), ints = new Int32Array(doubles.buffer);

  // Three.js hands its table of surface reflectance only to materials it has drawn.
  const lut = (() => {
    const material = new THREE.MeshStandardMaterial(), sample = new THREE.Mesh(new THREE.PlaneGeometry(), material);
    sample.frustumCulled = false;
    const before = renderer.getRenderTarget();
    renderer.setRenderTarget(probe);
    renderer.render(new THREE.Scene().add(sample), new THREE.Camera());
    renderer.setRenderTarget(before);
    const { value } = renderer.properties.get(material).uniforms.dfgLUT;
    sample.geometry.dispose();
    material.dispose();
    return value;
  })();

  const idOf = key => uniformIds.get(key) ?? uniformIds.set(key, gpu.Name(key)).get(key);

  function send(...parts) {
    let offset = gpu.Reserve(parts.reduce((sum, part) => sum + part.byteLength, 0));
    const heap = runtime.localHeapViewU8(); // Memory may have grown, so never keep this view.
    for (const part of parts) {
      heap.set(new Uint8Array(part.buffer, part.byteOffset, part.byteLength), offset);
      offset += part.byteLength;
    }
  }

  // ── Geometry ──────────────────────────────────────────────────────────────

  function bufferOf(attribute, index = false) {
    const source = sourceOf(attribute);
    let entry = buffers.get(source);
    if (!entry) {
      buffers.set(source, entry = { id: ids++, version: -1 });
      dropped.register(source, ['DeleteBuffer', entry.id]);
    }
    if (entry.version !== source.version) {
      send(source.array);
      gpu.Buffer(entry.id, index, source.array.byteLength, source.usage !== THREE.StaticDrawUsage);
      entry.version = source.version;
    }
    return entry.id;
  }

  function release({ target: owner }) {
    owner.removeEventListener('dispose', release);
    const entry = shapes.get(owner);
    shapes.delete(owner);
    gpu.DeleteShape(entry.id);
    for (const { source } of entry.parts) {
      const buffer = buffers.get(source);
      if (!buffer) continue;
      buffers.delete(source);
      gpu.DeleteBuffer(buffer.id);
    }
  }

  const part = (key, attribute) => ({ key, attribute, source: sourceOf(attribute), version: sourceOf(attribute).version });

  function unchanged({ parts }, object, { attributes, index }) {
    let i = 0;
    const same = attribute => {
      const known = parts[i++];
      return known?.attribute === attribute && known.source.version === known.version;
    };
    for (const key in attributes) if (!same(attributes[key])) return false;
    if (object.isInstancedMesh && !(same(object.instanceMatrix) && (!object.instanceColor || same(object.instanceColor)))) return false;
    return (!index || same(index)) && i === parts.length;
  }

  /** Instance attributes belong to the mesh, so an InstancedMesh gets a shape of its own. */
  function shapeOf(object) {
    const { geometry } = object, { index } = geometry, owner = object.isInstancedMesh ? object : geometry;
    let entry = shapes.get(owner);
    if (entry && unchanged(entry, object, geometry)) return entry.id;
    if (!entry) {
      shapes.set(owner, entry = { id: ids++, layout: [], parts: [] });
      owner.addEventListener('dispose', release);
      dropped.register(owner, ['DeleteShape', entry.id]);
    }
    const parts = Object.entries(geometry.attributes).map(([key, attribute]) => part(key, attribute));
    if (object.isInstancedMesh) {
      parts.push(part('instanceMatrix', object.instanceMatrix));
      if (object.instanceColor) parts.push(part('instanceColor', object.instanceColor));
    }
    const layout = [index ? bufferOf(index, true) : -1, index ? ELEMENT.get(index.array.constructor) : 0];
    for (const { key, attribute, source } of parts) {
      const { array } = source, bytes = array.BYTES_PER_ELEMENT, interleaved = attribute.isInterleavedBufferAttribute;
      const divided = source.isInstancedInterleavedBuffer || attribute.isInstancedBufferAttribute;
      layout.push(idOf(key), bufferOf(attribute), attribute.itemSize, attribute.isFloat16BufferAttribute ? HALF : ELEMENT.get(array.constructor),
        +attribute.normalized, (interleaved ? source.stride : attribute.itemSize) * bytes, (interleaved ? attribute.offset : 0) * bytes, divided ? source.meshPerAttribute : 0);
    }
    if (layout.length !== entry.layout.length || layout.some((value, i) => value !== entry.layout[i])) {
      send(new Int32Array(layout));
      gpu.Shape(entry.id, parts.length);
    }
    entry.layout = layout;
    entry.parts = index ? [...parts, part('index', index)] : parts;
    return entry.id;
  }

  // ── Textures ──────────────────────────────────────────────────────────────

  /** Copies texels out of the Three.js context, where a 2D canvas would spoil colors with alpha. */
  function readBack(texture, faces, sizes, data) {
    const before = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING), handle = renderer.properties.get(texture).__webglTexture;
    let offset = 0;
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, reader);
    sizes.forEach(({ width, height }, level) => {
      for (const face of faces) {
        gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, face, handle, level);
        gl.readPixels(0, 0, width, height, gl.RGBA, data instanceof Float32Array ? gl.FLOAT : gl.UNSIGNED_BYTE, data, offset);
        offset += width * height * 4;
      }
    });
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, before);
    return { ...sizes[0], depth: sizes.length, data };
  }

  /** A prefiltered environment: six faces for each level of roughness. */
  function readEnvironment(texture) {
    const faces = Array.from({ length: 6 }, (_, i) => gl.TEXTURE_CUBE_MAP_POSITIVE_X + i);
    return readBack(texture, faces, texture.mipmaps, new Float32Array(texture.mipmaps.reduce((sum, { width }) => sum + width * width * 24, 0)));
  }

  function readImage(texture) {
    const { image } = texture, { width, height } = image;
    if (image.data) return image;
    renderer.initTexture(texture);
    return readBack(texture, [gl.TEXTURE_2D], [{ width, height }], new Uint8Array(width * height * 4));
  }

  function textureOf(texture) {
    if (!texture) return -1;
    let entry = textures.get(texture);
    if (!entry) {
      textures.set(texture, entry = { id: ids++, version: -1 });
      dropped.register(texture, ['DeleteTexture', entry.id]);
      texture.addEventListener('dispose', function drop() {
        texture.removeEventListener('dispose', drop);
        textures.delete(texture);
        gpu.DeleteTexture(entry.id);
      });
    }
    if (entry.version === texture.version || !texture.image) return entry.id;
    entry.version = texture.version;
    const environment = texture.isPMREMTexture;
    if (texture.isRenderTargetTexture && !environment || !FORMAT[texture.format]) throw new Error('지원하지 않는 텍스처입니다.');
    const [bytes, halves, whole, format] = FORMAT[texture.format], type = typeOf(texture);
    const { width, height, depth = 1, data } = environment ? readEnvironment(texture) : readImage(texture);
    const storage = type === FLOAT ? whole : type === HALF ? halves : texture.colorSpace === THREE.SRGBColorSpace && format === 0x1908 ? 0x8c43 : bytes;
    const mips = texture.generateMipmaps && ![THREE.NearestFilter, THREE.LinearFilter].includes(texture.minFilter);
    send(new Int32Array([environment ? 2 : +!!texture.isData3DTexture, storage, format, environment ? FLOAT : type, width, height, depth, FILTER[texture.magFilter],
      FILTER[texture.minFilter], WRAP[texture.wrapS], WRAP[texture.wrapT], WRAP[texture.wrapR] ?? 0x812f, texture.anisotropy, +mips]), data);
    gpu.Texture(entry.id);
    return entry.id;
  }

  // ── Programs ──────────────────────────────────────────────────────────────

  /** Has Three.js finish the GLSL for one side of a material, then links that text in C#. */
  function build(object, material, side, offscreen, scene, camera) {
    const before = renderer.getRenderTarget(), original = material.side;
    // Tone mapping and output encoding follow the render target.
    renderer.setRenderTarget(offscreen ? probe : null);
    material.side = side;
    renderer.compile({ traverse: visit => visit(object), traverseVisible() {} }, camera, scene);
    material.side = original;
    renderer.setRenderTarget(before);
    const { currentProgram, uniforms, envMap } = renderer.properties.get(material);
    currentProgram.getUniforms(); // Finishes the link. Chrome complains about programs deleted before that.
    let program = programs.get(currentProgram.cacheKey);
    if (!program) {
      const id = ids++;
      program = { id, uniforms: gpu.Program(id, sources.get(currentProgram.vertexShader), sources.get(currentProgram.fragmentShader)) };
      programs.set(currentProgram.cacheKey, program);
    }
    return { program, uniforms, envMap };
  }

  /** Shaders depend on the lights, fog and environment as well as on the material. */
  function setupOf(scene) {
    const key = [scene.fog ? scene.fog.isFogExp2 ? 2 : 1 : 0, scene.environment?.id, renderer.shadowMap.enabled, renderer.shadowMap.type, renderer.toneMapping,
      ...lights.map(light => light.type + light.castShadow).sort()].join();
    return setups.get(key) ?? setups.set(key, setups.size).get(key);
  }

  function variantOf(object, material, offscreen, refracted, scene, camera) {
    const { attributes } = object.geometry, planes = renderer.localClippingEnabled ? material.clippingPlanes?.length ?? 0 : 0;
    const key = setup * 65536 + (+!!object.isInstancedMesh | +!!object.instanceColor << 1 | +(attributes.color?.itemSize === 4) << 2 | +!!attributes.tangent << 3
      | +!!material.clipIntersection << 4 | material.side << 5 | +material.transparent << 7 | +offscreen << 8 | +refracted << 9 | planes << 10);
    let known = variants.get(material);
    if (!known) variants.set(material, known = new Map());
    const found = known.get(key);
    if (found?.version === material.version) return found;

    const make = (side, target) => build(object, material, side, target, scene, camera);
    const twice = material.transparent && material.side === DoubleSide && !material.forceSinglePass;
    const back = twice ? make(BackSide, offscreen) : null, main = make(twice ? FrontSide : material.side, offscreen);
    let behind = null;
    if (refracted) {
      if (material.transmission > 0) behind = material.side === DoubleSide ? make(BackSide, true) : null;
      else if (!material.transparent) behind = make(material.side, true);
    }
    const keys = new Set([main, back, behind].flatMap(part => part?.program.uniforms ?? []));
    const variant = {
      version: material.version, planes, shader: main.program.id, back: back?.program.id ?? -1, behind: behind?.program.id ?? -1,
      uniforms: main.uniforms, envMap: main.envMap, fields: Array.from(keys, key => [idOf(key), key])
    };
    known.set(key, variant);
    return variant;
  }

  // ── Frame records ─────────────────────────────────────────────────────────

  function need(words) {
    if (length + words <= floats.length) return;
    const grown = new Float64Array(Math.max(doubles.length * 2, length + words >> 1));
    grown.set(doubles);
    doubles = grown;
    floats = new Float32Array(grown.buffer);
    ints = new Int32Array(grown.buffer);
  }

  /** Appends the numbers of a uniform value and returns how many there were. */
  function put(value) {
    const list = value.elements ?? (Array.isArray(value) || ArrayBuffer.isView(value) ? value : null);
    if (list && typeof list[0] === 'object') return list.reduce((sum, item) => sum + put(item), 0);
    const size = list ? list.length : typeof value !== 'object' ? 1 : value.isVector2 ? 2 : value.isVector4 ? 4 : 3;
    need(size);
    if (list) floats.set(list, length);
    else if (typeof value !== 'object') floats[length] = +value;
    else value.toArray(floats, length);
    length += size;
    return size;
  }

  function collect(object, layers, group) {
    if (!object.visible) return;
    if (object.layers.test(layers)) {
      if (object.isGroup) group = object.renderOrder;
      else if (object.isLight) lights.push(object);
      else if (object.isMesh || object.isLine || object.isSprite || object.isPoints) {
        const { geometry, material } = object;
        if (!Array.isArray(material)) { if (material.visible) entries.push({ object, material, range: null, group }); }
        else for (const range of geometry.groups) if (material[range.materialIndex]?.visible) entries.push({ object, material: material[range.materialIndex], range, group });
      }
    }
    for (const child of object.children) collect(child, layers, group);
  }

  function writeMaterial(material, variant, scene) {
    need(MATERIAL + variant.planes * 8);
    ints.set([material.id, variant.shader, variant.back, variant.behind, +(material.transmission > 0), +material.transparent, material.side, material.shadowSide ?? -1,
      ...blending(material), +material.depthTest, +material.depthWrite, DEPTH[material.depthFunc], +material.colorWrite, +material.polygonOffset, 0, 0,
      +material.alphaToCoverage, variant.planes, +material.clipIntersection, +material.clipShadows, +!!(material.map && material.alphaTest > 0), variant.fields.length], length);
    floats[length + 20] = material.polygonOffsetFactor;
    floats[length + 21] = material.polygonOffsetUnits;
    length += MATERIAL;
    for (let i = 0; i < variant.planes; i++, length += 8) {
      const { normal, constant } = material.clippingPlanes[i];
      normal.toArray(doubles, length / 2);
      doubles[length / 2 + 3] = constant;
    }
    for (const [id, key] of variant.fields) {
      const value = valueOf(key, material, variant, scene, lut), at = length;
      need(3);
      ints[at] = id;
      length += 2;
      if (value === null || value === undefined || value.isTexture) {
        ints[at + 1] = -1;
        ints[length++] = textureOf(value);
      } else {
        const count = put(value); // May move the arrays.
        ints[at + 1] = count;
      }
    }
    length += length % 2; // The next material may start with doubles.
  }

  function countInstances(object, { attributes, instanceCount }) {
    if (object.isInstancedMesh) return object.count;
    if (instanceCount === undefined) return -1;
    return Object.values(attributes).reduce((least, attribute) => {
      const source = sourceOf(attribute);
      return source.isInstancedInterleavedBuffer || attribute.isInstancedBufferAttribute ? Math.min(least, source.count * source.meshPerAttribute) : least;
    }, instanceCount);
  }

  function writeItem({ object, range, group }, block) {
    const { geometry } = object, { index, attributes, drawRange } = geometry, total = index ? index.count : attributes.position?.count ?? 0;
    const start = Math.max(drawRange.start, range?.start ?? 0), end = Math.min(drawRange.start + drawRange.count, range ? range.start + range.count : Infinity, total);
    const instances = countInstances(object, geometry);
    if (end <= start || instances === 0) return false;
    const bounded = object.boundingSphere === undefined ? geometry : object;
    if (!bounded.boundingSphere) bounded.computeBoundingSphere();
    const { center, radius } = bounded.boundingSphere, shape = shapeOf(object);
    need(ITEM);
    doubles.set(object.matrixWorld.elements, length / 2);
    center.toArray(doubles, length / 2 + 16);
    doubles[length / 2 + 19] = radius;
    object.center?.toArray(floats, length + 40);
    const mode = object.isMesh || object.isSprite ? 4 : object.isLineSegments ? 1 : object.isLineLoop ? 2 : 3;
    const flags = +object.frustumCulled | +(object.castShadow && !object.isSprite) << 1 | +object.receiveShadow << 2 | +!!object.isInstancedMesh << 3;
    ints.set([shape, block, flags, group, object.renderOrder, object.id, mode, start, end - start, instances], length + 42);
    length += ITEM;
    return true;
  }

  function writeLight(light, camera, shadows) {
    const { shadow } = light, casts = renderer.shadowMap.enabled && light.castShadow, angle = light.angle ?? 0;
    const kind = light.isDirectionalLight ? 0 : light.isSpotLight ? 1 : light.isPointLight ? 2 : light.isHemisphereLight ? 3 : light.isAmbientLight ? 4 : -1;
    if (kind < 0 || light.map || casts && kind > 1) throw new Error(`지원하지 않는 조명입니다: ${light.type}`);
    need(LIGHT);
    floats.fill(0, length, length + LIGHT);
    ints.set([light.id, kind, +casts], length);
    color.copy(light.color).multiplyScalar(light.intensity).toArray(floats, length + 4);
    if (light.groundColor) color.copy(light.groundColor).multiplyScalar(light.intensity).toArray(floats, length + 7);
    floats.set([light.distance ?? 0, light.decay ?? 0, Math.cos(angle), Math.cos(angle * (1 - (light.penumbra ?? 0)))], length + 10);
    position.setFromMatrixPosition(light.matrixWorld).toArray(doubles, length / 2 + 10);
    if (light.target) target.setFromMatrixPosition(light.target.matrixWorld).toArray(doubles, length / 2 + 13);
    if (casts) {
      if (!shadow.map) shadow.camera.updateProjectionMatrix(); // Three.js does this when it first draws the shadow.
      if (shadows) shadow.updateMatrices(light, camera);
      floats.set([shadow.intensity, shadow.bias, shadow.normalBias, shadow.radius, shadow.mapSize.x, shadow.mapSize.y], length + 14);
      doubles.set(shadow.camera.matrixWorldInverse.elements, length / 2 + 16);
      doubles.set(shadow.camera.projectionMatrix.elements, length / 2 + 32);
      floats.set(shadow.matrix.elements, length + 96);
    }
    length += LIGHT;
  }

  function writeView(scene, camera, shadows, offscreen, counts) {
    // With a fractional pixel ratio Three.js rounds the viewport but cuts the canvas down.
    const { z: width, w: height } = offscreen ? viewport.set(0, 0, offscreen.width, offscreen.height)
      : renderer.getViewport(viewport).multiplyScalar(renderer.getPixelRatio()).round();
    const output = offscreen ? THREE.LinearSRGBColorSpace : renderer.outputColorSpace;
    const alpha = scene.background ? 1 : renderer.getClearAlpha();
    if (scene.background) clear.copy(scene.background); else renderer.getClearColor(clear);
    const fill = (at, source, opacity, space) => {
      source.getRGB(color, space);
      floats.set([color.r * opacity, color.g * opacity, color.b * opacity, opacity], at);
    };
    doubles.set(camera.matrixWorldInverse.elements, 0);
    doubles.set(camera.projectionMatrix.elements, 16);
    position.setFromMatrixPosition(camera.matrixWorld).toArray(floats, 64);
    ints[67] = +!!camera.isOrthographicCamera;
    fill(68, clear, alpha, output);
    fill(72, alpha < 1 ? white : clear, alpha < 1 ? .5 : 1, THREE.LinearSRGBColorSpace); // As in Three.js' transmission pass.
    if (scene.fog) {
      fill(76, scene.fog.color, 1, output);
      fill(80, scene.fog.color, 1, THREE.LinearSRGBColorSpace);
    }
    floats[79] = scene.fog?.near ?? 0;
    floats[83] = scene.fog?.far ?? 0;
    floats[84] = scene.fog?.density ?? 0;
    floats[85] = renderer.toneMappingExposure;
    ints.set([width, height, offscreen ? typeOf(offscreen.texture) : 0, offscreen?.samples ?? 0, ...counts, +shadows], 86);
  }

  /** Draws to the canvas, or to an offscreen buffer shaped like the given Three.js render target. */
  function draw(scene, camera, shadows, offscreen = null) {
    if (scene.overrideMaterial || scene.background?.isTexture) throw new Error('지원하지 않는 배경 또는 재질 덮어쓰기입니다.');
    scene.updateMatrixWorld();
    if (!camera.parent) camera.updateMatrixWorld();
    const { width, height } = renderer.domElement;
    if (!offscreen && (canvas.width !== width || canvas.height !== height)) {
      canvas.width = width;
      canvas.height = height;
    }

    entries.length = lights.length = materials.length = 0;
    blocks.clear();
    collect(scene, camera.layers, 0);
    setup = setupOf(scene);
    const refracted = entries.some(({ material }) => material.transmission > 0);
    length = VIEW;
    floats.fill(0, 0, VIEW);
    let items = 0;
    for (const entry of entries) {
      const { object, material } = entry;
      check(object, material);
      object.onBeforeRender(renderer, scene, camera, object.geometry, material, entry.range);
      const variant = variantOf(object, material, !!offscreen, refracted, scene, camera);
      let block = blocks.get(variant);
      if (block === undefined) {
        blocks.set(variant, block = materials.length);
        materials.push([material, variant]);
      }
      if (writeItem(entry, block)) items++;
    }
    for (const light of lights) writeLight(light, camera, shadows);
    const offsets = length, start = offsets + materials.length + materials.length % 2;
    need(start - offsets);
    length = start;
    materials.forEach(([material, variant], i) => {
      ints[offsets + i] = (length - start) * 4;
      writeMaterial(material, variant, scene);
    });
    writeView(scene, camera, shadows, offscreen, [items, lights.length, materials.length]);
    send(floats.subarray(0, length));
    gpu.Render();
    return { calls: gpu.Calls(), triangles: gpu.Triangles() };
  }

  /** Copies the pixels of the last offscreen frame, bottom row first. */
  function read({ texture }, into) {
    const at = gpu.Read(typeOf(texture), into.byteLength);
    new Uint8Array(into.buffer, into.byteOffset, into.byteLength).set(runtime.localHeapViewU8().subarray(at, at + into.byteLength));
  }

  return { name, draw, read };
}
