package live

import (
	"bytes"
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"

	modelLive "github.com/ivanov-gv/cg-map/services/backend/internal/model/live"
	serviceLive "github.com/ivanov-gv/cg-map/services/backend/internal/service/live"
	"github.com/samber/lo"
)

const maxReportBodyBytes = 1 << 20

type reportHandler struct {
	secret string
	accept func(context.Context, modelLive.Report) error
}

// NewReportHandler accepts one authenticated live report and passes it to accept.
func NewReportHandler(secret string, accept func(context.Context, modelLive.Report) error) http.Handler {
	return &reportHandler{secret: secret, accept: accept}
}

func (handler *reportHandler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", http.MethodPost)
		writeReportError(w, http.StatusMethodNotAllowed)
		return
	}
	if !handler.authorizes(r.Header.Get("Authorization")) {
		writeReportError(w, http.StatusUnauthorized)
		return
	}

	body, err := io.ReadAll(io.LimitReader(r.Body, maxReportBodyBytes+1))
	if err != nil {
		writeReportError(w, http.StatusBadRequest)
		return
	}
	if len(body) > maxReportBodyBytes {
		writeReportError(w, http.StatusRequestEntityTooLarge)
		return
	}

	report, err := decodeReport(body)
	if err != nil {
		writeReportError(w, http.StatusBadRequest)
		return
	}
	if err := handler.accept(r.Context(), report); err != nil {
		if errors.Is(err, serviceLive.ErrReportTimeMismatch) {
			writeReportErrorWithBody(w, http.StatusUnprocessableEntity, serviceLive.ErrReportTimeMismatch.Error())
			return
		}
		writeReportError(w, http.StatusServiceUnavailable)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (handler *reportHandler) authorizes(authorization string) bool {
	if handler.secret == "" {
		return false
	}
	providedSecret, hasBearerPrefix := strings.CutPrefix(authorization, "Bearer ")
	return hasBearerPrefix && subtle.ConstantTimeCompare([]byte(handler.secret), []byte(providedSecret)) == 1
}

func decodeReport(body []byte) (modelLive.Report, error) {
	trimmedBody := bytes.TrimSpace(body)
	firstByte, hasFirstByte := lo.First(trimmedBody)
	if !hasFirstByte || firstByte != '{' {
		return modelLive.Report{}, errors.New("report must be one JSON object")
	}

	decoder := json.NewDecoder(bytes.NewReader(body))
	var report modelLive.Report
	if err := decoder.Decode(&report); err != nil {
		return modelLive.Report{}, fmt.Errorf("decodeReport [bytes=%d]: %w", len(body), err)
	}
	var trailingValue json.RawMessage
	if err := decoder.Decode(&trailingValue); !errors.Is(err, io.EOF) {
		return modelLive.Report{}, errors.New("report must contain exactly one JSON value")
	}
	return report, nil
}

func writeReportError(w http.ResponseWriter, status int) {
	writeReportErrorWithBody(w, status, "")
}

func writeReportErrorWithBody(w http.ResponseWriter, status int, body string) {
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.WriteHeader(status)
	_, _ = io.WriteString(w, body)
}
