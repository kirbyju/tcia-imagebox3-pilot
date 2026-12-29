export function previewType(key) {
  if (/\.mhd$/i.test(key) || /\.(nii|nrrd)(\.gz)?$/i.test(key)) return 'volume';
  if (/\.svs$/i.test(key)) return 'svs';
  if (/\.ndpi$/i.test(key)) return 'ndpi';
  if (/\.tiff?$/i.test(key)) return 'tiff';
  return null;
}

export function isPublicKey(key) {
  return /^data\/[^/]+\/.+/.test(key ?? '') &&
    key.split('/').every(part => part && part !== '.' && part !== '..' && !/[\\\x00-\x1f]/.test(part));
}
