// Package live combines vehicle and car park reports into a single state and message for all viewers.
package live

import (
	"cmp"
	"context"
	"math"
	"slices"
	"time"

	"github.com/ivanov-gv/cg-map/services/backend/internal/service/carparks"
	"github.com/ivanov-gv/cg-map/services/backend/internal/service/routes"
	"github.com/ivanov-gv/cg-map/services/backend/internal/service/vehicles"
)

const (
	maxReportAge    = 60 * time.Second
	coordinateScale = 1_000_000
)

// CarParkSource reads one car park report and must honor context cancellation.
type CarParkSource interface {
	CarParks(ctx context.Context) (carparks.Report, error)
}

// VehicleReport is one vehicle feed check from the upstream.
type VehicleReport struct {
	CheckedAt time.Time
	Rows      []vehicles.UpstreamVehicle
}

// Report combines the vehicle and car park parts. A nil part means it could not be read.
type Report struct {
	Vehicles *VehicleReport
	CarParks *carparks.Report
}

// State is the complete live state that survives a JSON round trip.
type State struct {
	MovementState vehicles.MovementState
	LastMovement  vehicles.Movement
	LastCarPark   carparks.Report
}

// Apply treats upstream reports as untrusted.
func Apply(state State, network *routes.Network, report Report, now time.Time) State {
	state = applyVehicleReport(state, network, report, now)
	state = applyCarParkReport(state, report, now)
	return state
}

func applyVehicleReport(state State, network *routes.Network, report Report, now time.Time) State {
	if report.Vehicles == nil {
		return state
	}

	vehicleReport := report.Vehicles

	checkedAt, isValid := vehicleReportCheckedAt(vehicleReport, state, now)
	if !isValid {
		return state
	}

	normalized, err := vehicles.Normalize(vehicleReport.Rows)
	if err != nil {
		return state
	}

	tracker := vehicles.NewMovementTracker(network, state.MovementState)
	movement := tracker.Update(normalized, checkedAt)

	state.MovementState = tracker.State()
	state.LastMovement = movement
	return state
}

func vehicleReportCheckedAt(report *VehicleReport, state State, now time.Time) (time.Time, bool) {
	if report.CheckedAt.Sub(now).Abs() > maxReportAge {
		return time.Time{}, false
	}
	checkedAt := report.CheckedAt
	if checkedAt.After(now) {
		checkedAt = now
	}
	if !checkedAt.After(state.LastMovement.StartsAt) {
		return time.Time{}, false
	}
	return checkedAt, true
}

func applyCarParkReport(state State, report Report, now time.Time) State {
	if report.CarParks == nil {
		return state
	}

	carParkReport := report.CarParks
	if carParkReport.IsStale {
		state.LastCarPark.IsStale = true
		return state
	}

	if carParkReport.UpdatedAt.Sub(now) > maxReportAge {
		return state
	}

	if carParkReport.UpdatedAt.Before(state.LastCarPark.UpdatedAt) {
		return state
	}

	storedReport := *carParkReport
	if storedReport.UpdatedAt.After(now) {
		storedReport.UpdatedAt = now
	}
	state.LastCarPark = storedReport
	return state
}

// Message is the Go type of live.schema.json.
type Message struct {
	Version  int            `json:"version"`
	SentAt   string         `json:"sentAt"`
	Vehicles *VehiclesBlock `json:"vehicles,omitempty"`
	CarParks *CarParksBlock `json:"carParks,omitempty"`
}

// VehiclesBlock is the vehicles part of the message.
type VehiclesBlock struct {
	StartsAt     string        `json:"startsAt"`
	TrustedUntil string        `json:"trustedUntil"`
	Items        []VehicleItem `json:"items"`
}

// VehicleItem is one vehicle in the message.
type VehicleItem struct {
	ID        string            `json:"id"`
	Line      string            `json:"line"`
	Positions []VehiclePosition `json:"positions"`
}

// VehiclePosition is one position entry [longitude, latitude, direction].
type VehiclePosition [3]any

// CarParksBlock is the car parks part of the message.
type CarParksBlock struct {
	TrustedUntil string             `json:"trustedUntil"`
	FreeSpots    []CarParkFreeSpots `json:"freeSpots"`
}

// CarParkFreeSpots is one car park's count with optional display metadata.
type CarParkFreeSpots struct {
	ID        int64       `json:"id"`
	FreeSpots int         `json:"freeSpots"`
	Name      string      `json:"name,omitempty"`
	Position  *[2]float64 `json:"position,omitempty"`
}

