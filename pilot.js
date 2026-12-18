const tileModule = 'https://cdn.jsdelivr.net/gh/prafulb/WSITileSource@f405f85764236e0211e10f670eb76db7c28df2db/wsiTileSource.js';
const navigatorAssets = 'https://cdn.jsdelivr.net/npm/openseadragon@4.1.1/build/openseadragon/images/';
const manifestLink = document.querySelector('.download');
const status = document.getElementById('status');

async function getSlideURL() {
  const response = await fetch(manifestLink.href);
  if (!response.ok) throw new Error('Could not read the TDR manifest');
  // This single-row manifest uses unquoted fields and has no embedded commas.
  const [header, row] = (await response.text()).trim().split(/\r?\n/);
  if (header !== 'contentUrl,sizeBytes,collection,patientId' || !row) {
    throw new Error('The pilot manifest format has changed');
  }
  const url = new URL(row.split(',')[0]);
  if (url.protocol !== 'https:') throw new Error('Expected an HTTPS slide URL');
  return url;
}

async function openSlide() {
  const [url, { createTileSource }] = await Promise.all([
    getSlideURL(),
    import(tileModule),
  ]);
  document.getElementById('slide-name').textContent = decodeURIComponent(url.pathname.split('/').pop());
  const tileSources = await createTileSource(url.href, 4, { tileSize: 256 });
  const viewer = window.OpenSeadragon({
    id: 'viewer',
    prefixUrl: navigatorAssets,
    visibilityRatio: 1,
    minZoomImageRatio: 1,
    imageLoaderLimit: 5,
    immediateRender: true,
    showNavigator: true,
    navigatorPosition: 'BOTTOM_RIGHT',
    gestureSettingsMouse: { clickToZoom: false, dblClickToZoom: true },
  });
  viewer.addOnceHandler('tile-drawn', () => { status.hidden = true; });
  viewer.addHandler('open-failed', () => {
    status.textContent = 'The viewer could not open the slide. Reload the page to retry.';
  });
  viewer.open(tileSources);
}

openSlide().catch(error => {
  console.error(error);
  status.textContent = 'The viewer could not open the slide. Reload the page to retry.';
});
