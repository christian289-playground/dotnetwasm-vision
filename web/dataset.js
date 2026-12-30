import { zipSync } from 'fflate';
import { CLASSES, FAMILIES } from './parts.js';

const NAMES = ['normal', 'missing_hole', 'size_error', 'broken_edge'];

export async function digest(files) {
  const all = await new Blob([files.image, files.depth, files.mask]).arrayBuffer();
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', all))].map(b => b.toString(16).padStart(2, '0')).join('');
}

const text = value => new TextEncoder().encode(value);
const json = value => text(JSON.stringify(value, null, 1));
export const stem = index => String(index + 1).padStart(6, '0');

export function pack(frames, { settings, format, width, height, licenses, runtime }) {
  const files = {};
  for (const { shot, files: f } of frames) {
    const name = `${shot.split}/${stem(shot.index)}.png`;
    files[`images/${name}`] = f.image;
    files[`depth/${name}`] = f.depth;
    files[`masks/${name}`] = f.mask;
  }
  if (format === 'yolo') {
    for (const { shot, truth } of frames) {
      files[`labels/${shot.split}/${stem(shot.index)}.txt`] = text(truth.labels.map(({ kind, box: [x, y, w, h] }) =>
        [kind, ...[(x + w / 2) / width, (y + h / 2) / height, w / width, h / height].map(n => n.toFixed(6))].join(' ')).join('\n') + '\n');
    }
    files['data.yaml'] = text(`path: .\ntrain: images/train\nval: images/val\nnames:\n${NAMES.map((n, i) => `  ${i}: ${n}`).join('\n')}\n`);
  } else {
    for (const split of ['train', 'val']) {
      const chosen = frames.filter(f => f.shot.split === split);
      files[`annotations/instances_${split}.json`] = json({
        info: { description: '머신비전 합성 데이터', version: '1.0' },
        licenses: [{ id: 1, name: 'CC BY 4.0', url: 'https://creativecommons.org/licenses/by/4.0/' }],
        categories: NAMES.map((name, i) => ({ id: i + 1, name, supercategory: 'part' })),
        images: chosen.map(({ shot }) => ({ id: shot.index + 1, file_name: `${stem(shot.index)}.png`, width, height, license: 1 })),
        annotations: chosen.flatMap(({ shot, truth }) => truth.labels.map(l => ({
          id: (shot.index + 1) * 10 + l.id, image_id: shot.index + 1, category_id: l.kind + 1, bbox: l.box, area: l.area, iscrowd: 0,
          segmentation: { size: [height, width], counts: l.counts },
          part_number: l.id, visible_ratio: +l.visible.toFixed(4), truncated: l.truncated, defect_pixels: l.defectPixels, defect_bbox: l.defectBox
        })))
      });
    }
  }
  const { fovY } = frames[0].shot.camera;
  const focal = height / 2 / Math.tan(fovY * Math.PI / 360);
  files['manifest.json'] = json({
    generator: 'https://christian289-playground.github.io/dotnetwasm-vision/', runtime, settings, format,
    camera: { width, height, fx: focal, fy: focal, cx: width / 2, cy: height / 2 },
    units: { pose: 'metre', depth: 'millimetre along the optical axis, 0 = no surface' },
    families: FAMILIES, classes: Object.fromEntries(NAMES.map((n, i) => [n, CLASSES[i]])),
    frames: frames.map(({ shot, truth, hash }) => ({ ...shot, sha256: hash, labels: truth.labels.map(({ counts, ...l }) => l) }))
  });
  files['README.txt'] = text(guide(format, width, height));
  files['LICENSE-CREDITS.txt'] = text(licenses);
  // A fixed timestamp keeps the archive byte-identical for the same settings.
  return zipSync(files, { level: 0, mtime: new Date(2026, 0, 1) });
}

const guide = (format, width, height) => `머신비전 합성 데이터 (${format.toUpperCase()}, ${width}x${height})

images/{train,val}/000001.png  8비트 sRGB 검사 이미지
depth/{train,val}/000001.png   16비트 회색조. 광축 방향 거리(mm). 0은 표면 없음
masks/{train,val}/000001.png   색인 PNG. 색인 값 0은 배경·가림 물체, 1~6은 부품 번호
manifest.json                  설정, 난수 시드, 카메라 내부값, 프레임별 자세·조명·정답·SHA-256
카메라 구도를 직접 적용했다면 settings.fixedCamera에 고정 자세가, settings.pinnedFrame에 선택한 프레임 번호와 배치 시도 번호(0부터)가 있습니다.
각 프레임의 camera.position은 작업 매트 중심 기준 위치(m), right·up·back은 카메라 축입니다. 촬영 방향은 -back입니다.
distance는 회전 중심까지의 기준 거리(m), tilt는 수직 아래를 기준으로 한 각도(°), fovY는 세로 화각(°)입니다.
${format === 'yolo'
    ? `labels/{train,val}/000001.txt  부품마다 한 줄: class x_center y_center width height (0~1 정규화)
data.yaml                      Ultralytics 형식 데이터 설정`
    : `annotations/instances_{train,val}.json
                               COCO 인스턴스. bbox는 [x, y, w, h] 픽셀, segmentation은 압축하지 않은 열 우선 RLE
                               추가 항목: part_number(마스크 값), visible_ratio, truncated, defect_pixels, defect_bbox`}

클래스${format === 'coco' ? ' (COCO category_id는 아래 번호 + 1)' : ''}
${NAMES.map((n, i) => `  ${i} ${n} = ${CLASSES[i]}`).join('\n')}

상자와 면적은 깊이 검사를 통과한 부품 픽셀만으로 계산합니다. 공구에 가린 부분과 배경은 빠집니다.
구멍 누락·모서리 파손은 결함 부위가 12픽셀 이상 보이는 프레임만 남깁니다.
치수 오차는 정상품과의 비율 차이이므로 결함 부위 상자가 없습니다.
합성 이미지는 실제 카메라의 광학·표면 특성을 단순화한 것입니다. 실제 검사에 쓰기 전에 실사진으로 검증하세요.

사용 조건: 배경의 작업대·공구·베어링·팔레트·상자는 NVIDIA SimReady(CC BY 4.0) 모형을 렌더링한 것입니다.
이 데이터를 배포할 때 LICENSE-CREDITS.txt의 출처 표시를 함께 제공하세요.
`;
