package live

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/ivanov-gv/cg-map/services/backend/internal/model/carpark"
	"github.com/ivanov-gv/cg-map/services/backend/internal/model/geo"
	modelLive "github.com/ivanov-gv/cg-map/services/backend/internal/model/live"
	"github.com/ivanov-gv/cg-map/services/backend/internal/model/movement"
	"github.com/ivanov-gv/cg-map/services/backend/internal/service/carparks"
	serviceLive "github.com/ivanov-gv/cg-map/services/backend/internal/service/live"
	"github.com/ivanov-gv/cg-map/services/backend/internal/service/routes"
	"github.com/samber/lo"
	"github.com/samber/mo"
)

func TestStreamHandlerBroadcastsCurrentMessageToViewers(t *testing.T) {
	broadcaster := newTestBroadcaster()
	defer broadcaster.Close()

	now := time.Now()
	broadcaster.Publish(streamTestState(now, 308))
	server := httptest.NewServer(NewStreamHandler(broadcaster))
	defer server.Close()

	firstViewer := dialStream(t, server.URL, nil)
	defer func() { _ = firstViewer.CloseNow() }()
	secondViewer := dialStream(t, server.URL, nil)
	defer func() { _ = secondViewer.CloseNow() }()

	firstMessage := readStreamMessage(t, firstViewer)
	secondMessage := readStreamMessage(t, secondViewer)
	assertSameLiveData(t, firstMessage, secondMessage)
	if firstMessage.Vehicles == nil || firstMessage.CarParks == nil {
		t.Fatalf("initial message = %+v, want vehicles and car parks", firstMessage)
	}

	broadcaster.Publish(streamTestState(time.Now(), 301))
	firstMessage = readStreamMessage(t, firstViewer)
	secondMessage = readStreamMessage(t, secondViewer)
	assertSameLiveData(t, firstMessage, secondMessage)
	firstFreeSpot, hasFreeSpot := lo.First(firstMessage.CarParks.FreeSpots)
	if !hasFreeSpot || firstFreeSpot.FreeSpots != 301 {
		t.Fatalf("broadcast car park count = %+v, want 301", firstMessage.CarParks.FreeSpots)
	}
}

func TestStreamHandlerSlowViewerDoesNotDelayOtherViewers(t *testing.T) {
	broadcaster := newTestBroadcaster()
	defer broadcaster.Close()
	server := httptest.NewServer(NewStreamHandler(broadcaster))
	defer server.Close()

	slowViewer := dialStreamWithSmallReceiveBuffer(t, server.URL)
	defer func() { _ = slowViewer.CloseNow() }()
	fastViewer := dialStream(t, server.URL, nil)
	defer func() { _ = fastViewer.CloseNow() }()
	fastViewer.SetReadLimit(2 << 20)
	readStreamMessage(t, slowViewer)
	readStreamMessage(t, fastViewer)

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

		message := readLargeStreamMessage(t, fastViewer)
		firstFreeSpot, hasFreeSpot := lo.First(message.CarParks.FreeSpots)
		if !hasFreeSpot || firstFreeSpot.FreeSpots != updateIndex {
			t.Fatalf("fast viewer car park count = %+v, want latest %d", message.CarParks.FreeSpots, updateIndex)
		}
	}
}

func TestStreamHandlerAllowsOtherOriginsAndClosesOnViewerData(t *testing.T) {
	broadcaster := newTestBroadcaster()
	defer broadcaster.Close()
	server := httptest.NewServer(NewStreamHandler(broadcaster))
	defer server.Close()

	viewer := dialStream(t, server.URL, http.Header{"Origin": {"https://another.example"}})
	defer func() { _ = viewer.CloseNow() }()
	readStreamMessage(t, viewer)

	if err := viewer.Write(context.Background(), websocket.MessageText, []byte(`{"ignored":true}`)); err != nil {
		t.Fatalf("send viewer data: %v", err)
	}
	readContext, cancelRead := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancelRead()
	_, _, err := viewer.Read(readContext)
	if got := websocket.CloseStatus(err); got != websocket.StatusPolicyViolation {
		t.Fatalf("viewer data close status = %v (err %v), want %v", got, err, websocket.StatusPolicyViolation)
	}
}

