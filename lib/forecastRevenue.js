/**
 * Détermine le nombre de jours facturables d'une prestation pour le CA prévisionnel
 * et la synthèse forecast.
 *
 * Le prévisionnel saisi dans Forecast est l'objectif du mois, pas un reliquat à ajouter
 * au temps déjà pointé. Les additionner double les mêmes jours (21 saisis + 20 prévus = 41).
 *
 * - mois passé : réalisé seul (l'objectif est caduc)
 * - mois courant avec du saisi : le réalisé remplace le prévisionnel
 * - mois courant sans saisi, ou mois futur : réalisé + prévisionnel
 *
 * Même règle que client/src/utils/forecastMonthDays.ts.
 */
function getForecastRevenueDays({ month, currentMonth, actualDays, forecastDays }) {
  const actual = Number(actualDays) || 0;
  const forecast = Number(forecastDays) || 0;

  if (month < currentMonth) {
    return actual;
  }

  if (month === currentMonth && actual > 0) {
    return actual;
  }

  return actual + forecast;
}

module.exports = {
  getForecastRevenueDays,
};
