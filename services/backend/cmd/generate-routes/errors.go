package main

import "errors"

var (
	// ErrMissingFlags identifies a run without package or output paths.
	ErrMissingFlags = errors.New("-package and -output are required")
	// ErrRepositoryMapDataVersion identifies the unpublished repository package.
	ErrRepositoryMapDataVersion = errors.New("refusing repository map-data version")
	// ErrUnknownStop identifies a route stop absent from the source stop index.
	ErrUnknownStop = errors.New("unknown stop")
	// ErrInvalidRoutePoint identifies a point that is neither a stop nor a turn.
	ErrInvalidRoutePoint = errors.New("route point is neither a stop nor a turn")
	// ErrInvalidTurnCoordinates identifies a turn without two coordinates.
	ErrInvalidTurnCoordinates = errors.New("turn is not two numbers")
	// ErrUnknownDirection identifies a route variant's absent direction.
	ErrUnknownDirection = errors.New("unknown direction")
	// ErrUnknownLine identifies a direction's absent line.
	ErrUnknownLine = errors.New("unknown line")
	// ErrTooFewPathPoints identifies a route variant with fewer than two positions.
	ErrTooFewPathPoints = errors.New("fewer than two points")
	// ErrTooFewRoadPointCoordinates identifies a road point without longitude and latitude.
	ErrTooFewRoadPointCoordinates = errors.New("road point has fewer than two coordinates")
)
