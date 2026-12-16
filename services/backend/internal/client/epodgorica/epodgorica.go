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
	"time"
	"unicode/utf8"

	"github.com/ivanov-gv/cg-map/services/backend/internal/service/carparks"
	"github.com/ivanov-gv/cg-map/services/backend/internal/service/live"
	"github.com/ivanov-gv/cg-map/services/backend/internal/service/vehicles"
	"github.com/samber/mo"
)

var _ live.CarParkSource = (*Client)(nil)

// Client reads live positions and car park counts from fixed public endpoints. It implements
// vehicles.Source and live.CarParkSource and sends no credentials, cookies or caller-supplied headers.
type Client struct {
	httpClient  *http.Client
	vehiclesURL string
	carParksURL string
}

// NewClient returns the live source using a copy of httpClient (nil: a default client) that refuses
// redirects. The feed applies the request timeout through ctx.
func NewClient(httpClient *http.Client) *Client {
	noRedirectClient := &http.Client{}
	if httpClient != nil {
		// a copy: the caller's client keeps its own redirect policy
		*noRedirectClient = *httpClient
	}
	// the upstream is fixed: never follow it elsewhere
	noRedirectClient.CheckRedirect = func(*http.Request, []*http.Request) error { return ErrUpstreamRedirect }
	return &Client{
		httpClient:  noRedirectClient,
		vehiclesURL: upstreamURL,
		carParksURL: carParksURL,
	}
}

// Vehicles fetches and decodes the upstream rows without filtering; the feed filters them.
func (c *Client) Vehicles(ctx context.Context) ([]vehicles.UpstreamVehicle, error) {
	body, err := c.getJSONBody(ctx, c.vehiclesURL)
	if err != nil {
		return nil, fmt.Errorf("Client.Vehicles: %w", err)
	}
	rows, err := decodeVehicles(body)
	if err != nil {
		return nil, fmt.Errorf("Client.Vehicles: %w", err)
	}
	return rows, nil
}

// CarParks fetches and decodes the public car park report.
func (c *Client) CarParks(ctx context.Context) (carparks.Report, error) {
	body, err := c.getJSONBody(ctx, c.carParksURL)
	if err != nil {
		return carparks.Report{}, fmt.Errorf("Client.CarParks: %w", err)
	}
	report, err := decodeCarParks(body)
	if err != nil {
		return carparks.Report{}, fmt.Errorf("Client.CarParks: %w", err)
	}
	return report, nil
}

// getJSONBody reads a JSON body from a fixed endpoint, rejecting redirects, bad statuses and
// oversized answers.
func (c *Client) getJSONBody(ctx context.Context, url string) ([]byte, error) {
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, fmt.Errorf("http.NewRequestWithContext: %w", err)
	}
	request.Header.Set("Accept", "application/json")
	response, err := c.httpClient.Do(request)
	if err != nil {
		return nil, fmt.Errorf("httpClient.Do: %w", err)
	}
	defer func() { _ = response.Body.Close() }()
	if response.StatusCode < http.StatusOK || response.StatusCode >= http.StatusMultipleChoices {
		return nil, fmt.Errorf("upstream status %d: %w", response.StatusCode, ErrUpstreamStatus)
	}

	// read one byte past the limit to tell "exactly at the limit" from "too large"
	body, err := io.ReadAll(io.LimitReader(response.Body, maxUpstreamBytes+1))
	if err != nil {
		return nil, fmt.Errorf("io.ReadAll: %w", err)
	}
	if len(body) > maxUpstreamBytes {
		return nil, fmt.Errorf("upstream body over %d bytes: %w", maxUpstreamBytes, ErrUpstreamTooLarge)
	}
	return body, nil
}

// decodeVehicles maps upstream rows the way relay.mjs reads them: routeName must be a JSON string
// and coordinates must be JSON numbers; anything else becomes "" or NaN for the feed to discard.
func decodeVehicles(body []byte) ([]vehicles.UpstreamVehicle, error) {
	var rawRows []json.RawMessage
	err := json.Unmarshal(body, &rawRows)
	if err != nil {
		var typeErr *json.UnmarshalTypeError
		if errors.As(err, &typeErr) {
			return nil, fmt.Errorf("decodeVehicles: %w", ErrUpstreamNotArray)
		}
		return nil, fmt.Errorf("json.Unmarshal: %w", err)
	}
	if rawRows == nil {
		// JSON null is not an array
		return nil, fmt.Errorf("decodeVehicles: %w", ErrUpstreamNotArray)
	}
	if len(rawRows) > vehicles.MaxVehicleRows {
		return nil, fmt.Errorf("decodeVehicles [rows=%d]: %w", len(rawRows), vehicles.ErrTooManyVehicles)
	}

	rows := make([]vehicles.UpstreamVehicle, 0, len(rawRows))
	for _, rawRow := range rawRows {
		var fields map[string]json.RawMessage
		if bytes.HasPrefix(bytes.TrimSpace(rawRow), []byte("{")) {
			// an object always decodes; other row types keep fields nil and are discarded later
			_ = json.Unmarshal(rawRow, &fields)
		}
		rows = append(rows, vehicles.UpstreamVehicle{
			Route:     stringOrEmpty(fields["routeName"]),
			Longitude: numberOrNaN(fields["longitude"]),
			Latitude:  numberOrNaN(fields["latitude"]),
		})
	}
	return rows, nil
}