func (state State) vehiclesMessage(now time.Time) (*VehiclesBlock, time.Time) {
	if !now.Before(state.LastMovement.TrustedUntil) {
		return nil, time.Time{}
	}

	items := make([]VehicleItem, len(state.LastMovement.Vehicles))
	for vehicleIndex, movingVehicle := range state.LastMovement.Vehicles {
		positions := make([]VehiclePosition, len(movingVehicle.Positions))
		for positionIndex, movingPosition := range movingVehicle.Positions {
			position := [3]any{
				roundCoordinate(movingPosition.Position.Longitude),
				roundCoordinate(movingPosition.Position.Latitude),
				nil,
			}
			if movingPosition.DirectionDegrees != nil {
				position[2] = *movingPosition.DirectionDegrees
			}
			positions[positionIndex] = position
		}
		items[vehicleIndex] = VehicleItem{
			ID:        movingVehicle.ID,
			Line:      movingVehicle.Line,
			Positions: positions,
		}
	}
	message := &VehiclesBlock{
		StartsAt:     formatMillis(state.LastMovement.StartsAt),
		TrustedUntil: formatMillis(state.LastMovement.TrustedUntil),
		Items:        items,
	}
	return message, state.LastMovement.TrustedUntil
}

func (state State) carParksMessage(now time.Time) (*CarParksBlock, time.Time) {
	freeSpots, trustedUntil, isTrusted := state.LastCarPark.FreeSpots(now)
	if !isTrusted {
		return nil, time.Time{}
	}

	placesByID := make(map[int64]carparks.Place, len(state.LastCarPark.CarParks))
	for _, carPark := range state.LastCarPark.CarParks {
		if carPark.Place.IsPresent() {
			placesByID[carPark.ID] = carPark.Place.MustGet()
		}
	}
	freeSpotsList := make([]CarParkFreeSpots, 0, len(freeSpots))
	for id, spots := range freeSpots {
		carPark := CarParkFreeSpots{ID: id, FreeSpots: spots}
		if place, hasPlace := placesByID[id]; hasPlace {
			carPark.Name = place.Name
			carPark.Position = &[2]float64{place.Longitude, place.Latitude}
		}
		freeSpotsList = append(freeSpotsList, carPark)
	}
	slices.SortFunc(freeSpotsList, func(a, b CarParkFreeSpots) int {
		return cmp.Compare(a.ID, b.ID)
	})

	message := &CarParksBlock{
		TrustedUntil: formatMillis(trustedUntil),
		FreeSpots:    freeSpotsList,
	}
	return message, trustedUntil
}

// Message converts the state to a message at the given time. Parts that are not trusted at now are omitted.
func (state State) Message(now time.Time) Message {
	vehicles, _ := state.vehiclesMessage(now)
	carParks, _ := state.carParksMessage(now)
	return Message{
		Version:  1,
		SentAt:   formatMillis(now),
		Vehicles: vehicles,
		CarParks: carParks,
	}
}

func formatMillis(value time.Time) string {
	return value.UTC().Format("2006-01-02T15:04:05.000Z")
}

// NextExpiry returns the next time the message will change by itself (when a part expires).
func (state State) NextExpiry(now time.Time) (time.Time, bool) {
	vehicleExpiry := state.LastMovement.TrustedUntil
	hasVehicleExpiry := now.Before(vehicleExpiry)
	_, carParkExpiry, hasCarParkExpiry := state.LastCarPark.FreeSpots(now)
	if !hasVehicleExpiry {
		return carParkExpiry, hasCarParkExpiry
	}
	if !hasCarParkExpiry || vehicleExpiry.Before(carParkExpiry) {
		return vehicleExpiry, true
	}
	return carParkExpiry, true
}

func (state State) nextExpiryAt(now time.Time) time.Time {
	nextExpiry, hasExpiry := state.NextExpiry(now)
	if !hasExpiry {
		return time.Time{}
	}
	// Notify just after the trust limit, when the expired part is omitted from the message.
	return nextExpiry.Add(time.Nanosecond)
}

// roundCoordinate rounds a coordinate to 6 decimal places.
func roundCoordinate(coordinate float64) float64 {
	return math.Round(coordinate*coordinateScale) / coordinateScale
}
