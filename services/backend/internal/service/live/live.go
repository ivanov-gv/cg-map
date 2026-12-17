// Package live maintains the shared live state from vehicle and car park reports and broadcasts trusted snapshots.
package live

import (
	"errors"
	"fmt"
	"time"

	"github.com/ivanov-gv/cg-map/services/backend/internal/model/carpark"
	modelLive "github.com/ivanov-gv/cg-map/services/backend/internal/model/live"
	"github.com/ivanov-gv/cg-map/services/backend/internal/model/movement"
	"github.com/ivanov-gv/cg-map/services/backend/internal/service/carparks"
	"github.com/ivanov-gv/cg-map/services/backend/internal/service/routes"
	"github.com/ivanov-gv/cg-map/services/backend/internal/service/vehicles"
	"github.com/samber/mo"
)

// Service validates upstream live reports, updates the shared state, and computes what viewers may trust at a time.
type Service struct {
	network  *routes.Network
	carParks *carparks.Service
}

// NewService creates a live service using network for route placement and carParks for count trust rules.
func NewService(network *routes.Network, carParks *carparks.Service) *Service {
	return &Service{
		network:  network,
		carParks: carParks,
	}
}

// ApplyReport treats upstream report parts as untrusted and updates state with any valid parts at now.
// A refused part leaves its half of state unchanged and returns an error naming the checked part or called function.
func (s *Service) ApplyReport(
	state modelLive.State,
	report modelLive.Report,
	now time.Time,
) (modelLive.State, error) {
	var vehicleErr error
	if vehicleReport, hasVehicles := report.Vehicles.Get(); hasVehicles {
		state, vehicleErr = s.applyVehicleReport(state, vehicleReport, now)
	}
	var carParkErr error
	if carParkReport, hasCarParks := report.CarParks.Get(); hasCarParks {
		state, carParkErr = s.applyCarParkReport(state, carParkReport, now)
	}
	return state, errors.Join(vehicleErr, carParkErr)
}

func (s *Service) applyVehicleReport(
	state modelLive.State,
	report modelLive.VehicleReport,
	now time.Time,
) (modelLive.State, error) {
	checkedAt, err := trustedVehicleCheckedAt(report.CheckedAt, state.LastMovement.StartsAt, now)
	if err != nil {
		return state, fmt.Errorf("trustedVehicleCheckedAt [checkedAt=%s, now=%s]: %w", report.CheckedAt, now, err)
	}

	normalizedVehicles, err := vehicles.Normalize(report.Rows)
	if err != nil {
		return state, fmt.Errorf("vehicles.Normalize [rows=%d]: %w", len(report.Rows), err)
	}

	tracker := vehicles.NewMovementTracker(s.network, state.MovementState)
	nextMovement := tracker.Update(normalizedVehicles, checkedAt)

	state.MovementState = tracker.State()
	state.LastMovement = nextMovement
	return state, nil
}

func trustedVehicleCheckedAt(checkedAt, previousStartsAt, now time.Time) (time.Time, error) {
	if now.Sub(checkedAt) > maxReportAge {
		return time.Time{}, fmt.Errorf("vehicle report [checkedAt=%s, now=%s]: %w", checkedAt, now, ErrReportTooOld)
	}
	if checkedAt.Sub(now) > maxReportAge {
		return time.Time{}, fmt.Errorf("vehicle report [checkedAt=%s, now=%s]: %w", checkedAt, now, ErrReportFromFuture)
	}
	if checkedAt.After(now) {
		checkedAt = now
	}
	if !checkedAt.After(previousStartsAt) {
		return time.Time{}, fmt.Errorf(
			"vehicle report [checkedAt=%s, previousStartsAt=%s]: %w",
			checkedAt, previousStartsAt, ErrReportOutOfOrder,
		)
	}
	return checkedAt, nil
}

func (s *Service) applyCarParkReport(
	state modelLive.State,
	report carpark.Report,
	now time.Time,
) (modelLive.State, error) {
	if report.IsStale {
		if storedReport, hasStoredReport := state.LastCarPark.Get(); hasStoredReport {
			storedReport.IsStale = true
			state.LastCarPark = mo.Some(storedReport)
		}
		return state, nil
	}
	if now.Sub(report.UpdatedAt) > maxReportAge {
		return state, fmt.Errorf("car park report [updatedAt=%s, now=%s]: %w", report.UpdatedAt, now, ErrReportTooOld)
	}
	if report.UpdatedAt.Sub(now) > maxReportAge {
		return state, fmt.Errorf("car park report [updatedAt=%s, now=%s]: %w", report.UpdatedAt, now, ErrReportFromFuture)
	}
	if storedReport, hasStoredReport := state.LastCarPark.Get(); hasStoredReport {
		if report.UpdatedAt.Before(storedReport.UpdatedAt) {
			return state, fmt.Errorf(
				"car park report [updatedAt=%s, previousUpdatedAt=%s]: %w",
				report.UpdatedAt, storedReport.UpdatedAt, ErrReportOutOfOrder,
			)
		}
	}

	if report.UpdatedAt.After(now) {
		report.UpdatedAt = now
	}
	state.LastCarPark = mo.Some(report)
	return state, nil
}

// Snapshot returns the live parts of state that viewers may trust at now.
func (s *Service) Snapshot(state modelLive.State, now time.Time) modelLive.Snapshot {
	return modelLive.Snapshot{
		SentAt:   now,
		Vehicles: trustedVehicles(state.LastMovement, now),
		CarParks: s.trustedCarParks(state.LastCarPark, now),
	}
}

func trustedVehicles(lastMovement movement.Movement, now time.Time) mo.Option[movement.Movement] {
	if !now.Before(lastMovement.TrustedUntil) {
		return mo.None[movement.Movement]()
	}
	return mo.Some(lastMovement)
}

func (s *Service) trustedCarParks(
	lastCarPark mo.Option[carpark.Report],
	now time.Time,
) mo.Option[carpark.TrustedFreeSpots] {
	report, hasReport := lastCarPark.Get()
	if !hasReport {
		return mo.None[carpark.TrustedFreeSpots]()
	}
	return s.carParks.TrustedFreeSpots(report, now)
}

// NextExpiry returns the earliest time after now when a currently trusted part of state expires.
func (s *Service) NextExpiry(state modelLive.State, now time.Time) (time.Time, bool) {
	vehicleExpiry := state.LastMovement.TrustedUntil
	hasVehicleExpiry := now.Before(vehicleExpiry)
	trustedCarPark, hasCarParkExpiry := s.trustedCarParks(state.LastCarPark, now).Get()
	carParkExpiry := trustedCarPark.TrustedUntil
	if !hasVehicleExpiry {
		return carParkExpiry, hasCarParkExpiry
	}
	if !hasCarParkExpiry || vehicleExpiry.Before(carParkExpiry) {
		return vehicleExpiry, true
	}
	return carParkExpiry, true
}

func (s *Service) nextExpiryAt(state modelLive.State, now time.Time) time.Time {
	nextExpiry, hasExpiry := s.NextExpiry(state, now)
	if !hasExpiry {
		return time.Time{}
	}
	// Notify just after the trust limit, when the expired part is omitted from the snapshot.
	return nextExpiry.Add(expiryNotificationDelay)
}
