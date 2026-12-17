// Package epodgorica reads live bus positions and car park counts from public ePodgorica endpoints.
package epodgorica

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"

	"github.com/ivanov-gv/cg-map/services/backend/internal/model/carpark"
	modelLive "github.com/ivanov-gv/cg-map/services/backend/internal/model/live"
	"github.com/ivanov-gv/cg-map/services/backend/internal/service/live"
	"github.com/ivanov-gv/cg-map/services/backend/internal/service/vehicles"
	"github.com/samber/lo"
)

var _ live.CarParkSource = (*Client)(nil)

// Client reads live positions and car park counts from fixed public endpoints. It implements
// vehicles.Source and live.CarParkSource and sends no credentials, cookies or caller-supplied headers.
type Client struct {
	httpClient  http.Client
	vehiclesURL string
	carParksURL string
}

// NewClient creates a client with fixed endpoint defaults and refuses redirects.
// It sets no timeout, so request contexts must carry a deadline.
func NewClient(options ...Option) *Client {
	client := &Client{
		httpClient:  http.Client{},
		vehiclesURL: vehiclesURL,
		carParksURL: carParksURL,
	}
	for _, option := range options {
		option(client)
	}
	// The upstream is fixed; set this after options so redirects cannot send requests elsewhere.
	client.httpClient.CheckRedirect = func(*http.Request, []*http.Request) error { return ErrUpstreamRedirect }
	return client
}

// Vehicles fetches and decodes the upstream rows without filtering; the feed filters them.
func (c *Client) Vehicles(ctx context.Context) ([]modelLive.UpstreamVehicle, error) {
	body, err := c.getJSONBody(ctx, c.vehiclesURL)
	if err != nil {
		return nil, fmt.Errorf("c.getJSONBody [url='%s']: %w", c.vehiclesURL, err)
	}
	rows, err := decodeVehicles(body)
	if err != nil {
		return nil, fmt.Errorf("decodeVehicles [bytes=%d]: %w", len(body), err)
	}
	return rows, nil
}

// CarParks fetches and decodes the public car park report. The client sets no timeout, so ctx must
// carry a deadline.
func (c *Client) CarParks(ctx context.Context) (carpark.Report, error) {
	body, err := c.getJSONBody(ctx, c.carParksURL)
	if err != nil {
		return carpark.Report{}, fmt.Errorf("c.getJSONBody [url='%s']: %w", c.carParksURL, err)
	}
	var response carParksResponse
	if err := json.Unmarshal(body, &response); err != nil {
		return carpark.Report{}, fmt.Errorf("json.Unmarshal [bytes=%d]: %w: %w", len(body), ErrCarParksInvalidAnswer, err)
	}
	if err := validateCarParksResponse(response); err != nil {
		return carpark.Report{}, fmt.Errorf("validateCarParksResponse [bytes=%d]: %w", len(body), err)
	}
	return fromCarParksResponse(response), nil
}

// getJSONBody reads a JSON body from a fixed endpoint, rejecting redirects, bad statuses and
// oversized answers.
func (c *Client) getJSONBody(ctx context.Context, url string) ([]byte, error) {
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, fmt.Errorf("http.NewRequestWithContext [method='%s', url='%s']: %w", http.MethodGet, url, err)
	}
	request.Header.Set("Accept", "application/json")
	response, err := c.httpClient.Do(request)
	if err != nil {
		return nil, fmt.Errorf("httpClient.Do [url='%s']: %w", url, err)
	}
	defer func() { _ = response.Body.Close() }()
	if response.StatusCode < http.StatusOK || response.StatusCode >= http.StatusMultipleChoices {
		return nil, fmt.Errorf("httpClient.Do [url='%s', status=%d]: %w", url, response.StatusCode, ErrUpstreamStatus)
	}

	// read one byte past the limit to tell "exactly at the limit" from "too large"
	body, err := io.ReadAll(io.LimitReader(response.Body, maxUpstreamBytes+1))
	if err != nil {
		return nil, fmt.Errorf("io.ReadAll [url='%s', maxBytes=%d]: %w", url, maxUpstreamBytes, err)
	}
	if len(body) > maxUpstreamBytes {
		return nil, fmt.Errorf("io.ReadAll: body over the limit [url='%s', maxBytes=%d]: %w", url, maxUpstreamBytes, ErrUpstreamTooLarge)
	}
	return body, nil
}

// decodeVehicles maps upstream rows the way relay.mjs reads them: routeName must be a JSON string
// and coordinates must be JSON numbers; anything else becomes "" or NaN for the feed to discard.
func decodeVehicles(body []byte) ([]modelLive.UpstreamVehicle, error) {
	var rawRows []json.RawMessage
	err := json.Unmarshal(body, &rawRows)
	if err != nil {
		var typeErr *json.UnmarshalTypeError
		if errors.As(err, &typeErr) {
			return nil, fmt.Errorf("json.Unmarshal [bytes=%d, type='%s']: %w", len(body), typeErr.Value, ErrUpstreamNotArray)
		}
		return nil, fmt.Errorf("json.Unmarshal [bytes=%d]: %w", len(body), err)
	}
	if rawRows == nil {
		// JSON null is not an array
		return nil, fmt.Errorf("vehicle feed [value=null]: %w", ErrUpstreamNotArray)
	}
	if len(rawRows) > vehicles.MaxVehicleRows {
		return nil, fmt.Errorf("vehicle feed [rows=%d]: %w", len(rawRows), vehicles.ErrTooManyVehicles)
	}

	rows := make([]modelLive.UpstreamVehicle, 0, len(rawRows))
	for _, rawRow := range rawRows {
		var fields map[string]json.RawMessage
		if bytes.HasPrefix(bytes.TrimSpace(rawRow), []byte("{")) {
			// an object always decodes; other row types keep fields nil and are discarded later
			_ = json.Unmarshal(rawRow, &fields)
		}
		rows = append(rows, modelLive.UpstreamVehicle{
			Route:     stringOrEmpty(fields["routeName"]),
			Longitude: numberOrNaN(fields["longitude"]),
			Latitude:  numberOrNaN(fields["latitude"]),
		})
	}
	return rows, nil
}

// stringOrEmpty returns a JSON string's value, or "" for any other JSON value.
func stringOrEmpty(raw json.RawMessage) string {
	var value string
	if json.Unmarshal(raw, &value) != nil {
		return ""
	}
	return value
}

// numberOrNaN returns a JSON number's value, or NaN for any other JSON value.
func numberOrNaN(raw json.RawMessage) float64 {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 {
		return math.NaN()
	}
	// json.Unmarshal into a float also accepts null, so check the first character
	firstCharacter, _ := lo.First(trimmed)
	startsLikeNumber := firstCharacter == '-' || (firstCharacter >= '0' && firstCharacter <= '9')
	if !startsLikeNumber {
		return math.NaN()
	}
	var value float64
	if json.Unmarshal(trimmed, &value) != nil {
		return math.NaN()
	}
	return value
}
