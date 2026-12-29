import { s3RangeReader } from './s3-ranges.js';

const tileSize = 256;
const tiffModule = 'https://cdn.jsdelivr.net/npm/geotiff@2.1.3/+esm';

function canvas(width, height) {
  const tile = document.createElement('canvas');
  tile.width = width;
  tile.height = height;
  return tile.getContext('2d');
}

function tileSource(url, dimensions, readTile) {
  return new window.OpenSeadragon.TileSource({
    ...dimensions,
    tileSize,
    tileOverlap: 0,
    getTileUrl: (level, x, y) => `${url}#${level}/${x}/${y}`,
    downloadTileStart(job) {
      const controller = new AbortController();
      job.userData.controller = controller;
      const [level, x, y] = job.src.split('#').at(-1).split('/').map(Number);
      Promise.resolve().then(() => readTile(level, x, y, controller.signal)).then(tile => {
        if (!controller.signal.aborted) job.finish(tile);
      }).catch(error => {
        if (!controller.signal.aborted) job.finish(null, null, error.message);
      });
    },
    downloadTileAbort(job) {
      job.userData.controller?.abort();
    },
  });
}

async function isolatePage(signal) {
  if (window.crossOriginIsolated) return true;
  const marker = 'pathology-ndpi-isolation:' + location.pathname;
  if (!navigator.serviceWorker || sessionStorage.getItem(marker)) {
    sessionStorage.removeItem(marker);
    throw new Error('NDPI decoding requires an isolated browser tab.');
  }
  sessionStorage.setItem(marker, 'pending');
  const controlled = new Promise(resolve => {
    navigator.serviceWorker.addEventListener('controllerchange', resolve, { once: true });
  });
  try {
    await navigator.serviceWorker.register(new URL('./isolation-worker.js', import.meta.url));
    if (!navigator.serviceWorker.controller) {
      const timeout = AbortSignal.timeout(8000);
      await Promise.race([controlled, new Promise((_, reject) => {
        timeout.addEventListener('abort', () => reject(timeout.reason), { once: true });
      })]);
    }
    signal.throwIfAborted();
    location.reload();
    return false;
  } catch (error) {
    sessionStorage.removeItem(marker);
    throw error;
  }
}

export async function openNdpi(url, signal) {
  if (!await isolatePage(signal)) return null;
  sessionStorage.removeItem('pathology-ndpi-isolation:' + location.pathname);
  const { OpenSlide, DeepZoomGenerator } = await import('./vendor/openslide/index.js');
  const reader = await OpenSlide.initialize({
    workerCount: 1,
    workerFactory: () => new Worker(new URL('./ndpi-worker.js', import.meta.url), { type: 'module' }),
    io: { blockSize: 256 * 1024, readAhead: 0, brokerCacheBytes: 64 * 1024 * 1024 },
  });
  try {
    signal.throwIfAborted();
    const slide = await reader.open(url);
    const deepZoom = new DeepZoomGenerator(slide, { tileSize, overlap: 0 });
    const source = tileSource(url, deepZoom.getDziInfo(), async (level, x, y, signal) => {
      const image = await deepZoom.getTile(level, x, y, { signal });
      const context = canvas(image.width, image.height);
      context.putImageData(image, 0, 0);
      return context.canvas;
    });
    return { source, close: () => reader.terminate() };
  } catch (error) {
    reader.terminate();
    throw error;
  }
}

function tiffLevels(images) {
  const full = images[0];
  if (!full.isTiled) return [full];
  const width = full.getWidth();
  const height = full.getHeight();
  const ratio = width / height;
  return images.filter(image => image.isTiled &&
    image.getSamplesPerPixel() === full.getSamplesPerPixel() &&
    image.getWidth() <= width && image.getHeight() <= height &&
    Math.abs(image.getWidth() / image.getHeight() / ratio - 1) < 0.01
  ).sort((a, b) => b.getWidth() - a.getWidth());
}

