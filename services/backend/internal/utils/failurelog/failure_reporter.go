// Package failurelog reports recurring failures and recovery.
package failurelog

import (
	"fmt"
	"time"
)

const failureLogInterval = time.Minute

// FailureReporter decides what to log about repeated failures and recovery.
// It is not safe for concurrent use; callers must serialize RecordOutcome calls.
type FailureReporter struct {
	failureMessage  string
	recoveryMessage string
	isFailing       bool
	lastLogAt       time.Time
	suppressedCount int
}

// NewFailureReporter creates a reporter with messages for failure and recovery events.
func NewFailureReporter(failureMessage, recoveryMessage string) FailureReporter {
	return FailureReporter{failureMessage: failureMessage, recoveryMessage: recoveryMessage}
}

// RecordOutcome records one result and returns a log line when it should be reported.
func (reporter *FailureReporter) RecordOutcome(err error, now time.Time) string {
	if err == nil {
		wasFailing := reporter.isFailing
		reporter.isFailing, reporter.suppressedCount = false, 0
		if wasFailing {
			return reporter.recoveryMessage
		}
		return ""
	}
	if reporter.isFailing && now.Sub(reporter.lastLogAt) < failureLogInterval {
		reporter.suppressedCount++
		return ""
	}
	line := fmt.Sprintf("%s (%d more failures since last report): %v", reporter.failureMessage, reporter.suppressedCount, err)
	reporter.isFailing, reporter.lastLogAt, reporter.suppressedCount = true, now, 0
	return line
}
