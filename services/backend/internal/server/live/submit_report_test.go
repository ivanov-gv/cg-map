package live

import (
	"bytes"
	"context"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
	"time"

	"connectrpc.com/connect/v2"
	"connectrpc.com/connect/v2/connecthttp"
	livev1 "github.com/ivanov-gv/cg-map/services/backend/gen/cgmap/live/v1"
	"github.com/ivanov-gv/cg-map/services/backend/gen/cgmap/live/v1/livev1connect"
	generatedRoutes "github.com/ivanov-gv/cg-map/services/backend/gen/routes"
	"github.com/ivanov-gv/cg-map/services/backend/internal/model/carpark"
	modelLive "github.com/ivanov-gv/cg-map/services/backend/internal/model/live"
	"github.com/ivanov-gv/cg-map/services/backend/internal/service/carparks"
	serviceLive "github.com/ivanov-gv/cg-map/services/backend/internal/service/live"
	routeService "github.com/ivanov-gv/cg-map/services/backend/internal/service/routes"
	"github.com/samber/lo"
	"github.com/samber/mo"
	"google.golang.org/protobuf/encoding/protowire"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/timestamppb"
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

func TestSubmitReportRefusesInvalidSecretsWithoutReadingBody(t *testing.T) {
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
			handler := newReportTestHandler(t, mo.Some(ReportPart{
				Secret: testCase.configuredSecret,
				Accept: func(context.Context, modelLive.Report) error {
					acceptCalls++
					return nil
				},
			}))
			request := httptest.NewRequest(http.MethodPost, livev1connect.LiveServiceSubmitReportProcedure, strings.NewReader("private report"))
			request.Header.Set("Content-Type", "application/proto")
			body := &readCountingBody{reader: request.Body}
			request.Body = body
			if testCase.authorization != "" {
				request.Header.Set("Authorization", testCase.authorization)
			}
			response := httptest.NewRecorder()

			handler.ServeHTTP(response, request)

			if response.Code != http.StatusUnauthorized || !strings.Contains(response.Body.String(), `"code":"unauthenticated"`) {
				t.Errorf("response = %d %q, want Connect unauthenticated", response.Code, response.Body.String())
			}
			if body.reads != 0 {
				t.Errorf("unauthorized request body read %d times, want none", body.reads)
			}
			if response.Header().Get("Cache-Control") != "no-store" || response.Header().Get("X-Content-Type-Options") != "nosniff" {
				t.Errorf("security headers = %v, want no-store and nosniff", response.Header())
			}
			if acceptCalls != 0 {
				t.Errorf("accept called %d times, want none", acceptCalls)
			}
			server := httptest.NewServer(handler)
			t.Cleanup(server.Close)
			ctx, callInfo := connect.NewClientContext(t.Context())
			_, err := newReportTestClient(server.URL, testCase.authorization).SubmitReport(ctx, &livev1.SubmitReportRequest{})
			if gotCode := connect.CodeOf(err); gotCode != connect.CodeUnauthenticated {
				t.Errorf("SubmitReport code = %s, want unauthenticated (error: %v)", gotCode, err)
			}
			if callInfo.ResponseHeader().Get("Cache-Control") != "no-store" {
				t.Errorf("Cache-Control = %q, want no-store", callInfo.ResponseHeader().Get("Cache-Control"))
			}
		})
	}
}

