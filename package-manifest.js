const columns = [
  'contentUrl', 'objectUri', 'fileName', 'relativePath', 'sizeBytes', 'collection',
  'DatasetDOI', 'DataDescriptionURI', 'WordPressDownloadID', 'LicenseName', 'LicenseURI',
];
const quote = value => '"' + String(value ?? '').replaceAll('"', '""') + '"';

export async function pathologyPackageCsv(prefix, spec, files, pathUrl) {
  const excluded = new Set(spec.s3OnlyPaths ?? []);
  const paths = [...files.keys()]
    .map(key => key.slice(prefix.length))
    .filter(path => !excluded.has(path))
    .sort();
  const encoded = new TextEncoder().encode(JSON.stringify(paths));
  const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', encoded))]
    .map(value => value.toString(16).padStart(2, '0')).join('');
  if (paths.length !== spec.fileCount || digest !== spec.pathDigest) {
    throw new Error('S3 files differ from the verified package inventory.');
  }
  for (const [path, size] of spec.knownSizes ?? []) {
    if (files.get(prefix + path) !== size) {
      throw new Error('An S3 file size differs from the verified package inventory.');
    }
  }
  const rows = paths.map(path => {
    const key = prefix + path;
    return [
      pathUrl(key), 's3://tcia-public/' + key, path.split('/').at(-1), path, files.get(key),
      spec.shortTitle, spec.doi, spec.datasetUrl, spec.downloadId, spec.licenseName, spec.licenseUrl,
    ].map(quote).join(',');
  });
  return columns.join(',') + '\r\n' + rows.join('\r\n') + '\r\n';
}
