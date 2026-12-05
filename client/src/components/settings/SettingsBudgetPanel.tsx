import React, { useEffect, useState } from 'react';
import { apiFetch } from '../../api';
import SettingsPanelLayout from './SettingsPanelLayout';
import '../Settings.css';

interface BudgetSettings {
  employerContributionRate: number;
  employeeContributionRate: number;
  vacationBonusRate: number;
  socialTaxRate: number;
  employerMealTicketAmount: number;
  rexRate: number;
  showEmbeddedRevenue: boolean;
}

const SettingsBudgetPanel: React.FC<{ onBack: () => void }> = ({ onBack }) => {
  const [year, setYear] = useState(new Date().getFullYear());
  const [settings, setSettings] = useState<BudgetSettings | null>(null);
  const [message, setMessage] = useState('');

  useEffect(() => {
    apiFetch(`/api/budget/settings?year=${year}`)
      .then((response) => response.json())
      .then((body) => {
        if (!body.success) throw new Error(body.error);
        setSettings(body.data);
      })
      .catch((error) => setMessage(error.message || 'Chargement impossible'));
  }, [year]);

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
        Paramètres annuels des salaires, charges, avantages et objectifs de résultat.
      </p>
      <label className="budget-settings-year">
        Année
        <input type="number" min={2000} max={2100} value={year} onChange={(e) => setYear(Number(e.target.value))} />
      </label>
      {settings && (
        <form className="budget-settings-form" onSubmit={save}>
          <label>
            Taux de charges patronales (%)
            <input type="number" min={0} max={100} step="0.01" value={settings.employerContributionRate} onChange={(e) => updateNumber('employerContributionRate', e.target.value)} />
            <small>Alimente la catégorie Charges sociales.</small>
          </label>
          <label>
            Taux de charges salariales (%)
            <input type="number" min={0} max={100} step="0.01" value={settings.employeeContributionRate} onChange={(e) => updateNumber('employeeContributionRate', e.target.value)} />
            <small>Utilisé pour l’estimation informative du salaire net, sans doubler une charge employeur.</small>
          </label>
          <label>
            Taux de prime de vacances (%)
            <input type="number" min={0} max={100} step="0.01" value={settings.vacationBonusRate} onChange={(e) => updateNumber('vacationBonusRate', e.target.value)} />
            <small>Prime conventionnelle ajoutée en juin sur le brut annuel.</small>
          </label>
          <label>
            Taux de charges sociales et fiscales complémentaires (%)
            <input type="number" min={0} max={100} step="0.01" value={settings.socialTaxRate} onChange={(e) => updateNumber('socialTaxRate', e.target.value)} />
            <small>Provision distincte, classée dans Impôts et taxes.</small>
          </label>
          <label>
            Ticket restaurant employeur unitaire (€)
            <input type="number" min={0} step="0.01" value={settings.employerMealTicketAmount} onChange={(e) => updateNumber('employerMealTicketAmount', e.target.value)} />
            <small>Montant × effectif mensuel × 20 tickets.</small>
          </label>
          <label>
            Objectif de REX (% du CA)
            <input type="number" min={0} max={99.99} step="0.01" value={settings.rexRate} onChange={(e) => updateNumber('rexRate', e.target.value)} />
            <small>CA budget = charges / (1 − taux de REX).</small>
          </label>
          <label className="budget-settings-check">
            <input type="checkbox" checked={settings.showEmbeddedRevenue} onChange={(e) => setSettings({ ...settings, showEmbeddedRevenue: e.target.checked })} />
            Afficher la ligne CA embarqué
          </label>
          <button type="submit" className="sync-button sync-button--sync">Enregistrer</button>
        </form>
      )}
      {message && <div className="sync-result">{message}</div>}
    </SettingsPanelLayout>
  );
};

export default SettingsBudgetPanel;