func TestSubmitReportRejectsMalformedRequestsWithoutEchoingTheBody(t *testing.T) {
	testCases := []struct {
		name string
		body string
	}{
		{name: "incomplete JSON", body: `{"token":"private-value"`},
		{name: "two JSON values", body: `{} {}`},
		{name: "empty body"},
	}

	for _, testCase := range testCases {
		t.Run(testCase.name, func(t *testing.T) {
			var acceptCalls int
			handler := newReportTestHandler(t, mo.Some(ReportPart{
				Secret: "correct",
				Accept: func(context.Context, modelLive.Report) error {
					acceptCalls++
					return nil
				},
			}))
			request := httptest.NewRequest(http.MethodPost, livev1connect.LiveServiceSubmitReportProcedure, strings.NewReader(testCase.body))
			request.Header.Set("Content-Type", "application/json")
			request.Header.Set("Authorization", "Bearer correct")
			response := httptest.NewRecorder()
			var logOutput bytes.Buffer
			originalLogOutput := log.Writer()
			log.SetOutput(&logOutput)
			t.Cleanup(func() { log.SetOutput(originalLogOutput) })

			handler.ServeHTTP(response, request)

			if response.Code != http.StatusBadRequest {
				t.Errorf("status = %d, want %d", response.Code, http.StatusBadRequest)
			}
			if testCase.body != "" && strings.Contains(response.Body.String(), testCase.body) {
				t.Errorf("Connect error contains the request body: %q", response.Body.String())
			}
			if !strings.Contains(response.Body.String(), `"code":"invalid_argument"`) {
				t.Errorf("response = %q, want invalid_argument", response.Body.String())
			}
			if got := strings.Count(logOutput.String(), "live report: report failed"); got != 1 {
				t.Errorf("failure log count = %d, want 1; logs: %q", got, logOutput.String())
			}
			if !strings.Contains(logOutput.String(), "invalid_argument") {
				t.Errorf("logs = %q, want Connect code invalid_argument", logOutput.String())
			}
			if testCase.body != "" && strings.Contains(logOutput.String(), testCase.body) {
				t.Errorf("logs contain the request body: %q", logOutput.String())
			}
			if acceptCalls != 0 {
				t.Errorf("accept called %d times, want none", acceptCalls)
			}
		})
	}
}

