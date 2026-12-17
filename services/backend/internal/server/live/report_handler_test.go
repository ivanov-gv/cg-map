package live

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
	"time"

	generatedRoutes "github.com/ivanov-gv/cg-map/services/backend/gen/routes"
	"github.com/ivanov-gv/cg-map/services/backend/internal/model/carpark"
	modelLive "github.com/ivanov-gv/cg-map/services/backend/internal/model/live"
	"github.com/ivanov-gv/cg-map/services/backend/internal/service/carparks"
	serviceLive "github.com/ivanov-gv/cg-map/services/backend/internal/service/live"
	routeService "github.com/ivanov-gv/cg-map/services/backend/internal/service/routes"
	"github.com/samber/lo"
	"github.com/samber/mo"
)

type readCountingBody struct {
	reader io.Reader
	reads  int
}

func (body *readCountingBody) Read(contents []byte) (int, error) {
	body.reads++
	return body.reader.Read(contents)
}

func (body *readCountingBody) Close() error { return nil }

func TestReportHandlerRefusesInvalidSecretsWithoutReadingBody(t *testing.T) {
	testCases := []struct {
		name             string
		configuredSecret string
		authorization    string
	}{
		{name: "wrong", configuredSecret: "correct", authorization: "Bearer incorrect"},
		{name: "missing", configuredSecret: "correct"},
		{name: "empty configured secret", authorization: "Bearer correct"},
	}

	for _, testCase := range testCases {
		t.Run(testCase.name, func(t *testing.T) {
			acceptCalls := 0
			handler := NewReportHandler(testCase.configuredSecret, func(context.Context, modelLive.Report) error {
				acceptCalls++
				return nil
			})
			request := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(`{"vehicles":null}`))
			body := &readCountingBody{reader: request.Body}
			request.Body = body
			if testCase.authorization != "" {
				request.Header.Set("Authorization", testCase.authorization)
			}
			response := httptest.NewRecorder()

			handler.ServeHTTP(response, request)

			if response.Code != http.StatusUnauthorized {
				t.Errorf("status = %d, want %d", response.Code, http.StatusUnauthorized)
			}
			if body.reads != 0 {
				t.Errorf("unauthorized request body read %d times, want none", body.reads)
			}
			if acceptCalls != 0 {
				t.Errorf("accept called %d times, want none", acceptCalls)
			}
		})
	}
}

func TestReportHandlerRejectsInvalidBodies(t *testing.T) {
	testCases := []struct {
		name       string
		body       string
		wantStatus int
	}{
		{name: "too large", body: strings.Repeat(" ", maxReportBodyBytes+1), wantStatus: http.StatusRequestEntityTooLarge},
		{name: "two JSON values", body: `{} {}`, wantStatus: http.StatusBadRequest},
		{name: "empty body", body: "", wantStatus: http.StatusBadRequest},
	}

	for _, testCase := range testCases {
		t.Run(testCase.name, func(t *testing.T) {
			acceptCalls := 0
			handler := NewReportHandler("correct", func(context.Context, modelLive.Report) error {
				acceptCalls++
				return nil
			})
			request := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(testCase.body))
			request.Header.Set("Authorization", "Bearer correct")
			response := httptest.NewRecorder()

			handler.ServeHTTP(response, request)

			if response.Code != testCase.wantStatus {
				t.Errorf("status = %d, want %d", response.Code, testCase.wantStatus)
			}
			if acceptCalls != 0 {
				t.Errorf("accept called %d times for invalid body, want none", acceptCalls)
			}
		})
	}
}

func TestReportHandlerLogsDecodeErrorWithoutRequestBody(t *testing.T) {
	var logOutput bytes.Buffer
	originalLogOutput := log.Writer()
	log.SetOutput(&logOutput)
	t.Cleanup(func() { log.SetOutput(originalLogOutput) })

	body := `{"token":"private-value"`
	handler := NewReportHandler("correct", func(context.Context, modelLive.Report) error { return nil })
	request := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(body))
	request.Header.Set("Authorization", "Bearer correct")
	response := httptest.NewRecorder()

	handler.ServeHTTP(response, request)

	if response.Code != http.StatusBadRequest {
		t.Errorf("status = %d, want %d", response.Code, http.StatusBadRequest)
	}
	if !strings.Contains(logOutput.String(), "unexpected EOF") {
		t.Errorf("logs = %q, want the decode reason", logOutput.String())
	}
	if strings.Contains(logOutput.String(), body) {
		t.Errorf("logs contain the report body: %q", logOutput.String())
	}
}

