const liveStreamURL = 'https://api-staging-cg-map-vzfi.encr.app/cgmap.live.v1.LiveService/Watch';
const connectEnvelopeHeaderBytes = 5;
const connectDataFlag = 0x00;
const connectEndFlag = 0x02;
const reconnectDelayMilliseconds = 1000;
const silenceTimeoutMilliseconds = 90000;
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
const maximumCarParkId = 9223372036854775807n;
const minimumTimestampMilliseconds = -62135596800000;
const maximumTimestampMilliseconds = 253402300799999;
const timestampPattern = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/;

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
    this.header = new Uint8Array(connectEnvelopeHeaderBytes);
    this.headerOffset = 0;
    this.payloadBuffer = null;
    this.payloadLength = 0;
    this.payloadOffset = 0;
    this.payloadIsEnd = false;
  }

  // Return every complete frame in this chunk and retain any partial frame for later.
  feed(byteChunk) {
    if (!(byteChunk instanceof Uint8Array)) throw new TypeError('Connect envelope chunks must be Uint8Array values');

    const frames = [];
    let chunkOffset = 0;
    while (chunkOffset < byteChunk.length) {
      if (this.payloadBuffer === null) {
        const headerBytesToCopy = Math.min(connectEnvelopeHeaderBytes - this.headerOffset, byteChunk.length - chunkOffset);
        this.header.set(byteChunk.subarray(chunkOffset, chunkOffset + headerBytesToCopy), this.headerOffset);
        this.headerOffset += headerBytesToCopy;
        chunkOffset += headerBytesToCopy;
        if (this.headerOffset < connectEnvelopeHeaderBytes) continue;

        const flags = this.header[0];
        if (flags !== connectDataFlag && flags !== connectEndFlag) {
          throw new Error(`Unsupported Connect envelope flags: ${flags}`);
        }
        this.payloadLength = new DataView(this.header.buffer).getUint32(1);
        this.payloadBuffer = new Uint8Array(0);
        this.payloadOffset = 0;
        this.payloadIsEnd = flags === connectEndFlag;
        this.headerOffset = 0;
        if (this.payloadLength === 0) {
          frames.push({isEnd: this.payloadIsEnd, payload: new Uint8Array(0)});
          this.payloadBuffer = null;
          continue;
        }
      }

      const payloadBytesToCopy = Math.min(this.payloadLength - this.payloadOffset, byteChunk.length - chunkOffset);
      const requiredBufferLength = this.payloadOffset + payloadBytesToCopy;
      if (requiredBufferLength > this.payloadBuffer.length) {
        const nextBufferLength = Math.min(
          this.payloadLength,
          Math.max(requiredBufferLength, this.payloadBuffer.length === 0 ? 256 : this.payloadBuffer.length * 2)
        );
        const nextPayloadBuffer = new Uint8Array(nextBufferLength);
        nextPayloadBuffer.set(this.payloadBuffer);
        this.payloadBuffer = nextPayloadBuffer;
      }
      this.payloadBuffer.set(byteChunk.subarray(chunkOffset, chunkOffset + payloadBytesToCopy), this.payloadOffset);
      this.payloadOffset += payloadBytesToCopy;
      chunkOffset += payloadBytesToCopy;
      if (this.payloadOffset === this.payloadLength) {
        frames.push({isEnd: this.payloadIsEnd, payload: this.payloadBuffer.subarray(0, this.payloadLength)});
        this.payloadBuffer = null;
        this.payloadLength = 0;
        this.payloadOffset = 0;
      }
    }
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
  const isPositiveDecimalId = typeof id === 'string' && /^\d+$/.test(id) && id.length <= 19;
  if (!isPositiveDecimalId) throw new Error(`${fieldPath}.id must be a positive int64 string`);
  const integerId = BigInt(id);
  if (integerId <= 0n || integerId > maximumCarParkId) {
    throw new Error(`${fieldPath}.id must be a positive int64 string`);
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
  const timestampMatch = typeof value === 'string' ? timestampPattern.exec(value) : null;
  if (!timestampMatch) throw new Error(`${fieldPath} must be a valid RFC 3339 timestamp`);

  const [, yearText, monthText, dayText, hourText, minuteText, secondText, , zoneText] = timestampMatch;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const hour = Number(hourText);
  const minute = Number(minuteText);
  const second = Number(secondText);
  const zoneMatch = /^([+-])(\d{2}):(\d{2})$/.exec(zoneText);
  const zoneHours = zoneMatch ? Number(zoneMatch[2]) : 0;
  const zoneMinutes = zoneMatch ? Number(zoneMatch[3]) : 0;
  const calendarDate = new Date(0);
  calendarDate.setUTCFullYear(year, month - 1, day);
  calendarDate.setUTCHours(hour, minute, second, 0);
  const isValidDate =
    year >= 1 &&
    month >= 1 &&
    month <= 12 &&
    day >= 1 &&
    calendarDate.getUTCFullYear() === year &&
    calendarDate.getUTCMonth() === month - 1 &&
    calendarDate.getUTCDate() === day &&
    hour <= 23 &&
    minute <= 59 &&
    second <= 59 &&
    zoneHours <= 23 &&
    zoneMinutes <= 59;
  const timestampMilliseconds = isValidDate ? Date.parse(value) : Number.NaN;
  const isWithinTimestampRange =
    Number.isFinite(timestampMilliseconds) &&
    timestampMilliseconds >= minimumTimestampMilliseconds &&
    timestampMilliseconds <= maximumTimestampMilliseconds;
  if (!isWithinTimestampRange) throw new Error(`${fieldPath} must be a valid RFC 3339 timestamp`);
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
  constructor({
    fetchImpl = globalThis.fetch,
    schedule = setTimeout,
    cancel = clearTimeout,
    now = Date.now,
    onState = () => {}
  }) {
    this.fetchImpl = fetchImpl;
    this.schedule = schedule;
    this.cancel = cancel;
    this.now = now;
    this.onState = onState;
    this.isRunning = false;
    this.runToken = 0;
    this.connectionId = 0;
    this.controller = null;
    this.reader = null;
    this.silenceTimer = null;
    this.silenceTimerConnectionId = null;
    this.reconnectTimer = null;
  }

  start() {
    if (this.isRunning) return;
    this.isRunning = true;
    this.runToken += 1;
    void this.connect(this.runToken);
  }

  stop() {
    if (!this.isRunning) return;
    this.isRunning = false;
    this.runToken += 1;
    this.clearSilenceTimer();
    this.clearReconnectTimer();
    this.controller?.abort();
    if (this.reader) void this.reader.cancel().catch(() => {});
    this.controller = null;
    this.reader = null;
  }

  // Run one Watch connection and schedule another attempt on end or failure.
  async connect(runToken) {
    if (!this.isRunning || this.runToken !== runToken) return;
    const connectionId = ++this.connectionId;
    const controller = new AbortController();
    this.controller = controller;
    let streamReader = null;
    this.restartSilenceTimer(runToken, connectionId, controller);

    try {
      const response = await this.fetchImpl(liveStreamURL, {
        method: 'POST',
        headers: {'Content-Type': 'application/connect+json'},
        body: watchRequestBody(),
        signal: controller.signal
      });
      if (!this.isCurrentConnection(runToken, connectionId)) return;
      if (!response.ok) throw new Error(`Live Watch returned HTTP ${response.status}`);
      if (!response.body) throw new Error('Live Watch response has no body');

      streamReader = response.body.getReader();
      this.reader = streamReader;
      const envelopeReader = new ConnectEnvelopeReader();
      const textDecoder = new TextDecoder('utf-8', {fatal: true});
      while (this.isCurrentConnection(runToken, connectionId)) {
        const shouldStopReading = await this.processStreamChunk(
          streamReader,
          envelopeReader,
          textDecoder,
          runToken,
          connectionId,
          controller
        );
        if (shouldStopReading) break;
      }
    } catch (error) {
      if (this.isCurrentConnection(runToken, connectionId) && !controller.signal.aborted) {
        console.error('Live stream connection failed; reconnecting.', error);
      }
    } finally {
      if (streamReader) await streamReader.cancel().catch(() => {});
      if (this.reader === streamReader) this.reader = null;
      if (this.controller === controller) this.controller = null;
      if (this.isCurrentConnection(runToken, connectionId)) {
        this.clearSilenceTimer(connectionId);
        this.scheduleReconnect(runToken, connectionId);
      }
    }
  }

  // Read one stream chunk, returning true when the current stream should stop.
  async processStreamChunk(streamReader, envelopeReader, textDecoder, runToken, connectionId, controller) {
    const {value, done} = await streamReader.read();
    if (done) return true;

    const frames = envelopeReader.feed(value ?? new Uint8Array(0));
    for (const frame of frames) {
      if (!this.isCurrentConnection(runToken, connectionId)) return true;
      if (this.processConnectFrame(frame, textDecoder, runToken, connectionId, controller)) return true;
    }
    return false;
  }

  // Restart the 90-second deadline after a complete message from this connection.
  restartSilenceTimer(runToken, connectionId, controller) {
    this.clearSilenceTimer(connectionId);
    this.silenceTimerConnectionId = connectionId;
    this.silenceTimer = this.schedule(() => {
      this.silenceTimer = null;
      this.silenceTimerConnectionId = null;
      if (!this.isCurrentConnection(runToken, connectionId)) return;
      controller.abort();
      if (this.reader) void this.reader.cancel().catch(() => {});
      this.scheduleReconnect(runToken, connectionId);
    }, silenceTimeoutMilliseconds);
  }

  // Dispatch a frame and return true when it ends the current stream.
  processConnectFrame(frame, textDecoder, runToken, connectionId, controller) {
    this.restartSilenceTimer(runToken, connectionId, controller);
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
    this.onState(state);
    return false;
  }

  clearSilenceTimer(connectionId = null) {
    if (this.silenceTimer === null) return;
    if (connectionId !== null && this.silenceTimerConnectionId !== connectionId) return;
    this.cancel(this.silenceTimer);
    this.silenceTimer = null;
    this.silenceTimerConnectionId = null;
  }

  scheduleReconnect(runToken, connectionId) {
    if (!this.isCurrentConnection(runToken, connectionId) || this.reconnectTimer !== null) return;
    this.connectionId += 1;
    this.reconnectTimer = this.schedule(() => {
      this.reconnectTimer = null;
      if (this.isRunning && this.runToken === runToken) void this.connect(runToken);
    }, reconnectDelayMilliseconds);
  }

  clearReconnectTimer() {
    if (this.reconnectTimer === null) return;
    this.cancel(this.reconnectTimer);
    this.reconnectTimer = null;
  }

  isCurrentConnection(runToken, connectionId) {
    return this.isRunning && this.runToken === runToken && this.connectionId === connectionId;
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