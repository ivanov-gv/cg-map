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

from data.tools.osm_extract.canonical_stage import CanonicalStageError, run_stage


def parse_args():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output-directory', required=True)
    parser.add_argument('--pbf-path', required=True)
    parser.add_argument('--expected-sha256', required=True)
    parser.add_argument('--contracts-directory')
    parser.add_argument('--reviewed-sources-directory')
    parser.add_argument('--staged-surface-directory')
    parser.add_argument('--staged-entity-directory')
    parser.add_argument('--staged-remaining-directory')
    parser.add_argument('--staged-roads-directory')
    parser.add_argument('--green-exclusions')
    parser.add_argument('--owner-fact-transfers')
    parser.add_argument('--explicit-address-bindings')
    parser.add_argument('--approved-street-mappings')
    parser.add_argument('--reviewed-restriction-ids-file')
    parser.add_argument('--detail-bbox', help='west,south,east,north')
    parser.add_argument('--all-details', action='store_true')
    return parser.parse_args()


def load_json_file(path):
    if path is None:
        return None
    return json.loads(Path(path).read_text(encoding='utf-8'))


def main():
    args = parse_args()
    reviewed_restriction_ids = []
    if args.reviewed_restriction_ids_file:
        payload = load_json_file(args.reviewed_restriction_ids_file)
        if isinstance(payload, dict):
            payload = payload.get('reviewedRestrictionIds') or payload.get('inventory', {}).get('reviewedRestrictionIds', [])
        reviewed_restriction_ids = list(payload)
    detail_bbox = None
    if args.detail_bbox:
        detail_bbox = [float(part) for part in args.detail_bbox.split(',')]
    green_exclusions = load_json_file(args.green_exclusions)
    owner_fact_transfers = load_json_file(args.owner_fact_transfers)
    try:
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
            approved_street_mappings_path=args.approved_street_mappings,
            reviewed_restriction_ids=reviewed_restriction_ids,
            detail_bbox=tuple(detail_bbox) if detail_bbox else None,
            all_details=args.all_details,
        )
    except CanonicalStageError as error:
        report = error.report or {}
        report['error'] = str(error)
        print(json.dumps(report, ensure_ascii=False), file=sys.stderr)
        raise SystemExit(1) from error
    print(json.dumps({'written': written, 'isComplete': report.get('isComplete')}, ensure_ascii=False))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
