import { encode } from './data/png.js';
import { digest, pack } from './dataset.js';
import { inspect } from './data/inspect.js';
import { breathe } from './capture.js';

const notices = async () => {
  const response = await fetch('./credits.txt');
  if (!response.ok) throw new Error('모형 출처 파일을 불러오지 못했습니다.');
  return response.text();
};

// Abort between frames, including retries, and during the independent ZIP readback.
export async function generateBatch({ options, size, count, format, runtime }, { shoot, present, progress }, signal) {
  const frames = [], tally = [0, 0, 0, 0];
  let excluded = 0, occluded = 0;
  for (let i = 0; i < count; i++) {
    progress(i, count, `${i + 1} / ${count}장 촬영 중`);
    await breathe();
    signal.throwIfAborted();
    const frame = await shoot(options, i, size, signal);
    present(frame);
    if (frame.truth.rejected) { excluded++; continue; }
    const files = encode(frame);
    frames.push({ shot: frame.shot, truth: frame.truth, files, hash: await digest(files) });
    for (const l of frame.truth.labels) { tally[l.kind]++; if (l.visible < .98) occluded++; }
  }
  if (!frames.length) throw new Error(options.fixedCamera
    ? '이 구도에서 저장할 수 있는 프레임이 없습니다. 구도를 조정하거나 자동 촬영으로 복귀하세요.'
    : '조건을 만족하는 프레임이 없습니다. 가림 확률이나 부품 수를 낮추세요.');
  const again = [...new Set([0, frames.length >> 1, frames.length - 1])];
  for (const [n, i] of again.entries()) {
    progress(n, again.length, `같은 시드로 다시 촬영해 비교 중 (${n + 1} / ${again.length})`);
    await breathe();
    signal.throwIfAborted();
    if (await digest(encode(await shoot(options, frames[i].shot.index, size, signal))) !== frames[i].hash) {
      throw new Error(`프레임 ${frames[i].shot.index + 1}을 같은 시드로 다시 촬영했지만 결과가 다릅니다.`);
    }
  }
  progress(0, 1, '압축 파일을 만드는 중');
  await breathe();
  const archive = pack(frames, { settings: options, format, width: size[0], height: size[1], licenses: await notices(), runtime });
  const checked = await inspect(archive, n => { signal.throwIfAborted(); progress(n, frames.length, `압축 파일을 다시 열어 라벨 검사 중 (${n} / ${frames.length})`); });
  signal.throwIfAborted();
  return { archive, checked, format, seed: options.seed, tally, occluded, excluded, repeated: again.length };
}
