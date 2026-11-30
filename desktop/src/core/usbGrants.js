// Remembered USB choices (C2) and the labels of the chooser. The shell keeps
// the text in `usb-grants.json` in the settings folder; this module only
// turns it into decisions. No file access here.

const FILE_VERSION = 1;

function isId(value) {
  return Number.isInteger(value) && value >= 0 && value <= 0xffff;
}

function serialOf(device) {
  return typeof device.serialNumber === 'string' ? device.serialNumber : '';
}

function hex4(value) {
  return value.toString(16).padStart(4, '0');
}

function normalizeOrigin(value) {
  if (typeof value !== 'string' || value === '') return null;
  try {
    const origin = new URL(value).origin;
    return origin && origin !== 'null' ? origin : null;
  } catch {
    return null;
  }
}

function isDevice(device) {
  return (
    device !== null &&
    typeof device === 'object' &&
    isId(device.vendorId) &&
    isId(device.productId)
  );
}

/**
 * The identity of a USB device for the grant store.
 * @param {{ vendorId: number, productId: number, serialNumber?: string }} device
 * @returns {string} `<vendorId>:<productId>:<serialNumber or ''>`
 */
export function deviceKey(device) {
  return `${device.vendorId}:${device.productId}:${device.serialNumber || ''}`;
}

/**
 * One chooser entry per device Electron offers in `select-usb-device`.
 * @param {Array<{ deviceId: string, vendorId: number, productId: number, productName?: string, serialNumber?: string }>} deviceList
 * @returns {Array<{ deviceId: string, label: string }>}
 */
export function chooserItems(deviceList) {
  if (!Array.isArray(deviceList)) return [];
  const items = [];
  for (const device of deviceList) {
    if (!isDevice(device)) continue;
    if (typeof device.deviceId !== 'string' || device.deviceId === '') continue;
    const name =
      typeof device.productName === 'string' && device.productName.trim() !== ''
        ? device.productName.trim()
        : 'USB device';
    const serial = serialOf(device);
    const label =
      `${name} (${hex4(device.vendorId)}:${hex4(device.productId)})` +
      (serial ? ` · ${serial}` : '');
    items.push({ deviceId: device.deviceId, label });
  }
  return items;
}

function parseGrants(loaded) {
  let data = loaded;
  if (typeof data === 'string') {
    try {
      data = JSON.parse(data);
    } catch {
      return [];
    }
  }
  if (!data || typeof data !== 'object' || !Array.isArray(data.grants))
    return [];
  const grants = [];
  for (const entry of data.grants) {
    if (!entry || typeof entry !== 'object' || !isDevice(entry)) continue;
    const origin = normalizeOrigin(entry.origin);
    if (!origin) continue;
    if (
      entry.serialNumber !== undefined &&
      typeof entry.serialNumber !== 'string'
    )
      continue;
    grants.push({
      origin,
      vendorId: entry.vendorId,
      productId: entry.productId,
      serialNumber: serialOf(entry),
    });
  }
  return grants;
}

function matches(grant, origin, device) {
  if (grant.origin !== origin) return false;
  const key = { vendorId: device.vendorId, productId: device.productId };
  if (grant.serialNumber === '') return deviceKey(grant) === deviceKey(key);
  return (
    deviceKey(grant) === deviceKey({ ...key, serialNumber: serialOf(device) })
  );
}

/**
 * The remembered USB choices. `load()` returns what `save` was given last
 * time (JSON text), or nothing; a broken or unreadable file counts as empty.
 * `save(text)` receives JSON text ready to be written. Never throws.
 * @param {{ load: () => unknown, save: (text: string) => void, onError?: (error: unknown) => void }} io
 * @returns {{ has(origin: string, device: object): boolean, add(origin: string, device: object): void, all(): Array<object> }}
 */
export function createUsbGrantStore({ load, save, onError } = {}) {
  const report = (error) => {
    try {
      onError?.(error);
    } catch {
      // A failing reporter must not break the store.
    }
  };
  let grants = [];
  try {
    grants = parseGrants(typeof load === 'function' ? load() : null);
  } catch (error) {
    report(error);
    grants = [];
  }

  return {
    has(origin, device) {
      const normalized = normalizeOrigin(origin);
      if (!normalized || !isDevice(device)) return false;
      return grants.some((grant) => matches(grant, normalized, device));
    },
    add(origin, device) {
      const normalized = normalizeOrigin(origin);
      if (!normalized || !isDevice(device)) return;
      const grant = {
        origin: normalized,
        vendorId: device.vendorId,
        productId: device.productId,
        serialNumber: serialOf(device),
      };
      const exists = grants.some(
        (g) =>
          g.origin === grant.origin &&
          g.vendorId === grant.vendorId &&
          g.productId === grant.productId &&
          g.serialNumber === grant.serialNumber,
      );
      if (exists) return;
      grants = [...grants, grant];
      try {
        save(`${JSON.stringify({ version: FILE_VERSION, grants }, null, 2)}\n`);
      } catch (error) {
        report(error);
      }
    },
    all() {
      return grants.map((grant) => ({ ...grant }));
    },
  };
}
