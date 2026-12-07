import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { readSheet } from 'read-excel-file/browser';
import { apiFetch } from '../../api';
import SettingsPanelLayout from './SettingsPanelLayout';
import StructureCostsDialog from './StructureCostsDialog';
import ProductionPotentialPanel from './ProductionPotentialPanel';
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

type Notice = { text: string; tone: 'info' | 'success' | 'error' };

type HypothesisKey =
  | 'employerContributionRate'
  | 'employeeContributionRate'
  | 'vacationBonusRate'
  | 'socialTaxRate'
  | 'employerMealTicketAmount';

const HYPOTHESES: Array<{
  key: HypothesisKey;
  label: string;
  unit: string;
  hint: string;
  max?: number;
}> = [
  {
    key: 'employerContributionRate',
    label: 'Charges patronales',
    unit: '%',
    hint: 'Indiqué dans le résumé du budget.',
    max: 100,
  },
  {
    key: 'employeeContributionRate',
    label: 'Charges salariales',
    unit: '%',
    hint: 'Estimation du salaire net. N’est pas ajouté aux charges employeur.',
    max: 100,
  },
  {
    key: 'vacationBonusRate',
    label: 'Prime de vacances',
    unit: '%',
    hint: 'Ajoutée en juin : taux × salaire brut mensuel total de ce mois.',
    max: 100,
  },
  {
    key: 'socialTaxRate',
    label: 'Charges sociales',
    unit: '%',
    hint: 'Salaires bruts mensuels × ce taux.',
    max: 100,
  },
  {
    key: 'employerMealTicketAmount',
    label: 'Ticket restaurant employeur',
    unit: '€',
    hint: 'Montant × effectif du mois × 20 tickets.',
  },
];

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

function formatPeriod(months: number[]) {
  const sorted = Array.from(new Set(months)).sort((left, right) => left - right);
  if (sorted.length === 12) return 'Toute l’année';
  const contiguous = sorted.every((month, index) => index === 0 || month === sorted[index - 1] + 1);
  if (contiguous && sorted.length > 1) {
    return `${MONTHS[sorted[0] - 1]} – ${MONTHS[sorted[sorted.length - 1] - 1]}`;
  }
  return sorted.map((month) => MONTHS[month - 1]).join(', ');
}

function lineTotal(line: ExpenseLineGroup) {
  return line.amount * line.months.length;
}

