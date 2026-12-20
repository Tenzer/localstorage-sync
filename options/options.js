let domains = new Set();
let storageData = {};
let storageBytes = {};
let totalBytes = 0;

function formatSize(bytes) {
  if (bytes < 1024) {
    return `${bytes} bytes`;
  }
  return `${(bytes / 1024).toFixed(1)} KB`;
}

// Load domains and their storage data
async function loadData() {
  // Load enabled domains
  const result = await browser.storage.sync.get("enabledDomains");
  if (result.enabledDomains) {
    domains = new Set(result.enabledDomains);

    // Load storage data for each domain
    for (const domain of domains) {
      const data = await readDomainData(domain);
      if (data) {
        storageData[domain] = data;
      }
      storageBytes[domain] = await domainBytesInUse(domain);
    }

    renderDomains();
  }

  await updateUsage();
}

// Show the extension's total storage.sync usage against Firefox's quota
async function updateUsage() {
  totalBytes = await syncBytesInUse(null);

  const meter = document.getElementById("usageMeter");
  meter.max = SYNC_QUOTA_BYTES;
  meter.value = totalBytes;
  meter.high = SYNC_QUOTA_BYTES * 0.8;

  const siteBytes = Object.values(storageBytes).reduce((a, b) => a + b, 0);
  const settingsBytes = totalBytes - siteBytes;

  document.getElementById("usageText").textContent =
    `Using ${formatSize(totalBytes)} of ${formatSize(SYNC_QUOTA_BYTES)} ` +
    `(${formatSize(siteBytes)} site data, ` +
    `${formatSize(settingsBytes)} extension settings)`;
}

// Render domain list
function renderDomains() {
  const list = document.getElementById("domainList");
  list.innerHTML = "";

  if (domains.size === 0) {
    const message = document.createElement("p");
    message.textContent = "No domains are currently being synced.";
    list.appendChild(message);
    return;
  }

  for (const domain of domains) {
    const item = document.createElement("div");
    item.className = "domain-item";

    const header = document.createElement("div");
    header.className = "domain-header";

    const text = document.createElement("strong");
    text.textContent = domain;

    const size = document.createElement("span");
    size.className = "domain-size";
    size.textContent = formatSize(storageBytes[domain] || 0);
    text.append(" ", size);

    const removeBtn = document.createElement("button");
    removeBtn.textContent = "Remove";
    removeBtn.onclick = () => removeDomain(domain);

    header.appendChild(text);
    header.appendChild(removeBtn);
    item.appendChild(header);

    // Add storage keys information
    const keys = storageData[domain] ? Object.keys(storageData[domain]) : [];
    if (keys.length > 0) {
      const details = document.createElement("details");

      const keyCount = document.createElement("summary");
      keyCount.className = "key-count";
      keyCount.textContent = `${keys.length} synced keys`;
      details.appendChild(keyCount);

      const keyList = document.createElement("div");
      keyList.className = "storage-keys";
      keyList.textContent = keys.join(", ");
      details.appendChild(keyList);

      item.appendChild(details);
    } else {
      const noKeys = document.createElement("div");
      noKeys.className = "key-count";
      noKeys.textContent = "No data synced yet";
      item.appendChild(noKeys);
    }

    list.appendChild(item);
  }
}

// Add new domain
async function addDomain(domain) {
  domains.add(domain);
  await saveDomains();
  await loadData(); // Reload all data to update the view
}

// Remove domain
async function removeDomain(domain) {
  domains.delete(domain);
  // Also remove the domain's storage data
  await removeDomainData(domain);
  delete storageData[domain];
  delete storageBytes[domain];
  await saveDomains();
  renderDomains();
  await updateUsage();
}

// Save domains to sync storage
async function saveDomains() {
  await browser.storage.sync.set({
    enabledDomains: Array.from(domains),
  });
}

// Event listeners
document.getElementById("addDomain").addEventListener("click", () => {
  const input = document.getElementById("newDomain");
  const domain = input.value.trim();

  if (domain) {
    addDomain(domain);
    input.value = "";
  }
});

// Initialize
document.addEventListener("DOMContentLoaded", loadData);
