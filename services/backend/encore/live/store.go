// Package main runs the Encore service and stores its shared live state in Redis.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"strconv"
	"sync"
	"time"

	modelLive "github.com/ivanov-gv/cg-map/services/backend/internal/model/live"
	backendLive "github.com/ivanov-gv/cg-map/services/backend/internal/service/live"
	liveStorage "github.com/ivanov-gv/cg-map/services/backend/internal/storage/livestate"
	"github.com/samber/lo"
	"github.com/samber/mo"
	"sdk.encore.dev/v2/storage/redis"
)

var database = redis.NewDatabase("live", redis.DatabaseConfig{Persistent: true})

var saveLiveStateScript = redis.NewScript(`
	local currentVersion = redis.call("GET", KEYS[1])
	local savedVersion
	if currentVersion then
		if currentVersion ~= ARGV[1] then
			return 0
		end
		savedVersion = redis.call("INCR", KEYS[1])
	else
		local currentTime = redis.call("TIME")
		savedVersion = tonumber(currentTime[1]) * 1000 + math.floor(tonumber(currentTime[2]) / 1000)
		redis.call("SET", KEYS[1], string.format("%.0f", savedVersion))
	end
	redis.call("SET", KEYS[2], ARGV[2])
	return savedVersion
`)

// store caches one state version while Redis coordinates all instances.
type store struct {
	mutex          sync.Mutex
	version        int64
	state          modelLive.State
	invalidVersion mo.Option[int64]
}

var _ backendLive.Store = (*store)(nil)

// Load returns shared state, reading JSON only when the stored version changes.
func (store *store) Load(ctx context.Context) (modelLive.Saved, error) {
	queryContext, cancel := context.WithTimeout(ctx, databaseOperationTimeout)
	defer cancel()

	version, hasVersion, err := readVersion(queryContext)
	if err != nil {
		return modelLive.Saved{}, fmt.Errorf("readVersion [key='%s']: %w", liveStateVersionKey, err)
	}
	if !hasVersion {
		return modelLive.Saved{}, nil
	}
	cachedVersion, cachedState := store.cached()
	if version == cachedVersion {
		return modelLive.Saved{Version: cachedVersion, State: cachedState}, nil
	}
	saved, _, err := store.readCurrent(queryContext)
	if err != nil {
		return modelLive.Saved{}, fmt.Errorf("store.readCurrent [version=%d]: %w", version, err)
	}
	store.remember(saved.Version, saved.State)
	return saved, nil
}

// Update applies change against the newest state, retrying up to five times on concurrent writes.
func (store *store) Update(ctx context.Context, change func(modelLive.State) modelLive.State) (modelLive.Saved, error) {
	operationContext, cancel := context.WithTimeout(ctx, databaseOperationTimeout)
	defer cancel()

	for range maxUpdateAttempts {
		saved, isSaved, err := store.tryUpdate(operationContext, change)
		if err != nil {
			return modelLive.Saved{}, err
		}
		if isSaved {
			return saved, nil
		}
	}
	return modelLive.Saved{}, fmt.Errorf("live state update [attempts=%d]: %w", maxUpdateAttempts, errConcurrentUpdate)
}

// SavedVersions subscribes to saved state notifications, reconnecting after errors until ctx ends.
func (store *store) SavedVersions(ctx context.Context) <-chan int64 {
	versions := make(chan int64, savedVersionsBufferSize)
	if ctx.Err() != nil {
		close(versions)
		return versions
	}
	subscription, err := database.Pubsub.Subscribe(ctx, liveStateSavedChannel)
	go forwardSavedVersions(ctx, subscription, err, versions)
	return versions
}

func (store *store) tryUpdate(
	operationContext context.Context,
	change func(modelLive.State) modelLive.State,
) (modelLive.Saved, bool, error) {
	currentSaved, readVersion, err := store.readCurrent(operationContext)
	if err != nil {
		return modelLive.Saved{}, false, fmt.Errorf("store.readCurrent [timeout=%s]: %w", databaseOperationTimeout, err)
	}
	updatedState := change(currentSaved.State)
	if err := operationContext.Err(); err != nil {
		return modelLive.Saved{}, false, fmt.Errorf("operationContext.Err [timeout=%s]: %w", databaseOperationTimeout, err)
	}
	encodedRecord, err := json.Marshal(liveStorage.ToRecord(modelLive.Saved{State: updatedState}))
	if err != nil {
		return modelLive.Saved{}, false, fmt.Errorf("json.Marshal [state]: %w", err)
	}
	savedVersion, err := database.Script(saveLiveStateScript).
		Key(liveStateVersionKey).
		Key(liveStateKey).
		Arg(readVersion).
		Arg(encodedRecord).
		Invoke(operationContext).
		Int64()
	if err != nil {
		return modelLive.Saved{}, false, fmt.Errorf("database.Script [expectedVersion=%d]: %w", readVersion, err)
	}
	if savedVersion == 0 {
		return modelLive.Saved{}, false, nil
	}
	updatedSaved := modelLive.Saved{Version: savedVersion, State: updatedState}
	store.remember(savedVersion, updatedState)
	if _, err := database.Pubsub.Publish(operationContext, liveStateSavedChannel, savedVersion); err != nil {
		log.Printf("live state version %d: publish failed: %v", savedVersion, err)
	}
	return updatedSaved, true, nil
}

