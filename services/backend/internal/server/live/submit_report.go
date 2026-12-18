package live

import (
	"context"
	"crypto/subtle"
	"errors"
	"fmt"
	"log"
	"strings"
	"sync"
	"time"

	"connectrpc.com/connect/v2"
	livev1 "github.com/ivanov-gv/cg-map/services/backend/gen/cgmap/live/v1"
	"github.com/ivanov-gv/cg-map/services/backend/gen/cgmap/live/v1/livev1connect"
	modelLive "github.com/ivanov-gv/cg-map/services/backend/internal/model/live"
	serviceLive "github.com/ivanov-gv/cg-map/services/backend/internal/service/live"
	"github.com/ivanov-gv/cg-map/services/backend/internal/utils/failurelog"
	"github.com/samber/mo"
)

// ReportPart enables authenticated report submission on a live handler.
type ReportPart struct {
	Secret string
	Accept func(context.Context, modelLive.Report) error
}

// Handler serves live-state updates and optional home reports.
type Handler struct {
	broadcaster         *serviceLive.Broadcaster
	report              mo.Option[ReportPart]
	recorder            Recorder
	reportFailuresMutex sync.Mutex
	viewerMutex         sync.Mutex
	viewers             int
	maxViewers          int
	viewersDone         chan struct{}
	reportFailures      failurelog.FailureReporter
}

// NewHandler creates a LiveService handler with the requested report support.
func NewHandler(broadcaster *serviceLive.Broadcaster, report mo.Option[ReportPart], recorder Recorder) *Handler {
	return &Handler{
		broadcaster: broadcaster,
		report:      report,
		recorder:    recorder,
		maxViewers:  maxWatchViewers,
		reportFailures: failurelog.NewFailureReporter(
			"live report: report failed",
			"live report: report recovered",
		),
	}
}

// ReportInterceptor authenticates report submissions before Connect decodes their bodies.
func (handler *Handler) ReportInterceptor() connect.ServerInterceptor {
	return func(next connect.ServerFunc) connect.ServerFunc {
		return func(ctx context.Context, spec connect.Spec, stream connect.ServerStream) error {
			if spec.Procedure != livev1connect.LiveServiceSubmitReportProcedure {
				return next(ctx, spec, stream)
			}
			callInfo, hasCallInfo := connect.CallInfoForServerContext(ctx)
			if hasCallInfo {
				callInfo.ResponseHeader().Set("Cache-Control", "no-store")
				callInfo.ResponseHeader().Set("X-Content-Type-Options", "nosniff")
			}
			report, hasReport := handler.report.Get()
			if hasReport {
				if !hasCallInfo || !authorizedReportSecret(report.Secret, callInfo.RequestHeader().Get("Authorization")) {
					authorizationError := connect.NewError(connect.CodeUnauthenticated, reportAuthorizationError())
					handler.recordReportOutcome(authorizationError)
					return authorizationError
				}
			}
			err := next(ctx, spec, stream)
			if hasReport {
				handler.recordReportOutcome(err)
			}
			return err
		}
	}
}

func (handler *Handler) recordReportOutcome(err error) {
	handler.recorder.ReportReceived(reportOutcome(err))
	var outcome error
	if err != nil {
		outcome = errors.New(connect.CodeOf(err).String())
	}
	if logLine := handler.reportOutcomeLogLine(outcome); logLine != "" {
		log.Print(logLine)
	}
}

// reportOutcome classifies a Connect error as a report outcome.
func reportOutcome(err error) ReportOutcome {
	if err == nil {
		return ReportOutcomeAccepted
	}

	switch connect.CodeOf(err) {
	case connect.CodeUnauthenticated:
		return ReportOutcomeUnauthenticated
	case connect.CodeInvalidArgument, connect.CodeResourceExhausted:
		return ReportOutcomeInvalid
	case connect.CodeFailedPrecondition:
		return ReportOutcomeClockMismatch
	case connect.CodeUnavailable:
		return ReportOutcomeUnavailable
	}
	return ReportOutcomeOther
}

func (handler *Handler) reportOutcomeLogLine(outcome error) string {
	handler.reportFailuresMutex.Lock()
	defer handler.reportFailuresMutex.Unlock()
	return handler.reportFailures.RecordOutcome(outcome, time.Now())
}

// SubmitReport applies one home report and returns a Connect error for refused reports.
func (handler *Handler) SubmitReport(
	ctx context.Context,
	request *livev1.SubmitReportRequest,
) (*livev1.SubmitReportResponse, error) {
	report, hasReport := handler.report.Get()
	if !hasReport {
		return nil, connect.NewError(connect.CodeUnimplemented, errReportSubmissionUnsupported.Error())
	}
	if err := report.Accept(ctx, toModelReport(request)); err != nil {
		if errors.Is(err, serviceLive.ErrReportTimeMismatch) {
			return nil, connect.NewError(connect.CodeFailedPrecondition, serviceLive.ErrReportTimeMismatch.Error())
		}
		return nil, connect.NewError(connect.CodeUnavailable, errLiveStateUnavailable.Error())
	}
	return &livev1.SubmitReportResponse{}, nil
}

func authorizedReportSecret(secret, authorization string) bool {
	const bearerPrefix = "Bearer "
	providedSecret, hasBearerPrefix := strings.CutPrefix(authorization, bearerPrefix)
	return secret != "" && hasBearerPrefix && len(providedSecret) == len(secret) &&
		subtle.ConstantTimeCompare([]byte(providedSecret), []byte(secret)) == 1
}

func reportAuthorizationError() string {
	return fmt.Sprintf(
		"authorization [procedure='%s']: missing or wrong Bearer token",
		livev1connect.LiveServiceSubmitReportProcedure,
	)
}

var _ livev1connect.LiveServiceHandler = (*Handler)(nil)
