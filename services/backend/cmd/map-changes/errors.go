package main

import "errors"

var (
	// ErrMissingFlag is returned when a required flag is empty.
	ErrMissingFlag = errors.New("required flag is missing")
	// ErrUnexpectedArguments is returned when positional arguments are provided.
	ErrUnexpectedArguments = errors.New("unexpected positional arguments")
	// ErrInvalidReleaseName is returned when a release name has the wrong format.
	ErrInvalidReleaseName = errors.New("must match montenegro-<16 lowercase hex>")
	// ErrSameReleaseName is returned when previous and newest releases have the same name.
	ErrSameReleaseName = errors.New("previous release has the newest release name")
	// ErrDifferentTileCompression is returned when compared archives use different tile compression.
	ErrDifferentTileCompression = errors.New("tile compression differs")
)
