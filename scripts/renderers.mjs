import assert from 'node:assert/strict';

/**
 * Draws the current scene with Three.js and with Silk.NET and requires the same picture from both.
 * The scene has to stand still: Three.js draws it twice to make sure. Leaves Three.js active.
 * `viewport` selects the element around the 3D canvas, `settle` waits for a finished frame, `sample`
 * reads values that both renderers have to report alike, and `limit` is the share of pixels that may differ.
 */
export async function compareRenderers(page, viewport, { settle = () => page.waitForTimeout(500), sample = () => null, limit = .001, save } = {}) {
  const problems = [];
  const listen = message => { if (/GL_INVALID|Silk\.NET 렌더러를 멈추고/.test(message.text())) problems.push(message.text()); };
  const shoot = async (kind, name) => {
    await page.locator(`[data-renderer="${kind}"]`).evaluate(button => button.click());
    await page.waitForFunction(k => document.querySelector(`[data-renderer="${k}"]`).getAttribute('aria-pressed') === 'true'
      || document.querySelector('.renderer-switch span').textContent.startsWith('Three.js로'), kind, { timeout: 60000 });
    await settle();
    assert.equal(await page.getAttribute(`[data-renderer="${kind}"]`, 'aria-pressed'), 'true', `${name} 선택이 풀림: ${await page.textContent('.renderer-switch span')}`);
    // Only the canvas of the renderer under test may reach the picture. Three.js marks its own.
    // Chrome dithers a CSS gradient differently each time it paints it, so a transparent canvas gets a plain background.
    const chosen = kind === 'silk' ? '.silk-view' : 'canvas[data-engine]';
    const style = await page.addStyleTag({ content: `${viewport} { background: #808080 !important; }
      ${viewport}::before, ${viewport}::after { display: none !important; }
      ${viewport} * { visibility: hidden !important; } ${viewport} ${chosen} { visibility: visible !important; }` });
    const picture = await page.locator(viewport).screenshot(save ? { path: `${save}-${name}.png` } : {});
    await style.evaluate(element => element.remove());
    return { picture: picture.toString('base64'), values: await sample() };
  };
  const compare = (first, second) => page.evaluate(async sources => {
    const [a, b] = await Promise.all(sources.map(async source => {
      const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${source}`)).blob());
      const context = new OffscreenCanvas(image.width, image.height).getContext('2d');
      context.drawImage(image, 0, 0);
      return new Uint32Array(context.getImageData(0, 0, image.width, image.height).data.buffer);
    }));
    let different = 0;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) different++;
    return { different, total: a.length, colors: new Set(b).size };
  }, [first.picture, second.picture]);

  page.on('console', listen);
  try {
    const before = await shoot('three', 'Three.js'), silk = await shoot('silk', 'Silk.NET'), after = await shoot('three', 'Three.js');
    const drift = await compare(before, after), result = await compare(before, silk);
    assert.deepEqual(problems, [], 'Silk.NET 그리기 오류');
    assert.ok(drift.different < drift.total * limit, `비교하는 동안 장면이 움직임: ${drift.different}픽셀`);
    assert.ok(result.colors > 50, 'Silk.NET 화면이 비어 있음');
    assert.ok(result.different < result.total * limit, `두 렌더러의 화면이 ${result.different}픽셀 다름`);
    assert.deepEqual(silk.values, before.values, '두 렌더러가 보고한 값이 다름');
    console.log(`✓ Three.js와 Silk.NET 화면 비교: ${result.total.toLocaleString('ko')}픽셀 중 ${result.different}개 다름`);
  } finally {
    page.off('console', listen);
  }
}
