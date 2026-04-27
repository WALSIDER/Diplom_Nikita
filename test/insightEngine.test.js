import test from 'node:test';
import assert from 'node:assert/strict';

import { buildPortfolioInsight, buildSiteInsight } from '../src/lib/insightEngine.js';

test('buildSiteInsight marks confirmed outage as critical', () => {
  const insight = buildSiteInsight(
    {
      lastState: 'down',
      userDownReports24h: 3,
      userUpReports24h: 0,
      lastStatusCode: 502,
      recentResults: []
    },
    {
      name: 'Игровой кабинет',
      focus: 'Мониторинг игровых сервисов'
    }
  );

  assert.equal(insight.severity, 'critical');
  assert.match(insight.title, /сбой/i);
  assert.match(insight.nextStep, /backend|сервер/i);
});

test('buildSiteInsight flags mismatch between users and automation', () => {
  const insight = buildSiteInsight(
    {
      lastState: 'up',
      userDownReports24h: 2,
      userUpReports24h: 0,
      recentResults: []
    },
    {
      name: 'Документация',
      focus: 'Документация'
    }
  );

  assert.equal(insight.severity, 'warning');
  assert.match(insight.text, /частичн|региональн/i);
});

test('buildPortfolioInsight reports stable cabinet when no issues exist', () => {
  const insight = buildPortfolioInsight(
    [
      { lastState: 'up', userDownReports24h: 0 },
      { lastState: 'up', userDownReports24h: 0 }
    ],
    { name: 'Общий кабинет' }
  );

  assert.equal(insight.severity, 'stable');
  assert.match(insight.title, /стабил/i);
});
