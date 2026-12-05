const { getSupabase } = require('./supabaseClient');
const { getResourcesLocalPayload } = require('./dictionarySync');

const CATEGORIES = Object.freeze({
  external_purchases: 'Achats et charges externes',
  taxes: 'Impôts, taxes et versements assimilés',
  salaries: 'Salaires et traitements',
  social_charges: 'Charges sociales',
});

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
  const monthlyGrossSalary = eligible.reduce(
    (sum, resource) => sum + (Number(resource.grossMonthlySalary) || 0),
    0
  );
  const headcounts = await getMonthlyHeadcounts(year, eligible.length, now);
  const manualLines = linesResult.data || [];

  const months = Array.from({ length: 12 }, (_, index) => {
    const month = index + 1;
    const grossSalary = monthlyGrossSalary;
    const vacationBonus =
      month === 6 ? grossSalary * 12 * (settings.vacationBonusRate / 100) : 0;
    const employerCharges =
      (grossSalary + vacationBonus) * (settings.employerContributionRate / 100);
    const socialTaxProvision =
      (grossSalary + vacationBonus) * (settings.socialTaxRate / 100);
    const mealTickets = settings.employerMealTicketAmount * headcounts[index].count * 20;
    const generated = {
      external_purchases: mealTickets,
      taxes: socialTaxProvision,
      salaries: grossSalary + vacationBonus,
      social_charges: employerCharges,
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
      monthlyGrossSalary: round2(monthlyGrossSalary),
      annualGrossSalary: round2(monthlyGrossSalary * 12),
      estimatedMonthlyNetSalary: round2(
        monthlyGrossSalary * (1 - settings.employeeContributionRate / 100)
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
  const sourceRows = Array.isArray(input.lines) ? input.lines : [input];
  const months = input.repeatYear ? Array.from({ length: 12 }, (_, i) => i + 1) : [month];
  const rows = months.flatMap((targetMonth) =>
    sourceRows.map((line) => ({
      year,
      month: targetMonth,
      category,
      account: String(line.account || '').trim(),
      account_label: String(line.accountLabel || '').trim(),
      amount: Number(line.amount) || 0,
    }))
  );
  const { error } = await supabase.from('budget_expense_lines').insert(rows);
  if (error) throw error;
  return { inserted: rows.length };
}

async function deleteExpenseLine(id) {
  const supabase = requireSupabase();
  const { error } = await supabase.from('budget_expense_lines').delete().eq('id', id);
  if (error) throw error;
}

function normalizePersonName(value) {
  return normalizeBusinessLabel(value);
}

async function importMonthlySalaries(rows) {
  const supabase = requireSupabase();
  const { data: resources, error } = await supabase.from('resources').select('id,nom,prenom');
  if (error) throw error;

  const index = new Map();
  (resources || []).forEach((resource) => {
    const keys = [
      normalizePersonName(`${resource.prenom} ${resource.nom}`),
      normalizePersonName(`${resource.nom} ${resource.prenom}`),
    ];
    keys.forEach((key) => {
      if (!index.has(key)) index.set(key, []);
      index.get(key).push(resource.id);
    });
  });

  let updated = 0;
  const unmatched = [];
  const ambiguous = [];
  for (const row of rows || []) {
    const collaborator = String(row.collaborator || '').trim();
    const salary = Number(row.salary);
    if (!collaborator || !Number.isFinite(salary) || salary < 0) {
      unmatched.push(collaborator || '(ligne vide)');
      continue;
    }
    const matches = index.get(normalizePersonName(collaborator)) || [];
    if (matches.length !== 1) {
      (matches.length > 1 ? ambiguous : unmatched).push(collaborator);
      continue;
    }
    // Mise à jour volontairement limitée à cette unique colonne locale.
    const { error: updateError } = await supabase
      .from('resources')
      .update({ gross_monthly_salary: salary })
      .eq('id', matches[0]);
    if (updateError) throw updateError;
    updated += 1;
  }
  return { updated, unmatched, ambiguous };
}

module.exports = {
  CATEGORIES,
  DEFAULT_SETTINGS,
  normalizeBusinessLabel,
  isEligiblePayrollResource,
  monthHasStarted,
  calculateBudgetRevenue,
  getBudgetSettings,
  saveBudgetSettings,
  getAnnualBudget,
  addExpenseLines,
  deleteExpenseLine,
  importMonthlySalaries,
};
