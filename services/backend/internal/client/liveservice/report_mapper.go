package liveservice

import (
	livev1 "github.com/ivanov-gv/cg-map/services/backend/gen/cgmap/live/v1"
	modelLive "github.com/ivanov-gv/cg-map/services/backend/internal/model/live"
	"google.golang.org/protobuf/types/known/timestamppb"
)

// toSubmitReportRequest maps a live report to the RPC request.
func toSubmitReportRequest(report modelLive.Report) *livev1.SubmitReportRequest {
	request := &livev1.SubmitReportRequest{}
	if vehicleReport, hasVehicleReport := report.Vehicles.Get(); hasVehicleReport {
		vehicles := make([]*livev1.ReportedVehicle, 0, len(vehicleReport.Rows))
		for _, vehicle := range vehicleReport.Rows {
			vehicles = append(vehicles, &livev1.ReportedVehicle{
				Route:     vehicle.Route,
				Longitude: vehicle.Longitude,
				Latitude:  vehicle.Latitude,
			})
		}
		request.Vehicles = &livev1.VehicleReport{
			CheckedAt: timestamppb.New(vehicleReport.CheckedAt),
			Vehicles:  vehicles,
		}
	}
	if carParkReport, hasCarParkReport := report.CarParks.Get(); hasCarParkReport {
		carParks := make([]*livev1.ReportedCarPark, 0, len(carParkReport.CarParks))
		for _, carPark := range carParkReport.CarParks {
			reportedCarPark := &livev1.ReportedCarPark{Id: int64(carPark.ID)}
			if freeSpots, hasFreeSpots := carPark.FreeSpots.Get(); hasFreeSpots {
				freeSpots := int32(freeSpots)
				reportedCarPark.FreeSpots = &freeSpots
			}
			if name, hasName := carPark.Name.Get(); hasName {
				reportedCarPark.Name = &name
			}
			if position, hasPosition := carPark.Position.Get(); hasPosition {
				reportedCarPark.Position = &livev1.Position{Longitude: position.Longitude, Latitude: position.Latitude}
			}
			carParks = append(carParks, reportedCarPark)
		}
		request.CarParks = &livev1.CarParkReport{
			UpdatedAt: timestamppb.New(carParkReport.UpdatedAt),
			Stale:     carParkReport.IsStale,
			CarParks:  carParks,
		}
	}
	return request
}
