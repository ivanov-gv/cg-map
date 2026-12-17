// Package geo defines common WGS84 position data.
package geo

// Position is a WGS84 position in degrees.
type Position struct {
	Longitude float64 `json:"longitude"`
	Latitude  float64 `json:"latitude"`
}
