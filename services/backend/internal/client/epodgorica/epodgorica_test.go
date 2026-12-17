package epodgorica

import (
	"context"
	"errors"
	"math"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/ivanov-gv/cg-map/services/backend/internal/model/carpark"
	"github.com/ivanov-gv/cg-map/services/backend/internal/model/geo"
	modelLive "github.com/ivanov-gv/cg-map/services/backend/internal/model/live"
	"github.com/ivanov-gv/cg-map/services/backend/internal/service/vehicles"
	"github.com/samber/lo"
	"github.com/samber/mo"
)

func newTestClient(t *testing.T, handler http.HandlerFunc) *Client {
	t.Helper()
	server := httptest.NewServer(handler)
	t.Cleanup(server.Close)
	return NewClient(
		WithHTTPClient(*server.Client()),
		WithVehiclesURL(server.URL+"/vehicles"),
		WithCarParksURL(server.URL+"/car-parks"),
	)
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
	if rows[0] != (modelLive.UpstreamVehicle{Route: "6A", Longitude: 19.263, Latitude: 42.454}) {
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
		name     string
		status   int
		body     string
		wantErr  error
		wantText []string
	}{
		{name: "non-2xx status", status: http.StatusBadGateway, body: `[]`, wantErr: ErrUpstreamStatus, wantText: []string{"httpClient.Do [url='", "status=502"}},
		{name: "oversized body", status: http.StatusOK, body: "[" + strings.Repeat(" ", maxUpstreamBytes) + "]", wantErr: ErrUpstreamTooLarge, wantText: []string{"io.ReadAll: body over the limit [url='", "maxBytes=512000"}},
		{name: "object instead of array", status: http.StatusOK, body: `{"vehicles":[]}`, wantErr: ErrUpstreamNotArray, wantText: []string{"json.Unmarshal [bytes=15, type='object']"}},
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
			for _, wantText := range test.wantText {
				if !strings.Contains(err.Error(), wantText) {
					t.Fatalf("err = %q, want it to contain %q", err, wantText)
				}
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
	firstFreeSpots, firstIsKnown := report.CarParks[0].FreeSpots.Get()
	if report.CarParks[0].ID != 5 || !firstIsKnown || firstFreeSpots != 308 {
		t.Fatalf("first lot = %+v", report.CarParks[0])
	}
	if _, isKnown := report.CarParks[1].FreeSpots.Get(); isKnown {
		t.Fatalf("null freeSpots must be unknown, got %+v", report.CarParks[1].FreeSpots)
	}
	if _, isKnown := report.CarParks[2].FreeSpots.Get(); isKnown {
		t.Fatalf("absent freeSpots must be unknown, got %+v", report.CarParks[2].FreeSpots)
	}
	zeroFreeSpots, isKnown := report.CarParks[3].FreeSpots.Get()
	if !isKnown || zeroFreeSpots != 0 {
		t.Fatalf("zero freeSpots must be kept, got %+v", report.CarParks[3])
	}
}

func TestClientCarParksNameAndPositionMapping(t *testing.T) {
	bazarPosition := geo.Position{Longitude: 19.244735, Latitude: 42.448127}
	longName := strings.Repeat("č", 101)
	outsidePosition := geo.Position{Longitude: 25.0, Latitude: 48.0}
	for _, testCase := range clientCarParkFieldCases(bazarPosition, longName, outsidePosition) {
		t.Run(testCase.name, func(t *testing.T) {
			source := newTestClient(t, func(w http.ResponseWriter, _ *http.Request) {
				_, _ = w.Write([]byte(`{"success":true,"data":{"updatedAt":"2026-12-15T21:18:23Z","isStale":false,"lots":[` + testCase.lotJSON + `]}}`))
			})
			report, err := source.CarParks(context.Background())
			if err != nil {
				t.Fatalf("CarParks() error = %v", err)
			}
			gotCarPark, hasCarPark := lo.First(report.CarParks)
			if !hasCarPark || !reflect.DeepEqual(gotCarPark, testCase.want) {
				t.Fatalf("mapped car park = %#v, want %#v", gotCarPark, testCase.want)
			}
		})
	}
}

type clientCarParkFieldCase struct {
	name    string
	lotJSON string
	want    carpark.CarPark
}

func clientCarParkFieldCases(bazarPosition geo.Position, longName string, outsidePosition geo.Position) []clientCarParkFieldCase {
	return []clientCarParkFieldCase{
		{
			name:    "valid name and position",
			lotJSON: `{"id":5,"name":"G4 - Bazar","longitude":19.244735,"latitude":42.448127,"freeSpots":306}`,
			want:    carpark.CarPark{ID: 5, FreeSpots: mo.Some(306), Name: mo.Some("G4 - Bazar"), Position: mo.Some(bazarPosition)},
		},
		{
			name:    "number name keeps count and position",
			lotJSON: `{"id":5,"name":5,"longitude":19.244735,"latitude":42.448127,"freeSpots":306}`,
			want:    carpark.CarPark{ID: 5, FreeSpots: mo.Some(306), Position: mo.Some(bazarPosition)},
		},
		{
			name:    "null name keeps count and position",
			lotJSON: `{"id":5,"name":null,"longitude":19.244735,"latitude":42.448127,"freeSpots":306}`,
			want:    carpark.CarPark{ID: 5, FreeSpots: mo.Some(306), Position: mo.Some(bazarPosition)},
		},
		{
			name:    "empty name keeps count and position",
			lotJSON: `{"id":5,"name":"","longitude":19.244735,"latitude":42.448127,"freeSpots":306}`,
			want:    carpark.CarPark{ID: 5, FreeSpots: mo.Some(306), Position: mo.Some(bazarPosition)},
		},
		{
			name:    "string longitude keeps count and name",
			lotJSON: `{"id":5,"name":"G4 - Bazar","longitude":"19.2","latitude":42.448127,"freeSpots":306}`,
			want:    carpark.CarPark{ID: 5, FreeSpots: mo.Some(306), Name: mo.Some("G4 - Bazar")},
		},
		{
			name:    "null latitude keeps count and name",
			lotJSON: `{"id":5,"name":"G4 - Bazar","longitude":19.244735,"latitude":null,"freeSpots":306}`,
			want:    carpark.CarPark{ID: 5, FreeSpots: mo.Some(306), Name: mo.Some("G4 - Bazar")},
		},
		{
			name:    "missing coordinate keeps count and name",
			lotJSON: `{"id":5,"name":"G4 - Bazar","latitude":42.448127,"freeSpots":306}`,
			want:    carpark.CarPark{ID: 5, FreeSpots: mo.Some(306), Name: mo.Some("G4 - Bazar")},
		},
		{
			name:    "client leaves length and region checks to service",
			lotJSON: `{"id":5,"name":"` + longName + `","longitude":25.0,"latitude":48.0,"freeSpots":306}`,
			want:    carpark.CarPark{ID: 5, FreeSpots: mo.Some(306), Name: mo.Some(longName), Position: mo.Some(outsidePosition)},
		},
	}
}

func TestClientCarParksValidationContext(t *testing.T) {
	body := `{"success":true,"data":{"updatedAt":"2026-12-15T21:18:23Z","isStale":false,"lots":[{"id":0,"freeSpots":1}]}}`
	source := newTestClient(t, func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(body))
	})

	_, err := source.CarParks(context.Background())
	if !errors.Is(err, ErrCarParksInvalidAnswer) {
		t.Fatalf("err = %v, want ErrCarParksInvalidAnswer", err)
	}
	validationContext := "validateCarParksResponse [bytes=" + strconv.Itoa(len(body)) + "]"
	for _, wantText := range []string{validationContext, "validateCarParkLots [lots=1]"} {
		if !strings.Contains(err.Error(), wantText) {
			t.Fatalf("err = %q, want it to contain %q", err, wantText)
		}
	}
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
