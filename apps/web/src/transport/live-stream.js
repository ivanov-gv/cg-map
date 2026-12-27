const connectEnvelopeHeaderBytes = 5;
const connectDataFlag = 0x00;
const connectEndFlag = 0x02;
const initialReconnectDelayMilliseconds = 1000;
const reconnectDelayMultiplier = 2;
const maximumReconnectDelayMilliseconds = 30000;
const silenceTimeoutMilliseconds = 90000;
// The backend bounds each upstream body at 512 KB, so a real live state is far smaller.
const maximumFramePayloadBytes = 1024 * 1024;
const maximumVehicleCount = 2000;
const maximumVehiclePositionCount = 62;
const maximumCarParkCount = 200;
const maximumLineLength = 32;
const maximumCarParkNameLength = 100;
const minimumLongitude = 17.8;
const maximumLongitude = 21;
const minimumLatitude = 41.3;
const maximumLatitude = 44.1;
const maximumDirectionDegrees = 360;
const maximumFreeSpots = 2147483647;
const timestampPattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/;

// Read a frame header across buffered and incoming bytes without buffering its payload first.
function payloadLengthAt(unreadBytes, byteChunk, frameOffset) {
  const frameHeaderEnd = frameOffset + connectEnvelopeHeaderBytes;
  if (frameHeaderEnd <= unreadBytes.length) {
    return new DataView(unreadBytes.buffer, unreadBytes.byteOffset + frameOffset + 1, 4).getUint32(0);
  }
  if (frameOffset >= unreadBytes.length) {
    const frameHeaderOffset = frameOffset - unreadBytes.length + 1;
    return new DataView(byteChunk.buffer, byteChunk.byteOffset + frameHeaderOffset, 4).getUint32(0);
  }

  const frameHeaderBytes = new Uint8Array(connectEnvelopeHeaderBytes);
  frameHeaderBytes.set(unreadBytes.subarray(frameOffset));
  frameHeaderBytes.set(byteChunk.subarray(0, frameHeaderEnd - unreadBytes.length), unreadBytes.length - frameOffset);
  return new DataView(frameHeaderBytes.buffer).getUint32(1);
}

// Build the Connect JSON request body for an empty WatchRequest.
export function watchRequestBody() {
  const requestPayload = new TextEncoder().encode('{}');
  const requestBody = new Uint8Array(connectEnvelopeHeaderBytes + requestPayload.length);
  new DataView(requestBody.buffer).setUint32(1, requestPayload.length);
  requestBody.set(requestPayload, connectEnvelopeHeaderBytes);
  return requestBody;
}

// Collect any number of byte chunks and return every complete Connect envelope in order.
export class ConnectEnvelopeReader {
  constructor() {
    this.unreadBytes = new Uint8Array(0);
  }

  // Return every complete frame in this chunk and retain any partial frame for later.
  feed(byteChunk) {
    if (!(byteChunk instanceof Uint8Array)) throw new TypeError('Connect envelope chunks must be Uint8Array values');

    const combinedByteLength = this.unreadBytes.length + byteChunk.length;
    let frameOffset = 0;
    while (combinedByteLength - frameOffset >= connectEnvelopeHeaderBytes) {
      const payloadLength = payloadLengthAt(this.unreadBytes, byteChunk, frameOffset);
      if (payloadLength > maximumFramePayloadBytes) {
        throw new Error(
          `Connect envelope payload length ${payloadLength} exceeds limit ${maximumFramePayloadBytes} bytes`
        );
      }

      const frameEnd = frameOffset + connectEnvelopeHeaderBytes + payloadLength;
      if (frameEnd > combinedByteLength) break;
      frameOffset = frameEnd;
    }

    const frameBytes = new Uint8Array(combinedByteLength);
    frameBytes.set(this.unreadBytes);
    frameBytes.set(byteChunk, this.unreadBytes.length);
    const frames = [];
    frameOffset = 0;
    while (frameBytes.length - frameOffset >= connectEnvelopeHeaderBytes) {
      const flags = frameBytes[frameOffset];
      const payloadLength = new DataView(frameBytes.buffer, frameBytes.byteOffset + frameOffset + 1, 4).getUint32(0);
      const frameEnd = frameOffset + connectEnvelopeHeaderBytes + payloadLength;
      if (frameEnd > frameBytes.length) break;
      if (flags !== connectDataFlag && flags !== connectEndFlag) {
        throw new Error(`Unsupported Connect envelope flags: ${flags}`);
      }

      frames.push({
        isEnd: flags === connectEndFlag,
        payload: frameBytes.subarray(frameOffset + connectEnvelopeHeaderBytes, frameEnd)
      });
      frameOffset = frameEnd;
    }
    this.unreadBytes = frameBytes.slice(frameOffset);
    return frames;
  }
}

