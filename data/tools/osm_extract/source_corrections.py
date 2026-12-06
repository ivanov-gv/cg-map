"""Apply reviewed, version-specific corrections to raw PBF tags."""

from __future__ import annotations

from datetime import date
import hashlib
import json
from pathlib import Path
import re


REPOSITORY_ROOT = Path(__file__).resolve().parents[3]
DEFAULT_SOURCE_CORRECTIONS_PATH = (
    REPOSITORY_ROOT / 'data/sources/source-corrections.json'
)
CORRECTION_FIELDS = frozenset({
    'sourceEntityId', 'sourceVersion', 'tag', 'rawValue', 'reviewedValue',
    'reason', 'decidedBy', 'decidedOn', 'issue',
})
SOURCE_ID_PATTERN = re.compile(r'^(?:node|way|relation)/[1-9][0-9]*$')


class SourceCorrectionError(ValueError):
    """A stale raw source correction that must block candidate staging."""

    def __init__(self, report):
        super().__init__('stale-source-correction: reviewed source correction is stale')
        self.source_corrections_report = report


def load_source_corrections(path):
    """Load and validate the explicit versioned correction ledger."""
    correction_path = Path(path)
    try:
        contents = correction_path.read_bytes()
    except OSError as error:
        raise ValueError(
            f'source correction file cannot be read: {correction_path}: {error}'
        ) from error

    try:
        document = json.loads(contents)
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise ValueError(
            f'source correction file is not valid UTF-8 JSON: {correction_path}'
        ) from error

    _validate_source_corrections(document, correction_path)
    return {
        'path': str(correction_path.resolve()),
        'sha256': hashlib.sha256(contents).hexdigest(),
        'corrections': document['corrections'],
    }


def _validate_source_corrections(document, path):
    """Require a version-1 ledger with unique, valid correction entries."""
    if not isinstance(document, dict) or set(document) != {
        'version', 'corrections',
    }:
        raise ValueError(
            f'source correction file must contain only version and corrections: {path}'
        )
    if type(document['version']) is not int or document['version'] != 1:
        raise ValueError(f'source correction file version must be 1: {path}')

    corrections = document['corrections']
    if not isinstance(corrections, list):
        raise ValueError(f'source correction corrections must be a list: {path}')

    correction_keys = set()
    for index, correction in enumerate(corrections):
        item_path = f'{path}:corrections[{index}]'
        if not isinstance(correction, dict) or set(correction) != CORRECTION_FIELDS:
            raise ValueError(
                f'source correction entry must contain all required fields only: {item_path}'
            )
        _validate_correction_entry(correction, item_path)
        key = (correction['sourceEntityId'], correction['tag'])
        if key in correction_keys:
            raise ValueError(
                f'source correction entries must have unique source ID and tag: {item_path}'
            )
        correction_keys.add(key)


def _validate_correction_entry(correction, path):
    """Require complete source identity, values, and decision provenance."""
    entity_id = correction['sourceEntityId']
    if not isinstance(entity_id, str) or not SOURCE_ID_PATTERN.fullmatch(entity_id):
        raise ValueError(f'source correction needs a typed OSM source ID: {path}')

    source_version = correction['sourceVersion']
    if type(source_version) is not int or source_version < 1:
        raise ValueError(f'source correction version must be a positive integer: {path}')

    for field in ('tag', 'rawValue', 'reviewedValue', 'reason', 'decidedBy', 'issue'):
        value = correction[field]
        if not isinstance(value, str) or not value.strip():
            raise ValueError(f'source correction {field} must be a nonempty string: {path}')
    if correction['rawValue'] == correction['reviewedValue']:
        raise ValueError(f'source correction values must differ: {path}')

    decided_on = correction['decidedOn']
    if not isinstance(decided_on, str):
        raise ValueError(f'source correction decidedOn must be an ISO date: {path}')
    try:
        date.fromisoformat(decided_on)
    except ValueError as error:
        raise ValueError(
            f'source correction decidedOn must be an ISO date: {path}'
        ) from error


