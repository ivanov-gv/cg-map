// Package street defines shared street geometry and driving directions.
package street

import "github.com/ivanov-gv/cg-map/services/backend/internal/model/geo"

// Street is one street geometry and the driving directions allowed along it.
type Street struct {
	Path       []geo.Position
	IsForward  bool
	IsBackward bool
}
