package vehicles

import "time"

// MaxVehicleRows limits a vehicle feed to 2000 rows.
const MaxVehicleRows = 2000

// maxRouteUTF16Units limits route names to the contract's 32 UTF-16 code units.
const maxRouteUTF16Units = 32 // like JS String.prototype.slice

// Feed keeps snapshots fresh for 13 s, serves stale data for up to 60 s and caps refreshes at 8 s.
const (
	cacheTTL              = 13 * time.Second
	maxStaleAge           = 60 * time.Second
	defaultRefreshTimeout = 8 * time.Second
)

// DefaultPollInterval is how often an Observer checks the cache; a refresh follows within a second of expiry.
const DefaultPollInterval = time.Second
