const { getSupabase } = require('./supabaseClient');
const { getResourcesLocalPayload } = require('./dictionarySync');

const CATEGORIES = Object.freeze({
  external_purchases: 'Achats et charges externes',
  taxes: 'Impôts, taxes et versements assimilés',
  salaries: 'Salaires et traitements',
  social_charges: 'Charges sociales',
});

const TAX_ACCOUNT_CODES = Object.freeze(['6311100', '6351110', '6351200', '6351400']);
const TAX_ACCOUNT_CODE_SET = new Set(TAX_ACCOUNT_CODES);
const SALARY_ACCOUNT_CODES = Object.freeze(['641100', '641300']);
const SALARY_ACCOUNT_CODE_SET = new Set(SALARY_ACCOUNT_CODES);
const SOCIAL_CHARGE_ACCOUNT_CODES = Object.freeze(['645100', '647000']);
const SOCIAL_CHARGE_ACCOUNT_CODE_SET = new Set(SOCIAL_CHARGE_ACCOUNT_CODES);

const DEFAULT_SETTINGS = Object.freeze({
  employerContributionRate: 42,
  employeeContributionRate: 22,
  vacationBonusRate: 10,
  socialTaxRate: 0,
  employerMealTicketAmount: 0,
  rexRate: 10,
  showEmbeddedRevenue: true,
});

function normalizeBusinessLabel(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/œ/g, 'oe')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function categoryForExpenseAccount(account, fallbackCategory) {
  const accountCode = String(account || '').replace(/\s/g, '');
  if (TAX_ACCOUNT_CODE_SET.has(accountCode)) return 'taxes';
  if (SALARY_ACCOUNT_CODE_SET.has(accountCode)) return 'salaries';
  if (SOCIAL_CHARGE_ACCOUNT_CODE_SET.has(accountCode)) return 'social_charges';
  return fallbackCategory;
}

function isCalculatedPayrollExpense(account, accountLabel) {
  const accountCode = String(account || '').replace(/\s/g, '');
  if (SALARY_ACCOUNT_CODE_SET.has(accountCode) || SOCIAL_CHARGE_ACCOUNT_CODE_SET.has(accountCode)) {
    return true;
  }
  const label = normalizeBusinessLabel(accountLabel);
  return (
    label.includes('salaire') ||
    label.includes('prime de vacances') ||
    label.includes('charges sociales')
  );
}

function selectImportableExpenseLines(lines) {
  const imported = [];
  let excluded = 0;
  (lines || []).forEach((line) => {
    const account = String(line.account || '').trim();
    const accountLabel = String(line.accountLabel || '').trim();
    const amount = Number(String(line.amount ?? '').replace(/\s/g, '').replace(',', '.'));
    if (!account && !accountLabel && (!Number.isFinite(amount) || amount === 0)) return;
    if (
      !account &&
      !accountLabel ||
      !Number.isFinite(amount) ||
      amount <= 0 ||
      isCalculatedPayrollExpense(account, accountLabel)
    ) {
      excluded += 1;
      return;
    }
    imported.push({ account, accountLabel, amount });
  });
  return { imported, excluded };
}

function budgetMonthsForInput(month, input) {
  if (input.repeatRemainingYear) {
    return Array.from({ length: 13 - month }, (_, index) => month + index);
  }
  if (input.repeatYear) {
    return Array.from({ length: 12 }, (_, index) => index + 1);
  }
  return [month];
}

function isEligiblePayrollResource(resource) {
  const status = normalizeBusinessLabel(resource.stateLabel);
  if (status === 'sortie' || status === 'futur sortant') return false;

  const type = normalizeBusinessLabel(resource.typeLabel);
  return (
    /^consultant(?:e| e)? interne(?: faj)?$/.test(type) ||
    type === 'directeur' ||
    type === 'directrice administrative et financiere'
  );
}

function parseRate(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 && number <= 100 ? number : fallback;
}

function settingsFromRow(row) {
  if (!row) return { ...DEFAULT_SETTINGS };
  return {
    employerContributionRate: Number(row.employer_contribution_rate),
    employeeContributionRate: Number(row.employee_contribution_rate),
    vacationBonusRate: Number(row.vacation_bonus_rate),
    socialTaxRate: Number(row.social_tax_rate),
    employerMealTicketAmount: Number(row.employer_meal_ticket_amount),
    rexRate: Number(row.rex_rate),
    showEmbeddedRevenue: row.show_embedded_revenue !== false,
  };
}

