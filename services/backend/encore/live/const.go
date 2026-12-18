package main

import "time"

const (
	databaseOperationTimeout = 5 * time.Second
	resubscribeDelay         = time.Second
	maxUpdateAttempts        = 5
	savedVersionsBufferSize  = 8
	expectedMgetReplyCount   = 2
	decimalBase              = 10
	int64BitSize             = 64

	liveStateKey          = "live-state"
	liveStateVersionKey   = "live-state-version"
	liveStateSavedChannel = "live-state-saved"
)
