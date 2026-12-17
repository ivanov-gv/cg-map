package main

import (
	"encoding/json"

	"github.com/samber/mo"
)

// sourceDocuments contains the decoded map-data input documents.
type sourceDocuments struct {
	routes routes
	stops  stops
	roads  sourceRoads
}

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

// sourceRoads describes the roads.geojson feature collection.
type sourceRoads struct {
	Features []roadFeature `json:"features"`
}

// roadFeature contains a street geometry and its driving restrictions.
type roadFeature struct {
	Geometry   roadGeometry   `json:"geometry"`
	Properties roadProperties `json:"properties"`
}

// roadGeometry contains a GeoJSON geometry type and its coordinates.
type roadGeometry struct {
	Type        string          `json:"type"`
	Coordinates json.RawMessage `json:"coordinates"`
}

// roadProperties contains the street tags used by route generation.
type roadProperties struct {
	Kind         string            `json:"kind"`
	MotorVehicle string            `json:"motor_vehicle"`
	OneWay       mo.Option[string] `json:"oneway"`
	Junction     string            `json:"junction"`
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
