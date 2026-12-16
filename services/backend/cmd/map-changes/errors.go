package main

import "errors"

var (
	// ErrMissingFlag is returned when a required flag is empty.
	ErrMissingFlag = errors.New("is required")
	// ErrInvalidReleaseName is returned when an archive name has the wrong format.
	ErrInvalidReleaseName = errors.New("must match montenegro-<16 lowercase hex>")
	// ErrSameReleaseName is returned when an older archive has the newest archive's name.
	ErrSameReleaseName = errors.New("older archive has the newest name")
	// ErrDifferentTileCompression is returned when compared archives use different tile compression.
	ErrDifferentTileCompression = errors.New("tile compression differs")
)
