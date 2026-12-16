package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"reflect"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/ivanov-gv/cg-map/services/backend/internal/client/liveservice"
	"github.com/ivanov-gv/cg-map/services/backend/internal/service/carparks"
	serviceLive "github.com/ivanov-gv/cg-map/services/backend/internal/service/live"
	"github.com/ivanov-gv/cg-map/services/backend/internal/service/vehicles"
)

const (
	testReportSecret = "test-live-report-secret"
	reportPath       = "/api/v1/live/reports"
	streamPath       = "/api/v1/live"
)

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
		t.Fatalf("get live page: %v", err)
	}
	defer func() { _ = pageResponse.Body.Close() }()
	if pageResponse.StatusCode != http.StatusOK {
		t.Fatalf("live page status = %d, want %d", pageResponse.StatusCode, http.StatusOK)
	}
	if got := pageResponse.Header.Get("Content-Type"); got != "text/html; charset=utf-8" {
		t.Fatalf("live page Content-Type = %q", got)
	}
	if got := pageResponse.Header.Get("Cache-Control"); got != "no-cache" {
		t.Fatalf("live page Cache-Control = %q", got)
	}
	pageBody, err := io.ReadAll(pageResponse.Body)
	if err != nil {
		t.Fatalf("read live page: %v", err)
	}
	if !strings.Contains(string(pageBody), "<title>Live stream</title>") {
		t.Fatal("live page body does not contain its title")
	}
	secondProcess := startLiveServiceProcess(t, testReportSecret)
	firstViewer := connectLiveViewer(t, firstProcess)
	secondViewer := connectLiveViewer(t, secondProcess)

	sendMovementReports(t, firstProcess.url)

	if got := postReportStatus(t, firstProcess.url, "wrong-secret"); got != http.StatusUnauthorized {
		t.Fatalf("wrong secret status = %d, want %d", got, http.StatusUnauthorized)
	}

	firstMessage := readPopulatedLiveMessage(t, firstViewer)
	secondMessage := readPopulatedLiveMessage(t, secondViewer)
	assertSameLiveParts(t, firstMessage, secondMessage)
	if got := len(firstMessage.Vehicles.Items); got != 1 {
		t.Fatalf("vehicle count = %d, want 1", got)
	}
	wantVehicle := firstMessage.Vehicles.Items[0]
	if wantVehicle.ID == "" {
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
	firstReport := serviceLive.Report{
		Vehicles: &serviceLive.VehicleReport{
			CheckedAt: firstCheckedAt,
			Rows:      []vehicles.UpstreamVehicle{{Route: "6A", Longitude: 19.26, Latitude: 42.44}},
		},
		CarParks: &carparks.Report{
			UpdatedAt: firstCheckedAt,
			CarParks:  []carparks.CarPark{{ID: 71, FreeSpots: &freeSpots}},
		},
	}
	secondReport := serviceLive.Report{Vehicles: &serviceLive.VehicleReport{
		CheckedAt: secondCheckedAt,
		Rows:      []vehicles.UpstreamVehicle{{Route: "6A", Longitude: 19.2603, Latitude: 42.44}},
	}}
	sender := liveservice.NewClient(serviceURL, testReportSecret)
	sendLiveReport(t, sender, firstReport)
	sendLiveReport(t, sender, secondReport)
}

// sendLiveReport posts one report with a bounded request context.
func sendLiveReport(t *testing.T, sender *liveservice.Client, report serviceLive.Report) {
	t.Helper()
	requestContext, cancelRequest := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancelRequest()
	if err := sender.Send(requestContext, report); err != nil {
		t.Fatalf("send report with liveservice client: %v", err)
	}
}

