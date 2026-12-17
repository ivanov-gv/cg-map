package epodgorica

import (
	"encoding/json"
	"math"

	"github.com/ivanov-gv/cg-map/services/backend/internal/model/carpark"
	"github.com/ivanov-gv/cg-map/services/backend/internal/model/geo"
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

// fromCarParkLot maps one validated provider lot to a domain car park without checking length or region.
func fromCarParkLot(lot carParkLot) carpark.CarPark {
	return carpark.CarPark{
		ID:        carpark.ID(lot.ID),
		FreeSpots: mo.PointerToOption(lot.FreeSpots),
		Name:      fromCarParkName(lot.Name),
		Position:  fromCarParkPosition(lot.Longitude, lot.Latitude),
	}
}

func fromCarParkName(raw json.RawMessage) mo.Option[string] {
	name := stringOrEmpty(raw)
	if name == "" {
		return mo.None[string]()
	}
	return mo.Some(name)
}

func fromCarParkPosition(rawLongitude, rawLatitude json.RawMessage) mo.Option[geo.Position] {
	longitude := numberOrNaN(rawLongitude)
	latitude := numberOrNaN(rawLatitude)
	hasInvalidLongitude := math.IsNaN(longitude) || math.IsInf(longitude, 0)
	hasInvalidLatitude := math.IsNaN(latitude) || math.IsInf(latitude, 0)
	if hasInvalidLongitude || hasInvalidLatitude {
		return mo.None[geo.Position]()
	}
	return mo.Some(geo.Position{
		Longitude: longitude,
		Latitude:  latitude,
	})
}
