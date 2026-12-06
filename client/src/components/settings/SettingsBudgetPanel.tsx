import React, { useCallback, useEffect, useState } from 'react';
import { readSheet } from 'read-excel-file/browser';
import { apiFetch } from '../../api';
import SettingsPanelLayout from './SettingsPanelLayout';
import '../Settings.css';
import '../Budget.css';

interface BudgetSettings {
  employerContributionRate: number;
  employeeContributionRate: number;
  vacationBonusRate: number;
  socialTaxRate: number;
  employerMealTicketAmount: number;
  rexRate: number;
  showEmbeddedRevenue: boolean;
}

type CategoryKey = 'external_purchases' | 'taxes' | 'salaries' | 'social_charges';

interface ExpenseLine {
  id: number;
  month: number;
  category: CategoryKey;
  account: string;
  accountLabel: string;
  amount: number;
}

type ExpenseLineGroup = ExpenseLine & { ids: number[]; months: number[] };

const MONTHS = ['Jan.', 'Fév.', 'Mars', 'Avr.', 'Mai', 'Juin', 'Juil.', 'Août', 'Sept.', 'Oct.', 'Nov.', 'Déc.'];

const euro = (value: number) =>
  value.toLocaleString('fr-FR', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 });

function apiError(body: { error?: string; errorDetail?: string; message?: string }, fallback: string) {
  return body.errorDetail || body.message || body.error || fallback;
}

