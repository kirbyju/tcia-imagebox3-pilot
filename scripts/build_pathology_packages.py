"""Derive small package verification records from a TCIA bundle and S3 listing."""

import argparse
import csv
import gzip
import hashlib
import json
from collections import defaultdict
from pathlib import Path, PurePosixPath
import sqlite3

# Additional reviewed mappings for pathology folders added after the skill's map.
ADDITIONAL_MAPPINGS = (
    ("data/codex-imaging-of-hcc-da-path/", "CODEX imaging of HCC", "42465", ""),
    ("data/upenn-gbm-da-path/", "UPENN-GBM", "42881", "data/"),
)


def collect_mappings(path):
    with path.open(newline="", encoding="utf-8") as stream:
        mappings = {row["s3_prefix"]: row for row in csv.DictReader(stream)}
    fields = ("s3_prefix", "short_title", "download_id", "existing_package_root")
    for row in ADDITIONAL_MAPPINGS:
        mappings.setdefault(row[0], dict(zip(fields, row)))
    return {prefix: value for prefix, value in mappings.items() if "-da-path/" in prefix}


def collect_objects(path, prefixes):
    by_prefix = defaultdict(dict)
    read = gzip.open if path.suffix == ".gz" else open
    with read(path, "rt", newline="", encoding="utf-8") as stream:
        for row in csv.DictReader(stream):
            if row.get("bucket") != "tcia-public" or row.get("region") != "us-west-2":
                continue
            key = row["key"]
            parts = key.split("/", 2)
            if len(parts) != 3:
                continue
            prefix = "/".join(parts[:2]) + "/"
            if prefix not in prefixes:
                continue
            relative = parts[2]
            size = int(row["size_bytes"])
            if size == 0 and (not relative or key.endswith("/")):
                continue
            if size < 0 or relative in by_prefix[prefix]:
                raise ValueError(f"Invalid or duplicate S3 inventory row: {key}")
            by_prefix[prefix][relative] = size
    return by_prefix


def read_only(directory, filename):
    return sqlite3.connect((directory / filename).resolve().as_uri() + "?mode=ro", uri=True)


def ordered_paths(paths):
    return sorted(paths, key=lambda path: path.encode("utf-16-be"))


def record_digest(items):
    encoded = json.dumps(items, ensure_ascii=False, separators=(",", ":")).encode()
    return hashlib.sha256(encoded).hexdigest()


def package_rows(inventory, details, item, official_dir):
    download_id = item["download_id"]
    if item.get("official_inventory"):
        listing = official_dir / (download_id + ".csv") if official_dir else None
        if not listing or not listing.is_file():
            return None, None
        with listing.open(newline="", encoding="utf-8") as stream:
            return [(row["package_path"], int(row["size_bytes"])) for row in csv.DictReader(stream)], "published_faspex"
    rows = inventory.execute(
        """
        SELECT package_path, size_bytes
        FROM public_non_dicom_assets
        WHERE short_title=? AND dataset_type=? AND download_id IN (?, ?)
          AND source_system IN ('tcia_aspera', 'tcia_wordpress')
          AND asset_granularity='file' AND COALESCE(package_path, '') <> ''
        ORDER BY package_path
        """, (item["short_title"], details["dataset_type"], download_id, json.dumps([download_id])),
    ).fetchall()
    return rows, "skill_bundle"


def reconcile_rows(rows, item, actual):
    package_root = item["existing_package_root"]
    omit_sidecar = item.get("omit_sidecar")
    folder_rewrites = item.get("folder_rewrites", {})
    basename_paths = defaultdict(list)
    if item.get("match_unique_basenames"):
        for path in actual:
            basename_paths[PurePosixPath(path).name].append(path)
    expected = {}
    source_paths = {}
    for path, size in rows:
        if path == omit_sidecar:
            continue
        if not path or not path.startswith(package_root):
            raise ValueError(f"Unexpected published package path: {path}")
        relative = path.removeprefix(package_root)
        first, slash, remainder = relative.partition("/")
        relative = folder_rewrites.get(first, first) + slash + remainder
        if basename_paths:
            candidates = basename_paths[PurePosixPath(relative).name]
            if len(candidates) == 1:
                relative = candidates[0]
        if source_paths.setdefault(relative, path) != path:
            raise ValueError(f"Multiple published files resolve to {relative}")
        previous = expected.setdefault(relative, size)
        if previous is not None and size is not None and previous != size:
            raise ValueError(f"Conflicting inventory sizes for {relative}")
        if previous is None and size is not None:
            expected[relative] = size
    return expected