function sameSettings(left: BudgetSettings, right: BudgetSettings) {
  return (
    HYPOTHESES.every((field) => left[field.key] === right[field.key]) &&
    left.showEmbeddedRevenue === right.showEmbeddedRevenue &&
    left.rexRate === right.rexRate
  );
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
  const [yearDraft, setYearDraft] = useState(String(startingYear));
  const [settings, setSettings] = useState<BudgetSettings | null>(null);
  const [baseline, setBaseline] = useState<BudgetSettings | null>(null);
  const [categories, setCategories] = useState<Record<CategoryKey, string> | null>(null);
  const [lines, setLines] = useState<ExpenseLine[]>([]);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [loading, setLoading] = useState(true);
  const [savingSettings, setSavingSettings] = useState(false);
  const [month, setMonth] = useState(1);
  const [category, setCategory] = useState<CategoryKey>('external_purchases');
  const [account, setAccount] = useState('');
  const [accountLabel, setAccountLabel] = useState('');
  const [amount, setAmount] = useState('');
  const [repeatRemainingYear, setRepeatRemainingYear] = useState(false);
  const [importYear, setImportYear] = useState(startingYear);
  const [importingExpenses, setImportingExpenses] = useState(false);
  const [structureDirty, setStructureDirty] = useState(false);
  const [structureBusy, setStructureBusy] = useState(false);
  const [productionDirty, setProductionDirty] = useState(false);
  const [productionBusy, setProductionBusy] = useState(false);
  const [lineQuery, setLineQuery] = useState('');
  const [tab, setTab] = useState<'hypotheses' | 'charges' | 'structure' | 'production'>('hypotheses');
  const [composerOpen, setComposerOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);

  const loadBudgetLines = useCallback(async (targetYear: number) => {
    const response = await apiFetch(`/api/budget?year=${targetYear}`);
    const body = await response.json();
    if (!response.ok || !body.success) throw new Error(apiError(body, 'Charges indisponibles'));
    setCategories(body.data.categories);
    setLines(body.data.lines || []);
  }, []);

  useEffect(() => {
    setYearDraft(String(year));
  }, [year]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setSettings(null);
    setBaseline(null);
    setLines([]);
    Promise.all([
      apiFetch(`/api/budget/settings?year=${year}`).then((response) => response.json()),
      apiFetch(`/api/budget?year=${year}`).then((response) => response.json()),
    ])
      .then(([settingsBody, budgetBody]) => {
        if (cancelled) return;
        if (!settingsBody.success) throw new Error(apiError(settingsBody, 'Chargement impossible'));
        if (!budgetBody.success) throw new Error(apiError(budgetBody, 'Charges indisponibles'));
        setSettings(settingsBody.data);
        setBaseline(settingsBody.data);
        setCategories(budgetBody.data.categories);
        setLines(budgetBody.data.lines || []);
      })
      .catch((error) => {
        if (!cancelled) {
          setSettings(null);
          setBaseline(null);
          setNotice({ text: error.message || 'Chargement impossible', tone: 'error' });
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [year]);

  const dirty = Boolean(settings && baseline && !sameSettings(settings, baseline));

  const requestYear = (nextYear: number) => {
    if (!Number.isInteger(nextYear) || nextYear < 2000 || nextYear > 2100 || nextYear === year) return false;
    const pending = [
      dirty ? 'les hypothèses' : '',
      structureDirty ? 'les frais de structure' : '',
      productionDirty ? 'le potentiel de production' : '',
    ].filter(Boolean);
    if (
      pending.length > 0 &&
      !window.confirm(`Abandonner les modifications non enregistrées (${pending.join(' et ')}) ?`)
    ) {
      return false;
    }
    setStructureDirty(false);
    setProductionDirty(false);
    setNotice(null);
    setYear(nextYear);
    setImportYear(nextYear);
    setLineQuery('');
    return true;
  };

  const selectTab = (next: 'hypotheses' | 'charges' | 'structure' | 'production') => {
    if (next === tab) return;
    if (tab === 'hypotheses' && dirty) {
      if (!window.confirm('Abandonner les modifications non enregistrées des hypothèses ?')) return;
      if (baseline) setSettings(baseline);
    }
    if (tab === 'structure' && structureDirty) {
      if (!window.confirm('Abandonner les modifications non enregistrées des frais de structure ?')) return;
      setStructureDirty(false);
    }
    if (tab === 'production' && productionDirty) {
      if (!window.confirm('Abandonner les modifications non enregistrées du potentiel de production ?')) return;
      setProductionDirty(false);
    }
    setTab(next);
  };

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
      setNotice({ text: `${body.inserted} ligne(s) ajoutée(s).`, tone: 'success' });
      setAccount('');
      setAccountLabel('');
      setAmount('');
    } catch (error) {
      setNotice({ text: error instanceof Error ? error.message : 'Erreur', tone: 'error' });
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
    setNotice(null);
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
      setNotice({
        text: `Import ${importYear} terminé : ${body.deleted || 0} ligne(s) supprimée(s), ${body.importedAccounts} compte(s) importés, ${body.excluded} ligne(s) ignorée(s).`,
        tone: 'success',
      });
    } catch (error) {
      setNotice({ text: error instanceof Error ? error.message : 'Import impossible', tone: 'error' });
    } finally {
      setImportingExpenses(false);
      event.target.value = '';
    }
  };

  const removeLines = async (ids: number[], label: string) => {
    if (!window.confirm(`Supprimer ${label} ?`)) return;
    await Promise.all(ids.map((id) => apiFetch(`/api/budget/lines/${id}?year=${year}`, { method: 'DELETE' })));
    await loadBudgetLines(year);
    setNotice({ text: 'Charge supprimée.', tone: 'success' });
  };

  const updateNumber = (key: HypothesisKey, value: string) => {
    setSettings((current) => current && ({ ...current, [key]: Number(value) }));
  };

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!settings || savingSettings) return;
    setSavingSettings(true);
    try {
      const response = await apiFetch('/api/budget/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...settings,
          year,
          showEmbeddedRevenue: settings.showEmbeddedRevenue === true,
        }),
      });
      const body = await response.json();
      if (response.ok && body.success) {
        const next = body.data || settings;
        setSettings(next);
        setBaseline(next);
        setNotice({ text: 'Paramètres Budget enregistrés.', tone: 'success' });
        return;
      }
      setNotice({ text: body.error || 'Erreur', tone: 'error' });
    } finally {
      setSavingSettings(false);
    }
  };

  const storedGroups = useMemo(() => groupExpenseLines(lines), [lines]);
  const storedTotal = storedGroups.reduce((sum, line) => sum + lineTotal(line), 0);

  const chargeGroups = useMemo(() => {
    const query = lineQuery.trim().toLocaleLowerCase('fr');
    const known = categories ? (Object.keys(categories) as CategoryKey[]) : [];
    const extras = storedGroups
      .map((line) => line.category)
      .filter((key) => !known.includes(key));
    const order = [...known, ...Array.from(new Set(extras))];
    return order
      .map((key) => {
        const label = categories?.[key] || key;
        const rows = storedGroups
          .filter((line) => {
            if (line.category !== key) return false;
            if (!query) return true;
            return `${line.account} ${line.accountLabel} ${label}`.toLocaleLowerCase('fr').includes(query);
          })
          .sort(
            (left, right) =>
              left.account.localeCompare(right.account, 'fr') ||
              left.accountLabel.localeCompare(right.accountLabel, 'fr')
          );
        return {
          key,
          label,
          rows,
          total: rows.reduce((sum, line) => sum + lineTotal(line), 0),
        };
      })
      .filter((group) => group.rows.length > 0);
  }, [categories, lineQuery, storedGroups]);

  const visiblePosts = chargeGroups.reduce((sum, group) => sum + group.rows.length, 0);
  const visibleTotal = chargeGroups.reduce((sum, group) => sum + group.total, 0);
  const storedPosts = storedGroups.length;

  return (
    <SettingsPanelLayout title="Budget" onBack={onBack}>
      <div className="budget-settings">
        <div className="budget-settings-intro">
          <p>
            {tab === 'hypotheses' && 'Règles de calcul de la masse salariale pour cet exercice.'}
            {tab === 'charges' && 'Charges saisies pour cet exercice. Salaires, prime et charges sociales restent calculés.'}
            {tab === 'structure' && 'Périmètre de l’indicateur : ressources et comptes de charges externes.'}
            {tab === 'production' && 'Capacité facturable des consultants internes et des directeurs pour cet exercice.'}
          </p>
          <div className="budget-year-stepper" role="group" aria-label="Exercice">
            <button
              type="button"
              aria-label="Année précédente"
              disabled={structureBusy || productionBusy || year <= 2000}
              onClick={() => requestYear(year - 1)}
            >
              ‹
            </button>
            <label>
              Année
              <input
                type="number"
                min={2000}
                max={2100}
                value={yearDraft}
                disabled={structureBusy || productionBusy}
                onChange={(event) => setYearDraft(event.target.value)}
                onBlur={() => {
                  if (!requestYear(Number(yearDraft))) setYearDraft(String(year));
                }}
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
              aria-label="Année suivante"
              disabled={structureBusy || productionBusy || year >= 2100}
              onClick={() => requestYear(year + 1)}
            >
              ›
            </button>
          </div>
        </div>

        <div className="budget-settings-tabs" role="tablist" aria-label="Réglages du budget">
          <button
            type="button"
            role="tab"
            id="budget-tab-hypotheses"
            aria-controls="budget-panel-hypotheses"
            aria-selected={tab === 'hypotheses'}
            className={tab === 'hypotheses' ? 'is-active' : ''}
            onClick={() => selectTab('hypotheses')}
          >
            Hypothèses
          </button>
          <button
            type="button"
            role="tab"
            id="budget-tab-charges"
            aria-controls="budget-panel-charges"
            aria-selected={tab === 'charges'}
            className={tab === 'charges' ? 'is-active' : ''}
            onClick={() => selectTab('charges')}
          >
            Charges
          </button>
          <button
            type="button"
            role="tab"
            id="budget-tab-structure"
            aria-controls="budget-panel-structure"
            aria-selected={tab === 'structure'}
            className={tab === 'structure' ? 'is-active' : ''}
            onClick={() => selectTab('structure')}
          >
            Frais de structure
          </button>
          <button
            type="button"
            role="tab"
            id="budget-tab-production"
            aria-controls="budget-panel-production"
            aria-selected={tab === 'production'}
            className={tab === 'production' ? 'is-active' : ''}
            onClick={() => selectTab('production')}
          >
            Potentiel de production
          </button>
        </div>

        {notice && (
          <div
            className={`budget-message budget-message--${notice.tone}`}
            role={notice.tone === 'error' ? 'alert' : 'status'}
          >
            {notice.text}
          </div>
        )}

        <section
          className="budget-settings-section"
          id="budget-panel-hypotheses"
          role="tabpanel"
          aria-labelledby="budget-tab-hypotheses"
          hidden={tab !== 'hypotheses'}
        >
          <div className="budget-settings-section-head">
            <div>
              <h2 id="budget-hypotheses-title">Hypothèses de calcul</h2>
            </div>
            {settings && (
              <div className="budget-settings-head-actions">
                <button
                  type="submit"
                  form="budget-hypotheses-form"
                  className="budget-settings-primary"
                  disabled={!dirty || savingSettings}
                  title={dirty ? 'Enregistrer les hypothèses' : 'Aucune modification à enregistrer'}
                >
                  {savingSettings ? 'Enregistrement…' : 'Enregistrer'}
                </button>
                {dirty && <span className="budget-settings-dirty">Modifications non enregistrées</span>}
              </div>
            )}
          </div>
          {loading && <p className="budget-help">Chargement des paramètres…</p>}
          {!loading && !settings && <p className="budget-help">Paramètres indisponibles pour {year}.</p>}
          {settings && (
            <form id="budget-hypotheses-form" onSubmit={save}>
              <div className="budget-hypothesis-grid">
                {HYPOTHESES.map((field) => (
                  <label className="budget-hypothesis" key={field.key}>
                    <span>
                      <strong>{field.label}</strong>
                      <small>{field.hint}</small>
                    </span>
                    <span className="budget-hypothesis-value">
                      <input
                        type="number"
                        min={0}
                        max={field.max}
                        step="0.01"
                        value={settings[field.key]}
                        aria-label={field.label}
                        onChange={(event) => updateNumber(field.key, event.target.value)}
                      />
                      <span className="budget-hypothesis-unit">{field.unit}</span>
                    </span>
                  </label>
                ))}
              </div>
              <div className="budget-settings-display">
                <p className="budget-settings-kicker">Affichage</p>
              <label className="budget-settings-toggle">
                <input
                  type="checkbox"
                  checked={settings.showEmbeddedRevenue}
                  onChange={(event) =>
                    setSettings({ ...settings, showEmbeddedRevenue: event.target.checked })
                  }
                />
                <span>
                  <strong>Afficher la ligne CA embarqué</strong>
                  <small>Masque ou affiche cette ligne dans les vues du budget. Le calcul n’est pas modifié.</small>
                </span>
              </label>
              </div>
            </form>
          )}
        </section>

        <section
          className="budget-settings-section"
          id="budget-panel-charges"
          role="tabpanel"
          aria-labelledby="budget-tab-charges"
          hidden={tab !== 'charges'}
        >
          <div className="budget-settings-section-head">
            <div>
              <h2 id="budget-charges-title">Charges prévisionnelles</h2>
              <p className="budget-settings-lead">
                {loading
                  ? `Chargement des charges ${year}…`
                  : storedPosts === 0
                    ? `Aucun poste saisi pour ${year}.`
                    : `${storedPosts} poste${storedPosts > 1 ? 's' : ''} · ${euro(storedTotal)} sur l’exercice.`}
              </p>
            </div>
            <div className="budget-settings-actions">
              <button
                type="button"
                className={`budget-inline-action${importOpen ? ' is-active' : ''}`}
                aria-expanded={importOpen}
                onClick={() => {
                  setImportOpen((open) => !open);
                  setComposerOpen(false);
                }}
              >
                Importer
              </button>
              <button
                type="button"
                className={`budget-inline-action${composerOpen ? ' is-active' : ''}`}
                aria-expanded={composerOpen}
                onClick={() => {
                  setComposerOpen((open) => !open);
                  setImportOpen(false);
                }}
              >
                Ajouter un poste
              </button>
              {storedPosts > 0 && (
                <label className="budget-charges-filter">
                  Filtrer
                  <input
                    value={lineQuery}
                    onChange={(event) => setLineQuery(event.target.value)}
                    placeholder="Compte ou libellé"
                    aria-label="Filtrer les charges"
                  />
                </label>
              )}
            </div>
          </div>

          {importOpen && (
            <div className="budget-import-panel">
              <p className="budget-settings-warning">
                Remplace toutes les charges de {importYear}, puis les reporte de janvier à décembre.
              </p>
              <div className="budget-import-controls">
                <label>
                  Année remplacée
                  <input
                    type="number"
                    min={2000}
                    max={2100}
                    value={importYear}
                    onChange={(event) => setImportYear(Number(event.target.value))}
                  />
                </label>
                <label
                  className={`budget-inline-action budget-import-button${importingExpenses ? ' is-disabled' : ''}`}
                  aria-disabled={importingExpenses}
                >
                  {importingExpenses ? 'Import en cours…' : 'Choisir un fichier'}
                  <input
                    type="file"
                    accept=".xlsx,.csv"
                    onChange={importFile}
                    disabled={importingExpenses}
                  />
                </label>
              </div>
              {importYear !== year && (
                <p className="budget-settings-note">
                  Cette année est différente de l’exercice affiché ({year}).
                </p>
              )}
              {importingExpenses && (
                <div className="budget-import-progress" role="status" aria-live="polite">
                  <progress aria-label="Import des charges en cours" />
                  <span>Import en cours pour {importYear}…</span>
                </div>
              )}
              <details>
                <summary>Format du fichier</summary>
                <p className="budget-help">
                  Les trois premières colonnes sont lues : compte, libellé, montant mensuel.
                  La première ligne est ignorée. Les montants vides ou nuls sont ignorés.
                  Les salaires, charges sociales et primes de vacances ne sont pas importés : ils sont calculés.
                </p>
              </details>
            </div>
          )}

          {composerOpen && (
          <form onSubmit={submitLine} className="budget-charge-composer">
            <label>
              Mois
              <select value={month} onChange={(event) => setMonth(Number(event.target.value))} aria-label="Mois">
                {MONTHS.map((label, index) => (
                  <option value={index + 1} key={label}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Catégorie
              <select
                value={category}
                onChange={(event) => setCategory(event.target.value as CategoryKey)}
                aria-label="Catégorie"
                disabled={!categories}
              >
                {categories &&
                  (Object.keys(categories) as CategoryKey[]).map((key) => (
                    <option value={key} key={key}>
                      {categories[key]}
                    </option>
                  ))}
              </select>
            </label>
            <label>
              Compte
              <input
                value={account}
                onChange={(event) => setAccount(event.target.value)}
                aria-label="Compte"
                autoComplete="off"
              />
            </label>
            <label>
              Libellé
              <input
                value={accountLabel}
                onChange={(event) => setAccountLabel(event.target.value)}
                aria-label="Libellé du compte"
                autoComplete="off"
                required
              />
            </label>
            <label>
              Montant mensuel
              <input
                value={amount}
                onChange={(event) => setAmount(event.target.value)}
                inputMode="decimal"
                aria-label="Montant mensuel en euros"
                autoComplete="off"
                required
              />
            </label>
            <label className="budget-charge-repeat" title="Crée la même ligne pour chaque mois jusqu’à décembre">
              <input
                type="checkbox"
                checked={repeatRemainingYear}
                onChange={(event) => setRepeatRemainingYear(event.target.checked)}
              />
              Jusqu’en décembre
            </label>
            <button type="submit" className="budget-settings-primary">
              Ajouter
            </button>
          </form>
          )}

          {!loading && storedPosts > 0 && visiblePosts === 0 && (
            <p className="budget-charge-empty">Aucun poste ne correspond à « {lineQuery.trim()} ».</p>
          )}
          {visiblePosts > 0 && (
            <div className="budget-charge-table-wrap">
              <table className="budget-charge-table">
                <caption className="budget-settings-sr">Charges prévisionnelles saisies pour {year}</caption>
                <thead>
                  <tr>
                    <th scope="col">Compte</th>
                    <th scope="col">Libellé</th>
                    <th scope="col">Période</th>
                    <th scope="col" className="is-num">Mensuel</th>
                    <th scope="col" className="is-num">Sur la période</th>
                    <th scope="col">
                      <span className="budget-settings-sr">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {chargeGroups.map((group) => (
                    <React.Fragment key={group.key}>
                      <tr className="budget-charge-group">
                        <th scope="rowgroup" colSpan={4}>
                          {group.label}
                          <span className="budget-settings-note">
                            {' '}
                            · {group.rows.length} poste{group.rows.length > 1 ? 's' : ''}
                          </span>
                        </th>
                        <td className="is-num">{euro(group.total)}</td>
                        <td />
                      </tr>
                      {group.rows.map((line) => (
                        <tr key={line.ids.join('-')}>
                          <th scope="row" className="budget-charge-account">
                            {line.account || '—'}
                          </th>
                          <td>{line.accountLabel}</td>
                          <td>{formatPeriod(line.months)}</td>
                          <td className="is-num">{euro(line.amount)}</td>
                          <td className="is-num">{euro(lineTotal(line))}</td>
                          <td>
                            <button
                              type="button"
                              className="budget-charge-remove"
                              onClick={() => void removeLines(line.ids, line.accountLabel || line.account)}
                            >
                              Retirer
                            </button>
                          </td>
                        </tr>
                      ))}
                    </React.Fragment>
                  ))}
                </tbody>
                <tfoot>
                  <tr>
                    <th scope="row" colSpan={4}>
                      Total affiché
                      {lineQuery.trim() ? ' (filtre actif)' : ''}
                    </th>
                    <td className="is-num">{euro(visibleTotal)}</td>
                    <td />
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
        </section>

        {tab === 'structure' && (
          <section
            className="budget-settings-section"
            id="budget-panel-structure"
            role="tabpanel"
            aria-labelledby="budget-tab-structure"
          >
            <StructureCostsDialog
              embedded
              year={year}
              onYearChange={(nextYear) => {
                if (!requestYear(nextYear) && nextYear !== year) return;
              }}
              onClose={() => selectTab('charges')}
              onDirtyChange={setStructureDirty}
              onBusyChange={setStructureBusy}
              onSaved={(message) => setNotice({ text: message, tone: 'success' })}
            />
          </section>
        )}

        {tab === 'production' && (
          <section
            className="budget-settings-section"
            id="budget-panel-production"
            role="tabpanel"
            aria-labelledby="budget-tab-production"
          >
            <ProductionPotentialPanel
              year={year}
              onDirtyChange={setProductionDirty}
              onBusyChange={setProductionBusy}
              onSaved={(message) => setNotice({ text: message, tone: 'success' })}
            />
          </section>
        )}
      </div>
    </SettingsPanelLayout>
  );
};

export default SettingsBudgetPanel;
