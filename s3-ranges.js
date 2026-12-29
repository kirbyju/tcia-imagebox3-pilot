// S3 permits range requests but does not expose Content-Range to this origin.
// Use the object's HEAD size and the actual response length in that case.
export function s3RangeReader(url, fetchObject = fetch) {
  const size = fetchObject(url, { method: 'HEAD' }).then(response => {
    const bytes = Number(response.headers.get('Content-Length'));
    if (!response.ok || !Number.isSafeInteger(bytes) || bytes <= 0) {
      throw new Error('Could not determine the S3 file size.');
    }
    return bytes;
  });

  return async (headers, signal) => {
    const range = new Headers(headers).get('Range');
    const match = /^bytes=(\d+)-(\d+)$/.exec(range);
    if (!match) throw new Error('Expected a single S3 byte range.');
    const start = Number(match[1]);
    const bytes = await size;
    const end = Math.min(Number(match[2]), bytes - 1);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end) {
      throw new Error('S3 byte range is outside the file.');
    }
    const response = await fetchObject(url, { headers: { Range: `bytes=${start}-${end}` }, signal });
    const contentRange = `bytes ${start}-${end}/${bytes}`;
    const actualRange = response.headers.get('Content-Range');
    if (response.status !== 206 ||
        Number(response.headers.get('Content-Length')) !== end - start + 1 ||
        (actualRange && actualRange !== contentRange)) {
      await response.body?.cancel();
      throw new Error('S3 did not return the requested byte range.');
    }
    return { response, contentRange };
  };
}
