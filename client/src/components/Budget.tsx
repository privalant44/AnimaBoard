import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiFetch } from '../api';
import { useAuth } from '../auth/AuthProvider';
import { isAuthEnabled } from '../auth/msalConfig';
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
    headcount: { count: number; frozen: boolean; simulated?: number };
    simulatedGrossSalary?: number;
    baselineTotalExpenses?: number;
    baselineCaBudget?: number;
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
    simulatedConsultantCount?: number;
    simulatedAnnualGrossSalary?: number;
  };
  priorYear?: {
    year: number;
    settings: BudgetData['settings'];
    months: BudgetData['months'];
    lines: BudgetData['lines'];
    payroll: BudgetData['payroll'];
    comparison?: {
      months: Array<{
        month: number;
        source: 'actual' | 'forecast';
        caBudget?: number;
        embeddedRevenue?: number;
        totalExpenses?: number;
        resultat?: number;
        groups?: Partial<Record<'external' | 'salaries' | 'social' | 'taxes', number>>;
        accounts?: Record<string, number>;
      }>;
    } | null;
  } | null;
  simulationsAvailable?: boolean;
  simulations?: BudgetSimulation[];
  activeSimulationId?: number | null;
}

interface BudgetSimulationHire {
  id: number;
  label: string;
  startMonth: number;
  grossMonthlySalary: number;
  headcount: number;
}

