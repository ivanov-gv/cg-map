//go:build realredis

package main

import (
	"bytes"
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"slices"
	"syscall"
	"testing"
	"time"

	"connectrpc.com/connect/v2"
	"connectrpc.com/connect/v2/connecthttp"
	livev1 "github.com/ivanov-gv/cg-map/services/backend/gen/cgmap/live/v1"
	"github.com/ivanov-gv/cg-map/services/backend/gen/cgmap/live/v1/livev1connect"
	"github.com/ivanov-gv/cg-map/services/backend/internal/client/liveservice"
	"github.com/ivanov-gv/cg-map/services/backend/internal/model/carpark"
	modelLive "github.com/ivanov-gv/cg-map/services/backend/internal/model/live"
	"github.com/samber/lo"
	"github.com/samber/mo"
	"google.golang.org/protobuf/proto"
)

const (
	infraConfigPathEnvironment = "ENCORE_INFRA_CONFIG_PATH"
	testServiceProcessEnv      = "CGMAP_ENCORE_TEST_SERVICE_PROCESS"
	testServiceSecretEnv       = "CGMAP_ENCORE_TEST_SECRET"
	testReportSecret           = "test-live-report-secret"
)

// TestMain requires the harness config so real-Redis SDK tests never start a user's Encore daemon.
func TestMain(testRunner *testing.M) {
	flag.Parse()
	listFlag := flag.Lookup("test.list")
	isListingTests := listFlag != nil && listFlag.Value.String() != ""
	if !isListingTests && os.Getenv(infraConfigPathEnvironment) == "" {
		_, _ = fmt.Fprintln(os.Stderr, "ENCORE_INFRA_CONFIG_PATH is required; run tools/test-with-redis.sh")
		os.Exit(1)
	}
	if os.Getenv(testServiceProcessEnv) == "1" {
		if err := run(os.Getenv(testServiceSecretEnv)); err != nil {
			_, _ = fmt.Fprintf(os.Stderr, "test service: %v\n", err)
			os.Exit(1)
		}
		os.Exit(0)
	}
	os.Exit(testRunner.Run())
}

// liveServiceProcess owns one child process and its captured output.
type liveServiceProcess struct {
	command *exec.Cmd
	url     string
	output  bytes.Buffer
	stopped bool
}

func TestTwoEncoreProcessesShareReportsAndRestoreMovement(t *testing.T) {
	resetStore(t)

	firstProcess := startLiveServiceProcess(t, testReportSecret)
	pageResponse, err := http.Get(firstProcess.url + "/live")
	if err != nil {
		t.Fatalf("get live test page: %v", err)
	}
	defer func() { _ = pageResponse.Body.Close() }()
	if pageResponse.StatusCode != http.StatusOK {
		t.Fatalf("live test page status = %d, want %d", pageResponse.StatusCode, http.StatusOK)
	}
	secondProcess := startLiveServiceProcess(t, testReportSecret)
	firstViewer := connectLiveViewer(t, firstProcess)
	secondViewer := connectLiveViewer(t, secondProcess)

	sentAt := time.Now()
	sendMovementReports(t, firstProcess.url)

	if got := submitReportCode(t, firstProcess.url, "wrong-secret"); got != connect.CodeUnauthenticated {
		t.Fatalf("wrong secret report code = %s, want unauthenticated", got)
	}

	firstMessage := readPopulatedLiveState(t, firstViewer)
	secondMessage := readPopulatedLiveState(t, secondViewer)
	if elapsed := time.Since(sentAt); elapsed >= 15*time.Second {
		t.Fatalf("second process viewer received state after %s, want delivery before 15s fallback", elapsed)
	}
	assertSameLiveParts(t, firstMessage, secondMessage)
	if got := len(firstMessage.Vehicles.Vehicles); got != 1 {
		t.Fatalf("vehicle count = %d, want 1", got)
	}
	wantVehicle, hasVehicle := lo.First(firstMessage.Vehicles.Vehicles)
	if !hasVehicle {
		t.Fatal("live state has no vehicle")
	}
	if wantVehicle.Id == "" {
		t.Fatal("reported vehicle has an empty id")
	}
	wantDirection := lastVehicleDirection(t, wantVehicle)

	stopLiveServiceProcess(t, firstProcess, firstViewer)
	stopLiveServiceProcess(t, secondProcess, secondViewer)
	assertMovementSurvivesRestart(t, firstMessage, wantVehicle, wantDirection)
}

