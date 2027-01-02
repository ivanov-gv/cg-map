// Loads the host's config.json and knows where the live stream is. One lost request must not turn live transport off
// for the whole session, so the stream keeps asking here until the host has answered.
import {resolveLiveStreamURL} from './data-mode.js';

const rememberedBackendDomainKey = 'kompas-backend-domain';
const notFoundStatus = 404;
const firstServerErrorStatus = 500;
// Well below the stream's 90-second silence limit, so a hanging request leaves time to connect with the remembered domain.
const retryTimeoutMilliseconds = 5000;

export class HostConfig {
  constructor({
    fetchImpl = (...argumentsList) => globalThis.fetch(...argumentsList),
    // Reading localStorage itself throws when the browser blocks site data, so it is read only inside a guard.
    storage = () => globalThis.localStorage,
    createTimeoutSignal = () => AbortSignal.timeout(retryTimeoutMilliseconds)
  } = {}) {
    this.fetchImpl = fetchImpl;
    this.storage = storage;
    this.createTimeoutSignal = createTimeoutSignal;
    this.hasHostAnswered = false;
    this.confirmedLiveStreamURL = null;
  }

  // Request the config once. Returns a null config when it is missing or the host cannot be reached, with the HTTP
  // status of a server error. Throws on other HTTP errors, on invalid content and when the signal aborts.
  async load(signal) {
    let response;
    try {
      response = await this.fetchImpl('config.json', {cache: 'no-store', signal});
    } catch (error) {
      if (signal?.aborted) throw error;
      console.warn('config.json unreachable', error);
      return {config: null, serverErrorStatus: null};
    }
    const isServerError = response.status >= firstServerErrorStatus;
    // Every build ships a config, so a missing one may be a passing fault and does not count as the host's answer.
    if (isServerError || response.status === notFoundStatus) {
      console.warn(`config.json could not be loaded: HTTP ${response.status}`);
      return {config: null, serverErrorStatus: isServerError ? response.status : null};
    }

    const config = await readConfig(response);
    this.#acceptAnswer(config);
    return {config, serverErrorStatus: null};
  }

  // Return whether the host has answered that it has no usable live stream.
  get isWithoutLiveStream() {
    return this.hasHostAnswered && this.confirmedLiveStreamURL === null;
  }

  // Return the stream URL, or null when the host has none. Until the host answers, each call asks it again and falls
  // back to the last domain it confirmed. Throws when neither is available, so the caller can retry, and when the
  // caller's signal aborts.
  async requestLiveStreamURL(signal) {
    if (!this.hasHostAnswered) await this.#askHostAgain(signal);
    if (this.hasHostAnswered) return this.confirmedLiveStreamURL;

    const rememberedLiveStreamURL = resolveLiveStreamURL({backendDomain: this.#rememberedBackendDomain()});
    if (rememberedLiveStreamURL === null) throw new Error('config.json is unavailable and no backend domain is remembered');
    return rememberedLiveStreamURL;
  }

  // Any failure leaves the host unanswered, so the remembered domain can take over; only the caller's abort throws.
  async #askHostAgain(signal) {
    try {
      await this.load(AbortSignal.any([signal, this.createTimeoutSignal()]));
    } catch (error) {
      if (signal.aborted) throw error;
      console.warn('config.json could not be loaded', error);
    }
  }

  #acceptAnswer(config) {
    this.hasHostAnswered = true;
    this.confirmedLiveStreamURL = resolveLiveStreamURL(config);
    this.#rememberBackendDomain(this.confirmedLiveStreamURL === null ? null : config.backendDomain);
  }

  #rememberedBackendDomain() {
    try {
      return this.storage().getItem(rememberedBackendDomainKey);
    } catch (error) {
      console.warn('The remembered backend domain cannot be read', error);
      return null;
    }
  }

  // Remember the domain for a start without the config; null forgets it, so a retired backend is not used again.
  #rememberBackendDomain(backendDomain) {
    try {
      if (backendDomain === null) this.storage().removeItem(rememberedBackendDomainKey);
      else this.storage().setItem(rememberedBackendDomainKey, backendDomain);
    } catch (error) {
      console.warn('The backend domain cannot be remembered', error);
    }
  }
}

async function readConfig(response) {
  if (!response.ok) throw new Error('Could not load config.json: HTTP ' + response.status);
  try {
    return await response.json();
  } catch (error) {
    throw new Error('Invalid config.json: ' + error.message, {cause: error});
  }
}