interface BudgetSimulation {
  id: number;
  name: string;
  hires: BudgetSimulationHire[];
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

function yearOverYearPercent(current: number, previous: number): number | null {
  if (!Number.isFinite(current) || !Number.isFinite(previous) || previous === 0) return null;
  return Math.round((((current - previous) / Math.abs(previous)) * 100) * 10) / 10;
}

type GapSense = 'revenue' | 'charge' | 'neutral';
type NoticeTone = 'success' | 'info' | 'error';
type BudgetView = 'pilotage' | 'construction' | 'scenarios' | 'hypotheses';

const GAP_ATTENTION_PERCENT = 5;
const VIEWS: Array<{ id: BudgetView; label: string; icon: string }> = [
  {
    id: 'pilotage',
    label: 'Pilotage',
    icon: 'M3 6a3 3 0 0 1 3-3h2.25a3 3 0 0 1 3 3v2.25a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V6Zm9.75 0a3 3 0 0 1 3-3H18a3 3 0 0 1 3 3v2.25a3 3 0 0 1-3 3h-2.25a3 3 0 0 1-3-3V6ZM3 15.75a3 3 0 0 1 3-3h2.25a3 3 0 0 1 3 3V18a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3v-2.25Zm9.75 0a3 3 0 0 1 3-3H18a3 3 0 0 1 3 3V18a3 3 0 0 1-3 3h-2.25a3 3 0 0 1-3-3v-2.25Z',
  },
  {
    id: 'construction',
    label: 'Construction',
    icon: 'M12.378 1.602a.75.75 0 0 0-.756 0L3 6.632l9 5.25 9-5.25-8.622-5.03ZM21.75 7.93l-9 5.25v9l8.628-5.032a.75.75 0 0 0 .372-.648V7.93ZM11.25 22.18v-9l-9-5.25v8.57a.75.75 0 0 0 .372.648l8.628 5.033Z',
  },
  {
    id: 'scenarios',
    label: 'Scénarios',
    icon: 'M7.5 3.375c0-1.036.84-1.875 1.875-1.875h.375a3.75 3.75 0 0 1 3.75 3.75v1.875C13.5 8.161 14.34 9 15.375 9h1.875A3.75 3.75 0 0 1 21 12.75v3.375C21 17.16 20.16 18 19.125 18h-9.75A1.875 1.875 0 0 1 7.5 16.125V3.375ZM15 5.25a5.23 5.23 0 0 0-1.279-3.434 9.768 9.768 0 0 1 6.963 6.963A5.23 5.23 0 0 0 17.25 7.5h-1.875A.375.375 0 0 1 15 7.125V5.25ZM4.875 6H6v10.125A3.375 3.375 0 0 0 9.375 19.5H16.5v1.125c0 1.035-.84 1.875-1.875 1.875h-9.75A1.875 1.875 0 0 1 3 20.625V7.875C3 6.839 3.84 6 4.875 6Z',
  },
  {
    id: 'hypotheses',
    label: 'Hypothèses',
    icon: 'M12 .75a8.25 8.25 0 0 0-4.135 15.39c.513.502.865 1.168.865 1.86v.375a1.5 1.5 0 0 0 1.5 1.5h3.54a1.5 1.5 0 0 0 1.5-1.5v-.375c0-.692.352-1.358.865-1.86A8.25 8.25 0 0 0 12 .75ZM9.75 21a.75.75 0 0 0 0 1.5h4.5a.75.75 0 0 0 0-1.5h-4.5Z',
  },
];
const NOMINAL_ICON =
  'M12 2.25a9.75 9.75 0 1 0 0 19.5 9.75 9.75 0 1 0 0-19.5Zm0 4.5a5.25 5.25 0 1 1 0 10.5 5.25 5.25 0 1 1 0-10.5Zm0 3a2.25 2.25 0 1 0 0 4.5 2.25 2.25 0 1 0 0-4.5Z';

function BudgetViewIcon({ d, hole = false }: { d: string; hole?: boolean }) {
  return (
    <svg className="budget-view-icon" viewBox="0 0 24 24" aria-hidden="true">
      <path d={d} fillRule={hole ? 'evenodd' : undefined} />
    </svg>
  );
}

function currentQuarterKey(now = new Date()) {
  return QUARTERS[Math.floor(now.getMonth() / 3)].key;
}

function signedEuro(value: number) {
  const amount = Math.abs(value).toLocaleString('fr-FR', {
    style: 'currency',
    currency: 'EUR',
    maximumFractionDigits: 0,
  });
  if (value > 0) return `+${amount}`;
  if (value < 0) return `−${amount}`;
  return amount;
}

function percentLabel(current: number, previous: number) {
  const percent = yearOverYearPercent(current, previous);
  if (percent == null) return '—';
  const sign = percent > 0 ? '+' : '';
  return `${sign}${percent.toLocaleString('fr-FR', { maximumFractionDigits: 1 })} %`;
}

function gapTone(sense: GapSense, euros: number) {
  if (euros === 0 || sense === 'neutral') return 'flat';
  if (sense === 'revenue') return euros > 0 ? 'favorable' : 'tension';
  return euros > 0 ? 'tension' : 'favorable';
}

function gapSummary(current: number, previous: number | null, sense: GapSense) {
  if (previous == null) return <span className="budget-gap-inline">—</span>;
  const euros = current - previous;
  return (
    <span className={`budget-gap-inline budget-gap-cell--${gapTone(sense, euros)}`}>
      {percentLabel(current, previous)} · {signedEuro(euros)}
    </span>
  );
}

function gapCells(current: number, previous: number | null, sense: GapSense) {
  if (previous == null) {
    return (
      <>
        <td className="budget-prior-cell">—</td>
        <td className="budget-prior-cell">—</td>
      </>
    );
  }
  const euros = current - previous;
  const tone = gapTone(sense, euros);
  const className = `budget-prior-cell budget-gap-cell budget-gap-cell--${tone}`;
  return (
    <>
      <td className={className}>{percentLabel(current, previous)}</td>
      <td className={className}>{signedEuro(euros)}</td>
    </>
  );
}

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

function apiError(
  body: { error?: string; errorDetail?: string; message?: string },
  fallback: string
) {
  return body.errorDetail || body.message || body.error || fallback;
}

function BudgetScenarioPanel({
  year,
  data,
  selectedId,
  onSelect,
  onChanged,
  setNotice,
}: {
  year: number;
  data: BudgetData;
  selectedId: string;
  onSelect: (simulationId: string) => void;
  onChanged: () => Promise<void>;
  setNotice: (text: string, tone: NoticeTone) => void;
}) {
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [label, setLabel] = useState('');
  const [startMonth, setStartMonth] = useState(1);
  const [salary, setSalary] = useState('');
  const [headcount, setHeadcount] = useState('1');
  const [saving, setSaving] = useState(false);
  const simulations = data.simulations || [];
  const active = simulations.find((simulation) => String(simulation.id) === selectedId) || null;
  const showCreate = creating || simulations.length === 0;

  const startCreate = () => {
    setCreating(true);
    setName('');
  };

  const selectNominal = () => {
    onSelect('');
  };

  const createSimulation = async (event: React.FormEvent) => {
    event.preventDefault();
    setSaving(true);
    try {
      const response = await apiFetch('/api/budget/simulations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ year, name }),
      });
      const body = await response.json();
      if (!response.ok || !body.success) throw new Error(apiError(body, 'Création impossible'));
      onSelect(String(body.data.id));
      setName('');
      setCreating(false);
      setNotice(`Simulation « ${body.data.name} » créée. Ajoutez des embauches.`, 'success');
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Création impossible', 'error');
    } finally {
      setSaving(false);
    }
  };

