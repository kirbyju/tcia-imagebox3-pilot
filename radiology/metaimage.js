const scalarTypes = {
  MET_CHAR: [Int8Array, 'getInt8', '|i1'],
  MET_UCHAR: [Uint8Array, 'getUint8', '|u1'],
  MET_SHORT: [Int16Array, 'getInt16', '<i2'],
  MET_USHORT: [Uint16Array, 'getUint16', '<u2'],
  MET_INT: [Int32Array, 'getInt32', '<i4'],
  MET_UINT: [Uint32Array, 'getUint32', '<u4'],
  MET_FLOAT: [Float32Array, 'getFloat32', '<f4'],
  MET_DOUBLE: [Float64Array, 'getFloat64', '<f8'],
};

function numbers(value, length, field) {
  const result = value?.trim().split(/\s+/).map(Number);
  if (!result || result.length !== length || !result.every(Number.isFinite)) {
    throw new Error('Invalid MetaImage ' + field + '.');
  }
  return result;
}

function boolean(value, field) {
  const normalized = value?.toLowerCase();
  if (normalized === 'true') return true;
  if (normalized === 'false' || normalized === undefined) return false;
  throw new Error('Invalid MetaImage ' + field + '.');
}

export function parseMetaImageHeader(text, inline = false) {
  const fields = new Map();
  for (const line of text.split(/\r?\n/)) {
    const entry = /^\s*([a-z][a-z\d]*)\s*=\s*(.*?)\s*$/i.exec(line);
    if (!entry) continue;
    fields.set(entry[1].toLowerCase(), entry[2]);
  }
  const get = field => fields.get(field.toLowerCase());
  if (get('ObjectType')?.toLowerCase() !== 'image' || Number(get('NDims')) !== 3 ||
      Number(get('ElementNumberOfChannels') ?? 1) !== 1 || !boolean(get('BinaryData'), 'BinaryData')) {
    throw new Error('MetaImage preview requires a 3D scalar binary image.');
  }
  const file = get('ElementDataFile')?.replace(/^"(.*)"$/, '$1');
  if (inline && file?.toLowerCase() !== 'local') {
    throw new Error('MHA preview requires embedded MetaImage data.');
  }
  if (!inline && (!file || !/^([^/\\\x00-\x1f]+)\.(zraw|raw)$/i.test(file))) {
    throw new Error('MetaImage requires a .zraw or .raw companion in the same folder.');
  }
  const type = scalarTypes[get('ElementType')];
  if (!type || !Array.isArray(type)) throw new Error('Unsupported MetaImage scalar type.');
  const dims = numbers(get('DimSize'), 3, 'DimSize');
  const expectedBytes = dims[0] * dims[1] * dims[2] * type[0].BYTES_PER_ELEMENT;
  if (!dims.every(n => Number.isSafeInteger(n) && n > 0) || !Number.isSafeInteger(expectedBytes)) {
    throw new Error('Invalid MetaImage dimensions.');
  }

  const compressed = boolean(get('CompressedData'), 'CompressedData');
  const compressedSize = get('CompressedDataSize') === undefined
    ? undefined : Number(get('CompressedDataSize'));
  if (compressed && compressedSize !== undefined &&
      (!Number.isSafeInteger(compressedSize) || compressedSize <= 0)) {
    throw new Error('Invalid MetaImage compressed data size.');
  }
  const headerSize = Number(get('HeaderSize') ?? 0);
  if (!Number.isSafeInteger(headerSize) || headerSize < -1 ||
      (headerSize === -1 && compressed && compressedSize === undefined)) {
    throw new Error('Unsupported MetaImage companion offset.');
  }
  const bigEndian = boolean(get('BinaryDataByteOrderMSB') ?? get('ElementByteOrderMSB'), 'byte order');
  const direction = numbers(get('TransformMatrix') ?? '1 0 0 0 1 0 0 0 1', 9, 'TransformMatrix');
  const spacing = numbers(get('ElementSpacing') ?? get('ElementSize') ?? '1 1 1', 3, 'ElementSpacing');
  if (spacing.some(value => value <= 0)) throw new Error('Invalid MetaImage spacing.');
  const origin = numbers(get('Offset') ?? get('Position') ?? get('Origin') ?? '0 0 0', 3, 'origin');

  // MetaIO writes one direction vector per voxel axis in LPS coordinates.
  // SlicerLive expects a row-major voxel-to-world transform in RAS.
  const ijkToRAS = [];
  for (let row = 0; row < 3; row++) {
    const sign = row < 2 ? -1 : 1;
    for (let axis = 0; axis < 3; axis++) {
      ijkToRAS.push(sign * direction[axis * 3 + row] * spacing[axis]);
    }
    ijkToRAS.push(sign * origin[row]);
  }
  ijkToRAS.push(0, 0, 0, 1);
  return { file, type, dims, expectedBytes, compressed, compressedSize, headerSize, bigEndian, ijkToRAS };
}

async function inflateVolume(bytes, expectedBytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'));
  const reader = stream.getReader();
  const result = new Uint8Array(expectedBytes);
  let offset = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (offset + value.length > expectedBytes) {
        await reader.cancel();
        throw new Error('MetaImage decompressed data exceeds the declared volume size.');
      }
      result.set(value, offset);
      offset += value.length;
    }
  } finally {
    reader.releaseLock();
  }
  if (offset !== expectedBytes) throw new Error('MetaImage decompressed size does not match the volume.');
  return result;
}

export async function decodeMetaImage(header, input) {
  const { type, dims, ijkToRAS, expectedBytes, compressed, compressedSize, headerSize, bigEndian } = header;
  const storedBytes = compressed ? compressedSize : expectedBytes;
  const offset = headerSize === -1 ? input.byteLength - storedBytes : headerSize;
  if (offset < 0 || offset >= input.byteLength ||
      (storedBytes !== undefined && input.byteLength - offset !== storedBytes)) {
    throw new Error('MetaImage companion size does not match the header.');
  }
  const stored = input.subarray(offset);
  const bytes = compressed ? await inflateVolume(stored, expectedBytes) : stored;
  const [ArrayType, getter, dtype] = type;
  const step = ArrayType.BYTES_PER_ELEMENT;
  const values = new ArrayType(expectedBytes / step);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let index = 0; index < values.length; index++) {
    values[index] = view[getter](index * step, !bigEndian);
  }
  return { dims, ijkToRAS, data: values, dtype };
}

export async function readDetachedMetaImage(text, headerUrl) {
  const header = parseMetaImageHeader(text);
  const sibling = new URL('./' + encodeURIComponent(header.file), headerUrl);
  const response = await fetch(sibling, { redirect: 'error' });
  if (!response.ok) throw new Error(header.file + ' returned HTTP ' + response.status + '.');
  return decodeMetaImage(header, new Uint8Array(await response.arrayBuffer()));
}

export async function readInlineMetaImage(input) {
  // The LOCAL line ends the textual header. Latin-1 preserves the byte offsets.
  const head = new TextDecoder('latin1').decode(input.subarray(0, 64 * 1024));
  const line = /^[ \t]*ElementDataFile[ \t]*=[ \t]*LOCAL[ \t]*\r?\n/im.exec(head);
  if (!line) throw new Error('MHA file has no embedded MetaImage data.');
  const dataOffset = line.index + line[0].length;
  const header = parseMetaImageHeader(head.slice(0, dataOffset), true);
  return decodeMetaImage(header, input.subarray(dataOffset));
}
