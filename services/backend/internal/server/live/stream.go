// Package live serves live service messages to WebSocket viewers.
package live

import (
	"context"
	"encoding/json"
	"net/http"
	"sync"
	"time"

	"github.com/coder/websocket"
	serviceLive "github.com/ivanov-gv/cg-map/services/backend/internal/service/live"
)

const (
	maxStreamViewers   = 1000
	streamWriteTimeout = 10 * time.Second
	streamPingInterval = 30 * time.Second
	streamPingTimeout  = 10 * time.Second
)

type streamHandler struct {
	broadcaster *serviceLive.Broadcaster
	mutex       sync.Mutex
	viewers     int
	maxViewers  int
	handlers    sync.WaitGroup
}

// StreamHandler serves live messages and waits for accepted handlers to stop.
type StreamHandler interface {
	http.Handler
	Wait(context.Context) error
}

// NewStreamHandler streams the broadcaster's current and updated messages as WebSocket text frames.
func NewStreamHandler(broadcaster *serviceLive.Broadcaster) StreamHandler {
	return &streamHandler{broadcaster: broadcaster, maxViewers: maxStreamViewers}
}

func (handler *streamHandler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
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
		case message, isOpen := <-updates:
			if !isOpen {
				_ = connection.Close(websocket.StatusGoingAway, "going away")
				return
			}
			if err := writeStreamMessage(r.Context(), connection, message); err != nil {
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

func (handler *streamHandler) addViewer() bool {
	handler.mutex.Lock()
	defer handler.mutex.Unlock()
	if handler.viewers >= handler.maxViewers {
		return false
	}
	handler.viewers++
	handler.handlers.Add(1)
	return true
}

func (handler *streamHandler) removeViewer() {
	handler.mutex.Lock()
	defer handler.mutex.Unlock()
	handler.viewers--
	handler.handlers.Done()
}

// Wait returns when all accepted stream handlers stop, or ctx expires.
func (handler *streamHandler) Wait(ctx context.Context) error {
	finished := make(chan struct{})
	go func() {
		handler.handlers.Wait()
		close(finished)
	}()
	select {
	case <-finished:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func writeStreamMessage(parentContext context.Context, connection *websocket.Conn, message serviceLive.Message) error {
	data, err := json.Marshal(message)
	if err != nil {
		return err
	}

	writeContext, cancelWrite := context.WithTimeout(parentContext, streamWriteTimeout)
	defer cancelWrite()
	return connection.Write(writeContext, websocket.MessageText, data)
}
