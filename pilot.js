const tileModule = 'https://cdn.jsdelivr.net/gh/prafulb/WSITileSource@f405f85764236e0211e10f670eb76db7c28df2db/wsiTileSource.js';
const navigatorAssets = 'https://cdn.jsdelivr.net/npm/openseadragon@4.1.1/build/openseadragon/images/';
const bucket = 'https://s3.us-west-2.amazonaws.com/tcia-public';
const defaultPrefix = 'data/cmb-brca-da-path/';
const studyPrefix = 'data/bcbm-radiogenomics-da-rad/BCBM-RadioGenomics-0-0/';
const studyUrl = 'https://kirbyju.github.io/tcia-nifti-viewer-pilot/?study=BCBM-RadioGenomics-0-0';
const bratsPrefix = 'data/brats-africa-da-rad1/Glioma/BraTS-SSA-00002-000/';
const bratsImage = bratsPrefix + 'BraTS-SSA-00002-000-t1c.nii.gz';
const bratsMask = bratsPrefix + 'BraTS-SSA-00002-000-seg.nii.gz';
const bratsStudyUrl = 'https://kirbyju.github.io/tcia-nifti-viewer-pilot/?study=BraTS-SSA-00002-000';
const volumeRoute = key => key === bratsImage || key === bratsMask
  ? bratsStudyUrl
  : key.startsWith(studyPrefix) ? studyUrl : null;
const el = id => document.getElementById(id);
const collection = el('collection');
const files = el('files');
const status = el('status');
const manifestLink = document.querySelector('.download');
const defaultManifest = manifestLink.href;
let metadata = {};
let defaultKey;
let viewer;
let pendingPreview;
let closeSlide;
let renderVersion = 0;
let inventoryVersion = 0;
let pageTokens = [null];
let nextToken;
let entries = new Map();
let manifestUrl;
let selectedKey;
let selectedBytes;

const pathUrl = key => bucket + '/' + key.split('/').map(encodeURIComponent).join('/');
const folderOf = key => key.split('/').slice(0, 2).join('/') + '/';
const labelFor = prefix => metadata[prefix]?.title ?? prefix.split('/')[1];
const decodeKey = value => decodeURIComponent(value.replace(/\+/g, ' '));

async function listS3(params) {
  const query = new URLSearchParams({ 'list-type': '2', 'encoding-type': 'url', ...params });
  const response = await fetch(bucket + '?' + query);
  if (!response.ok) throw new Error('S3 inventory returned HTTP ' + response.status);
  const xml = new DOMParser().parseFromString(await response.text(), 'application/xml');
  if (xml.documentElement.localName !== 'ListBucketResult') throw new Error('Invalid S3 listing');
  return xml;
}

function updateLinks(key, bytes) {
  selectedBytes = bytes;
  const prefix = folderOf(key);
  const info = metadata[prefix];
  const citation = el('citation');
  citation.hidden = !info?.url;
  el('citation-separator').hidden = !info?.url;
  if (info?.url) {
    citation.href = info.url;
    citation.textContent = info.title;
  }
  el('cmb-credit').hidden = !/^data\/cmb-/.test(prefix);
  el('source-file').href = pathUrl(key);
  el('source-file').hidden = false;
  const route = volumeRoute(key);
  if (route) el('volume-link').href = route;
  el('volume-link').hidden = !route;
  if (manifestUrl) URL.revokeObjectURL(manifestUrl);
  manifestLink.hidden = key !== defaultKey && !Number.isSafeInteger(bytes);
  if (key === defaultKey) {
    manifestLink.href = defaultManifest;
    manifestLink.download = 'cmb-brca-tdr.csv';
  } else if (Number.isSafeInteger(bytes)) {
    const quote = value => '"' + String(value).replace(/"/g, '""') + '"';
    const header = ['contentUrl', 'sizeBytes', 'fileName', 'collection'];
    const row = [pathUrl(key), bytes, key.split('/').at(-1), info?.title ?? ''];
    if (info?.downloadId) {
      header.push('downloadID');
      row.push(info.downloadId);
    }
    const csv = header.join(',') + '\r\n' + row.map(quote).join(',') + '\r\n';
    manifestUrl = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    manifestLink.href = manifestUrl;
    manifestLink.download = 'tcia-file-tdr.csv';
  }
}

async function openFile(key, bytes, share = false) {
  if (key === bratsImage) {
    if (share) location.assign(bratsStudyUrl);
    else location.replace(bratsStudyUrl);
    return;
  }
  selectedKey = key;
  const version = ++renderVersion;
  pendingPreview?.abort();
  const controller = new AbortController();
  pendingPreview = controller;
  viewer?.destroy();
  viewer = undefined;
  closeSlide?.();
  closeSlide = undefined;
  el('slide-name').textContent = key.split('/').at(-1);
  if (share) {
    const url = new URL(location.href);
    url.searchParams.set('file', key);
    history.replaceState(null, '', url);
  }
  updateLinks(key, bytes);
  status.hidden = false;
  const extension = key.split('.').at(-1).toLowerCase();
  const attribution = el('reader-credit');
  attribution.hidden = !['svs', 'ndpi', 'tiff', 'tif'].includes(extension);
  if (attribution.hidden) {
    status.textContent = volumeRoute(key)
      ? 'Use Open MRI and masks in SlicerLive to view this study.'
      : 'Preview is available for SVS, NDPI, tiled TIFF, and linked SlicerLive studies. Use Open S3 file to access this object.';
    return;
  }
  const [name, creditUrl] = {
    svs: ['ImageBox3', 'https://episphere.github.io/imagebox3/'],
    ndpi: ['OpenSlide.js', 'https://github.com/computationalpathologygroup/openslide-js'],
    tiff: ['GeoTIFF.js', 'https://geotiffjs.github.io/geotiff.js/'],
    tif: ['GeoTIFF.js', 'https://geotiffjs.github.io/geotiff.js/'],
  }[extension];
  attribution.href = creditUrl;
  attribution.textContent = name;
  status.textContent = 'Opening slide from TCIA S3…';
  try {
    const url = pathUrl(key);
    let preview;
    if (extension === 'svs') {
      const { createTileSource } = await import(tileModule);
      preview = { source: await createTileSource(url, 4, { tileSize: 256 }) };
    } else {
      const { openNdpi, openTiff } = await import('./pathology-tiles.js');
      if (controller.signal.aborted) return;
      preview = extension === 'ndpi'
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
      showNavigator: true, navigatorPosition: 'BOTTOM_RIGHT',
      gestureSettingsMouse: { clickToZoom: false, dblClickToZoom: true },
    });
    viewer.addOnceHandler('tile-drawn', () => { status.hidden = true; });
    viewer.addHandler('open-failed', () => { status.textContent = 'The viewer could not open this slide.'; });
    viewer.addHandler('tile-load-failed', event => {
      if (!status.hidden && version === renderVersion) {
        status.textContent = 'The viewer could not load a slide tile.';
      }
      console.error(event.message);
    });
    viewer.open(preview.source);
  } catch (error) {
    if (version === renderVersion) {
      status.textContent = 'The viewer could not open this slide. ' + error.message;
      console.error(error);
    }
  }
}

