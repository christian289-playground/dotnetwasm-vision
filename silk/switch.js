import { REVISION } from 'three';
import { openBridge } from './bridge.js';

/**
 * Lets a page choose between Three.js and the C# renderer for its 3D picture. The Silk.NET runtime
 * loads on first use, and any failure returns to Three.js.
 * Call this right after creating the Three.js renderer, so that no shader text is missed.
 */
export function createSwitch(renderer) {
  const source = renderer.domElement, gl = renderer.getContext(), { shaderSource } = gl, sources = new WeakMap();
  gl.shaderSource = (shader, text) => {
    sources.set(shader, text);
    shaderSource.call(gl, shader, text);
  };

  // Each renderer keeps its own shadow maps, so one request has to reach both.
  const { shadowMap } = renderer;
  let requested = shadowMap.needsUpdate, stale = true;
  Object.defineProperty(shadowMap, 'needsUpdate', { get: () => requested, set(value) { requested = value; stale ||= value; } });
  const shadowsDue = () => {
    const due = shadowMap.autoUpdate || stale;
    stale = false;
    return due;
  };

  let bridge, loading, canvas, stats, wanted = 'three', active = false, lost = false, redraw = () => {}, report = () => {};

  async function load() {
    canvas = Object.assign(document.createElement('canvas'), { id: 'silk-view', className: 'silk-view', hidden: true });
    canvas.setAttribute('aria-hidden', 'true');
    source.after(canvas);
    canvas.addEventListener('webglcontextlost', () => {
      lost = true;
      if (active) fail(new Error('그래픽 컨텍스트가 끊겼습니다.'));
    });
    bridge = await openBridge(renderer, canvas, sources);
  }

  function show(silk) {
    active = silk;
    wanted = silk ? 'silk' : 'three';
    canvas.hidden = !silk;
    source.style.opacity = silk ? 0 : ''; // Still the canvas that takes pointer and keyboard input.
    if (!silk) stats = null;
    stale = true;
    if (!shadowMap.autoUpdate) shadowMap.needsUpdate = true;
    report();
    redraw();
  }

  function fail(error, reason = error.message ?? error) {
    console.warn('Silk.NET 렌더러를 멈추고 Three.js로 돌아갑니다.', error);
    show(false);
    report(`Three.js로 돌아왔습니다. ${reason}`);
  }

  const view = {
    get active() { return active ? 'silk' : 'three'; },
    get name() { return active ? bridge.name : `Three.js r${REVISION}`; },
    /** The canvas that holds the current picture. */
    get canvas() { return active ? canvas : source; },
    /** Draw calls and triangles of the last frame. */
    get info() { return stats ?? renderer.info.render; },

    render(scene, camera) {
      if (active) {
        try {
          stats = bridge.draw(scene, camera, shadowsDue());
          return;
        } catch (error) { fail(error); }
      }
      renderer.render(scene, camera);
    },

    /** Draws into a Three.js render target's size and format, then copies its RGBA pixels, bottom row first. */
    capture(target, scene, camera, pixels) {
      if (active) {
        try {
          bridge.draw(scene, camera, shadowsDue(), target);
          bridge.read(target, pixels);
          return;
        } catch (error) { fail(error); }
      }
      const before = renderer.getRenderTarget();
      renderer.setRenderTarget(target);
      renderer.render(scene, camera);
      renderer.readRenderTargetPixels(target, 0, 0, target.width, target.height, pixels);
      renderer.setRenderTarget(before);
    },

    async use(kind) {
      wanted = kind;
      if (kind === view.active) return report();
      if (kind === 'three') return show(false);
      if (lost) return report('Silk.NET을 다시 쓰려면 페이지를 새로 고치세요.');
      report('Silk.NET 불러오는 중…');
      try {
        await (loading ??= load());
        if (wanted === 'silk' && !active) show(true);
      } catch (error) {
        loading = null;
        fail(error, 'Silk.NET을 불러오지 못했습니다.');
        canvas.remove();
      }
    },

    /** Adds the choice to the end of `host`. `onChange` has to request a new frame. */
    mount(host, onChange) {
      redraw = onChange;
      const bar = Object.assign(document.createElement('div'), { className: 'renderer-switch' });
      const note = document.createElement('span'), group = document.createElement('div');
      note.setAttribute('role', 'status');
      group.setAttribute('role', 'group');
      group.setAttribute('aria-label', '3D 렌더러');
      const buttons = [['three', 'Three.js'], ['silk', 'Silk.NET']].map(([kind, label]) => {
        const button = Object.assign(document.createElement('button'), { type: 'button', textContent: label });
        button.dataset.renderer = kind;
        button.addEventListener('click', () => view.use(kind));
        return button;
      });
      group.append(...buttons);
      bar.append(note, group);
      host.append(bar);
      report = (message = '') => {
        note.textContent = message;
        for (const button of buttons) button.setAttribute('aria-pressed', String(button.dataset.renderer === view.active));
      };
      report();
    }
  };
  return view;
}
