package transport

import "errors"

// ErrMissingCheckTime marks a snapshot without a check time.
var ErrMissingCheckTime = errors.New("missing check time")
