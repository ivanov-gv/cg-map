package streetpaths

import "github.com/samber/lo"

const (
	pathSimplificationMetres  = 1    // Keep turns only when they move the line by at least one metre.
	duplicatePositionMetres   = 0.05 // Drop projection duplicates before simplifying the path.
	minimumPathPointCount     = 2    // A route stretch has a start and an end.
	minimumSimplifiablePoints = 3    // Simplification needs two endpoints and an interior point.
)

type pathSection struct {
	start int
	end   int
}

func simplifyPath(path []point) []point {
	uniquePath := removeDuplicatePositions(path)
	if len(uniquePath) < minimumSimplifiablePoints {
		return uniquePath
	}
	return simplifyPathPoints(uniquePath)
}

func removeDuplicatePositions(path []point) []point {
	if len(path) < minimumPathPointCount {
		return path
	}
	uniquePath := make([]point, 0, len(path))
	for _, current := range path {
		previous, hasPrevious := lo.Last(uniquePath)
		if hasPrevious && distanceMetres(previous, current) <= duplicatePositionMetres {
			continue
		}
		uniquePath = append(uniquePath, current)
	}
	return uniquePath
}

func simplifyPathPoints(path []point) []point {
	firstIndex := 0
	lastIndex := len(path) - 1
	keepIndexes := map[int]struct{}{firstIndex: {}, lastIndex: {}}
	sections := []pathSection{{start: firstIndex, end: lastIndex}}
	for len(sections) > 0 {
		current, _ := lo.Last(sections)
		sections = sections[:len(sections)-1]
		farthestIndex, farthestDistanceMetres := farthestPoint(path, current)
		if farthestDistanceMetres <= pathSimplificationMetres {
			continue
		}
		keepIndexes[farthestIndex] = struct{}{}
		sections = append(sections,
			pathSection{start: current.start, end: farthestIndex},
			pathSection{start: farthestIndex, end: current.end},
		)
	}
	return lo.FilterMap(path, func(position point, index int) (point, bool) {
		_, shouldKeep := keepIndexes[index]
		return position, shouldKeep
	})
}

func farthestPoint(path []point, section pathSection) (int, float64) {
	farthestIndex := -1
	farthestDistanceMetres := 0.0
	for index, position := range path {
		if index <= section.start || index >= section.end {
			continue
		}
		startPosition := path[section.start]
		endPosition := path[section.end]
		deviationMetres := distanceFromSegmentMetres(position, startPosition, endPosition)
		if deviationMetres > farthestDistanceMetres {
			farthestDistanceMetres = deviationMetres
			farthestIndex = index
		}
	}
	return farthestIndex, farthestDistanceMetres
}
