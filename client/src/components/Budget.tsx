import React, { useCallback, useEffect, useState } from 'react';
import readXlsxFile from 'read-excel-file/browser';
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
  settings: { showEmbeddedRevenue: boolean };
  categories: Record<CategoryKey, string>;
  months: Array<{
    month: number;
    categories: Record<CategoryKey, number>;
    totalExpenses: number;
    caBudget: number;
    embeddedRevenue: number;
    headcount: { count: number; frozen: boolean };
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
const euro = (value: number) =>
  value.toLocaleString('fr-FR', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 });

function normalizedHeader(value: unknown): string {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

async function readExpenseFile(file: File) {
  let rows: unknown[][];
  if (file.name.toLowerCase().endsWith('.csv')) {
    rows = (await file.text())
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => line.split(';'));
  } else {
    rows = (await readXlsxFile(file)) as unknown as unknown[][];
  }
  const headers = (rows[0] || []).map(normalizedHeader);
  const accountIndex = headers.findIndex((header) => header === 'compte');
  const labelIndex = headers.findIndex((header) => header === 'libelle du compte');
  const amountIndex = headers.findIndex((header) =>
    ['montant en euros', 'montant en euro', 'montant'].includes(header)
  );
  if ([accountIndex, labelIndex, amountIndex].some((index) => index < 0)) {
    throw new Error('Colonnes attendues : Compte, Libellé du compte, montant en euros.');
  }
  return rows
    .slice(1)
    .map((row) => ({
      account: String(row[accountIndex] || '').trim(),
      accountLabel: String(row[labelIndex] || '').trim(),
      amount: Number(String(row[amountIndex] || 0).replace(/\s/g, '').replace(',', '.')),
    }))
    .filter((row) => row.account || row.accountLabel || row.amount);
}

const Budget: React.FC = () => {
  const [year, setYear] = useState(new Date().getFullYear());
  const [data, setData] = useState<BudgetData | null>(null);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState('');
  const [month, setMonth] = useState(1);
  const [category, setCategory] = useState<CategoryKey>('external_purchases');
  const [account, setAccount] = useState('');
  const [accountLabel, setAccountLabel] = useState('');
  const [amount, setAmount] = useState('');
  const [repeatYear, setRepeatYear] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setMessage('');
    try {
      const response = await apiFetch(`/api/budget?year=${year}`);
      const body = await response.json();
      if (!response.ok || !body.success) throw new Error(body.error || 'Budget indisponible');
      setData(body.data);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Erreur de chargement');
    } finally {
      setLoading(false);
    }
  }, [year]);

  useEffect(() => {
    void load();
  }, [load]);

  const addLines = async (lines: Array<{ account: string; accountLabel: string; amount: number }>) => {
    const response = await apiFetch('/api/budget/lines', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ year, month, category, repeatYear, lines }),
    });
    const body = await response.json();
    if (!response.ok || !body.success) throw new Error(body.error || 'Enregistrement impossible');
    setMessage(`${body.inserted} ligne(s) ajoutée(s).`);
    await load();
  };

  const submitLine = async (event: React.FormEvent) => {
    event.preventDefault();
    try {
      await addLines([{ account, accountLabel, amount: Number(amount.replace(',', '.')) }]);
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
    try {
      const lines = await readExpenseFile(file);
      await addLines(lines);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Import impossible');
    } finally {
      event.target.value = '';
    }
  };

  const removeLine = async (id: number) => {
    const response = await apiFetch(`/api/budget/lines/${id}`, { method: 'DELETE' });
    if (response.ok) await load();
  };

  return (
    <PageShell
      title="Budget"
      subtitle="Construction et suivi du budget prévisionnel annuel"
      data-testid="page-shell-budget"
    >
      <div className="budget-toolbar">
        <label>
          Année
          <input type="number" min={2000} max={2100} value={year} onChange={(e) => setYear(Number(e.target.value))} />
        </label>
        {data && (
          <div className="budget-payroll-summary">
            <span>{data.payroll.eligibleResourceCount} ressources salariales</span>
            <span>Brut mensuel : {euro(data.payroll.monthlyGrossSalary)}</span>
            <span>Brut annuel : {euro(data.payroll.annualGrossSalary)}</span>
          </div>
        )}
      </div>

      {message && <div className="budget-message" role="status">{message}</div>}
      {loading && <div className="page-shell-panel">Chargement…</div>}

      {data && !loading && (
        <>
          <div className="budget-table-wrap page-shell-panel">
            <table className="budget-table">
              <thead>
                <tr>
                  <th>Poste</th>
                  {MONTHS.map((label) => <th key={label}>{label}</th>)}
                  <th>Année</th>
                </tr>
              </thead>
              <tbody>
                {(Object.keys(data.categories) as CategoryKey[]).map((key) => (
                  <tr key={key}>
                    <th>{data.categories[key]}</th>
                    {data.months.map((item) => <td key={item.month}>{euro(item.categories[key])}</td>)}
                    <td>{euro(data.months.reduce((sum, item) => sum + item.categories[key], 0))}</td>
                  </tr>
                ))}
                <tr className="budget-total-row">
                  <th>Total charges</th>
                  {data.months.map((item) => <td key={item.month}>{euro(item.totalExpenses)}</td>)}
                  <td>{euro(data.months.reduce((sum, item) => sum + item.totalExpenses, 0))}</td>
                </tr>
                <tr className="budget-revenue-row">
                  <th>CA budget</th>
                  {data.months.map((item) => <td key={item.month}>{euro(item.caBudget)}</td>)}
                  <td>{euro(data.months.reduce((sum, item) => sum + item.caBudget, 0))}</td>
                </tr>
                {data.settings.showEmbeddedRevenue && (
                  <tr className="budget-revenue-row">
                    <th>CA embarqué</th>
                    {data.months.map((item) => <td key={item.month}>{euro(item.embeddedRevenue)}</td>)}
                    <td>{euro(data.months.reduce((sum, item) => sum + item.embeddedRevenue, 0))}</td>
                  </tr>
                )}
                <tr className="budget-headcount-row">
                  <th>Effectif tickets restaurant</th>
                  {data.months.map((item) => (
                    <td key={item.month} title={item.headcount.frozen ? 'Effectif figé' : 'Effectif encore dynamique'}>
                      {item.headcount.count}{item.headcount.frozen ? ' 🔒' : ''}
                    </td>
                  ))}
                  <td>—</td>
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
                <input type="checkbox" checked={repeatYear} onChange={(e) => setRepeatYear(e.target.checked)} />
                Reproduire sur les 12 mois
              </label>
              <button type="submit">Ajouter</button>
              <label className="budget-import-button">
                Importer Excel / CSV
                <input type="file" accept=".xlsx,.csv" onChange={importFile} />
              </label>
            </form>
            <p className="budget-help">
              Import : Compte, Libellé du compte, montant en euros. Le mois, la catégorie et l’option de répétition ci-dessus sont appliqués au fichier.
            </p>
            {data.lines.length > 0 && (
              <div className="budget-lines">
                {data.lines.map((line) => (
                  <div key={line.id}>
                    <span>{MONTHS[line.month - 1]} · {data.categories[line.category]} · {line.account} {line.accountLabel}</span>
                    <strong>{euro(line.amount)}</strong>
                    <button type="button" onClick={() => void removeLine(line.id)} aria-label={`Supprimer ${line.accountLabel}`}>×</button>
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
