package live

import (
	"time"

	livev1 "github.com/ivanov-gv/cg-map/services/backend/gen/cgmap/live/v1"
	"github.com/ivanov-gv/cg-map/services/backend/internal/model/carpark"
	"github.com/ivanov-gv/cg-map/services/backend/internal/model/geo"
	modelLive "github.com/ivanov-gv/cg-map/services/backend/internal/model/live"
	"github.com/samber/mo"
	"google.golang.org/protobuf/types/known/timestamppb"
)

// toModelReport maps an RPC request to the live report model.
func toModelReport(request *livev1.SubmitReportRequest) modelLive.Report {
	var report modelLive.Report
	if request == nil {
		return report
	}
	if vehicleReport := request.GetVehicles(); vehicleReport != nil {
		vehicles := make([]modelLive.UpstreamVehicle, 0, len(vehicleReport.GetVehicles()))
		for _, vehicle := range vehicleReport.GetVehicles() {
			vehicles = append(vehicles, modelLive.UpstreamVehicle{
				Route:     vehicle.GetRoute(),
				Longitude: vehicle.GetLongitude(),
				Latitude:  vehicle.GetLatitude(),
			})
		}
		report.Vehicles = mo.Some(modelLive.VehicleReport{
			CheckedAt: timestampTime(vehicleReport.GetCheckedAt()),
			Rows:      vehicles,
		})
	}
	if carParkReport := request.GetCarParks(); carParkReport != nil {
		carParks := make([]carpark.CarPark, 0, len(carParkReport.GetCarParks()))
		for _, reportedCarPark := range carParkReport.GetCarParks() {
			carPark := carpark.CarPark{ID: carpark.ID(reportedCarPark.GetId())}
			if reportedCarPark.FreeSpots != nil {
				carPark.FreeSpots = mo.Some(int(reportedCarPark.GetFreeSpots()))
			}
			if reportedCarPark.Name != nil {
				carPark.Name = mo.Some(reportedCarPark.GetName())
			}
			if position := reportedCarPark.GetPosition(); position != nil {
				carPark.Position = mo.Some(geo.Position{Longitude: position.GetLongitude(), Latitude: position.GetLatitude()})
			}
			carParks = append(carParks, carPark)
		}
		report.CarParks = mo.Some(carpark.Report{
			UpdatedAt: timestampTime(carParkReport.GetUpdatedAt()),
			IsStale:   carParkReport.GetStale(),
			CarParks:  carParks,
		})
	}
	return report
}

// timestampTime returns the represented time, or zero when the timestamp is absent.
func timestampTime(timestamp *timestamppb.Timestamp) time.Time {
	if timestamp == nil {
		return time.Time{}
	}
	return timestamp.AsTime()
}
