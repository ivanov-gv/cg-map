package main

import (
	"context"

	serverLive "github.com/ivanov-gv/cg-map/services/backend/internal/server/live"
	"sdk.encore.dev/v2/metrics"
)

type reportOutcomeLabel struct {
	Outcome string
}

var (
	// Reports received from the home server, grouped by outcome.
	liveReports = metrics.NewCounterGroup[reportOutcomeLabel, uint64]("live_reports")
	// App streams successfully opened.
	liveStreamsOpened = metrics.NewCounter[uint64]("live_streams_opened")
	// App streams refused because the viewer limit was reached.
	liveStreamsRefused = metrics.NewCounter[uint64]("live_streams_refused")
	// App streams currently open.
	liveStreamsOpen = metrics.NewUpDownCounter[int64]("live_streams_open")
	// Live states successfully sent to app streams.
	liveStatesSent = metrics.NewCounter[uint64]("live_states_sent")
)

type metricsRecorder struct{}

func newMetricsRecorder() serverLive.Recorder {
	return metricsRecorder{}
}

func (metricsRecorder) ReportReceived(outcome serverLive.ReportOutcome) {
	liveReports.With(reportOutcomeLabel{Outcome: string(outcome)}).Increment(context.Background())
}

func (metricsRecorder) StreamOpened() {
	ctx := context.Background()
	liveStreamsOpened.Increment(ctx)
	liveStreamsOpen.Increment(ctx)
}

func (metricsRecorder) StreamRefused() {
	liveStreamsRefused.Increment(context.Background())
}

func (metricsRecorder) StreamClosed() {
	liveStreamsOpen.Decrement(context.Background())
}

func (metricsRecorder) StateSent() {
	liveStatesSent.Increment(context.Background())
}