  const addHire = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!active) return;
    setSaving(true);
    try {
      const response = await apiFetch(`/api/budget/simulations/${active.id}/hires`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          year,
          label,
          startMonth,
          grossMonthlySalary: Number(salary.replace(/\s/g, '').replace(',', '.')),
          headcount: Number(headcount),
        }),
      });
      const body = await response.json();
      if (!response.ok || !body.success) throw new Error(apiError(body, 'Embauche impossible'));
      setLabel('');
      setSalary('');
      setHeadcount('1');
      await onChanged();
      setNotice(
        `${body.data.headcount} consultant${body.data.headcount > 1 ? 's' : ''} facturable${body.data.headcount > 1 ? 's' : ''} ajouté${body.data.headcount > 1 ? 's' : ''} à partir de ${MONTHS[body.data.startMonth - 1]}.`,
        'success'
      );
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Embauche impossible', 'error');
    } finally {
      setSaving(false);
    }
  };

  const removeHire = async (hire: BudgetSimulationHire) => {
    if (!active) return;
    const hireLabel = hire.label || 'cette embauche';
    if (!window.confirm(`Retirer l’embauche « ${hireLabel} » ?`)) return;
    setSaving(true);
    try {
      const response = await apiFetch(`/api/budget/hires/${hire.id}?year=${year}`, { method: 'DELETE' });
      const body = await response.json();
      if (!response.ok || !body.success) throw new Error(apiError(body, 'Suppression impossible'));
      await onChanged();
      setNotice(`Embauche « ${hire.label || 'sans libellé'} » retirée.`, 'success');
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Suppression impossible', 'error');
    } finally {
      setSaving(false);
    }
  };

  const removeSimulation = async () => {
    if (!active) return;
    if (!window.confirm(`Supprimer la simulation « ${active.name} » et ses embauches ?`)) return;
    setSaving(true);
    try {
      const response = await apiFetch(`/api/budget/simulations/${active.id}?year=${year}`, {
        method: 'DELETE',
      });
      const body = await response.json();
      if (!response.ok || !body.success) throw new Error(apiError(body, 'Suppression impossible'));
      onSelect('');
      setName('');
      setCreating(false);
      setNotice(`Simulation « ${active.name} » supprimée.`, 'success');
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Suppression impossible', 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="budget-scenario-panel" aria-label="Simulations d’embauche" data-testid="budget-simulation-panel">
      <h2>Simulations d’embauche</h2>
      {data.simulationsAvailable === false && (
        <div className="budget-message budget-message--info" role="status">
          Les simulations ne sont pas encore disponibles. Appliquez la migration budget_simulations.
        </div>
      )}
      <button
        type="button"
        className="budget-new-simulation"
        onClick={startCreate}
        disabled={saving || data.simulationsAvailable === false}
      >
        Nouvelle simulation
      </button>
      <div className="budget-simulation-list" role="listbox" aria-label="Simulations">
        <button
          type="button"
          className={selectedId ? '' : 'is-active'}
          aria-pressed={!selectedId}
          data-testid="budget-nominal"
          onClick={selectNominal}
        >
          <span>Nominal</span>
          <small>Budget sans embauche simulée</small>
        </button>
        {simulations.map((simulation) => (
          <button
            type="button"
            key={simulation.id}
            className={active?.id === simulation.id ? 'is-active' : ''}
            aria-pressed={active?.id === simulation.id}
            onClick={() => {
              setCreating(false);
              onSelect(String(simulation.id));
            }}
          >
            <span>{simulation.name}</span>
            <small>
              {simulation.hires.length} embauche{simulation.hires.length > 1 ? 's' : ''}
            </small>
          </button>
        ))}
      </div>
      {showCreate && (
        <form onSubmit={createSimulation} className="budget-simulation-create">
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="Nom de la nouvelle simulation"
            aria-label="Nom de la nouvelle simulation"
            maxLength={80}
            required
            disabled={saving || data.simulationsAvailable === false}
          />
          <button
            type="submit"
            className={simulations.length > 0 ? 'is-secondary' : ''}
            disabled={saving || data.simulationsAvailable === false}
          >
            Créer
          </button>
        </form>
      )}
      {active && (
        <>
          <div className="budget-simulation-hires">
            {active.hires.length === 0 ? (
              <p className="budget-help">Aucune embauche dans cette simulation.</p>
            ) : (
              <div className="budget-lines">
                {active.hires.map((hire) => (
                  <div key={hire.id}>
                    <span>
                      {MONTHS[hire.startMonth - 1]} → décembre · {hire.label}
                      {hire.headcount > 1 ? ` × ${hire.headcount}` : ''}
                    </span>
                    <strong>{euro(hire.grossMonthlySalary)} / mois</strong>
                    <button
                      type="button"
                      onClick={() => void removeHire(hire)}
                      disabled={saving}
                      aria-label={`Retirer ${hire.label || 'cette embauche'}`}
                    >
                      ×
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
          <form onSubmit={addHire} className="budget-hire-form" data-testid="budget-hire-form">
            <input
              value={label}
              onChange={(event) => setLabel(event.target.value)}
              placeholder="Libellé, ex. Consultant senior"
              maxLength={80}
              disabled={saving}
            />
            <select
              value={startMonth}
              onChange={(event) => setStartMonth(Number(event.target.value))}
              aria-label="Mois d’arrivée"
              disabled={saving}
            >
              {MONTHS.map((monthLabel, index) => (
                <option value={index + 1} key={monthLabel}>
                  À partir de {monthLabel}
                </option>
              ))}
            </select>
            <input
              value={salary}
              onChange={(event) => setSalary(event.target.value)}
              inputMode="decimal"
              placeholder="Salaire brut mensuel €"
              aria-label="Salaire brut mensuel"
              required
              disabled={saving}
            />
            <label className="budget-hire-count">
              Nombre
              <input
                value={headcount}
                onChange={(event) => setHeadcount(event.target.value)}
                inputMode="numeric"
                min={1}
                max={100}
                aria-label="Nombre de consultants"
                required
                disabled={saving}
              />
            </label>
            <button type="submit" disabled={saving}>Ajouter l’embauche</button>
          </form>
          <button type="button" className="budget-simulation-delete" onClick={() => void removeSimulation()} disabled={saving}>
            Supprimer cette simulation
          </button>
        </>
      )}
    </section>
  );
}

const Budget: React.FC<{ onOpenSettings?: (year: number) => void }> = ({ onOpenSettings }) => {
  const auth = useAuth();
  const canOpenSettings = !isAuthEnabled() || Boolean(auth?.canTab('settings'));
  const [year, setYear] = useState(new Date().getFullYear() + 1);
  const [view, setView] = useState<BudgetView>('pilotage');
  const [simulationId, setSimulationId] = useState('');
  const [data, setData] = useState<BudgetData | null>(null);
  const [loading, setLoading] = useState(true);
  const [notice, setNoticeState] = useState<{ text: string; tone: NoticeTone } | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [rexRateInput, setRexRateInput] = useState('');
  const [expandedQuarters, setExpandedQuarters] = useState<Record<string, boolean>>(() => {
    const current = currentQuarterKey();
    return { q1: false, q2: false, q3: false, q4: false, [current]: true };
  });
  const [expandedChargeGroups, setExpandedChargeGroups] = useState<Record<string, boolean>>({
    external: false,
    salaries: false,
    social: false,
    taxes: false,
  });

  const loadedYear = useRef<number | null>(null);
  const fetchBudget = useCallback(async () => {
    const simulationQuery = simulationId ? `&simulationId=${encodeURIComponent(simulationId)}` : '';
    const response = await apiFetch(`/api/budget?year=${year}${simulationQuery}`);
    const body = await response.json();
    if (!response.ok || !body.success) throw new Error(apiError(body, 'Budget indisponible'));
    setData(body.data);
    loadedYear.current = year;
  }, [year, simulationId]);

  const load = useCallback(async () => {
    const keepVisible = loadedYear.current === year;
    if (keepVisible) setRefreshing(true);
    else setLoading(true);
    try {
      await fetchBudget();
      setNoticeState((current) => (current?.tone === 'error' ? null : current));
    } catch (error) {
      setNoticeState({
        text: error instanceof Error ? error.message : 'Erreur de chargement',
        tone: 'error',
      });
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [fetchBudget, year]);

  useEffect(() => {
    if (data) setRexRateInput(String(data.settings.rexRate));
  }, [data]);

  const persistRexRate = useCallback(async () => {
    if (!data) return 'unchanged' as const;
    const next = Number(rexRateInput.replace(',', '.'));
    if (!Number.isFinite(next) || next < 0 || next > 99.99) {
      setRexRateInput(String(data.settings.rexRate));
      setNoticeState({ text: 'Le taux de REX doit être compris entre 0 et 99,99 %.', tone: 'error' });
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
    setNoticeState({ text: 'Mise à jour du budget…', tone: 'info' });
    try {
      const rexResult = await persistRexRate();
      if (rexResult === 'invalid') return;
      await fetchBudget();
      setNoticeState({
        text:
          rexResult === 'saved'
            ? 'Taux de REX enregistré. Budget mis à jour.'
            : 'Budget mis à jour avec les paramètres enregistrés.',
        tone: 'success',
      });
    } catch (error) {
      setNoticeState({
        text: error instanceof Error ? error.message : 'Mise à jour impossible',
        tone: 'error',
      });
    } finally {
      setRefreshing(false);
    }
  };

  const commitRexRate = async () => {
    try {
      const rexResult = await persistRexRate();
      if (rexResult !== 'saved') return;
      await fetchBudget();
      setNoticeState({ text: 'Taux de REX enregistré.', tone: 'success' });
    } catch (error) {
      setNoticeState({
        text: error instanceof Error ? error.message : 'Enregistrement du REX impossible',
        tone: 'error',
      });
    }
  };

  useEffect(() => {
    void load();
  }, [load]);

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
    accounts: Array<{ key: string; label: string; valueForMonth: (monthIndex: number) => number }>,
    priorValueForMonth?: (monthIndex: number) => number,
    priorAccounts?: Array<{ key: string; valueForMonth: (monthIndex: number) => number }>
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
          {gapCells(
            annualTotal(valueForMonth),
            priorValueForMonth ? annualTotal(priorValueForMonth) : null,
            'charge'
          )}
          {renderPeriodCells(groupKey, valueForMonth)}
        </tr>
        {expanded &&
          accounts.map((account) =>
            renderBudgetRow(
              account.key,
              account.label,
              account.valueForMonth,
              'budget-account-row',
              priorAccounts?.find((prior) => prior.key === account.key)?.valueForMonth,
              'charge'
            )
          )}
      </React.Fragment>
    );
  };

  const renderBudgetRow = (
    rowKey: string,
    label: string,
    valueForMonth: (monthIndex: number) => number,
    className?: string,
    priorValueForMonth?: (monthIndex: number) => number,
    sense: GapSense = 'neutral'
  ) => (
    <tr key={rowKey} className={className}>
      <th scope="row">{label}</th>
      <td className="budget-annual-cell">{euro(annualTotal(valueForMonth))}</td>
      {gapCells(
        annualTotal(valueForMonth),
        priorValueForMonth ? annualTotal(priorValueForMonth) : null,
        sense
      )}
      {renderPeriodCells(rowKey, valueForMonth)}
    </tr>
  );

  const priorBudget = data?.priorYear
    ? {
        ...data,
        settings: data.priorYear.settings,
        months: data.priorYear.months,
        lines: data.priorYear.lines,
        payroll: data.priorYear.payroll,
      }
    : null;
  const groups = data ? chargeGroups(data) : [];
  const priorGroups = priorBudget ? chargeGroups(priorBudget) : [];
  const comparisonMonths = data?.priorYear?.comparison?.months;
  const forecastValue = (rowKey: string) => {
    if (!priorBudget) return undefined;
    if (rowKey === 'ca-budget') return (monthIndex: number) => priorBudget.months[monthIndex].caBudget;
    if (rowKey === 'ca-embedded') {
      return (monthIndex: number) => priorBudget.months[monthIndex].embeddedRevenue;
    }
    if (rowKey === 'ca-delta') {
      return (monthIndex: number) =>
        priorBudget.months[monthIndex].caBudget - priorBudget.months[monthIndex].embeddedRevenue;
    }
    if (rowKey === 'total-charges') {
      return (monthIndex: number) => priorBudget.months[monthIndex].totalExpenses;
    }
    if (rowKey === 'resultat') {
      return (monthIndex: number) =>
        priorBudget.months[monthIndex].caBudget - priorBudget.months[monthIndex].totalExpenses;
    }
    if (rowKey === 'sim-salaries') {
      return (monthIndex: number) => priorBudget.months[monthIndex].simulatedGrossSalary || 0;
    }
    if (rowKey === 'sim-charges') {
      return (monthIndex: number) =>
        priorBudget.months[monthIndex].totalExpenses -
        (priorBudget.months[monthIndex].baselineTotalExpenses ??
          priorBudget.months[monthIndex].totalExpenses);
    }
    if (rowKey === 'sim-ca') {
      return (monthIndex: number) =>
        priorBudget.months[monthIndex].caBudget -
        (priorBudget.months[monthIndex].baselineCaBudget ?? priorBudget.months[monthIndex].caBudget);
    }
    return undefined;
  };
  const priorValue = (rowKey: string, forecastForMonth?: (monthIndex: number) => number) => {
    const forecast = forecastForMonth || forecastValue(rowKey);
    if (!priorBudget && !comparisonMonths) return undefined;
    return (monthIndex: number) => {
      const month = comparisonMonths?.[monthIndex];
      if (month?.source === 'actual') {
        if (rowKey === 'ca-budget') return month.caBudget || 0;
        if (rowKey === 'ca-embedded') return month.embeddedRevenue || 0;
        if (rowKey === 'ca-delta') return (month.caBudget || 0) - (month.embeddedRevenue || 0);
        if (rowKey === 'total-charges') return month.totalExpenses || 0;
        if (rowKey === 'resultat') return month.resultat || 0;
        if (rowKey === 'external' || rowKey === 'salaries' || rowKey === 'social' || rowKey === 'taxes') {
          return month.groups?.[rowKey] || 0;
        }
        if (rowKey === 'sim-salaries' || rowKey === 'sim-charges' || rowKey === 'sim-ca') return 0;
        return month.accounts?.[rowKey] || 0;
      }
      return forecast ? forecast(monthIndex) : 0;
    };
  };

  const activeSimulation =
    data?.simulations?.find((item) => String(item.id) === simulationId) || null;
  const showDelta = Boolean(
    data?.settings.showEmbeddedRevenue && data.months.some((month) => month.embeddedRevenue !== 0)
  );
  const annualOrNull = (valueForMonth?: (monthIndex: number) => number) =>
    valueForMonth ? annualTotal(valueForMonth) : null;
  const attentionPosts = data
    ? [
        {
          key: 'ca-budget',
          label: 'CA budget',
          sense: 'revenue' as const,
          groupKey: undefined,
          current: annualTotal((monthIndex) => data.months[monthIndex].caBudget),
          previous: annualOrNull(priorValue('ca-budget')),
        },
        ...(data.settings.showEmbeddedRevenue
          ? [
              {
                key: 'ca-embedded',
                label: 'CA embarqué',
                sense: 'revenue' as const,
                groupKey: undefined,
                current: annualTotal((monthIndex) => data.months[monthIndex].embeddedRevenue),
                previous: annualOrNull(priorValue('ca-embedded')),
              },
            ]
          : []),
        ...(showDelta
          ? [
              {
                key: 'ca-delta',
                label: 'Delta CA',
                sense: 'neutral' as const,
                groupKey: undefined,
                current: annualTotal(
                  (monthIndex) => data.months[monthIndex].caBudget - data.months[monthIndex].embeddedRevenue
                ),
                previous: annualOrNull(priorValue('ca-delta')),
              },
            ]
          : []),
        ...groups.map((group) => ({
          key: group.key,
          label: group.label,
          sense: 'charge' as const,
          groupKey: group.key,
          current: annualTotal(group.valueForMonth),
          previous: annualOrNull(
            priorValue(group.key, priorGroups.find((item) => item.key === group.key)?.valueForMonth)
          ),
        })),
        {
          key: 'total-charges',
          label: 'Total charges',
          sense: 'charge' as const,
          groupKey: undefined,
          current: annualTotal((monthIndex) => data.months[monthIndex].totalExpenses),
          previous: annualOrNull(priorValue('total-charges')),
        },
        {
          key: 'resultat',
          label: 'Résultat',
          sense: 'revenue' as const,
          groupKey: undefined,
          current: annualTotal(
            (monthIndex) => data.months[monthIndex].caBudget - data.months[monthIndex].totalExpenses
          ),
          previous: annualOrNull(priorValue('resultat')),
        },
      ].filter((post) => {
        if (post.previous == null) return false;
        const percent = yearOverYearPercent(post.current, post.previous);
        return percent != null && Math.abs(percent) >= GAP_ATTENTION_PERCENT;
      })
    : [];
  const openPost = (groupKey?: string) => {
    setView('construction');
    if (!groupKey) return;
    setExpandedChargeGroups((current) => ({ ...current, [groupKey]: true }));
  };
  const publishNotice = (text: string, tone: NoticeTone) => setNoticeState({ text, tone });

  return (
    <PageShell
      title="Budget"
      subtitle="Pilotage et construction du budget prévisionnel"
      data-testid="page-shell-budget"
    >
      <div className="budget-toolbar">
        <div className="budget-toolbar-actions">
          <label>
            Année
            <input
              type="number"
              min={2000}
              max={2100}
              value={year}
              onChange={(e) => {
                setSimulationId('');
                setNoticeState(null);
                setYear(Number(e.target.value));
              }}
            />
          </label>
          <div className="budget-views" role="tablist" aria-label="Vues du budget">
            {VIEWS.map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={view === item.id}
                aria-label={item.label}
                title={item.label}
                className={`budget-view-btn${view === item.id ? ' is-active' : ''}`}
                onClick={() => setView(item.id)}
              >
                <BudgetViewIcon d={item.icon} />
              </button>
            ))}
          </div>
          <button
            type="button"
            className={`budget-view-btn budget-nominal-btn${simulationId ? '' : ' is-active'}`}
            data-testid="budget-nominal-toolbar"
            aria-label="Nominal"
            title="Nominal"
            aria-pressed={!simulationId}
            onClick={() => setSimulationId('')}
            disabled={!data || loading}
          >
            <BudgetViewIcon d={NOMINAL_ICON} hole />
          </button>
          {activeSimulation && <span className="budget-active-simulation">{activeSimulation.name}</span>}
          {(view === 'construction' || view === 'scenarios') && (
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
          )}
          <button
            type="button"
            className="budget-refresh"
            onClick={() => void refreshBudget()}
            disabled={loading || refreshing}
          >
            {refreshing ? 'Mise à jour…' : 'Mettre à jour'}
          </button>
        </div>
        {data && view !== 'pilotage' && (
          <div className="budget-payroll-summary">
            <span>{data.payroll.eligibleResourceCount} ressources salariales</span>
            {(data.payroll.simulatedConsultantCount || 0) > 0 && (
              <span>
                {data.payroll.simulatedConsultantCount}{' '}
                {(data.payroll.simulatedConsultantCount || 0) > 1
                  ? 'consultants simulés'
                  : 'consultant simulé'}
              </span>
            )}
            <span>Brut mensuel : {euro(data.payroll.monthlyGrossSalary)}</span>
            <span>Brut annuel : {euro(data.payroll.annualGrossSalary)}</span>
            <span>Taux utilisé pour les charges sociales : {data.settings.socialTaxRate} %</span>
            <span>Prime de vacances : {data.settings.vacationBonusRate} %</span>
          </div>
        )}
      </div>
      {data && data.payroll.annualGrossSalary === 0 && (
        <div className="budget-message budget-message--info" role="status">
          Aucun salaire brut mensuel n’est renseigné sur les ressources. Les salaires,
          la prime de vacances et les charges sociales sont donc à 0 €. Importez les
          salaires dans Synchronisation des données.
        </div>
      )}

      {notice && (
        <div className={`budget-message budget-message--${notice.tone}`} role={notice.tone === 'error' ? 'alert' : 'status'}>
          {notice.text}
        </div>
      )}
      {loading && <div className="page-shell-panel">Chargement…</div>}

      {data && !loading && view === 'pilotage' && (
        <section className="budget-pilotage" aria-label="Situation budgétaire">
          <div className="budget-kpis">
            <article className="budget-kpi">
              <span>Résultat</span>
              <strong>{euro(annualTotal((monthIndex) => data.months[monthIndex].caBudget - data.months[monthIndex].totalExpenses))}</strong>
              {gapSummary(
                annualTotal((monthIndex) => data.months[monthIndex].caBudget - data.months[monthIndex].totalExpenses),
                annualOrNull(priorValue('resultat')),
                'revenue'
              )}
            </article>
            <article className="budget-kpi">
              <span>CA budget</span>
              <strong>{euro(annualTotal((monthIndex) => data.months[monthIndex].caBudget))}</strong>
              {gapSummary(
                annualTotal((monthIndex) => data.months[monthIndex].caBudget),
                annualOrNull(priorValue('ca-budget')),
                'revenue'
              )}
            </article>
            {data.settings.showEmbeddedRevenue && (
              <article className="budget-kpi">
                <span>CA embarqué</span>
                <strong>{euro(annualTotal((monthIndex) => data.months[monthIndex].embeddedRevenue))}</strong>
                {gapSummary(
                  annualTotal((monthIndex) => data.months[monthIndex].embeddedRevenue),
                  annualOrNull(priorValue('ca-embedded')),
                  'revenue'
                )}
              </article>
            )}
            {showDelta && (
              <article className="budget-kpi">
                <span>Delta CA</span>
                <strong>
                  {euro(annualTotal((monthIndex) => data.months[monthIndex].caBudget - data.months[monthIndex].embeddedRevenue))}
                </strong>
                {gapSummary(
                  annualTotal((monthIndex) => data.months[monthIndex].caBudget - data.months[monthIndex].embeddedRevenue),
                  annualOrNull(priorValue('ca-delta')),
                  'neutral'
                )}
              </article>
            )}
          </div>
          <h2>Écarts à regarder</h2>
          <p className="budget-help">Postes dont l’écart annuel atteint {GAP_ATTENTION_PERCENT} %.</p>
          {attentionPosts.length === 0 ? (
            <p className="budget-help">Les écarts annuels restent sous {GAP_ATTENTION_PERCENT} %.</p>
          ) : (
            <ul className="budget-attention">
              {attentionPosts.map((post) => (
                <li key={post.key}>
                  <button type="button" onClick={() => openPost(post.groupKey)}>
                    <span>{post.label}</span>
                    <strong>{euro(post.current)}</strong>
                    {gapSummary(post.current, post.previous, post.sense)}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {data && !loading && view === 'hypotheses' && (
        <section className="budget-hypotheses" aria-label="Hypothèses du budget">
          <h2>Hypothèses {year}</h2>
          <ul>
            <li>Taux utilisé pour les charges sociales : {data.settings.socialTaxRate} %</li>
            <li>Prime de vacances en juin : {data.settings.vacationBonusRate} %</li>
            <li>Ticket restaurant employeur : {euro(data.settings.employerMealTicketAmount)}</li>
            <li>REX : {data.settings.rexRate} %</li>
            <li>{data.payroll.eligibleResourceCount} ressources salariales</li>
            <li>Brut mensuel de référence : {euro(data.payroll.monthlyGrossSalary)}</li>
          </ul>
          {canOpenSettings && onOpenSettings ? (
            <button type="button" className="budget-refresh" onClick={() => onOpenSettings(year)}>
              Modifier les hypothèses et les charges
            </button>
          ) : (
            <p className="budget-help">
              Les hypothèses et les charges de {year} se règlent dans Paramètres, rubrique Budget.
            </p>
          )}
        </section>
      )}

      {data && !loading && (view === 'construction' || view === 'scenarios') && (
        <div className={view === 'scenarios' ? 'budget-scenarios' : undefined}>
          {view === 'scenarios' && (
            <BudgetScenarioPanel
              year={year}
              data={data}
              selectedId={simulationId}
              onSelect={setSimulationId}
              onChanged={fetchBudget}
              setNotice={publishNotice}
            />
          )}
          <div className="budget-table-wrap page-shell-panel">
            <table className="budget-table">
              <thead>
                <tr>
                  <th rowSpan={2}>Poste</th>
                  <th rowSpan={2} className="budget-annual-header">Total année</th>
                  <th
                    rowSpan={2}
                    className="budget-prior-header"
                    title={`Écart du total annuel par rapport à ${year - 1} : compte de résultat pour les mois passés, prévisionnel pour les mois restants`}
                  >
                    % n-1
                  </th>
                  <th
                    rowSpan={2}
                    className="budget-prior-header"
                    title={`Écart en euros sur la même base que le % n-1, année ${year - 1}`}
                  >
                    € n-1
                  </th>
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
                          <th key={`${quarter.key}-${monthIndex}`} className="budget-month-header">{MONTHS[monthIndex]}</th>
                        ))
                      : []
                  )}
                </tr>
              </thead>
              <tbody>
                <tr className="budget-section-row">
                  <td colSpan={periodColumnCount + 4}>Produits</td>
                </tr>
                {renderBudgetRow(
                  'ca-budget',
                  'CA budget',
                  (monthIndex) => data.months[monthIndex].caBudget,
                  'budget-revenue-row',
                  priorValue('ca-budget'),
                  'revenue'
                )}
                {data.settings.showEmbeddedRevenue && (
                  renderBudgetRow(
                    'ca-embedded',
                    'CA embarqué',
                    (monthIndex) => data.months[monthIndex].embeddedRevenue,
                    'budget-revenue-row',
                    priorValue('ca-embedded'),
                    'revenue'
                  )
                )}
                {data.settings.showEmbeddedRevenue &&
                  data.months.some((month) => month.embeddedRevenue !== 0) &&
                  renderBudgetRow(
                    'ca-delta',
                    'Delta CA',
                    (monthIndex) =>
                      data.months[monthIndex].caBudget - data.months[monthIndex].embeddedRevenue,
                    'budget-delta-row',
                    priorValue('ca-delta'),
                    'neutral'
                  )}
                <tr className="budget-section-row">
                  <td colSpan={periodColumnCount + 4}>Charges</td>
                </tr>
                {groups.map((group) => {
                  const priorGroup = priorGroups.find((item) => item.key === group.key);
                  return (
                    <React.Fragment key={group.key}>
                      {renderChargeGroup(
                        group.key,
                        group.label,
                        group.valueForMonth,
                        group.accounts,
                        priorValue(group.key, priorGroup?.valueForMonth),
                        group.accounts.map((account) => ({
                          key: account.key,
                          valueForMonth:
                            priorValue(
                              account.key,
                              priorGroup?.accounts.find((item) => item.key === account.key)
                                ?.valueForMonth
                            ) || (() => 0),
                        }))
                      )}
                      {group.key === 'salaries' && (data.payroll.simulatedConsultantCount || 0) > 0 &&
                        renderBudgetRow(
                          'sim-salaries',
                          'dont salaires d’embauches simulées',
                          (monthIndex) => data.months[monthIndex].simulatedGrossSalary || 0,
                          'budget-simulation-row',
                          priorValue('sim-salaries'),
                          'charge'
                        )}
                    </React.Fragment>
                  );
                })}
                {renderBudgetRow(
                  'total-charges',
                  'Total charges',
                  (monthIndex) => data.months[monthIndex].totalExpenses,
                  'budget-total-row',
                  priorValue('total-charges'),
                  'charge'
                )}
                {renderBudgetRow(
                  'resultat',
                  'Résultat',
                  (monthIndex) =>
                    data.months[monthIndex].caBudget - data.months[monthIndex].totalExpenses,
                  'budget-result-row',
                  priorValue('resultat'),
                  'revenue'
                )}
                {(data.payroll.simulatedConsultantCount || 0) > 0 && (
                  <>
                    {renderBudgetRow(
                      'sim-charges',
                      'Écart de charges vs référence',
                      (monthIndex) =>
                        data.months[monthIndex].totalExpenses -
                        (data.months[monthIndex].baselineTotalExpenses ?? data.months[monthIndex].totalExpenses),
                      'budget-simulation-row',
                      priorValue('sim-charges'),
                      'charge'
                    )}
                    {renderBudgetRow(
                      'sim-ca',
                      'Écart de CA vs référence',
                      (monthIndex) =>
                        data.months[monthIndex].caBudget -
                        (data.months[monthIndex].baselineCaBudget ?? data.months[monthIndex].caBudget),
                      'budget-simulation-row',
                      priorValue('sim-ca'),
                      'revenue'
                    )}
                  </>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </PageShell>
  );
};

export default Budget;
