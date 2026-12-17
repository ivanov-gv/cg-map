package live

import (
	"bytes"
	"context"
	"io"
	"log"
	"net/http"
	"strings"
	"testing"

	"github.com/ivanov-gv/cg-map/services/backend/gen/cgmap/live/v1"
	"github.com/ivanov-gv/cg-map/services/backend/gen/cgmap/live/v1/livev1connect"
	modelLive "github.com/ivanov-gv/cg-map/services/backend/internal/model/live"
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
}
