const test = require('node:test');
const assert = require('node:assert/strict');
const {
  parseScenarioFilter,
  resolvePlannedScenarioFilter,
  scenarioIncluded,
} = require('../lib/plannedDeliveriesService');

test('le filtre accueil exclut les prestations prévisionnelles', () => {
  assert.equal(parseScenarioFilter('all'), 'none');
  assert.equal(parseScenarioFilter('none'), 'none');
  assert.equal(scenarioIncluded(1, 'none'), false);
  assert.equal(scenarioIncluded(2, 1), false);
  assert.equal(scenarioIncluded(1, 2), true);
});

test('le budget retient chaque scénario prévisionnel', () => {
  assert.equal(resolvePlannedScenarioFilter('all-planned'), 'all');
  assert.equal(resolvePlannedScenarioFilter('none'), 'none');
  assert.equal(scenarioIncluded(1, 'all'), true);
  assert.equal(scenarioIncluded(4, 'all'), true);
  assert.equal(scenarioIncluded(0, 'all'), false);
});
