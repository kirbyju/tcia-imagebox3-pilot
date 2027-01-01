import { isPublicKey, previewType } from './file-types.js';
import { packageCsv } from './package-manifest.js?v=radiology-packages';

const tileModule = 'https://cdn.jsdelivr.net/gh/prafulb/WSITileSource@f405f85764236e0211e10f670eb76db7c28df2db/wsiTileSource.js';
const navigatorAssets = 'https://cdn.jsdelivr.net/npm/openseadragon@4.1.1/build/openseadragon/images/';
const bucket = 'https://s3.us-west-2.amazonaws.com/tcia-public';
const defaultPrefix = 'data/cmb-brca-da-path/';
const el = id => document.getElementById(id);
const collection = el('collection');
const fileList = el('file-list');
const search = el('file-search');
const more = el('more-files');
const packageButton = el('package-manifest');
const packageStatus = el('package-status');
const status = el('status');
const defaultKey = defaultPrefix + 'MSB-00101-03-01.svs';
const rowsPerStep = 40;
const folderProbeLimit = 8;
let metadata = {};
let packageSpecs = {};
let viewer;
let volumeFrame;
let pendingPreview;
let closeSlide;
let renderVersion = 0;
let inventory;
let searchTimer;
let selectedKey;

const pathUrl = key => bucket + '/' + key.split('/').map(encodeURIComponent).join('/');
const folderOf = key => key.split('/').slice(0, 2).join('/') + '/';
const labelFor = prefix => metadata[prefix]?.folderLabel ?? metadata[prefix]?.title ?? packageSpecs[prefix]?.shortTitle ?? prefix.split('/')[1];
const decodeKey = value => decodeURIComponent(value.replace(/\+/g, ' '));

async function listS3(params, signal) {
  const query = new URLSearchParams({ 'list-type': '2', 'encoding-type': 'url', ...params });
  const response = await fetch(bucket + '?' + query, { signal });
  if (!response.ok) throw new Error('S3 inventory returned HTTP ' + response.status);
  const xml = new DOMParser().parseFromString(await response.text(), 'application/xml');
  if (xml.documentElement.localName !== 'ListBucketResult' || xml.querySelector('Name')?.textContent !== 'tcia-public') throw new Error('Invalid S3 listing');
  return xml;
}

function updateLinks(key) {
  const prefix = folderOf(key);
  const info = metadata[prefix];
  const citation = el('citation');
  citation.hidden = !info?.url;
  el('citation-separator').hidden = !info?.url || !previewType(key);
  if (info?.url) {
    citation.href = info.url;
    citation.textContent = info.title;
  }
  el('cmb-credit').hidden = !/^data\/cmb-/.test(prefix);
  el('source-file').href = pathUrl(key);
  el('source-file').hidden = false;

}

