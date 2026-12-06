import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { readSheet } from 'read-excel-file/browser';
import { apiFetch } from '../api';
import PageShell from './PageShell';
import './Budget.css';

type CategoryKey =
  | 'external_purchases'
  | 'taxes'
  | 'salaries'
  | 'social_charges';

interface BudgetData {
  year: number;
  settings: {
    showEmbeddedRevenue: boolean;
    employerContributionRate: number;
    employeeContributionRate: number;
    socialTaxRate: number;
    vacationBonusRate: number;
    employerMealTicketAmount: number;
    rexRate: number;
  };
  categories: Record<CategoryKey, string>;
  months: Array<{
    month: number;
    categories: Record<CategoryKey, number>;
    totalExpenses: number;
    caBudget: number;
    embeddedRevenue: number;
    headcount: { count: number; frozen: boolean };
    grossSalary?: number;
    generated?: Record<CategoryKey, number>;
  }>;
  lines: Array<{
    id: number;
    month: number;
    category: CategoryKey;
    account: string;
    accountLabel: string;
    amount: number;
  }>;
  payroll: {
    eligibleResourceCount: number;
    monthlyGrossSalary: number;
    annualGrossSalary: number;
  };
}

const MONTHS = ['Jan.', 'Fév.', 'Mars', 'Avr.', 'Mai', 'Juin', 'Juil.', 'Août', 'Sept.', 'Oct.', 'Nov.', 'Déc.'];
const QUARTERS: ReadonlyArray<{
  key: string;
  label: string;
  monthIndexes: readonly number[];
}> = [
  { key: 'q1', label: 'T1', monthIndexes: [0, 1, 2] },
  { key: 'q2', label: 'T2', monthIndexes: [3, 4, 5] },
  { key: 'q3', label: 'T3', monthIndexes: [6, 7, 8] },
  { key: 'q4', label: 'T4', monthIndexes: [9, 10, 11] },
];

const euro = (value: number) =>
  value.toLocaleString('fr-FR', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 });

const ACCOUNT_LABELS: Record<string, string> = {
  '641100': 'Salaires',
  '641300': 'Prime conventionnelle',
  '645100': 'Charges sociales',
  '647000': 'Ticket restaurant',
  '6311100': 'Charges fiscales sur prov CP',
  '6351110': 'CVAE',
  '6351200': 'Taxes habitation',
  '6351400': 'Taxe sur véhicules de sociétés',
};

function accountCode(account: string): string {
  return account.replace(/\s/g, '');
}

const TAX_ACCOUNTS = ['6311100', '6351110', '6351200', '6351400'];

