// Package live serves trusted live-state updates to API viewers.
package live

import (
	"context"
	"fmt"
	"sync"
	"time"

	"connectrpc.com/connect/v2"
	livev1 "github.com/ivanov-gv/cg-map/services/backend/gen/cgmap/live/v1"
	"github.com/ivanov-gv/cg-map/services/backend/gen/cgmap/live/v1/livev1connect"
	serviceLive "github.com/ivanov-gv/cg-map/services/backend/internal/service/live"
)

// WatchHandler serves the current trusted state and its updates to live viewers.
type WatchHandler struct {
	livev1connect.UnimplementedLiveServiceHandler
	broadcaster *serviceLive.Broadcaster
	mutex       sync.Mutex
	viewers     int
	maxViewers  int
	viewersDone chan struct{}
}

// NewWatchHandler creates a live Watch RPC handler backed by broadcaster.
func NewWatchHandler(broadcaster *serviceLive.Broadcaster) *WatchHandler {
	return &WatchHandler{broadcaster: broadcaster, maxViewers: maxWatchViewers}
}

// Watch sends the current state and every subsequent broadcaster update.
func (handler *WatchHandler) Watch(ctx context.Context, _ *livev1.WatchRequest, stream livev1connect.LiveServiceWatchServerStream) error {
	callInfo, _ := connect.CallInfoForServerContext(ctx)
	callInfo.ResponseHeader().Set("Cache-Control", "no-store")
	if !handler.addViewer() {
		return connect.NewError(connect.CodeResourceExhausted, "too many live viewers")
	}
	defer handler.removeViewer()

	updates, cancelSubscription := handler.broadcaster.Subscribe()
	defer cancelSubscription()
	for {
		select {
		case <-ctx.Done():
			return nil
		case snapshot, isOpen := <-updates:
			if !isOpen {
				return nil
			}
			sentAt := time.Now()
			state := toLiveState(snapshot, sentAt)
			if err := stream.Send(&livev1.WatchResponse{State: state}); err != nil {
				return fmt.Errorf("stream.Send [sentAt=%s]: %w", sentAt, err)
			}
		}
	}
}

// Wait waits for all active Watch RPC handlers to finish.
func (handler *WatchHandler) Wait(ctx context.Context) error {
	if err := ctx.Err(); err != nil {
		return fmt.Errorf("ctx.Err [waiting for Watch handlers]: %w", err)
	}
	viewersDone := handler.currentViewersDone()
	if viewersDone == nil {
		return nil
	}
	select {
	case <-viewersDone:
		return nil
	case <-ctx.Done():
		return fmt.Errorf("ctx.Err [waiting for Watch handlers]: %w", ctx.Err())
	}
}

func (handler *WatchHandler) addViewer() bool {
	handler.mutex.Lock()
	defer handler.mutex.Unlock()
	if handler.viewers >= handler.maxViewers {
		return false
	}
	if handler.viewers == 0 {
		handler.viewersDone = make(chan struct{})
	}
	handler.viewers++
	return true
}

func (handler *WatchHandler) removeViewer() {
	handler.mutex.Lock()
	defer handler.mutex.Unlock()
	handler.viewers--
	if handler.viewers == 0 {
		close(handler.viewersDone)
	}
}

func (handler *WatchHandler) currentViewersDone() chan struct{} {
	handler.mutex.Lock()
	defer handler.mutex.Unlock()
	if handler.viewers == 0 {
		return nil
	}
	return handler.viewersDone
}

var _ livev1connect.LiveServiceHandler = (*WatchHandler)(nil)
