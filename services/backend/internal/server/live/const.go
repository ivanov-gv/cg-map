package live

import "time"

const (
	maxStreamViewers     = 1000
	streamWriteTimeout   = 10 * time.Second
	streamPingInterval   = 30 * time.Second
	streamPingTimeout    = 10 * time.Second
	messageFormatVersion = 1
	timestampLayout      = "2006-01-02T15:04:05.000Z"
	coordinateScale      = 1_000_000
)