async function openFile(key, share = false) {
  selectedKey = key;
  const version = ++renderVersion;
  pendingPreview?.abort();
  const controller = new AbortController();
  pendingPreview = controller;
  viewer?.destroy();
  viewer = undefined;
  volumeFrame?.remove();
  volumeFrame = undefined;
  closeSlide?.();
  closeSlide = undefined;
  el('slide-name').textContent = key.split('/').at(-1);
  if (share) {
    const url = new URL(location.href);
    url.searchParams.set('file', key);
    history.replaceState(null, '', url);
  }
  updateLinks(key);
  for (const link of fileList.querySelectorAll('a')) {
    if (link.dataset.key === key) link.setAttribute('aria-current', 'true');
    else link.removeAttribute('aria-current');
  }
  status.hidden = false;
  const type = previewType(key);
  const attribution = el('reader-credit');
  el('viewer').hidden = type === 'volume';
  el('viewer-hint').textContent = type === 'volume'
    ? 'Scroll to change slices. Drag the 3D view to rotate.'
    : 'Drag to pan. Scroll or use the viewer controls to zoom.';
  attribution.hidden = !type;
  if (!type) {
    status.textContent = 'This file is available to download from S3.';
    return;
  }
  const [name, creditUrl] = {
    svs: ['ImageBox3', 'https://episphere.github.io/imagebox3/'],
    ndpi: ['OpenSlide.js', 'https://github.com/computationalpathologygroup/openslide-js'],
    tiff: ['GeoTIFF.js', 'https://geotiffjs.github.io/geotiff.js/'],
    volume: ['SlicerLive', 'https://github.com/pieper/SlicerLive'],
    raster: ['OpenSeadragon', 'https://openseadragon.github.io/'],
  }[type];
  attribution.href = creditUrl;
  attribution.textContent = name;
  if (type === 'volume') {
    const url = new URL('./radiology/', location.href);
    url.searchParams.set('file', key);
    volumeFrame = document.createElement('iframe');
    volumeFrame.className = 'volume-viewer';
    volumeFrame.title = 'Radiology volume viewer';
    volumeFrame.src = url.href;
    el('preview').append(volumeFrame);
    status.hidden = true;
    return;
  }
  status.textContent = 'Opening image from TCIA S3…';
  try {
    const url = pathUrl(key);
    let preview;
    if (type === 'raster') {
      preview = { source: { type: 'image', url, buildPyramid: false, crossOriginPolicy: 'Anonymous' } };
    } else if (type === 'svs') {
      const { createTileSource } = await import(tileModule);
      preview = { source: await createTileSource(url, 4, { tileSize: 256 }) };
    } else {
      // Use the entry script's release version for the lazy reader as well.
      const readerUrl = new URL('./pathology-tiles.js', import.meta.url);
      readerUrl.search = new URL(import.meta.url).search;
      const { openNdpi, openTiff } = await import(readerUrl.href);
      if (controller.signal.aborted) return;
      preview = type === 'ndpi'
        ? await openNdpi(url, controller.signal) : await openTiff(url, controller.signal);
    }
    if (!preview || version !== renderVersion) {
      preview?.close?.();
      return;
    }
    closeSlide = preview.close;
    viewer = window.OpenSeadragon({
      id: 'viewer', prefixUrl: navigatorAssets, visibilityRatio: 1,
      minZoomImageRatio: 1, imageLoaderLimit: 5, immediateRender: true,
      maxZoomPixelRatio: preview.maxZoomPixelRatio ?? (type === 'raster' ? 4 : 1.1),
      showNavigator: true, navigatorPosition: 'BOTTOM_RIGHT',
      gestureSettingsMouse: { clickToZoom: false, dblClickToZoom: true },
    });
    viewer.addOnceHandler('tile-drawn', () => { status.hidden = true; });
    viewer.addHandler('open-failed', () => { status.textContent = 'The viewer could not open this image.'; });
    viewer.addHandler('tile-load-failed', event => {
      if (!status.hidden && version === renderVersion) {
        status.textContent = 'The viewer could not load a slide tile.';
      }
      console.error(event.message);
    });
    viewer.open(preview.source);
  } catch (error) {
    if (version === renderVersion) {
      status.textContent = 'The viewer could not open this image. ' + error.message;
      console.error(error);
    }
  }
}

const shareUrl = key => {
  const url = new URL(location.href);
  url.searchParams.set('file', key);
  return url;
};

function matchesFilters(key, state) {
  return previewType(key) !== null &&
    key.slice(state.prefix.length).toLowerCase().includes(search.value.trim().toLowerCase());
}

function browseKeys(state) {
  const keys = new Set(state.files.keys());
  if (!state.done) for (const key of state.discovered) keys.add(key);
  return [...keys];
}

function renderFiles(state) {
  if (inventory !== state) return;
  const filtered = browseKeys(state).filter(key => matchesFilters(key, state));
  const visible = filtered.slice(0, state.visible);
  if (selectedKey && selectedKey.startsWith(state.prefix) &&
      matchesFilters(selectedKey, state) && !visible.includes(selectedKey)) {
    visible.unshift(selectedKey);
  }
  const focusedKey = fileList.contains(document.activeElement) ? document.activeElement.dataset.key : null;
  const items = visible.map(key => {
    const item = document.createElement('li');
    const link = document.createElement('a');
    link.href = shareUrl(key);
    link.dataset.key = key;
    link.textContent = key.slice(state.prefix.length);
    if (key === selectedKey) link.setAttribute('aria-current', 'true');
    item.append(link);
    return item;
  });
  fileList.replaceChildren(...items);
  if (focusedKey) [...fileList.querySelectorAll('a')].find(link => link.dataset.key === focusedKey)?.focus({ preventScroll: true });
  more.hidden = state.done && filtered.length <= state.visible;
  more.disabled = Boolean(state.pending || state.discovering);
  const message = el('inventory-status');
  if (state.error) {
    message.textContent = 'Could not load all files. Use Load more files to retry.';
  } else if (state.searching) {
    message.textContent = `Searching the collection… ${filtered.length.toLocaleString()} matches so far`;
  } else if (state.discovering && !filtered.length) {
    message.textContent = 'Checking subfolders for viewable files…';
  } else if (state.pending && !state.files.size) {
    message.textContent = 'Loading files…';
  } else if (!filtered.length) {
    message.textContent = state.done ? 'No matching viewable files.' : 'No matching viewable files loaded yet.';
  } else {
    message.textContent = `${Math.min(filtered.length, state.visible).toLocaleString()} of ${filtered.length.toLocaleString()} ${state.done ? 'files' : 'loaded files'}`;
  }
}

