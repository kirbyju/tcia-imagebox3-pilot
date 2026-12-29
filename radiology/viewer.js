// ../../../var/folders/19/4p5m1b9j5k9f7qybvc64fbb454krph/T/tmp.kybDx5XIfL/render/demos/tcia-public-file-types.js
function previewType(key) {
  if (/\.mh[ad]$/i.test(key) || /\.(nii|nrrd)(\.gz)?$/i.test(key)) return "volume";
  if (/\.svs$/i.test(key)) return "svs";
  if (/\.ndpi$/i.test(key)) return "ndpi";
  if (/\.tiff?$/i.test(key)) return "tiff";
  if (/\.(jpe?g|bmp)$/i.test(key)) return "raster";
  return null;
}
function isPublicKey(key) {
  return /^data\/[^/]+\/.+/.test(key ?? "") && key.split("/").every((part) => part && part !== "." && part !== ".." && !/[\\\x00-\x1f]/.test(part));
}

// ../../../var/folders/19/4p5m1b9j5k9f7qybvc64fbb454krph/T/tmp.kybDx5XIfL/render/demos/tcia-public-metaimage.js
var scalarTypes = {
  MET_CHAR: [Int8Array, "getInt8", "|i1"],
  MET_UCHAR: [Uint8Array, "getUint8", "|u1"],
  MET_SHORT: [Int16Array, "getInt16", "<i2"],
  MET_USHORT: [Uint16Array, "getUint16", "<u2"],
  MET_INT: [Int32Array, "getInt32", "<i4"],
  MET_UINT: [Uint32Array, "getUint32", "<u4"],
  MET_FLOAT: [Float32Array, "getFloat32", "<f4"],
  MET_DOUBLE: [Float64Array, "getFloat64", "<f8"]
};
function numbers(value, length, field) {
  const result = value?.trim().split(/\s+/).map(Number);
  if (!result || result.length !== length || !result.every(Number.isFinite)) {
    throw new Error("Invalid MetaImage " + field + ".");
  }
  return result;
}
function boolean(value, field) {
  const normalized = value?.toLowerCase();
  if (normalized === "true") return true;
  if (normalized === "false" || normalized === void 0) return false;
  throw new Error("Invalid MetaImage " + field + ".");
}
function parseMetaImageHeader(text, inline = false) {
  const fields = /* @__PURE__ */ new Map();
  for (const line of text.split(/\r?\n/)) {
    const entry = /^\s*([a-z][a-z\d]*)\s*=\s*(.*?)\s*$/i.exec(line);
    if (!entry) continue;
    fields.set(entry[1].toLowerCase(), entry[2]);
  }
  const get = (field) => fields.get(field.toLowerCase());
  if (get("ObjectType")?.toLowerCase() !== "image" || Number(get("NDims")) !== 3 || Number(get("ElementNumberOfChannels") ?? 1) !== 1 || !boolean(get("BinaryData"), "BinaryData")) {
    throw new Error("MetaImage preview requires a 3D scalar binary image.");
  }
  const file = get("ElementDataFile")?.replace(/^"(.*)"$/, "$1");
  if (inline && file?.toLowerCase() !== "local") {
    throw new Error("MHA preview requires embedded MetaImage data.");
  }
  if (!inline && (!file || !/^([^/\\\x00-\x1f]+)\.(zraw|raw)$/i.test(file))) {
    throw new Error("MetaImage requires a .zraw or .raw companion in the same folder.");
  }
  const type = scalarTypes[get("ElementType")];
  if (!type || !Array.isArray(type)) throw new Error("Unsupported MetaImage scalar type.");
  const dims = numbers(get("DimSize"), 3, "DimSize");
  const expectedBytes = dims[0] * dims[1] * dims[2] * type[0].BYTES_PER_ELEMENT;
  if (!dims.every((n) => Number.isSafeInteger(n) && n > 0) || !Number.isSafeInteger(expectedBytes)) {
    throw new Error("Invalid MetaImage dimensions.");
  }
  const compressed = boolean(get("CompressedData"), "CompressedData");
  const compressedSize = get("CompressedDataSize") === void 0 ? void 0 : Number(get("CompressedDataSize"));
  if (compressed && compressedSize !== void 0 && (!Number.isSafeInteger(compressedSize) || compressedSize <= 0)) {
    throw new Error("Invalid MetaImage compressed data size.");
  }
  const headerSize = Number(get("HeaderSize") ?? 0);
  if (!Number.isSafeInteger(headerSize) || headerSize < -1 || headerSize === -1 && compressed && compressedSize === void 0) {
    throw new Error("Unsupported MetaImage companion offset.");
  }
  const bigEndian = boolean(get("BinaryDataByteOrderMSB") ?? get("ElementByteOrderMSB"), "byte order");
  const direction = numbers(get("TransformMatrix") ?? "1 0 0 0 1 0 0 0 1", 9, "TransformMatrix");
  const spacing = numbers(get("ElementSpacing") ?? get("ElementSize") ?? "1 1 1", 3, "ElementSpacing");
  if (spacing.some((value) => value <= 0)) throw new Error("Invalid MetaImage spacing.");
  const origin = numbers(get("Offset") ?? get("Position") ?? get("Origin") ?? "0 0 0", 3, "origin");
  const ijkToRAS = [];
  for (let row = 0; row < 3; row++) {
    const sign = row < 2 ? -1 : 1;
    for (let axis2 = 0; axis2 < 3; axis2++) {
      ijkToRAS.push(sign * direction[axis2 * 3 + row] * spacing[axis2]);
    }
    ijkToRAS.push(sign * origin[row]);
  }
  ijkToRAS.push(0, 0, 0, 1);
  return { file, type, dims, expectedBytes, compressed, compressedSize, headerSize, bigEndian, ijkToRAS };
}
async function inflateVolume(bytes, expectedBytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate"));
  const reader = stream.getReader();
  const result = new Uint8Array(expectedBytes);
  let offset = 0;
  try {
    for (; ; ) {
      const { value, done } = await reader.read();
      if (done) break;
      if (offset + value.length > expectedBytes) {
        await reader.cancel();
        throw new Error("MetaImage decompressed data exceeds the declared volume size.");
      }
      result.set(value, offset);
      offset += value.length;
    }
  } finally {
    reader.releaseLock();
  }
  if (offset !== expectedBytes) throw new Error("MetaImage decompressed size does not match the volume.");
  return result;
}
async function decodeMetaImage(header, input) {
  const { type, dims, ijkToRAS, expectedBytes, compressed, compressedSize, headerSize, bigEndian } = header;
  const storedBytes = compressed ? compressedSize : expectedBytes;
  const offset = headerSize === -1 ? input.byteLength - storedBytes : headerSize;
  if (offset < 0 || offset >= input.byteLength || storedBytes !== void 0 && input.byteLength - offset !== storedBytes) {
    throw new Error("MetaImage companion size does not match the header.");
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
async function readDetachedMetaImage(text, headerUrl) {
  const header = parseMetaImageHeader(text);
  const sibling = new URL("./" + encodeURIComponent(header.file), headerUrl);
  const response = await fetch(sibling, { redirect: "error" });
  if (!response.ok) throw new Error(header.file + " returned HTTP " + response.status + ".");
  return decodeMetaImage(header, new Uint8Array(await response.arrayBuffer()));
}
async function readInlineMetaImage(input) {
  const head = new TextDecoder("latin1").decode(input.subarray(0, 64 * 1024));
  const line = /^[ \t]*ElementDataFile[ \t]*=[ \t]*LOCAL[ \t]*\r?\n/im.exec(head);
  if (!line) throw new Error("MHA file has no embedded MetaImage data.");
  const dataOffset = line.index + line[0].length;
  const header = parseMetaImageHeader(head.slice(0, dataOffset), true);
  return decodeMetaImage(header, input.subarray(dataOffset));
}

// ../../../var/folders/19/4p5m1b9j5k9f7qybvc64fbb454krph/T/tmp.kybDx5XIfL/render/device.ts
async function initDevice() {
  const gpu = navigator.gpu;
  if (!gpu) throw new Error("WebGPU not available (need Chrome/Edge/Safari or Deno --unstable-webgpu)");
  const adapter = await gpu.requestAdapter({ powerPreference: "high-performance" });
  if (!adapter) throw new Error("no WebGPU adapter");
  const want = ["float32-filterable", "timestamp-query", "shader-f16"].filter((f) => adapter.features.has(f));
  const lim = adapter.limits;
  const requiredLimits = {};
  const raise = (k) => {
    const v = lim[k];
    if (typeof v === "number") requiredLimits[k] = v;
  };
  raise("maxBufferSize");
  raise("maxStorageBufferBindingSize");
  raise("maxTextureDimension3D");
  const device = await adapter.requestDevice({ requiredFeatures: want, requiredLimits });
  return { adapter, device, features: new Set(want) };
}

// ../../../var/folders/19/4p5m1b9j5k9f7qybvc64fbb454krph/T/tmp.kybDx5XIfL/render/mat4.ts
function identity() {
  const m = new Float32Array(16);
  m[0] = m[5] = m[10] = m[15] = 1;
  return m;
}
function multiply(a, b) {
  const o = new Float32Array(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k];
      o[c * 4 + r] = s;
    }
  }
  return o;
}
function perspectiveZO(fovy, aspect, near, far) {
  const f = 1 / Math.tan(fovy / 2);
  const m = new Float32Array(16);
  m[0] = f / aspect;
  m[5] = f;
  m[11] = -1;
  m[10] = far / (near - far);
  m[14] = far * near / (near - far);
  return m;
}
function perspectiveZOTile(fovy, viewW, viewH, x, y, w, h, near, far) {
  const t = near * Math.tan(fovy / 2), b = -t;
  const r = t * (viewW / viewH), l = -r;
  const l2 = l + (r - l) * x / viewW, r2 = l + (r - l) * (x + w) / viewW;
  const t2 = t - (t - b) * y / viewH, b2 = t - (t - b) * (y + h) / viewH;
  const m = new Float32Array(16);
  m[0] = 2 * near / (r2 - l2);
  m[5] = 2 * near / (t2 - b2);
  m[8] = (r2 + l2) / (r2 - l2);
  m[9] = (t2 + b2) / (t2 - b2);
  m[10] = far / (near - far);
  m[11] = -1;
  m[14] = far * near / (near - far);
  return m;
}
function lookAt(eye, center, up) {
  let zx = eye[0] - center[0], zy = eye[1] - center[1], zz = eye[2] - center[2];
  let zl = Math.hypot(zx, zy, zz) || 1;
  zx /= zl;
  zy /= zl;
  zz /= zl;
  let xx = up[1] * zz - up[2] * zy, xy = up[2] * zx - up[0] * zz, xz = up[0] * zy - up[1] * zx;
  let xl = Math.hypot(xx, xy, xz) || 1;
  xx /= xl;
  xy /= xl;
  xz /= xl;
  const yx = zy * xz - zz * xy, yy = zz * xx - zx * xz, yz = zx * xy - zy * xx;
  const m = new Float32Array(16);
  m[0] = xx;
  m[4] = xy;
  m[8] = xz;
  m[12] = -(xx * eye[0] + xy * eye[1] + xz * eye[2]);
  m[1] = yx;
  m[5] = yy;
  m[9] = yz;
  m[13] = -(yx * eye[0] + yy * eye[1] + yz * eye[2]);
  m[2] = zx;
  m[6] = zy;
  m[10] = zz;
  m[14] = -(zx * eye[0] + zy * eye[1] + zz * eye[2]);
  m[15] = 1;
  return m;
}
function invert(a) {
  const m = a;
  const b00 = m[0] * m[5] - m[1] * m[4], b01 = m[0] * m[6] - m[2] * m[4];
  const b02 = m[0] * m[7] - m[3] * m[4], b03 = m[1] * m[6] - m[2] * m[5];
  const b04 = m[1] * m[7] - m[3] * m[5], b05 = m[2] * m[7] - m[3] * m[6];
  const b06 = m[8] * m[13] - m[9] * m[12], b07 = m[8] * m[14] - m[10] * m[12];
  const b08 = m[8] * m[15] - m[11] * m[12], b09 = m[9] * m[14] - m[10] * m[13];
  const b10 = m[9] * m[15] - m[11] * m[13], b11 = m[10] * m[15] - m[11] * m[14];
  let det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (!det) return identity();
  det = 1 / det;
  const o = new Float32Array(16);
  o[0] = (m[5] * b11 - m[6] * b10 + m[7] * b09) * det;
  o[1] = (m[2] * b10 - m[1] * b11 - m[3] * b09) * det;
  o[2] = (m[13] * b05 - m[14] * b04 + m[15] * b03) * det;
  o[3] = (m[10] * b04 - m[9] * b05 - m[11] * b03) * det;
  o[4] = (m[6] * b08 - m[4] * b11 - m[7] * b07) * det;
  o[5] = (m[0] * b11 - m[2] * b08 + m[3] * b07) * det;
  o[6] = (m[14] * b02 - m[12] * b05 - m[15] * b01) * det;
  o[7] = (m[8] * b05 - m[10] * b02 + m[11] * b01) * det;
  o[8] = (m[4] * b10 - m[5] * b08 + m[7] * b06) * det;
  o[9] = (m[1] * b08 - m[0] * b10 - m[3] * b06) * det;
  o[10] = (m[12] * b04 - m[13] * b02 + m[15] * b00) * det;
  o[11] = (m[9] * b02 - m[8] * b04 - m[11] * b00) * det;
  o[12] = (m[5] * b07 - m[4] * b09 - m[6] * b06) * det;
  o[13] = (m[0] * b09 - m[1] * b07 + m[2] * b06) * det;
  o[14] = (m[13] * b01 - m[12] * b03 - m[14] * b00) * det;
  o[15] = (m[8] * b03 - m[9] * b01 + m[10] * b00) * det;
  return o;
}
function patientToTexture(dims, spacing, center = [0, 0, 0]) {
  const m = new Float32Array(16);
  for (let a = 0; a < 3; a++) {
    const s = 1 / (spacing[a] * dims[a]);
    m[a * 4 + a] = s;
    m[12 + a] = 0.5 - center[a] * s;
  }
  m[15] = 1;
  return m;
}
function volumeAABB(dims, spacing, center = [0, 0, 0]) {
  const ext = [dims[0] * spacing[0] / 2, dims[1] * spacing[1] / 2, dims[2] * spacing[2] / 2];
  return [
    [center[0] - ext[0], center[1] - ext[1], center[2] - ext[2]],
    [center[0] + ext[0], center[1] + ext[1], center[2] + ext[2]]
  ];
}
function transpose4(m) {
  const o = new Float32Array(16);
  for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) o[c * 4 + r] = m[r * 4 + c];
  return o;
}
function patientToTextureFromIjkToRAS(ijkToRAS, dims) {
  return invert(texToRASFromIjkToRAS(ijkToRAS, dims));
}
function texToRASFromIjkToRAS(ijkToRAS, dims) {
  const M = transpose4(ijkToRAS);
  const A = new Float32Array(16);
  for (let a = 0; a < 3; a++) {
    A[a * 4 + a] = dims[a];
    A[12 + a] = -0.5;
  }
  A[15] = 1;
  return multiply(M, A);
}
function volumeAABBFromIjkToRAS(ijkToRAS, dims) {
  const t2r = texToRASFromIjkToRAS(ijkToRAS, dims);
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let c = 0; c < 8; c++) {
    const u = c & 1, v = c >> 1 & 1, w = c >> 2 & 1;
    for (let r = 0; r < 3; r++) {
      const p = t2r[r] * u + t2r[4 + r] * v + t2r[8 + r] * w + t2r[12 + r];
      if (p < lo[r]) lo[r] = p;
      if (p > hi[r]) hi[r] = p;
    }
  }
  return [lo, hi];
}
function applyMat4(m, p) {
  const x = m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12];
  const y = m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13];
  const z = m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14];
  const w = m[3] * p[0] + m[7] * p[1] + m[11] * p[2] + m[15] || 1;
  return [x / w, y / w, z / w];
}
function applyRowMajor(m, p) {
  return [
    m[0] * p[0] + m[1] * p[1] + m[2] * p[2] + m[3],
    m[4] * p[0] + m[5] * p[1] + m[6] * p[2] + m[7],
    m[8] * p[0] + m[9] * p[1] + m[10] * p[2] + m[11]
  ];
}
function spacingFromIjkToRAS(ijkToRAS) {
  const col = (c) => Math.hypot(ijkToRAS[c], ijkToRAS[4 + c], ijkToRAS[8 + c]);
  return [col(0), col(1), col(2)];
}

// ../../../var/folders/19/4p5m1b9j5k9f7qybvc64fbb454krph/T/tmp.kybDx5XIfL/render/scene-renderer.ts
var DEFAULT_FORMAT = "rgba8unorm-srgb";
var SCENE_FLOATS = 16;
var CLIP_FLOATS = 36;
var MESH_WGSL = (
  /* wgsl */
  `
struct MU { view_proj : mat4x4<f32>, eye : vec4<f32>, color : vec4<f32> };
@group(0) @binding(0) var<uniform> mu : MU;
struct VO { @builtin(position) pos : vec4<f32>, @location(0) wp : vec3<f32> };
@vertex fn vs_mesh(@location(0) p : vec3<f32>) -> VO { var o : VO; o.pos = mu.view_proj * vec4<f32>(p, 1.0); o.wp = p; return o; }
struct FO { @location(0) col : vec4<f32>, @location(1) depth : vec4<f32> };
@fragment fn fs_mesh(i : VO) -> FO {
  let n = normalize(cross(dpdx(i.wp), dpdy(i.wp)));       // flat face normal (no normals on the wire)
  let l = normalize(mu.eye.xyz - i.wp);                   // headlight
  let lam = 0.25 + 0.75 * abs(dot(n, l));
  let a = mu.color.a;
  var o : FO;
  o.col = vec4<f32>(mu.color.rgb * lam * a, a);           // premultiplied
  o.depth = vec4<f32>(distance(mu.eye.xyz, i.wp), 0.0, 0.0, 1.0);
  return o;
}`
);
var SceneRenderer = class _SceneRenderer {
  // ── surface meshes (models): rasterised before each trace into colour+depth targets the march composites ──
  meshPipeline;
  gpuMeshes = [];
  meshTargetsBySize = /* @__PURE__ */ new Map();
  viewProj = new Float32Array(16);
  eyePos = [0, 0, 0];
  /** Replace the surface meshes (world/RAS float32 xyz + uint32 triangles, colour, opacity). */
  setMeshes(meshes) {
    for (const m of this.gpuMeshes) {
      m.vbuf.destroy();
      m.ibuf.destroy();
      m.ubuf.destroy();
    }
    this.gpuMeshes = meshes.filter((m) => m.indices.length >= 3).map((m) => {
      const vbuf = this.dev.createBuffer({ size: Math.ceil(m.positions.byteLength / 4) * 4, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
      this.dev.queue.writeBuffer(vbuf, 0, m.positions);
      const ibuf = this.dev.createBuffer({ size: Math.ceil(m.indices.byteLength / 4) * 4, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
      this.dev.queue.writeBuffer(ibuf, 0, m.indices);
      const ubuf = this.dev.createBuffer({ size: 24 * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      return { vbuf, ibuf, count: m.indices.length, ubuf, color: m.color, opacity: m.opacity };
    });
  }
  hasMeshes() {
    return this.gpuMeshes.length > 0;
  }
  ensureMeshPipeline() {
    if (this.meshPipeline) return;
    const mod = this.dev.createShaderModule({ code: MESH_WGSL });
    this.meshPipeline = this.dev.createRenderPipeline({
      layout: "auto",
      vertex: { module: mod, entryPoint: "vs_mesh", buffers: [{ arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: "float32x3" }] }] },
      fragment: { module: mod, entryPoint: "fs_mesh", targets: [{ format: "rgba16float" }, { format: "r32float" }] },
      primitive: { topology: "triangle-list", cullMode: "none" },
      depthStencil: { format: "depth24plus", depthWriteEnabled: true, depthCompare: "less" }
    });
  }
  /** Colour/depth targets (+ the group-1 bind group of the trace pipeline) for a given trace size. */
  meshTargets(w, h) {
    const key = w + "x" + h;
    let t = this.meshTargetsBySize.get(key);
    if (!t) {
      if (this.meshTargetsBySize.size > 4) {
        for (const old of this.meshTargetsBySize.values()) {
          old.col.destroy();
          old.depth.destroy();
          old.z.destroy();
        }
        this.meshTargetsBySize.clear();
      }
      t = {
        w,
        h,
        col: this.dev.createTexture({ size: [w, h], format: "rgba16float", usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING }),
        depth: this.dev.createTexture({ size: [w, h], format: "r32float", usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING }),
        z: this.dev.createTexture({ size: [w, h], format: "depth24plus", usage: GPUTextureUsage.RENDER_ATTACHMENT })
      };
      this.meshTargetsBySize.set(key, t);
    }
    if (!t.bind) t.bind = this.dev.createBindGroup({ layout: this.pipeline.getBindGroupLayout(1), entries: [{ binding: 0, resource: t.col.createView() }, { binding: 1, resource: t.depth.createView() }] });
    return t;
  }
  /** Rasterise the meshes for this frame's trace size; returns the bind group the trace pass needs. */
  meshPass(enc, w, h) {
    const t = this.meshTargets(w, h);
    const pass = enc.beginRenderPass({
      colorAttachments: [
        { view: t.col.createView(), loadOp: "clear", storeOp: "store", clearValue: { r: 0, g: 0, b: 0, a: 0 } },
        { view: t.depth.createView(), loadOp: "clear", storeOp: "store", clearValue: { r: 1e30, g: 0, b: 0, a: 1 } }
      ],
      depthStencilAttachment: { view: t.z.createView(), depthClearValue: 1, depthLoadOp: "clear", depthStoreOp: "store" }
    });
    if (this.gpuMeshes.length) {
      this.ensureMeshPipeline();
      pass.setPipeline(this.meshPipeline);
      for (const m of this.gpuMeshes) {
        const u = new Float32Array(24);
        u.set(this.viewProj, 0);
        u[16] = this.eyePos[0];
        u[17] = this.eyePos[1];
        u[18] = this.eyePos[2];
        u[19] = 1;
        u[20] = m.color[0];
        u[21] = m.color[1];
        u[22] = m.color[2];
        u[23] = m.opacity;
        this.dev.queue.writeBuffer(m.ubuf, 0, u);
        pass.setBindGroup(0, this.dev.createBindGroup({ layout: this.meshPipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: m.ubuf } }] }));
        pass.setVertexBuffer(0, m.vbuf);
        pass.setIndexBuffer(m.ibuf, "uint32");
        pass.drawIndexed(m.count);
      }
    }
    pass.end();
    return t.bind;
  }
  dev;
  format;
  placed = [];
  pipeline;
  sampler;
  camBuf;
  matBuf;
  mat;
  bind;
  // PICK pass: a 1x1 ray-trace that reuses the field compositing to find the RAS point where
  // front-to-back opacity first crosses 50% (Slicer's 3D volume pick). Ghost handles excluded.
  pickPipeline;
  pickBind;
  pickOff = 0;
  // mat[] offset of the pick_cursor uniform (NDC)
  pickTarget;
  // 1x1 rgba32float (wp.xyz, hit)
  pickReadBuf;
  // PRODUCER→RECONSTRUCTOR seam (docs/UNIFIED-RENDERING-PLAN.md M1). The ray-march writes the
  // premultiplied composited sample into `traceTex` (rgba32float, lossless); `resolvePipeline`
  // composites it over the background into the output view. 1:1 for now (byte-identical); the
  // resolve pass is where spatial upsample + temporal accumulation (time-averaged AA) will live.
  resolvePipeline;
  resolveBind;
  resolveBgBuf;
  traceTex;
  traceView;
  traceW = 0;
  traceH = 0;
  // TEMPORAL ACCUMULATION (M2a, docs/UNIFIED-RENDERING-PLAN.md §3). When the view is still, each
  // frame jitters the CAMERA sub-pixel (Halton, via a clip-space translation of invVP — the shader
  // is untouched, so a non-jittered frame is byte-identical) and the Reconstructor folds it into a
  // running mean, converging to a supersampled, time-averaged-AA image. Ping-pong accum + running n.
  baseInvVP = new Float32Array(16);
  // last setCamera invVP (unjittered)
  focalPx = 1;
  // last setCamera focal (view→pixels); used to keep screen-space handles view-sized under low-res trace
  accumPipeline;
  // MRT: trace + prev-accum -> new-accum + presented view
  accumBind = [void 0, void 0];
  accumUniformBuf;
  // (bg.rgb, blend)
  accumTex = [void 0, void 0];
  accumView = [void 0, void 0];
  accumPing = 0;
  accumN = 0;
  lastAccumCam = new Float32Array(16);
  // camera (invVP) of the last accumulated frame
  lastAccumValid = false;
  // false forces a reset (after a rebuild / first frame)
  streamPipeline;
  // trace -> rgba8unorm, for compact sample readback (remote)
  streamBind;
  // its OWN bind group (auto-layout differs from this.pipeline's)
  // RESOLUTION-SCALED reconstruction (M2b): while interacting, trace at a fraction of the view
  // (BudgetController) and Catmull-Rom UPSAMPLE the low-res trace to the view — the client-superres
  // ported from the Python spike. A settled view renders native + accumulates instead.
  superresPipeline;
  superresBind;
  superresBuf;
  // (traceW, traceH, viewW, viewH)
  // The moving/upscale path traces into its OWN low-res target so it never resizes/destroys the
  // full-size traceTex the accumulation bind groups reference (that sharing caused destroyed-texture
  // submits + MRT attachment-size mismatches → 3D flicker/blank during interaction).
  lowTex;
  lowView;
  lowW = 0;
  lowH = 0;
  accumW = 0;
  accumH = 0;
  /** Emit a default AABB-distance skip for fields that don't supply their own bound.
   *
   *  OFF because it MEASURED AS A NET LOSS (render/test/profile-boxskip.ts, 448², M-series):
   *      MultiVolume +8.7%   Volume+Fiducials +7.3%   Segmentation +96.5%   SingleVolume -15.5%
   *  The appealing theory — "Panoramix sits +200mm R of CTACardio, so rays spend much of the
   *  scene box outside one volume" — is true but worthless: ImageField's out-of-box sample was
   *  ALREADY nearly free (it early-returns on the texture-bounds test), so there was no per-step
   *  cost to remove. Meanwhile every field pays a box distance + horizon bookkeeping at every
   *  step it is INSIDE its box, which is most of the march since the scene box is the union of
   *  the field boxes. Fields with their own cheap early-out are hurt worst — SegmentField
   *  (`v<=0.02||v>=0.98`) nearly doubles. The lone SingleVolume win survives warm-up but has no
   *  algorithmic explanation (the box IS the scene box there, so the bound is 0 at every sample)
   *  and is almost certainly a shader-compiler/occupancy artifact — not something to bank on.
   *
   *  Kept behind a flag rather than deleted so the negative result stays reproducible, and
   *  because it may behave differently on other GPUs (NVIDIA/AMD) — re-measure before enabling.
   *  The real win for dense volumes is an occupancy grid over air INSIDE the box, not the box. */
  static boxSkip = false;
  canTime;
  clipOff = 0;
  constructor(gpu, format = DEFAULT_FORMAT) {
    this.dev = gpu.device;
    this.format = format;
    this.canTime = gpu.features.has("timestamp-query");
    this.sampler = this.dev.createSampler({ magFilter: "linear", minFilter: "linear", addressModeU: "clamp-to-edge", addressModeV: "clamp-to-edge", addressModeW: "clamp-to-edge" });
    this.camBuf = this.dev.createBuffer({ size: 96, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.resolveBgBuf = this.dev.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const rmod = this.dev.createShaderModule({ code: this.resolveWgsl() });
    this.resolvePipeline = this.dev.createRenderPipeline({
      layout: "auto",
      vertex: { module: rmod, entryPoint: "vs_resolve" },
      fragment: { module: rmod, entryPoint: "fs_resolve", targets: [{ format: this.format }] },
      primitive: { topology: "triangle-list", cullMode: "none" }
    });
    this.accumUniformBuf = this.dev.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const amod = this.dev.createShaderModule({ code: this.accumWgsl() });
    this.accumPipeline = this.dev.createRenderPipeline({
      layout: "auto",
      vertex: { module: amod, entryPoint: "vs_resolve" },
      fragment: { module: amod, entryPoint: "fs_accum", targets: [{ format: "rgba32float" }, { format: this.format }] },
      primitive: { topology: "triangle-list", cullMode: "none" }
    });
    this.superresBuf = this.dev.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const smod = this.dev.createShaderModule({ code: this.superresWgsl() });
    this.superresPipeline = this.dev.createRenderPipeline({
      layout: "auto",
      vertex: { module: smod, entryPoint: "vs_resolve" },
      fragment: { module: smod, entryPoint: "fs_superres", targets: [{ format: this.format }] },
      primitive: { topology: "triangle-list", cullMode: "none" }
    });
  }
  /** RECONSTRUCTOR (upsampling): Catmull-Rom (bicubic, 9 bilinear taps) reconstruction of the
   *  low-res premultiplied trace, composited over the background — the client-superres from the
   *  Python spike (435b28d), on WebGPU. Slight edge sharpening from the negative lobes; premultiplied
   *  so the alpha reconstructs correctly. Used only when the trace is smaller than the view. */
  superresWgsl() {
    return (
      /* wgsl */
      `
@group(0) @binding(0) var t_trace : texture_2d<f32>;
@group(0) @binding(1) var s_lin : sampler;
@group(0) @binding(2) var<uniform> u_sr : vec4<f32>;   // (traceW, traceH, viewW, viewH)
@group(0) @binding(3) var<uniform> u_bg : vec4<f32>;
fn srgb2physical(c : vec3<f32>) -> vec3<f32> {
  let lo = c / 12.92;
  let hi = pow((c + vec3<f32>(0.055)) / 1.055, vec3<f32>(2.4));
  return select(lo, hi, c > vec3<f32>(0.04045));
}
// Catmull-Rom via 9 bilinear taps (Sigg/Hadwiger form).
fn cr(uv : vec2<f32>, texSize : vec2<f32>) -> vec4<f32> {
  let sp = uv * texSize;
  let tp1 = floor(sp - 0.5) + 0.5;
  let f = sp - tp1;
  let w0 = f * (-0.5 + f * (1.0 - 0.5 * f));
  let w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
  let w2 = f * (0.5 + f * (2.0 - 1.5 * f));
  let w3 = f * f * (-0.5 + 0.5 * f);
  let w12 = w1 + w2;
  let off12 = w2 / w12;
  let inv = 1.0 / texSize;
  let p0 = (tp1 - 1.0) * inv;
  let p3 = (tp1 + 2.0) * inv;
  let p12 = (tp1 + off12) * inv;
  var r = vec4<f32>(0.0);
  r += textureSampleLevel(t_trace, s_lin, vec2<f32>(p0.x,  p0.y),  0.0) * (w0.x  * w0.y);
  r += textureSampleLevel(t_trace, s_lin, vec2<f32>(p12.x, p0.y),  0.0) * (w12.x * w0.y);
  r += textureSampleLevel(t_trace, s_lin, vec2<f32>(p3.x,  p0.y),  0.0) * (w3.x  * w0.y);
  r += textureSampleLevel(t_trace, s_lin, vec2<f32>(p0.x,  p12.y), 0.0) * (w0.x  * w12.y);
  r += textureSampleLevel(t_trace, s_lin, vec2<f32>(p12.x, p12.y), 0.0) * (w12.x * w12.y);
  r += textureSampleLevel(t_trace, s_lin, vec2<f32>(p3.x,  p12.y), 0.0) * (w3.x  * w12.y);
  r += textureSampleLevel(t_trace, s_lin, vec2<f32>(p0.x,  p3.y),  0.0) * (w0.x  * w3.y);
  r += textureSampleLevel(t_trace, s_lin, vec2<f32>(p12.x, p3.y),  0.0) * (w12.x * w3.y);
  r += textureSampleLevel(t_trace, s_lin, vec2<f32>(p3.x,  p3.y),  0.0) * (w3.x  * w3.y);
  return r;
}
struct RV { @builtin(position) position : vec4<f32> };
@vertex
fn vs_resolve(@builtin(vertex_index) vi : u32) -> RV {
  let x = select(-1.0, 3.0, vi == 1u);
  let y = select(-1.0, 3.0, vi == 2u);
  var o : RV; o.position = vec4<f32>(x, y, 0.0, 1.0); return o;
}
@fragment
fn fs_superres(v : RV) -> @location(0) vec4<f32> {
  let uv = v.position.xy / u_sr.zw;
  let s = cr(uv, u_sr.xy);
  let a = clamp(s.a, 0.0, 1.0);
  let bg = srgb2physical(u_bg.rgb);
  return vec4<f32>(mix(bg, s.rgb, a), 1.0);
}`
    );
  }
  /** Accumulating RECONSTRUCTOR: fold this frame's traced sample into the running mean (blend =
   *  1/n; blend=1 on reset → mean=this frame) and present it over the background. MRT so one pass
   *  updates the accumulation texture AND the swap-chain view. Frame N jitters the ray sub-pixel,
   *  so the mean over N frames is a supersampled, time-averaged-AA image (still camera). */
  accumWgsl() {
    return (
      /* wgsl */
      `
@group(0) @binding(0) var t_trace : texture_2d<f32>;
@group(0) @binding(1) var t_accum : texture_2d<f32>;
@group(0) @binding(2) var<uniform> u_ra : vec4<f32>;   // (bg.r, bg.g, bg.b, blend)
fn srgb2physical(c : vec3<f32>) -> vec3<f32> {
  let lo = c / 12.92;
  let hi = pow((c + vec3<f32>(0.055)) / 1.055, vec3<f32>(2.4));
  return select(lo, hi, c > vec3<f32>(0.04045));
}
struct RV { @builtin(position) position : vec4<f32> };
@vertex
fn vs_resolve(@builtin(vertex_index) vi : u32) -> RV {
  let x = select(-1.0, 3.0, vi == 1u);
  let y = select(-1.0, 3.0, vi == 2u);
  var o : RV; o.position = vec4<f32>(x, y, 0.0, 1.0); return o;
}
struct FO { @location(0) accum : vec4<f32>, @location(1) present : vec4<f32> };
@fragment
fn fs_accum(v : RV) -> FO {
  let p = vec2<i32>(v.position.xy);
  let cur = textureLoad(t_trace, p, 0);
  let prev = textureLoad(t_accum, p, 0);
  let acc = mix(prev, cur, u_ra.w);        // blend=1 on reset -> acc = cur
  let bg = srgb2physical(u_ra.rgb);
  var o : FO;
  o.accum = acc;
  o.present = vec4<f32>(mix(bg, acc.rgb, acc.a), 1.0);
  return o;
}`
    );
  }
  /** RECONSTRUCTOR (M1: identity resolve). Composites the traced premultiplied sample over the
   *  background — the exact `mix(bg, rgb, a)` the fused fs_main used. `textureLoad` at integer
   *  coords is a 1:1 fetch (no filtering), so the output is byte-identical to the fused path.
   *  M2 replaces this with a spatial-upsample + temporal-accumulate resolve. */
  resolveWgsl() {
    return (
      /* wgsl */
      `
@group(0) @binding(0) var t_trace : texture_2d<f32>;
@group(0) @binding(1) var<uniform> u_bg : vec4<f32>;
fn srgb2physical(c : vec3<f32>) -> vec3<f32> {
  let lo = c / 12.92;
  let hi = pow((c + vec3<f32>(0.055)) / 1.055, vec3<f32>(2.4));
  return select(lo, hi, c > vec3<f32>(0.04045));
}
struct RV { @builtin(position) position : vec4<f32> };
@vertex
fn vs_resolve(@builtin(vertex_index) vi : u32) -> RV {
  let x = select(-1.0, 3.0, vi == 1u);
  let y = select(-1.0, 3.0, vi == 2u);
  var o : RV; o.position = vec4<f32>(x, y, 0.0, 1.0); return o;
}
@fragment
fn fs_resolve(v : RV) -> @location(0) vec4<f32> {
  let s = textureLoad(t_trace, vec2<i32>(v.position.xy), 0);
  let bg = srgb2physical(u_bg.rgb);
  return vec4<f32>(mix(bg, s.rgb, s.a), 1.0);
}`
    );
  }
  /** (Re)allocate the trace target + resolve bind group when the view size changes. */
  ensureTrace(width, height) {
    if (this.traceTex && this.traceW === width && this.traceH === height) return;
    this.traceTex?.destroy();
    this.traceTex = this.dev.createTexture({
      size: [width, height],
      format: "rgba32float",
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING
    });
    this.traceView = this.traceTex.createView();
    this.traceW = width;
    this.traceH = height;
    this.resolveBind = this.dev.createBindGroup({
      layout: this.resolvePipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: this.traceView }, { binding: 1, resource: { buffer: this.resolveBgBuf } }]
    });
  }
  /** (Re)allocate the low-res trace target + superres bind group when the moving render size changes.
   *  Separate from traceTex so a moving frame never disturbs the accumulation textures. */
  ensureLow(width, height) {
    if (this.lowTex && this.lowW === width && this.lowH === height) return;
    this.lowTex?.destroy();
    this.lowTex = this.dev.createTexture({ size: [width, height], format: "rgba32float", usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
    this.lowView = this.lowTex.createView();
    this.lowW = width;
    this.lowH = height;
    this.superresBind = this.dev.createBindGroup({
      layout: this.superresPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: this.lowView },
        { binding: 1, resource: this.sampler },
        { binding: 2, resource: { buffer: this.superresBuf } },
        { binding: 3, resource: { buffer: this.resolveBgBuf } }
      ]
    });
  }
  /** Adaptive (moving-frame) render: trace at `renderW×renderH` and Catmull-Rom upsample to the
   *  `viewW×viewH` output. The caller MUST have set the camera size to renderW×renderH (so the
   *  low-res rays fill the same frustum). Single frame, no accumulation — use while interacting;
   *  switch to renderAccum when the view settles. */
  renderUpscaled(view, renderW, renderH, viewW, viewH) {
    this.ensureLow(renderW, renderH);
    this.flush();
    this.dev.queue.writeBuffer(this.camBuf, 72, new Float32Array([this.focalPx * (viewH / renderH)]));
    this.dev.queue.writeBuffer(this.superresBuf, 0, new Float32Array([renderW, renderH, viewW, viewH]));
    this.dev.queue.writeBuffer(this.resolveBgBuf, 0, this.mat.subarray(12, 16));
    const enc = this.dev.createCommandEncoder();
    const mb = this.meshPass(enc, renderW, renderH);
    const tp = enc.beginRenderPass({ colorAttachments: [{ view: this.lowView, loadOp: "clear", storeOp: "store", clearValue: { r: 0, g: 0, b: 0, a: 0 } }] });
    tp.setPipeline(this.pipeline);
    tp.setBindGroup(0, this.bind);
    tp.setBindGroup(1, mb);
    tp.draw(3);
    tp.end();
    const sp = enc.beginRenderPass({ colorAttachments: [{ view, loadOp: "clear", storeOp: "store", clearValue: { r: 0, g: 0, b: 0, a: 1 } }] });
    sp.setPipeline(this.superresPipeline);
    sp.setBindGroup(0, this.superresBind);
    sp.draw(3);
    sp.end();
    this.dev.queue.submit([enc.finish()]);
  }
  /** Encode trace (producer) + resolve (reconstructor) into `enc`, output to `outView`. */
  encodeFrame(enc, outView) {
    const mb = this.meshPass(enc, this.traceW, this.traceH);
    const tp = enc.beginRenderPass({ colorAttachments: [{ view: this.traceView, loadOp: "clear", storeOp: "store", clearValue: { r: 0, g: 0, b: 0, a: 0 } }] });
    tp.setPipeline(this.pipeline);
    tp.setBindGroup(0, this.bind);
    tp.setBindGroup(1, mb);
    tp.draw(3);
    tp.end();
    const rp = enc.beginRenderPass({ colorAttachments: [{ view: outView, loadOp: "clear", storeOp: "store", clearValue: { r: 0, g: 0, b: 0, a: 1 } }] });
    rp.setPipeline(this.resolvePipeline);
    rp.setBindGroup(0, this.resolveBind);
    rp.draw(3);
    rp.end();
  }
  /** (Re)allocate the ping-pong accumulation targets + their bind groups on a size change. Tracks its
   *  OWN size and always rebuilds accumBind against the current traceView (which ensureTrace, called
   *  first in renderAccum, has just refreshed) — so the bind never dangles on a destroyed trace. */
  ensureAccum(width, height) {
    if (this.accumTex[0] && this.accumW === width && this.accumH === height) return;
    this.accumW = width;
    this.accumH = height;
    for (let k = 0; k < 2; k++) {
      this.accumTex[k]?.destroy();
      this.accumTex[k] = this.dev.createTexture({ size: [width, height], format: "rgba32float", usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
      this.accumView[k] = this.accumTex[k].createView();
    }
    for (let k = 0; k < 2; k++) {
      this.accumBind[k] = this.dev.createBindGroup({
        layout: this.accumPipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: this.traceView },
          { binding: 1, resource: this.accumView[k] },
          { binding: 2, resource: { buffer: this.accumUniformBuf } }
        ]
      });
    }
    this.accumN = 0;
    this.accumPing = 0;
  }
  /** Reset temporal accumulation — call when the view changes (camera move, scene edit, resize). */
  resetAccumulation() {
    this.accumN = 0;
  }
  /** ROLLING accumulation for scenes whose content keeps changing (an animation): each frame blends
   *  in with weight 1/min(n, accumWindow) — an exponential window of ~accumWindow frames instead of
   *  the running mean — so static content still converges toward jittered temporal AA while moving
   *  content keeps a short trail rather than smearing. Infinity (default) = the running mean. */
  accumWindow = Infinity;
  /** Frames accumulated since the last reset (0 before the first accumulated frame). */
  accumCount() {
    return this.accumN;
  }
  /** Accumulating render: trace this frame (sub-pixel jittered) and fold it into the running mean,
   *  presenting the mean over the background. `reset` (or a view change) restarts the mean at this
   *  frame (n=1, no jitter — byte-identical to renderToView). Call repeatedly while the view is
   *  still to converge to a supersampled, time-averaged-AA image. */
  renderAccum(view, width, height, reset) {
    this.ensureTrace(width, height);
    this.ensureAccum(width, height);
    let camChanged = !this.lastAccumValid;
    const cam = this.baseInvVP;
    for (let i = 0; i < 16 && !camChanged; i++) if (cam[i] !== this.lastAccumCam[i]) camChanged = true;
    if (camChanged) reset = true;
    this.lastAccumCam.set(cam);
    this.lastAccumValid = true;
    if (reset) this.accumN = 0;
    this.accumN += 1;
    const n = this.accumN;
    if (n > 1) {
      const jx = _SceneRenderer.halton(n, 2) - 0.5, jy = _SceneRenderer.halton(n, 3) - 0.5;
      const T = new Float32Array(16);
      T[0] = T[5] = T[10] = T[15] = 1;
      T[12] = 2 * jx / width;
      T[13] = -2 * jy / height;
      this.dev.queue.writeBuffer(this.camBuf, 0, multiply(this.baseInvVP, T));
    } else {
      this.dev.queue.writeBuffer(this.camBuf, 0, this.baseInvVP);
    }
    this.dev.queue.writeBuffer(this.camBuf, 76, new Float32Array([n - 1]));
    this.flush();
    this.dev.queue.writeBuffer(this.accumUniformBuf, 0, new Float32Array([this.mat[12], this.mat[13], this.mat[14], 1 / Math.min(n, this.accumWindow)]));
    const prev = this.accumPing, next = 1 - this.accumPing;
    const enc = this.dev.createCommandEncoder();
    const mb = this.meshPass(enc, width, height);
    const tp = enc.beginRenderPass({ colorAttachments: [{ view: this.traceView, loadOp: "clear", storeOp: "store", clearValue: { r: 0, g: 0, b: 0, a: 0 } }] });
    tp.setPipeline(this.pipeline);
    tp.setBindGroup(0, this.bind);
    tp.setBindGroup(1, mb);
    tp.draw(3);
    tp.end();
    const ap = enc.beginRenderPass({ colorAttachments: [
      { view: this.accumView[next], loadOp: "clear", storeOp: "store", clearValue: { r: 0, g: 0, b: 0, a: 0 } },
      { view, loadOp: "clear", storeOp: "store", clearValue: { r: 0, g: 0, b: 0, a: 1 } }
    ] });
    ap.setPipeline(this.accumPipeline);
    ap.setBindGroup(0, this.accumBind[prev]);
    ap.draw(3);
    ap.end();
    this.dev.queue.submit([enc.finish()]);
    this.accumPing = next;
  }
  /** (Re)build the pipeline for a set of fields. */
  build(fields) {
    const kindCount = {};
    let uoff = SCENE_FLOATS, bbase = 3;
    this.placed = fields.map((field) => {
      const slot = kindCount[field.kind] ?? 0;
      kindCount[field.kind] = slot + 1;
      const p = { field, slot, uoff, bbase };
      uoff += field.uniformFloats();
      bbase += field.bindingCount;
      return p;
    });
    this.clipOff = uoff;
    this.pickOff = uoff + CLIP_FLOATS;
    this.mat = new Float32Array(uoff + CLIP_FLOATS + 12);
    this.matBuf = this.dev.createBuffer({ size: (uoff + CLIP_FLOATS + 12) * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    for (const t of this.meshTargetsBySize.values()) t.bind = void 0;
    const module = this.dev.createShaderModule({ code: this.wgsl() });
    this.pipeline = this.dev.createRenderPipeline({
      layout: "auto",
      vertex: { module, entryPoint: "vs_main" },
      fragment: { module, entryPoint: "fs_trace", targets: [{ format: "rgba32float" }] },
      primitive: { topology: "triangle-list", cullMode: "none" }
    });
    this.pickPipeline = this.dev.createRenderPipeline({
      layout: "auto",
      vertex: { module, entryPoint: "vs_main" },
      fragment: { module, entryPoint: "fs_pick", targets: [{ format: "rgba32float" }] },
      primitive: { topology: "triangle-list", cullMode: "none" }
    });
    this.streamPipeline = this.dev.createRenderPipeline({
      layout: "auto",
      vertex: { module, entryPoint: "vs_main" },
      fragment: { module, entryPoint: "fs_trace", targets: [{ format: "rgba8unorm" }] },
      primitive: { topology: "triangle-list", cullMode: "none" }
    });
    this.bind = this.dev.createBindGroup({ layout: this.pipeline.getBindGroupLayout(0), entries: this.bindGroupEntries() });
    this.streamBind = this.dev.createBindGroup({ layout: this.streamPipeline.getBindGroupLayout(0), entries: this.bindGroupEntries() });
    if (this.pickPipeline) this.pickBind = this.dev.createBindGroup({ layout: this.pickPipeline.getBindGroupLayout(0), entries: this.bindGroupEntries() });
    this.setBackground(0.07, 0.08, 0.12);
    const step = this.placed.length ? Math.min(...this.placed.map((p) => p.field.sampleStep())) : 1;
    this.setSampleStep(step * 0.7);
    this.recomputeBounds();
    for (const p of this.placed) p.field.fillUniforms(this.mat, p.uoff);
    this.accumN = 0;
    this.lastAccumValid = false;
  }
  wgsl() {
    const members = this.placed.map((p) => p.field.structMembers(p.slot)).join("\n");
    const decls = this.placed.map((p) => p.field.declareBindings(p.slot, p.bbase)).join("\n");
    const modifiers = this.placed.filter((p) => p.field.modifier);
    const receivers = this.placed.filter((p) => !p.field.modifier);
    const modFns = modifiers.map((p) => p.field.samplingWGSL(p.slot)).join("\n");
    const slotOf = new Map(this.placed.map((p) => [p.field, p.slot]));
    const tpFns = receivers.map((p) => {
      const tf = p.field.transform;
      const tfSlot = tf && tf.modifier ? slotOf.get(tf) : void 0;
      const body = tfSlot === void 0 ? "  return wp;" : `  return wp + displacement_grid${tfSlot}(wp);`;
      return `fn transform_point_${p.field.kind}${p.slot}(wp : vec3<f32>) -> vec3<f32> {
${body}
}`;
    }).join("\n");
    const fieldFns = receivers.map((p) => p.field.samplingWGSL(p.slot)).join("\n");
    const wf = (v) => (Number.isFinite(v) ? v : 0).toFixed(6);
    const boxSkipWGSL = (p) => {
      const [lo, hi] = p.field.aabb();
      return `
fn skip_${p.field.kind}${p.slot}(wp : vec3<f32>) -> f32 {
  let q = max(vec3<f32>(${wf(lo[0])}, ${wf(lo[1])}, ${wf(lo[2])}) - wp,
              wp - vec3<f32>(${wf(hi[0])}, ${wf(hi[1])}, ${wf(hi[2])}));
  return length(max(q, vec3<f32>(0.0)));   // 0 inside the box, exact distance outside
}`;
    };
    const ghostFields = receivers.filter((p) => p.field.ghost);
    const normalReceivers = receivers.filter((p) => !p.field.ghost);
    const clipGuard = (p, expr) => p.field.clippable === false ? expr : `if (!clipped) { ${expr} }`;
    const args = (p) => p.field.intervalSampling ? `wp, rd, s_here - last_${p.field.kind}${p.slot}` : "wp, rd";
    const advance = (p) => p.field.intervalSampling ? ` last_${p.field.kind}${p.slot} = s_here;` : "";
    const sampleInto = (p, ghost) => {
      const call = `sample_field_${p.field.kind}${p.slot}(${args(p)})`;
      return ghost ? `let c = ${call}; if (c.a > g_op) { g_op = c.a; g_col = c.rgb / max(c.a, 1e-4); }` : `let c = ${call}; sum += c;`;
    };
    const skipBranch = (p, clip, ghost = false) => {
      const nm = `${p.field.kind}${p.slot}`;
      const smp = sampleInto(p, ghost);
      return `    if (t >= resume_${nm}) {
      let d_${nm} = max(skip_${nm}(wp) - step, 0.0);
      if (d_${nm} > 0.0) { resume_${nm} = t + d_${nm}; }
      else { ${clip ? clipGuard(p, smp) : smp}${advance(p)} }
    }
    if (t < resume_${nm}) { jump_t = min(jump_t, resume_${nm}); } else { all_defer = false; }`;
    };
    const plainBranch = (p, clip, ghost = false) => {
      const smp = sampleInto(p, ghost);
      return `    { ${clip ? clipGuard(p, smp) : smp}${advance(p)} all_defer = false; }`;
    };
    const normalSkippers = normalReceivers.filter((p) => !p.field.transform).filter((p) => _SceneRenderer.boxSkip || p.field.providesSkip && p.field.skipWGSL);
    const ghostSkippers = ghostFields.filter((p) => p.field.providesSkip && p.field.skipWGSL);
    const canSkip = new Set(normalSkippers.map((p) => p.field));
    const ghostCanSkip = new Set(ghostSkippers.map((p) => p.field));
    const skipFns = [
      ...normalSkippers.map((p) => p.field.providesSkip && p.field.skipWGSL ? p.field.skipWGSL(p.slot) : boxSkipWGSL(p)),
      ...ghostSkippers.map((p) => p.field.skipWGSL(p.slot))
    ].join("\n");
    const fns = [modFns, tpFns, fieldFns, skipFns].filter((s) => s.trim()).join("\n");
    const skipInit = [...normalSkippers, ...ghostSkippers].map((p) => `  var resume_${p.field.kind}${p.slot} : f32 = -1.0e30;`).join("\n");
    const intervalInit = receivers.filter((p) => p.field.intervalSampling).map((p) => `  var last_${p.field.kind}${p.slot} : f32 = max(t_near - step, 0.0);`).join("\n");
    const dispatch = normalReceivers.map(
      (p) => canSkip.has(p.field) ? skipBranch(p, true) : plainBranch(p, true)
    ).join("\n");
    const ghostDispatch = ghostFields.map(
      (p) => ghostCanSkip.has(p.field) ? skipBranch(p, false, true) : plainBranch(p, false, true)
    ).join("\n");
    const hasGhost = ghostFields.length > 0;
    const pickDispatch = normalReceivers.map(
      (p) => `    ${clipGuard(p, `{ let c = sample_field_${p.field.kind}${p.slot}(wp, rd${p.field.intervalSampling ? ", step" : ""}); sum += c; }`)}`
    ).join("\n");
    return (
      /* wgsl */
      `
struct Camera { inv_view_proj : mat4x4<f32>, size : vec4<f32>, eye : vec4<f32> };
struct Material {
  bmin : vec4<f32>,
  bmax : vec4<f32>,
  scene : vec4<f32>,   // sample_step, _, _, _
  bg : vec4<f32>,
${members}
  clip_planes : array<vec4<f32>, 8>,   // (nx, ny, nz, offset) inward; tail so field offsets are stable
  clip_count : vec4<f32>,              // (count, _, _, _)
  pick_cursor : vec4<f32>,             // (ndc_x, ndc_y, _, _) \u2014 the ray for fs_pick
  probe_origin : vec4<f32>,            // explicit-ray probe: world origin
  probe_dir : vec4<f32>,               // (dx, dy, dz, enabled) \u2014 w>0 uses this ray instead of the cursor
};
@group(0) @binding(0) var<uniform> u_cam : Camera;
@group(0) @binding(1) var<uniform> u_material : Material;
// Rasterised surface meshes (models): nearest-surface colour (premultiplied) + its distance along the
// ray, produced by the mesh pass before each trace. The march composites the surface at that depth,
// so volumes in front occlude it and it occludes what is behind \u2014 the depth-composite seam.
@group(1) @binding(0) var t_mesh_col : texture_2d<f32>;
@group(1) @binding(1) var t_mesh_depth : texture_2d<f32>;
${this.usesSampler() ? "@group(0) @binding(2) var s_lin : sampler;" : ""}
${decls}

struct Varyings { @builtin(position) position : vec4<f32> };
@vertex
fn vs_main(@builtin(vertex_index) vi : u32) -> Varyings {
  let x = select(-1.0, 3.0, vi == 1u);
  let y = select(-1.0, 3.0, vi == 2u);
  var o : Varyings; o.position = vec4<f32>(x, y, 0.0, 1.0); return o;
}
fn srgb2physical(c : vec3<f32>) -> vec3<f32> {
  let lo = c / 12.92;
  let hi = pow((c + vec3<f32>(0.055)) / 1.055, vec3<f32>(2.4));
  return select(lo, hi, c > vec3<f32>(0.04045));
}
fn ndc_to_world(ndc : vec4<f32>) -> vec3<f32> { let w = u_cam.inv_view_proj * ndc; return w.xyz / w.w; }
fn ign(p : vec2<f32>) -> f32 { return fract(52.9829189 * fract(dot(p, vec2<f32>(0.06711056, 0.00583715)))); }
${fns}

// PRODUCER (fs_trace): march the ray and return the composited PREMULTIPLIED sample
// (integrated.rgb, integrated.a) BEFORE the background composite \u2014 a "traced pixel". The
// Reconstructor (fs_resolve / reconstructor.ts) composites it over the background. Splitting
// trace from assemble is the seam the unified local/remote pipeline turns on (see
// docs/UNIFIED-RENDERING-PLAN.md); the background composite is identical to the fused path, so
// output is byte-identical at full density. An empty slab returns transparent (0) \u2192 resolve = bg.
@fragment
fn fs_trace(v : Varyings) -> @location(0) vec4<f32> {
  let size = u_cam.size.xy;
  let ndc_x = (v.position.x / size.x) * 2.0 - 1.0;
  let ndc_y = 1.0 - (v.position.y / size.y) * 2.0;
  let ro = ndc_to_world(vec4<f32>(ndc_x, ndc_y, 0.0, 1.0));
  let rd = normalize(ndc_to_world(vec4<f32>(ndc_x, ndc_y, 1.0, 1.0)) - ro);

  let mpix = vec2<i32>(v.position.xy);
  let mesh_c = textureLoad(t_mesh_col, mpix, 0);          // premultiplied surface colour (0 = no mesh)
  let mesh_t = textureLoad(t_mesh_depth, mpix, 0).r;      // distance along the ray (1e30 = none)
  var mesh_done = mesh_c.a <= 0.0;

  let inv = vec3<f32>(1.0) / rd;
  let tb = (u_material.bmin.xyz - ro) * inv;
  let tt = (u_material.bmax.xyz - ro) * inv;
  let tmn = min(tt, tb); let tmx = max(tt, tb);
  var t_near = max(max(tmn.x, tmn.y), tmn.z);
  var t_far  = min(min(tmx.x, tmx.y), tmx.z);
  if (t_far <= t_near || t_far <= 0.0) { return mesh_c; }

  let step = max(u_material.scene.x, 1e-3);
  t_near = max(t_near + step, 0.0);
  t_far  = t_far - step;
  if (t_far <= t_near) { return mesh_c; }
  let seed = ign(v.position.xy);
  var t = t_near;
  var integrated = vec4<f32>(0.0);
  var safety : i32 = 0;
  var saturated = false;   // LATCH: once opaque, normal fields stay off even after a ghost
                           // handle dims the accumulation (else the volume behind the handle
                           // would re-opaque over it and re-bury the shine-through).
  var g_op = 0.0;          // ghost (handle) surface: max opacity along the ray (0.5 inactive /
  var g_col = vec3<f32>(0.0);  // 1.0 active) and its colour \u2014 tracked, never accumulated.
${skipInit}
${intervalInit}
  loop {
    if (t >= t_far || safety >= 5000${hasGhost ? "" : " || integrated.a >= 0.99"}) { break; }
    // Per-(pixel, step, ACCUM FRAME) ray-offset jitter. The frame term (u_cam.size.w, the
    // accumulation index) is what makes temporal AA actually converge: with a frame-invariant
    // offset the jitter turns banding into FIXED-PATTERN noise that averaging can never remove
    // (measured: 32 samples was as grainy as 1). Varying it per frame decorrelates the samples
    // so the mean approaches the true integral \u2014 no banding AND no noise. size.w is 0 for every
    // non-accumulating path, so frame 1 stays byte-identical to a plain renderToView.
    // Base offset: decorrelated per (pixel, step) so a single frame shows noise, not banding.
    let jbase = fract(sin(dot(v.position.xy + vec2<f32>(f32(safety) * 0.7548, f32(safety) * 0.5698), vec2<f32>(12.9898, 78.233))) * 43758.5453);
    // Advance it across accumulation frames by the golden-ratio additive recurrence
    // (Cranley-Patterson rotation). MEASURED: this converges at the same 1/sqrt(n) rate as an
    // independent random offset per frame (high-freq energy 1.36 vs 1.31 at n=64) \u2014 the low-
    // discrepancy walk is NOT faster here, because the variance is dominated by the step size
    // against a sharp transfer function, not by the sequence. Kept because it is deterministic
    // and costs nothing; reduce sampleStep if you need less residual speckle.
    // At size.w = 0 this is exactly jbase, so the first accumulated frame stays byte-identical
    // to a plain renderToView \u2014 the property render/test baselines depend on.
    let js = fract(jbase + u_cam.size.w * 0.6180339887) - 0.5;
    if (!mesh_done && t + 0.5 * step >= mesh_t) {         // the ray reaches the surface: composite it here
      integrated = integrated + (1.0 - integrated.a) * mesh_c;
      mesh_done = true;
    }
    let s_here = t + js * step;   // ray distance of this (jittered) sample
    let wp = ro + rd * s_here;
    var sum = vec4<f32>(0.0);
    var all_defer = true;        // every field guarantees emptiness here -> we may leap
    var jump_t = 1.0e30;         // nearest field horizon
    var clipped = false;         // ROI clip: sample on the negative side of any active plane
    let ccount = u32(u_material.clip_count.x);
    for (var ci = 0u; ci < ccount; ci = ci + 1u) {
      let cp = u_material.clip_planes[ci];
      if (dot(wp, cp.xyz) + cp.w < 0.0) { clipped = true; break; }
    }
    // Normal fields stop being sampled once the ray is opaque (latched); GHOST fields keep
    // their skip horizons and keep going, so a handle behind an opaque region still shines
    // through and the ray LEAPS between handles on the ghost skip (early-termination kept).
${hasGhost ? "    if (integrated.a >= 0.99) { saturated = true; }\n    if (!saturated) {" : ""}
${dispatch}
      if (sum.a > 0.0) { integrated = integrated + (1.0 - integrated.a) * vec4<f32>(sum.rgb, clamp(sum.a, 0.0, 1.0)); }
${hasGhost ? "    }" : ""}
${ghostDispatch}
    if (all_defer && jump_t > t + step) { t = jump_t; } else { t = t + step; }
    safety = safety + 1;
  }
  if (!mesh_done) { integrated = integrated + (1.0 - integrated.a) * mesh_c; }   // surface beyond the slab
  // GHOST x-ray, applied ONCE (never compounding): the volume IN FRONT of a handle is shown
  // at residual = 1 - handle_opacity (50% for an inactive handle at opacity 0.5, 0% for an
  // active/hovered handle at opacity 1.0), then the handle (colour g_col at opacity g_op)
  // draws over it.
  if (g_op > 0.001) {
    let ga = clamp(g_op, 0.0, 1.0);
    let residual = 1.0 - ga;
    let fA = integrated.a * residual;
    integrated = vec4<f32>(integrated.rgb * residual + (1.0 - fA) * g_col * ga, fA + (1.0 - fA) * ga);
  }
  return integrated;   // premultiplied (rgb, a); resolve composites over the background
}

// PICK: trace the cursor ray (pick_cursor NDC) through the SAME field compositing and return the
// world (RAS) position where front-to-back opacity first crosses 50% \u2014 Slicer's 3D volume pick.
// Output: (wp.x, wp.y, wp.z, hit). hit=0 means the ray never reached 50% (empty/miss).
@fragment
fn fs_pick() -> @location(0) vec4<f32> {
  // Two ray sources: the screen cursor (pick) or an explicit world ray (probe). The explicit
  // form exists because the cursor ray can only ever probe what is ON SCREEN \u2014 useless for
  // "how much room is BEHIND me?", which endovascular navigation needs for reverse and for
  // lateral clearance.
  var ro = ndc_to_world(vec4<f32>(u_material.pick_cursor.x, u_material.pick_cursor.y, 0.0, 1.0));
  var rd = normalize(ndc_to_world(vec4<f32>(u_material.pick_cursor.x, u_material.pick_cursor.y, 1.0, 1.0)) - ro);
  if (u_material.probe_dir.w > 0.5) {
    ro = u_material.probe_origin.xyz;
    rd = normalize(u_material.probe_dir.xyz);
  }
  let inv = vec3<f32>(1.0) / rd;
  let tb = (u_material.bmin.xyz - ro) * inv;
  let tt = (u_material.bmax.xyz - ro) * inv;
  let tmn = min(tt, tb); let tmx = max(tt, tb);
  var t_near = max(max(tmn.x, tmn.y), tmn.z);
  var t_far  = min(min(tmx.x, tmx.y), tmx.z);
  if (t_far <= t_near || t_far <= 0.0) { return vec4<f32>(0.0); }
  let step = max(u_material.scene.x, 1e-3);
  t_near = max(t_near + step, 0.0);
  t_far  = t_far - step;
  var t = t_near;
  var acc = 0.0;
  var safety : i32 = 0;
  loop {
    if (t >= t_far || safety >= 5000 || acc >= 0.5) { break; }
    let wp = ro + rd * t;
    var clipped = false;
    let ccount = u32(u_material.clip_count.x);
    for (var ci = 0u; ci < ccount; ci = ci + 1u) {
      let cp = u_material.clip_planes[ci];
      if (dot(wp, cp.xyz) + cp.w < 0.0) { clipped = true; break; }
    }
    var sum = vec4<f32>(0.0);
${pickDispatch}
    if (sum.a > 0.0) {
      let a_new = acc + (1.0 - acc) * clamp(sum.a, 0.0, 1.0);
      if (a_new >= 0.5) { return vec4<f32>(wp, 1.0); }   // 50% crossing -> the pick point
      acc = a_new;
    }
    t = t + step;
  }
  return vec4<f32>(0.0);
}`
    );
  }
  setBackground(r, g, b) {
    this.mat[12] = r;
    this.mat[13] = g;
    this.mat[14] = b;
    this.mat[15] = 1;
  }
  setSampleStep(step) {
    this.mat[8] = step;
  }
  /** Van der Corput / Halton radical inverse in `base`. */
  static halton(i, base) {
    let f = 1, r = 0;
    while (i > 0) {
      f /= base;
      r += f * (i % base);
      i = Math.floor(i / base);
    }
    return r;
  }
  /** Set up to 8 clip planes (nx,ny,nz,offset), inward-normal, keep-side `dot(wp,n)+offset>=0`.
   *  Written into the uniform tail — a Tier-A update the next flush() uploads; no rebuild. */
  setClipPlanes(planes) {
    const n = Math.min(planes.length, 8);
    for (let i = 0; i < n; i++) this.mat.set(planes[i], this.clipOff + i * 4);
    this.mat[this.clipOff + 32] = n;
  }
  clearClip() {
    this.mat[this.clipOff + 32] = 0;
  }
  /** Axis-aligned RAS crop box [lo,hi] → 6 inward planes. offset = -dot(faceOrigin, n). */
  setClipBox(lo, hi) {
    this.setClipPlanes([
      [1, 0, 0, -lo[0]],
      [-1, 0, 0, hi[0]],
      // keep lo.x <= x <= hi.x
      [0, 1, 0, -lo[1]],
      [0, -1, 0, hi[1]],
      [0, 0, 1, -lo[2]],
      [0, 0, -1, hi[2]]
    ]);
  }
  /** Scene AABB = union of field AABBs; also picks a default sample step from the smallest field extent. */
  recomputeBounds() {
    if (!this.placed.length) return;
    let mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
    for (const p of this.placed) {
      const [a, b] = p.field.aabb();
      for (let i = 0; i < 3; i++) {
        mn[i] = Math.min(mn[i], a[i]);
        mx[i] = Math.max(mx[i], b[i]);
      }
    }
    this.mat[0] = mn[0];
    this.mat[1] = mn[1];
    this.mat[2] = mn[2];
    this.mat[4] = mx[0];
    this.mat[5] = mx[1];
    this.mat[6] = mx[2];
  }
  /** Tier-A interactive update: re-pack every field's uniform block into the resident
   *  material buffer WITHOUT recompiling the pipeline or rebuilding the bind group. This is
   *  the render-side of the interaction architecture (ARCHITECTURE-2026-07-24 §7): a
   *  lightweight drag — clip planes, ROI box geometry, fiducial position, TPS displacement
   *  grid — mutates node state, the field re-derives its uniforms, and the SAME per-frame
   *  flush() the renderer already does uploads them. Cost is a CPU re-pack; no shader build.
   *
   *  Also refreshes the scene AABB (which is uniform-resident), so a moved field's ray-clip
   *  bounds stay correct. REQUIRES the field SET and each field's uniformFloats() to be
   *  unchanged since build() — geometry/appearance may change, STRUCTURE may not. A structural
   *  change (add/remove a field, a field that resizes its uniform block, or a texture swap
   *  needing refreshBindings) still goes through build()/refreshBindings(). This is exactly
   *  why moving geometry must be uniform-resident, never baked into generated WGSL — see the
   *  box-skip note above and RENDER-PERFORMANCE.md. */
  syncUniforms() {
    for (const p of this.placed) p.field.fillUniforms(this.mat, p.uoff);
    this.recomputeBounds();
  }
  /** Rebuild the bind group from the fields' current resources (e.g. after a field
   *  swapped a texture) without recompiling the pipeline. Field set/structure must be unchanged. */
  refreshBindings() {
    this.bind = this.dev.createBindGroup({ layout: this.pipeline.getBindGroupLayout(0), entries: this.bindGroupEntries() });
    this.streamBind = this.dev.createBindGroup({ layout: this.streamPipeline.getBindGroupLayout(0), entries: this.bindGroupEntries() });
    if (this.pickPipeline) this.pickBind = this.dev.createBindGroup({ layout: this.pickPipeline.getBindGroupLayout(0), entries: this.bindGroupEntries() });
  }
  /** Only fields with texture bindings use the shared sampler. `layout: "auto"` derives the
   *  layout from what the shader ACTUALLY references, so in a scene of purely procedural
   *  fields (e.g. fiducials/markups only) binding 2 is absent from the layout — supplying it
   *  anyway fails validation and the whole view silently renders nothing. Emit the sampler
   *  declaration and its bind entry under the SAME condition so the two can't drift. */
  usesSampler() {
    return this.placed.some((p) => p.field.usesSampler ?? p.field.bindingCount > 0);
  }
  bindGroupEntries() {
    const entries = [
      { binding: 0, resource: { buffer: this.camBuf } },
      { binding: 1, resource: { buffer: this.matBuf } }
    ];
    if (this.usesSampler()) entries.push({ binding: 2, resource: this.sampler });
    for (const p of this.placed) entries.push(...p.field.bindEntries(p.slot, p.bbase));
    return entries;
  }
  setCamera(eye, center, up, fovyDeg, width, height) {
    const view = lookAt(eye, center, up);
    const proj = perspectiveZO(fovyDeg * Math.PI / 180, width / height, 1, 1e5);
    const invVP = invert(multiply(proj, view));
    this.baseInvVP = invVP;
    this.viewProj = multiply(proj, view);
    this.eyePos = eye;
    const cam = new Float32Array(24);
    cam.set(invVP, 0);
    this.focalPx = height / 2 / Math.tan(fovyDeg * Math.PI / 360);
    cam[16] = width;
    cam[17] = height;
    cam[18] = height / 2 / Math.tan(fovyDeg * Math.PI / 360);
    cam[19] = 0;
    cam[20] = eye[0];
    cam[21] = eye[1];
    cam[22] = eye[2];
    this.dev.queue.writeBuffer(this.camBuf, 0, cam);
  }
  /** Camera for ONE TILE of the view: the same rays the full frame would cast for `rect`, into a
   *  rect.w×rect.h target. Screen-space glyph sizing stays keyed to the FULL view height, so a
   *  patch of the gizmo is drawn at exactly the size the full frame drew it. Pair with
   *  traceSamples(rect.w, rect.h) — its focal rewrite is then a no-op. */
  setCameraTile(eye, center, up, fovyDeg, viewW, viewH, rect) {
    const view = lookAt(eye, center, up);
    const proj = perspectiveZOTile(fovyDeg * Math.PI / 180, viewW, viewH, rect.x, rect.y, rect.w, rect.h, 1, 1e5);
    const invVP = invert(multiply(proj, view));
    this.baseInvVP = invVP;
    this.viewProj = multiply(proj, view);
    this.eyePos = eye;
    const cam = new Float32Array(24);
    cam.set(invVP, 0);
    this.focalPx = viewH / 2 / Math.tan(fovyDeg * Math.PI / 360);
    cam[16] = rect.w;
    cam[17] = rect.h;
    cam[18] = this.focalPx;
    cam[19] = 0;
    cam[20] = eye[0];
    cam[21] = eye[1];
    cam[22] = eye[2];
    this.dev.queue.writeBuffer(this.camBuf, 0, cam);
  }
  flush() {
    this.dev.queue.writeBuffer(this.matBuf, 0, this.mat);
  }
  /** Ray-trace the cursor (u,v in [0,1], y down) through the composited fields and return the
   *  RAS point where front-to-back opacity first reaches 50% — Slicer's 3D volume pick. Traces
   *  whatever renders (DVR volumes, SegmentField iso shells, RGBA), EXCLUDING ghost handles.
   *  Uses the camera set by the last setCamera(); returns null if the ray never reaches 50%. */
  async pick(u, v) {
    if (!this.pickPipeline || !this.pickBind || !this.placed.length) return null;
    return this.serialise(async () => {
      this.mat[this.pickOff] = u * 2 - 1;
      this.mat[this.pickOff + 1] = 1 - v * 2;
      this.mat[this.pickOff + 11] = 0;
      this.flush();
      return await this.tracePick();
    });
  }
  /** Trace an EXPLICIT world ray and return the distance (mm) to the first point where
   *  front-to-back opacity reaches 50%, or Infinity if it never does. Unlike pick(), the ray
   *  is independent of the camera, so it can look backwards and sideways — which is what makes
   *  collision "rails" possible in a first-person flythrough. */
  async probe(origin, dir) {
    if (!this.pickPipeline || !this.pickBind || !this.placed.length) return Infinity;
    const l = Math.hypot(dir[0], dir[1], dir[2]) || 1;
    return this.serialise(async () => {
      this.mat[this.pickOff + 4] = origin[0];
      this.mat[this.pickOff + 5] = origin[1];
      this.mat[this.pickOff + 6] = origin[2];
      this.mat[this.pickOff + 8] = dir[0] / l;
      this.mat[this.pickOff + 9] = dir[1] / l;
      this.mat[this.pickOff + 10] = dir[2] / l;
      this.mat[this.pickOff + 11] = 1;
      this.flush();
      const hit = await this.tracePick();
      this.mat[this.pickOff + 11] = 0;
      this.flush();
      if (!hit) return Infinity;
      return Math.hypot(hit[0] - origin[0], hit[1] - origin[1], hit[2] - origin[2]);
    });
  }
  /** Serialises pick/probe. They share ONE uniform buffer and ONE readback buffer, so
   *  concurrent calls would overwrite each other's ray and double-map the buffer — a
   *  Promise.all of probes silently returns garbage. Callers may fire as many as they like;
   *  they queue here. */
  pickChain = Promise.resolve();
  serialise(fn) {
    const next = this.pickChain.then(fn, fn);
    this.pickChain = next.catch(() => {
    });
    return next;
  }
  /** The shared 1x1 render + readback behind pick() and probe(). */
  async tracePick() {
    if (!this.pickTarget) {
      this.pickTarget = this.dev.createTexture({ size: [1, 1], format: "rgba32float", usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
      this.pickReadBuf = this.dev.createBuffer({ size: 256, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    }
    const enc = this.dev.createCommandEncoder();
    const pass = enc.beginRenderPass({ colorAttachments: [{ view: this.pickTarget.createView(), loadOp: "clear", storeOp: "store", clearValue: { r: 0, g: 0, b: 0, a: 0 } }] });
    pass.setPipeline(this.pickPipeline);
    pass.setBindGroup(0, this.pickBind);
    pass.draw(3);
    pass.end();
    enc.copyTextureToBuffer({ texture: this.pickTarget }, { buffer: this.pickReadBuf, bytesPerRow: 256, rowsPerImage: 1 }, [1, 1]);
    this.dev.queue.submit([enc.finish()]);
    await this.pickReadBuf.mapAsync(GPUMapMode.READ);
    const r = new Float32Array(this.pickReadBuf.getMappedRange().slice(0, 16));
    this.pickReadBuf.unmap();
    return r[3] > 0.5 ? [r[0], r[1], r[2]] : null;
  }
  renderToView(view, width, height) {
    this.ensureTrace(width, height);
    this.flush();
    this.dev.queue.writeBuffer(this.resolveBgBuf, 0, this.mat.subarray(12, 16));
    const enc = this.dev.createCommandEncoder();
    this.encodeFrame(enc, view);
    this.dev.queue.submit([enc.finish()]);
  }
  /** Exact GPU time of the ray-march pass (median ms over `iters`), via timestamp-query.
   *  Times ONLY the render pass — no texture copy/readback — so it reflects shader cost.
   *  Returns NaN if the device lacks timestamp-query. Deno gives full-resolution timestamps;
   *  Chrome quantizes them unless cross-origin isolated, so profile headless for sharp numbers. */
  async timePass(width, height, iters = 40) {
    if (!this.canTime) return NaN;
    this.flush();
    const target = this.dev.createTexture({ size: [width, height], format: "rgba32float", usage: GPUTextureUsage.RENDER_ATTACHMENT });
    const view = target.createView();
    const qs = this.dev.createQuerySet({ type: "timestamp", count: 2 });
    const resolve = this.dev.createBuffer({ size: 16, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC });
    const read = this.dev.createBuffer({ size: 16, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const samples = [];
    for (let i = 0; i < iters; i++) {
      const enc = this.dev.createCommandEncoder();
      const mb = this.meshPass(enc, width, height);
      const pass = enc.beginRenderPass({
        colorAttachments: [{ view, loadOp: "clear", storeOp: "store", clearValue: { r: 0, g: 0, b: 0, a: 1 } }],
        timestampWrites: { querySet: qs, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 }
      });
      pass.setPipeline(this.pipeline);
      pass.setBindGroup(0, this.bind);
      pass.setBindGroup(1, mb);
      pass.draw(3);
      pass.end();
      enc.resolveQuerySet(qs, 0, 2, resolve, 0);
      enc.copyBufferToBuffer(resolve, 0, read, 0, 16);
      this.dev.queue.submit([enc.finish()]);
      await read.mapAsync(GPUMapMode.READ);
      const t = new BigUint64Array(read.getMappedRange());
      const ms = Number(t[1] - t[0]) / 1e6;
      read.unmap();
      if (ms > 0 && Number.isFinite(ms)) samples.push(ms);
    }
    target.destroy();
    qs.destroy();
    resolve.destroy();
    read.destroy();
    if (!samples.length) return NaN;
    samples.sort((a, b) => a - b);
    return samples[samples.length >> 1];
  }
  async renderToRGBA(width, height) {
    this.ensureTrace(width, height);
    this.flush();
    this.dev.queue.writeBuffer(this.resolveBgBuf, 0, this.mat.subarray(12, 16));
    const target = this.dev.createTexture({ size: [width, height], format: this.format, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
    const enc = this.dev.createCommandEncoder();
    this.encodeFrame(enc, target.createView());
    const bpr = Math.ceil(width * 4 / 256) * 256;
    const buf = this.dev.createBuffer({ size: bpr * height, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    enc.copyTextureToBuffer({ texture: target }, { buffer: buf, bytesPerRow: bpr, rowsPerImage: height }, [width, height]);
    this.dev.queue.submit([enc.finish()]);
    await buf.mapAsync(GPUMapMode.READ);
    const padded = new Uint8Array(buf.getMappedRange());
    const out = new Uint8Array(width * height * 4);
    for (let y = 0; y < height; y++) out.set(padded.subarray(y * bpr, y * bpr + width * 4), y * width * 4);
    buf.unmap();
    target.destroy();
    buf.destroy();
    return out;
  }
  /** REMOTE PRODUCER (M3): trace at width×height and read back the PREMULTIPLIED sample (pre-
   *  background) as tightly-packed rgba8 — the bytes streamed to the remote client, which runs the
   *  same reconstruction (upsample + background composite) the local resolve does. The caller sets
   *  the camera to width×height first (like renderUpscaled). Returns width*height*4 bytes. */
  async traceSamples(width, height, viewH = height) {
    this.flush();
    this.dev.queue.writeBuffer(this.camBuf, 64, new Float32Array([width, height]));
    this.dev.queue.writeBuffer(this.camBuf, 72, new Float32Array([this.focalPx * (viewH / height)]));
    const target = this.dev.createTexture({ size: [width, height], format: "rgba8unorm", usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
    const enc = this.dev.createCommandEncoder();
    this.meshPass(enc, width, height);
    const smt = this.meshTargets(width, height);
    const streamMb = this.dev.createBindGroup({ layout: this.streamPipeline.getBindGroupLayout(1), entries: [{ binding: 0, resource: smt.col.createView() }, { binding: 1, resource: smt.depth.createView() }] });
    const tp = enc.beginRenderPass({ colorAttachments: [{ view: target.createView(), loadOp: "clear", storeOp: "store", clearValue: { r: 0, g: 0, b: 0, a: 0 } }] });
    tp.setPipeline(this.streamPipeline);
    tp.setBindGroup(0, this.streamBind);
    tp.setBindGroup(1, streamMb);
    tp.draw(3);
    tp.end();
    const bpr = Math.ceil(width * 4 / 256) * 256;
    const buf = this.dev.createBuffer({ size: bpr * height, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    enc.copyTextureToBuffer({ texture: target }, { buffer: buf, bytesPerRow: bpr, rowsPerImage: height }, [width, height]);
    this.dev.queue.submit([enc.finish()]);
    await buf.mapAsync(GPUMapMode.READ);
    const padded = new Uint8Array(buf.getMappedRange());
    const out = new Uint8Array(width * height * 4);
    for (let y = 0; y < height; y++) out.set(padded.subarray(y * bpr, y * bpr + width * 4), y * width * 4);
    buf.unmap();
    target.destroy();
    buf.destroy();
    return out;
  }
};

// ../../../var/folders/19/4p5m1b9j5k9f7qybvc64fbb454krph/T/tmp.kybDx5XIfL/render/slice-renderer.ts
var DEFAULT_FORMAT2 = "rgba8unorm-srgb";
var SHADER = (
  /* wgsl */
  `
struct U {
  p2t : mat4x4<f32>,     // RAS -> texture[0,1] (folds in ijkToRAS: rotation + anisotropy)
  origin : vec4<f32>,    // RAS of the plane center (for the current scrub offset)
  uvec : vec4<f32>,      // xyz: RAS vector spanning the view width (isotropic mm); w: segmentation
                         //      outline width in SCREEN PIXELS (see setOutlineWidth)
  vvec : vec4<f32>,      // RAS vector spanning the view height (isotropic mm)
  params : vec4<f32>,    // win, lev, fillOpacity, outlineOpacity
  size : vec4<f32>,      // sizeX, sizeY, labelOverlayMode, bgLutMode (0 gray, 1 LUT row 0)
  // \u2500\u2500 Slicer slice-composite layers (vtkMRMLSliceCompositeNode): a FOREGROUND volume blended over the
  //    background with its own geometry, W/L and LUT, and a LABEL volume coloured through a colour table.
  p2tFg : mat4x4<f32>,   // RAS -> foreground texture[0,1]
  fgParams : vec4<f32>,  // win, lev, opacity (0 = no foreground), compositing (0 alpha,1 reverse alpha,2 add,3 subtract)
  p2tLabel : mat4x4<f32>,// RAS -> label texture[0,1]
  labelParams : vec4<f32>, // opacity (0 = no label layer), lutEntries, fgLutMode (0 gray, 1 LUT row 1), _
  bgColor : vec4<f32>,     // rgb shown OUTSIDE the volume (the letterbox), a unused. Default black.
  slab : vec4<f32>,        // thicknessMm, mode (0 single, 1 max, 2 mean, 3 min), steps, fgMode
  nrm : vec4<f32>,         // plane normal in RAS (unit), for marching through the slab
};
@group(0) @binding(0) var<uniform> u : U;
@group(0) @binding(1) var s_lin : sampler;
@group(0) @binding(2) var t_scalar : texture_3d<f32>;
@group(0) @binding(3) var t_overlay : texture_3d<f32>;
@group(0) @binding(4) var s_nn : sampler;   // NEAREST \u2014 labelmap overlay is per-voxel crisp (matches Slicer)
// Label-overlay mode (size.z > 0.5): instead of a pre-coloured rgba volume, take the segment
// number from a u8 label volume and its colour+opacity from the same 256x2 palette the
// ColorizeField uses. A coloured overlay of a 509x365x299 CT would be 222 MB; label + palette
// is 55 MB and, because it shares the palette, hiding an organ group in 3D hides it here too.
@group(0) @binding(5) var t_labels : texture_3d<u32>;
@group(0) @binding(6) var t_palette : texture_2d<f32>;
@group(0) @binding(7) var t_fg : texture_3d<f32>;       // foreground scalar volume
@group(0) @binding(8) var t_lut : texture_2d<f32>;      // 256x2 colour LUTs: row 0 background, row 1 foreground (sampled over the W/L ramp)
@group(0) @binding(9) var t_labelVol : texture_3d<f32>; // label volume (integer values stored as float)
@group(0) @binding(10) var t_labelLut : texture_2d<f32>;// Nx1 colour table indexed by label value

struct V { @builtin(position) position : vec4<f32> };
@vertex
fn vs_main(@builtin(vertex_index) vi : u32) -> V {
  let x = select(-1.0, 3.0, vi == 1u);
  let y = select(-1.0, 3.0, vi == 2u);
  var o : V; o.position = vec4<f32>(x, y, 0.0, 1.0); return o;
}
fn srgb2physical(c : vec3<f32>) -> vec3<f32> {
  let lo = c / 12.92; let hi = pow((c + vec3<f32>(0.055)) / 1.055, vec3<f32>(2.4));
  return select(lo, hi, c > vec3<f32>(0.04045));
}
/** The overlay colour of ONE label layer at a texture coordinate.
 *
 *  size.z is the number of label layers (0 = the pre-coloured rgba overlay, which is one layer by
 *  definition). The layers are stacked along z in a single label texture \u2014 depth = nz * layers \u2014
 *  because DICOM SEG segments may overlap and one label per voxel cannot hold that: segments that
 *  overlap are decoded into different layers and composited here, the way OHIF composites one
 *  representation per layer. */
fn ov_layer(t : vec3<f32>, layer : i32) -> vec4<f32> {
  if (u.size.z > 0.5) {
    let full = vec3<f32>(textureDimensions(t_labels));
    let nz = full.z / max(u.size.z, 1.0);                    // depth of ONE layer
    let d = vec3<f32>(full.x, full.y, nz);
    let vi = vec3<i32>(clamp(floor(t * d), vec3<f32>(0.0), d - vec3<f32>(1.0)));
    let lab = i32(textureLoad(t_labels, vec3<i32>(vi.x, vi.y, vi.z + layer * i32(nz)), 0).r);
    if (lab == 0) { return vec4<f32>(0.0); }
    return textureLoad(t_palette, vec2<i32>(lab, 1), 0);
  }
  if (layer > 0) { return vec4<f32>(0.0); }
  return textureSampleLevel(t_overlay, s_nn, t, 0.0);
}
fn ov_at(ras : vec3<f32>, layer : i32) -> vec4<f32> {   // overlay at a RAS point (0 outside the volume)
  let t = (u.p2t * vec4<f32>(ras, 1.0)).xyz;
  if (any(t < vec3<f32>(0.0)) || any(t > vec3<f32>(1.0))) { return vec4<f32>(0.0); }
  return ov_layer(t, layer);
}
// Composite the background volume through a SLAB of slab.x millimetres centred on the plane.
//
// This is what a clinical reader's "Thickness" spinbox does, and with the thickness set to the
// whole volume it is also a MIP \u2014 which is why the rotating MIP needs no separate renderer, just
// an oblique basis and a full-depth slab. Slicer has no 2D slab/MIP renderer at all (the usual
// answer is 3D volume rendering with the MIP technique), so this is new capability, not a port.
//
// Returns the composited scalar, and hit = false when every sample fell outside the volume.
struct SlabSample { value : f32, hit : bool };
fn sample_slab_tex(ras : vec3<f32>, p2t : mat4x4<f32>, fg : bool, mode : i32) -> SlabSample {
  let steps = max(1, i32(u.slab.z));
  var acc = 0.0;
  var best = -3.402823e38;
  var worst = 3.402823e38;
  var n = 0;
  for (var i = 0; i < steps; i = i + 1) {
    // Centre the slab on the plane: a 10 mm slab reads 5 mm either side, so the displayed slice
    // stays where the scrollbar says it is.
    let f = select(f32(i) / f32(steps - 1) - 0.5, 0.0, steps == 1);
    let p = ras + u.nrm.xyz * (f * u.slab.x);
    let t = (p2t * vec4<f32>(p, 1.0)).xyz;
    if (any(t < vec3<f32>(0.0)) || any(t > vec3<f32>(1.0))) { continue; }
    var sv = 0.0;
    if (fg) { sv = textureSampleLevel(t_fg, s_lin, t, 0.0).r; }
    else { sv = textureSampleLevel(t_scalar, s_lin, t, 0.0).r; }
    acc = acc + sv;
    best = max(best, sv);
    worst = min(worst, sv);
    n = n + 1;
  }
  if (n == 0) { return SlabSample(0.0, false); }
  if (mode == 1) { return SlabSample(best, true); }
  if (mode == 2) { return SlabSample(acc / f32(n), true); }
  if (mode == 3) { return SlabSample(worst, true); }
  return SlabSample(acc / f32(n), true);
}
fn sample_slab(ras : vec3<f32>) -> SlabSample {
  return sample_slab_tex(ras, u.p2t, false, i32(u.slab.y + 0.5));
}

@fragment
fn fs_main(v : V) -> @location(0) vec4<f32> {
  let uv = v.position.xy / u.size.xy;                 // [0,1], y down
  let ras = u.origin.xyz + u.uvec.xyz * (uv.x - 0.5) + u.vvec.xyz * (0.5 - uv.y);
  let t4 = u.p2t * vec4<f32>(ras, 1.0);
  let tex = t4.xyz;
  // Outside the volume. Not always black: standalone PET is read as inverted grey on WHITE, so a
  // black letterbox would invert the figure/ground around the image and bury the annotations.
  // With a slab we must ask the SLAB whether anything was hit \u2014 an oblique MIP has plenty of rays
  // whose centre sample misses the volume while the slab still crosses it.
  let slab = sample_slab(ras);
  if (!slab.hit) { return vec4<f32>(srgb2physical(u.bgColor.rgb), 1.0); }
  let val = slab.value;
  let win = max(u.params.x, 1e-6);
  let g = clamp((val - (u.params.y - win * 0.5)) / win, 0.0, 1.0);
  var col = vec3<f32>(g);
  if (u.size.w > 0.5) { col = textureLoad(t_lut, vec2<i32>(i32(g * 255.0), 0), 0).rgb; }
  // \u2500\u2500 foreground layer (Slicer's vtkImageBlend semantics per compositing mode) \u2500\u2500
  if (u.fgParams.z > 0.0) {
    // The foreground is composited through the SAME slab as the background, with its own mode:
    // a thick PET/CT slab normally wants MEAN on the CT (to suppress noise) and MAX on the PET
    // (so a small avid node inside the slab is not averaged away). Thickening only the CT would
    // misrepresent where the uptake is.
    let fs = sample_slab_tex(ras, u.p2tFg, true, i32(u.slab.w + 0.5));
    if (fs.hit) {
      let fv = fs.value;
      let fwin = max(u.fgParams.x, 1e-6);
      let fg = clamp((fv - (u.fgParams.y - fwin * 0.5)) / fwin, 0.0, 1.0);
      var fcol = vec3<f32>(fg);
      // The foreground LUT's ALPHA is a per-value opacity ramp multiplied into the layer opacity.
      // PET/CT fusion needs it: a hot-metal ramp is black at low uptake, so a constant alpha
      // washes the CT toward black everywhere the PET is cold. A ramp that is transparent at low
      // SUV and opaque at high SUV is the convention every clinical viewer uses (OHIF expresses
      // the same thing as colormap opacity control points). Every existing colour table has
      // alpha 255 throughout, so this is a no-op for them.
      var fa = 1.0;
      if (u.labelParams.z > 0.5) {
        let ftex = textureLoad(t_lut, vec2<i32>(i32(fg * 255.0), 1), 0);
        fcol = ftex.rgb;
        fa = ftex.a;
      }
      let a = u.fgParams.z * fa;
      let mode = i32(u.fgParams.w + 0.5);
      if (mode == 0) { col = mix(col, fcol, a); }                       // alpha: fg over bg
      else if (mode == 1) { col = mix(fcol, col, a); }                  // reverse alpha: bg over fg
      else if (mode == 2) { col = clamp(col + fcol * a, vec3<f32>(0.0), vec3<f32>(1.0)); }   // add
      else { col = clamp(col - fcol * a, vec3<f32>(0.0), vec3<f32>(1.0)); }                   // subtract
    }
  }
  // \u2500\u2500 label layer: integer label -> colour table entry, blended at labelOpacity (label 0 = transparent) \u2500\u2500
  if (u.labelParams.x > 0.0) {
    let tl = (u.p2tLabel * vec4<f32>(ras, 1.0)).xyz;
    if (all(tl >= vec3<f32>(0.0)) && all(tl <= vec3<f32>(1.0))) {
      let lv = i32(textureSampleLevel(t_labelVol, s_nn, tl, 0.0).r + 0.5);
      let nEntries = i32(u.labelParams.y);
      if (lv > 0 && lv < nEntries) {
        let lc = textureLoad(t_labelLut, vec2<i32>(lv, 0), 0);
        col = mix(col, lc.rgb, clamp(lc.a * u.labelParams.x, 0.0, 1.0));
      }
    }
  }
  // Slicer-style 2D segmentation: a semi-transparent per-voxel FILL plus a brighter boundary
  // OUTLINE, with independent opacities (params.z = fill, params.w = outline). The outline is
  // screen-space (constant pixel width under zoom), drawn in the segment's own colour along its
  // inner edge \u2014 at both label\u2194label and label\u2194background boundaries.
  //
  // Each label layer composites over the one below, so a voxel claimed by two segments comes out
  // MORE OPAQUE than either alone (1-(1-a1)(1-a2)) and in the blend of their colours \u2014 which is
  // how an overlap reads as an overlap rather than as whichever segment was decoded last. Each
  // layer is also edge-tested on its OWN labels, so every segment keeps its own contour through
  // the region it shares; the contours blend only where they coincide.
  let nL = max(i32(u.size.z), 1);
  let w = max(u.uvec.w, 1.0);
  let du = u.uvec.xyz / u.size.x * w;     // w px right, in RAS
  let dv = u.vvec.xyz / u.size.y * w;     // w px up
  let dd = 0.70710678;                    // diagonals at the same distance
  var fillC = vec3<f32>(0.0); var fillA = 0.0;   // premultiplied
  var edgeC = vec3<f32>(0.0); var edgeA = 0.0;
  for (var l = 0; l < nL; l = l + 1) {
    let ov = ov_layer(tex, l);
    if (ov.a <= 0.0) { continue; }                 // segment hidden, or no label in this layer
    // The display alpha is folded in PER LAYER, before compositing \u2014 that is what makes an
    // overlap more opaque: one layer gives exactly a, two give 1-(1-a)^2.
    let fa = clamp(ov.a * u.params.z, 0.0, 1.0);
    fillC = ov.rgb * fa + fillC * (1.0 - fa);
    fillA = fa + fillA * (1.0 - fa);
    if (u.params.w <= 0.0) { continue; }
    // The contour is the band of voxels within w SCREEN pixels of a boundary, so it keeps the
    // same visual weight at every zoom. Eight neighbours, not four: at four, a boundary running
    // diagonally is only sampled across its corners and the line thins and breaks up as w grows.
    // A neighbour is a DIFFERENT segment iff its overlay texel differs at all. The overlay is
    // sampled NEAREST from a crisp per-voxel bake, so every texel is an exact palette entry and
    // an exact comparison is the label test: two touching segments whose colours happen to be
    // close still get a boundary, where a distance threshold used to merge them into one blob.
    // A hidden segment (palette alpha 0) differs from a visible neighbour, so the visible one
    // keeps its contour there; and its own voxels have ov.a = 0, so it draws nothing itself.
    let n0 = ov_at(ras + du, l); let n1 = ov_at(ras - du, l);
    let n2 = ov_at(ras + dv, l); let n3 = ov_at(ras - dv, l);
    let n4 = ov_at(ras + (du + dv) * dd, l); let n5 = ov_at(ras + (du - dv) * dd, l);
    let n6 = ov_at(ras - (du + dv) * dd, l); let n7 = ov_at(ras - (du - dv) * dd, l);
    if (any(n0 != ov) || any(n1 != ov) || any(n2 != ov) || any(n3 != ov) ||
        any(n4 != ov) || any(n5 != ov) || any(n6 != ov) || any(n7 != ov)) {
      let ea = clamp(ov.a * u.params.w, 0.0, 1.0);
      edgeC = ov.rgb * ea + edgeC * (1.0 - ea);
      edgeA = ea + edgeA * (1.0 - ea);
    }
  }
  // Fill first, then the contours over it (the contour of a segment reads over its own fill and
  // over anything it overlaps).
  if (fillA > 0.0) { col = mix(col, fillC / fillA, fillA); }
  if (edgeA > 0.0) { col = mix(col, edgeC / edgeA, edgeA); }
  return vec4<f32>(srgb2physical(col), 1.0);
}
`
);
var BASES = {
  axial: { uDir: [-1, 0, 0], vDir: [0, 1, 0], nDir: [0, 0, 1] },
  coronal: { uDir: [-1, 0, 0], vDir: [0, 0, 1], nDir: [0, 1, 0] },
  sagittal: { uDir: [0, -1, 0], vDir: [0, 0, 1], nDir: [1, 0, 0] }
};
var dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
var SliceRenderer = class {
  dev;
  format;
  pipeline;
  sampler;
  nnSampler;
  ubuf;
  u = new Float32Array(88);
  // p2t(16) origin(4) uvec(4) vvec(4) params(4) size(4) | p2tFg(16) fgParams(4) p2tLabel(16) labelParams(4) bgColor(4)
  bind;
  // Adaptive downsample (moving frames): render the reslice into a low-res target, then bilinear-blit
  // it up to the view — the 2D analogue of SceneRenderer.renderUpscaled. Lets a slice cell degrade
  // resolution under load to keep interactive latency low, snapping back to native when settled.
  blitPipeline;
  lowTex;
  lowView;
  lowW = 0;
  lowH = 0;
  blitBind;
  overlay;
  labels;
  palette;
  scalarTex;
  fgTex;
  lutTex;
  // 256x2 rgba8: row 0 bg LUT, row 1 fg LUT
  labelVolTex;
  labelLutTex;
  // actual in-plane extents (mm) spanned by the LAST rendered viewport, aspect-corrected so
  // pixels stay isotropic on a non-square view (0 until first render → fall back to the square span).
  uSpanMm = 0;
  vSpanMm = 0;
  // volume geometry + current plane
  p2t = new Float32Array(16);
  rasLo = [-1, -1, -1];
  rasHi = [1, 1, 1];
  orient = "axial";
  offset01 = 0.5;
  // Per-orientation pan (mm along the plane's uDir/vDir) + zoom (1 = fitted). Slicer-style
  // slice navigation: pan translates the in-plane view centre, zoom scales the field of view.
  viewState = {
    axial: { panU: 0, panV: 0, zoom: 1 },
    coronal: { panU: 0, panV: 0, zoom: 1 },
    sagittal: { panU: 0, panV: 0, zoom: 1 }
  };
  cX = [0, 0, 0];
  // in-plane centre of the LAST rendered frame (for viewToTex picking)
  // Optional per-orientation basis override (reslice along a volume's own axes). null = the
  // anatomical preset.
  basisOverride = {};
  constructor(gpu, format = DEFAULT_FORMAT2) {
    this.dev = gpu.device;
    this.format = format;
    const m = this.dev.createShaderModule({ code: SHADER });
    this.pipeline = this.dev.createRenderPipeline({
      layout: "auto",
      vertex: { module: m, entryPoint: "vs_main" },
      fragment: { module: m, entryPoint: "fs_main", targets: [{ format }] },
      primitive: { topology: "triangle-list", cullMode: "none" }
    });
    this.sampler = this.dev.createSampler({ magFilter: "linear", minFilter: "linear", addressModeU: "clamp-to-edge", addressModeV: "clamp-to-edge", addressModeW: "clamp-to-edge" });
    this.nnSampler = this.dev.createSampler({ magFilter: "nearest", minFilter: "nearest", addressModeU: "clamp-to-edge", addressModeV: "clamp-to-edge", addressModeW: "clamp-to-edge" });
    this.ubuf = this.dev.createBuffer({ size: this.u.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.setWindowLevel(255, 127);
    this.setOverlayOpacity(0.55);
  }
  /** 1x1x1 stand-ins so the label-overlay bindings always exist. The pipeline layout is fixed,
   *  so every caller must bind them even when it only wants a plain MPR. */
  emptyLabels;
  emptyPalette;
  noLabels() {
    if (!this.emptyLabels) {
      this.emptyLabels = this.dev.createTexture({ size: [1, 1, 1], dimension: "3d", format: "r8uint", usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
      this.dev.queue.writeTexture({ texture: this.emptyLabels }, new Uint8Array(1), { bytesPerRow: 1, rowsPerImage: 1 }, [1, 1, 1]);
    }
    return this.emptyLabels;
  }
  noPalette() {
    if (!this.emptyPalette) {
      this.emptyPalette = this.dev.createTexture({ size: [256, 2], format: "rgba8unorm", usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
      this.dev.queue.writeTexture({ texture: this.emptyPalette }, new Uint8Array(256 * 2 * 4), { bytesPerRow: 256 * 4 }, [256, 2]);
    }
    return this.emptyPalette;
  }
  emptyScalar;
  noScalar() {
    if (!this.emptyScalar) {
      this.emptyScalar = this.dev.createTexture({ size: [1, 1, 1], dimension: "3d", format: "r32float", usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
      this.dev.queue.writeTexture({ texture: this.emptyScalar }, new Float32Array(1), { bytesPerRow: 4, rowsPerImage: 1 }, [1, 1, 1]);
    }
    return this.emptyScalar;
  }
  emptyLut;
  noLut() {
    if (!this.emptyLut) {
      this.emptyLut = this.dev.createTexture({ size: [256, 2], format: "rgba8unorm", usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
      this.dev.queue.writeTexture({ texture: this.emptyLut }, new Uint8Array(256 * 2 * 4), { bytesPerRow: 256 * 4 }, [256, 2]);
    }
    return this.emptyLut;
  }
  /** Foreground layer: a second scalar volume with its own RAS->texture mapping, W/L, opacity and
   *  compositing mode (Slicer's slice composite node). Pass null to remove. */
  setForeground(tex, p2t, win, lev, opacity, compositing = 0) {
    this.fgTex = tex ?? void 0;
    if (p2t) this.u.set(p2t, 36);
    this.u[52] = win;
    this.u[53] = lev;
    this.u[54] = tex ? opacity : 0;
    this.u[55] = compositing;
    if (this.scalarTex) this.rebind();
  }
  /** Colour LUTs over the W/L ramp for the background (row 0) and foreground (row 1): 256 rgba8 entries
   *  each, or null for the grayscale ramp. */
  setLayerLUTs(bg, fg) {
    if (!bg && !fg) {
      this.lutTex = void 0;
      this.u[35] = 0;
      this.u[58] = 0;
      if (this.scalarTex) this.rebind();
      return;
    }
    if (!this.lutTex) this.lutTex = this.dev.createTexture({ size: [256, 2], format: "rgba8unorm", usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
    const gray = new Uint8Array(256 * 4);
    for (let i = 0; i < 256; i++) {
      gray[i * 4] = gray[i * 4 + 1] = gray[i * 4 + 2] = i;
      gray[i * 4 + 3] = 255;
    }
    this.dev.queue.writeTexture({ texture: this.lutTex, origin: [0, 0] }, bg ?? gray, { bytesPerRow: 256 * 4 }, [256, 1]);
    this.dev.queue.writeTexture({ texture: this.lutTex, origin: [0, 1] }, fg ?? gray, { bytesPerRow: 256 * 4 }, [256, 1]);
    this.u[35] = bg ? 1 : 0;
    this.u[74] = fg ? 1 : 0;
    if (this.scalarTex) this.rebind();
  }
  /** Label layer: a label volume (integer values in a float texture) coloured through a colour table
   *  (rgba8 entries, index = label value), blended at `opacity`. Pass null to remove. */
  setLabelLayer(tex, p2t, table, opacity) {
    this.labelVolTex = tex ?? void 0;
    if (p2t) this.u.set(p2t, 56);
    const n = table ? table.length / 4 : 0;
    if (table && n > 0) {
      if (!this.labelLutTex || this.labelLutTex.width !== n) {
        this.labelLutTex?.destroy();
        this.labelLutTex = this.dev.createTexture({ size: [n, 1], format: "rgba8unorm", usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
      }
      this.dev.queue.writeTexture({ texture: this.labelLutTex }, table, { bytesPerRow: n * 4 }, [n, 1]);
    }
    this.u[72] = tex && table ? opacity : 0;
    this.u[73] = n;
    if (this.scalarTex) this.rebind();
  }
  emptyOverlay;
  transparentOverlay() {
    if (!this.emptyOverlay) {
      this.emptyOverlay = this.dev.createTexture({ size: [1, 1, 1], dimension: "3d", format: "rgba16float", usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
      this.dev.queue.writeTexture({ texture: this.emptyOverlay }, new Uint16Array(4), { bytesPerRow: 8, rowsPerImage: 1 }, [1, 1, 1]);
    }
    return this.emptyOverlay;
  }
  /** Reslice this orientation along an arbitrary RAS basis instead of the anatomical preset.
   *  Pass null to restore. The vectors should be unit length and mutually orthogonal; they are
   *  used verbatim, so the caller owns the display convention for a non-anatomical frame. */
  setBasis(orient, basis) {
    this.basisOverride[orient] = basis;
  }
  /** offset01 (the setPlane scrub coordinate) for a RAS point, along the plane's current normal — the
   *  inverse of what setPlane does internally, so a caller holding a position in mm (a slice node's
   *  centre, a crosshair) can address the same slice for anatomical AND oblique bases. */
  offset01Along(orient, ras) {
    const n = this.basisOf(orient).nDir;
    const { lo, hi } = this.extentAlong(n);
    return Math.max(0, Math.min(1, (dot3(ras, n) - lo) / Math.max(hi - lo, 1e-6)));
  }
  /** Slide a RAS point along the plane's current normal, only if needed, so that its scrub position
   *  lies inside the volume — the mm-space form of setPlane's 0..1 clamp, for a caller stepping a
   *  focus point through the slices of an anatomical OR oblique basis. In-plane coordinates are kept. */
  clampAlongNormal(orient, ras) {
    const n = this.basisOf(orient).nDir;
    const { lo, hi } = this.extentAlong(n);
    const have = dot3(ras, n), want = Math.max(lo, Math.min(hi, have));
    return [ras[0] + n[0] * (want - have), ras[1] + n[1] * (want - have), ras[2] + n[2] * (want - have)];
  }
  basisOf(orient) {
    return this.basisOverride[orient] ?? BASES[orient];
  }
  /** Extent of the volume's RAS bounding box projected onto a direction — the generalisation
   *  of "rasHi[axis] - rasLo[axis]" to an oblique axis. Reduces to exactly that for the
   *  anatomical bases, since projecting an axis-aligned box on its own axis is the axis span. */
  extentAlong(d) {
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < 8; i++) {
      const c = [
        i & 1 ? this.rasHi[0] : this.rasLo[0],
        i & 2 ? this.rasHi[1] : this.rasLo[1],
        i & 4 ? this.rasHi[2] : this.rasLo[2]
      ];
      const t = dot3(c, d);
      if (t < lo) lo = t;
      if (t > hi) hi = t;
    }
    return { lo, hi };
  }
  /** Volume geometry: patientToTexture (RAS->tex[0,1], encodes ijkToRAS) + the RAS
   *  bounding box (for plane extents/scrub range). Get both from the ImageField. */
  setVolume(p2t, rasLo, rasHi) {
    this.p2t = p2t;
    this.rasLo = rasLo;
    this.rasHi = rasHi;
    this.u.set(p2t, 0);
  }
  /** Set the grayscale scalar (r32float 3d) and, optionally, a colored overlay
   *  (rgba16float 3d) — which MUST share the same geometry (ijkToRAS/dims) so the
   *  same RAS->tex mapping addresses both. Omit overlay for a plain MPR. */
  setTextures(scalar, overlay) {
    this.overlay = overlay ?? this.transparentOverlay();
    this.scalarTex = scalar;
    this.rebind();
  }
  /** Colour the overlay from a u8 label volume + the 256x2 palette (row 1 = colour/opacity),
   *  instead of a pre-coloured rgba volume. Same geometry requirement as setTextures. Pass
   *  nulls to go back to the rgba overlay. */
  setLabelOverlay(labels, palette, layers = 1) {
    this.labels = labels ?? void 0;
    this.palette = palette ?? void 0;
    this.u[34] = labels && palette ? Math.max(1, layers) : 0;
    if (this.scalarTex) this.rebind();
  }
  rebind() {
    if (!this.scalarTex) return;
    this.bind = this.dev.createBindGroup({
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.ubuf } },
        { binding: 1, resource: this.sampler },
        { binding: 2, resource: this.scalarTex.createView() },
        { binding: 3, resource: (this.overlay ?? this.transparentOverlay()).createView() },
        { binding: 4, resource: this.nnSampler },
        { binding: 5, resource: (this.labels ?? this.noLabels()).createView() },
        { binding: 6, resource: (this.palette ?? this.noPalette()).createView() },
        { binding: 7, resource: (this.fgTex ?? this.noScalar()).createView() },
        { binding: 8, resource: (this.lutTex ?? this.noLut()).createView() },
        { binding: 9, resource: (this.labelVolTex ?? this.noScalar()).createView() },
        { binding: 10, resource: (this.labelLutTex ?? this.noPalette()).createView() }
      ]
    });
  }
  // Uniform float layout: p2t[0..15] origin[16..19] uvec[20..23] vvec[24..27] params[28..31] size[32..35]
  /** Select the anatomical plane and scrub position (0..1 along the plane normal, RAS bbox). */
  setPlane(orient, offset01) {
    this.orient = orient;
    this.offset01 = Math.max(0, Math.min(1, offset01));
  }
  setWindowLevel(win, lev) {
    this.u[28] = win;
    this.u[29] = lev;
  }
  /** Colour shown outside the volume (the isotropic-mm letterbox). Default black. Set it to white
   *  for a standalone PET panel, which is read as inverted grey on white. */
  setBackground(r, g, b) {
    this.u[76] = r;
    this.u[77] = g;
    this.u[78] = b;
    this.u[79] = 1;
  }
  /** Thick-slab compositing through the background volume.
   *
   *  `thicknessMm` 0 (or mode "single") is an ordinary one-sample slice. `mode` follows the
   *  conventional projections: "max" is a MIP, "mean" an average-intensity projection (the usual
   *  choice for thin CT slabs), "min" a MinIP. `steps` defaults to roughly one sample per
   *  half-millimetre, clamped, which is dense enough not to alias a 4 mm PET grid. */
  setSlab(thicknessMm, mode = "mean", steps, fgMode = mode) {
    const t = Math.max(0, thicknessMm);
    const code = (x) => t <= 0 || x === "single" ? 0 : x === "max" ? 1 : x === "mean" ? 2 : 3;
    const m = code(mode);
    const n = m === 0 ? 1 : Math.max(2, Math.min(512, steps ?? Math.ceil(t * 2) + 1));
    this.u[80] = t;
    this.u[81] = m;
    this.u[82] = n;
    this.u[83] = code(fgMode);
  }
  /** Current slab thickness in mm (0 = single slice). */
  slabThicknessMm() {
    return this.u[81] > 0 ? this.u[80] : 0;
  }
  /** Overlay FILL opacity (per-voxel coloured regions). 0 hides the fill. */
  setOverlayOpacity(o) {
    this.u[30] = o;
  }
  /** Overlay OUTLINE opacity (boundary line, composited over the fill). 0 hides the outline. */
  setOutlineOpacity(o) {
    this.u[31] = o;
  }
  /** Convenience toggle: outline on (opacity 1) / off (0). Composites over the fill. */
  setOverlayOutline(on) {
    this.u[31] = on ? 1 : 0;
  }
  /** Overlay outline width, in SCREEN pixels (constant under zoom). Rides in uvec.w, which the
   *  per-frame uniform update writes alongside the view vectors. */
  setOutlineWidth(px) {
    this.outlineWidth = Math.max(1, px);
  }
  outlineWidth = 2;
  /** Physical size (mm) of the square view for the current plane (isotropic, letterboxed).
   *  Matches Slicer's FitSliceToBackground: the field of view is exactly the volume's
   *  extent along the limiting in-plane axis — NO extra margin. (Verified against
   *  Slicer: Red FOV=[891.78,256] at viewport 634x182 -> vertical FOV == the 256mm
   *  A-extent, horizontal follows viewport aspect.) */
  viewSpanMm() {
    const b = this.basisOf(this.orient);
    const u = this.extentAlong(b.uDir), v = this.extentAlong(b.vDir);
    return Math.max(u.hi - u.lo, v.hi - v.lo);
  }
  /** The fitted in-plane extent (mm) used for a given orientation — the value directly
   *  comparable to a Slicer slice node's fitted fieldOfView. */
  spanMmFor(orient) {
    const prev = this.orient;
    this.orient = orient;
    const s = this.viewSpanMm();
    this.orient = prev;
    return s;
  }
  /** Letterbox fit at zoom=1 (Slicer's FitSliceToVolume): the in-plane FOV (uS0×vS0) that
   *  exactly contains the slice's bounding box in a viewport of the given aspect — the whole
   *  slice is visible and the LIMITING axis touches the window edge (so the largest fitting
   *  axis fills the window, no needless margin). Replaces the old max(uExt,vExt) span, which
   *  under-zoomed whenever the larger extent wasn't on the viewport's limiting axis. */
  fitUV(orient, aspectWH) {
    const b = this.basisOf(orient);
    const u = this.extentAlong(b.uDir), v = this.extentAlong(b.vDir);
    const uExt = u.hi - u.lo, vExt = v.hi - v.lo;
    const uS0 = Math.max(uExt, vExt * aspectWH);
    return { uS0, vS0: uS0 / aspectWH };
  }
  /** The complete in-plane view frame for an orientation at a given viewport aspect, folding
   *  in pan (mm along uDir/vDir) + zoom. Single source of truth shared by drawInto, rasToView,
   *  viewToRas — so the rendered image and the markup projection stay pixel-aligned under
   *  pan/zoom. Returns the plane centre `c` (RAS, incl. scrub offset + pan) and the half-... no:
   *  uS/vS are the FULL in-plane extents mapped across the viewport width/height. */
  frameFor(orient, offset01, aspectWH) {
    const b = this.basisOf(orient);
    const vs = this.viewState[orient];
    const { uS0, vS0 } = this.fitUV(orient, aspectWH);
    const uS = uS0 / vs.zoom, vS = vS0 / vs.zoom;
    const c = [(this.rasLo[0] + this.rasHi[0]) / 2, (this.rasLo[1] + this.rasHi[1]) / 2, (this.rasLo[2] + this.rasHi[2]) / 2];
    const nx = this.extentAlong(b.nDir);
    const want = nx.lo + Math.max(0, Math.min(1, offset01)) * (nx.hi - nx.lo);
    const have = dot3(c, b.nDir);
    c[0] += b.nDir[0] * (want - have);
    c[1] += b.nDir[1] * (want - have);
    c[2] += b.nDir[2] * (want - have);
    c[0] += b.uDir[0] * vs.panU + b.vDir[0] * vs.panV;
    c[1] += b.uDir[1] * vs.panU + b.vDir[1] * vs.panV;
    c[2] += b.uDir[2] * vs.panU + b.vDir[2] * vs.panV;
    return { b, c, uS, vS };
  }
  /** Zoom factor for an orientation (1 = fitted). */
  zoom(orient) {
    return this.viewState[orient].zoom;
  }
  /** Pan the in-plane view by a pixel delta (drag): the anatomy under the cursor follows it. */
  panByPixels(orient, dxPx, dyPx, w, h) {
    const z = this.viewState[orient].zoom;
    const { uS0, vS0 } = this.fitUV(orient, w / h);
    const uS = uS0 / z, vS = vS0 / z;
    this.viewState[orient].panU -= dxPx / w * uS;
    this.viewState[orient].panV += dyPx / h * vS;
  }
  /** Zoom by `factor` (>1 zooms in) about a pivot (u,v in [0,1]); the pivot point stays fixed. */
  zoomAbout(orient, factor, pu, pv, w, h) {
    const vs = this.viewState[orient];
    const { uS0, vS0 } = this.fitUV(orient, w / h);
    const z = Math.max(0.2, Math.min(50, vs.zoom * factor));
    vs.panU += (pu - 0.5) * (uS0 / vs.zoom - uS0 / z);
    vs.panV += (0.5 - pv) * (vS0 / vs.zoom - vS0 / z);
    vs.zoom = z;
  }
  /** Reset pan/zoom for an orientation to the fitted view. */
  resetView(orient) {
    this.viewState[orient] = { panU: 0, panV: 0, zoom: 1 };
  }
  /** Centre the in-plane view on `centerRAS` WITHOUT touching zoom — move the view, don't refit it.
   *  setMirrorFrame sets both because it mirrors a slice node's centre AND field of view; an app
   *  that is following a target from one place to another wants only the pan. */
  recenter(orient, centerRAS) {
    const b = this.basisOf(orient);
    const volC = [(this.rasLo[0] + this.rasHi[0]) / 2, (this.rasLo[1] + this.rasHi[1]) / 2, (this.rasLo[2] + this.rasHi[2]) / 2];
    const d = [centerRAS[0] - volC[0], centerRAS[1] - volC[1], centerRAS[2] - volC[2]];
    const vs = this.viewState[orient];
    vs.panU = d[0] * b.uDir[0] + d[1] * b.uDir[1] + d[2] * b.uDir[2];
    vs.panV = d[0] * b.vDir[0] + d[1] * b.vDir[1] + d[2] * b.vDir[2];
  }
  /** Snapshot per-orientation pan+zoom (e.g. to persist a view across reloads). */
  getViewState() {
    return structuredClone(this.viewState);
  }
  /** Restore a (possibly partial) snapshot from getViewState(). */
  setViewState(vs) {
    for (const k of Object.keys(vs)) {
      const v = vs[k];
      if (v && Number.isFinite(v.zoom) && v.zoom > 0) this.viewState[k] = { ...v };
    }
  }
  /** Mirror Slicer's in-plane navigation for an orientation: drive pan + zoom from the slice
   *  node's RAS centre and field of view (mm). zoom = extent/FOV on the limiting axis (== 1 when
   *  Slicer is fitted, per FitSliceToBackground's no-margin fit), so SlicerLive tracks Slicer's
   *  zoom proportionally; pan is the centre's offset from the volume centre projected onto the
   *  plane's in-plane axes. The out-of-plane offset is applied separately via setPlane. */
  setMirrorFrame(orient, centerRAS, fovX, fovY) {
    const b = this.basisOf(orient);
    const aspect = fovX / Math.max(fovY, 1e-6);
    const { uS0 } = this.fitUV(orient, aspect);
    const zoom = Math.max(1e-3, uS0 / Math.max(fovX, 1e-6));
    const volC = [(this.rasLo[0] + this.rasHi[0]) / 2, (this.rasLo[1] + this.rasHi[1]) / 2, (this.rasLo[2] + this.rasHi[2]) / 2];
    const d = [centerRAS[0] - volC[0], centerRAS[1] - volC[1], centerRAS[2] - volC[2]];
    const panU = d[0] * b.uDir[0] + d[1] * b.uDir[1] + d[2] * b.uDir[2];
    const panV = d[0] * b.vDir[0] + d[1] * b.vDir[1] + d[2] * b.vDir[2];
    this.viewState[orient] = { panU, panV, zoom };
  }
  /** The current pan/zoom of a plane expressed the way Slicer's slice node stores it: in-plane centre
   *  (RAS, without the out-of-plane offset which the caller owns) + field of view (mm) — the inverse
   *  of setMirrorFrame, so a local pan/zoom can be written back to the app as a slice frame. */
  mirrorFrame(orient, aspectWH) {
    const b = this.basisOf(orient);
    const st = this.viewState[orient];
    const { uS0, vS0 } = this.fitUV(orient, aspectWH);
    const fovX = uS0 / st.zoom, fovY = vS0 / st.zoom;
    const volC = [(this.rasLo[0] + this.rasHi[0]) / 2, (this.rasLo[1] + this.rasHi[1]) / 2, (this.rasLo[2] + this.rasHi[2]) / 2];
    const centerRAS = [
      volC[0] + b.uDir[0] * st.panU + b.vDir[0] * st.panV,
      volC[1] + b.uDir[1] * st.panU + b.vDir[1] * st.panV,
      volC[2] + b.uDir[2] * st.panU + b.vDir[2] * st.panV
    ];
    return { centerRAS, fovX, fovY };
  }
  /** Map a view (u,v) in [0,1] (y down) to normalized texture coords for the current
   *  plane — for click picking. Returns the tex coord; the caller converts to IJK via
   *  ijk = tex*dims - 0.5. Anisotropy/rotation are handled by the same p2t the shader uses. */
  viewToTex(u, v) {
    const b = this.basisOf(this.orient);
    const uS = this.uSpanMm || this.viewSpanMm();
    const vS = this.vSpanMm || this.viewSpanMm();
    const c = this.cX;
    const ras = [
      c[0] + b.uDir[0] * (u - 0.5) * uS + b.vDir[0] * (0.5 - v) * vS,
      c[1] + b.uDir[1] * (u - 0.5) * uS + b.vDir[1] * (0.5 - v) * vS,
      c[2] + b.uDir[2] * (u - 0.5) * uS + b.vDir[2] * (0.5 - v) * vS
    ];
    return applyMat4(this.p2t, ras);
  }
  /** Project a RAS point onto a plane's view: returns u,v in [0,1] (y down, matching the
   *  rendered pixels for a viewport of aspect w/h) and the signed distance (mm) from the
   *  point to the plane along its normal. Inverse of viewToTex; used to place 2D markup
   *  glyphs and hit-test clicks on them. */
  rasToView(orient, offset01, ras, aspectWH) {
    const { b, c, uS, vS } = this.frameFor(orient, offset01, aspectWH);
    const d = [ras[0] - c[0], ras[1] - c[1], ras[2] - c[2]];
    const u = 0.5 + (d[0] * b.uDir[0] + d[1] * b.uDir[1] + d[2] * b.uDir[2]) / uS;
    const v = 0.5 - (d[0] * b.vDir[0] + d[1] * b.vDir[1] + d[2] * b.vDir[2]) / vS;
    return { u, v, distMm: dot3(d, b.nDir) };
  }
  /** Map a view (u,v in [0,1], y down) on a plane back to a RAS point ON that plane —
   *  the exact inverse of rasToView (same pan/zoom/aspect). Used to drag a 2D markup:
   *  the point lands on the current slice (its out-of-plane coord becomes the plane offset). */
  viewToRas(orient, offset01, u, v, aspectWH) {
    const { b, c, uS, vS } = this.frameFor(orient, offset01, aspectWH);
    const du = (u - 0.5) * uS, dv = (0.5 - v) * vS;
    return [
      c[0] + b.uDir[0] * du + b.vDir[0] * dv,
      c[1] + b.uDir[1] * du + b.vDir[1] * dv,
      c[2] + b.uDir[2] * du + b.vDir[2] * dv
    ];
  }
  drawInto(view, w, h) {
    const { b, c, uS, vS } = this.frameFor(this.orient, this.offset01, w / h);
    this.uSpanMm = uS;
    this.vSpanMm = vS;
    this.cX = c;
    this.u.set(this.p2t, 0);
    this.u[16] = c[0];
    this.u[17] = c[1];
    this.u[18] = c[2];
    this.u[19] = 0;
    this.u[20] = b.uDir[0] * uS;
    this.u[21] = b.uDir[1] * uS;
    this.u[22] = b.uDir[2] * uS;
    this.u[23] = this.outlineWidth;
    this.u[24] = b.vDir[0] * vS;
    this.u[25] = b.vDir[1] * vS;
    this.u[26] = b.vDir[2] * vS;
    this.u[27] = 0;
    this.u[32] = w;
    this.u[33] = h;
    this.u[84] = b.nDir[0];
    this.u[85] = b.nDir[1];
    this.u[86] = b.nDir[2];
    this.u[87] = 0;
    this.dev.queue.writeBuffer(this.ubuf, 0, this.u);
    const enc = this.dev.createCommandEncoder();
    const pass = enc.beginRenderPass({ colorAttachments: [{ view, loadOp: "clear", storeOp: "store", clearValue: { r: 0, g: 0, b: 0, a: 1 } }] });
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.bind);
    pass.draw(3);
    pass.end();
    this.dev.queue.submit([enc.finish()]);
  }
  renderToView(view, w, h) {
    this.drawInto(view, w, h);
  }
  /** Bilinear-blit pipeline (fullscreen triangle) that upsamples the low-res reslice to the view. */
  ensureBlit() {
    if (this.blitPipeline) return;
    const m = this.dev.createShaderModule({
      code: (
        /* wgsl */
        `
struct VO { @builtin(position) pos: vec4<f32>, @location(0) uv: vec2<f32> };
@vertex fn vs(@builtin(vertex_index) i: u32) -> VO {
  var p = array<vec2<f32>, 3>(vec2<f32>(-1.0, -1.0), vec2<f32>(3.0, -1.0), vec2<f32>(-1.0, 3.0));
  var o: VO; o.pos = vec4<f32>(p[i], 0.0, 1.0);
  o.uv = vec2<f32>((p[i].x + 1.0) * 0.5, (1.0 - p[i].y) * 0.5); return o;
}
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var samp: sampler;
@fragment fn fs(in: VO) -> @location(0) vec4<f32> { return textureSample(src, samp, in.uv); }`
      )
    });
    this.blitPipeline = this.dev.createRenderPipeline({
      layout: "auto",
      vertex: { module: m, entryPoint: "vs" },
      fragment: { module: m, entryPoint: "fs", targets: [{ format: this.format }] },
      primitive: { topology: "triangle-list", cullMode: "none" }
    });
  }
  ensureLow(w, h) {
    this.ensureBlit();
    if (this.lowTex && this.lowW === w && this.lowH === h) return;
    this.lowTex?.destroy();
    this.lowTex = this.dev.createTexture({ size: [w, h], format: this.format, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
    this.lowView = this.lowTex.createView();
    this.lowW = w;
    this.lowH = h;
    this.blitBind = this.dev.createBindGroup({
      layout: this.blitPipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: this.lowView }, { binding: 1, resource: this.sampler }]
    });
  }
  /** Adaptive (moving-frame) render: reslice at `rw×rh` into an off-screen target, then bilinear-blit
   *  up to the `vw×vh` view. Single frame, no accumulation — use while interacting; call renderToView
   *  (native) when the view settles. At rw==vw/rh==vh this is a native render plus a pass-through blit. */
  renderUpscaled(view, rw, rh, vw, vh) {
    if (rw >= vw && rh >= vh) {
      this.drawInto(view, vw, vh);
      return;
    }
    this.ensureLow(rw, rh);
    this.drawInto(this.lowView, rw, rh);
    const enc = this.dev.createCommandEncoder();
    const pass = enc.beginRenderPass({ colorAttachments: [{ view, loadOp: "clear", storeOp: "store", clearValue: { r: 0, g: 0, b: 0, a: 1 } }] });
    pass.setPipeline(this.blitPipeline);
    pass.setBindGroup(0, this.blitBind);
    pass.draw(3);
    pass.end();
    this.dev.queue.submit([enc.finish()]);
  }
  async renderToRGBA(w, h) {
    const target = this.dev.createTexture({ size: [w, h], format: this.format, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
    this.drawInto(target.createView(), w, h);
    const bpr = Math.ceil(w * 4 / 256) * 256;
    const buf = this.dev.createBuffer({ size: bpr * h, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const enc = this.dev.createCommandEncoder();
    enc.copyTextureToBuffer({ texture: target }, { buffer: buf, bytesPerRow: bpr, rowsPerImage: h }, [w, h]);
    this.dev.queue.submit([enc.finish()]);
    await buf.mapAsync(GPUMapMode.READ);
    const padded = new Uint8Array(buf.getMappedRange());
    const out = new Uint8Array(w * h * 4);
    for (let y = 0; y < h; y++) out.set(padded.subarray(y * bpr, y * bpr + w * 4), y * w * 4);
    buf.unmap();
    target.destroy();
    buf.destroy();
    return out;
  }
};

// ../../../var/folders/19/4p5m1b9j5k9f7qybvc64fbb454krph/T/tmp.kybDx5XIfL/render/slice-interactor.ts
var NORMAL = {
  axial: { axis: 2, sign: 1 },
  // sliceToRAS col2 = +S
  coronal: { axis: 1, sign: 1 },
  // sliceToRAS col2 = +A
  sagittal: { axis: 0, sign: -1 }
  // sliceToRAS col2 = -R
};
function ijkAxisForRasAxis(ijkToRAS, rasAxis) {
  let best = 0, bestMag = -1;
  for (let c = 0; c < 3; c++) {
    const mag = Math.abs(ijkToRAS[rasAxis * 4 + c]);
    if (mag > bestMag) {
      bestMag = mag;
      best = c;
    }
  }
  return best;
}
function sliceSpacingFor(orient, ijkToRAS) {
  const n = NORMAL[orient].axis;
  const a = ijkAxisForRasAxis(ijkToRAS, n);
  return Math.hypot(ijkToRAS[a], ijkToRAS[4 + a], ijkToRAS[8 + a]);
}

// ../../../var/folders/19/4p5m1b9j5k9f7qybvc64fbb454krph/T/tmp.kybDx5XIfL/logic/slice-logic.ts
var IN_PLANE = {
  axial: [0, 1],
  // R (horizontal), A (vertical)
  coronal: [0, 2],
  // R, S
  sagittal: [1, 2]
  // A, S
};
function fitFovToVolume(orient, rasLo, rasHi, ijkToRAS, viewW, viewH) {
  const [rx, cy] = IN_PLANE[orient];
  const ex = Math.abs(rasHi[rx] - rasLo[rx]);
  const ey = Math.abs(rasHi[cy] - rasLo[cy]);
  const slab = sliceSpacingFor(orient, ijkToRAS);
  let fovX, fovY;
  if (viewH > viewW) {
    const px = ex / viewW;
    fovX = ex;
    fovY = px * viewH;
  } else {
    const px = ey / viewH;
    fovY = ey;
    fovX = px * viewW;
  }
  return [fovX, fovY, slab];
}
function reformatSliceToRAS(orient, center) {
  const [cx, cy, cz] = center;
  switch (orient) {
    case "axial":
      return [1, 0, 0, cx, 0, 1, 0, cy, 0, 0, 1, cz, 0, 0, 0, 1];
    case "sagittal":
      return [0, 0, 1, cx, 1, 0, 0, cy, 0, 1, 0, cz, 0, 0, 0, 1];
    case "coronal":
      return [1, 0, 0, cx, 0, 0, 1, cy, 0, 1, 0, cz, 0, 0, 0, 1];
  }
}

// ../../../var/folders/19/4p5m1b9j5k9f7qybvc64fbb454krph/T/tmp.kybDx5XIfL/logic/link.ts
var axis = (m, i) => {
  const v = [m[i], m[4 + i], m[8 + i]];
  const L = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / L, v[1] / L, v[2] / L];
};
function isOrientationMatching(a, b, tol = 1e-3) {
  for (let i = 0; i < 3; i++) {
    const va = axis(a, i), vb = axis(b, i);
    if (Math.abs(va[0] - vb[0]) > tol || Math.abs(va[1] - vb[1]) > tol || Math.abs(va[2] - vb[2]) > tol) return false;
  }
  return true;
}
function broadcastSlice(source, others, flags) {
  const set = new Set(flags);
  const vg = source.viewGroup ?? 0;
  const out = /* @__PURE__ */ new Map();
  for (const o of others) {
    if (o.name === source.name || (o.viewGroup ?? 0) !== vg) continue;
    const u = {};
    if (set.has("SliceToRAS") && isOrientationMatching(source.sliceToRAS, o.sliceToRAS)) u.sliceToRAS = source.sliceToRAS.slice();
    if (set.has("Orientation")) u.sliceToRAS = source.sliceToRAS.slice();
    if (set.has("FieldOfView")) u.fieldOfView = [source.fieldOfView[0], source.fieldOfView[0] * o.fieldOfView[1] / o.fieldOfView[0], o.fieldOfView[2]];
    if (u.sliceToRAS || u.fieldOfView) out.set(o.name, u);
  }
  return out;
}

// ../../../var/folders/19/4p5m1b9j5k9f7qybvc64fbb454krph/T/tmp.kybDx5XIfL/logic/markups/placer.ts
var POINTS_NEEDED = {
  fiducial: 1,
  line: 2,
  angle: 3,
  plane: 3,
  roi: 2,
  curve: Infinity,
  closedCurve: Infinity
};
var DEFAULT_COLOR = [1, 0.85, 0.2, 1];
function newMarkupNode(id, markupType, first, opts = {}) {
  const source = { mrmlClass: MRML_CLASS[markupType] };
  return {
    type: "markup",
    id,
    name: opts.name ?? defaultName(markupType),
    markupType,
    frame: "RAS",
    controlPoints: [{ position: first, label: pointLabel(markupType, 0) }],
    color: opts.color ?? DEFAULT_COLOR,
    glyphScale: 3,
    visible: true,
    locked: false,
    refs: {},
    source,
    origin: { local: true }
  };
}
function placeClick(markupType, node, ras, newId) {
  if (!node) {
    const complete2 = POINTS_NEEDED[markupType] <= 1;
    return { ops: [{ op: "put", id: newId, node: newMarkupNode(newId, markupType, ras) }], complete: complete2, nodeId: newId };
  }
  const cps = (node.controlPoints ?? []).slice();
  const next = [...cps, { position: ras, label: pointLabel(markupType, cps.length) }];
  const complete = next.length >= POINTS_NEEDED[markupType];
  return { ops: [{ op: "patch", id: node.id, path: "#/controlPoints", value: next }], nodeId: node.id, complete };
}
function removeControlPointOp(node, index) {
  const cps = (node.controlPoints ?? []).slice();
  if (index < 0 || index >= cps.length || cps.length <= 1) return null;
  cps.splice(index, 1);
  return { op: "patch", id: node.id, path: "#/controlPoints", value: cps };
}
function defaultName(t) {
  return { fiducial: "F", line: "L", angle: "A", curve: "C", closedCurve: "CC", plane: "P", roi: "R" }[t];
}
function pointLabel(t, i) {
  return `${defaultName(t)}-${i + 1}`;
}
var MRML_CLASS = {
  fiducial: "vtkMRMLMarkupsFiducialNode",
  line: "vtkMRMLMarkupsLineNode",
  angle: "vtkMRMLMarkupsAngleNode",
  curve: "vtkMRMLMarkupsCurveNode",
  closedCurve: "vtkMRMLMarkupsClosedCurveNode",
  plane: "vtkMRMLMarkupsPlaneNode",
  roi: "vtkMRMLMarkupsROINode"
};

// ../../../var/folders/19/4p5m1b9j5k9f7qybvc64fbb454krph/T/tmp.kybDx5XIfL/logic/markups/measurements.ts
var sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
var dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
var norm = (a) => Math.hypot(a[0], a[1], a[2]);
function distance(a, b) {
  return norm(sub(a, b));
}
function polylineLength(points, closed = false) {
  if (points.length < 2) return 0;
  let L = 0;
  for (let i = 1; i < points.length; i++) L += distance(points[i], points[i - 1]);
  if (closed && points.length > 2) L += distance(points[0], points[points.length - 1]);
  return L;
}
function angleDeg(p0, p1, p2) {
  const a = sub(p0, p1), b = sub(p2, p1);
  const la = norm(a), lb = norm(b);
  if (la === 0 || lb === 0) return 0;
  const c = Math.max(-1, Math.min(1, dot(a, b) / (la * lb)));
  return Math.acos(c) * 180 / Math.PI;
}
function polygonArea(points) {
  if (points.length < 3) return 0;
  let nx = 0, ny = 0, nz = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i], b = points[(i + 1) % points.length];
    nx += (a[1] - b[1]) * (a[2] + b[2]);
    ny += (a[2] - b[2]) * (a[0] + b[0]);
    nz += (a[0] - b[0]) * (a[1] + b[1]);
  }
  return norm([nx, ny, nz]) / 2;
}
function boxVolume(size) {
  return Math.abs(size[0] * size[1] * size[2]);
}
function measurementsFor(type, controlPoints, roiSize) {
  switch (type) {
    case "line":
      return controlPoints.length >= 2 ? [{ name: "length", value: distance(controlPoints[0], controlPoints[1]), units: "mm" }] : [];
    case "angle":
      return controlPoints.length >= 3 ? [{ name: "angle", value: angleDeg(controlPoints[0], controlPoints[1], controlPoints[2]), units: "deg" }] : [];
    case "curve":
      return [{ name: "length", value: polylineLength(controlPoints, false), units: "mm" }];
    case "closedCurve":
      return [
        { name: "length", value: polylineLength(controlPoints, true), units: "mm" },
        { name: "area", value: polygonArea(controlPoints), units: "mm2" }
      ];
    case "roi":
      return roiSize ? [{ name: "volume", value: boxVolume(roiSize), units: "mm3" }] : [];
    default:
      return [];
  }
}

// ../../../var/folders/19/4p5m1b9j5k9f7qybvc64fbb454krph/T/tmp.kybDx5XIfL/logic/markups/curve.ts
var POINTS_PER_SEGMENT = 10;
function fitOpen(x, y) {
  const size = x.length;
  const c = Array.from({ length: size }, () => [0, 0, 0, 0]);
  const w = new Array(size).fill(0);
  c[0][1] = 1;
  c[0][2] = 0;
  w[0] = 0;
  for (let k = 1; k < size - 1; k++) {
    const xlk = x[k] - x[k - 1], xlkp = x[k + 1] - x[k];
    c[k][0] = xlkp;
    c[k][1] = 2 * (xlkp + xlk);
    c[k][2] = xlk;
    w[k] = 3 * (xlkp * (y[k] - y[k - 1]) / xlk + xlk * (y[k + 1] - y[k]) / xlkp);
  }
  c[size - 1][0] = 0;
  c[size - 1][1] = 1;
  w[size - 1] = 0;
  c[0][2] = c[0][2] / c[0][1];
  w[0] = w[0] / c[0][1];
  c[size - 1][2] = 0;
  for (let k = 1; k < size; k++) {
    c[k][1] = c[k][1] - c[k][0] * c[k - 1][2];
    c[k][2] = c[k][2] / c[k][1];
    w[k] = (w[k] - c[k][0] * w[k - 1]) / c[k][1];
  }
  for (let k = size - 2; k >= 0; k--) w[k] = w[k] - c[k][2] * w[k + 1];
  let b = 0;
  for (let k = 0; k < size - 1; k++) {
    b = x[k + 1] - x[k];
    c[k][0] = y[k];
    c[k][1] = w[k];
    c[k][2] = 3 * (y[k + 1] - y[k]) / (b * b) - (w[k + 1] + 2 * w[k]) / b;
    c[k][3] = 2 * (y[k] - y[k + 1]) / (b * b * b) + (w[k + 1] + w[k]) / (b * b);
  }
  c[size - 1][0] = y[size - 1];
  c[size - 1][1] = w[size - 1];
  c[size - 1][2] = c[size - 2][2] + 3 * c[size - 2][3] * b;
  c[size - 1][3] = c[size - 2][3];
  return c;
}
function fitClosed(x, y) {
  const size = x.length, N = size - 1;
  const c = Array.from({ length: size }, () => [0, 0, 0, 0]);
  const w = new Array(size).fill(0);
  for (let k = 1; k < N; k++) {
    const xlk2 = x[k] - x[k - 1], xlkp2 = x[k + 1] - x[k];
    c[k][0] = xlkp2;
    c[k][1] = 2 * (xlkp2 + xlk2);
    c[k][2] = xlk2;
    w[k] = 3 * (xlkp2 * (y[k] - y[k - 1]) / xlk2 + xlk2 * (y[k + 1] - y[k]) / xlkp2);
  }
  const xlk = x[N] - x[N - 1], xlkp = x[1] - x[0];
  const aN = c[N][0] = xlkp, bN = c[N][1] = 2 * (xlkp + xlk), cN = c[N][2] = xlk;
  const dN = w[N] = 3 * (xlkp * (y[N] - y[N - 1]) / xlk + xlk * (y[1] - y[0]) / xlkp);
  c[0][2] = 0;
  w[0] = 0;
  c[0][3] = 1;
  for (let k = 1; k <= N; k++) {
    c[k][1] = c[k][1] - c[k][0] * c[k - 1][2];
    c[k][2] = c[k][2] / c[k][1];
    w[k] = (w[k] - c[k][0] * w[k - 1]) / c[k][1];
    c[k][3] = -1 * c[k][0] * c[k - 1][3] / c[k][1];
  }
  c[N][0] = 1;
  c[N][1] = 0;
  for (let k = N - 1; k > 0; k--) {
    c[k][0] = c[k][3] - c[k][2] * c[k + 1][0];
    c[k][1] = w[k] - c[k][2] * c[k + 1][1];
  }
  w[0] = w[N] = (dN - cN * c[1][1] - aN * c[N - 1][1]) / (bN + cN * c[1][0] + aN * c[N - 1][0]);
  for (let k = 1; k < N; k++) w[k] = c[k][0] * w[N] + c[k][1];
  let b = 0;
  for (let k = 0; k < N; k++) {
    b = x[k + 1] - x[k];
    c[k][0] = y[k];
    c[k][1] = w[k];
    c[k][2] = 3 * (y[k + 1] - y[k]) / (b * b) - (w[k + 1] + 2 * w[k]) / b;
    c[k][3] = 2 * (y[k] - y[k + 1]) / (b * b * b) + (w[k + 1] + w[k]) / (b * b);
  }
  c[N][0] = y[N];
  c[N][1] = w[N];
  c[N][2] = c[0][2];
  c[N][3] = c[0][3];
  return c;
}
function findIndex(intervals, size, t) {
  let i = 0;
  while (i < size - 2 && intervals[i + 1] <= t) i++;
  return i;
}
function evalAxis(coeffs, intervals, size, t) {
  const lo = intervals[0], hi = intervals[size - 1];
  t = t < lo ? lo : t > hi ? hi : t;
  const i = findIndex(intervals, size, t);
  const dt = t - intervals[i];
  const k = coeffs[i];
  return ((k[3] * dt + k[2]) * dt + k[1]) * dt + k[0];
}
function interpolateCurve(controlPoints, closed, pointsPerSegment = POINTS_PER_SEGMENT) {
  const n = controlPoints.length;
  if (n < 2) return controlPoints.map((p) => [...p]);
  const segments = closed ? n : n - 1;
  const total = pointsPerSegment * segments + 1;
  const L = closed ? n : n - 1;
  const axisCoeffs = [], axisIntervals = [], axisSize = [];
  for (let a = 0; a < 3; a++) {
    const y = controlPoints.map((p) => p[a]);
    if (closed) {
      const x = [];
      for (let i = 0; i < n; i++) x.push(i);
      x.push(n);
      const yy = [...y, y[0]];
      axisCoeffs[a] = fitClosed(x, yy);
      axisIntervals[a] = x;
      axisSize[a] = n + 1;
    } else {
      const x = [];
      for (let i = 0; i < n; i++) x.push(i);
      axisCoeffs[a] = fitOpen(x, y);
      axisIntervals[a] = x;
      axisSize[a] = n;
    }
  }
  const out = [];
  for (let i = 0; i < total; i++) {
    const u = i / (total - 1);
    const t = u * L;
    out.push([
      evalAxis(axisCoeffs[0], axisIntervals[0], axisSize[0], t),
      evalAxis(axisCoeffs[1], axisIntervals[1], axisSize[1], t),
      evalAxis(axisCoeffs[2], axisIntervals[2], axisSize[2], t)
    ]);
  }
  return out;
}

// ../../../var/folders/19/4p5m1b9j5k9f7qybvc64fbb454krph/T/tmp.kybDx5XIfL/render/vtk-camera.ts
var sub2 = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
var add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
var scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
var cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0]
];
var dot2 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
var norm2 = (a) => Math.hypot(a[0], a[1], a[2]);
var normalize = (a) => {
  const n = norm2(a) || 1;
  return [a[0] / n, a[1] / n, a[2] / n];
};
function rotateAboutAxis(v, axis2, deg) {
  const k = normalize(axis2);
  const t = deg * Math.PI / 180;
  const c = Math.cos(t), s = Math.sin(t);
  const kv = cross(k, v);
  const kd = dot2(k, v);
  return [
    v[0] * c + kv[0] * s + k[0] * kd * (1 - c),
    v[1] * c + kv[1] * s + k[1] * kd * (1 - c),
    v[2] * c + kv[2] * s + k[2] * kd * (1 - c)
  ];
}
var VtkCamera = class _VtkCamera {
  position;
  focalPoint;
  viewUp;
  viewAngle;
  // degrees (vtkCamera default 30)
  parallelProjection = false;
  parallelScale = 1;
  constructor(position = [0, 0, 1], focalPoint = [0, 0, 0], viewUp = [0, 1, 0], viewAngle = 30) {
    this.position = [...position];
    this.focalPoint = [...focalPoint];
    this.viewUp = [...viewUp];
    this.viewAngle = viewAngle;
  }
  /** Slicer's default 3D camera (vtkMRMLCameraNode): (0,500,0) -> origin, +S up, 30 deg. */
  static slicerDefault() {
    return new _VtkCamera([0, 500, 0], [0, 0, 0], [0, 0, 1], 30);
  }
  clone() {
    const c = new _VtkCamera(this.position, this.focalPoint, this.viewUp, this.viewAngle);
    c.parallelProjection = this.parallelProjection;
    c.parallelScale = this.parallelScale;
    return c;
  }
  get distance() {
    return norm2(sub2(this.focalPoint, this.position));
  }
  /** normalize(focalPoint - position) — vtkCamera::DirectionOfProjection. */
  get directionOfProjection() {
    return normalize(sub2(this.focalPoint, this.position));
  }
  /** Rows of the view transform, per vtkTransform::SetupCamera. */
  basis(viewUp = this.viewUp) {
    const back = normalize(sub2(this.position, this.focalPoint));
    const right = normalize(cross(viewUp, back));
    const up = cross(back, right);
    return { right, up, back };
  }
  /** vtkCamera::Azimuth — rotate position about viewUp through the focal point. */
  azimuth(deg) {
    const rel = sub2(this.position, this.focalPoint);
    this.position = add(this.focalPoint, rotateAboutAxis(rel, this.viewUp, deg));
  }
  /** vtkCamera::Elevation — rotate position about -right through the focal point.
   *  Returns the rotated view-up VTK uses internally (see class comment); callers that
   *  mirror Slicer follow with orthogonalizeViewUp(rotatedUp). */
  elevation(deg) {
    const axis2 = scale(this.basis().right, -1);
    const rotatedUp = rotateAboutAxis(this.viewUp, axis2, deg);
    const rel = sub2(this.position, this.focalPoint);
    this.position = add(this.focalPoint, rotateAboutAxis(rel, axis2, deg));
    return rotatedUp;
  }
  /** vtkCamera::OrthogonalizeViewUp — viewUp = row1 of the view transform. */
  orthogonalizeViewUp(usingUp = this.viewUp) {
    this.viewUp = this.basis(usingUp).up;
  }
  /** vtkCamera::Dolly — factor > 1 moves the camera toward the focal point. */
  dolly(factor) {
    if (factor <= 0) return;
    if (this.parallelProjection) {
      this.parallelScale = this.parallelScale / factor;
      return;
    }
    const d = this.distance / factor;
    const dop = this.directionOfProjection;
    this.position = sub2(this.focalPoint, scale(dop, d));
  }
  /** Translate both position and focal point (used by pan). */
  translate(v) {
    this.position = add(this.position, v);
    this.focalPoint = add(this.focalPoint, v);
  }
  /** Half-height of the view plane at the focal point (perspective). */
  focalPlaneHalfHeight() {
    return this.parallelProjection ? this.parallelScale : this.distance * Math.tan(this.viewAngle * Math.PI / 360);
  }
  /** Pan by a display-space delta, moving the world under the cursor 1:1 at focal depth.
   *  Equivalent to vtkMRMLCameraWidget::ProcessTranslate's focal-depth unprojection, but
   *  expressed directly in the camera basis (exact for a centred perspective view).
   *  dxDisplay/dyDisplay are in VTK display convention (y UP). */
  panByDisplayDelta(dxDisplay, dyDisplay, viewportWidth, viewportHeight) {
    const halfH = this.focalPlaneHalfHeight();
    const mmPerPixel = 2 * halfH / viewportHeight;
    const { right, up } = this.basis();
    const motion = add(scale(right, -dxDisplay * mmPerPixel), scale(up, -dyDisplay * mmPerPixel));
    this.translate(motion);
  }
  /** Project a world (RAS) point to display pixels (y DOWN, origin top-left) for a w×h viewport.
   *  Vertical-FOV perspective matching SceneRenderer.setCamera (perspectiveZO(fovy, w/h)). `depth`
   *  is the distance along the view direction (>0 in front of the camera). Used to hit-test
   *  screen-space markup glyphs. */
  worldToDisplay(p, w, h) {
    const { right, up } = this.basis();
    const dop = this.directionOfProjection;
    const rel = sub2(p, this.position);
    const depth = dot2(rel, dop);
    const halfH = Math.max(1e-6, depth) * Math.tan(this.viewAngle * Math.PI / 360);
    const aspect = w / h;
    const ndcx = dot2(rel, right) / (halfH * aspect);
    const ndcy = dot2(rel, up) / halfH;
    return { x: (ndcx * 0.5 + 0.5) * w, y: (0.5 - ndcy * 0.5) * h, depth };
  }
  /** Inverse of worldToDisplay at a FIXED view-depth: the world point under display pixel (x,y)
   *  lying in the plane perpendicular to the view at `depth`. Dragging a 3D handle in this plane
   *  keeps its distance from the camera, so it tracks the cursor without depth ambiguity. */
  displayToWorldAtDepth(x, y, depth, w, h) {
    const { right, up } = this.basis();
    const dop = this.directionOfProjection;
    const halfH = Math.max(1e-6, depth) * Math.tan(this.viewAngle * Math.PI / 360);
    const aspect = w / h;
    const ndcx = x / w * 2 - 1;
    const ndcy = 1 - y / h * 2;
    const offset = add(scale(right, ndcx * halfH * aspect), scale(up, ndcy * halfH));
    return add(add(this.position, scale(dop, depth)), offset);
  }
  /** vtkCamera-comparable snapshot for the harness. */
  state() {
    return {
      position: [...this.position],
      focalPoint: [...this.focalPoint],
      viewUp: [...this.viewUp],
      viewAngle: this.viewAngle,
      distance: this.distance
    };
  }
};

// ../../../var/folders/19/4p5m1b9j5k9f7qybvc64fbb454krph/T/tmp.kybDx5XIfL/render/slice-plane-field.ts
var SlicePlaneField = class {
  kind = "slice";
  bindingCount = 1;
  // shared volume texture (3d)
  clippable = false;
  // a dropped slice isn't cropped by ROI clip planes
  providesSkip = true;
  volTex;
  o;
  halfThick;
  normScale;
  constructor(volTex, opts) {
    this.volTex = volTex;
    this.o = opts;
    this.halfThick = opts.halfThick ?? 0.5;
    this.normScale = opts.normScale ?? 1;
  }
  /** Hot update: re-place the plane (scroll/pan/zoom) and/or re-window. Repacked on the next syncUniforms(). */
  setPlane(opts) {
    this.o = { ...this.o, ...opts };
    if (opts.halfThick !== void 0) this.halfThick = opts.halfThick;
  }
  setClim(lo, hi) {
    this.o.clim = [lo, hi];
  }
  uniformFloats() {
    return 36;
  }
  // mat4(16) + origin/thick(4) + normal(4) + uAxis/extU(4) + vAxis/extV(4) + clim(4)
  sampleStep() {
    return Math.max(0.25, this.halfThick);
  }
  aabb() {
    const { origin: c, uAxis: u, vAxis: v, normal: n, halfExtU: hu, halfExtV: hv } = this.o;
    const t = this.halfThick;
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const su of [-1, 1]) for (const sv of [-1, 1]) for (const sn of [-1, 1]) {
      for (let a = 0; a < 3; a++) {
        const p = c[a] + su * hu * u[a] + sv * hv * v[a] + sn * t * n[a];
        if (p < lo[a]) lo[a] = p;
        if (p > hi[a]) hi[a] = p;
      }
    }
    return [lo, hi];
  }
  structMembers(s) {
    return [
      `  slice${s}_p2t : mat4x4<f32>,`,
      `  slice${s}_origin : vec4<f32>,`,
      // ox,oy,oz, halfThick
      `  slice${s}_normal : vec4<f32>,`,
      // nx,ny,nz, _
      `  slice${s}_u : vec4<f32>,`,
      // ux,uy,uz, halfExtU
      `  slice${s}_v : vec4<f32>,`,
      // vx,vy,vz, halfExtV
      `  slice${s}_clim : vec4<f32>,`
      // lo, hi, _, _
    ].join("\n");
  }
  declareBindings(s, base) {
    return `@group(0) @binding(${base}) var t_vol_slice${s} : texture_3d<f32>;`;
  }
  skipWGSL(s) {
    return (
      /* wgsl */
      `
fn skip_slice${s}(wp : vec3<f32>) -> f32 {
  let d = abs(dot(wp - u_material.slice${s}_origin.xyz, u_material.slice${s}_normal.xyz)) - u_material.slice${s}_origin.w;
  return max(d, 0.0);
}`
    );
  }
  samplingWGSL(s) {
    return (
      /* wgsl */
      `
fn sample_field_slice${s}(wp : vec3<f32>, rd : vec3<f32>) -> vec4<f32> {
  let rel = wp - u_material.slice${s}_origin.xyz;
  if (abs(dot(rel, u_material.slice${s}_normal.xyz)) > u_material.slice${s}_origin.w) { return vec4<f32>(0.0); }
  let pu = dot(rel, u_material.slice${s}_u.xyz);
  let pv = dot(rel, u_material.slice${s}_v.xyz);
  if (abs(pu) > u_material.slice${s}_u.w || abs(pv) > u_material.slice${s}_v.w) { return vec4<f32>(0.0); }
  let t4 = u_material.slice${s}_p2t * vec4<f32>(wp, 1.0);
  if (any(t4.xyz < vec3<f32>(0.0)) || any(t4.xyz > vec3<f32>(1.0))) { return vec4<f32>(0.0); }
  let val = textureSampleLevel(t_vol_slice${s}, s_lin, t4.xyz, 0.0).r;
  let lo = u_material.slice${s}_clim.x; let hi = u_material.slice${s}_clim.y;
  let g = clamp((val - lo) / max(hi - lo, 1e-6), 0.0, 1.0);
  let lin = srgb2physical(vec3<f32>(g, g, g));   // opaque grayscale slice
  return vec4<f32>(lin, 1.0);
}`
    );
  }
  fillUniforms(out, off) {
    const { p2t, origin: c, normal: n, uAxis: u, vAxis: v, halfExtU: hu, halfExtV: hv, clim } = this.o;
    out.set(p2t, off);
    out[off + 16] = c[0];
    out[off + 17] = c[1];
    out[off + 18] = c[2];
    out[off + 19] = this.halfThick;
    out[off + 20] = n[0];
    out[off + 21] = n[1];
    out[off + 22] = n[2];
    out[off + 24] = u[0];
    out[off + 25] = u[1];
    out[off + 26] = u[2];
    out[off + 27] = hu;
    out[off + 28] = v[0];
    out[off + 29] = v[1];
    out[off + 30] = v[2];
    out[off + 31] = hv;
    out[off + 32] = clim[0] / this.normScale;
    out[off + 33] = clim[1] / this.normScale;
  }
  bindEntries(_s, base) {
    return [{ binding: base, resource: this.volTex.createView() }];
  }
};

// ../../../var/folders/19/4p5m1b9j5k9f7qybvc64fbb454krph/T/tmp.kybDx5XIfL/render/budget-controller.ts
var BudgetController = class {
  budgetPx;
  /** Mutable so a demo can expose it: a viewer who would rather have detail than frame rate raises
   *  the target frame time, and the loop then keeps a bigger fraction of the native resolution while
   *  interacting instead of downsampling into aliasing. */
  targetMs;
  minPx;
  maxPx;
  constructor(opts = {}) {
    this.targetMs = opts.targetMs ?? 16;
    this.minPx = opts.minPx ?? 3e4;
    this.maxPx = opts.maxPx ?? 8e6;
    this.budgetPx = opts.startPx ?? 35e4;
  }
  /** Nudge the budget toward hitting targetMs. Multiplicative, clamped per step (0.8–1.25×) so the
   *  loop is stable, and bounded to [minPx, maxPx]. Faster-than-target grows it; slower shrinks it. */
  update(measuredMs) {
    if (!(measuredMs > 0) || !Number.isFinite(measuredMs)) return;
    const adj = Math.max(0.35, Math.min(1.2, this.targetMs / measuredMs));
    this.budgetPx = Math.max(this.minPx, Math.min(this.maxPx, this.budgetPx * adj));
  }
  /** Resolution scale for a `w×h` view: sqrt(budget / area), clamped to [0.25, 1]. 1 when the view
   *  already fits the budget (small window); a fraction for a big/retina window under load. */
  scale(w, h) {
    const area = Math.max(1, w * h);
    return Math.max(0.25, Math.min(1, Math.sqrt(this.budgetPx / area)));
  }
};

// ../../../var/folders/19/4p5m1b9j5k9f7qybvc64fbb454krph/T/tmp.kybDx5XIfL/render/demos/accum-loop.ts
function mountAdaptiveLoop(opts) {
  const target = opts.target ?? 32;
  const idleGap = opts.idleGapMs ?? 120;
  const paced = () => Promise.race([
    new Promise((r) => requestAnimationFrame(() => r())),
    new Promise((r) => setTimeout(r, 33))
  ]);
  const sync = opts.sync ?? (() => Promise.resolve());
  let running = false, stopped = false, lastKick = -1e12, wasMoving = false;
  const step = () => {
    if (performance.now() - lastKick < idleGap) {
      opts.renderMoving();
      wasMoving = true;
      return true;
    }
    if (wasMoving) {
      wasMoving = false;
      opts.renderSettled(true);
      return true;
    }
    if (opts.count() < target) {
      opts.renderSettled(false);
      return true;
    }
    return false;
  };
  const run = async () => {
    running = true;
    stopped = false;
    while (!stopped && step()) await Promise.all([sync(), paced()]);
    running = false;
  };
  return {
    kick() {
      lastKick = performance.now();
      if (!running) run();
    },
    // run() renders the 1st frame synchronously
    stop() {
      stopped = true;
    }
  };
}
function mountAdaptive3d(opts) {
  const budget = new BudgetController({ targetMs: opts.targetMs ?? 16 });
  const DBG = typeof location !== "undefined" && new URLSearchParams(location.search).has("perf");
  let dbgN = 0, dbgMoving = 0, dbgSettled = 0, dbgLast = 0;
  const dbgTick = (kind, ms, s, k = 1) => {
    if (!DBG) return;
    dbgN++;
    if (kind === "mov") dbgMoving += ms;
    else dbgSettled += ms;
    const now = performance.now();
    if (now - dbgLast > 500) {
      console.log(`[perf] mov=${dbgMoving.toFixed(0)}ms/${dbgN}f settled=${dbgSettled.toFixed(0)}ms lastScale=${s.toFixed(2)} samples=${k} last=${ms.toFixed(1)}ms`);
      dbgLast = now;
      dbgMoving = dbgSettled = dbgN = 0;
    }
  };
  const movingCap = opts.movingScaleCap ?? 1;
  const maxMovingSamples = Math.max(1, Math.round(opts.maxMovingSamples ?? 1));
  let sampleMs = 0;
  const renderMoving = () => {
    const sc = opts.scene();
    if (!sc) return;
    const { w: vw, h: vh } = opts.size();
    if (!vw || !vh) return;
    const s = Math.min(movingCap, budget.scale(vw, vh)), t0 = performance.now();
    const k = maxMovingSamples > 1 && s > 0.98 && sampleMs > 0 ? Math.max(1, Math.min(maxMovingSamples, Math.floor(budget.targetMs / sampleMs))) : 1;
    if (s > 0.98) {
      opts.setCamera(sc, vw, vh);
      if (k > 1) {
        const view = opts.view();
        sc.renderAccum(view, vw, vh, true);
        for (let i = 1; i < k; i++) {
          opts.setCamera(sc, vw, vh);
          sc.renderAccum(view, vw, vh, false);
        }
      } else {
        sc.renderToView(opts.view(), vw, vh);
      }
    } else {
      const rw = Math.max(16, Math.round(vw * s)), rh = Math.max(16, Math.round(vh * s));
      opts.setCamera(sc, rw, rh);
      sc.renderUpscaled(opts.view(), rw, rh, vw, vh);
    }
    opts.gpu.device.queue.onSubmittedWorkDone().then(() => {
      const ms = performance.now() - t0;
      sampleMs = ms / k;
      budget.update(sampleMs);
      dbgTick("mov", ms, s, k);
    });
    opts.onFrame?.();
  };
  const renderSettled = (reset) => {
    const sc = opts.scene();
    if (!sc) return;
    const { w: vw, h: vh } = opts.size();
    if (!vw || !vh) return;
    const t0 = performance.now();
    opts.setCamera(sc, vw, vh);
    sc.renderAccum(opts.view(), vw, vh, reset);
    if (DBG) opts.gpu.device.queue.onSubmittedWorkDone().then(() => dbgTick("set", performance.now() - t0, 1));
    opts.onFrame?.();
  };
  const loop = mountAdaptiveLoop({
    renderMoving,
    renderSettled,
    count: () => opts.scene()?.accumCount() ?? 1e9,
    target: opts.target ?? 24,
    idleGapMs: opts.idleGapMs,
    sync: () => opts.gpu.device.queue.onSubmittedWorkDone()
    // GPU-paced: no backlog, input preempts
  });
  let kickN = 0, kickLast = 0;
  const draw = () => {
    if (DBG) {
      kickN++;
      const now = performance.now();
      if (now - kickLast > 500) {
        console.log(`[perf] kicks=${kickN} in 500ms`);
        kickN = 0;
        kickLast = now;
      }
    }
    loop.kick();
  };
  return { draw, budget, renderSettled, renderMoving, loop };
}

// ../../../var/folders/19/4p5m1b9j5k9f7qybvc64fbb454krph/T/tmp.kybDx5XIfL/render/slice-scheduler.ts
function mountSliceScheduler(opts) {
  const idleGap = opts.idleGapMs ?? 120;
  const now = opts.now ?? (() => performance.now());
  const raf = globalThis.requestAnimationFrame;
  const schedule = opts.schedule ?? ((fn) => {
    if (raf) raf(() => fn());
    else setTimeout(fn, 16);
  });
  const dirtySlices = /* @__PURE__ */ new Set();
  const dirtyOverlays = /* @__PURE__ */ new Set();
  const moved = /* @__PURE__ */ new Set();
  let lastMark = -1e12;
  let scheduled = false;
  let stopped = false;
  let forceNative = false;
  const wake = () => {
    if (scheduled || stopped) return;
    scheduled = true;
    schedule(tick);
  };
  const interacting = () => now() - lastMark < idleGap;
  const busy = () => dirtySlices.size > 0 || dirtyOverlays.size > 0 || moved.size > 0;
  const tick = () => {
    scheduled = false;
    if (stopped) return;
    const moving = !forceNative && interacting();
    if (dirtySlices.size) {
      const cells = [...dirtySlices];
      dirtySlices.clear();
      for (const c of cells) {
        dirtyOverlays.delete(c);
        opts.drawSlice(c, moving);
        if (moving) moved.add(c);
        else moved.delete(c);
      }
    } else if (!moving && moved.size) {
      const cells = [...moved];
      moved.clear();
      for (const c of cells) opts.drawSlice(c, false);
    }
    if (dirtyOverlays.size) {
      const cells = [...dirtyOverlays];
      dirtyOverlays.clear();
      for (const c of cells) opts.drawOverlay(c);
    }
    forceNative = false;
    if (busy() || interacting()) wake();
  };
  return {
    markSlice(cell) {
      lastMark = now();
      dirtySlices.add(cell);
      wake();
    },
    markOverlay(cell) {
      dirtyOverlays.add(cell);
      wake();
    },
    markAll() {
      lastMark = now();
      for (const c of opts.listCells()) dirtySlices.add(c);
      wake();
    },
    render() {
      forceNative = true;
      for (const c of opts.listCells()) dirtySlices.add(c);
      moved.clear();
      wake();
    },
    moving: interacting,
    busy,
    stop() {
      stopped = true;
    }
  };
}

// ../../../var/folders/19/4p5m1b9j5k9f7qybvc64fbb454krph/T/tmp.kybDx5XIfL/render/rate-limiter.ts
var Coalescer = class {
  /**
   * @param intervalMs minimum wall time between wire flushes (e.g. 33 = ~30Hz).
   * @param flush       called with the coalesced batch (latest value per key) to put on the wire.
   * @param now         clock (overridable for tests); defaults to performance.now.
   */
  constructor(intervalMs, flush, now = () => performance.now()) {
    this.intervalMs = intervalMs;
    this.flush = flush;
    this.now = now;
  }
  pending = /* @__PURE__ */ new Map();
  timer = null;
  lastFlush = -Infinity;
  /** Record the latest value for `key`. Cheap — safe to call every animation frame. */
  update(key, value) {
    this.pending.set(key, value);
    this.schedule();
  }
  schedule() {
    if (this.timer !== null || this.pending.size === 0) return;
    const wait = Math.max(0, this.intervalMs - (this.now() - this.lastFlush));
    this.timer = setTimeout(() => this.doFlush(), wait);
  }
  doFlush() {
    this.timer = null;
    if (this.pending.size === 0) return;
    this.lastFlush = this.now();
    const batch = this.pending;
    this.pending = /* @__PURE__ */ new Map();
    this.flush(batch);
    this.schedule();
  }
  /** Force the pending batch out now (e.g. on pointer-up: the authoritative final value must land
   *  without waiting out the interval). Resets the rate window so the next update can flush at once. */
  flushNow() {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.lastFlush = -Infinity;
    this.doFlush();
  }
  /** Drop any pending values without sending (e.g. interaction cancelled). */
  clear() {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.pending.clear();
  }
  get pendingCount() {
    return this.pending.size;
  }
};

// ../../../var/folders/19/4p5m1b9j5k9f7qybvc64fbb454krph/T/tmp.kybDx5XIfL/render/livesync.ts
function opKey(op) {
  if (op.op === "cmd") return `${op.id}:${op.cmd}:${op.args?.index ?? ""}`;
  if (op.op === "patch") return `${op.id}:${op.path}`;
  return `${op.id}:${op.op}`;
}
var LiveSync = class {
  constructor(scene, transport, opts = {}) {
    this.scene = scene;
    this.transport = transport;
    this.peerId = opts.peerId ?? "remote";
    this.relay = !!opts.relay;
    this.relayTypes = opts.relayTypes ? new Set(opts.relayTypes) : void 0;
    this.now = opts.now ?? (() => Date.now());
    this.out = new Coalescer(
      opts.intervalMs ?? 33,
      (batch) => {
        const ops = [...batch.values()];
        const tag = ++this.tag;
        this.pending.set(tag, ops);
        this.transport.send({ op: "applyOps", ops, tag });
      },
      opts.now ?? (() => typeof performance !== "undefined" ? performance.now() : Date.now())
    );
    transport.onMessage = (m) => this.onMessage(m);
    transport.onOpen = () => this.onOpen();
    transport.onClose = () => this.onClose();
  }
  onStatus;
  out;
  tag = 0;
  /** Sent batches not yet acknowledged by the peer (tag -> ops). Re-sent after a reconnect so a burst
   *  that raced the drop is not lost; cleared by OpAck. */
  pending = /* @__PURE__ */ new Map();
  /** Highest peer seq seen (a checkpoint for resumable reconnects). */
  lastSeq = 0;
  everConnected = false;
  unsub;
  inq = Promise.resolve();
  // serialize inbound handling in arrival order
  // event-driven reconnect (no heartbeat)
  backoff = { base: 1e3, factor: 2, max: 3e4 };
  attempt = 0;
  retryTimer;
  wantClose = false;
  firstOpen;
  now;
  peerId;
  relayTypes;
  relay;
  relayed = /* @__PURE__ */ new Map();
  // node id -> last content relayed to this peer
  relayedDel = /* @__PURE__ */ new Set();
  relayCount = 0;
  emit(s) {
    try {
      this.onStatus?.(s);
    } catch {
    }
  }
  /** Connect and keep connected. Resolves on the FIRST open; later drops auto-reconnect. No reject —
   *  a down peer just keeps retrying (progress via onStatus). */
  connect() {
    this.wantClose = false;
    return new Promise((resolve) => {
      this.firstOpen = resolve;
      this.transport.connect();
    });
  }
  onOpen() {
    this.attempt = 0;
    const reconnect = this.everConnected;
    this.everConnected = true;
    this.transport.send({ op: "subscribe", types: this.scene.subscribedTypes(), localBulk: this.scene.localBulk(), lastSeq: this.lastSeq });
    this.unsub?.();
    this.unsub = this.scene.subscribe((c) => this.onLocalChange(c));
    if (reconnect) {
      this.reconcileAfter = true;
      this.reconcileSnapshot = JSON.parse(JSON.stringify(Object.fromEntries(this.scene.nodes)));
    }
    this.emit({ state: "connected" });
    this.firstOpen?.();
    this.firstOpen = void 0;
  }
  reconcileAfter = false;
  reconcileSnapshot = {};
  /** After a reconnect the peer (a restarted app, or one that diverged while we were away) re-snapshots;
   *  authority inversion means OUR node map wins: send it as a reconcile, then re-send unacked batches. */
  reconcile() {
    this.reconcileAfter = false;
    this.transport.send({ op: "reconcile", nodes: this.reconcileSnapshot });
    this.reconcileSnapshot = {};
    for (const [tag, ops] of this.pending) this.transport.send({ op: "applyOps", ops, tag });
  }
  onLocalChange(c) {
    if (c.origin === this.peerId) return;
    if (this.relayTypes && c.type && !this.relayTypes.has(c.type)) return;
    if (c.op && c.origin === this.scene.origin) {
      this.out.update(opKey(c.op), c.op);
      return;
    }
    if (!this.relay || c.origin === this.scene.origin) return;
    if (c.kind === "upsert" && c.node) {
      const body = JSON.stringify(c.node);
      if (this.relayed.get(c.id) === body) return;
      this.relayed.set(c.id, body);
      if (++this.relayCount > 5e3) {
        console.warn("LiveSync: relay cap reached \u2014 possible loop; relay disabled for", this.peerId);
        this.relay = false;
        return;
      }
      this.out.update(`${c.id}:put`, { op: "put", id: c.id, node: c.node, origin: c.origin, role: "module" });
    } else if (c.kind === "remove") {
      if (!this.relayed.has(c.id) && this.relayedDel.has(c.id)) return;
      this.relayed.delete(c.id);
      this.relayedDel.add(c.id);
      this.out.update(`${c.id}:del`, { op: "del", id: c.id, origin: c.origin });
    }
  }
  onMessage(m) {
    const msg = m;
    if (!msg || typeof msg !== "object" || !("event" in msg)) return;
    if (typeof msg.seq === "number" && msg.seq > this.lastSeq) this.lastSeq = msg.seq;
    if (msg.event === "OpAck") {
      if (typeof msg.tag === "number") this.pending.delete(msg.tag);
      if (msg.created) for (const [clientId, realId] of Object.entries(msg.created)) this.scene.aliasNode(clientId, realId);
      return;
    }
    if (msg.event === "Reconciled") return;
    if (this.relay && msg.event === "NodeAdded" && msg.node?.id) {
      const n = msg.node;
      this.relayed.set(n.id, JSON.stringify(n));
    }
    this.inq = this.inq.then(() => this.scene.receiveEvent(msg, this.peerId));
    if (msg.event === "SnapshotComplete" && this.reconcileAfter) this.inq = this.inq.then(() => this.reconcile());
  }
  onClose() {
    this.unsub?.();
    this.unsub = void 0;
    if (!this.wantClose) this.scheduleReconnect();
  }
  scheduleReconnect() {
    if (this.wantClose || this.retryTimer !== void 0) return;
    const delay = Math.min(this.backoff.max, this.backoff.base * this.backoff.factor ** this.attempt);
    this.attempt++;
    this.emit({ state: "waiting", attempt: this.attempt, nextRetryAt: this.now() + delay });
    this.retryTimer = setTimeout(() => {
      this.retryTimer = void 0;
      this.emit({ state: "connecting", attempt: this.attempt });
      this.transport.connect();
    }, delay);
  }
  /** Force an immediate reconnect (the "Try now" button); does not reset the backoff schedule. */
  reconnectNow() {
    if (this.retryTimer !== void 0) {
      clearTimeout(this.retryTimer);
      this.retryTimer = void 0;
    }
    this.emit({ state: "connecting", attempt: this.attempt });
    this.transport.connect();
  }
  /** Direct outbound (e.g. a pointer drag that owns its own optimistic local update): coalesced onto
   *  the wire exactly like a feed-driven write. Ops are stamped local-origin if unset. */
  sendOps(ops) {
    for (const o of ops) {
      const op = o.origin ? o : { ...o, origin: this.scene.origin };
      this.out.update(opKey(op), op);
    }
  }
  /** Flush pending outbound now (e.g. on pointer-up — the authoritative final value must not wait). */
  flush() {
    this.out.flushNow();
  }
  close() {
    this.wantClose = true;
    if (this.retryTimer !== void 0) {
      clearTimeout(this.retryTimer);
      this.retryTimer = void 0;
    }
    this.unsub?.();
    this.unsub = void 0;
    this.out.clear();
    this.transport.close();
  }
};

// ../../../var/folders/19/4p5m1b9j5k9f7qybvc64fbb454krph/T/tmp.kybDx5XIfL/render/transport.ts
var WsTransport = class {
  constructor(url) {
    this.url = url;
  }
  ws;
  onMessage;
  onOpen;
  onClose;
  get isOpen() {
    return this.ws?.readyState === WebSocket.OPEN;
  }
  connect() {
    let ws;
    try {
      ws = new WebSocket(this.url);
    } catch {
      this.onClose?.();
      return;
    }
    this.ws = ws;
    ws.onopen = () => this.onOpen?.();
    ws.onmessage = (m) => {
      let msg;
      try {
        msg = JSON.parse(m.data);
      } catch {
        return;
      }
      this.onMessage?.(msg);
    };
    ws.onerror = () => {
    };
    ws.onclose = () => {
      if (this.ws === ws) this.ws = void 0;
      this.onClose?.();
    };
  }
  send(msg) {
    if (this.isOpen) this.ws.send(JSON.stringify(msg));
  }
  close() {
    const ws = this.ws;
    this.ws = void 0;
    ws?.close();
  }
};

// ../../../var/folders/19/4p5m1b9j5k9f7qybvc64fbb454krph/T/tmp.kybDx5XIfL/render/vtk-interactor.ts
var MOTION_FACTOR = 10;
var MOUSE_WHEEL_MOTION_FACTOR = 1;
function actionForButton(button, m = {}) {
  const shift = !!m.shift, ctrl = !!m.ctrl, alt = !!m.alt;
  if (button === 0) {
    if (shift && ctrl) return "scale";
    if (ctrl) return "spin";
    if (shift) return "translate";
    return "rotate";
  }
  if (button === 1) return "translate";
  if (button === 2) return "scale";
  return "none";
}
var CameraInteractor = class _CameraInteractor {
  camera;
  action = "none";
  prev = null;
  // previous position, VTK display coords
  onChange;
  constructor(camera, onChange) {
    this.camera = camera;
    this.onChange = onChange;
  }
  /** Convert browser (cssX, cssY within the view) to VTK display coords (y up). */
  static toDisplay(cssX, cssY, height) {
    return [cssX, height - cssY];
  }
  start(button, cssX, cssY, height, m = {}) {
    this.action = actionForButton(button, m);
    this.prev = _CameraInteractor.toDisplay(cssX, cssY, height);
  }
  end() {
    this.action = "none";
    this.prev = null;
  }
  /** Mouse move while dragging. width/height are the view size in CSS pixels. */
  move(cssX, cssY, width, height) {
    if (this.action === "none" || !this.prev) return;
    const [x, y] = _CameraInteractor.toDisplay(cssX, cssY, height);
    const dx = x - this.prev[0];
    const dy = y - this.prev[1];
    if (dx === 0 && dy === 0) return;
    switch (this.action) {
      case "rotate":
        this.rotate(dx, dy, width, height);
        break;
      case "translate":
        this.camera.panByDisplayDelta(dx, dy, width, height);
        break;
      case "scale":
        this.scale(dy, height);
        break;
      case "spin":
        this.spin(x, y, this.prev[0], this.prev[1], width, height);
        break;
    }
    this.prev = [x, y];
    this.onChange?.();
  }
  /** vtkMRMLCameraWidget::ProcessRotate */
  rotate(dx, dy, width, height) {
    const deltaAzimuth = -20 / width;
    const deltaElevation = -20 / height;
    const rxf = dx * deltaAzimuth * MOTION_FACTOR;
    const ryf = dy * deltaElevation * MOTION_FACTOR;
    this.camera.azimuth(rxf);
    const rotatedUp = this.camera.elevation(ryf);
    this.camera.orthogonalizeViewUp(rotatedUp);
  }
  /** vtkMRMLCameraWidget::ProcessScale — note the sign flip vs plain VTK. */
  scale(dy, height) {
    const centerY = height / 2;
    const dyf = MOTION_FACTOR * dy / centerY;
    this.camera.dolly(Math.pow(1.1, -dyf));
  }
  /** vtkMRMLCameraWidget::ProcessSpin — roll about the view plane normal. */
  spin(x, y, px, py, width, height) {
    const cx = width / 2, cy = height / 2;
    const newAngle = Math.atan2(y - cy, x - cx) * 180 / Math.PI;
    const oldAngle = Math.atan2(py - cy, px - cx) * 180 / Math.PI;
    this.roll(newAngle - oldAngle);
  }
  /** vtkCamera::Roll — rotate viewUp about the direction of projection. */
  roll(deg) {
    const cam = this.camera;
    const axis2 = cam.directionOfProjection;
    const t = deg * Math.PI / 180, c = Math.cos(t), s = Math.sin(t);
    const v = cam.viewUp;
    const k = axis2;
    const kv = [k[1] * v[2] - k[2] * v[1], k[2] * v[0] - k[0] * v[2], k[0] * v[1] - k[1] * v[0]];
    const kd = k[0] * v[0] + k[1] * v[1] + k[2] * v[2];
    cam.viewUp = [
      v[0] * c + kv[0] * s + k[0] * kd * (1 - c),
      v[1] * c + kv[1] * s + k[1] * kd * (1 - c),
      v[2] * c + kv[2] * s + k[2] * kd * (1 - c)
    ];
    cam.orthogonalizeViewUp();
    this.onChange?.();
  }
  /** Mouse wheel. `forward` = wheel away from the user = zoom in. */
  wheel(forward) {
    const e = 0.2 * MOTION_FACTOR * MOUSE_WHEEL_MOTION_FACTOR;
    this.camera.dolly(Math.pow(1.1, forward ? e : -e));
    this.onChange?.();
  }
};

// ../../../var/folders/19/4p5m1b9j5k9f7qybvc64fbb454krph/T/tmp.kybDx5XIfL/render/demos/slice-control.ts
function attachSliceControls(canvas, cfg) {
  const SCROLL_PX = cfg.scrollPx ?? 7;
  const h = cfg.hooks ?? {};
  const uv = (e) => {
    const r = canvas.getBoundingClientRect();
    return { u: (e.clientX - r.left) / r.width, v: (e.clientY - r.top) / r.height, w: r.width, h: r.height };
  };
  let lastDown = 0, lastX = 0, lastY = 0;
  let view = null;
  let scroll = null;
  let grabbed = null;
  let wlDrag = null;
  const onContext = (e) => e.preventDefault();
  const onWheel = (e) => {
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) {
      const { u, v, w, h: hh } = uv(e);
      cfg.getSlice().zoomAbout(cfg.orient, Math.exp(-e.deltaY * 15e-4), u, v, w, hh);
      cfg.redraw();
      h.onZoom?.();
      return;
    }
    cfg.step(e.deltaY < 0);
    cfg.redraw();
    h.onScroll?.(e.deltaY < 0);
  };
  const onDown = (e) => {
    if (e.button === 0) {
      const now = e.timeStamp, dbl = now - lastDown < 350 && Math.hypot(e.clientX - lastX, e.clientY - lastY) < 6;
      lastDown = dbl ? 0 : now;
      lastX = e.clientX;
      lastY = e.clientY;
      if (dbl && (e.ctrlKey || e.metaKey) && cfg.wl?.enabled() && cfg.wl.reset) {
        e.preventDefault();
        cfg.wl.reset();
        cfg.redraw();
        return;
      }
      if (dbl && h.onDoubleClick?.()) {
        e.preventDefault();
        return;
      }
    }
    const wantPan = e.button === 1 || e.button === 0 && e.shiftKey;
    const wantZoom = e.button === 2;
    if (wantPan || wantZoom) {
      e.preventDefault();
      const { u: u2, v: v2 } = uv(e);
      view = { mode: wantZoom ? "zoom" : "pan", x: e.clientX, y: e.clientY, pu: u2, pv: v2 };
      canvas.style.cursor = wantZoom ? "ns-resize" : "grabbing";
      canvas.setPointerCapture(e.pointerId);
      return;
    }
    if (e.button !== 0) return;
    e.preventDefault();
    const { u, v, w, h: hh } = uv(e);
    const mode = cfg.leftMode?.() ?? (cfg.wl?.enabled() ? "wl" : "scroll");
    if (h.onLeftGrab?.(u, v, w, hh)) {
      grabbed = { moved: 0 };
    } else if (mode === "wl" && cfg.wl) {
      const [win, lev] = cfg.wl.get();
      wlDrag = { x: e.clientX, y: e.clientY, win, lev };
      canvas.style.cursor = "crosshair";
    } else if (mode === "zoom" || mode === "pan") {
      view = { mode, x: e.clientX, y: e.clientY, pu: u, pv: v };
      canvas.style.cursor = mode === "zoom" ? "ns-resize" : "grabbing";
    } else scroll = { x: e.clientX, y: e.clientY, acc: 0 };
    canvas.setPointerCapture(e.pointerId);
  };
  const onMove = (e) => {
    if (view) {
      const dx = e.clientX - view.x, dy = e.clientY - view.y;
      const r = canvas.getBoundingClientRect();
      if (view.mode === "pan") cfg.getSlice().panByPixels(cfg.orient, dx, dy, r.width, r.height);
      else cfg.getSlice().zoomAbout(cfg.orient, Math.exp(dy * 6e-3), 0.5, 0.5, r.width, r.height);
      view.x = e.clientX;
      view.y = e.clientY;
      cfg.redraw();
      return;
    }
    if (grabbed) {
      grabbed.moved += Math.abs(e.movementX) + Math.abs(e.movementY);
      const { u, v, w, h: hh } = uv(e);
      h.onLeftDrag?.(u, v, w, hh);
      return;
    }
    if (wlDrag && cfg.wl) {
      const [lo, hi] = cfg.wl.range();
      const r = canvas.getBoundingClientRect();
      const gain = (hi - lo) / Math.max(1, Math.min(r.width, r.height));
      let win = wlDrag.win + gain * (e.clientX - wlDrag.x);
      if (win < 0) win = 0;
      let lev = wlDrag.lev + gain * (wlDrag.y - e.clientY);
      if (lev < lo - win / 2) lev = lo - win / 2;
      if (lev > hi + win / 2) lev = hi + win / 2;
      cfg.wl.set(win, lev);
      wlDrag = { x: e.clientX, y: e.clientY, win, lev };
      cfg.redraw();
      return;
    }
    if (scroll) {
      scroll.acc += e.clientX - scroll.x - (e.clientY - scroll.y);
      scroll.x = e.clientX;
      scroll.y = e.clientY;
      const per = cfg.scrollMmPerPx && cfg.stepMm ? Math.max(0.05, cfg.stepMm() / cfg.scrollMmPerPx) : SCROLL_PX;
      for (let i = 0; Math.abs(scroll.acc) >= per && i < 400; i++) {
        const f = scroll.acc > 0;
        cfg.step(f);
        scroll.acc -= f ? per : -per;
      }
      if (Math.abs(scroll.acc) >= per) scroll.acc = 0;
      cfg.redraw();
      return;
    }
    if (e.buttons === 0 && h.onHover) {
      const { u, v, w, h: hh } = uv(e);
      h.onHover(u, v, w, hh);
    }
  };
  const onUp = (e) => {
    try {
      canvas.releasePointerCapture(e.pointerId);
    } catch {
    }
    if (view) {
      view = null;
      canvas.style.cursor = "default";
      return;
    }
    if (grabbed) {
      const m = grabbed.moved;
      grabbed = null;
      h.onLeftDrop?.(m);
      return;
    }
    if (wlDrag) {
      wlDrag = null;
      canvas.style.cursor = "default";
      return;
    }
    scroll = null;
  };
  canvas.addEventListener("contextmenu", onContext);
  canvas.addEventListener("wheel", onWheel, { passive: false });
  canvas.addEventListener("pointerdown", onDown);
  canvas.addEventListener("pointermove", onMove);
  canvas.addEventListener("pointerup", onUp);
  canvas.addEventListener("pointercancel", onUp);
  return {
    resetView() {
      cfg.getSlice().resetView(cfg.orient);
      cfg.redraw();
    },
    detach() {
      canvas.removeEventListener("contextmenu", onContext);
      canvas.removeEventListener("wheel", onWheel);
      canvas.removeEventListener("pointerdown", onDown);
      canvas.removeEventListener("pointermove", onMove);
      canvas.removeEventListener("pointerup", onUp);
      canvas.removeEventListener("pointercancel", onUp);
    }
  };
}

// ../../../var/folders/19/4p5m1b9j5k9f7qybvc64fbb454krph/T/tmp.kybDx5XIfL/render/demos/view-grid.ts
function attachDoubleClick(canvas, onDbl) {
  let last = 0, lx = 0, ly = 0;
  canvas.addEventListener("pointerdown", (e) => {
    const dbl = e.timeStamp - last < 350 && Math.hypot(e.clientX - lx, e.clientY - ly) < 6;
    last = dbl ? 0 : e.timeStamp;
    lx = e.clientX;
    ly = e.clientY;
    if (dbl) {
      e.preventDefault();
      onDbl();
    }
  });
}

// ../../../var/folders/19/4p5m1b9j5k9f7qybvc64fbb454krph/T/tmp.kybDx5XIfL/render/demos/slice-controller.ts
var ORIENT_LABEL = { axial: "Axial", coronal: "Coronal", sagittal: "Sagittal" };
function mountSliceController(host, cellName, a) {
  const bar = document.createElement("div");
  bar.className = "sl-slice-bar";
  bar.dataset.cell = cellName;
  const orientHtml = a.setOrientation ? `<select class="sl-slice-orient" aria-label="Slice orientation"><option value="axial">Axial</option><option value="sagittal">Sagittal</option><option value="coronal">Coronal</option></select>` : `<span class="sl-slice-orient"></span>`;
  bar.innerHTML = `
    ${orientHtml}
    <input class="sl-slice-offset" type="range" step="any" aria-label="Slice offset">
    <span class="sl-slice-value"></span>
    ${a.toggle3D ? `<button class="sl-slice-3d" title="Show this slice in 3D">3D</button>` : ""}
    <button class="sl-slice-fit" title="Fit to volume">\u2922</button>`;
  host.appendChild(bar);
  const orient = bar.querySelector(".sl-slice-orient");
  if (a.setOrientation) orient.addEventListener("change", (e) => {
    a.setOrientation(e.target.value);
  });
  const slider = bar.querySelector(".sl-slice-offset");
  const value = bar.querySelector(".sl-slice-value");
  const fit = bar.querySelector(".sl-slice-fit");
  const btn3d = bar.querySelector(".sl-slice-3d");
  let editing = false;
  const refresh = () => {
    if (editing) return;
    const o = a.orientation(), r = a.range(), off = a.offset();
    if (a.setOrientation) {
      if (o) orient.value = o;
    } else orient.textContent = o ? ORIENT_LABEL[o] : "";
    const disabled = !r || off == null;
    slider.disabled = disabled;
    fit.disabled = disabled;
    if (r) {
      slider.min = String(r.min);
      slider.max = String(r.max);
      slider.step = String(r.step > 0 ? r.step : "any");
    }
    if (btn3d && a.in3D) btn3d.classList.toggle("sl-active", a.in3D());
    if (off != null) {
      slider.value = String(off);
      value.textContent = off.toFixed(1);
    } else value.textContent = "";
  };
  slider.addEventListener("input", () => {
    editing = true;
    const mm = Number(slider.value);
    value.textContent = mm.toFixed(1);
    a.setOffset(mm);
  });
  slider.addEventListener("change", () => {
    editing = false;
    refresh();
  });
  slider.addEventListener("pointerup", () => {
    editing = false;
  });
  fit.addEventListener("click", () => {
    a.fit();
    refresh();
  });
  btn3d?.addEventListener("click", () => {
    a.toggle3D?.();
    refresh();
  });
  const unsub = a.onChange(refresh);
  refresh();
  return { el: bar, refresh, detach() {
    unsub();
    bar.remove();
  } };
}

// ../../../var/folders/19/4p5m1b9j5k9f7qybvc64fbb454krph/T/tmp.kybDx5XIfL/render/liveops.ts
function pointerKeys(path) {
  return path.replace(/^#/, "").split("/").filter((k) => k.length > 0);
}
function setByPointer(obj, path, value) {
  const keys = pointerKeys(path);
  if (keys.length === 0) return false;
  let cur = obj;
  for (let i = 0; i < keys.length - 1; i++) {
    const k = keys[i];
    if (cur == null || typeof cur !== "object") return false;
    const container = cur;
    let next = container[k];
    if (next == null || typeof next !== "object") {
      next = /^\d+$/.test(keys[i + 1]) ? [] : {};
      container[k] = next;
    }
    cur = next;
  }
  if (cur == null || typeof cur !== "object") return false;
  cur[keys[keys.length - 1]] = value;
  return true;
}
var CMDS = {
  // move one markup control point (SlicerLive drag). World (RAS) coords, latest-wins.
  setControlPoint(node, args) {
    const i = Number(args.index ?? 0);
    const pos = args.position;
    const cps = node.controlPoints;
    if (!cps || !cps[i] || !Array.isArray(pos)) return false;
    cps[i].position = [Number(pos[0]), Number(pos[1]), Number(pos[2])];
    return true;
  },
  setCameraPose(node, args) {
    let did = false;
    for (const k of ["position", "focalPoint", "viewUp"]) {
      if (Array.isArray(args[k])) {
        node[k] = [...args[k]];
        did = true;
      }
    }
    return did;
  },
  setRoi(node, args) {
    let did = false;
    for (const k of ["center", "size"]) {
      if (Array.isArray(args[k])) {
        node[k] = [...args[k]];
        did = true;
      }
    }
    return did;
  }
};
function registerCmd(name, handler) {
  CMDS[name] = handler;
}
function applyOp(nodes, op) {
  const id = op.id;
  switch (op.op) {
    case "put": {
      if (!op.node || typeof op.node !== "object") return { changed: false, id, kind: "noop" };
      nodes.set(id, { ...op.node, id });
      return { changed: true, id, kind: "put" };
    }
    case "del": {
      return { changed: nodes.delete(id), id, kind: "del" };
    }
    case "patch": {
      const node = nodes.get(id);
      if (!node) return { changed: false, id, kind: "noop", path: op.path };
      const ok = setByPointer(node, op.path, op.value);
      return { changed: ok, id, kind: ok ? "patch" : "noop", path: op.path };
    }
    case "cmd": {
      const node = nodes.get(id);
      const handler = CMDS[op.cmd];
      if (!node || !handler) return { changed: false, id, kind: "noop" };
      const ok = handler(node, op.args ?? {});
      return { changed: ok, id, kind: ok ? "cmd" : "noop" };
    }
    default:
      return { changed: false, id, kind: "noop" };
  }
}

// ../../../var/folders/19/4p5m1b9j5k9f7qybvc64fbb454krph/T/tmp.kybDx5XIfL/render/moduleserver/view-cmds.ts
registerCmd("setCursor", (node, args) => {
  node.cursorRAS = Array.isArray(args.ras) ? [...args.ras] : null;
  node.cursorView = args.view ?? null;
  return true;
});
registerCmd("setSliceFrame", (node, args) => {
  const m = node.sliceToRAS;
  let did = false;
  if (m && Array.isArray(args.center)) {
    const c = args.center;
    m[3] = c[0];
    m[7] = c[1];
    m[11] = c[2];
    did = true;
  }
  if (Array.isArray(args.fov)) {
    node.fieldOfView = [...args.fov];
    did = true;
  }
  return did;
});
registerCmd("viewContextMenu", (node, args) => {
  node.contextMenuRequest = { ras: args.ras, x: args.x, y: args.y, at: Date.now() };
  return true;
});
registerCmd("placeAt", (node, args) => {
  node.placeRequest = { ras: args.ras, at: Date.now() };
  return true;
});
registerCmd("segPaint", (node, args) => {
  node.lastStroke = { n: args.points?.length ?? 0, at: Date.now(), seq: args.seq };
  return true;
});
registerCmd("markCenter", (node, args) => {
  node.lastRequest = { args, at: Date.now() };
  return true;
});

// ../../../var/folders/19/4p5m1b9j5k9f7qybvc64fbb454krph/T/tmp.kybDx5XIfL/render/fields.ts
function transformedAABB(m, lo, hi) {
  const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < 8; i++) {
    const c = applyMat4(m, [i & 1 ? hi[0] : lo[0], i & 2 ? hi[1] : lo[1], i & 4 ? hi[2] : lo[2]]);
    for (let a = 0; a < 3; a++) {
      mn[a] = Math.min(mn[a], c[a]);
      mx[a] = Math.max(mx[a], c[a]);
    }
  }
  return [mn, mx];
}
var ImageField = class {
  kind = "img";
  bindingCount = 2;
  // volume (3d) + lut (2d)
  volTex;
  lutTex;
  dev;
  p2t;
  clim;
  shade;
  unit;
  stepMm;
  box;
  normScale = 1;
  // r8unorm samples return raw/255; clim is packed /normScale so shader math is unchanged
  dims;
  constructor(dev, data, dims, spacing, lut, opts) {
    this.dims = dims;
    const center = opts.center ?? [0, 0, 0];
    let src = data, fmt = "r32float", bpe = 4;
    this.normScale = 1;
    if (data instanceof Uint8Array) {
      fmt = "r8unorm";
      bpe = 1;
      this.normScale = 255;
    } else if (data instanceof Uint16Array) {
      src = Float32Array.from(data);
      fmt = "r32float";
      bpe = 4;
    }
    this.volTex = dev.createTexture({ size: dims, dimension: "3d", format: fmt, usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
    {
      const bytesPerRow = dims[0] * bpe, rowsPerImage = dims[1], sliceBytes = bytesPerRow * rowsPerImage;
      const CHUNK = 256 * 1024 * 1024;
      const slab = Math.max(1, Math.min(dims[2], Math.floor(CHUNK / Math.max(1, sliceBytes))));
      const u8 = new Uint8Array(src.buffer, src.byteOffset, src.byteLength);
      for (let z = 0; z < dims[2]; z += slab) {
        const depth = Math.min(slab, dims[2] - z);
        const slabBytes = depth * sliceBytes;
        const slabData = u8.slice(z * sliceBytes, z * sliceBytes + slabBytes);
        dev.queue.writeTexture(
          { texture: this.volTex, origin: { x: 0, y: 0, z } },
          slabData,
          { offset: 0, bytesPerRow, rowsPerImage },
          [dims[0], dims[1], depth]
        );
      }
    }
    this.lutTex = dev.createTexture({ size: [256, 1], format: "rgba8unorm", usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
    dev.queue.writeTexture({ texture: this.lutTex }, lut, { bytesPerRow: 256 * 4 }, [256, 1]);
    if (opts.ijkToRAS) {
      this.p2t = patientToTextureFromIjkToRAS(opts.ijkToRAS, dims);
      this.box = volumeAABBFromIjkToRAS(opts.ijkToRAS, dims);
      this.stepMm = Math.min(...spacingFromIjkToRAS(opts.ijkToRAS));
    } else {
      this.p2t = patientToTexture(dims, spacing, center);
      this.box = volumeAABB(dims, spacing, center);
      this.stepMm = Math.min(...spacing);
    }
    this.clim = opts.clim;
    this.shade = opts.shade ?? [0.35, 0.75, 0.35, 20];
    this.unit = opts.opacityUnitDistance ?? this.stepMm;
    this.dev = dev;
  }
  /** Replace the 256-entry rgba8 color/opacity LUT in place (no texture/bind-group churn).
   *  The bind group holds a stable view of lutTex, so the next render uses the new LUT. */
  setLUT(lut) {
    this.dev.queue.writeTexture({ texture: this.lutTex }, lut, { bytesPerRow: 256 * 4 }, [256, 1]);
  }
  /** The scalar range the LUT spans — window/level for the volume rendering. Re-packed into
   *  the material uniform on the next syncUniforms()/render, so no pipeline rebuild. */
  setClim(lo, hi) {
    this.clim = [lo, hi];
  }
  getClim() {
    return [this.clim[0], this.clim[1]];
  }
  /** Phong shading tuple [ka, kd, ks, shininess] — re-packed into the material uniform next
   *  render (VR presets carry their own lighting). [1,0,0,1] = flat emission (no shading). */
  setShade(shade) {
    this.shade = [shade[0], shade[1], shade[2], shade[3]];
  }
  origP2t;
  // sampling matrix + box at identity, for setWorldTransform
  origBox;
  uniformFloats() {
    return 28;
  }
  // mat4(16) + clim(4) + shade(4) + params(4)
  aabb() {
    return this.box;
  }
  sampleStep() {
    return this.stepMm;
  }
  /** The r32float 3D scalar texture (e.g. to share with a SliceRenderer for MPR). */
  volumeTexture() {
    return this.volTex;
  }
  /** Overwrite `depth` z-slices of the volume starting at `z`, in place. The bind group holds a
   *  stable view of volTex, so a render after this picks the new voxels up with no rebuild —
   *  which is what lets a volume be allocated first and filled as its slices arrive. `data` is
   *  one slab in the texture's own dtype (f32 unless the volume was created from a Uint8Array). */
  updateSlab(z, data, depth = 1) {
    const [nx, ny, nz] = this.dims;
    if (z < 0 || z + depth > nz) return;
    const bpe = data instanceof Uint8Array ? 1 : 4;
    this.dev.queue.writeTexture(
      { texture: this.volTex, origin: { x: 0, y: 0, z } },
      data,
      { offset: 0, bytesPerRow: nx * bpe, rowsPerImage: ny },
      [nx, ny, depth]
    );
  }
  /** r8unorm volumes sample /255, so clim is packed /normScale in the shader; a slice plane sharing this
   *  texture must use the same factor. 1 for f32 volumes. */
  normScaleOf() {
    return this.normScale;
  }
  /** Free this field's GPU textures (call when replacing it, e.g. a low-res proxy upgraded to full,
   *  or an LRU-evicted specimen) so VRAM isn't leaked across a menu of large volumes. */
  destroy() {
    this.volTex.destroy();
    this.lutTex.destroy();
  }
  /** Centre of the volume in world (RAS) at identity — a natural pivot for a transform widget. */
  worldCenter() {
    const [lo, hi] = this.origBox ?? this.box;
    return [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
  }
  /** Place the volume in the world by a rigid transform M (worldFromLocal): the ray samples
   *  at p2t·M⁻¹·wp, so the volume appears moved/rotated. A Tier-A interactive update — caller
   *  does scene.syncUniforms() (which re-packs p2t AND refreshes the ray-entry AABB). */
  setWorldTransform(m) {
    if (!this.origP2t) {
      this.origP2t = this.p2t;
      this.origBox = this.box;
    }
    this.p2t = multiply(this.origP2t, invert(m));
    this.box = transformedAABB(m, this.origBox[0], this.origBox[1]);
  }
  /** RAS(patient) -> texture[0,1] matrix (encodes the real ijkToRAS geometry). */
  patientToTexture() {
    return this.p2t;
  }
  /** Re-place the volume in RAS without re-uploading voxels (a parent transform moved it). */
  setIjkToRAS(ijkToRAS) {
    this.p2t = patientToTextureFromIjkToRAS(ijkToRAS, this.dims);
    this.box = volumeAABBFromIjkToRAS(ijkToRAS, this.dims);
    this.stepMm = Math.min(...spacingFromIjkToRAS(ijkToRAS));
  }
  structMembers(s) {
    return [
      `  img${s}_p2t : mat4x4<f32>,`,
      `  img${s}_clim : vec4<f32>,`,
      // lo, hi, _, _
      `  img${s}_shade : vec4<f32>,`,
      // ka, kd, ks, shininess
      `  img${s}_params : vec4<f32>,`
      // opacity_unit_distance, _, _, _
    ].join("\n");
  }
  declareBindings(s, base) {
    return [
      `@group(0) @binding(${base}) var t_vol_img${s} : texture_3d<f32>;`,
      `@group(0) @binding(${base + 1}) var t_lut_img${s} : texture_2d<f32>;`
    ].join("\n");
  }
  samplingWGSL(s) {
    return (
      /* wgsl */
      `
fn sampc_img${s}(wp : vec3<f32>) -> f32 {
  let t4 = u_material.img${s}_p2t * vec4<f32>(transform_point_img${s}(wp), 1.0);
  return textureSampleLevel(t_vol_img${s}, s_lin, clamp(t4.xyz, vec3<f32>(0.0), vec3<f32>(1.0)), 0.0).r;
}
fn sample_field_img${s}(wp : vec3<f32>, rd : vec3<f32>) -> vec4<f32> {
  let t4 = u_material.img${s}_p2t * vec4<f32>(transform_point_img${s}(wp), 1.0);
  let tex = t4.xyz;
  if (any(tex < vec3<f32>(0.0)) || any(tex > vec3<f32>(1.0))) { return vec4<f32>(0.0); }
  let val = textureSampleLevel(t_vol_img${s}, s_lin, tex, 0.0).r;
  let lo = u_material.img${s}_clim.x; let hi = u_material.img${s}_clim.y;
  let tf = textureSampleLevel(t_lut_img${s}, s_lin, vec2<f32>(clamp((val - lo) / max(hi - lo, 1e-6), 0.0, 1.0), 0.5), 0.0);
  let step = u_material.scene.x;
  let unit = max(u_material.img${s}_params.x, 1e-3);
  let opacity = clamp(1.0 - pow(1.0 - clamp(tf.a, 0.0, 1.0), step / unit), 0.0, 1.0);
  if (opacity <= 0.001) { return vec4<f32>(0.0); }
  let h = step * 2.0;   // wider central difference -> smoother normals (less shading aliasing on coarse volumes)
  let g = vec3<f32>(
    sampc_img${s}(wp + vec3<f32>(h,0,0)) - sampc_img${s}(wp - vec3<f32>(h,0,0)),
    sampc_img${s}(wp + vec3<f32>(0,h,0)) - sampc_img${s}(wp - vec3<f32>(0,h,0)),
    sampc_img${s}(wp + vec3<f32>(0,0,h)) - sampc_img${s}(wp - vec3<f32>(0,0,h))) / (2.0 * h);
  let glen = length(g);
  let ka = u_material.img${s}_shade.x; let kd = u_material.img${s}_shade.y;
  let ks = u_material.img${s}_shade.z; let sh = u_material.img${s}_shade.w;
  var lit_srgb = tf.rgb * ka;
  if (glen > 1e-6) {
    var n = g / glen;
    if (dot(n, -rd) < 0.0) { n = -n; }
    let view_dir = normalize(-rd);
    let ldotn = dot(view_dir, n);
    if (ldotn > 0.0) {
      let refl = normalize(2.0 * ldotn * n - view_dir);
      let rdotv = max(0.0, dot(refl, view_dir));
      lit_srgb = tf.rgb * (ka + kd * ldotn) + vec3<f32>(ks * pow(rdotv, sh));
    }
  }
  let lit = srgb2physical(clamp(lit_srgb, vec3<f32>(0.0), vec3<f32>(1.0)));
  return vec4<f32>(lit * opacity, opacity);
}`
    );
  }
  fillUniforms(out, off) {
    out.set(this.p2t, off);
    out[off + 16] = this.clim[0] / this.normScale;
    out[off + 17] = this.clim[1] / this.normScale;
    out[off + 20] = this.shade[0];
    out[off + 21] = this.shade[1];
    out[off + 22] = this.shade[2];
    out[off + 23] = this.shade[3];
    out[off + 24] = this.unit;
  }
  bindEntries(_s, base) {
    return [
      { binding: base, resource: this.volTex.createView() },
      { binding: base + 1, resource: this.lutTex.createView() }
    ];
  }
};
var RGBAVolumeField = class {
  kind = "rgba";
  bindingCount = 1;
  // baked rgba texture (sampler shared)
  clippable;
  tex;
  p2t;
  shade;
  unit;
  stepMm;
  box;
  constructor(tex, dims, spacing, opts = {}) {
    const center = opts.center ?? [0, 0, 0];
    this.tex = tex;
    if (opts.ijkToRAS) {
      this.p2t = patientToTextureFromIjkToRAS(opts.ijkToRAS, dims);
      this.box = volumeAABBFromIjkToRAS(opts.ijkToRAS, dims);
      this.stepMm = Math.min(...spacingFromIjkToRAS(opts.ijkToRAS));
    } else {
      this.p2t = patientToTexture(dims, spacing, center);
      this.box = volumeAABB(dims, spacing, center);
      this.stepMm = Math.min(...spacing);
    }
    this.shade = opts.shade ?? [0.3, 0.75, 0.45, 24];
    this.unit = opts.opacityUnitDistance ?? this.stepMm;
    this.clippable = opts.clippable ?? true;
  }
  uniformFloats() {
    return 24;
  }
  // mat4(16) + params(4) + shade(4)
  aabb() {
    return this.box;
  }
  sampleStep() {
    return this.stepMm;
  }
  /** Swap the baked texture in place (e.g. after re-baking an updated mask). The
   *  geometry is unchanged; the caller refreshes the SceneRenderer bind group. */
  setTexture(tex, destroyPrev = true) {
    if (destroyPrev && this.tex !== tex) this.tex.destroy();
    this.tex = tex;
  }
  get texture() {
    return this.tex;
  }
  structMembers(s) {
    return [
      `  rgba${s}_p2t : mat4x4<f32>,`,
      `  rgba${s}_params : vec4<f32>,`,
      // opacity_unit_distance, _, _, _
      `  rgba${s}_shade : vec4<f32>,`
      // ka, kd, ks, shininess
    ].join("\n");
  }
  declareBindings(s, base) {
    return `@group(0) @binding(${base}) var t_rgba${s} : texture_3d<f32>;`;
  }
  samplingWGSL(s) {
    return (
      /* wgsl */
      `
fn alpha_rgba${s}(wp : vec3<f32>) -> f32 {
  let t4 = u_material.rgba${s}_p2t * vec4<f32>(transform_point_rgba${s}(wp), 1.0);
  return textureSampleLevel(t_rgba${s}, s_lin, clamp(t4.xyz, vec3<f32>(0.0), vec3<f32>(1.0)), 0.0).a;
}
fn sample_field_rgba${s}(wp : vec3<f32>, rd : vec3<f32>) -> vec4<f32> {
  let t4 = u_material.rgba${s}_p2t * vec4<f32>(transform_point_rgba${s}(wp), 1.0);
  let tex = t4.xyz;
  if (any(tex < vec3<f32>(0.0)) || any(tex > vec3<f32>(1.0))) { return vec4<f32>(0.0); }
  let c = textureSampleLevel(t_rgba${s}, s_lin, tex, 0.0);
  let step = u_material.scene.x;
  let unit = max(u_material.rgba${s}_params.x, 1e-3);
  let opacity = clamp(1.0 - pow(1.0 - clamp(c.a, 0.0, 1.0), step / unit), 0.0, 1.0);
  if (opacity <= 0.001) { return vec4<f32>(0.0); }
  let h = step * 2.0;   // wider central difference -> smoother normals (less shading aliasing on coarse volumes)
  let g = vec3<f32>(
    alpha_rgba${s}(wp + vec3<f32>(h,0,0)) - alpha_rgba${s}(wp - vec3<f32>(h,0,0)),
    alpha_rgba${s}(wp + vec3<f32>(0,h,0)) - alpha_rgba${s}(wp - vec3<f32>(0,h,0)),
    alpha_rgba${s}(wp + vec3<f32>(0,0,h)) - alpha_rgba${s}(wp - vec3<f32>(0,0,h))) / (2.0 * h);
  let glen = length(g);
  let ka = u_material.rgba${s}_shade.x; let kd = u_material.rgba${s}_shade.y;
  let ks = u_material.rgba${s}_shade.z; let sh = u_material.rgba${s}_shade.w;
  var lit_srgb = c.rgb * ka;
  if (glen > 1e-6) {
    var n = g / glen;
    if (dot(n, -rd) < 0.0) { n = -n; }
    let view_dir = normalize(-rd);
    let ldotn = dot(view_dir, n);
    if (ldotn > 0.0) {
      let refl = normalize(2.0 * ldotn * n - view_dir);
      let rdotv = max(0.0, dot(refl, view_dir));
      lit_srgb = c.rgb * (ka + kd * ldotn) + vec3<f32>(ks * pow(rdotv, sh));
    }
  }
  let lit = srgb2physical(clamp(lit_srgb, vec3<f32>(0.0), vec3<f32>(1.0)));
  return vec4<f32>(lit * opacity, opacity);
}`
    );
  }
  fillUniforms(out, off) {
    out.set(this.p2t, off);
    out[off + 16] = this.unit;
    out[off + 20] = this.shade[0];
    out[off + 21] = this.shade[1];
    out[off + 22] = this.shade[2];
    out[off + 23] = this.shade[3];
  }
  bindEntries(_s, base) {
    return [{ binding: base, resource: this.tex.createView() }];
  }
};

// ../../../var/folders/19/4p5m1b9j5k9f7qybvc64fbb454krph/T/tmp.kybDx5XIfL/render/fiducial-field.ts
var MAX = 64;
var FiducialField = class {
  kind = "fid";
  bindingCount = 0;
  // procedural — all state lives in the uniform block
  spheres = new Float32Array(MAX * 4);
  // (cx,cy,cz,radius)
  colors = new Float32Array(MAX * 4);
  // (r,g,b,a)
  n = 0;
  maxR = 0;
  // largest radius in this field (for the skip bound)
  active = -1;
  // hovered/active sphere index (ghost mode: it goes full opacity)
  clippable;
  ghost;
  providesSkip;
  // off in screen-space mode (radius varies with the camera)
  screen;
  sh;
  ka;
  kd;
  ks;
  light;
  constructor(spheres = [], opts = {}) {
    this.setSpheres(spheres);
    this.sh = opts.shininess ?? 80;
    this.ka = opts.kAmbient ?? 0.2;
    this.kd = opts.kDiffuse ?? 0.85;
    this.ks = opts.kSpecular ?? 0.5;
    this.light = opts.lightColor ?? [1, 1, 1];
    this.clippable = opts.clippable ?? true;
    this.ghost = opts.ghost ?? false;
    this.screen = opts.screenSpace ?? false;
    this.providesSkip = true;
  }
  setSpheres(list) {
    this.n = Math.min(list.length, MAX);
    this.spheres.fill(0);
    this.colors.fill(0);
    this.maxR = 0;
    for (let i = 0; i < this.n; i++) {
      const s = list[i];
      this.spheres.set([s.center[0], s.center[1], s.center[2], s.radius], i * 4);
      this.colors.set(s.color, i * 4);
      this.maxR = Math.max(this.maxR, s.radius);
    }
  }
  get count() {
    return this.n;
  }
  /** Hovered/active sphere (ghost mode only): it renders at full opacity while the others stay
   *  half-visible (partially hidden inside the volume). Pass null/-1 to clear. */
  setActive(i) {
    this.active = i ?? -1;
  }
  get activeIndex() {
    return this.active;
  }
  uniformFloats() {
    return 12 + MAX * 4 * 2;
  }
  // params(4)+params2(4)+light(4) + spheres + colors
  sampleStep() {
    return 1;
  }
  aabb() {
    if (this.n === 0) return [[-1, -1, -1], [1, 1, 1]];
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < this.n; i++) {
      const r = this.screen ? 0 : this.spheres[i * 4 + 3];
      for (let a = 0; a < 3; a++) {
        lo[a] = Math.min(lo[a], this.spheres[i * 4 + a] - r);
        hi[a] = Math.max(hi[a], this.spheres[i * 4 + a] + r);
      }
    }
    if (this.screen) {
      const diag = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
      const m = Math.max(40, diag * 0.15);
      for (let a = 0; a < 3; a++) {
        lo[a] -= m;
        hi[a] += m;
      }
    }
    return [lo, hi];
  }
  structMembers(s) {
    return [
      `  fid${s}_params : vec4<f32>,`,
      // n_spheres, visible, shininess, k_ambient
      `  fid${s}_params2 : vec4<f32>,`,
      // k_diffuse, k_specular, max_radius, _
      `  fid${s}_light : vec4<f32>,`,
      // light_color.rgb, _
      `  fid${s}_spheres : array<vec4<f32>, ${MAX}>,`,
      `  fid${s}_colors : array<vec4<f32>, ${MAX}>,`
    ].join("\n");
  }
  declareBindings(_s, _base) {
    return "";
  }
  bindEntries(_s, _base) {
    return [];
  }
  // --- empty-space skipping -------------------------------------------------
  // The spheres are an exact SDF, so we can hand the ray-marcher a real distance to
  // leap. Conservative form: nearest-CENTRE distance minus the field's LARGEST radius.
  // Since min_j(d_j) <= d_k and max_r >= r_k for every k, this never exceeds the true
  // min_k(d_k - r_k) — so it can't skip over a sphere — and it costs only squared
  // distances in the loop plus ONE sqrt at the end (cheaper than the sampling loop).
  // (providesSkip is false in screen-space mode — the world radius varies with the camera.)
  skipWGSL(s) {
    if (this.screen) {
      return (
        /* wgsl */
        `
fn skip_fid${s}(wp : vec3<f32>) -> f32 {
  let n = i32(u_material.fid${s}_params.x);
  if (n <= 0) { return 1.0e6; }
  var best = 1.0e12;
  for (var k = 0; k < n; k = k + 1) {
    let sp = u_material.fid${s}_spheres[k];
    if (sp.w <= 0.0) { continue; }
    let r = sp.w * length(u_cam.eye.xyz - sp.xyz) / max(u_cam.size.z, 1.0);
    best = min(best, length(wp - sp.xyz) - r);
  }
  return max(best, 0.0);
}`
      );
    }
    return (
      /* wgsl */
      `
fn skip_fid${s}(wp : vec3<f32>) -> f32 {
  let n = i32(u_material.fid${s}_params.x);
  if (n <= 0) { return 1.0e6; }        // nothing here: unbounded empty space
  var min_d2 = 1.0e12;
  for (var k = 0; k < n; k = k + 1) {
    let sp = u_material.fid${s}_spheres[k];
    if (sp.w <= 0.0) { continue; }
    let dv = wp - sp.xyz;
    min_d2 = min(min_d2, dot(dv, dv));
  }
  return max(sqrt(min_d2) - u_material.fid${s}_params2.z, 0.0);
}`
    );
  }
  samplingWGSL(s) {
    return (
      /* wgsl */
      `
fn sample_field_fid${s}(wp : vec3<f32>, rd : vec3<f32>) -> vec4<f32> {
  // an attached TransformField warps where the spheres appear (slicer_wgpu parity)
  let wp_r = transform_point_fid${s}(wp);
  let n = i32(u_material.fid${s}_params.x);
  var best_depth = -1.0;
  var best_center = vec3<f32>(0.0);
  var best_color = vec4<f32>(0.0);
  var best_k = -1;
  var found = false;
  for (var k = 0; k < n; k = k + 1) {
    let sp = u_material.fid${s}_spheres[k];
    if (sp.w <= 0.0) { continue; }
    // screen-space: sp.w is a PIXEL radius -> world radius = px * distance(eye) / focal_px,
    // so the sphere stays a constant size on screen. Otherwise sp.w is a world radius.
    ${this.screen ? `let r = sp.w * length(u_cam.eye.xyz - sp.xyz) / max(u_cam.size.z, 1.0);` : `let r = sp.w;`}
    let depth = r - length(wp_r - sp.xyz);   // > 0 -> inside this sphere
    if (depth > best_depth) { best_depth = depth; best_center = sp.xyz; best_color = u_material.fid${s}_colors[k]; best_k = k; found = true; }
  }
  if (!found || best_depth <= 0.0) { return vec4<f32>(0.0); }

  let to_wp = wp_r - best_center;
  var n_hat = to_wp / max(length(to_wp), 1e-6);
  if (dot(n_hat, -rd) < 0.0) { n_hat = -n_hat; }
  let view_dir = normalize(-rd);            // headlight (== normalize(ray_origin - wp) for t>0)
  let ldotn = max(dot(view_dir, n_hat), 0.0);
  let refl = normalize(2.0 * ldotn * n_hat - view_dir);
  let rdotv = max(dot(refl, view_dir), 0.0);

  let sh = u_material.fid${s}_params.z;
  let ka = u_material.fid${s}_params.w; let kd = u_material.fid${s}_params2.x; let ks = u_material.fid${s}_params2.y;
  let base = best_color.rgb;
  let highlight = mix(base, u_material.fid${s}_light.rgb, 0.85);
  let lit = base * ka + base * (kd * ldotn) + highlight * (ks * pow(rdotv, sh));
  let col = srgb2physical(clamp(lit, vec3<f32>(0.0), vec3<f32>(1.0)));
  // Ghost mode: a non-active glyph emits HALF opacity so the ghost compositor leaves 50% of the
  // volume in front of it (partially hidden inside the render); the hovered one emits full (0%
  // residual -> fully visible). Same trick the transform gizmo uses for its active handle.
  ${this.ghost ? `let ghostScale = select(0.5, 1.0, best_k == i32(u_material.fid${s}_params2.w));` : `let ghostScale = 1.0;`}
  let opacity = clamp(best_color.a, 0.0, 1.0) * ghostScale;
  return vec4<f32>(col * opacity, opacity);
}`
    );
  }
  fillUniforms(out, off) {
    out[off + 0] = this.n;
    out[off + 1] = 1;
    out[off + 2] = this.sh;
    out[off + 3] = this.ka;
    out[off + 4] = this.kd;
    out[off + 5] = this.ks;
    out[off + 6] = this.maxR;
    out[off + 7] = this.active;
    out[off + 8] = this.light[0];
    out[off + 9] = this.light[1];
    out[off + 10] = this.light[2];
    out.set(this.spheres, off + 12);
    out.set(this.colors, off + 12 + MAX * 4);
  }
};

// ../../../var/folders/19/4p5m1b9j5k9f7qybvc64fbb454krph/T/tmp.kybDx5XIfL/render/capsule-field.ts
var MAX2 = 256;
var CapsuleField = class {
  kind = "cap";
  bindingCount = 0;
  segA = new Float32Array(MAX2 * 4);
  // (ax,ay,az,radius)
  segB = new Float32Array(MAX2 * 4);
  // (bx,by,bz,_)
  colors = new Float32Array(MAX2 * 4);
  n = 0;
  maxR = 0;
  clippable;
  ghost;
  providesSkip = true;
  screen;
  sh;
  ka;
  kd;
  ks;
  light;
  constructor(segments = [], opts = {}) {
    this.setSegments(segments);
    this.sh = opts.shininess ?? 40;
    this.ka = opts.kAmbient ?? 0.35;
    this.kd = opts.kDiffuse ?? 0.8;
    this.ks = opts.kSpecular ?? 0.35;
    this.light = opts.lightColor ?? [1, 1, 1];
    this.clippable = opts.clippable ?? true;
    this.ghost = opts.ghost ?? false;
    this.screen = opts.screenSpace ?? false;
  }
  setSegments(list) {
    this.n = Math.min(list.length, MAX2);
    this.segA.fill(0);
    this.segB.fill(0);
    this.colors.fill(0);
    this.maxR = 0;
    for (let i = 0; i < this.n; i++) {
      const s = list[i];
      this.segA.set([s.a[0], s.a[1], s.a[2], s.radius], i * 4);
      this.segB.set([s.b[0], s.b[1], s.b[2], 0], i * 4);
      this.colors.set(s.color, i * 4);
      this.maxR = Math.max(this.maxR, s.radius);
    }
  }
  get count() {
    return this.n;
  }
  uniformFloats() {
    return 12 + MAX2 * 4 * 3;
  }
  // params + params2 + light + segA + segB + colors
  sampleStep() {
    return 1;
  }
  aabb() {
    if (this.n === 0) return [[-1, -1, -1], [1, 1, 1]];
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < this.n; i++) {
      const r = this.screen ? 0 : this.segA[i * 4 + 3];
      for (let a = 0; a < 3; a++) {
        lo[a] = Math.min(lo[a], this.segA[i * 4 + a] - r, this.segB[i * 4 + a] - r);
        hi[a] = Math.max(hi[a], this.segA[i * 4 + a] + r, this.segB[i * 4 + a] + r);
      }
    }
    if (this.screen) {
      const diag = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
      const m = Math.max(40, diag * 0.15);
      for (let a = 0; a < 3; a++) {
        lo[a] -= m;
        hi[a] += m;
      }
    }
    return [lo, hi];
  }
  structMembers(s) {
    return [
      `  cap${s}_params : vec4<f32>,`,
      // n_segments, visible, shininess, k_ambient
      `  cap${s}_params2 : vec4<f32>,`,
      // k_diffuse, k_specular, max_radius, _
      `  cap${s}_light : vec4<f32>,`,
      // light_color.rgb, _
      `  cap${s}_segA : array<vec4<f32>, ${MAX2}>,`,
      `  cap${s}_segB : array<vec4<f32>, ${MAX2}>,`,
      `  cap${s}_colors : array<vec4<f32>, ${MAX2}>,`
    ].join("\n");
  }
  declareBindings(_s, _base) {
    return "";
  }
  bindEntries(_s, _base) {
    return [];
  }
  skipWGSL(s) {
    return (
      /* wgsl */
      `
fn cap_closest${s}(p : vec3<f32>, a : vec3<f32>, b : vec3<f32>) -> vec3<f32> {
  let ba = b - a;
  let h = clamp(dot(p - a, ba) / max(dot(ba, ba), 1e-8), 0.0, 1.0);
  return a + ba * h;
}
fn skip_cap${s}(wp : vec3<f32>) -> f32 {
  let n = i32(u_material.cap${s}_params.x);
  if (n <= 0) { return 1.0e6; }
  var best = 1.0e12;
  for (var k = 0; k < n; k = k + 1) {
    let A = u_material.cap${s}_segA[k];
    if (A.w <= 0.0) { continue; }
    let c = cap_closest${s}(wp, A.xyz, u_material.cap${s}_segB[k].xyz);
    ${this.screen ? `let r = A.w * length(u_cam.eye.xyz - c) / max(u_cam.size.z, 1.0);` : `let r = A.w;`}
    best = min(best, length(wp - c) - r);
  }
  return max(best, 0.0);
}`
    );
  }
  samplingWGSL(s) {
    return (
      /* wgsl */
      `
fn sample_field_cap${s}(wp : vec3<f32>, rd : vec3<f32>) -> vec4<f32> {
  let wp_r = transform_point_cap${s}(wp);
  let n = i32(u_material.cap${s}_params.x);
  var best_depth = -1.0;
  var best_c = vec3<f32>(0.0);
  var best_color = vec4<f32>(0.0);
  var found = false;
  for (var k = 0; k < n; k = k + 1) {
    let A = u_material.cap${s}_segA[k];
    if (A.w <= 0.0) { continue; }
    let c = cap_closest${s}(wp_r, A.xyz, u_material.cap${s}_segB[k].xyz);
    ${this.screen ? `let r = A.w * length(u_cam.eye.xyz - c) / max(u_cam.size.z, 1.0);` : `let r = A.w;`}
    let depth = r - length(wp_r - c);
    if (depth > best_depth) { best_depth = depth; best_c = c; best_color = u_material.cap${s}_colors[k]; found = true; }
  }
  if (!found || best_depth <= 0.0) { return vec4<f32>(0.0); }

  let to_wp = wp_r - best_c;
  var n_hat = to_wp / max(length(to_wp), 1e-6);
  if (dot(n_hat, -rd) < 0.0) { n_hat = -n_hat; }
  let view_dir = normalize(-rd);
  let ldotn = max(dot(view_dir, n_hat), 0.0);
  let refl = normalize(2.0 * ldotn * n_hat - view_dir);
  let rdotv = max(dot(refl, view_dir), 0.0);
  let sh = u_material.cap${s}_params.z;
  let ka = u_material.cap${s}_params.w; let kd = u_material.cap${s}_params2.x; let ks = u_material.cap${s}_params2.y;
  let base = best_color.rgb;
  let highlight = mix(base, u_material.cap${s}_light.rgb, 0.85);
  let lit = base * ka + base * (kd * ldotn) + highlight * (ks * pow(rdotv, sh));
  let col = srgb2physical(clamp(lit, vec3<f32>(0.0), vec3<f32>(1.0)));
  ${this.ghost ? `let ghostScale = 0.5;` : `let ghostScale = 1.0;`}
  let opacity = clamp(best_color.a, 0.0, 1.0) * ghostScale;
  return vec4<f32>(col * opacity, opacity);
}`
    );
  }
  fillUniforms(out, off) {
    out[off + 0] = this.n;
    out[off + 1] = 1;
    out[off + 2] = this.sh;
    out[off + 3] = this.ka;
    out[off + 4] = this.kd;
    out[off + 5] = this.ks;
    out[off + 6] = this.maxR;
    out[off + 7] = -1;
    out[off + 8] = this.light[0];
    out[off + 9] = this.light[1];
    out[off + 10] = this.light[2];
    out.set(this.segA, off + 12);
    out.set(this.segB, off + 12 + MAX2 * 4);
    out.set(this.colors, off + 12 + MAX2 * 8);
  }
};

// ../../../var/folders/19/4p5m1b9j5k9f7qybvc64fbb454krph/T/tmp.kybDx5XIfL/render/roi-box-field.ts
var RoiBoxField = class {
  kind = "roi";
  bindingCount = 0;
  // procedural — all state in the uniform block
  clippable = false;
  // the frame sits on the clip planes; never clip it
  providesSkip = true;
  // sparse SDF -> cheap via empty-space skipping
  center;
  half;
  color;
  opacity;
  bar;
  constructor(center, half, opts = {}) {
    this.center = [...center];
    this.half = [...half];
    this.color = opts.color ?? [1, 0.85, 0.25];
    this.opacity = opts.opacity ?? 1;
    this.bar = opts.barHalfMm ?? 1.5;
  }
  /** Update the box (a drag) — caller does scene.syncUniforms() + redraw. */
  setBox(center, half) {
    this.center = [...center];
    this.half = [...half];
  }
  get boxCenter() {
    return [...this.center];
  }
  get boxHalf() {
    return [...this.half];
  }
  uniformFloats() {
    return 16;
  }
  // center(4) + half(4) + color(4) + params(4)
  sampleStep() {
    return Math.max(0.5 * this.bar, 0.25);
  }
  aabb() {
    const m = this.bar + 0.5;
    return [
      [this.center[0] - this.half[0] - m, this.center[1] - this.half[1] - m, this.center[2] - this.half[2] - m],
      [this.center[0] + this.half[0] + m, this.center[1] + this.half[1] + m, this.center[2] + this.half[2] + m]
    ];
  }
  structMembers(s) {
    return [
      `  roi${s}_center : vec4<f32>,`,
      // cx,cy,cz,_
      `  roi${s}_half : vec4<f32>,`,
      // hx,hy,hz,_
      `  roi${s}_color : vec4<f32>,`,
      // rgb, opacity
      `  roi${s}_params : vec4<f32>,`
      // bar_half, _, _, _
    ].join("\n");
  }
  declareBindings() {
    return "";
  }
  bindEntries() {
    return [];
  }
  samplingWGSL(s) {
    return (
      /* wgsl */
      `
fn sd_box_frame${s}(p0 : vec3<f32>, b : vec3<f32>, e : f32) -> f32 {
  let p = abs(p0) - b;
  let q = abs(p + vec3<f32>(e)) - vec3<f32>(e);
  return min(min(
    length(max(vec3<f32>(p.x, q.y, q.z), vec3<f32>(0.0))) + min(max(p.x, max(q.y, q.z)), 0.0),
    length(max(vec3<f32>(q.x, p.y, q.z), vec3<f32>(0.0))) + min(max(q.x, max(p.y, q.z)), 0.0)),
    length(max(vec3<f32>(q.x, q.y, p.z), vec3<f32>(0.0))) + min(max(q.x, max(q.y, p.z)), 0.0));
}
fn sd_roi${s}(wp : vec3<f32>) -> f32 {
  return sd_box_frame${s}(wp - u_material.roi${s}_center.xyz, u_material.roi${s}_half.xyz, u_material.roi${s}_params.x);
}
fn skip_roi${s}(wp : vec3<f32>) -> f32 {
  // exact exterior distance to the bars, minus a bar-width margin (stays conservative)
  return max(sd_roi${s}(wp) - u_material.roi${s}_params.x, 0.0);
}
fn sample_field_roi${s}(wp : vec3<f32>, rd : vec3<f32>) -> vec4<f32> {
  let op0 = u_material.roi${s}_color.a;
  if (op0 <= 0.0) { return vec4<f32>(0.0); }
  let sd = sd_roi${s}(wp);
  // crisp opaque bar: ~1 inside, AA-ramp to 0 across ~half a sample step at the surface
  let op = clamp(0.5 - sd / max(u_material.scene.x, 1e-3), 0.0, 1.0) * op0;
  if (op <= 0.0) { return vec4<f32>(0.0); }
  let col = srgb2physical(u_material.roi${s}_color.rgb);   // flat/unlit, the Slicer widget look
  return vec4<f32>(col * op, op);
}`
    );
  }
  skipWGSL(s) {
    return "";
  }
  // skip_roi<s> is emitted by samplingWGSL above
  fillUniforms(out, off) {
    out[off + 0] = this.center[0];
    out[off + 1] = this.center[1];
    out[off + 2] = this.center[2];
    out[off + 4] = this.half[0];
    out[off + 5] = this.half[1];
    out[off + 6] = this.half[2];
    out[off + 8] = this.color[0];
    out[off + 9] = this.color[1];
    out[off + 10] = this.color[2];
    out[off + 11] = this.opacity;
    out[off + 12] = this.bar;
  }
};

// ../../../var/folders/19/4p5m1b9j5k9f7qybvc64fbb454krph/T/tmp.kybDx5XIfL/render/bake.ts
var INIT_WGSL = (
  /* wgsl */
  `
struct U { dims : vec4<u32> };
@group(0) @binding(0) var t_label : texture_3d<u32>;
@group(0) @binding(1) var t_out : texture_storage_3d<rgba16float, write>;
@group(0) @binding(2) var<uniform> u_pal : array<vec4<f32>, 256>;
@group(0) @binding(3) var<uniform> u : U;
@compute @workgroup_size(4, 4, 4)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  if (any(gid >= u.dims.xyz)) { return; }
  let label = textureLoad(t_label, vec3<i32>(gid), 0).r;
  let pal = u_pal[label & 255u];
  let present = select(0.0, 1.0, label != 0u);
  textureStore(t_out, vec3<i32>(gid), vec4<f32>(pal.rgb, present * pal.a));
}`
);
var BLUR_WGSL = (
  /* wgsl */
  `
struct U { dims : vec4<u32>, axis_r : vec4<u32>, w : array<vec4<f32>, 4> };  // axis, radius; half-kernel weights
@group(0) @binding(0) var t_in : texture_3d<f32>;
@group(0) @binding(1) var t_out : texture_storage_3d<rgba16float, write>;
@group(0) @binding(2) var<uniform> u : U;
fn wt(i : u32) -> f32 { return u.w[i >> 2u][i & 3u]; }
@compute @workgroup_size(4, 4, 4)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  if (any(gid >= u.dims.xyz)) { return; }
  let c = vec3<i32>(gid);
  let dmax = vec3<i32>(u.dims.xyz) - vec3<i32>(1);
  var av = vec3<i32>(0);
  if (u.axis_r.x == 0u) { av = vec3<i32>(1,0,0); } else if (u.axis_r.x == 1u) { av = vec3<i32>(0,1,0); } else { av = vec3<i32>(0,0,1); }
  let center = textureLoad(t_in, c, 0);
  var asum = center.a * wt(0u);
  let R = i32(u.axis_r.y);
  for (var i = 1; i <= R; i = i + 1) {
    let o = av * i;
    let p1 = clamp(c + o, vec3<i32>(0), dmax);
    let p2 = clamp(c - o, vec3<i32>(0), dmax);
    asum = asum + wt(u32(i)) * (textureLoad(t_in, p1, 0).a + textureLoad(t_in, p2, 0).a);
  }
  textureStore(t_out, c, vec4<f32>(center.rgb, asum));
}`
);
function gaussHalfKernel(sigma) {
  const radius = Math.max(1, Math.min(15, Math.ceil(3 * sigma)));
  const raw = new Float32Array(radius + 1);
  let total = 0;
  for (let i = 0; i <= radius; i++) {
    raw[i] = Math.exp(-(i * i) / (2 * sigma * sigma));
    total += (i === 0 ? 1 : 2) * raw[i];
  }
  const w = new Float32Array(16);
  for (let i = 0; i <= radius; i++) w[i] = raw[i] / total;
  return { radius, w };
}
var ColorizeBaker = class {
  /** `label` is either a CPU labelmap (baker allocates + uploads its own r8uint texture, the classic
   *  path) OR an EXTERNAL r8uint 3D texture the baker only READS (the shared-buffer path used by
   *  `algorithms/EditableSegmentation` — a compute effect writes the label texture on-GPU and the baker
   *  re-colorizes from it, no CPU round-trip). An external texture must be `r8uint` with at least
   *  TEXTURE_BINDING usage; the baker never writes or destroys it. */
  constructor(dev, label, dims) {
    this.dev = dev;
    this.dims = dims;
    const [dx, dy, dz] = dims;
    if (label instanceof GPUTexture) {
      this.labelTex = label;
      this.ownsLabel = false;
    } else {
      this.labelTex = dev.createTexture({ size: dims, dimension: "3d", format: "r8uint", usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
      dev.queue.writeTexture({ texture: this.labelTex }, label, { bytesPerRow: dx, rowsPerImage: dy }, dims);
      this.ownsLabel = true;
    }
    this.palBuf = dev.createBuffer({ size: 256 * 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.dimsBuf = dev.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    dev.queue.writeBuffer(this.dimsBuf, 0, new Uint32Array([dx, dy, dz, 0]));
    this.initPipe = dev.createComputePipeline({ layout: "auto", compute: { module: dev.createShaderModule({ code: INIT_WGSL }), entryPoint: "main" } });
    this.blurPipe = dev.createComputePipeline({ layout: "auto", compute: { module: dev.createShaderModule({ code: BLUR_WGSL }), entryPoint: "main" } });
    this.g = [Math.ceil(dx / 4), Math.ceil(dy / 4), Math.ceil(dz / 4)];
  }
  labelTex;
  ownsLabel;
  // false when the label texture is owned externally (shared buffer)
  scratch;
  // blur ping-pong (lazy; only when sigma > 0)
  palBuf;
  dimsBuf;
  initPipe;
  blurPipe;
  g;
  /** Re-upload an EDITED labelmap (same dims). Follow with bakeInto() to re-colorize into the caller's
   *  existing output textures — an in-place replace (no re-allocation, so a segmentation edit updates
   *  smoothly with no flash). */
  updateLabelmap(labelmap) {
    if (!this.ownsLabel) throw new Error("ColorizeBaker.updateLabelmap: label texture is external (write it via the owner, e.g. a compute effect), then call bakeInto()");
    const [dx, dy] = this.dims;
    this.dev.queue.writeTexture({ texture: this.labelTex }, labelmap, { bytesPerRow: dx, rowsPerImage: dy }, this.dims);
  }
  /** Allocate an output texture sized/typed for this baker's labelmap (caller owns it). */
  output() {
    return this.dev.createTexture({ size: this.dims, dimension: "3d", format: "rgba16float", usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING });
  }
  /** (Re)colorize into `out` with `palette` (256*4 f32: rgb + presence*opacity) and Gaussian
   *  `sigmaVoxels` (0 = crisp, for the 2D slice overlay). In place — reuses everything resident. */
  bakeInto(out, palette, sigmaVoxels = 1.5) {
    const dev = this.dev, [gx, gy, gz] = this.g, [dx, dy, dz] = this.dims;
    const palData = new Float32Array(256 * 4);
    palData.set(palette.subarray(0, Math.min(palette.length, 256 * 4)));
    dev.queue.writeBuffer(this.palBuf, 0, palData);
    const enc = dev.createCommandEncoder();
    const smooth = sigmaVoxels > 0;
    if (smooth && !this.scratch) this.scratch = this.output();
    const initDst = smooth ? this.scratch : out;
    const initBind = dev.createBindGroup({ layout: this.initPipe.getBindGroupLayout(0), entries: [
      { binding: 0, resource: this.labelTex.createView() },
      { binding: 1, resource: initDst.createView() },
      { binding: 2, resource: { buffer: this.palBuf } },
      { binding: 3, resource: { buffer: this.dimsBuf } }
    ] });
    {
      const p = enc.beginComputePass();
      p.setPipeline(this.initPipe);
      p.setBindGroup(0, initBind);
      p.dispatchWorkgroups(gx, gy, gz);
      p.end();
    }
    if (smooth) {
      const s = this.scratch;
      const { radius, w } = gaussHalfKernel(sigmaVoxels);
      const passes = [[s, out, 0], [out, s, 1], [s, out, 2]];
      for (const [src, dst, axis2] of passes) {
        const ub = dev.createBuffer({ size: 16 + 16 + 64, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
        dev.queue.writeBuffer(ub, 0, new Uint32Array([dx, dy, dz, 0, axis2, radius, 0, 0]));
        dev.queue.writeBuffer(ub, 32, w);
        const b = dev.createBindGroup({ layout: this.blurPipe.getBindGroupLayout(0), entries: [
          { binding: 0, resource: src.createView() },
          { binding: 1, resource: dst.createView() },
          { binding: 2, resource: { buffer: ub } }
        ] });
        const p = enc.beginComputePass();
        p.setPipeline(this.blurPipe);
        p.setBindGroup(0, b);
        p.dispatchWorkgroups(gx, gy, gz);
        p.end();
      }
    }
    dev.queue.submit([enc.finish()]);
  }
  destroy() {
    if (this.ownsLabel) this.labelTex.destroy();
    this.scratch?.destroy();
    this.palBuf.destroy();
    this.dimsBuf.destroy();
  }
};

// ../../../var/folders/19/4p5m1b9j5k9f7qybvc64fbb454krph/T/tmp.kybDx5XIfL/render/zarr.ts
var ZDT = {
  "<f4": Float32Array,
  "<f8": Float64Array,
  "<i4": Int32Array,
  "<u4": Uint32Array,
  "<i2": Int16Array,
  "<u2": Uint16Array,
  "|i1": Int8Array,
  "|u1": Uint8Array,
  "<i1": Int8Array,
  "<u1": Uint8Array
};
async function inflateDeflate(buf) {
  const ds = new DecompressionStream("deflate");
  return await new Response(new Response(buf).body.pipeThrough(ds)).arrayBuffer();
}
var blobFetch = (url) => fetch(url);
function setBlobFetch(f) {
  blobFetch = f ?? ((url) => fetch(url));
}
function getBlobFetch() {
  return blobFetch;
}
async function fetchZarrVolume(blobBase, z, onBytes, concurrency = 12) {
  const zv = await fetchZarrVolumeNative(blobBase, z, onBytes, concurrency);
  const data = zv.data instanceof Float32Array ? zv.data : Float32Array.from(zv.data);
  return { data, dims: zv.dims, range: zv.range };
}
async function fetchZarrVolumeNative(blobBase, z, onBytes, concurrency = 12) {
  const Ctor = ZDT[z.dtype] ?? Int16Array;
  const [nz, ny, nx] = z.shape, [cz, cy, cx] = z.chunks, [ncz, ncy, ncx] = z.chunkGrid;
  const hashes = z.chunkHashes;
  const posBase = blobBase + z.dir + "/" + z.dataset + "/";
  const chunkUrl = (kk, jj, ii) => hashes ? blobBase + hashes[kk + "." + jj + "." + ii] : posBase + kk + "." + jj + "." + ii;
  const out = new Ctor(nz * ny * nx);
  let lo = Infinity, hi = -Infinity;
  const jobs = [];
  for (let kk = 0; kk < ncz; kk++) for (let jj = 0; jj < ncy; jj++) for (let ii = 0; ii < ncx; ii++) jobs.push([kk, jj, ii]);
  let idx = 0;
  const worker = async () => {
    while (idx < jobs.length) {
      const [kk, jj, ii] = jobs[idx++];
      const resp = await blobFetch(chunkUrl(kk, jj, ii));
      let gz;
      if (resp.body && onBytes) {
        const parts = [];
        const rd = resp.body.getReader();
        let total = 0;
        for (; ; ) {
          const { done, value } = await rd.read();
          if (done) break;
          parts.push(value);
          total += value.byteLength;
          onBytes(value.byteLength);
        }
        const all = new Uint8Array(total);
        let o = 0;
        for (const p of parts) {
          all.set(p, o);
          o += p.byteLength;
        }
        gz = all.buffer;
      } else {
        gz = await resp.arrayBuffer();
        onBytes?.(gz.byteLength);
      }
      const chunk = new Ctor(await inflateDeflate(gz));
      const z0 = kk * cz, y0 = jj * cy, x0 = ii * cx;
      const zw = Math.min(cz, nz - z0), yw = Math.min(cy, ny - y0), xw = Math.min(cx, nx - x0);
      for (let zz = 0; zz < zw; zz++) {
        for (let yy = 0; yy < yw; yy++) {
          const src = (zz * cy + yy) * cx;
          const dst = ((z0 + zz) * ny + (y0 + yy)) * nx + x0;
          for (let xx = 0; xx < xw; xx++) {
            const v = chunk[src + xx];
            out[dst + xx] = v;
            if (v < lo) lo = v;
            if (v > hi) hi = v;
          }
        }
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, jobs.length) }, worker));
  return { data: out, dtype: z.dtype, dims: [nx, ny, nz], range: [lo, hi] };
}

// ../../../var/folders/19/4p5m1b9j5k9f7qybvc64fbb454krph/T/tmp.kybDx5XIfL/logic/transforms.ts
var IDENTITY4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
function rowMul(a, b) {
  const out = new Array(16).fill(0);
  for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) {
    let s = 0;
    for (let k = 0; k < 4; k++) s += a[r * 4 + k] * b[k * 4 + c];
    out[r * 4 + c] = s;
  }
  return out;
}
var parentTransformId = (n) => (n?.refs?.transform ?? [])[0];
function worldMatrix(transformId, nodes, _seen = /* @__PURE__ */ new Set()) {
  if (!transformId) return IDENTITY4.slice();
  if (_seen.has(transformId)) return IDENTITY4.slice();
  _seen.add(transformId);
  const t = nodes.get(transformId);
  if (!t || t.type !== "transform") return IDENTITY4.slice();
  const local = t.matrix ?? IDENTITY4;
  const parent = parentTransformId(t);
  return parent ? rowMul(worldMatrix(parent, nodes, _seen), local) : local.slice();
}
function worldForNode(node, nodes) {
  return worldMatrix(parentTransformId(node), nodes);
}

// ../../../var/folders/19/4p5m1b9j5k9f7qybvc64fbb454krph/T/tmp.kybDx5XIfL/render/scene-volume.ts
function interpTF(tf, s, comps) {
  if (!tf.length) return new Array(comps).fill(0);
  if (s <= tf[0][0]) return tf[0].slice(1, 1 + comps);
  const last = tf[tf.length - 1];
  if (s >= last[0]) return last.slice(1, 1 + comps);
  for (let i = 1; i < tf.length; i++) {
    if (s <= tf[i][0]) {
      const a = tf[i - 1], b = tf[i];
      const u = (s - a[0]) / Math.max(b[0] - a[0], 1e-9);
      return Array.from({ length: comps }, (_, c) => a[1 + c] + u * (b[1 + c] - a[1 + c]));
    }
  }
  return last.slice(1, 1 + comps);
}
function lutFromTransferFunctions(colorTF, opacityTF, clim) {
  const lut = new Uint8Array(256 * 4);
  for (let i = 0; i < 256; i++) {
    const s = clim[0] + i / 255 * (clim[1] - clim[0]);
    const [r, g, b] = interpTF(colorTF, s, 3);
    const [a] = interpTF(opacityTF, s, 1);
    lut[i * 4 + 0] = Math.round(Math.max(0, Math.min(1, r)) * 255);
    lut[i * 4 + 1] = Math.round(Math.max(0, Math.min(1, g)) * 255);
    lut[i * 4 + 2] = Math.round(Math.max(0, Math.min(1, b)) * 255);
    lut[i * 4 + 3] = Math.round(Math.max(0, Math.min(1, a)) * 255);
  }
  return lut;
}

// ../../../var/folders/19/4p5m1b9j5k9f7qybvc64fbb454krph/T/tmp.kybDx5XIfL/render/livescene.ts
var LiveScene = class {
  // LiveScene is the pure data model — no wire. A LiveSync (render/livesync.ts) owns the transport,
  // reconnect, coalescing, and echo suppression; it drives this model via receiveEvent()/applyRemote()
  // and observes it via subscribe(). httpBase stays only so managers can resolve blob URLs (blobBase).
  constructor(httpBase, managers) {
    this.httpBase = httpBase;
    this.managers = managers;
  }
  nodes = /* @__PURE__ */ new Map();
  view;
  // the renderer surface managers drive
  /** This place's origin id — stamps local writes and drives echo suppression. */
  origin = "local";
  seq = 0;
  // monotonic _changes sequence
  changeSubs = /* @__PURE__ */ new Set();
  blobBase() {
    return new URL("blobs/", this.httpBase).href;
  }
  find(type) {
    for (const n of this.nodes.values()) if (n.type === type) return n;
    return void 0;
  }
  /** The union of node types the DisplayableManagers care about; LiveSync subscribes the peer to
   *  these on (re)connect. Public because LiveSync — not the model — owns the wire. */
  subscribedTypes() {
    return [...new Set(this.managers.flatMap((m) => m.interestedTypes))];
  }
  /** Union of node types the managers reproduce locally — the peer skips re-streaming their bulk updates
   *  (ARCHITECTURE: consumer-declared local authority over deterministic bulk). LiveSync sends it on subscribe. */
  localBulk() {
    return [...new Set(this.managers.flatMap((m) => m.localBulkTypes ?? []))];
  }
  interested(type) {
    return type ? this.managers.filter((m) => m.interestedTypes.includes(type)) : [];
  }
  // ── local authority + the _changes feed (ARCHITECTURE-2026-08-02) ───────────
  /** Observe the `_changes` feed. Controls use it to reflect current node state; LiveSync uses it to
   *  replicate out. Returns an unsubscribe function. */
  subscribe(cb) {
    this.changeSubs.add(cb);
    return () => {
      this.changeSubs.delete(cb);
    };
  }
  feed(c) {
    for (const cb of this.changeSubs) {
      try {
        cb(c);
      } catch {
      }
    }
  }
  /** LOCAL authoritative write — how a Control or Interactor changes the scene. Applies the op to the
   *  model IMMEDIATELY (optimistic), notifies displayers, emits on the `_changes` feed, and — if the
   *  op is locally-originated — queues it for sync. Standalone and connected run the identical path;
   *  "connected" only adds a LiveSync peer downstream. Echo suppression is by construction: only
   *  local-origin ops are sent out, and an inbound remote op is applied via `applyRemote`, never here. */
  write(op) {
    const stamped = { ...op, origin: op.origin ?? this.origin, v: op.v ?? ++this.seq, role: op.role ?? "human" };
    const r = applyOp(this.nodes, stamped);
    if (r.changed) this.applied(r, stamped.origin, stamped.v, stamped);
  }
  writeMany(ops) {
    for (const o of ops) this.write(o);
  }
  /** Apply an op that arrived from a peer (inbound remote). Same mutation + notify as a local write,
   *  but NOT re-sent (echo suppression). Not yet on the wire path (inbound is still event-shaped in
   *  `handle`); present so Controls/tests exercise the symmetric remote path. */
  applyRemote(op) {
    const r = applyOp(this.nodes, op);
    if (r.changed) this.applied(r, op.origin ?? "remote", op.v ?? ++this.seq);
  }
  /** Fan a completed op mutation out to displayers + the `_changes` feed. `op` is set only for LOCAL
   *  writes so LiveSync replicates them (echo suppression: remote/event changes carry no op). */
  applied(r, origin, v, op) {
    if (r.kind === "del") {
      for (const m of this.managers) m.onNodeRemoved?.(r.id, this);
      this.feed({ id: r.id, kind: "remove", origin, v, op });
      return;
    }
    const node = this.nodes.get(r.id);
    if (!node) return;
    for (const m of this.interested(node.type)) m.onNodeAdded?.(node, this);
    this.feed({ id: r.id, type: node.type, kind: "upsert", origin, v, node, op });
  }
  // ── replay (SceneRecorder) ──────────────────────────────────────────────────
  // When applyView is false the model + _changes feed still update on every inbound event (so a
  // SceneRecorder keeps a LOSSLESS record of the live session), but the DISPLAYABLE MANAGERS are NOT
  // driven — the view is under replay control via applySnapshot(). Resuming live re-attaches the view
  // to the current model. This is the DVR head advancing while you scrub the past.
  applyView = true;
  /** Enter/leave replay mode. Leaving does NOT itself repaint — the caller reconciles the view to the
   *  desired node map (present or a seeked past) with applySnapshot(). */
  setLive(on) {
    this.applyView = on;
  }
  /** Drive the displayable managers so the VIEW reflects `target` (a full node map — the live model, or
   *  a SceneRecorder.seek(t) reconstruction), reconciling from `from` (what the view currently shows).
   *  Emits nothing on the _changes feed and does NOT mutate this.nodes — replay must not pollute the
   *  recording nor the authoritative model. Removes gone nodes, (re)adds new/changed ones (JSON-diff);
   *  heavy GPU resources keyed by id are reused by the managers, so scrubbing is cheap after the first
   *  fetch. */
  async applySnapshot(target, from, opts) {
    for (const [id, node] of from) {
      if (!target.has(id)) for (const m of this.interested(node.type)) m.onNodeRemoved?.(id, this);
    }
    for (const [id, node] of target) {
      const prev = from.get(id);
      if (!prev || JSON.stringify(prev) !== JSON.stringify(node) || opts?.force?.(node)) {
        for (const m of this.interested(node.type)) await m.onNodeAdded?.(node, this);
      }
    }
  }
  /** Apply one inbound event from a peer (via LiveSync). Slicer sends event-shaped changes (NodeAdded
   *  upsert / NodeRemoved / CameraModified / SceneClosed); each mutates the model, notifies displayers
   *  (unless replay froze the view), and emits on the `_changes` feed with a remote origin so Controls
   *  and the SceneRecorder reflect it. */
  /** A node this place created with a provisional id (put) now has the peer's real id: move it. */
  aliasNode(clientId, realId) {
    if (clientId === realId) return;
    const node = this.nodes.get(clientId);
    if (!node) return;
    this.nodes.delete(clientId);
    node.id = realId;
    this.nodes.set(realId, node);
    if (this.applyView) for (const m of this.interested(node.type)) {
      m.onNodeRemoved?.(clientId, this);
      m.onNodeAdded?.(node, this);
    }
    this.feed({ id: clientId, type: node.type, kind: "remove", origin: "remote", v: ++this.seq });
    this.feed({ id: realId, type: node.type, kind: "upsert", origin: "remote", v: ++this.seq, node });
  }
  async receiveEvent(ev, origin = "remote") {
    const e = ev.event;
    const live = this.applyView;
    if (e === "NodeAdded" && ev.node) {
      const node = ev.node;
      if (typeof ev.clientId === "string") this.aliasNode(ev.clientId, node.id);
      this.nodes.set(node.id, node);
      if (live) for (const m of this.interested(node.type)) await m.onNodeAdded?.(node, this);
      this.feed({ id: node.id, type: node.type, kind: "upsert", origin, v: ++this.seq, node });
    } else if (e === "NodeRemoved") {
      const id = ev.sourceId;
      const node = this.nodes.get(id);
      this.nodes.delete(id);
      if (live) for (const m of this.interested(node?.type)) m.onNodeRemoved?.(id, this);
      this.feed({ id, type: node?.type, kind: "remove", origin, v: ++this.seq });
    } else if (e === "SnapshotComplete") {
    } else if (e === "SceneClosed") {
      this.nodes.clear();
      if (live) for (const m of this.managers) m.onSceneClosed?.(this);
      this.feed({ id: "", kind: "reset", origin, v: ++this.seq });
    } else if (e === "SegmentationDisplayModified") {
      const id = ev.sourceId;
      const node = this.nodes.get(id);
      const disp = ev.display;
      if (node && disp) {
        for (const k of ["visible", "opacity", "fill2D", "outline2D", "segments"]) {
          if (k in disp) node[k] = disp[k];
        }
      }
      if (live) for (const m of this.interested("segmentation")) await m.onEvent?.(ev, this);
      if (node) this.feed({ id, type: "segmentation", kind: "upsert", origin, v: ++this.seq, node });
    } else if (e === "CameraModified") {
      const id = ev.sourceId;
      const node = this.nodes.get(id);
      if (node) {
        for (const k of ["position", "focalPoint", "viewUp", "viewAngle", "parallelScale"]) {
          if (k in ev) node[k] = ev[k];
        }
      }
      if (live) for (const m of this.interested("camera")) await m.onEvent?.(ev, this);
      if (node) this.feed({ id, type: "camera", kind: "upsert", origin, v: ++this.seq, node });
    } else {
      const t = this.nodes.get(ev.sourceId)?.type;
      if (live) for (const m of this.interested(t)) await m.onEvent?.(ev, this);
    }
  }
};
var CameraDisplayableManager = class {
  interestedTypes = ["camera"];
  last;
  apply(n, scene) {
    this.last = {
      position: n.position,
      focalPoint: n.focalPoint,
      viewUp: n.viewUp,
      viewAngle: n.viewAngle,
      parallelScale: n.parallelScale
    };
    scene.view?.setCamera(this.last);
  }
  onNodeAdded(node, scene) {
    this.apply(node, scene);
  }
  onEvent(ev, scene) {
    if (ev.event === "CameraModified") this.apply(ev, scene);
  }
};
var MarkupsDisplayableManager = class {
  interestedTypes = ["markup"];
  nodes = /* @__PURE__ */ new Map();
  // markup id -> its full node (points + geometry)
  field;
  // control-point glyphs (all markup types)
  lines;
  // connectors: line/angle/curve/plane geometry
  spheresFor(node) {
    const col = node.color ?? [1, 0.85, 0.2, 1];
    const cps = node.controlPoints ?? [];
    const radius = 3 * (node.glyphScale ?? 3);
    return cps.map((cp) => ({ center: cp.position, radius, color: [col[0], col[1], col[2], 1] }));
  }
  roiFields = /* @__PURE__ */ new Map();
  syncRoi(node, scene) {
    const key = "roi:" + node.id;
    if (node.markupType !== "roi" || node.visible === false || !node.center || !node.size) {
      if (this.roiFields.delete(key)) scene.view?.removeField(key);
      return;
    }
    const c = node.center, sz = node.size, col = node.color ?? [1, 0.85, 0.25, 1];
    const f = new RoiBoxField(c, [sz[0] / 2, sz[1] / 2, sz[2] / 2], { color: [col[0], col[1], col[2]] });
    this.roiFields.set(key, f);
    scene.view?.setField(key, f);
  }
  /** Per-type connector geometry: line/angle connect consecutive control points; curve/closedCurve
   *  use Slicer's interpolated world polyline (closedCurve wraps); plane uses its 4 world corners. */
  segmentsFor(node) {
    const t = node.markupType;
    const col = node.color ?? [1, 0.85, 0.2, 1];
    const c = [col[0], col[1], col[2], 1];
    const cps = (node.controlPoints ?? []).map((p) => p.position);
    let pts = [];
    let closed = false;
    if (t === "line" || t === "angle") pts = cps;
    else if (t === "curve") pts = node.linePoints ?? cps;
    else if (t === "closedCurve") {
      pts = node.linePoints ?? cps;
      closed = true;
    } else if (t === "plane") {
      pts = node.corners ?? [];
      closed = true;
    } else return [];
    const segs = [];
    for (let i = 0; i + 1 < pts.length; i++) segs.push({ a: pts[i], b: pts[i + 1], radius: 3, color: c });
    if (closed && pts.length > 2) segs.push({ a: pts[pts.length - 1], b: pts[0], radius: 3, color: c });
    return segs;
  }
  allSpheres() {
    const out = [];
    for (const n of this.nodes.values()) out.push(...this.spheresFor(n));
    return out;
  }
  allSegments() {
    const out = [];
    for (const n of this.nodes.values()) out.push(...this.segmentsFor(n));
    return out;
  }
  /** 2D overlay items for the slice views: every control point (drawn in-plane or as a projection)
   *  and the connector polylines. Mirrors vtkMRMLMarkupsDisplayableManager's slice-view actors. */
  overlayItems() {
    const out = [];
    for (const n of this.nodes.values()) {
      const col = n.color ?? [1, 0.85, 0.2, 1];
      if (n.visible === false) continue;
      const cps = n.controlPoints ?? [];
      const radiusPx = Math.max(2, (n.glyphScale ?? 3) * 2);
      for (const cp of cps) out.push({ kind: "point", ras: cp.position, color: col, radiusPx, label: cp.label });
      const segs = this.segmentsFor(n);
      if (segs.length) {
        const pts = [segs[0].a, ...segs.map((sg) => sg.b)];
        out.push({ kind: "polyline", points: pts, color: col, widthPx: 2 });
      }
    }
    return out;
  }
  refresh(scene, first = false) {
    scene.view?.setOverlay?.("*", "markups", this.overlayItems());
    if (!this.field) this.field = new FiducialField(this.allSpheres(), { screenSpace: true, ghost: true, shininess: 60 });
    else this.field.setSpheres(this.allSpheres());
    if (!this.lines) this.lines = new CapsuleField(this.allSegments(), { screenSpace: true, ghost: true });
    else this.lines.setSegments(this.allSegments());
    if (first) {
      scene.view?.setField("markups", this.field);
      scene.view?.setField("markupLines", this.lines);
    } else scene.view?.redraw();
  }
  /** Every draggable control point, in the same order allSpheres() lays them out. */
  handles() {
    const out = [];
    for (const n of this.nodes.values()) {
      const cps = n.controlPoints ?? [];
      cps.forEach((cp, index) => out.push({ id: n.id, index, ras: cp.position }));
    }
    return out;
  }
  /** Optimistic local move of one control point (SlicerLive drag), before Slicer echoes it back.
   *  Keeps the glyph under the cursor with zero round-trip latency. */
  moveLocal(id, index, ras, scene) {
    const n = this.nodes.get(id);
    const cps = n?.controlPoints;
    if (!cps || !cps[index]) return;
    cps[index].position = [...ras];
    this.refresh(scene);
  }
  // ORIGIN / echo suppression: while the user drags a control point locally, that point is the
  // authoritative source — suppress the (stale) echo of our OWN move so it can't rubber-band the
  // glyph. AUTO-EXPIRING (a deadline, not a sticky flag): `touch()` on every drag frame extends the
  // window; it lapses ~holdMs after the last move, so a drag that never cleanly releases (pointer
  // left the canvas, JS error) can NEVER permanently freeze a markup's sync. The final flushed op's
  // echo (arriving well within holdMs) then re-syncs to the same value → no jump.
  heldUntil = /* @__PURE__ */ new Map();
  // "id:index" -> perf.now() deadline
  touch(id, index, holdMs = 250) {
    this.heldUntil.set(id + ":" + index, performance.now() + holdMs);
  }
  isHeld(id) {
    const now = performance.now();
    let held = false;
    for (const [k, t] of this.heldUntil) {
      if (t <= now) {
        this.heldUntil.delete(k);
        continue;
      }
      if (k.startsWith(id + ":")) held = true;
    }
    return held;
  }
  onNodeAdded(node, scene) {
    if (node.markupType === "roi") {
      this.syncRoi(node, scene);
      return;
    }
    if (node.visible === false) {
      this.onNodeRemoved(node.id, scene);
      return;
    }
    if (this.isHeld(node.id)) return;
    const first = !this.field;
    this.nodes.set(node.id, node);
    this.refresh(scene, first);
  }
  onNodeRemoved(id, scene) {
    if (this.roiFields.delete("roi:" + id)) scene.view?.removeField("roi:" + id);
    if (!this.nodes.delete(id) || !this.field) return;
    this.field.setSpheres(this.allSpheres());
    this.lines?.setSegments(this.allSegments());
    scene.view?.setOverlay?.("*", "markups", this.overlayItems());
    scene.view?.redraw();
  }
  onSceneClosed(scene) {
    this.nodes.clear();
    this.field = void 0;
    this.lines = void 0;
    scene.view?.setOverlay?.("*", "markups", []);
    scene.view?.removeField("markupLines");
    scene.view?.removeField("markups");
  }
};
var RoiCropDisplayableManager = class {
  interestedTypes = ["volumeRenderingDisplay", "markup"];
  crop = { enabled: false };
  rois = /* @__PURE__ */ new Map();
  recompute(scene) {
    const r = this.crop.enabled && this.crop.roiId ? this.rois.get(this.crop.roiId) : void 0;
    if (r) {
      const c = r.center, s = r.size;
      scene.view?.setClipBox(
        [c[0] - s[0] / 2, c[1] - s[1] / 2, c[2] - s[2] / 2],
        [c[0] + s[0] / 2, c[1] + s[1] / 2, c[2] + s[2] / 2]
      );
    } else {
      scene.view?.setClipBox(null);
    }
  }
  onNodeAdded(node, scene) {
    if (node.type === "volumeRenderingDisplay") {
      this.crop = { enabled: !!node.cropEnabled, roiId: node.refs?.roi?.[0] };
      this.recompute(scene);
    } else if (node.markupType === "roi" && node.center && node.size) {
      this.rois.set(node.id, { center: node.center, size: node.size });
      this.recompute(scene);
    }
  }
  onNodeRemoved(id, scene) {
    let changed = this.rois.delete(id);
    if (this.crop.roiId === id) {
      this.crop.roiId = void 0;
      changed = true;
    }
    if (changed) this.recompute(scene);
  }
  onSceneClosed(scene) {
    this.crop = { enabled: false };
    this.rois.clear();
    scene.view?.setClipBox(null);
  }
};
var SliceDisplayableManager = class _SliceDisplayableManager {
  interestedTypes = ["view"];
  static ORIENT = { Axial: "axial", Coronal: "coronal", Sagittal: "sagittal" };
  onNodeAdded(node, scene) {
    if (node.type !== "view" || node.kind !== "slice") return;
    const cell = node.layoutName;
    const m = node.sliceToRAS;
    if (!cell || !m || m.length < 16) return;
    const col = (c) => [m[c], m[4 + c], m[8 + c]];
    const norm3 = (v) => {
      const l = Math.hypot(v[0], v[1], v[2]) || 1;
      return [v[0] / l, v[1] / l, v[2] / l];
    };
    const nDir = norm3(col(2)), uDir = norm3(col(0)), vDir = norm3(col(1));
    const trans = [m[3], m[7], m[11]];
    const ax = [Math.abs(nDir[0]), Math.abs(nDir[1]), Math.abs(nDir[2])];
    const axis2 = ax[2] >= ax[0] && ax[2] >= ax[1] ? 2 : ax[1] >= ax[0] ? 1 : 0;
    const orient = _SliceDisplayableManager.ORIENT[node.orientation] ?? ["sagittal", "coronal", "axial"][axis2];
    const anatomical = ax[axis2] > 0.9999 && _SliceDisplayableManager.ORIENT[node.orientation] !== void 0;
    const plane = anatomical ? { orient, posMm: trans[axis2] } : { orient, posMm: trans[0] * nDir[0] + trans[1] * nDir[1] + trans[2] * nDir[2], basis: { uDir, vDir, nDir } };
    const fov = node.fieldOfView;
    if (fov && fov.length >= 2 && fov[0] > 0 && fov[1] > 0) {
      plane.centerRAS = trans;
      plane.fovX = fov[0];
      plane.fovY = fov[1];
    }
    plane.chrome = { orientationMarkerType: node.orientationMarkerType ?? 0, orientationMarkerSize: node.orientationMarkerSize ?? 20, rulerType: node.rulerType ?? 0 };
    scene.view?.setSlicePlane(cell, plane);
  }
};
var ViewStateDisplayableManager = class {
  interestedTypes = ["interaction", "selection", "crosshair", "segmentEditor"];
  state = {};
  push(scene) {
    scene.view?.setViewState?.(this.state);
  }
  onNodeAdded(node, scene) {
    if (node.type === "interaction") this.state.interaction = node;
    else if (node.type === "selection") this.state.selection = node;
    else if (node.type === "crosshair") this.state.crosshair = node;
    else if (node.type === "segmentEditor") this.state.segmentEditor = node;
    this.push(scene);
  }
  onSceneClosed(scene) {
    for (const k of Object.keys(this.state)) delete this.state[k];
    this.push(scene);
  }
  // same object: views hold a reference
};
var TransformDisplayableManager = class {
  interestedTypes = ["transform"];
  nodes = /* @__PURE__ */ new Map();
  onNodeAdded(node) {
    this.nodes.set(node.id, node);
  }
  onNodeRemoved(id) {
    this.nodes.delete(id);
  }
  onSceneClosed() {
    this.nodes.clear();
  }
};
var ThreeDViewDisplayableManager = class {
  interestedTypes = ["view"];
  onNodeAdded(node, scene) {
    if (node.type !== "view" || node.kind !== "3d") return;
    scene.view?.setViewChrome?.({
      id: node.id,
      layoutName: node.layoutName,
      boxVisible: node.boxVisible !== false,
      axisLabelsVisible: node.axisLabelsVisible !== false,
      backgroundColor: node.backgroundColor ?? [0.76, 0.76, 0.91],
      backgroundColor2: node.backgroundColor2 ?? [0.45, 0.45, 0.6],
      orientationMarkerType: node.orientationMarkerType ?? 0,
      rulerType: node.rulerType ?? 0
    });
  }
};
var LayoutDisplayableManager = class {
  interestedTypes = ["layout"];
  onNodeAdded(node, scene) {
    if (node.type === "layout") scene.view?.setLayout(node.arrangementName ?? "fourUp");
  }
};
function slice2DOpacities(node, visible) {
  if (!visible) return [0, 0];
  const overall = typeof node.opacity === "number" ? node.opacity : 1;
  const f = node.fill2D;
  const o = node.outline2D;
  const fill = f?.visible ?? true ? overall * (f?.opacity ?? 0.5) : 0;
  const outline = o?.visible ?? true ? overall * (o?.opacity ?? 1) : 0;
  return [fill, outline];
}
function segPalette(segments) {
  const p = new Float32Array(256 * 4);
  for (const s of segments ?? []) {
    const lv = s.labelValue;
    if (lv > 0 && lv < 256 && s.visible !== false) {
      p[lv * 4] = s.color[0];
      p[lv * 4 + 1] = s.color[1];
      p[lv * 4 + 2] = s.color[2];
      p[lv * 4 + 3] = 1;
    }
  }
  return p;
}
function paletteKey(segments) {
  return (segments ?? []).map((s) => `${s.labelValue}:${s.color.map((x) => x.toFixed(3)).join(",")}:${s.visible !== false}`).join("|");
}
var SegmentationDisplayableManager = class {
  // is the 3D field currently in the view?
  constructor(dev, sigma = 1.5, onBytes) {
    this.dev = dev;
    this.sigma = sigma;
    this.onBytes = onBytes;
  }
  interestedTypes = ["segmentation"];
  baker;
  // resident: labelmap uploaded once, re-colorized in place
  overlayTex;
  // crisp (σ=0) — 2D slice overlay (reused every re-bake)
  volTex;
  // smoothed (σ) — 3D colorized field (reused every re-bake)
  field;
  segId;
  blobBaseHref = "";
  dims;
  ijkToRAS;
  palKey = "";
  added = false;
  zarrSig = "";
  // signature of the current labelmap; changes when the segmentation is EDITED
  async onNodeAdded(node, scene) {
    if (node.type !== "segmentation" || !node.zarr) return;
    const sig = JSON.stringify(node.zarr);
    if (this.baker && sig === this.zarrSig) {
      this.apply(node, scene);
      return;
    }
    this.blobBaseHref = scene.blobBase();
    const zv = await fetchZarrVolume(this.blobBaseHref, node.zarr, this.onBytes);
    const lab = Uint8Array.from(zv.data);
    const segments = node.segments ?? [];
    const sameDims = !!(this.baker && this.dims && zv.dims[0] === this.dims[0] && zv.dims[1] === this.dims[1] && zv.dims[2] === this.dims[2]);
    if (this.baker && sameDims) {
      this.zarrSig = sig;
      this.baker.updateLabelmap(lab);
      this.palKey = paletteKey(segments);
      this.recolorize(segPalette(segments));
      this.apply(node, scene);
      return;
    }
    if (this.baker) this.reset(scene);
    this.zarrSig = sig;
    this.segId = node.id;
    this.dims = zv.dims;
    this.ijkToRAS = node.ijkToRAS;
    this.baker = new ColorizeBaker(this.dev, lab, zv.dims);
    this.overlayTex = this.baker.output();
    this.volTex = this.baker.output();
    this.palKey = paletteKey(segments);
    this.recolorize(segPalette(segments));
    this.field = new RGBAVolumeField(this.volTex, zv.dims, [1, 1, 1], { ijkToRAS: this.ijkToRAS, shade: [0.3, 0.78, 0.5, 28], clippable: false });
    this.apply(node, scene);
  }
  /** Live display change (opacity/visibility/colour). Re-colorize IN PLACE only when the palette
   *  (colour or per-segment visibility) changed — the bulk labelmap is never re-fetched or
   *  re-uploaded, and the output textures are reused, so the 3D field + slice bind stay valid
   *  (a redraw suffices). Opacity-only changes skip the bake entirely. */
  onEvent(ev, scene) {
    if (ev.event !== "SegmentationDisplayModified" || ev.sourceId !== this.segId || !this.baker) return;
    const d = ev.display;
    const key = paletteKey(d.segments ?? []);
    if (key !== this.palKey) {
      this.palKey = key;
      this.recolorize(segPalette(d.segments ?? []));
    }
    this.apply(d, scene);
  }
  /** Push current visibility/opacity to the view. The output textures are stable objects, so an
   *  in-place re-colorize needs only a redraw (no setField / scene rebuild); visibility flips add
   *  or remove the 3D field. */
  apply(disp, scene) {
    const visible = disp.visible !== false;
    const [fill, outline] = slice2DOpacities(disp, visible);
    scene.view?.setSegmentationOverlay(visible ? this.overlayTex : null, fill, outline);
    if (visible) {
      if (!this.added) {
        scene.view?.setField("seg:" + this.segId, this.field);
        this.added = true;
      } else scene.view?.redraw();
    } else if (this.added) {
      scene.view?.removeField("seg:" + this.segId);
      this.added = false;
    }
  }
  /** Re-colorize the crisp slice overlay (σ=0) + smoothed 3D field (σ) into the resident output
   *  textures from a palette — reuses the baker's uploaded labelmap, pipelines, and scratch. */
  recolorize(palette) {
    this.baker.bakeInto(this.overlayTex, palette, 0);
    this.baker.bakeInto(this.volTex, palette, this.sigma);
  }
  onNodeRemoved(id, scene) {
    if (id === this.segId) this.reset(scene);
  }
  onSceneClosed(scene) {
    this.reset(scene);
  }
  reset(scene) {
    if (this.added && this.segId) scene.view?.removeField("seg:" + this.segId);
    scene.view?.setSegmentationOverlay(null, 0, 0);
    this.baker?.destroy();
    this.overlayTex?.destroy();
    this.volTex?.destroy();
    this.baker = void 0;
    this.overlayTex = void 0;
    this.volTex = void 0;
    this.field = void 0;
    this.segId = void 0;
    this.added = false;
    this.palKey = "";
    this.zarrSig = "";
  }
};
var ModelDisplayableManager = class {
  interestedTypes = ["mesh", "modelDisplay"];
  meshes = /* @__PURE__ */ new Map();
  displays = /* @__PURE__ */ new Map();
  geom = /* @__PURE__ */ new Map();
  loading = /* @__PURE__ */ new Set();
  blobBaseHref = "";
  async onNodeAdded(node, scene) {
    this.blobBaseHref = scene.blobBase();
    if (node.type === "mesh") this.meshes.set(node.id, node);
    else if (node.type === "modelDisplay") this.displays.set(node.id, node);
    await this.refresh(scene);
  }
  onNodeRemoved(id, scene) {
    this.meshes.delete(id);
    this.displays.delete(id);
    this.geom.delete(id);
    void this.refresh(scene);
  }
  onSceneClosed(scene) {
    this.meshes.clear();
    this.displays.clear();
    this.geom.clear();
    scene.view?.setMeshes?.([]);
  }
  displayFor(mesh) {
    for (const id of mesh.refs?.display ?? []) {
      const d = this.displays.get(id);
      if (d) return d;
    }
    return void 0;
  }
  async ensureGeom(mesh, scene) {
    const key = `${mesh.points}|${mesh.triangles}`;
    if (!mesh.points || !mesh.triangles) return;
    const have = this.geom.get(mesh.id);
    if (have?.key === key || this.loading.has(mesh.id)) return;
    this.loading.add(mesh.id);
    try {
      const [p, t] = await Promise.all([
        getBlobFetch()(new URL(mesh.points, this.blobBaseHref).href).then((r) => r.arrayBuffer()),
        getBlobFetch()(new URL(mesh.triangles, this.blobBaseHref).href).then((r) => r.arrayBuffer())
      ]);
      this.geom.set(mesh.id, { key, positions: new Float32Array(p), indices: new Uint32Array(t) });
    } finally {
      this.loading.delete(mesh.id);
    }
    await this.refresh(scene);
  }
  // deno-lint-ignore require-await
  async refresh(scene) {
    const view = scene.view;
    if (!view?.setMeshes) return;
    const out = [];
    for (const m of this.meshes.values()) {
      const d = this.displayFor(m);
      if (d && d.visible === false) continue;
      const g = this.geom.get(m.id);
      if (!g || g.key !== `${m.points}|${m.triangles}`) {
        void this.ensureGeom(m, scene);
        continue;
      }
      const col = d?.color ?? [0.8, 0.8, 0.8, 1];
      out.push({ id: m.id, positions: g.positions, indices: g.indices, color: [col[0], col[1], col[2]], opacity: d?.opacity ?? 1 });
    }
    view.setMeshes(out);
  }
};
var VolumeLayersDisplayableManager = class {
  constructor(dev, onBytes) {
    this.dev = dev;
    this.onBytes = onBytes;
  }
  interestedTypes = ["image", "scalarVolumeDisplay", "labelMapDisplay", "colorTable", "sliceComposite", "transform"];
  images = /* @__PURE__ */ new Map();
  displays = /* @__PURE__ */ new Map();
  tables = /* @__PURE__ */ new Map();
  composites = /* @__PURE__ */ new Map();
  // layoutName -> node
  blobBaseHref = "";
  async onNodeAdded(node, scene) {
    this.blobBaseHref = scene.blobBase();
    if (node.type === "image") {
      const e = this.images.get(node.id);
      if (e) {
        e.node = node;
        this.applyEffectiveIjk(node.id, scene);
      } else this.images.set(node.id, { node });
    } else if (node.type === "transform") {
      for (const id of this.images.keys()) this.applyEffectiveIjk(id, scene);
    } else if (node.type === "scalarVolumeDisplay" || node.type === "labelMapDisplay") this.displays.set(node.id, node);
    else if (node.type === "colorTable") this.tables.set(node.id, node);
    else if (node.type === "sliceComposite") this.composites.set(node.layoutName, node);
    await this.refresh(scene);
  }
  onNodeRemoved(id, scene) {
    this.images.delete(id);
    this.displays.delete(id);
    this.tables.delete(id);
    for (const [k, c] of this.composites) if (c.id === id) this.composites.delete(k);
    void this.refresh(scene);
  }
  onSceneClosed(scene) {
    this.images.clear();
    this.displays.clear();
    this.tables.clear();
    for (const k of this.composites.keys()) scene.view?.setSliceLayers?.(k, {});
    this.composites.clear();
  }
  /** world(transform chain) · base ijkToRAS — the geometry the field is actually placed with. */
  effIjkOf(node, scene) {
    return rowMul(worldForNode(node, scene.nodes), node.ijkToRAS);
  }
  /** Re-place an image's field if its effective (transform-composed) geometry changed. */
  applyEffectiveIjk(id, scene) {
    const e = this.images.get(id);
    if (!e) return;
    const eff = this.effIjkOf(e.node, scene);
    const sig = JSON.stringify(eff);
    if (sig === e.effIjk) return;
    e.effIjk = sig;
    if (e.field) e.field.setIjkToRAS(eff);
  }
  displayFor(image) {
    const ids = image.refs?.display ?? [];
    for (const id of ids) {
      const d = this.displays.get(id);
      if (d) return d;
    }
    return void 0;
  }
  lutFor(display) {
    const cid = (display?.refs?.color ?? [])[0];
    const t = cid ? this.tables.get(cid) : void 0;
    const entries = t?.entries;
    if (!entries || entries.length !== 256) return void 0;
    const lut = new Uint8Array(256 * 4);
    for (let i = 0; i < 256; i++) {
      lut[i * 4] = entries[i][0] * 255;
      lut[i * 4 + 1] = entries[i][1] * 255;
      lut[i * 4 + 2] = entries[i][2] * 255;
      lut[i * 4 + 3] = 255;
    }
    if (entries.every((e, i) => Math.abs(e[0] * 255 - i) < 1 && Math.abs(e[1] * 255 - i) < 1 && Math.abs(e[2] * 255 - i) < 1)) return void 0;
    return lut;
  }
  labelTableFor(display) {
    const cid = (display?.refs?.color ?? [])[0];
    const t = cid ? this.tables.get(cid) : void 0;
    const entries = t?.entries;
    if (!entries?.length) return void 0;
    const table = new Uint8Array(entries.length * 4);
    entries.forEach((e, i) => {
      table[i * 4] = e[0] * 255;
      table[i * 4 + 1] = e[1] * 255;
      table[i * 4 + 2] = e[2] * 255;
      table[i * 4 + 3] = (e[3] ?? 1) * 255;
    });
    return table;
  }
  async ensureField(id, scene) {
    const e = this.images.get(id);
    if (!e || !e.node.zarr) return void 0;
    if (e.field) return e.field;
    if (e.loading) return void 0;
    e.loading = true;
    try {
      e.zv = await fetchZarrVolume(this.blobBaseHref, e.node.zarr, this.onBytes);
      const lut = new Uint8Array(256 * 4);
      for (let i = 0; i < 256; i++) {
        lut[i * 4] = lut[i * 4 + 1] = lut[i * 4 + 2] = i;
        lut[i * 4 + 3] = 255;
      }
      const eff = this.effIjkOf(e.node, scene);
      e.effIjk = JSON.stringify(eff);
      e.field = new ImageField(this.dev, e.zv.data, e.zv.dims, [1, 1, 1], lut, { clim: e.zv.range, ijkToRAS: eff });
    } finally {
      e.loading = false;
    }
    void this.refresh(scene);
    return e.field;
  }
  scalarLayer(id, scene) {
    if (!id) return void 0;
    const e = this.images.get(id);
    if (!e) return void 0;
    if (e.node.visible === false) return void 0;
    if (!e.field) {
      void this.ensureField(id, scene);
      return void 0;
    }
    const d = this.displayFor(e.node);
    const range = e.zv?.range ?? [0, 1];
    const win = d?.window ?? range[1] - range[0];
    const lev = d?.level ?? (range[0] + range[1]) / 2;
    return { field: e.field, win, lev, lut: this.lutFor(d), interpolate: d?.interpolate ?? true, name: e.node.name };
  }
  // deno-lint-ignore require-await
  async refresh(scene) {
    const view = scene.view;
    if (!view?.setSliceLayers) return;
    for (const [layoutName, comp] of this.composites) {
      const refs = comp.refs ?? {};
      const layers = { linked: !!comp.linkedControl };
      const bg = this.scalarLayer(refs.background?.[0], scene);
      if (bg) layers.background = bg;
      const fg = this.scalarLayer(refs.foreground?.[0], scene);
      if (fg) layers.foreground = { ...fg, opacity: comp.foregroundOpacity ?? 0, compositing: comp.compositing ?? 0 };
      const lid = refs.label?.[0];
      if (lid) {
        const e = this.images.get(lid);
        if (e && !e.field) void this.ensureField(lid, scene);
        const table = this.labelTableFor(e ? this.displayFor(e.node) : void 0);
        if (e?.field && table) layers.label = { field: e.field, table, opacity: comp.labelOpacity ?? 1, name: e.node.name };
      }
      view.setSliceLayers(layoutName, layers);
    }
  }
};
var VolumeRenderingDisplayableManager = class {
  constructor(dev, onBytes) {
    this.dev = dev;
    this.onBytes = onBytes;
  }
  interestedTypes = ["image", "volumeRenderingDisplay", "scalarVolumeDisplay", "transferFunction", "transform"];
  image;
  tf;
  scalarDisp;
  vrDisplayId;
  vrVisible = false;
  zv;
  field;
  building = false;
  blobBaseHref = "";
  view;
  async onNodeAdded(node, scene) {
    this.blobBaseHref = scene.blobBase();
    this.view = scene.view;
    if (node.type === "image") {
      if (!this.image) this.image = node;
      else if (node.id === this.image.id) {
        const prev = this.effSig;
        this.image = node;
        this.replaceGeometry(scene, prev);
      }
    } else if (node.type === "transform") {
      if (this.image) {
        const prev = this.effSig;
        this.replaceGeometry(scene, prev);
      }
    } else if (node.type === "volumeRenderingDisplay") {
      this.vrDisplayId = node.id;
      this.vrVisible = !!node.visible;
    } else if (node.type === "transferFunction") {
      this.tf = node;
      this.reLUT();
    } else if (node.type === "scalarVolumeDisplay") {
      const mine = (this.image?.refs?.display ?? []).includes(node.id);
      if (mine || !this.image && !this.scalarDisp) {
        this.scalarDisp = node;
        this.pushVolume();
      }
    }
    await this.ensureField(scene);
    this.view?.showVolume3D(!!(this.field && this.vrVisible));
  }
  onEvent() {
  }
  onNodeRemoved(id, scene) {
    if (id === this.image?.id) {
      this.reset(scene);
      return;
    }
    if (id === this.vrDisplayId) {
      this.vrVisible = false;
      this.vrDisplayId = void 0;
      scene.view?.showVolume3D(false);
    }
  }
  onSceneClosed(scene) {
    this.reset(scene);
  }
  reset(scene) {
    this.image = this.tf = this.scalarDisp = void 0;
    this.zv = this.field = void 0;
    this.vrVisible = false;
    this.vrDisplayId = void 0;
    scene.view?.setVolumeField(null);
    scene.view?.showVolume3D(false);
  }
  effSig = "";
  /** world(transform chain) · base ijkToRAS for the tracked image. */
  effIjk(scene) {
    return this.image ? rowMul(worldForNode(this.image, scene.nodes), this.image.ijkToRAS) : IDENTITY4.slice();
  }
  /** Re-place the 3D field if the effective geometry changed (base moved or a transform edited). */
  replaceGeometry(scene, prevSig) {
    const eff = this.effIjk(scene);
    const sig = JSON.stringify(eff);
    if (sig === prevSig) return;
    this.effSig = sig;
    if (this.field) {
      this.field.setIjkToRAS(eff);
      this.view?.setVolumeField(this.field, this.wl());
      this.view?.redraw();
    }
  }
  wl() {
    const range = this.zv?.range ?? [0, 1];
    const win = this.scalarDisp?.window ?? range[1] - range[0];
    const lev = this.scalarDisp?.level ?? (range[0] + range[1]) / 2;
    return { win, lev };
  }
  pushVolume() {
    if (this.field) this.view?.setVolumeField(this.field, this.wl());
  }
  reLUT() {
    if (this.field && this.zv) {
      this.field.setLUT(this.buildLUT(this.zv.range));
      this.view?.redraw();
    }
  }
  async ensureField(scene) {
    if (this.field || this.building || !this.image?.zarr) return;
    this.building = true;
    if (!this.zv) this.zv = await fetchZarrVolume(this.blobBaseHref, this.image.zarr, this.onBytes);
    const ijkToRAS = rowMul(worldForNode(this.image, scene.nodes), this.image.ijkToRAS);
    this.effSig = JSON.stringify(ijkToRAS);
    this.field = new ImageField(this.dev, this.zv.data, this.zv.dims, [1, 1, 1], this.buildLUT(this.zv.range), { clim: this.zv.range, ijkToRAS, shade: [0.25, 0.75, 0.5, 24] });
    this.building = false;
    this.view?.setVolumeField(this.field, this.wl());
  }
  // 256-entry rgba8 LUT sampled across the DATA RANGE (clim is fixed to that range).
  buildLUT(range) {
    const cs = this.tf?.colorStops;
    const os = this.tf?.scalarOpacity;
    if (cs?.length && os?.length) {
      const colorTF = cs.map((s) => [s.value, s.rgba[0], s.rgba[1], s.rgba[2]]);
      const opac = os.map((s) => [s.value, s.opacity]);
      return lutFromTransferFunctions(colorTF, opac, range);
    }
    const win = this.scalarDisp?.window ?? range[1] - range[0];
    const lev = this.scalarDisp?.level ?? (range[0] + range[1]) / 2;
    const lo = lev - win / 2, hi = lev + win / 2;
    const lut = new Uint8Array(256 * 4);
    for (let i = 0; i < 256; i++) {
      const v = range[0] + i / 255 * (range[1] - range[0]);
      const g = Math.max(0, Math.min(1, (v - lo) / Math.max(hi - lo, 1e-6)));
      lut[i * 4] = lut[i * 4 + 1] = lut[i * 4 + 2] = Math.round(g * 255);
      lut[i * 4 + 3] = Math.round(Math.max(0, Math.min(1, (g - 0.15) / 0.85)) * 200);
    }
    return lut;
  }
};
var ModuleRegistryDisplayableManager = class {
  interestedTypes = ["module"];
  modules = /* @__PURE__ */ new Map();
  onNodeAdded(node) {
    this.modules.set(node.id, node);
  }
  onNodeRemoved(id) {
    this.modules.delete(id);
  }
  onSceneClosed() {
    this.modules.clear();
  }
  /** Modules offered by one server (from `node.server`, or `source.server`). */
  byServer(server) {
    return [...this.modules.values()].filter((m) => (m.server ?? m.source?.server) === server);
  }
};

// ../../../var/folders/19/4p5m1b9j5k9f7qybvc64fbb454krph/T/tmp.kybDx5XIfL/render/moduleserver/live-views.ts
var SLAB_MM = 1.5;
var CELL_COLORS = { Red: "#f05a5a", Yellow: "#f0d24a", Green: "#5ad07a" };
function mountLiveViews(gpu, root, cfg) {
  const preferred = navigator.gpu.getPreferredCanvasFormat();
  const srgb = preferred + "-srgb";
  const dpr = Math.min(2, globalThis.devicePixelRatio || 1);
  root.style.display = "block";
  const makeCanvas = (parent, css) => {
    const c = document.createElement("canvas");
    c.style.cssText = css;
    parent.appendChild(c);
    return c;
  };
  const makeCell = (name, label, color) => {
    const el2 = document.createElement("div");
    el2.className = "lv-cell";
    el2.dataset.cell = name;
    el2.style.cssText = "position:absolute;display:none;overflow:hidden;background:#0a0b10";
    const canvas = makeCanvas(el2, "position:absolute;inset:0;width:100%;height:100%;display:block;background:#000;touch-action:none");
    const lab = document.createElement("div");
    lab.textContent = label;
    lab.className = "lv-cell-label";
    lab.style.cssText = `position:absolute;top:4px;left:6px;font:700 11px system-ui;pointer-events:none;opacity:.85;color:${color}`;
    el2.appendChild(lab);
    root.appendChild(el2);
    const ctx = canvas.getContext("webgpu");
    ctx.configure({ device: gpu.device, format: preferred, viewFormats: [srgb], alphaMode: "opaque" });
    return { el: el2, canvas, ctx };
  };
  const three = makeCell("3D", "3D", "#9fb3d0");
  const threeOverlay = makeCanvas(three.el, "position:absolute;inset:0;width:100%;height:100%;pointer-events:none");
  let chrome3d;
  const AXIS_LABELS = [[[1, 0, 0], "R"], [[-1, 0, 0], "L"], [[0, 1, 0], "A"], [[0, -1, 0], "P"], [[0, 0, 1], "S"], [[0, 0, -1], "I"]];
  const drawThreeOverlay = () => {
    const ov = threeOverlay, g = ov.getContext("2d");
    if (ov.width !== three.canvas.width || ov.height !== three.canvas.height) {
      ov.width = three.canvas.width;
      ov.height = three.canvas.height;
    }
    g.clearRect(0, 0, ov.width, ov.height);
    if (!threeVisible || !chrome3d) return;
    const w = ov.width, h = ov.height;
    const proj = (p) => camera.worldToDisplay(p, w, h);
    let lo = [-100, -100, -100], hi = [100, 100, 100];
    if (volumeField) [lo, hi] = volumeField.aabb().map((v) => [...v]);
    for (const m of meshes) {
      const b = m.positions;
      for (let i = 0; i < b.length; i += 3) {
        lo = [Math.min(lo[0], b[i]), Math.min(lo[1], b[i + 1]), Math.min(lo[2], b[i + 2])];
        hi = [Math.max(hi[0], b[i]), Math.max(hi[1], b[i + 1]), Math.max(hi[2], b[i + 2])];
      }
      if (b.length > 3e3) break;
    }
    if (chrome3d.boxVisible) {
      g.strokeStyle = "rgba(255,255,255,0.75)";
      g.lineWidth = 1 * dpr;
      g.beginPath();
      const cs = [];
      for (let i = 0; i < 8; i++) cs.push([i & 1 ? hi[0] : lo[0], i & 2 ? hi[1] : lo[1], i & 4 ? hi[2] : lo[2]]);
      const P = cs.map(proj);
      for (let i = 0; i < 8; i++) for (const bit of [1, 2, 4]) {
        const j = i | bit;
        if (j !== i && P[i].depth > 0 && P[j].depth > 0) {
          g.moveTo(P[i].x, P[i].y);
          g.lineTo(P[j].x, P[j].y);
        }
      }
      g.stroke();
    }
    if (chrome3d.axisLabelsVisible) {
      const c = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
      const half = [(hi[0] - lo[0]) / 2, (hi[1] - lo[1]) / 2, (hi[2] - lo[2]) / 2];
      g.font = `bold ${13 * dpr}px system-ui`;
      g.textAlign = "center";
      g.textBaseline = "middle";
      for (const [d, label] of AXIS_LABELS) {
        const p = proj([c[0] + d[0] * half[0] * 1.08, c[1] + d[1] * half[1] * 1.08, c[2] + d[2] * half[2] * 1.08]);
        if (p.depth <= 0) continue;
        g.fillStyle = "rgba(0,0,0,0.6)";
        g.beginPath();
        g.arc(p.x, p.y, 10 * dpr, 0, Math.PI * 2);
        g.fill();
        g.fillStyle = "#fff";
        g.fillText(label, p.x, p.y);
      }
    }
    if (chrome3d.orientationMarkerType > 0) drawOrientationMarker(g, w, h, (p) => {
      const q = camera.worldToDisplay([camera.focalPoint[0] + p[0], camera.focalPoint[1] + p[1], camera.focalPoint[2] + p[2]], w, h);
      const f = camera.worldToDisplay(camera.focalPoint, w, h);
      return { dx: q.x - f.x, dy: q.y - f.y };
    }, 1);
  };
  const drawOrientationMarker = (g, w, h, dir, scaleMm) => {
    const size = 36 * dpr, cx = w - size - 10 * dpr, cy = h - size - 10 * dpr;
    const axes = [[[1, 0, 0], "R", "#ff6b6b"], [[0, 1, 0], "A", "#6bff8f"], [[0, 0, 1], "S", "#6b9bff"]];
    g.lineWidth = 2 * dpr;
    g.font = `bold ${11 * dpr}px system-ui`;
    g.textAlign = "center";
    g.textBaseline = "middle";
    for (const [d, label, col] of axes) {
      const v = dir([d[0] * scaleMm, d[1] * scaleMm, d[2] * scaleMm]);
      const l = Math.hypot(v.dx, v.dy) || 1;
      const ex = cx + v.dx / l * size * 0.8, ey = cy + v.dy / l * size * 0.8;
      g.strokeStyle = col;
      g.beginPath();
      g.moveTo(cx, cy);
      g.lineTo(ex, ey);
      g.stroke();
      g.fillStyle = col;
      g.fillText(label, cx + v.dx / l * size, cy + v.dy / l * size);
    }
  };
  const camera = VtkCamera.slicerDefault();
  let scene = null;
  const fields3d = /* @__PURE__ */ new Map();
  let volumeField = null, volumeShown3D = false;
  let clip = null;
  let threeVisible = false;
  const sizeCanvas = (c) => {
    c.width = Math.max(1, Math.round(c.clientWidth * dpr));
    c.height = Math.max(1, Math.round(c.clientHeight * dpr));
  };
  const clearCanvas = (ctx) => {
    const enc = gpu.device.createCommandEncoder();
    const pass = enc.beginRenderPass({ colorAttachments: [{ view: ctx.getCurrentTexture().createView({ format: srgb }), clearValue: { r: 0.02, g: 0.024, b: 0.04, a: 1 }, loadOp: "clear", storeOp: "store" }] });
    pass.end();
    gpu.device.queue.submit([enc.finish()]);
  };
  const a3d = mountAdaptive3d({
    scene: () => scene,
    view: () => three.ctx.getCurrentTexture().createView({ format: srgb }),
    size: () => ({ w: threeVisible ? three.canvas.width : 0, h: three.canvas.height }),
    setCamera: (s, w, h) => s.setCamera(camera.position, camera.focalPoint, camera.viewUp, camera.viewAngle, w, h),
    gpu,
    movingScaleCap: 0.4,
    target: 8,
    onFrame: () => {
      drawThreeOverlay();
      cfg.onFrame?.();
    }
  });
  let meshes = [];
  const rebuild3d = () => {
    const fs = [...fields3d.values()];
    if (volumeShown3D && volumeField) fs.unshift(volumeField);
    if (fs.length === 0 && meshes.length === 0) {
      scene = null;
      if (threeVisible) clearCanvas(three.ctx);
      return;
    }
    if (!scene) scene = new SceneRenderer(gpu, srgb);
    scene.build(fs);
    scene.setMeshes(meshes);
    if (clip) scene.setClipBox(clip.lo, clip.hi);
    a3d.draw();
  };
  const cells = /* @__PURE__ */ new Map();
  const sliceChangeListeners = /* @__PURE__ */ new Set();
  let segOverlay = null, segFill = 0.5, segOutline = 1;
  const overlays = /* @__PURE__ */ new Map();
  const viewStateDM = new ViewStateDisplayableManager();
  const viewState = viewStateDM.state;
  const stateNode = (type) => live.find(type);
  const interactionMode = () => stateNode("interaction")?.mode ?? "viewTransform";
  let nextOrient = 0;
  const ORIENTS = ["axial", "coronal", "sagittal"];
  const sliceCell = (name) => {
    let c = cells.get(name);
    if (c) return c;
    const made = makeCell(name, name, CELL_COLORS[name] ?? "#c0c8d8");
    const overlay = makeCanvas(made.el, "position:absolute;inset:0;width:100%;height:100%;pointer-events:none");
    const orientKey = name === "Red" ? "axial" : name === "Green" ? "coronal" : name === "Yellow" ? "sagittal" : ORIENTS[nextOrient++ % 3];
    const sr = new SliceRenderer(gpu, srgb);
    if (volumeField) {
      const [lo, hi] = volumeField.aabb();
      sr.setVolume(volumeField.patientToTexture(), lo, hi);
      sr.setTextures(volumeField.volumeTexture(), segOverlay ?? void 0);
    }
    c = { name, ...made, overlay, orientKey, slice: sr };
    cells.set(name, c);
    attachInteraction(c);
    return c;
  };
  const fieldNames = /* @__PURE__ */ new WeakMap();
  const imageName = (f) => fieldNames.get(f) ?? "";
  const bgField = (c) => c.layers?.background?.field ?? volumeField;
  const applyLayers = (c) => {
    const L = c.layers, sr = c.slice, bg = bgField(c);
    if (!bg) return;
    const [lo, hi] = bg.aabb();
    sr.setVolume(bg.patientToTexture(), lo, hi);
    sr.setTextures(bg.volumeTexture(), segOverlay ?? void 0);
    if (L?.background) sr.setWindowLevel(L.background.win, L.background.lev);
    else if (legacyWL) sr.setWindowLevel(legacyWL.win, legacyWL.lev);
    sr.setLayerLUTs(L?.background?.lut ?? null, L?.foreground?.lut ?? null);
    if (L?.foreground) sr.setForeground(L.foreground.field.volumeTexture(), L.foreground.field.patientToTexture(), L.foreground.win, L.foreground.lev, L.foreground.opacity, L.foreground.compositing);
    else sr.setForeground(null, null, 0, 0, 0);
    if (L?.label) sr.setLabelLayer(L.label.field.volumeTexture(), L.label.field.patientToTexture(), L.label.table, L.label.opacity);
    else sr.setLabelLayer(null, null, null, 0);
    sr.setOverlayOpacity(segOverlay ? segFill : 0);
    sr.setOutlineOpacity(segOverlay ? segOutline : 0);
  };
  let legacyWL;
  const planeOffset01 = (c) => {
    const pl = c.plane;
    if (pl.basis) return c.slice.offset01Along(c.orientKey, [pl.basis.nDir[0] * pl.posMm, pl.basis.nDir[1] * pl.posMm, pl.basis.nDir[2] * pl.posMm]);
    const [lo, hi] = bgField(c).aabb();
    const axis2 = pl.orient === "axial" ? 2 : pl.orient === "coronal" ? 1 : 0;
    return Math.max(0, Math.min(1, (pl.posMm - lo[axis2]) / Math.max(hi[axis2] - lo[axis2], 1e-6)));
  };
  const applyPlane = (c) => {
    const pl = c.plane, slice = c.slice;
    slice.setBasis(c.orientKey, pl.basis ? { uDir: pl.basis.uDir, vDir: pl.basis.vDir, nDir: pl.basis.nDir } : null);
    if (!c.branched) {
      if (pl.centerRAS && pl.fovX && pl.fovY) slice.setMirrorFrame(c.orientKey, pl.centerRAS, pl.fovX, pl.fovY);
      else slice.resetView(c.orientKey);
    }
    slice.setPlane(c.orientKey, planeOffset01(c));
  };
  const drawOverlay = (c) => {
    const ov = c.overlay, g = ov.getContext("2d");
    if (ov.width !== c.canvas.width || ov.height !== c.canvas.height) {
      ov.width = c.canvas.width;
      ov.height = c.canvas.height;
    }
    g.clearRect(0, 0, ov.width, ov.height);
    if (!bgField(c) || !c.plane) return;
    const off = planeOffset01(c), aspect = ov.width / ov.height;
    const proj = (ras) => {
      const r = c.slice.rasToView(c.orientKey, off, ras, aspect);
      return { x: r.u * ov.width, y: r.v * ov.height, d: r.distMm };
    };
    const rgba = (col, a = 1) => `rgba(${Math.round(col[0] * 255)},${Math.round(col[1] * 255)},${Math.round(col[2] * 255)},${a})`;
    g.lineWidth = 2 * dpr;
    g.font = `${11 * dpr}px system-ui`;
    for (const items of overlays.values()) {
      for (const it of items) {
        if (it.kind === "point") {
          const p = proj(it.ras);
          const inPlane = Math.abs(p.d) <= SLAB_MM;
          g.beginPath();
          g.arc(p.x, p.y, (it.radiusPx ?? 5) * dpr * (inPlane ? 1 : 0.7), 0, Math.PI * 2);
          if (inPlane) {
            g.fillStyle = rgba(it.color);
            g.fill();
          } else {
            g.strokeStyle = rgba(it.color, 0.6);
            g.stroke();
          }
          if (it.label) {
            g.fillStyle = rgba(it.color, inPlane ? 1 : 0.6);
            g.fillText(it.label, p.x + 7 * dpr, p.y - 7 * dpr);
          }
        } else if (it.kind === "polyline") {
          g.strokeStyle = rgba(it.color, 0.9);
          g.lineWidth = (it.widthPx ?? 2) * dpr;
          g.beginPath();
          const pts = it.points.map(proj);
          for (let i = 0; i + 1 < pts.length; i++) {
            if (Math.abs(pts[i].d) <= SLAB_MM && Math.abs(pts[i + 1].d) <= SLAB_MM) {
              g.moveTo(pts[i].x, pts[i].y);
              g.lineTo(pts[i + 1].x, pts[i + 1].y);
            }
          }
          if (it.closed && pts.length > 2) {
            const a = pts[pts.length - 1], b = pts[0];
            if (Math.abs(a.d) <= SLAB_MM && Math.abs(b.d) <= SLAB_MM) {
              g.moveTo(a.x, a.y);
              g.lineTo(b.x, b.y);
            }
          }
          g.stroke();
        } else if (it.kind === "text") {
          const p = proj(it.ras);
          g.fillStyle = rgba(it.color);
          g.fillText(it.text, p.x, p.y);
        }
      }
    }
    if (sliceIntersections) {
      const crossV = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
      const scl = (v, k) => [v[0] * k, v[1] * k, v[2] * k];
      const add3 = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
      const normalOf = (cc) => cc.plane?.basis ? cc.plane.basis.nDir : cc.orientKey === "axial" ? [0, 0, 1] : cc.orientKey === "coronal" ? [0, 1, 0] : [1, 0, 0];
      const nc = normalOf(c), dc = c.plane.posMm;
      for (const o of cells.values()) {
        if (o === c || o.el.style.display === "none" || !o.plane) continue;
        const no = normalOf(o), doff = o.plane.posMm;
        const dir = crossV(nc, no), dd = dir[0] * dir[0] + dir[1] * dir[1] + dir[2] * dir[2];
        if (dd < 1e-9) continue;
        const p0 = scl(add3(scl(crossV(no, dir), dc), scl(crossV(dir, nc), doff)), 1 / dd);
        const L = 1e4;
        const a = proj(add3(p0, scl(dir, L))), b = proj(add3(p0, scl(dir, -L)));
        g.strokeStyle = CELL_COLORS[o.name] ?? "#c0c8d8";
        g.globalAlpha = 0.85;
        g.lineWidth = 1.5 * dpr;
        g.beginPath();
        g.moveTo(a.x, a.y);
        g.lineTo(b.x, b.y);
        g.stroke();
        g.globalAlpha = 1;
      }
    }
    const chrome = c.plane.chrome;
    if (chrome?.orientationMarkerType) drawOrientationMarker(g, ov.width, ov.height, (p) => {
      const o = c.slice.rasToView(c.orientKey, off, [0, 0, 0], aspect);
      const q = c.slice.rasToView(c.orientKey, off, p, aspect);
      return { dx: (q.u - o.u) * ov.width, dy: (q.v - o.v) * ov.height };
    }, 10);
    if (chrome?.rulerType) {
      const f = c.slice.mirrorFrame(c.orientKey, aspect);
      const mmPerPx = f.fovX / (ov.width / dpr);
      const steps = [1, 2, 5, 10, 20, 50, 100, 200];
      const targetPx = ov.width / dpr * 0.25;
      const mm = steps.reduce((best, sMm) => Math.abs(sMm / mmPerPx - targetPx) < Math.abs(best / mmPerPx - targetPx) ? sMm : best, steps[0]);
      const px = mm / mmPerPx * dpr, x0 = ov.width / 2 - px / 2, y = ov.height - 14 * dpr;
      g.strokeStyle = "#fff";
      g.lineWidth = (chrome.rulerType === 2 ? 3 : 1.5) * dpr;
      g.beginPath();
      g.moveTo(x0, y);
      g.lineTo(x0 + px, y);
      g.moveTo(x0, y - 5 * dpr);
      g.lineTo(x0, y + 5 * dpr);
      g.moveTo(x0 + px, y - 5 * dpr);
      g.lineTo(x0 + px, y + 5 * dpr);
      g.stroke();
      g.fillStyle = "#fff";
      g.font = `${10 * dpr}px system-ui`;
      g.textAlign = "center";
      g.textBaseline = "bottom";
      g.fillText(mm >= 10 ? `${mm / 10} cm` : `${mm} mm`, x0 + px / 2, y - 3 * dpr);
    }
    {
      const L = c.layers;
      const bgName = L?.background ? imageName(L.background.field) : volumeField ? "volume" : "";
      g.font = `${11 * dpr}px system-ui`;
      g.textAlign = "left";
      g.textBaseline = "top";
      g.fillStyle = "rgba(255,255,255,0.85)";
      let y = 22 * dpr;
      if (bgName) {
        g.fillText("B: " + bgName, 6 * dpr, y);
        y += 13 * dpr;
      }
      if (L?.foreground) {
        g.fillText("F: " + imageName(L.foreground.field), 6 * dpr, y);
        y += 13 * dpr;
      }
      if (L?.label) {
        g.fillText("L: " + imageName(L.label.field), 6 * dpr, y);
      }
      g.textBaseline = "bottom";
      const wl = L?.background ? `W:${L.background.win.toFixed(0)} L:${L.background.lev.toFixed(0)}` : legacyWL ? `W:${legacyWL.win.toFixed(0)} L:${legacyWL.lev.toFixed(0)}` : "";
      g.fillText(`${c.plane.orient === "axial" ? "S" : c.plane.orient === "coronal" ? "A" : "R"}: ${c.plane.posMm.toFixed(1)} mm  ${wl}`, 6 * dpr, ov.height - 6 * dpr);
    }
    if (brushEffect() && (brushCursor?.cell === c || brushStroke?.cell === c)) {
      const f = c.slice.mirrorFrame(c.orientKey, aspect);
      const pxPerMm = ov.width / f.fovX;
      const rPx = brushDiameterMm() / 2 * pxPerMm;
      const col = brushEffect() === "remove" ? "rgba(255,80,80,0.9)" : "rgba(255,255,80,0.9)";
      if (brushStroke?.cell === c && brushStroke.points.length) {
        g.strokeStyle = brushEffect() === "remove" ? "rgba(255,80,80,0.35)" : "rgba(255,255,80,0.35)";
        g.lineWidth = rPx * 2;
        g.lineCap = "round";
        g.lineJoin = "round";
        g.beginPath();
        brushStroke.points.forEach((p, i) => {
          const q = proj(p);
          if (i === 0) g.moveTo(q.x, q.y);
          else g.lineTo(q.x, q.y);
        });
        if (brushStroke.points.length === 1) {
          const q = proj(brushStroke.points[0]);
          g.lineTo(q.x + 0.01, q.y);
        }
        g.stroke();
        g.lineCap = "butt";
        g.lineJoin = "miter";
      }
      if (brushCursor?.cell === c) {
        const q = proj(brushCursor.ras);
        g.strokeStyle = col;
        g.lineWidth = 1.5 * dpr;
        g.beginPath();
        g.arc(q.x, q.y, rPx, 0, Math.PI * 2);
        g.stroke();
      }
    }
    const ch = stateNode("crosshair");
    if (ch && ch.mode && ch.crosshairRAS) {
      const p = proj(ch.crosshairRAS);
      g.strokeStyle = "rgba(255,255,80,0.8)";
      g.lineWidth = (ch.thickness || 1) * dpr;
      g.beginPath();
      g.moveTo(0, p.y);
      g.lineTo(ov.width, p.y);
      g.moveTo(p.x, 0);
      g.lineTo(p.x, ov.height);
      g.stroke();
    }
  };
  const sliceBudget = new BudgetController({ targetMs: 14 });
  const paintSlice = (c, moving) => {
    if (c.el.style.display === "none") return;
    if (!bgField(c) || !c.plane) {
      clearCanvas(c.ctx);
      drawOverlay(c);
      cfg.onFrame?.();
      return;
    }
    applyLayers(c);
    applyPlane(c);
    const view2 = c.ctx.getCurrentTexture().createView({ format: srgb });
    const vw = c.canvas.width, vh = c.canvas.height;
    const s = moving ? sliceBudget.scale(vw, vh) : 1;
    if (s > 0.98) c.slice.renderToView(view2, vw, vh);
    else {
      const rw = Math.max(16, Math.round(vw * s)), rh = Math.max(16, Math.round(vh * s)), t0 = performance.now();
      c.slice.renderUpscaled(view2, rw, rh, vw, vh);
      gpu.device.queue.onSubmittedWorkDone().then(() => sliceBudget.update(performance.now() - t0)).catch(() => {
      });
    }
    drawOverlay(c);
    cfg.onFrame?.();
  };
  const sched = mountSliceScheduler({
    listCells: () => [...cells.keys()],
    drawSlice: (cell, moving) => {
      const c = cells.get(cell);
      if (c) paintSlice(c, moving);
    },
    drawOverlay: (cell) => {
      const c = cells.get(cell);
      if (c) {
        drawOverlay(c);
        cfg.onFrame?.();
      }
    }
  });
  const renderSlice = (c) => sched.markSlice(c.name);
  const renderSlices = () => sched.markAll();
  const notifyBars = () => {
    for (const l of sliceChangeListeners) l();
  };
  const resizeAll = () => {
    sizeCanvas(three.canvas);
    for (const c of cells.values()) sizeCanvas(c.canvas);
  };
  const crosshairOverlay = () => {
    const ch = stateNode("crosshair");
    const mode = ch?.mode ?? 0, ras = ch?.crosshairRAS;
    if (!mode || !ras) {
      overlays.delete("crosshair");
      return;
    }
    overlays.set("crosshair", [{ kind: "point", ras, color: [1, 1, 0.3, 1], radiusPx: 3, label: "" }]);
  };
  const view = {
    setViewState(_st) {
      crosshairOverlay();
      for (const c of cells.keys()) sched.markOverlay(c);
    },
    setOverlay(_cell, layer, items) {
      if (items.length) overlays.set(layer, items);
      else overlays.delete(layer);
      for (const c of cells.keys()) sched.markOverlay(c);
    },
    setField(k, f) {
      fields3d.set(k, f);
      rebuild3d();
    },
    removeField(k) {
      if (fields3d.delete(k)) rebuild3d();
    },
    redraw() {
      scene?.syncUniforms();
      a3d.draw();
    },
    setCamera(c) {
      if (cam3d.action !== "none") return;
      camera.position = c.position;
      camera.focalPoint = c.focalPoint;
      camera.viewUp = c.viewUp;
      if (c.viewAngle) camera.viewAngle = c.viewAngle;
      a3d.draw();
    },
    setClipBox(lo, hi) {
      clip = lo ? { lo, hi } : null;
      if (scene) {
        if (clip) scene.setClipBox(clip.lo, clip.hi);
        else scene.setClipPlanes([]);
      }
      a3d.draw();
    },
    setSliceLayers(cell, layers) {
      const c = sliceCell(cell);
      c.layers = layers;
      for (const l of [layers.background, layers.foreground, layers.label]) if (l && !fieldNames.has(l.field)) fieldNames.set(l.field, l.name ?? "");
      renderSlice(c);
      notifyBars();
    },
    setViewChrome(ch) {
      chrome3d = ch;
      if (scene) scene.setBackground?.(ch.backgroundColor[0], ch.backgroundColor[1], ch.backgroundColor[2]);
      drawThreeOverlay();
      a3d.draw();
    },
    setMeshes(list) {
      meshes = list;
      if (scene) {
        scene.setMeshes(meshes);
        a3d.draw();
      } else rebuild3d();
    },
    setVolumeField(f, wl) {
      volumeField = f;
      legacyWL = wl;
      renderSlices();
      rebuild3d();
      notifyBars();
    },
    showVolume3D(show) {
      volumeShown3D = show;
      rebuild3d();
    },
    setSlicePlane(cell, pl) {
      const c = sliceCell(cell);
      c.plane = pl;
      renderSlice(c);
      notifyBars();
    },
    setLayout(_name) {
    },
    setSegmentationOverlay(tex, fillOpacity, outlineOpacity) {
      segOverlay = tex;
      segFill = fillOpacity;
      segOutline = outlineOpacity;
      renderSlices();
    }
  };
  const markupsDM = new MarkupsDisplayableManager();
  const moduleRegistry = new ModuleRegistryDisplayableManager();
  const live = new LiveScene(cfg.httpBase, [
    new LayoutDisplayableManager(),
    new CameraDisplayableManager(),
    new VolumeRenderingDisplayableManager(gpu.device),
    new VolumeLayersDisplayableManager(gpu.device),
    new SliceDisplayableManager(),
    new SegmentationDisplayableManager(gpu.device, 1.5),
    markupsDM,
    new RoiCropDisplayableManager(),
    viewStateDM,
    new TransformDisplayableManager(),
    new ModelDisplayableManager(),
    new ThreeDViewDisplayableManager(),
    moduleRegistry
  ]);
  live.view = view;
  const hub = (cfg.peers?.length ?? 0) > 0;
  const sync = new LiveSync(live, new WsTransport(cfg.wsUrl), { peerId: "app", relay: hub });
  const peers = (cfg.peers ?? []).map((url, i) => new LiveSync(live, new WsTransport(url), { peerId: "peer" + (i + 1), relay: true }));
  sync.onStatus = (s) => cfg.onStatus?.(s.state === "connected" ? "mirroring Slicer" : s.state === "connecting" ? "connecting\u2026" : "connection lost \u2014 retrying");
  const nodeIdFor = (pred) => {
    for (const [id, n] of live.nodes) if (pred(n)) return id;
    return null;
  };
  const cam3d = new CameraInteractor(camera, () => {
    a3d.draw();
    pushCamera();
  });
  const pushCamera = () => {
    const id = nodeIdFor((n) => n.type === "camera");
    if (id) live.write({ op: "cmd", id, cmd: "setCameraPose", args: { position: camera.position, focalPoint: camera.focalPoint, viewUp: camera.viewUp } });
  };
  const volumeCenterRadius = () => {
    let lo = null, hi = null;
    const consider = (f) => {
      if (!f) return;
      const [a, b] = f.aabb();
      if (!lo) {
        lo = [...a];
        hi = [...b];
      } else for (let i = 0; i < 3; i++) {
        lo[i] = Math.min(lo[i], a[i]);
        hi[i] = Math.max(hi[i], b[i]);
      }
    };
    if (volumeField) consider(volumeField);
    else for (const c of cells.values()) consider(bgField(c));
    if (!lo || !hi) return { center: camera.focalPoint, radius: Math.max(1, camera.distance / 2.6) };
    const L = lo, H = hi;
    return { center: [(L[0] + H[0]) / 2, (L[1] + H[1]) / 2, (L[2] + H[2]) / 2], radius: Math.max(1, Math.hypot(H[0] - L[0], H[1] - L[1], H[2] - L[2]) / 2) };
  };
  const VIEW_DIRS = {
    R: { dir: [1, 0, 0], up: [0, 0, 1] },
    L: { dir: [-1, 0, 0], up: [0, 0, 1] },
    A: { dir: [0, 1, 0], up: [0, 0, 1] },
    P: { dir: [0, -1, 0], up: [0, 0, 1] },
    S: { dir: [0, 0, 1], up: [0, 1, 0] },
    I: { dir: [0, 0, -1], up: [0, 1, 0] }
  };
  const resetCamera3D = (which) => {
    const v = VIEW_DIRS[which];
    if (!v) return;
    const { center, radius } = volumeCenterRadius(), dist = radius * 2.6;
    camera.focalPoint = [...center];
    camera.position = [center[0] + v.dir[0] * dist, center[1] + v.dir[1] * dist, center[2] + v.dir[2] * dist];
    camera.viewUp = [...v.up];
    camera.orthogonalizeViewUp();
    camera.parallelScale = radius;
    a3d.draw();
    pushCamera();
    sync.flush();
  };
  const setOrthographic = (on) => {
    camera.parallelProjection = on;
    if (on) camera.parallelScale = volumeCenterRadius().radius;
    a3d.draw();
    pushCamera();
  };
  {
    const bar = document.createElement("div");
    bar.className = "sl-3d-bar";
    for (const k of ["R", "A", "S", "L", "P", "I"]) {
      const b = document.createElement("button");
      b.textContent = k;
      b.title = `Look from ${k}`;
      b.addEventListener("click", () => resetCamera3D(k));
      bar.appendChild(b);
    }
    const ortho = document.createElement("button");
    ortho.textContent = "\u2B1A";
    ortho.title = "Orthographic projection";
    ortho.addEventListener("click", () => {
      const on = !camera.parallelProjection;
      setOrthographic(on);
      ortho.setAttribute("aria-pressed", String(on));
    });
    bar.appendChild(ortho);
    three.el.appendChild(bar);
  }
  const xy3d = (e) => {
    const r = three.canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  three.canvas.addEventListener("contextmenu", (e) => e.preventDefault());
  three.canvas.addEventListener("pointerdown", (e) => {
    const { x, y } = xy3d(e);
    cam3d.start(e.button, x, y, three.canvas.clientHeight, { shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey, alt: e.altKey });
    three.canvas.setPointerCapture(e.pointerId);
  });
  three.canvas.addEventListener("pointermove", (e) => {
    if (cam3d.action === "none") return;
    const { x, y } = xy3d(e);
    cam3d.move(x, y, three.canvas.clientWidth, three.canvas.clientHeight);
  });
  const end3d = (e) => {
    if (cam3d.action !== "none") {
      cam3d.end();
      pushCamera();
      sync.flush();
      try {
        three.canvas.releasePointerCapture(e.pointerId);
      } catch {
      }
    }
  };
  three.canvas.addEventListener("pointerup", end3d);
  three.canvas.addEventListener("pointercancel", end3d);
  three.canvas.addEventListener("wheel", (e) => {
    e.preventDefault();
    cam3d.wheel(e.deltaY < 0);
    pushCamera();
  }, { passive: false });
  const sliceNodeId = (name) => nodeIdFor((nd) => nd.type === "view" && nd.kind === "slice" && nd.layoutName === name);
  const scalarDisplayId = () => nodeIdFor((nd) => nd.type === "scalarVolumeDisplay");
  const bgDisplayId = (c) => {
    const comp = [...live.nodes.values()].find((n) => n.type === "sliceComposite" && n.layoutName === c.name);
    const imgId = (comp?.refs?.background ?? [])[0];
    const img = imgId ? live.nodes.get(imgId) : void 0;
    const did = (img?.refs?.display ?? [])[0];
    return did ?? scalarDisplayId() ?? void 0;
  };
  const crosshairId = () => stateNode("crosshair")?.id ?? null;
  const cellRas = (c, u, v) => {
    applyPlane(c);
    return c.slice.viewToRas(c.orientKey, planeOffset01(c), u, v, c.canvas.width / c.canvas.height);
  };
  const pickMarkup = (c, u, v, w, h, px = 12) => {
    applyPlane(c);
    const off = planeOffset01(c), aspect = w / h;
    let best = null, bestD = px * dpr;
    for (const hd of markupsDM.handles()) {
      if (live.nodes.get(hd.id)?.locked) continue;
      const r = c.slice.rasToView(c.orientKey, off, hd.ras, aspect);
      if (Math.abs(r.distMm) > SLAB_MM) continue;
      const d = Math.hypot((r.u - u) * w, (r.v - v) * h);
      if (d < bestD) {
        bestD = d;
        best = { id: hd.id, index: hd.index, ras: hd.ras };
      }
    }
    return best;
  };
  let sliceDrag = null;
  const brushEffect = () => {
    const e = (stateNode("segmentEditor")?.activeEffect ?? "").toLowerCase();
    return e === "paint" ? "add" : e === "erase" ? "remove" : null;
  };
  const brushDiameterMm = () => {
    const P = stateNode("segmentEditor")?.params ?? {};
    const abs = parseFloat(P.BrushAbsoluteDiameter ?? "");
    return Number.isFinite(abs) && abs > 0 ? abs : 5;
  };
  let brushStroke = null;
  let strokeSeq = 0;
  let brushCursor = null;
  let paintCommitTimer;
  const localSegForEditor = () => {
    const se = stateNode("segmentEditor");
    if (!se) return null;
    const segId = (se.refs?.segmentation ?? [])[0];
    const seg = segId ? live.nodes.get(segId) : void 0;
    if (!seg || !seg.origin?.local) return null;
    return { segId, segment: Number(se.selectedSegmentId ?? 1) || 1 };
  };
  const sendStroke = (final = false) => {
    if (!brushStroke) return;
    const id = stateNode("segmentEditor")?.id;
    if (!id) return;
    const pts = brushStroke.points.slice(brushStroke.lastSent);
    if (pts.length === 0) return;
    const send = brushStroke.lastSent > 0 ? [brushStroke.lastPt, ...pts] : pts;
    const pl = brushStroke.cell.plane;
    const normal = pl.basis ? pl.basis.nDir : pl.orient === "axial" ? [0, 0, 1] : pl.orient === "coronal" ? [0, 1, 0] : [1, 0, 0];
    const P = stateNode("segmentEditor")?.params ?? {};
    const local = localSegForEditor();
    if (local && cfg.onNativePaint) {
      cfg.onNativePaint(local.segId, local.segment, send, brushEffect() ?? "add", brushDiameterMm() / 2, P.BrushSphere === "1", normal);
      clearTimeout(paintCommitTimer);
      if (final) cfg.onNativePaintCommit?.(local.segId);
      else paintCommitTimer = setTimeout(() => cfg.onNativePaintCommit?.(local.segId), 120);
    } else {
      live.write({ op: "cmd", id, cmd: "segPaint", args: { points: send, mode: brushEffect() ?? "add", diameterMm: brushDiameterMm(), sphere: P.BrushSphere === "1", normal, seq: ++strokeSeq, index: strokeSeq } });
      if (final) sync.flush();
    }
    brushStroke.lastSent = brushStroke.points.length;
    brushStroke.lastPt = pts[pts.length - 1];
  };
  const pushSliceFrame = (c) => {
    const id = sliceNodeId(c.name);
    const pl = c.plane;
    if (!id || !pl) return;
    const f = c.slice.mirrorFrame(c.orientKey, c.canvas.width / c.canvas.height);
    const n = pl.basis ? pl.basis.nDir : pl.orient === "axial" ? [0, 0, 1] : pl.orient === "coronal" ? [0, 1, 0] : [1, 0, 0];
    const along = f.centerRAS[0] * n[0] + f.centerRAS[1] * n[1] + f.centerRAS[2] * n[2];
    const center = [f.centerRAS[0] + (pl.posMm - along) * n[0], f.centerRAS[1] + (pl.posMm - along) * n[1], f.centerRAS[2] + (pl.posMm - along) * n[2]];
    live.write({ op: "cmd", id, cmd: "setSliceFrame", args: { center, fov: [f.fovX, f.fovY] } });
    pl.centerRAS = center;
    pl.fovX = f.fovX;
    pl.fovY = f.fovY;
    c.branched = false;
  };
  let frameTimer;
  const branch = (c) => {
    c.branched = true;
    clearTimeout(frameTimer);
    frameTimer = setTimeout(() => pushSliceFrame(c), 200);
  };
  function attachInteraction(c) {
    c.controls = attachSliceControls(c.canvas, {
      orient: c.orientKey,
      getSlice: () => c.slice,
      step: (fwd) => {
        const cur = getSliceOffset(c.name);
        const range = sliceOffsetRange(c.name);
        if (cur == null || !range) return;
        const stepMm = range.step > 0 ? range.step : 1;
        setSliceOffset(c.name, cur + stepMm * (fwd ? -1 : 1));
      },
      redraw: () => renderSlice(c),
      // Slicer's AdjustWindowLevel mouse mode: gated by the interaction node streamed from the app
      wl: {
        enabled: () => {
          const m = stateNode("interaction");
          return m ? m.mode === "adjustWindowLevel" : !!bgDisplayId(c);
        },
        // Slicer default 2D mouse mode
        get: () => {
          const d = live.nodes.get(bgDisplayId(c) ?? "");
          return [d?.window ?? 100, d?.level ?? 50];
        },
        set: (win, lev) => {
          const id = bgDisplayId(c);
          if (!id) return;
          live.write({ op: "patch", id, path: "#/window", value: win });
          live.write({ op: "patch", id, path: "#/level", value: lev });
          live.write({ op: "patch", id, path: "#/autoWindowLevel", value: false });
          c.slice.setWindowLevel(win, lev);
          renderSlice(c);
        },
        range: () => bgField(c) ? bgField(c).getClim() : [0, 1]
      },
      hooks: {
        onZoom: () => branch(c),
        onLeftGrab: (u, v, w, h) => {
          if (brushEffect()) {
            brushStroke = { cell: c, points: [cellRas(c, u, v)], seq: 0, lastSent: 0, lastPt: cellRas(c, u, v) };
            sendStroke();
            return true;
          }
          if (interactionMode() === "place") {
            const ras = cellRas(c, u, v);
            if (placeAtNative(ras)) return true;
            const id = stateNode("interaction")?.id;
            if (!id) return true;
            live.write({ op: "cmd", id, cmd: "placeAt", args: { ras, view: c.name } });
            sync.flush();
            return true;
          }
          const hit = pickMarkup(c, u, v, w, h);
          if (!hit) return false;
          sliceDrag = { id: hit.id, index: hit.index };
          markupsDM.touch(hit.id, hit.index);
          return true;
        },
        onLeftDrag: (u, v) => {
          if (brushStroke) {
            const ras2 = cellRas(c, u, v);
            brushStroke.points.push(ras2);
            brushCursor = { cell: c, ras: ras2 };
            const now = performance.now();
            if (now - brushStroke.t > 60 || !brushStroke.t) {
              brushStroke.t = now;
              sendStroke();
            }
            sched.markOverlay(c.name);
            return;
          }
          if (!sliceDrag) return;
          const ras = cellRas(c, u, v);
          markupsDM.moveLocal(sliceDrag.id, sliceDrag.index, ras, live);
          markupsDM.touch(sliceDrag.id, sliceDrag.index);
          live.write({ op: "cmd", id: sliceDrag.id, cmd: "setControlPoint", args: { index: sliceDrag.index, position: ras } });
          storeMeasurements(sliceDrag.id);
        },
        onLeftDrop: () => {
          if (brushStroke) {
            sendStroke(true);
            brushStroke = null;
            sched.markOverlay(c.name);
          }
          if (sliceDrag) {
            sync.flush();
            sliceDrag = null;
          }
        },
        onHover: (u, v, w, h) => {
          const id = crosshairId();
          if (!id) return;
          const ras = cellRas(c, u, v);
          live.write({ op: "cmd", id, cmd: "setCursor", args: { ras, view: c.name } });
          if (shiftHeld) {
            live.write({ op: "patch", id, path: "#/crosshairRAS", value: ras });
            jumpLocal(ras);
          }
          if (brushEffect()) {
            brushCursor = { cell: c, ras };
            c.canvas.style.cursor = "none";
            sched.markOverlay(c.name);
          } else c.canvas.style.cursor = interactionMode() === "place" ? "crosshair" : pickMarkup(c, u, v, w, h) ? "grab" : "default";
        }
      }
    });
    attachDoubleClick(c.canvas, () => toggleMaximize(c.name));
    const lbl = c.el.querySelector(".lv-cell-label");
    if (lbl) lbl.style.display = "none";
    c.controller = mountSliceController(c.el, c.name, {
      orientation: () => c.orientKey,
      offset: () => getSliceOffset(c.name),
      range: () => sliceOffsetRange(c.name),
      setOffset: (mm) => setSliceOffset(c.name, mm),
      fit: () => fitCell(c.name),
      setOrientation: (o) => reformatCell(c.name, o),
      toggle3D: () => setSliceIn3D(c.name, !sliceIn3D.has(c.name)),
      in3D: () => sliceIn3D.has(c.name),
      onChange: (cb) => {
        sliceChangeListeners.add(cb);
        return () => sliceChangeListeners.delete(cb);
      }
    });
    c.canvas.addEventListener("pointerdown", (e) => {
      if (e.button === 1 || e.button === 2 || e.button === 0 && e.shiftKey) c.branched = true;
    }, true);
    c.canvas.addEventListener("pointerup", () => {
      if (c.branched && !sliceDrag) pushSliceFrame(c);
    });
    c.canvas.addEventListener("pointerleave", () => {
      const id = crosshairId();
      if (id) live.write({ op: "cmd", id, cmd: "setCursor", args: { ras: null, view: c.name } });
    });
    c.canvas.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      const id = sliceNodeId(c.name);
      if (!id) return;
      const r = c.canvas.getBoundingClientRect();
      const ras = cellRas(c, (e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height);
      live.write({ op: "cmd", id, cmd: "viewContextMenu", args: { ras, x: Math.round(e.clientX - r.left), y: Math.round(e.clientY - r.top) } });
      sync.flush();
    });
  }
  let sliceIntersections = true;
  let shiftHeld = false;
  addEventListener("keydown", (e) => {
    if (e.key === "Shift") shiftHeld = true;
  }, true);
  addEventListener("keyup", (e) => {
    if (e.key === "Shift") shiftHeld = false;
  }, true);
  let lastRects = [];
  let maximizedCell = null;
  const applyCells = () => {
    const origin = root.getBoundingClientRect();
    const rects = maximizedCell ? lastRects.filter((r) => r.name === maximizedCell).map((r) => ({ ...r, view: { x: origin.left, y: origin.top, w: origin.width, h: origin.height } })) : lastRects;
    const shownSlices = /* @__PURE__ */ new Set();
    threeVisible = false;
    for (const r of rects) {
      const css = `position:absolute;overflow:hidden;background:#0a0b10;left:${r.view.x - origin.left}px;top:${r.view.y - origin.top}px;width:${r.view.w}px;height:${r.view.h}px;display:block`;
      if (r.kind === "slice") {
        const c = sliceCell(r.name);
        c.el.style.cssText = css;
        shownSlices.add(r.name);
      } else if (r.kind === "3d") {
        if (r.name === "1") {
          three.el.style.cssText = css;
          threeVisible = true;
        } else console.warn("live-views: second 3D view not yet supported:", r.name);
      }
    }
    for (const [name, c] of cells) if (!shownSlices.has(name)) c.el.style.display = "none";
    if (!threeVisible) three.el.style.display = "none";
    resizeAll();
    sched.render();
    if (threeVisible) a3d.draw();
  };
  const setCells = (rects) => {
    lastRects = rects;
    if (maximizedCell && !rects.some((r) => r.name === maximizedCell)) maximizedCell = null;
    applyCells();
  };
  const toggleMaximize = (name) => {
    maximizedCell = maximizedCell === name ? null : name;
    applyCells();
  };
  attachDoubleClick(three.canvas, () => toggleMaximize("1"));
  const NATIVE_SLICE = {
    Red: { orientation: "Axial", axis: 2, transIdx: 11, mat: (c) => [1, 0, 0, c[0], 0, 1, 0, c[1], 0, 0, 1, c[2], 0, 0, 0, 1] },
    Yellow: { orientation: "Sagittal", axis: 0, transIdx: 3, mat: (c) => [0, 0, 1, c[0], 1, 0, 0, c[1], 0, 1, 0, c[2], 0, 0, 0, 1] },
    Green: { orientation: "Coronal", axis: 1, transIdx: 7, mat: (c) => [1, 0, 0, c[0], 0, 0, 1, c[1], 0, 1, 0, c[2], 0, 0, 0, 1] }
  };
  const nativeSliceId = (cell) => `nativeSlice-${cell}`;
  const ensureNativeSlices = (rasLo, rasHi, ijkToRAS, center) => {
    for (const [cell, def] of Object.entries(NATIVE_SLICE)) {
      const c = cells.get(cell);
      if (!c || c.el.style.display === "none") continue;
      const w = c.canvas.width || 1, h = c.canvas.height || 1;
      const [fovX, fovY, slab] = fitFovToVolume(c.orientKey, rasLo, rasHi, ijkToRAS, w, h);
      const id = nativeSliceId(cell);
      live.write({ op: "put", id, node: { type: "view", kind: "slice", id, name: cell, layoutName: cell, orientation: def.orientation, sliceToRAS: def.mat(center), fieldOfView: [fovX, fovY, slab], offset: center[def.axis], source: { local: true } } });
    }
    renderSlices();
  };
  const compositeLinked = (cell) => {
    const comp = [...live.nodes.values()].find((n) => n.type === "sliceComposite" && n.layoutName === cell);
    return !!comp?.linkedControl;
  };
  const linkStateOf = (cell) => {
    const n = live.nodes.get(nativeSliceId(cell));
    if (!n) return null;
    return { name: cell, sliceToRAS: n.sliceToRAS, fieldOfView: n.fieldOfView ?? [250, 250, 1], viewGroup: 0 };
  };
  const normalOfMatrix = (m) => {
    const v = [m[2], m[6], m[10]];
    const L = Math.hypot(v[0], v[1], v[2]) || 1;
    return [v[0] / L, v[1] / L, v[2] / L];
  };
  const propagateLink = (sourceCell, flags) => {
    if (!compositeLinked(sourceCell)) return;
    const src = linkStateOf(sourceCell);
    if (!src) return;
    const others = [...cells.keys()].map(linkStateOf).filter((x) => !!x && x.name !== sourceCell);
    const updates = broadcastSlice(src, others, flags);
    for (const [cell, u] of updates) {
      const id = nativeSliceId(cell);
      if (!live.nodes.has(id)) continue;
      if (u.sliceToRAS) {
        live.write({ op: "patch", id, path: "#/sliceToRAS", value: u.sliceToRAS });
        const n = normalOfMatrix(u.sliceToRAS);
        live.write({ op: "patch", id, path: "#/offset", value: u.sliceToRAS[3] * n[0] + u.sliceToRAS[7] * n[1] + u.sliceToRAS[11] * n[2] });
      }
      if (u.fieldOfView) live.write({ op: "patch", id, path: "#/fieldOfView", value: u.fieldOfView });
    }
    renderSlices();
  };
  const patchNativeOffset = (cell, mm) => {
    const id = nativeSliceId(cell);
    const node = live.nodes.get(id);
    if (!node) return false;
    const m = node.sliceToRAS.slice();
    const n = normalOfMatrix(m);
    const t = [m[3], m[7], m[11]];
    const cur = t[0] * n[0] + t[1] * n[1] + t[2] * n[2];
    const d = mm - cur;
    m[3] = t[0] + d * n[0];
    m[7] = t[1] + d * n[1];
    m[11] = t[2] + d * n[2];
    live.write({ op: "patch", id, path: "#/sliceToRAS", value: m });
    live.write({ op: "patch", id, path: "#/offset", value: mm });
    propagateLink(cell, ["SliceToRAS"]);
    return true;
  };
  const sliceIn3D = /* @__PURE__ */ new Map();
  const unit = (v) => {
    const L = Math.hypot(v[0], v[1], v[2]) || 1;
    return [v[0] / L, v[1] / L, v[2] / L];
  };
  const slicePlaneOpts = (c) => {
    const bg = bgField(c);
    const node = live.nodes.get(nativeSliceId(c.name));
    const m = node?.sliceToRAS;
    if (!bg || !m) return null;
    const origin = [m[3], m[7], m[11]];
    const normal = unit([m[2], m[6], m[10]]), uAxis = unit([m[0], m[4], m[8]]), vAxis = unit([m[1], m[5], m[9]]);
    const [lo, hi] = bg.aabb();
    let hu = 0, hv = 0;
    for (const sx of [lo[0], hi[0]]) for (const sy of [lo[1], hi[1]]) for (const sz of [lo[2], hi[2]]) {
      const r = [sx - origin[0], sy - origin[1], sz - origin[2]];
      hu = Math.max(hu, Math.abs(r[0] * uAxis[0] + r[1] * uAxis[1] + r[2] * uAxis[2]));
      hv = Math.max(hv, Math.abs(r[0] * vAxis[0] + r[1] * vAxis[1] + r[2] * vAxis[2]));
    }
    const d = live.nodes.get(bgDisplayId(c) ?? "");
    const cr = bg.getClim();
    const win = d?.window ?? cr[1] - cr[0];
    const lev = d?.level ?? (cr[0] + cr[1]) / 2;
    return { p2t: bg.patientToTexture(), origin, normal, uAxis, vAxis, halfExtU: hu, halfExtV: hv, clim: [lev - win / 2, lev + win / 2], halfThick: Math.max(0.25, bg.stepMm ? bg.stepMm / 2 : 0.5), normScale: bg.normScaleOf() };
  };
  const sliceFieldKey = (cell) => "slice3d:" + cell;
  const setSliceIn3D = (cell, on) => {
    const c = cells.get(cell);
    if (!c) return;
    if (!on) {
      if (sliceIn3D.delete(cell)) {
        fields3d.delete(sliceFieldKey(cell));
        rebuild3d();
      }
      return;
    }
    const opts = slicePlaneOpts(c);
    const bg = bgField(c);
    if (!opts || !bg) return;
    const f = new SlicePlaneField(bg.volumeTexture(), opts);
    sliceIn3D.set(cell, f);
    fields3d.set(sliceFieldKey(cell), f);
    rebuild3d();
    const node = live.nodes.get(nativeSliceId(cell));
    if (node) live.write({ op: "patch", id: node.id, path: "#/visibleIn3D", value: true });
  };
  const refreshSlicesIn3D = () => {
    if (!sliceIn3D.size) return;
    for (const [cell, f] of sliceIn3D) {
      const c = cells.get(cell);
      const o = c ? slicePlaneOpts(c) : null;
      if (o) f.setPlane(o);
    }
    scene?.syncUniforms();
    a3d.draw();
  };
  const SLICE3D_DEPS = /* @__PURE__ */ new Set(["scalarVolumeDisplay", "labelMapDisplay", "sliceComposite", "image", "transform", "colorTable", "view"]);
  live.subscribe((ch) => {
    if (ch.kind !== "reset" && (ch.type == null || !SLICE3D_DEPS.has(ch.type))) return;
    if (sliceIn3D.size) refreshSlicesIn3D();
  });
  const reformatCell = (cell, orientation) => {
    const id = nativeSliceId(cell);
    const node = live.nodes.get(id);
    if (!node) return false;
    const m = node.sliceToRAS;
    const center = [m[3], m[7], m[11]];
    const nm = reformatSliceToRAS(orientation, center);
    const nrm = normalOfMatrix(nm);
    const c = cells.get(cell);
    if (c) c.orientKey = orientation;
    live.write({ op: "patch", id, path: "#/sliceToRAS", value: nm });
    live.write({ op: "patch", id, path: "#/orientation", value: orientation[0].toUpperCase() + orientation.slice(1) });
    live.write({ op: "patch", id, path: "#/offset", value: center[0] * nrm[0] + center[1] * nrm[1] + center[2] * nrm[2] });
    if (c) {
      const bg = bgField(c);
      if (bg) {
        const [lo, hi] = bg.aabb();
        const w = c.canvas.width || 1, h = c.canvas.height || 1;
        const [fx, fy] = fitFovToVolume(orientation, lo, hi, [], w, h);
        c.slice.setMirrorFrame(orientation, center, fx, fy);
        c.branched = false;
      }
    }
    propagateLink(cell, ["Orientation"]);
    renderSlices();
    return true;
  };
  const NORMAL_OF = (c) => c.plane?.basis ? c.plane.basis.nDir : c.orientKey === "axial" ? [0, 0, 1] : c.orientKey === "coronal" ? [0, 1, 0] : [1, 0, 0];
  const getSliceOffset = (cell) => {
    const c = cells.get(cell);
    return c?.plane ? c.plane.posMm : null;
  };
  const sliceOffsetRange = (cell) => {
    const c = cells.get(cell);
    const bg = c ? bgField(c) : null;
    if (!c || !bg) return null;
    const [lo, hi] = bg.aabb(), n = NORMAL_OF(c);
    const a = lo[0] * n[0] + lo[1] * n[1] + lo[2] * n[2], b = hi[0] * n[0] + hi[1] * n[1] + hi[2] * n[2];
    let step = bg.stepMm ?? 1;
    const comp = [...live.nodes.values()].find((nd) => nd.type === "sliceComposite" && nd.layoutName === c.name);
    const imgId = (comp?.refs?.background ?? [])[0];
    const m = imgId ? live.nodes.get(imgId)?.ijkToRAS : void 0;
    if (m) {
      let bestDot = 0;
      for (let ax = 0; ax < 3; ax++) {
        const dx = m[ax], dy = m[4 + ax], dz = m[8 + ax];
        const sp = Math.hypot(dx, dy, dz) || 1;
        const dot4 = Math.abs((dx * n[0] + dy * n[1] + dz * n[2]) / sp);
        if (dot4 > bestDot) {
          bestDot = dot4;
          step = sp;
        }
      }
    }
    return { min: Math.min(a, b), max: Math.max(a, b), step: step || 1 };
  };
  const fitCell = (cell) => {
    const c = cells.get(cell), bg = c ? bgField(c) : null;
    if (!c || !bg) return;
    const [lo, hi] = bg.aabb();
    const center = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
    const w = c.canvas.width || 1, h = c.canvas.height || 1;
    const [fx, fy] = fitFovToVolume(c.orientKey, lo, hi, [], w, h);
    patchNativeOffset(cell, center[c.orientKey === "axial" ? 2 : c.orientKey === "coronal" ? 1 : 0]);
    c.slice.setMirrorFrame(c.orientKey, center, fx, fy);
    c.branched = false;
    renderSlice(c);
  };
  const setSliceOffset = (cell, mm) => {
    const c = cells.get(cell);
    if (!c) return;
    if (patchNativeOffset(cell, mm)) return;
    if (!c.plane) return;
    c.plane.posMm = mm;
    const id = sliceNodeId(cell);
    if (id) live.write({ op: "patch", id, path: "#/offset", value: mm });
    renderSlice(c);
  };
  const jumpLocal = (ras) => {
    for (const c of cells.values()) {
      if (c.el.style.display === "none") continue;
      const n = c.plane?.basis ? c.plane.basis.nDir : c.orientKey === "axial" ? [0, 0, 1] : c.orientKey === "coronal" ? [0, 1, 0] : [1, 0, 0];
      const mm = ras[0] * n[0] + ras[1] * n[1] + ras[2] * n[2];
      if (patchNativeOffset(c.name, mm)) continue;
      if (!c.plane) continue;
      c.plane.posMm = mm;
      const id = sliceNodeId(c.name);
      if (id) live.write({ op: "patch", id, path: "#/offset", value: mm });
      renderSlice(c);
    }
  };
  let markupSeq = 0;
  const nextMarkupId = () => `local-markup-${++markupSeq}`;
  const INTERACTION_ID = "local-interaction";
  const ensureInteraction = () => {
    if (!live.nodes.has(INTERACTION_ID)) live.write({ op: "put", id: INTERACTION_ID, node: { type: "interaction", id: INTERACTION_ID, name: "Interaction", mode: "viewTransform", placeNodeId: "", markupType: "", placeModePersistence: false, source: { mrmlClass: "vtkMRMLInteractionNode" }, origin: { local: true } } });
    return live.nodes.get(INTERACTION_ID);
  };
  const startPlace = (markupType, persistent = false) => {
    ensureInteraction();
    live.write({ op: "patch", id: INTERACTION_ID, path: "#/mode", value: "place" });
    live.write({ op: "patch", id: INTERACTION_ID, path: "#/markupType", value: markupType });
    live.write({ op: "patch", id: INTERACTION_ID, path: "#/placeModePersistence", value: persistent });
    live.write({ op: "patch", id: INTERACTION_ID, path: "#/placeNodeId", value: "" });
  };
  const endPlace = () => {
    if (live.nodes.has(INTERACTION_ID)) {
      live.write({ op: "patch", id: INTERACTION_ID, path: "#/mode", value: "viewTransform" });
      live.write({ op: "patch", id: INTERACTION_ID, path: "#/placeNodeId", value: "" });
    }
  };
  const storeMeasurements = (id) => {
    const n = live.nodes.get(id);
    if (!n || n.type !== "markup") return;
    const t = n.markupType;
    const cps = (n.controlPoints ?? []).map((c) => c.position);
    if ((t === "curve" || t === "closedCurve") && cps.length >= 2) {
      const closed = t === "closedCurve";
      const lp = interpolateCurve(cps, closed);
      live.write({ op: "patch", id, path: "#/linePoints", value: lp });
      const ms2 = closed ? [{ name: "length", value: polylineLength(lp, false), units: "mm" }, { name: "area", value: polygonArea(lp), units: "mm2" }] : [{ name: "length", value: polylineLength(lp, false), units: "mm" }];
      live.write({ op: "patch", id, path: "#/measurements", value: ms2 });
      return;
    }
    const ms = measurementsFor(t, cps, n.size);
    if (ms.length) live.write({ op: "patch", id, path: "#/measurements", value: ms });
  };
  const placeAtNative = (ras) => {
    const inter = live.nodes.get(INTERACTION_ID);
    if (!inter || inter.mode !== "place" || !inter.markupType) return false;
    const markupType = inter.markupType;
    const placeId = inter.placeNodeId || "";
    const node = placeId ? live.nodes.get(placeId) ?? null : null;
    const newId = placeId || nextMarkupId();
    const r = placeClick(markupType, node, ras, newId);
    for (const op of r.ops) live.write(op);
    storeMeasurements(r.nodeId);
    if (r.complete) {
      live.write({ op: "patch", id: INTERACTION_ID, path: "#/placeNodeId", value: "" });
      if (!inter.placeModePersistence) live.write({ op: "patch", id: INTERACTION_ID, path: "#/mode", value: "viewTransform" });
    } else {
      live.write({ op: "patch", id: INTERACTION_ID, path: "#/placeNodeId", value: r.nodeId });
    }
    renderSlices();
    return true;
  };
  addEventListener("resize", () => {
    resizeAll();
    sched.render();
    a3d.draw();
  });
  Object.assign(globalThis, {
    __live: live,
    __sync: sync,
    __cells: () => [...cells.keys()],
    __overlays: () => Object.fromEntries(overlays),
    __viewState: () => viewState,
    __brush: () => ({ effect: brushEffect(), diam: brushDiameterMm() }),
    __layers: () => Object.fromEntries([...cells].map(([k, c]) => [k, { bg: !!c.layers?.background, fg: c.layers?.foreground ? [c.layers.foreground.opacity, c.layers.foreground.compositing] : null, label: c.layers?.label ? c.layers.label.opacity : null, bgLut: !!c.layers?.background?.lut }]))
  });
  if (cfg.connect !== false) {
    sync.connect();
    for (const p of peers) p.connect();
  }
  Object.assign(globalThis, {
    __peers: peers,
    __modules: () => [...moduleRegistry.modules.values()],
    // local (not node) slice-plane offsets per cell — the truth of a native jump/scroll (a peer-owned view
    // node can be re-asserted by the peer; pl.posMm is what the renderer actually shows)
    __cellPlanes: () => Object.fromEntries([...cells].filter(([, c]) => c.plane).map(([k, c]) => [k, c.plane.posMm])),
    __jumpTo: (ras) => jumpLocal(ras),
    // Reformat (W2): set a native slice cell to a standard orientation (vtkMRMLSliceNode::SetOrientation).
    __reformatCell: (cell, orientation) => reformatCell(cell, orientation),
    // Slice linking (W2): toggle linkedControl on every sliceComposite (Slicer's link button), and read a
    // native slice node's plane/offset for tests.
    __setLinked: (on) => {
      for (const n of live.nodes.values()) if (n.type === "sliceComposite") live.write({ op: "patch", id: n.id, path: "#/linkedControl", value: on });
    },
    __isLinked: () => [...live.nodes.values()].some((n) => n.type === "sliceComposite" && n.linkedControl),
    __sliceNode: (cell) => {
      const n = live.nodes.get(nativeSliceId(cell));
      return n ? { orientation: n.orientation, offset: n.offset, sliceToRAS: n.sliceToRAS } : null;
    },
    __setSliceOffset: (cell, mm) => setSliceOffset(cell, mm),
    __setSliceIn3D: (cell, on) => setSliceIn3D(cell, on),
    __sliceIn3D: () => [...sliceIn3D.keys()],
    __sliceZoom: (cell) => {
      const c = cells.get(cell);
      return c ? c.slice.zoom(c.orientKey) : null;
    },
    // Markups (W4): place mode, list, delete a control point, and read a node's measurements.
    __startPlace: (markupType, persistent = false) => startPlace(markupType, persistent),
    __endPlace: () => endPlace(),
    __placeState: () => {
      const i = live.nodes.get("local-interaction");
      return i ? { mode: i.mode, markupType: i.markupType, persistent: i.placeModePersistence, placeNodeId: i.placeNodeId } : null;
    },
    __markups: () => [...live.nodes.values()].filter((n) => n.type === "markup").map((n) => ({ id: n.id, markupType: n.markupType, name: n.name, points: (n.controlPoints ?? []).length, measurements: n.measurements ?? [], visible: n.visible !== false, locked: !!n.locked })),
    __removeControlPoint: (id, index) => {
      const n = live.nodes.get(id);
      if (!n) return false;
      const op = removeControlPointOp(n, index);
      if (op) {
        live.write(op);
        storeMeasurements(id);
        renderSlices();
        return true;
      }
      live.write({ op: "del", id });
      renderSlices();
      return true;
    },
    __deleteMarkup: (id) => {
      if (live.nodes.has(id)) {
        live.write({ op: "del", id });
        renderSlices();
        return true;
      }
      return false;
    },
    __setMarkupProp: (id, prop, value) => {
      if (live.nodes.has(id)) {
        live.write({ op: "patch", id, path: `#/${prop}`, value });
        renderSlices();
        return true;
      }
      return false;
    },
    __setGlyphScale: (scale2) => {
      for (const n of live.nodes.values()) if (n.type === "markup") live.write({ op: "patch", id: n.id, path: "#/glyphScale", value: scale2 });
      renderSlices();
    },
    __glyphScale: () => {
      const m = [...live.nodes.values()].find((n) => n.type === "markup");
      return m?.glyphScale ?? 3;
    }
  });
  return {
    live,
    sync,
    resize() {
      resizeAll();
      sched.render();
      a3d.draw();
    },
    setCells,
    // W2: frame a volume in every slice cell (vtkMRMLSliceLogic::FitSliceToVolumes) — used on a native load
    // and by the controller "fit" button; the mirrored plane path (setMirrorFrame) still wins when a Slicer
    // peer streams a slice frame, so this only takes effect for standalone/native scenes.
    fitVolume(rasLo, rasHi, ijkToRAS) {
      const center = [(rasLo[0] + rasHi[0]) / 2, (rasLo[1] + rasHi[1]) / 2, (rasLo[2] + rasHi[2]) / 2];
      if (!sync.transport.isOpen) {
        ensureNativeSlices(rasLo, rasHi, ijkToRAS, center);
        return;
      }
      for (const c of cells.values()) {
        if (c.el.style.display === "none") continue;
        const w = c.canvas.width || 1, h = c.canvas.height || 1;
        const [fovX, fovY] = fitFovToVolume(c.orientKey, rasLo, rasHi, ijkToRAS, w, h);
        c.slice.setMirrorFrame(c.orientKey, center, fovX, fovY);
      }
      renderSlices();
    },
    // numeric state for tests (render/introspect.ts): the 3D camera as a vtkCamera-comparable pose
    camera: () => ({ position: [...camera.position], focalPoint: [...camera.focalPoint], viewUp: [...camera.viewUp], viewAngle: camera.viewAngle }),
    cells: () => [...cells.keys()],
    getSliceOffset,
    setSliceOffset,
    sliceOffsetRange,
    setSliceIn3D,
    sliceIn3D: () => [...sliceIn3D.keys()],
    setSliceIntersections: (on) => {
      sliceIntersections = on;
      renderSlices();
    },
    resetCamera3D,
    setOrthographic,
    isOrthographic: () => camera.parallelProjection,
    sliceIntersectionLines: (cell) => {
      const c = cells.get(cell);
      if (!c || !c.plane) return [];
      const ov = c.overlay, off = planeOffset01(c), aspect = ov.width / ov.height;
      const normalOf = (cc) => cc.plane?.basis ? cc.plane.basis.nDir : cc.orientKey === "axial" ? [0, 0, 1] : cc.orientKey === "coronal" ? [0, 1, 0] : [1, 0, 0];
      const crossV = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
      const nc = normalOf(c), dc = c.plane.posMm;
      const out = [];
      for (const o of cells.values()) {
        if (o === c || o.el.style.display === "none" || !o.plane) continue;
        const no = normalOf(o), dd0 = crossV(nc, no);
        const dd = dd0[0] ** 2 + dd0[1] ** 2 + dd0[2] ** 2;
        if (dd < 1e-9) continue;
        const co1 = crossV(no, dd0), co2 = crossV(dd0, nc);
        const p0 = [(co1[0] * dc + co2[0] * o.plane.posMm) / dd, (co1[1] * dc + co2[1] * o.plane.posMm) / dd, (co1[2] * dc + co2[2] * o.plane.posMm) / dd];
        const pa = c.slice.rasToView(c.orientKey, off, [p0[0] + dd0[0] * 1e4, p0[1] + dd0[1] * 1e4, p0[2] + dd0[2] * 1e4], aspect);
        const pb = c.slice.rasToView(c.orientKey, off, [p0[0] - dd0[0] * 1e4, p0[1] - dd0[1] * 1e4, p0[2] - dd0[2] * 1e4], aspect);
        out.push({ cell: o.name, a: [pa.u, pa.v], b: [pb.u, pb.v] });
      }
      return out;
    },
    orientationOf: (cell) => cells.get(cell)?.orientKey ?? null,
    fitCell
  };
}

// ../../../var/folders/19/4p5m1b9j5k9f7qybvc64fbb454krph/T/tmp.kybDx5XIfL/render/demos/app-shell.ts
function fourUpCells(rect) {
  const gap = 2, w = (rect.width - gap) / 2, h = (rect.height - gap) / 2;
  const cell = (name, kind, col, row) => ({ id: name, kind, name, view: { x: rect.left + col * (w + gap), y: rect.top + row * (h + gap), w, h } });
  return [cell("Red", "slice", 0, 0), cell("1", "3d", 1, 0), cell("Yellow", "slice", 0, 1), cell("Green", "slice", 1, 1)];
}

// ../../../var/folders/19/4p5m1b9j5k9f7qybvc64fbb454krph/T/tmp.kybDx5XIfL/logic/bytes.ts
async function deflateBytes(raw) {
  const cs = new CompressionStream("deflate");
  return new Uint8Array(
    await new Response(new Blob([raw]).stream().pipeThrough(cs)).arrayBuffer()
  );
}
function hexOf(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, "0");
  return out;
}
async function sha256Bytes(bytes) {
  const h = await crypto.subtle.digest("SHA-256", bytes);
  return hexOf(new Uint8Array(h));
}
async function sha256Name(bytes) {
  return "sha256-" + await sha256Bytes(bytes);
}

// ../../../var/folders/19/4p5m1b9j5k9f7qybvc64fbb454krph/T/tmp.kybDx5XIfL/logic/window-level.ts
var isIntType = (a) => !(a instanceof Float32Array || a instanceof Float64Array);
function histogramPercentiles(data, loP = 1e-3, hiP = 0.999) {
  const n = data.length;
  if (n === 0) return [0, 1];
  const step = n > 4e6 ? Math.floor(n / 4e6) : 1;
  let mn = Infinity, mx = -Infinity;
  for (let i = 0; i < n; i += step) {
    const v = data[i];
    if (v < mn) mn = v;
    if (v > mx) mx = v;
  }
  if (mx <= mn) return [mn, mn];
  const intType = isIntType(data);
  const bins = intType ? Math.min(mx - mn + 1, 1 << 16) : 1e3;
  const scale2 = (bins - 1) / (mx - mn);
  const hist = new Float64Array(bins);
  let total = 0;
  for (let i = 0; i < n; i += step) {
    hist[Math.round((data[i] - mn) * scale2)]++;
    total++;
  }
  const binValue = (b) => mn + b / scale2;
  const at = (frac) => {
    const target = frac * total;
    let c = 0;
    for (let b = 0; b < bins; b++) {
      c += hist[b];
      if (c >= target) return binValue(b);
    }
    return mx;
  };
  return [at(loP), at(hiP)];
}

// ../../../var/folders/19/4p5m1b9j5k9f7qybvc64fbb454krph/T/tmp.kybDx5XIfL/logic/ingest.ts
var CHUNK_MAX = [64, 128, 128];
async function volumeToZarr(data, dims, dtype) {
  const [nx, ny, nz] = dims;
  const shape = [nz, ny, nx];
  const chunks = [Math.min(CHUNK_MAX[0], nz), Math.min(CHUNK_MAX[1], ny), Math.min(CHUNK_MAX[2], nx)];
  const grid = [Math.ceil(nz / chunks[0]), Math.ceil(ny / chunks[1]), Math.ceil(nx / chunks[2])];
  const [cz, cy, cx] = chunks;
  const Ctor = data.constructor;
  const bpe = data.BYTES_PER_ELEMENT;
  const blobs = /* @__PURE__ */ new Map();
  const chunkHashes = {};
  let bytes = 0;
  for (let kk = 0; kk < grid[0]; kk++) for (let jj = 0; jj < grid[1]; jj++) for (let ii = 0; ii < grid[2]; ii++) {
    const sub3 = new Ctor(cz * cy * cx);
    const z0 = kk * cz, y0 = jj * cy, x0 = ii * cx;
    const zw = Math.min(cz, nz - z0), yw = Math.min(cy, ny - y0), xw = Math.min(cx, nx - x0);
    for (let z = 0; z < zw; z++) for (let y = 0; y < yw; y++) {
      const src = ((z0 + z) * ny + (y0 + y)) * nx + x0, dst = (z * cy + y) * cx;
      sub3.set(data.subarray(src, src + xw), dst);
    }
    const raw = new Uint8Array(sub3.buffer, sub3.byteOffset, sub3.length * bpe);
    const comp = await deflateBytes(raw);
    const h = await sha256Name(comp);
    if (!blobs.has(h)) {
      blobs.set(h, comp);
      bytes += comp.byteLength;
    }
    chunkHashes[`${kk}.${jj}.${ii}`] = h;
  }
  return { desc: { shape, chunks, chunkGrid: grid, dtype, bytes, chunkHashes }, blobs };
}
var LocalBlobStore = class {
  blobs = /* @__PURE__ */ new Map();
  installed = false;
  onStore;
  constructor(opts = {}) {
    this.onStore = opts.onStore;
  }
  add(blobs) {
    for (const [h, b] of blobs) {
      if (!this.blobs.has(h)) {
        this.blobs.set(h, b);
        this.onStore?.(h, b);
      }
    }
    this.install();
  }
  has(hash) {
    return this.blobs.has(hash);
  }
  get(hash) {
    return this.blobs.get(hash);
  }
  size() {
    return this.blobs.size;
  }
  install() {
    if (this.installed) return;
    this.installed = true;
    const prev = getBlobFetch();
    setBlobFetch((url) => {
      const h = url.slice(url.lastIndexOf("/") + 1);
      const b = this.blobs.get(h);
      return b ? Promise.resolve(new Response(b, { status: 200 })) : prev(url);
    });
  }
};
var seq = 0;
var nextLocalId = (kind) => `local-${kind}-${++seq}-${Date.now().toString(36)}`;
function percentileWindowLevel(data, lo = 1e-3, hi = 0.999) {
  const [a, b] = histogramPercentiles(data, lo, hi);
  let mn = Infinity, mx = -Infinity;
  const n = data.length, step = Math.max(1, Math.floor(n / 5e5));
  for (let i = 0; i < n; i += step) {
    const v = data[i];
    if (v < mn) mn = v;
    if (v > mx) mx = v;
  }
  return { window: Math.max(1e-6, b - a), level: (a + b) / 2, range: [mn, mx] };
}
async function volumeNodes(vol, opts = {}) {
  const { desc, blobs } = await volumeToZarr(vol.data, vol.dims, vol.dtype);
  const imageId = nextLocalId("image"), displayId = nextLocalId("display");
  const wl = percentileWindowLevel(vol.data);
  const name = opts.name ?? vol.name ?? "Volume";
  const image = {
    type: "image",
    id: imageId,
    name,
    frame: "RAS",
    dims: vol.dims,
    comps: 1,
    ijkToRAS: vol.ijkToRAS,
    zarr: desc,
    labelmap: !!opts.labelmap,
    refs: { display: [displayId] },
    source: { mrmlClass: opts.labelmap ? "vtkMRMLLabelMapVolumeNode" : "vtkMRMLScalarVolumeNode" },
    origin: { local: true, dtype: vol.dtype, ...vol.meta ?? {} }
  };
  const display = opts.labelmap ? { type: "labelMapDisplay", id: displayId, name: `${name} display`, frame: "RAS", visible: true, interpolate: false, refs: {}, source: { mrmlClass: "vtkMRMLLabelMapVolumeDisplayNode" }, origin: { local: true } } : {
    type: "scalarVolumeDisplay",
    id: displayId,
    name: `${name} display`,
    frame: "RAS",
    visible: true,
    window: wl.window,
    level: wl.level,
    autoWindowLevel: true,
    interpolate: true,
    applyThreshold: false,
    threshold: [wl.range[0], wl.range[1]],
    color: [1, 1, 1, 1],
    refs: {},
    source: { mrmlClass: "vtkMRMLScalarVolumeDisplayNode" },
    origin: { local: true }
  };
  return { nodes: [display, image], blobs, imageId, displayId };
}
async function loadVolumeIntoScene(live, store, vol, opts = {}) {
  const built = await volumeNodes(vol, opts);
  store.add(built.blobs);
  for (const n of built.nodes) live.write({ op: "put", id: n.id, node: n });
  const layer = opts.layer ?? (opts.labelmap ? "label" : "background");
  const composites = [...live.nodes.values()].filter((n) => n.type === "sliceComposite");
  if (composites.length === 0) {
    for (const ln of ["Red", "Yellow", "Green"]) {
      const id = `local-sliceComposite-${ln}`;
      live.write({ op: "put", id, node: { type: "sliceComposite", id, name: `${ln} composite`, layoutName: ln, refs: { [layer]: [built.imageId] }, foregroundOpacity: 0, labelOpacity: 1, compositing: 0, linkedControl: false, hotLinkedControl: false, source: { mrmlClass: "vtkMRMLSliceCompositeNode" }, origin: { local: true } } });
    }
  } else {
    for (const c of composites) live.write({ op: "patch", id: c.id, path: `#/refs/${layer}`, value: [built.imageId] });
  }
  return { imageId: built.imageId, displayId: built.displayId, nodes: built.nodes };
}

// ../../../var/folders/19/4p5m1b9j5k9f7qybvc64fbb454krph/T/tmp.kybDx5XIfL/logic/readers/nifti.ts
var DT = {
  2: { ctor: Uint8Array, bytes: 1, zarr: "|u1" },
  4: { ctor: Int16Array, bytes: 2, zarr: "<i2" },
  8: { ctor: Int32Array, bytes: 4, zarr: "<i4" },
  16: { ctor: Float32Array, bytes: 4, zarr: "<f4" },
  64: { ctor: Float64Array, bytes: 8, zarr: "<f8" },
  256: { ctor: Int8Array, bytes: 1, zarr: "|i1" },
  512: { ctor: Uint16Array, bytes: 2, zarr: "<u2" },
  768: { ctor: Uint32Array, bytes: 4, zarr: "<u4" }
};
function isGzip(bytes) {
  return bytes.length > 2 && bytes[0] === 31 && bytes[1] === 139;
}
async function gunzip(bytes) {
  const ds = new DecompressionStream("gzip");
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(ds)).arrayBuffer());
}
function isNifti(bytes) {
  if (bytes.length < 348) return false;
  const m1 = String.fromCharCode(bytes[344], bytes[345], bytes[346]);
  const m2 = String.fromCharCode(bytes[4], bytes[5], bytes[6]);
  return m1 === "n+1" || m1 === "ni1" || m2 === "n+2" || m2 === "ni2";
}
function quaternToMat(b, c, d, qfac, dx, dy, dz) {
  let a = 1 - (b * b + c * c + d * d);
  if (a < 1e-7) {
    const l = Math.hypot(b, c, d);
    b /= l;
    c /= l;
    d /= l;
    a = 0;
  } else a = Math.sqrt(a);
  const R = [
    a * a + b * b - c * c - d * d,
    2 * b * c - 2 * a * d,
    2 * b * d + 2 * a * c,
    2 * b * c + 2 * a * d,
    a * a + c * c - b * b - d * d,
    2 * c * d - 2 * a * b,
    2 * b * d - 2 * a * c,
    2 * c * d + 2 * a * b,
    a * a + d * d - c * c - b * b
  ];
  const s = [dx, dy, dz * (qfac < 0 ? -1 : 1)];
  return R.map((v, i) => v * s[i % 3]);
}
async function parseNifti(input, name) {
  const bytes = isGzip(input) ? await gunzip(input) : input;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 348) throw new Error("not a NIfTI file (too short)");
  const sizeof = dv.getInt32(0, true);
  const isN2 = String.fromCharCode(bytes[4], bytes[5], bytes[6]).startsWith("n") && (sizeof === 540 || dv.getInt32(0, false) === 540);
  let little = true;
  let dims, datatype, pixdim, voxOffset, qformCode, sformCode;
  let quat, qoff, srow, sclSlope, sclInter;
  if (!isN2) {
    little = sizeof === 348;
    if (!little && dv.getInt32(0, false) !== 348) throw new Error("bad NIfTI-1 sizeof_hdr");
    const i16 = (o) => dv.getInt16(o, little), f32 = (o) => dv.getFloat32(o, little);
    dims = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => i16(40 + i * 2));
    datatype = i16(70);
    pixdim = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => f32(76 + i * 4));
    voxOffset = f32(108);
    sclSlope = f32(112);
    sclInter = f32(116);
    qformCode = i16(252);
    sformCode = i16(254);
    quat = [f32(256), f32(260), f32(264)];
    qoff = [f32(268), f32(272), f32(276)];
    srow = Array.from({ length: 12 }, (_, i) => f32(280 + i * 4));
  } else {
    little = dv.getInt32(0, true) === 540;
    const i64 = (o) => Number(dv.getBigInt64(o, little)), f64 = (o) => dv.getFloat64(o, little), i32 = (o) => dv.getInt32(o, little);
    datatype = dv.getInt16(12, little);
    dims = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => i64(16 + i * 8));
    pixdim = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => f64(104 + i * 8));
    voxOffset = i64(168);
    sclSlope = f64(176);
    sclInter = f64(184);
    qformCode = i32(344);
    sformCode = i32(348);
    quat = [f64(352), f64(360), f64(368)];
    qoff = [f64(376), f64(384), f64(392)];
    srow = Array.from({ length: 12 }, (_, i) => f64(400 + i * 8));
  }
  const nd = dims[0];
  if (nd < 3 && nd !== 2) throw new Error(`unsupported NIfTI ndim ${nd}`);
  const nx = dims[1], ny = dims[2], nz = nd >= 3 ? dims[3] : 1;
  const nt = nd >= 4 ? Math.max(1, dims[4]) : 1;
  if (nt !== 1) throw new Error(`4D NIfTI (${nt} volumes) not supported yet \u2014 load one volume at a time`);
  const dt = DT[datatype];
  if (!dt) throw new Error(`unsupported NIfTI datatype ${datatype}`);
  const n = nx * ny * nz;
  let data;
  const off = Math.round(voxOffset);
  if (little || dt.bytes === 1) {
    const buf = bytes.buffer.slice(bytes.byteOffset + off, bytes.byteOffset + off + n * dt.bytes);
    data = new dt.ctor(buf);
  } else {
    const out = new dt.ctor(new ArrayBuffer(n * dt.bytes));
    const src = new DataView(bytes.buffer, bytes.byteOffset + off, n * dt.bytes);
    for (let i = 0; i < n; i++) {
      const o = i * dt.bytes;
      out[i] = dt.bytes === 2 ? datatype === 512 ? src.getUint16(o, false) : src.getInt16(o, false) : dt.bytes === 4 ? datatype === 16 ? src.getFloat32(o, false) : datatype === 768 ? src.getUint32(o, false) : src.getInt32(o, false) : src.getFloat64(o, false);
    }
    data = out;
  }
  const meta = { datatype, qformCode, sformCode, sclSlope, sclInter };
  let M;
  if (sformCode > 0) M = [...srow.slice(0, 4), ...srow.slice(4, 8), ...srow.slice(8, 12), 0, 0, 0, 1];
  else if (qformCode > 0) {
    const R = quaternToMat(quat[0], quat[1], quat[2], pixdim[0] === 0 ? 1 : pixdim[0], pixdim[1], pixdim[2], pixdim[3]);
    M = [R[0], R[1], R[2], qoff[0], R[3], R[4], R[5], qoff[1], R[6], R[7], R[8], qoff[2], 0, 0, 0, 1];
  } else M = [pixdim[1] || 1, 0, 0, 0, 0, pixdim[2] || 1, 0, 0, 0, 0, pixdim[3] || 1, 0, 0, 0, 0, 1];
  return { dims: [nx, ny, nz], ijkToRAS: M, data, dtype: dt.zarr, name, meta };
}

// ../../../var/folders/19/4p5m1b9j5k9f7qybvc64fbb454krph/T/tmp.kybDx5XIfL/render/nrrd.ts
var TYPE_BYTES = {
  "signed char": 1,
  "int8": 1,
  "int8_t": 1,
  "uchar": 1,
  "unsigned char": 1,
  "uint8": 1,
  "uint8_t": 1,
  "short": 2,
  "short int": 2,
  "signed short": 2,
  "signed short int": 2,
  "int16": 2,
  "int16_t": 2,
  "ushort": 2,
  "unsigned short": 2,
  "unsigned short int": 2,
  "uint16": 2,
  "uint16_t": 2,
  "int": 4,
  "signed int": 4,
  "int32": 4,
  "int32_t": 4,
  "uint": 4,
  "unsigned int": 4,
  "uint32": 4,
  "uint32_t": 4,
  "float": 4,
  "double": 8
};
async function parseNrrd(buf) {
  let end = -1;
  for (let i = 0; i + 1 < buf.length; i++) {
    if (buf[i] === 10 && buf[i + 1] === 10) {
      end = i + 2;
      break;
    }
  }
  if (end < 0) throw new Error("NRRD: no header terminator");
  const header = new TextDecoder("latin1").decode(buf.subarray(0, end));
  const lines = header.split("\n");
  if (!lines[0].startsWith("NRRD")) throw new Error("NRRD: bad magic");
  const f = {};
  for (const ln of lines.slice(1)) {
    if (!ln || ln.startsWith("#")) continue;
    const m = ln.match(/^([^:]+):[=]?\s*(.*)$/);
    if (m) f[m[1].trim().toLowerCase()] = m[2].trim();
  }
  const type = (f["type"] ?? "").toLowerCase();
  const bpp = TYPE_BYTES[type];
  if (!bpp) throw new Error(`NRRD: unsupported type "${type}"`);
  const sizes = (f["sizes"] ?? "").split(/\s+/).map(Number);
  if (sizes.length !== 3) throw new Error(`NRRD: need dimension 3, got sizes [${sizes}]`);
  const [nx, ny, nz] = sizes;
  const nvox = nx * ny * nz;
  const encoding = (f["encoding"] ?? "raw").toLowerCase();
  const little = (f["endian"] ?? "little").toLowerCase() !== "big";
  let raw = buf.subarray(end);
  if (encoding === "gzip" || encoding === "gz") {
    raw = new Uint8Array(await new Response(new Response(raw).body.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
  } else if (encoding !== "raw") {
    throw new Error(`NRRD: unsupported encoding "${encoding}" (raw/gzip only)`);
  }
  if (raw.length < nvox * bpp) throw new Error(`NRRD: short data (${raw.length} < ${nvox * bpp})`);
  const out = new Float32Array(nvox);
  const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  let lo = Infinity, hi = -Infinity;
  const read = type.includes("uchar") || type.includes("uint8") || type === "unsigned char" ? (i) => raw[i] : type.includes("char") || type === "int8" ? (i) => raw[i] << 24 >> 24 : type.includes("ushort") || type.includes("uint16") || type === "unsigned short" || type === "unsigned short int" ? (i) => dv.getUint16(i, little) : type.includes("short") ? (i) => dv.getInt16(i, little) : type.includes("uint") ? (i) => dv.getUint32(i, little) : type === "float" ? (i) => dv.getFloat32(i, little) : type === "double" ? (i) => dv.getFloat64(i, little) : (i) => dv.getInt32(i, little);
  for (let i = 0; i < nvox; i++) {
    const v = read(i * bpp);
    out[i] = v;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  const dir = parseVectors(f["space directions"]);
  const org = parseVectors(f["space origin"] ?? "(0,0,0)")[0] ?? [0, 0, 0];
  const space = (f["space"] ?? "left-posterior-superior").toLowerCase();
  const toRAS = space.startsWith("right") ? [1, 1, 1] : [-1, -1, 1];
  const c = dir.length === 3 ? dir : [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  const ijkToRAS = [
    toRAS[0] * c[0][0],
    toRAS[0] * c[1][0],
    toRAS[0] * c[2][0],
    toRAS[0] * org[0],
    toRAS[1] * c[0][1],
    toRAS[1] * c[1][1],
    toRAS[1] * c[2][1],
    toRAS[1] * org[1],
    toRAS[2] * c[0][2],
    toRAS[2] * c[1][2],
    toRAS[2] * c[2][2],
    toRAS[2] * org[2],
    0,
    0,
    0,
    1
  ];
  return { data: out, dims: [nx, ny, nz], ijkToRAS, range: [lo, hi] };
}
function parseVectors(s) {
  if (!s) return [];
  const out = [];
  const re = /\(([^)]*)\)/g;
  let m;
  while (m = re.exec(s)) out.push(m[1].split(",").map(Number));
  return out;
}

// ../../../var/folders/19/4p5m1b9j5k9f7qybvc64fbb454krph/T/tmp.kybDx5XIfL/logic/readers/registry.ts
function sniff(bytes, fileName = "") {
  const lower = fileName.toLowerCase();
  if (bytes.length >= 4 && String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]) === "NRRD") return "nrrd";
  if (bytes.length >= 132 && String.fromCharCode(bytes[128], bytes[129], bytes[130], bytes[131]) === "DICM") return "dicom";
  if (isNifti(bytes)) return "nifti";
  if (isGzip(bytes)) return lower.endsWith(".nii.gz") ? "nifti" : lower.endsWith(".nrrd.gz") ? "nrrd" : "unknown";
  if (lower.endsWith(".nii")) return "nifti";
  if (lower.endsWith(".nrrd") || lower.endsWith(".nhdr")) return "nrrd";
  if (lower.endsWith(".dcm")) return "dicom";
  return "unknown";
}
async function readVolume(bytes, fileName = "") {
  const fmt = sniff(bytes, fileName);
  if (fmt === "nifti") return parseNifti(bytes, fileName.replace(/\.nii(\.gz)?$/i, ""));
  if (fmt === "nrrd") {
    const raw = isGzip(bytes) && !fileName.toLowerCase().endsWith(".nrrd") ? await gunzip(bytes) : bytes;
    const n = await parseNrrd(raw);
    return { dims: n.dims, ijkToRAS: n.ijkToRAS, data: n.data, dtype: zarrDtype(n.data), name: fileName.replace(/\.nrrd$/i, "") };
  }
  throw new Error(fmt === "dicom" ? "DICOM: load the series through the DICOM browser" : `unrecognised volume format: ${fileName || "(bytes)"}`);
}
function zarrDtype(a) {
  if (a instanceof Int16Array) return "<i2";
  if (a instanceof Uint16Array) return "<u2";
  if (a instanceof Uint8Array) return "|u1";
  if (a instanceof Int8Array) return "|i1";
  if (a instanceof Int32Array) return "<i4";
  if (a instanceof Uint32Array) return "<u4";
  if (a instanceof Float32Array) return "<f4";
  if (a instanceof Float64Array) return "<f8";
  return "<f4";
}

// ../../../var/folders/19/4p5m1b9j5k9f7qybvc64fbb454krph/T/tmp.kybDx5XIfL/render/demos/tcia-public-volume-viewer.ts
var bucket = "https://s3.us-west-2.amazonaws.com/tcia-public/";
var relatedStudies = /* @__PURE__ */ new Map([
  ["data/bcbm-radiogenomics-da-rad/BCBM-RadioGenomics-0-0/", "BCBM-RadioGenomics-0-0"],
  ["data/brats-africa-da-rad1/Glioma/BraTS-SSA-00002-000/", "BraTS-SSA-00002-000"]
]);
var manifestBase = "https://kirbyju.github.io/tcia-nifti-viewer-pilot/studies/";
var el = (id) => document.getElementById(id);
var status = (message) => {
  el("volume-status").textContent = message;
};
async function getStudy() {
  const key = new URLSearchParams(location.search).get("file");
  if (!key || !isPublicKey(key) || previewType(key) !== "volume") {
    throw new Error("Select a public NIfTI, NRRD, MHD, or MHA file to view.");
  }
  const url = bucket + key.split("/").map(encodeURIComponent).join("/");
  const single = { studyId: "", image: { name: key.split("/").at(-1), url }, masks: [] };
  const folder = key.slice(0, key.lastIndexOf("/") + 1);
  const id = relatedStudies.get(folder);
  if (!id) return single;
  try {
    const response = await fetch(manifestBase + id + ".json");
    if (!response.ok) throw new Error("Study manifest unavailable.");
    const study = await response.json();
    if (study.studyId === id && study.masks.reduce((count, mask) => count + (mask.segments?.length ?? 1), 0) <= 255 && [study.image, ...study.masks].some((file) => new URL(file.url).href === url)) return study;
  } catch (error) {
    console.warn("Study manifest could not be resolved. Opening the selected volume on its own.", error);
  }
  return single;
}
async function getVolume(file) {
  const url = new URL(file.url);
  if (url.origin !== "https://s3.us-west-2.amazonaws.com" || !url.pathname.startsWith("/tcia-public/data/")) {
    throw new Error("Unsupported file location: " + file.name);
  }
  const response = await fetch(url);
  if (!response.ok) throw new Error(file.name + " returned HTTP " + response.status);
  if (/\.mhd$/i.test(file.name)) {
    return readDetachedMetaImage(await response.text(), url);
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (/\.mha$/i.test(file.name)) return readInlineMetaImage(bytes);
  return readVolume(bytes, file.name);
}
async function main() {
  if (!navigator.gpu) throw new Error("This preview requires a browser with WebGPU enabled.");
  const study = await getStudy();
  const gpu = await initDevice();
  const host = el("views");
  const views = mountLiveViews(gpu, host, { connect: false, httpBase: location.href, wsUrl: "" });
  const store = new LocalBlobStore();
  const resize = () => views.setCells(fourUpCells(host.getBoundingClientRect()));
  new ResizeObserver(resize).observe(host);
  resize();
  status("Loading " + study.image.name + "\u2026");
  const image = await getVolume(study.image);
  const { imageId } = await loadVolumeIntoScene(views.live, store, image, { name: study.image.name });
  const corners = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => applyRowMajor(
    image.ijkToRAS,
    image.dims.map((n, axis2) => i & 1 << axis2 ? n - 1 : 0)
  ));
  const bounds = (fn) => [0, 1, 2].map((axis2) => fn(...corners.map((corner) => corner[axis2])));
  views.fitVolume(bounds(Math.min), bounds(Math.max), image.ijkToRAS);
  const { window, level } = percentileWindowLevel(image.data);
  const low = level - window / 2, high = level + window / 2;
  const start = low + (high - low) * 0.32;
  const top = low + (high - low) * 0.85;
  const showVolume = el("show-volume"), opacity = el("opacity");
  const opacityCurve = () => [
    { value: low, opacity: 0 },
    { value: start, opacity: 0 },
    { value: top, opacity: Number(opacity.value) / 100 },
    { value: high, opacity: Number(opacity.value) / 100 }
  ];
  views.live.write({ op: "put", id: "volume-transfer", node: {
    id: "volume-transfer",
    type: "transferFunction",
    scalarOpacity: opacityCurve(),
    colorStops: [{ value: low, rgba: [0.12, 0.12, 0.14] }, { value: high, rgba: [0.95, 0.95, 0.95] }]
  } });
  views.live.write({ op: "put", id: "volume-render", node: {
    id: "volume-render",
    type: "volumeRenderingDisplay",
    visible: showVolume.checked,
    refs: { volume: [imageId], property: ["volume-transfer"] }
  } });
  showVolume.addEventListener("change", () => {
    views.live.write({ op: "patch", id: "volume-render", path: "#/visible", value: showVolume.checked });
    opacity.disabled = !showVolume.checked;
  });
  opacity.addEventListener("input", () => {
    el("opacity-value").textContent = opacity.value + "%";
    views.live.write({ op: "patch", id: "volume-transfer", path: "#/scalarOpacity", value: opacityCurve() });
  });
  el("render-controls").disabled = false;
  if (!study.masks.length) {
    status("Volume loaded. Scroll to change slices.");
    return;
  }
  const labels = new Uint8Array(image.data.length);
  const segments = [];
  for (const [index, maskFile] of study.masks.entries()) {
    status("Loading mask " + (index + 1) + " of " + study.masks.length + "\u2026");
    const mask = await getVolume(maskFile);
    if (!mask.dims.every((n, i) => n === image.dims[i]) || !mask.ijkToRAS.every((n, i) => Math.abs(n - image.ijkToRAS[i]) < 1e-4)) {
      throw new Error("Mask grid differs from the MRI: " + maskFile.label);
    }
    const codes = /* @__PURE__ */ new Map();
    for (const segment of maskFile.segments ?? [maskFile]) {
      const labelValue = segments.length + 1;
      codes.set(segment.value ?? 1, labelValue);
      segments.push({ labelValue, name: segment.label, color: segment.color, visible: true });
    }
    let count = 0;
    for (let i = 0; i < mask.data.length; i++) {
      const value = mask.data[i];
      if (value === 0) continue;
      const label = codes.get(value);
      if (label === void 0 || labels[i]) throw new Error("Unexpected or overlapping label: " + maskFile.label);
      labels[i] = label;
      count++;
    }
    if (!count) throw new Error("Empty mask: " + maskFile.label);
  }
  const { desc, blobs } = await volumeToZarr(labels, image.dims, "|u1");
  store.add(blobs);
  views.live.write({ op: "put", id: "study-masks", node: {
    type: "segmentation",
    id: "study-masks",
    name: "Study masks",
    frame: "RAS",
    dims: image.dims,
    ijkToRAS: image.ijkToRAS,
    zarr: desc,
    refs: { source: [imageId] },
    segments,
    visible: true,
    opacity: 0.75
  } });
  const controls = el("mask-controls");
  for (const segment of segments) {
    const label = document.createElement("label"), toggle = document.createElement("input");
    toggle.type = "checkbox";
    toggle.checked = true;
    toggle.style.accentColor = "rgb(" + segment.color.map((c) => Math.round(c * 255)).join(",") + ")";
    toggle.addEventListener("change", () => {
      segment.visible = toggle.checked;
      views.live.write({ op: "patch", id: "study-masks", path: "#/segments", value: segments.map((s) => ({ ...s })) });
    });
    label.append(toggle, segment.name);
    controls.append(label);
  }
  controls.hidden = false;
  controls.disabled = false;
  status("Volume and " + segments.length + " segmentation labels loaded.");
}
void main().catch((error) => status(error instanceof Error ? error.message : String(error)));
