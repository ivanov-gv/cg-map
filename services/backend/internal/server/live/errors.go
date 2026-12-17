package live

import "errors"

var (
	errLiveStateUnavailable        = errors.New("live state unavailable")
	errReportSubmissionUnsupported = errors.New("live report submission is not supported")
	errTooManyLiveViewers          = errors.New("too many live viewers")
)