function loadPage(state) {
  if (state.pending) return state.pending;
  if (state.done) return Promise.resolve();
  state.error = false;
  state.pending = (async () => {
    const params = { prefix: state.prefix, 'max-keys': '1000' };
    if (state.token) params['continuation-token'] = state.token;
    const xml = await listS3(params, state.controller.signal);
    const objects = [...xml.querySelectorAll('Contents')];
    if (Number(xml.querySelector('KeyCount')?.textContent) !== objects.length) {
      throw new Error('S3 listing page count did not match.');
    }
    const truncated = xml.querySelector('IsTruncated')?.textContent;
    const token = xml.querySelector('NextContinuationToken')?.textContent;
    if (truncated !== 'false' && (truncated !== 'true' || !token || state.tokens.has(token))) {
      throw new Error('S3 listing did not return a valid continuation token.');
    }
    const page = new Map();
    for (const object of objects) {
      const key = decodeKey(object.querySelector('Key').textContent);
      const size = Number(object.querySelector('Size')?.textContent);
      if (key.endsWith('/') && size === 0 && key.startsWith(state.prefix)) continue;
      if (!isPublicKey(key) || !key.startsWith(state.prefix) || state.files.has(key) ||
          page.has(key) || !Number.isSafeInteger(size) || size < 0) {
        throw new Error('S3 listing returned an unexpected file.');
      }
      page.set(key, size);
    }
    for (const [key, size] of page) state.files.set(key, size);
    if (token) state.tokens.add(token);
    state.token = token;
    state.done = truncated === 'false';
  })().catch(error => {
    if (!state.controller.signal.aborted) state.error = true;
    throw error;
  }).finally(() => {
    state.pending = null;
    if (!state.searching) renderFiles(state);
  });
  return state.pending;
}

async function discoverFiles(state) {
  if (inventory !== state || state.done || [...state.files.keys()].some(previewType)) return;
  state.discovering = true;
  renderFiles(state);
  const signal = state.controller.signal;
  const subfolders = async prefix => {
    const xml = await listS3({ prefix, delimiter: '/', 'max-keys': String(folderProbeLimit) }, signal);
    return [...xml.querySelectorAll('CommonPrefixes > Prefix')]
      .map(node => decodeKey(node.textContent))
      .filter(child => child !== prefix && child.startsWith(prefix));
  };
  try {
    let folders = await subfolders(state.prefix);
    for (let depth = 0; depth < 2 && folders.length && !state.done; depth++) {
      const level = folders.slice(0, folderProbeLimit);
      const probes = await Promise.allSettled(level.map(async prefix => {
        const xml = await listS3({ prefix, 'max-keys': '1000' }, signal);
        return [...xml.querySelectorAll('Contents > Key')]
          .map(node => decodeKey(node.textContent))
          .filter(key => isPublicKey(key) && key.startsWith(prefix) && previewType(key));
      }));
      for (const probe of probes) {
        if (probe.status === 'fulfilled') for (const key of probe.value) state.discovered.add(key);
      }
      if (state.discovered.size || depth === 1) break;
      const children = await Promise.allSettled(level.map(subfolders));
      folders = children.flatMap(result => result.status === 'fulfilled' ? result.value : []);
    }
  } catch {
    // The ordinary listing remains available if the shallow search fails.
  } finally {
    state.discovering = false;
    renderFiles(state);
  }
}

