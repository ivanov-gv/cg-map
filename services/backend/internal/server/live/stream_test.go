package live

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"connectrpc.com/connect/v2"
	"connectrpc.com/connect/v2/connecthttp"
	livev1 "github.com/ivanov-gv/cg-map/services/backend/gen/cgmap/live/v1"
	"github.com/ivanov-gv/cg-map/services/backend/gen/cgmap/live/v1/livev1connect"
	"github.com/ivanov-gv/cg-map/services/backend/internal/model/carpark"
	"github.com/ivanov-gv/cg-map/services/backend/internal/model/geo"
	modelLive "github.com/ivanov-gv/cg-map/services/backend/internal/model/live"
	"github.com/ivanov-gv/cg-map/services/backend/internal/model/movement"
	"github.com/ivanov-gv/cg-map/services/backend/internal/service/carparks"
	serviceLive "github.com/ivanov-gv/cg-map/services/backend/internal/service/live"
	"github.com/ivanov-gv/cg-map/services/backend/internal/service/routes"
	"github.com/samber/lo"
	"github.com/samber/mo"
	"google.golang.org/protobuf/proto"
)

func TestWatchHandlerBroadcastsCurrentStateAndUpdates(t *testing.T) {
	broadcaster := newTestBroadcaster()
	defer broadcaster.Close()

	firstPublishedAt := time.Now()
	broadcaster.Publish(streamTestState(firstPublishedAt, 308))
	server := newWatchTestServer(t, broadcaster)
	client := newWatchClient(server.URL, server.Client())

	firstSentAtStart := time.Now()
	watchContext, cancelFirstViewer := context.WithTimeout(t.Context(), 30*time.Second)
	watchContext, callInfo := connect.NewClientContext(watchContext)
	firstViewer, err := client.Watch(watchContext, &livev1.WatchRequest{})
	if err != nil {
		t.Fatalf("open Watch: %v", err)
	}
	t.Cleanup(func() {
		cancelFirstViewer()
		_ = firstViewer.Close()
	})
	firstMessage := readWatchState(t, firstViewer)
	firstSentAtEnd := time.Now()
	assertSentAtWithin(t, firstMessage, firstSentAtStart, firstSentAtEnd)
	if firstMessage.Vehicles == nil || firstMessage.CarParks == nil {
		t.Fatalf("initial state = %v, want vehicles and car parks", firstMessage)
	}
	if got := callInfo.ResponseHeader().Get("Cache-Control"); got != "no-store" {
		t.Fatalf("Watch Cache-Control = %q, want no-store", got)
	}

	secondViewer, _ := openWatch(t, client)
	secondMessage := readWatchState(t, secondViewer)
	assertSameLiveParts(t, firstMessage, secondMessage)

	updateStartedAt := time.Now()
	broadcaster.Publish(streamTestState(time.Now(), 301))
	firstMessage = readWatchState(t, firstViewer)
	secondMessage = readWatchState(t, secondViewer)
	updateFinishedAt := time.Now()
	assertSentAtWithin(t, firstMessage, updateStartedAt, updateFinishedAt)
	assertSameLiveParts(t, firstMessage, secondMessage)
	firstCarPark, hasCarPark := lo.First(firstMessage.CarParks.CarParks)
	if !hasCarPark || firstCarPark.FreeSpots != 301 {
		t.Fatalf("broadcast car park count = %v, want 301", firstMessage.CarParks.CarParks)
	}
}

