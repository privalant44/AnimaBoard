import React, { useEffect, useMemo, useRef, useState } from 'react';
import { apiFetch } from '../../api';

interface ResourceDraft {
  id: number;
  name: string;
  typeLabel: string;
  stateLabel: string;
  grossMonthlySalary: number;
  excluded: boolean;
  selected: boolean;
  percent: string;
}

interface AccountDraft {
  account: string;
  accountLabel: string;
  postLabel: string;
  selected: boolean;
}

interface EditorPayload {
  resources?: Array<{
    id: number;
    name: string;
    typeLabel?: string;
    stateLabel?: string;
    grossMonthlySalary?: number;
    excluded?: boolean;
    selected?: boolean;
    percent?: number | null;
  }>;
  accounts?: Array<{
    account: string;
    accountLabel?: string;
    postLabel?: string;
    selected?: boolean;
  }>;
}

const DISCARD_MESSAGE =
  'Abandonner les modifications non enregistrées des frais de structure ?';

function apiError(body: { error?: string; errorDetail?: string; message?: string }, fallback: string) {
  return body.errorDetail || body.message || body.error || fallback;
}

function euro(value: number) {
  return value.toLocaleString('fr-FR', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 });
}

function toResourceDrafts(payload: EditorPayload): ResourceDraft[] {
  return (payload.resources || []).map((item) => ({
    id: item.id,
    name: item.name,
    typeLabel: item.typeLabel || '',
    stateLabel: item.stateLabel || '',
    grossMonthlySalary: Number(item.grossMonthlySalary) || 0,
    excluded: Boolean(item.excluded),
    selected: Boolean(item.selected),
    percent: item.selected && item.percent != null ? String(item.percent) : '',
  }));
}

function toAccountDrafts(payload: EditorPayload): AccountDraft[] {
  return (payload.accounts || []).map((item) => ({
    account: item.account,
    accountLabel: item.accountLabel || item.account,
    postLabel: item.postLabel || '',
    selected: Boolean(item.selected),
  }));
}

function selectionSnapshot(resources: ResourceDraft[], accounts: AccountDraft[]) {
  return JSON.stringify({
    resources: resources
      .filter((item) => item.selected)
      .map((item) => ({
        id: item.id,
        percent: item.percent.trim().replace(',', '.'),
      }))
      .sort((left, right) => left.id - right.id),
    accounts: accounts
      .filter((item) => item.selected)
      .map((item) => item.account)
      .sort(),
  });
}