function settingsToRow(year, input) {
  return {
    year,
    employer_contribution_rate: parseRate(
      input.employerContributionRate,
      DEFAULT_SETTINGS.employerContributionRate
    ),
    employee_contribution_rate: parseRate(
      input.employeeContributionRate,
      DEFAULT_SETTINGS.employeeContributionRate
    ),
    vacation_bonus_rate: parseRate(
      input.vacationBonusRate,
      DEFAULT_SETTINGS.vacationBonusRate
    ),
    social_tax_rate: parseRate(input.socialTaxRate, DEFAULT_SETTINGS.socialTaxRate),
    employer_meal_ticket_amount: Math.max(0, Number(input.employerMealTicketAmount) || 0),
    rex_rate: Math.min(99.99, parseRate(input.rexRate, DEFAULT_SETTINGS.rexRate)),
    show_embedded_revenue: input.showEmbeddedRevenue !== false,
    updated_at: new Date().toISOString(),
  };
}

function requireSupabase() {
  const supabase = getSupabase();
  if (!supabase) {
    const error = new Error('Supabase non configuré');
    error.status = 503;
    throw error;
  }
  return supabase;
}

async function getBudgetSettings(year) {
  const supabase = requireSupabase();
  const { data, error } = await supabase
    .from('budget_settings')
    .select('*')
    .eq('year', year)
    .maybeSingle();
  if (error) throw error;
  return settingsFromRow(data);
}

async function saveBudgetSettings(year, input) {
  const supabase = requireSupabase();
  const row = settingsToRow(year, input || {});
  const { data, error } = await supabase
    .from('budget_settings')
    .upsert(row, { onConflict: 'year' })
    .select('*')
    .single();
  if (error) throw error;
  return settingsFromRow(data);
}

function monthHasStarted(year, month, now = new Date()) {
  return year < now.getFullYear() || (year === now.getFullYear() && month <= now.getMonth() + 1);
}

async function getMonthlyHeadcounts(year, liveCount, now = new Date()) {
  const supabase = requireSupabase();
  const { data: existing, error } = await supabase
    .from('budget_headcount_snapshots')
    .select('month,resource_count,captured_at')
    .eq('year', year);
  if (error) throw error;

  const byMonth = new Map((existing || []).map((row) => [Number(row.month), row]));
  const missingStarted = [];
  for (let month = 1; month <= 12; month += 1) {
    if (monthHasStarted(year, month, now) && !byMonth.has(month)) {
      missingStarted.push({ year, month, resource_count: liveCount });
    }
  }
  if (missingStarted.length) {
    const { error: insertError } = await supabase
      .from('budget_headcount_snapshots')
      .upsert(missingStarted, { onConflict: 'year,month', ignoreDuplicates: true })
      .select('month');
    if (insertError) throw insertError;
    // Relire après l'upsert garantit que deux premiers calculs concurrents utilisent
    // tous deux la valeur effectivement persistée par le premier écrivain.
    const { data: persisted, error: reloadError } = await supabase
      .from('budget_headcount_snapshots')
      .select('month,resource_count,captured_at')
      .eq('year', year);
    if (reloadError) throw reloadError;
    (persisted || []).forEach((row) => byMonth.set(Number(row.month), row));
  }

  return Array.from({ length: 12 }, (_, index) => {
    const month = index + 1;
    const snapshot = byMonth.get(month);
    return {
      month,
      count: snapshot ? Number(snapshot.resource_count) : liveCount,
      frozen: Boolean(snapshot),
      capturedAt: snapshot?.captured_at || null,
    };
  });
}

async function getEmbeddedRevenue(year) {
  try {
    const dashboardService = require('../server/services/dashboardService');
    const data = await dashboardService.getHomeMonthlyRecap(year, 'none');
    const monthly = Array.isArray(data?.monthly) ? data.monthly : [];
    return Array.from({ length: 12 }, (_, index) => {
      const key = `${year}-${String(index + 1).padStart(2, '0')}`;
      const row = monthly.find((item) => item.month === key);
      return Number(row?.caAnimaNeo || 0) + Number(row?.caSousTraitance || 0);
    });
  } catch (error) {
    console.warn('[budget] CA embarqué indisponible:', error.message || error);
    return Array(12).fill(0);
  }
}

