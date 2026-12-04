"""Reviewed raw-source correction tests."""

import json
import tempfile
import unittest
from pathlib import Path

from data.tools.osm_extract.address_bindings import apply_address_bindings
from data.tools.osm_extract.source_corrections import (
    DEFAULT_SOURCE_CORRECTIONS_PATH,
    SourceCorrectionTracker,
    load_source_corrections,
)


def correction_entry(
    entity_id='way/1',
    version=1,
    tag='surface',
    raw_value='asfaltww',
    reviewed_value='asphalt',
):
    return {
        'sourceEntityId': entity_id,
        'sourceVersion': version,
        'tag': tag,
        'rawValue': raw_value,
        'reviewedValue': reviewed_value,
        'reason': 'Owner-approved source correction for issue #696',
        'decidedBy': 'repository owner',
        'decidedOn': '2026-12-04',
        'issue': '#696',
    }


def address_feature(entity_id, coordinates, city='Kotor'):
    return {
        'type': 'Feature',
        'geometry': {'type': 'Point', 'coordinates': coordinates},
        'properties': {
            'kind': 'address',
            'entityId': entity_id,
            'entityVersion': 1,
            'sourceMemberships': [{
                'sourceEntityId': entity_id,
                'sourceEntityVersion': 1,
            }],
            'addr:city': city,
        },
    }


def settlement_feature():
    return {
        'type': 'Feature',
        'geometry': {
            'type': 'Polygon',
            'coordinates': [[
                [0, 0], [10, 0], [10, 10], [0, 10], [0, 0],
            ]],
        },
        'properties': {
            'kind': 'settlement',
            'entityId': 'node/100',
            'entityVersion': 1,
            'sourceMemberships': [{
                'sourceEntityId': 'node/100',
                'sourceEntityVersion': 1,
            }],
            'name': 'Kotor',
            'place': 'town',
        },
    }


