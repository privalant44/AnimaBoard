import React, { useEffect, useMemo, useRef, useState } from 'react';
import { apiFetch } from '../../api';

const DAY_BASIS = 214;

interface ResourceDraft {
  id: number;
  name: string;
  typeLabel: string;
  stateLabel: string;
  percent: string;
  targetTjm: string;
}

interface EditorPayload {
  dayBasis?: number;
  resources?: Array<{
    id: number;
    name: string;
    typeLabel?: string;
    stateLabel?: string;
    percent?: number | null;
    targetTjm?: number | null;
  }>;
}

function apiError(body: { error?: string; errorDetail?: string; message?: string }, fallback: string) {
  return body.errorDetail || body.message || body.error || fallback;
}

function euro(value: number) {
  return value.toLocaleString('fr-FR', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 });
}

function parseDecimal(value: string) {
  const number = Number(value.trim().replace(/\s/g, '').replace(',', '.'));
  return Number.isFinite(number) ? number : null;
}

function billableDays(percent: string) {
  const rate = parseDecimal(percent);
  if (rate == null || rate <= 0) return 0;
  return Math.round(DAY_BASIS * (Math.min(rate, 100) / 100) * 100) / 100;
}

function daysLabel(value: number) {
  return value.toLocaleString('fr-FR', { maximumFractionDigits: 1 });
}

function toDrafts(payload: EditorPayload): ResourceDraft[] {
  return (payload.resources || []).map((item) => ({
    id: item.id,
    name: item.name,
    typeLabel: item.typeLabel || '',
    stateLabel: item.stateLabel || '',
    percent: item.percent != null ? String(item.percent) : '',
    targetTjm: item.targetTjm != null ? String(item.targetTjm) : '',
  }));
}

function snapshot(resources: ResourceDraft[]) {
  return JSON.stringify(
    resources
      .map((item) => ({
        id: item.id,
        percent: item.percent.trim().replace(',', '.'),
        targetTjm: item.targetTjm.trim().replace(',', '.'),
      }))
      .sort((left, right) => left.id - right.id)
  );
}

function lineAmount(percent: string, targetTjm: string) {
  const days = billableDays(percent);
  const rate = parseDecimal(targetTjm);
  if (rate == null || rate < 0 || days <= 0) return null;
  return days * rate;
}

