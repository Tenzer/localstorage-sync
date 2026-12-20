// Helpers for storing a domain's localStorage snapshot in storage.sync.
//
// Firefox limits each storage.sync item to 8 KB (measured as the byte length
// of the key plus the JSON-serialized value), so a snapshot is serialized to
// JSON and split into string chunks that each fit in one item:
//
//   localStorageMeta_<domain>      { chunks: <number of chunks> }
//   localStorageChunk_<domain>_<i> "<part i of the JSON snapshot>"
//
// Versions up to 1.0.1 stored the whole snapshot in `localStorage_<domain>`.
// That key is still read as a fallback and is removed on the next write.

// Firefox's storage.sync quota for the whole extension, shared by all synced
// domains and all of the user's devices.
const SYNC_QUOTA_BYTES = 102400;
const SYNC_QUOTA_BYTES_PER_ITEM = 8192;
// Leave some headroom in case Firefox's size accounting differs slightly.
const SYNC_ITEM_SAFETY_MARGIN_BYTES = 64;

const textEncoder = new TextEncoder();

function legacyKey(domain) {
  return `localStorage_${domain}`;
}

function metaKey(domain) {
  return `localStorageMeta_${domain}`;
}

function chunkKey(domain, index) {
  return `localStorageChunk_${domain}_${index}`;
}

function byteLength(string) {
  return textEncoder.encode(string).length;
}

function splitIntoChunks(domain, json) {
  // Budget for the chunk value, reserving room for the longest key we could
  // plausibly need and the two quotes JSON.stringify() wraps the chunk in.
  const budget =
    SYNC_QUOTA_BYTES_PER_ITEM -
    SYNC_ITEM_SAFETY_MARGIN_BYTES -
    byteLength(chunkKey(domain, 99999)) -
    2;

  const chunks = [];
  let current = "";
  let currentBytes = 0;
  // Iterating by code point keeps surrogate pairs together, and summing the
  // escaped size of each code point gives the escaped size of the chunk.
  for (const char of json) {
    const charBytes = byteLength(JSON.stringify(char)) - 2;
    if (currentBytes + charBytes > budget) {
      chunks.push(current);
      current = "";
      currentBytes = 0;
    }
    current += char;
    currentBytes += charBytes;
  }
  if (current) {
    chunks.push(current);
  }
  return chunks;
}

// Returns the stored snapshot for `domain`, or null if there is none (or if
// the stored chunks are incomplete, e.g. mid-way through a Firefox Sync).
async function readDomainData(domain) {
  const meta = (await browser.storage.sync.get(metaKey(domain)))[
    metaKey(domain)
  ];

  if (!meta) {
    const legacy = await browser.storage.sync.get(legacyKey(domain));
    return legacy[legacyKey(domain)] || null;
  }

  const keys = [];
  for (let i = 0; i < meta.chunks; i++) {
    keys.push(chunkKey(domain, i));
  }
  const stored = await browser.storage.sync.get(keys);

  let json = "";
  for (const key of keys) {
    if (typeof stored[key] !== "string") {
      console.error(`LocalStorage Sync: missing chunk ${key}`);
      return null;
    }
    json += stored[key];
  }

  try {
    return JSON.parse(json);
  } catch (error) {
    console.error(`LocalStorage Sync: corrupt data for ${domain}`, error);
    return null;
  }
}

async function writeDomainData(domain, data) {
  const json = JSON.stringify(data);
  const chunks = splitIntoChunks(domain, json);

  const previousMeta = (await browser.storage.sync.get(metaKey(domain)))[
    metaKey(domain)
  ];
  const previousChunkCount = previousMeta ? previousMeta.chunks : 0;

  const items = { [metaKey(domain)]: { chunks: chunks.length } };
  chunks.forEach((chunk, i) => {
    items[chunkKey(domain, i)] = chunk;
  });

  try {
    await browser.storage.sync.set(items);
  } catch (error) {
    throw new Error(
      `Failed to store ${byteLength(json)} bytes in ${chunks.length} ` +
        `chunk(s) for ${domain}: ${error.message}`,
    );
  }

  const staleKeys = [legacyKey(domain)];
  for (let i = chunks.length; i < previousChunkCount; i++) {
    staleKeys.push(chunkKey(domain, i));
  }
  await browser.storage.sync.remove(staleKeys);
}

// All storage.sync keys that may hold data for `domain`.
async function domainStorageKeys(domain) {
  const meta = (await browser.storage.sync.get(metaKey(domain)))[
    metaKey(domain)
  ];
  const keys = [legacyKey(domain), metaKey(domain)];
  for (let i = 0; i < (meta ? meta.chunks : 0); i++) {
    keys.push(chunkKey(domain, i));
  }
  return keys;
}

async function removeDomainData(domain) {
  await browser.storage.sync.remove(await domainStorageKeys(domain));
}

// Firefox doesn't reliably provide storage.sync.getBytesInUse(), so this sums
// item sizes the same way the quota is measured. Pass null for all items.
async function syncBytesInUse(keys) {
  const items = await browser.storage.sync.get(keys);
  let total = 0;
  for (const [key, value] of Object.entries(items)) {
    total += byteLength(key + JSON.stringify(value));
  }
  return total;
}

async function domainBytesInUse(domain) {
  return syncBytesInUse(await domainStorageKeys(domain));
}
