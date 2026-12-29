export function previewType(key) {
  if (/\.mh[ad]$/i.test(key) || /\.(nii|nrrd)(\.gz)?$/i.test(key)) return 'volume';
  if (/\.svs$/i.test(key)) return 'svs';
  if (/\.ndpi$/i.test(key)) return 'ndpi';
  if (/\.tiff?$/i.test(key)) return 'tiff';
  if (/\.(jpe?g|bmp)$/i.test(key)) return 'raster';
  return null;
}

export function isPublicKey(key) {
  return /^data\/[^/]+\/.+/.test(key ?? '') &&
    key.split('/').every(part => part && part !== '.' && part !== '..' && !/[\\\x00-\x1f]/.test(part));
}
