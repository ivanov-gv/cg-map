package main

import "encoding/json"

// packageManifest contains the installed map-data package version.
type packageManifest struct {
	Version string `json:"version"`
}

// routes describes the transit-routes.json source document.
type routes struct {
	Lines      []line          `json:"lines"`
	Directions []direction     `json:"directions"`
	Variants   []sourceVariant `json:"variants"`
}

// line identifies a published transit line.
type line struct {
	EntityID string `json:"entityId"`
	Number   string `json:"number"`
}

// direction links a published direction to its transit line.
type direction struct {
	EntityID     string `json:"entityId"`
	LineEntityID string `json:"lineEntityId"`
}

// sourceVariant describes one route variant and its stop/turn sequence.
type sourceVariant struct {
	EntityID          string            `json:"entityId"`
	DirectionEntityID string            `json:"directionEntityId"`
	Stops             []json.RawMessage `json:"stops"`
}

// stops describes the transport-stops.geojson feature collection.
type stops struct {
	Features []stopFeature `json:"features"`
}

// stopFeature contains a stop identifier and its coordinates.
type stopFeature struct {
	Geometry struct {
		Coordinates [2]float64 `json:"coordinates"`
	} `json:"geometry"`
	Properties struct {
		EntityID string `json:"entityId"`
	} `json:"properties"`
}

// output is the generated route network saved as routes.json.
type output struct {
	MapDataVersion string          `json:"mapDataVersion"`
	Variants       []outputVariant `json:"variants"`
}

// outputVariant is one route variant in the generated file.
type outputVariant struct {
	Line     string       `json:"line"`
	EntityID string       `json:"entityId"`
	Path     [][2]float64 `json:"path"`
}
