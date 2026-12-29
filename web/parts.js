// Sculta-Pipe recipes in millimetres, Z up, resting on z = 0.
// Every defect also gets the solid that differs from the nominal part: rendered with a depth test,
// it tells which pixels actually show the defect.
export const FAMILIES = ['장착 플레이트', '허브 플랜지', 'L 브래킷'];
export const CLASSES = ['정상', '구멍 누락', '치수 오차', '모서리 파손'];

const at = points => `[${points.map(p => `(${p.join(',')})`).join(',')}]`;
const mm = value => value.toFixed(3);
const bore = value => mm(value / 2);

// A tilted, faceted cutter leaves an angular fracture instead of a clean chamfer.
const breaker = (x, y, z, size, turn) =>
  `sphere(${mm(size)}, 7, at=(${mm(x)},${mm(y)},${mm(z)}), rot=(${turn},${turn / 2},${turn * 2}))`;

function plate({ length = 100, hole = 28, missing = -1 }) {
  const holes = [[38, 23, 5], [-38, 23, 5], [38, -23, 5], [-38, -23, 5]].filter((_, i) => i !== missing);
  return `box(${mm(length)}, 70, 9, z0=0) | bevel(vertical, 7, segs=5) | bevel(top_rim, 0.8)`
    + ` | cut(cyl(${bore(hole)}, 30, segs=64)) | cut(cyl(4.5, 30, segs=32), at=${at(holes)})`
    + ` | cut(box(5, 26, 30), at=[(-26,0,5),(26,0,5)])`;
}

function flange({ outer = 84, hole = 24, missing = -1 }) {
  const holes = Array.from({ length: 6 }, (_, i) => [mm(32 * Math.cos(i * Math.PI / 3)), mm(32 * Math.sin(i * Math.PI / 3)), 5])
    .filter((_, i) => i !== missing);
  return `cyl(${bore(outer)}, 8, segs=96, z0=0) | bevel(top_rim, 0.8) | add(cyl(21, 14, segs=64, z0=7) | bevel(top_rim, 1.2))`
    + ` | cut(cyl(${bore(hole)}, 60, segs=64)) | cut(cyl(4, 60, segs=32), at=${at(holes)})`;
}

function bracket({ length = 78, height = 42, missing = -1 }) {
  const holes = [[-26, 7, 3], [26, 7, 3]].filter((_, i) => i !== missing);
  return `box(${mm(length)}, 50, 6, z0=0) | bevel(vertical, 4, segs=4)`
    + ` | add(box(56, 6, ${mm(height - 3)}, at=(0,-22,${mm((height + 3) / 2)})))`
    + ` | add(box(5, 18, 18, at=(0,-13,11)) | cut(box(20, 40, 30, at=(0,6,24), rot=(-45,0,0))))`
    + ` | cut(cyl(4.5, 30, segs=32), at=${at(holes)})`
    + ` | cut(cyl(5.5, 30, segs=40, axis=y), at=[(-16,-22,${mm(height - 15)}),(16,-22,${mm(height - 15)})])`;
}

// Returns [solid, difference] for a family (0..2), class (0..3), variant (0..1) and size-error percent or chip radius.
export function recipe(family, kind, variant, amount) {
  const e = amount / 100;
  const make = [plate, flange, bracket][family];
  const nominal = make({});
  if (kind === 0) return [nominal, null];
  if (kind === 1) {
    const missing = [[0, 1], [1, 4], [0, 1]][family][variant];
    const plug = [
      () => `cyl(4.5, 9, z0=0) | move(${missing ? -38 : 38}, 23, 0)`,
      () => `cyl(4, 8, z0=0) | move(${mm(32 * Math.cos(missing * Math.PI / 3))}, ${mm(32 * Math.sin(missing * Math.PI / 3))}, 0)`,
      () => `cyl(4.5, 6, z0=0) | move(${missing ? 26 : -26}, 7, 0)`
    ][family]();
    return [make({ missing }), plug];
  }
  if (kind === 2) {
    const size = [
      [{ length: 100 * (1 - e) }, { hole: 28 * (1 + e) }],
      [{ outer: 84 * (1 - e / 2) }, { hole: 24 * (1 + e) }],
      [{ length: 78 * (1 - e) }, { height: 42 * (1 - e) }]
    ][family][variant];
    return [make(size), null];
  }
  const cutter = [
    [breaker(49, 34, 7, amount, 20), breaker(-18, 36, 8, amount, 35)],
    [breaker(41, 8, 7, amount, 20), breaker(-30, -29, 7, amount, 40)],
    [breaker(38, 24, 5, amount, 20), breaker(27, -22, 41, amount, 35)]
  ][family][variant];
  return [`${nominal} | cut(${cutter})`, `${nominal} | intersect(${cutter})`];
}

export const program = body => `units("mm")\npart = ${body}`;

const grooves = (n, step) => Array.from({ length: n }, (_, i) => (i - (n - 1) / 2) * step);
export const MAT = program(`box(620, 440, 4, z0=0) | bevel(vertical, 14, segs=5) | bevel(top_rim, 1)`
  + ` | cut(box(1.4, 400, 2), at=${at(grooves(12, 50).map(x => [x, 0, 4]))}) | cut(box(580, 1.4, 2), at=${at(grooves(9, 50).map(y => [0, y, 4]))})`);
export const SENSOR = {
  body: program(`box(46, 46, 62, z0=0) | bevel(vertical, 4, segs=3) | cut(box(60, 2, 40, at=(0,0,36)), at=[(0,-14,0),(0,-7,0),(0,7,0),(0,14,0)]) | add(cyl(9, 12, z0=60))`),
  lens: program(`cyl(20, 34, segs=64, z0=-34) | bevel(sharp, 1) | cut(cyl(15, 12, segs=64, at=(0,0,-34))) | add(pipe(22, 19, 7, segs=64, at=(0,0,-14)))`),
  ring: program(`pipe(40, 24, 9, segs=72, at=(0,0,-30))`)
};