func TestStreamHandlerBroadcasterCloseSendsGoingAwayAndStops(t *testing.T) {
	broadcaster := newTestBroadcaster()
	handler := NewStreamHandler(broadcaster)
	handlerStopped := make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		handler.ServeHTTP(w, r)
		close(handlerStopped)
	}))
	defer server.Close()
	defer broadcaster.Close()

	viewer := dialStream(t, server.URL, nil)
	defer func() { _ = viewer.CloseNow() }()
	readStreamMessage(t, viewer)

	broadcaster.Close()
	readContext, cancelRead := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancelRead()
	_, _, err := viewer.Read(readContext)
	if got := websocket.CloseStatus(err); got != websocket.StatusGoingAway {
		t.Fatalf("broadcaster close status = %v (err %v), want %v", got, err, websocket.StatusGoingAway)
	}

	select {
	case <-handlerStopped:
	case <-time.After(2 * time.Second):
		t.Fatal("stream handler did not stop after broadcaster close")
	}
}

func TestStreamHandlerRequiresGETAndWebSocketUpgrade(t *testing.T) {
	broadcaster := newTestBroadcaster()
	defer broadcaster.Close()
	server := httptest.NewServer(NewStreamHandler(broadcaster))
	defer server.Close()

	getResponse, err := http.Get(server.URL)
	if err != nil {
		t.Fatalf("plain GET: %v", err)
	}
	_ = getResponse.Body.Close()
	if getResponse.StatusCode < http.StatusBadRequest || getResponse.StatusCode >= http.StatusInternalServerError {
		t.Fatalf("plain GET status = %d, want 4xx", getResponse.StatusCode)
	}

	postResponse, err := http.Post(server.URL, "text/plain", http.NoBody)
	if err != nil {
		t.Fatalf("POST: %v", err)
	}
	_ = postResponse.Body.Close()
	if postResponse.StatusCode != http.StatusMethodNotAllowed {
		t.Fatalf("POST status = %d, want %d", postResponse.StatusCode, http.StatusMethodNotAllowed)
	}
	if got := postResponse.Header.Get("Allow"); got != http.MethodGet {
		t.Fatalf("POST Allow header = %q, want %q", got, http.MethodGet)
	}
}

func TestStreamHandlerRejectsViewersOverLimitAndWrapsWaitError(t *testing.T) {
	broadcaster := newTestBroadcaster()
	defer broadcaster.Close()

	handler := NewStreamHandler(broadcaster)
	handler.maxViewers = 1
	server := httptest.NewServer(handler)
	defer server.Close()

	firstViewer := dialStream(t, server.URL, nil)
	defer func() { _ = firstViewer.CloseNow() }()
	readStreamMessage(t, firstViewer)

	expiredWaitContext, cancelExpiredWait := context.WithCancel(context.Background())
	cancelExpiredWait()
	waitErr := handler.Wait(expiredWaitContext)
	if !errors.Is(waitErr, context.Canceled) || !strings.Contains(waitErr.Error(), "ctx.Err") {
		t.Fatalf("Wait() error = %v, want ctx.Err wrapping context.Canceled", waitErr)
	}

	parsedURL, err := url.Parse(server.URL)
	if err != nil {
		t.Fatal(err)
	}
	parsedURL.Scheme = "ws"
	_, response, err := websocket.Dial(context.Background(), parsedURL.String(), nil)
	if err == nil {
		t.Fatal("second viewer upgraded despite the viewer limit")
	}
	if response == nil || response.StatusCode != http.StatusServiceUnavailable {
		t.Fatalf("second viewer response = %+v, error %v; want 503 before upgrade", response, err)
	}
	_ = response.Body.Close()

	_ = firstViewer.CloseNow()
	waitContext, cancelWait := context.WithTimeout(context.Background(), time.Second)
	defer cancelWait()
	if err := handler.Wait(waitContext); err != nil {
		t.Fatalf("wait for first viewer to leave: %v", err)
	}
	secondViewer := dialStream(t, server.URL, nil)
	defer func() { _ = secondViewer.CloseNow() }()
	readStreamMessage(t, secondViewer)
}

