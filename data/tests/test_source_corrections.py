"""Tests for exact reviewed raw-source correction matching."""

import unittest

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


class SourceCorrectionsTest(unittest.TestCase):
    def test_committed_ledger_contains_the_two_reviewed_pbf_values(self):
        corrections = load_source_corrections(DEFAULT_SOURCE_CORRECTIONS_PATH)['corrections']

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
                ('way/165389713', 17, 'addr:street', 'Trg Od Brašna', 'Trg od Brašna'),
            ],
        )

    def test_matching_source_id_version_and_raw_value_changes_the_tag(self):
        entry = correction_entry()
        tracker = SourceCorrectionTracker({'corrections': [entry]})
        tags = {'surface': 'asfaltww'}

        tracker.apply_to_tags('way/1', 1, tags, where='roads')
        report = tracker.finalize()

        self.assertEqual('asphalt', tags['surface'])
        self.assertEqual([{'entry': entry, 'where': 'roads'}], report['applied'])
        self.assertEqual([], report['blockers'])

    def test_different_source_id_does_not_apply_the_correction(self):
        entry = correction_entry()
        tracker = SourceCorrectionTracker({'corrections': [entry]})
        tags = {'surface': 'asfaltww'}

        tracker.apply_to_tags('way/2', 1, tags, where='roads')
        report = tracker.finalize()

        self.assertEqual('asfaltww', tags['surface'])
        self.assertEqual('source-object-missing', report['blockers'][0]['reason'])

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

                self.assertEqual(raw_value, tags['surface'])
                self.assertEqual('stale-source-correction', report['blockers'][0]['code'])
                self.assertEqual(reason, report['blockers'][0]['reason'])
                self.assertEqual(entry, report['blockers'][0]['entry'])

    def test_second_location_with_changed_raw_value_blocks_partial_application(self):
        entry = correction_entry()
        tracker = SourceCorrectionTracker({'corrections': [entry]})
        road_tags = {'surface': 'asfaltww'}
        entity_tags = {'surface': 'asphaltic'}

        tracker.apply_to_tags('way/1', 1, road_tags, where='roads')
        tracker.apply_to_tags('way/1', 1, entity_tags, where='entities')
        report = tracker.finalize()

        self.assertEqual('asphalt', road_tags['surface'])
        self.assertEqual('asphaltic', entity_tags['surface'])
        self.assertEqual('raw-value-changed', report['blockers'][0]['reason'])
        self.assertEqual(entry, report['blockers'][0]['entry'])

    def test_missing_source_object_is_a_stale_correction_blocker(self):
        entry = correction_entry()
        tracker = SourceCorrectionTracker({'corrections': [entry]})

        report = tracker.finalize()

        self.assertEqual([{
            'code': 'stale-source-correction',
            'entry': entry,
            'reason': 'source-object-missing',
        }], report['blockers'])