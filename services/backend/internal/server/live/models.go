package live

// Message is the Go representation of live.schema.json.
type Message struct {
	Version  int            `json:"version"`
	SentAt   string         `json:"sentAt"`
	Vehicles *VehiclesBlock `json:"vehicles,omitempty"`
	CarParks *CarParksBlock `json:"carParks,omitempty"`
}

// VehiclesBlock is the vehicles section of Message.
type VehiclesBlock struct {
	StartsAt     string        `json:"startsAt"`
	TrustedUntil string        `json:"trustedUntil"`
	Items        []VehicleItem `json:"items"`
}

// VehicleItem is one vehicle and its second-by-second positions in Message.
type VehicleItem struct {
	ID        string            `json:"id"`
	Line      string            `json:"line"`
	Positions []VehiclePosition `json:"positions"`
}

// VehiclePosition is one position entry [longitude, latitude, direction].
type VehiclePosition [3]any

// CarParksBlock is the car parks section of Message.
type CarParksBlock struct {
	TrustedUntil string             `json:"trustedUntil"`
	FreeSpots    []CarParkFreeSpots `json:"freeSpots"`
}

// CarParkPosition is one WGS84 position entry [longitude, latitude].
type CarParkPosition [2]float64

// CarParkFreeSpots is one car park with its free-spot count and optional display metadata in Message.
type CarParkFreeSpots struct {
	ID        int64            `json:"id"`
	FreeSpots int              `json:"freeSpots"`
	Name      string           `json:"name,omitempty"`
	Position  *CarParkPosition `json:"position,omitempty"`
}
