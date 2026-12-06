const test = require('node:test');
const assert = require('node:assert/strict');
const {
  normalizeBusinessLabel,
  isEligiblePayrollResource,
  monthHasStarted,
  calculateBudgetRevenue,
  categoryForExpenseAccount,
  selectImportableExpenseLines,
  budgetMonthsForInput,
  salaryAtDate,
  monthEndIso,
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

test('classe les comptes fiscaux dédiés dans Impôts et taxes', () => {
  ['6311100', '6351110', '6351200', '6351400'].forEach((account) => {
    assert.equal(categoryForExpenseAccount(account, 'external_purchases'), 'taxes');
  });
  assert.equal(categoryForExpenseAccount(' 6351110 ', 'external_purchases'), 'taxes');
  assert.equal(categoryForExpenseAccount('6061000', 'external_purchases'), 'external_purchases');
});

test('classe les comptes de rémunération dans Salaires et traitements', () => {
  ['641100', '641300'].forEach((account) => {
    assert.equal(categoryForExpenseAccount(account, 'external_purchases'), 'salaries');
  });
});

test('classe les comptes dédiés dans Charges sociales', () => {
  ['645100', '647000'].forEach((account) => {
    assert.equal(categoryForExpenseAccount(account, 'external_purchases'), 'social_charges');
  });
});

test('exclut les montants vides et les éléments de paie calculés', () => {
  const result = selectImportableExpenseLines([
    { account: '6061000', accountLabel: 'Fournitures', amount: '150' },
    { account: '6063000', accountLabel: 'Petit équipement', amount: 0 },
    { account: '6151000', accountLabel: 'Entretien', amount: '' },
    { account: '641100', accountLabel: 'Salaires bruts', amount: 5000 },
    { account: '641300', accountLabel: 'Prime de vacances', amount: 800 },
    { account: '645100', accountLabel: 'Charges sociales', amount: 2100 },
    { account: '647000', accountLabel: 'Ticket restaurant', amount: 1440 },
    { account: '', accountLabel: '', amount: '' },
  ]);
  assert.deepEqual(result.imported, [
    { account: '6061000', accountLabel: 'Fournitures', amount: 150 },
  ]);
  assert.equal(result.excluded, 6);
});

test('retient le dernier salaire dont la date est antérieure à la fin du mois', () => {
  const rates = [
    { effectiveDate: '2027-01-01', grossMonthlySalary: 3000 },
    { effectiveDate: '2027-07-01', grossMonthlySalary: 3300 },
  ];
  assert.equal(monthEndIso(2027, 6), '2027-06-30');
  assert.equal(salaryAtDate(rates, monthEndIso(2027, 6)), 3000);
  assert.equal(salaryAtDate(rates, monthEndIso(2027, 7)), 3300);
  assert.equal(salaryAtDate(rates, '2026-12-31'), 0);
});

test('reporte une charge mensuelle du mois choisi jusqu’à décembre', () => {
  assert.deepEqual(budgetMonthsForInput(10, { repeatRemainingYear: true }), [10, 11, 12]);
  assert.deepEqual(budgetMonthsForInput(12, { repeatRemainingYear: true }), [12]);
  assert.deepEqual(budgetMonthsForInput(4, {}), [4]);
});
