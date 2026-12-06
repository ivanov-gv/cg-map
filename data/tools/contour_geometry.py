"""Share contour predicates without importing terrain-generation dependencies."""


def enclosing_contour(rings, longitude, latitude):
    """Return the highest stored contour covering a point, or None when none encloses it."""
    from shapely.geometry import Point

    point = Point(longitude, latitude)
    levels = [level for level, region in rings if region.covers(point)]
    return max(levels, default=None)


def _orientation(first, second, third):
    return (second[0] - first[0]) * (third[1] - first[1]) - (
        second[1] - first[1]
    ) * (third[0] - first[0])


def _on_segment(first, second, point):
    return (
        min(first[0], second[0]) <= point[0] <= max(first[0], second[0])
        and min(first[1], second[1]) <= point[1] <= max(first[1], second[1])
    )


def _collinear_overlap(first, second, third, fourth):
    points = [first, second, third, fourth]
    if any(_orientation(first, second, point) != 0 for point in points[2:]):
        return False
    return any(_on_segment(first, second, point) for point in points[2:]) or any(
        _on_segment(third, fourth, point) for point in points[:2]
    )


def segments_cross(first, second, third, fourth):
    """Return whether two line segments cross or share a positive-length overlap."""
    turns = [
        _orientation(first, second, third),
        _orientation(first, second, fourth),
        _orientation(third, fourth, first),
        _orientation(third, fourth, second),
    ]
    if turns[0] * turns[1] < 0 and turns[2] * turns[3] < 0:
        return True
    return all(turn == 0 for turn in turns) and _collinear_overlap(
        first, second, third, fourth
    )


def contour_crossing_pairs(segments):
    """Find pairs of different-height contours that cross, using a uniform grid index."""
    if not segments:
        return []
    coordinates = [segment['path'] for segment in segments]
    all_points = [point for path in coordinates for point in path]
    span_x = max(point[0] for point in all_points) - min(point[0] for point in all_points)
    span_y = max(point[1] for point in all_points) - min(point[1] for point in all_points)
    bucket_size = max(span_x, span_y, 1e-9) / 128
    origin_x = min(point[0] for point in all_points)
    origin_y = min(point[1] for point in all_points)

    def bucket_ids(path):
        ranges = []
        for axis in (0, 1):
            origin = origin_x if axis == 0 else origin_y
            low = int((min(point[axis] for point in path) - origin) / bucket_size)
            high = int((max(point[axis] for point in path) - origin) / bucket_size)
            ranges.append(range(low, high + 1))
        return [(x, y) for x in ranges[0] for y in ranges[1]]

    buckets = {}
    for index, segment in enumerate(segments):
        for bucket in bucket_ids(segment['path']):
            buckets.setdefault(bucket, []).append(index)

    crossings = []
    compared = set()
    for indices in buckets.values():
        for position, first_index in enumerate(indices):
            for second_index in indices[position + 1:]:
                pair = (min(first_index, second_index), max(first_index, second_index))
                if pair in compared:
                    continue
                compared.add(pair)
                first_segment = segments[first_index]
                second_segment = segments[second_index]
                if first_segment['level'] == second_segment['level']:
                    continue
                if segments_cross(*first_segment['path'], *second_segment['path']):
                    crossings.append((first_segment, second_segment))
    return crossings