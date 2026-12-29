"""Derive small package verification records from a TCIA bundle and S3 listing."""

import argparse
import csv
import gzip
import hashlib
import json
from collections import defaultdict
from pathlib import Path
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


def build_catalog(bundle, mappings, objects):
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
                  AND d.access_level='open' AND d.controlled_access=0
                  AND d.hidden=0 AND ds.hidden=0
                """, (title, download_id),
            ).fetchall()
            if len(metadata) != 1:
                print(f"{prefix} skipped. No unique open package record.")
                continue
            details = metadata[0]
            rows = inventory.execute(
                """
                SELECT package_path, size_bytes
                FROM public_non_dicom_assets
                WHERE short_title=? AND dataset_type=? AND download_id=?
                  AND source_system='tcia_aspera' AND asset_granularity='file'
                ORDER BY package_path
                """, (title, details["dataset_type"], download_id),
            )
            package_root = item["existing_package_root"]
            expected = {}
            for path, size in rows:
                if not path or not path.startswith(package_root):
                    raise ValueError(f"Unexpected published package path for {prefix}: {path}")
                relative = path.removeprefix(package_root)
                previous = expected.setdefault(relative, size)
                if previous is not None and size is not None and previous != size:
                    raise ValueError(f"Conflicting bundle sizes for {prefix}{relative}")
                if previous is None and size is not None:
                    expected[relative] = size
            actual = objects[prefix]
            missing = expected.keys() - actual.keys()
            conflicts = [path for path, size in expected.items() if
                         path in actual and size is not None and actual[path] != size]
            if not expected or missing or conflicts:
                print(f"{prefix} skipped. {len(expected)} expected, {len(missing)} missing, {len(conflicts)} size conflicts.")
                continue
            paths = sorted(expected, key=lambda path: path.encode("utf-16-be"))
            encoded = json.dumps(paths, ensure_ascii=False, separators=(",", ":")).encode()
            packages[prefix] = {
                "shortTitle": title,
                "downloadId": download_id,
                "doi": details["doi"],
                "datasetUrl": details["dataset_url"],
                "licenseName": details["license_name"],
                "licenseUrl": details["license_url"],
                "fileCount": len(paths),
                "pathDigest": hashlib.sha256(encoded).hexdigest(),
                "knownSizes": [[path, expected[path]] for path in paths if expected[path] is not None],
                "s3OnlyPaths": sorted(actual.keys() - expected.keys()),
            }
            print(f"{prefix} verified. {len(paths)} package files.")
    return {
        "bundleFingerprint": manifest["release_fingerprint"],
        "bundleGeneratedAt": manifest["generated_at_utc"],
        "packages": packages,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bundle-dir", required=True, type=Path)
    parser.add_argument("--mapping", required=True, type=Path)
    parser.add_argument("--s3-inventory", required=True, type=Path)
    parser.add_argument("--output", default=Path("pathology-packages.json"), type=Path)
    args = parser.parse_args()
    mappings = collect_mappings(args.mapping)
    catalog = build_catalog(args.bundle_dir, mappings, collect_objects(args.s3_inventory, mappings))
    args.output.write_text(json.dumps(catalog, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
