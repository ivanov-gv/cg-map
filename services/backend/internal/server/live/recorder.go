package live

// ReportOutcome describes the result of one home-server report submission.
type ReportOutcome string

const (
	// ReportOutcomeAccepted means the report was accepted.
	ReportOutcomeAccepted ReportOutcome = "accepted"
	// ReportOutcomeUnauthenticated means the report did not have a valid secret.
	ReportOutcomeUnauthenticated ReportOutcome = "unauthenticated"
	// ReportOutcomeInvalid means the report could not be decoded or exceeded its size limit.
	ReportOutcomeInvalid ReportOutcome = "invalid"
	// ReportOutcomeClockMismatch means the report timestamp did not match the live state.
	ReportOutcomeClockMismatch ReportOutcome = "clock_mismatch"
	// ReportOutcomeUnavailable means the report could not be applied because live state was unavailable.
	ReportOutcomeUnavailable ReportOutcome = "unavailable"
	// ReportOutcomeOther means the report failed for another reason.
	ReportOutcomeOther ReportOutcome = "other"
)

// Recorder receives home-report and app-stream events.
type Recorder interface {
	ReportReceived(outcome ReportOutcome)
	StreamOpened()
	StreamRefused()
	StreamClosed()
	StateSent()
}

type noopRecorder struct{}

// NewNoopRecorder returns a recorder that discards events.
func NewNoopRecorder() Recorder {
	return noopRecorder{}
}

func (noopRecorder) ReportReceived(ReportOutcome) {}
func (noopRecorder) StreamOpened()                {}
func (noopRecorder) StreamRefused()               {}
func (noopRecorder) StreamClosed()                {}
func (noopRecorder) StateSent()                   {}