// sendMovementReports sends two position samples and one car park report with the production client.
func sendMovementReports(t *testing.T, serviceURL string) {
	t.Helper()
	firstCheckedAt := time.Now().Add(-13 * time.Second)
	secondCheckedAt := firstCheckedAt.Add(13 * time.Second)
	freeSpots := 27
	firstReport := modelLive.Report{
		Vehicles: mo.Some(modelLive.VehicleReport{
			CheckedAt: firstCheckedAt,
			Rows:      []modelLive.UpstreamVehicle{{Route: "6A", Longitude: 19.26, Latitude: 42.44}},
		}),
		CarParks: mo.Some(carpark.Report{
			UpdatedAt: firstCheckedAt,
			CarParks:  []carpark.CarPark{{ID: 71, FreeSpots: mo.Some(freeSpots)}},
		}),
	}
	secondReport := modelLive.Report{Vehicles: mo.Some(modelLive.VehicleReport{
		CheckedAt: secondCheckedAt,
		Rows:      []modelLive.UpstreamVehicle{{Route: "6A", Longitude: 19.2603, Latitude: 42.44}},
	})}
	sender := liveservice.NewClient(serviceURL, testReportSecret)
	sendLiveReport(t, sender, firstReport)
	sendLiveReport(t, sender, secondReport)
}

// sendLiveReport posts one report with a bounded request context.
func sendLiveReport(t *testing.T, sender *liveservice.Client, report modelLive.Report) {
	t.Helper()
	requestContext, cancelRequest := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancelRequest()
	if err := sender.Send(requestContext, report); err != nil {
		t.Fatalf("send report with liveservice client: %v", err)
	}
}

// assertMovementSurvivesRestart checks both instances serve the persisted bus and car park state.
func assertMovementSurvivesRestart(t *testing.T, before *livev1.LiveState, wantVehicle *livev1.Vehicle, wantDirection float64) {
	t.Helper()
	restartedFirst := startLiveServiceProcess(t, testReportSecret)
	restartedSecond := startLiveServiceProcess(t, testReportSecret)
	restartedFirstViewer := connectLiveViewer(t, restartedFirst)
	restartedSecondViewer := connectLiveViewer(t, restartedSecond)
	restoredFirstMessage := readPopulatedLiveState(t, restartedFirstViewer)
	restoredSecondMessage := readPopulatedLiveState(t, restartedSecondViewer)
	assertSameLiveParts(t, restoredFirstMessage, restoredSecondMessage)
	if !proto.Equal(restoredFirstMessage.Vehicles, before.Vehicles) {
		t.Fatalf("vehicles after restart = %+v, want %+v", restoredFirstMessage.Vehicles, before.Vehicles)
	}
	if !proto.Equal(restoredFirstMessage.CarParks, before.CarParks) {
		t.Fatalf("car parks after restart = %+v, want %+v", restoredFirstMessage.CarParks, before.CarParks)
	}
	if got := len(restoredFirstMessage.Vehicles.Vehicles); got != 1 {
		t.Fatalf("vehicle count after restart = %d, want 1", got)
	}
	gotVehicle, hasVehicle := lo.First(restoredFirstMessage.Vehicles.Vehicles)
	if !hasVehicle {
		t.Fatal("restored live state has no vehicle")
	}
	if gotVehicle.Id != wantVehicle.Id {
		t.Errorf("vehicle id after restart = %q, want %q", gotVehicle.Id, wantVehicle.Id)
	}
	if gotDirection := lastVehicleDirection(t, gotVehicle); gotDirection != wantDirection {
		t.Errorf("vehicle direction after restart = %v, want %v", gotDirection, wantDirection)
	}

	stopLiveServiceProcess(t, restartedFirst, restartedFirstViewer)
	stopLiveServiceProcess(t, restartedSecond, restartedSecondViewer)
}