function round2(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

function monthEndIso(year, month) {
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${year}-${String(month).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
}

function salaryAtDate(rates, isoDate) {
  let selectedAmount = 0;
  let selectedDate = '';
  (rates || []).forEach((rate) => {
    const effectiveDate = String(rate.effectiveDate || '');
    if (effectiveDate && effectiveDate <= isoDate && effectiveDate >= selectedDate) {
      selectedAmount = Number(rate.grossMonthlySalary) || 0;
      selectedDate = effectiveDate;
    }
  });
  return selectedAmount;
}

function parseIsoDate(value) {
  const text = String(value || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    const error = new Error('Date d’effet invalide');
    error.status = 400;
    throw error;
  }
  const parsed = new Date(`${text}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== text) {
    const error = new Error('Date d’effet invalide');
    error.status = 400;
    throw error;
  }
  return text;
}

function calculateBudgetRevenue(expenses, rexRate) {
  const rate = Math.min(99.99, Math.max(0, Number(rexRate) || 0));
  return round2((Number(expenses) || 0) / (1 - rate / 100));
}

async function getAnnualBudget(year, now = new Date()) {
  const supabase = requireSupabase();
  const [settings, payload, linesResult, embeddedRevenue] = await Promise.all([
    getBudgetSettings(year),
    getResourcesLocalPayload(),
    supabase
      .from('budget_expense_lines')
      .select('id,month,category,account,account_label,amount')
      .eq('year', year)
      .order('month')
      .order('id'),
    getEmbeddedRevenue(year),
  ]);
  if (linesResult.error) throw linesResult.error;

  const eligible = payload.resources.filter(isEligiblePayrollResource);
  const salaryRates = await getSalaryRatesByResource(supabase);
  const monthlyGrossSalaries = Array.from({ length: 12 }, (_, index) => {
    const monthEnd = monthEndIso(year, index + 1);
    return round2(eligible.reduce((sum, resource) => {
      const datedRates = salaryRates.get(Number(resource.id));
      const salary = datedRates
        ? salaryAtDate(datedRates, monthEnd)
        : Number(resource.grossMonthlySalary) || 0;
      return sum + salary;
    }, 0));
  });
  const annualGrossSalary = round2(monthlyGrossSalaries.reduce((sum, value) => sum + value, 0));
  const referenceMonth = year === now.getFullYear() ? now.getMonth() : 11;
  const referenceGrossSalary = monthlyGrossSalaries[referenceMonth] || 0;
  const headcounts = await getMonthlyHeadcounts(year, eligible.length, now);
  const manualLines = (linesResult.data || []).map((line) => ({
    ...line,
    category: categoryForExpenseAccount(line.account, line.category),
  }));

  const months = Array.from({ length: 12 }, (_, index) => {
    const month = index + 1;
    const grossSalary = monthlyGrossSalaries[index];
    const vacationBonus =
      month === 6 ? grossSalary * (settings.vacationBonusRate / 100) : 0;
    const socialCharges = grossSalary * (settings.socialTaxRate / 100);
    const mealTickets = settings.employerMealTicketAmount * headcounts[index].count * 20;
    const generated = {
      external_purchases: mealTickets,
      taxes: 0,
      salaries: grossSalary + vacationBonus,
      social_charges: socialCharges,
    };
    const manual = Object.keys(CATEGORIES).reduce((acc, category) => {
      acc[category] = manualLines
        .filter((line) => Number(line.month) === month && line.category === category)
        .reduce((sum, line) => sum + Number(line.amount || 0), 0);
      return acc;
    }, {});
    const categories = Object.keys(CATEGORIES).reduce((acc, category) => {
      acc[category] = round2(generated[category] + manual[category]);
      return acc;
    }, {});
    const totalExpenses = round2(Object.values(categories).reduce((sum, value) => sum + value, 0));
    const caBudget = calculateBudgetRevenue(totalExpenses, settings.rexRate);
    return {
      month,
      grossSalary,
      categories,
      generated: Object.fromEntries(
        Object.entries(generated).map(([key, value]) => [key, round2(value)])
      ),
      totalExpenses,
      caBudget,
      embeddedRevenue: round2(embeddedRevenue[index] || 0),
      headcount: headcounts[index],
    };
  });

  return {
    year,
    settings,
    categories: CATEGORIES,
    months,
    lines: manualLines.map((line) => ({
      id: line.id,
      month: Number(line.month),
      category: line.category,
      account: line.account,
      accountLabel: line.account_label,
      amount: Number(line.amount),
    })),
    payroll: {
      eligibleResourceCount: eligible.length,
      monthlyGrossSalary: round2(referenceGrossSalary),
      annualGrossSalary,
      estimatedMonthlyNetSalary: round2(
        referenceGrossSalary * (1 - settings.employeeContributionRate / 100)
      ),
    },
    assumptions: {
      currentMonthSnapshot:
        'Le nombre de ressources est figé au premier calcul exécuté à partir du premier jour du mois.',
      historicalBackfill:
        'Sans snapshot antérieur, un mois déjà commencé est initialisé avec l’effectif éligible connu lors du premier calcul.',
      caBudget:
        'CA budget = charges / (1 - taux de REX).',
    },
  };
}

async function addExpenseLines(year, input) {
  const supabase = requireSupabase();
  const month = Number(input.month);
  const category = String(input.category || '');
  if (!Number.isInteger(month) || month < 1 || month > 12) {
    const error = new Error('Mois invalide');
    error.status = 400;
    throw error;
  }
  if (!CATEGORIES[category]) {
    const error = new Error('Catégorie invalide');
    error.status = 400;
    throw error;
  }
  const submittedRows = Array.isArray(input.lines) ? input.lines : [input];
  const selected = input.replaceYear
    ? selectImportableExpenseLines(submittedRows)
    : {
        imported: submittedRows.filter((line) => Number(line.amount) > 0),
        excluded: submittedRows.length,
      };
  if (!input.replaceYear && !selected.imported.length) {
    const error = new Error('Le montant doit être supérieur à zéro');
    error.status = 400;
    throw error;
  }
  const months = budgetMonthsForInput(month, input);
  const rows = months.flatMap((targetMonth) =>
    selected.imported.map((line) => ({
      year,
      month: targetMonth,
      category: categoryForExpenseAccount(line.account, category),
      account: line.account,
      account_label: line.accountLabel,
      amount: line.amount,
    }))
  );
  let deleted = 0;
  if (input.replaceYear) {
    deleted = await deleteExpenseLinesForYear(supabase, year);
  }
  for (let index = 0; index < rows.length; index += 500) {
    const { error } = await supabase
      .from('budget_expense_lines')
      .insert(rows.slice(index, index + 500));
    if (error) throw error;
  }
  return {
    inserted: rows.length,
    importedAccounts: selected.imported.length,
    excluded: input.replaceYear
      ? selected.excluded
      : submittedRows.length - selected.imported.length,
    deleted,
    replaced: Boolean(input.replaceYear),
  };
}

async function deleteExpenseLinesForYear(supabase, year) {
  let deleted = 0;
  for (;;) {
    const { data, error } = await supabase
      .from('budget_expense_lines')
      .select('id')
      .eq('year', year)
      .limit(500);
    if (error) throw error;
    const ids = (data || []).map((row) => row.id);
    if (!ids.length) return deleted;
    const { error: deleteError } = await supabase
      .from('budget_expense_lines')
      .delete()
      .in('id', ids);
    if (deleteError) throw deleteError;
    deleted += ids.length;
  }
}

async function deleteExpenseLine(id) {
  const supabase = requireSupabase();
  const { error } = await supabase.from('budget_expense_lines').delete().eq('id', id);
  if (error) throw error;
}

function normalizePersonName(value) {
  return normalizeBusinessLabel(value);
}

async function getSalaryRatesByResource(supabase) {
  const { data, error } = await supabase
    .from('resource_salary_rates')
    .select('resource_id,effective_date,gross_monthly_salary');
  if (error) {
    if (error.code === 'PGRST205' || error.code === '42P01') return new Map();
    throw error;
  }
  const byResource = new Map();
  (data || []).forEach((row) => {
    const resourceId = Number(row.resource_id);
    if (!byResource.has(resourceId)) byResource.set(resourceId, []);
    byResource.get(resourceId).push({
      effectiveDate: row.effective_date,
      grossMonthlySalary: Number(row.gross_monthly_salary),
    });
  });
  return byResource;
}

async function importMonthlySalaries(rows, effectiveDate) {
  const supabase = requireSupabase();
  const salaryDate = parseIsoDate(effectiveDate);
  const { data: resources, error } = await supabase.from('resources').select('id,nom,prenom');
  if (error) throw error;

  const index = new Map();
  (resources || []).forEach((resource) => {
    const key = `${normalizePersonName(resource.nom)}|${normalizePersonName(resource.prenom)}`;
    if (!index.has(key)) index.set(key, []);
    index.get(key).push(resource.id);
  });

  const planned = new Map();
  const unmatched = [];
  const ambiguous = [];
  const ignored = [];
  for (const row of rows || []) {
    const lastName = String(row.lastName || '').trim();
    const firstName = String(row.firstName || '').trim();
    const salary = Number(String(row.salary ?? '').replace(/\s/g, '').replace(',', '.'));
    const label = `${lastName} ${firstName}`.trim();
    if (!lastName || !firstName || !Number.isFinite(salary) || salary <= 0) {
      ignored.push(label || '(ligne vide)');
      continue;
    }
    const matches = index.get(`${normalizePersonName(lastName)}|${normalizePersonName(firstName)}`) || [];
    if (matches.length !== 1) {
      (matches.length > 1 ? ambiguous : unmatched).push(label);
      continue;
    }
    planned.set(matches[0], salary);
  }

  const { deleted, resourceIds } = await deleteSalaryRatesForDate(supabase, salaryDate);
  const affected = new Set(resourceIds);
  const importedAt = new Date().toISOString();
  const rateRows = Array.from(planned.entries()).map(([resourceId, salary]) => {
    affected.add(resourceId);
    return {
      resource_id: resourceId,
      effective_date: salaryDate,
      gross_monthly_salary: salary,
      imported_at: importedAt,
    };
  });
  for (let index = 0; index < rateRows.length; index += 500) {
    const { error: insertError } = await supabase
      .from('resource_salary_rates')
      .insert(rateRows.slice(index, index + 500));
    if (insertError) {
      if (insertError.code === 'PGRST205' || insertError.code === '42P01') {
        const error = new Error('La table des salaires datés n’existe pas encore. Appliquez la migration resource_salary_rates.');
        error.status = 503;
        throw error;
      }
      throw insertError;
    }
  }
  for (const resourceId of affected) {
    await refreshDisplayedSalary(supabase, resourceId);
  }
  return {
    updated: planned.size,
    deleted,
    unmatched,
    ambiguous,
    ignored,
    effectiveDate: salaryDate,
  };
}

async function deleteSalaryRatesForDate(supabase, salaryDate) {
  let deleted = 0;
  const resourceIds = [];
  for (;;) {
    const { data, error } = await supabase
      .from('resource_salary_rates')
      .select('id,resource_id')
      .eq('effective_date', salaryDate)
      .limit(500);
    if (error) {
      if (error.code === 'PGRST205' || error.code === '42P01') {
        const missing = new Error('La table des salaires datés n’existe pas encore. Appliquez la migration resource_salary_rates.');
        missing.status = 503;
        throw missing;
      }
      throw error;
    }
    if (!data || !data.length) return { deleted, resourceIds };
    data.forEach((row) => resourceIds.push(row.resource_id));
    const { error: deleteError } = await supabase
      .from('resource_salary_rates')
      .delete()
      .in('id', data.map((row) => row.id));
    if (deleteError) throw deleteError;
    deleted += data.length;
  }
}

async function refreshDisplayedSalary(supabase, resourceId) {
  const { data: history, error } = await supabase
    .from('resource_salary_rates')
    .select('effective_date,gross_monthly_salary')
    .eq('resource_id', resourceId);
  if (error) throw error;
  const today = new Date().toISOString().slice(0, 10);
  const rates = (history || []).map((item) => ({
    effectiveDate: item.effective_date,
    grossMonthlySalary: Number(item.gross_monthly_salary),
  }));
  const currentSalary = rates.length
    ? salaryAtDate(rates, today) || salaryAtDate(rates, '9999-12-31')
    : null;
  const { error: updateError } = await supabase
    .from('resources')
    .update({ gross_monthly_salary: currentSalary })
    .eq('id', resourceId);
  if (updateError) throw updateError;
}

module.exports = {
  CATEGORIES,
  TAX_ACCOUNT_CODES,
  SALARY_ACCOUNT_CODES,
  SOCIAL_CHARGE_ACCOUNT_CODES,
  DEFAULT_SETTINGS,
  normalizeBusinessLabel,
  categoryForExpenseAccount,
  isCalculatedPayrollExpense,
  selectImportableExpenseLines,
  budgetMonthsForInput,
  isEligiblePayrollResource,
  monthHasStarted,
  calculateBudgetRevenue,
  salaryAtDate,
  monthEndIso,
  parseIsoDate,
  getBudgetSettings,
  saveBudgetSettings,
  getAnnualBudget,
  addExpenseLines,
  deleteExpenseLine,
  importMonthlySalaries,
};