function resetCollection() {
  clearTimeout(searchTimer);
  inventory?.controller.abort();
  search.value = '';
  const state = {
    prefix: collection.value, files: new Map(), discovered: new Set(), controller: new AbortController(),
    tokens: new Set(), visible: rowsPerStep, done: false,
  };
  inventory = state;
  const spec = packageSpecs[state.prefix];
  const description = el('dataset-description');
  const datasetUrl = metadata[state.prefix]?.datasetUrl ?? spec?.datasetUrl;
  description.hidden = !datasetUrl;
  if (datasetUrl) description.href = datasetUrl;
  else description.removeAttribute('href');
  el('package-actions').hidden = !spec;
  packageButton.disabled = false;
  packageStatus.textContent = spec
    ? `${spec.fileCount.toLocaleString()} files in the verified package` +
      (spec.metaImagePairCount ? ` · ${spec.metaImagePairCount.toLocaleString()} MHD/ZRAW pairs` : '')
    : '';
  const first = loadPage(state);
  renderFiles(state);
  void first.then(() => discoverFiles(state)).catch(() => {});
}

async function searchCollection(state) {
  if (inventory !== state || state.searching) return;
  state.searching = true;
  renderFiles(state);
  try {
    while (inventory === state && !state.done && search.value.trim()) {
      await loadPage(state);
    }
  } catch {
    // Keep the results already loaded and expose the retry control.
  } finally {
    state.searching = false;
    renderFiles(state);
  }
}

function changeFilters() {
  if (!inventory) return;
  const state = inventory;
  state.visible = rowsPerStep;
  el('results').scrollTop = 0;
  renderFiles(state);
  clearTimeout(searchTimer);
  if (search.value.trim() && !state.done) {
    searchTimer = setTimeout(() => void searchCollection(state), 240);
  }
}

async function downloadPackage() {
  const state = inventory;
  const spec = packageSpecs[state?.prefix];
  if (!spec || packageButton.disabled) return;
  packageButton.disabled = true;
  packageStatus.textContent = 'Checking package files against the skill bundle…';
  try {
    while (!state.done) {
      await loadPage(state);
      if (inventory !== state) return;
    }
    const csv = await packageCsv(state.prefix, spec, state.files, pathUrl);
    if (inventory !== state) return;
    const download = document.createElement('a');
    download.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    download.download = state.prefix.split('/')[1] + '-tdr.csv';
    download.click();
    setTimeout(() => URL.revokeObjectURL(download.href), 30_000);
    packageStatus.textContent = `Manifest saved · ${spec.fileCount.toLocaleString()} package files`;
  } catch (error) {
    if (inventory === state) packageStatus.textContent = error.message;
  } finally {
    if (inventory === state) packageButton.disabled = false;
  }
}

async function main() {
  const requested = new URLSearchParams(location.search).get('file');
  const key = isPublicKey(requested) ? requested : defaultKey;
  void openFile(key);
  const [mapping, pathologyCatalog, radiologyCatalog, listing] = await Promise.all([
    fetch('./collections.json?v=dataset-package-titles').then(response => response.json()).catch(() => ({})),
    fetch('./pathology-packages.json').then(response => response.json()).catch(() => ({})),
    fetch('./radiology-packages.json?v=ptgbm-manifests').then(response => response.json()).catch(() => ({})),
    listS3({ prefix: 'data/', delimiter: '/' }),
  ]);
  metadata = mapping;
  packageSpecs = { ...pathologyCatalog.packages, ...radiologyCatalog.packages };
  const prefixes = [...listing.querySelectorAll('CommonPrefixes > Prefix')].map(node => decodeKey(node.textContent));
  for (const prefix of prefixes.sort((a, b) => labelFor(a).localeCompare(labelFor(b)))) {
    collection.add(new Option(labelFor(prefix), prefix));
  }
  collection.value = prefixes.includes(folderOf(key)) ? folderOf(key) : defaultPrefix;
  if (selectedKey) updateLinks(selectedKey);
  resetCollection();
}

collection.addEventListener('change', resetCollection);
search.addEventListener('input', changeFilters);
fileList.addEventListener('click', event => {
  const link = event.target.closest('a[data-key]');
  if (!link || event.button || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
  event.preventDefault();
  if (link.dataset.key !== selectedKey) void openFile(link.dataset.key, true);
});
more.addEventListener('click', async () => {
  const state = inventory;
  state.visible += rowsPerStep;
  if (search.value.trim()) {
    void searchCollection(state);
  } else {
    try {
      while (inventory === state && !state.done &&
             (state.error || browseKeys(state).filter(key => previewType(key)).length < state.visible)) {
        await loadPage(state);
      }
    } catch { /* The list displays the retry control. */ }
  }
  renderFiles(state);
});
packageButton.addEventListener('click', () => void downloadPackage());
main().catch(error => { el('inventory-status').textContent = 'Could not load the S3 collection list. ' + error.message; });
