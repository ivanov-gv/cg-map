package live

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"reflect"
	"testing"
	"time"

	livev1 "github.com/ivanov-gv/cg-map/services/backend/gen/cgmap/live/v1"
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
	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/timestamppb"
)

func TestLiveStateFixture(t *testing.T) {
	data, err := os.ReadFile("testdata/live-state.json")
	if err != nil {
		t.Fatalf("os.ReadFile [path='testdata/live-state.json']: %v", err)
	}
	var want livev1.LiveState
	if err := protojson.Unmarshal(data, &want); err != nil {
		t.Fatalf("protojson.Unmarshal [path='testdata/live-state.json']: %v", err)
	}

	sentAt := time.Date(2026, 12, 15, 21, 18, 24, 120_000_000, time.UTC)
	got := toLiveState(fixtureSnapshot(), sentAt)
	if !proto.Equal(got, &want) {
		t.Fatalf("mapped live state = %v, want fixture %v", got, &want)
	}
}

func fixtureSnapshot() modelLive.Snapshot {
	startsAt := time.Date(2026, 12, 15, 21, 18, 23, 900_000_000, time.UTC)
	trustedMovement := movement.Movement{
		StartsAt:     startsAt,
		TrustedUntil: startsAt.Add(time.Minute),
		Vehicles: []movement.MovingVehicle{
			{
				ID:   "17",
				Line: "6A",
				Positions: []movement.MovingPosition{{
					Position: geo.Position{Longitude: 19.26, Latitude: 42.44},
				}},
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
		TrustedUntil: startsAt.Add(55*time.Second + 43*time.Millisecond),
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

func TestToLiveStateMapsEmptyPartsAndSortsCarParks(t *testing.T) {
	now := time.Date(2026, 12, 15, 21, 18, 23, 900_000_000, time.UTC)
	snapshot := modelLive.Snapshot{
		Vehicles: mo.Some(movement.Movement{StartsAt: now, TrustedUntil: now.Add(time.Minute)}),
		CarParks: mo.Some(carpark.TrustedFreeSpots{
			TrustedUntil: now.Add(time.Minute),
			CarParks: map[carpark.ID]carpark.TrustedCarPark{
				8: {FreeSpots: 8},
				2: {FreeSpots: 2},
				5: {FreeSpots: 5},
			},
		}),
	}

	got := toLiveState(snapshot, now)
	if got.Vehicles == nil || len(got.Vehicles.Vehicles) != 0 {
		t.Fatalf("empty vehicle state = %v, want present empty state", got.Vehicles)
	}
	if got.CarParks == nil {
		t.Fatal("car park state = nil, want present state")
	}
	gotCarParks := lo.Map(got.CarParks.CarParks, func(carPark *livev1.CarPark, _ int) int64 { return carPark.Id })
	if wantCarParks := []int64{2, 5, 8}; !reflect.DeepEqual(gotCarParks, wantCarParks) {
		t.Fatalf("car park IDs = %v, want %v", gotCarParks, wantCarParks)
	}

	emptyCarParks := toLiveState(modelLive.Snapshot{CarParks: mo.Some(carpark.TrustedFreeSpots{
		TrustedUntil: now.Add(time.Minute),
		CarParks:     map[carpark.ID]carpark.TrustedCarPark{},
	})}, now)
	if emptyCarParks.CarParks == nil || len(emptyCarParks.CarParks.CarParks) != 0 {
		t.Fatalf("empty car park state = %v, want present empty state", emptyCarParks.CarParks)
	}

	coordinateSnapshot := modelLive.Snapshot{Vehicles: mo.Some(movement.Movement{
		StartsAt:     now,
		TrustedUntil: now.Add(time.Minute),
		Vehicles: []movement.MovingVehicle{{Positions: []movement.MovingPosition{{
			Position: geo.Position{Longitude: 19.2601237, Latitude: 42.44},
		}}}},
	})}
	coordinateState := toLiveState(coordinateSnapshot, now)
	if coordinateState.Vehicles == nil {
		t.Fatal("rounded vehicle state is nil")
	}
	firstVehicle, hasVehicle := lo.First(coordinateState.Vehicles.Vehicles)
	if !hasVehicle {
		t.Fatal("rounded vehicle state is empty")
	}
	firstPosition, hasPosition := lo.First(firstVehicle.Positions)
	if !hasPosition {
		t.Fatal("rounded vehicle has no position")
	}
	if firstPosition.Longitude != 19.260124 {
		t.Fatalf("rounded vehicle position = %v, want longitude 19.260124", firstPosition)
	}
}

func TestCarParkMappingPreservesOptionalFields(t *testing.T) {
	now := time.Date(2026, 12, 15, 21, 18, 23, 900_000_000, time.UTC)
	testCases := []struct {
		name           string
		trustedCarPark carpark.TrustedCarPark
		want           *livev1.CarPark
	}{
		{
			name: "with name and rounded position",
			trustedCarPark: carpark.TrustedCarPark{
				FreeSpots: 306,
				Name:      mo.Some("G4 - Bazar"),
				Position:  mo.Some(geo.Position{Longitude: 19.2447354, Latitude: 42.4481266}),
			},
			want: &livev1.CarPark{
				Id: 5, FreeSpots: 306, Name: lo.ToPtr("G4 - Bazar"),
				Position: &livev1.Position{Longitude: 19.244735, Latitude: 42.448127},
			},
		},
		{
			name:           "without name and position",
			trustedCarPark: carpark.TrustedCarPark{FreeSpots: 306},
			want:           &livev1.CarPark{Id: 5, FreeSpots: 306},
		},
		{
			name:           "with name only",
			trustedCarPark: carpark.TrustedCarPark{FreeSpots: 306, Name: mo.Some("G4 - Bazar")},
			want:           &livev1.CarPark{Id: 5, FreeSpots: 306, Name: lo.ToPtr("G4 - Bazar")},
		},
		{
			name: "with position only",
			trustedCarPark: carpark.TrustedCarPark{
				FreeSpots: 306,
				Position:  mo.Some(geo.Position{Longitude: 19.244735, Latitude: 42.448127}),
			},
			want: &livev1.CarPark{
				Id: 5, FreeSpots: 306,
				Position: &livev1.Position{Longitude: 19.244735, Latitude: 42.448127},
			},
		},
	}
	for _, testCase := range testCases {
		t.Run(testCase.name, func(t *testing.T) {
			snapshot := modelLive.Snapshot{CarParks: mo.Some(carpark.TrustedFreeSpots{
				TrustedUntil: now.Add(time.Minute),
				CarParks:     map[carpark.ID]carpark.TrustedCarPark{5: testCase.trustedCarPark},
			})}
			got, hasCarPark := lo.First(toLiveState(snapshot, now).CarParks.CarParks)
			if !hasCarPark || !proto.Equal(got, testCase.want) {
				t.Fatalf("mapped car park = %v, want %v", got, testCase.want)
			}
		})
	}
}

func TestCarParkNameAndPositionFlowFromClientToLiveState(t *testing.T) {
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
	reportServer := newReportTestServer(t, secret, host.Accept)

	homeReport := checker.Check(context.Background())
	if err := liveservice.NewClient(reportServer.URL, secret).Send(context.Background(), homeReport); err != nil {
		t.Fatalf("send home report: %v", err)
	}
	saved, err := store.Load(context.Background())
	if err != nil {
		t.Fatalf("load saved state: %v", err)
	}
	got := toLiveState(liveService.Snapshot(saved.State, now), now).CarParks
	want := &livev1.CarParkState{
		TrustedUntil: timestamppb.New(time.Date(2026, 12, 15, 21, 19, 23, 0, time.UTC)),
		CarParks: []*livev1.CarPark{
			{Id: 5, FreeSpots: 306, Name: lo.ToPtr("G4 - Bazar"), Position: &livev1.Position{Longitude: 19.244735, Latitude: 42.448127}},
			{Id: 6, FreeSpots: 12, Name: lo.ToPtr("Outside")},
			{Id: 7, FreeSpots: 0},
		},
	}
	if !proto.Equal(got, want) {
		t.Errorf("mapped car parks = %v, want %v", got, want)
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

func (store *jsonRoundTripStore) SavedVersions(ctx context.Context) <-chan int64 {
	versions := make(chan int64)
	go func() {
		<-ctx.Done()
		close(versions)
	}()
	return versions
}