func TestReportHandlerSavesValidCarParksWhenVehiclesAreOutOfOrder(t *testing.T) {
	now := time.Now()
	liveService := serviceLive.NewService(routeService.NewNetwork(generatedRoutes.Variants), carparks.NewService())
	initialState, err := liveService.ApplyReport(modelLive.State{}, modelLive.Report{
		Vehicles: mo.Some(modelLive.VehicleReport{
			CheckedAt: now,
			Rows:      []modelLive.UpstreamVehicle{{Route: "6A", Longitude: 19.26, Latitude: 42.44}},
		}),
		CarParks: mo.Some(carpark.Report{
			UpdatedAt: now,
			CarParks:  []carpark.CarPark{{ID: 5, FreeSpots: mo.Some(308)}},
		}),
	}, now)
	if err != nil {
		t.Fatalf("apply initial report: %v", err)
	}
	store := &reportHandlerStore{saved: modelLive.Saved{Version: 1, State: initialState}}
	broadcaster := serviceLive.NewBroadcaster(liveService)
	defer broadcaster.Close()
	host := serviceLive.NewHost(store, liveService, broadcaster, func() time.Time { return now })

	var logOutput bytes.Buffer
	originalLogOutput := log.Writer()
	log.SetOutput(&logOutput)
	t.Cleanup(func() { log.SetOutput(originalLogOutput) })

	report := modelLive.Report{
		Vehicles: mo.Some(modelLive.VehicleReport{
			CheckedAt: now,
			Rows:      []modelLive.UpstreamVehicle{{Route: "6A", Longitude: 19.26, Latitude: 42.44}},
		}),
		CarParks: mo.Some(carpark.Report{
			UpdatedAt: now.Add(time.Second),
			CarParks:  []carpark.CarPark{{ID: 5, FreeSpots: mo.Some(307)}},
		}),
	}
	body, err := json.Marshal(report)
	if err != nil {
		t.Fatalf("marshal report: %v", err)
	}
	request := httptest.NewRequest(http.MethodPost, "/", bytes.NewReader(body))
	request.Header.Set("Authorization", "Bearer correct")
	response := httptest.NewRecorder()
	NewReportHandler("correct", host.Accept).ServeHTTP(response, request)

	if response.Code != http.StatusNoContent {
		t.Fatalf("status = %d, want %d", response.Code, http.StatusNoContent)
	}
	if !reflect.DeepEqual(store.saved.State.LastMovement, initialState.LastMovement) {
		t.Errorf("saved vehicles = %+v, want the prior movement %+v", store.saved.State.LastMovement, initialState.LastMovement)
	}
	updatedCarParkReport, hasUpdatedCarParkReport := store.saved.State.LastCarPark.Get()
	updatedCarPark, hasUpdatedCarPark := lo.First(updatedCarParkReport.CarParks)
	updatedFreeSpots, hasUpdatedFreeSpots := updatedCarPark.FreeSpots.Get()
	if !hasUpdatedCarParkReport || !hasUpdatedCarPark || !hasUpdatedFreeSpots || updatedFreeSpots != 307 {
		t.Errorf("saved car parks = %+v, want 307 free spots", updatedCarParkReport)
	}
	if !strings.Contains(logOutput.String(), serviceLive.ErrReportOutOfOrder.Error()) {
		t.Errorf("logs = %q, want the out-of-order reason", logOutput.String())
	}
}

