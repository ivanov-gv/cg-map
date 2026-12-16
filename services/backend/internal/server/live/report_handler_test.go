package live

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	serviceLive "github.com/ivanov-gv/cg-map/services/backend/internal/service/live"
)

type readCountingBody struct {
	reader io.Reader
	reads  int
}

func (body *readCountingBody) Read(contents []byte) (int, error) {
	body.reads++
	return body.reader.Read(contents)
}

func (body *readCountingBody) Close() error { return nil }

func TestReportHandlerRefusesInvalidSecretsWithoutReadingBody(t *testing.T) {
	testCases := []struct {
		name             string
		configuredSecret string
		authorization    string
	}{
		{name: "wrong", configuredSecret: "correct", authorization: "Bearer incorrect"},
		{name: "missing", configuredSecret: "correct"},
		{name: "empty configured secret", authorization: "Bearer correct"},
	}

	for _, testCase := range testCases {
		t.Run(testCase.name, func(t *testing.T) {
			acceptCalls := 0
			handler := NewReportHandler(testCase.configuredSecret, func(context.Context, serviceLive.Report) error {
				acceptCalls++
				return nil
			})
			request := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(`{"vehicles":null}`))
			body := &readCountingBody{reader: request.Body}
			request.Body = body
			if testCase.authorization != "" {
				request.Header.Set("Authorization", testCase.authorization)
			}
			response := httptest.NewRecorder()

			handler.ServeHTTP(response, request)

			if response.Code != http.StatusUnauthorized {
				t.Errorf("status = %d, want %d", response.Code, http.StatusUnauthorized)
			}
			if body.reads != 0 {
				t.Errorf("unauthorized request body read %d times, want none", body.reads)
			}
			if acceptCalls != 0 {
				t.Errorf("accept called %d times, want none", acceptCalls)
			}
		})
	}
}

func TestReportHandlerRejectsInvalidBodies(t *testing.T) {
	testCases := []struct {
		name       string
		body       string
		wantStatus int
	}{
		{name: "too large", body: strings.Repeat(" ", maxReportBodyBytes+1), wantStatus: http.StatusRequestEntityTooLarge},
		{name: "two JSON values", body: `{} {}`, wantStatus: http.StatusBadRequest},
		{name: "empty body", body: "", wantStatus: http.StatusBadRequest},
	}

	for _, testCase := range testCases {
		t.Run(testCase.name, func(t *testing.T) {
			acceptCalls := 0
			handler := NewReportHandler("correct", func(context.Context, serviceLive.Report) error {
				acceptCalls++
				return nil
			})
			request := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(testCase.body))
			request.Header.Set("Authorization", "Bearer correct")
			response := httptest.NewRecorder()

			handler.ServeHTTP(response, request)

			if response.Code != testCase.wantStatus {
				t.Errorf("status = %d, want %d", response.Code, testCase.wantStatus)
			}
			if acceptCalls != 0 {
				t.Errorf("accept called %d times for invalid body, want none", acceptCalls)
			}
		})
	}
}

func TestReportHandlerIgnoresUnknownFields(t *testing.T) {
	acceptCalls := 0
	handler := NewReportHandler("correct", func(context.Context, serviceLive.Report) error {
		acceptCalls++
		return nil
	})
	request := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(`{"vehicles":null,"newField":true}`))
	request.Header.Set("Authorization", "Bearer correct")
	response := httptest.NewRecorder()

	handler.ServeHTTP(response, request)

	if response.Code != http.StatusNoContent {
		t.Errorf("status = %d, want %d", response.Code, http.StatusNoContent)
	}
	if got := response.Header().Get("Content-Type"); got != "" {
		t.Errorf("Content-Type = %q, want none", got)
	}
	if acceptCalls != 1 {
		t.Errorf("accept called %d times, want once", acceptCalls)
	}
}

func TestReportHandlerAllowsExactlyOneMegabyte(t *testing.T) {
	acceptCalls := 0
	handler := NewReportHandler("correct", func(context.Context, serviceLive.Report) error {
		acceptCalls++
		return nil
	})
	request := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(`{}`+strings.Repeat(" ", maxReportBodyBytes-2)))
	request.Header.Set("Authorization", "Bearer correct")
	response := httptest.NewRecorder()

	handler.ServeHTTP(response, request)

	if response.Code != http.StatusNoContent {
		t.Errorf("status = %d, want %d", response.Code, http.StatusNoContent)
	}
	if acceptCalls != 1 {
		t.Errorf("accept called %d times, want once", acceptCalls)
	}
}

func TestReportHandlerRequiresPost(t *testing.T) {
	handler := NewReportHandler("correct", func(context.Context, serviceLive.Report) error { return nil })
	request := httptest.NewRequest(http.MethodGet, "/", nil)
	request.Header.Set("Authorization", "Bearer correct")
	response := httptest.NewRecorder()

	handler.ServeHTTP(response, request)

	if response.Code != http.StatusMethodNotAllowed {
		t.Errorf("status = %d, want %d", response.Code, http.StatusMethodNotAllowed)
	}
	if got := response.Header().Get("Allow"); got != http.MethodPost {
		t.Errorf("Allow = %q, want %q", got, http.MethodPost)
	}
}

func TestReportHandlerReturnsUnavailableWhenAcceptFails(t *testing.T) {
	handler := NewReportHandler("correct", func(context.Context, serviceLive.Report) error { return io.ErrUnexpectedEOF })
	request := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(`{}`))
	request.Header.Set("Authorization", "Bearer correct")
	response := httptest.NewRecorder()

	handler.ServeHTTP(response, request)

	if response.Code != http.StatusServiceUnavailable {
		t.Errorf("status = %d, want %d", response.Code, http.StatusServiceUnavailable)
	}
}

func TestReportHandlerReturnsUnprocessableWhenReportTimeDiffers(t *testing.T) {
	handler := NewReportHandler("correct", func(context.Context, serviceLive.Report) error {
		return serviceLive.ErrReportTimeMismatch
	})
	request := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(`{}`))
	request.Header.Set("Authorization", "Bearer correct")
	response := httptest.NewRecorder()

	handler.ServeHTTP(response, request)

	if response.Code != http.StatusUnprocessableEntity {
		t.Errorf("status = %d, want %d", response.Code, http.StatusUnprocessableEntity)
	}
	if got := response.Body.String(); got != serviceLive.ErrReportTimeMismatch.Error() {
		t.Errorf("response body = %q, want %q", got, serviceLive.ErrReportTimeMismatch.Error())
	}
	if got := response.Header().Get("Content-Type"); got != "text/plain; charset=utf-8" {
		t.Errorf("Content-Type = %q, want plain text", got)
	}
}
