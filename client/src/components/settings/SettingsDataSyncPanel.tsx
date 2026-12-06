import React, { useState } from 'react';
import { readSheet } from 'read-excel-file/browser';
import { apiFetch, parseApiJson } from '../../api';
import { dispatchDataRefresh } from '../../dataRefresh';
import { useAuth } from '../../auth/AuthProvider';
import { PERMISSIONS } from '../../auth/roles';
import SettingsPanelLayout from './SettingsPanelLayout';
import '../Settings.css';

interface SettingsDataSyncPanelProps {
  onBack: () => void;
  onOpenBatchLogs?: () => void;
}

interface StepSummary {
  name: string;
  label: string;
  ok: boolean;
  count: number | null;
  unit?: string;
  extra?: string;
  error?: string;
  durationMs?: number | null;
}

interface SyncApiResponse {
  success?: boolean;
  message?: string;
  error?: string;
  errorDetail?: string;
  hint?: string;
}

function formatDuration(ms: number | null | undefined): string {
  if (ms == null) return '—';
  if (ms < 1000) return `${ms} ms`;
  const sec = Math.round(ms / 1000);
  if (sec < 60) return `${sec} s`;
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  return `${min} min ${rem} s`;
}

const SettingsDataSyncPanel: React.FC<SettingsDataSyncPanelProps> = ({ onBack, onOpenBatchLogs }) => {
  const auth = useAuth();
  const canRunBatch = !auth || auth.can(PERMISSIONS.OPS_SYNC);

  const [syncingResources, setSyncingResources] = useState(false);
  const [syncingDeliveries, setSyncingDeliveries] = useState(false);
  const [deliveriesStartId, setDeliveriesStartId] = useState('');
  const [deliveriesEndId, setDeliveriesEndId] = useState('');
  const [syncingTimesheets, setSyncingTimesheets] = useState(false);
  const [syncingAbsences, setSyncingAbsences] = useState(false);
  const [syncingBesoins, setSyncingBesoins] = useState(false);
  const [syncingDictionary, setSyncingDictionary] = useState(false);
  const [resettingTimesheets, setResettingTimesheets] = useState(false);
  const [runningBatch, setRunningBatch] = useState(false);
  const [importingSalaries, setImportingSalaries] = useState(false);
  const [salaryEffectiveDate, setSalaryEffectiveDate] = useState(() => {
    const now = new Date();
    const local = new Date(now.getTime() - now.getTimezoneOffset() * 60000);
    return local.toISOString().slice(0, 10);
  });
  const [runResult, setRunResult] = useState<{ success: boolean; message: string; steps?: StepSummary[] } | null>(null);
  const [syncResult, setSyncResult] = useState<{
    type: 'resources' | 'deliveries' | 'timesheets' | 'timesheets-reset' | 'absences' | 'dictionary' | 'besoins' | 'salaries' | null;
    success: boolean;
    message: string;
  } | null>(null);

  const getLast3MonthsRange = () => {
    const d = new Date();
    const endYear = d.getFullYear();
    const endMonth = d.getMonth() + 1;
    const end = `${endYear}-${String(endMonth).padStart(2, '0')}`;
    const startDate = new Date(endYear, endMonth - 1 - 2, 1);
    const startYear = startDate.getFullYear();
    const startMonth = startDate.getMonth() + 1;
    const start = `${startYear}-${String(startMonth).padStart(2, '0')}`;
    return { startMonth: start, endMonth: end };
  };

  const runBatch = async () => {
    if (
      !window.confirm(
        'Lancer le batch quotidien complet ? Cela peut prendre plusieurs minutes (Pennylane, ressources, prestations, projets, timesheets, besoins).'
      )
    ) {
      return;
    }
    setRunningBatch(true);
    setRunResult(null);
    setSyncResult(null);
    try {
      const res = await apiFetch('/api/batch-sync/run', { method: 'POST' });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.success) {
        setRunResult({
          success: true,
          message: `Batch terminé en ${formatDuration(data.durationMs)} (${data.stepSummaries?.length || 0} étapes).`,
          steps: data.stepSummaries,
        });
        dispatchDataRefresh();
      } else {
        const failedSteps = Array.isArray(data.stepSummaries)
          ? data.stepSummaries.filter((s: StepSummary) => !s.ok)
          : [];
        const failed = failedSteps.map((s: StepSummary) => s.label).join(', ');
        let message =
          data.error || data.errorMessage || `Échec du batch${failed ? ` (${failed})` : ''}.`;
        if (failedSteps.some((s: StepSummary) => String(s.error || '').includes('creation_date'))) {
          message +=
            ' Appliquez les migrations Supabase 20260615100000_deliveries_boond_dates.sql et 20260615110000_projects_boond_dates.sql.';
        }
        setRunResult({
          success: false,
          message,
          steps: data.stepSummaries,
        });
      }
    } catch (err) {
      setRunResult({
        success: false,
        message: err instanceof Error ? err.message : 'Erreur inconnue',
      });
    } finally {
      setRunningBatch(false);
    }
  };

  const syncDictionary = async () => {
    setSyncingDictionary(true);
    setSyncResult(null);

    try {
      const response = await apiFetch('/api/boondmanager/sync/dictionary', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });

      const data = await parseApiJson<SyncApiResponse>(response);

      if (response.ok && data.success) {
        setSyncResult({
          type: 'dictionary',
          success: true,
          message: data.message || 'Dictionnaire synchronisé',
        });
        dispatchDataRefresh();
      } else {
        const msg = (data.error || data.message) || 'Erreur lors de la synchronisation du dictionnaire';
        setSyncResult({ type: 'dictionary', success: false, message: msg });
      }
    } catch (err) {
      setSyncResult({
        type: 'dictionary',
        success: false,
        message: err instanceof Error ? err.message : 'Erreur inconnue (vérifiez que le serveur API tourne sur le port 3000)',
      });
    } finally {
      setSyncingDictionary(false);
    }
  };

  const syncResources = async () => {
    setSyncingResources(true);
    setSyncResult(null);

    try {
      const response = await apiFetch('/api/boondmanager/sync/resources', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
      });

      const data = await parseApiJson<SyncApiResponse>(response);

      if (response.ok && data.success) {
        setSyncResult({
          type: 'resources',
          success: true,
          message: data.message || 'Synchronisation réussie',
        });
        dispatchDataRefresh();
      } else {
        const msg = (data.error || data.message) || 'Erreur lors de la synchronisation';
        const detail = data.errorDetail ? ` — ${data.errorDetail}` : '';
        setSyncResult({
          type: 'resources',
          success: false,
          message: msg + detail,
        });
      }
    } catch (err) {
      setSyncResult({
        type: 'resources',
        success: false,
        message: err instanceof Error ? err.message : 'Erreur inconnue (vérifiez que le serveur API tourne sur le port 3000)',
      });
    } finally {
      setSyncingResources(false);
    }
  };

  const syncDeliveries = async () => {
    setSyncingDeliveries(true);
    setSyncResult(null);

    const startRaw = deliveriesStartId.trim();
    const endRaw = deliveriesEndId.trim();
    const hasStart = startRaw.length > 0;
    const hasEnd = endRaw.length > 0;

    if (hasStart !== hasEnd) {
      setSyncResult({
        type: 'deliveries',
        success: false,
        message:
          'Renseignez à la fois le numéro de début et le numéro de fin, ou laissez les deux vides pour une actualisation standard.',
      });
      setSyncingDeliveries(false);
      return;
    }

    let startId: number | undefined;
    let endId: number | undefined;
    if (hasStart && hasEnd) {
      startId = Number.parseInt(startRaw, 10);
      endId = Number.parseInt(endRaw, 10);
      if (!Number.isFinite(startId) || startId <= 0 || !Number.isFinite(endId) || endId <= 0) {
        setSyncResult({
          type: 'deliveries',
          success: false,
          message: 'Les numéros de prestation doivent être des entiers positifs.',
        });
        setSyncingDeliveries(false);
        return;
      }
      if (startId > endId) {
        setSyncResult({
          type: 'deliveries',
          success: false,
          message: 'Le numéro de début doit être inférieur ou égal au numéro de fin.',
        });
        setSyncingDeliveries(false);
        return;
      }
    }

    try {
      const body =
        startId != null && endId != null ? JSON.stringify({ startId, endId }) : undefined;
      const response = await apiFetch('/api/boondmanager/sync/deliveries', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body,
      });

      const data = await parseApiJson<SyncApiResponse>(response);

      if (response.ok && data.success) {
        setSyncResult({
          type: 'deliveries',
          success: true,
          message: data.message || 'Synchronisation réussie: prestations mises à jour',
        });
        dispatchDataRefresh();
      } else {
        const msg = (data.error || data.message) || "Erreur lors de l'extraction";
        const detail = data.errorDetail ? ` — ${data.errorDetail}` : '';
        setSyncResult({
          type: 'deliveries',
          success: false,
          message: msg + detail,
        });
      }
    } catch (err) {
      setSyncResult({
        type: 'deliveries',
        success: false,
        message: err instanceof Error ? err.message : 'Erreur inconnue (serveur API sur port 3000 ?)',
      });
    } finally {
      setSyncingDeliveries(false);
    }
  };

  const syncTimesheets = async () => {
    setSyncingTimesheets(true);
    setSyncResult(null);
    const { startMonth, endMonth } = getLast3MonthsRange();
    try {
      const response = await apiFetch('/api/boondmanager/sync/timesheets', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          startMonth,
          endMonth,
        }),
      });

      const text = await response.text();
      let data: { success?: boolean; message?: string; error?: string; errorDetail?: string } = {};
      try {
        data = text ? JSON.parse(text) : {};
      } catch {
        setSyncResult({
          type: 'timesheets',
          success: false,
          message: response.ok
            ? 'Réponse invalide du serveur'
            : `Erreur ${response.status}: le serveur n'a pas renvoyé de JSON (timeout ou erreur Vercel). Vérifiez les logs du déploiement.`,
        });
        return;
      }
      if (response.ok && data.success) {
        setSyncResult({
          type: 'timesheets',
          success: true,
          message: data.message || 'Synchronisation des feuilles de temps (production + interne) réussie',
        });
        dispatchDataRefresh();
      } else {
        const msg = (data.error || data.message) || 'Erreur lors de la synchronisation des feuilles de temps';
        const detail = data.errorDetail ? ` — ${data.errorDetail}` : '';
        setSyncResult({
          type: 'timesheets',
          success: false,
          message: msg + detail,
        });
      }
    } catch (err) {
      setSyncResult({
        type: 'timesheets',
        success: false,
        message: err instanceof Error ? err.message : 'Erreur inconnue',
      });
    } finally {
      setSyncingTimesheets(false);
    }
  };

  const syncAbsences = async () => {
    setSyncingAbsences(true);
    setSyncResult(null);
    const y = new Date().getFullYear();
    const beginDate = `${y - 1}-01-01`;
    const endDate = `${y}-12-31`;
    try {
      const response = await apiFetch('/api/boondmanager/sync/absences', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ beginDate, endDate }),
      });
      const data = await parseApiJson<SyncApiResponse>(response);
      if (response.ok && data.success) {
        setSyncResult({
          type: 'absences',
          success: true,
          message: data.message || 'Synchronisation des absences réussie',
        });
        dispatchDataRefresh();
      } else {
        const msg = (data.error || data.message) || 'Erreur lors de la synchronisation des absences';
        const detail = data.errorDetail ? ` — ${data.errorDetail}` : '';
        setSyncResult({ type: 'absences', success: false, message: msg + detail });
      }
    } catch (err) {
      setSyncResult({
        type: 'absences',
        success: false,
        message: err instanceof Error ? err.message : 'Erreur inconnue',
      });
    } finally {
      setSyncingAbsences(false);
    }
  };

  const syncBesoinsRecentMonths = async () => {
    setSyncingBesoins(true);
    setSyncResult(null);
    try {
      const response = await apiFetch('/api/boondmanager/sync/besoins/snapshot?recentMonths=2', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ recentMonths: 2 }),
      });
      const data = await parseApiJson<SyncApiResponse>(response);
      if (response.ok && data.success) {
        setSyncResult({
          type: 'besoins',
          success: true,
          message: data.message || 'Actualisation des besoins (2 derniers mois) réussie',
        });
        dispatchDataRefresh();
      } else {
        const msg = [data.error || data.message, data.hint, data.errorDetail]
          .filter(Boolean)
          .join(' — ') || 'Erreur lors de l’actualisation des besoins';
        setSyncResult({ type: 'besoins', success: false, message: msg });
      }
    } catch (err) {
      setSyncResult({
        type: 'besoins',
        success: false,
        message: err instanceof Error ? err.message : 'Erreur inconnue',
      });
    } finally {
      setSyncingBesoins(false);
    }
  };

  const resetTimesheets = async () => {
    if (!window.confirm('Réinitialiser les feuilles de temps (année n-1 et n) ? Les données seront supprimées. Vous pourrez relancer une synchro (3 derniers mois) ensuite.')) return;
    setResettingTimesheets(true);
    setSyncResult(null);
    const endpoints = ['/api/timesheets-reset', '/api/data/timesheets-reset'];
    const parseResponse = async (response: Response) => {
      const text = await response.text();
      let data: { success?: boolean; message?: string; error?: string } = {};
      try {
        data = text ? JSON.parse(text) : {};
      } catch {
        data = {};
      }
      return { response, data };
    };
    try {
      let response = await apiFetch(endpoints[0], { method: 'POST' });
      if (response.status === 404 && endpoints.length > 1) {
        response = await apiFetch(endpoints[1], { method: 'POST' });
      }
      const { response: res, data } = await parseResponse(response);
      if (res.ok && data.success) {
        setSyncResult({ type: 'timesheets-reset', success: true, message: data.message || 'Feuilles de temps réinitialisées.' });
        dispatchDataRefresh();
      } else {
        const msg =
          (data.error || data.message) ||
          (res.status === 404
            ? 'Route réinitialisation introuvable (404).'
            : `Erreur lors de la réinitialisation (HTTP ${res.status}).`);
        setSyncResult({ type: 'timesheets-reset', success: false, message: msg });
      }
    } catch (err) {
      setSyncResult({ type: 'timesheets-reset', success: false, message: err instanceof Error ? err.message : 'Erreur inconnue' });
    } finally {
      setResettingTimesheets(false);
    }
  };

  const importSalaries = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    setImportingSalaries(true);
    setSyncResult(null);
    try {
      if (!salaryEffectiveDate) throw new Error('Choisissez la date d’effet des salaires.');
      let rawRows: unknown[][];
      if (file.name.toLowerCase().endsWith('.csv')) {
        const lines = (await file.text()).split(/\r?\n/).filter(Boolean);
        const separator = (lines[0]?.match(/;/g) || []).length >= (lines[0]?.match(/,/g) || []).length
          ? ';'
          : ',';
        rawRows = lines.map((line) => line.split(separator));
      } else {
        rawRows = (await readSheet(file)) as unknown as unknown[][];
      }
      const rows = rawRows
        .slice(1)
        .map((row) => ({
          lastName: String(row?.[0] || '').trim(),
          firstName: String(row?.[1] || '').trim(),
          salary: Number(String(row?.[2] || '').replace(/\s/g, '').replace(',', '.')),
        }))
        .filter((row) => row.lastName || row.firstName || row.salary);
      const response = await apiFetch('/api/budget/salary-import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ effectiveDate: salaryEffectiveDate, rows }),
      });
      const body = await response.json();
      if (!response.ok || !body.success) throw new Error(body.error || 'Import impossible');
      const details = [
        `${body.deleted || 0} salaire(s) supprimé(s), puis ${body.updated} importé(s) au ${salaryEffectiveDate}`,
        body.unmatched?.length ? `${body.unmatched.length} collaborateur(s) introuvable(s)` : '',
        body.ambiguous?.length ? `${body.ambiguous.length} correspondance(s) ambiguë(s)` : '',
      ].filter(Boolean).join(' — ');
      setSyncResult({ type: 'salaries', success: true, message: details });
      dispatchDataRefresh();
    } catch (error) {
      setSyncResult({
        type: 'salaries',
        success: false,
        message: error instanceof Error ? error.message : 'Import impossible',
      });
    } finally {
      event.target.value = '';
      setImportingSalaries(false);
    }
  };

  const isAnySyncRunning =
    syncingResources || syncingDeliveries || syncingTimesheets || syncingAbsences || syncingBesoins || syncingDictionary || resettingTimesheets || importingSalaries;

  const isBusy = isAnySyncRunning || runningBatch;

  const syncResultSection =
    syncResult?.type === 'timesheets-reset' ? 'reset' : syncResult ? 'sync' : null;

  return (
    <SettingsPanelLayout title="Actualisation des données" onBack={onBack}>
      <p className="settings-description">
        Lancez le batch quotidien, actualisez une source de données précise ou réinitialisez un jeu de données.
      </p>

      <div className="sync-data-sections">
        {(canRunBatch || onOpenBatchLogs) && (
          <section className="sync-data-section sync-data-section--batch" aria-labelledby="sync-section-batch-title">
            <div className="sync-data-section-header">
              <h4 id="sync-section-batch-title" className="sync-data-section-title">
                Batch quotidien
              </h4>
              <p className="sync-data-section-description">
                Exécution complète planifiée (Pennylane, ressources, prestations, projets, timesheets, besoins).
              </p>
            </div>
            <div className="sync-data-button-grid">
              {canRunBatch && (
                <button
                  type="button"
                  className="sync-button sync-button--batch"
                  onClick={runBatch}
                  disabled={isBusy}
                >
                  {runningBatch ? '⏳ Batch en cours…' : '▶️ Lancer le batch quotidien'}
                </button>
              )}
              {onOpenBatchLogs && (
                <button
                  type="button"
                  className="sync-button sync-button--batch"
                  onClick={onOpenBatchLogs}
                  disabled={runningBatch}
                >
                  📋 Consulter les journaux batch
                </button>
              )}
            </div>
            {runResult && (
              <div className={`sync-result ${runResult.success ? 'success' : 'error'}`}>
                <span className="sync-result-icon">{runResult.success ? '✅' : '❌'}</span>
                <div className="batch-sync-run-result-body">
                  <span className="sync-result-message">{runResult.message}</span>
                  {runResult.steps?.some((s) => !s.ok) && (
                    <ul className="batch-sync-run-failures">
                      {runResult.steps
                        .filter((s) => !s.ok)
                        .map((s) => (
                          <li key={s.name}>
                            <strong>{s.label}</strong> — {s.error || 'erreur'}
                          </li>
                        ))}
                    </ul>
                  )}
                </div>
              </div>
            )}
          </section>
        )}

        <section className="sync-data-section sync-data-section--sync" aria-labelledby="sync-section-sync-title">
          <div className="sync-data-section-header">
            <h4 id="sync-section-sync-title" className="sync-data-section-title">
              Actualisations
            </h4>
            <p className="sync-data-section-description">
              Synchronisations ciblées depuis BoondManager, une source à la fois.
            </p>
          </div>
          <div className="sync-data-button-grid">
            <button
              type="button"
              className="sync-button sync-button--sync"
              onClick={syncResources}
              disabled={isBusy}
            >
              {syncingResources ? '⏳ Actualisation en cours…' : '🔄 Actualiser les ressources'}
            </button>

            <div className="salary-import-row">
              <label className="sync-data-range-field">
                <span className="sync-data-range-label">Date d’effet</span>
                <input
                  type="date"
                  className="sync-data-range-input"
                  value={salaryEffectiveDate}
                  onChange={(event) => setSalaryEffectiveDate(event.target.value)}
                  disabled={isBusy}
                />
              </label>
              <label className="sync-button sync-button--sync settings-file-button">
                {importingSalaries ? '⏳ Import en cours…' : '💶 Importer les salaires bruts mensuels'}
                <input
                  type="file"
                  accept=".xlsx,.csv"
                  onChange={importSalaries}
                  disabled={isBusy || !salaryEffectiveDate}
                />
              </label>
            </div>
            <p className="sync-data-range-hint">
              Fichier : NOM, PRENOM, SALAIRE BRUT. La première ligne est ignorée.
              L’import remplace tous les salaires déjà enregistrés à cette date d’effet.
            </p>

            <button
              type="button"
              className="sync-button sync-button--sync"
              onClick={syncDictionary}
              disabled={isBusy}
            >
              {syncingDictionary ? '⏳ Synchronisation en cours…' : '📖 Synchroniser le dictionnaire'}
            </button>

            <div className="sync-data-deliveries-row">
              <div className="sync-data-deliveries-range">
                <label className="sync-data-range-field">
                  <span className="sync-data-range-label">N° début</span>
                  <input
                    type="number"
                    min={1}
                    step={1}
                    className="sync-data-range-input"
                    value={deliveriesStartId}
                    onChange={(e) => setDeliveriesStartId(e.target.value)}
                    placeholder="Optionnel"
                    disabled={isBusy}
                    aria-label="Numéro de début de prestation"
                  />
                </label>
                <label className="sync-data-range-field">
                  <span className="sync-data-range-label">N° fin</span>
                  <input
                    type="number"
                    min={1}
                    step={1}
                    className="sync-data-range-input"
                    value={deliveriesEndId}
                    onChange={(e) => setDeliveriesEndId(e.target.value)}
                    placeholder="Optionnel"
                    disabled={isBusy}
                    aria-label="Numéro de fin de prestation"
                  />
                </label>
              </div>
              <button
                type="button"
                className="sync-button sync-button--sync"
                onClick={syncDeliveries}
                disabled={isBusy}
              >
                {syncingDeliveries ? '⏳ Extraction en cours…' : '📋 Actualiser les prestations'}
              </button>
            </div>
            <p className="sync-data-range-hint">
              Laissez les numéros vides pour l’actualisation incrémentale (année en cours). Renseignez une plage
              pour charger ou mettre à jour les prestations Boond correspondantes.
            </p>

            <button
              type="button"
              className="sync-button sync-button--sync"
              onClick={syncTimesheets}
              disabled={isBusy}
            >
              {syncingTimesheets ? '⏳ Synchronisation en cours…' : '📅 Synchroniser les feuilles de temps (3 mois)'}
            </button>

            <button
              type="button"
              className="sync-button sync-button--sync"
              onClick={syncAbsences}
              disabled={isBusy}
            >
              {syncingAbsences ? '⏳ Synchronisation en cours…' : '🏖️ Synchroniser les absences'}
            </button>

            <button
              type="button"
              className="sync-button sync-button--sync"
              onClick={syncBesoinsRecentMonths}
              disabled={isBusy}
            >
              {syncingBesoins ? '⏳ Actualisation en cours…' : '🎯 Actualiser les besoins (2 mois)'}
            </button>
          </div>
          {syncResult && syncResultSection === 'sync' && (
            <div className={`sync-result ${syncResult.success ? 'success' : 'error'}`}>
              <span className="sync-result-icon">{syncResult.success ? '✅' : '❌'}</span>
              <span className="sync-result-message">{syncResult.message}</span>
            </div>
          )}
        </section>

        <section className="sync-data-section sync-data-section--reset" aria-labelledby="sync-section-reset-title">
          <div className="sync-data-section-header">
            <h4 id="sync-section-reset-title" className="sync-data-section-title">
              Réinitialisation
            </h4>
            <p className="sync-data-section-description">
              Actions destructives : à utiliser avec précaution avant une nouvelle synchronisation.
            </p>
          </div>
          <div className="sync-data-button-grid sync-data-button-grid--single">
            <button
              type="button"
              className="sync-button sync-button--reset"
              onClick={resetTimesheets}
              disabled={isBusy}
            >
              {resettingTimesheets ? '⏳ Réinitialisation…' : '🗑️ Réinitialiser les feuilles de temps'}
            </button>
          </div>
          {syncResult && syncResultSection === 'reset' && (
            <div className={`sync-result ${syncResult.success ? 'success' : 'error'}`}>
              <span className="sync-result-icon">{syncResult.success ? '✅' : '❌'}</span>
              <span className="sync-result-message">{syncResult.message}</span>
            </div>
          )}
        </section>
      </div>
    </SettingsPanelLayout>
  );
};

export default SettingsDataSyncPanel;
