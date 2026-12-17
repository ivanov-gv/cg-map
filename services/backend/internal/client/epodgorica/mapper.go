package epodgorica

import (
	"github.com/ivanov-gv/cg-map/services/backend/internal/model/carpark"
	"github.com/samber/mo"
)

// fromCarParksResponse maps a response after validateCarParksResponse succeeds.
func fromCarParksResponse(response carParksResponse) carpark.Report {
	carParks := make([]carpark.CarPark, 0, len(response.Data.Lots))
	for _, lot := range response.Data.Lots {
		carParks = append(carParks, fromCarParkLot(lot))
	}
	return carpark.Report{
		UpdatedAt: *response.Data.UpdatedAt,
		IsStale:   *response.Data.IsStale,
		CarParks:  carParks,
	}
}

// fromCarParkLot maps one validated provider lot to a domain car park.
func fromCarParkLot(lot carParkLot) carpark.CarPark {
	return carpark.CarPark{
		ID:        carpark.ID(lot.ID),
		FreeSpots: mo.PointerToOption(lot.FreeSpots),
	}
}
