package live

import (
	"bytes"
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"strings"
	"sync"
	"time"

	"connectrpc.com/connect/v2"
	livev1 "github.com/ivanov-gv/cg-map/services/backend/gen/cgmap/live/v1"
	"github.com/ivanov-gv/cg-map/services/backend/gen/cgmap/live/v1/livev1connect"
	modelLive "github.com/ivanov-gv/cg-map/services/backend/internal/model/live"
	serviceLive "github.com/ivanov-gv/cg-map/services/backend/internal/service/live"
	"github.com/ivanov-gv/cg-map/services/backend/internal/utils/failurelog"
)

// ReportHandler combines report submission with the existing live-state stream.
type ReportHandler struct {
	watchHandler *WatchHandler
	secret       string
	accept       func(context.Context, modelLive.Report) error
}

// NewReportHandler creates a LiveService handler that accepts authenticated home reports.
func NewReportHandler(
	watchHandler *WatchHandler,
	secret string,
	accept func(context.Context, modelLive.Report) error,
) *ReportHandler {
	return &ReportHandler{watchHandler: watchHandler, secret: secret, accept: accept}
}

// NewReportAuthHandler rejects unauthenticated SubmitReport calls before reading their bodies.
func NewReportAuthHandler(secret string, next http.Handler) http.Handler {
	return &reportAuthHandler{
		secret: secret,
		next:   next,
		decodeFailures: failurelog.NewFailureReporter(
			"live report: decode failed",
			"live report: decode recovered",
		),
	}
}

type reportAuthHandler struct {
	secret         string
	next           http.Handler
	mutex          sync.Mutex
	decodeFailures failurelog.FailureReporter
}

func (handler *reportAuthHandler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path != livev1connect.LiveServiceSubmitReportProcedure {
		handler.next.ServeHTTP(w, r)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	if r.Method != http.MethodPost {
		handler.next.ServeHTTP(w, r)
		return
	}
	if !authorizedReportSecret(handler.secret, r.Header.Get("Authorization")) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusUnauthorized)
		_ = json.NewEncoder(w).Encode(struct {
			Code    string `json:"code"`
			Message string `json:"message"`
		}{Code: connect.CodeUnauthenticated.String(), Message: reportAuthorizationError()})
		return
	}
	responseWriter := &reportResponseWriter{ResponseWriter: w}
	handler.next.ServeHTTP(responseWriter, r)
	if responseWriter.statusCode == http.StatusBadRequest {
		var connectError struct {
			Code    string `json:"code"`
			Message string `json:"message"`
		}
		if json.Unmarshal(responseWriter.body.Bytes(), &connectError) == nil && connectError.Code == connect.CodeInvalidArgument.String() {
			if logLine := handler.decodeOutcomeLogLine(errors.New(connectError.Message)); logLine != "" {
				log.Print(logLine)
			}
			return
		}
	}
	if logLine := handler.decodeOutcomeLogLine(nil); logLine != "" {
		log.Print(logLine)
	}
}

func (handler *reportAuthHandler) decodeOutcomeLogLine(err error) string {
	handler.mutex.Lock()
	defer handler.mutex.Unlock()
	return handler.decodeFailures.RecordOutcome(err, time.Now())
}

type reportResponseWriter struct {
	http.ResponseWriter
	statusCode int
	body       bytes.Buffer
}

func (writer *reportResponseWriter) WriteHeader(statusCode int) {
	if writer.statusCode != 0 {
		return
	}
	writer.statusCode = statusCode
	writer.ResponseWriter.WriteHeader(statusCode)
}

func (writer *reportResponseWriter) Write(contents []byte) (int, error) {
	if writer.statusCode == 0 {
		writer.WriteHeader(http.StatusOK)
	}
	if writer.statusCode == http.StatusBadRequest {
		responseContents := contents
		remainingBytes := maxReportErrorBytes - writer.body.Len()
		if len(responseContents) > remainingBytes {
			responseContents = responseContents[:remainingBytes]
		}
		_, _ = writer.body.Write(responseContents)
	}
	return writer.ResponseWriter.Write(contents)
}

// Watch delegates live-state streaming to the broadcaster-backed handler.
func (handler *ReportHandler) Watch(
	ctx context.Context,
	request *livev1.WatchRequest,
	stream livev1connect.LiveServiceWatchServerStream,
) error {
	return handler.watchHandler.Watch(ctx, request, stream)
}

// SubmitReport applies one home report and returns a Connect error for refused reports.
func (handler *ReportHandler) SubmitReport(
	ctx context.Context,
	request *livev1.SubmitReportRequest,
) (*livev1.SubmitReportResponse, error) {
	callInfo, hasCallInfo := connect.CallInfoForServerContext(ctx)
	if !hasCallInfo {
		return nil, connect.NewError(connect.CodeInternal, "CallInfoForServerContext [procedure='SubmitReport']: unavailable")
	}
	callInfo.ResponseHeader().Set("Cache-Control", "no-store")
	callInfo.ResponseHeader().Set("X-Content-Type-Options", "nosniff")
	if !authorizedReportSecret(handler.secret, callInfo.RequestHeader().Get("Authorization")) {
		return nil, connect.NewError(connect.CodeUnauthenticated, reportAuthorizationError())
	}
	if err := handler.accept(ctx, toModelReport(request)); err != nil {
		if errors.Is(err, serviceLive.ErrReportTimeMismatch) {
			return nil, connect.NewError(connect.CodeFailedPrecondition, serviceLive.ErrReportTimeMismatch.Error())
		}
		return nil, connect.NewError(connect.CodeUnavailable, fmt.Errorf("handler.accept [procedure='SubmitReport']: %w", err).Error())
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
	return fmt.Sprintf("authorization [procedure='%s']: missing or wrong Bearer token", livev1connect.LiveServiceSubmitReportProcedure)
}

var _ livev1connect.LiveServiceHandler = (*ReportHandler)(nil)