func TestReportHandlerIgnoresUnknownFields(t *testing.T) {
	acceptCalls := 0
	handler := NewReportHandler("correct", func(context.Context, modelLive.Report) error {
		acceptCalls++
		return nil
	})
	request := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(`{"vehicles":null,"newField":true}`))
	request.Header.Set("Authorization", "Bearer correct")
	response := httptest.NewRecorder()

	handler.ServeHTTP(response, request)

	if response.Code != http.StatusNoContent {
		t.Errorf("status = %d, want %d", response.Code, http.StatusNoContent)
	}
	if got := response.Header().Get("Content-Type"); got != "" {
		t.Errorf("Content-Type = %q, want none", got)
	}
	if acceptCalls != 1 {
		t.Errorf("accept called %d times, want once", acceptCalls)
	}
}

func TestReportHandlerAllowsExactlyOneMegabyte(t *testing.T) {
	acceptCalls := 0
	handler := NewReportHandler("correct", func(context.Context, modelLive.Report) error {
		acceptCalls++
		return nil
	})
	request := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(`{}`+strings.Repeat(" ", maxReportBodyBytes-2)))
	request.Header.Set("Authorization", "Bearer correct")
	response := httptest.NewRecorder()

	handler.ServeHTTP(response, request)

	if response.Code != http.StatusNoContent {
		t.Errorf("status = %d, want %d", response.Code, http.StatusNoContent)
	}
	if acceptCalls != 1 {
		t.Errorf("accept called %d times, want once", acceptCalls)
	}
}

func TestReportHandlerRequiresPost(t *testing.T) {
	handler := NewReportHandler("correct", func(context.Context, modelLive.Report) error { return nil })
	request := httptest.NewRequest(http.MethodGet, "/", nil)
	request.Header.Set("Authorization", "Bearer correct")
	response := httptest.NewRecorder()

	handler.ServeHTTP(response, request)

	if response.Code != http.StatusMethodNotAllowed {
		t.Errorf("status = %d, want %d", response.Code, http.StatusMethodNotAllowed)
	}
	if got := response.Header().Get("Allow"); got != http.MethodPost {
		t.Errorf("Allow = %q, want %q", got, http.MethodPost)
	}
}

func TestReportHandlerReturnsUnavailableWhenAcceptFails(t *testing.T) {
	handler := NewReportHandler("correct", func(context.Context, modelLive.Report) error { return io.ErrUnexpectedEOF })
	request := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(`{}`))
	request.Header.Set("Authorization", "Bearer correct")
	response := httptest.NewRecorder()

	handler.ServeHTTP(response, request)

	if response.Code != http.StatusServiceUnavailable {
		t.Errorf("status = %d, want %d", response.Code, http.StatusServiceUnavailable)
	}
}

func TestReportHandlerReturnsUnprocessableWhenReportTimeDiffers(t *testing.T) {
	handler := NewReportHandler("correct", func(context.Context, modelLive.Report) error {
		return serviceLive.ErrReportTimeMismatch
	})
	request := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(`{}`))
	request.Header.Set("Authorization", "Bearer correct")
	response := httptest.NewRecorder()

	handler.ServeHTTP(response, request)

	if response.Code != http.StatusUnprocessableEntity {
		t.Errorf("status = %d, want %d", response.Code, http.StatusUnprocessableEntity)
	}
	if got := response.Body.String(); got != serviceLive.ErrReportTimeMismatch.Error() {
		t.Errorf("response body = %q, want %q", got, serviceLive.ErrReportTimeMismatch.Error())
	}
	if got := response.Header().Get("Content-Type"); got != "text/plain; charset=utf-8" {
		t.Errorf("Content-Type = %q, want plain text", got)
	}
}

type reportHandlerStore struct {
	saved modelLive.Saved
}

func (store *reportHandlerStore) Load(ctx context.Context) (modelLive.Saved, error) {
	if err := ctx.Err(); err != nil {
		return modelLive.Saved{}, err
	}
	return store.saved, nil
}

func (store *reportHandlerStore) Update(ctx context.Context, change func(modelLive.State) modelLive.State) (modelLive.Saved, error) {
	if err := ctx.Err(); err != nil {
		return modelLive.Saved{}, err
	}
	store.saved = modelLive.Saved{Version: store.saved.Version + 1, State: change(store.saved.State)}
	return store.saved, nil
}
