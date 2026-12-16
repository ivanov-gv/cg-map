package live

import "errors"

// ErrReportTimeMismatch indicates that a vehicle report time differs from the service clock by more than 30 seconds.
var ErrReportTimeMismatch = errors.New("report time differs from the service clock by more than 30 seconds")