func TestWatchHandlerSlowViewerDoesNotDelayOtherViewers(t *testing.T) {
	broadcaster := newTestBroadcaster()
	defer broadcaster.Close()
	server := newWatchTestServer(t, broadcaster)

	slowViewer, _ := openWatch(t, newWatchClient(server.URL, newSmallReadBufferClient(t)))
	fastViewer, _ := openWatch(t, newWatchClient(server.URL, server.Client()))
	readWatchState(t, slowViewer)
	readWatchState(t, fastViewer)

	largeState := largeStreamTestState(time.Now())
	for updateIndex := range 16 {
		freeSpots := updateIndex
		updateState := largeState
		updateState.LastCarPark = mo.Some(carpark.Report{
			UpdatedAt: time.Now(),
			CarParks:  []carpark.CarPark{{ID: 5, FreeSpots: mo.Some(freeSpots)}},
		})

		publishFinished := make(chan struct{})
		go func() {
			broadcaster.Publish(updateState)
			close(publishFinished)
		}()
		select {
		case <-publishFinished:
		case <-time.After(5 * time.Second):
			t.Fatal("Publish waited for the slow viewer")
		}

		state := readWatchState(t, fastViewer)
		firstCarPark, hasCarPark := lo.First(state.CarParks.CarParks)
		if !hasCarPark || firstCarPark.FreeSpots != int32(updateIndex) {
			t.Fatalf("fast viewer car park count = %v, want %d", state.CarParks.CarParks, updateIndex)
		}
	}
}

func TestWatchHandlerBroadcastsExpiredState(t *testing.T) {
	broadcaster := newTestBroadcaster()
	defer broadcaster.Close()

	now := time.Now()
	broadcaster.Publish(streamTestState(now, 308))
	server := newWatchTestServer(t, broadcaster)
	viewer, _ := openWatch(t, newWatchClient(server.URL, server.Client()))

	initialState := readWatchState(t, viewer)
	if initialState.Vehicles == nil || initialState.CarParks == nil {
		t.Fatalf("initial state = %v, want vehicles and car parks", initialState)
	}
	expiredReport := streamTestState(now, 271)
	expiredReport.LastMovement.TrustedUntil = now.Add(-time.Second)
	broadcaster.Publish(expiredReport)
	expiredState := readWatchState(t, viewer)
	if expiredState.Vehicles != nil || expiredState.CarParks == nil {
		t.Fatalf("expired state = %v, want car parks only", expiredState)
	}
}

func TestWatchHandlerBroadcasterCloseEndsViewers(t *testing.T) {
	broadcaster := newTestBroadcaster()
	handler := NewHandler(broadcaster, mo.None[ReportPart](), NewNoopRecorder())
	server := newWatchTestServerWithHandler(t, handler)
	defer broadcaster.Close()
	viewer, _ := openWatch(t, newWatchClient(server.URL, server.Client()))
	readWatchState(t, viewer)

	broadcaster.Close()
	if _, err := viewer.Receive(); !errors.Is(err, io.EOF) {
		t.Fatalf("watch Receive after broadcaster close = %v, want EOF", err)
	}
	waitContext, cancelWait := context.WithTimeout(context.Background(), time.Second)
	defer cancelWait()
	if err := handler.Wait(waitContext); err != nil {
		t.Fatalf("Wait after broadcaster close: %v", err)
	}
}

func TestWatchHandlerRecordsStreamLifecycle(t *testing.T) {
	broadcaster := newTestBroadcaster()
	defer broadcaster.Close()
	broadcaster.Publish(streamTestState(time.Now(), 308))

	recorder := &recordingRecorder{}
	handler := NewHandler(broadcaster, mo.None[ReportPart](), recorder)
	server := newWatchTestServerWithHandler(t, handler)
	viewer, cancelViewer := openWatch(t, newWatchClient(server.URL, server.Client()))
	readWatchState(t, viewer)

	broadcaster.Publish(streamTestState(time.Now(), 301))
	readWatchState(t, viewer)
	cancelViewer()

	waitContext, cancelWait := context.WithTimeout(t.Context(), time.Second)
	defer cancelWait()
	if err := handler.Wait(waitContext); err != nil {
		t.Fatalf("handler.Wait [after stream closed]: %v", err)
	}

	events := recorder.snapshot()
	if events.streamsOpened != 1 || events.statesSent != 2 || events.streamsClosed != 1 {
		t.Fatalf(
			"stream events = opened %d, sent %d, closed %d; want 1, 2, 1",
			events.streamsOpened,
			events.statesSent,
			events.streamsClosed,
		)
	}
}