const StructureCostsDialog: React.FC<{
  year: number;
  onClose: () => void;
  onYearChange: (year: number) => void;
  onDirtyChange: (dirty: boolean) => void;
  onBusyChange: (busy: boolean) => void;
  onSaved: (message: string) => void;
  embedded?: boolean;
}> = ({ year, onClose, onYearChange, onDirtyChange, onBusyChange, onSaved, embedded = false }) => {
  const [resources, setResources] = useState<ResourceDraft[]>([]);
  const [accounts, setAccounts] = useState<AccountDraft[]>([]);
  const [baseline, setBaseline] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [loadedYear, setLoadedYear] = useState<number | null>(null);
  const [resourcesOpen, setResourcesOpen] = useState(true);
  const [accountsOpen, setAccountsOpen] = useState(true);
  const selectAllRef = useRef<HTMLInputElement>(null);
  const yearRef = useRef(year);
  yearRef.current = year;

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    setBaseline(null);
    setLoadedYear(null);
    apiFetch(`/api/budget/structure-costs?year=${year}`)
      .then(async (response) => {
        const body = await response.json();
        if (!response.ok || !body.success) {
          throw new Error(apiError(body, 'Frais de structure indisponibles'));
        }
        return body.data as EditorPayload;
      })
      .then((data) => {
        if (cancelled || yearRef.current !== year) return;
        const nextResources = toResourceDrafts(data);
        const nextAccounts = toAccountDrafts(data);
        setResources(nextResources);
        setAccounts(nextAccounts);
        setBaseline(selectionSnapshot(nextResources, nextAccounts));
        setSearch('');
        setLoadedYear(year);
      })
      .catch((loadError) => {
        if (cancelled || yearRef.current !== year) return;
        setResources([]);
        setAccounts([]);
        setError(loadError instanceof Error ? loadError.message : 'Frais de structure indisponibles');
      })
      .finally(() => {
        if (!cancelled && yearRef.current === year) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [year]);

  const dirty = baseline != null && selectionSnapshot(resources, accounts) !== baseline;

  useEffect(() => {
    onDirtyChange(dirty);
  }, [dirty, onDirtyChange]);

  useEffect(() => {
    onBusyChange(saving);
    return () => onBusyChange(false);
  }, [saving, onBusyChange]);

  useEffect(() => {
    if (!selectAllRef.current) return;
    const selectedCount = accounts.filter((item) => item.selected).length;
    selectAllRef.current.indeterminate = selectedCount > 0 && selectedCount < accounts.length;
  }, [accounts, accountsOpen]);

  useEffect(() => {
    if (embedded) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || saving) return;
      if (dirty && !window.confirm(DISCARD_MESSAGE)) return;
      onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [dirty, embedded, onClose, saving]);

  const visibleResources = useMemo(() => {
    const query = search.trim().toLocaleLowerCase('fr');
    if (!query) return resources;
    return resources.filter((item) =>
      `${item.name} ${item.typeLabel} ${item.stateLabel}`.toLocaleLowerCase('fr').includes(query)
    );
  }, [resources, search]);

  const allAccountsSelected = accounts.length > 0 && accounts.every((item) => item.selected);
  const ready = !loading && loadedYear === year;

  const requestClose = () => {
    if (saving) return;
    if (dirty && !window.confirm(DISCARD_MESSAGE)) return;
    onClose();
  };

  const changeYear = (nextYear: number) => {
    if (!Number.isInteger(nextYear) || nextYear < 2000 || nextYear > 2100 || nextYear === year) return;
    if (dirty && !window.confirm(DISCARD_MESSAGE)) return;
    onYearChange(nextYear);
  };

  const toggleResource = (id: number, selected: boolean) => {
    setResources((current) =>
      current.map((item) => {
        if (item.id !== id) return item;
        return {
          ...item,
          selected,
          percent: selected && item.percent.trim() === '' ? '100' : item.percent,
        };
      })
    );
  };

  const save = async () => {
    const targetYear = loadedYear;
    if (targetYear == null || saving) return;
    const invalid = resources.find((item) => {
      if (!item.selected) return false;
      const percent = Number(item.percent.replace(',', '.'));
      return !Number.isFinite(percent) || percent < 0 || percent > 100;
    });
    if (invalid) {
      setError(`Indiquez un pourcentage entre 0 et 100 pour ${invalid.name}.`);
      return;
    }
    setSaving(true);
    setError('');
    try {
      const response = await apiFetch(`/api/budget/structure-costs?year=${targetYear}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          year: targetYear,
          resources: resources
            .filter((item) => item.selected)
            .map((item) => ({
              resourceId: item.id,
              percent: Number(item.percent.replace(',', '.')),
            })),
          accounts: accounts
            .filter((item) => item.selected)
            .map((item) => ({
              account: item.account,
              accountLabel: item.accountLabel,
              postLabel: item.postLabel,
            })),
        }),
      });
      const body = await response.json();
      if (!response.ok || !body.success) {
        throw new Error(apiError(body, 'Enregistrement impossible'));
      }
      if (yearRef.current !== targetYear) return;
      const nextResources = toResourceDrafts(body.data || {});
      const nextAccounts = toAccountDrafts(body.data || {});
      setResources(nextResources);
      setAccounts(nextAccounts);
      setBaseline(selectionSnapshot(nextResources, nextAccounts));
      onSaved(`Frais de structure ${targetYear} enregistrés.`);
    } catch (saveError) {
      if (yearRef.current === targetYear) {
        setError(saveError instanceof Error ? saveError.message : 'Enregistrement impossible');
      }
    } finally {
      setSaving(false);
    }
  };

  const editor = (
    <>
      {!embedded && (
        <header className="budget-structure-dialog-header">
          <h2 id="budget-structure-title">Frais de structure</h2>
          <label className="budget-structure-year">
            Année
            <input
              type="number"
              min={2000}
              max={2100}
              value={year}
              disabled={saving}
              aria-label="Année des frais de structure"
              onChange={(event) => changeYear(Number(event.target.value))}
            />
          </label>
          <button type="button" className="budget-structure-close" onClick={requestClose} aria-label="Fermer">
            ×
          </button>
        </header>
      )}
      <div className="budget-structure-dialog-body">
          <p className="budget-help">
            Cochez les ressources retenues pour {year} et le pourcentage de leur salaire brut.
            Une ressource non cochée compte pour 0.
          </p>
          <details>
            <summary>Règles de calcul</summary>
            <p className="budget-help">
              Les frais de {year} sont distincts de ceux des autres années.
              Seules les ressources internes au statut Staff, ou de type directeur, sont proposées,
              y compris si elles sont sorties.
              Le brut est celui en vigueur en fin de mois, sinon le brut affiché.
              La prime de vacances et les charges sociales restent hors indicateur.
            </p>
          </details>
          {loading && <p className="budget-help">Chargement…</p>}
          {error && (
            <p className="budget-structure-error" role="alert">
              {error}
            </p>
          )}
          {ready && (
            <>
              <section aria-label="Ressources des frais de structure">
                <h3>
                  <button
                    type="button"
                    className="budget-group-toggle"
                    aria-expanded={resourcesOpen}
                    aria-controls="budget-structure-resources-panel"
                    aria-label={`${resourcesOpen ? 'Replier' : 'Déplier'} les ressources`}
                    onClick={() => setResourcesOpen((open) => !open)}
                  >
                    <span className={`budget-quarter-arrow${resourcesOpen ? ' is-open' : ''}`} aria-hidden>
                      ▶
                    </span>
                    Ressources
                  </button>
                </h3>
                {resourcesOpen && (
                  <div id="budget-structure-resources-panel">
                    <input
                      value={search}
                      onChange={(event) => setSearch(event.target.value)}
                      placeholder="Rechercher une ressource"
                      aria-label="Rechercher une ressource"
                    />
                    {visibleResources.length === 0 ? (
                      <p className="budget-help">Aucune ressource ne correspond.</p>
                    ) : (
                      <ul className="budget-structure-list">
                        {visibleResources.map((item) => (
                          <li key={item.id}>
                            <label>
                              <input
                                type="checkbox"
                                checked={item.selected}
                                onChange={(event) => toggleResource(item.id, event.target.checked)}
                                aria-label={`Inclure ${item.name}`}
                              />
                              <span>
                                <strong>{item.name}</strong>
                                <small>
                                  {[item.typeLabel, item.stateLabel].filter(Boolean).join(' · ')}
                                  {item.grossMonthlySalary
                                    ? ` · ${euro(item.grossMonthlySalary)} brut`
                                    : ' · brut non renseigné'}
                                  {item.excluded ? ' · exclu du calcul' : ''}
                                </small>
                              </span>
                            </label>
                            <input
                              type="number"
                              min={0}
                              max={100}
                              step="0.01"
                              inputMode="decimal"
                              value={item.percent}
                              disabled={!item.selected}
                              aria-label={`Pourcentage pour ${item.name}`}
                              onChange={(event) =>
                                setResources((current) =>
                                  current.map((resource) =>
                                    resource.id === item.id
                                      ? { ...resource, percent: event.target.value }
                                      : resource
                                  )
                                )
                              }
                            />
                            <span className="budget-structure-percent">%</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </section>
              <section aria-label="Comptes externes des frais de structure">
                <h3>
                  <button
                    type="button"
                    className="budget-group-toggle"
                    aria-expanded={accountsOpen}
                    aria-controls="budget-structure-accounts-panel"
                    aria-label={`${accountsOpen ? 'Replier' : 'Déplier'} les comptes de charges externes`}
                    onClick={() => setAccountsOpen((open) => !open)}
                  >
                    <span className={`budget-quarter-arrow${accountsOpen ? ' is-open' : ''}`} aria-hidden>
                      ▶
                    </span>
                    Comptes de charges externes
                  </button>
                </h3>
                {accountsOpen && (
                  <div id="budget-structure-accounts-panel">
                    <p className="budget-help">
                      Comptes présents sur les charges du budget {year}, et ceux déjà éligibles.
                      Décochez ceux qui ne doivent pas entrer dans l’indicateur.
                    </p>
                    {accounts.length === 0 ? (
                      <p className="budget-help">Aucun compte de charge externe pour cette année.</p>
                    ) : (
                      <>
                        <label className="budget-structure-select-all">
                          <input
                            ref={selectAllRef}
                            type="checkbox"
                            checked={allAccountsSelected}
                            onChange={(event) => {
                              const selected = event.target.checked;
                              setAccounts((current) => current.map((item) => ({ ...item, selected })));
                            }}
                          />
                          Tout sélectionner
                        </label>
                        <ul className="budget-structure-list budget-structure-accounts">
                          {accounts.map((item) => (
                            <li key={item.account}>
                              <label>
                                <input
                                  type="checkbox"
                                  checked={item.selected}
                                  aria-label={`${item.account} ${item.accountLabel}`}
                                  onChange={(event) => {
                                    const selected = event.target.checked;
                                    setAccounts((current) =>
                                      current.map((account) =>
                                        account.account === item.account ? { ...account, selected } : account
                                      )
                                    );
                                  }}
                                />
                                <span className="budget-structure-account-line">
                                  <strong>{item.account}</strong> {item.accountLabel}
                                  {item.postLabel ? <small> · {item.postLabel}</small> : null}
                                </span>
                              </label>
                            </li>
                          ))}
                        </ul>
                      </>
                    )}
                  </div>
                )}
              </section>
            </>
          )}
        </div>
        <footer className="budget-structure-dialog-footer">
          {!embedded && (
            <button type="button" className="budget-structure-secondary" onClick={requestClose} disabled={saving}>
              Fermer
            </button>
          )}
          <button
            type="button"
            className="sync-button sync-button--sync"
            onClick={() => void save()}
            disabled={!ready || saving}
          >
            {saving ? 'Enregistrement…' : 'Enregistrer'}
          </button>
        </footer>
    </>
  );

  if (embedded) {
    return (
      <section className="budget-structure-embedded" aria-label="Frais de structure">
        {editor}
      </section>
    );
  }

  return (
    <div className="budget-structure-overlay" onClick={requestClose}>
      <div
        className="budget-structure-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="budget-structure-title"
        onClick={(event) => event.stopPropagation()}
      >
        {editor}
      </div>
    </div>
  );
};

export default StructureCostsDialog;
