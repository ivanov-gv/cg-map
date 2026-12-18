package live

import "errors"

var (
	errReportMustBeObject            = errors.New("report must be one JSON object")
	errReportMustContainOneJSONValue = errors.New("report must contain exactly one JSON value")
)
