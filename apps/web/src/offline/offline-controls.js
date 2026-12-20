// The dock's offline controls: download, cancel and remove the verified map, and the connection badge.
// ArchiveSource owns storage and verification; this module only presents it.
import {basemapURL} from '../transport/data-mode.js';
import {elementById} from '../shared/dom.js';
import {downloadLabel} from './offline.js';

const insecureStorageNote =
  'Use HTTPS or localhost with a browser supporting local file storage to enable downloads.';

// Connection state only; it carries no location meaning. Online with no saved map needs no badge. It works before the
// archive exists, so app.js can keep it current even when startup fails.
export function renderConnectionBadge(isMapSaved) {
  const offlineText = isMapSaved ? 'Offline · saved map' : 'Offline · download needed';
  const onlineText = isMapSaved ? 'Saved map in use' : '';
  const text = navigator.onLine ? onlineText : offlineText;
  elementById('connection').textContent = text;
  elementById('connection').hidden = !text;
}

// context: {archive, manifest, dataSources, hasServiceWorker, map(), notify(message), clearNotice()}
export class OfflineControls {
  #context;
  #downloadController = null;

  constructor(context) {
    this.#context = context;
  }

  // A storage failure leaves the online map usable and gets a visible note.
  async initialize() {
    try {
      await this.#context.archive.init();
    } catch {
      this.#showStorageNote('Local storage unavailable. Online map is still usable.');
    }
    this.render();
    elementById('download').addEventListener('click', () => this.#download());
    elementById('cancel-download').addEventListener('click', () => this.#downloadController?.abort());
    elementById('remove-download').addEventListener('click', () => this.#remove());
  }

  render() {
    const {archive, manifest, hasServiceWorker} = this.#context;
    this.#refreshBasemap();
    const isSaved = Boolean(archive.local);
    const canStore = Boolean(archive.directory);
    elementById('download-title').textContent = isSaved
      ? 'Map saved for offline use'
      : 'Download for offline use';
    elementById('download').title = downloadLabel(manifest);
    elementById('download-state').textContent = isSaved ? 'READY' : '';
    elementById('download').disabled = isSaved || !canStore || !hasServiceWorker;
    elementById('remove-download').hidden = !isSaved;
    if (!canStore) this.#showStorageNote(insecureStorageNote);
    renderConnectionBadge(isSaved);
  }

  #showStorageNote(message) {
    elementById('storage-note').textContent = message;
    elementById('storage-note').hidden = !message;
  }

  // In server mode a download or removal switches both basemap sources between the API and the verified local archive.
  #refreshBasemap() {
    const {archive, dataSources, map} = this.#context;
    const mapInstance = map();
    if (!mapInstance) return;
    const styleSources = mapInstance.getStyle()?.sources;
    const currentBasemapURL = styleSources?.basemap?.url;
    if (!currentBasemapURL) return;
    const sourceURL = basemapURL(dataSources, archive.url, Boolean(archive.local));
    const sourceEntries = Object.entries(styleSources);
    for (const [sourceId, sourceDefinition] of sourceEntries) {
      if (sourceDefinition.type !== 'vector' || sourceDefinition.url !== currentBasemapURL) continue;
      const source = mapInstance.getSource(sourceId);
      if (source && source.url !== sourceURL) source.setUrl(sourceURL);
    }
  }

  #showProgress(savedBytes, totalBytes) {
    const percent = (savedBytes / totalBytes) * 100;
    elementById('download-progress').value = percent;
    elementById('download-title').textContent = `Saving map… ${Math.min(100, Math.round(percent))}%`;
  }

  #setDownloading(isDownloading) {
    elementById('cancel-download').hidden = !isDownloading;
    elementById('download-progress').hidden = !isDownloading;
    if (isDownloading) elementById('download').disabled = true;
  }

  async #download() {
    if (this.#downloadController) return;
    this.#downloadController = new AbortController();
    this.#setDownloading(true);
    this.#context.clearNotice();
    try {
      await navigator.serviceWorker.ready;
      const onProgress = (savedBytes, totalBytes) => this.#showProgress(savedBytes, totalBytes);
      const result = await this.#context.archive.download(this.#downloadController.signal, onProgress);
      this.#showStorageNote(
        result.persisted
          ? 'Saved on this device. Ready for offline use.'
          : 'Saved. Your browser may remove downloads when storage is low.'
      );
    } catch (error) {
      if (error.name === 'AbortError')
        this.#showStorageNote('Download cancelled. Existing downloads remain available.');
      else this.#context.notify(error.message);
    } finally {
      this.#downloadController = null;
      this.#setDownloading(false);
      this.render();
    }
  }

  async #remove() {
    try {
      await this.#context.archive.remove();
      this.#showStorageNote('');
      this.render();
    } catch (error) {
      this.#context.notify('Could not remove offline map: ' + error.message);
    }
  }
}
