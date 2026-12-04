#!/usr/bin/env python3
"""CLI for staging a full 13-file canonical candidate."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from data.tools.build_transit_routes import DEFAULT_PBF
from data.tools.osm_extract.canonical_import import (
    DEFAULT_GREEN_RESOLUTIONS,
    _read_green_resolutions,
)
from data.tools.osm_extract.canonical_stage import (
    PINNED_PBF_SHA256,
    run_stage,
)
from data.tools.osm_extract.source_corrections import (
    DEFAULT_SOURCE_CORRECTIONS_PATH,
)

DEFAULT_RESTRICTION_IDS_PATH = REPO_ROOT / 'data/sources/turn-restrictions.json'


def parse_args():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output-directory', required=True)
    parser.add_argument('--pbf-path', default=str(DEFAULT_PBF))
    parser.add_argument('--expected-sha256', default=PINNED_PBF_SHA256)
    parser.add_argument('--contracts-directory')
    parser.add_argument('--reviewed-sources-directory')
    parser.add_argument('--staged-surface-directory')
    parser.add_argument('--staged-entity-directory')
    parser.add_argument('--staged-remaining-directory')
    parser.add_argument('--staged-roads-directory')
    parser.add_argument(
        '--green-resolutions',
        default=str(DEFAULT_GREEN_RESOLUTIONS),
    )
    parser.add_argument('--explicit-address-bindings')
    parser.add_argument('--prior-roads-document')
    parser.add_argument('--prior-transit-document')
    parser.add_argument(
        '--reviewed-restriction-ids-file',
        default=str(DEFAULT_RESTRICTION_IDS_PATH),
    )
    parser.add_argument('--detail-bbox', help='west,south,east,north')
    parser.add_argument('--all-details', action='store_true')
    parser.add_argument(
        '--source-corrections-file',
        default=str(DEFAULT_SOURCE_CORRECTIONS_PATH),
    )
    return parser.parse_args()


def load_json_file(path):
    if path is None:
        return None
    return json.loads(Path(path).read_text(encoding='utf-8'))


def load_reviewed_restriction_ids(path):
    if path is None:
        return None
    payload = load_json_file(path)
    if isinstance(payload, list):
        restriction_ids = payload
    elif isinstance(payload, dict):
        restriction_ids = payload.get('reviewedRestrictionIds')
        inventory = payload.get('inventory')
        if restriction_ids is None and isinstance(inventory, dict):
            restriction_ids = inventory.get('reviewedRestrictionIds')
        restriction_records = payload.get('restrictions')
        if restriction_ids is None and isinstance(restriction_records, list):
            restriction_ids = [
                record.get('entityId') if isinstance(record, dict) else None
                for record in restriction_records
            ]
    else:
        restriction_ids = None
    if not isinstance(restriction_ids, list) or not restriction_ids:
        raise ValueError(
            'Reviewed restriction inventory must contain a nonempty list of relation IDs'
        )
    return restriction_ids


def main():
    args = parse_args()
    try:
        reviewed_restriction_ids = load_reviewed_restriction_ids(
            args.reviewed_restriction_ids_file
        )
        detail_bbox = None
        if args.detail_bbox:
            detail_bbox = [float(part) for part in args.detail_bbox.split(',')]
        green_exclusions, owner_fact_transfers = _read_green_resolutions(
            args.green_resolutions
        )
        written, report = run_stage(
            output_directory=args.output_directory,
            pbf_path=args.pbf_path,
            expected_sha256=args.expected_sha256,
            contracts_directory=args.contracts_directory,
            reviewed_sources_directory=args.reviewed_sources_directory,
            staged_surface_directory=args.staged_surface_directory,
            staged_entity_directory=args.staged_entity_directory,
            staged_remaining_directory=args.staged_remaining_directory,
            staged_roads_directory=args.staged_roads_directory,
            green_exclusions=green_exclusions,
            owner_fact_transfers=owner_fact_transfers,
            explicit_address_bindings_path=args.explicit_address_bindings,
            prior_roads_document=args.prior_roads_document,
            prior_transit_document=args.prior_transit_document,
            reviewed_restriction_ids=reviewed_restriction_ids,
            detail_bbox=tuple(detail_bbox) if detail_bbox else None,
            all_details=args.all_details,
            source_corrections_path=args.source_corrections_file,
        )
    except (OSError, ValueError) as error:
        report = getattr(error, 'report', None)
        if not isinstance(report, dict):
            report = {}
        else:
            report = dict(report)
        report['error'] = str(error)
        print(json.dumps(report, ensure_ascii=False), file=sys.stderr)
        raise SystemExit(1) from error
    print(json.dumps({
        'written': written,
        'isComplete': report.get('isComplete'),
        'blockers': report.get('blockers', []),
    }, ensure_ascii=False))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