async function loadFiles() {
  const version = ++inventoryVersion;
  const prefix = collection.value;
  const token = pageTokens.at(-1);
  const message = el('inventory-status');
  files.disabled = el('previous').disabled = el('next').disabled = true;
  message.textContent = 'Loading files…';
  try {
    const params = { prefix, 'max-keys': '200' };
    if (token) params['continuation-token'] = token;
    const xml = await listS3(params);
    if (version !== inventoryVersion) return;
    entries = new Map(Array.from(xml.querySelectorAll('Contents'), object => [
      decodeKey(object.querySelector('Key').textContent), Number(object.querySelector('Size').textContent),
    ]).filter(([key, size]) => !key.endsWith('/') || size > 0));
    files.replaceChildren(new Option('Select a file', ''));
    for (const key of entries.keys()) files.add(new Option(key.slice(prefix.length), key));
    if (entries.has(selectedKey)) {
      files.value = selectedKey;
      updateLinks(selectedKey, entries.get(selectedKey));
    } else if (selectedKey && folderOf(selectedKey) === prefix) {
      files.add(new Option(selectedKey.slice(prefix.length), selectedKey), 1);
      files.value = selectedKey;
    }
    nextToken = xml.querySelector('NextContinuationToken')?.textContent;
    files.disabled = !entries.size;
    el('previous').disabled = pageTokens.length === 1;
    el('next').disabled = !nextToken;
    message.textContent = 'Page ' + pageTokens.length + ' · ' + entries.size + ' files';
  } catch (error) {
    if (version !== inventoryVersion) return;
    message.textContent = 'Could not list this folder. Select it again or reload the page.';
    el('previous').disabled = pageTokens.length === 1;
    console.error(error);
  }
}

async function main() {
  const manifest = await fetch(defaultManifest);
  if (!manifest.ok) throw new Error('Could not load the pilot manifest');
  const [, row] = (await manifest.text()).trim().split(/\r?\n/);
  const [url, bytes] = row.split(',');
  defaultKey = decodeURIComponent(new URL(url).pathname.slice('/tcia-public/'.length));
  const requested = new URLSearchParams(location.search).get('file');
  const valid = requested && /^data\/[^/]+\/.+/.test(requested) &&
    requested.split('/').every(part => part !== '.' && part !== '..');
  const key = valid ? requested : defaultKey;
  if (key === bratsImage) return openFile(key);
  void openFile(key, key === defaultKey ? Number(bytes) : undefined);
  if (key !== defaultKey) {
    fetch(pathUrl(key), { method: 'HEAD' }).then(response => {
      const length = response.headers.get('Content-Length');
      if (response.ok && length !== null && key === selectedKey) updateLinks(key, Number(length));
    }).catch(console.error);
  }
  try {
    const [mapping, listing] = await Promise.all([
      fetch('./collections.json').then(response => response.json()).catch(() => ({})),
      listS3({ prefix: 'data/', delimiter: '/' }),
    ]);
    metadata = mapping;
    const prefixes = Array.from(listing.querySelectorAll('CommonPrefixes > Prefix'), node => decodeKey(node.textContent));
    for (const prefix of prefixes.sort((a, b) => labelFor(a).localeCompare(labelFor(b)))) {
      collection.add(new Option(labelFor(prefix), prefix));
    }
    collection.value = prefixes.includes(folderOf(key)) ? folderOf(key) : defaultPrefix;
    updateLinks(selectedKey, selectedBytes);
    void loadFiles();
  } catch (error) {
    el('inventory-status').textContent = 'Could not load the S3 inventory. Reload the page to retry.';
    console.error(error);
  }
}

collection.addEventListener('change', () => { pageTokens = [null]; void loadFiles(); });
files.addEventListener('change', () => {
  if (files.value && files.value !== selectedKey) void openFile(files.value, entries.get(files.value), true);
});
el('previous').addEventListener('click', () => { pageTokens.pop(); void loadFiles(); });
el('next').addEventListener('click', () => { pageTokens.push(nextToken); void loadFiles(); });
main().catch(error => { status.textContent = error.message; });
