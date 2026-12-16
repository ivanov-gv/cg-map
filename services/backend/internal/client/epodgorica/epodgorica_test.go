package epodgorica

import (
	"context"
	"encoding/json"
	"errors"
	"math"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/ivanov-gv/cg-map/services/backend/internal/service/vehicles"
)

func newTestClient(t *testing.T, handler http.HandlerFunc) *Client {
	t.Helper()
	server := httptest.NewServer(handler)
	t.Cleanup(server.Close)
	source := NewClient(server.Client())
	source.vehiclesURL = server.URL + "/vehicles"
	source.carParksURL = server.URL + "/car-parks"
	return source
}

func TestClientVehicles(t *testing.T) {
	var accept, cookie, path string
	source := newTestClient(t, func(w http.ResponseWriter, r *http.Request) {
		accept, cookie, path = r.Header.Get("Accept"), r.Header.Get("Cookie"), r.URL.Path
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`[{"routeName":"6A","latitude":42.454,"longitude":19.263},` +
			`{"routeName":6,"latitude":42.4,"longitude":19.2},` +
			`{"routeName":"7","latitude":"42.4","longitude":19.2},` +
			`null,[1],{"routeName":"9","latitude":42.1}]`))
	})

	rows, err := source.Vehicles(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if accept != "application/json" || cookie != "" || path != "/vehicles" {
		t.Fatalf("request: Accept=%q Cookie=%q path=%q", accept, cookie, path)
	}
	if len(rows) != 6 {
		t.Fatalf("rows = %d, want 6 (sources do not filter)", len(rows))
	}
	if rows[0] != (vehicles.UpstreamVehicle{Route: "6A", Longitude: 19.263, Latitude: 42.454}) {
		t.Fatalf("first row = %+v", rows[0])
	}
	if rows[1].Route != "" {
		t.Fatalf("numeric routeName must become empty, got %q", rows[1].Route)
	}
	if !math.IsNaN(rows[2].Latitude) {
		t.Fatalf("string latitude must become NaN, got %v", rows[2].Latitude)
	}
	for _, row := range rows[3:5] {
		if row.Route != "" || !math.IsNaN(row.Longitude) || !math.IsNaN(row.Latitude) {
			t.Fatalf("non-object row = %+v", row)
		}
	}
	if !math.IsNaN(rows[5].Longitude) {
		t.Fatalf("missing longitude must become NaN, got %v", rows[5].Longitude)
	}
}

func TestClientErrors(t *testing.T) {
	tests := []struct {
		name    string
		status  int
		body    string
		wantErr error
	}{
		{name: "non-2xx status", status: http.StatusBadGateway, body: `[]`, wantErr: ErrUpstreamStatus},
		{name: "oversized body", status: http.StatusOK, body: "[" + strings.Repeat(" ", maxUpstreamBytes) + "]", wantErr: ErrUpstreamTooLarge},
		{name: "object instead of array", status: http.StatusOK, body: `{"vehicles":[]}`, wantErr: ErrUpstreamNotArray},
		{name: "null instead of array", status: http.StatusOK, body: `null`, wantErr: ErrUpstreamNotArray},
		{name: "too many rows", status: http.StatusOK, body: "[" + strings.Repeat("{},", vehicles.MaxVehicleRows) + "{}]", wantErr: vehicles.ErrTooManyVehicles},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			source := newTestClient(t, func(w http.ResponseWriter, _ *http.Request) {
				w.WriteHeader(test.status)
				_, _ = w.Write([]byte(test.body))
			})
			_, err := source.Vehicles(context.Background())
			if !errors.Is(err, test.wantErr) {
				t.Fatalf("err = %v, want %v", err, test.wantErr)
			}
		})
	}
}

func TestClientInvalidJSON(t *testing.T) {
	source := newTestClient(t, func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(`[{"routeName":`))
	})
	_, err := source.Vehicles(context.Background())
	if err == nil {
		t.Fatal("truncated JSON must fail")
	}
}

func TestClientHonorsContext(t *testing.T) {
	release := make(chan struct{})
	source := newTestClient(t, func(_ http.ResponseWriter, r *http.Request) {
		select {
		case <-release:
		case <-r.Context().Done():
		}
	})
	defer close(release)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	_, err := source.Vehicles(ctx)
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("err = %v, want context.Canceled", err)
	}
}

func TestClientRefusesRedirects(t *testing.T) {
	elsewhere := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, _ *http.Request) {
		t.Error("the redirect target must not be requested")
	}))
	defer elsewhere.Close()
	source := newTestClient(t, func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, elsewhere.URL, http.StatusFound)
	})
	_, err := source.Vehicles(context.Background())
	if !errors.Is(err, ErrUpstreamRedirect) {
		t.Fatalf("err = %v, want ErrUpstreamRedirect", err)
	}
}

