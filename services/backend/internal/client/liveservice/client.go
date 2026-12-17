// Package liveservice sends live reports to the backend service.
package liveservice

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	modelLive "github.com/ivanov-gv/cg-map/services/backend/internal/model/live"
)

const (
	reportPath          = "/api/v1/live/reports"
	requestTimeout      = 5 * time.Second
	maxErrorAnswerBytes = 1 << 10
)

// Client sends reports to a live service without following redirects.
type Client struct {
	serviceURL string
	secret     string
	httpClient *http.Client
}

// NewClient creates a sender with a five-second timeout that never follows redirects.
func NewClient(serviceURL, secret string, options ...Option) *Client {
	client := &Client{
		serviceURL: serviceURL,
		secret:     secret,
		httpClient: &http.Client{
			Timeout: requestTimeout,
		},
	}
	for _, option := range options {
		option(client)
	}
	client.httpClient.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	return client
}

// Send posts one live report and includes at most 1 KB of a non-success response in its error.
func (client *Client) Send(ctx context.Context, report modelLive.Report) error {
	body, err := json.Marshal(report)
	if err != nil {
		return fmt.Errorf("json.Marshal [hasVehicles=%t, hasCarParks=%t]: %w", report.Vehicles.IsPresent(), report.CarParks.IsPresent(), err)
	}

	endpoint := strings.TrimRight(client.serviceURL, "/") + reportPath
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(body))
	if err != nil {
		return fmt.Errorf(
			"http.NewRequestWithContext [method='%s', path='%s']: %w",
			http.MethodPost,
			reportPath,
			withoutRequestURL(err),
		)
	}
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("Authorization", "Bearer "+client.secret)

	response, err := client.httpClient.Do(request)
	if err != nil {
		return fmt.Errorf(
			"client.httpClient.Do [method='%s', path='%s']: %w",
			http.MethodPost,
			reportPath,
			withoutRequestURL(err),
		)
	}
	defer func() { _ = response.Body.Close() }()
	if response.StatusCode < http.StatusOK || response.StatusCode >= http.StatusMultipleChoices {
		errorAnswer, err := io.ReadAll(io.LimitReader(response.Body, maxErrorAnswerBytes))
		if err != nil {
			return fmt.Errorf("io.ReadAll [status=%d, maxBytes=%d]: %w", response.StatusCode, maxErrorAnswerBytes, err)
		}
		return fmt.Errorf(
			"response [status=%d, answerBytes=%d]: %w: %s",
			response.StatusCode,
			len(errorAnswer),
			errUnsuccessfulStatus,
			errorAnswer,
		)
	}
	return nil
}

// withoutRequestURL keeps URL credentials out of errors returned to callers.
func withoutRequestURL(err error) error {
	var requestError *url.Error
	if !errors.As(err, &requestError) {
		return fmt.Errorf("%w", err)
	}
	return fmt.Errorf("%s request failed: %w", requestError.Op, withoutRequestURL(requestError.Err))
}
