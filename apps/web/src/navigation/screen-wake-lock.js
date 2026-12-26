// Keeps the screen on while navigating. The browser releases the lock whenever the page is hidden, so it is requested
// again when the page returns. Browsers without wake locks only lose this comfort, never the navigation.
export class ScreenWakeLock {
  #lock = null;
  #isWanted = false;

  constructor() {
    document.addEventListener('visibilitychange', () => {
      if (this.#isWanted && !document.hidden) this.#acquire();
    });
  }

  request() {
    this.#isWanted = true;
    this.#acquire();
  }

  release() {
    this.#isWanted = false;
    this.#lock?.release();
    this.#lock = null;
  }

  async #acquire() {
    try {
      const lock = await navigator.wakeLock?.request('screen');
      if (this.#isWanted) this.#lock = lock ?? null;
      else lock?.release();
    } catch (error) {
      console.warn('The screen may turn off while navigating', error);
    }
  }
}
