package vehicles

import (
	"fmt"
	"strings"
	"unicode"

	"github.com/ivanov-gv/cg-map/services/backend/internal/model/geo"
	modelLive "github.com/ivanov-gv/cg-map/services/backend/internal/model/live"
	"github.com/ivanov-gv/cg-map/services/backend/internal/utils/region"
)

// Normalize converts raw upstream rows into vehicles, mirroring relay.mjs normalizeVehicles:
// routes are JS-trimmed and cut to 32 UTF-16 code units, rows with an empty or NUL-containing route
// or an invalid or out-of-region coordinate are skipped, and identical route+position rows are merged.
// An empty input returns an empty slice. A non-empty input with no valid rows returns an error.
func Normalize(rows []modelLive.UpstreamVehicle) ([]Vehicle, error) {
	// bound the feed to the contract size
	if len(rows) > MaxVehicleRows {
		return nil, fmt.Errorf("rows [count=%d]: %w", len(rows), ErrTooManyVehicles)
	}

	type routePosition struct {
		route               string
		longitude, latitude float64
	}
	seenPositions := make(map[routePosition]struct{}, len(rows))
	vehicles := make([]Vehicle, 0, len(rows))
	for _, row := range rows {
		route := truncateUTF16(strings.TrimFunc(row.Route, isJSWhitespace), maxRouteUTF16Units)
		position := geo.Position{Longitude: row.Longitude, Latitude: row.Latitude}
		// skip unusable rows
		if route == "" || strings.ContainsRune(route, '\x00') || !region.Contains(position) {
			continue
		}
		// merge provider duplicates
		routeAndPosition := routePosition{route: route, longitude: row.Longitude, latitude: row.Latitude}
		if _, isDuplicate := seenPositions[routeAndPosition]; isDuplicate {
			continue
		}
		seenPositions[routeAndPosition] = struct{}{}
		vehicles = append(vehicles, Vehicle{Route: route, Longitude: row.Longitude, Latitude: row.Latitude})
	}

	// a non-empty feed without one usable row is a provider failure, not "no vehicles"
	if len(rows) > 0 && len(vehicles) == 0 {
		return nil, fmt.Errorf("vehicles [rows=%d]: %w", len(rows), ErrNoValidVehicles)
	}
	return vehicles, nil
}

// isJSWhitespace matches the characters removed by JS String.prototype.trim:
// WhiteSpace (incl. U+FEFF and category Zs) and LineTerminator. Unlike unicode.IsSpace it keeps U+0085.
func isJSWhitespace(character rune) bool {
	switch character {
	case '\t', '\n', '\v', '\f', '\r', '\u00a0', '\ufeff', '\u2028', '\u2029':
		return true
	}
	return unicode.Is(unicode.Zs, character)
}

// truncateUTF16 keeps the longest prefix of at most limit UTF-16 code units, like JS slice(0, limit).
// Where JS would split a surrogate pair and keep a lone high surrogate, which valid UTF-8 cannot
// hold, the whole character is dropped instead. Invalid UTF-8 bytes count as one unit each
// (they are encoded as U+FFFD).
func truncateUTF16(text string, limit int) string {
	const maxBasicPlaneCharacter = 0xFFFF
	usedUnits := 0
	for byteIndex, character := range text {
		// characters above the Basic Multilingual Plane take a surrogate pair
		characterUnits := 1
		if character > maxBasicPlaneCharacter {
			characterUnits = 2
		}
		if usedUnits+characterUnits > limit {
			return text[:byteIndex]
		}
		usedUnits += characterUnits
	}
	return text
}