// Parse a WatchResponse payload into validated domain data with millisecond timestamps.
export function parseLiveState(payload, deviceNow) {
  if (!(payload instanceof Uint8Array)) throw new TypeError('Live state payload must be a Uint8Array');
  if (!Number.isFinite(deviceNow)) throw new TypeError('Device time must be a finite millisecond timestamp');

  let watchResponse;
  try {
    const responseText = new TextDecoder('utf-8', {fatal: true}).decode(payload);
    watchResponse = JSON.parse(responseText);
  } catch (error) {
    throw new Error(`Invalid WatchResponse JSON: ${error.message}`, {cause: error});
  }

  const responseObject = requireObject(watchResponse, 'WatchResponse');
  const liveState = requireObject(responseObject.state, 'WatchResponse.state');
  const sentAtMilliseconds = parseTimestamp(liveState.sentAt, 'state.sentAt');
  return {
    serverClockOffsetMilliseconds: sentAtMilliseconds - deviceNow,
    vehicles: parseVehicleState(liveState.vehicles),
    carParks: parseCarParkState(liveState.carParks)
  };
}

// Parse the optional vehicle part; an unset part cannot be trusted and returns null.
function parseVehicleState(value) {
  if (value === undefined || value === null) return null;
  const vehicleState = requireObject(value, 'state.vehicles');
  const startsAtMilliseconds = parseTimestamp(vehicleState.startsAt, 'state.vehicles.startsAt');
  const trustedUntilMilliseconds = parseTimestamp(vehicleState.trustedUntil, 'state.vehicles.trustedUntil');
  const vehicleRecords = vehicleState.vehicles ?? [];
  if (!Array.isArray(vehicleRecords) || vehicleRecords.length > maximumVehicleCount) {
    throw new Error(`state.vehicles.vehicles must be an array of at most ${maximumVehicleCount} vehicles`);
  }

  return {
    startsAtMilliseconds,
    trustedUntilMilliseconds,
    list: vehicleRecords.map((vehicle, index) => parseVehicle(vehicle, `state.vehicles.vehicles[${index}]`))
  };
}

// Validate one vehicle and copy its identity, line and positions into the domain shape.
function parseVehicle(value, fieldPath) {
  const vehicle = requireObject(value, fieldPath);
  if (typeof vehicle.id !== 'string' || vehicle.id.length === 0) {
    throw new Error(`${fieldPath}.id must be a nonempty string`);
  }
  const lineCharacterCount = typeof vehicle.line === 'string' ? countCharacters(vehicle.line) : 0;
  if (lineCharacterCount < 1 || lineCharacterCount > maximumLineLength) {
    throw new Error(`${fieldPath}.line must contain 1 to ${maximumLineLength} characters`);
  }

  const positions = vehicle.positions;
  if (!Array.isArray(positions) || positions.length === 0 || positions.length > maximumVehiclePositionCount) {
    throw new Error(`${fieldPath}.positions must contain 1 to ${maximumVehiclePositionCount} positions`);
  }

  return {
    id: vehicle.id,
    line: vehicle.line,
    positions: positions.map((position, index) =>
      parseVehiclePosition(position, `${fieldPath}.positions[${index}]`)
    )
  };
}

// Validate one vehicle position and preserve its direction only when it is present.
function parseVehiclePosition(value, fieldPath) {
  const position = requireObject(value, fieldPath);
  const coordinates = parseCoordinates(position, fieldPath);
  const directionDegrees = position.directionDegrees;
  if (directionDegrees !== undefined && directionDegrees !== null) {
    const isValidDirection =
      typeof directionDegrees === 'number' &&
      Number.isFinite(directionDegrees) &&
      directionDegrees >= 0 &&
      directionDegrees < maximumDirectionDegrees;
    if (!isValidDirection) {
      throw new Error(`${fieldPath}.directionDegrees must be in [0, ${maximumDirectionDegrees})`);
    }
    coordinates.directionDegrees = directionDegrees;
  }
  return coordinates;
}

// Parse the optional car-park part; an unset part cannot be trusted and returns null.
function parseCarParkState(value) {
  if (value === undefined || value === null) return null;
  const carParkState = requireObject(value, 'state.carParks');
  const trustedUntilMilliseconds = parseTimestamp(carParkState.trustedUntil, 'state.carParks.trustedUntil');
  const carParkRecords = carParkState.carParks ?? [];
  if (!Array.isArray(carParkRecords) || carParkRecords.length > maximumCarParkCount) {
    throw new Error(`state.carParks.carParks must be an array of at most ${maximumCarParkCount} car parks`);
  }

  return {
    trustedUntilMilliseconds,
    list: carParkRecords.map((carPark, index) => parseCarPark(carPark, `state.carParks.carParks[${index}]`))
  };
}

