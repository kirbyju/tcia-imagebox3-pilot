import { isPublicKey, previewType } from "./tcia-public-file-types.js";
import { readDetachedMetaImage, readInlineMetaImage } from "./tcia-public-metaimage.js";
import { initDevice } from "../device.ts";
import { mountLiveViews } from "../moduleserver/live-views.ts";
import { fourUpCells } from "./app-shell.ts";
import { LocalBlobStore, loadVolumeIntoScene, percentileWindowLevel, volumeToZarr } from "../../logic/ingest.ts";
import { readVolume } from "../../logic/readers/registry.ts";
import { applyRowMajor } from "../mat4.ts";

type FileLocation = { name: string; url: string };
type Segment = { label: string; color: [number, number, number]; value?: number };
type Mask = FileLocation & Segment & { segments?: Segment[] };
type Study = { studyId: string; image: FileLocation; masks: Mask[] };

const bucket = "https://s3.us-west-2.amazonaws.com/tcia-public/";
const relatedStudies = new Map([
  ["data/bcbm-radiogenomics-da-rad/BCBM-RadioGenomics-0-0/", "BCBM-RadioGenomics-0-0"],
  ["data/brats-africa-da-rad1/Glioma/BraTS-SSA-00002-000/", "BraTS-SSA-00002-000"],
]);
const manifestBase = "https://kirbyju.github.io/tcia-nifti-viewer-pilot/studies/";
const el = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const status = (message: string) => { el("volume-status").textContent = message; };

async function getStudy(): Promise<Study> {
  const key = new URLSearchParams(location.search).get("file");
  if (!key || !isPublicKey(key) || previewType(key) !== "volume") {
    throw new Error("Select a public NIfTI, NRRD, MHD, or MHA file to view.");
  }
  const url = bucket + key.split("/").map(encodeURIComponent).join("/");
  const single = { studyId: "", image: { name: key.split("/").at(-1)!, url }, masks: [] };
  const folder = key.slice(0, key.lastIndexOf("/") + 1);
  const id = relatedStudies.get(folder);
  if (!id) return single;
  // Reuse the published study manifest only for the exact source or mask file.
  try {
    const response = await fetch(manifestBase + id + ".json");
    if (!response.ok) throw new Error("Study manifest unavailable.");
    const study = await response.json() as Study;
    if (study.studyId === id && study.masks.reduce((count, mask) => count + (mask.segments?.length ?? 1), 0) <= 255 &&
        [study.image, ...study.masks].some(file => new URL(file.url).href === url)) return study;
  } catch (error) {
    console.warn("Study manifest could not be resolved. Opening the selected volume on its own.", error);
  }
  return single;
}

async function getVolume(file: FileLocation) {
  const url = new URL(file.url);
  if (url.origin !== "https://s3.us-west-2.amazonaws.com" ||
      !url.pathname.startsWith("/tcia-public/data/")) {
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

  status("Loading " + study.image.name + "…");
  const image = await getVolume(study.image);
  const { imageId } = await loadVolumeIntoScene(views.live, store, image, { name: study.image.name });
  const corners = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => applyRowMajor(
    image.ijkToRAS, image.dims.map((n, axis) => (i & (1 << axis)) ? n - 1 : 0) as [number, number, number],
  ));
  const bounds = (fn: (...values: number[]) => number) =>
    [0, 1, 2].map((axis) => fn(...corners.map((corner) => corner[axis]))) as [number, number, number];
  views.fitVolume(bounds(Math.min), bounds(Math.max), image.ijkToRAS);

  const { window, level } = percentileWindowLevel(image.data);
  const low = level - window / 2, high = level + window / 2;
  const start = low + (high - low) * 0.32;
  const top = low + (high - low) * 0.85;
  const showVolume = el<HTMLInputElement>("show-volume"), opacity = el<HTMLInputElement>("opacity");
  const opacityCurve = () => [
    { value: low, opacity: 0 }, { value: start, opacity: 0 },
    { value: top, opacity: Number(opacity.value) / 100 },
    { value: high, opacity: Number(opacity.value) / 100 },
  ];
  views.live.write({ op: "put", id: "volume-transfer", node: {
    id: "volume-transfer", type: "transferFunction", scalarOpacity: opacityCurve(),
    colorStops: [{ value: low, rgba: [0.12, 0.12, 0.14] }, { value: high, rgba: [0.95, 0.95, 0.95] }],
  } });
  views.live.write({ op: "put", id: "volume-render", node: {
    id: "volume-render", type: "volumeRenderingDisplay", visible: showVolume.checked,
    refs: { volume: [imageId], property: ["volume-transfer"] },
  } });
  showVolume.addEventListener("change", () => {
    views.live.write({ op: "patch", id: "volume-render", path: "#/visible", value: showVolume.checked });
    opacity.disabled = !showVolume.checked;
  });
  opacity.addEventListener("input", () => {
    el("opacity-value").textContent = opacity.value + "%";
    views.live.write({ op: "patch", id: "volume-transfer", path: "#/scalarOpacity", value: opacityCurve() });
  });
  el<HTMLFieldSetElement>("render-controls").disabled = false;

  if (!study.masks.length) {
    status("Volume loaded. Scroll to change slices.");
    return;
  }

  const labels = new Uint8Array(image.data.length);
  const segments: { labelValue: number; name: string; color: Segment["color"]; visible: boolean }[] = [];
  for (const [index, maskFile] of study.masks.entries()) {
    status("Loading mask " + (index + 1) + " of " + study.masks.length + "…");
    const mask = await getVolume(maskFile);
    if (!mask.dims.every((n, i) => n === image.dims[i]) ||
        !mask.ijkToRAS.every((n, i) => Math.abs(n - image.ijkToRAS[i]) < 0.0001)) {
      throw new Error("Mask grid differs from the MRI: " + maskFile.label);
    }
    const codes = new Map<number, number>();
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
      if (label === undefined || labels[i]) throw new Error("Unexpected or overlapping label: " + maskFile.label);
      labels[i] = label;
      count++;
    }
    if (!count) throw new Error("Empty mask: " + maskFile.label);
  }

  const { desc, blobs } = await volumeToZarr(labels, image.dims, "|u1");
  store.add(blobs);
  views.live.write({ op: "put", id: "study-masks", node: {
    type: "segmentation", id: "study-masks", name: "Study masks", frame: "RAS", dims: image.dims,
    ijkToRAS: image.ijkToRAS, zarr: desc, refs: { source: [imageId] }, segments, visible: true, opacity: 0.75,
  } });
  const controls = el<HTMLFieldSetElement>("mask-controls");
  for (const segment of segments) {
    const label = document.createElement("label"), toggle = document.createElement("input");
    toggle.type = "checkbox";
    toggle.checked = true;
    toggle.style.accentColor = "rgb(" + segment.color.map(c => Math.round(c * 255)).join(",") + ")";
    toggle.addEventListener("change", () => {
      segment.visible = toggle.checked;
      views.live.write({ op: "patch", id: "study-masks", path: "#/segments", value: segments.map(s => ({ ...s })) });
    });
    label.append(toggle, segment.name);
    controls.append(label);
  }
  controls.hidden = false;
  controls.disabled = false;
  status("Volume and " + segments.length + " segmentation labels loaded.");
}

void main().catch((error) => status(error instanceof Error ? error.message : String(error)));