func readVersion(queryContext context.Context) (int64, bool, error) {
	version, err := database.String.Get(queryContext, liveStateVersionKey).Int64()
	if errors.Is(err, redis.ErrNil) {
		return 0, false, nil
	}
	if err != nil {
		return 0, false, fmt.Errorf("database.String.Get [key='%s']: %w", liveStateVersionKey, err)
	}
	return version, true, nil
}

func (store *store) readCurrent(queryContext context.Context) (modelLive.Saved, int64, error) {
	replies, err := database.String.Mget(queryContext, liveStateVersionKey, liveStateKey).Replies()
	if err != nil {
		return modelLive.Saved{}, 0, fmt.Errorf(
			"database.String.Mget [versionKey='%s', stateKey='%s']: %w",
			liveStateVersionKey,
			liveStateKey,
			err,
		)
	}
	versionReply, hasVersionReply := lo.First(replies)
	stateReply, hasStateReply := lo.Last(replies)
	if !hasVersionReply || !hasStateReply || len(replies) != expectedMgetReplyCount {
		return modelLive.Saved{}, 0, fmt.Errorf("live state replies [count=%d]: %w", len(replies), errUnexpectedReplyCount)
	}
	if versionReply.IsNil() {
		return modelLive.Saved{}, 0, nil
	}
	version, err := versionReply.Int64()
	if err != nil {
		return modelLive.Saved{}, 0, fmt.Errorf("versionReply.Int64 [key='%s']: %w", liveStateVersionKey, err)
	}
	if stateReply.IsNil() {
		return modelLive.Saved{}, version, nil
	}
	stateJSON, err := stateReply.Bytes()
	if err != nil {
		return modelLive.Saved{}, 0, fmt.Errorf("stateReply.Bytes [key='%s']: %w", liveStateKey, err)
	}
	return store.decodeSaved(version, stateJSON), version, nil
}

func (store *store) decodeSaved(version int64, stateJSON []byte) modelLive.Saved {
	var record liveStorage.Record
	if err := json.Unmarshal(stateJSON, &record); err != nil {
		store.logDecodeFailure(version, err)
		return modelLive.Saved{Version: version}
	}
	return liveStorage.FromRecord(record, version)
}

func forwardSavedVersions(
	ctx context.Context,
	subscription *redis.Subscription,
	subscribeErr error,
	versions chan<- int64,
) {
	defer close(versions)
	for {
		if subscribeErr == nil {
			receiveErr := receiveSavedVersions(ctx, subscription, versions)
			_ = subscription.Close()
			if ctx.Err() != nil {
				return
			}
			log.Printf("live state subscription ended: %v", receiveErr)
		} else {
			if ctx.Err() != nil {
				return
			}
			log.Printf("live state subscribe failed: %v", subscribeErr)
		}
		if !waitForResubscribe(ctx) {
			return
		}
		subscription, subscribeErr = database.Pubsub.Subscribe(ctx, liveStateSavedChannel)
	}
}

func receiveSavedVersions(
	ctx context.Context,
	subscription *redis.Subscription,
	versions chan<- int64,
) error {
	for {
		message, err := subscription.Next(ctx)
		if err != nil {
			return fmt.Errorf("subscription.Next [channel='%s']: %w", liveStateSavedChannel, err)
		}
		version, err := strconv.ParseInt(string(message.Payload), decimalBase, int64BitSize)
		if err != nil {
			log.Printf("live state notification %q: %v", message.Payload, err)
			continue
		}
		select {
		case versions <- version:
		case <-ctx.Done():
			return fmt.Errorf("ctx.Err [channel='%s']: %w", liveStateSavedChannel, ctx.Err())
		}
	}
}

func waitForResubscribe(ctx context.Context) bool {
	timer := time.NewTimer(resubscribeDelay)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-timer.C:
		return true
	}
}

// cached returns the last state observed by this instance.
func (store *store) cached() (int64, modelLive.State) {
	store.mutex.Lock()
	defer store.mutex.Unlock()
	return store.version, store.state
}

// remember advances the local cache without replacing a newer version.
func (store *store) remember(version int64, state modelLive.State) {
	store.mutex.Lock()
	defer store.mutex.Unlock()
	if version <= store.version {
		return
	}
	store.version = version
	store.state = state
}

func (store *store) logDecodeFailure(version int64, decodeErr error) {
	if store.markInvalidVersion(version) {
		log.Printf("live state version %d: decode failed; using empty state: %v", version, decodeErr)
	}
}

func (store *store) markInvalidVersion(version int64) bool {
	store.mutex.Lock()
	defer store.mutex.Unlock()
	invalidVersion, hasInvalidVersion := store.invalidVersion.Get()
	if hasInvalidVersion && invalidVersion == version {
		return false
	}
	store.invalidVersion = mo.Some(version)
	return true
}