type carParksResponse struct {
	Success bool          `json:"success"`
	Data    *carParksData `json:"data"`
}

type carParksData struct {
	UpdatedAt *time.Time   `json:"updatedAt"`
	IsStale   *bool        `json:"isStale"`
	Lots      []carParkLot `json:"lots"`
}

type carParkLot struct {
	ID        int64           `json:"id"`
	FreeSpots *int            `json:"freeSpots"`
	Name      json.RawMessage `json:"name"`
	Longitude json.RawMessage `json:"longitude"`
	Latitude  json.RawMessage `json:"latitude"`
}

func decodeCarParks(body []byte) (carparks.Report, error) {
	var response carParksResponse
	if err := json.Unmarshal(body, &response); err != nil {
		return carparks.Report{}, fmt.Errorf("decodeCarParks: %w: %w", ErrCarParksInvalidAnswer, err)
	}
	if !response.Success {
		return carparks.Report{}, fmt.Errorf("decodeCarParks: %w", ErrCarParksNotSuccessful)
	}
	if response.Data == nil {
		return carparks.Report{}, fmt.Errorf("decodeCarParks: missing data: %w", ErrCarParksInvalidAnswer)
	}
	if response.Data.UpdatedAt == nil {
		return carparks.Report{}, fmt.Errorf("decodeCarParks: missing updatedAt: %w", ErrCarParksInvalidAnswer)
	}
	if response.Data.IsStale == nil {
		return carparks.Report{}, fmt.Errorf("decodeCarParks: missing isStale: %w", ErrCarParksInvalidAnswer)
	}
	if response.Data.Lots == nil {
		return carparks.Report{}, fmt.Errorf("decodeCarParks: missing lots: %w", ErrCarParksInvalidAnswer)
	}
	if len(response.Data.Lots) > maxCarParkLots {
		return carparks.Report{}, fmt.Errorf("decodeCarParks [lots=%d]: %w", len(response.Data.Lots), ErrCarParksTooManyLots)
	}

	seenIDs := make(map[int64]struct{}, len(response.Data.Lots))
	lots := make([]carparks.CarPark, 0, len(response.Data.Lots))
	for _, lot := range response.Data.Lots {
		if lot.ID <= 0 {
			return carparks.Report{}, fmt.Errorf("decodeCarParks: invalid car park id: %w", ErrCarParksInvalidAnswer)
		}
		if _, exists := seenIDs[lot.ID]; exists {
			return carparks.Report{}, fmt.Errorf("decodeCarParks [id=%d]: duplicate id: %w", lot.ID, ErrCarParksInvalidAnswer)
		}
		if lot.FreeSpots != nil && *lot.FreeSpots < 0 {
			return carparks.Report{}, fmt.Errorf("decodeCarParks [id=%d]: negative freeSpots: %w", lot.ID, ErrCarParksInvalidAnswer)
		}
		seenIDs[lot.ID] = struct{}{}
		lots = append(lots, mapCarParkLot(lot))
	}
	return carparks.Report{
		UpdatedAt: *response.Data.UpdatedAt,
		IsStale:   *response.Data.IsStale,
		CarParks:  lots,
	}, nil
}

// mapCarParkLot keeps invalid display metadata from discarding a usable count.
func mapCarParkLot(lot carParkLot) carparks.CarPark {
	carPark := carparks.CarPark{
		ID:        lot.ID,
		FreeSpots: lot.FreeSpots,
		Place:     mo.None[carparks.Place](),
	}
	if !isValidCarParkPlace(lot) {
		return carPark
	}
	carPark.Place = mo.Some(carparks.Place{
		Name:      stringOrEmpty(lot.Name),
		Longitude: numberOrNaN(lot.Longitude),
		Latitude:  numberOrNaN(lot.Latitude),
	})
	return carPark
}

// isValidCarParkPlace validates only the optional display fields from the upstream lot.
func isValidCarParkPlace(lot carParkLot) bool {
	name := stringOrEmpty(lot.Name)
	if name == "" || utf8.RuneCountInString(name) > maxCarParkNameLength {
		return false
	}
	longitude := numberOrNaN(lot.Longitude)
	latitude := numberOrNaN(lot.Latitude)
	return longitude >= minCarParkLongitude && longitude <= maxCarParkLongitude &&
		latitude >= minCarParkLatitude && latitude <= maxCarParkLatitude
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
	firstCharacter := trimmed[0]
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
