# TCIA ImageBox3 pilot

[Open the standalone viewer](https://kirbyju.github.io/tcia-imagebox3-pilot/)

The pilot opens public TCIA pathology slides and radiology volumes directly from S3.
The CMB-BRCA SVS example opens by default, and each file has a shareable URL
and a direct S3 download link.

The viewer uses the GeoTIFF tile path from the
[ImageBox3 demo](https://episphere.github.io/imagebox3/), with the
WSITileSource revision pinned in [pilot.js](pilot.js) and OpenSeadragon
4.1.1. GitHub Pages serves the static files. The browser requests slide
ranges directly from S3.

## Browse the public inventory

Choose a dataset folder in the sidebar. Search matches filenames and folder
names across that S3 prefix. The list includes supported pathology and volume
formats. If the first listing page has no viewable files, the browser checks
nearby subfolders for previews. The current preview stays visible while browsing.

**Get package manifest** exports the complete published file package
where the bundle inventory can be reconciled with S3. Filters only affect the
sidebar. For example, the CMB-BRCA folder may contain more S3 slides than its
published package. Those slides can still be browsed individually.

The small [package verification catalog](pathology-packages.json) is generated
from the versioned TCIA query skill bundle and an anonymous AWS object listing.
It records package metadata and a digest of the published file paths. At export
time the browser obtains current S3 URLs and sizes, verifies the package
membership, and produces a TDR-compatible CSV. It does not export an incomplete
package. The separate [radiology catalog](radiology-packages.json) uses the
same check. Where the bundle lacks a complete file inventory, it uses the official
public package listing for the download ID in the bundle. Archive-level
manifests download the original ZIP. Faspex-generated checksum sidecars that
are absent on S3 are excluded only where explicitly listed in the
[radiology package mapping](references/radiology-packages.json).

For PROSTATEx, the CSV includes both files of every verified MHD/ZRAW pair
with their original relative paths. TDR's direct-URL downloads use per-file
output folders. To open an MHD locally, put the paired ZRAW beside it. TDR assigns separate output identities to distinct HTTPS objects with the same filename.

Refresh the catalog with the skill's `tcia_aws_public_inventory.py` object
inventory and the same bundle used to resolve the download IDs:

```sh
python3 scripts/build_pathology_packages.py \
  --bundle-dir /path/to/installed/bundle \
  --mapping /path/to/tcia-query-skill/references/aws_public_download_mapping.csv \
  --s3-inventory /path/to/aws-object-inventory.csv.gz
```

For the radiology catalog, replace `--mapping` with
`--radiology-map references/radiology-packages.json`, add
`--official-inventories /path/to/listings` and
`--verified-pairs /path/to/verified-metaimage-pairs.csv`, and set
`--output radiology-packages.json`. Supplemental listings are named
`<download-id>.csv` with `package_path,size_bytes` columns. The pairs CSV
uses `header_key,companion_key` columns for S3 keys verified against the header.

SVS files open in ImageBox3. Tiled and strip-based TIFF files use GeoTIFF.js
2.1.3, and Hamamatsu NDPI files use OpenSlide.js 1.0.0-beta.4. Both use
direct S3 range requests and the same OpenSeadragon controls. JPEG and BMP
use the same pan-and-zoom controls and load the selected image in one request.
NDPI uses a
service worker scoped to the pilot to enable cross-origin isolation on GitHub
Pages. The tab reloads once on the first NDPI visit to activate it.

- [UPENN-GBM NDPI example](https://kirbyju.github.io/tcia-imagebox3-pilot/?file=data%2Fupenn-gbm-da-path%2F7316UP-334.ndpi)
- [AML Cytomorphology LMU TIFF example](https://kirbyju.github.io/tcia-imagebox3-pilot/?v=strip-tiff&file=data%2Faml-cytomorphology_lmu-da-path%2FBAS%2FBAS_0001.tiff)
- [AML Cytomorphology MLL/Helmholtz TIFF example](https://kirbyju.github.io/tcia-imagebox3-pilot/?v=strip-tiff&file=data%2Faml-cytomorphology_mll_helmholtz-da-path%2FCBFB_MYH11%2FAQK%2Fimage_0.tif)
- [CODEX Imaging of HCC tiled BigTIFF example](https://kirbyju.github.io/tcia-imagebox3-pilot/?file=data%2Fcodex-imaging-of-hcc-da-path%2Fspleen%2Freg001_cyc002_ch002_CD56.tiff)

NIfTI (`.nii`, `.nii.gz`) and self-contained NRRD (`.nrrd`, `.nrrd.gz`)
volumes open in the embedded SlicerLive viewer, along with MHA volumes with
embedded voxel data. For detached MetaImage pairs,
select the `.mhd` header. The viewer reads the binary `.zraw` or `.raw` companion
named in the header from the same S3 folder. It uses WebGPU and can also
open in a separate tab. The BCBM-RadioGenomics and BraTS-Africa examples reuse
the published radiology pilot manifests when the exact source or mask is
selected, and the renderer verifies the grids before applying overlays.
Other selected volumes open individually. Standalone masks do not get an
inferred image overlay.

- [Pedi-Cranial-CT-Healthy MHA example](https://kirbyju.github.io/tcia-imagebox3-pilot/?file=data%2Fpedi-cranial-ct-healthy-da-rad%2F0-364do%2F00025_CT.mha)
- [CDD-CESM JPEG example](https://kirbyju.github.io/tcia-imagebox3-pilot/?file=data%2Fcdd-cesm-da-other%2FLow+energy+images+of+cdd-cesm-da-other%2FP100_L_DM_CC.jpg)
- [C-NMC BMP example](https://kirbyju.github.io/tcia-imagebox3-pilot/?file=data%2Fc-nmc-2019-da-path%2FC-NMC_test_final_phase_data%2F1.bmp)
- [PROSTATEx Ktrans MetaImage example](https://kirbyju.github.io/tcia-imagebox3-pilot/?file=data%2Fprostatex-da-other%2FPROSTATEx2-KtransTest%2FProstateX-0204%2FProstateX-0204-Ktrans.mhd)

The embedded viewer uses the same pinned SlicerLive source revision as the
separate TCIA radiology pilot. Run `bash scripts/build_radiology.sh` to
rebuild its browser bundle after editing `radiology/viewer.ts`.

## Default dataset

Cancer Moonshot Biobank. (2024). Cancer Moonshot Biobank – Invasive Breast
Carcinoma Cancer Collection (CMB-BRCA) (Version 6). The Cancer Imaging
Archive. [https://doi.org/10.7937/dx22-8j71](https://doi.org/10.7937/dx22-8j71)

The data were generated by the Cancer Moonshot Biobank program of the
National Cancer Institute. TCIA lists the SVS pathology data under
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
