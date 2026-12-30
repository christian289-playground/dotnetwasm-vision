import * as THREE from 'three';
import { part } from '../lab.js';
import { SENSOR } from '../parts.js';

export const PREVIEW = 1; // layer the capture camera never sees

function previewOnly(object) {
  object.traverse(o => o.layers.set(PREVIEW));
  return object;
}

export async function createRig(scene) {
  const [body, lens, ring] = await Promise.all([part(SENSOR.body), part(SENSOR.lens), part(SENSOR.ring)]);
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
  const direction = new THREE.Vector3();
  const upAxis = new THREE.Vector3(0, 1, 0);
  const between = (mesh, a, b) => {
    mesh.position.lerpVectors(a, b, .5);
    mesh.scale.y = a.distanceTo(b);
    mesh.quaternion.setFromUnitVectors(upAxis, direction.subVectors(b, a).normalize());
  };

  function light(key, intensity) {
    softbox.position.copy(key.position);
    softbox.lookAt(0, 0, 0);
    diffuser.material.color.copy(key.color).multiplyScalar(1 + intensity * 1.5);
  }

  const aim = new THREE.Vector3();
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

  return { camera, sensor, aim, root: rig, light, pointSensor };
}
