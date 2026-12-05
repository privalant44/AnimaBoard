const test = require('node:test');
const assert = require('node:assert/strict');
const {
  normalizeBusinessLabel,
  isEligiblePayrollResource,
  monthHasStarted,
  calculateBudgetRevenue,
} = require('../lib/budgetService');

test('normalise les accents, la ponctuation et la casse des libellés métier', () => {
  assert.equal(
    normalizeBusinessLabel('  Directrice Administrative et Financière  '),
    'directrice administrative et financiere'
  );
  assert.equal(normalizeBusinessLabel('Consultant.e interne FAJ'), 'consultant e interne faj');
});

test('retient uniquement les types salariés demandés et exclut les sortants', () => {
  const eligibleTypes = [
    'Consultant.e interne',
    'CONSULTANTE INTERNE FAJ',
    'Directeur',
    'Directrice administrative et financière',
  ];
  eligibleTypes.forEach((typeLabel) => {
    assert.equal(isEligiblePayrollResource({ typeLabel, stateLabel: 'Actif' }), true, typeLabel);
  });
  assert.equal(
    isEligiblePayrollResource({ typeLabel: 'Directeur', stateLabel: 'Sortie' }),
    false
  );
  assert.equal(
    isEligiblePayrollResource({ typeLabel: 'Consultant interne', stateLabel: 'FUTUR SORTANT' }),
    false
  );
  assert.equal(
    isEligiblePayrollResource({ typeLabel: 'Consultant externe', stateLabel: 'Actif' }),
    false
  );
});

test('fige le mois courant et les mois passés, mais pas les mois futurs', () => {
  const now = new Date('2026-12-05T12:00:00Z');
  assert.equal(monthHasStarted(2026, 12, now), true);
  assert.equal(monthHasStarted(2027, 1, now), false);
  assert.equal(monthHasStarted(2025, 12, now), true);
});

test('calcule le CA cible à partir dun REX exprimé en pourcentage du CA', () => {
  assert.equal(calculateBudgetRevenue(900, 10), 1000);
  assert.equal(calculateBudgetRevenue(1000, 0), 1000);
});
