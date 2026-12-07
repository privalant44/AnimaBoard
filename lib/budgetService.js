const { getSupabase } = require('./supabaseClient');
const { getResourcesLocalPayload } = require('./dictionarySync');

const PRODUCTION_DAY_BASIS = 214;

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

function resourceBusinessType(resource) {
  return normalizeBusinessLabel(resource?.typeLabel || resource?.type);
}

function resourceBusinessStatus(resource) {
  return normalizeBusinessLabel(resource?.stateLabel || resource?.statut);
}

// Types internes du dictionnaire resources.type_of, hors « Consultant.e Externe »
// et hors « Tests Divers - pas de suivi / à suppr ? ». « Directrice » seule n’y
// figure pas ; la DAF est « Directrice administrative et financiére ».
const INTERNAL_STRUCTURE_TYPES = new Set([
  'directeur',
  'directrice',
  'directeur commercial',
  'directrice administrative et financiere',
  'charge e de recrutement',
  'responsable rh',
  'structure',
]);

function isNonInternalResourceType(type) {
  if (!type) return true;
  return /\bexterne\b/.test(type) || type.includes('sous traitant');
}

function isInternalStructureType(type) {
  if (isNonInternalResourceType(type)) return false;
  if (/^consultant(?:e| e)? interne(?: faj)?$/.test(type)) return true;
  return INTERNAL_STRUCTURE_TYPES.has(type);
}

function isDirectorStructureType(type) {
  return (
    type === 'directeur' ||
    type === 'directrice' ||
    type === 'directeur commercial' ||
    type === 'directrice administrative et financiere'
  );
}

// Interne, et (statut Staff ou type directeur). Le statut Sortie ne retire pas
// la personne : elle peut compter sur une année où elle était encore là.
function isEligibleStructureResource(resource) {
  if (!resource) return false;
  const type = resourceBusinessType(resource);
  if (!isInternalStructureType(type)) return false;
  return resourceBusinessStatus(resource) === 'staff' || isDirectorStructureType(type);
}

function structurePercentsMap(percents) {
  if (!percents) return new Map();
  if (percents instanceof Map) return percents;
  const map = new Map();
  (percents || []).forEach((item) => {
    const id = Number(item.resourceId ?? item.resource_id ?? item.id);
    if (!Number.isInteger(id)) return;
    map.set(id, Number(item.percent));
  });
  return map;
}

// Brut × pourcentage saisi. Une ressource absente de la liste, à 0 %, ou hors
// filtre (pas interne, ou ni Staff ni directeur) ne contribue pas, même si un
// pourcentage historique est encore en base.
function structureSalaryAmount(resource, percent, gross) {
  if (!isEligibleStructureResource(resource)) return 0;
  const rate = Number(percent);
  if (!Number.isFinite(rate) || rate <= 0) return 0;
  return (Number(gross) || 0) * (Math.min(rate, 100) / 100);
}

function grossAtMonthEnd(resource, ratesByResource, year, month) {
  const datedRates = ratesByResource?.get?.(Number(resource.id));
  if (datedRates) return salaryAtDate(datedRates, monthEndIso(year, month));
  return Number(resource.grossMonthlySalary) || 0;
}

// Le barème daté sert dès qu’il est en vigueur. S’il n’y en a qu’un et qu’il
// reprend le brut affiché, sa date est celle de l’import du salaire courant,
// pas un début de contrat : ce brut compte alors pour les mois précédents.
// Un barème différent du brut affiché (embauche ou augmentation en cours
// d’année) reste à 0 avant sa date d’effet.
function structureGrossAtMonthEnd(resource, ratesByResource, year, month) {
  const datedRates = ratesByResource?.get?.(Number(resource.id));
  const rates = Array.isArray(datedRates) ? datedRates : [];
  const dated = rates.length ? salaryAtDate(rates, monthEndIso(year, month)) : 0;
  if (dated > 0) return dated;
  const displayed = Number(resource.grossMonthlySalary) || 0;
  if (rates.length !== 1) return displayed;
  const only = Number(rates[0].grossMonthlySalary) || 0;
  if (only > 0 && displayed > 0 && round2(only) === round2(displayed)) return displayed;
  return 0;
}

function structureSalaryForMonth(resources, ratesByResource, year, month, percents) {
  const selected = structurePercentsMap(percents);
  return round2(
    (resources || []).reduce((sum, resource) => {
      const id = Number(resource.id);
      if (!selected.has(id)) return sum;
      return sum + structureSalaryAmount(
        resource,
        selected.get(id),
        structureGrossAtMonthEnd(resource, ratesByResource, year, month)
      );
    }, 0)
  );
}

// Consultants internes et directeurs. Les externes et le staff de structure
// (RH, recrutement) ne portent pas ce potentiel.
function isProductionCapacityResource(resource) {
  if (!resource) return false;
  const type = resourceBusinessType(resource);
  if (!type || isNonInternalResourceType(type)) return false;
  if (/^consultant(?:e| e)? interne(?: faj)?$/.test(type)) return true;
  return isDirectorStructureType(type);
}

function productionBillableDays(percent) {
  const rate = Number(percent);
  if (!Number.isFinite(rate) || rate <= 0) return 0;
  return round2(PRODUCTION_DAY_BASIS * (Math.min(rate, 100) / 100));
}

function emptyProductionPotential() {
  return {
    amount: null,
    consultants: 0,
    billableDays: 0,
    dayBasis: PRODUCTION_DAY_BASIS,
  };
}

function productionLineAmount(percent, targetTjm) {
  const days = productionBillableDays(percent);
  const tjm = Number(targetTjm);
  const hasTjm = targetTjm != null && targetTjm !== '' && Number.isFinite(tjm) && tjm >= 0;
  return { days, amount: hasTjm ? round2(days * tjm) : null };
}

function productionPotentialFromRows(rows) {
  let billableDays = 0;
  let amount = 0;
  let valued = false;
  let consultants = 0;
  (rows || []).forEach((row) => {
    const line = productionLineAmount(row.percent, row.targetTjm);
    billableDays += line.days;
    if (line.days > 0) consultants += 1;
    if (line.amount != null && line.days > 0) {
      amount += line.amount;
      valued = true;
    }
  });
  return {
    amount: valued ? round2(amount) : null,
    consultants,
    billableDays: round2(billableDays),
    dayBasis: PRODUCTION_DAY_BASIS,
  };
}

