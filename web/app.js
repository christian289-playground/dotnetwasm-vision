import { boot, fail, ready } from './lab.js';
import { createStation } from './station.js';
import { createCapture } from './capture.js';
import { generateBatch } from './batch.js';
import { bindLens, placeGrip } from './lens.js';
import { createSettings } from './ui/settings.js';
import { createPreview } from './ui/preview.js';
import { createResults, message, progress, setRunning } from './ui/results.js';

const $ = id => document.getElementById(id);

async function start() {
  let index = 0, current, cameraLock = null;
  let dirty = false, rendering = null, batch = null;
  const settings = createSettings(refresh);
  const { exports, runtime } = await boot();
  const station = await createStation($('stage'), runtime, exports.Vision, placeGrip);
  const shoot = createCapture(exports.Vision, station);
  const preview = createPreview();
  const results = createResults(selectFrame);
  const showLens = bindLens(station, setCamera);

  function show(frame) {
    current = frame.shot;
    index = current.index;
    showLens(current.camera);
    preview.show(frame, cameraLock);
    station.draw();
  }

  function setCamera(pose) {
    // Freeze the arrangement as well as the pose: the displayed shot may be a retry.
    cameraLock = pose ? { fixedCamera: pose, pinnedFrame: { index: current.index, attempt: current.attempt } } : null;
    settings.displayCameraMode(!!pose);
    results.clear();
    refresh();
  }

  function selectFrame(next) {
    if (batch) return;
    index = Math.max(0, next);
    refresh();
  }

  function refresh() {
    if (batch) return;
    dirty = true;
    rendering ??= renderLatest();
  }

  // Coalesce input, and let the batch wait for exclusive access to the sensor without polling.
  async function renderLatest() {
    $('use-view').disabled = true;
    try {
      while (dirty && !batch) {
        await new Promise(requestAnimationFrame);
        if (batch) break;
        dirty = false;
        const frame = await shoot(settings.read(cameraLock), index, settings.imageSize());
        if (!dirty && !batch) {
          show(frame);
          message('');
        }
      }
    } catch (error) {
      message(error.message, true);
    } finally {
      rendering = null;
      $('use-view').disabled = false;
    }
  }

  async function run() {
    if (batch) return;
    let recipe;
    try {
      recipe = settings.batch(cameraLock);
    } catch (error) {
      message(error.message, true);
      return;
    }
    batch = new AbortController();
    setRunning(true);
    results.clear();
    let saved = 0;
    function present(frame) {
      show(frame);
      if (!frame.truth.rejected) {
        results.append(frame.shot.index, preview.thumbnail(frame));
        saved++;
      }
    }
    try {
      await rendering;
      const result = await generateBatch({ ...recipe, runtime: exports.Host.Runtime() },
        { shoot, present, progress }, batch.signal);
      results.publish(result);
    } catch (error) {
      results.clear();
      if (error.name === 'AbortError') message(`${saved}장에서 취소했습니다. 파일은 만들지 않았습니다.`);
      else message(error.message, true);
    } finally {
      batch = null;
      setRunning(false);
    }
  }

  $('previous').addEventListener('click', () => selectFrame(index - 1));
  $('next').addEventListener('click', () => selectFrame(index + 1));
  $('dice').addEventListener('click', () => {
    $('seed').value = crypto.getRandomValues(new Uint32Array(1))[0];
    selectFrame(0);
  });
  $('reset').addEventListener('click', () => {
    settings.reset();
    index = 0;
    station.home();
    setCamera(null);
  });
  $('home').addEventListener('click', station.home);
  $('look').addEventListener('click', station.look);
  $('use-view').addEventListener('click', () => setCamera(station.pose()));
  $('auto-view').addEventListener('click', () => setCamera(null));
  $('run').addEventListener('click', run);
  $('cancel').addEventListener('click', () => { batch.abort(); message('취소하는 중'); });
  $('stage').addEventListener('webglcontextlost', () => fail(new Error('그래픽 장치 연결이 끊겼습니다. 페이지를 새로 고치세요.')));

  station.home();
  show(await shoot(settings.read(null), index, settings.imageSize()));
  setRunning(false);
  $('run').disabled = false;
  ready();
}

try { await start(); } catch (error) { fail(error); }
