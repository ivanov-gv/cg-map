package live

import "errors"

var (
	// ErrReportTooOld rejects a report older than maxReportAge at arrival.
	ErrReportTooOld = errors.New("report is older than trust limit")
	// ErrReportFromFuture rejects a report dated more than maxReportAge ahead of arrival.
	ErrReportFromFuture = errors.New("report is too far in the future")
	// ErrReportOutOfOrder rejects a report whose timestamp does not advance or match stored state.
	ErrReportOutOfOrder = errors.New("report is out of order")
)
