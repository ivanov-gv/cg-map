package live

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"reflect"
	"strings"
	"testing"
	"time"

	generatedRoutes "github.com/ivanov-gv/cg-map/services/backend/gen/routes"
	"github.com/ivanov-gv/cg-map/services/backend/internal/client/epodgorica"
	"github.com/ivanov-gv/cg-map/services/backend/internal/client/liveservice"
	"github.com/ivanov-gv/cg-map/services/backend/internal/model/carpark"
	"github.com/ivanov-gv/cg-map/services/backend/internal/model/geo"
	modelLive "github.com/ivanov-gv/cg-map/services/backend/internal/model/live"
	"github.com/ivanov-gv/cg-map/services/backend/internal/model/movement"
	"github.com/ivanov-gv/cg-map/services/backend/internal/service/carparks"
	serviceLive "github.com/ivanov-gv/cg-map/services/backend/internal/service/live"
	routeService "github.com/ivanov-gv/cg-map/services/backend/internal/service/routes"
	"github.com/samber/lo"
	"github.com/samber/mo"
)

func TestLiveMessageFixture(t *testing.T) {
	// tests/integration/contracts.test.mjs checks this fixture against contracts at HEAD.
	data, err := os.ReadFile("testdata/live-message.json")
	if err != nil {
		t.Fatalf("read fixture: %v", err)
	}
	var fixture Message
	if err := json.Unmarshal(data, &fixture); err != nil {
		t.Fatalf("unmarshal fixture: %v", err)
	}
	sentAt, err := time.Parse(time.RFC3339Nano, fixture.SentAt)
	if err != nil {
		t.Fatalf("parse fixture sentAt %q: %v", fixture.SentAt, err)
	}

	snapshot := buildFixtureSnapshot(fixture)
	message := toMessage(snapshot, sentAt)

	var wantBuffer, gotBuffer bytes.Buffer
	if err := json.Compact(&wantBuffer, data); err != nil {
		t.Fatalf("compact fixture: %v", err)
	}
	if err := json.Compact(&gotBuffer, mustMarshalMessage(t, message)); err != nil {
		t.Fatalf("compact message: %v", err)
	}
	if wantBuffer.String() != gotBuffer.String() {
		t.Errorf("fixture mismatch:\nwant: %s\ngot:  %s", wantBuffer.String(), gotBuffer.String())
	}
}

func buildFixtureSnapshot(fixture Message) modelLive.Snapshot {
	startsAt, _ := time.Parse(time.RFC3339Nano, fixture.Vehicles.StartsAt)
	vehiclesTrustedUntil, _ := time.Parse(time.RFC3339Nano, fixture.Vehicles.TrustedUntil)
	carParksTrustedUntil, _ := time.Parse(time.RFC3339Nano, fixture.CarParks.TrustedUntil)

	trustedMovement := movement.Movement{
		StartsAt:     startsAt,
		TrustedUntil: vehiclesTrustedUntil,
		Vehicles: []movement.MovingVehicle{
			{
				ID:   "17",
				Line: "6A",
				Positions: []movement.MovingPosition{
					{Position: geo.Position{Longitude: 19.26, Latitude: 42.44}, DirectionDegrees: mo.None[float64]()},
				},
			},
			{
				ID:   "18",
				Line: "15|7",
				Positions: []movement.MovingPosition{
					{Position: geo.Position{Longitude: 19.26, Latitude: 42.44}, DirectionDegrees: mo.Some(90.0)},
					{Position: geo.Position{Longitude: 19.2601, Latitude: 42.44}, DirectionDegrees: mo.Some(90.0)},
					{Position: geo.Position{Longitude: 19.2601, Latitude: 42.4401}, DirectionDegrees: mo.Some(0.0)},
				},
			},
		},
	}

	trustedCarParks := carpark.TrustedFreeSpots{
		TrustedUntil: carParksTrustedUntil,
		CarParks: map[carpark.ID]carpark.TrustedCarPark{
			5: {FreeSpots: 308},
			6: {FreeSpots: 0},
		},
	}

	return modelLive.Snapshot{
		Vehicles: mo.Some(trustedMovement),
		CarParks: mo.Some(trustedCarParks),
	}
}

func TestFormatMillis(t *testing.T) {
	baseTime := time.Date(2026, 12, 15, 22, 18, 23, 0, time.FixedZone("UTC+1", 60*60))
	tests := []struct {
		name  string
		value time.Time
		want  string
	}{
		{"zero milliseconds", baseTime, "2026-12-15T21:18:23.000Z"},
		{"120 milliseconds", baseTime.Add(120 * time.Millisecond), "2026-12-15T21:18:23.120Z"},
		{"943.6 milliseconds", baseTime.Add(943600 * time.Microsecond), "2026-12-15T21:18:23.943Z"},
	}
	for _, testCase := range tests {
		t.Run(testCase.name, func(t *testing.T) {
			if got := formatMillis(testCase.value); got != testCase.want {
				t.Errorf("formatMillis() = %q, want %q", got, testCase.want)
			}
		})
	}
}