async function grayscaleWindow(image, signal) {
  const width = image.getWidth();
  const height = image.getHeight();
  const window = width * height <= 4_000_000 ? [0, 0, width, height] : [
    Math.max(0, Math.floor(width / 2) - 128), Math.max(0, Math.floor(height / 2) - 128),
    Math.min(width, Math.floor(width / 2) + 128), Math.min(height, Math.floor(height / 2) + 128),
  ];
  const stride = Math.max(1, Math.ceil(Math.max(window[2] - window[0], window[3] - window[1]) / 256));
  const values = await image.readRasters({
    window, samples: [0], interleave: true, signal,
    width: Math.ceil((window[2] - window[0]) / stride),
    height: Math.ceil((window[3] - window[1]) / stride),
  });
  const sorted = Array.from(values).filter(Number.isFinite).sort((a, b) => a - b);
  const low = sorted[Math.floor(sorted.length * 0.01)] ?? 0;
  const high = sorted[Math.floor(sorted.length * 0.998)] ?? 255;
  return [low, Math.max(low + 1, high || 255)];
}

export async function openTiff(url, signal) {
  const { fromCustomClient } = await import(tiffModule);
  const readRange = s3RangeReader(url);
  const tiff = await fromCustomClient({
    async request({ headers, signal: requestSignal }) {
      const { response, contentRange } = await readRange(headers, requestSignal);
      return {
        ok: response.ok,
        status: response.status,
        getHeader: name => name.toLowerCase() === 'content-range'
          ? contentRange : response.headers.get(name),
        getData: () => response.arrayBuffer(),
      };
    },
  }, { blockSize: 65536, cacheSize: 1024 }, signal);
  const first = await tiff.getImage();
  const images = [first];
  if (first.isTiled) {
    const count = await tiff.getImageCount();
    for (let index = 1; index < count; index++) images.push(await tiff.getImage(index));
  }
  const levels = tiffLevels(images);
  const full = levels[0];
  const width = full.getWidth();
  const height = full.getHeight();
  const maxLevel = Math.ceil(Math.log2(Math.max(width, height)));
  const photometric = full.getFileDirectory().PhotometricInterpretation;
  const grayscale = full.getSamplesPerPixel() === 1 && [0, 1].includes(photometric);
  const [black, white] = !grayscale || full.getBitsPerSample() <= 8
    ? [0, (2 ** Math.min(8, full.getBitsPerSample())) - 1]
    : await grayscaleWindow(levels.at(-1), signal);

  const source = tileSource(url, { width, height, maxLevel }, async (level, x, y, tileSignal) => {
    const scale = 2 ** (level - maxLevel);
    const image = levels.findLast(candidate => candidate.getWidth() >= width * scale) ?? full;
    const targetWidth = Math.min(tileSize, Math.ceil(width * scale) - x * tileSize);
    const targetHeight = Math.min(tileSize, Math.ceil(height * scale) - y * tileSize);
    const stepX = image.getWidth() / width / scale;
    const stepY = image.getHeight() / height / scale;
    const left = x * tileSize * stepX;
    const top = y * tileSize * stepY;
    const window = [Math.floor(left), Math.floor(top),
      Math.min(image.getWidth(), Math.ceil(left + targetWidth * stepX)),
      Math.min(image.getHeight(), Math.ceil(top + targetHeight * stepY))];
    const options = { window, width: targetWidth, height: targetHeight, signal: tileSignal, interleave: true };
    const pixels = grayscale
      ? await image.readRasters({ ...options, samples: [0] })
      : await image.readRGB(options);
    const context = canvas(targetWidth, targetHeight);
    const output = context.createImageData(targetWidth, targetHeight);
    for (let i = 0; i < targetWidth * targetHeight; i++) {
      const out = i * 4;
      if (grayscale) {
        const intensity = (pixels[i] - black) * 255 / (white - black);
        output.data[out] = output.data[out + 1] = output.data[out + 2] =
          photometric === 0 ? 255 - intensity : intensity;
      } else {
        output.data[out] = pixels[i * 3];
        output.data[out + 1] = pixels[i * 3 + 1];
        output.data[out + 2] = pixels[i * 3 + 2];
      }
      output.data[out + 3] = 255;
    }
    context.putImageData(output, 0, 0);
    return context.canvas;
  });
  return { source, ...(full.isTiled ? {} : { maxZoomPixelRatio: 16 }) };
}
