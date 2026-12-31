// Steps on the map and its data. What a step returns is copied from the page to the test, so it returns as little as it
// can: copying the map, or a large file object by object, takes seconds.

// Moves the map at once, without waiting. jumpTo returns the map, which must stay in the page.
export function jumpMap(page, camera) {
  return page.evaluate(camera => {
    window.editorDebug.map.jumpTo(camera);
  }, camera);
}

// Moves the map at once and waits until the new view is drawn. The idle event holds the whole map, so it stays in the
// page.
export function jumpMapUntilDrawn(page, camera) {
  return page.evaluate(
    camera =>
      new Promise(resolve => {
        const {map} = window.editorDebug;
        map.once('idle', () => resolve());
        map.jumpTo(camera);
      }),
    camera
  );
}

// Level and filter changes repaint asynchronously; wait before tapping the newly drawn features.
export function waitForRepaint(page) {
  return page.evaluate(
    () =>
      new Promise(resolve => {
        const {map} = window.editorDebug;
        map.once('idle', () => resolve());
        map.triggerRepaint();
      })
  );
}

// The objects of a file as the app gets them. The file crosses as one text and is read here.
export async function bundledFeatures(page, filename) {
  const text = await page.evaluate(async filename => {
    const url = new URL(`data/editor-bundle/${filename}`, location.href);
    const response = await fetch(url);
    if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
    return response.text();
  }, filename);
  return JSON.parse(text).features;
}