func TestWatchHandlerRejectsViewersOverLimitAndWrapsWaitError(t *testing.T) {
	broadcaster := newTestBroadcaster()
	defer broadcaster.Close()

	recorder := &recordingRecorder{}
	handler := NewHandler(broadcaster, mo.None[ReportPart](), recorder)
	handler.maxViewers = 1
	server := newWatchTestServerWithHandler(t, handler)
	client := newWatchClient(server.URL, server.Client())
	firstViewer, cancelFirstViewer := openWatch(t, client)
	readWatchState(t, firstViewer)

	expiredWaitContext, cancelExpiredWait := context.WithCancel(context.Background())
	cancelExpiredWait()
	waitErr := handler.Wait(expiredWaitContext)
	if !errors.Is(waitErr, context.Canceled) {
		t.Fatalf("Wait() error = %v, want context.Canceled", waitErr)
	}
	if !strings.Contains(waitErr.Error(), "ctx.Err [phase='before wait']") {
		t.Fatalf("Wait() error = %v, want pre-wait context", waitErr)
	}

	secondViewer, err := client.Watch(context.Background(), &livev1.WatchRequest{})
	if err == nil {
		_, err = secondViewer.Receive()
		_ = secondViewer.Close()
	}
	if connect.CodeOf(err) != connect.CodeResourceExhausted {
		t.Fatalf("second viewer error = %v, want resource exhausted", err)
	}
	if got := recorder.snapshot().streamsRefused; got != 1 {
		t.Errorf("refused streams [viewer limit] = %d, want 1", got)
	}

	cancelFirstViewer()
	waitContext, cancelWait := context.WithTimeout(context.Background(), time.Second)
	defer cancelWait()
	if err := handler.Wait(waitContext); err != nil {
		t.Fatalf("wait for first viewer to leave: %v", err)
	}
	allowedViewer, _ := openWatch(t, client)
	readWatchState(t, allowedViewer)
}

func TestWatchHandlerWaitsForConnectedViewer(t *testing.T) {
	broadcaster := newTestBroadcaster()
	defer broadcaster.Close()
	handler := NewHandler(broadcaster, mo.None[ReportPart](), NewNoopRecorder())
	server := newWatchTestServerWithHandler(t, handler)
	viewer, cancelViewer := openWatch(t, newWatchClient(server.URL, server.Client()))
	readWatchState(t, viewer)

	waitContext, cancelWait := context.WithTimeout(context.Background(), 20*time.Millisecond)
	defer cancelWait()
	waitErr := handler.Wait(waitContext)
	if !errors.Is(waitErr, context.DeadlineExceeded) {
		t.Fatalf("Wait() with connected viewer = %v, want context deadline", waitErr)
	}
	if !strings.Contains(waitErr.Error(), "ctx.Err [phase='waiting for Watch handlers']") {
		t.Fatalf("Wait() error = %v, want waiting context", waitErr)
	}

	cancelViewer()
	finishedContext, cancelFinished := context.WithTimeout(context.Background(), time.Second)
	defer cancelFinished()
	if err := handler.Wait(finishedContext); err != nil {
		t.Fatalf("Wait() after viewer disconnect: %v", err)
	}
}

func newTestBroadcaster() *serviceLive.Broadcaster {
	return serviceLive.NewBroadcaster(serviceLive.NewService(routes.NewNetwork(nil), carparks.NewService()))
}

func newWatchTestServer(t *testing.T, broadcaster *serviceLive.Broadcaster) *httptest.Server {
	t.Helper()
	handler := NewHandler(broadcaster, mo.None[ReportPart](), NewNoopRecorder())
	return newWatchTestServerWithHandler(t, handler)
}

func newWatchTestServerWithHandler(t *testing.T, handler *Handler) *httptest.Server {
	t.Helper()
	connectServer := connect.NewServer(handler.ReportInterceptor())
	livev1connect.RegisterLiveServiceHandler(connectServer, handler)
	routes := http.NewServeMux()
	connecthttp.Mount(routes, connectServer)
	server := httptest.NewServer(routes)
	t.Cleanup(server.Close)
	return server
}

func newWatchClient(serverURL string, httpClient *http.Client) livev1connect.LiveServiceClient {
	client := connect.NewClient(connecthttp.NewTransport(httpClient, serverURL))
	return livev1connect.NewLiveServiceClient(client)
}

