import os from 'node:os';

import { PROFILE_NETWORK_LOOKUP_TIMEOUT_MS } from '../config.js';

export async function getProfileSystemSnapshot() {
  const localNetwork = getLocalNetworkSnapshot();
  const publicNetwork = await getPublicNetworkSnapshot();

  return {
    hostname: os.hostname(),
    internalIp: localNetwork.internalIp,
    externalIp: publicNetwork.externalIp,
    adapter: localNetwork.adapter,
    adapters: localNetwork.adapters,
    networkProvider: publicNetwork.networkProvider
  };
}

function getLocalNetworkSnapshot() {
  const interfaces = os.networkInterfaces();
  const adapters = [];
  let primary = null;

  for (const [adapterName, addresses] of Object.entries(interfaces)) {
    if (!Array.isArray(addresses) || addresses.length === 0) {
      continue;
    }

    for (const address of addresses) {
      if (!isUsableLocalAddress(address)) {
        continue;
      }

      if (!adapters.includes(adapterName)) {
        adapters.push(adapterName);
      }

      if (!primary) {
        primary = {
          adapter: adapterName,
          internalIp: address.address
        };
      }
    }
  }

  return {
    adapter: primary?.adapter ?? null,
    internalIp: primary?.internalIp ?? null,
    adapters
  };
}

async function getPublicNetworkSnapshot() {
  const externalIp = await resolveExternalIp();
  if (!externalIp) {
    return {
      externalIp: null,
      networkProvider: null
    };
  }

  return {
    externalIp,
    networkProvider: await resolveNetworkProvider(externalIp)
  };
}

async function resolveExternalIp() {
  const lookupRequests = [
    {
      url: 'https://api.ipify.org?format=json',
      read: (payload) => payload?.ip
    },
    {
      url: 'https://api64.ipify.org?format=json',
      read: (payload) => payload?.ip
    },
    {
      url: 'https://ifconfig.me/all.json',
      read: (payload) => payload?.ip_addr
    }
  ];

  for (const lookup of lookupRequests) {
    const payload = await tryGetJson(lookup.url);
    const ip = normalizeValue(lookup.read(payload));
    if (ip) {
      return ip;
    }
  }

  return null;
}

async function resolveNetworkProvider(ip) {
  const lookupRequests = [
    {
      url: `https://api.ipquery.io/${encodeURIComponent(ip)}`,
      read: (payload) => extractNetworkProvider(payload)
    },
    {
      url: `https://ipwho.is/${encodeURIComponent(ip)}`,
      read: (payload) =>
        normalizeValue(payload?.connection?.isp) ||
        normalizeValue(payload?.connection?.org) ||
        normalizeValue(payload?.connection?.asn) ||
        normalizeValue(payload?.connection?.name)
    },
    {
      url: `https://ipapi.co/${encodeURIComponent(ip)}/json/`,
      read: (payload) => normalizeValue(payload?.org) || normalizeValue(payload?.asn)
    },
    {
      url: `https://ipinfo.io/${encodeURIComponent(ip)}/json`,
      read: (payload) => normalizeValue(payload?.org) || normalizeValue(payload?.company?.name)
    }
  ];

  for (const lookup of lookupRequests) {
    const payload = await tryGetJson(lookup.url);
    const provider = lookup.read(payload);
    if (provider) {
      return provider;
    }
  }

  return null;
}

async function tryGetJson(url) {
  try {
    const response = await fetch(url, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(PROFILE_NETWORK_LOOKUP_TIMEOUT_MS)
    });
    if (!response.ok) {
      return null;
    }

    return await response.json();
  } catch {
    return null;
  }
}

function extractNetworkProvider(payload) {
  if (!payload || typeof payload !== 'object') {
    return null;
  }

  return (
    normalizeProviderValue(payload.isp) ||
    normalizeProviderValue(payload.organization) ||
    normalizeProviderValue(payload.org) ||
    normalizeProviderValue(payload.connection?.isp) ||
    normalizeProviderValue(payload.connection?.org) ||
    normalizeProviderValue(payload.connection?.name) ||
    normalizeProviderValue(payload.connection?.company) ||
    normalizeProviderValue(payload.asn?.org) ||
    normalizeProviderValue(payload.asn?.name) ||
    normalizeProviderValue(payload.asn) ||
    normalizeProviderValue(payload.company) ||
    null
  );
}

function normalizeValue(value) {
  const normalized = String(value ?? '').trim();
  return normalized || null;
}

function normalizeProviderValue(value) {
  if (typeof value === 'string' || typeof value === 'number') {
    return normalizeValue(value);
  }

  if (!value || typeof value !== 'object') {
    return null;
  }

  return (
    normalizeProviderValue(value.name) ||
    normalizeProviderValue(value.org) ||
    normalizeProviderValue(value.isp) ||
    normalizeProviderValue(value.company) ||
    normalizeProviderValue(value.business) ||
    normalizeProviderValue(value.legal_name) ||
    normalizeProviderValue(value.display_name) ||
    null
  );
}

function isUsableLocalAddress(address) {
  if (!address || typeof address !== 'object') {
    return false;
  }

  const family = typeof address.family === 'string' ? address.family : String(address.family);
  if (family !== 'IPv4' || address.internal) {
    return false;
  }

  return !String(address.address ?? '').startsWith('169.254.');
}
