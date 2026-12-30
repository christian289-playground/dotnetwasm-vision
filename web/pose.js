// World positions are in metres. A pose owns a right-handed basis; the lens looks along -back.
const degrees = 180 / Math.PI;

export function positionText([x, y, z]) {
  return `X ${Math.round(x * 1000)}  Y ${Math.round(y * 1000)}  Z ${Math.round(z * 1000)} mm`;
}

export function heading({ right }) {
  // Unlike the sight line, the right vector has an azimuth at both poles.
  return Math.atan2(right[2], right[0]) * degrees;
}

export function rotate(pose, yaw, pitch, distance = pose.distance) {
  const h = yaw / degrees, v = Math.max(-90, Math.min(90, pitch)) / degrees;
  const s = Math.sin(h), c = Math.cos(h), up = Math.sin(v), flat = Math.cos(v);
  return {
    position: pose.position, fovY: pose.fovY, distance, tilt: v * degrees + 90,
    right: [c, 0, s], up: [-s * up, flat, c * up], back: [-s * flat, -up, c * flat]
  };
}

// A pick is a one-time rotation. Do not store a tracking target: translating the
// camera afterwards must also translate the centre of the shot.
export function aimAt(pose, point, near) {
  const [x, y, z] = pose.position;
  const dx = point.x - x, dy = point.y - y, dz = point.z - z;
  const planar = Math.hypot(dx, dz), distance = Math.hypot(planar, dy);
  if (distance < near) return null;
  const yaw = planar ? Math.atan2(dx, -dz) * degrees : heading(pose);
  return rotate(pose, yaw, Math.atan2(dy, planar) * degrees, distance);
}

export function withCoordinate(pose, axis, millimetres) {
  const position = pose.position.slice();
  position[axis] = millimetres / 1000;
  return { ...pose, position };
}

export function translate(pose, dx, dy, dz) {
  const [x, y, z] = pose.position;
  return { ...pose, position: [x + dx, y + dy, z + dz] };
}

export function steer(pose, code, fine) {
  const yaw = heading(pose), pitch = pose.tilt - 90;
  const angle = fine ? .1 : 1, step = fine ? .002 : .02;
  // Travel horizontally even with the lens pointing straight down. Q/E change height.
  const dx = pose.right[0] * step, dz = pose.right[2] * step;
  switch (code) {
    case 'KeyW': return translate(pose, dz, 0, -dx);
    case 'KeyS': return translate(pose, -dz, 0, dx);
    case 'KeyA': return translate(pose, -dx, 0, -dz);
    case 'KeyD': return translate(pose, dx, 0, dz);
    case 'KeyQ': return translate(pose, 0, -step, 0);
    case 'KeyE': return translate(pose, 0, step, 0);
    case 'ArrowLeft': return rotate(pose, yaw - angle, pitch);
    case 'ArrowRight': return rotate(pose, yaw + angle, pitch);
    case 'ArrowUp': return rotate(pose, yaw, pitch + angle);
    case 'ArrowDown': return rotate(pose, yaw, pitch - angle);
  }
}
