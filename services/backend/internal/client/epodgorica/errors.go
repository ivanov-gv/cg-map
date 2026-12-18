package epodgorica

import "errors"

var (
	// ErrUpstreamStatus is returned for a non-2xx upstream response.
	ErrUpstreamStatus = errors.New("ePodgorica unavailable")
	// ErrUpstreamTooLarge is returned when the upstream body exceeds maxUpstreamBytes.
	ErrUpstreamTooLarge = errors.New("ePodgorica answer is too large")
	// ErrUpstreamRedirect is returned when the upstream answers with a redirect.
	ErrUpstreamRedirect = errors.New("ePodgorica redirected")
	// ErrUpstreamNotArray is returned when the upstream body is valid JSON but not an array.
	ErrUpstreamNotArray = errors.New("invalid upstream vehicle feed")
	// ErrCarParksNotSuccessful is returned when the car park answer reports success is not true.
	ErrCarParksNotSuccessful = errors.New("car park provider reported failure")
	// ErrCarParksInvalidAnswer is returned when the car park answer is missing required fields or has invalid values.
	ErrCarParksInvalidAnswer = errors.New("invalid car park answer")
	// ErrCarParksTooManyLots is returned when the car park answer has more lots than maxCarParkLots.
	ErrCarParksTooManyLots = errors.New("car park answer has too many lots")
)
