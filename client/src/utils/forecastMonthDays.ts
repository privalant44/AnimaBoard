/**
 * Jours retenus pour une prestation dans la synthèse forecast.
 *
 * Le prévisionnel saisi dans Forecast est l'objectif du mois, pas un reliquat
 * à ajouter au temps déjà pointé. Les additionner produit des totaux impossibles
 * (ex. 21 j saisis + 20 j prévus = 41 j).
 *
 * - mois passé : réalisé seul
 * - mois courant avec du saisi : le réalisé remplace le prévisionnel
 * - mois courant sans saisi, ou mois futur : réalisé + prévisionnel
 *
 * Même règle que lib/forecastRevenue.js.
 */
export function getSynthesisDeliveryDays(
  month: string,
  currentMonth: string,
  actualDays: number,
  forecastDays: number
): number {
  const actual = Number(actualDays) || 0;
  const forecast = Number(forecastDays) || 0;

  if (month < currentMonth) return actual;
  if (month === currentMonth && actual > 0) return actual;
  return actual + forecast;
}

export function currentMonthKey(now = new Date()): string {
  const month = String(now.getMonth() + 1).padStart(2, '0');
  return `${now.getFullYear()}-${month}`;
}