func openWatch(t *testing.T, client livev1connect.LiveServiceClient) (livev1connect.LiveServiceWatchClientStream, context.CancelFunc) {
	t.Helper()
	watchContext, cancelWatch := context.WithTimeout(t.Context(), 30*time.Second)
	viewer, err := client.Watch(watchContext, &livev1.WatchRequest{})
	if err != nil {
		cancelWatch()
		t.Fatalf("open Watch: %v", err)
	}
	t.Cleanup(func() {
		cancelWatch()
		_ = viewer.Close()
	})
	return viewer, cancelWatch
}

func readWatchState(t *testing.T, viewer livev1connect.LiveServiceWatchClientStream) *livev1.LiveState {
	t.Helper()
	response, err := viewer.Receive()
	if err != nil {
		t.Fatalf("receive Watch response: %v", err)
	}
	if response.State == nil {
		t.Fatal("Watch response state is nil")
	}
	return response.State
}

func assertSentAtWithin(t *testing.T, state *livev1.LiveState, startedAt, finishedAt time.Time) {
	t.Helper()
	if state.SentAt == nil || !state.SentAt.IsValid() {
		t.Fatalf("sent_at = %v, want a valid timestamp", state.SentAt)
	}
	sentAt := state.SentAt.AsTime()
	if sentAt.Before(startedAt) || sentAt.After(finishedAt) {
		t.Fatalf("sent_at = %s, want between %s and %s", sentAt, startedAt, finishedAt)
	}
}

func assertSameLiveParts(t *testing.T, got, want *livev1.LiveState) {
	t.Helper()
	if !proto.Equal(got.Vehicles, want.Vehicles) || !proto.Equal(got.CarParks, want.CarParks) {
		t.Fatalf("live parts differ: got (%v, %v), want (%v, %v)", got.Vehicles, got.CarParks, want.Vehicles, want.CarParks)
	}
}

func newSmallReadBufferClient(t *testing.T) *http.Client {
	t.Helper()
	transport := &http.Transport{DialContext: func(ctx context.Context, network, address string) (net.Conn, error) {
		connection, err := (&net.Dialer{}).DialContext(ctx, network, address)
		if err != nil {
			return nil, err
		}
		tcpConnection, isTCP := connection.(*net.TCPConn)
		if isTCP {
			if err := tcpConnection.SetReadBuffer(4096); err != nil {
				_ = connection.Close()
				return nil, err
			}
		}
		return connection, nil
	}}
	t.Cleanup(transport.CloseIdleConnections)
	return &http.Client{Transport: transport}
}

func streamTestState(now time.Time, freeSpots int) modelLive.State {
	return modelLive.State{
		LastMovement: movement.Movement{
			StartsAt:     now,
			TrustedUntil: now.Add(time.Minute),
			Vehicles: []movement.MovingVehicle{{
				ID:   "vehicle-1",
				Line: "6A",
				Positions: []movement.MovingPosition{{
					Position: geo.Position{Longitude: 19.26, Latitude: 42.44},
				}},
			}},
		},
		LastCarPark: mo.Some(carpark.Report{
			UpdatedAt: now,
			CarParks: []carpark.CarPark{{
				ID:        5,
				FreeSpots: mo.Some(freeSpots),
			}},
		}),
	}
}

func largeStreamTestState(now time.Time) modelLive.State {
	state := streamTestState(now, 0)
	positions := make([]movement.MovingPosition, 62)
	for positionIndex := range positions {
		positions[positionIndex] = movement.MovingPosition{
			Position: geo.Position{
				Longitude: 19.26 + float64(positionIndex)*0.000001,
				Latitude:  42.44,
			},
		}
	}
	state.LastMovement.Vehicles = make([]movement.MovingVehicle, 400)
	for vehicleIndex := range state.LastMovement.Vehicles {
		state.LastMovement.Vehicles[vehicleIndex] = movement.MovingVehicle{
			ID:        fmt.Sprintf("vehicle-%d", vehicleIndex),
			Line:      "6A",
			Positions: positions,
		}
	}
	return state
}
