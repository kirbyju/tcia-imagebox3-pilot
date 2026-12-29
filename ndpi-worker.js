import { s3RangeReader } from './s3-ranges.js';
import './vendor/openslide/worker.js';

// Enforce range-only reads and provide the full size to the OpenSlide I/O worker.
const fetchAsset = self.fetch.bind(self);
const readers = new Map();
self.fetch = async (input, options) => {
  if (typeof input !== 'string' ||
      !input.startsWith('https://s3.us-west-2.amazonaws.com/tcia-public/') ||
      !new Headers(options?.headers).has('Range')) {
    return fetchAsset(input, options);
  }
  if (!readers.has(input)) readers.set(input, s3RangeReader(input, fetchAsset));
  const { response, contentRange } = await readers.get(input)(options.headers, options.signal);
  const headers = new Headers(response.headers);
  headers.set('Content-Range', contentRange);
  return new Response(response.body, { status: response.status, headers });
};
