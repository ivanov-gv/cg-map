"""Compute reproducible coordinates for settlement-area representative points."""
import json
import sys

from shapely.geometry import Point, shape

COORDINATE_DECIMAL_PLACES = 6


def representative_positions(geometries):
    """Return one interior representative-point coordinate for each valid polygon geometry."""
    positions = []
    for geometry in geometries:
        polygon = shape(geometry)
        if polygon.is_empty or not polygon.is_valid:
            raise ValueError('Settlement area geometry must be a non-empty valid polygon.')
        point = polygon.representative_point()
        rounded_position = [
            round(point.x, COORDINATE_DECIMAL_PLACES),
            round(point.y, COORDINATE_DECIMAL_PLACES),
        ]
        if polygon.contains(Point(*rounded_position)):
            positions.append(rounded_position)
        else:
            positions.append([point.x, point.y])
    return positions


def main():
    """Read GeoJSON geometries from stdin and write their interior positions to stdout."""
    geometries = json.load(sys.stdin)
    json.dump(representative_positions(geometries), sys.stdout)


if __name__ == '__main__':
    main()