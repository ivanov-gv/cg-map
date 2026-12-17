package main

import (
	"sync"

	modelLive "github.com/ivanov-gv/cg-map/services/backend/internal/model/live"
	"github.com/samber/mo"
)

// store caches one state version while PostgreSQL coordinates all instances.
type store struct {
	mutex          sync.Mutex
	version        int64
	state          modelLive.State
	invalidVersion mo.Option[int64]
}

// rowScanner is the shared Scan method of Encore query rows and transactions.
type rowScanner interface {
	Scan(dest ...any) error
}
