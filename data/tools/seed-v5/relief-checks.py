"""Within-file relief checks for the one-time version-5 relief seed.

The checks read the seeded contours and summits, reuse the relief builder's contour geometry,
and report summits whose stated OSM elevation is below the highest closed contour covering
them. No source value is changed: an inconsistency is a finding for review, not a correction.
"""

import argparse
import json
import sys
from pathlib import Path

TOOLS_PATH = Path(__file__).resolve().parents[1]
if str(TOOLS_PATH) not in sys.path:
    sys.path.insert(0, str(TOOLS_PATH))

from relief.derivations import _contour_rings, _enclosing_contour
from relief.terrain import contour_crossing_pairs


def require(condition, message):
    """Fail before a report is written when a seeded feature cannot be checked."""
    if not condition:
        raise ValueError(message)


def contour_features(collection):
    """Return the contour features of one seeded relief collection."""
    features = [
        feature for feature in collection['features']
        if feature['properties'].get('kind') == 'contour'
    ]
    for feature in features:
        path = feature['geometry']['coordinates']
        require(
            feature['geometry']['type'] == 'LineString' and len(path) >= 2,
            f'{feature["properties"]["entityId"]}: expected a LineString contour'
        )
        require(
            isinstance(feature['properties']['elevation'], int),
            f'{feature["properties"]["entityId"]}: contour has no integer elevation'
        )
    return features


def summit_features(collection):
    """Return the summit features that state an OSM elevation."""
    summits = []
    for feature in collection['features']:
        properties = feature['properties']
        if properties.get('kind') != 'summit' or properties.get('ele') is None:
            continue
        coordinates = feature['geometry']['coordinates']
        require(
            feature['geometry']['type'] == 'Point' and len(coordinates) == 2,
            f'{properties["entityId"]}: expected a Point summit'
        )
        require(
            isinstance(properties['ele'], (int, float)) and not isinstance(properties['ele'], bool),
            f'{properties["entityId"]}: summit has no numeric ele'
        )
        summits.append(feature)
    return summits


def contour_segments(features):
    """Return one indexed segment per contour edge for the crossing check."""
    segments = []
    for feature in features:
        properties = feature['properties']
        path = feature['geometry']['coordinates']
        for start, end in zip(path[:-1], path[1:]):
            segments.append({
                'entityId': properties['entityId'],
                'level': properties['elevation'],
                'path': [start, end],
            })
    return segments


def height_violations(summits, rings):
    """Name every summit whose stated height is below a contour that encloses it."""
    violations = []
    for summit in summits:
        properties = summit['properties']
        longitude, latitude = summit['geometry']['coordinates']
        enclosing = _enclosing_contour(rings, longitude, latitude)
        if enclosing is None or enclosing <= properties['ele']:
            continue
        violations.append({
            'entityId': properties['entityId'],
            'name': properties.get('name', properties['entityId']),
            'ele': properties['ele'],
            'enclosingContourElevation': enclosing,
        })
    violations.sort(key=lambda item: item['entityId'])
    return violations


def crossing_findings(features):
    """Name each pair of different-height contours whose published lines cross."""
    crossings = []
    for first, second in contour_crossing_pairs(contour_segments(features)):
        crossings.append({
            'first': first['entityId'],
            'firstElevation': first['level'],
            'second': second['entityId'],
            'secondElevation': second['level'],
        })
    crossings.sort(key=lambda item: (item['first'], item['second']))
    return crossings


def check_relief(collection):
    """Return the within-file findings for one version-5 relief collection."""
    contours = contour_features(collection)
    summits = summit_features(collection)
    violations = height_violations(summits, _contour_rings(contours))
    return {
        'violations': violations,
        'crossings': crossing_findings(contours),
        'checkedContours': len(contours),
        'checkedSummitsWithEle': len(summits),
        'reference': 'closed contour rings from the seeded relief file',
    }


def main():
    """Read one seed job from a file or stdin and write its findings."""
    parser = argparse.ArgumentParser(description='Check version-5 relief seed findings')
    parser.add_argument('--input', help='JSON file holding the seeded collection; stdin when omitted')
    parser.add_argument('--output', help='JSON file for the findings; stdout when omitted')
    arguments = parser.parse_args()

    if arguments.input:
        with open(arguments.input, encoding='utf8') as input_file:
            job = json.load(input_file)
    else:
        job = json.load(sys.stdin)
    findings = check_relief(job['collection'])
    serialized = json.dumps(findings, ensure_ascii=False, separators=(',', ':'))
    if arguments.output:
        with open(arguments.output, 'w', encoding='utf8') as output_file:
            output_file.write(serialized)
    else:
        sys.stdout.write(serialized)
    print(
        f'Checked {findings["checkedContours"]} contours and '
        f'{findings["checkedSummitsWithEle"]} summits: '
        f'{len(findings["violations"])} height violations, '
        f'{len(findings["crossings"])} contour crossings',
        file=sys.stderr,
    )


if __name__ == '__main__':
    main()
