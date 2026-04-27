import { createHash } from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import { performance } from 'node:perf_hooks';

import { MAX_REDIRECTS, MAX_STORED_BODY_BYTES } from '../config.js';

export async function probeSite(site) {
  const startedAt = new Date().toISOString();

  try {
    const response = await performRequestChain(site.url, site.timeoutMs);
    const bodyExpected = shouldValidateContent(site, response);
    const bodyMatch = bodyExpected
      ? response.bodyText.toLowerCase().includes(site.expectedBodyContains.toLowerCase())
      : true;
    const statusOk = response.statusCode >= site.expectedStatusMin && response.statusCode <= site.expectedStatusMax;

    let state = 'up';
    let issue = null;

    if (!statusOk) {
      state = 'down';
      issue = `Unexpected status code ${response.statusCode}`;
    } else if (!bodyMatch) {
      state = 'down';
      issue = 'Expected content fragment was not found';
    }

    return {
      startedAt,
      finishedAt: new Date().toISOString(),
      state,
      issue,
      statusCode: response.statusCode,
      totalMs: response.totalMs,
      dnsMs: response.dnsMs,
      tcpMs: response.tcpMs,
      tlsMs: response.tlsMs,
      ttfbMs: response.ttfbMs,
      downloadMs: response.downloadMs,
      sizeBytes: response.sizeBytes,
      redirects: response.redirects,
      certDaysLeft: response.certDaysLeft,
      certValidTo: response.certValidTo,
      responseHash: response.responseHash,
      bodyMatch,
      errorCode: null
    };
  } catch (error) {
    return {
      startedAt,
      finishedAt: new Date().toISOString(),
      state: 'down',
      issue: error.message || 'Monitoring probe failed',
      statusCode: null,
      totalMs: error.totalMs ?? null,
      dnsMs: error.dnsMs ?? null,
      tcpMs: error.tcpMs ?? null,
      tlsMs: error.tlsMs ?? null,
      ttfbMs: error.ttfbMs ?? null,
      downloadMs: error.downloadMs ?? null,
      sizeBytes: 0,
      redirects: error.redirects ?? 0,
      certDaysLeft: error.certDaysLeft ?? null,
      certValidTo: error.certValidTo ?? null,
      responseHash: null,
      bodyMatch: false,
      errorCode: error.code ?? 'ERR_MONITOR'
    };
  }
}

async function performRequestChain(initialUrl, timeoutMs) {
  const aggregate = createAggregate();
  let currentUrl = initialUrl;
  let redirectCount = 0;

  aggregate.originalUrl = initialUrl;
  aggregate.finalUrl = initialUrl;

  for (;;) {
    const hop = await performSingleRequest(currentUrl, timeoutMs);
    mergeHop(aggregate, hop);
    aggregate.finalUrl = currentUrl;

    if (isRedirect(hop.statusCode) && hop.location) {
      if (redirectCount >= MAX_REDIRECTS) {
        const error = new Error('Too many redirects');
        error.code = 'ERR_TOO_MANY_REDIRECTS';
        error.redirects = redirectCount;
        throw Object.assign(error, aggregate);
      }

      redirectCount += 1;
      aggregate.redirects = redirectCount;
      currentUrl = new URL(hop.location, currentUrl).toString();
      continue;
    }

    return aggregate;
  }
}

