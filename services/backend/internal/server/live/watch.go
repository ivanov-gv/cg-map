// Package live serves trusted live-state updates to API viewers.
package live

import (
	"context"
	"fmt"
	"time"

	"connectrpc.com/connect/v2"
	livev1 "github.com/ivanov-gv/cg-map/services/backend/gen/cgmap/live/v1"
	"github.com/ivanov-gv/cg-map/services/backend/gen/cgmap/live/v1/livev1connect"
)

// Watch sends the current state and every subsequent broadcaster update.
func (handler *Handler) Watch(ctx context.Context, _ *livev1.WatchRequest, stream livev1connect.LiveServiceWatchServerStream) error {
	callInfo, hasCallInfo := connect.CallInfoForServerContext(ctx)
	if hasCallInfo {
		callInfo.ResponseHeader().Set("Cache-Control", "no-store")
	}
	if !handler.addViewer() {
		handler.recorder.StreamRefused()
		return connect.NewError(connect.CodeResourceExhausted, errTooManyLiveViewers.Error())
	}
	handler.recorder.StreamOpened()
	defer func() {
		handler.recorder.StreamClosed()
		handler.removeViewer()
	}()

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
			handler.recorder.StateSent()
		}
	}
}

// Wait waits for all active Watch RPC handlers to finish.
func (handler *Handler) Wait(ctx context.Context) error {
	if err := ctx.Err(); err != nil {
		return fmt.Errorf("ctx.Err [phase='before wait']: %w", err)
	}
	viewersDone := handler.currentViewersDone()
	if viewersDone == nil {
		return nil
	}
	select {
	case <-viewersDone:
		return nil
	case <-ctx.Done():
		return fmt.Errorf("ctx.Err [phase='waiting for Watch handlers']: %w", ctx.Err())
	}
}

func (handler *Handler) addViewer() bool {
	handler.viewerMutex.Lock()
	defer handler.viewerMutex.Unlock()
	if handler.viewers >= handler.maxViewers {
		return false
	}
	if handler.viewers == 0 {
		handler.viewersDone = make(chan struct{})
	}
	handler.viewers++
	return true
}

func (handler *Handler) removeViewer() {
	handler.viewerMutex.Lock()
	defer handler.viewerMutex.Unlock()
	handler.viewers--
	if handler.viewers == 0 {
		close(handler.viewersDone)
	}
}

func (handler *Handler) currentViewersDone() chan struct{} {
	handler.viewerMutex.Lock()
	defer handler.viewerMutex.Unlock()
	if handler.viewers == 0 {
		return nil
	}
	return handler.viewersDone
}