def paired_paths(prefix, expected, verified_pairs):
    headers = {p for p in expected if p.lower().endswith(".mhd")}
    companions = {p for p in expected if p.lower().endswith((".raw", ".zraw"))}
    if not headers and not companions:
        return 0
    pairs = {header.removeprefix(prefix): payload.removeprefix(prefix)
             for header, payload in verified_pairs.items()
             if header.startswith(prefix) and header.removeprefix(prefix) in headers}
    if headers != pairs.keys() or companions != set(pairs.values()):
        return None
    # Deterministic filename order puts verified same-stem partners side by side.
    if any(PurePosixPath(h).with_suffix("") != PurePosixPath(p).with_suffix("")
           for h, p in pairs.items()):
        return None
    return len(pairs)


def build_catalog(bundle, mappings, objects, official_dir=None, verified_pairs=None, radiology=False):
    manifest = json.loads((bundle / "tcia_metadata_v2_bundle_manifest.json").read_text())
    packages = {}
    with read_only(bundle, "tcia_snapshot.sqlite") as snapshot, read_only(
        bundle, "public_non_dicom_metadata.sqlite"
    ) as inventory:
        snapshot.row_factory = sqlite3.Row
        for prefix, item in sorted(mappings.items()):
            title, download_id = item["short_title"], item["download_id"]
            metadata = snapshot.execute(
                """
                SELECT d.dataset_type, ds.doi, ds.link AS dataset_url,
                       d.license_label AS license_name, d.license_url
                FROM agent_current_downloads d
                JOIN agent_datasets ds
                  ON ds.source=d.parent_source AND ds.id=d.parent_id
                 AND ds.dataset_type=d.dataset_type
                WHERE d.short_title=? AND CAST(d.download_id AS TEXT)=?
                  AND (d.access_level='open' OR (? AND d.access_level='open_noncommercial'))
                  AND d.controlled_access=0
                  AND d.hidden=0 AND ds.hidden=0
                """, (title, download_id, radiology),
            ).fetchall()
            if len(metadata) != 1:
                print(f"{prefix} skipped. No unique open package record.")
                continue
            details = metadata[0]
            rows, source = package_rows(inventory, details, item, official_dir)
            if rows is None:
                print(f"{prefix} skipped. Official package listing unavailable.")
                continue
            actual = objects[prefix]
            try:
                expected = reconcile_rows(rows, item, actual)
            except ValueError as error:
                print(f"{prefix} skipped. {error}")
                continue
            missing = expected.keys() - actual.keys()
            conflicts = [path for path, size in expected.items() if
                         path in actual and size is not None and actual[path] != size]
            if not expected or missing or conflicts:
                print(f"{prefix} skipped. {len(expected)} expected, {len(missing)} missing, {len(conflicts)} size conflicts.")
                continue
            pair_count = paired_paths(prefix, expected, verified_pairs or {}) if radiology else 0
            if pair_count is None:
                print(f"{prefix} skipped. MetaImage companions did not reconcile.")
                continue
            paths = ordered_paths(expected)
            packages[prefix] = {
                "shortTitle": title,
                "downloadId": download_id,
                "doi": details["doi"],
                "datasetUrl": details["dataset_url"],
                "licenseName": details["license_name"],
                "licenseUrl": details["license_url"],
                "fileCount": len(paths),
                "pathDigest": record_digest(paths),
                "knownSizes": [[path, expected[path]] for path in paths if expected[path] is not None],
                "s3OnlyPaths": sorted(actual.keys() - expected.keys()),
            }
            if radiology:
                packages[prefix].pop("knownSizes")
                packages[prefix]["sizeDigest"] = record_digest([[path, actual[path]] for path in paths])
                packages[prefix]["inventorySource"] = source
                if pair_count:
                    packages[prefix]["metaImagePairCount"] = pair_count
            print(f"{prefix} verified. {len(paths)} package files, {pair_count} MetaImage pairs.")
    return {
        "bundleFingerprint": manifest["release_fingerprint"],
        "bundleGeneratedAt": manifest["generated_at_utc"],
        "packages": packages,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bundle-dir", required=True, type=Path)
    mapping = parser.add_mutually_exclusive_group(required=True)
    mapping.add_argument("--mapping", type=Path)
    mapping.add_argument("--radiology-map", type=Path)
    parser.add_argument("--official-inventories", type=Path)
    parser.add_argument("--verified-pairs", type=Path)
    parser.add_argument("--s3-inventory", required=True, type=Path)
    parser.add_argument("--output", default=Path("pathology-packages.json"), type=Path)
    args = parser.parse_args()
    radiology = args.radiology_map is not None
    mappings = json.loads(args.radiology_map.read_text()) if radiology else collect_mappings(args.mapping)
    pairs = {}
    if args.verified_pairs:
        with args.verified_pairs.open(newline="", encoding="utf-8") as stream:
            pairs = {row["header_key"]: row["companion_key"] for row in csv.DictReader(stream)}
    catalog = build_catalog(args.bundle_dir, mappings, collect_objects(args.s3_inventory, mappings),
                            args.official_inventories, pairs, radiology)
    args.output.write_text(json.dumps(catalog, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
