(() => {
  // background.js injects this script on every completed page load, which can
  // happen more than once per document. Only set things up once.
  if (window.__notSoLocalStorageInjected) {
    return;
  }
  window.__notSoLocalStorageInjected = true;

  const SYNC_DEBOUNCE_MS = 1000;
  let syncTimer = null;
  let lastSyncedJson = null;

  function snapshotLocalStorage() {
    const data = {};
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      data[key] = localStorage.getItem(key);
    }
    return data;
  }

  async function syncNow() {
    syncTimer = null;

    const data = snapshotLocalStorage();
    const json = JSON.stringify(data);
    if (json === lastSyncedJson) {
      return;
    }

    // Notify background script that sync is starting
    await browser.runtime.sendMessage({ type: "SYNC_STARTED" });

    try {
      const domain = window.location.hostname;
      const storageKey = `localStorage_${domain}`;
      await browser.storage.sync.set({
        [storageKey]: data,
      });
      lastSyncedJson = json;
    } catch (error) {
      console.error("NotSoLocalStorage: failed to sync localStorage", error);
    } finally {
      // Notify background script that sync is complete
      await browser.runtime.sendMessage({ type: "SYNC_COMPLETED" });
    }
  }

  function scheduleSync() {
    clearTimeout(syncTimer);
    syncTimer = setTimeout(syncNow, SYNC_DEBOUNCE_MS);
  }

  // Listen for messages from background script
  browser.runtime.onMessage.addListener((message) => {
    if (message.type === "LOAD_STORAGE") {
      // Load synced data into localStorage. These writes go through the
      // content script's Xray view of localStorage, so they don't trigger the
      // page-level hooks below.
      Object.entries(message.data).forEach(([key, value]) => {
        localStorage.setItem(key, value);
      });
    }
  });

  // The "storage" event only fires in *other* documents of the same origin,
  // never in the one that made the change. To detect the page's own writes,
  // wrap the mutating Storage methods in the page's JS context.
  //
  // This hooks the shared Storage prototype, so sessionStorage writes also
  // schedule a sync; syncNow() skips the write if localStorage is unchanged.
  const pageStorageProto = window.wrappedJSObject.Storage.prototype;
  for (const methodName of ["setItem", "removeItem", "clear"]) {
    const original = pageStorageProto[methodName];
    exportFunction(
      function (...args) {
        try {
          // Use the content script's Reflect.apply: `original.apply` would be
          // the page's Function.prototype.apply, which isn't allowed to read
          // the content-script-owned `args` array.
          return Reflect.apply(original, this, args);
        } finally {
          scheduleSync();
        }
      },
      pageStorageProto,
      { defineAs: methodName },
    );
  }

  // Changes made in other tabs of the same origin.
  window.addEventListener("storage", (event) => {
    if (event.storageArea === localStorage) {
      scheduleSync();
    }
  });

  // Fallback for writes that bypass the Storage methods
  // (e.g. `localStorage.foo = "bar"` or `delete localStorage.foo`).
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      syncNow();
    }
  });
  window.addEventListener("pagehide", () => {
    syncNow();
  });
})();
