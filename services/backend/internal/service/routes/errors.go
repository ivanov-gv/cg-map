package routes

import "errors"

var (
	// ErrTooFewPathPoints identifies a route with fewer than two positions.
	ErrTooFewPathPoints = errors.New("path has fewer than two points")
	// ErrInvalidPathPoint identifies a route position without two coordinates.
	ErrInvalidPathPoint = errors.New("path point is not two numbers")
)
