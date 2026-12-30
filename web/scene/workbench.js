import * as THREE from 'three';
import { model, part } from '../lab.js';
import { MAT, program, recipe } from '../parts.js';

const FINISHES = [
  { color: 0xc3c9cf, metalness: .9, roughness: .34 },  // milled aluminium
  { color: 0x34373d, metalness: .7, roughness: .42 },  // black oxide
  { color: 0xc79a4b, metalness: .92, roughness: .32 }, // brass
  { color: 0x8a9099, metalness: .85, roughness: .5 }   // zinc
];
const TOOLS = { wrench: 'handTool_wrench_1_2in_b01', screwdriver: 'handTool_screwdriver_phillips_ph1_a01', bearing: 'consumable_bearing_ball_d01' };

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

export async function createWorkbench(renderer, scene) {
  scene.environment = studio(renderer);
  const [table, pallet, carton, wrench, screwdriver, bearing, matScene] = await Promise.all([
    model('table_metal_stainless_a03'), model('pallet_block_a01'), model('box_cardboard_a01'),
    model(TOOLS.wrench), model(TOOLS.screwdriver), model(TOOLS.bearing),
    part(MAT)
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

  // Cache the in-flight parse as well, so identical parts in the first frame share a mesh.
  const solids = new Map();
  function solid(code) {
    if (!solids.has(code)) {
      solids.set(code, part(program(code)).then(object => object.getObjectByProperty('isMesh', true).geometry));
    }
    return solids.get(code);
  }

  const contents = new THREE.Group();
  scene.add(contents);
  const finishes = FINISHES.map(f => new THREE.MeshStandardMaterial(f));
  const placed = [], flaws = [];

  async function arrange(shot) {
    const built = await Promise.all(shot.parts.map(async p => {
      const [whole, difference] = recipe(p.family, p.kind, p.variant, p.amount);
      return [p, await solid(whole), difference && await solid(difference)];
    }));
    contents.clear();
    placed.length = 0;
    flaws.length = 0;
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
  }
  return { contents, placed, flaws, key, arrange };
}