function chargeGroups(data: BudgetData) {
  const gross = (monthIndex: number) =>
    data.months[monthIndex].grossSalary ?? data.payroll.monthlyGrossSalary;
  const bonus = (monthIndex: number) =>
    monthIndex === 5 ? gross(monthIndex) * (data.settings.vacationBonusRate / 100) : 0;
  const mealTickets = (monthIndex: number) =>
    data.months[monthIndex].generated?.external_purchases ?? 0;
  const taxProvision = (monthIndex: number) => data.months[monthIndex].generated?.taxes ?? 0;

  const externalLines = amountsByAccount(
    data.lines,
    (line) => line.category === 'external_purchases'
  );
  const externalAccounts: Array<{
    key: string;
    label: string;
    valueForMonth: (monthIndex: number) => number;
  }> = [];
  externalLines.forEach((entry, code) => {
    externalAccounts.push({
      key: `external-${code}`,
      label: `${code} ${entry.label}`.trim(),
      valueForMonth: (monthIndex: number) => entry.amounts[monthIndex] ?? 0,
    });
  });
  externalAccounts.sort((left, right) => left.key.localeCompare(right.key));

  const taxLines = amountsByAccount(
    data.lines,
    (line) => line.category === 'taxes' || TAX_ACCOUNTS.includes(accountCode(line.account))
  );
  const taxAccounts = TAX_ACCOUNTS.map((code) => ({
    key: `tax-${code}`,
    label: `${code} ${taxLines.get(code)?.label || ACCOUNT_LABELS[code]}`,
    valueForMonth: (monthIndex: number) => taxLines.get(code)?.amounts[monthIndex] ?? 0,
  }));
  if (data.months.some((_month, monthIndex) => taxProvision(monthIndex) !== 0)) {
    taxAccounts.push({
      key: 'tax-provision',
      label: 'Provision fiscale',
      valueForMonth: taxProvision,
    });
  }

  const sumAccounts = (
    accounts: Array<{ valueForMonth: (monthIndex: number) => number }>,
    monthIndex: number
  ) => accounts.reduce((sum, account) => sum + account.valueForMonth(monthIndex), 0);

  const salaryAccounts = [
    { key: '641100', label: '641100 Salaires', valueForMonth: gross },
    { key: '641300', label: '641300 Prime conventionnelle', valueForMonth: bonus },
  ];
  const extraSalaryLines = amountsByAccount(
    data.lines,
    (line) => line.category === 'salaries' && !['641100', '641300'].includes(accountCode(line.account))
  );
  extraSalaryLines.forEach((entry, code) => {
    salaryAccounts.push({
      key: `salary-${code}`,
      label: `${code} ${entry.label}`.trim(),
      valueForMonth: (monthIndex: number) => entry.amounts[monthIndex] ?? 0,
    });
  });

  return [
    {
      key: 'external',
      label: 'Achats et charges externes',
      accounts: externalAccounts,
      valueForMonth: (monthIndex: number) => sumAccounts(externalAccounts, monthIndex),
    },
    {
      key: 'salaries',
      label: 'Salaires et traitements',
      accounts: salaryAccounts,
      valueForMonth: (monthIndex: number) => sumAccounts(salaryAccounts, monthIndex),
    },
    {
      key: 'social',
      label: 'Charges sociales',
      accounts: [
        {
          key: '645100',
          label: '645100 Charges sociales',
          valueForMonth: (monthIndex: number) =>
            gross(monthIndex) * (data.settings.socialTaxRate / 100),
        },
        { key: '647000', label: '647000 Ticket restaurant', valueForMonth: mealTickets },
      ],
      valueForMonth: (monthIndex: number) =>
        gross(monthIndex) * (data.settings.socialTaxRate / 100) +
        mealTickets(monthIndex),
    },
    {
      key: 'taxes',
      label: 'Impôts, taxes, et versements assimilés',
      accounts: taxAccounts,
      valueForMonth: (monthIndex: number) => sumAccounts(taxAccounts, monthIndex),
    },
  ];
}

function amountsByAccount(lines: BudgetData['lines'], included: (line: BudgetData['lines'][number]) => boolean) {
  const grouped = new Map<string, { label: string; amounts: number[] }>();
  lines.forEach((line) => {
    if (!included(line)) return;
    const code = accountCode(line.account);
    const current = grouped.get(code) || {
      label: line.accountLabel || ACCOUNT_LABELS[code] || code,
      amounts: Array.from({ length: 12 }, () => 0),
    };
    current.amounts[line.month - 1] += line.amount;
    if (line.accountLabel) current.label = line.accountLabel;
    grouped.set(code, current);
  });
  return grouped;
}

type ImportedLineGroup = BudgetData['lines'][number] & { ids: number[]; months: number[] };

function groupImportedLines(lines: BudgetData['lines']): ImportedLineGroup[] {
  const grouped = new Map<string, ImportedLineGroup>();
  lines.forEach((line) => {
    const key = `${line.category}|${line.account}|${line.accountLabel}|${line.amount}`;
    const current = grouped.get(key);
    if (current) {
      current.ids.push(line.id);
      current.months.push(line.month);
      return;
    }
    grouped.set(key, { ...line, ids: [line.id], months: [line.month] });
  });
  return Array.from(grouped.values());
}

async function readExpenseFile(file: File) {
  let rows: unknown[][];
  if (file.name.toLowerCase().endsWith('.csv')) {
    const lines = (await file.text()).split(/\r?\n/).filter(Boolean);
    const separator = (lines[0]?.match(/;/g) || []).length >= (lines[0]?.match(/,/g) || []).length
      ? ';'
      : ',';
    rows = lines.map((line) => line.split(separator));
  } else {
    rows = (await readSheet(file)) as unknown as unknown[][];
  }
  return rows
    .slice(1)
    .map((row) => ({
      account: String(row?.[0] || '').trim(),
      accountLabel: String(row?.[1] || '').trim(),
      amount: Number(String(row?.[2] || 0).replace(/\s/g, '').replace(',', '.')),
    }))
    .filter((row) => row.account || row.accountLabel || row.amount);
}

