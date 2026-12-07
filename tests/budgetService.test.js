const test = require('node:test');
const assert = require('node:assert/strict');
const {
  normalizeBusinessLabel,
  isEligiblePayrollResource,
  isEligibleStructureResource,
  monthHasStarted,
  calculateBudgetRevenue,
  categoryForExpenseAccount,
  selectImportableExpenseLines,
  budgetMonthsForInput,
  salaryAtDate,
  monthEndIso,
  normalizeSimulationName,
  normalizeSimulationHire,
  monthlySimulationImpact,
  buildMonthCharges,
  yearOverYearPercent,
  isClosedComparisonMonth,
  buildPriorYearComparison,
  structureSalaryForMonth,
  structureCostComposition,
  isProductionCapacityResource,
  productionBillableDays,
  productionPotentialFromRows,
  sumEligibleBudgetLines,
  buildStructureAccountChoices,
  normalizeStructureAccount,
  budgetSettingsPayload,
  settingsFromRow,
  settingsToRow,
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

test('applique une embauche de consultants facturables du mois de départ à décembre', () => {
  const impact = monthlySimulationImpact([
    { startMonth: 10, grossMonthlySalary: 4000, headcount: 2 },
    { startMonth: 12, grossMonthlySalary: 5000, headcount: 1 },
  ]);
  assert.equal(impact.extraHeadcount[8], 0);
  assert.equal(impact.extraGross[8], 0);
  assert.equal(impact.extraHeadcount[9], 2);
  assert.equal(impact.extraGross[9], 8000);
  assert.equal(impact.extraHeadcount[10], 2);
  assert.equal(impact.extraGross[10], 8000);
  assert.equal(impact.extraHeadcount[11], 3);
  assert.equal(impact.extraGross[11], 13000);
});

test('normalise le nom et l’embauche d’une simulation', () => {
  assert.equal(normalizeSimulationName('  Plan   A  '), 'Plan A');
  assert.throws(() => normalizeSimulationName('   '), /nom/);
  assert.throws(() => normalizeSimulationHire({ startMonth: 0, grossMonthlySalary: 1000 }), /Mois/);
  assert.throws(() => normalizeSimulationHire({ startMonth: 3, grossMonthlySalary: 0 }), /salaire/);
  assert.throws(() => normalizeSimulationHire({ startMonth: 3, grossMonthlySalary: 1000, headcount: 0 }), /nombre/);
  const hire = normalizeSimulationHire({
    startMonth: '4',
    grossMonthlySalary: '4 500,50',
    headcount: '3',
  });
  assert.equal(hire.label, 'Consultant facturable');
  assert.equal(hire.startMonth, 4);
  assert.equal(hire.grossMonthlySalary, 4500.5);
  assert.equal(hire.headcount, 3);
});

test('ajoute la prime de vacances uniquement au brut de juin', () => {
  const settings = {
    vacationBonusRate: 10,
    socialTaxRate: 0,
    employerMealTicketAmount: 0,
    rexRate: 0,
  };
  const manual = { external_purchases: 0, taxes: 0, salaries: 0, social_charges: 0 };
  const beforeArrival = buildMonthCharges(1000, 1, 6, manual, settings);
  const afterArrival = buildMonthCharges(1000, 1, 7, manual, settings);
  assert.equal(beforeArrival.categories.salaries, 1100);
  assert.equal(afterArrival.categories.salaries, 1000);
});

test('compare un total annuel à l’année précédente en pourcentage', () => {
  assert.equal(yearOverYearPercent(1100, 1000), 10);
  assert.equal(yearOverYearPercent(900, 1000), -10);
  assert.equal(yearOverYearPercent(500, 0), null);
  assert.equal(yearOverYearPercent(0, -200), 100);
});

test('compare les mois passés au compte de résultat et les mois restants au prévisionnel', () => {
  const now = new Date('2026-12-06T12:00:00');
  assert.equal(isClosedComparisonMonth(2026, 11, now), true);
  assert.equal(isClosedComparisonMonth(2026, 12, now), false);
  assert.equal(isClosedComparisonMonth(2025, 12, now), true);
  assert.equal(isClosedComparisonMonth(2027, 1, now), false);

  const comparison = buildPriorYearComparison(
    {
      year: 2026,
      lines: [
        { account: '604', category: 'external_purchases', month: 6 },
        { account: '641600', category: 'salaries', month: 6 },
      ],
    },
    [
      {
        month: '2026-06',
        produits: 1000,
        charges: 820,
        resultat: 180,
        ca_anima_neo: 700,
        ca_sous_traitance: 250,
        by_account: {
          '6411': { charges: 400 },
          '64115': { charges: 50 },
          '6413': { charges: 40 },
          '6416': { charges: 20 },
          '6451': { charges: 100 },
          '647': { charges: 20 },
          '635111': { charges: 30 },
          '604': { charges: 160 },
        },
      },
    ],
    now
  );

  const june = comparison.months[5];
  assert.equal(june.source, 'actual');
  assert.equal(june.caBudget, 1000);
  assert.equal(june.embeddedRevenue, 950);
  assert.equal(june.totalExpenses, 820);
  assert.equal(june.resultat, 180);
  assert.equal(june.accounts['641100'], 450);
  assert.equal(june.accounts['641300'], 40);
  assert.equal(june.accounts['salary-641600'], 20);
  assert.equal(june.accounts['645100'], 100);
  assert.equal(june.accounts['647000'], 20);
  assert.equal(june.accounts['tax-6351110'], 30);
  assert.equal(june.accounts['external-604'], 160);
  assert.equal(june.groups.salaries, 510);
  assert.equal(june.groups.social, 120);
  assert.equal(june.groups.taxes, 30);
  assert.equal(june.groups.external, 160);
  assert.equal(comparison.months[0].source, 'forecast');
  assert.equal(comparison.months[11].source, 'forecast');
});

test('limite les frais de structure aux internes staff ou directeurs', () => {
  const cases = [
    { typeLabel: 'Responsable RH', stateLabel: 'Staff', included: true },
    { typeLabel: 'Structure', stateLabel: 'Staff', included: true },
    { typeLabel: 'Chargé.e de recrutement', stateLabel: 'Staff', included: true },
    { typeLabel: 'Consultant.e Interne', stateLabel: 'Staff', included: true },
    { typeLabel: 'Directeur', stateLabel: 'En mission', included: true },
    { typeLabel: 'Directrice', stateLabel: 'En mission', included: true },
    { typeLabel: 'Directeur commercial', stateLabel: 'Intercontrat', included: true },
    { typeLabel: 'Directrice administrative et financiére', stateLabel: 'En mission', included: true },
    { typeLabel: 'Consultant.e Externe', stateLabel: 'Staff', included: false },
    { typeLabel: 'Consultant.e Externe', stateLabel: 'En mission', included: false },
    { typeLabel: 'Sous-traitant', stateLabel: 'Staff', included: false },
    { typeLabel: 'Tests Divers - pas de suivi / à suppr ?', stateLabel: 'Staff', included: false },
    { typeLabel: 'Consultant.e Interne', stateLabel: 'En mission', included: false },
    { typeLabel: 'Consultant.e Interne FAJ', stateLabel: 'Intercontrat', included: false },
    { typeLabel: 'Directeur', stateLabel: 'Sortie', included: true },
    { typeLabel: 'Responsable RH', stateLabel: 'Futur sortant', included: false },
    { typeLabel: 'Directeur commercial', stateLabel: 'FUTUR SORTANT', included: true },
  ];
  cases.forEach((resource) => {
    assert.equal(
      isEligibleStructureResource(resource),
      resource.included,
      `${resource.typeLabel} / ${resource.stateLabel}`
    );
  });

  const resources = cases.map((resource, index) => ({
    ...resource,
    id: index + 1,
    grossMonthlySalary: 1000,
  }));
  const percents = resources.map((resource) => ({ resourceId: resource.id, percent: 100 }));
  const includedCount = cases.filter((resource) => resource.included).length;
  assert.equal(structureCostComposition(resources, 0, percents).salaries, includedCount * 1000);
});

test('compose les frais de structure selon les ressources et comptes cochés', () => {
  const resources = [
    { id: 1, typeLabel: 'Structure', stateLabel: 'En mission', grossMonthlySalary: 3000 },
    { id: 2, typeLabel: 'Responsable RH', stateLabel: 'Staff', grossMonthlySalary: 1200 },
    { id: 3, typeLabel: 'Directeur', stateLabel: 'En mission', grossMonthlySalary: 3000 },
    {
      id: 4,
      typeLabel: 'Directrice administrative et financière',
      stateLabel: 'Staff',
      grossMonthlySalary: 3000,
    },
    { id: 5, typeLabel: 'Directeur commercial', stateLabel: 'En mission', grossMonthlySalary: 3000 },
    { id: 6, typeLabel: 'Consultant.e Interne', stateLabel: 'En mission', grossMonthlySalary: 4000 },
    { id: 7, typeLabel: 'Directeur commercial', stateLabel: 'Sortie', grossMonthlySalary: 8000 },
    { id: 8, typeLabel: 'Structure', stateLabel: 'Staff', grossMonthlySalary: 3000 },
    { id: 9, typeLabel: 'Staff', stateLabel: 'Futur sortant', grossMonthlySalary: 4000 },
  ];
  const percents = [
    { resourceId: 1, percent: 100 },
    { resourceId: 3, percent: 25 },
    { resourceId: 7, percent: 100 },
    { resourceId: 8, percent: 33.33 },
    { resourceId: 9, percent: 100 },
  ];
  const lines = [
    { account: '6064100', accountLabel: 'Logiciels', category: 'external_purchases', amount: 2108 },
    { account: '6351110', accountLabel: 'CVAE', category: 'taxes', amount: 250 },
    { account: '641100', accountLabel: 'Salaires', category: 'salaries', amount: 9000 },
    { account: '645100', accountLabel: 'Charges sociales', category: 'social_charges', amount: 400 },
  ];
  const ticked = [{ account: '6064100', accountLabel: 'Logiciels' }];
  const external = sumEligibleBudgetLines(lines, ticked);
  assert.equal(external, 2108);
  const composition = structureCostComposition(resources, external, percents);
  assert.equal(composition.salaries, 9749.9);
  assert.equal(composition.external, 2108);
  assert.equal(composition.total, 11857.9);
  assert.equal(structureCostComposition(resources, 0, []).salaries, 0);

  const rates = new Map([[3, [{ effectiveDate: '2026-03-01', grossMonthlySalary: 5000 }]]]);
  assert.equal(structureSalaryForMonth(resources, rates, 2026, 6, percents), 10249.9);
  assert.equal(structureSalaryForMonth(resources, rates, 2026, 1, percents), 8999.9);
  assert.equal(structureSalaryForMonth(resources, rates, 2026, 6, []), 0);
  const importedSalary = new Map([[3, [{ effectiveDate: '2026-12-05', grossMonthlySalary: 3000 }]]]);
  assert.equal(structureSalaryForMonth(resources, importedSalary, 2026, 1, percents), 9749.9);

  const choices = buildStructureAccountChoices(
    [
      ...lines,
      { account: '6132020', accountLabel: 'Loyer Nantes', category: 'external_purchases' },
    ],
    [{ account: '6270000', accountLabel: 'Frais bancaires', postLabel: 'Banque' }]
  );
  assert.deepEqual(
    choices.map((item) => [item.account, item.selected]),
    [
      ['6064100', false],
      ['6132020', false],
      ['6270000', true],
      ['6351110', false],
    ]
  );

  assert.throws(
    () => normalizeStructureAccount({ account: '641100', accountLabel: 'Salaires' }),
    /salaires/
  );
});

test('conserve le masquage du CA embarqué lors d’un enregistrement partiel', () => {
  const stored = settingsFromRow({
    employer_contribution_rate: 42,
    employee_contribution_rate: 22,
    vacation_bonus_rate: 10,
    social_tax_rate: 0,
    employer_meal_ticket_amount: 0,
    rex_rate: 6,
    show_embedded_revenue: false,
  });
  assert.equal(stored.showEmbeddedRevenue, false);

  const partial = settingsToRow(2027, budgetSettingsPayload({ rexRate: 6 }, stored));
  assert.equal(partial.show_embedded_revenue, false);

  const hidden = settingsToRow(
    2027,
    budgetSettingsPayload({ showEmbeddedRevenue: false, rexRate: 10 }, { showEmbeddedRevenue: true })
  );
  assert.equal(hidden.show_embedded_revenue, false);

  const shown = settingsToRow(2027, budgetSettingsPayload({ showEmbeddedRevenue: true }, stored));
  assert.equal(shown.show_embedded_revenue, true);
});

test('reporte une charge mensuelle du mois choisi jusqu’à décembre', () => {
  assert.deepEqual(budgetMonthsForInput(10, { repeatRemainingYear: true }), [10, 11, 12]);
  assert.deepEqual(budgetMonthsForInput(12, { repeatRemainingYear: true }), [12]);
  assert.deepEqual(budgetMonthsForInput(4, {}), [4]);
});

test('calcule le potentiel sur 214 jours, le pourcentage facturable et le TJM cible', () => {
  assert.equal(isProductionCapacityResource({ typeLabel: 'Consultant.e Interne', stateLabel: 'En mission' }), true);
  assert.equal(isProductionCapacityResource({ typeLabel: 'Consultant.e Interne FAJ', stateLabel: 'Sortie' }), true);
  assert.equal(isProductionCapacityResource({ typeLabel: 'Directeur', stateLabel: 'En mission' }), true);
  assert.equal(isProductionCapacityResource({ typeLabel: 'Directeur commercial', stateLabel: 'Staff' }), true);
  assert.equal(
    isProductionCapacityResource({ typeLabel: 'Directrice administrative et financière', stateLabel: 'Staff' }),
    true
  );
  assert.equal(isProductionCapacityResource({ typeLabel: 'Consultant.e Externe', stateLabel: 'En mission' }), false);
  assert.equal(isProductionCapacityResource({ typeLabel: 'Responsable RH', stateLabel: 'Staff' }), false);

  assert.equal(productionBillableDays(100), 214);
  assert.equal(productionBillableDays(50), 107);
  assert.equal(productionBillableDays(0), 0);
  assert.equal(productionBillableDays(''), 0);

  const summary = productionPotentialFromRows([
    { percent: 100, targetTjm: 800 },
    { percent: 50, targetTjm: 600 },
    { percent: 0, targetTjm: 900 },
  ]);
  assert.equal(summary.dayBasis, 214);
  assert.equal(summary.billableDays, 321);
  assert.equal(summary.consultants, 2);
  assert.equal(summary.amount, 214 * 800 + 107 * 600);
  assert.equal(productionPotentialFromRows([{ percent: 100, targetTjm: null }]).amount, null);
});