// Validate one car park and apply the protobuf zero default for free spots.
function parseCarPark(value, fieldPath) {
  const carPark = requireObject(value, fieldPath);
  const id = carPark.id;
  if (typeof id !== 'string' || !/^[1-9][0-9]{0,17}$/.test(id)) {
    throw new Error(`${fieldPath}.id must be a positive decimal ID`);
  }

  const freeSpots = carPark.freeSpots ?? 0;
  if (!Number.isInteger(freeSpots) || freeSpots < 0 || freeSpots > maximumFreeSpots) {
    throw new Error(`${fieldPath}.freeSpots must be a nonnegative int32`);
  }

  const parsedCarPark = {id, freeSpots};
  if (carPark.name !== undefined && carPark.name !== null) {
    const nameCharacterCount = typeof carPark.name === 'string' ? countCharacters(carPark.name) : 0;
    if (nameCharacterCount < 1 || nameCharacterCount > maximumCarParkNameLength) {
      throw new Error(`${fieldPath}.name must contain 1 to ${maximumCarParkNameLength} characters`);
    }
    parsedCarPark.name = carPark.name;
  }
  if (carPark.position !== undefined && carPark.position !== null) {
    parsedCarPark.position = parseCoordinates(carPark.position, `${fieldPath}.position`);
  }
  return parsedCarPark;
}

// Validate and return Montenegro-bounded WGS84 coordinates.
function parseCoordinates(value, fieldPath) {
  const position = requireObject(value, fieldPath);
  const longitude = position.longitude;
  const latitude = position.latitude;
  if (!isWithinRange(longitude, minimumLongitude, maximumLongitude)) {
    throw new Error(`${fieldPath}.longitude must be in [${minimumLongitude}, ${maximumLongitude}]`);
  }
  if (!isWithinRange(latitude, minimumLatitude, maximumLatitude)) {
    throw new Error(`${fieldPath}.latitude must be in [${minimumLatitude}, ${maximumLatitude}]`);
  }
  return {longitude, latitude};
}

// Convert a valid protobuf RFC 3339 timestamp to milliseconds since the epoch.
function parseTimestamp(value, fieldPath) {
  if (typeof value !== 'string' || !timestampPattern.test(value)) {
    throw new Error(`${fieldPath} must be a valid RFC 3339 timestamp`);
  }
  const timestampMilliseconds = Date.parse(value);
  if (!Number.isFinite(timestampMilliseconds)) throw new Error(`${fieldPath} must be a valid RFC 3339 timestamp`);
  return timestampMilliseconds;
}