// assertMovementSurvivesRestart checks both instances serve the persisted bus and car park state.
func assertMovementSurvivesRestart(t *testing.T, before serviceLive.Message, wantVehicle serviceLive.VehicleItem, wantDirection float64) {
	t.Helper()
	restartedFirst := startLiveServiceProcess(t, testReportSecret)
	restartedSecond := startLiveServiceProcess(t, testReportSecret)
	restartedFirstViewer := connectLiveViewer(t, restartedFirst)
	restartedSecondViewer := connectLiveViewer(t, restartedSecond)
	restoredFirstMessage := readPopulatedLiveMessage(t, restartedFirstViewer)
	restoredSecondMessage := readPopulatedLiveMessage(t, restartedSecondViewer)
	assertSameLiveParts(t, restoredFirstMessage, restoredSecondMessage)
	if !reflect.DeepEqual(restoredFirstMessage.Vehicles, before.Vehicles) {
		t.Fatalf("vehicles after restart = %+v, want %+v", restoredFirstMessage.Vehicles, before.Vehicles)
	}
	if !reflect.DeepEqual(restoredFirstMessage.CarParks, before.CarParks) {
		t.Fatalf("car parks after restart = %+v, want %+v", restoredFirstMessage.CarParks, before.CarParks)
	}
	if got := len(restoredFirstMessage.Vehicles.Items); got != 1 {
		t.Fatalf("vehicle count after restart = %d, want 1", got)
	}
	gotVehicle := restoredFirstMessage.Vehicles.Items[0]
	if gotVehicle.ID != wantVehicle.ID {
		t.Errorf("vehicle id after restart = %q, want %q", gotVehicle.ID, wantVehicle.ID)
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
	if got := postReportStatus(t, process.url, "any-secret"); got != http.StatusUnauthorized {
		t.Fatalf("empty secret status = %d, want %d", got, http.StatusUnauthorized)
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

// connectLiveViewer opens the production live stream with the existing WebSocket client.
func connectLiveViewer(t *testing.T, process *liveServiceProcess) *websocket.Conn {
	t.Helper()
	viewerContext, cancelViewer := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancelViewer()
	viewerURL := "ws" + strings.TrimPrefix(process.url, "http") + streamPath
	viewer, response, err := websocket.Dial(viewerContext, viewerURL, nil)
	if err != nil {
		if response != nil {
			_ = response.Body.Close()
		}
		t.Fatalf("connect live stream: %v", err)
	}
	t.Cleanup(func() { _ = viewer.CloseNow() })
	return viewer
}

// readPopulatedLiveMessage skips snapshots until car parks and a directional vehicle arrive.
func readPopulatedLiveMessage(t *testing.T, viewer *websocket.Conn) serviceLive.Message {
	t.Helper()
	readContext, cancelRead := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancelRead()
	for {
		_, messageBytes, err := viewer.Read(readContext)
		if err != nil {
			t.Fatalf("read live message: %v", err)
		}
		var message serviceLive.Message
		if err := json.Unmarshal(messageBytes, &message); err != nil {
			t.Fatalf("decode live message: %v", err)
		}
		if message.Vehicles != nil && message.CarParks != nil && hasVehicleDirection(message) {
			return message
		}
	}
}

// hasVehicleDirection reports whether any vehicle position has a known direction.
func hasVehicleDirection(message serviceLive.Message) bool {
	for _, vehicle := range message.Vehicles.Items {
		for _, position := range vehicle.Positions {
			if _, isKnown := position[2].(float64); isKnown {
				return true
			}
		}
	}
	return false
}

// assertSameLiveParts checks the shared state without comparing per-message timestamps.
func assertSameLiveParts(t *testing.T, got, want serviceLive.Message) {
	t.Helper()
	if !reflect.DeepEqual(got.Vehicles, want.Vehicles) {
		t.Errorf("vehicles = %+v, want %+v", got.Vehicles, want.Vehicles)
	}
	if !reflect.DeepEqual(got.CarParks, want.CarParks) {
		t.Errorf("car parks = %+v, want %+v", got.CarParks, want.CarParks)
	}
}

// lastVehicleDirection returns the latest known direction encoded in the stream positions.
func lastVehicleDirection(t *testing.T, vehicle serviceLive.VehicleItem) float64 {
	t.Helper()
	for positionIndex := len(vehicle.Positions) - 1; positionIndex >= 0; positionIndex-- {
		if direction, isKnown := vehicle.Positions[positionIndex][2].(float64); isKnown {
			return direction
		}
	}
	t.Fatalf("vehicle %q has no direction: %+v", vehicle.ID, vehicle.Positions)
	return 0
}

// postReportStatus returns the report endpoint's status for an arbitrary bearer secret.
func postReportStatus(t *testing.T, serviceURL, secret string) int {
	t.Helper()
	requestContext, cancelRequest := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancelRequest()
	request, err := http.NewRequestWithContext(requestContext, http.MethodPost, serviceURL+reportPath, strings.NewReader("{}"))
	if err != nil {
		t.Fatalf("create report request: %v", err)
	}
	request.Header.Set("Authorization", "Bearer "+secret)
	response, err := (&http.Client{Timeout: 5 * time.Second}).Do(request)
	if err != nil {
		t.Fatalf("send report request: %v", err)
	}
	_ = response.Body.Close()
	return response.StatusCode
}

// stopLiveServiceProcess checks stream closure, sends SIGTERM, and waits for a clean exit.
func stopLiveServiceProcess(t *testing.T, process *liveServiceProcess, viewer *websocket.Conn) {
	t.Helper()
	if process.stopped {
		return
	}
	if err := process.command.Process.Signal(syscall.SIGTERM); err != nil && !errors.Is(err, os.ErrProcessDone) {
		t.Errorf("send SIGTERM to service: %v", err)
	}
	if viewer != nil {
		closeContext, cancelClose := context.WithTimeout(t.Context(), 10*time.Second)
		for {
			_, _, err := viewer.Read(closeContext)
			if err == nil {
				continue
			}
			if status := websocket.CloseStatus(err); status != websocket.StatusGoingAway {
				t.Errorf("viewer close status = %d (err %v), want %d", status, err, websocket.StatusGoingAway)
			}
			break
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
