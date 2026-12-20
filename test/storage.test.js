// Tests for storage.js, run with `node --test`.
//
// storage.js is a plain browser script relying on the `browser` global, so it
// is evaluated here against an in-memory mock of storage.sync that enforces
// Firefox's quotas.

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { beforeEach, test } = require("node:test");

const QUOTA_BYTES = 102400;
const QUOTA_BYTES_PER_ITEM = 8192;

const encoder = new TextEncoder();
const itemBytes = (key, value) =>
  encoder.encode(key + JSON.stringify(value)).length;

let store = {};

globalThis.browser = {
  storage: {
    sync: {
      async get(keys) {
        const wanted = keys == null ? Object.keys(store) : [].concat(keys);
        const result = {};
        for (const key of wanted) {
          if (key in store) {
            result[key] = structuredClone(store[key]);
          }
        }
        return result;
      },
      async set(items) {
        const next = { ...store, ...structuredClone(items) };
        let total = 0;
        for (const [key, value] of Object.entries(next)) {
          const bytes = itemBytes(key, value);
          if (bytes > QUOTA_BYTES_PER_ITEM) {
            throw new Error(
              "QuotaExceededError: storage.sync API call exceeded its quota limitations.",
            );
          }
          total += bytes;
        }
        if (total > QUOTA_BYTES) {
          throw new Error(
            "QuotaExceededError: storage.sync API call exceeded its quota limitations.",
          );
        }
        store = next;
      },
      async remove(keys) {
        for (const key of [].concat(keys)) {
          delete store[key];
        }
      },
    },
  },
};

// Indirect eval runs storage.js in global scope, so its functions become
// globals. Its top-level constants stay in the eval's own scope and are
// returned explicitly.
const source = fs.readFileSync(
  path.join(__dirname, "..", "storage.js"),
  "utf8",
);
const constants = (0, eval)(
  `${source}\n;({ SYNC_QUOTA_BYTES, SYNC_QUOTA_BYTES_PER_ITEM })`,
);

const DOMAIN = "example.com";

// Data well over the per-item quota, including characters that JSON escapes
// (quotes, backslashes, control characters) and multi-byte UTF-8 characters,
// so chunk sizes after escaping are exercised. Escaping roughly triples its
// size, so keep it comfortably below the 100 KB total quota.
function largeData() {
  const data = {};
  for (let i = 0; i < 10; i++) {
    data[`key-${i}`] = JSON.stringify({
      quotes: '"\\'.repeat(200),
      unicode: "😀é\n\u0001".repeat(50),
      i,
    });
  }
  return data;
}

beforeEach(() => {
  store = {};
});

test("quota constants match Firefox's storage.sync limits", () => {
  assert.equal(constants.SYNC_QUOTA_BYTES, QUOTA_BYTES);
  assert.equal(constants.SYNC_QUOTA_BYTES_PER_ITEM, QUOTA_BYTES_PER_ITEM);
});

test("returns null when nothing is stored", async () => {
  assert.equal(await readDomainData(DOMAIN), null);
});

test("reads data stored by versions before 1.1.0", async () => {
  store[`localStorage_${DOMAIN}`] = { legacy: "value" };

  assert.deepEqual(await readDomainData(DOMAIN), { legacy: "value" });
});

test("round-trips data larger than the per-item quota", async () => {
  const data = largeData();
  assert.ok(JSON.stringify(data).length > QUOTA_BYTES_PER_ITEM * 2);

  await writeDomainData(DOMAIN, data);

  assert.deepEqual(await readDomainData(DOMAIN), data);
  assert.ok(store[`localStorageMeta_${DOMAIN}`].chunks > 2);
  for (const [key, value] of Object.entries(store)) {
    assert.ok(
      itemBytes(key, value) <= QUOTA_BYTES_PER_ITEM,
      `${key} exceeds the per-item quota`,
    );
  }
});

test("removes the legacy key once data is rewritten", async () => {
  store[`localStorage_${DOMAIN}`] = { legacy: "value" };

  await writeDomainData(DOMAIN, { current: "value" });

  assert.ok(!(`localStorage_${DOMAIN}` in store));
  assert.deepEqual(await readDomainData(DOMAIN), { current: "value" });
});

test("removes stale chunks when the data shrinks", async () => {
  await writeDomainData(DOMAIN, largeData());
  await writeDomainData(DOMAIN, { small: "x" });

  assert.deepEqual(Object.keys(store).sort(), [
    `localStorageChunk_${DOMAIN}_0`,
    `localStorageMeta_${DOMAIN}`,
  ]);
  assert.deepEqual(await readDomainData(DOMAIN), { small: "x" });
});

test("returns null when a chunk is missing", async (t) => {
  t.mock.method(console, "error", () => {});
  await writeDomainData(DOMAIN, largeData());
  delete store[`localStorageChunk_${DOMAIN}_1`];

  assert.equal(await readDomainData(DOMAIN), null);
});

test("removeDomainData removes all of a domain's items only", async () => {
  store.enabledDomains = [DOMAIN, "other.example"];
  store["localStorage_other.example"] = { other: "value" };
  await writeDomainData(DOMAIN, largeData());

  await removeDomainData(DOMAIN);

  assert.deepEqual(Object.keys(store).sort(), [
    "enabledDomains",
    "localStorage_other.example",
  ]);
});

test("reports a descriptive error when the total quota is exceeded", async () => {
  const data = { big: "x".repeat(QUOTA_BYTES) };

  await assert.rejects(writeDomainData(DOMAIN, data), (error) => {
    assert.match(error.message, /Failed to store \d+ bytes in \d+ chunk\(s\)/);
    assert.match(error.message, /example\.com/);
    assert.match(error.message, /QuotaExceededError/);
    return true;
  });
});

test("byte counts cover each domain and the total", async () => {
  store.enabledDomains = [DOMAIN, "other.example"];
  store["localStorage_other.example"] = { other: "value" };
  await writeDomainData(DOMAIN, largeData());

  const domainBytes = await domainBytesInUse(DOMAIN);
  const otherBytes = await domainBytesInUse("other.example");
  const expectedTotal = Object.entries(store).reduce(
    (sum, [key, value]) => sum + itemBytes(key, value),
    0,
  );

  assert.equal(
    otherBytes,
    itemBytes("localStorage_other.example", { other: "value" }),
  );
  assert.equal(await syncBytesInUse(null), expectedTotal);
  assert.equal(
    expectedTotal,
    domainBytes + otherBytes + itemBytes("enabledDomains", store.enabledDomains),
  );
});