const Budget: React.FC = () => {
  const [year, setYear] = useState(new Date().getFullYear() + 1);
  const [data, setData] = useState<BudgetData | null>(null);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState('');
  const [month, setMonth] = useState(1);
  const [category, setCategory] = useState<CategoryKey>('external_purchases');
  const [account, setAccount] = useState('');
  const [accountLabel, setAccountLabel] = useState('');
  const [amount, setAmount] = useState('');
  const [repeatRemainingYear, setRepeatRemainingYear] = useState(false);
  const [importYear, setImportYear] = useState(new Date().getFullYear() + 1);
  const [importingExpenses, setImportingExpenses] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [rexRateInput, setRexRateInput] = useState('');
  const [expandedQuarters, setExpandedQuarters] = useState<Record<string, boolean>>({
    q1: false,
    q2: false,
    q3: false,
    q4: false,
  });
  const [expandedChargeGroups, setExpandedChargeGroups] = useState<Record<string, boolean>>({
    external: false,
    salaries: false,
    social: false,
    taxes: false,
  });

  const fetchBudget = useCallback(async () => {
    const response = await apiFetch(`/api/budget?year=${year}`);
    const body = await response.json();
    if (!response.ok || !body.success) throw new Error(body.error || 'Budget indisponible');
    setData(body.data);
  }, [year]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      await fetchBudget();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Erreur de chargement');
    } finally {
      setLoading(false);
    }
  }, [fetchBudget]);

  useEffect(() => {
    if (data) setRexRateInput(String(data.settings.rexRate));
  }, [data]);

  const persistRexRate = useCallback(async () => {
    if (!data) return 'unchanged' as const;
    const next = Number(rexRateInput.replace(',', '.'));
    if (!Number.isFinite(next) || next < 0 || next > 99.99) {
      setRexRateInput(String(data.settings.rexRate));
      setMessage('Le taux de REX doit être compris entre 0 et 99,99 %.');
      return 'invalid' as const;
    }
    if (next === Number(data.settings.rexRate)) return 'unchanged' as const;
    const response = await apiFetch('/api/budget/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...data.settings, year, rexRate: next }),
    });
    const body = await response.json();
    if (!response.ok || !body.success) {
      throw new Error(body.error || 'Enregistrement du REX impossible');
    }
    return 'saved' as const;
  }, [data, rexRateInput, year]);

  const refreshBudget = async () => {
    setRefreshing(true);
    setMessage('Mise à jour du budget…');
    try {
      const rexResult = await persistRexRate();
      if (rexResult === 'invalid') return;
      await fetchBudget();
      setMessage(
        rexResult === 'saved'
          ? 'Taux de REX enregistré. Budget mis à jour.'
          : 'Budget mis à jour avec les paramètres enregistrés.'
      );
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Mise à jour impossible');
    } finally {
      setRefreshing(false);
    }
  };

  const commitRexRate = async () => {
    try {
      const rexResult = await persistRexRate();
      if (rexResult !== 'saved') return;
      await fetchBudget();
      setMessage('Taux de REX enregistré.');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Enregistrement du REX impossible');
    }
  };

  useEffect(() => {
    void load();
  }, [load]);

  const addLines = async (
    lines: Array<{ account: string; accountLabel: string; amount: number }>,
    options?: {
      year?: number;
      month?: number;
      category?: CategoryKey;
      repeatRemainingYear?: boolean;
      replaceYear?: boolean;
    }
  ) => {
    const response = await apiFetch('/api/budget/lines', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        year: options?.year ?? year,
        month: options?.month ?? month,
        category: options?.category ?? category,
        repeatRemainingYear: options?.repeatRemainingYear ?? repeatRemainingYear,
        replaceYear: options?.replaceYear === true,
        lines,
      }),
    });
    const body = await response.json();
    if (!response.ok || !body.success) throw new Error(body.error || 'Enregistrement impossible');
    const submittedYear = options?.year ?? year;
    if (submittedYear === year) await load();
    else setYear(submittedYear);
    return body;
  };

  const submitLine = async (event: React.FormEvent) => {
    event.preventDefault();
    try {
      const body = await addLines([
        { account, accountLabel, amount: Number(amount.replace(',', '.')) },
      ]);
      setMessage(`${body.inserted} ligne(s) ajoutée(s).`);
      setAccount('');
      setAccountLabel('');
      setAmount('');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Erreur');
    }
  };

  const importFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    setImportingExpenses(true);
    setMessage(`Import en cours pour ${importYear}…`);
    try {
      const lines = await readExpenseFile(file);
      if (!lines.length) throw new Error('Aucune charge à importer après la première ligne.');
      const body = await addLines(lines, {
        year: importYear,
        month: 1,
        category: 'external_purchases',
        repeatRemainingYear: true,
        replaceYear: true,
      });
      setMessage(
        `Import terminé : ${body.deleted || 0} ligne(s) supprimée(s), puis ${body.importedAccounts} compte(s) importés pour ${importYear}. ${body.excluded} ligne(s) ignorée(s).`
      );
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Import impossible');
    } finally {
      setImportingExpenses(false);
      event.target.value = '';
    }
  };

  const removeLines = async (ids: number[]) => {
    await Promise.all(ids.map((id) => apiFetch(`/api/budget/lines/${id}`, { method: 'DELETE' })));
    await load();
  };

  const periodColumnCount = useMemo(
    () =>
      QUARTERS.reduce(
        (count, quarter) => count + (expandedQuarters[quarter.key] ? quarter.monthIndexes.length : 1),
        0
      ),
    [expandedQuarters]
  );

  const toggleQuarter = (quarterKey: string) => {
    setExpandedQuarters((current) => ({
      ...current,
      [quarterKey]: !current[quarterKey],
    }));
  };

  const annualTotal = (valueForMonth: (monthIndex: number) => number) =>
    MONTHS.reduce((sum, _label, monthIndex) => sum + valueForMonth(monthIndex), 0);

  const renderPeriodCells = (
    rowKey: string,
    valueForMonth: (monthIndex: number) => number
  ) =>
    QUARTERS.flatMap((quarter) => {
      if (expandedQuarters[quarter.key]) {
        return quarter.monthIndexes.map((monthIndex) => (
          <td key={`${rowKey}-${monthIndex}`}>{euro(valueForMonth(monthIndex))}</td>
        ));
      }
      const quarterTotal = quarter.monthIndexes.reduce(
        (sum, monthIndex) => sum + valueForMonth(monthIndex),
        0
      );
      return <td key={`${rowKey}-${quarter.key}`}>{euro(quarterTotal)}</td>;
    });

  const toggleChargeGroup = (groupKey: string) => {
    setExpandedChargeGroups((current) => ({
      ...current,
      [groupKey]: !current[groupKey],
    }));
  };

  const renderChargeGroup = (
    groupKey: string,
    label: string,
    valueForMonth: (monthIndex: number) => number,
    accounts: Array<{ key: string; label: string; valueForMonth: (monthIndex: number) => number }>
  ) => {
    const expanded = expandedChargeGroups[groupKey];
    return (
      <React.Fragment key={groupKey}>
        <tr className="budget-charge-group">
          <th scope="row">
            <button
              type="button"
              className="budget-group-toggle"
              onClick={() => toggleChargeGroup(groupKey)}
              aria-expanded={expanded}
              aria-label={`${expanded ? 'Replier' : 'Déplier'} ${label}`}
            >
              <span className={`budget-quarter-arrow${expanded ? ' is-open' : ''}`} aria-hidden>
                ▶
              </span>
              {label}
            </button>
          </th>
          <td className="budget-annual-cell">{euro(annualTotal(valueForMonth))}</td>
          {renderPeriodCells(groupKey, valueForMonth)}
        </tr>
        {expanded &&
          accounts.map((account) =>
            renderBudgetRow(account.key, account.label, account.valueForMonth, 'budget-account-row')
          )}
      </React.Fragment>
    );
  };

  const renderBudgetRow = (
    rowKey: string,
    label: string,
    valueForMonth: (monthIndex: number) => number,
    className?: string
  ) => (
    <tr key={rowKey} className={className}>
      <th scope="row">{label}</th>
      <td className="budget-annual-cell">{euro(annualTotal(valueForMonth))}</td>
      {renderPeriodCells(rowKey, valueForMonth)}
    </tr>
  );

  return (
    <PageShell
      title="Budget"
      subtitle="Construction et suivi du budget prévisionnel annuel"
      data-testid="page-shell-budget"
    >
      <div className="budget-toolbar">
        <div className="budget-toolbar-actions">
          <label>
            Année
            <input type="number" min={2000} max={2100} value={year} onChange={(e) => setYear(Number(e.target.value))} />
          </label>
          <label>
            REX (%)
            <input
              className="budget-rex-input"
              type="number"
              min={0}
              max={99.99}
              step="0.01"
              value={rexRateInput}
              disabled={!data || loading || refreshing}
              onChange={(event) => setRexRateInput(event.target.value)}
              onBlur={() => void commitRexRate()}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  event.currentTarget.blur();
                }
              }}
            />
          </label>
          <button
            type="button"
            className="budget-refresh"
            onClick={() => void refreshBudget()}
            disabled={loading || refreshing}
          >
            {refreshing ? 'Mise à jour…' : 'Mettre à jour'}
          </button>
        </div>
        {data && (
          <div className="budget-payroll-summary">
            <span>{data.payroll.eligibleResourceCount} ressources salariales</span>
            <span>Brut mensuel : {euro(data.payroll.monthlyGrossSalary)}</span>
            <span>Brut annuel : {euro(data.payroll.annualGrossSalary)}</span>
            <span>
              Charges sociales : {data.settings.socialTaxRate} %
            </span>
            <span>Prime de vacances : {data.settings.vacationBonusRate} %</span>
          </div>
        )}
      </div>
      {data && data.payroll.monthlyGrossSalary === 0 && (
        <div className="budget-message" role="status">
          Aucun salaire brut mensuel n’est renseigné sur les ressources. Les salaires,
          la prime de vacances et les charges sociales sont donc à 0 €. Importez les
          salaires dans Synchronisation des données.
        </div>
      )}

      {message && <div className="budget-message" role="status">{message}</div>}
      {loading && <div className="page-shell-panel">Chargement…</div>}

      {data && !loading && (
        <>
          <div className="budget-table-wrap page-shell-panel">
            <table className="budget-table">
              <thead>
                <tr>
                  <th rowSpan={2}>Poste</th>
                  <th rowSpan={2} className="budget-annual-header">Total année</th>
                  {QUARTERS.map((quarter) => {
                    const expanded = expandedQuarters[quarter.key];
                    return (
                      <th
                        key={quarter.key}
                        colSpan={expanded ? quarter.monthIndexes.length : 1}
                        rowSpan={expanded ? 1 : 2}
                        className="budget-quarter-header"
                      >
                        <button
                          type="button"
                          className="budget-quarter-toggle"
                          onClick={() => toggleQuarter(quarter.key)}
                          aria-expanded={expanded}
                          aria-label={`${expanded ? 'Replier' : 'Déplier'} le trimestre ${quarter.label}`}
                        >
                          <span className={`budget-quarter-arrow${expanded ? ' is-open' : ''}`} aria-hidden>
                            ▶
                          </span>
                          {quarter.label}
                        </button>
                      </th>
                    );
                  })}
                </tr>
                <tr>
                  {QUARTERS.flatMap((quarter) =>
                    expandedQuarters[quarter.key]
                      ? quarter.monthIndexes.map((monthIndex) => (
                          <th key={`${quarter.key}-${monthIndex}`}>{MONTHS[monthIndex]}</th>
                        ))
                      : []
                  )}
                </tr>
              </thead>
              <tbody>
                <tr className="budget-section-row">
                  <td colSpan={periodColumnCount + 2}>Produits</td>
                </tr>
                {renderBudgetRow(
                  'ca-budget',
                  'CA budget',
                  (monthIndex) => data.months[monthIndex].caBudget,
                  'budget-revenue-row'
                )}
                {data.settings.showEmbeddedRevenue && (
                  renderBudgetRow(
                    'ca-embedded',
                    'CA embarqué',
                    (monthIndex) => data.months[monthIndex].embeddedRevenue,
                    'budget-revenue-row'
                  )
                )}
                <tr className="budget-section-row">
                  <td colSpan={periodColumnCount + 2}>Charges</td>
                </tr>
                {chargeGroups(data).map((group) =>
                  renderChargeGroup(group.key, group.label, group.valueForMonth, group.accounts)
                )}
                {renderBudgetRow(
                  'total-charges',
                  'Total charges',
                  (monthIndex) => data.months[monthIndex].totalExpenses,
                  'budget-total-row'
                )}
                {renderBudgetRow(
                  'resultat',
                  'Résultat',
                  (monthIndex) =>
                    data.months[monthIndex].caBudget - data.months[monthIndex].totalExpenses,
                  'budget-result-row'
                )}
                <tr className="budget-headcount-row">
                  <th>Effectif tickets restaurant</th>
                  <td>—</td>
                  {QUARTERS.flatMap((quarter) =>
                    expandedQuarters[quarter.key]
                      ? quarter.monthIndexes.map((monthIndex) => {
                          const item = data.months[monthIndex];
                          return (
                            <td
                              key={`headcount-${item.month}`}
                              title={item.headcount.frozen ? 'Effectif figé' : 'Effectif encore dynamique'}
                            >
                              {item.headcount.count}{item.headcount.frozen ? ' 🔒' : ''}
                            </td>
                          );
                        })
                      : [<td key={`headcount-${quarter.key}`}>—</td>]
                  )}
                </tr>
              </tbody>
            </table>
            <p className="budget-help">
              🔒 L’effectif est figé au premier calcul réalisé dès le début du mois. Pour un mois historique sans snapshot, l’effectif alors connu initialise la valeur.
            </p>
          </div>

          <section className="page-shell-panel budget-entry-panel">
            <h2>Ajouter des charges</h2>
            <form onSubmit={submitLine} className="budget-entry-form">
              <select value={month} onChange={(e) => setMonth(Number(e.target.value))}>
                {MONTHS.map((label, index) => <option value={index + 1} key={label}>{label}</option>)}
              </select>
              <select value={category} onChange={(e) => setCategory(e.target.value as CategoryKey)}>
                {(Object.keys(data.categories) as CategoryKey[]).map((key) => (
                  <option value={key} key={key}>{data.categories[key]}</option>
                ))}
              </select>
              <input value={account} onChange={(e) => setAccount(e.target.value)} placeholder="Compte" />
              <input value={accountLabel} onChange={(e) => setAccountLabel(e.target.value)} placeholder="Libellé du compte" required />
              <input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" placeholder="Montant €" required />
              <label className="budget-repeat">
                <input
                  type="checkbox"
                  checked={repeatRemainingYear}
                  onChange={(e) => setRepeatRemainingYear(e.target.checked)}
                />
                Reporter jusqu’à décembre
              </label>
              <button type="submit">Ajouter</button>
            </form>
            <section className="budget-import-zone" aria-label="Import des charges prévisionnelles">
              <h3>Importer les charges</h3>
              <label>
                Année de l’import
                <input
                  type="number"
                  min={2000}
                  max={2100}
                  value={importYear}
                  onChange={(event) => setImportYear(Number(event.target.value))}
                />
              </label>
              <label
                className={`budget-import-button${importingExpenses ? ' is-disabled' : ''}`}
                aria-disabled={importingExpenses}
              >
                {importingExpenses ? 'Import en cours…' : 'Importer Excel / CSV'}
                <input
                  type="file"
                  accept=".xlsx,.csv"
                  onChange={importFile}
                  disabled={importingExpenses}
                />
              </label>
              {importingExpenses && (
                <div className="budget-import-progress" role="status" aria-live="polite">
                  <progress aria-label="Import des charges en cours" />
                  <span>Import en cours pour {importYear}…</span>
                </div>
              )}
              <p className="budget-help">
                Les trois premières colonnes sont lues : compte, libellé, montant mensuel.
                La première ligne est ignorée. L’import remplace les charges de {importYear} et reporte
                chaque montant de janvier à décembre. Les montants vides ou nuls sont ignorés.
                Les salaires, charges sociales et primes de vacances ne sont pas importés : ils sont calculés.
              </p>
            </section>
            {data.lines.length > 0 && (
              <div className="budget-lines">
                {groupImportedLines(data.lines).map((line) => (
                  <div key={line.ids.join('-')}>
                    <span>
                      {line.months.length === 12
                        ? 'Janvier à décembre'
                        : line.months.map((month: number) => MONTHS[month - 1]).join(', ')}
                      {' · '}
                      {data.categories[line.category]} · {line.account} {line.accountLabel}
                    </span>
                    <strong>{euro(line.amount)} / mois</strong>
                    <button
                      type="button"
                      onClick={() => void removeLines(line.ids)}
                      aria-label={`Supprimer ${line.accountLabel}`}
                    >
                      ×
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>
        </>
      )}
    </PageShell>
  );
};

export default Budget;
