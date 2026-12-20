import {Buffer} from 'node:buffer';
import {resolveLiveStreamURL} from '../../../src/transport/data-mode.js';

export const backendDomain = 'live-backend.test';
export const liveStreamURL = resolveLiveStreamURL({backendDomain});

const connectEnvelopeHeaderBytes = 5;
const connectDataFlag = 0x00;
const contentLengthOffset = 1;
const trustedVehicleDurationMilliseconds = 60_000;

export async function stubLiveStream(page, liveState, onWatchRequest = () => {}) {
  const nowMilliseconds = Date.now();
  const now = new Date(nowMilliseconds).toISOString();
  const trustedUntil = new Date(nowMilliseconds + trustedVehicleDurationMilliseconds).toISOString();
  const watchResponse = {
    state: {
      ...liveState,
      sentAt: now,
      vehicles: {
        ...liveState.vehicles,
        startsAt: now,
        trustedUntil
      }
    }
  };
  const payload = new TextEncoder().encode(JSON.stringify(watchResponse));
  const connectEnvelope = new Uint8Array(connectEnvelopeHeaderBytes + payload.length);
  connectEnvelope[0] = connectDataFlag;
  new DataView(connectEnvelope.buffer).setUint32(contentLengthOffset, payload.length);
  connectEnvelope.set(payload, connectEnvelopeHeaderBytes);

  await page.route('**/config.json', route => route.fulfill({json: {api: 'mock', backendDomain}}));
  await page.route(liveStreamURL, route => {
    if (route.request().method() === 'OPTIONS') {
      return route.fulfill({
        status: 204,
        headers: {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'POST',
          'Access-Control-Allow-Headers': 'content-type'
        }
      });
    }

    onWatchRequest();
    return route.fulfill({
      contentType: 'application/connect+json',
      headers: {'Access-Control-Allow-Origin': '*'},
      body: Buffer.from(connectEnvelope)
    });
  });
}