function structureCostComposition(resources, externalAmount, percents) {
  const selected = structurePercentsMap(percents);
  const salaries = round2(
    (resources || []).reduce((sum, resource) => {
      const id = Number(resource.id);
      if (!selected.has(id)) return sum;
      return sum + structureSalaryAmount(
        resource,
        selected.get(id),
        Number(resource.grossMonthlySalary) || 0
      );
    }, 0)
  );
  const external = round2(Number(externalAmount) || 0);
  return { salaries, external, total: round2(salaries + external) };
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

function budgetSettingsPayload(input, storedSettings) {
  const payload = { ...(input || {}) };
  // Un enregistrement partiel (taux de REX) ne porte pas la case.
  // On conserve la valeur déjà stockée pour ne pas la réécrire à true.
  if (typeof payload.showEmbeddedRevenue !== 'boolean') {
    payload.showEmbeddedRevenue = storedSettings
      ? storedSettings.showEmbeddedRevenue
      : DEFAULT_SETTINGS.showEmbeddedRevenue;
  }
  return payload;
}

function settingsToRow(year, input) {
  const row = {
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
    updated_at: new Date().toISOString(),
  };
  if (typeof input.showEmbeddedRevenue === 'boolean') {
    row.show_embedded_revenue = input.showEmbeddedRevenue;
  }
  return row;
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
  const stored =
    typeof (input || {}).showEmbeddedRevenue === 'boolean' ? null : await getBudgetSettings(year);
  const row = settingsToRow(year, budgetSettingsPayload(input, stored));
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

function yearOverYearPercent(current, previous) {
  const value = Number(current);
  const base = Number(previous);
  if (!Number.isFinite(value) || !Number.isFinite(base) || base === 0) return null;
  return Math.round((((value - base) / Math.abs(base)) * 100) * 10) / 10;
}

function isClosedComparisonMonth(year, month, now = new Date()) {
  const currentYear = now.getFullYear();
  // Le mois en cours reste ouvert : en juillet, juin est passé et juillet est restant.
  return year < currentYear || (year === currentYear && month <= now.getMonth());
}

function ledgerCode(value) {
  const stripped = String(value || '').replace(/\s/g, '').replace(/^0+/, '');
  return stripped || '0';
}

function accountsMatch(budgetCode, ledger) {
  return budgetCode === ledger || budgetCode.startsWith(ledger) || ledger.startsWith(budgetCode);
}

function sharedPrefixLength(left, right) {
  const size = Math.min(left.length, right.length);
  let index = 0;
  while (index < size && left[index] === right[index]) index += 1;
  return index;
}

function bestAccountKey(ledger, candidates) {
  let best = null;
  (candidates || []).forEach((candidate) => {
    if (!accountsMatch(candidate.code, ledger)) return;
    const shared = sharedPrefixLength(candidate.code, ledger);
    if (shared < 3) return;
    const exact = candidate.code === ledger ? 1 : 0;
    const gap = Math.abs(candidate.code.length - ledger.length);
    if (
      !best ||
      exact > best.exact ||
      (exact === best.exact && shared > best.shared) ||
      (exact === best.exact && shared === best.shared && gap < best.gap)
    ) {
      best = { key: candidate.key, exact, shared, gap };
    }
  });
  return best ? best.key : null;
}

function budgetAccountCandidates(lines) {
  const external = [];
  const taxes = TAX_ACCOUNT_CODES.map((code) => ({
    code: ledgerCode(code),
    key: `tax-${code}`,
  }));
  const salaries = [];
  const seen = new Set(taxes.map((item) => item.key));
  const push = (list, key, code) => {
    if (!code || code === '0' || seen.has(key)) return;
    seen.add(key);
    list.push({ code, key });
  };
  (lines || []).forEach((line) => {
    const raw = String(line.account || '').replace(/\s/g, '');
    const code = ledgerCode(raw);
    if (line.category === 'salaries' && raw !== '641100' && raw !== '641300') {
      push(salaries, `salary-${raw}`, code);
    } else if (line.category === 'taxes') {
      push(taxes, `tax-${raw}`, code);
    } else if (line.category === 'external_purchases') {
      push(external, `external-${raw}`, code);
    }
  });
  return { external, taxes, salaries };
}

function addActualCharge(groups, accounts, group, key, amount) {
  groups[group] = round2(groups[group] + amount);
  accounts[key] = round2((accounts[key] || 0) + amount);
}

function actualMonthReference(row, candidates) {
  const byAccount = row.by_account && typeof row.by_account === 'object' ? row.by_account : {};
  const groups = { external: 0, salaries: 0, social: 0, taxes: 0 };
  const accounts = {};
  Object.keys(byAccount).forEach((raw) => {
    const code = ledgerCode(raw);
    const amount = round2(Number(byAccount[raw]?.charges) || 0);
    if (!Number.isFinite(amount) || amount === 0 || !code.startsWith('6')) return;
    if (code.startsWith('6413')) {
      addActualCharge(groups, accounts, 'salaries', '641300', amount);
    } else if (code.startsWith('6411') || code === '641') {
      addActualCharge(groups, accounts, 'salaries', '641100', amount);
    } else if (code.startsWith('641')) {
      const key = bestAccountKey(code, candidates.salaries) || `salary-${code}`;
      addActualCharge(groups, accounts, 'salaries', key, amount);
    } else if (code.startsWith('647')) {
      addActualCharge(groups, accounts, 'social', '647000', amount);
    } else if (code.startsWith('645') || code.startsWith('649')) {
      addActualCharge(groups, accounts, 'social', '645100', amount);
    } else if (code.startsWith('63')) {
      const key = bestAccountKey(code, candidates.taxes) || `tax-${code}`;
      addActualCharge(groups, accounts, 'taxes', key, amount);
    } else {
      const key = bestAccountKey(code, candidates.external) || `external-${code}`;
      addActualCharge(groups, accounts, 'external', key, amount);
    }
  });
  const produits = round2(Number(row.produits) || 0);
  const charges = round2(Number(row.charges) || 0);
  const embeddedRevenue = round2(
    (Number(row.ca_anima_neo) || 0) + (Number(row.ca_sous_traitance) || 0)
  );
  const resultat = round2(
    row.resultat == null || row.resultat === '' ? produits - charges : Number(row.resultat)
  );
  return {
    source: 'actual',
    caBudget: produits,
    embeddedRevenue,
    totalExpenses: charges,
    resultat,
    groups,
    accounts,
  };
}

function buildPriorYearComparison(priorBudget, incomeRows, now = new Date(), extraLines = []) {
  const byMonth = new Map();
  (incomeRows || []).forEach((row) => {
    const month = Number(String(row.month || '').slice(5, 7)) || Number(row.month);
    if (month >= 1 && month <= 12) byMonth.set(month, row);
  });
  const candidates = budgetAccountCandidates([...(priorBudget?.lines || []), ...extraLines]);
  const year = Number(priorBudget?.year);
  return {
    months: Array.from({ length: 12 }, (_, index) => {
      const month = index + 1;
      const statement = byMonth.get(month);
      if (isClosedComparisonMonth(year, month, now) && statement) {
        return { month, ...actualMonthReference(statement, candidates) };
      }
      return { month, source: 'forecast' };
    }),
  };
}

function isPayrollLedgerCode(code) {
  return (
    code.startsWith('641') ||
    code.startsWith('645') ||
    code.startsWith('647') ||
    code.startsWith('649')
  );
}

function isSalaryStructureAccount(account, accountLabel) {
  const code = String(account || '').replace(/\s/g, '');
  if (
    SALARY_ACCOUNT_CODE_SET.has(code) ||
    SOCIAL_CHARGE_ACCOUNT_CODE_SET.has(code) ||
    isPayrollLedgerCode(code)
  ) {
    return true;
  }
  return isCalculatedPayrollExpense(account, accountLabel);
}

function lineAccountLabel(line) {
  return line?.accountLabel || line?.account_label || '';
}

function lineMatchesEligibleAccount(line, eligibleAccounts) {
  if (!line) return false;
  if (line.category === 'salaries' || line.category === 'social_charges') return false;
  if (isSalaryStructureAccount(line.account, lineAccountLabel(line))) return false;
  const code = ledgerCode(line.account);
  if (!code || code === '0') return false;
  return (eligibleAccounts || []).some((item) => ledgerCode(item.account) === code);
}

function sumEligibleBudgetLines(lines, eligibleAccounts) {
  return round2(
    (lines || []).reduce((sum, line) => {
      if (!lineMatchesEligibleAccount(line, eligibleAccounts)) return sum;
      return sum + (Number(line.amount) || 0);
    }, 0)
  );
}

async function getIncomeStatementMonths(year) {
  const supabase = requireSupabase();
  const { data, error } = await supabase
    .from('pennylane_income_statement_monthly')
    .select('month,produits,charges,resultat,ca_anima_neo,ca_sous_traitance,by_account')
    .eq('year', year);
  if (error) throw error;
  return data || [];
}

async function getMonthlyHeadcounts(year, liveCount, now = new Date(), options = {}) {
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
  if (missingStarted.length && !options.skipCapture) {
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
    // Toutes les prestations prévisionnelles de l’année, quel que soit le scénario P1, P2…
    const data = await dashboardService.getHomeMonthlyRecap(year, 'all-planned');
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

function buildMonthCharges(grossSalary, headcount, month, manual, settings) {
  const vacationBonus = month === 6 ? grossSalary * (settings.vacationBonusRate / 100) : 0;
  const generated = {
    external_purchases: settings.employerMealTicketAmount * headcount * 20,
    taxes: 0,
    salaries: grossSalary + vacationBonus,
    social_charges: grossSalary * (settings.socialTaxRate / 100),
  };
  const categories = Object.keys(CATEGORIES).reduce((acc, category) => {
    acc[category] = round2((generated[category] || 0) + (Number(manual[category]) || 0));
    return acc;
  }, {});
  const totalExpenses = round2(Object.values(categories).reduce((sum, value) => sum + value, 0));
  return {
    grossSalary: round2(grossSalary),
    categories,
    generated: Object.fromEntries(
      Object.entries(generated).map(([key, value]) => [key, round2(value)])
    ),
    totalExpenses,
    caBudget: calculateBudgetRevenue(totalExpenses, settings.rexRate),
  };
}

function normalizeSimulationName(value) {
  const name = String(value || '').trim().replace(/\s+/g, ' ');
  if (!name) {
    const error = new Error('Le nom de la simulation est obligatoire');
    error.status = 400;
    throw error;
  }
  if (name.length > 80) {
    const error = new Error('Le nom de la simulation est limité à 80 caractères');
    error.status = 400;
    throw error;
  }
  return name;
}

function normalizeSimulationHire(input) {
  const source = input || {};
  const startMonth = Number(source.startMonth);
  if (!Number.isInteger(startMonth) || startMonth < 1 || startMonth > 12) {
    const error = new Error('Mois d’arrivée invalide');
    error.status = 400;
    throw error;
  }
  const salary = Number(
    String(source.grossMonthlySalary ?? '').replace(/\s/g, '').replace(',', '.')
  );
  if (!Number.isFinite(salary) || salary <= 0) {
    const error = new Error('Le salaire brut mensuel doit être supérieur à zéro');
    error.status = 400;
    throw error;
  }
  const rawHeadcount =
    source.headcount == null || source.headcount === '' ? 1 : Number(source.headcount);
  if (!Number.isInteger(rawHeadcount) || rawHeadcount < 1 || rawHeadcount > 100) {
    const error = new Error('Le nombre de consultants doit être compris entre 1 et 100');
    error.status = 400;
    throw error;
  }
  const label = String(source.label || '').trim().replace(/\s+/g, ' ');
  if (label.length > 80) {
    const error = new Error('Le libellé est limité à 80 caractères');
    error.status = 400;
    throw error;
  }
  return {
    label: label || 'Consultant facturable',
    startMonth,
    grossMonthlySalary: round2(salary),
    headcount: rawHeadcount,
  };
}

function monthlySimulationImpact(hires) {
  const extraGross = Array.from({ length: 12 }, () => 0);
  const extraHeadcount = Array.from({ length: 12 }, () => 0);
  (hires || []).forEach((hire) => {
    const startMonth = Number(hire.startMonth);
    const salary = Number(hire.grossMonthlySalary);
    const headcount = Number(hire.headcount) || 0;
    if (!Number.isInteger(startMonth) || startMonth < 1 || startMonth > 12) return;
    if (!Number.isFinite(salary) || salary < 0 || headcount <= 0) return;
    for (let month = startMonth; month <= 12; month += 1) {
      extraGross[month - 1] += salary * headcount;
      extraHeadcount[month - 1] += headcount;
    }
  });
  return {
    extraGross: extraGross.map((value) => round2(value)),
    extraHeadcount,
  };
}

async function getAnnualBudget(year, now = new Date(), options = {}) {
  const supabase = requireSupabase();
  const [
    settings,
    payload,
    linesResult,
    embeddedRevenue,
    structureAccounts,
    structureResources,
    productionPotential,
  ] =
    await Promise.all([
      getBudgetSettings(year),
      getResourcesLocalPayload(),
      supabase
        .from('budget_expense_lines')
        .select('id,month,category,account,account_label,amount')
        .eq('year', year)
        .order('month')
        .order('id'),
      getEmbeddedRevenue(year),
      getStructureAccounts(year),
      getStructureResourcePercents(year),
      getProductionPotential(year),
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
  const simulationState = await getBudgetSimulations(year);
  const requestedSimulationId = Number(options.simulationId);
  const activeSimulation =
    simulationState.simulations.find((item) => item.id === requestedSimulationId) || null;
  const impact = monthlySimulationImpact(activeSimulation?.hires);
  const referenceMonth = year === now.getFullYear() ? now.getMonth() : 11;
  const headcounts = await getMonthlyHeadcounts(year, eligible.length, now, {
    skipCapture: Boolean(options.skipHeadcountCapture),
  });
  const manualLines = (linesResult.data || []).map((line) => ({
    ...line,
    category: categoryForExpenseAccount(line.account, line.category),
  }));

  const months = Array.from({ length: 12 }, (_, index) => {
    const month = index + 1;
    const manual = Object.keys(CATEGORIES).reduce((acc, category) => {
      acc[category] = manualLines
        .filter((line) => Number(line.month) === month && line.category === category)
        .reduce((sum, line) => sum + Number(line.amount || 0), 0);
      return acc;
    }, {});
    const baseline = buildMonthCharges(
      monthlyGrossSalaries[index],
      headcounts[index].count,
      month,
      manual,
      settings
    );
    const simulatedHeadcount = activeSimulation ? impact.extraHeadcount[index] : 0;
    const simulatedGrossSalary = activeSimulation ? impact.extraGross[index] : 0;
    const figures = activeSimulation
      ? buildMonthCharges(
          round2(monthlyGrossSalaries[index] + simulatedGrossSalary),
          headcounts[index].count + simulatedHeadcount,
          month,
          manual,
          settings
        )
      : baseline;
    return {
      month,
      ...figures,
      embeddedRevenue: round2(embeddedRevenue[index] || 0),
      headcount: {
        count: headcounts[index].count + simulatedHeadcount,
        frozen: headcounts[index].frozen,
        capturedAt: headcounts[index].capturedAt,
        simulated: simulatedHeadcount,
      },
      simulatedGrossSalary,
      baselineTotalExpenses: baseline.totalExpenses,
      baselineCaBudget: baseline.caBudget,
    };
  });
  const structurePercents = new Map(
    structureResources.map((item) => [item.resourceId, item.percent])
  );
  const structureSalaryMonths = Array.from({ length: 12 }, (_, index) =>
    structureSalaryForMonth(
      payload.resources,
      salaryRates,
      year,
      index + 1,
      structurePercents
    )
  );
  const structureExternalMonths = Array.from({ length: 12 }, (_, index) =>
    sumEligibleBudgetLines(
      manualLines.filter((line) => Number(line.month) === index + 1),
      structureAccounts
    )
  );
  const structureMonths = structureSalaryMonths.map((salaries, index) => ({
    month: index + 1,
    salaries,
    external: structureExternalMonths[index],
    total: round2(salaries + structureExternalMonths[index]),
  }));
  const annualGrossSalary = round2(months.reduce((sum, month) => sum + month.grossSalary, 0));
  const referenceGrossSalary = months[referenceMonth]?.grossSalary || 0;
  const simulatedAnnualGrossSalary = round2(
    months.reduce((sum, month) => sum + month.simulatedGrossSalary, 0)
  );
  let priorYear = null;
  let priorStructureMonths = null;
  if (!options.skipPriorYear && year > 2000) {
    try {
      const previous = await getAnnualBudget(year - 1, now, {
        skipPriorYear: true,
        skipHeadcountCapture: true,
      });
      let incomeRows = [];
      let comparison = null;
      try {
        incomeRows = await getIncomeStatementMonths(year - 1);
        comparison = buildPriorYearComparison(previous, incomeRows, now, manualLines);
      } catch (comparisonError) {
        console.warn(
          '[budget] compte de résultat n-1 indisponible:',
          comparisonError.message || comparisonError
        );
        comparison = buildPriorYearComparison(previous, [], now, manualLines);
        incomeRows = [];
      }
      // Même série que la carte Frais de structure de l’année n-1.
      // Les autres écarts mêlent résultat clos et prévisionnel ; ce libellé
      // reprend le montant affiché quand on ouvre cette année.
      priorStructureMonths = previous.structureCosts?.months || null;
      priorYear = {
        year: previous.year,
        settings: previous.settings,
        months: previous.months,
        lines: previous.lines,
        payroll: previous.payroll,
        comparison,
      };
    } catch (error) {
      console.warn('[budget] comparaison n-1 indisponible:', error.message || error);
    }
  }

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
    simulationsAvailable: simulationState.available,
    simulations: simulationState.simulations,
    activeSimulationId: activeSimulation ? activeSimulation.id : null,
    priorYear,
    structureCosts: {
      months: structureMonths,
      priorMonths: priorStructureMonths,
      accounts: structureAccounts,
    },
    productionPotential,
    payroll: {
      eligibleResourceCount: eligible.length,
      monthlyGrossSalary: round2(referenceGrossSalary),
      annualGrossSalary,
      estimatedMonthlyNetSalary: round2(
        referenceGrossSalary * (1 - settings.employeeContributionRate / 100)
      ),
      simulatedConsultantCount: activeSimulation
        ? activeSimulation.hires.reduce((sum, hire) => sum + hire.headcount, 0)
        : 0,
      simulatedAnnualGrossSalary,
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

function isMissingRelation(error) {
  if (!error) return false;
  const code = String(error.code || '');
  const message = String(error.message || '');
  return (
    code === 'PGRST205' ||
    code === '42P01' ||
    (/does not exist|schema cache/i.test(message) && /budget_simulation/i.test(message))
  );
}

function rethrowMissingSimulations(error) {
  if (!isMissingRelation(error)) throw error;
  const missing = new Error(
    'Les simulations de budget ne sont pas encore disponibles. Appliquez la migration budget_simulations.'
  );
  missing.status = 503;
  throw missing;
}

function mapSimulation(row) {
  const hires = (row.budget_simulation_hires || [])
    .map((hire) => ({
      id: Number(hire.id),
      label: hire.label,
      startMonth: Number(hire.start_month),
      grossMonthlySalary: Number(hire.gross_monthly_salary),
      headcount: Number(hire.headcount),
    }))
    .sort((left, right) => left.startMonth - right.startMonth || left.id - right.id);
  return {
    id: Number(row.id),
    name: row.name,
    hires,
  };
}

async function getBudgetSimulations(year) {
  const supabase = requireSupabase();
  const { data, error } = await supabase
    .from('budget_simulations')
    .select('id,name,budget_simulation_hires(id,label,start_month,gross_monthly_salary,headcount)')
    .eq('year', year)
    .order('name');
  if (error) {
    if (isMissingRelation(error)) return { available: false, simulations: [] };
    throw error;
  }
  return {
    available: true,
    simulations: (data || []).map(mapSimulation),
  };
}

async function assertSimulationInYear(supabase, id, year) {
  const { data, error } = await supabase
    .from('budget_simulations')
    .select('id')
    .eq('id', id)
    .eq('year', year)
    .maybeSingle();
  if (error) rethrowMissingSimulations(error);
  if (!data) {
    const missing = new Error('Simulation introuvable');
    missing.status = 404;
    throw missing;
  }
}

async function createBudgetSimulation(year, input) {
  const supabase = requireSupabase();
  const name = normalizeSimulationName(input?.name);
  const { data, error } = await supabase
    .from('budget_simulations')
    .insert({ year, name })
    .select('id,name')
    .single();
  if (error) {
    if (error.code === '23505') {
      const conflict = new Error('Une simulation porte déjà ce nom pour cette année');
      conflict.status = 409;
      throw conflict;
    }
    rethrowMissingSimulations(error);
  }
  return { id: Number(data.id), name: data.name, hires: [] };
}

async function deleteBudgetSimulation(id, year) {
  const supabase = requireSupabase();
  const { data, error } = await supabase
    .from('budget_simulations')
    .delete()
    .eq('id', id)
    .eq('year', year)
    .select('id');
  if (error) rethrowMissingSimulations(error);
  if (!data || !data.length) {
    const missing = new Error('Simulation introuvable');
    missing.status = 404;
    throw missing;
  }
}

async function addSimulationHire(simulationId, year, input) {
  const supabase = requireSupabase();
  await assertSimulationInYear(supabase, simulationId, year);
  const hire = normalizeSimulationHire(input);
  const { data, error } = await supabase
    .from('budget_simulation_hires')
    .insert({
      simulation_id: simulationId,
      label: hire.label,
      start_month: hire.startMonth,
      gross_monthly_salary: hire.grossMonthlySalary,
      headcount: hire.headcount,
    })
    .select('id,label,start_month,gross_monthly_salary,headcount')
    .single();
  if (error) rethrowMissingSimulations(error);
  return {
    id: Number(data.id),
    label: data.label,
    startMonth: Number(data.start_month),
    grossMonthlySalary: Number(data.gross_monthly_salary),
    headcount: Number(data.headcount),
  };
}

async function deleteSimulationHire(hireId, year) {
  const supabase = requireSupabase();
  const { data: hire, error } = await supabase
    .from('budget_simulation_hires')
    .select('id,simulation_id')
    .eq('id', hireId)
    .maybeSingle();
  if (error) rethrowMissingSimulations(error);
  if (!hire) {
    const missing = new Error('Embauche introuvable');
    missing.status = 404;
    throw missing;
  }
  await assertSimulationInYear(supabase, hire.simulation_id, year);
  const { error: deleteError } = await supabase
    .from('budget_simulation_hires')
    .delete()
    .eq('id', hireId);
  if (deleteError) throw deleteError;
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

function mapStructureAccount(row) {
  return {
    id: Number(row.id),
    account: row.account,
    accountLabel: row.account_label || row.accountLabel || '',
    postLabel: row.post_label || row.postLabel || '',
  };
}

function resourceStructureName(resource) {
  const first = String(resource?.prenom || resource?.firstName || '').trim();
  const last = String(resource?.nom || resource?.lastName || '').trim();
  const name = `${first} ${last}`.trim();
  return name || `Ressource ${resource?.id}`;
}

function isMissingStructureSchema(error) {
  if (!error) return false;
  const code = String(error.code || '');
  const message = String(error.message || '');
  if (!/budget_structure_(accounts|resources)/i.test(message)) return false;
  return (
    code === 'PGRST205' ||
    code === 'PGRST204' ||
    code === '42P01' ||
    code === '42703' ||
    /does not exist|schema cache|n’existe pas|n'existe pas|column/i.test(message)
  );
}

function missingStructureSchemaError() {
  const missing = new Error(
    'Les frais de structure ne sont pas encore disponibles. Appliquez la migration budget_structure_costs_by_year.'
  );
  missing.status = 503;
  return missing;
}

function rethrowStructureError(error) {
  if (isMissingStructureSchema(error)) throw missingStructureSchemaError();
  if (error?.code === '23503') {
    const missing = new Error('Une ressource sélectionnée est introuvable');
    missing.status = 400;
    throw missing;
  }
  throw error;
}

function normalizeStructureAccount(input) {
  const source = input || {};
  const account = String(source.account || '').replace(/\s/g, '');
  const accountLabel = String(source.accountLabel || source.account_label || '')
    .trim()
    .replace(/\s+/g, ' ');
  const postLabel = String(source.postLabel || source.post_label || '')
    .trim()
    .replace(/\s+/g, ' ');
  if (!account) {
    const error = new Error('Le compte est obligatoire');
    error.status = 400;
    throw error;
  }
  if (account.length > 32) {
    const error = new Error('Le numéro de compte est trop long');
    error.status = 400;
    throw error;
  }
  if (!accountLabel) {
    const error = new Error('Le libellé du compte est obligatoire');
    error.status = 400;
    throw error;
  }
  if (accountLabel.length > 200 || postLabel.length > 120) {
    const error = new Error('Le libellé est trop long');
    error.status = 400;
    throw error;
  }
  if (isSalaryStructureAccount(account, accountLabel)) {
    const error = new Error(
      'Les comptes de salaires et de charges sociales ne sont pas des frais de structure'
    );
    error.status = 400;
    throw error;
  }
  return { account, accountLabel, postLabel };
}

function buildStructureAccountChoices(lines, savedAccounts) {
  const choices = new Map();
  const remember = (account, accountLabel, postLabel, selected) => {
    let normalized;
    try {
      normalized = normalizeStructureAccount({
        account,
        accountLabel: accountLabel || account,
        postLabel,
      });
    } catch (error) {
      if (error.status === 400) return;
      throw error;
    }
    const current = choices.get(normalized.account);
    if (!current) {
      choices.set(normalized.account, { ...normalized, selected: Boolean(selected) });
      return;
    }
    if (selected) current.selected = true;
    if (!current.postLabel && normalized.postLabel) current.postLabel = normalized.postLabel;
    if (
      current.accountLabel === current.account &&
      normalized.accountLabel &&
      normalized.accountLabel !== normalized.account
    ) {
      current.accountLabel = normalized.accountLabel;
    }
  };
  (lines || []).forEach((line) => {
    if (line.category === 'salaries' || line.category === 'social_charges') return;
    remember(line.account, line.accountLabel || line.account_label, '', false);
  });
  (savedAccounts || []).forEach((item) => {
    remember(
      item.account,
      item.accountLabel || item.account_label,
      item.postLabel || item.post_label,
      true
    );
  });
  return Array.from(choices.values()).sort((left, right) =>
    left.account.localeCompare(right.account, 'fr')
  );
}

function structureResourcesForSave(submitted, existing, resourcesById) {
  const eligibleSubmitted = [];
  (submitted || []).forEach((item) => {
    const resource = resourcesById.get(item.resourceId);
    if (!resource) {
      const missing = new Error('Une ressource sélectionnée est introuvable');
      missing.status = 400;
      throw missing;
    }
    if (!isEligibleStructureResource(resource)) {
      const rejected = new Error(
        'Seules les ressources internes au statut Staff ou de type directeur peuvent être des frais de structure'
      );
      rejected.status = 400;
      throw rejected;
    }
    eligibleSubmitted.push(item);
  });
  const keptIds = new Set(eligibleSubmitted.map((item) => item.resourceId));
  const preserved = (existing || []).filter((item) => {
    if (keptIds.has(item.resourceId)) return false;
    const resource = resourcesById.get(item.resourceId);
    if (!resource) return true;
    return !isEligibleStructureResource(resource);
  });
  return [...eligibleSubmitted, ...preserved];
}

function normalizeStructureResources(input) {
  const seen = new Set();
  return (input || []).map((item) => {
    const resourceId = Number(item?.resourceId ?? item?.resource_id ?? item?.id);
    if (!Number.isInteger(resourceId) || resourceId <= 0) {
      const error = new Error('Ressource invalide');
      error.status = 400;
      throw error;
    }
    if (seen.has(resourceId)) {
      const error = new Error('Une ressource est indiquée deux fois');
      error.status = 400;
      throw error;
    }
    seen.add(resourceId);
    const percent = Number(String(item?.percent ?? '').replace(/\s/g, '').replace(',', '.'));
    if (!Number.isFinite(percent) || percent < 0 || percent > 100) {
      const error = new Error('Le pourcentage doit être compris entre 0 et 100');
      error.status = 400;
      throw error;
    }
    return { resourceId, percent: Math.round(percent * 100) / 100 };
  });
}

function normalizeStructureAccountList(input) {
  const seen = new Set();
  return (input || []).map((item) => {
    const row = normalizeStructureAccount(item);
    if (seen.has(row.account)) {
      const error = new Error('Un compte est indiqué deux fois');
      error.status = 400;
      throw error;
    }
    seen.add(row.account);
    return row;
  });
}

async function listStructureAccounts(year) {
  const supabase = requireSupabase();
  const { data, error } = await supabase
    .from('budget_structure_accounts')
    .select('id,account,account_label,post_label')
    .eq('year', year)
    .order('account');
  if (error) rethrowStructureError(error);
  return (data || []).map(mapStructureAccount);
}

async function listStructureResources(year) {
  const supabase = requireSupabase();
  const { data, error } = await supabase
    .from('budget_structure_resources')
    .select('resource_id,percent')
    .eq('year', year);
  if (error) rethrowStructureError(error);
  return (data || []).map((row) => ({
    resourceId: Number(row.resource_id),
    percent: Number(row.percent),
  }));
}

async function getStructureAccounts(year) {
  try {
    return await listStructureAccounts(year);
  } catch (error) {
    if (error.status === 503) {
      console.warn('[budget] comptes de frais de structure indisponibles:', error.message);
      return [];
    }
    throw error;
  }
}

async function getStructureResourcePercents(year) {
  try {
    return await listStructureResources(year);
  } catch (error) {
    if (error.status === 503) {
      console.warn('[budget] ressources de frais de structure indisponibles:', error.message);
      return [];
    }
    throw error;
  }
}

async function getStructureCostEditor(year) {
  const supabase = requireSupabase();
  const [payload, linesResult, savedAccounts, savedResources] = await Promise.all([
    getResourcesLocalPayload(),
    supabase
      .from('budget_expense_lines')
      .select('category,account,account_label')
      .eq('year', year),
    listStructureAccounts(year),
    listStructureResources(year),
  ]);
  if (linesResult.error) throw linesResult.error;

  const percentById = new Map(savedResources.map((item) => [item.resourceId, item.percent]));
  const seen = new Set();
  const resources = [];
  (payload.resources || []).forEach((resource) => {
    const id = Number(resource.id);
    if (!Number.isInteger(id) || id <= 0 || seen.has(id)) return;
    if (!isEligibleStructureResource(resource)) return;
    seen.add(id);
    const selected = percentById.has(id);
    resources.push({
      id,
      name: resourceStructureName(resource),
      typeLabel: resource.typeLabel || '',
      stateLabel: resource.stateLabel || '',
      grossMonthlySalary: Number(resource.grossMonthlySalary) || 0,
      excluded: false,
      selected,
      percent: selected ? percentById.get(id) : null,
    });
  });
  resources.sort((left, right) => left.name.localeCompare(right.name, 'fr', { sensitivity: 'base' }));

  return {
    year,
    resources,
    accounts: buildStructureAccountChoices(linesResult.data, savedAccounts),
  };
}

async function saveStructureCosts(year, input) {
  const supabase = requireSupabase();
  const submitted = normalizeStructureResources(input?.resources);
  const accounts = normalizeStructureAccountList(input?.accounts);
  const [payload, existingResources] = await Promise.all([
    getResourcesLocalPayload(),
    listStructureResources(year),
  ]);
  const resourcesById = new Map();
  (payload.resources || []).forEach((resource) => {
    const id = Number(resource.id);
    if (Number.isInteger(id) && id > 0) resourcesById.set(id, resource);
  });
  const resources = structureResourcesForSave(submitted, existingResources, resourcesById);
  if (resources.length) {
    const { data, error } = await supabase
      .from('resources')
      .select('id')
      .in('id', resources.map((item) => item.resourceId));
    if (error) throw error;
    const found = new Set((data || []).map((row) => Number(row.id)));
    if (resources.some((item) => !found.has(item.resourceId))) {
      const missing = new Error('Une ressource sélectionnée est introuvable');
      missing.status = 400;
      throw missing;
    }
  }

  const { error: deleteResourcesError } = await supabase
    .from('budget_structure_resources')
    .delete()
    .eq('year', year);
  if (deleteResourcesError) rethrowStructureError(deleteResourcesError);
  if (resources.length) {
    const { error } = await supabase.from('budget_structure_resources').insert(
      resources.map((item) => ({
        year,
        resource_id: item.resourceId,
        percent: item.percent,
        updated_at: new Date().toISOString(),
      }))
    );
    if (error) rethrowStructureError(error);
  }

  const { error: deleteAccountsError } = await supabase
    .from('budget_structure_accounts')
    .delete()
    .eq('year', year);
  if (deleteAccountsError) rethrowStructureError(deleteAccountsError);
  if (accounts.length) {
    const { error } = await supabase.from('budget_structure_accounts').insert(
      accounts.map((item) => ({
        year,
        account: item.account,
        account_label: item.accountLabel,
        post_label: item.postLabel,
      }))
    );
    if (error) rethrowStructureError(error);
  }

  return getStructureCostEditor(year);
}

function isMissingProductionSchema(error) {
  if (!error) return false;
  const code = String(error.code || '');
  const message = String(error.message || '');
  if (!/budget_production_(settings|resources)/i.test(message)) return false;
  return (
    code === 'PGRST205' ||
    code === 'PGRST204' ||
    code === '42P01' ||
    code === '42703' ||
    /does not exist|schema cache|n’existe pas|n'existe pas|column/i.test(message)
  );
}

function missingProductionSchemaError() {
  const missing = new Error(
    'Le potentiel de production n’est pas encore disponible. Appliquez la migration budget_production_tjm_per_resource.'
  );
  missing.status = 503;
  throw missing;
}

function rethrowProductionError(error) {
  if (isMissingProductionSchema(error)) throw missingProductionSchemaError();
  if (error?.code === '23503') {
    const missing = new Error('Une ressource sélectionnée est introuvable');
    missing.status = 400;
    throw missing;
  }
  throw error;
}

function parseDecimalInput(value) {
  return Number(String(value ?? '').replace(/\s/g, '').replace(',', '.'));
}

function normalizeTargetTjm(value) {
  if (value == null || String(value).trim() === '') return null;
  const tjm = parseDecimalInput(value);
  if (!Number.isFinite(tjm) || tjm < 0 || tjm > 100000) {
    const error = new Error('Le TJM cible doit être compris entre 0 et 100 000');
    error.status = 400;
    throw error;
  }
  return round2(tjm);
}

function normalizeProductionResources(input) {
  const seen = new Set();
  return (input || []).flatMap((item) => {
    const rawPercent = item?.percent;
    const rawTjm = item?.targetTjm ?? item?.target_tjm;
    const percentBlank = rawPercent == null || String(rawPercent).trim() === '';
    const tjmBlank = rawTjm == null || String(rawTjm).trim() === '';
    if (percentBlank && tjmBlank) return [];
    const resourceId = Number(item?.resourceId ?? item?.resource_id ?? item?.id);
    if (!Number.isInteger(resourceId) || resourceId <= 0) {
      const error = new Error('Ressource invalide');
      error.status = 400;
      throw error;
    }
    if (seen.has(resourceId)) {
      const error = new Error('Une ressource est indiquée deux fois');
      error.status = 400;
      throw error;
    }
    seen.add(resourceId);
    const percent = percentBlank ? 0 : parseDecimalInput(rawPercent);
    if (!Number.isFinite(percent) || percent < 0 || percent > 100) {
      const error = new Error('Le pourcentage de temps facturable doit être compris entre 0 et 100');
      error.status = 400;
      throw error;
    }
    return [{
      resourceId,
      percent: Math.round(percent * 100) / 100,
      targetTjm: tjmBlank ? null : normalizeTargetTjm(rawTjm),
    }];
  });
}

async function readProductionPotentialStore(year) {
  const supabase = requireSupabase();
  const { data, error } = await supabase
    .from('budget_production_resources')
    .select('resource_id,billable_percent,target_tjm')
    .eq('year', year);
  if (error) rethrowProductionError(error);
  return (data || []).map((row) => ({
    resourceId: Number(row.resource_id),
    percent: Number(row.billable_percent),
    targetTjm: row.target_tjm == null || row.target_tjm === '' ? null : Number(row.target_tjm),
  }));
}

async function getProductionPotential(year) {
  try {
    const rows = await readProductionPotentialStore(year);
    return productionPotentialFromRows(rows);
  } catch (error) {
    if (error.status === 503) {
      console.warn('[budget] potentiel de production indisponible:', error.message);
      return emptyProductionPotential();
    }
    throw error;
  }
}

async function getProductionPotentialEditor(year) {
  const [payload, stored] = await Promise.all([
    getResourcesLocalPayload(),
    readProductionPotentialStore(year),
  ]);
  const storedById = new Map(stored.map((row) => [row.resourceId, row]));
  const seen = new Set();
  const resources = [];
  (payload.resources || []).forEach((resource) => {
    const id = Number(resource.id);
    if (!Number.isInteger(id) || id <= 0 || seen.has(id)) return;
    if (!isProductionCapacityResource(resource)) return;
    seen.add(id);
    const saved = storedById.get(id);
    resources.push({
      id,
      name: resourceStructureName(resource),
      typeLabel: resource.typeLabel || '',
      stateLabel: resource.stateLabel || '',
      percent: saved ? saved.percent : null,
      targetTjm: saved ? saved.targetTjm : null,
    });
  });
  resources.sort((left, right) => left.name.localeCompare(right.name, 'fr', { sensitivity: 'base' }));
  const summary = productionPotentialFromRows(
    resources
      .filter((resource) => resource.percent != null || resource.targetTjm != null)
      .map((resource) => ({
        percent: resource.percent,
        targetTjm: resource.targetTjm,
      }))
  );
  return {
    year,
    resources,
    ...summary,
  };
}

async function saveProductionPotential(year, input) {
  const supabase = requireSupabase();
  const submitted = normalizeProductionResources(input?.resources);
  const payload = await getResourcesLocalPayload();
  const resourcesById = new Map();
  (payload.resources || []).forEach((resource) => {
    const id = Number(resource.id);
    if (Number.isInteger(id) && id > 0) resourcesById.set(id, resource);
  });
  submitted.forEach((item) => {
    const resource = resourcesById.get(item.resourceId);
    if (!resource || !isProductionCapacityResource(resource)) {
      const rejected = new Error(
        'Seuls les consultants internes et les directeurs peuvent entrer dans le potentiel de production'
      );
      rejected.status = 400;
      throw rejected;
    }
  });
  if (submitted.length) {
    const { data, error } = await supabase
      .from('resources')
      .select('id')
      .in('id', submitted.map((item) => item.resourceId));
    if (error) throw error;
    const found = new Set((data || []).map((row) => Number(row.id)));
    if (submitted.some((item) => !found.has(item.resourceId))) {
      const missing = new Error('Une ressource sélectionnée est introuvable');
      missing.status = 400;
      throw missing;
    }
  }

  const { error: deleteError } = await supabase
    .from('budget_production_resources')
    .delete()
    .eq('year', year);
  if (deleteError) rethrowProductionError(deleteError);
  if (submitted.length) {
    const { error: insertError } = await supabase.from('budget_production_resources').insert(
      submitted.map((item) => ({
        year,
        resource_id: item.resourceId,
        billable_percent: item.percent,
        target_tjm: item.targetTjm,
        updated_at: new Date().toISOString(),
      }))
    );
    if (insertError) rethrowProductionError(insertError);
  }

  return getProductionPotentialEditor(year);
}

module.exports = {
  CATEGORIES,
  TAX_ACCOUNT_CODES,
  SALARY_ACCOUNT_CODES,
  SOCIAL_CHARGE_ACCOUNT_CODES,
  DEFAULT_SETTINGS,
  budgetSettingsPayload,
  settingsFromRow,
  settingsToRow,
  normalizeBusinessLabel,
  categoryForExpenseAccount,
  isCalculatedPayrollExpense,
  selectImportableExpenseLines,
  budgetMonthsForInput,
  isEligiblePayrollResource,
  isEligibleStructureResource,
  monthHasStarted,
  calculateBudgetRevenue,
  buildMonthCharges,
  normalizeSimulationName,
  normalizeSimulationHire,
  monthlySimulationImpact,
  yearOverYearPercent,
  isClosedComparisonMonth,
  buildPriorYearComparison,
  structureSalaryForMonth,
  structureCostComposition,
  isProductionCapacityResource,
  productionBillableDays,
  productionPotentialFromRows,
  PRODUCTION_DAY_BASIS,
  sumEligibleBudgetLines,
  buildStructureAccountChoices,
  normalizeStructureAccount,
  salaryAtDate,
  monthEndIso,
  parseIsoDate,
  getBudgetSettings,
  saveBudgetSettings,
  getAnnualBudget,
  addExpenseLines,
  deleteExpenseLine,
  importMonthlySalaries,
  createBudgetSimulation,
  deleteBudgetSimulation,
  addSimulationHire,
  deleteSimulationHire,
  getStructureCostEditor,
  saveStructureCosts,
  getProductionPotentialEditor,
  saveProductionPotential,
};