function groupExpenseLines(lines: ExpenseLine[]): ExpenseLineGroup[] {
  const grouped = new Map<string, ExpenseLineGroup>();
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
    const separator = (lines[0]?.match(/;/g) || []).length >= (lines[0]?.match(/,/g) || []).length ? ';' : ',';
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

const SettingsBudgetPanel: React.FC<{ onBack: () => void; initialYear?: number }> = ({
  onBack,
  initialYear,
}) => {
  const startingYear = initialYear ?? new Date().getFullYear();
  const [year, setYear] = useState(startingYear);
  const [settings, setSettings] = useState<BudgetSettings | null>(null);
  const [categories, setCategories] = useState<Record<CategoryKey, string> | null>(null);
  const [lines, setLines] = useState<ExpenseLine[]>([]);
  const [message, setMessage] = useState('');
  const [month, setMonth] = useState(1);
  const [category, setCategory] = useState<CategoryKey>('external_purchases');
  const [account, setAccount] = useState('');
  const [accountLabel, setAccountLabel] = useState('');
  const [amount, setAmount] = useState('');
  const [repeatRemainingYear, setRepeatRemainingYear] = useState(false);
  const [importYear, setImportYear] = useState(startingYear);
  const [importingExpenses, setImportingExpenses] = useState(false);

  const loadBudgetLines = useCallback(async (targetYear: number) => {
    const response = await apiFetch(`/api/budget?year=${targetYear}`);
    const body = await response.json();
    if (!response.ok || !body.success) throw new Error(apiError(body, 'Charges indisponibles'));
    setCategories(body.data.categories);
    setLines(body.data.lines || []);
  }, []);

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      apiFetch(`/api/budget/settings?year=${year}`).then((response) => response.json()),
      apiFetch(`/api/budget?year=${year}`).then((response) => response.json()),
    ])
      .then(([settingsBody, budgetBody]) => {
        if (cancelled) return;
        if (!settingsBody.success) throw new Error(apiError(settingsBody, 'Chargement impossible'));
        if (!budgetBody.success) throw new Error(apiError(budgetBody, 'Charges indisponibles'));
        setSettings(settingsBody.data);
        setCategories(budgetBody.data.categories);
        setLines(budgetBody.data.lines || []);
      })
      .catch((error) => {
        if (!cancelled) setMessage(error.message || 'Chargement impossible');
      });
    return () => {
      cancelled = true;
    };
  }, [year]);

  const addLines = async (
    submitted: Array<{ account: string; accountLabel: string; amount: number }>,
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
        lines: submitted,
      }),
    });
    const body = await response.json();
    if (!response.ok || !body.success) throw new Error(apiError(body, 'Enregistrement impossible'));
    const submittedYear = options?.year ?? year;
    if (submittedYear === year) await loadBudgetLines(year);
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
    const confirmed = window.confirm(`Remplacer les charges de ${importYear} par ce fichier ?`);
    if (!confirmed) {
      event.target.value = '';
      return;
    }
    setImportingExpenses(true);
    setMessage(`Import en cours pour ${importYear}…`);
    try {
      const imported = await readExpenseFile(file);
      if (!imported.length) throw new Error('Aucune charge à importer après la première ligne.');
      const body = await addLines(imported, {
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

  const removeLines = async (ids: number[], label: string) => {
    if (!window.confirm(`Supprimer ${label} ?`)) return;
    await Promise.all(ids.map((id) => apiFetch(`/api/budget/lines/${id}?year=${year}`, { method: 'DELETE' })));
    await loadBudgetLines(year);
    setMessage('Charge supprimée.');
  };

  const updateNumber = (key: keyof BudgetSettings, value: string) => {
    setSettings((current) => current && ({ ...current, [key]: Number(value) }));
  };

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    const response = await apiFetch('/api/budget/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ year, ...settings }),
    });
    const body = await response.json();
    setMessage(response.ok && body.success ? 'Paramètres Budget enregistrés.' : body.error || 'Erreur');
  };

  return (
    <SettingsPanelLayout title="Budget" onBack={onBack}>
      <p className="settings-description">
        Paramètres annuels des salaires, charges et avantages.
      </p>
      <label className="budget-settings-year">
        Année
        <input
          type="number"
          min={2000}
          max={2100}
          value={year}
          onChange={(e) => {
            const nextYear = Number(e.target.value);
            setYear(nextYear);
            setImportYear(nextYear);
          }}
        />
      </label>
      {settings && (
        <form className="budget-settings-form" onSubmit={save}>
          <label>
            Taux de charges patronales (%)
            <input type="number" min={0} max={100} step="0.01" value={settings.employerContributionRate} onChange={(e) => updateNumber('employerContributionRate', e.target.value)} />
            <small>Indiqué dans le résumé du budget.</small>
          </label>
          <label>
            Taux de charges salariales (%)
            <input type="number" min={0} max={100} step="0.01" value={settings.employeeContributionRate} onChange={(e) => updateNumber('employeeContributionRate', e.target.value)} />
            <small>Utilisé pour l’estimation informative du salaire net, sans doubler une charge employeur.</small>
          </label>
          <label>
            Taux de prime de vacances (%)
            <input type="number" min={0} max={100} step="0.01" value={settings.vacationBonusRate} onChange={(e) => updateNumber('vacationBonusRate', e.target.value)} />
            <small>Prime conventionnelle ajoutée en juin, égale au taux appliqué au salaire brut mensuel total de ce mois.</small>
          </label>
          <label>
            Taux utilisé pour les charges sociales (%)
            <input type="number" min={0} max={100} step="0.01" value={settings.socialTaxRate} onChange={(e) => updateNumber('socialTaxRate', e.target.value)} />
            <small>Charges sociales = salaires bruts mensuels × ce taux.</small>
          </label>
          <label>
            Ticket restaurant employeur unitaire (€)
            <input type="number" min={0} step="0.01" value={settings.employerMealTicketAmount} onChange={(e) => updateNumber('employerMealTicketAmount', e.target.value)} />
            <small>Montant × effectif mensuel × 20 tickets.</small>
          </label>
          <label className="budget-settings-check">
            <input type="checkbox" checked={settings.showEmbeddedRevenue} onChange={(e) => setSettings({ ...settings, showEmbeddedRevenue: e.target.checked })} />
            Afficher la ligne CA embarqué
          </label>
          <button type="submit" className="sync-button sync-button--sync">Enregistrer</button>
        </form>
      )}

      <section className="budget-entry-panel" aria-label="Charges prévisionnelles">
        <h2>Charges prévisionnelles</h2>
        <form onSubmit={submitLine} className="budget-entry-form">
          <select value={month} onChange={(e) => setMonth(Number(e.target.value))} aria-label="Mois">
            {MONTHS.map((label, index) => <option value={index + 1} key={label}>{label}</option>)}
          </select>
          <select
            value={category}
            onChange={(e) => setCategory(e.target.value as CategoryKey)}
            aria-label="Catégorie"
            disabled={!categories}
          >
            {categories && (Object.keys(categories) as CategoryKey[]).map((key) => (
              <option value={key} key={key}>{categories[key]}</option>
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
        {categories && lines.length > 0 && (
          <div className="budget-lines">
            {groupExpenseLines(lines).map((line) => (
              <div key={line.ids.join('-')}>
                <span>
                  {line.months.length === 12
                    ? 'Janvier à décembre'
                    : line.months.map((lineMonth) => MONTHS[lineMonth - 1]).join(', ')}
                  {' · '}
                  {categories[line.category]} · {line.account} {line.accountLabel}
                </span>
                <strong>{euro(line.amount)} / mois</strong>
                <button
                  type="button"
                  onClick={() => void removeLines(line.ids, line.accountLabel || line.account)}
                  aria-label={`Supprimer ${line.accountLabel}`}
                >
                  ×
                </button>
              </div>
            ))}
          </div>
        )}
      </section>
      {message && <div className="sync-result">{message}</div>}
    </SettingsPanelLayout>
  );
};

export default SettingsBudgetPanel;