func TestSubmitReportSavesValidCarParksWhenVehiclesAreOutOfOrder(t *testing.T) {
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
		t.Fatalf("liveService.ApplyReport [initial report]: %v", err)
	}
	store := &reportHandlerStore{saved: modelLive.Saved{Version: 1, State: initialState}}
	broadcaster := serviceLive.NewBroadcaster(liveService)
	defer broadcaster.Close()
	host := serviceLive.NewHost(store, liveService, broadcaster, func() time.Time { return now })
	server := newReportTestServer(t, "correct", host.Accept)
	client := newReportTestClient(server.URL, "Bearer correct")
	var logOutput bytes.Buffer
	originalLogOutput := log.Writer()
	log.SetOutput(&logOutput)
	t.Cleanup(func() { log.SetOutput(originalLogOutput) })

	_, err = client.SubmitReport(t.Context(), &livev1.SubmitReportRequest{
		Vehicles: &livev1.VehicleReport{
			CheckedAt: timestamppb.New(now),
			Vehicles:  []*livev1.ReportedVehicle{{Route: "6A", Longitude: 19.26, Latitude: 42.44}},
		},
		CarParks: &livev1.CarParkReport{
			UpdatedAt: timestamppb.New(now.Add(time.Second)),
			CarParks:  []*livev1.ReportedCarPark{{Id: 5, FreeSpots: lo.ToPtr(int32(307))}},
		},
	})
	if err != nil {
		t.Fatalf("LiveService.SubmitReport [out-of-order vehicles]: %v", err)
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

func TestSubmitReportIgnoresUnknownFields(t *testing.T) {
	acceptCalls := 0
	server := newReportTestServer(t, "correct", func(_ context.Context, report modelLive.Report) error {
		acceptCalls++
		if report.Vehicles.IsPresent() || report.CarParks.IsPresent() {
			t.Errorf("mapped unknown fields = %+v, want empty report", report)
		}
		return nil
	})
	request := &livev1.SubmitReportRequest{}
	request.ProtoReflect().SetUnknown(protowire.AppendVarint(protowire.AppendTag(nil, 100, protowire.VarintType), 1))
	ctx, callInfo := connect.NewClientContext(t.Context())
	_, err := newReportTestClient(server.URL, "Bearer correct").SubmitReport(ctx, request)
	if err != nil {
		t.Fatalf("LiveService.SubmitReport [unknown field]: %v", err)
	}
	if acceptCalls != 1 {
		t.Errorf("accept called %d times, want once", acceptCalls)
	}
	if callInfo.ResponseHeader().Get("Cache-Control") != "no-store" || callInfo.ResponseHeader().Get("X-Content-Type-Options") != "nosniff" {
		t.Errorf("response headers = %v, want no-store and nosniff", callInfo.ResponseHeader())
	}
}

func TestSubmitReportEnforcesOneMegabyteMessageLimit(t *testing.T) {
	acceptCalls := 0
	server := newReportTestServer(t, "correct", func(context.Context, modelLive.Report) error {
		acceptCalls++
		return nil
	})
	client := newReportTestClient(server.URL, "Bearer correct")
	for _, testCase := range []struct {
		name        string
		messageSize int
		wantError   bool
		wantCode    connect.Code
	}{
		{name: "at limit", messageSize: MaxReportBodyBytes},
		{name: "over limit", messageSize: MaxReportBodyBytes + 1, wantError: true, wantCode: connect.CodeResourceExhausted},
	} {
		t.Run(testCase.name, func(t *testing.T) {
			request := requestWithUnknownBytes(testCase.messageSize)
			if got := proto.Size(request); got != testCase.messageSize {
				t.Fatalf("proto.Size(request) = %d, want %d", got, testCase.messageSize)
			}
			_, err := client.SubmitReport(t.Context(), request)
			if !testCase.wantError {
				if err != nil {
					t.Fatalf("SubmitReport() error = %v, want success", err)
				}
				return
			}
			if gotCode := connect.CodeOf(err); gotCode != testCase.wantCode {
				t.Fatalf("SubmitReport code = %s, want %s (error: %v)", gotCode, testCase.wantCode, err)
			}
		})
	}
	if acceptCalls != 1 {
		t.Errorf("accept called %d times, want once", acceptCalls)
	}
}

func TestSubmitReportRequiresPost(t *testing.T) {
	handler := newReportTestHandler(t, mo.Some(ReportPart{
		Secret: "correct",
		Accept: func(context.Context, modelLive.Report) error { return nil },
	}))
	request := httptest.NewRequest(http.MethodGet, livev1connect.LiveServiceSubmitReportProcedure, nil)
	request.Header.Set("Authorization", "Bearer correct")
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	if response.Code != http.StatusMethodNotAllowed || response.Header().Get("Allow") != http.MethodPost {
		t.Errorf("response = %d, Allow %q, want method not allowed and POST", response.Code, response.Header().Get("Allow"))
	}
}

func TestSubmitReportReturnsUnavailableWhenAcceptFails(t *testing.T) {
	server := newReportTestServer(t, "correct", func(context.Context, modelLive.Report) error { return io.ErrUnexpectedEOF })
	_, err := newReportTestClient(server.URL, "Bearer correct").SubmitReport(t.Context(), &livev1.SubmitReportRequest{})
	if gotCode := connect.CodeOf(err); gotCode != connect.CodeUnavailable {
		t.Fatalf("SubmitReport code = %s, want unavailable (error: %v)", gotCode, err)
	}
	if strings.Contains(err.Error(), io.ErrUnexpectedEOF.Error()) || !strings.Contains(err.Error(), errLiveStateUnavailable.Error()) {
		t.Errorf("SubmitReport error = %v, want the generic live-state error", err)
	}
}

func TestSubmitReportReturnsUnimplementedWithoutReportPart(t *testing.T) {
	server := httptest.NewServer(newReportTestHandler(t, mo.None[ReportPart]()))
	t.Cleanup(server.Close)

	_, err := newReportTestClient(server.URL, "").SubmitReport(t.Context(), &livev1.SubmitReportRequest{})
	if gotCode := connect.CodeOf(err); gotCode != connect.CodeUnimplemented {
		t.Fatalf("SubmitReport code = %s, want unimplemented (error: %v)", gotCode, err)
	}
}

func TestSubmitReportReturnsFailedPreconditionWhenReportTimeDiffers(t *testing.T) {
	server := newReportTestServer(t, "correct", func(context.Context, modelLive.Report) error {
		return serviceLive.ErrReportTimeMismatch
	})
	_, err := newReportTestClient(server.URL, "Bearer correct").SubmitReport(t.Context(), &livev1.SubmitReportRequest{})
	if gotCode := connect.CodeOf(err); gotCode != connect.CodeFailedPrecondition {
		t.Fatalf("SubmitReport code = %s, want failed precondition (error: %v)", gotCode, err)
	}
	if !strings.Contains(err.Error(), serviceLive.ErrReportTimeMismatch.Error()) {
		t.Errorf("error = %v, want report timestamp mismatch", err)
	}
}

func newReportTestServer(t *testing.T, secret string, accept func(context.Context, modelLive.Report) error) *httptest.Server {
	return newReportTestServerWithRecorder(t, secret, accept, NewNoopRecorder())
}

func newReportTestServerWithRecorder(
	t *testing.T,
	secret string,
	accept func(context.Context, modelLive.Report) error,
	recorder Recorder,
) *httptest.Server {
	t.Helper()
	server := httptest.NewServer(newReportTestHandlerWithRecorder(t, mo.Some(ReportPart{
		Secret: secret,
		Accept: accept,
	}), recorder))
	t.Cleanup(server.Close)
	return server
}

func newReportTestHandler(t *testing.T, report mo.Option[ReportPart]) http.Handler {
	return newReportTestHandlerWithRecorder(t, report, NewNoopRecorder())
}

func newReportTestHandlerWithRecorder(t *testing.T, report mo.Option[ReportPart], recorder Recorder) http.Handler {
	t.Helper()
	broadcaster := newTestBroadcaster()
	t.Cleanup(broadcaster.Close)
	liveHandler := NewHandler(broadcaster, report, recorder)
	connectServer := connect.NewServer(liveHandler.ReportInterceptor())
	livev1connect.RegisterLiveServiceHandler(connectServer, liveHandler)
	routes := http.NewServeMux()
	connecthttp.Mount(routes, connectServer, connecthttp.WithReadMaxBytes(MaxReportBodyBytes))
	return routes
}

func newReportTestClient(serverURL, authorization string) livev1connect.LiveServiceClient {
	httpClient := &http.Client{Transport: reportTestAuthorizationTransport{authorization: authorization}}
	connectClient := connect.NewClient(connecthttp.NewTransport(httpClient, serverURL))
	return livev1connect.NewLiveServiceClient(connectClient)
}

func requestWithUnknownBytes(messageSize int) *livev1.SubmitReportRequest {
	unknownBytes := protowire.AppendTag(nil, 100, protowire.BytesType)
	unknownBytes = protowire.AppendBytes(unknownBytes, make([]byte, messageSize-len(unknownBytes)-3))
	request := &livev1.SubmitReportRequest{}
	request.ProtoReflect().SetUnknown(unknownBytes)
	return request
}

type reportTestAuthorizationTransport struct {
	authorization string
}

func (transport reportTestAuthorizationTransport) RoundTrip(request *http.Request) (*http.Response, error) {
	request = request.Clone(request.Context())
	request.Header = request.Header.Clone()
	if transport.authorization != "" {
		request.Header.Set("Authorization", transport.authorization)
	}
	return http.DefaultTransport.RoundTrip(request)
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

func (store *reportHandlerStore) SavedVersions(ctx context.Context) <-chan int64 {
	versions := make(chan int64)
	go func() {
		<-ctx.Done()
		close(versions)
	}()
	return versions
}
