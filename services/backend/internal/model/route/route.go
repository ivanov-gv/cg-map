// Package route defines shared transit route data.
package route

import "github.com/ivanov-gv/cg-map/services/backend/internal/model/geo"

// Variant is one published route path for a transit line.
type Variant struct {
	Line     string
	EntityID string
	Path     []geo.Position
}
