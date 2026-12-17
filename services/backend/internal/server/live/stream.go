// Package live serves live snapshots as JSON messages to WebSocket viewers.
package live

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"sync"
	"time"

	"github.com/coder/websocket"
	serviceLive "github.com/ivanov-gv/cg-map/services/backend/internal/service/live"
)

// StreamHandler serves live messages over WebSocket and waits for accepted handlers to stop.
type StreamHandler struct {
	broadcaster    *serviceLive.Broadcaster
	mutex          sync.Mutex
	viewers        int
	maxViewers     int
	allViewersDone chan struct{}
}

// NewStreamHandler streams the broadcaster's current and updated snapshots as WebSocket text frames.
func NewStreamHandler(broadcaster *serviceLive.Broadcaster) *StreamHandler {
	return &StreamHandler{broadcaster: broadcaster, maxViewers: maxStreamViewers}
}

func (handler *StreamHandler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		w.Header().Set("Allow", http.MethodGet)
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if !handler.addViewer() {
		http.Error(w, "too many live viewers", http.StatusServiceUnavailable)
		return
	}
	defer handler.removeViewer()

	// Live data is public and read-only with no cookies, so the web app may connect from another origin.
	connection, err := websocket.Accept(w, r, &websocket.AcceptOptions{InsecureSkipVerify: true})
	if err != nil {
		return
	}

	readContext := connection.CloseRead(r.Context())
	defer func() {
		_ = connection.CloseNow()
		<-readContext.Done()
	}()

	updates, cancelSubscription := handler.broadcaster.Subscribe()
	defer cancelSubscription()

	pingTicker := time.NewTicker(streamPingInterval)
	defer pingTicker.Stop()

	for {
		select {
		case snapshot, isOpen := <-updates:
			if !isOpen {
				_ = connection.Close(websocket.StatusGoingAway, "going away")
				return
			}
			if err := writeStreamMessage(r.Context(), connection, toMessage(snapshot)); err != nil {
				return
			}
		case <-pingTicker.C:
			pingContext, cancelPing := context.WithTimeout(readContext, streamPingTimeout)
			err := connection.Ping(pingContext)
			cancelPing()
			if err != nil {
				return
			}
		case <-readContext.Done():
			return
		}
	}
}

func (handler *StreamHandler) addViewer() bool {
	handler.mutex.Lock()
	defer handler.mutex.Unlock()
	if handler.viewers >= handler.maxViewers {
		return false
	}
	if handler.viewers == 0 {
		handler.allViewersDone = make(chan struct{})
	}
	handler.viewers++
	return true
}

func (handler *StreamHandler) removeViewer() {
	handler.mutex.Lock()
	defer handler.mutex.Unlock()
	handler.viewers--
	if handler.viewers == 0 {
		close(handler.allViewersDone)
		handler.allViewersDone = nil
	}
}

func (handler *StreamHandler) viewerDoneChannel() <-chan struct{} {
	handler.mutex.Lock()
	defer handler.mutex.Unlock()
	if handler.viewers == 0 {
		closedChannel := make(chan struct{})
		close(closedChannel)
		return closedChannel
	}
	return handler.allViewersDone
}

// Wait returns when all accepted stream handlers stop, or ctx expires.
func (handler *StreamHandler) Wait(ctx context.Context) error {
	select {
	case <-handler.viewerDoneChannel():
		return nil
	case <-ctx.Done():
		return fmt.Errorf("ctx.Err: %w", ctx.Err())
	}
}

func writeStreamMessage(parentContext context.Context, connection *websocket.Conn, message Message) error {
	data, err := json.Marshal(message)
	if err != nil {
		return fmt.Errorf("json.Marshal [sentAt='%s']: %w", message.SentAt, err)
	}

	writeContext, cancelWrite := context.WithTimeout(parentContext, streamWriteTimeout)
	defer cancelWrite()
	if err := connection.Write(writeContext, websocket.MessageText, data); err != nil {
		return fmt.Errorf("connection.Write [bytes=%d, timeout=%s]: %w", len(data), streamWriteTimeout, err)
	}
	return nil
}