function requireObject(value, fieldPath) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${fieldPath} must be an object`);
  }
  return value;
}

function countCharacters(value) {
  return Array.from(value).length;
}

function isWithinRange(value, minimum, maximum) {
  return typeof value === 'number' && Number.isFinite(value) && value >= minimum && value <= maximum;
}

// Keep one active connection; invalid messages are logged and leave the last accepted state untouched.
export class LiveStream {
  // requestLiveStreamURL returns the stream's URL, null when the host has no stream, or throws to be asked again.
  constructor({
    requestLiveStreamURL,
    fetchImpl = (...argumentsList) => globalThis.fetch(...argumentsList),
    schedule = (...argumentsList) => globalThis.setTimeout(...argumentsList),
    cancel = (...argumentsList) => globalThis.clearTimeout(...argumentsList),
    now = Date.now,
    onState = () => {}
  }) {
    this.requestLiveStreamURL = requestLiveStreamURL;
    this.fetchImpl = fetchImpl;
    this.schedule = schedule;
    this.cancel = cancel;
    this.now = now;
    this.onState = onState;
    this.isRunning = false;
    this.generation = 0;
    this.controller = null;
    this.reader = null;
    this.silenceTimer = null;
    this.reconnectTimer = null;
    this.reconnectDelayMilliseconds = initialReconnectDelayMilliseconds;
  }

  start() {
    if (this.isRunning) return;
    this.isRunning = true;
    void this.connect();
  }

  stop() {
    this.isRunning = false;
    this.generation += 1;
    this.clearSilenceTimer();
    this.clearReconnectTimer();
    this.controller?.abort();
    if (this.reader) void this.reader.cancel().catch(() => {});
    this.controller = null;
    this.reader = null;
  }

  // Run one Watch connection and schedule another attempt on end or failure.
  async connect() {
    if (!this.isRunning) return;
    const generation = ++this.generation;
    const controller = new AbortController();
    this.controller = controller;
    let streamReader = null;
    this.restartSilenceTimer(generation, controller);

    try {
      const liveStreamURL = await this.requestLiveStreamURL(controller.signal);
      if (!this.isCurrentGeneration(generation)) return;
      if (liveStreamURL === null) {
        this.stop();
        return;
      }
      const response = await this.fetchImpl(liveStreamURL, {
        method: 'POST',
        headers: {'Content-Type': 'application/connect+json'},
        body: watchRequestBody(),
        signal: controller.signal
      });
      if (!this.isCurrentGeneration(generation)) return;
      if (!response.ok) throw new Error(`Live Watch returned HTTP ${response.status}`);
      if (!response.body) throw new Error('Live Watch response has no body');

      streamReader = response.body.getReader();
      this.reader = streamReader;
      const envelopeReader = new ConnectEnvelopeReader();
      const textDecoder = new TextDecoder('utf-8', {fatal: true});
      while (this.isCurrentGeneration(generation)) {
        const shouldStopReading = await this.processStreamChunk(streamReader, envelopeReader, textDecoder, generation, controller);
        if (shouldStopReading) break;
      }
    } catch (error) {
      if (this.isCurrentGeneration(generation) && !controller.signal.aborted) {
        console.error('Live stream connection failed; reconnecting.', error);
      }
    } finally {
      if (streamReader) await streamReader.cancel().catch(() => {});
      if (this.reader === streamReader) this.reader = null;
      if (this.controller === controller) this.controller = null;
      if (this.isCurrentGeneration(generation)) {
        this.clearSilenceTimer();
        this.scheduleReconnect(generation);
      }
    }
  }

  // Read one stream chunk, returning true when the current stream should stop.
  async processStreamChunk(streamReader, envelopeReader, textDecoder, generation, controller) {
    const {value, done} = await streamReader.read();
    if (!this.isCurrentGeneration(generation)) return true;
    if (done) return true;

    const frames = envelopeReader.feed(value ?? new Uint8Array(0));
    for (const frame of frames) {
      if (!this.isCurrentGeneration(generation)) return true;
      if (this.processConnectFrame(frame, textDecoder, generation, controller)) return true;
    }
    return false;
  }

  // Restart the 90-second deadline after a complete message from this connection.
  restartSilenceTimer(generation, controller) {
    this.clearSilenceTimer();
    this.silenceTimer = this.schedule(() => {
      if (!this.isCurrentGeneration(generation)) return;
      this.silenceTimer = null;
      controller.abort();
    }, silenceTimeoutMilliseconds);
  }

  // Dispatch a frame and return true when it ends the current stream.
  processConnectFrame(frame, textDecoder, generation, controller) {
    this.restartSilenceTimer(generation, controller);
    if (frame.isEnd) {
      this.reportEndError(frame.payload, textDecoder);
      return true;
    }

    let state;
    try {
      state = parseLiveState(frame.payload, this.now());
    } catch (error) {
      console.error('Invalid live stream message; keeping the previous state.', error);
      return false;
    }
    this.reconnectDelayMilliseconds = initialReconnectDelayMilliseconds;
    this.onState(state);
    return false;
  }

  clearSilenceTimer() {
    if (this.silenceTimer === null) return;
    this.cancel(this.silenceTimer);
    this.silenceTimer = null;
  }

  scheduleReconnect(generation) {
    if (!this.isCurrentGeneration(generation) || this.reconnectTimer !== null) return;
    const reconnectDelayMilliseconds = this.reconnectDelayMilliseconds;
    const nextReconnectDelayMilliseconds = Math.min(
      reconnectDelayMilliseconds * reconnectDelayMultiplier,
      maximumReconnectDelayMilliseconds
    );
    this.reconnectDelayMilliseconds = nextReconnectDelayMilliseconds;
    this.reconnectTimer = this.schedule(() => {
      if (!this.isCurrentGeneration(generation)) return;
      this.reconnectTimer = null;
      void this.connect();
    }, reconnectDelayMilliseconds);
  }

  clearReconnectTimer() {
    if (this.reconnectTimer === null) return;
    this.cancel(this.reconnectTimer);
    this.reconnectTimer = null;
  }

  isCurrentGeneration(generation) {
    return this.isRunning && this.generation === generation;
  }

  // Report a server-provided end error without preventing the reconnect.
  reportEndError(payload, textDecoder) {
    if (payload.length === 0) return;
    try {
      const endMessage = JSON.parse(textDecoder.decode(payload));
      if (endMessage.error) console.error('Live stream ended with a server error.', endMessage.error);
    } catch (error) {
      console.error('Invalid live stream end message.', error);
    }
  }
}