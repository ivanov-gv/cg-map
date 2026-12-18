package live

import (
	"bytes"
	"context"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"connectrpc.com/connect/v2"
	"github.com/ivanov-gv/cg-map/services/backend/gen/cgmap/live/v1"
	"github.com/ivanov-gv/cg-map/services/backend/gen/cgmap/live/v1/livev1connect"
	modelLive "github.com/ivanov-gv/cg-map/services/backend/internal/model/live"
	serviceLive "github.com/ivanov-gv/cg-map/services/backend/internal/service/live"
)

func TestReportInterceptorLogsFailureCodeAndRecoveryOnce(t *testing.T) {
	server := newReportTestServer(t, "correct", func(context.Context, modelLive.Report) error { return nil })
	var logOutput bytes.Buffer
	originalLogOutput := log.Writer()
	log.SetOutput(&logOutput)
	t.Cleanup(func() { log.SetOutput(originalLogOutput) })

	for range 3 {
		request, err := http.NewRequestWithContext(
			t.Context(),
			http.MethodPost,
			server.URL+livev1connect.LiveServiceSubmitReportProcedure,
			strings.NewReader(`{"private":"report"`),
		)
		if err != nil {
			t.Fatalf("http.NewRequestWithContext [malformed report]: %v", err)
		}
		request.Header.Set("Content-Type", "application/json")
		request.Header.Set("Connect-Protocol-Version", "1")
		request.Header.Set("Authorization", "Bearer correct")
		response, err := server.Client().Do(request)
		if err != nil {
			t.Fatalf("http.Client.Do [malformed report]: %v", err)
		}
		body, err := io.ReadAll(response.Body)
		_ = response.Body.Close()
		if err != nil {
			t.Fatalf("io.ReadAll [malformed report response]: %v", err)
		}
		if response.StatusCode != http.StatusBadRequest || !strings.Contains(string(body), `"code":"invalid_argument"`) {
			t.Fatalf("malformed report response = %d %q, want invalid_argument", response.StatusCode, body)
		}
	}

	if got := strings.Count(logOutput.String(), "live report: report failed"); got != 1 {
		t.Fatalf("failure log count = %d, want 1; logs: %q", got, logOutput.String())
	}
	if !strings.Contains(logOutput.String(), "invalid_argument") || strings.Contains(logOutput.String(), "private") {
		t.Fatalf("failure logs = %q, want only the Connect code", logOutput.String())
	}

	client := newReportTestClient(server.URL, "Bearer correct")
	if _, err := client.SubmitReport(t.Context(), &livev1.SubmitReportRequest{}); err != nil {
		t.Fatalf("LiveService.SubmitReport [recovery]: %v", err)
	}
	if got := strings.Count(logOutput.String(), "live report: report recovered"); got != 1 {
		t.Fatalf("recovery log count = %d, want 1; logs: %q", got, logOutput.String())
	}

	unauthorizedClient := newReportTestClient(server.URL, "Bearer incorrect")
	_, err := unauthorizedClient.SubmitReport(t.Context(), &livev1.SubmitReportRequest{})
	if gotCode := connect.CodeOf(err); gotCode != connect.CodeUnauthenticated {
		t.Fatalf("SubmitReport code = %s, want unauthenticated (error: %v)", gotCode, err)
	}
	if got := strings.Count(logOutput.String(), "live report: report failed"); got != 2 {
		t.Fatalf("failure log count = %d, want 2; logs: %q", got, logOutput.String())
	}
	if !strings.Contains(logOutput.String(), "unauthenticated") {
		t.Fatalf("failure logs = %q, want unauthenticated", logOutput.String())
	}
}

func TestReportInterceptorRecordsEachOutcomeOnce(t *testing.T) {
	testCases := []struct {
		name          string
		authorization string
		body          string
		acceptError   error
		wantOutcome   ReportOutcome
	}{
		{name: "accepted", authorization: "Bearer correct", body: `{}`, wantOutcome: ReportOutcomeAccepted},
		{name: "wrong secret", authorization: "Bearer incorrect", body: `{}`, wantOutcome: ReportOutcomeUnauthenticated},
		{name: "malformed body", authorization: "Bearer correct", body: `{"broken":`, wantOutcome: ReportOutcomeInvalid},
		{
			name:          "too large",
			authorization: "Bearer correct",
			body:          strings.Repeat("x", MaxReportBodyBytes+1),
			wantOutcome:   ReportOutcomeInvalid,
		},
		{
			name:          "clock mismatch",
			authorization: "Bearer correct",
			body:          `{}`,
			acceptError:   serviceLive.ErrReportTimeMismatch,
			wantOutcome:   ReportOutcomeClockMismatch,
		},
		{
			name:          "unavailable",
			authorization: "Bearer correct",
			body:          `{}`,
			acceptError:   io.ErrUnexpectedEOF,
			wantOutcome:   ReportOutcomeUnavailable,
		},
	}

	for _, testCase := range testCases {
		t.Run(testCase.name, func(t *testing.T) {
			recorder := &recordingRecorder{}
			server := newReportTestServerWithRecorder(t, "correct", func(context.Context, modelLive.Report) error {
				return testCase.acceptError
			}, recorder)
			sendReportOutcomeRequest(t, server, testCase.name, testCase.authorization, testCase.body)

			recordedEvents := recorder.snapshot()
			if len(recordedEvents.reportOutcomes) != 1 {
				t.Fatalf("report outcomes [case='%s'] = %v, want exactly one", testCase.name, recordedEvents.reportOutcomes)
			}
			if got := recordedEvents.reportOutcomes[0]; got != testCase.wantOutcome {
				t.Errorf("report outcome [case='%s'] = %q, want %q", testCase.name, got, testCase.wantOutcome)
			}
		})
	}
}

func TestReportOutcomeClassifiesConnectCodes(t *testing.T) {
	testCases := []struct {
		name        string
		err         error
		wantOutcome ReportOutcome
	}{
		{
			name:        "failed precondition",
			err:         connect.NewError(connect.CodeFailedPrecondition, "unrelated precondition failure"),
			wantOutcome: ReportOutcomeClockMismatch,
		},
		{
			name:        "unrecognized code",
			err:         connect.NewError(connect.CodeInternal, "internal failure"),
			wantOutcome: ReportOutcomeOther,
		},
	}

	for _, testCase := range testCases {
		t.Run(testCase.name, func(t *testing.T) {
			if got := reportOutcome(testCase.err); got != testCase.wantOutcome {
				t.Errorf("reportOutcome [case='%s']: got %q, want %q", testCase.name, got, testCase.wantOutcome)
			}
		})
	}
}

func sendReportOutcomeRequest(t *testing.T, server *httptest.Server, caseName, authorization, body string) {
	t.Helper()
	request, err := http.NewRequestWithContext(
		t.Context(),
		http.MethodPost,
		server.URL+livev1connect.LiveServiceSubmitReportProcedure,
		strings.NewReader(body),
	)
	if err != nil {
		t.Fatalf("http.NewRequestWithContext [report outcome '%s']: %v", caseName, err)
	}
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("Connect-Protocol-Version", "1")
	request.Header.Set("Authorization", authorization)

	response, err := server.Client().Do(request)
	if err != nil {
		t.Fatalf("http.Client.Do [report outcome '%s']: %v", caseName, err)
	}
	_ = response.Body.Close()
}