func TestStreamHandlerWaitsForConnectedViewer(t *testing.T) {
	broadcaster := newTestBroadcaster()
	defer broadcaster.Close()
	handler := NewStreamHandler(broadcaster)
	server := httptest.NewServer(handler)
	defer server.Close()

	viewer := dialStream(t, server.URL, nil)
	readStreamMessage(t, viewer)

	waitContext, cancelWait := context.WithTimeout(context.Background(), 20*time.Millisecond)
	defer cancelWait()
	if err := handler.Wait(waitContext); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("Wait() with connected viewer = %v, want context deadline", err)
	}

	_ = viewer.CloseNow()
	finishedContext, cancelFinished := context.WithTimeout(context.Background(), time.Second)
	defer cancelFinished()
	if err := handler.Wait(finishedContext); err != nil {
		t.Fatalf("Wait() after viewer disconnect: %v", err)
	}
}

func newTestBroadcaster() *serviceLive.Broadcaster {
	return serviceLive.NewBroadcaster(serviceLive.NewService(routes.NewNetwork(nil), carparks.NewService()))
}

func dialStream(t *testing.T, serverURL string, headers http.Header) *websocket.Conn {
	t.Helper()
	parsedURL, err := url.Parse(serverURL)
	if err != nil {
		t.Fatal(err)
	}
	parsedURL.Scheme = "ws"
	//nolint:bodyclose // websocket.Dial owns its handshake response body.
	connection, _, err := websocket.Dial(context.Background(), parsedURL.String(), &websocket.DialOptions{HTTPHeader: headers})
	if err != nil {
		t.Fatalf("dial stream: %v", err)
	}
	return connection
}

func dialStreamWithSmallReceiveBuffer(t *testing.T, serverURL string) *websocket.Conn {
	t.Helper()
	parsedURL, err := url.Parse(serverURL)
	if err != nil {
		t.Fatal(err)
	}
	parsedURL.Scheme = "ws"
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
	client := &http.Client{Transport: transport}
	//nolint:bodyclose // websocket.Dial owns its handshake response body.
	connection, _, err := websocket.Dial(context.Background(), parsedURL.String(), &websocket.DialOptions{HTTPClient: client})
	if err != nil {
		t.Fatalf("dial slow stream: %v", err)
	}
	return connection
}

func readStreamMessage(t *testing.T, connection *websocket.Conn) Message {
	t.Helper()
	readContext, cancelRead := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancelRead()
	_, data, err := connection.Read(readContext)
	if err != nil {
		t.Fatalf("read stream message: %v", err)
	}
	var message Message
	if err := json.Unmarshal(data, &message); err != nil {
		t.Fatalf("decode stream message: %v", err)
	}
	return message
}

func readLargeStreamMessage(t *testing.T, connection *websocket.Conn) Message {
	t.Helper()
	readContext, cancelRead := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancelRead()
	_, data, err := connection.Read(readContext)
	if err != nil {
		t.Fatalf("read large stream message: %v", err)
	}
	var message Message
	if err := json.Unmarshal(data, &message); err != nil {
		t.Fatalf("decode large stream message: %v", err)
	}
	return message
}

func assertSameLiveData(t *testing.T, got, want Message) {
	t.Helper()
	haveSameLiveData := reflect.DeepEqual(got.Vehicles, want.Vehicles) && reflect.DeepEqual(got.CarParks, want.CarParks)
	if !haveSameLiveData {
		t.Fatalf("viewer data differs: got (%+v, %+v), want (%+v, %+v)", got.Vehicles, got.CarParks, want.Vehicles, want.CarParks)
	}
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