func TestCarParkMessageSortsByIDAndKeepsEmptyArrays(t *testing.T) {
	now := time.Date(2026, 12, 15, 21, 18, 23, 900000000, time.UTC)
	snapshot := modelLive.Snapshot{
		Vehicles: mo.Some(movement.Movement{
			StartsAt:     now,
			TrustedUntil: now.Add(time.Minute),
		}),
		CarParks: mo.Some(carpark.TrustedFreeSpots{
			TrustedUntil: now.Add(time.Minute),
			CarParks: map[carpark.ID]carpark.TrustedCarPark{
				8: {FreeSpots: 8},
				2: {FreeSpots: 2},
				5: {FreeSpots: 5},
			},
		}),
	}
	message := toMessage(snapshot, now)
	if message.CarParks == nil || len(message.CarParks.FreeSpots) != 3 {
		t.Fatalf("expected three car parks, got %+v", message.CarParks)
	}
	gotIDs := lo.Map(message.CarParks.FreeSpots, func(entry CarParkFreeSpots, _ int) int64 {
		return entry.ID
	})
	wantIDs := []int64{2, 5, 8}
	if !reflect.DeepEqual(gotIDs, wantIDs) {
		t.Errorf("car park IDs = %v, want %v", gotIDs, wantIDs)
	}
	if messageJSON := string(mustMarshalMessage(t, message)); !strings.Contains(messageJSON, `"items":[]`) {
		t.Errorf("empty vehicle items JSON lacks items: [], got %s", messageJSON)
	}

	emptyCarParksMessage := toMessage(modelLive.Snapshot{
		CarParks: mo.Some(carpark.TrustedFreeSpots{
			TrustedUntil: now.Add(time.Minute),
			CarParks:     map[carpark.ID]carpark.TrustedCarPark{},
		}),
	}, now)
	if messageJSON := string(mustMarshalMessage(t, emptyCarParksMessage)); !strings.Contains(messageJSON, `"freeSpots":[]`) {
		t.Errorf("empty car parks JSON lacks freeSpots: [], got %s", messageJSON)
	}

	movingPosition := movement.MovingPosition{Position: geo.Position{Longitude: 19.2601237, Latitude: 42.44}}
	movingVehicle := movement.MovingVehicle{Positions: []movement.MovingPosition{movingPosition}}
	coordinateMessage := toMessage(modelLive.Snapshot{
		Vehicles: mo.Some(movement.Movement{Vehicles: []movement.MovingVehicle{movingVehicle}}),
	}, now)
	vehicle, hasVehicle := lo.First(coordinateMessage.Vehicles.Items)
	position, hasPosition := lo.First(vehicle.Positions)
	longitude, hasLongitude := lo.First(position[:])
	if !hasVehicle || !hasPosition || !hasLongitude || longitude != 19.260124 {
		t.Errorf("rounded longitude = %v, want 19.260124", longitude)
	}
}

func TestCarParkFreeSpotsJSONFormat(t *testing.T) {
	now := time.Date(2026, 12, 15, 21, 18, 23, 900000000, time.UTC)
	testCases := []struct {
		name           string
		trustedCarPark carpark.TrustedCarPark
		wantJSON       string
	}{
		{
			name: "with name and rounded position",
			trustedCarPark: carpark.TrustedCarPark{
				FreeSpots: 306,
				Name:      mo.Some("G4 - Bazar"),
				Position:  mo.Some(geo.Position{Longitude: 19.2447354, Latitude: 42.4481266}),
			},
			wantJSON: `{"id":5,"freeSpots":306,"name":"G4 - Bazar","position":[19.244735,42.448127]}`,
		},
		{
			name:           "without name and position",
			trustedCarPark: carpark.TrustedCarPark{FreeSpots: 306},
			wantJSON:       `{"id":5,"freeSpots":306}`,
		},
		{
			name:           "with name only",
			trustedCarPark: carpark.TrustedCarPark{FreeSpots: 306, Name: mo.Some("G4 - Bazar")},
			wantJSON:       `{"id":5,"freeSpots":306,"name":"G4 - Bazar"}`,
		},
		{
			name: "with position only",
			trustedCarPark: carpark.TrustedCarPark{
				FreeSpots: 306,
				Position:  mo.Some(geo.Position{Longitude: 19.244735, Latitude: 42.448127}),
			},
			wantJSON: `{"id":5,"freeSpots":306,"position":[19.244735,42.448127]}`,
		},
	}

	for _, testCase := range testCases {
		t.Run(testCase.name, func(t *testing.T) {
			message := toMessage(modelLive.Snapshot{
				CarParks: mo.Some(carpark.TrustedFreeSpots{
					TrustedUntil: now.Add(time.Minute),
					CarParks:     map[carpark.ID]carpark.TrustedCarPark{5: testCase.trustedCarPark},
				}),
			}, now)
			entry, hasEntry := lo.First(message.CarParks.FreeSpots)
			if !hasEntry {
				t.Fatal("expected mapped car park entry")
			}
			if gotJSON := string(mustMarshalMessage(t, entry)); gotJSON != testCase.wantJSON {
				t.Errorf("car park JSON = %s, want %s", gotJSON, testCase.wantJSON)
			}
		})
	}
}

