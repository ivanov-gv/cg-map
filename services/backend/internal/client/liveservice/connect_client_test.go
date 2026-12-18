package liveservice

import (
	"context"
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
	"github.com/samber/lo"
	"github.com/samber/mo"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/timestamppb"
)

func TestSendUsesConnectSubmitReport(t *testing.T) {
	submittedReports := make(chan *livev1.SubmitReportRequest, 1)
	connectServer := connect.NewServer()
	livev1connect.RegisterLiveServiceHandler(connectServer, &reportReceiver{submittedReports: submittedReports})
	routes := http.NewServeMux()
	connecthttp.Mount(routes, connectServer)
	var requestPath string
	var authorization string
	var contentType string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requestPath = r.URL.Path
		authorization = r.Header.Get("Authorization")
		contentType = r.Header.Get("Content-Type")
		routes.ServeHTTP(w, r)
	}))
	defer server.Close()

	checkedAt := time.Date(2026, 12, 16, 0, 0, 0, 0, time.UTC)
	report := modelLive.Report{
		Vehicles: mo.Some(modelLive.VehicleReport{
			CheckedAt: checkedAt,
			Rows:      []modelLive.UpstreamVehicle{{Route: "6A", Longitude: 19.26, Latitude: 42.44}},
		}),
		CarParks: mo.Some(carpark.Report{
			UpdatedAt: checkedAt,
			IsStale:   true,
			CarParks: []carpark.CarPark{{
				ID:        5,
				FreeSpots: mo.Some(0),
				Name:      mo.Some("G4"),
				Position:  mo.Some(geo.Position{Longitude: 19.24, Latitude: 42.44}),
			}},
		}),
	}
	if err := NewClient(server.URL, reportTestSecret).Send(context.Background(), report); err != nil {
		t.Fatalf("Send() error = %v", err)
	}
	if requestPath != livev1connect.LiveServiceSubmitReportProcedure {
		t.Errorf("request path = %q, want %q", requestPath, livev1connect.LiveServiceSubmitReportProcedure)
	}
	if authorization != "Bearer "+reportTestSecret {
		t.Errorf("Authorization = %q, want Bearer header", authorization)
	}
	if !strings.Contains(contentType, "proto") {
		t.Errorf("Content-Type = %q, want binary protobuf", contentType)
	}

	assertSubmittedReport(t, <-submittedReports, checkedAt)
}

func assertSubmittedReport(t *testing.T, gotRequest *livev1.SubmitReportRequest, checkedAt time.Time) {
	t.Helper()
	wantRequest := &livev1.SubmitReportRequest{
		Vehicles: &livev1.VehicleReport{
			CheckedAt: timestamppb.New(checkedAt),
			Vehicles:  []*livev1.ReportedVehicle{{Route: "6A", Longitude: 19.26, Latitude: 42.44}},
		},
		CarParks: &livev1.CarParkReport{
			UpdatedAt: timestamppb.New(checkedAt),
			Stale:     true,
			CarParks: []*livev1.ReportedCarPark{{
				Id:        5,
				FreeSpots: lo.ToPtr(int32(0)),
				Name:      lo.ToPtr("G4"),
				Position:  &livev1.Position{Longitude: 19.24, Latitude: 42.44},
			}},
		},
	}
	if !proto.Equal(gotRequest, wantRequest) {
		t.Errorf("SubmitReport request = %v, want %v", gotRequest, wantRequest)
	}
}

type reportReceiver struct {
	submittedReports chan<- *livev1.SubmitReportRequest
}

func (receiver *reportReceiver) Watch(context.Context, *livev1.WatchRequest, livev1connect.LiveServiceWatchServerStream) error {
	return connect.NewError(connect.CodeUnimplemented, "Watch is not implemented in the test")
}

func (receiver *reportReceiver) SubmitReport(
	_ context.Context,
	request *livev1.SubmitReportRequest,
) (*livev1.SubmitReportResponse, error) {
	receiver.submittedReports <- request
	return &livev1.SubmitReportResponse{}, nil
}
