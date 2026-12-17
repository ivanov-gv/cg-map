package epodgorica

import (
	"encoding/json"
	"time"
)

// carParksResponse is the provider envelope; its pointer distinguishes missing data.
type carParksResponse struct {
	Success bool          `json:"success"`
	Data    *carParksData `json:"data"`
}

// carParksData holds report metadata; pointers distinguish missing fields from zero values.
type carParksData struct {
	UpdatedAt *time.Time   `json:"updatedAt"`
	IsStale   *bool        `json:"isStale"`
	Lots      []carParkLot `json:"lots"`
}

// carParkLot holds one provider lot; its count pointer distinguishes missing from zero, while raw
// name and coordinates keep a wrong field type from failing the whole report.
type carParkLot struct {
	ID        int64           `json:"id"`
	FreeSpots *int            `json:"freeSpots"`
	Name      json.RawMessage `json:"name"`
	Longitude json.RawMessage `json:"longitude"`
	Latitude  json.RawMessage `json:"latitude"`
}