func TestCarParkNameAndPositionFlowFromClientToLiveMessage(t *testing.T) {
	const secret = "flow-secret"
	now := time.Date(2026, 12, 15, 21, 18, 24, 0, time.UTC)
	upstreamServer := newCarParkFlowUpstreamServer(t)
	upstream := epodgorica.NewClient(
		epodgorica.WithHTTPClient(*upstreamServer.Client()),
		epodgorica.WithVehiclesURL(upstreamServer.URL+"/vehicles"),
		epodgorica.WithCarParksURL(upstreamServer.URL+"/car-parks"),
	)
	checker := serviceLive.NewChecker(upstream, upstream, func() time.Time { return now })

	liveService := serviceLive.NewService(routeService.NewNetwork(generatedRoutes.Variants), carparks.NewService())
	store := &jsonRoundTripStore{}
	broadcaster := serviceLive.NewBroadcaster(liveService)
	defer broadcaster.Close()
	host := serviceLive.NewHost(store, liveService, broadcaster, func() time.Time { return now })
	reportServer := httptest.NewServer(NewReportHandler(secret, host.Accept))
	defer reportServer.Close()

	homeReport := checker.Check(context.Background())
	if err := liveservice.NewClient(reportServer.URL, secret).Send(context.Background(), homeReport); err != nil {
		t.Fatalf("send home report: %v", err)
	}
	saved, err := store.Load(context.Background())
	if err != nil {
		t.Fatalf("load saved state: %v", err)
	}
	message := toMessage(liveService.Snapshot(saved.State, now), now)
	if message.CarParks == nil {
		t.Fatalf("message carParks = nil, want trusted car parks")
	}
	gotJSON := string(mustMarshalMessage(t, message.CarParks.FreeSpots))
	wantJSON := `[{"id":5,"freeSpots":306,"name":"G4 - Bazar","position":[19.244735,42.448127]},{"id":6,"freeSpots":12,"name":"Outside"},{"id":7,"freeSpots":0}]`
	if gotJSON != wantJSON {
		t.Errorf("freeSpots JSON = %s, want %s", gotJSON, wantJSON)
	}
}

func newCarParkFlowUpstreamServer(t *testing.T) *httptest.Server {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Path == "/vehicles" {
			_, _ = w.Write([]byte(`[{"routeName":"6A","longitude":19.26,"latitude":42.44}]`))
			return
		}
		_, _ = w.Write([]byte(`{"success":true,"data":{"updatedAt":"2026-12-15T21:18:23Z","isStale":false,"lots":[` +
			`{"id":5,"name":"G4 - Bazar","longitude":19.2447354,"latitude":42.4481266,"freeSpots":306},` +
			`{"id":6,"name":"Outside","longitude":25.0,"latitude":42.44,"freeSpots":12},` +
			`{"id":7,"name":null,"freeSpots":0}` +
			`]}}`))
	}))
	t.Cleanup(server.Close)
	return server
}

type jsonRoundTripStore struct {
	version int64
	rawJSON []byte
}

func (store *jsonRoundTripStore) Load(ctx context.Context) (modelLive.Saved, error) {
	if err := ctx.Err(); err != nil {
		return modelLive.Saved{}, err
	}
	if len(store.rawJSON) == 0 {
		return modelLive.Saved{}, nil
	}
	var saved modelLive.Saved
	if err := json.Unmarshal(store.rawJSON, &saved); err != nil {
		return modelLive.Saved{}, err
	}
	return saved, nil
}

func (store *jsonRoundTripStore) Update(ctx context.Context, change func(modelLive.State) modelLive.State) (modelLive.Saved, error) {
	current, err := store.Load(ctx)
	if err != nil {
		return modelLive.Saved{}, err
	}
	next := modelLive.Saved{Version: store.version + 1, State: change(current.State)}
	encoded, err := json.Marshal(next)
	if err != nil {
		return modelLive.Saved{}, err
	}
	store.version = next.Version
	store.rawJSON = encoded
	return store.Load(ctx)
}

func mustMarshalMessage(t *testing.T, value any) []byte {
	t.Helper()
	data, err := json.Marshal(value)
	if err != nil {
		t.Fatalf("marshal JSON: %v", err)
	}
	return data
}