function performSingleRequest(targetUrl, timeoutMs) {
  return new Promise((resolve, reject) => {
    const url = new URL(targetUrl);
    const transport = url.protocol === 'https:' ? https : http;
    const startedAt = performance.now();
    const marks = { start: startedAt };
    const bodyChunks = [];
    let previewBytes = 0;
    let sizeBytes = 0;
    let certDaysLeft = null;
    let certValidTo = null;

    const request = transport.request(
      url,
      {
        method: 'GET',
        agent: false,
        signal: AbortSignal.timeout(timeoutMs),
        headers: {
          accept: 'text/html,application/json,*/*;q=0.8',
          'accept-encoding': 'identity',
          'user-agent': 'AdaptiveWebMonitor/1.0'
        }
      },
      (response) => {
        marks.response = performance.now();

        response.on('data', (chunk) => {
          sizeBytes += chunk.length;

          if (previewBytes >= MAX_STORED_BODY_BYTES) {
            return;
          }

          const remaining = MAX_STORED_BODY_BYTES - previewBytes;
          const slice = chunk.subarray(0, remaining);
          bodyChunks.push(slice);
          previewBytes += slice.length;
        });

        response.on('end', () => {
          marks.end = performance.now();
          const bodyBuffer = bodyChunks.length > 0 ? Buffer.concat(bodyChunks) : Buffer.alloc(0);

          resolve({
            statusCode: response.statusCode ?? 0,
            location: response.headers.location ?? null,
            totalMs: round(marks.end - marks.start),
            dnsMs: marks.lookup ? round(marks.lookup - marks.socket) : null,
            tcpMs: marks.connect ? round(marks.connect - (marks.lookup ?? marks.socket)) : null,
            tlsMs: marks.secureConnect ? round(marks.secureConnect - (marks.connect ?? marks.lookup ?? marks.socket)) : null,
            ttfbMs: marks.response ? round(marks.response - (marks.secureConnect ?? marks.connect ?? marks.lookup ?? marks.socket)) : null,
            downloadMs: marks.end ? round(marks.end - marks.response) : null,
            sizeBytes,
            redirects: 0,
            certDaysLeft,
            certValidTo,
            bodyText: bodyBuffer.toString('utf8'),
            responseHash: bodyBuffer.length > 0 ? createHash('sha256').update(bodyBuffer).digest('hex').slice(0, 16) : null
          });
        });
      }
    );

    request.on('socket', (socket) => {
      marks.socket = performance.now();

      socket.once('lookup', () => {
        marks.lookup = performance.now();
      });

      socket.once('connect', () => {
        marks.connect = performance.now();
      });

      socket.once('secureConnect', () => {
        marks.secureConnect = performance.now();

        const certificate = socket.getPeerCertificate?.();
        if (!certificate?.valid_to) {
          return;
        }

        const expiresAt = new Date(certificate.valid_to);
        if (Number.isNaN(expiresAt.getTime())) {
          return;
        }

        certValidTo = expiresAt.toISOString();
        certDaysLeft = Math.ceil((expiresAt.getTime() - Date.now()) / 86_400_000);
      });
    });

    request.on('error', (error) => {
      marks.error = performance.now();
      error.totalMs = round((marks.error ?? performance.now()) - marks.start);
      reject(error);
    });

    request.end();
  });
}

function isRedirect(statusCode) {
  return [301, 302, 303, 307, 308].includes(statusCode);
}

function createAggregate() {
  return {
    originalUrl: null,
    finalUrl: null,
    redirects: 0,
    totalMs: 0,
    dnsMs: 0,
    tcpMs: 0,
    tlsMs: 0,
    ttfbMs: 0,
    downloadMs: 0,
    sizeBytes: 0,
    statusCode: null,
    certDaysLeft: null,
    certValidTo: null,
    bodyText: '',
    responseHash: null
  };
}

function shouldValidateContent(site, response) {
  if (!site.modules.includes('content') || !site.expectedBodyContains) {
    return false;
  }

  try {
    const initialOrigin = new URL(site.url).origin;
    const finalOrigin = new URL(response.finalUrl ?? site.url).origin;
    return initialOrigin === finalOrigin;
  } catch {
    return true;
  }
}

function mergeHop(aggregate, hop) {
  aggregate.totalMs += hop.totalMs ?? 0;
  aggregate.dnsMs += hop.dnsMs ?? 0;
  aggregate.tcpMs += hop.tcpMs ?? 0;
  aggregate.tlsMs += hop.tlsMs ?? 0;
  aggregate.ttfbMs += hop.ttfbMs ?? 0;
  aggregate.downloadMs += hop.downloadMs ?? 0;
  aggregate.sizeBytes += hop.sizeBytes ?? 0;
  aggregate.statusCode = hop.statusCode;
  aggregate.certDaysLeft = hop.certDaysLeft ?? aggregate.certDaysLeft;
  aggregate.certValidTo = hop.certValidTo ?? aggregate.certValidTo;
  aggregate.bodyText = hop.bodyText ?? aggregate.bodyText;
  aggregate.responseHash = hop.responseHash ?? aggregate.responseHash;
}

function round(value) {
  return Number(value.toFixed(2));
}