const ProductionPotentialPanel: React.FC<{
  year: number;
  onDirtyChange: (dirty: boolean) => void;
  onBusyChange: (busy: boolean) => void;
  onSaved: (message: string) => void;
}> = ({ year, onDirtyChange, onBusyChange, onSaved }) => {
  const [resources, setResources] = useState<ResourceDraft[]>([]);
  const [baseline, setBaseline] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const yearRef = useRef(year);
  yearRef.current = year;

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    setBaseline(null);
    apiFetch(`/api/budget/production-potential?year=${year}`)
      .then(async (response) => {
        const body = await response.json();
        if (!response.ok || !body.success) {
          throw new Error(apiError(body, 'Potentiel de production indisponible'));
        }
        return body.data as EditorPayload;
      })
      .then((data) => {
        if (cancelled || yearRef.current !== year) return;
        const nextResources = toDrafts(data);
        setResources(nextResources);
        setBaseline(snapshot(nextResources));
        setSearch('');
      })
      .catch((loadError) => {
        if (cancelled || yearRef.current !== year) return;
        setResources([]);
        setError(loadError instanceof Error ? loadError.message : 'Potentiel de production indisponible');
      })
      .finally(() => {
        if (!cancelled && yearRef.current === year) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [year]);

  const dirty = baseline != null && snapshot(resources) !== baseline;
  useEffect(() => {
    onDirtyChange(dirty);
  }, [dirty, onDirtyChange]);
  useEffect(() => {
    onBusyChange(loading || saving);
  }, [loading, saving, onBusyChange]);

  const rows = useMemo(() => {
    const query = search.trim().toLocaleLowerCase('fr');
    return resources.filter((item) => {
      if (!query) return true;
      return `${item.name} ${item.typeLabel} ${item.stateLabel}`.toLocaleLowerCase('fr').includes(query);
    });
  }, [resources, search]);
  const totals = resources.reduce(
    (sum, item) => {
      const days = billableDays(item.percent);
      const amount = lineAmount(item.percent, item.targetTjm);
      return {
        days: Math.round((sum.days + days) * 100) / 100,
        amount: amount == null ? sum.amount : sum.amount + amount,
        valued: sum.valued || amount != null,
      };
    },
    { days: 0, amount: 0, valued: false }
  );
  const totalAmount = totals.valued ? Math.round(totals.amount * 100) / 100 : null;

  const save = async () => {
    const targetYear = yearRef.current;
    setSaving(true);
    setError('');
    try {
      const response = await apiFetch(`/api/budget/production-potential?year=${targetYear}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          resources: resources.map((item) => ({
            resourceId: item.id,
            percent: item.percent,
            targetTjm: item.targetTjm,
          })),
        }),
      });
      const body = await response.json();
      if (!response.ok || !body.success) {
        throw new Error(apiError(body, 'Enregistrement impossible'));
      }
      if (yearRef.current !== targetYear) return;
      const data = body.data as EditorPayload;
      const nextResources = toDrafts(data);
      setResources(nextResources);
      setBaseline(snapshot(nextResources));
      onSaved(`Potentiel de production ${targetYear} enregistré.`);
    } catch (saveError) {
      if (yearRef.current === targetYear) {
        setError(saveError instanceof Error ? saveError.message : 'Enregistrement impossible');
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <div className="budget-settings-section-head">
        <div>
          <h2>Potentiel de production</h2>
          <p className="budget-help">
            Base de {DAY_BASIS} jours travaillés. Jours facturés = {DAY_BASIS} × % de temps facturable.
            CA potentiel = jours facturés × TJM cible de la personne. Le total est affiché dans le pilotage.
          </p>
        </div>
        <div className="budget-settings-head-actions">
          <button
            type="button"
            className="budget-settings-primary"
            onClick={() => void save()}
            disabled={loading || saving || !dirty}
          >
            {saving ? 'Enregistrement…' : 'Enregistrer'}
          </button>
          {dirty && <span className="budget-settings-dirty">Modifications non enregistrées</span>}
        </div>
      </div>
      {loading && <p className="budget-help">Chargement…</p>}
      {error && (
        <p className="budget-structure-error" role="alert">
          {error}
        </p>
      )}
      {!loading && !error && (
        <>
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Rechercher une personne"
            aria-label="Rechercher une personne"
          />
          <div className="budget-charge-table-wrap">
            <table className="budget-charge-table">
              <thead>
                <tr>
                  <th>Consultant interne / directeur</th>
                  <th className="is-num">% temps facturable</th>
                  <th className="is-num">Jours facturés</th>
                  <th className="is-num">TJM cible</th>
                  <th className="is-num">CA potentiel</th>
                </tr>
              </thead>
              <tbody>
                {rows.length === 0 && (
                  <tr>
                    <td colSpan={5}>Aucune personne ne correspond.</td>
                  </tr>
                )}
                {rows.map((item) => {
                  const days = billableDays(item.percent);
                  const amount = lineAmount(item.percent, item.targetTjm);
                  return (
                    <tr key={item.id}>
                      <th scope="row">
                        <strong>{item.name}</strong>
                        <small className="budget-settings-note">
                          {' '}
                          · {[item.typeLabel, item.stateLabel].filter(Boolean).join(' · ')}
                        </small>
                      </th>
                      <td className="is-num">
                        <input
                          className="budget-production-percent"
                          type="number"
                          min={0}
                          max={100}
                          step="0.01"
                          inputMode="decimal"
                          value={item.percent}
                          disabled={saving}
                          aria-label={`Pourcentage de temps facturable pour ${item.name}`}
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
                      </td>
                      <td className="is-num">{daysLabel(days)}</td>
                      <td className="is-num">
                        <input
                          className="budget-production-percent"
                          type="number"
                          min={0}
                          max={100000}
                          step="0.01"
                          inputMode="decimal"
                          value={item.targetTjm}
                          disabled={saving}
                          aria-label={`TJM cible pour ${item.name}`}
                          onChange={(event) =>
                            setResources((current) =>
                              current.map((resource) =>
                                resource.id === item.id
                                  ? { ...resource, targetTjm: event.target.value }
                                  : resource
                              )
                            )
                          }
                        />
                      </td>
                      <td className="is-num">{amount == null ? '—' : euro(amount)}</td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr>
                  <th scope="row">Total {year}</th>
                  <td />
                  <td className="is-num">{daysLabel(totals.days)}</td>
                  <td />
                  <td className="is-num">{totalAmount == null ? '—' : euro(totalAmount)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        </>
      )}
    </>
  );
};

export default ProductionPotentialPanel;
