import { EventEmitter } from 'node:events';

import { LOOP_INTERVAL_MS } from './config.js';
import { deriveCheckOutcome, getNextCheckAt } from './lib/monitoringMath.js';
import { probeSite } from './monitor/httpProbe.js';
import { getSiteById, listMonitoredSites, recordCheck } from './repository.js';

export class MonitoringEngine extends EventEmitter {
  constructor(options = {}) {
    super();
    this.maxConcurrency = options.maxConcurrency ?? 4;
    this.activeSiteIds = new Set();
    this.intervalHandle = null;
  }

  start() {
    if (this.intervalHandle) {
      return;
    }

    this.intervalHandle = setInterval(() => {
      void this.runDueChecks();
    }, LOOP_INTERVAL_MS);

    this.intervalHandle.unref?.();
    void this.runDueChecks();
  }

  stop() {
    if (!this.intervalHandle) {
      return;
    }

    clearInterval(this.intervalHandle);
    this.intervalHandle = null;
  }

  async runDueChecks() {
    if (this.activeSiteIds.size >= this.maxConcurrency) {
      return;
    }

    const now = Date.now();
    const dueSites = listMonitoredSites()
      .filter((site) => !site.paused && !this.activeSiteIds.has(site.id))
      .filter((site) => isDue(site, now))
      .sort((left, right) => Date.parse(left.nextCheckAt ?? left.createdAt) - Date.parse(right.nextCheckAt ?? right.createdAt));

    for (const site of dueSites) {
      if (this.activeSiteIds.size >= this.maxConcurrency) {
        break;
      }

      void this.runCheckForSite(site.id);
    }
  }

  async runCheckForSite(siteId) {
    const site = typeof siteId === 'object' ? siteId : getSiteById(siteId);
    if (!site || site.paused || this.activeSiteIds.has(site.id)) {
      return null;
    }

    this.activeSiteIds.add(site.id);
    this.emit('check-started', { siteId: site.id });

    try {
      const probe = await probeSite(site);
      const outcome = deriveCheckOutcome(site, probe);
      outcome.nextCheckAt = getNextCheckAt(outcome.adaptiveIntervalSec);

      const savedCheck = recordCheck(site, outcome);
      const freshSite = getSiteById(site.id);
      const payload = {
        site: freshSite,
        result: savedCheck
      };

      this.emit('check-finished', payload);
      return payload;
    } catch (error) {
      this.emit('engine-error', {
        siteId: site.id,
        message: error.message
      });
      throw error;
    } finally {
      this.activeSiteIds.delete(site.id);
    }
  }
}

function isDue(site, now) {
  if (!site.lastCheckedAt || !site.nextCheckAt) {
    return true;
  }

  return Date.parse(site.nextCheckAt) <= now;
}

