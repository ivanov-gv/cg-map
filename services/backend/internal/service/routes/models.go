package routes

import "encoding/json"

// routeFile describes the embedded routes.json document.
type routeFile struct {
	Variants []encodedVariant `json:"variants"`
}

// encodedVariant describes one route as it appears in routes.json.
type encodedVariant struct {
	Line     string          `json:"line"`
	EntityID string          `json:"entityId"`
	Path     json.RawMessage `json:"path"`
}