func TestEmptyReportSecretKeepsServiceHealthyAndRejectsReports(t *testing.T) {
	resetStore(t)
	process := startLiveServiceProcess(t, "")
	if got := submitReportCode(t, process.url, "any-secret"); got != connect.CodeUnauthenticated {
		t.Fatalf("empty secret report code = %s, want unauthenticated", got)
	}
	stopLiveServiceProcess(t, process, nil)
	if got := bytes.Count(process.output.Bytes(), []byte("LiveReportSecret is empty")); got != 1 {
		t.Errorf("empty secret log count = %d, want 1; output: %s", got, process.output.String())
	}
}

// startLiveServiceProcess starts the test binary as a service with an isolated listener.
func startLiveServiceProcess(t *testing.T, secret string) *liveServiceProcess {
	t.Helper()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("reserve service address: %v", err)
	}
	address := listener.Addr().String()
	if err := listener.Close(); err != nil {
		t.Fatalf("release service address: %v", err)
	}

	process := &liveServiceProcess{url: "http://" + address}
	process.command = exec.Command(os.Args[0])
	process.command.Env = append(os.Environ(),
		testServiceProcessEnv+"=1",
		testServiceSecretEnv+"="+secret,
		"ENCORE_LISTEN_ADDR="+address,
	)
	process.command.Stdout = &process.output
	process.command.Stderr = &process.output
	if err := process.command.Start(); err != nil {
		t.Fatalf("start Encore service process: %v", err)
	}
	t.Cleanup(func() { stopLiveServiceProcess(t, process, nil) })
	waitForLiveService(t, process)
	return process
}

// waitForLiveService waits for the child's health endpoint or reports its output.
func waitForLiveService(t *testing.T, process *liveServiceProcess) {
	t.Helper()
	client := &http.Client{Timeout: time.Second}
	deadline := time.Now().Add(10 * time.Second)
	var lastError error
	for time.Now().Before(deadline) {
		response, err := client.Get(process.url + "/healthz")
		if err == nil {
			_ = response.Body.Close()
			if response.StatusCode == http.StatusOK {
				return
			}
			lastError = fmt.Errorf("health status %d", response.StatusCode)
		} else {
			lastError = err
		}
		time.Sleep(50 * time.Millisecond)
	}
	stopLiveServiceProcess(t, process, nil)
	t.Fatalf("service did not become healthy: %v; output: %s", lastError, process.output.String())
}

// connectLiveViewer opens the production server-streaming RPC.
func connectLiveViewer(t *testing.T, process *liveServiceProcess) *livev1connect.LiveServiceWatchClientStream {
	t.Helper()
	viewerContext, cancelViewer := context.WithTimeout(t.Context(), 10*time.Second)
	client := livev1connect.NewLiveServiceClient(connect.NewClient(connecthttp.NewTransport(http.DefaultClient, process.url)))
	viewer, err := client.Watch(viewerContext, &livev1.WatchRequest{})
	if err != nil {
		cancelViewer()
		t.Fatalf("connect live stream: %v", err)
	}
	t.Cleanup(func() {
		cancelViewer()
		_ = viewer.Close()
	})
	return &viewer
}

// readPopulatedLiveState skips snapshots until car parks and a directional vehicle arrive.
func readPopulatedLiveState(t *testing.T, viewer *livev1connect.LiveServiceWatchClientStream) *livev1.LiveState {
	t.Helper()
	for {
		response, err := viewer.Receive()
		if err != nil {
			t.Fatalf("read live state: %v", err)
		}
		if response.State == nil {
			t.Fatal("live response has no state")
		}
		if response.State.Vehicles != nil && response.State.CarParks != nil && hasVehicleDirection(response.State) {
			return response.State
		}
	}
}

