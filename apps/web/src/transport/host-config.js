// Loads the host's config.json and knows where the live stream is. One lost request must not turn live transport off
// for the whole session, so the stream keeps asking here until the host has answered.
import {resolveLiveStreamURL} from './data-mode.js';

const rememberedBackendDomainKey = 'kompas-backend-domain';
const notFoundStatus = 404;
const firstServerErrorStatus = 500;

export class HostConfig {
  constructor({
    fetchImpl = (...argumentsList) => globalThis.fetch(...argumentsList),
    // Reading localStorage itself throws when the browser blocks site data, so it is read only inside a guard.
    storage = () => globalThis.localStorage
  } = {}) {
    this.fetchImpl = fetchImpl;
    this.storage = storage;
    this.hasHostAnswered = false;
    this.confirmedLiveStreamURL = null;
  }

  // Request the config once. Returns a null config when the host has none or cannot be reached, with the HTTP status
  // of a server error. Throws on other HTTP errors and on invalid content.
  async load(signal) {
    let response;
    try {
      response = await this.fetchImpl('config.json', {cache: 'no-store', signal});
    } catch (error) {
      console.warn('config.json unreachable; using bundled data', error);
      return {config: null, serverErrorStatus: null};
    }
    if (response.status >= firstServerErrorStatus) return {config: null, serverErrorStatus: response.status};

    const config = await readConfig(response);
    this.#acceptAnswer(config);
    return {config, serverErrorStatus: null};
  }

  // Return whether the host has answered that it has no usable live stream.
  get isWithoutLiveStream() {
    return this.hasHostAnswered && this.confirmedLiveStreamURL === null;
  }

  // Return the stream URL, or null when the host has none. Until the host answers, each call asks it again and falls
  // back to the last domain it confirmed. Throws when neither is available, so the caller can retry.
  async requestLiveStreamURL(signal) {
    if (!this.hasHostAnswered) await this.load(signal);
    if (this.hasHostAnswered) return this.confirmedLiveStreamURL;

    const rememberedLiveStreamURL = resolveLiveStreamURL({backendDomain: this.#rememberedBackendDomain()});
    if (rememberedLiveStreamURL === null) throw new Error('config.json is unavailable and no backend domain is remembered');
    return rememberedLiveStreamURL;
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
  if (response.status === notFoundStatus) return null;
  if (!response.ok) throw new Error('Could not load config.json: HTTP ' + response.status);
  try {
    return await response.json();
  } catch (error) {
    throw new Error('Invalid config.json: ' + error.message, {cause: error});
  }
}