func TestClientCarParks(t *testing.T) {
	var accept, cookie, path string
	source := newTestClient(t, func(w http.ResponseWriter, r *http.Request) {
		accept, cookie, path = r.Header.Get("Accept"), r.Header.Get("Cookie"), r.URL.Path
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"success":true,"message":null,"data":{"updatedAt":"2026-12-15T21:18:23.943482+00:00","isStale":false,"lots":[` +
			`{"id":5,"name":"G4 - Bazar","address":"...","latitude":42.448127,"longitude":19.244735,"freeSpots":308},` +
			`{"id":6,"name":"P1","freeSpots":null},` +
			`{"id":7,"name":"P2"},` +
			`{"id":8,"name":"P3","freeSpots":0}` +
			`]}}`))
	})

	report, err := source.CarParks(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if accept != "application/json" || cookie != "" || path != "/car-parks" {
		t.Fatalf("request: Accept=%q Cookie=%q path=%q", accept, cookie, path)
	}
	wantUpdatedAt := time.Date(2026, 12, 15, 21, 18, 23, 943482000, time.UTC)
	if !report.UpdatedAt.Equal(wantUpdatedAt) || report.IsStale {
		t.Fatalf("report header = %+v", report)
	}
	if len(report.CarParks) != 4 {
		t.Fatalf("len(carParks) = %d, want 4", len(report.CarParks))
	}
	if report.CarParks[0].ID != 5 || report.CarParks[0].FreeSpots == nil || *report.CarParks[0].FreeSpots != 308 {
		t.Fatalf("first lot = %+v", report.CarParks[0])
	}
	if report.CarParks[1].FreeSpots != nil {
		t.Fatalf("null freeSpots must be unknown, got %+v", report.CarParks[1].FreeSpots)
	}
	if report.CarParks[2].FreeSpots != nil {
		t.Fatalf("absent freeSpots must be unknown, got %+v", report.CarParks[2].FreeSpots)
	}
	if report.CarParks[3].FreeSpots == nil || *report.CarParks[3].FreeSpots != 0 {
		t.Fatalf("zero freeSpots must be kept, got %+v", report.CarParks[3])
	}
}

func TestClientCarParkPlaceValidationAcceptsValidPlaces(t *testing.T) {
	nameWithOneHundredCharacters := strings.Repeat("é", 100)
	testCases := []struct {
		name      string
		lot       string
		wantPlace string
	}{
		{
			name:      "regular name",
			lot:       `{"id":5,"name":"G4 - Bazar","latitude":42.448127,"longitude":19.244735,"freeSpots":305}`,
			wantPlace: `{"Name":"G4 - Bazar","Longitude":19.244735,"Latitude":42.448127}`,
		},
		{
			name:      "100-character unicode name",
			lot:       `{"id":6,"name":"` + nameWithOneHundredCharacters + `","latitude":42.448127,"longitude":19.244735,"freeSpots":306}`,
			wantPlace: `{"Name":"` + nameWithOneHundredCharacters + `","Longitude":19.244735,"Latitude":42.448127}`,
		},
	}
	for _, testCase := range testCases {
		t.Run(testCase.name, func(t *testing.T) {
			carParks := carParksFromLots(t, testCase.lot)
			if len(carParks) != 1 {
				t.Fatalf("car parks = %d, want 1", len(carParks))
			}
			for _, carPark := range carParks {
				if got := string(carPark.Place); got != testCase.wantPlace {
					t.Errorf("place = %s, want %s", got, testCase.wantPlace)
				}
			}
		})
	}
}

func TestClientInvalidCarParkPlacesKeepFreeSpots(t *testing.T) {
	nameWithOneHundredOneCharacters := strings.Repeat("x", 101)
	lots := []string{
		`{"id":7,"latitude":42.448127,"longitude":19.244735,"freeSpots":307}`,
		`{"id":8,"name":"","latitude":42.448127,"longitude":19.244735,"freeSpots":308}`,
		`{"id":9,"name":"` + nameWithOneHundredOneCharacters + `","latitude":42.448127,"longitude":19.244735,"freeSpots":309}`,
		`{"id":10,"name":"Missing longitude","latitude":42.448127,"freeSpots":310}`,
		`{"id":11,"name":"Missing latitude","longitude":19.244735,"freeSpots":311}`,
		`{"id":12,"name":"Low longitude","latitude":42.448127,"longitude":17.799999,"freeSpots":312}`,
		`{"id":13,"name":"High longitude","latitude":42.448127,"longitude":21.000001,"freeSpots":313}`,
		`{"id":14,"name":"Low latitude","latitude":41.299999,"longitude":19.244735,"freeSpots":314}`,
		`{"id":15,"name":"High latitude","latitude":44.100001,"longitude":19.244735,"freeSpots":315}`,
	}
	carParks := carParksFromLots(t, lots...)
	if len(carParks) != len(lots) {
		t.Fatalf("car parks = %d, want %d", len(carParks), len(lots))
	}
	for _, carPark := range carParks {
		if string(carPark.Place) != "null" {
			t.Errorf("invalid place for car park %d = %s, want null", carPark.ID, carPark.Place)
		}
		if carPark.FreeSpots == nil || *carPark.FreeSpots != int(carPark.ID)+300 {
			t.Errorf("car park %d free spots = %v, want %d", carPark.ID, carPark.FreeSpots, carPark.ID+300)
		}
	}
}

type reportedCarPark struct {
	ID        int64           `json:"ID"`
	FreeSpots *int            `json:"FreeSpots"`
	Place     json.RawMessage `json:"Place"`
}

func carParksFromLots(t *testing.T, lots ...string) []reportedCarPark {
	t.Helper()
	body := `{"success":true,"data":{"updatedAt":"2026-12-15T21:18:23Z","isStale":false,"lots":[` +
		strings.Join(lots, ",") + `]}}`
	source := newTestClient(t, func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(body))
	})
	report, err := source.CarParks(context.Background())
	if err != nil {
		t.Fatalf("CarParks(): %v", err)
	}
	reportJSON, err := json.Marshal(report)
	if err != nil {
		t.Fatalf("json.Marshal [report]: %v", err)
	}
	var got struct {
		CarParks []reportedCarPark `json:"CarParks"`
	}
	if err := json.Unmarshal(reportJSON, &got); err != nil {
		t.Fatalf("json.Unmarshal [report]: %v", err)
	}
	return got.CarParks
}

func TestClientCarParksErrors(t *testing.T) {
	tooManyLots := "[" + strings.Repeat(`{"id":1,"freeSpots":1},`, maxCarParkLots) + `{"id":999,"freeSpots":1}]`
	tests := []struct {
		name    string
		body    string
		wantErr error
	}{
		{name: "success not true", body: `{"success":false,"data":{"updatedAt":"2026-12-15T21:18:23Z","isStale":false,"lots":[]}}`, wantErr: ErrCarParksNotSuccessful},
		{name: "missing data", body: `{"success":true}`, wantErr: ErrCarParksInvalidAnswer},
		{name: "missing lots", body: `{"success":true,"data":{"updatedAt":"2026-12-15T21:18:23Z","isStale":false}}`, wantErr: ErrCarParksInvalidAnswer},
		{name: "missing updatedAt", body: `{"success":true,"data":{"isStale":false,"lots":[]}}`, wantErr: ErrCarParksInvalidAnswer},
		{name: "invalid updatedAt", body: `{"success":true,"data":{"updatedAt":"not-a-time","isStale":false,"lots":[]}}`, wantErr: ErrCarParksInvalidAnswer},
		{name: "missing isStale", body: `{"success":true,"data":{"updatedAt":"2026-12-15T21:18:23Z","lots":[]}}`, wantErr: ErrCarParksInvalidAnswer},
		{name: "wrongly typed isStale", body: `{"success":true,"data":{"updatedAt":"2026-12-15T21:18:23Z","isStale":"false","lots":[]}}`, wantErr: ErrCarParksInvalidAnswer},
		{name: "duplicate ids", body: `{"success":true,"data":{"updatedAt":"2026-12-15T21:18:23Z","isStale":false,"lots":[{"id":5,"freeSpots":1},{"id":5,"freeSpots":2}]}}`, wantErr: ErrCarParksInvalidAnswer},
		{name: "non-positive id", body: `{"success":true,"data":{"updatedAt":"2026-12-15T21:18:23Z","isStale":false,"lots":[{"id":0,"freeSpots":1}]}}`, wantErr: ErrCarParksInvalidAnswer},
		{name: "too many lots", body: `{"success":true,"data":{"updatedAt":"2026-12-15T21:18:23Z","isStale":false,"lots":` + tooManyLots + `}}`, wantErr: ErrCarParksTooManyLots},
		{name: "negative freeSpots", body: `{"success":true,"data":{"updatedAt":"2026-12-15T21:18:23Z","isStale":false,"lots":[{"id":1,"freeSpots":-1}]}}`, wantErr: ErrCarParksInvalidAnswer},
		{name: "fractional freeSpots", body: `{"success":true,"data":{"updatedAt":"2026-12-15T21:18:23Z","isStale":false,"lots":[{"id":1,"freeSpots":1.5}]}}`, wantErr: ErrCarParksInvalidAnswer},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			source := newTestClient(t, func(w http.ResponseWriter, _ *http.Request) {
				_, _ = w.Write([]byte(test.body))
			})
			_, err := source.CarParks(context.Background())
			if !errors.Is(err, test.wantErr) {
				t.Fatalf("err = %v, want %v", err, test.wantErr)
			}
		})
	}
}