// hasVehicleDirection reports whether any vehicle position has a known direction.
func hasVehicleDirection(state *livev1.LiveState) bool {
	for _, vehicle := range state.Vehicles.Vehicles {
		for _, position := range vehicle.Positions {
			if position.DirectionDegrees != nil {
				return true
			}
		}
	}
	return false
}

// assertSameLiveParts checks the shared state without comparing per-message timestamps.
func assertSameLiveParts(t *testing.T, got, want *livev1.LiveState) {
	t.Helper()
	if !proto.Equal(got.Vehicles, want.Vehicles) {
		t.Errorf("vehicles = %+v, want %+v", got.Vehicles, want.Vehicles)
	}
	if !proto.Equal(got.CarParks, want.CarParks) {
		t.Errorf("car parks = %+v, want %+v", got.CarParks, want.CarParks)
	}
}

// lastVehicleDirection returns the latest known direction encoded in the stream positions.
func lastVehicleDirection(t *testing.T, vehicle *livev1.Vehicle) float64 {
	t.Helper()
	for _, position := range slices.Backward(vehicle.Positions) {
		if position.DirectionDegrees != nil {
			return *position.DirectionDegrees
		}
	}
	t.Fatalf("vehicle %q has no direction: %+v", vehicle.Id, vehicle.Positions)
	return 0
}

// submitReportCode returns the report endpoint's Connect code for an arbitrary secret.
func submitReportCode(t *testing.T, serviceURL, secret string) connect.Code {
	t.Helper()
	requestContext, cancelRequest := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancelRequest()
	requestContext, callInfo := connect.NewClientContext(requestContext)
	callInfo.RequestHeader().Set("Authorization", "Bearer "+secret)
	client := livev1connect.NewLiveServiceClient(connect.NewClient(connecthttp.NewTransport(
		&http.Client{Timeout: 5 * time.Second},
		serviceURL,
	)))
	_, err := client.SubmitReport(requestContext, &livev1.SubmitReportRequest{})
	return connect.CodeOf(err)
}

// stopLiveServiceProcess checks stream closure, sends SIGTERM, and waits for a clean exit.
func stopLiveServiceProcess(t *testing.T, process *liveServiceProcess, viewer *livev1connect.LiveServiceWatchClientStream) {
	t.Helper()
	if process.stopped {
		return
	}
	if err := process.command.Process.Signal(syscall.SIGTERM); err != nil && !errors.Is(err, os.ErrProcessDone) {
		t.Errorf("send SIGTERM to service: %v", err)
	}
	if viewer != nil {
		closeContext, cancelClose := context.WithTimeout(t.Context(), 10*time.Second)
		viewerClosed := make(chan error, 1)
		go func() {
			for {
				_, err := viewer.Receive()
				if err != nil {
					viewerClosed <- err
					return
				}
			}
		}()
		select {
		case err := <-viewerClosed:
			if !errors.Is(err, io.EOF) {
				t.Errorf("viewer stream error = %v, want EOF", err)
			}
		case <-closeContext.Done():
			t.Errorf("live viewer did not close: %v", closeContext.Err())
		}
		cancelClose()
	}

	processExit := make(chan error, 1)
	go func() { processExit <- process.command.Wait() }()
	select {
	case err := <-processExit:
		process.stopped = true
		if err != nil {
			t.Errorf("service exit = %v, want 0; output: %s", err, process.output.String())
		}
	case <-time.After(10 * time.Second):
		_ = process.command.Process.Kill()
		if processError := <-processExit; processError != nil {
			t.Logf("forced service exit after timeout: %v", processError)
		}
		process.stopped = true
		t.Errorf("service did not exit after SIGTERM; output: %s", process.output.String())
	}
}
