const { createVercelHandler } = require('../lib/errorHandler');
const {
  getAnnualBudget,
  getBudgetSettings,
  saveBudgetSettings,
  addExpenseLines,
  deleteExpenseLine,
  importMonthlySalaries,
} = require('../lib/budgetService');

function routePath(req) {
  const route = req.query?.route;
  if (route) return String(route).replace(/,/g, '/').replace(/^\/+|\/+$/g, '');
  const match = String(req.url || '').match(/\/api\/budget\/?([^?]*)/);
  return match ? match[1].replace(/\/$/, '') : '';
}

function yearFrom(req) {
  const year = Number(req.query?.year ?? req.body?.year ?? new Date().getFullYear());
  if (!Number.isInteger(year) || year < 2000 || year > 2100) {
    const error = new Error('Année invalide');
    error.status = 400;
    throw error;
  }
  return year;
}

async function budgetHandler(req, res) {
  const route = routePath(req);
  if (!route && req.method === 'GET') {
    return res.status(200).json({ success: true, data: await getAnnualBudget(yearFrom(req)) });
  }
  if (route === 'settings' && req.method === 'POST') {
    return res.status(200).json({
      success: true,
      data: await saveBudgetSettings(yearFrom(req), req.body || {}),
    });
  }
  if (route === 'settings' && req.method === 'GET') {
    return res.status(200).json({
      success: true,
      data: await getBudgetSettings(yearFrom(req)),
    });
  }
  if (route === 'lines' && req.method === 'POST') {
    return res.status(200).json({
      success: true,
      ...(await addExpenseLines(yearFrom(req), req.body || {})),
    });
  }
  if (route.startsWith('lines/') && req.method === 'DELETE') {
    await deleteExpenseLine(route.slice('lines/'.length));
    return res.status(200).json({ success: true });
  }
  if (route === 'salary-import' && req.method === 'POST') {
    return res.status(200).json({
      success: true,
      ...(await importMonthlySalaries(req.body?.rows || [], req.body?.effectiveDate)),
    });
  }
  return res.status(404).json({ success: false, error: `Route Budget inconnue: ${route}` });
}

module.exports = createVercelHandler(budgetHandler, {
  statusCode: 500,
  message: 'Erreur du module Budget',
});
module.exports.budgetHandler = budgetHandler;