class SourceCorrectionsTest(unittest.TestCase):
    def test_committed_ledger_contains_the_two_reviewed_pbf_values(self):
        loaded = load_source_corrections(DEFAULT_SOURCE_CORRECTIONS_PATH)

        corrections = loaded['corrections']
        self.assertEqual(
            [
                (
                    correction['sourceEntityId'],
                    correction['sourceVersion'],
                    correction['tag'],
                    correction['rawValue'],
                    correction['reviewedValue'],
                )
                for correction in corrections
            ],
            [
                ('way/1390521487', 2, 'surface', 'asfaltww', 'asphalt'),
                (
                    'way/165389713', 17, 'addr:street',
                    'Trg Od Brašna', 'Trg od Brašna',
                ),
            ],
        )
        self.assertTrue(all(
            correction['decidedOn'] == '2026-12-04'
            and correction['issue'] == '#696'
            for correction in corrections
        ))

    def test_matching_correction_changes_raw_tag_and_records_provenance(self):
        entry = correction_entry()
        tracker = SourceCorrectionTracker({'corrections': [entry]})
        tags = {'surface': 'asfaltww'}
        entity_tags = {'surface': 'asfaltww'}

        tracker.apply_to_tags('way/1', 1, tags, where='roads')
        tracker.apply_to_tags('way/1', 1, entity_tags, where='entities')
        report = tracker.finalize()

        self.assertEqual(tags['surface'], 'asphalt')
        self.assertEqual(entity_tags['surface'], 'asphalt')
        self.assertEqual(
            report['applied'],
            [
                {'entry': entry, 'where': 'roads'},
                {'entry': entry, 'where': 'entities'},
            ],
        )
        self.assertEqual(report['blockers'], [])

    def test_second_import_location_with_changed_value_blocks_partial_application(self):
        entry = correction_entry()
        tracker = SourceCorrectionTracker({'corrections': [entry]})
        road_tags = {'surface': 'asfaltww'}
        entity_tags = {'surface': 'asphaltic'}

        tracker.apply_to_tags('way/1', 1, road_tags, where='roads')
        tracker.apply_to_tags('way/1', 1, entity_tags, where='entities')
        report = tracker.finalize()

        self.assertEqual(road_tags['surface'], 'asphalt')
        self.assertEqual(entity_tags['surface'], 'asphaltic')
        self.assertEqual(report['blockers'][0]['reason'], 'raw-value-changed')
        self.assertEqual(report['blockers'][0]['entry'], entry)

    def test_version_or_raw_value_mismatch_is_a_stale_correction_blocker(self):
        entry = correction_entry()
        mismatches = (
            (2, 'asfaltww', 'source-version-changed'),
            (1, 'asphaltic', 'raw-value-changed'),
        )
        for version, raw_value, reason in mismatches:
            with self.subTest(version=version, raw_value=raw_value):
                tracker = SourceCorrectionTracker({'corrections': [entry]})
                tags = {'surface': raw_value}

                tracker.apply_to_tags('way/1', version, tags, where='roads')
                report = tracker.finalize()

                self.assertEqual(tags['surface'], raw_value)
                self.assertEqual(
                    report['blockers'][0]['code'],
                    'stale-source-correction',
                )
                self.assertEqual(report['blockers'][0]['entry'], entry)
                self.assertEqual(report['blockers'][0]['reason'], reason)

    def test_missing_source_object_is_a_stale_correction_blocker(self):
        entry = correction_entry()
        tracker = SourceCorrectionTracker({'corrections': [entry]})

        report = tracker.finalize()

        self.assertEqual(report['blockers'], [{
            'code': 'stale-source-correction',
            'entry': entry,
            'reason': 'source-object-missing',
        }])

    def test_malformed_correction_file_has_a_clear_validation_error(self):
        with tempfile.TemporaryDirectory() as temporary_directory:
            path = Path(temporary_directory) / 'source-corrections.json'
            path.write_text('{"version":1,"corrections":[{}]}', encoding='utf-8')

            with self.assertRaisesRegex(ValueError, 'source correction'):
                load_source_corrections(path)

    def test_duplicate_source_and_tag_corrections_are_rejected(self):
        entry = correction_entry()
        with tempfile.TemporaryDirectory() as temporary_directory:
            path = Path(temporary_directory) / 'source-corrections.json'
            path.write_text(
                json.dumps({'version': 1, 'corrections': [entry, entry]}),
                encoding='utf-8',
            )

            with self.assertRaisesRegex(ValueError, 'unique source ID and tag'):
                load_source_corrections(path)

    def test_identical_raw_and_reviewed_values_are_rejected(self):
        entry = correction_entry(reviewed_value='asfaltww')
        with tempfile.TemporaryDirectory() as temporary_directory:
            path = Path(temporary_directory) / 'source-corrections.json'
            path.write_text(
                json.dumps({'version': 1, 'corrections': [entry]}),
                encoding='utf-8',
            )

            with self.assertRaisesRegex(ValueError, 'values must differ'):
                load_source_corrections(path)

    def test_corrected_entity_spelling_resolves_address_only_street_tie(self):
        entry = correction_entry(
            entity_id='way/165389713',
            version=17,
            tag='addr:street',
            raw_value='Trg Od Brašna',
            reviewed_value='Trg od Brašna',
        )
        tracker = SourceCorrectionTracker({'corrections': [entry]})
        corrected_tags = {'addr:street': 'Trg Od Brašna'}
        tracker.apply_to_tags(
            'way/165389713', 17, corrected_tags, where='entities'
        )
        correction_report = tracker.finalize()

        entity_ids = ('way/165389713', 'node/29052086')
        address_names = {
            'way/165389713': corrected_tags['addr:street'],
            'node/29052086': 'Trg od Brašna',
        }
        candidate_documents = {
            'buildings.geojson': {
                'type': 'FeatureCollection',
                'features': [
                    address_feature(entity_id, [index + 2, 2])
                    for index, entity_id in enumerate(entity_ids)
                ],
            },
            'places.geojson': {'type': 'FeatureCollection', 'features': []},
            'settlements.geojson': {
                'type': 'FeatureCollection',
                'features': [settlement_feature()],
            },
        }
        entity_report = {
            'unresolvedAddressStreetNames': [
                {'entityId': entity_id, 'streetName': address_names[entity_id]}
                for entity_id in entity_ids
            ],
        }
        reviewed_sources = {'settlements.geojson': candidate_documents['settlements.geojson']}
        road_collection = {'type': 'FeatureCollection', 'features': []}

        binding_report = apply_address_bindings(
            candidate_documents,
            road_collection,
            reviewed_sources,
            entity_report=entity_report,
        )

        self.assertEqual(correction_report['blockers'], [])
        self.assertEqual(len(road_collection['features']), 1)
        street = road_collection['features'][0]['properties']
        self.assertEqual(street['name'], 'Trg od Brašna')
        self.assertEqual(binding_report['summary']['addressOnlyStreetsCreated'], 1)
        self.assertEqual(binding_report['conflicts'], [])


if __name__ == '__main__':
    unittest.main()