class SourceCorrectionTracker:
    """Match corrections to exact source identity, version, and raw value."""

    def __init__(self, source_corrections):
        self.path = source_corrections.get('path')
        self.sha256 = source_corrections.get('sha256')
        self.corrections = tuple(source_corrections['corrections'])
        self._corrections_by_source = {}
        for correction in self.corrections:
            key = (correction['sourceEntityId'], correction['tag'])
            self._corrections_by_source[key] = correction
        self._applied = []
        self._applied_locations = set()
        self._blockers = []
        self._blocked_keys = set()

    def apply_to_tags(
        self, entity_id, entity_version, tags, *, where, eligible_tags=None
    ):
        """Replace a matching raw tag, otherwise retain a stale blocker."""
        applied_entries = []
        matching_corrections = [
            correction
            for (source_id, tag), correction in self._corrections_by_source.items()
            if source_id == entity_id
            and (eligible_tags is None or tag in eligible_tags)
        ]
        for correction in matching_corrections:
            correction_key = (
                correction['sourceEntityId'], correction['tag']
            )
            applied_location = (*correction_key, where)
            if (
                correction_key in self._blocked_keys
                or applied_location in self._applied_locations
            ):
                continue
            if entity_version != correction['sourceVersion']:
                self._record_blocker(correction, 'source-version-changed')
                continue

            if tags.get(correction['tag']) != correction['rawValue']:
                self._record_blocker(correction, 'raw-value-changed')
                continue

            tags[correction['tag']] = correction['reviewedValue']
            applied_entry = {'entry': correction, 'where': where}
            self._applied.append(applied_entry)
            self._applied_locations.add(applied_location)
            applied_entries.append(applied_entry)
        return applied_entries

    def _record_blocker(self, correction, reason):
        """Record one stale correction blocker only once."""
        correction_key = (
            correction['sourceEntityId'], correction['tag']
        )
        if correction_key in self._blocked_keys:
            return
        self._blocked_keys.add(correction_key)
        self._blockers.append({
            'code': 'stale-source-correction',
            'entry': correction,
            'reason': reason,
        })

    def finalize(self):
        """Report ledger entries that were not matched by any raw collector."""
        applied_keys = {
            (item['entry']['sourceEntityId'], item['entry']['tag'])
            for item in self._applied
        }
        for correction in self.corrections:
            key = (correction['sourceEntityId'], correction['tag'])
            if key not in applied_keys and key not in self._blocked_keys:
                self._record_blocker(correction, 'source-object-missing')
        return self.report()

    def restore_applied_evidence(self, evidence):
        """Restore verified correction matches recorded by a reused producer."""
        if evidence is None:
            return
        if not isinstance(evidence, dict):
            raise ValueError('Staged source correction evidence must be an object')
        if evidence.get('sha256') != self.sha256:
            raise ValueError(
                'Staged source correction evidence has a different ledger hash'
            )
        applied = evidence.get('applied')
        if not isinstance(applied, list):
            raise ValueError(
                'Staged source correction evidence must contain applied entries'
            )
        for applied_entry in applied:
            self._restore_applied_entry(applied_entry)

    def _restore_applied_entry(self, applied_entry):
        """Validate one recorded correction match before counting it applied."""
        if not isinstance(applied_entry, dict):
            raise ValueError('Staged source correction entry must be an object')
        correction = applied_entry.get('entry')
        where = applied_entry.get('where')
        if (
            not isinstance(correction, dict)
            or not isinstance(where, str)
            or not where
        ):
            raise ValueError('Staged source correction entry is incomplete')
        correction_key = (
            correction.get('sourceEntityId'), correction.get('tag')
        )
        expected = self._corrections_by_source.get(correction_key)
        if expected != correction:
            raise ValueError(
                'Staged source correction entry is not in the current ledger'
            )
        applied_location = (*correction_key, where)
        if applied_location in self._applied_locations:
            return
        self._applied.append({'entry': correction, 'where': where})
        self._applied_locations.add(applied_location)

    def raise_if_stale(self):
        """Raise a structured error when a collected correction is stale."""
        if self._blockers:
            raise SourceCorrectionError(self.report())

    def report(self):
        """Return ledger provenance, corrections applied, and stale blockers."""
        return {
            'path': self.path,
            'sha256': self.sha256,
            'applied': list(self._applied),
            'blockers': list(self._blockers),
        }
