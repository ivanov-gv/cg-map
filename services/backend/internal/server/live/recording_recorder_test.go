package live

import "sync"

type recordingRecorder struct {
	mutex  sync.Mutex
	events recordedEvents
}

type recordedEvents struct {
	reportOutcomes []ReportOutcome
	streamsOpened  int
	streamsRefused int
	streamsClosed  int
	statesSent     int
}

func (recorder *recordingRecorder) ReportReceived(outcome ReportOutcome) {
	recorder.mutex.Lock()
	defer recorder.mutex.Unlock()
	recorder.events.reportOutcomes = append(recorder.events.reportOutcomes, outcome)
}

func (recorder *recordingRecorder) StreamOpened() {
	recorder.mutex.Lock()
	defer recorder.mutex.Unlock()
	recorder.events.streamsOpened++
}

func (recorder *recordingRecorder) StreamRefused() {
	recorder.mutex.Lock()
	defer recorder.mutex.Unlock()
	recorder.events.streamsRefused++
}

func (recorder *recordingRecorder) StreamClosed() {
	recorder.mutex.Lock()
	defer recorder.mutex.Unlock()
	recorder.events.streamsClosed++
}

func (recorder *recordingRecorder) StateSent() {
	recorder.mutex.Lock()
	defer recorder.mutex.Unlock()
	recorder.events.statesSent++
}

func (recorder *recordingRecorder) snapshot() recordedEvents {
	recorder.mutex.Lock()
	defer recorder.mutex.Unlock()

	events := recorder.events
	events.reportOutcomes = append([]ReportOutcome(nil), recorder.events.reportOutcomes...)
	return events
}
