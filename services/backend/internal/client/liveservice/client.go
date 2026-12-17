// Package liveservice sends live reports to the backend service.
package liveservice

import (
	"context"
	"fmt"
	"net/http"
	"strings"
	"time"

	"connectrpc.com/connect/v2"
	"connectrpc.com/connect/v2/connecthttp"
	livev1connect "github.com/ivanov-gv/cg-map/services/backend/gen/cgmap/live/v1/livev1connect"
	modelLive "github.com/ivanov-gv/cg-map/services/backend/internal/model/live"
)

const (
	reportPath          = livev1connect.LiveServiceSubmitReportProcedure
	requestTimeout      = 5 * time.Second
	maxErrorAnswerBytes = 1 << 10
)

// Client sends reports to a live service without following redirects.
type Client struct {
	liveService livev1connect.LiveServiceClient
	httpClient  *http.Client
}

// NewClient creates a sender with a five-second timeout that never follows redirects.
func NewClient(serviceURL, secret string) *Client {
	httpClient := &http.Client{
		Timeout: requestTimeout,
		Transport: authorizationRoundTripper{
			next:   http.DefaultTransport,
			secret: secret,
		},
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
	connectTransport := connecthttp.NewTransport(httpClient, strings.TrimRight(serviceURL, "/"))
	return &Client{
		liveService: livev1connect.NewLiveServiceClient(connect.NewClient(connectTransport)),
		httpClient:  httpClient,
	}
}

// Send submits one live report and includes at most 1 KB of error detail in its error.
func (client *Client) Send(ctx context.Context, report modelLive.Report) error {
	_, err := client.liveService.SubmitReport(ctx, toSubmitReportRequest(report))
	if err != nil {
		errorMessage := err.Error()
		if len(errorMessage) > maxErrorAnswerBytes {
			errorMessage = errorMessage[:maxErrorAnswerBytes]
		}
		wrappedError := boundedConnectError{message: errorMessage, cause: err}
		return fmt.Errorf("liveService.SubmitReport [path='%s', answerBytes=%d]: %w", reportPath, len(errorMessage), wrappedError)
	}
	return nil
}

type authorizationRoundTripper struct {
	next   http.RoundTripper
	secret string
}

func (transport authorizationRoundTripper) RoundTrip(request *http.Request) (*http.Response, error) {
	request = request.Clone(request.Context())
	request.Header = request.Header.Clone()
	request.Header.Set("Authorization", "Bearer "+transport.secret)
	return transport.next.RoundTrip(request)
}

type boundedConnectError struct {
	message string
	cause   error
}

func (err boundedConnectError) Error() string { return err.message }

func (err boundedConnectError) Unwrap() error { return err.cause }
